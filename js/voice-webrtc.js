/* Audio WebRTC per i tavoli Amici/Insegnare. Richiede HTTPS e Firebase Realtime Database. */
(function () {
  'use strict';
  let micStream = null;
  const peers = Object.create(null);
  const audioEls = Object.create(null);
  const listeners = Object.create(null);
  const seatOrder = ['north', 'east', 'south', 'west'];
  let connectedPin = null;

  function mySeat() { return gameState.mySeat; }
  function voiceRoot() {
    return firebase.database().ref('bridgeTables/' + encodeURIComponent(gameState.tablePin) + '/voice');
  }
  function pairKey(a, b) { return [a, b].sort().join('_'); }

  function ensureAudio(remote) {
    let el = audioEls[remote];
    if (!el) {
      el = document.createElement('audio');
      el.autoplay = true;
      el.playsInline = true;
      el.setAttribute(' playsinline', '');
      el.id = 'bridge-audio-' + remote;
      el.style.display = 'none';
      document.body.appendChild(el);
      audioEls[remote] = el;
    }
    return el;
  }

  function tryPlay(el) {
    if (!el || !el.srcObject) return;
    const result = el.play();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {
        // Il browser può richiedere un gesto esplicito prima di riprodurre audio.
        el.dataset.playBlocked = 'true';
      });
    }
  }

  function pcFor(remote) {
    if (peers[remote]) return peers[remote];
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    });
    peers[remote] = pc;
    // Negozia la traccia audio fin dall'inizio: attivare il microfono dopo
    // l'ingresso al tavolo non richiede una seconda negoziazione WebRTC.
    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.__audioSender = audioTransceiver.sender;
    if (micStream && micStream.getAudioTracks()[0]) {
      pc.__audioSender.replaceTrack(micStream.getAudioTracks()[0]).catch(error => console.warn(error));
    }

    pc.ontrack = event => {
      const audio = ensureAudio(remote);
      audio.srcObject = event.streams && event.streams[0] ? event.streams[0] : new MediaStream([event.track]);
      tryPlay(audio);
    };
    pc.onicecandidate = event => {
      if (event.candidate && gameState.tablePin) {
        voiceRoot().child(pairKey(mySeat(), remote)).child('ice_' + mySeat()).push(event.candidate.toJSON());
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') pc.restartIce();
    };
    return pc;
  }

  async function setupPeer(remote) {
    if (!gameState.tablePin || !mySeat() || mySeat() === 'spectator' || remote === mySeat()) return;
    const pc = pcFor(remote);
    const key = pairKey(mySeat(), remote);
    const ref = voiceRoot().child(key);
    const isOfferer = seatOrder.indexOf(mySeat()) < seatOrder.indexOf(remote);

    if (!listeners[key]) {
      listeners[key] = true;
      ref.child('offer_' + remote).on('value', async snap => {
        const offer = snap.val();
        if (!offer || pc.__handledOffer === offer.sdp) return;
        pc.__handledOffer = offer.sdp;
        try {
          if (pc.signalingState !== 'stable') await pc.setLocalDescription({ type: 'rollback' });
          await pc.setRemoteDescription(new RTCSessionDescription(offer));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await ref.child('answer_' + mySeat()).set({ type: answer.type, sdp: answer.sdp });
        } catch (error) { console.warn('WebRTC: gestione offerta', error); }
      });
      ref.child('answer_' + remote).on('value', async snap => {
        const answer = snap.val();
        if (answer && pc.signalingState === 'have-local-offer' && pc.__handledAnswer !== answer.sdp) {
          pc.__handledAnswer = answer.sdp;
          try { await pc.setRemoteDescription(new RTCSessionDescription(answer)); }
          catch (error) { console.warn('WebRTC: gestione risposta', error); }
        }
      });
      ref.child('ice_' + remote).on('child_added', async snap => {
        const candidate = snap.val();
        if (!candidate) return;
        try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); }
        catch (error) { console.warn('WebRTC: candidato ICE', error); }
      });
    }

    if (isOfferer && !pc.__offerMade) {
      pc.__offerMade = true;
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await ref.child('offer_' + mySeat()).set({ type: offer.type, sdp: offer.sdp });
      } catch (error) {
        pc.__offerMade = false;
        console.warn('WebRTC: creazione offerta', error);
      }
    }
  }

  async function connectAll() {
    if (!gameState.tablePin || !gameState.playersNames || mySeat() === 'spectator') return;
    if (connectedPin !== gameState.tablePin) {
      connectedPin = gameState.tablePin;
    }
    for (const seat of seatOrder) {
      if (gameState.playersNames[seat]) await setupPeer(seat);
    }
  }
  window.connectBridgeVoice = connectAll;

  // Il collegamento audio viene preparato anche per chi attiverà il microfono in seguito.
  setInterval(() => {
    if ((gameState.mode === 'amici' || gameState.mode === 'insegnare') && gameState.tablePin) connectAll();
  }, 2500);

  window.toggleMicrophone = async function (seat) {
    if (gameState.mode !== 'amici' && gameState.mode !== 'insegnare') return;
    if (seat !== mySeat() && !(gameState.mySeatsInsegnare || []).includes(seat)) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Il browser non supporta il microfono. Usa il sito tramite HTTPS e consenti l’accesso al microfono.');
      return;
    }
    if (!micStream) {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
        gameState.localAudioStream = micStream;
        await connectAll();
        Object.values(peers).forEach(pc => {
          if (pc.__audioSender) pc.__audioSender.replaceTrack(micStream.getAudioTracks()[0] || null)
            .catch(error => console.warn('WebRTC: attivazione microfono', error));
        });
        gameState.micStates[seat] = true;
      } catch (error) {
        micStream = null;
        alert('Microfono non disponibile. Controlla i permessi del browser e usa HTTPS. ' + error.message);
        return;
      }
    } else {
      micStream.getTracks().forEach(track => track.stop());
      micStream = null;
      gameState.localAudioStream = null;
      Object.values(peers).forEach(pc => {
        if (pc.__audioSender) pc.__audioSender.replaceTrack(null).catch(error => console.warn(error));
      });
      gameState.micStates[seat] = false;
    }
    if (typeof saveMultiplayerState === 'function') saveMultiplayerState();
    if (typeof updateUI === 'function') updateUI();
  };

  // Un gesto sul tavolo consente di sbloccare la riproduzione automatica sui browser restrittivi.
  document.addEventListener('click', () => Object.values(audioEls).forEach(tryPlay), { passive: true });
  window.addEventListener('beforeunload', () => {
    Object.values(peers).forEach(pc => pc.close());
    if (micStream) micStream.getTracks().forEach(track => track.stop());
  });
})();

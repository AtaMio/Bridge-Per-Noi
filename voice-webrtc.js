/* Audio WebRTC per i tavoli Amici/Insegnare. Compatibile con Chrome, Edge e Safari. */
(function () {
  'use strict';
  let micStream = null;
  const peers = Object.create(null);
  const audioEls = Object.create(null);
  const listeners = Object.create(null);
  const pendingIce = Object.create(null);
  const seatOrder = ['north', 'east', 'south', 'west'];
  let connectedPin = null;
  let connectedSeat = null;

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
      el.setAttribute('playsinline', '');
      el.muted = false;
      el.volume = 1.0;
      el.id = 'bridge-audio-' + remote;
      el.style.display = 'none';
      document.body.appendChild(el);
      audioEls[remote] = el;
    }
    return el;
  }

  function tryPlay(el) {
    if (!el || !el.srcObject) return;
    el.muted = false;
    el.volume = 1.0;
    const result = el.play();
    if (result && typeof result.then === 'function') {
      result.then(() => {
        delete el.dataset.playBlocked;
      }).catch(() => {
        el.dataset.playBlocked = 'true';
      });
    }
  }

  function unlockAllAudio() {
    Object.values(audioEls).forEach(tryPlay);
  }

  function resetAllPeers() {
    Object.keys(peers).forEach(k => {
      try { peers[k].close(); } catch (_) {}
      delete peers[k];
    });
    Object.keys(listeners).forEach(k => delete listeners[k]);
    Object.keys(pendingIce).forEach(k => delete pendingIce[k]);
  }

  async function flushPendingIce(remote, pc) {
    const queue = pendingIce[remote];
    if (!queue || !queue.length) return;
    while (queue.length) {
      const cand = queue.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (e) {
        console.warn('WebRTC: candidato ICE in coda', e);
      }
    }
  }

  function pcFor(remote) {
    if (peers[remote]) return peers[remote];
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
      ]
    });
    peers[remote] = pc;
    pendingIce[remote] = [];

    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.__audioSender = audioTransceiver.sender;
    if (micStream && micStream.getAudioTracks()[0]) {
      pc.__audioSender.replaceTrack(micStream.getAudioTracks()[0]).catch(error => console.warn(error));
    }

    pc.ontrack = event => {
      const audio = ensureAudio(remote);
      const stream = (event.streams && event.streams[0]) ? event.streams[0] : new MediaStream([event.track]);
      audio.srcObject = stream;
      tryPlay(audio);
    };

    pc.onicecandidate = event => {
      if (event.candidate && gameState.tablePin && mySeat() && mySeat() !== 'spectator') {
        voiceRoot().child(pairKey(mySeat(), remote)).child('ice_' + mySeat()).push(event.candidate.toJSON());
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        unlockAllAudio();
      } else if (pc.connectionState === 'failed') {
        try { pc.restartIce(); } catch (_) {}
      }
    };
    return pc;
  }

  async function setupPeer(remote) {
    const seat = mySeat();
    if (!gameState.tablePin || !seat || seat === 'spectator' || remote === seat) return;
    const pc = pcFor(remote);
    const key = pairKey(seat, remote);
    const ref = voiceRoot().child(key);
    const isOfferer = seatOrder.indexOf(seat) < seatOrder.indexOf(remote);

    if (!listeners[key]) {
      listeners[key] = true;

      // Ascolta offerte dal peer remoto (solo il peer con indice maggiore risponde)
      ref.child('offer_' + remote).on('value', async snap => {
        const offer = snap.val();
        if (!offer || !offer.sdp || isOfferer) return;
        if (pc.__handledOffer === offer.sdp) return;
        pc.__handledOffer = offer.sdp;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription({ type: offer.type || 'offer', sdp: offer.sdp }));
          await flushPendingIce(remote, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await ref.child('answer_' + seat).set({ type: answer.type, sdp: answer.sdp });
        } catch (error) {
          pc.__handledOffer = null;
          console.warn('WebRTC: gestione offerta', error);
        }
      });

      // Ascolta risposte dal peer remoto (solo chi ha inviato l'offerta)
      ref.child('answer_' + remote).on('value', async snap => {
        const answer = snap.val();
        if (!answer || !answer.sdp || !isOfferer) return;
        if (pc.__handledAnswer === answer.sdp) return;
        if (pc.signalingState !== 'have-local-offer') return;
        pc.__handledAnswer = answer.sdp;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type || 'answer', sdp: answer.sdp }));
          await flushPendingIce(remote, pc);
        } catch (error) {
          pc.__handledAnswer = null;
          console.warn('WebRTC: gestione risposta', error);
        }
      });

      // Ascolta candidati ICE del peer remoto e li accoda se remoteDescription non è ancora pronta
      ref.child('ice_' + remote).on('child_added', async snap => {
        const candidate = snap.val();
        if (!candidate) return;
        if (!pc.remoteDescription || !pc.remoteDescription.type) {
          pendingIce[remote].push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (error) {
          console.warn('WebRTC: candidato ICE', error);
        }
      });
    }

    if (isOfferer && !pc.__offerMade) {
      pc.__offerMade = true;
      try {
        // Pulisce vecchi segnali della sessione precedente prima di creare una nuova offerta
        await ref.child('answer_' + remote).remove().catch(() => {});
        await ref.child('ice_' + seat).remove().catch(() => {});
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        await ref.child('offer_' + seat).set({ type: offer.type, sdp: offer.sdp });
      } catch (error) {
        pc.__offerMade = false;
        console.warn('WebRTC: creazione offerta', error);
      }
    }
  }

  async function connectAll() {
    const seat = mySeat();
    if (!gameState.tablePin || !gameState.playersNames || !seat || seat === 'spectator') return;
    if (connectedPin !== gameState.tablePin || connectedSeat !== seat) {
      resetAllPeers();
      connectedPin = gameState.tablePin;
      connectedSeat = seat;
    }
    for (const other of seatOrder) {
      if (other !== seat && gameState.playersNames[other]) {
        await setupPeer(other);
      }
    }
  }
  window.connectBridgeVoice = connectAll;
  window.unlockBridgeAudio = unlockAllAudio;

  setInterval(() => {
    if ((gameState.mode === 'amici' || gameState.mode === 'insegnare') && gameState.tablePin) {
      connectAll();
      unlockAllAudio();
    }
  }, 2500);

  async function renegotiateWithPeers() {
    const seat = mySeat();
    if (!gameState.tablePin || !seat || seat === 'spectator') return;
    for (const other of seatOrder) {
      if (other !== seat && gameState.playersNames[other]) {
        const pc = peers[other];
        const isOfferer = seatOrder.indexOf(seat) < seatOrder.indexOf(other);
        if (pc && isOfferer) {
          try {
            const ref = voiceRoot().child(pairKey(seat, other));
            const offer = await pc.createOffer({ offerToReceiveAudio: true });
            await pc.setLocalDescription(offer);
            await ref.child('offer_' + seat).set({ type: offer.type, sdp: offer.sdp });
          } catch (e) {
            console.warn('WebRTC: rinegoziazione offerta', e);
          }
        }
      }
    }
  }

  window.toggleMicrophone = async function (seat) {
    if (gameState.mode !== 'amici' && gameState.mode !== 'insegnare') return;
    if (seat !== mySeat() && !(gameState.mySeatsInsegnare || []).includes(seat)) return;
    unlockAllAudio();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Il browser non supporta il microfono. Usa il sito tramite HTTPS e consenti l’accesso al microfono.');
      return;
    }
    if (!micStream) {
      try {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          });
        } catch (_) {
          // Fallback semplificato per iPadOS / Safari / dispositivi mobili
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }
        gameState.localAudioStream = micStream;
        await connectAll();
        const track = micStream.getAudioTracks()[0] || null;
        if (track) track.enabled = true;
        for (const [remote, pc] of Object.entries(peers)) {
          try {
            if (pc.__audioSender) {
              await pc.__audioSender.replaceTrack(track);
            } else if (track && pc.addTrack) {
              pc.addTrack(track, micStream);
            }
          } catch (error) {
            console.warn('WebRTC: attivazione traccia verso ' + remote, error);
          }
        }
        await renegotiateWithPeers();
        unlockAllAudio();
        gameState.micStates[seat] = true;
      } catch (error) {
        micStream = null;
        alert('Microfono non disponibile. Controlla i permessi del browser e usa HTTPS. ' + error.message);
        return;
      }
    } else {
      micStream.getTracks().forEach(track => {
        track.enabled = false;
        track.stop();
      });
      micStream = null;
      gameState.localAudioStream = null;
      for (const pc of Object.values(peers)) {
        try {
          if (pc.__audioSender) await pc.__audioSender.replaceTrack(null);
        } catch (error) {
          console.warn(error);
        }
      }
      gameState.micStates[seat] = false;
    }
    if (typeof saveMultiplayerState === 'function') saveMultiplayerState();
    if (typeof updateUI === 'function') updateUI();
  };

  document.addEventListener('click', unlockAllAudio, { passive: true });
  document.addEventListener('touchstart', unlockAllAudio, { passive: true });
  window.addEventListener('beforeunload', () => {
    resetAllPeers();
    if (micStream) micStream.getTracks().forEach(track => track.stop());
  });
})();

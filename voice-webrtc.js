/* Audio WebRTC cross-browser (PC Chrome/Edge/Firefox <-> iPad Safari) per tavoli Amici/Insegnare. */
(function () {
  'use strict';
  let micStream = null;
  let audioCtx = null;
  const peers = Object.create(null);
  const audioEls = Object.create(null);
  const listeners = Object.create(null);
  const pendingIce = Object.create(null);
  const seatOrder = ['north', 'east', 'south', 'west'];
  let connectedPin = null;
  let connectedSeat = null;

  function activeSeats() {
    if (gameState.mode === 'insegnare' && Array.isArray(gameState.mySeatsInsegnare) && gameState.mySeatsInsegnare.length > 0) {
      return gameState.mySeatsInsegnare;
    }
    return gameState.mySeat && gameState.mySeat !== 'spectator' ? [gameState.mySeat] : [];
  }

  function primarySeat() {
    const seats = activeSeats();
    return seats.length > 0 ? seats[0] : null;
  }

  function voiceRoot() {
    return firebase.database().ref('bridgeTables/' + encodeURIComponent(gameState.tablePin) + '/voice');
  }

  function pairKey(a, b) {
    return [a, b].sort().join('_');
  }

  function ensureAudioContext() {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass && !audioCtx) {
        audioCtx = new AudioContextClass();
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    } catch (_) {}
  }

  function ensureAudio(remote) {
    let el = audioEls[remote];
    if (!el) {
      el = document.createElement('audio');
      el.autoplay = true;
      el.playsInline = true;
      el.setAttribute('playsinline', '');
      el.setAttribute('webkit-playsinline', '');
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
    ensureAudioContext();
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
    ensureAudioContext();
    Object.values(audioEls).forEach(tryPlay);
  }

  function resetAllPeers() {
    Object.keys(peers).forEach(k => {
      try { peers[k].close(); } catch (_) {}
      delete peers[k];
    });
    Object.keys(listeners).forEach(k => {
      try {
        const ref = listeners[k];
        if (ref && typeof ref.off === 'function') ref.off();
      } catch (_) {}
      delete listeners[k];
    });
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

  function attachLocalTrackToPeer(pc) {
    const track = micStream && micStream.getAudioTracks()[0] ? micStream.getAudioTracks()[0] : null;
    if (pc.__audioSender) {
      pc.__audioSender.replaceTrack(track).catch(err => console.warn('WebRTC replaceTrack:', err));
    } else if (track) {
      try {
        pc.__audioSender = pc.addTrack(track, micStream);
      } catch (err) {
        console.warn('WebRTC addTrack:', err);
      }
    }
  }

  function pcFor(remote) {
    if (peers[remote]) return peers[remote];
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun3.l.google.com:19302' }
      ]
    });
    peers[remote] = pc;
    pendingIce[remote] = [];

    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.__audioSender = audioTransceiver.sender;
    attachLocalTrackToPeer(pc);

    pc.ontrack = event => {
      const audio = ensureAudio(remote);
      const stream = (event.streams && event.streams[0]) ? event.streams[0] : new MediaStream([event.track]);
      audio.srcObject = stream;
      tryPlay(audio);
    };

    pc.onicecandidate = event => {
      const seat = primarySeat();
      if (event.candidate && gameState.tablePin && seat) {
        voiceRoot().child(pairKey(seat, remote)).child('ice_' + seat).push(event.candidate.toJSON());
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

  async function sendOfferTo(remote) {
    const seat = primarySeat();
    if (!gameState.tablePin || !seat || remote === seat) return;
    const pc = pcFor(remote);
    if (pc.__makingOffer) return;
    pc.__makingOffer = true;
    try {
      attachLocalTrackToPeer(pc);
      const ref = voiceRoot().child(pairKey(seat, remote));
      await ref.child('answer_' + remote).remove().catch(() => {});
      await ref.child('ice_' + seat).remove().catch(() => {});
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      const offerId = Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      pc.__lastSentOfferId = offerId;
      await ref.child('offer_' + seat).set({
        id: offerId,
        type: offer.type,
        sdp: offer.sdp
      });
    } catch (error) {
      console.warn('WebRTC: creazione offerta verso ' + remote, error);
    } finally {
      pc.__makingOffer = false;
    }
  }

  async function setupPeer(remote) {
    const seat = primarySeat();
    if (!gameState.tablePin || !seat || remote === seat) return;
    const pc = pcFor(remote);
    const key = pairKey(seat, remote);
    const ref = voiceRoot().child(key);
    const isPolite = seatOrder.indexOf(seat) > seatOrder.indexOf(remote);

    if (!listeners[key]) {
      listeners[key] = ref;

      // Ascolta offerte dal peer remoto (supporta sia connessione iniziale sia rinegoziazione quando il microfono viene acceso dopo)
      ref.child('offer_' + remote).on('value', async snap => {
        const offer = snap.val();
        if (!offer || !offer.sdp) return;
        const offerKey = offer.id || offer.sdp;
        if (pc.__handledOffer === offerKey) return;

        const offerCollision = pc.__makingOffer || pc.signalingState !== 'stable';
        if (offerCollision && !isPolite) {
          // Peer impolite ignora l'offerta in collisione: prevale la sua
          return;
        }

        pc.__handledOffer = offerKey;
        try {
          if (offerCollision && isPolite) {
            await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
          }
          await pc.setRemoteDescription(new RTCSessionDescription({ type: offer.type || 'offer', sdp: offer.sdp }));
          await flushPendingIce(remote, pc);
          attachLocalTrackToPeer(pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await ref.child('answer_' + seat).set({
            id: offerKey,
            type: answer.type,
            sdp: answer.sdp
          });
          unlockAllAudio();
        } catch (error) {
          pc.__handledOffer = null;
          console.warn('WebRTC: gestione offerta da ' + remote, error);
        }
      });

      // Ascolta risposte dal peer remoto
      ref.child('answer_' + remote).on('value', async snap => {
        const answer = snap.val();
        if (!answer || !answer.sdp) return;
        const answerKey = answer.id || answer.sdp;
        if (pc.__handledAnswer === answerKey) return;
        if (pc.signalingState !== 'have-local-offer') return;
        pc.__handledAnswer = answerKey;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription({ type: answer.type || 'answer', sdp: answer.sdp }));
          await flushPendingIce(remote, pc);
          unlockAllAudio();
        } catch (error) {
          pc.__handledAnswer = null;
          console.warn('WebRTC: gestione risposta da ' + remote, error);
        }
      });

      // Ascolta candidati ICE del peer remoto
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

    // Alla prima connessione l'offerta iniziale parte dal posto con indice inferiore
    if (!pc.__initialOfferSent && seatOrder.indexOf(seat) < seatOrder.indexOf(remote)) {
      pc.__initialOfferSent = true;
      await sendOfferTo(remote);
    }
  }

  async function connectAll() {
    const seat = primarySeat();
    const mySeats = activeSeats();
    if (!gameState.tablePin || !gameState.playersNames || !seat) return;
    if (connectedPin !== gameState.tablePin || connectedSeat !== seat) {
      resetAllPeers();
      connectedPin = gameState.tablePin;
      connectedSeat = seat;
    }
    for (const other of seatOrder) {
      if (!mySeats.includes(other) && gameState.playersNames[other]) {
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

  async function renegotiateWithAllPeers() {
    const mySeats = activeSeats();
    if (!gameState.tablePin || mySeats.length === 0) return;
    for (const other of seatOrder) {
      if (!mySeats.includes(other) && gameState.playersNames[other]) {
        await sendOfferTo(other);
      }
    }
  }

  window.toggleMicrophone = async function (seat) {
    if (gameState.mode !== 'amici' && gameState.mode !== 'insegnare') return;
    const mySeats = activeSeats();
    if (!mySeats.includes(seat)) return;
    unlockAllAudio();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Il browser non supporta il microfono. Usa il sito tramite HTTPS e consenti l’accesso al microfono.');
      return;
    }

    const isCurrentlyOn = !!gameState.micStates[seat];
    if (!isCurrentlyOn) {
      try {
        if (!micStream || micStream.getAudioTracks().every(t => t.readyState === 'ended')) {
          try {
            micStream = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
            });
          } catch (_) {
            // Fallback semplificato per iPadOS / Safari
            micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          }
        }
        gameState.localAudioStream = micStream;
        const track = micStream.getAudioTracks()[0] || null;
        if (track) track.enabled = true;

        await connectAll();
        for (const pc of Object.values(peers)) {
          attachLocalTrackToPeer(pc);
        }
        await renegotiateWithAllPeers();
        unlockAllAudio();

        mySeats.forEach(s => { gameState.micStates[s] = true; });
      } catch (error) {
        micStream = null;
        alert('Microfono non disponibile. Controlla i permessi del browser e usa HTTPS: ' + error.message);
        return;
      }
    } else {
      if (micStream) {
        micStream.getTracks().forEach(track => {
          track.enabled = false;
          track.stop();
        });
        micStream = null;
      }
      gameState.localAudioStream = null;
      for (const pc of Object.values(peers)) {
        attachLocalTrackToPeer(pc);
      }
      mySeats.forEach(s => { gameState.micStates[s] = false; });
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

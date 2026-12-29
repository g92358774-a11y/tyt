const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export function createVoiceClient(socket, onStateChange) {
  let active = false;
  let muted = false;
  let listenOnly = false;
  let myPlayerId = null;
  let localStream = null;
  let audioCtx = null;
  let meterInterval = null;
  let lastSpeaking = false;

  const peers = new Map(); // peerId -> { pc, audioEl, makingOffer }
  const audioContainer = document.createElement('div');
  audioContainer.style.display = 'none';
  document.body.appendChild(audioContainer);

  let voicePeersList = [];
  let speakingPeersList = [];

  function notify() {
    onStateChange({
      active,
      muted: muted || listenOnly,
      listenOnly,
      speaking: lastSpeaking,
      voicePeers: voicePeersList,
      speakingPeers: speakingPeersList,
    });
  }

  function applyTrackMute() {
    if (!localStream) return;
    const enabled = !muted && !listenOnly;
    localStream.getAudioTracks().forEach((t) => {
      t.enabled = enabled;
    });
    if (!enabled && lastSpeaking) {
      lastSpeaking = false;
      socket.emit('voice:speaking', { speaking: false });
    }
    notify();
  }

  function startSpeakingDetector(stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      meterInterval = setInterval(() => {
        if (!active || muted || listenOnly) {
          if (lastSpeaking) {
            lastSpeaking = false;
            socket.emit('voice:speaking', { speaking: false });
            notify();
          }
          return;
        }
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        const speakingNow = avg > 18;
        if (speakingNow !== lastSpeaking) {
          lastSpeaking = speakingNow;
          socket.emit('voice:speaking', { speaking: speakingNow });
          notify();
        }
      }, 150);
    } catch {
      // Speaking indicator optional if Web Audio blocked
    }
  }

  function cleanupPeer(peerId) {
    const entry = peers.get(peerId);
    if (!entry) return;
    try {
      entry.pc.close();
    } catch {
      // ignore
    }
    entry.audioEl.remove();
    peers.delete(peerId);
  }

  async function ensurePeerConnection(peerId, shouldOffer) {
    if (peers.has(peerId)) return peers.get(peerId);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioContainer.appendChild(audioEl);

    const entry = { pc, audioEl, makingOffer: false };
    peers.set(peerId, entry);

    if (localStream) {
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
    }

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        socket.emit('voice:signal', { toPlayerId: peerId, candidate });
      }
    };

    pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        audioEl.srcObject = event.streams[0];
        audioEl.play().catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        cleanupPeer(peerId);
      }
    };

    if (shouldOffer) {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        socket.emit('voice:signal', {
          toPlayerId: peerId,
          description: pc.localDescription,
        });
      } finally {
        entry.makingOffer = false;
      }
    }

    return entry;
  }

  socket.on('voice:peer_joined', async ({ playerId }) => {
    if (!active || !playerId || playerId === myPlayerId) return;
    const initiate = String(myPlayerId) < String(playerId);
    await ensurePeerConnection(playerId, initiate);
  });

  socket.on('voice:peer_left', ({ playerId }) => {
    cleanupPeer(playerId);
  });

  socket.on('voice:status', ({ voicePeers, speakingPeers }) => {
    voicePeersList = voicePeers || [];
    speakingPeersList = speakingPeers || [];
    notify();
  });

  socket.on('voice:signal', async ({ fromPlayerId, description, candidate }) => {
    if (!active || !fromPlayerId) return;
    const entry = await ensurePeerConnection(fromPlayerId, false);
    const { pc } = entry;

    try {
      if (description) {
        const polite = String(myPlayerId) > String(fromPlayerId);
        const offerCollision =
          description.type === 'offer' &&
          (entry.makingOffer || pc.signalingState !== 'stable');
        if (offerCollision && !polite) {
          return;
        }
        await pc.setRemoteDescription(description);
        if (description.type === 'offer') {
          await pc.setLocalDescription();
          socket.emit('voice:signal', {
            toPlayerId: fromPlayerId,
            description: pc.localDescription,
          });
        }
      } else if (candidate) {
        await pc.addIceCandidate(candidate);
      }
    } catch {
      // Ignore transient signaling races
    }
  });

  async function join(playerId) {
    if (active) return { ok: true };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return {
        error: window.isSecureContext
          ? 'Microphone not supported on this browser.'
          : 'Phone mic requires HTTPS (use your public tunnel/cloud URL).',
      };
    }

    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch {
      return { error: 'Microphone permission denied.' };
    }

    myPlayerId = playerId;
    active = true;
    applyTrackMute();
    startSpeakingDetector(localStream);

    return new Promise((resolve) => {
      socket.emit('voice:join', {}, async (res) => {
        if (!res || res.error) {
          leave();
          resolve({ error: res?.error || 'Could not join voice.' });
          return;
        }
        for (const peerId of res.peers || []) {
          const initiate = String(myPlayerId) < String(peerId);
          await ensurePeerConnection(peerId, initiate);
        }
        notify();
        resolve({ ok: true });
      });
    });
  }

  function leave() {
    if (!active && !localStream) return;
    active = false;
    lastSpeaking = false;
    if (meterInterval) {
      clearInterval(meterInterval);
      meterInterval = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    for (const peerId of Array.from(peers.keys())) {
      cleanupPeer(peerId);
    }
    socket.emit('voice:leave');
    voicePeersList = [];
    speakingPeersList = [];
    notify();
  }

  function toggleMute() {
    if (listenOnly) return;
    muted = !muted;
    applyTrackMute();
  }

  function setListenOnly(flag) {
    listenOnly = Boolean(flag);
    applyTrackMute();
  }

  return {
    join,
    leave,
    toggleMute,
    setListenOnly,
    isActive: () => active,
  };
}

const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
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
  let lastConnectionIssue = null;

  // Keep offscreen (not display:none) so mobile browsers don't suspend <audio>
  const audioContainer = document.createElement('div');
  audioContainer.style.cssText =
    'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.appendChild(audioContainer);

  const peers = new Map(); // peerId -> { pc, audioEl, makingOffer, pendingCandidates }
  let voicePeersList = [];
  let speakingPeersList = [];

  function resumeBlockedAudio() {
    for (const entry of peers.values()) {
      if (entry.audioEl.srcObject && entry.audioEl.paused) {
        entry.audioEl.play().catch(() => {});
      }
    }
  }

  document.addEventListener('pointerdown', resumeBlockedAudio, { passive: true });

  function getConnectedPeerCount() {
    let count = 0;
    for (const entry of peers.values()) {
      const s = entry.pc.connectionState || entry.pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') count += 1;
    }
    return count;
  }

  function notify() {
    onStateChange({
      active,
      muted: muted || listenOnly,
      listenOnly,
      speaking: lastSpeaking,
      voicePeers: voicePeersList,
      speakingPeers: speakingPeersList,
      connectedPeers: getConnectedPeerCount(),
      totalOtherPeers: peers.size,
      connectionIssue: lastConnectionIssue,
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
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      meterInterval = setInterval(() => {
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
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
        const speakingNow = avg > 9;
        if (speakingNow !== lastSpeaking) {
          lastSpeaking = speakingNow;
          socket.emit('voice:speaking', { speaking: speakingNow });
          notify();
        }
      }, 140);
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
    entry.audioEl.srcObject = null;
    entry.audioEl.remove();
    peers.delete(peerId);
    notify();
  }

  async function flushCandidates(entry) {
    if (!entry.pc.remoteDescription) return;
    while (entry.pendingCandidates.length > 0) {
      const cand = entry.pendingCandidates.shift();
      try {
        await entry.pc.addIceCandidate(cand);
      } catch {
        // ignore stale candidate
      }
    }
  }

  async function ensurePeerConnection(peerId, shouldOffer) {
    if (peers.has(peerId)) return peers.get(peerId);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioContainer.appendChild(audioEl);

    const entry = {
      pc,
      audioEl,
      makingOffer: false,
      pendingCandidates: [],
    };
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
      const stream =
        event.streams && event.streams[0]
          ? event.streams[0]
          : new MediaStream([event.track]);
      audioEl.srcObject = stream;
      audioEl.play().catch(() => {});
    };

    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'failed') {
        lastConnectionIssue = 'NAT/Firewall blocked direct audio';
        cleanupPeer(peerId);
      } else if (st === 'closed') {
        cleanupPeer(peerId);
      } else {
        if (st === 'connected') lastConnectionIssue = null;
        notify();
      }
    };

    pc.oniceconnectionstatechange = () => {
      const ice = pc.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') {
        lastConnectionIssue = null;
      }
      notify();
    };

    if (shouldOffer) {
      try {
        entry.makingOffer = true;
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        socket.emit('voice:signal', {
          toPlayerId: peerId,
          description: pc.localDescription,
        });
      } catch {
        // ignore transient error
      } finally {
        entry.makingOffer = false;
      }
    }

    notify();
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
        await pc.setRemoteDescription(new RTCSessionDescription(description));
        await flushCandidates(entry);
        if (description.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('voice:signal', {
            toPlayerId: fromPlayerId,
            description: pc.localDescription,
          });
        }
      } else if (candidate) {
        const iceCand = new RTCIceCandidate(candidate);
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(iceCand);
        } else {
          entry.pendingCandidates.push(iceCand);
        }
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
          : 'Phone mic requires HTTPS (open the HTTPS link, not http://).',
      };
    }

    // Create & unlock AudioContext synchronously inside user gesture
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        audioCtx = new AC();
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      }
    } catch {
      audioCtx = null;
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
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
      }
      return { error: 'Microphone permission denied.' };
    }

    myPlayerId = playerId;
    active = true;
    lastConnectionIssue = null;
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
    lastConnectionIssue = null;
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

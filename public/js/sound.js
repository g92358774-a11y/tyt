let audioCtx = null;
let soundEnabled = true;
let narratorEnabled = true;
let cachedVoices = [];

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  const loadVoices = () => {
    cachedVoices = window.speechSynthesis.getVoices() || [];
  };
  loadVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
  window.addEventListener(
    'pointerdown',
    () => {
      getCtx();
      try {
        window.speechSynthesis.resume();
      } catch {
        // ignore
      }
    },
    { once: true, passive: true }
  );
}

function getCtx() {
  if (!soundEnabled) return null;
  if (!audioCtx) {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (AudioContext) audioCtx = new AudioContext();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function setSoundEnabled(enabled) {
  soundEnabled = enabled;
}

export function isSoundEnabled() {
  return soundEnabled;
}

export function setNarratorEnabled(enabled) {
  narratorEnabled = enabled;
  if (!enabled && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function isNarratorEnabled() {
  return narratorEnabled;
}

function pickVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = cachedVoices.length ? cachedVoices : window.speechSynthesis.getVoices() || [];
  return (
    voices.find((v) => v.localService && /^en/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang)) ||
    voices[0] ||
    null
  );
}

export function speakAnnouncement(text) {
  if (!narratorEnabled || !text || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
    const utt = new SpeechSynthesisUtterance(text);
    const voice = pickVoice();
    if (voice) utt.voice = voice;
    utt.rate = 1.03;
    utt.pitch = 0.95;
    utt.volume = 0.95;
    synth.resume();
    synth.speak(utt);
  } catch {
    // Ignore speech synthesis errors on restricted browsers
  }
}

function playTone(freq, duration, type = 'sine', gainVal = 0.12, delay = 0) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(gainVal, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration);
}

export function playCue(kind) {
  if (!soundEnabled) return;
  switch (kind) {
    case 'join':
      playTone(520, 0.12, 'triangle', 0.08);
      break;
    case 'vote_pass':
      playTone(440, 0.14, 'triangle', 0.11, 0);
      playTone(660, 0.24, 'triangle', 0.12, 0.1);
      break;
    case 'vote_fail':
      playTone(260, 0.18, 'sawtooth', 0.08, 0);
      playTone(190, 0.28, 'sawtooth', 0.08, 0.14);
      break;
    case 'policy_liberal':
      playTone(523.25, 0.16, 'sine', 0.12, 0);
      playTone(659.25, 0.22, 'sine', 0.12, 0.1);
      playTone(783.99, 0.3, 'sine', 0.12, 0.2);
      break;
    case 'policy_fascist':
      playTone(145, 0.25, 'sawtooth', 0.13, 0);
      playTone(110, 0.4, 'square', 0.1, 0.12);
      break;
    case 'game_over':
      playTone(392, 0.18, 'triangle', 0.12, 0);
      playTone(523.25, 0.2, 'triangle', 0.12, 0.16);
      playTone(659.25, 0.45, 'triangle', 0.14, 0.32);
      break;
    default:
      break;
  }
}

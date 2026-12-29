import {
  playCue,
  setSoundEnabled,
  isSoundEnabled,
  speakAnnouncement,
  setNarratorEnabled,
  isNarratorEnabled,
} from './sound.js';

const socket = io();

const POWER_META = {
  INVESTIGATE: { icon: '🔍', label: 'Inspect' },
  SPECIAL_ELECTION: { icon: '🗳️', label: 'Election' },
  POLICY_PEEK: { icon: '👁️', label: 'Peek' },
  EXECUTION: { icon: '🔫', label: 'Execute' },
};

const PHASE_LABELS = {
  LOBBY: 'SEATING DELEGATES',
  NOMINATION: 'NOMINATE CHANCELLOR',
  VOTING: 'CAST BALLOTS',
  VOTE_REVEAL: 'BALLOTS REVEALED',
  LEGISLATIVE_PRESIDENT: 'PRESIDENT CHOOSING',
  LEGISLATIVE_CHANCELLOR: 'CHANCELLOR ENACTING',
  LEGISLATIVE_VETO_VOTE: 'VETO PROPOSED',
  EXECUTIVE_POWER: 'EXECUTIVE ACTION',
  GAME_OVER: 'SESSION ENDED',
};

let serverLanOrigin = null;
let publicHttpsUrl = null;
let customOrigin = localStorage.getItem('sc_custom_origin') || '';
let lastRenderedState = null;
let lastRoomCode = null;
let lastHandledEventSeq = 0;
let voicePeersSet = new Set();
let speakingPeersSet = new Set();

// DOM refs
const roomCodeText = document.getElementById('roomCodeText');
const roundPill = document.getElementById('roundPill');
const phaseBannerPill = document.getElementById('phaseBannerPill');
const skipRevealBtn = document.getElementById('skipRevealBtn');
const logToggleBtn = document.getElementById('logToggleBtn');
const narratorToggleBtn = document.getElementById('narratorToggleBtn');
const soundToggleBtn = document.getElementById('soundToggleBtn');
const resetGameBtn = document.getElementById('resetGameBtn');

const tableArena = document.getElementById('tableArena');
const tableRim = document.getElementById('tableRim');
const lobbyCenter = document.getElementById('lobbyCenter');
const boardsCenter = document.getElementById('boardsCenter');
const seatsLayer = document.getElementById('seatsLayer');
const fxLayer = document.getElementById('fxLayer');

const qrFrame = document.getElementById('qrFrame');
const bigRoomCode = document.getElementById('bigRoomCode');
const inviteUrlInput = document.getElementById('inviteUrlInput');
const copyInviteBtn = document.getElementById('copyInviteBtn');
const networkHint = document.getElementById('networkHint');
const customOriginInput = document.getElementById('customOriginInput');
const applyOriginBtn = document.getElementById('applyOriginBtn');

const playerCountText = document.getElementById('playerCountText');
const addBotBtn = document.getElementById('addBotBtn');
const fillBotsBtn = document.getElementById('fillBotsBtn');
const startGameBtn = document.getElementById('startGameBtn');

const gameOverBanner = document.getElementById('gameOverBanner');
const winnerTag = document.getElementById('winnerTag');
const winnerTitle = document.getElementById('winnerTitle');
const winnerReason = document.getElementById('winnerReason');
const playAgainBtn = document.getElementById('playAgainBtn');

const liberalSlots = document.getElementById('liberalSlots');
const fascistSlots = document.getElementById('fascistSlots');
const liberalCountLabel = document.getElementById('liberalCountLabel');
const fascistCountLabel = document.getElementById('fascistCountLabel');
const vetoUnlockedBadge = document.getElementById('vetoUnlockedBadge');

const drawPileEl = document.getElementById('drawPileEl');
const discardPileEl = document.getElementById('discardPileEl');
const drawCountText = document.getElementById('drawCountText');
const discardCountText = document.getElementById('discardCountText');
const voteTallyPill = document.getElementById('voteTallyPill');

const logDrawer = document.getElementById('logDrawer');
const closeLogBtn = document.getElementById('closeLogBtn');
const chronicleList = document.getElementById('chronicleList');

if (customOrigin) customOriginInput.value = customOrigin;

function showToast(msg) {
  const existing = document.querySelector('.toast-banner');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.className = 'toast-banner';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2400);
}

function getEffectiveOrigin() {
  if (customOrigin) return customOrigin.replace(/\/+$/, '');
  if (window.location.protocol === 'https:') return window.location.origin;
  if (publicHttpsUrl) return publicHttpsUrl;
  const isLocal =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if (isLocal && serverLanOrigin) return serverLanOrigin;
  return window.location.origin;
}

async function refreshQrAndInvite(roomCode) {
  if (!roomCode) return;
  const origin = getEffectiveOrigin();
  const joinUrl = `${origin}/join/${roomCode}`;
  inviteUrlInput.value = joinUrl;

  const isLocal =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if (customOrigin) {
    networkHint.textContent = 'Custom URL active — scan or share across countries.';
  } else if (origin.startsWith('https://')) {
    networkHint.textContent = '🔒 HTTPS active — Voice Chat & Cross-Country join ready!';
  } else if (isLocal && serverLanOrigin) {
    networkHint.textContent = 'Starting HTTPS tunnel for Voice Chat… (or use Wi-Fi LAN meanwhile)';
  } else {
    networkHint.textContent = 'Scan QR or share link anywhere.';
  }

  try {
    const res = await fetch(`/api/qr?url=${encodeURIComponent(joinUrl)}`);
    if (res.ok) qrFrame.innerHTML = await res.text();
  } catch {
    qrFrame.textContent = 'QR unavailable';
  }
}

fetch('/api/server-info')
  .then((r) => r.json())
  .then((info) => {
    if (info.lanAddresses && info.lanAddresses.length > 0) {
      serverLanOrigin = `http://${info.lanAddresses[0]}:${info.port}`;
    }
    if (info.publicHttpsUrl) {
      publicHttpsUrl = info.publicHttpsUrl;
    }
    if (lastRoomCode) refreshQrAndInvite(lastRoomCode);
  })
  .catch(() => {});

socket.on('host:public_url', ({ publicHttpsUrl: url }) => {
  if (!url) return;
  publicHttpsUrl = url;
  if (lastRoomCode) refreshQrAndInvite(lastRoomCode);
});

function initHostRoom() {
  const savedRoom = sessionStorage.getItem('sc_host_room');
  const savedToken = sessionStorage.getItem('sc_host_token');

  if (savedRoom && savedToken) {
    socket.emit('host:reconnect', { roomCode: savedRoom, hostToken: savedToken }, (res) => {
      if (res && res.ok) return;
      createNewRoom();
    });
  } else {
    createNewRoom();
  }
}

function createNewRoom() {
  socket.emit('host:create_room', {}, (res) => {
    if (res && res.ok) {
      sessionStorage.setItem('sc_host_room', res.roomCode);
      sessionStorage.setItem('sc_host_token', res.hostToken);
    }
  });
}

socket.on('connect', () => {
  initHostRoom();
});

socket.on('host:state', (state) => {
  playTransitionCues(lastRenderedState, state);
  lastRenderedState = state;

  if (state.roomCode !== lastRoomCode) {
    lastRoomCode = state.roomCode;
    lastHandledEventSeq = state.lastTableEvent?.seq || 0;
    refreshQrAndInvite(state.roomCode);
  }

  renderState(state);
});

socket.on('host:voice_status', ({ voicePeers, speakingPeers }) => {
  voicePeersSet = new Set(voicePeers || []);
  speakingPeersSet = new Set(speakingPeers || []);
  if (lastRenderedState) {
    renderTableSeats(lastRenderedState);
  }
});

window.addEventListener('resize', () => {
  if (lastRenderedState) positionAllSeats(lastRenderedState);
});

function playTransitionCues(prev, next) {
  if (!prev) return;
  if (prev.players.length < next.players.length) playCue('join');

  if (prev.phase === 'LOBBY' && next.phase === 'NOMINATION') {
    const pres = next.players.find((p) => p.id === next.currentPresidentId);
    speakAnnouncement(
      `The session begins. ${pres ? pres.name : 'The President'} is the first Presidential Candidate.`
    );
  } else if (prev.phase !== 'VOTING' && next.phase === 'VOTING') {
    const pres = next.players.find((p) => p.id === next.currentPresidentId);
    const chanc = next.players.find((p) => p.id === next.nominatedChancellorId);
    if (pres && chanc) {
      speakAnnouncement(`${pres.name} nominated ${chanc.name} for Chancellor. Cast your ballots.`);
    }
  } else if (prev.phase !== 'VOTE_REVEAL' && next.phase === 'VOTE_REVEAL' && next.voteResult) {
    playCue(next.voteResult.passed ? 'vote_pass' : 'vote_fail');
    speakAnnouncement(
      next.voteResult.passed
        ? `Vote passed! ${next.voteResult.jaCount} Ja to ${next.voteResult.neinCount} Nein.`
        : `Vote failed! ${next.voteResult.jaCount} Ja to ${next.voteResult.neinCount} Nein.`
    );
  } else if (prev.phase !== 'LEGISLATIVE_VETO_VOTE' && next.phase === 'LEGISLATIVE_VETO_VOTE') {
    speakAnnouncement('A Veto has been proposed!');
  } else if (prev.phase !== 'EXECUTIVE_POWER' && next.phase === 'EXECUTIVE_POWER' && next.pendingPower) {
    const pres = next.players.find((p) => p.id === next.currentPresidentId);
    speakAnnouncement(
      `Executive power unlocked: ${next.pendingPower.replace(/_/g, ' ')} for ${pres ? pres.name : 'the President'}.`
    );
  }

  if (next.liberalPolicies > prev.liberalPolicies) {
    playCue('policy_liberal');
    if (next.phase !== 'GAME_OVER') {
      speakAnnouncement(
        next.lastEnactedPolicy?.fromChaos
          ? `Chaos! A Liberal policy was enacted. ${next.liberalPolicies} of 5.`
          : `A Liberal policy was enacted. ${next.liberalPolicies} of 5.`
      );
    }
  } else if (next.fascistPolicies > prev.fascistPolicies) {
    playCue('policy_fascist');
    if (next.phase !== 'GAME_OVER') {
      speakAnnouncement(
        next.lastEnactedPolicy?.fromChaos
          ? `Chaos! A Fascist policy was enacted. ${next.fascistPolicies} of 6.`
          : `A Fascist policy was enacted. ${next.fascistPolicies} of 6.`
      );
    }
  }

  if (prev.phase !== 'GAME_OVER' && next.phase === 'GAME_OVER') {
    playCue('game_over');
    speakAnnouncement(next.winReason || `${next.winner} victory!`);
  }
}

function renderState(state) {
  roomCodeText.textContent = state.roomCode;
  bigRoomCode.textContent = state.roomCode;

  const isLobby = state.phase === 'LOBBY';
  lobbyCenter.classList.toggle('hidden', !isLobby);
  boardsCenter.classList.toggle('hidden', isLobby);
  resetGameBtn.classList.toggle('hidden', isLobby);
  logToggleBtn.classList.toggle('hidden', isLobby);
  roundPill.classList.toggle('hidden', isLobby);
  skipRevealBtn.classList.toggle('hidden', state.phase !== 'VOTE_REVEAL');

  roundPill.textContent = `Round ${state.round}`;
  phaseBannerPill.textContent = formatPhasePill(state);

  const pendingEnact =
    state.lastTableEvent &&
    state.lastTableEvent.seq > lastHandledEventSeq &&
    state.lastTableEvent.type === 'ENACTED_POLICY'
      ? state.lastTableEvent
      : null;

  if (isLobby) {
    renderLobbyControls(state);
  } else {
    renderBoards(state, pendingEnact);
    renderChronicle(state.plotLog);
  }

  renderTableSeats(state);

  // Run physical card & token animations on new events
  if (state.lastTableEvent && state.lastTableEvent.seq > lastHandledEventSeq) {
    lastHandledEventSeq = state.lastTableEvent.seq;
    requestAnimationFrame(() => triggerTableEventFX(state.lastTableEvent));
  }
}

function formatPhasePill(state) {
  if (state.phase === 'EXECUTIVE_POWER' && state.pendingPower) {
    const meta = POWER_META[state.pendingPower];
    return meta ? `${meta.icon} ${meta.label.toUpperCase()}` : 'EXECUTIVE ACTION';
  }
  if (state.phase === 'VOTE_REVEAL' && state.voteResult) {
    return state.voteResult.passed
      ? `ELECTED (${state.voteResult.jaCount}–${state.voteResult.neinCount})`
      : `REJECTED (${state.voteResult.jaCount}–${state.voteResult.neinCount})`;
  }
  if (state.phase === 'GAME_OVER') {
    return state.winner === 'LIBERAL' ? '🕊️ LIBERAL VICTORY' : '🦅 FASCIST VICTORY';
  }
  return PHASE_LABELS[state.phase] || state.phase;
}

function renderLobbyControls(state) {
  const count = state.players.length;
  playerCountText.textContent = String(count);
  addBotBtn.disabled = count >= 10;
  fillBotsBtn.disabled = count >= 5;
  startGameBtn.disabled = count < 5 || count > 10;
}

function renderBoards(state, pendingEnact = null) {
  const isGameOver = state.phase === 'GAME_OVER';
  gameOverBanner.classList.toggle('hidden', !isGameOver);
  if (isGameOver) {
    const isLib = state.winner === 'LIBERAL';
    gameOverBanner.className = `gameover-overlay ${isLib ? 'liberal' : 'fascist'}`;
    winnerTag.className = `badge ${isLib ? 'badge-liberal' : 'badge-fascist'}`;
    winnerTag.textContent = isLib ? 'LIBERAL VICTORY' : 'FASCIST VICTORY';
    winnerTitle.textContent = isLib ? '🕊️ Democracy Prevails!' : '🦅 Regime Seizes Power!';
    winnerReason.textContent = state.winReason || '';
  }

  // Liberal track
  liberalCountLabel.textContent = `${state.liberalPolicies} / 5`;
  liberalSlots.innerHTML = '';
  for (let i = 0; i < 5; i++) {
    const slot = document.createElement('div');
    const isLandingTarget =
      pendingEnact && pendingEnact.policy === 'LIBERAL' && pendingEnact.slotIndex === i;
    const enacted = i < state.liberalPolicies && !isLandingTarget;
    slot.className = `table-slot ${enacted ? 'enacted-liberal' : ''}`;
    slot.dataset.track = 'LIBERAL';
    slot.dataset.slot = String(i);

    const icon = document.createElement('span');
    icon.className = 's-icon';
    icon.textContent = enacted ? '🕊️' : i === 4 ? '🏆' : String(i + 1);
    const sub = document.createElement('span');
    sub.className = 's-sub';
    sub.textContent = enacted ? 'LAW' : i === 4 ? 'WIN' : '';
    slot.appendChild(icon);
    if (sub.textContent) slot.appendChild(sub);
    liberalSlots.appendChild(slot);
  }

  // Fascist track
  fascistCountLabel.textContent = `${state.fascistPolicies} / 6`;
  vetoUnlockedBadge.classList.toggle('hidden', !state.vetoUnlocked);
  fascistSlots.innerHTML = '';
  for (let i = 0; i < 6; i++) {
    const slot = document.createElement('div');
    const isLandingTarget =
      pendingEnact && pendingEnact.policy === 'FASCIST' && pendingEnact.slotIndex === i;
    const enacted = i < state.fascistPolicies && !isLandingTarget;
    slot.className = `table-slot ${enacted ? 'enacted-fascist' : ''}`;
    slot.dataset.track = 'FASCIST';
    slot.dataset.slot = String(i);

    const powerKey = state.trackPowers[i];
    const meta = powerKey ? POWER_META[powerKey] : null;

    const icon = document.createElement('span');
    icon.className = 's-icon';
    if (enacted) icon.textContent = '🦅';
    else if (i === 5) icon.textContent = '💀';
    else if (meta) icon.textContent = meta.icon;
    else icon.textContent = String(i + 1);

    const sub = document.createElement('span');
    sub.className = 's-sub';
    if (enacted) sub.textContent = 'LAW';
    else if (i === 5) sub.textContent = 'WIN';
    else if (meta) sub.textContent = meta.label;
    else if (i === 2) sub.textContent = 'HITLER';

    slot.appendChild(icon);
    if (sub.textContent) slot.appendChild(sub);
    fascistSlots.appendChild(slot);
  }

  // Deck & Chaos
  drawCountText.textContent = String(state.drawPileCount);
  const drawCardBox = drawPileEl.querySelector('.stack-card');
  drawCardBox.classList.toggle('empty', state.drawPileCount === 0);

  discardCountText.textContent = String(state.discardPileCount);
  const discCardBox = discardPileEl.querySelector('.stack-card');
  discCardBox.classList.toggle('empty', state.discardPileCount === 0);

  for (let p = 1; p <= 3; p++) {
    document.getElementById(`pip${p}`).classList.toggle('active', state.electionTracker >= p);
  }

  if (state.phase === 'VOTE_REVEAL' && state.voteResult) {
    voteTallyPill.classList.remove('hidden');
    voteTallyPill.className = `vote-tally-pill ${state.voteResult.passed ? 'pass' : 'fail'}`;
    voteTallyPill.textContent = `${state.voteResult.jaCount} JA • ${state.voteResult.neinCount} NEIN`;
  } else {
    voteTallyPill.classList.add('hidden');
  }
}

/* Radial Seat Geometry around the Oval Table */
function computeSeatPoint(index, total) {
  const arenaRect = tableArena.getBoundingClientRect();
  const rimRect = tableRim.getBoundingClientRect();

  const cx = arenaRect.width / 2;
  const cy = arenaRect.height / 2;

  const rx = Math.min(rimRect.width / 2 + 52, arenaRect.width / 2 - 74);
  const ry = Math.min(rimRect.height / 2 + 44, arenaRect.height / 2 - 64);

  const count = Math.max(total, 1);
  // Start top-center and place players clockwise around the table
  const angle = -Math.PI / 2 + (index / count) * Math.PI * 2;
  return {
    x: cx + rx * Math.cos(angle),
    y: cy + ry * Math.sin(angle),
  };
}

function positionAllSeats(state) {
  const players = state.players;
  players.forEach((p, idx) => {
    const el = seatsLayer.querySelector(`[data-player-id="${p.id}"]`);
    if (!el) return;
    const pt = computeSeatPoint(idx, players.length);
    el.style.left = `${pt.x}px`;
    el.style.top = `${pt.y}px`;
  });
}

function renderTableSeats(state) {
  const existingMap = new Map();
  seatsLayer.querySelectorAll('.table-seat').forEach((el) => {
    existingMap.set(el.dataset.playerId, el);
  });

  const activeIds = new Set(state.players.map((p) => p.id));
  for (const [id, el] of existingMap.entries()) {
    if (!activeIds.has(id)) el.remove();
  }

  state.players.forEach((p, idx) => {
    let seatEl = existingMap.get(p.id);
    if (!seatEl) {
      seatEl = document.createElement('div');
      seatEl.dataset.playerId = p.id;
      seatsLayer.appendChild(seatEl);
    }

    const isTurnActive =
      (state.phase === 'NOMINATION' && p.isPresident) ||
      (state.phase === 'VOTING' && p.alive && !p.hasVoted) ||
      (state.phase === 'LEGISLATIVE_PRESIDENT' && p.isPresident) ||
      (state.phase === 'LEGISLATIVE_CHANCELLOR' && p.isChancellor) ||
      (state.phase === 'LEGISLATIVE_VETO_VOTE' && p.isPresident) ||
      (state.phase === 'EXECUTIVE_POWER' && p.isPresident);

    const classes = ['table-seat'];
    if (p.isPresident) classes.push('is-president');
    if (p.isChancellor) classes.push('is-chancellor');
    else if (p.isNominatedChancellor) classes.push('is-nominee');
    if (!p.alive) classes.push('dead');
    if (isTurnActive) classes.push('active-turn');
    if (speakingPeersSet.has(p.id)) classes.push('is-speaking');
    seatEl.className = classes.join(' ');

    seatEl.innerHTML = '';

    // Avatar ring
    const ring = document.createElement('div');
    ring.className = 'seat-avatar-ring';

    const flag = document.createElement('span');
    flag.className = 'seat-avatar-flag';
    flag.textContent = p.country || '🌍';
    ring.appendChild(flag);

    if (!p.alive) {
      const deadX = document.createElement('span');
      deadX.className = 'seat-dead-x';
      deadX.textContent = '✕';
      ring.appendChild(deadX);
    }

    if (p.isPresident) {
      const crown = document.createElement('span');
      crown.className = 'seat-role-crown';
      crown.textContent = '🎖️';
      ring.appendChild(crown);
    } else if (p.isChancellor || p.isNominatedChancellor) {
      const sash = document.createElement('span');
      sash.className = 'seat-role-crown';
      sash.style.borderColor = '#69acff';
      sash.textContent = '📜';
      ring.appendChild(sash);
    }

    const conn = document.createElement('span');
    conn.className = `seat-conn ${p.connected || p.isBot ? '' : 'offline'}`;
    ring.appendChild(conn);

    if (voicePeersSet.has(p.id)) {
      const micBadge = document.createElement('span');
      micBadge.className = 'seat-voice-mic';
      micBadge.textContent = speakingPeersSet.has(p.id) ? '🗣️' : '🎙️';
      ring.appendChild(micBadge);
    }

    if (state.phase === 'LOBBY') {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'seat-remove-btn';
      rmBtn.textContent = '✕';
      rmBtn.title = 'Remove';
      rmBtn.addEventListener('click', () => {
        socket.emit('host:remove_player', { playerId: p.id });
      });
      ring.appendChild(rmBtn);
    }

    seatEl.appendChild(ring);

    // Nameplate
    const plate = document.createElement('div');
    plate.className = 'seat-nameplate';
    plate.textContent = p.isBot ? `🤖 ${p.name}` : p.name;
    seatEl.appendChild(plate);

    // Mini role / status tags
    const tags = document.createElement('div');
    tags.className = 'seat-mini-tags';
    if (p.isPresident) tags.appendChild(makeMiniTag('PRES', 'pres'));
    if (p.isChancellor) tags.appendChild(makeMiniTag('CHANC', 'chanc'));
    else if (p.isNominatedChancellor) tags.appendChild(makeMiniTag('NOMINEE', 'chanc'));
    if (p.isTermLimitedPresident || p.isTermLimitedChancellor) {
      tags.appendChild(makeMiniTag('TERM', 'term'));
    }
    if (state.phase === 'GAME_OVER' && p.role) {
      tags.appendChild(makeMiniTag(p.role, p.role === 'LIBERAL' ? 'lib' : 'fasc'));
    }
    if (tags.children.length > 0) seatEl.appendChild(tags);

    // In-hand table props (Ballots / Held Policy Cards)
    const propsRow = document.createElement('div');
    propsRow.className = 'seat-hand-props';

    if (state.phase === 'VOTING' && p.alive) {
      const ballot = document.createElement('div');
      ballot.className = `ballot-prop ${p.hasVoted ? 'voted' : ''}`;
      ballot.textContent = p.hasVoted ? '✉ SEALED' : '…';
      propsRow.appendChild(ballot);
    } else if (state.phase === 'VOTE_REVEAL' && p.revealedVote) {
      const ballot = document.createElement('div');
      ballot.className = `ballot-prop ${p.revealedVote === 'JA' ? 'ja' : 'nein'}`;
      ballot.textContent = p.revealedVote === 'JA' ? 'JA!' : 'NEIN!';
      propsRow.appendChild(ballot);
    } else if (state.phase === 'LEGISLATIVE_PRESIDENT' && p.isPresident) {
      for (let c = 0; c < 3; c++) {
        const card = document.createElement('div');
        card.className = 'mini-policy-prop';
        propsRow.appendChild(card);
      }
    } else if (
      (state.phase === 'LEGISLATIVE_CHANCELLOR' || state.phase === 'LEGISLATIVE_VETO_VOTE') &&
      p.isChancellor
    ) {
      for (let c = 0; c < 2; c++) {
        const card = document.createElement('div');
        card.className = 'mini-policy-prop';
        propsRow.appendChild(card);
      }
    }

    seatEl.appendChild(propsRow);

    const pt = computeSeatPoint(idx, state.players.length);
    seatEl.style.left = `${pt.x}px`;
    seatEl.style.top = `${pt.y}px`;
  });
}

function makeMiniTag(text, cls) {
  const el = document.createElement('span');
  el.className = `mini-tag ${cls}`;
  el.textContent = text;
  return el;
}

/* Physical Card & Token Flight Animations */
function getCenterInArena(el) {
  if (!el) return null;
  const arenaRect = tableArena.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  return {
    x: rect.left - arenaRect.left + rect.width / 2,
    y: rect.top - arenaRect.top + rect.height / 2,
  };
}

function getSeatRingCenter(playerId) {
  if (!playerId) return null;
  const seat = seatsLayer.querySelector(`[data-player-id="${playerId}"] .seat-avatar-ring`);
  return getCenterInArena(seat);
}

function flyCard({ from, to, variant = 'back', icon = '⚖️', duration = 620, delay = 0, scalePeak = 1.25, onLand = null }) {
  if (!from || !to) return;

  const card = document.createElement('div');
  card.className = `flying-card ${variant}`;
  card.textContent = icon;
  card.style.left = `${from.x}px`;
  card.style.top = `${from.y}px`;
  card.style.opacity = '0';
  fxLayer.appendChild(card);

  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2 - 28;

  const anim = card.animate(
    [
      { left: `${from.x}px`, top: `${from.y}px`, transform: 'translate(-50%, -50%) scale(0.75) rotate(-8deg)', opacity: 0.95 },
      { left: `${midX}px`, top: `${midY}px`, transform: `translate(-50%, -50%) scale(${scalePeak}) rotate(4deg)`, opacity: 1, offset: 0.48 },
      { left: `${to.x}px`, top: `${to.y}px`, transform: 'translate(-50%, -50%) scale(0.95) rotate(0deg)', opacity: 0.98 },
    ],
    {
      duration,
      delay,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards',
    }
  );

  anim.onfinish = () => {
    card.remove();
    if (onLand) onLand();
  };
}

function flyToken({ from, to, emoji, duration = 680 }) {
  if (!from || !to) return;
  const tok = document.createElement('div');
  tok.className = 'flying-token';
  tok.textContent = emoji;
  tok.style.left = `${from.x}px`;
  tok.style.top = `${from.y}px`;
  fxLayer.appendChild(tok);

  const anim = tok.animate(
    [
      { left: `${from.x}px`, top: `${from.y}px`, transform: 'translate(-50%, -50%) scale(0.8)', opacity: 1 },
      { left: `${to.x}px`, top: `${to.y}px`, transform: 'translate(-50%, -50%) scale(1.45)', opacity: 1, offset: 0.85 },
      { left: `${to.x}px`, top: `${to.y}px`, transform: 'translate(-50%, -50%) scale(1)', opacity: 0 },
    ],
    { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
  );
  anim.onfinish = () => tok.remove();
}

function shakeTable() {
  tableArena.classList.remove('shake');
  void tableArena.offsetWidth;
  tableArena.classList.add('shake');
}

function triggerTableEventFX(ev) {
  const drawPt = getCenterInArena(drawPileEl);
  const discardPt = getCenterInArena(discardPileEl);
  const presPt = getSeatRingCenter(ev.presidentId);
  const chancPt = getSeatRingCenter(ev.chancellorId);

  if (ev.type === 'DREW_POLICIES') {
    for (let i = 0; i < 3; i++) {
      flyCard({ from: drawPt, to: presPt, delay: i * 110, duration: 540 });
    }
    return;
  }

  if (ev.type === 'PASSED_POLICIES') {
    flyCard({ from: presPt, to: discardPt, duration: 560 });
    for (let i = 0; i < 2; i++) {
      flyCard({ from: presPt, to: chancPt, delay: 90 + i * 110, duration: 580 });
    }
    return;
  }

  if (ev.type === 'ENACTED_POLICY') {
    const isLib = ev.policy === 'LIBERAL';
    const slotEl = document.querySelector(
      `.table-slot[data-track="${ev.policy}"][data-slot="${ev.slotIndex}"]`
    );
    const slotPt = getCenterInArena(slotEl);
    const sourcePt = ev.fromChaos ? drawPt : chancPt || presPt;

    if (!ev.fromChaos && chancPt && discardPt) {
      flyCard({ from: chancPt, to: discardPt, duration: 540 });
    }

    flyCard({
      from: sourcePt,
      to: slotPt,
      variant: isLib ? 'liberal' : 'fascist',
      icon: isLib ? '🕊️' : '🦅',
      duration: 740,
      scalePeak: 1.55,
      onLand: () => {
        if (slotEl) {
          slotEl.className = `table-slot ${isLib ? 'enacted-liberal' : 'enacted-fascist'} slam-pop`;
          slotEl.innerHTML = '';
          const ic = document.createElement('span');
          ic.className = 's-icon';
          ic.textContent = isLib ? '🕊️' : '🦅';
          const lb = document.createElement('span');
          lb.className = 's-sub';
          lb.textContent = 'LAW';
          slotEl.appendChild(ic);
          slotEl.appendChild(lb);
          setTimeout(() => slotEl.classList.remove('slam-pop'), 550);
        }
        shakeTable();
      },
    });
    return;
  }

  if (ev.type === 'VETO_ACCEPTED') {
    flyCard({ from: chancPt, to: discardPt, duration: 540 });
    flyCard({ from: chancPt, to: discardPt, delay: 110, duration: 540 });
    return;
  }

  if (ev.type === 'POWER_USED') {
    const targetPt = getSeatRingCenter(ev.targetId);
    if (ev.power === 'INVESTIGATE') {
      flyToken({ from: presPt, to: targetPt, emoji: '🔍' });
    } else if (ev.power === 'SPECIAL_ELECTION') {
      flyToken({ from: presPt, to: targetPt, emoji: '🎖️' });
    } else if (ev.power === 'EXECUTION') {
      flyToken({ from: presPt, to: targetPt, emoji: '🔫', duration: 600 });
      setTimeout(shakeTable, 420);
    } else if (ev.power === 'POLICY_PEEK') {
      flyCard({ from: drawPt, to: presPt, duration: 480 });
      flyCard({ from: presPt, to: drawPt, delay: 320, duration: 480 });
    }
  }
}

function renderChronicle(log) {
  chronicleList.innerHTML = '';
  log.forEach((entry) => {
    const item = document.createElement('div');
    item.className = `log-item ${entry.type || ''}`;
    item.textContent = entry.round > 0 ? `R${entry.round}: ${entry.message}` : entry.message;
    chronicleList.appendChild(item);
  });
}

// Button handlers
copyInviteBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(inviteUrlInput.value);
    showToast('Invite link copied!');
  } catch {
    inviteUrlInput.select();
    showToast('Copy the link above.');
  }
});

applyOriginBtn.addEventListener('click', () => {
  const val = customOriginInput.value.trim();
  customOrigin = val;
  if (val) localStorage.setItem('sc_custom_origin', val);
  else localStorage.removeItem('sc_custom_origin');
  refreshQrAndInvite(lastRoomCode);
  showToast(val ? 'Public URL updated!' : 'Reset to auto URL.');
});

addBotBtn.addEventListener('click', () => {
  socket.emit('host:add_bot', {}, (res) => {
    if (res?.error) showToast(res.error);
  });
});

fillBotsBtn.addEventListener('click', () => {
  socket.emit('host:fill_bots', {}, (res) => {
    if (res?.error) showToast(res.error);
  });
});

startGameBtn.addEventListener('click', () => {
  socket.emit('host:start_game', {}, (res) => {
    if (res?.error) showToast(res.error);
  });
});

skipRevealBtn.addEventListener('click', () => socket.emit('host:skip_reveal'));
resetGameBtn.addEventListener('click', () => socket.emit('host:reset_game'));
playAgainBtn.addEventListener('click', () => socket.emit('host:reset_game'));

logToggleBtn.addEventListener('click', () => {
  logDrawer.classList.toggle('hidden');
});
closeLogBtn.addEventListener('click', () => {
  logDrawer.classList.add('hidden');
});

narratorToggleBtn.addEventListener('click', () => {
  const next = !isNarratorEnabled();
  setNarratorEnabled(next);
  narratorToggleBtn.textContent = next ? '🗣️ Voice' : '🤫 Muted';
  if (next) speakAnnouncement('Voice announcer enabled.');
});

soundToggleBtn.addEventListener('click', () => {
  const next = !isSoundEnabled();
  setSoundEnabled(next);
  soundToggleBtn.textContent = next ? '🔊' : '🔇';
});

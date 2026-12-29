import { createVoiceClient } from './voiceChat.js';

const socket = io();

const STORAGE_KEY = 'sc_player_session';

const joinView = document.getElementById('joinView');
const controllerView = document.getElementById('controllerView');
const joinForm = document.getElementById('joinForm');
const joinRoomCode = document.getElementById('joinRoomCode');
const joinName = document.getElementById('joinName');
const joinCountry = document.getElementById('joinCountry');
const joinError = document.getElementById('joinError');

const topFlag = document.getElementById('topFlag');
const topName = document.getElementById('topName');
const topStatusBadge = document.getElementById('topStatusBadge');
const topRoomCode = document.getElementById('topRoomCode');
const leaveRoomBtn = document.getElementById('leaveRoomBtn');

const voiceStatusDot = document.getElementById('voiceStatusDot');
const voiceStatusText = document.getElementById('voiceStatusText');
const voiceJoinBtn = document.getElementById('voiceJoinBtn');
const voiceMuteBtn = document.getElementById('voiceMuteBtn');
const voiceLeaveBtn = document.getElementById('voiceLeaveBtn');

const miniPlotStrip = document.getElementById('miniPlotStrip');
const miniLib = document.getElementById('miniLib');
const miniFasc = document.getElementById('miniFasc');
const miniChaos = document.getElementById('miniChaos');

const dossierCard = document.getElementById('dossierCard');
const dossierToggleBtn = document.getElementById('dossierToggleBtn');
const dossierToggleLabel = document.getElementById('dossierToggleLabel');
const dossierEye = document.getElementById('dossierEye');
const dossierBody = document.getElementById('dossierBody');
const roleBanner = document.getElementById('roleBanner');
const roleNameText = document.getElementById('roleNameText');
const rolePartyText = document.getElementById('rolePartyText');
const teammatesBox = document.getElementById('teammatesBox');
const teammatesList = document.getElementById('teammatesList');
const investigationsBox = document.getElementById('investigationsBox');
const investigationsList = document.getElementById('investigationsList');

const actionDeck = document.getElementById('actionDeck');

let dossierRevealed = false;
let currentState = null;
let selectedCardIndex = null;
let selectedExecutionTarget = null;
let lastPhaseKey = '';
let lastInvestigationCount = 0;

const voiceClient = createVoiceClient(socket, (v) => {
  voiceJoinBtn.classList.toggle('hidden', v.active);
  voiceMuteBtn.classList.toggle('hidden', !v.active);
  voiceLeaveBtn.classList.toggle('hidden', !v.active);

  voiceStatusDot.className = 'voice-dot';
  if (v.active) {
    voiceStatusDot.classList.add(v.speaking ? 'speaking' : 'live');
    if (v.connectionIssue) {
      voiceStatusText.textContent = v.connectionIssue;
    } else if (v.listenOnly) {
      voiceStatusText.textContent = `Listen-only (${v.connectedPeers}/${v.totalOtherPeers} audio)`;
    } else if (v.totalOtherPeers === 0) {
      voiceStatusText.textContent = v.speaking ? 'Speaking • Waiting for others' : 'Mic Live • Waiting for others';
    } else if (v.connectedPeers < v.totalOtherPeers) {
      voiceStatusText.textContent = `Connecting audio (${v.connectedPeers}/${v.totalOtherPeers})…`;
    } else {
      voiceStatusText.textContent = `Voice Live (${v.connectedPeers} connected)`;
    }
  } else {
    voiceStatusText.textContent = 'Voice Off';
  }

  voiceMuteBtn.disabled = v.listenOnly;
  voiceMuteBtn.textContent = v.listenOnly
    ? '🔇 Silenced'
    : v.muted
    ? '🔇 Muted'
    : '🎤 Mic On';
  voiceMuteBtn.className = `btn btn-sm ${v.muted || v.listenOnly ? 'btn-danger' : 'btn-success'}`;
});

voiceJoinBtn.addEventListener('click', async () => {
  const pid = currentState?.me?.id;
  if (!pid) return;
  voiceJoinBtn.disabled = true;
  const res = await voiceClient.join(pid);
  voiceJoinBtn.disabled = false;
  if (res?.error) {
    showToast(res.error);
  }
});

voiceMuteBtn.addEventListener('click', () => {
  voiceClient.toggleMute();
});

voiceLeaveBtn.addEventListener('click', () => {
  voiceClient.leave();
});

function showToast(msg) {
  const existing = document.querySelector('.toast-banner');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.className = 'toast-banner';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function getRoomCodeFromUrl() {
  const match = window.location.pathname.match(/\/join\/([A-Za-z0-9]+)/i);
  if (match) return match[1].toUpperCase();
  const params = new URLSearchParams(window.location.search);
  const q = params.get('room');
  return q ? q.toUpperCase() : '';
}

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveSession(session) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

function clearSession() {
  localStorage.removeItem(STORAGE_KEY);
}

const urlRoomCode = getRoomCodeFromUrl();
const savedSession = loadSession();

if (urlRoomCode) {
  joinRoomCode.value = urlRoomCode;
} else if (savedSession?.roomCode) {
  joinRoomCode.value = savedSession.roomCode;
}
if (savedSession?.name) {
  joinName.value = savedSession.name;
}
if (savedSession?.country) {
  joinCountry.value = savedSession.country;
}

function attemptJoin({ roomCode, name, country, secretToken }, isAuto = false) {
  joinError.classList.add('hidden');
  socket.emit(
    'player:join',
    { roomCode, name, country, secretToken },
    (res) => {
      if (!res || res.error) {
        if (isAuto) {
          clearSession();
          return;
        }
        joinError.textContent = res?.error || 'Could not join room.';
        joinError.classList.remove('hidden');
        return;
      }

      saveSession({
        roomCode: res.roomCode,
        playerId: res.playerId,
        secretToken: res.secretToken,
        name,
        country,
      });

      joinView.classList.add('hidden');
      controllerView.classList.remove('hidden');
    }
  );
}

socket.on('connect', () => {
  const sess = loadSession();
  // Auto-reconnect if URL matches saved session or no specific different room was requested
  if (sess && sess.secretToken && (!urlRoomCode || urlRoomCode === sess.roomCode)) {
    attemptJoin(
      {
        roomCode: sess.roomCode,
        name: sess.name,
        country: sess.country,
        secretToken: sess.secretToken,
      },
      true
    );
  }
});

socket.on('player:kicked', ({ reason }) => {
  voiceClient.leave();
  clearSession();
  currentState = null;
  controllerView.classList.add('hidden');
  joinView.classList.remove('hidden');
  showToast(reason || 'Removed from room.');
});

socket.on('player:state', (state) => {
  const phaseKey = `${state.roomCode}:${state.round}:${state.phase}`;
  if (phaseKey !== lastPhaseKey) {
    lastPhaseKey = phaseKey;
    selectedCardIndex = null;
    selectedExecutionTarget = null;
  }

  // Notify player cleanly when they complete an investigation
  const invCount = state.me.investigationsLog?.length || 0;
  if (invCount > lastInvestigationCount && lastInvestigationCount >= 0 && state.phase !== 'LOBBY') {
    const latest = state.me.investigationsLog[invCount - 1];
    if (latest) {
      dossierRevealed = true;
      showToast(`Investigation saved in Dossier: ${latest.targetName} is ${latest.party}`);
    }
  }
  lastInvestigationCount = invCount;

  currentState = state;
  renderPlayerState(state);
});

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const roomCode = joinRoomCode.value.trim().toUpperCase();
  const name = joinName.value.trim();
  const country = joinCountry.value || '🌍';
  const sess = loadSession();
  const secretToken = sess && sess.roomCode === roomCode ? sess.secretToken : null;
  attemptJoin({ roomCode, name, country, secretToken }, false);
});

leaveRoomBtn.addEventListener('click', () => {
  voiceClient.leave();
  clearSession();
  window.location.href = '/join';
});

dossierToggleBtn.addEventListener('click', () => {
  dossierRevealed = !dossierRevealed;
  updateDossierVisibility();
});

function updateDossierVisibility() {
  dossierBody.classList.toggle('hidden', !dossierRevealed);
  dossierToggleLabel.textContent = dossierRevealed
    ? 'Secret Dossier (Tap to Hide)'
    : 'Secret Dossier (Tap to Reveal)';
  dossierEye.textContent = dossierRevealed ? 'Hide' : 'Show';
}

function sendAction(type, payload = {}) {
  socket.emit('player:action', { type, payload }, (res) => {
    if (res?.error) {
      showToast(res.error);
    }
  });
}

function renderPlayerState(state) {
  const { me } = state;

  // Eliminated players become listen-only during active rounds
  const shouldSilence = !me.alive && state.phase !== 'LOBBY' && state.phase !== 'GAME_OVER';
  voiceClient.setListenOnly(shouldSilence);

  topFlag.textContent = me.country || '🌍';
  topName.textContent = me.name;
  topRoomCode.textContent = state.roomCode;

  if (!me.alive) {
    topStatusBadge.textContent = 'Eliminated';
    topStatusBadge.className = 'badge badge-fascist';
    topStatusBadge.classList.remove('hidden');
  } else if (me.isPresident) {
    topStatusBadge.textContent = 'President';
    topStatusBadge.className = 'badge badge-gold';
    topStatusBadge.classList.remove('hidden');
  } else if (me.isChancellor) {
    topStatusBadge.textContent = 'Chancellor';
    topStatusBadge.className = 'badge badge-liberal';
    topStatusBadge.classList.remove('hidden');
  } else {
    topStatusBadge.classList.add('hidden');
  }

  const inLobby = state.phase === 'LOBBY';
  miniPlotStrip.classList.toggle('hidden', inLobby);
  dossierCard.classList.toggle('hidden', inLobby);

  if (!inLobby) {
    miniLib.textContent = `${state.liberalPolicies}/5`;
    miniFasc.textContent = `${state.fascistPolicies}/6`;
    miniChaos.textContent = `${state.electionTracker}/3`;
    renderDossier(me);
  }

  renderActionDeck(state);
}

function renderDossier(me) {
  updateDossierVisibility();

  const roleClass =
    me.role === 'LIBERAL' ? 'liberal' : me.role === 'HITLER' ? 'hitler' : 'fascist';
  roleBanner.className = `role-banner ${roleClass}`;
  roleNameText.textContent =
    me.role === 'HITLER' ? 'SECRET HITLER' : me.role || '---';
  rolePartyText.textContent = `Party Membership: ${me.party || '---'}`;

  if (me.teammates && me.teammates.length > 0) {
    teammatesBox.classList.remove('hidden');
    teammatesList.innerHTML = '';
    me.teammates.forEach((t) => {
      const row = document.createElement('div');
      row.textContent = `${t.country} ${t.name} — ${t.role}`;
      teammatesList.appendChild(row);
    });
  } else {
    teammatesBox.classList.add('hidden');
  }

  if (me.investigationsLog && me.investigationsLog.length > 0) {
    investigationsBox.classList.remove('hidden');
    investigationsList.innerHTML = '';
    me.investigationsLog.forEach((inv) => {
      const row = document.createElement('div');
      row.textContent = `${inv.targetCountry} ${inv.targetName}: Party = ${inv.party}`;
      investigationsList.appendChild(row);
    });
  } else {
    investigationsBox.classList.add('hidden');
  }
}

function renderWaiting(title, subtitle) {
  actionDeck.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'waiting-box';

  const ring = document.createElement('div');
  ring.className = 'pulse-ring';

  const h = document.createElement('h2');
  h.textContent = title;

  const p = document.createElement('p');
  p.className = 'desc';
  p.textContent = subtitle;

  box.appendChild(ring);
  box.appendChild(h);
  box.appendChild(p);
  actionDeck.appendChild(box);
}

function renderActionDeck(state) {
  const { me } = state;

  if (state.phase === 'LOBBY') {
    renderWaiting(
      'Seated in Chamber',
      'Watch the Main Screen! The host will start once 5–10 delegates have joined.'
    );
    return;
  }

  if (state.phase === 'GAME_OVER') {
    actionDeck.innerHTML = '';
    const isLib = state.winner === 'LIBERAL';
    const tag = document.createElement('span');
    tag.className = `badge ${isLib ? 'badge-liberal' : 'badge-fascist'}`;
    tag.style.alignSelf = 'flex-start';
    tag.textContent = isLib ? 'LIBERAL VICTORY' : 'FASCIST VICTORY';

    const h = document.createElement('h2');
    h.textContent = isLib ? '🕊️ Democracy Prevails!' : '🦅 The Regime Triumphs!';

    const p = document.createElement('p');
    p.className = 'desc';
    p.textContent = state.winReason || 'Check the Main Screen for the full role reveal.';

    actionDeck.appendChild(tag);
    actionDeck.appendChild(h);
    actionDeck.appendChild(p);
    return;
  }

  if (!me.alive) {
    renderWaiting(
      'You Were Eliminated',
      'In Secret Hitler, eliminated delegates remain silent and watch the plot unfold on the Main Screen.'
    );
    return;
  }

  if (state.phase === 'NOMINATION') {
    if (!me.isPresident) {
      renderWaiting(
        'Presidential Nomination',
        `${state.currentPresidentName} is selecting a Chancellor candidate. Watch the Main Screen.`
      );
      return;
    }

    actionDeck.innerHTML = '';
    const h = document.createElement('h2');
    h.textContent = 'Nominate a Chancellor';
    const p = document.createElement('p');
    p.className = 'desc';
    p.textContent = 'You are the Presidential Candidate. Choose an eligible delegate below:';

    const list = document.createElement('div');
    list.className = 'target-list';

    state.eligibleChancellors.forEach((cand) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'target-btn';
      btn.innerHTML = '';
      const left = document.createElement('span');
      left.textContent = `${cand.country} ${cand.name}`;
      const right = document.createElement('span');
      right.className = 'badge badge-gold';
      right.textContent = 'Nominate →';
      btn.appendChild(left);
      btn.appendChild(right);
      btn.addEventListener('click', () => {
        sendAction('nominate', { chancellorId: cand.id });
      });
      list.appendChild(btn);
    });

    actionDeck.appendChild(h);
    actionDeck.appendChild(p);
    actionDeck.appendChild(list);
    return;
  }

  if (state.phase === 'VOTING') {
    actionDeck.innerHTML = '';
    const h = document.createElement('h2');
    h.textContent = 'Cast Your Secret Ballot';
    const p = document.createElement('p');
    p.className = 'desc';
    p.textContent = `Proposed Government: President ${state.currentPresidentName} & Chancellor ${state.nominatedChancellorName}.`;

    const pad = document.createElement('div');
    pad.className = 'vote-pad';

    const jaBtn = document.createElement('button');
    jaBtn.type = 'button';
    jaBtn.className = `btn ${me.myVote === 'JA' ? 'btn-success' : 'btn-outline'}`;
    jaBtn.innerHTML = 'JA!<span class="sub">Approve</span>';
    jaBtn.addEventListener('click', () => sendAction('vote', { vote: 'JA' }));

    const neinBtn = document.createElement('button');
    neinBtn.type = 'button';
    neinBtn.className = `btn ${me.myVote === 'NEIN' ? 'btn-danger' : 'btn-outline'}`;
    neinBtn.innerHTML = 'NEIN!<span class="sub">Reject</span>';
    neinBtn.addEventListener('click', () => sendAction('vote', { vote: 'NEIN' }));

    pad.appendChild(jaBtn);
    pad.appendChild(neinBtn);

    actionDeck.appendChild(h);
    actionDeck.appendChild(p);
    actionDeck.appendChild(pad);

    if (me.myVote) {
      const note = document.createElement('p');
      note.className = 'desc';
      note.style.textAlign = 'center';
      note.style.color = 'var(--gold-bright)';
      note.textContent = `Ballot locked (${me.myVote}!). You may change it until all delegates vote.`;
      actionDeck.appendChild(note);
    }
    return;
  }

  if (state.phase === 'VOTE_REVEAL') {
    renderWaiting('Ballots Revealed!', 'Look at the Main Screen to see how Parliament voted.');
    return;
  }

  if (state.phase === 'LEGISLATIVE_PRESIDENT') {
    if (!me.isPresident) {
      renderWaiting(
        'Legislative Session',
        `President ${state.currentPresidentName} is reviewing 3 policy tiles in secret.`
      );
      return;
    }

    renderPolicyPicker({
      title: 'Discard 1 Policy',
      desc: 'You drew 3 policies. Tap 1 tile to DISCARD secretly — the other 2 pass to the Chancellor.',
      cards: state.presidentHand || [],
      confirmLabel: 'Confirm Discard & Pass 2',
      onConfirm: (idx) => sendAction('president_discard', { cardIndex: idx }),
    });
    return;
  }

  if (state.phase === 'LEGISLATIVE_CHANCELLOR') {
    if (!me.isChancellor) {
      renderWaiting(
        'Legislative Session',
        `Chancellor ${state.nominatedChancellorName} is choosing 1 policy to enact.`
      );
      return;
    }

    const canVeto = state.vetoUnlocked && !state.vetoRejectedThisTurn;
    renderPolicyPicker({
      title: 'Enact 1 Policy',
      desc: 'Tap the policy tile you want to ENACT. The other tile is discarded.',
      cards: state.chancellorHand || [],
      confirmLabel: 'Enact Selected Policy',
      onConfirm: (idx) => sendAction('chancellor_enact', { cardIndex: idx }),
      extraAction: canVeto
        ? {
            label: '⚖️ Propose Veto (Discard Both)',
            onClick: () => sendAction('chancellor_veto'),
          }
        : null,
    });
    return;
  }

  if (state.phase === 'LEGISLATIVE_VETO_VOTE') {
    if (!me.isPresident) {
      renderWaiting(
        'Veto Requested!',
        `Chancellor ${state.nominatedChancellorName} proposed a Veto. Waiting for President ${state.currentPresidentName}.`
      );
      return;
    }

    actionDeck.innerHTML = '';
    const h = document.createElement('h2');
    h.textContent = 'Chancellor Requests Veto';
    const p = document.createElement('p');
    p.className = 'desc';
    p.textContent =
      'If you accept, both policies are discarded and the Election Tracker advances by 1.';

    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn btn-gold btn-lg';
    acceptBtn.textContent = '✓ Accept Veto (Discard Both)';
    acceptBtn.addEventListener('click', () =>
      sendAction('president_veto_response', { accept: true })
    );

    const rejectBtn = document.createElement('button');
    rejectBtn.type = 'button';
    rejectBtn.className = 'btn btn-danger btn-lg';
    rejectBtn.textContent = '✕ Reject Veto (Force Enact)';
    rejectBtn.addEventListener('click', () =>
      sendAction('president_veto_response', { accept: false })
    );

    actionDeck.appendChild(h);
    actionDeck.appendChild(p);
    actionDeck.appendChild(acceptBtn);
    actionDeck.appendChild(rejectBtn);
    return;
  }

  if (state.phase === 'EXECUTIVE_POWER') {
    if (!me.isPresident) {
      renderWaiting(
        `Executive Power: ${(state.pendingPower || '').replace(/_/g, ' ')}`,
        `President ${state.currentPresidentName} is performing an executive action on their phone.`
      );
      return;
    }

    renderExecutivePower(state);
  }
}

function renderPolicyPicker({ title, desc, cards, confirmLabel, onConfirm, extraAction }) {
  actionDeck.innerHTML = '';
  const h = document.createElement('h2');
  h.textContent = title;
  const p = document.createElement('p');
  p.className = 'desc';
  p.textContent = desc;

  const hand = document.createElement('div');
  hand.className = 'policy-cards-hand';

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'btn btn-gold btn-lg';
  confirmBtn.textContent = confirmLabel;
  confirmBtn.disabled = selectedCardIndex === null;

  cards.forEach((policy, idx) => {
    const isLib = policy === 'LIBERAL';
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `policy-tile-btn ${isLib ? 'liberal' : 'fascist'} ${
      selectedCardIndex === idx ? 'selected' : ''
    }`;

    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = isLib ? '🕊️' : '🦅';

    const label = document.createElement('span');
    label.textContent = isLib ? 'LIBERAL' : 'FASCIST';

    tile.appendChild(icon);
    tile.appendChild(label);

    tile.addEventListener('click', () => {
      selectedCardIndex = idx;
      [...hand.children].forEach((c, cIdx) => {
        c.classList.toggle('selected', cIdx === idx);
      });
      confirmBtn.disabled = false;
    });

    hand.appendChild(tile);
  });

  confirmBtn.addEventListener('click', () => {
    if (selectedCardIndex !== null) {
      onConfirm(selectedCardIndex);
    }
  });

  actionDeck.appendChild(h);
  actionDeck.appendChild(p);
  actionDeck.appendChild(hand);
  actionDeck.appendChild(confirmBtn);

  if (extraAction) {
    const extraBtn = document.createElement('button');
    extraBtn.type = 'button';
    extraBtn.className = 'btn btn-outline btn-lg';
    extraBtn.textContent = extraAction.label;
    extraBtn.addEventListener('click', extraAction.onClick);
    actionDeck.appendChild(extraBtn);
  }
}

function renderExecutivePower(state) {
  actionDeck.innerHTML = '';
  const power = state.pendingPower;

  if (power === 'POLICY_PEEK') {
    const h = document.createElement('h2');
    h.textContent = '👁️ Policy Peek (Top 3)';
    const p = document.createElement('p');
    p.className = 'desc';
    p.textContent = 'Here are the next 3 policies in the Draw Pile (left = top card):';

    const hand = document.createElement('div');
    hand.className = 'policy-cards-hand';
    (state.peekCards || []).forEach((policy, idx) => {
      const isLib = policy === 'LIBERAL';
      const tile = document.createElement('div');
      tile.className = `policy-tile-btn ${isLib ? 'liberal' : 'fascist'}`;
      tile.style.cursor = 'default';
      tile.innerHTML = `<span class="icon">${isLib ? '🕊️' : '🦅'}</span><span>#${idx + 1} ${policy}</span>`;
      hand.appendChild(tile);
    });

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'btn btn-gold btn-lg';
    doneBtn.textContent = 'Done Peeking →';
    doneBtn.addEventListener('click', () => sendAction('use_power'));

    actionDeck.appendChild(h);
    actionDeck.appendChild(p);
    actionDeck.appendChild(hand);
    actionDeck.appendChild(doneBtn);
    return;
  }

  const meta = {
    INVESTIGATE: {
      title: '🔍 Investigate Loyalty',
      desc: 'Select a delegate to privately inspect their Party Membership (Liberal or Fascist).',
      btn: 'Investigate →',
    },
    SPECIAL_ELECTION: {
      title: '🗳️ Special Election',
      desc: 'Pick any other alive delegate to immediately become the next Presidential Candidate.',
      btn: 'Appoint →',
    },
    EXECUTION: {
      title: '🔫 Execution',
      desc: 'Select a delegate to eliminate. If you execute Hitler, Liberals win immediately!',
      btn: 'Target',
    },
  }[power];

  const h = document.createElement('h2');
  h.textContent = meta.title;
  const p = document.createElement('p');
  p.className = 'desc';
  p.textContent = meta.desc;

  const list = document.createElement('div');
  list.className = 'target-list';

  (state.eligiblePowerTargets || []).forEach((t) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'target-btn';
    if (power === 'EXECUTION' && selectedExecutionTarget?.id === t.id) {
      btn.style.borderColor = 'var(--danger)';
      btn.style.background = 'rgba(217, 56, 58, 0.2)';
    }

    const left = document.createElement('span');
    left.textContent = `${t.country} ${t.name}`;
    const right = document.createElement('span');
    right.className = `badge ${power === 'EXECUTION' ? 'badge-fascist' : 'badge-gold'}`;
    right.textContent = meta.btn;
    btn.appendChild(left);
    btn.appendChild(right);

    btn.addEventListener('click', () => {
      if (power === 'EXECUTION') {
        selectedExecutionTarget = t;
        renderExecutivePower(state);
      } else {
        sendAction('use_power', { targetId: t.id });
      }
    });

    list.appendChild(btn);
  });

  actionDeck.appendChild(h);
  actionDeck.appendChild(p);
  actionDeck.appendChild(list);

  if (power === 'EXECUTION' && selectedExecutionTarget) {
    const confirmExec = document.createElement('button');
    confirmExec.type = 'button';
    confirmExec.className = 'btn btn-danger btn-lg';
    confirmExec.textContent = `💀 Confirm Execute ${selectedExecutionTarget.name}`;
    confirmExec.addEventListener('click', () => {
      sendAction('use_power', { targetId: selectedExecutionTarget.id });
    });
    actionDeck.appendChild(confirmExec);
  }
}

import crypto from 'node:crypto';

export const PHASES = {
  LOBBY: 'LOBBY',
  NOMINATION: 'NOMINATION',
  VOTING: 'VOTING',
  VOTE_REVEAL: 'VOTE_REVEAL',
  LEGISLATIVE_PRESIDENT: 'LEGISLATIVE_PRESIDENT',
  LEGISLATIVE_CHANCELLOR: 'LEGISLATIVE_CHANCELLOR',
  LEGISLATIVE_VETO_VOTE: 'LEGISLATIVE_VETO_VOTE',
  EXECUTIVE_POWER: 'EXECUTIVE_POWER',
  GAME_OVER: 'GAME_OVER',
};

export const ROLES = {
  LIBERAL: 'LIBERAL',
  FASCIST: 'FASCIST',
  HITLER: 'HITLER',
};

export const PARTIES = {
  LIBERAL: 'LIBERAL',
  FASCIST: 'FASCIST',
};

export const POWERS = {
  NONE: null,
  INVESTIGATE: 'INVESTIGATE',
  SPECIAL_ELECTION: 'SPECIAL_ELECTION',
  POLICY_PEEK: 'POLICY_PEEK',
  EXECUTION: 'EXECUTION',
};

export const ROLE_DISTRIBUTION = {
  5: { liberals: 3, fascists: 1, hitler: 1 },
  6: { liberals: 4, fascists: 1, hitler: 1 },
  7: { liberals: 4, fascists: 2, hitler: 1 },
  8: { liberals: 5, fascists: 2, hitler: 1 },
  9: { liberals: 5, fascists: 3, hitler: 1 },
  10: { liberals: 6, fascists: 3, hitler: 1 },
};

// Track powers indexed by fascistPolicies count (1..6 -> index 0..5)
export function getTrackPowers(playerCount) {
  if (playerCount <= 6) {
    return [null, null, POWERS.POLICY_PEEK, POWERS.EXECUTION, POWERS.EXECUTION, null];
  }
  if (playerCount <= 8) {
    return [null, POWERS.INVESTIGATE, POWERS.SPECIAL_ELECTION, POWERS.EXECUTION, POWERS.EXECUTION, null];
  }
  return [POWERS.INVESTIGATE, POWERS.INVESTIGATE, POWERS.SPECIAL_ELECTION, POWERS.EXECUTION, POWERS.EXECUTION, null];
}

export function shuffle(array, rng = Math.random) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function createDeck(rng = Math.random) {
  const deck = [
    ...Array(6).fill(PARTIES.LIBERAL),
    ...Array(11).fill(PARTIES.FASCIST),
  ];
  return shuffle(deck, rng);
}

function addLog(game, message, type = 'info') {
  game.plotLog.unshift({
    id: crypto.randomUUID(),
    round: game.round,
    message,
    type,
    timestamp: Date.now(),
  });
  if (game.plotLog.length > 60) {
    game.plotLog.length = 60;
  }
}

function emitTableEvent(game, type, payload = {}) {
  game.eventSeq = (game.eventSeq || 0) + 1;
  game.lastTableEvent = {
    seq: game.eventSeq,
    type,
    ...payload,
  };
}

export function createGameRoom(roomCode, hostToken = crypto.randomUUID()) {
  return {
    roomCode,
    hostToken,
    phase: PHASES.LOBBY,
    round: 0,
    players: [],
    liberalPolicies: 0,
    fascistPolicies: 0,
    electionTracker: 0,
    drawPile: [],
    discardPile: [],
    trackPowers: getTrackPowers(5),
    currentPresidentIndex: 0,
    regularPresidentIndex: 0,
    specialElectionPendingReturnIndex: null,
    nominatedChancellorId: null,
    lastElectedPresidentId: null,
    lastElectedChancellorId: null,
    votes: {},
    voteResult: null,
    presidentHand: [],
    chancellorHand: [],
    pendingPower: null,
    pendingPeekCards: null,
    vetoRejectedThisTurn: false,
    lastEnactedPolicy: null,
    eventSeq: 0,
    lastTableEvent: null,
    winner: null,
    winReason: null,
    plotLog: [],
  };
}

export function addOrReconnectPlayer(game, { name, country = '🌍', secretToken = null, isBot = false }) {
  const trimmedName = String(name || '').trim().slice(0, 18);
  if (!trimmedName) {
    return { error: 'Please enter a player name.' };
  }

  // Reconnect by secretToken at any phase
  if (secretToken) {
    const existing = game.players.find((p) => p.secretToken === secretToken);
    if (existing) {
      existing.connected = true;
      return { player: existing, reconnected: true };
    }
  }

  if (game.phase !== PHASES.LOBBY) {
    return { error: 'This game has already started. Rejoin from your original device browser to reconnect.' };
  }

  if (game.players.length >= 10) {
    return { error: 'Room is full (maximum 10 players).' };
  }

  const duplicate = game.players.some(
    (p) => p.name.toLowerCase() === trimmedName.toLowerCase()
  );
  if (duplicate) {
    return { error: 'That name is already taken in this room.' };
  }

  const player = {
    id: crypto.randomUUID(),
    secretToken: secretToken || crypto.randomUUID(),
    name: trimmedName,
    country: country || '🌍',
    isBot,
    connected: true,
    alive: true,
    seatIndex: game.players.length,
    role: null,
    party: null,
    investigated: false,
    investigationsLog: [],
  };

  game.players.push(player);
  addLog(game, `${player.country} ${player.name} joined the chamber.`, 'join');
  return { player, reconnected: false };
}

export function removeLobbyPlayer(game, playerId) {
  if (game.phase !== PHASES.LOBBY) {
    return { error: 'Cannot remove players once the game has started.' };
  }
  const idx = game.players.findIndex((p) => p.id === playerId);
  if (idx === -1) {
    return { error: 'Player not found.' };
  }
  const [removed] = game.players.splice(idx, 1);
  game.players.forEach((p, i) => {
    p.seatIndex = i;
  });
  addLog(game, `${removed.name} left the lobby.`, 'info');
  return { ok: true };
}

export function startGame(game, rng = Math.random) {
  if (game.phase !== PHASES.LOBBY) {
    return { error: 'Game has already started.' };
  }
  const count = game.players.length;
  if (count < 5 || count > 10) {
    return { error: 'Need 5 to 10 players to start.' };
  }

  const dist = ROLE_DISTRIBUTION[count];
  const rolePool = shuffle(
    [
      ...Array(dist.liberals).fill(ROLES.LIBERAL),
      ...Array(dist.fascists).fill(ROLES.FASCIST),
      ROLES.HITLER,
    ],
    rng
  );

  game.players.forEach((p, idx) => {
    const role = rolePool[idx];
    p.role = role;
    p.party = role === ROLES.LIBERAL ? PARTIES.LIBERAL : PARTIES.FASCIST;
    p.alive = true;
    p.investigated = false;
    p.investigationsLog = [];
    p.seatIndex = idx;
  });

  game.round = 1;
  game.liberalPolicies = 0;
  game.fascistPolicies = 0;
  game.electionTracker = 0;
  game.drawPile = createDeck(rng);
  game.discardPile = [];
  game.trackPowers = getTrackPowers(count);
  game.currentPresidentIndex = Math.floor(rng() * count);
  game.regularPresidentIndex = game.currentPresidentIndex;
  game.specialElectionPendingReturnIndex = null;
  game.nominatedChancellorId = null;
  game.lastElectedPresidentId = null;
  game.lastElectedChancellorId = null;
  game.votes = {};
  game.voteResult = null;
  game.presidentHand = [];
  game.chancellorHand = [];
  game.pendingPower = null;
  game.pendingPeekCards = null;
  game.vetoRejectedThisTurn = false;
  game.lastEnactedPolicy = null;
  game.lastTableEvent = null;
  game.winner = null;
  game.winReason = null;
  game.plotLog = [];

  game.phase = PHASES.NOMINATION;
  const pres = game.players[game.currentPresidentIndex];
  addLog(game, `Secret dossiers distributed to ${count} delegates.`, 'system');
  addLog(game, `Round 1 begins. ${pres.country} ${pres.name} is Presidential Candidate.`, 'election');
  return { ok: true };
}

export function resetToLobby(game) {
  game.phase = PHASES.LOBBY;
  game.round = 0;
  game.liberalPolicies = 0;
  game.fascistPolicies = 0;
  game.electionTracker = 0;
  game.drawPile = [];
  game.discardPile = [];
  game.nominatedChancellorId = null;
  game.lastElectedPresidentId = null;
  game.lastElectedChancellorId = null;
  game.specialElectionPendingReturnIndex = null;
  game.votes = {};
  game.voteResult = null;
  game.presidentHand = [];
  game.chancellorHand = [];
  game.pendingPower = null;
  game.pendingPeekCards = null;
  game.vetoRejectedThisTurn = false;
  game.lastEnactedPolicy = null;
  game.lastTableEvent = null;
  game.winner = null;
  game.winReason = null;
  game.plotLog = [];
  game.players.forEach((p) => {
    p.alive = true;
    p.role = null;
    p.party = null;
    p.investigated = false;
    p.investigationsLog = [];
  });
  addLog(game, 'Returned to the lobby for a new session.', 'system');
  return { ok: true };
}

export function getAlivePlayers(game) {
  return game.players.filter((p) => p.alive);
}

export function getCurrentPresident(game) {
  return game.players[game.currentPresidentIndex] || null;
}

export function isEligibleChancellor(game, candidateId) {
  const pres = getCurrentPresident(game);
  const candidate = game.players.find((p) => p.id === candidateId);
  if (!candidate || !candidate.alive || !pres) return false;
  if (candidate.id === pres.id) return false;
  if (candidate.id === game.lastElectedChancellorId) return false;

  const aliveCount = getAlivePlayers(game).length;
  // With >5 alive players, the last elected President is also term-limited.
  if (aliveCount > 5 && candidate.id === game.lastElectedPresidentId) {
    return false;
  }
  return true;
}

export function getEligibleChancellors(game) {
  return game.players.filter((p) => isEligibleChancellor(game, p.id));
}

function ensureDeckHasAtLeastThree(game, rng = Math.random) {
  if (game.drawPile.length < 3) {
    game.drawPile = shuffle([...game.drawPile, ...game.discardPile], rng);
    game.discardPile = [];
    addLog(game, 'Policy deck reshuffled from discard pile.', 'system');
  }
}

function nextAliveIndexFrom(game, startIndex) {
  const total = game.players.length;
  for (let offset = 1; offset <= total; offset++) {
    const idx = (startIndex + offset) % total;
    if (game.players[idx].alive) {
      return idx;
    }
  }
  return startIndex;
}

function advancePresidency(game) {
  game.round += 1;
  game.nominatedChancellorId = null;
  game.votes = {};
  game.vetoRejectedThisTurn = false;
  game.pendingPower = null;
  game.pendingPeekCards = null;

  if (game.specialElectionPendingReturnIndex !== null) {
    // Return to the next alive player after the President who called the Special Election
    const originIdx = game.specialElectionPendingReturnIndex;
    game.specialElectionPendingReturnIndex = null;
    game.currentPresidentIndex = nextAliveIndexFrom(game, originIdx);
  } else {
    game.currentPresidentIndex = nextAliveIndexFrom(game, game.currentPresidentIndex);
  }

  game.regularPresidentIndex = game.currentPresidentIndex;
  game.phase = PHASES.NOMINATION;
  const pres = getCurrentPresident(game);
  addLog(game, `Round ${game.round}: ${pres.country} ${pres.name} is Presidential Candidate.`, 'election');
}

function checkWinByPolicies(game) {
  if (game.liberalPolicies >= 5) {
    game.phase = PHASES.GAME_OVER;
    game.winner = PARTIES.LIBERAL;
    game.winReason = '5 Liberal Policies enacted! Democracy prevails.';
    addLog(game, game.winReason, 'win_liberal');
    return true;
  }
  if (game.fascistPolicies >= 6) {
    game.phase = PHASES.GAME_OVER;
    game.winner = PARTIES.FASCIST;
    game.winReason = '6 Fascist Policies enacted! The regime seizes total control.';
    addLog(game, game.winReason, 'win_fascist');
    return true;
  }
  return false;
}

function enactPolicy(game, policy, { fromChaos = false, chancellorId = null, presidentId = null, rng = Math.random } = {}) {
  game.lastEnactedPolicy = { policy, fromChaos, round: game.round };

  if (policy === PARTIES.LIBERAL) {
    game.liberalPolicies += 1;
    emitTableEvent(game, 'ENACTED_POLICY', {
      policy,
      slotIndex: game.liberalPolicies - 1,
      fromChaos,
      chancellorId,
      presidentId,
    });
    addLog(
      game,
      fromChaos
        ? `CHAOS! Top policy flipped: a LIBERAL Policy was enacted (${game.liberalPolicies}/5).`
        : `A LIBERAL Policy was enacted (${game.liberalPolicies}/5).`,
      'policy_liberal'
    );
  } else {
    game.fascistPolicies += 1;
    emitTableEvent(game, 'ENACTED_POLICY', {
      policy,
      slotIndex: game.fascistPolicies - 1,
      fromChaos,
      chancellorId,
      presidentId,
    });
    addLog(
      game,
      fromChaos
        ? `CHAOS! Top policy flipped: a FASCIST Policy was enacted (${game.fascistPolicies}/6).`
        : `A FASCIST Policy was enacted (${game.fascistPolicies}/6).`,
      'policy_fascist'
    );
  }

  ensureDeckHasAtLeastThree(game, rng);

  if (checkWinByPolicies(game)) {
    return;
  }

  // Executive powers only trigger on non-chaos Fascist policies
  if (!fromChaos && policy === PARTIES.FASCIST) {
    const power = game.trackPowers[game.fascistPolicies - 1];
    if (power) {
      // Edge case: If INVESTIGATE is triggered but no un-investigated alive targets exist, skip power
      if (power === POWERS.INVESTIGATE) {
        const pres = getCurrentPresident(game);
        const targets = getAlivePlayers(game).filter((p) => p.id !== pres.id && !p.investigated);
        if (targets.length === 0) {
          addLog(game, 'No uninvestigated delegates remain — Investigation skipped.', 'power');
          advancePresidency(game);
          return;
        }
      }

      game.pendingPower = power;
      game.phase = PHASES.EXECUTIVE_POWER;
      const pres = getCurrentPresident(game);
      if (power === POWERS.POLICY_PEEK) {
        ensureDeckHasAtLeastThree(game, rng);
        game.pendingPeekCards = game.drawPile.slice(0, 3);
      }
      addLog(
        game,
        `Executive Power unlocked: ${pres.name} must perform ${power.replace('_', ' ')}!`,
        'power'
      );
      return;
    }
  }

  advancePresidency(game);
}

function triggerChaos(game, rng = Math.random) {
  game.electionTracker = 0;
  game.lastElectedPresidentId = null;
  game.lastElectedChancellorId = null;
  addLog(game, 'Election Tracker reached 3! The populace erupts in CHAOS — term limits cleared!', 'chaos');

  if (game.drawPile.length === 0) {
    ensureDeckHasAtLeastThree(game, rng);
  }
  const topPolicy = game.drawPile.shift();
  enactPolicy(game, topPolicy, { fromChaos: true, rng });
}

export function nominateChancellor(game, presidentId, chancellorId) {
  if (game.phase !== PHASES.NOMINATION) {
    return { error: 'Not in nomination phase.' };
  }
  const pres = getCurrentPresident(game);
  if (!pres || pres.id !== presidentId) {
    return { error: 'Only the current Presidential Candidate can nominate.' };
  }
  if (!isEligibleChancellor(game, chancellorId)) {
    return { error: 'That player is not eligible to be Chancellor.' };
  }

  const nominee = game.players.find((p) => p.id === chancellorId);
  game.nominatedChancellorId = chancellorId;
  game.votes = {};
  game.voteResult = null;
  game.phase = PHASES.VOTING;
  addLog(game, `${pres.name} nominated ${nominee.name} for Chancellor. Parliament votes!`, 'election');
  return { ok: true };
}

export function submitVote(game, playerId, vote) {
  if (game.phase !== PHASES.VOTING) {
    return { error: 'Not in voting phase.' };
  }
  const player = game.players.find((p) => p.id === playerId);
  if (!player || !player.alive) {
    return { error: 'Only alive players can vote.' };
  }
  if (vote !== 'JA' && vote !== 'NEIN') {
    return { error: 'Vote must be JA or NEIN.' };
  }

  game.votes[playerId] = vote;

  const alive = getAlivePlayers(game);
  const allVoted = alive.every((p) => game.votes[p.id] === 'JA' || game.votes[p.id] === 'NEIN');
  if (!allVoted) {
    return { ok: true, allVoted: false };
  }

  let jaCount = 0;
  let neinCount = 0;
  const ballotMap = {};
  for (const p of alive) {
    const v = game.votes[p.id];
    ballotMap[p.id] = v;
    if (v === 'JA') jaCount += 1;
    else neinCount += 1;
  }

  const passed = jaCount > neinCount;
  const pres = getCurrentPresident(game);
  const chanc = game.players.find((p) => p.id === game.nominatedChancellorId);

  game.voteResult = {
    passed,
    jaCount,
    neinCount,
    ballots: ballotMap,
    presidentId: pres.id,
    presidentName: pres.name,
    chancellorId: chanc.id,
    chancellorName: chanc.name,
  };

  game.phase = PHASES.VOTE_REVEAL;

  if (passed) {
    addLog(
      game,
      `Ballot PASSED (${jaCount} JA - ${neinCount} NEIN)! ${pres.name} & ${chanc.name} elected.`,
      'vote_pass'
    );
  } else {
    addLog(
      game,
      `Ballot FAILED (${jaCount} JA - ${neinCount} NEIN). Election Tracker advances.`,
      'vote_fail'
    );
  }

  return { ok: true, allVoted: true, passed };
}

export function resolveVoteReveal(game, rng = Math.random) {
  if (game.phase !== PHASES.VOTE_REVEAL || !game.voteResult) {
    return { error: 'Not in vote reveal phase.' };
  }

  if (game.voteResult.passed) {
    const pres = getCurrentPresident(game);
    const chanc = game.players.find((p) => p.id === game.nominatedChancellorId);

    // Hitler elected Chancellor with >= 3 Fascist policies enacted => Immediate Fascist Victory!
    if (game.fascistPolicies >= 3 && chanc.role === ROLES.HITLER) {
      game.phase = PHASES.GAME_OVER;
      game.winner = PARTIES.FASCIST;
      game.winReason = `${chanc.name} (Hitler) was elected Chancellor with ${game.fascistPolicies} Fascist policies enacted!`;
      addLog(game, game.winReason, 'win_fascist');
      return { ok: true, gameOver: true };
    }

    if (game.fascistPolicies >= 3) {
      addLog(game, `${chanc.name} confirmed NOT Hitler — Legislative Session begins.`, 'system');
    }

    game.lastElectedPresidentId = pres.id;
    game.lastElectedChancellorId = chanc.id;
    game.electionTracker = 0;

    ensureDeckHasAtLeastThree(game, rng);
    game.presidentHand = [game.drawPile.shift(), game.drawPile.shift(), game.drawPile.shift()];
    game.chancellorHand = [];
    game.vetoRejectedThisTurn = false;
    game.phase = PHASES.LEGISLATIVE_PRESIDENT;
    emitTableEvent(game, 'DREW_POLICIES', { presidentId: pres.id, count: 3 });
    addLog(game, `President ${pres.name} drew 3 policies in secret.`, 'legislative');
    return { ok: true };
  }

  // Failed election
  game.electionTracker += 1;
  if (game.electionTracker >= 3) {
    triggerChaos(game, rng);
    return { ok: true, chaos: true };
  }

  advancePresidency(game);
  return { ok: true };
}

export function presidentDiscardPolicy(game, presidentId, cardIndex) {
  if (game.phase !== PHASES.LEGISLATIVE_PRESIDENT) {
    return { error: 'Not in President legislative phase.' };
  }
  const pres = getCurrentPresident(game);
  if (!pres || pres.id !== presidentId) {
    return { error: 'Only the current President can discard a policy.' };
  }
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= game.presidentHand.length) {
    return { error: 'Invalid policy selection.' };
  }

  const discarded = game.presidentHand.splice(cardIndex, 1)[0];
  game.discardPile.push(discarded);
  game.chancellorHand = [...game.presidentHand];
  game.presidentHand = [];
  game.phase = PHASES.LEGISLATIVE_CHANCELLOR;

  const chanc = game.players.find((p) => p.id === game.nominatedChancellorId);
  emitTableEvent(game, 'PASSED_POLICIES', {
    presidentId: pres.id,
    chancellorId: chanc.id,
    count: 2,
  });
  addLog(game, `President ${pres.name} passed 2 policies to Chancellor ${chanc.name}.`, 'legislative');
  return { ok: true };
}

export function chancellorEnactPolicy(game, chancellorId, cardIndex, rng = Math.random) {
  if (game.phase !== PHASES.LEGISLATIVE_CHANCELLOR) {
    return { error: 'Not in Chancellor legislative phase.' };
  }
  if (game.nominatedChancellorId !== chancellorId) {
    return { error: 'Only the elected Chancellor can enact a policy.' };
  }
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= game.chancellorHand.length) {
    return { error: 'Invalid policy selection.' };
  }

  const enacted = game.chancellorHand.splice(cardIndex, 1)[0];
  const discarded = game.chancellorHand.pop();
  if (discarded) {
    game.discardPile.push(discarded);
  }
  game.chancellorHand = [];

  const pres = getCurrentPresident(game);
  enactPolicy(game, enacted, {
    fromChaos: false,
    chancellorId,
    presidentId: pres ? pres.id : null,
    rng,
  });
  return { ok: true, enacted };
}

export function chancellorProposeVeto(game, chancellorId) {
  if (game.phase !== PHASES.LEGISLATIVE_CHANCELLOR) {
    return { error: 'Not in Chancellor legislative phase.' };
  }
  if (game.nominatedChancellorId !== chancellorId) {
    return { error: 'Only the elected Chancellor can propose a veto.' };
  }
  if (game.fascistPolicies < 5) {
    return { error: 'Veto power is not unlocked until 5 Fascist policies are enacted.' };
  }
  if (game.vetoRejectedThisTurn) {
    return { error: 'Veto was already rejected this turn; you must enact a policy.' };
  }

  game.phase = PHASES.LEGISLATIVE_VETO_VOTE;
  const chanc = game.players.find((p) => p.id === chancellorId);
  addLog(game, `Chancellor ${chanc.name} requested a VETO! Awaiting President's consent.`, 'veto');
  return { ok: true };
}

export function presidentRespondVeto(game, presidentId, accept, rng = Math.random) {
  if (game.phase !== PHASES.LEGISLATIVE_VETO_VOTE) {
    return { error: 'Not awaiting veto decision.' };
  }
  const pres = getCurrentPresident(game);
  if (!pres || pres.id !== presidentId) {
    return { error: 'Only the current President can respond to a veto.' };
  }

  if (!accept) {
    game.vetoRejectedThisTurn = true;
    game.phase = PHASES.LEGISLATIVE_CHANCELLOR;
    emitTableEvent(game, 'VETO_REJECTED', { presidentId: pres.id, chancellorId: game.nominatedChancellorId });
    addLog(game, `President ${pres.name} REJECTED the veto! Chancellor must enact a policy.`, 'veto');
    return { ok: true, accepted: false };
  }

  // Veto accepted: discard remaining 2 cards, advance election tracker
  const vetoChancId = game.nominatedChancellorId;
  game.discardPile.push(...game.chancellorHand);
  game.chancellorHand = [];
  ensureDeckHasAtLeastThree(game, rng);

  game.electionTracker += 1;
  emitTableEvent(game, 'VETO_ACCEPTED', { presidentId: pres.id, chancellorId: vetoChancId });
  addLog(game, `President ${pres.name} ACCEPTED the veto! Both cards discarded; Election Tracker at ${game.electionTracker}/3.`, 'veto');

  if (game.electionTracker >= 3) {
    triggerChaos(game, rng);
    return { ok: true, accepted: true, chaos: true };
  }

  advancePresidency(game);
  return { ok: true, accepted: true };
}

export function getEligiblePowerTargets(game) {
  const pres = getCurrentPresident(game);
  if (!pres || game.phase !== PHASES.EXECUTIVE_POWER) return [];

  if (game.pendingPower === POWERS.INVESTIGATE) {
    return getAlivePlayers(game).filter((p) => p.id !== pres.id && !p.investigated);
  }
  if (game.pendingPower === POWERS.SPECIAL_ELECTION || game.pendingPower === POWERS.EXECUTION) {
    return getAlivePlayers(game).filter((p) => p.id !== pres.id);
  }
  return [];
}

export function executePresidentialPower(game, presidentId, payload = {}, rng = Math.random) {
  if (game.phase !== PHASES.EXECUTIVE_POWER) {
    return { error: 'No executive power is currently active.' };
  }
  const pres = getCurrentPresident(game);
  if (!pres || pres.id !== presidentId) {
    return { error: 'Only the current President can use this executive power.' };
  }

  const power = game.pendingPower;
  if (power === POWERS.POLICY_PEEK) {
    game.pendingPeekCards = null;
    emitTableEvent(game, 'POWER_USED', { power, presidentId: pres.id, targetId: null });
    addLog(game, `President ${pres.name} finished inspecting the top 3 policy tiles.`, 'power');
    advancePresidency(game);
    return { ok: true, power };
  }

  const { targetId } = payload;
  const eligible = getEligiblePowerTargets(game);
  const target = eligible.find((p) => p.id === targetId);
  if (!target) {
    return { error: 'Invalid target selected for executive power.' };
  }

  if (power === POWERS.INVESTIGATE) {
    target.investigated = true;
    pres.investigationsLog.push({
      targetId: target.id,
      targetName: target.name,
      targetCountry: target.country,
      party: target.party,
      round: game.round,
    });
    emitTableEvent(game, 'POWER_USED', { power, presidentId: pres.id, targetId: target.id });
    addLog(game, `President ${pres.name} investigated ${target.name}'s party loyalty in secret.`, 'power');
    advancePresidency(game);
    return { ok: true, power, investigatedParty: target.party };
  }

  if (power === POWERS.SPECIAL_ELECTION) {
    const returnIdx = game.currentPresidentIndex;
    const targetIdx = game.players.findIndex((p) => p.id === target.id);

    game.round += 1;
    game.nominatedChancellorId = null;
    game.votes = {};
    game.vetoRejectedThisTurn = false;
    game.pendingPower = null;
    game.specialElectionPendingReturnIndex = returnIdx;
    game.currentPresidentIndex = targetIdx;
    game.phase = PHASES.NOMINATION;

    emitTableEvent(game, 'POWER_USED', { power, presidentId: pres.id, targetId: target.id });
    addLog(
      game,
      `SPECIAL ELECTION! ${pres.name} named ${target.country} ${target.name} as the next Presidential Candidate!`,
      'power'
    );
    return { ok: true, power };
  }

  if (power === POWERS.EXECUTION) {
    target.alive = false;
    emitTableEvent(game, 'POWER_USED', { power, presidentId: pres.id, targetId: target.id });
    addLog(game, `EXECUTION! President ${pres.name} eliminated ${target.name}!`, 'execution');

    if (target.role === ROLES.HITLER) {
      game.phase = PHASES.GAME_OVER;
      game.winner = PARTIES.LIBERAL;
      game.winReason = `${target.name} (Hitler) was executed! Liberals win!`;
      addLog(game, game.winReason, 'win_liberal');
      return { ok: true, power, hitlerExecuted: true };
    }

    addLog(game, `${target.name} was NOT Hitler. The chamber remains tense...`, 'system');
    advancePresidency(game);
    return { ok: true, power, hitlerExecuted: false };
  }

  return { error: 'Unknown executive power.' };
}

/**
 * Public-only view sent to the Main / Host Screen ("The Plot").
 * Never includes hidden roles, hands, or investigation results (except roles at GAME_OVER).
 */
export function getHostView(game) {
  const pres = getCurrentPresident(game);
  const aliveCount = getAlivePlayers(game).length;
  const showRoles = game.phase === PHASES.GAME_OVER;
  const showVotes = game.phase === PHASES.VOTE_REVEAL;

  return {
    roomCode: game.roomCode,
    phase: game.phase,
    round: game.round,
    liberalPolicies: game.liberalPolicies,
    fascistPolicies: game.fascistPolicies,
    electionTracker: game.electionTracker,
    drawPileCount: game.drawPile.length,
    discardPileCount: game.discardPile.length,
    trackPowers: game.trackPowers,
    vetoUnlocked: game.fascistPolicies >= 5,
    currentPresidentId: pres ? pres.id : null,
    nominatedChancellorId: game.nominatedChancellorId,
    lastElectedPresidentId: game.lastElectedPresidentId,
    lastElectedChancellorId: game.lastElectedChancellorId,
    pendingPower: game.pendingPower,
    lastEnactedPolicy: game.lastEnactedPolicy,
    lastTableEvent: game.lastTableEvent,
    voteResult: showVotes ? game.voteResult : null,
    winner: game.winner,
    winReason: game.winReason,
    plotLog: game.plotLog,
    players: game.players.map((p) => ({
      id: p.id,
      name: p.name,
      country: p.country,
      seatIndex: p.seatIndex,
      alive: p.alive,
      isBot: p.isBot,
      connected: p.connected,
      investigated: p.investigated,
      isPresident: pres ? pres.id === p.id : false,
      isChancellor:
        game.nominatedChancellorId === p.id &&
        (game.phase === PHASES.LEGISLATIVE_PRESIDENT ||
          game.phase === PHASES.LEGISLATIVE_CHANCELLOR ||
          game.phase === PHASES.LEGISLATIVE_VETO_VOTE ||
          game.phase === PHASES.EXECUTIVE_POWER),
      isNominatedChancellor:
        game.nominatedChancellorId === p.id &&
        (game.phase === PHASES.VOTING || game.phase === PHASES.VOTE_REVEAL),
      isTermLimitedChancellor: game.lastElectedChancellorId === p.id,
      isTermLimitedPresident: aliveCount > 5 && game.lastElectedPresidentId === p.id,
      hasVoted: game.phase === PHASES.VOTING ? Boolean(game.votes[p.id]) : false,
      revealedVote: showVotes && game.voteResult ? game.voteResult.ballots[p.id] || null : null,
      role: showRoles ? p.role : null,
      party: showRoles ? p.party : null,
    })),
  };
}

/**
 * Private per-player view sent ONLY to that specific player's phone socket.
 */
export function getPlayerView(game, playerId) {
  const player = game.players.find((p) => p.id === playerId);
  if (!player) return null;

  const pres = getCurrentPresident(game);
  const isPresident = Boolean(pres && pres.id === player.id);
  const isChancellor = Boolean(game.nominatedChancellorId === player.id);

  // Determine which teammates this player knows
  let teammates = [];
  if (game.phase !== PHASES.LOBBY && player.role) {
    const total = game.players.length;
    if (player.role === ROLES.FASCIST) {
      teammates = game.players
        .filter((p) => p.id !== player.id && p.party === PARTIES.FASCIST)
        .map((p) => ({ id: p.id, name: p.name, country: p.country, role: p.role }));
    } else if (player.role === ROLES.HITLER && total <= 6) {
      teammates = game.players
        .filter((p) => p.id !== player.id && p.party === PARTIES.FASCIST)
        .map((p) => ({ id: p.id, name: p.name, country: p.country, role: p.role }));
    }
  }

  const eligibleChancellors =
    game.phase === PHASES.NOMINATION && isPresident
      ? getEligibleChancellors(game).map((p) => ({ id: p.id, name: p.name, country: p.country }))
      : [];

  const eligiblePowerTargets =
    game.phase === PHASES.EXECUTIVE_POWER && isPresident
      ? getEligiblePowerTargets(game).map((p) => ({ id: p.id, name: p.name, country: p.country }))
      : [];

  return {
    roomCode: game.roomCode,
    phase: game.phase,
    round: game.round,
    liberalPolicies: game.liberalPolicies,
    fascistPolicies: game.fascistPolicies,
    electionTracker: game.electionTracker,
    vetoUnlocked: game.fascistPolicies >= 5,
    vetoRejectedThisTurn: game.vetoRejectedThisTurn,
    currentPresidentId: pres ? pres.id : null,
    currentPresidentName: pres ? pres.name : null,
    nominatedChancellorId: game.nominatedChancellorId,
    nominatedChancellorName:
      game.players.find((p) => p.id === game.nominatedChancellorId)?.name || null,
    pendingPower: game.pendingPower,
    winner: game.winner,
    winReason: game.winReason,
    me: {
      id: player.id,
      name: player.name,
      country: player.country,
      seatIndex: player.seatIndex,
      alive: player.alive,
      role: player.role,
      party: player.party,
      isPresident,
      isChancellor,
      myVote: game.votes[player.id] || null,
      teammates,
      investigationsLog: player.investigationsLog,
    },
    eligibleChancellors,
    presidentHand:
      game.phase === PHASES.LEGISLATIVE_PRESIDENT && isPresident ? [...game.presidentHand] : null,
    chancellorHand:
      game.phase === PHASES.LEGISLATIVE_CHANCELLOR && isChancellor ? [...game.chancellorHand] : null,
    eligiblePowerTargets,
    peekCards:
      game.phase === PHASES.EXECUTIVE_POWER &&
      isPresident &&
      game.pendingPower === POWERS.POLICY_PEEK
        ? game.pendingPeekCards
        : null,
  };
}

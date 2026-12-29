import {
  PHASES,
  PARTIES,
  POWERS,
  ROLES,
  getCurrentPresident,
  getEligibleChancellors,
  getEligiblePowerTargets,
  nominateChancellor,
  submitVote,
  presidentDiscardPolicy,
  chancellorEnactPolicy,
  chancellorProposeVeto,
  presidentRespondVeto,
  executePresidentialPower,
} from './gameEngine.js';

const BOT_NAMES = [
  { name: 'Chancellor Otto', country: '🇩🇪' },
  { name: 'Elena Vance', country: '🇬🇧' },
  { name: 'Mateo Silva', country: '🇧🇷' },
  { name: 'Aiko Tanaka', country: '🇯🇵' },
  { name: 'Soren Lind', country: '🇸🇪' },
  { name: 'Amara Okafor', country: '🇳🇬' },
  { name: 'Claire Dubois', country: '🇫🇷' },
  { name: 'Vikram Rao', country: '🇮🇳' },
  { name: 'Nadia Novak', country: '🇵🇱' },
  { name: 'Lucas Reyes', country: '🇲🇽' },
];

export function pickBotProfile(existingPlayers) {
  const used = new Set(existingPlayers.map((p) => p.name.toLowerCase()));
  const available = BOT_NAMES.find((b) => !used.has(b.name.toLowerCase()));
  if (available) return available;
  return { name: `Delegate ${existingPlayers.length + 1}`, country: '🤖' };
}

function randomItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Runs one bot step if any bot has a pending action in the current game phase.
 * Returns true if a bot acted, false otherwise.
 */
export function runNextBotAction(game) {
  if (game.phase === PHASES.LOBBY || game.phase === PHASES.VOTE_REVEAL || game.phase === PHASES.GAME_OVER) {
    return false;
  }

  const pres = getCurrentPresident(game);

  if (game.phase === PHASES.NOMINATION && pres?.isBot) {
    const eligible = getEligibleChancellors(game);
    if (eligible.length === 0) return false;
    // Fascist bots slightly prefer nominating known fascists/Hitler when fascistPolicies >= 3
    let choice = randomItem(eligible);
    if (pres.role === ROLES.FASCIST && game.fascistPolicies >= 3) {
      const hitler = eligible.find((p) => p.role === ROLES.HITLER);
      if (hitler) choice = hitler;
    }
    nominateChancellor(game, pres.id, choice.id);
    return true;
  }

  if (game.phase === PHASES.VOTING) {
    const pendingBot = game.players.find(
      (p) => p.alive && p.isBot && !game.votes[p.id]
    );
    if (!pendingBot) return false;

    const nominee = game.players.find((p) => p.id === game.nominatedChancellorId);
    let vote = Math.random() < 0.65 ? 'JA' : 'NEIN';
    if (pendingBot.id === pres?.id || pendingBot.id === nominee?.id) {
      vote = 'JA';
    } else if (
      pendingBot.role === ROLES.FASCIST &&
      nominee?.role === ROLES.HITLER &&
      game.fascistPolicies >= 3
    ) {
      vote = 'JA';
    } else if (game.electionTracker === 2) {
      vote = Math.random() < 0.75 ? 'JA' : 'NEIN';
    }
    submitVote(game, pendingBot.id, vote);
    return true;
  }

  if (game.phase === PHASES.LEGISLATIVE_PRESIDENT && pres?.isBot) {
    const hand = game.presidentHand;
    let discardIdx = 0;
    if (pres.party === PARTIES.LIBERAL) {
      // Liberals prefer discarding Fascist policies
      const fascIdx = hand.indexOf(PARTIES.FASCIST);
      discardIdx = fascIdx !== -1 ? fascIdx : 0;
    } else {
      // Fascists prefer discarding Liberal policies (if available)
      const libIdx = hand.indexOf(PARTIES.LIBERAL);
      discardIdx = libIdx !== -1 ? libIdx : 0;
    }
    presidentDiscardPolicy(game, pres.id, discardIdx);
    return true;
  }

  if (game.phase === PHASES.LEGISLATIVE_CHANCELLOR) {
    const chanc = game.players.find((p) => p.id === game.nominatedChancellorId);
    if (!chanc?.isBot) return false;

    const hand = game.chancellorHand;
    // Propose veto if Liberal forced into 2 Fascist policies at 5 fascistPolicies
    if (
      game.fascistPolicies >= 5 &&
      !game.vetoRejectedThisTurn &&
      chanc.party === PARTIES.LIBERAL &&
      hand.every((c) => c === PARTIES.FASCIST)
    ) {
      chancellorProposeVeto(game, chanc.id);
      return true;
    }

    let enactIdx = 0;
    if (chanc.party === PARTIES.LIBERAL) {
      const libIdx = hand.indexOf(PARTIES.LIBERAL);
      enactIdx = libIdx !== -1 ? libIdx : 0;
    } else {
      const fascIdx = hand.indexOf(PARTIES.FASCIST);
      enactIdx = fascIdx !== -1 ? fascIdx : 0;
    }
    chancellorEnactPolicy(game, chanc.id, enactIdx);
    return true;
  }

  if (game.phase === PHASES.LEGISLATIVE_VETO_VOTE && pres?.isBot) {
    const accept = pres.party === PARTIES.LIBERAL;
    presidentRespondVeto(game, pres.id, accept);
    return true;
  }

  if (game.phase === PHASES.EXECUTIVE_POWER && pres?.isBot) {
    if (game.pendingPower === POWERS.POLICY_PEEK) {
      executePresidentialPower(game, pres.id);
      return true;
    }
    const targets = getEligiblePowerTargets(game);
    if (targets.length === 0) return false;

    let target = randomItem(targets);
    if (game.pendingPower === POWERS.EXECUTION && pres.party === PARTIES.FASCIST) {
      const nonFascists = targets.filter((t) => t.party === PARTIES.LIBERAL);
      if (nonFascists.length > 0) target = randomItem(nonFascists);
    }
    executePresidentialPower(game, pres.id, { targetId: target.id });
    return true;
  }

  return false;
}

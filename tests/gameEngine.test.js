import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PHASES,
  ROLES,
  PARTIES,
  POWERS,
  createGameRoom,
  addOrReconnectPlayer,
  startGame,
  getCurrentPresident,
  getEligibleChancellors,
  nominateChancellor,
  submitVote,
  resolveVoteReveal,
  presidentDiscardPolicy,
  chancellorEnactPolicy,
  chancellorProposeVeto,
  presidentRespondVeto,
  executePresidentialPower,
  getHostView,
  getPlayerView,
} from '../server/gameEngine.js';

function setupStartedGame(playerCount = 5) {
  const game = createGameRoom('TEST');
  for (let i = 0; i < playerCount; i++) {
    const res = addOrReconnectPlayer(game, { name: `P${i + 1}`, country: '🌍' });
    assert.ok(res.player);
  }
  const started = startGame(game, () => 0.25);
  assert.equal(started.ok, true);
  return game;
}

function electCurrentPair(game, pass = true) {
  const pres = getCurrentPresident(game);
  const eligible = getEligibleChancellors(game);
  assert.ok(eligible.length > 0);
  nominateChancellor(game, pres.id, eligible[0].id);

  const alive = game.players.filter((p) => p.alive);
  alive.forEach((p, idx) => {
    const vote = pass ? 'JA' : idx === 0 ? 'JA' : 'NEIN';
    submitVote(game, p.id, vote);
  });
  assert.equal(game.phase, PHASES.VOTE_REVEAL);
  resolveVoteReveal(game);
}

test('role distribution and night-phase teammate knowledge for 5p vs 7p', () => {
  const g5 = setupStartedGame(5);
  const lib5 = g5.players.filter((p) => p.role === ROLES.LIBERAL);
  const fasc5 = g5.players.filter((p) => p.role === ROLES.FASCIST);
  const hitler5 = g5.players.find((p) => p.role === ROLES.HITLER);
  assert.equal(lib5.length, 3);
  assert.equal(fasc5.length, 1);
  assert.ok(hitler5);

  // In 5-6p, Hitler knows the Fascist teammate
  const hitlerView5 = getPlayerView(g5, hitler5.id);
  assert.equal(hitlerView5.me.teammates.length, 1);
  assert.equal(hitlerView5.me.teammates[0].id, fasc5[0].id);

  // In 7-10p, Hitler does NOT know Fascists, but Fascists know everyone on Fascist team
  const g7 = setupStartedGame(7);
  const fasc7 = g7.players.filter((p) => p.role === ROLES.FASCIST);
  const hitler7 = g7.players.find((p) => p.role === ROLES.HITLER);
  const hitlerView7 = getPlayerView(g7, hitler7.id);
  assert.equal(hitlerView7.me.teammates.length, 0);

  const fascView7 = getPlayerView(g7, fasc7[0].id);
  assert.equal(fascView7.me.teammates.length, 2); // 1 other fascist + hitler
});

test('host view never leaks secret roles or hands before GAME_OVER', () => {
  const game = setupStartedGame(5);
  const hostBefore = getHostView(game);
  hostBefore.players.forEach((p) => {
    assert.equal(p.role, null);
    assert.equal(p.party, null);
  });
  assert.equal('presidentHand' in hostBefore, false);
  assert.equal('drawPile' in hostBefore, false);
});

test('term limits exclude last President & Chancellor in >5 alive, only Chancellor in 5 alive', () => {
  const game = setupStartedGame(6);
  // Make sure nominated chancellor is not Hitler so game won't end early
  const pres1 = getCurrentPresident(game);
  const nonHitler = getEligibleChancellors(game).find((p) => p.role !== ROLES.HITLER);
  nominateChancellor(game, pres1.id, nonHitler.id);
  game.players.forEach((p) => submitVote(game, p.id, 'JA'));
  resolveVoteReveal(game);

  // Complete legislative session
  presidentDiscardPolicy(game, pres1.id, 0);
  chancellorEnactPolicy(game, nonHitler.id, 0);
  if (game.phase === PHASES.EXECUTIVE_POWER) {
    executePresidentialPower(game, pres1.id);
  }

  // With 6 alive, neither pres1 nor nonHitler is eligible
  const elig6 = getEligibleChancellors(game).map((p) => p.id);
  assert.equal(elig6.includes(pres1.id), false);
  assert.equal(elig6.includes(nonHitler.id), false);

  // Eliminate 1 player who isn't pres1, nonHitler, or current pres
  const pres2 = getCurrentPresident(game);
  const victim = game.players.find(
    (p) => p.id !== pres1.id && p.id !== nonHitler.id && p.id !== pres2.id
  );
  victim.alive = false;

  // Now 5 alive: pres1 SHOULD be eligible for Chancellor, nonHitler still excluded
  const elig5 = getEligibleChancellors(game).map((p) => p.id);
  assert.equal(elig5.includes(pres1.id), true);
  assert.equal(elig5.includes(nonHitler.id), false);
});

test('3 failed elections trigger Chaos, flip top policy, and clear term limits', () => {
  const game = setupStartedGame(5);
  game.lastElectedPresidentId = game.players[0].id;
  game.lastElectedChancellorId = game.players[1].id;
  game.drawPile = [PARTIES.LIBERAL, PARTIES.FASCIST, PARTIES.FASCIST, PARTIES.LIBERAL];

  electCurrentPair(game, false);
  assert.equal(game.electionTracker, 1);

  electCurrentPair(game, false);
  assert.equal(game.electionTracker, 2);

  electCurrentPair(game, false);
  assert.equal(game.electionTracker, 0);
  assert.equal(game.liberalPolicies, 1);
  assert.equal(game.lastElectedPresidentId, null);
  assert.equal(game.lastElectedChancellorId, null);
});

test('Hitler elected Chancellor at >=3 Fascist policies triggers Fascist victory', () => {
  const game = setupStartedGame(5);
  game.fascistPolicies = 3;
  const pres = getCurrentPresident(game);
  const hitler = game.players.find((p) => p.role === ROLES.HITLER && p.id !== pres.id);
  assert.ok(hitler);

  nominateChancellor(game, pres.id, hitler.id);
  game.players.forEach((p) => submitVote(game, p.id, 'JA'));
  resolveVoteReveal(game);

  assert.equal(game.phase, PHASES.GAME_OVER);
  assert.equal(game.winner, PARTIES.FASCIST);
});

test('Executing Hitler triggers immediate Liberal victory', () => {
  const game = setupStartedGame(5);
  const pres = getCurrentPresident(game);
  const hitler = game.players.find((p) => p.role === ROLES.HITLER && p.id !== pres.id);
  assert.ok(hitler);

  game.phase = PHASES.EXECUTIVE_POWER;
  game.pendingPower = POWERS.EXECUTION;

  executePresidentialPower(game, pres.id, { targetId: hitler.id });
  assert.equal(game.phase, PHASES.GAME_OVER);
  assert.equal(game.winner, PARTIES.LIBERAL);
});

test('Veto unlock at 5 Fascist policies works for accept & reject', () => {
  const game = setupStartedGame(5);
  game.fascistPolicies = 5;

  const pres = getCurrentPresident(game);
  const chanc = getEligibleChancellors(game).find((p) => p.role !== ROLES.HITLER);
  nominateChancellor(game, pres.id, chanc.id);
  game.players.forEach((p) => submitVote(game, p.id, 'JA'));
  resolveVoteReveal(game);

  presidentDiscardPolicy(game, pres.id, 0);
  assert.equal(game.phase, PHASES.LEGISLATIVE_CHANCELLOR);

  // Propose veto
  const vetoRes = chancellorProposeVeto(game, chanc.id);
  assert.equal(vetoRes.ok, true);
  assert.equal(game.phase, PHASES.LEGISLATIVE_VETO_VOTE);

  // Reject veto -> back to Chancellor, cannot veto again this turn
  presidentRespondVeto(game, pres.id, false);
  assert.equal(game.phase, PHASES.LEGISLATIVE_CHANCELLOR);
  const secondVeto = chancellorProposeVeto(game, chanc.id);
  assert.ok(secondVeto.error);

  // Enact policy safely (force a Liberal policy so game doesn't end)
  game.chancellorHand = [PARTIES.LIBERAL, PARTIES.FASCIST];
  chancellorEnactPolicy(game, chanc.id, 0);
  assert.equal(game.liberalPolicies, 1);

  // Next turn: accept veto -> election tracker advances
  const pres2 = getCurrentPresident(game);
  const chanc2 = getEligibleChancellors(game).find((p) => p.role !== ROLES.HITLER);
  nominateChancellor(game, pres2.id, chanc2.id);
  game.players.forEach((p) => submitVote(game, p.id, 'JA'));
  resolveVoteReveal(game);
  presidentDiscardPolicy(game, pres2.id, 0);
  chancellorProposeVeto(game, chanc2.id);
  presidentRespondVeto(game, pres2.id, true);
  assert.equal(game.electionTracker, 1);
  assert.equal(game.phase, PHASES.NOMINATION);
});

test('Special Election appoints target and returns regular rotation afterward', () => {
  const game = setupStartedGame(7);
  // Set president index to 0
  game.currentPresidentIndex = 0;
  game.regularPresidentIndex = 0;
  const pres0 = game.players[0];
  const target3 = game.players[3];

  game.phase = PHASES.EXECUTIVE_POWER;
  game.pendingPower = POWERS.SPECIAL_ELECTION;
  executePresidentialPower(game, pres0.id, { targetId: target3.id });

  assert.equal(game.phase, PHASES.NOMINATION);
  assert.equal(getCurrentPresident(game).id, target3.id);

  // Fail the special election so rotation advances to next regular president (index 1, after index 0!)
  const elig = getEligibleChancellors(game)[0];
  nominateChancellor(game, target3.id, elig.id);
  game.players.forEach((p, i) => submitVote(game, p.id, i === 0 ? 'JA' : 'NEIN'));
  resolveVoteReveal(game);

  assert.equal(getCurrentPresident(game).id, game.players[1].id);
});

test('Policy deck automatically reshuffles discard pile when fewer than 3 remain', () => {
  const game = setupStartedGame(5);
  game.drawPile = [PARTIES.LIBERAL, PARTIES.FASCIST];
  game.discardPile = [PARTIES.LIBERAL, PARTIES.FASCIST, PARTIES.LIBERAL];

  const pres = getCurrentPresident(game);
  const chanc = getEligibleChancellors(game).find((p) => p.role !== ROLES.HITLER);
  nominateChancellor(game, pres.id, chanc.id);
  game.players.forEach((p) => submitVote(game, p.id, 'JA'));
  resolveVoteReveal(game);

  assert.equal(game.phase, PHASES.LEGISLATIVE_PRESIDENT);
  assert.equal(game.presidentHand.length, 3);
  assert.equal(game.drawPile.length, 2);
  assert.equal(game.discardPile.length, 0);

  const hostView = getHostView(game);
  assert.equal(hostView.lastTableEvent.type, 'DREW_POLICIES');
  assert.equal(hostView.lastTableEvent.presidentId, pres.id);
  assert.equal('cards' in hostView.lastTableEvent, false);
});

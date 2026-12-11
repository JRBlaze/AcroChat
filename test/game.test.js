import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGame } from '../lib/game.js';

function fixture(...names) {
  let now = 10_000;
  let random = 0;
  const game = createGame({ now: () => now, random: () => random });
  for (const name of names) assert.equal(game.join(name).ok, true);
  return {
    game,
    setTime: (value) => { now = value; },
    setRandom: (value) => { random = value; },
  };
}

function phrase(game, suffix) {
  return game.state().letters.map((letter) => letter + suffix).join(' ');
}

function start(game) {
  assert.equal(game.start().ok, true);
}

function advance(game, phase) {
  assert.equal(game.advance().ok, true);
  assert.equal(game.state().phase, phase);
}

function skipToSummit(game) {
  while (game.state().mode === 'climb') assert.equal(game.advance().ok, true);
}

function finish(game) {
  while (game.state().phase !== 'finished') assert.equal(game.advance().ok, true);
}

test('initial state is a lobby with a detached settings object', () => {
  const game = createGame();
  const view = game.state();
  assert.deepEqual(view, {
    phase: 'lobby',
    mode: 'climb',
    stage: 0,
    totalStages: 5,
    letters: [],
    category: '',
    phaseStartedAt: null,
    deadline: null,
    serverTime: view.serverTime,
    participants: [],
    finalists: [],
    entryCount: 0,
    voterCount: 0,
    ballot: [],
    ballotPageSize: 8,
    ballotPageSeconds: 7,
    champion: null,
    settings: { writingSeconds: 40, votingSeconds: 25, resultsSeconds: 8, autoStart: false, autoStartSeconds: 15 },
  });
  assert.ok(Number.isInteger(view.serverTime));
  view.settings.writingSeconds = 0;
  assert.equal(game.state().settings.writingSeconds, 40);
  assert.equal(game.advance().ok, false);
  assert.equal(game.start().ok, false);
  assert.equal(game.submit('alpha', 'anything').ok, false);
  assert.equal(game.vote('alpha', 1).ok, false);
  assert.equal(game.remove(1).ok, false);
});

test('timer changes are validated atomically in the lobby and survive a reset', () => {
  const { game } = fixture('alpha', 'beta');
  const invalid = [
    null, 4, [], { __unknown: 5 }, { writingSeconds: '15' },
    { writingSeconds: 30, votingSeconds: 4 }, { writingSeconds: 181 }, { resultsSeconds: 2.5 },
    { autoStart: 'true' }, { autoStart: 1 }, { autoStartSeconds: -1 },
    { autoStartSeconds: 301 }, { autoStartSeconds: 2.5 }, { autoStartSeconds: '15' },
  ];
  for (const settings of invalid) assert.equal(game.configure(settings).ok, false);
  assert.equal(game.state().settings.writingSeconds, 40);
  assert.equal(game.configure({ writingSeconds: 5 }).ok, true);
  assert.equal(game.configure({ votingSeconds: 120, resultsSeconds: 2 }).ok, true);
  start(game);
  assert.equal(game.state().deadline, 15_000);
  assert.equal(game.configure({ resultsSeconds: 60 }).ok, false);
  assert.equal(game.reset().ok, true);
  assert.deepEqual(game.state().settings, {
    writingSeconds: 5, votingSeconds: 120, resultsSeconds: 2, autoStart: false, autoStartSeconds: 15,
  });
  assert.equal(game.state().deadline, null);
  assert.equal(game.state().stage, 0);
  assert.deepEqual(game.state().participants, []);
});

test('auto-start arms on the second distinct lobby join and manual start ends the countdown', () => {
  const { game, setTime } = fixture();
  assert.equal(game.configure({ autoStart: true }).ok, true);
  assert.equal(game.state().deadline, null);
  assert.equal(game.join('Alpha').ok, true);
  assert.equal(game.join('alpha').ok, true);
  assert.equal(game.join('bad name').ok, false);
  assert.equal(game.state().phaseStartedAt, null);
  assert.equal(game.state().deadline, null);

  setTime(14_000);
  assert.equal(game.join('beta').ok, true);
  assert.equal(game.state().phase, 'lobby');
  assert.equal(game.state().stage, 0);
  assert.equal(game.state().phaseStartedAt, 14_000);
  assert.equal(game.state().deadline, 29_000);

  setTime(16_000);
  assert.equal(game.join('gamma').ok, true);
  assert.equal(game.join('BETA').ok, true);
  assert.equal(game.configure({ votingSeconds: 20 }).ok, true);
  assert.equal(game.configure({ autoStart: true, autoStartSeconds: 15 }).ok, true);
  assert.equal(game.advance().ok, false);
  assert.equal(game.state().phaseStartedAt, 14_000);
  assert.equal(game.state().deadline, 29_000);

  setTime(18_000);
  start(game);
  assert.equal(game.state().phase, 'writing');
  assert.equal(game.state().stage, 1);
  assert.equal(game.state().phaseStartedAt, 18_000);
  assert.equal(game.state().deadline, 58_000);
  assert.equal(game.join('delta').ok, true);
  assert.equal(game.state().deadline, 58_000);
});

test('auto-start can be enabled, rescheduled, and disabled atomically and survives a new lobby', () => {
  const { game, setTime } = fixture('alpha', 'beta', 'gamma');
  assert.equal(game.state().deadline, null);
  setTime(12_000);
  assert.equal(game.configure({ autoStart: true, autoStartSeconds: 30 }).ok, true);
  assert.equal(game.state().phaseStartedAt, 12_000);
  assert.equal(game.state().deadline, 42_000);

  setTime(14_000);
  assert.equal(game.configure({ autoStart: false, autoStartSeconds: 301 }).ok, false);
  assert.equal(game.configure({ autoStartSeconds: 60, autoStart: 'false' }).ok, false);
  assert.equal(game.state().settings.autoStart, true);
  assert.equal(game.state().settings.autoStartSeconds, 30);
  assert.equal(game.state().phaseStartedAt, 12_000);
  assert.equal(game.state().deadline, 42_000);

  assert.equal(game.configure({ autoStartSeconds: 0 }).ok, true);
  assert.equal(game.state().phase, 'lobby');
  assert.equal(game.state().phaseStartedAt, 14_000);
  assert.equal(game.state().deadline, 14_000);
  assert.equal(game.configure({ autoStart: false }).ok, true);
  assert.equal(game.state().phaseStartedAt, null);
  assert.equal(game.state().deadline, null);

  setTime(20_000);
  assert.equal(game.configure({ autoStartSeconds: 300 }).ok, true);
  assert.equal(game.state().deadline, null);
  assert.equal(game.configure({ autoStart: true }).ok, true);
  assert.equal(game.state().phaseStartedAt, 20_000);
  assert.equal(game.state().deadline, 320_000);

  assert.equal(game.reset().ok, true);
  assert.equal(game.state().settings.autoStart, true);
  assert.equal(game.state().settings.autoStartSeconds, 300);
  assert.equal(game.state().phaseStartedAt, null);
  assert.equal(game.state().deadline, null);
  assert.equal(game.join('alpha').ok, true);
  assert.equal(game.state().deadline, null);
  setTime(21_000);
  assert.equal(game.join('beta').ok, true);
  assert.equal(game.state().phaseStartedAt, 21_000);
  assert.equal(game.state().deadline, 321_000);
});

test('players join case-insensitively with a cap and can enter a climb in progress', () => {
  const { game } = fixture('Alpha');
  assert.equal(game.start().ok, false);
  assert.equal(game.join(undefined).ok, false);
  assert.equal(game.join('bad name').ok, false);
  assert.equal(game.join('alpha').message, 'Alpha is already in the game.');
  assert.equal(game.join('beta').ok, true);
  start(game);
  assert.equal(game.start().ok, false);
  for (let index = 2; index < 200; index += 1) {
    assert.equal(game.join('player_' + index).ok, true);
  }
  assert.equal(game.join('extra').ok, false);
  assert.equal(game.state().participants.length, 200);
  assert.deepEqual(game.state().participants[0], { name: 'Alpha', score: 0, summitScore: 0 });
  assert.equal(game.join('ALPHA').ok, true);
});

test('writing normalizes punctuation, accented initials, and spacing and accepts one entry per player', () => {
  const { game, setTime } = fixture('Alpha', 'beta');
  start(game);
  assert.deepEqual(game.state().letters, ['A', 'B', 'C']);
  assert.equal(game.state().deadline, 50_000);
  assert.equal(game.submit('viewer', 'Ants Build Castles').ok, false);
  for (const invalid of [
    null, 'A'.repeat(161), 'Ants Build <Castles>', 'Ants Build\nCastles', 'Ants Build', 'One Two Three',
    'Ants 2Build Castles', 'Ants Build …',
  ]) assert.equal(game.submit('Alpha', invalid).ok, false);
  assert.equal(game.submit('alpha', 'Ants Build Castles').ok, true);
  assert.equal(game.submit('ALPHA', '  “Ánts”\u00a0\u00a0Bake Chocolate!  ').ok, true);
  assert.equal(game.state().entryCount, 1);
  assert.deepEqual(game.state().ballot, []);
  setTime(50_000);
  assert.equal(game.submit('beta', 'Ants Bake Cake').ok, false);
  advance(game, 'voting');
  assert.deepEqual(game.state().ballot, [{ number: 1, text: '“Ánts” Bake Chocolate!' }]);
  assert.equal(game.state().deadline, 75_000);
  assert.equal(game.submit('beta', 'Ants Bake Cake').ok, false);
});

test('ballot order is randomized, anonymous, and allows one editable vote per chat user', () => {
  const { game, setTime, setRandom } = fixture('Alpha', 'beta');
  start(game);
  assert.equal(game.vote('viewer', 1).ok, false);
  assert.equal(game.submit('Alpha', 'Ants Build Castles').ok, true);
  assert.equal(game.submit('beta', 'Aliens Befriend Cats').ok, true);
  setRandom(0.999);
  advance(game, 'voting');
  const view = game.state();
  view.letters[0] = 'Z';
  view.ballot[0].text = 'tampered';
  assert.deepEqual(game.state().letters, ['A', 'B', 'C']);
  assert.deepEqual(game.state().ballot, [
    { number: 1, text: 'Aliens Befriend Cats' },
    { number: 2, text: 'Ants Build Castles' },
  ]);
  assert.equal(game.vote('', 1).ok, false);
  assert.equal(game.vote('viewer', '1').ok, false);
  assert.equal(game.vote('ALPHA', 2).ok, false);
  assert.equal(game.vote('alpha', 1).ok, true);
  assert.equal(game.vote('Viewer', 1).ok, true);
  assert.equal(game.vote('viewer', 2).ok, true);
  assert.equal(game.state().voterCount, 2);
  setTime(35_000);
  assert.equal(game.vote('newViewer', 1).ok, false);
  assert.equal(game.remove(1).ok, false);
  advance(game, 'results');
  assert.equal(game.state().deadline, 43_000);
  assert.deepEqual(game.state().ballot, [
    { number: 1, text: 'Aliens Befriend Cats', author: 'beta', votes: 1, points: 2, winner: false, fastest: false },
    { number: 2, text: 'Ants Build Castles', author: 'Alpha', votes: 1, points: 6, winner: true, fastest: true },
  ]);
});

test('winner and speed bonuses can go to different players and an edit resets entry order', () => {
  const { game } = fixture('first', 'second', 'third', 'fourth');
  start(game);
  for (const name of ['first', 'second', 'third', 'fourth', 'first']) {
    assert.equal(game.submit(name, phrase(game, name)).ok, true);
  }
  advance(game, 'voting');
  for (const [name, number] of [['spectator1', 1], ['spectator2', 2], ['spectator3', 3], ['spectator4', 3]]) {
    assert.equal(game.vote(name, number).ok, true);
  }
  advance(game, 'results');
  const byName = new Map(game.state().ballot.map((entry) => [entry.author, entry]));
  assert.equal(byName.get('first').points, 2);
  assert.equal(byName.get('second').points, 3);
  assert.equal(byName.get('third').points, 7);
  assert.equal(byName.get('fourth').points, 0);
  assert.deepEqual(game.state().participants.map(({ name, score }) => [name, score]), [
    ['third', 7], ['second', 3], ['first', 2], ['fourth', 0],
  ]);
});

test('multi-page ballots leave time to show every page without shortening the configured vote window', () => {
  const scenarios = [
    { entries: 8, configured: 5, expected: 5 },
    { entries: 9, configured: 5, expected: 21 },
    { entries: 25, configured: 25, expected: 35 },
    { entries: 25, configured: 60, expected: 60 },
  ];
  for (const { entries, configured, expected } of scenarios) {
    const names = Array.from({ length: entries }, (_, index) => 'player_' + index);
    const { game, setTime } = fixture(...names);
    assert.equal(game.configure({ votingSeconds: configured }).ok, true);
    start(game);
    assert.equal(game.state().phaseStartedAt, 10_000);
    const entry = phrase(game, 'cts');
    for (const name of names) assert.equal(game.submit(name, entry).ok, true);

    const votingStart = 12_000;
    setTime(votingStart);
    advance(game, 'voting');
    assert.equal(game.state().ballot.length, entries);
    assert.equal(game.state().phaseStartedAt, votingStart);
    assert.equal(game.state().settings.votingSeconds, configured);
    const deadline = votingStart + expected * 1_000;
    assert.equal(game.state().deadline, deadline);

    setTime(deadline - 1);
    assert.equal(game.vote('viewer', entries).ok, true);
    setTime(deadline);
    assert.equal(game.vote('viewer', 1).ok, false);
    advance(game, 'results');
    assert.equal(game.state().phaseStartedAt, deadline);
  }
});

test('moderation discards a removed entry and its votes without renumbering other entries', () => {
  const { game } = fixture('alpha', 'beta', 'gamma');
  start(game);
  for (const name of ['alpha', 'beta', 'gamma']) game.submit(name, phrase(game, name));
  advance(game, 'voting');
  assert.equal(game.vote('viewer', 2).ok, true);
  assert.equal(game.vote('otherViewer', 3).ok, true);
  assert.equal(game.remove(9).ok, false);
  assert.equal(game.remove(2).message, 'Entry 2 removed.');
  assert.equal(game.remove(2).ok, false);
  assert.equal(game.state().entryCount, 2);
  assert.equal(game.state().voterCount, 1);
  assert.deepEqual(game.state().ballot.map(({ number }) => number), [1, 3]);
  assert.equal(game.vote('viewer', 2).ok, false);
  assert.equal(game.vote('viewer', 3).ok, true);
  advance(game, 'results');
  assert.equal(game.state().participants.find(({ name }) => name === 'beta').score, 0);
  assert.equal(game.state().ballot[1].votes, 2);
  assert.equal(game.remove(3).ok, false);
});

test('the main rounds and finale play in order with unique categories and independent scoring', () => {
  const { game } = fixture('alpha', 'beta', 'gamma');
  assert.deepEqual(game.start(), { ok: true, message: 'The game has started.' });
  const categories = [];
  for (const [index, length] of [3, 4, 5, 6, 7].entries()) {
    assert.equal(game.state().stage, index + 1);
    assert.equal(game.state().letters.length, length);
    assert.equal(game.state().totalStages, 5);
    categories.push(game.state().category);
    if (index === 0) {
      game.submit('beta', phrase(game, 'eta'));
      advance(game, 'voting');
      game.vote('viewer', 1);
    }
    advance(game, 'results');
    const next = game.advance();
    assert.equal(next.ok, true);
    assert.equal(game.state().phase, 'writing');
    if (index === 4) assert.equal(next.message, 'The finale has started.');
  }
  assert.deepEqual(game.state().finalists, ['beta', 'alpha']);
  assert.deepEqual(game.join('viewer'), {
    ok: false, message: 'The finale is under way. You can still vote as a spectator.',
  });
  for (const [index, length] of [4, 5, 6].entries()) {
    assert.equal(game.state().mode, 'summit');
    assert.equal(game.state().stage, index + 1);
    assert.equal(game.state().letters.length, length);
    assert.equal(game.state().totalStages, 3);
    categories.push(game.state().category);
    assert.deepEqual(game.submit('gamma', phrase(game, 'amma')), {
      ok: false, message: 'Only finalists can submit in the finale.',
    });
    assert.equal(game.submit('beta', phrase(game, 'eta')).ok, true);
    assert.equal(game.submit('alpha', phrase(game, 'lpha')).ok, true);
    advance(game, 'voting');
    assert.deepEqual(game.vote('beta', 2), { ok: false, message: 'The audience votes in the finale.' });
    assert.equal(game.vote('gamma', 2).ok, true);
    assert.equal(game.vote('viewer', 2).ok, true);
    advance(game, 'results');
    advance(game, index === 2 ? 'finished' : 'writing');
  }
  assert.equal(new Set(categories).size, 8);
  assert.equal(game.state().champion, 'alpha');
  assert.equal(game.state().deadline, null);
  assert.equal(game.state().phaseStartedAt, null);
  assert.equal(game.state().ballot[1].author, 'alpha');
  assert.deepEqual(game.state().participants, [
    { name: 'alpha', score: 0, summitScore: 24 },
    { name: 'beta', score: 6, summitScore: 0 },
    { name: 'gamma', score: 0, summitScore: 0 },
  ]);
  assert.equal(game.advance().ok, false);
});

test('empty rounds and unvoted entries award no points, and an empty match has no champion', () => {
  const { game } = fixture('alpha', 'beta');
  start(game);
  game.submit('alpha', phrase(game, 'a'));
  advance(game, 'voting');
  advance(game, 'results');
  assert.deepEqual(game.state().ballot[0], {
    number: 1, text: 'Aa Ba Ca', author: 'alpha', votes: 0, points: 0, winner: false, fastest: false,
  });
  advance(game, 'writing');
  assert.equal(game.advance().message, 'No entries were submitted.');
  assert.equal(game.state().phase, 'results');
  assert.deepEqual(game.state().ballot, []);
  finish(game);
  assert.equal(game.state().champion, null);
  game.reset();
  assert.deepEqual(game.state().finalists, []);
  assert.equal(game.state().champion, null);
  assert.equal(game.state().mode, 'climb');
  assert.equal(game.state().entryCount, 0);
  assert.equal(game.state().deadline, null);
  assert.equal(game.state().phaseStartedAt, null);
  assert.equal(game.start().ok, false);
});

test('an unvoted summit falls back to the highest climb finisher', () => {
  const { game } = fixture('alpha', 'beta');
  start(game);
  game.submit('alpha', phrase(game, 'a'));
  advance(game, 'voting');
  game.vote('viewer', 1);
  advance(game, 'results');
  skipToSummit(game);
  finish(game);
  assert.equal(game.state().champion, 'alpha');
});

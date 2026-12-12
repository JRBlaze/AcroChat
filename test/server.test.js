import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { createGame } from '../lib/game.js';
import { createAcroServer, start } from '../lib/server.js';

async function listen(t, app) {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  return app.server.address().port;
}

function request(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path, method,
      headers: { Connection: 'close', ...headers },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function post(port, action, options = {}) {
  const result = await request(port, '/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + port },
    body: JSON.stringify(action),
    ...options,
  });
  assert.equal(result.status, 200);
  return JSON.parse(result.body);
}

function fixture() {
  let now = 1_000;
  const clock = () => now;
  const game = createGame({ now: clock, random: () => 0 });
  const timers = new Map();
  const calls = [];
  let onChat;
  let twitch = { state: 'offline', channel: '', message: 'Offline' };
  let connectResult = { ok: true, message: 'Connected' };
  let pollResult = { status: 'waiting', message: 'Waiting' };
  const app = createAcroServer({
    game,
    now: clock,
    schedule(callback, delay) {
      const handle = { unref() {} };
      timers.set(handle, {
        callback() {
          timers.delete(handle);
          callback();
        },
        delay,
      });
      return handle;
    },
    cancel(handle) {
      timers.delete(handle);
    },
    makeTwitch(options) {
      onChat = options.onChat;
      return {
        async connect({ token, channel }) {
          calls.push(['connect', token, channel]);
          if (connectResult.ok) twitch = { state: 'connected', channel: channel || 'alpha', message: 'Connected' };
          return connectResult;
        },
        disconnect() {
          calls.push(['disconnect']);
          twitch = { state: 'offline', channel: '', message: 'Offline' };
          return { ok: true, message: 'Disconnected' };
        },
        status() {
          return twitch;
        },
      };
    },
    deviceAuth: {
      async begin(clientId) {
        calls.push(['begin', clientId]);
        if (!clientId) return { ok: false, message: 'Enter a client ID' };
        return { ok: true, message: 'Authorize', verificationUrl: 'https://www.twitch.tv/activate',
          userCode: 'ABCD1234', interval: 5, expiresAt: 301_000 };
      },
      async poll() {
        calls.push(['poll']);
        if (pollResult instanceof Error) throw pollResult;
        return pollResult;
      },
      cancel() {
        calls.push(['cancel']);
      },
    },
  });
  return {
    app, game, timers, calls, sendChat: (event) => onChat(event),
    setTime: (value) => { now = value; },
    setPoll: (value) => { pollResult = value; },
    setConnect: (value) => { connectResult = value; },
  };
}

function activeTimer(timers) {
  assert.equal(timers.size, 1);
  return timers.values().next().value;
}

test('serves exactly the control room, overlay, local static assets and game state', async (t) => {
  const { app } = fixture();
  const port = await listen(t, app);
  const assets = [
    ['/', /html/, /AcroChat/],
    ['/overlay', /html/, /AcroChat/],
    ['/style.css', /css/, /Chela One/],
    ['/app.js', /javascript/, /state/],
    ['/chela-one.ttf', /font|octet-stream|x-font-ttf/, null],
    ['/chela-one-OFL.txt', /plain/, /SIL OPEN FONT LICENSE/i],
  ];
  for (const [path, type, contents] of assets) {
    const response = await request(port, path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers['content-type'], type);
    assert.ok(response.body.length > 0);
    if (contents) assert.match(response.body.toString(), contents);
  }
  const response = await request(port, '/api/state');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /application\/json/);
  assert.deepEqual(JSON.parse(response.body), {
    game: app.state().game, twitch: { state: 'offline', channel: '', message: 'Offline' }, demo: false,
  });
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal((await request(port, '/api/state?tick=1', { headers: { Host: 'localhost:' + port } })).status, 200);
  assert.equal((await request(port, '/missing')).status, 404);
  assert.equal((await request(port, '/lib/server.js')).status, 404);
  assert.equal((await request(port, '/package.json')).status, 404);
  assert.ok((await request(port, '/api/state', { method: 'PUT' })).status >= 400);
  assert.ok((await request(port, '/api/action')).status >= 400);
});

test('the control room footer displays the package version and the OBS overlay omits it', async (t) => {
  const port = await listen(t, fixture().app);
  const [controlRoom, overlay] = await Promise.all([request(port, '/'), request(port, '/overlay')]);
  const label = '<span id="app-version">Version ' + manifest.version + '</span>';
  assert.ok(controlRoom.body.toString().includes(label));
  assert.doesNotMatch(overlay.body.toString(), /app-version/);
});

test('rejects untrusted browser origins, non-loopback Host, and unparseable or oversized action bodies', async (t) => {
  const { app } = fixture();
  const port = await listen(t, app);
  assert.equal((await request(port, '/', { headers: { Host: 'external.invalid' } })).status, 403);
  const badOrigin = await request(port, '/api/action', {
    method: 'POST',
    headers: { Origin: 'https://external.invalid', 'Content-Type': 'application/json' },
    body: '{"action":"reset"}',
  });
  assert.equal(badOrigin.status, 403);
  const send = (body, type = 'application/json') => request(port, '/api/action', {
    method: 'POST', headers: { 'Content-Type': type }, body,
  });
  assert.equal((await send('{"action":"reset"}', 'text/plain')).status, 415);
  assert.equal((await request(port, '/api/action', { method: 'POST' })).status, 415);
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('"x'.padEnd(8_200, 'x') + '"')).status, 413);
  assert.equal((await post(port, { action: 'invalid' })).ok, false);
  assert.equal((await send('{}')).status, 400);
  assert.equal((await send('null')).status, 400);
  assert.equal((await post(port, { action: 'reset' })).ok, true);
  assert.equal((await send('{"action":"reset"}', 'application/json; charset=utf-8')).status, 200);
});

test('host API handles local chat, settings, round control, and ballot moderation', async (t) => {
  const { app } = fixture();
  const port = await listen(t, app);
  const act = (action, data = {}) => post(port, { action, ...data });
  const chat = (name, text) => act('chat', { name, text });

  assert.equal((await act('settings', { settings: { writingSeconds: 30 } })).ok, true);
  assert.equal(app.state().game.settings.writingSeconds, 30);
  assert.equal((await act('start')).ok, false);
  assert.equal((await chat('alpha', undefined)).ok, false);
  assert.equal((await chat('alpha', 'x'.repeat(301))).ok, false);
  assert.equal((await chat('invalid space', '!join')).ok, false);
  assert.equal((await chat('alpha', 'unrecognized')).ok, false);
  assert.equal((await chat('alpha', '!join')).ok, true);
  assert.equal((await act('demo')).ok, false);
  assert.equal((await chat('beta', '!join')).ok, true);
  assert.equal((await act('start')).ok, true);
  assert.equal(app.state().game.phase, 'writing');
  assert.equal((await chat('alpha', '!acro Ants Bake Cakes')).ok, true);
  assert.equal((await chat('beta', '!acro Aliens Build Castles')).ok, true);
  assert.equal((await act('next')).ok, true);
  assert.equal(app.state().game.phase, 'voting');
  assert.equal((await chat('viewer', '!vote 1')).ok, true);
  assert.equal((await act('remove', { number: 1 })).ok, true);
  assert.equal(app.state().game.voterCount, 0);
  assert.deepEqual(app.state().game.ballot.map(({ number }) => number), [2]);
  assert.equal((await act('next')).ok, true);
  assert.equal(app.state().game.phase, 'results');
  assert.equal((await act('reset')).ok, true);
  assert.deepEqual(app.state().game.participants, []);
  assert.equal(app.state().game.phase, 'lobby');
});

test('Twitch messages honor roles and use the same command pipeline', async (t) => {
  const { app, sendChat, calls } = fixture();
  await listen(t, app);
  assert.equal((await app.connect('fixture-token', 'channel')).ok, true);
  assert.ok(calls.some((entry) => entry[0] === 'connect' && entry[2] === 'channel'));
  assert.equal(app.state().twitch.channel, 'channel');
  assert.equal((await app.action({ action: 'chat', name: 'alpha', text: '!join' })).ok, false);
  assert.equal((await app.action({ action: 'demo' })).ok, false);
  assert.equal((await app.action({ action: 'twitch-begin', clientId: 'anotherclient' })).ok, false);
  sendChat({ name: 'alpha', text: '!join', privileged: false });
  sendChat({ name: 'beta', text: '!join', privileged: false });
  sendChat({ name: 'beta', text: '!acrostart', privileged: false });
  assert.equal(app.state().game.phase, 'lobby');
  sendChat({ name: 'moderator', text: '!AcroStart', privileged: true });
  assert.equal(app.state().game.phase, 'writing');
  sendChat({ name: 'alpha', text: '!acro   Ants Bake Cakes', privileged: false });
  assert.equal(app.state().game.entryCount, 1);
  sendChat({ name: 'moderator', text: '!acronext', privileged: true });
  assert.equal(app.state().game.phase, 'voting');
  sendChat({ name: 'viewer', text: '!vote potato', privileged: false });
  assert.equal(app.state().game.voterCount, 0);
  sendChat({ name: 'viewer', text: '!vote 1', privileged: false });
  assert.equal(app.state().game.voterCount, 1);
  sendChat({ name: 'viewer', text: '!acroreset', privileged: false });
  assert.equal(app.state().game.phase, 'voting');
  sendChat({ name: 'moderator', text: '!acroreset', privileged: true });
  assert.equal(app.state().game.phase, 'lobby');
});

test('streamers start Twitch sign-in without supplying a Client ID', async (t) => {
  const previousClientId = process.env.TWITCH_CLIENT_ID;
  t.after(() => {
    if (previousClientId === undefined) delete process.env.TWITCH_CLIENT_ID;
    else process.env.TWITCH_CLIENT_ID = previousClientId;
  });
  delete process.env.TWITCH_CLIENT_ID;
  const official = fixture();
  const officialPort = await listen(t, official.app);
  const activation = await post(officialPort, { action: 'twitch-begin' });
  assert.equal(activation.ok, true);
  assert.equal(activation.userCode, 'ABCD1234');
  assert.deepEqual(official.calls.at(-1), ['begin', 'fj832t84w5osv8lq51vlmw6bs60r1s']);

  process.env.TWITCH_CLIENT_ID = 'anotherPublicRegistration';
  const custom = fixture();
  const customPort = await listen(t, custom.app);
  assert.equal((await post(customPort, { action: 'twitch-begin' })).ok, true);
  assert.deepEqual(custom.calls.at(-1), ['begin', 'anotherPublicRegistration']);
});

test('device authorization only returns public details and can be cancelled or fail', async (t) => {
  const { app, setPoll, setConnect, calls } = fixture();
  const port = await listen(t, app);
  const act = (action, data = {}) => post(port, { action, ...data });
  assert.equal((await act('twitch-begin', { clientId: '' })).ok, false);
  const started = await act('twitch-begin', { clientId: 'fixtureclient' });
  assert.equal(started.ok, true);
  assert.match(JSON.stringify(started), /ABCD1234/);
  assert.equal((await act('twitch-poll')).status, 'waiting');
  setPoll({ status: 'error', message: 'Expired' });
  assert.equal((await act('twitch-poll')).status, 'error');
  setPoll({ status: 'authorized', token: 'mock-secret-token', message: 'Authorized' });
  const connected = await act('twitch-poll');
  assert.equal(connected.ok, true);
  assert.doesNotMatch(JSON.stringify(connected), /mock-secret-token/);
  assert.ok(calls.some((entry) => entry[0] === 'connect' && entry[1] === 'mock-secret-token'));
  assert.equal(app.state().twitch.state, 'connected');
  setConnect({ ok: false, message: 'Token rejected' });
  assert.equal((await act('twitch-poll')).ok, false);
  assert.equal((await act('twitch-disconnect')).ok, true);
  assert.equal(app.state().twitch.state, 'offline');
  assert.ok(calls.some((entry) => entry[0] === 'cancel'));
  setPoll(new Error('private exception'));
  const error = await request(port, '/api/action', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"twitch-poll"}',
  });
  assert.equal(error.status, 500);
  assert.doesNotMatch(error.body.toString(), /private exception/);
});

test('round directives reschedule the active timer and timeout advances only a due phase', async (t) => {
  const { app, timers, setTime, sendChat } = fixture();
  await listen(t, app);
  assert.equal(timers.size, 0);
  app.tick();
  sendChat({ name: 'alpha', text: '!join', privileged: false });
  sendChat({ name: 'beta', text: '!join', privileged: false });
  await app.action({ action: 'start' });
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 40_000);
  [...timers.values()][0].callback();
  assert.equal(app.state().game.phase, 'writing');
  assert.equal(timers.size, 1);
  setTime(app.state().game.deadline);
  [...timers.values()][0].callback();
  assert.equal(app.state().game.phase, 'results');
  assert.equal([...timers.values()][0].delay, 8_000);
  await app.action({ action: 'reset' });
  assert.equal(timers.size, 0);
});

test('Twitch joins launch the countdown and round timers without any browser polling', async (t) => {
  const { app, game, timers, setTime, sendChat } = fixture();
  await listen(t, app);
  assert.equal((await app.connect('fixture-token')).ok, true);
  assert.equal((await app.action({ action: 'settings', settings: { autoStart: true } })).ok, true);
  const join = (name) => sendChat({ name, text: '!join' });
  join('alpha');
  join('ALPHA');
  assert.equal(timers.size, 0);

  setTime(2_000);
  join('beta');
  const lobbyTimer = activeTimer(timers);
  assert.equal(lobbyTimer.delay, 15_000);
  setTime(5_000);
  join('BETA');
  join('gamma');
  assert.equal(activeTimer(timers), lobbyTimer);

  setTime(17_000);
  lobbyTimer.callback();
  assert.equal(game.state().phase, 'writing');
  assert.equal(game.state().participants.length, 3);
  const writingTimer = activeTimer(timers);
  assert.equal(writingTimer.delay, 40_000);
  sendChat({ name: 'alpha', text: '!acro Ants Bake Cakes' });

  setTime(57_000);
  writingTimer.callback();
  assert.equal(game.state().phase, 'voting');
  assert.equal(game.state().ballot.length, 1);
  const votingTimer = activeTimer(timers);
  assert.equal(votingTimer.delay, 25_000);
  sendChat({ name: 'beta', text: '!vote 1' });

  setTime(82_000);
  votingTimer.callback();
  assert.equal(game.state().phase, 'results');
  assert.equal(game.state().ballot[0].votes, 1);
  assert.equal(activeTimer(timers).delay, 8_000);
});

test('lobby settings replace or cancel countdowns and moderator controls still work', async (t) => {
  const { app, game, timers, setTime, sendChat } = fixture();
  await listen(t, app);
  const configure = (settings) => app.action({ action: 'settings', settings });
  const join = (name) => sendChat({ name, text: '!join' });
  const moderate = (text) => sendChat({ name: 'moderator', text, privileged: true });
  join('alpha');
  join('beta');
  assert.equal(timers.size, 0);

  assert.equal((await configure({ autoStart: true, autoStartSeconds: 10 })).ok, true);
  const initial = activeTimer(timers);
  assert.equal(initial.delay, 10_000);
  setTime(3_000);
  assert.equal((await configure({ autoStartSeconds: 20 })).ok, true);
  const rescheduled = activeTimer(timers);
  assert.notEqual(rescheduled, initial);
  assert.equal(rescheduled.delay, 20_000);
  assert.equal((await configure({ autoStart: false })).ok, true);
  assert.equal(timers.size, 0);

  setTime(25_000);
  assert.equal(game.state().phase, 'lobby');
  assert.equal((await configure({ autoStart: true })).ok, true);
  assert.equal(activeTimer(timers).delay, 20_000);
  moderate('!acroreset');
  assert.equal(timers.size, 0);
  assert.equal(game.state().participants.length, 0);

  join('alpha');
  join('beta');
  assert.equal(activeTimer(timers).delay, 20_000);
  moderate('!acrostart');
  assert.equal(game.state().phase, 'writing');
  assert.equal(activeTimer(timers).delay, 40_000);
});

test('zero-delay launch runs once and a finished game stays idle until reset', async (t) => {
  const { app, game, timers, setTime, sendChat } = fixture();
  await listen(t, app);
  assert.equal((await app.action({ action: 'settings', settings: { autoStart: true, autoStartSeconds: 0 } })).ok, true);
  sendChat({ name: 'alpha', text: '!join' });
  sendChat({ name: 'beta', text: '!join' });

  let now = 1_000;
  const fire = () => {
    const { callback, delay } = activeTimer(timers);
    now += delay;
    setTime(now);
    callback();
  };
  assert.equal(activeTimer(timers).delay, 1);
  fire();
  assert.equal(game.state().phase, 'writing');

  for (let phases = 0; phases < 30 && timers.size; phases++) fire();
  assert.equal(game.state().phase, 'finished');
  assert.equal(timers.size, 0);
  sendChat({ name: 'gamma', text: '!join' });
  assert.equal(game.state().phase, 'finished');
  assert.equal(timers.size, 0);

  assert.equal((await app.action({ action: 'reset' })).ok, true);
  assert.equal(game.state().phase, 'lobby');
  assert.equal(timers.size, 0);
  sendChat({ name: 'alpha', text: '!join' });
  sendChat({ name: 'beta', text: '!join' });
  assert.equal(activeTimer(timers).delay, 1);
});

test('local demo cancels pending Twitch approval and plays through the finale with sample entries and votes', async (t) => {
  const { app, sendChat, calls } = fixture();
  await listen(t, app);
  assert.equal((await app.action({ action: 'twitch-begin', clientId: 'fixtureclient' })).ok, true);
  assert.equal((await app.action({ action: 'demo' })).ok, true);
  assert.deepEqual(calls, [['begin', 'fixtureclient'], ['cancel']]);
  assert.equal((await app.action({ action: 'demo' })).ok, false);
  assert.equal((await app.action({ action: 'twitch-begin', clientId: 'fixtureclient' })).ok, false);
  assert.equal(app.state().demo, true);
  assert.equal(app.state().game.phase, 'writing');
  assert.ok(app.state().game.participants.length >= 2);
  let sawBallot = false;
  let sawVotes = false;
  let stages = 0;
  while (app.state().game.phase !== 'finished' && stages++ < 30) {
    await app.action({ action: 'next' });
    if (app.state().game.ballot.length >= 2) sawBallot = true;
    if (app.state().game.voterCount > 0) sawVotes = true;
  }
  assert.equal(sawBallot, true);
  assert.equal(sawVotes, true);
  assert.equal(app.state().game.phase, 'finished');
  assert.ok(app.state().game.champion);
  assert.equal((await app.action({ action: 'next' })).ok, false);
  sendChat({ name: 'viewer', text: '!acroreset', privileged: false });
  assert.equal(app.state().demo, true);
  sendChat({ name: 'moderator', text: '!acroreset', privileged: true });
  assert.equal(app.state().demo, false);
  assert.equal(app.state().game.phase, 'lobby');
});

test('start listens on localhost on a requested ephemeral port', async (t) => {
  const logs = [];
  const previousPort = process.env.PORT;
  process.env.PORT = '0';
  const starting = start({ token: '', channel: '', log: (line) => logs.push(line) });
  if (previousPort === undefined) delete process.env.PORT;
  else process.env.PORT = previousPort;
  const app = await starting;
  t.after(() => app.close());
  const address = app.server.address();
  assert.equal(address.address, '127.0.0.1');
  assert.ok(address.port > 0);
  assert.ok(logs.some((line) => line.includes('127.0.0.1')));
  assert.equal((await request(address.port, '/api/state')).status, 200);
});

test('start can report a configured Twitch connection failure without calling Twitch', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  const logs = [];
  const app = await start({ port: 0, token: 'fixture-token', channel: 'alpha', log: (line) => logs.push(line) });
  t.after(() => app.close());
  assert.equal(app.state().twitch.state, 'error');
  assert.equal(logs.length, 3);
  assert.doesNotMatch(logs.join(' '), /fixture-token/);
});

test('start uses port 4173 when no port is configured', async (t) => {
  const previousPort = process.env.PORT;
  delete process.env.PORT;
  const starting = start({ token: '', channel: '', log() {} });
  if (previousPort !== undefined) process.env.PORT = previousPort;
  try {
    const app = await starting;
    t.after(() => app.close());
    assert.equal(app.server.address().port, 4173);
  } catch (error) {
    assert.equal(error.code, 'EADDRINUSE');
    assert.equal(error.port, 4173);
  }
});

test('closing a server that never listened reports the lifecycle error', async () => {
  const { app, calls } = fixture();
  await assert.rejects(app.close(), { code: 'ERR_SERVER_NOT_RUNNING' });
  assert.deepEqual(calls, [['cancel'], ['disconnect']]);
});

import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createTwitch, createTwitchDeviceAuth, handleChat } from '../lib/twitch.js';

const IDENTITY = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';
const SOCKET = 'wss://eventsub.wss.twitch.tv/ws';
const TRANSFER = `${SOCKET}?reconnect_token=transfer`;
const SCOPE = 'user:read:chat';
const CHAT = 'channel.chat.message';
const HOUR = 3_600_000;
const user = { client_id: 'app', user_id: '12', login: 'retro', scopes: [SCOPE] };
const device = {
  device_code: 'server-confidential-device', expires_in: 30, interval: 5, user_code: 'PLAYER',
  verification_uri: 'https://www.twitch.tv/activate?public=true&device-code=PLAYER',
};

function reply(status, json = {}) {
  return { status, ok: status >= 200 && status < 300, json: async () => json };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { resolve, reject, promise };
}

function fakeClock() {
  let key = 0;
  const tasks = new Map();
  return {
    setTimeout(fn, delay) {
      tasks.set(++key, { fn, delay });
      return key;
    },
    clearTimeout(id) { tasks.delete(id); },
    delays: () => Array.from(tasks.values(), task => task.delay),
    async run(delay) {
      const [id, task] = Array.from(tasks).find(([, entry]) => entry.delay === delay);
      tasks.delete(id);
      task.fn();
      await setImmediate();
    },
  };
}

function fixture() {
  const requests = [];
  const responses = [];
  const sockets = [];
  const clock = fakeClock();
  const messages = [];
  const states = [];

  class Socket {
    constructor(url) {
      this.url = url;
      this.closed = 0;
      this.handlers = new Map();
      sockets.push(this);
    }
    addEventListener(type, handler) { this.handlers.set(type, handler); }
    emit(type, data) { this.handlers.get(type)({ data }); }
    message(type, payload, id = 'message-id') {
      this.emit('message', JSON.stringify({ metadata: { message_type: type, message_id: id }, payload }));
    }
    welcome(session = { id: 'session', keepalive_timeout_seconds: 10 }) {
      this.message('session_welcome', { session });
    }
    transfer(url) { this.message('session_reconnect', { session: { reconnect_url: url } }); }
    close() { this.closed++; }
  }

  const fetchImpl = (url, options) => {
    requests.push({ url, ...options });
    assert.ok(responses.length, `unexpected ${url}`);
    return responses.shift()();
  };
  const queue = (value, status = 200) => responses.push(() => reply(status, value));
  const twitch = createTwitch({
    onChat: message => messages.push(message), onStatus: status => states.push(status),
    fetchImpl, WebSocketImpl: Socket, clock,
  });

  async function connect(channel = '') {
    queue(user);
    if (channel && channel !== user.login) queue({ data: [{ id: '99' }] });
    await twitch.connect({ token: 'oauth:abc', channel });
    return sockets.at(-1);
  }

  async function ready() {
    const socket = await connect();
    queue({}, 202);
    socket.welcome();
    await setImmediate();
    return socket;
  }

  return { connect, ready, twitch, fetchImpl, queue, messages, states, requests, responses, sockets, clock };
}

function chat(socket, event = {}, id = 'one', type = CHAT) {
  socket.message('notification', {
    subscription: { type },
    event: { chatter_user_login: 'watcher', chatter_user_id: '34', message: { text: '!join' }, badges: [], ...event },
  }, id);
}

test('chat commands preserve answer text and require permission for game control', () => {
  const called = [];
  const game = Object.fromEntries(['join', 'submit', 'vote', 'start', 'advance', 'reset'].map(method => [
    method, (...args) => { called.push([method, ...args]); return method; },
  ]));
  const send = (text, privileged) => handleChat(game, { text, name: 'alice', privileged });
  assert.equal(send(' hi there '), null);
  assert.equal(send(' !JOIN  '), 'join');
  assert.equal(send('!AcRO Apples   Are Bright'), 'submit');
  assert.equal(send('!acro'), 'submit');
  assert.equal(send('!vote 123'), 'vote');
  assert.equal(send('!vote 0'), 'vote');
  assert.equal(send('!acrostart'), null);
  assert.equal(send('!acronext now', true), null);
  assert.equal(send('!acrostart', true), 'start');
  assert.equal(send('!acronext', true), 'advance');
  assert.equal(send('!acroreset', true), 'reset');
  assert.equal(send('!other', true), null);
  assert.deepEqual(called, [['join', 'alice'], ['submit', 'alice', 'Apples   Are Bright'], ['submit', 'alice', ''],
    ['vote', 'alice', 123], ['vote', 'alice', NaN], ['start'], ['advance'], ['reset']]);
});

test('default constructors and offline state return only public connection information', async () => {
  const twitch = createTwitch();
  const state = twitch.status();
  state.state = 'mutated';
  assert.equal(twitch.status().state, 'offline');
  assert.equal((await twitch.connect()).ok, false);
  assert.match(twitch.status().message, /access token/);
  assert.equal((await twitch.connect({ token: 'secret', channel: 'https://not-a-login.test' })).ok, false);
  assert.match(twitch.status().message, /channel login/);
  twitch.disconnect();
  assert.deepEqual(twitch.status(), { state: 'offline', channel: '', message: 'Twitch chat is offline.' });
  const auth = createTwitchDeviceAuth();
  assert.equal((await auth.begin()).ok, false);
  assert.equal((await auth.begin('bad client!')).ok, false);
});

test('validates Twitch and subscribes with the documented principal and channel', async () => {
  const f = fixture();
  const socket = await f.connect(' #Other_Streamer ');
  assert.deepEqual(f.requests.map(({ url, headers, redirect }) => ({ url, headers, redirect })), [
    { url: `${IDENTITY}/validate`, headers: { Authorization: 'OAuth abc' }, redirect: 'error' },
    { url: `${HELIX}/users?login=other_streamer`, headers: { Authorization: 'Bearer abc', 'Client-Id': 'app' }, redirect: 'error' },
  ]);
  assert.equal(socket.url, SOCKET);
  assert.equal(f.twitch.status().state, 'connecting');
  socket.emit('message', 'garbage');
  socket.emit('message', 'null');
  socket.emit('message', '{}');
  socket.message('session_welcome');
  chat(socket);
  assert.deepEqual(f.messages, []);
  f.queue({}, 202);
  socket.welcome({ id: 'first' });
  await setImmediate();
  socket.welcome();
  assert.deepEqual(JSON.parse(f.requests.at(-1).body), {
    type: CHAT, version: '1', condition: { broadcaster_user_id: '99', user_id: '12' },
    transport: { method: 'websocket', session_id: 'first' },
  });
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.states.map(state => state.state), ['connecting', 'connected']);
  assert.equal(f.twitch.status().channel, 'other_streamer');
  assert.doesNotMatch(JSON.stringify(f.states), /Bearer|OAuth|abc/);
  f.twitch.disconnect();
  assert.ok(f.requests[0].signal.aborted);
  assert.equal(socket.closed, 1);
  assert.deepEqual(f.clock.delays(), []);
});

test('rejects stale authorization, missing scopes, unavailable providers and unknown channels', async () => {
  const f = fixture();
  const connect = channel => f.twitch.connect({ token: 'secret', channel });
  f.queue({}, 401);
  assert.match((await connect('')).message, /expired or was revoked/);
  f.queue({}, 500);
  assert.match((await connect('')).message, /Could not reach/);
  for (const details of [{ client_id: '' }, { user_id: '' }, { login: '' }, { scopes: null }, { scopes: [] }]) {
    f.queue({ ...user, ...details });
    assert.match((await connect('')).message, /permission to read/);
  }
  f.queue(user);
  f.queue({}, 503);
  assert.match((await connect('different')).message, /look up/);
  f.queue(user);
  f.queue({ data: [] });
  assert.match((await connect('different')).message, /not found/);
  f.responses.push(() => Promise.reject(new Error('secret')));
  assert.doesNotMatch((await connect('')).message, /secret/);
  assert.deepEqual(f.sockets, []);
});

test('disconnecting or replacing a pending connection ignores outdated network results', async () => {
  const f = fixture();
  const validate = deferred();
  f.responses.push(() => validate.promise);
  const cancelledValidation = f.twitch.connect({ token: 'abc' });
  f.twitch.disconnect();
  validate.resolve(reply(200, user));
  assert.match((await cancelledValidation).message, /cancelled/);

  f.queue(user);
  const userLookup = deferred();
  f.responses.push(() => userLookup.promise);
  const cancelledLookup = f.twitch.connect({ token: 'abc', channel: 'elsewhere' });
  await setImmediate();
  const live = await f.connect('retro');
  userLookup.resolve(reply(200, { data: [{ id: '20' }] }));
  assert.match((await cancelledLookup).message, /cancelled/);
  assert.equal(f.sockets.length, 1);
  f.twitch.disconnect();
  live.emit('error');
  live.welcome();
  assert.deepEqual(f.clock.delays(), []);

  const disconnectedNetwork = deferred();
  f.responses.push(() => disconnectedNetwork.promise);
  const cancelled = f.twitch.connect({ token: 'abc' });
  f.twitch.disconnect();
  disconnectedNetwork.reject(new Error('aborted'));
  assert.match((await cancelled).message, /cancelled/);
});

test('delivers each chat event once and accepts moderation only for the chosen room', async () => {
  const f = fixture();
  const socket = await f.ready();
  socket.message('notification');
  socket.message('notification', { subscription: { type: CHAT } });
  chat(socket, {}, 'unknown', 'other.event');
  chat(socket, { source_broadcaster_user_id: '99', badges: [{ set_id: 'moderator' }] }, 'shared');
  chat(socket, {}, '');
  chat(socket, { chatter_user_login: '' }, 'missing-name');
  chat(socket, { message: undefined }, 'missing-message');
  chat(socket, { message: { text: 7 } }, 'bad-text');
  chat(socket, { badges: undefined }, 'viewer');
  chat(socket, {}, 'viewer');
  chat(socket, { chatter_user_login: 'host', chatter_user_id: '12' }, 'host');
  chat(socket, { chatter_user_login: 'helper', badges: [{ set_id: 'vips' }, { set_id: 'moderator' }] }, 'mod');
  chat(socket, { chatter_user_login: 'same', source_broadcaster_user_id: '12', badges: [{ set_id: 'subscriber' }] }, 'same');
  assert.deepEqual(f.messages, [
    { name: 'watcher', text: '!join', privileged: false }, { name: 'host', text: '!join', privileged: true },
    { name: 'helper', text: '!join', privileged: true }, { name: 'same', text: '!join', privileged: false },
  ]);
  for (let i = 0; i < 1024; i++) chat(socket, {}, `message-${i}`);
  chat(socket, {}, 'viewer');
  assert.equal(f.messages.length, 1029);
  socket.message('revocation');
  assert.equal(f.twitch.status().state, 'error');
  assert.equal(socket.closed, 1);
  assert.deepEqual(f.clock.delays(), []);
});

test('accepts Twitch handoff without a new subscription and drops stale socket events', async () => {
  const f = fixture();
  const socket = await f.ready();
  socket.transfer('broken');
  socket.transfer('wss://evil.example/ws');
  socket.transfer('wss://me@eventsub.wss.twitch.tv/ws');
  socket.transfer('wss://:pwd@eventsub.wss.twitch.tv/ws');
  socket.transfer(`${SOCKET}#fragment`);
  socket.message('session_reconnect');
  socket.message('session_reconnect', {});
  assert.equal(f.sockets.length, 1);
  socket.transfer(TRANSFER);
  socket.transfer(TRANSFER);
  assert.equal(f.sockets.length, 2);
  assert.equal(f.sockets[1].url, TRANSFER);
  chat(socket, {}, 'previous');
  f.sockets[1].welcome();
  chat(f.sockets[1], {}, 'previous');
  chat(f.sockets[1], {}, 'new');
  chat(socket, {}, 'stale');
  socket.emit('close');
  assert.equal(f.messages.length, 2);
  assert.equal(f.requests.length, 2);
  assert.equal(socket.closed, 1);
  assert.equal(f.twitch.status().state, 'connected');
});

test('failed handoff keeps an open primary; closed primary can still complete a handoff', async () => {
  const f = fixture();
  const socket = await f.ready();
  socket.transfer(TRANSFER);
  f.sockets[1].emit('error');
  assert.equal(f.twitch.status().state, 'connected');
  socket.transfer(TRANSFER);
  socket.emit('close');
  assert.equal(f.twitch.status().state, 'connected');
  f.sockets[2].welcome();
  assert.equal(f.twitch.status().state, 'connected');
  f.sockets[2].transfer(TRANSFER);
  f.twitch.disconnect();
  assert.equal(f.sockets[2].closed, 1);
  assert.equal(f.sockets[3].closed, 1);
});

test('watchdogs, transient subscriptions, and network disconnects retry with backoff', async () => {
  const f = fixture();
  await f.connect();
  await f.clock.run(12000);
  assert.equal(f.twitch.status().state, 'connecting');
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000]) {
    await f.clock.run(delay);
    f.sockets.at(-1).emit('error');
  }
  await f.clock.run(30000);
  f.queue({}, 503);
  f.sockets.at(-1).welcome();
  await setImmediate();
  await f.clock.run(30000);
  const socket = f.sockets.at(-1);
  f.queue({}, 202);
  socket.welcome({ id: 'fresh', keepalive_timeout_seconds: 20 });
  await setImmediate();
  socket.message('session_keepalive');
  assert.deepEqual(f.clock.delays(), [HOUR, 20500]);
  await f.clock.run(20500);
  assert.deepEqual(f.clock.delays(), [HOUR, 1000]);
  assert.equal(socket.closed, 1);
  f.twitch.disconnect();
});

test('permission failures surface without retrying and stale subscription results cannot change state', async () => {
  const f = fixture();
  for (const status of [401, 403]) {
    const socket = await f.connect();
    f.queue({}, status);
    socket.welcome();
    await setImmediate();
    assert.match(f.twitch.status().message, /denied access/);
    assert.deepEqual(f.clock.delays(), []);
  }
  for (const status of [202, 403]) {
    const socket = await f.connect();
    const subscription = deferred();
    f.responses.push(() => subscription.promise);
    socket.welcome();
    socket.emit('close');
    subscription.resolve(reply(status));
    await setImmediate();
    assert.equal(f.twitch.status().state, 'connecting');
  }
  const socket = await f.connect();
  const subscription = deferred();
  f.responses.push(() => subscription.promise);
  socket.welcome();
  f.twitch.disconnect();
  subscription.resolve(reply(403));
  await setImmediate();
  assert.equal(f.twitch.status().state, 'offline');
});

test('validates hourly, retries temporary failures, and ends a revoked session', async () => {
  const f = fixture();
  const socket = await f.ready();
  f.queue(user);
  await f.clock.run(HOUR);
  assert.equal(f.twitch.status().state, 'connected');
  f.queue({}, 503);
  await f.clock.run(HOUR);
  assert.ok(f.clock.delays().includes(60000));
  f.queue({}, 401);
  await f.clock.run(60000);
  assert.match(f.twitch.status().message, /expired or was revoked/);
  assert.equal(socket.closed, 1);
  assert.deepEqual(f.clock.delays(), []);

  for (const status of [200, 401]) {
    await f.ready();
    const validation = deferred();
    f.responses.push(() => validation.promise);
    await f.clock.run(HOUR);
    f.twitch.disconnect();
    validation.resolve(reply(status, user));
    await setImmediate();
    assert.equal(f.twitch.status().state, 'offline');
    assert.deepEqual(f.clock.delays(), []);
  }
});

function deviceFixture() {
  const f = fixture();
  let time = 1000;
  const auth = createTwitchDeviceAuth({ fetchImpl: f.fetchImpl, now: () => time });
  return { ...f, ...auth, tick: seconds => { time += seconds * 1000; } };
}

test('device authentication gives the host a public activation code and consumes the token once', async () => {
  const f = deviceFixture();
  f.queue(device);
  const verification = await f.begin(' client123  ');
  assert.deepEqual(verification, { ok: true, message: 'Authorize AcroChat on Twitch.', verificationUrl: device.verification_uri,
    userCode: 'PLAYER', interval: 5, expiresAt: 31000 });
  assert.deepEqual(Object.fromEntries(f.requests[0].body), { client_id: 'client123', scopes: SCOPE });
  assert.equal(f.requests[0].url, `${IDENTITY}/device`);
  assert.equal((await f.poll()).status, 'waiting');
  assert.equal(f.requests.length, 1);
  f.tick(5);
  const grant = deferred();
  f.responses.push(() => grant.promise);
  const pendingPoll = f.poll();
  assert.equal((await f.poll()).status, 'waiting');
  grant.resolve(reply(400, { message: 'authorization_pending' }));
  assert.equal((await pendingPoll).status, 'waiting');
  f.tick(5);
  f.queue({ access_token: 'access-token', refresh_token: 'not-used' });
  const authorized = await f.poll();
  assert.deepEqual(authorized, { status: 'authorized', token: 'access-token', message: 'Twitch authorization received.' });
  assert.equal(f.requests[2].url, `${IDENTITY}/token`);
  assert.deepEqual(Object.fromEntries(f.requests[2].body), {
    client_id: 'client123', scopes: SCOPE, device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  assert.equal((await f.poll()).status, 'error');
});

test('device authorization handles invalid app settings, unexpected data, and network errors', async () => {
  const f = deviceFixture();
  const unavailable = { ok: false, message: 'Twitch sign-in is unavailable. Try again later.' };
  assert.deepEqual(await f.begin(undefined), unavailable);
  assert.deepEqual(await f.begin('bad client!'), unavailable);
  f.queue({}, 400);
  assert.deepEqual(await f.begin('client'), unavailable);
  for (const change of [{ device_code: undefined }, { user_code: '' }, { expires_in: 'test' }, { expires_in: 0 },
    { interval: '2' }, { interval: 0 }, { verification_uri: 'https://not-twitch.test/activate' }]) {
    f.queue({ ...device, ...change });
    assert.match((await f.begin('client')).message, /invalid device activation/);
  }
  f.responses.push(() => Promise.reject(new Error('offline')));
  assert.match((await f.begin('client')).message, /Could not start/);
  f.queue(device);
  await f.begin('client');
  f.tick(30);
  assert.match((await f.poll()).message, /expired/);
});

test('device polling backs off and recovers from slow-down signals and transient errors', async () => {
  const f = deviceFixture();
  f.queue({ ...device, expires_in: 300 });
  await f.begin('client');
  f.tick(5);
  f.queue({}, 429);
  assert.equal((await f.poll()).status, 'waiting');
  f.tick(5);
  assert.equal((await f.poll()).status, 'waiting');
  assert.equal(f.requests.length, 2);
  f.tick(5);
  f.queue({ message: 'slow_down' }, 400);
  assert.equal((await f.poll()).status, 'waiting');
  f.tick(15);
  f.queue({}, 500);
  assert.equal((await f.poll()).status, 'waiting');
  f.tick(15);
  f.responses.push(() => Promise.reject(new Error('offline')));
  assert.equal((await f.poll()).status, 'waiting');
  f.tick(15);
  f.queue({});
  assert.match((await f.poll()).message, /did not authorize/);
});

test('cancelling device authorization invalidates fetch and poll results', async () => {
  const f = deviceFixture();
  const initiation = deferred();
  f.responses.push(() => initiation.promise);
  const begun = f.begin('client');
  f.cancel();
  initiation.resolve(reply(200, device));
  assert.match((await begun).message, /cancelled/);

  const decoded = deferred();
  f.responses.push(() => ({ ok: true, json: () => decoded.promise }));
  const started = f.begin('client');
  await setImmediate();
  f.cancel();
  decoded.resolve(device);
  assert.match((await started).message, /cancelled/);

  for (const rejected of [false, true]) {
    f.queue(device);
    await f.begin('client');
    f.tick(5);
    const grant = deferred();
    f.responses.push(() => grant.promise);
    const poll = f.poll();
    f.cancel();
    if (rejected) grant.reject(new Error('aborted'));
    else grant.resolve(reply(200, { access_token: 'discard' }));
    assert.match((await poll).message, /cancelled/);
  }
});

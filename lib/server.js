import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import manifest from '../package.json' with { type: 'json' };
import { createGame } from './game.js';
import { createTwitch, createTwitchDeviceAuth, handleChat } from './twitch.js';

const PAGES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/overlay', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/chela-one.ttf', ['chela-one.ttf', 'font/ttf']],
  ['/chela-one-OFL.txt', ['chela-one-OFL.txt', 'text/plain; charset=utf-8']],
]);
const BODY_LIMIT = 8192;
const ACROCHAT_TWITCH_CLIENT_ID = 'fj832t84w5osv8lq51vlmw6bs60r1s';
const DEMO_PLAYERS = ['violet_vcr', 'pixel_ghost', 'turbo_tape'];
const DEMO_WORDS = {
  A: ['Awkward', 'Alien', 'Atomic'], B: ['Bumbling', 'Banana', 'Bubble'], C: ['Cosmic', 'Casually', 'Crunchy'],
  D: ['Disco', 'Dueling', 'Dramatic'], E: ['Electric', 'Exhausted', 'Extra'], F: ['Funky', 'Fleeing', 'Forbidden'],
  G: ['Glowing', 'Goblin', 'Gigantic'], H: ['Haunted', 'Hiccuping', 'Hologram'], I: ['Invisible', 'Irritable', 'Instant'],
  L: ['Lemon', 'Lost', 'Laser'], M: ['Moody', 'Microwave', 'Midnight'], N: ['Neon', 'Napping', 'Noisy'],
  O: ['Orbiting', 'Octopus', 'Overdue'], P: ['Pixelated', 'Penguin', 'Polka'], R: ['Retro', 'Racing', 'Robot'],
  S: ['Singing', 'Suspicious', 'Sparkling'], T: ['Tiny', 'Timekeeping', 'Turbo'], U: ['Underground', 'Upside-down', 'Ultraviolet'],
  W: ['Wobbly', 'Wandering', 'Waffle'],
};

const result = (ok, message) => ({ ok, message });

function send(response, status, type, body) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  response.end(body);
}

function sendJson(response, status, data) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

async function readAction(request, response) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    sendJson(response, 415, result(false, 'Use an application/json request.'));
    return null;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= BODY_LIMIT) chunks.push(chunk);
  }
  if (size > BODY_LIMIT) {
    sendJson(response, 413, result(false, 'This request is too large.'));
    return null;
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data.action === 'string') return data;
  } catch {
    // Invalid JSON and invalid action shapes have the same public error.
  }
  sendJson(response, 400, result(false, 'Send a valid game action.'));
  return null;
}

export function createAcroServer({
  now = Date.now,
  game = createGame({ now }),
  makeTwitch = createTwitch,
  deviceAuth = createTwitchDeviceAuth({ now }),
  twitchClientId = process.env.TWITCH_CLIENT_ID ?? ACROCHAT_TWITCH_CLIENT_ID,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  let demo = false;
  let timer;
  let scheduledDeadline = null;
  const twitch = makeTwitch({ onChat: (chat) => dispatchChat(chat) });

  function seedDemo() {
    const { phase, mode, finalists, letters, ballot, stage } = game.state();
    if (phase === 'writing') {
      const writers = mode === 'summit' ? finalists : DEMO_PLAYERS;
      writers.forEach((name, index) => {
        const answer = letters.map(letter => DEMO_WORDS[letter][index]).join(' ');
        game.submit(name, answer);
      });
    }
    if (phase === 'voting' && ballot.length) {
      game.vote('demo_voter_one', ballot[(stage - 1) % ballot.length].number);
      game.vote('demo_voter_two', ballot[stage % ballot.length].number);
    }
  }

  function armTimer() {
    const { deadline } = game.state();
    if (deadline === scheduledDeadline) return;
    cancel(timer);
    scheduledDeadline = deadline;
    if (deadline !== null) {
      timer = schedule(() => {
        scheduledDeadline = null;
        tick();
        armTimer();
      }, Math.max(1, deadline - now()));
    }
  }

  function advance() {
    const advanced = game.advance();
    if (demo && advanced.ok) seedDemo();
    armTimer();
    return advanced;
  }

  function startGame() {
    const started = game.start();
    armTimer();
    return started;
  }

  function tick() {
    const { deadline, phase } = game.state();
    if (deadline === null || deadline > now()) return;
    if (phase === 'lobby') startGame();
    else advance();
  }

  function state() {
    tick();
    return { game: game.state(), twitch: twitch.status(), demo };
  }

  function dispatchChat(chat) {
    tick();
    if (demo && /^!acroreset\s*$/i.test(chat.text.trim()) && chat.privileged) demo = false;
    const response = handleChat(game, chat);
    armTimer();
    return response;
  }

  function connect(token, channel = '') {
    return twitch.connect({ token, channel });
  }

  async function action(payload) {
    tick();
    switch (payload.action) {
      case 'start': return startGame();
      case 'next': return advance();
      case 'reset': {
        demo = false;
        const reset = game.reset();
        armTimer();
        return reset;
      }
      case 'settings': {
        const configured = game.configure(payload.settings);
        armTimer();
        return configured;
      }
      case 'remove': return game.remove(payload.number);
      case 'chat': {
        if (typeof payload.text !== 'string' || payload.text.length > 300) return result(false, 'Enter a chat command.');
        if (['connecting', 'connected'].includes(twitch.status().state)) return result(false, 'Local chat is disabled while Twitch is connected.');
        return dispatchChat({ name: payload.name, text: payload.text }) ?? result(false, 'Use !join, !acro, or !vote.');
      }
      case 'demo': {
        if (['connecting', 'connected'].includes(twitch.status().state)) return result(false, 'Disconnect Twitch to play a local demo.');
        if (game.state().phase !== 'lobby' || game.state().participants.length) return result(false, 'Open an empty lobby to start a demo.');
        deviceAuth.cancel();
        demo = true;
        for (const name of DEMO_PLAYERS) game.join(name);
        startGame();
        seedDemo();
        return result(true, 'Demo started. Advance through phases or try a local chat command.');
      }
      case 'twitch-begin': {
        if (demo) return result(false, 'Open a new lobby to connect to Twitch.');
        if (['connecting', 'connected'].includes(twitch.status().state)) return result(false, 'Disconnect Twitch before starting a new authorization.');
        return deviceAuth.begin(payload.clientId ?? twitchClientId);
      }
      case 'twitch-poll': {
        const { status, token, message } = await deviceAuth.poll();
        if (status === 'authorized') {
          const connection = await connect(token);
          return { ...connection, status: connection.ok ? 'authorized' : 'error' };
        }
        return { ...result(status === 'waiting', message), status };
      }
      case 'twitch-disconnect':
        deviceAuth.cancel();
        twitch.disconnect();
        return result(true, 'Twitch disconnected.');
      default: return result(false, 'Unknown game action.');
    }
  }

  async function respond(request, response) {
    const { headers, method } = request;
    const port = request.socket.localPort;
    if (headers.host !== `127.0.0.1:${port}` && headers.host !== `localhost:${port}`) {
      sendJson(response, 403, result(false, 'Use the local AcroChat address.'));
      return;
    }
    const path = request.url.split('?')[0];
    if (method === 'GET' && path === '/api/state') {
      sendJson(response, 200, state());
      return;
    }
    if (method === 'POST' && path === '/api/action') {
      if (headers.origin && headers.origin !== `http://${headers.host}`) {
        sendJson(response, 403, result(false, 'A local origin is required.'));
        return;
      }
      const payload = await readAction(request, response);
      if (payload) sendJson(response, 200, { ...await action(payload), state: state() });
      return;
    }
    const asset = PAGES.get(path);
    if (method === 'GET' && asset) {
      const [file, type] = asset;
      let contents = await readFile(new URL(`../public/${file}`, import.meta.url));
      if (file === 'index.html') {
        const versionLabel = path === '/' ? `<span id="app-version">Version ${manifest.version}</span>` : '';
        contents = contents.toString('utf8').replace('<!-- app-version -->', versionLabel);
      }
      send(response, 200, type, contents);
      return;
    }
    sendJson(response, 404, result(false, 'This page does not exist.'));
  }

  const server = createServer((request, response) => {
    void respond(request, response).catch(() => {
      sendJson(response, 500, result(false, 'AcroChat could not complete the request.'));
    });
  });

  function close() {
    cancel(timer);
    deviceAuth.cancel();
    twitch.disconnect();
    return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  return { server, action, state, tick, close, connect };
}

export async function start({
  port = process.env.PORT ?? 4173,
  token = process.env.TWITCH_CHAT_TOKEN,
  channel = process.env.TWITCH_CHANNEL,
  log = console.log,
} = {}) {
  const instance = createAcroServer();
  await new Promise((resolve, reject) => {
    instance.server.once('error', reject);
    instance.server.listen(Number(port), '127.0.0.1', resolve);
  });
  const address = `http://127.0.0.1:${instance.server.address().port}`;
  log(`AcroChat control room: ${address}`);
  log(`OBS browser source:    ${address}/overlay`);
  if (token) {
    const response = await instance.connect(token, channel);
    log(response.message);
  }
  return instance;
}

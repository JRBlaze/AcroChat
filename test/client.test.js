import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createGame } from '../lib/game.js';

const markup = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const client = new URL('../public/app.js', import.meta.url);
const local = { state: 'offline', channel: '', message: '' };

function virtualWindow(path) {
  const dom = new JSDOM(markup, { url: new URL(path, 'http://127.0.0.1:4173') });
  const { window } = dom;
  window.HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  window.HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new window.Event('close'));
  };
  return dom;
}

async function view(t, { path = '/', names = [] } = {}) {
  const { mount } = await import(client.href);
  const dom = virtualWindow(path);
  const { document, Event } = dom.window;
  let time = 10_000;
  const game = createGame({ now: () => time, random: () => 0 });
  for (const name of names) game.join(name);
  let twitch = local;
  let demo = false;
  let getOverride;
  let postOverride;
  const calls = [];
  const active = new Map();
  let serial = 0;
  const snapshot = () => ({ game: game.state(), twitch, demo });
  const json = (data, status = 200) => Response.json(data, { status });
  const fetchImpl = async (url, options) => {
    const path = new URL(url, document.URL).pathname;
    if (path === '/api/state') return getOverride ? getOverride() : json(snapshot());
    assert.equal(path, '/api/action');
    assert.equal(options.method, 'POST');
    const packet = JSON.parse(options.body);
    calls.push(packet);
    if (postOverride) return postOverride(packet, snapshot);
    const actions = {
      start: () => game.start(),
      next: () => game.advance(),
      reset: () => game.reset(),
      remove: () => game.remove(packet.number),
      settings: () => game.configure(packet.settings),
      chat: () => game.join(packet.name),
      demo: () => {
        demo = true;
        return { ok: true, message: 'Demo running.' };
      },
    };
    return json({ ...actions[packet.action](), state: snapshot() });
  };
  const wait = (callback, interval) => {
    const handle = ++serial;
    active.set(handle, { callback, interval });
    return handle;
  };
  const instance = mount(document, {
    fetchImpl, wait, stop: (handle) => active.delete(handle), now: () => time,
  });
  t.after(() => {
    instance.destroy();
    dom.window.close();
  });
  await instance.refresh();
  await setImmediate();
  return {
    game, document, instance, calls, active, snapshot, json, Event,
    select: (selector) => document.querySelector(selector),
    advanceTime: (amount) => { time += amount; },
    setTwitch: (value) => { twitch = value; },
    mockGet: (method) => { getOverride = method; },
    mockPost: (method) => { postOverride = method; },
    tick: async () => {
      for (const { callback } of [...active.values()]) await callback();
      await setImmediate();
    },
  };
}

async function fillAndSubmit({ select, Event }, type, fields) {
  const form = select(`form[data-form="${type}"]`);
  for (const [name, value] of Object.entries(fields)) {
    const input = form.elements.namedItem(name);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await setImmediate();
  return form;
}

test('loading the browser module starts fetching the board automatically', async () => {
  const dom = virtualWindow('/overlay');
  const { document } = dom.window;
  const original = { document: globalThis.document, fetch: globalThis.fetch, setInterval: globalThis.setInterval };
  let fetched = 0;
  globalThis.document = document;
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url, document.URL).pathname, '/api/state');
    fetched++;
    return Response.json({ game: createGame().state(), twitch: local, demo: false });
  };
  globalThis.setInterval = () => 0;
  try {
    await import(client.href);
    await setImmediate();
    assert.equal(fetched, 1);
    assert.match(document.querySelector('#phase').textContent, /lobby/i);
  } finally {
    delete globalThis.document;
    Object.assign(globalThis, { fetch: original.fetch, setInterval: original.setInterval });
    if (original.document) globalThis.document = original.document;
    dom.window.close();
  }
});

test('the shipped game page has distinctly labeled and native host controls', () => {
  const dom = virtualWindow('/');
  const { document, getComputedStyle } = dom.window;
  const styles = document.createElement('style');
  styles.textContent = stylesheet;
  document.head.append(styles);
  assert.equal(document.querySelector('h1').textContent, 'Game room');
  assert.equal(document.querySelectorAll('#landscape, [data-tier], canvas').length, 0);
  const stage = document.querySelector('.stage');
  assert.equal(getComputedStyle(stage).textAlign, 'center');
  assert.equal(stage.querySelector('#letters').getAttribute('aria-label'), 'Prompt initials');
  assert.equal(stage.querySelector('#clock').tagName, 'TIME');
  assert.equal(document.querySelector('[href="/overlay"]').textContent.trim(), '↗ Stream overlay');
  const start = document.querySelector('[data-action="start"]');
  assert.equal(start.textContent, 'Start game');
  assert.equal(start.disabled, true);
  const twitch = document.querySelector('#twitch');
  assert.match(twitch.textContent, /broadcaster account/);
  assert.equal(twitch.querySelector('input, a[href*="dev.twitch.tv"]'), null);
  assert.equal(twitch.querySelector('[data-action="twitch-begin"]').textContent, 'Get Twitch sign-in code');
  const autoStart = document.querySelector('input[name="autoStart"]');
  assert.match(autoStart.labels[0].textContent, /Auto-start when two players join/);
  assert.equal(getComputedStyle(autoStart.labels[0]).display, 'flex');
  const delay = document.querySelector('input[name="autoStartSeconds"]');
  assert.equal(delay.min, '0');
  assert.equal(delay.max, '300');
  assert.ok(document.querySelector('script[src="/app.js"]'));
  dom.window.close();
});

test('local simulator joins players, lobby settings persist, and host controls progress the game', async (t) => {
  const fixture = await view(t);
  const { game, instance, select, calls } = fixture;
  assert.match(select('#phase').textContent, /lobby/i);
  assert.match(select('#prompt').textContent, /Ready to play\?/);
  assert.equal(select('#primary').disabled, true);

  select('[data-dialog="help"]').click();
  assert.equal(select('#help').open, true);
  select('#help [data-close]').click();
  assert.equal(select('#help').open, false);

  select('[data-dialog="settings"]').click();
  assert.equal(select('#settings').open, true);
  assert.equal(select('[name="writingSeconds"]').value, '40');
  assert.equal(select('[name="autoStart"]').checked, false);
  assert.equal(select('[name="autoStartSeconds"]').value, '15');
  await fillAndSubmit(fixture, 'settings', { writingSeconds: 35, votingSeconds: 15, resultsSeconds: 3 });
  assert.deepEqual(calls.at(-1), {
    action: 'settings', settings: { writingSeconds: 35, votingSeconds: 15, resultsSeconds: 3, autoStart: false, autoStartSeconds: 15 },
  });
  assert.equal(game.state().settings.writingSeconds, 35);

  await fillAndSubmit(fixture, 'chat', { name: 'alpha', text: '!join' });
  assert.deepEqual(calls.at(-1), { action: 'chat', name: 'alpha', text: '!join' });
  assert.equal(select('#primary').disabled, true);
  await fillAndSubmit(fixture, 'chat', { name: 'beta', text: '!join' });
  assert.equal(select('#primary').disabled, false);
  assert.match(select('#scores').textContent, /alpha.*beta/s);

  select('#primary').click();
  await setImmediate();
  assert.deepEqual(calls.at(-1), { action: 'start' });
  assert.equal(game.state().phase, 'writing');
  assert.deepEqual([...select('#letters').children].map((element) => element.textContent), ['A', 'B', 'C']);
  assert.equal(select('#clock').hidden, false);
  assert.equal(select('#round-label').textContent, 'Round 1 / 5');
  assert.equal(select('#stage-footer').textContent, '5 regular rounds');
  assert.match(select('#prompt').textContent, /interstellar customer complaint/i);
  assert.equal(select('#ballot').hidden, true);

  select('#primary').click();
  await setImmediate();
  assert.deepEqual(calls.at(-1), { action: 'next' });
  assert.equal(game.state().phase, 'results');

  select('[data-action="reset"]').click();
  await setImmediate();
  assert.deepEqual(calls.at(-1), { action: 'reset' });
  assert.equal(game.state().phase, 'lobby');
  await instance.dispatch({ action: 'demo' });
  assert.deepEqual(calls.at(-1), { action: 'demo' });
  assert.match(select('#connection').textContent, /demo/i);
});

test('the host and overlay show the auto-start countdown and hide it after the host turns it off', async (t) => {
  const host = await view(t);
  const overlay = await view(t, { path: '/overlay' });
  overlay.mockGet(() => overlay.json(host.snapshot()));
  const { select, calls } = host;

  select('[data-dialog="settings"]').click();
  await fillAndSubmit(host, 'settings', { autoStart: true, autoStartSeconds: 12 });
  assert.equal(calls.at(-1).settings.autoStart, true);
  assert.equal(calls.at(-1).settings.autoStartSeconds, 12);
  assert.match(select('#prompt').textContent, /starts automatically once two players are in/i);
  assert.equal(select('#clock').hidden, true);

  await fillAndSubmit(host, 'chat', { name: 'alpha', text: '!join' });
  await fillAndSubmit(host, 'chat', { name: 'beta', text: '!join' });
  await overlay.instance.refresh();
  for (const screen of [host, overlay]) {
    assert.equal(screen.select('#phase').textContent, 'Lobby');
    assert.equal(screen.select('#round-label').textContent, 'Starting in');
    assert.equal(screen.select('#clock').hidden, false);
    assert.equal(screen.select('#clock').textContent, '00:12');
    assert.match(screen.select('#prompt').textContent, /still join before the countdown ends/i);
    assert.match(screen.select('#phase-hint').textContent, /!join/);
  }
  assert.equal(select('#primary').disabled, false);
  assert.equal(overlay.select('#primary'), null);

  host.advanceTime(4_000);
  overlay.advanceTime(4_000);
  await Promise.all([host.tick(), overlay.tick()]);
  await fillAndSubmit(host, 'chat', { name: 'late_guest', text: '!join' });
  assert.match(select('#scores').textContent, /late_guest/);
  assert.equal(select('#clock').textContent, '00:08');
  assert.equal(overlay.select('#clock').textContent, '00:08');

  select('[data-dialog="settings"]').click();
  assert.equal(select('[name="autoStart"]').checked, true);
  assert.equal(select('[name="autoStartSeconds"]').value, '12');
  await fillAndSubmit(host, 'settings', { autoStart: false });
  await overlay.instance.refresh();
  assert.equal(calls.at(-1).settings.autoStart, false);
  for (const screen of [host, overlay]) {
    assert.equal(screen.select('#round-label').textContent, 'Lobby open');
    assert.equal(screen.select('#clock').hidden, true);
  }
});

test('an anonymous ballot is rendered as text, removals are reflected, and the results name authors', async (t) => {
  const { game, instance, select, calls, document } = await view(t, { names: ['alpha', 'beta'] });
  game.start();
  game.submit('alpha', 'Awesome Babbling Crocodiles');
  await instance.refresh();
  assert.match(select('#phase-hint').textContent, /\b1 entry\b/);
  game.submit('beta', 'Amazing Billy Cooks');
  game.advance();
  await instance.refresh();

  assert.equal(select('#ballot').hidden, false);
  assert.match(select('#ballot').textContent, /Awesome Babbling Crocodiles.*Amazing Billy Cooks/s);
  assert.doesNotMatch(select('#ballot').textContent, /alpha|beta/);
  const remove = [...select('#ballot').querySelectorAll('button')].at(-1);
  remove.click();
  await setImmediate();
  assert.deepEqual(calls.at(-1), { action: 'remove', number: 2 });
  assert.doesNotMatch(select('#ballot').textContent, /Amazing Billy Cooks/);

  game.vote('audience', 1);
  game.advance();
  await instance.refresh();
  assert.match(select('#ballot').textContent, /alpha/);
  assert.equal(select('#ballot').querySelectorAll('button').length, 0);
  assert.match(select('#scores').textContent, /alpha.*6/s);
  assert.equal(document.querySelectorAll('#ballot img').length, 0);
});

test('overlay renders literal text, hides host components, and shows writing and champion by phase', async (t) => {
  const { calls, document, game, instance, select, mockGet, json, snapshot } = await view(t, { path: '/overlay', names: ['alpha', 'beta'] });
  assert.ok(document.body.classList.contains('overlay'));
  assert.equal(document.querySelectorAll('.host-only, dialog').length, 0);
  await instance.dispatch({ action: 'reset' });
  assert.deepEqual(calls, []);
  const untrusted = '<b data-test="unsafe">literal</b>';
  game.start();
  const sample = { ...snapshot().game, category: untrusted };
  mockGet(() => json({ ...snapshot(), game: sample }));
  await instance.refresh();
  assert.match(select('#prompt').textContent, /<b data-test="unsafe">literal<\/b>/);
  assert.equal(document.querySelector('[data-test="unsafe"]'), null);

  Object.assign(sample, {
    phase: 'voting',
    ballot: [{ number: 1, text: untrusted }],
  });
  await instance.refresh();
  assert.equal(select('#ballot').querySelector('button'), null);
  assert.match(select('#ballot').textContent, /<b data-test="unsafe">literal<\/b>/);

  Object.assign(sample, {
    phase: 'finished', mode: 'summit', champion: 'alpha', stage: 3, totalStages: 3, deadline: null,
    finalists: ['alpha'], participants: [{ name: 'alpha', score: 23, summitScore: 5 }, { name: 'beta', score: 0, summitScore: 0 }],
    ballot: [{ number: 1, text: untrusted, author: 'alpha', votes: 0, points: 0, winner: false, fastest: false }],
  });
  await instance.refresh();
  assert.match(select('#prompt').textContent, /alpha/i);
  assert.equal(select('#round-label').textContent, 'Finale 3 / 3');
  assert.match(select('#scores').textContent, /alpha.*5 pts/s);
  assert.doesNotMatch(select('#scores').textContent, /beta/);
  assert.equal(select('#clock').hidden, true);
  sample.champion = null;
  await instance.refresh();
  assert.doesNotMatch(select('#prompt').textContent, /alpha/i);
});

test('the overlay cycles large ballots by number and prioritizes winning results', async (t) => {
  const names = Array.from({ length: 11 }, (_, index) => `guest_${index + 1}`);
  const overlay = await view(t, { path: '/overlay', names });
  const host = await view(t);
  const { game, instance, select, tick, advanceTime } = overlay;
  const numbers = (select) => [...select('#ballot').querySelectorAll('li > strong')]
    .map(element => Number(element.textContent));
  host.mockGet(() => host.json(overlay.snapshot()));
  game.start();
  names.forEach((name, index) => game.submit(name, `Acro Ballot Choice${index + 1}`));
  game.advance();
  await instance.refresh();
  await host.instance.refresh();
  assert.match(select('#ballot').textContent, /Page 1 \/ 2/i);
  assert.deepEqual(numbers(select), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(numbers(host.select), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

  advanceTime(7_000);
  await tick();
  assert.match(select('#ballot').textContent, /Page 2 \/ 2/i);
  assert.deepEqual(numbers(select), [9, 10, 11]);
  advanceTime(7_000);
  await tick();
  assert.match(select('#ballot').textContent, /Page 1 \/ 2/i);
  assert.deepEqual(numbers(select), [1, 2, 3, 4, 5, 6, 7, 8]);

  game.vote('audience_one', 11);
  game.vote('audience_two', 11);
  game.vote('audience_three', 10);
  game.advance();
  await instance.refresh();
  await host.instance.refresh();
  assert.deepEqual(numbers(select), [11, 10, 1, 2, 3, 4, 5, 6]);
  assert.equal(select('#ballot .winning-entry strong').textContent, '11');
  assert.equal(numbers(host.select).length, names.length);
});

test('Twitch sign-in sends no credentials and shows the verification, connection, and disconnect controls', async (t) => {
  const { select, calls, mockPost, setTwitch, json, advanceTime, tick, snapshot } = await view(t);
  select('#twitch-button').click();
  assert.equal(select('#twitch').open, true);
  assert.equal(select('#twitch-sign-in').hidden, false);
  assert.equal(select('#device').hidden, true);
  let polls = 0;
  mockPost((packet) => {
    switch (packet.action) {
      case 'twitch-begin':
        return json({
          ok: true,
          message: 'Open Twitch Activation.',
          state: snapshot(),
          userCode: 'ZIGG-1234',
          verificationUrl: 'https://www.twitch.tv/activate',
          interval: 5,
          expiresAt: 40_000,
        });
      case 'twitch-poll':
        if (++polls === 1) return json({ ok: true, status: 'waiting', state: snapshot() });
        setTwitch({ state: 'connected', channel: 'acrohost', message: '' });
        return json({ ok: true, status: 'authorized', state: snapshot() });
      case 'twitch-disconnect':
        setTwitch(local);
        return json({ ok: true, message: 'Disconnected.', state: snapshot() });
      default:
        assert.fail(`unexpected action: ${packet.action}`);
    }
  });
  select('[data-action="twitch-begin"]').click();
  await setImmediate();
  assert.deepEqual(calls.at(-1), { action: 'twitch-begin' });
  assert.equal(select('#twitch-sign-in').hidden, true);
  assert.equal(select('#device').hidden, false);
  assert.equal(select('#device-code').textContent, 'ZIGG-1234');
  assert.equal(select('#device-link').href, 'https://www.twitch.tv/activate');
  assert.match(select('#device').textContent, /signed in as the broadcaster/);

  await tick();
  assert.equal(polls, 0);
  advanceTime(6_000);
  await tick();
  assert.equal(polls, 1);
  assert.equal(select('#device').hidden, false);
  advanceTime(6_000);
  await tick();
  assert.equal(polls, 2);
  assert.equal(select('#device').hidden, true);
  assert.match(select('#connection').textContent, /acrohost/i);
  assert.equal(select('#disconnect').hidden, false);

  select('#disconnect').click();
  await setImmediate();
  assert.equal(calls.at(-1).action, 'twitch-disconnect');
  assert.equal(select('#disconnect').hidden, true);
  assert.equal(select('#twitch-sign-in').hidden, false);
});

test('server or network failures are visible and polling can recover', async (t) => {
  const { instance, select, mockGet, mockPost, json, tick, snapshot, active } = await view(t);
  mockGet(() => json({ message: 'Server unavailable' }, 503));
  await instance.refresh();
  assert.match(select('#connection').textContent, /offline|lost|unavailable|retry/i);
  mockGet(undefined);
  await tick();
  assert.match(select('#phase').textContent, /lobby/i);

  mockPost(() => json({ ok: false, message: 'You need players.', state: snapshot() }, 400));
  await instance.dispatch({ action: 'start' });
  assert.match(select('#notice').textContent, /You need players/);
  mockPost(() => { throw new Error('network down'); });
  await instance.dispatch({ action: 'start' });
  assert.match(select('#notice').textContent, /network|server|connection|failed/i);
  assert.ok(active.size > 0);
  instance.destroy();
  assert.equal(active.size, 0);
});

test('invalid Twitch authorization is visible without an activation link and can be retried', async (t) => {
  const { select, calls, mockPost, json } = await view(t);
  select('#twitch-button').click();
  mockPost(() => json({ ok: false, message: 'Twitch sign-in is temporarily unavailable.' }));
  const signIn = select('[data-action="twitch-begin"]');
  signIn.click();
  await setImmediate();
  assert.match(select('#twitch-status').textContent, /temporarily unavailable/);
  assert.equal(select('#device').hidden, true);
  assert.equal(select('#twitch-sign-in').hidden, false);
  mockPost(() => { throw new Error('network down'); });
  signIn.click();
  await setImmediate();
  assert.deepEqual(calls, [{ action: 'twitch-begin' }, { action: 'twitch-begin' }]);
  assert.match(select('#twitch-status').textContent, /Could not reach/);
});

test('only managed controls send requests and finishing a disposed request does not paint', async (t) => {
  const { document, instance, calls, mockPost, json, select, Event, snapshot } = await view(t);
  const idle = document.createElement('button');
  const unrelated = document.createElement('form');
  document.body.append(idle, unrelated);
  document.body.click();
  idle.click();
  unrelated.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  assert.deepEqual(calls, []);

  const response = Promise.withResolvers();
  mockPost(() => response.promise);
  const started = instance.dispatch({ action: 'start' });
  assert.equal(instance.refresh(), undefined);
  await instance.dispatch({ action: 'reset' });
  assert.deepEqual(calls, [{ action: 'start' }]);
  instance.destroy();
  assert.equal(instance.refresh(), undefined);
  response.resolve(json({ ok: true, message: 'Should remain invisible.', state: snapshot() }));
  await started;
  assert.equal(select('#notice').textContent, '');
});

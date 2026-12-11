import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

async function choosePort() {
  const reservation = createServer();
  await once(reservation.listen(0, '127.0.0.1'), 'listening');
  const { port } = reservation.address();
  const closed = once(reservation, 'close');
  reservation.close();
  await closed;
  return port;
}

async function checkPages(port) {
  const origin = `http://127.0.0.1:${port}`;
  const paths = ['/api/state', '/overlay', '/app.js', '/style.css'];
  const signal = AbortSignal.timeout(1_000);
  const [state, overlay, script, stylesheet] = await Promise.all(paths.map(async (path) => {
    const response = await fetch(origin + path, { signal });
    assert.ok(response.ok, `${path} returned HTTP ${response.status}`);
    return response;
  }));
  const snapshot = await state.json();
  assert.equal(snapshot.game.phase, 'lobby');
  assert.equal(snapshot.twitch.state, 'offline');
  assert.match(await overlay.text(), /<title>AcroChat\b[^<]*<\/title>/i);
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  assert.match(stylesheet.headers.get('content-type'), /^text\/css/);
  await Promise.all([script.arrayBuffer(), stylesheet.arrayBuffer()]);
}

export async function smokeExecutable([executable, ...args], timeout = 30_000) {
  assert.ok(executable, 'Pass a packaged AcroChat executable to smoke test.');
  const port = await choosePort();
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(join(temp, 'acrochat-smoke-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^TWITCH_/i.test(name)));
  const child = spawn(executable, args, {
    stdio: 'inherit',
    env: { ...env, PORT: String(port), ACROCHAT_USER_DATA_DIR: profile },
  });
  let failure;
  const closed = new Promise((resolve) => {
    child.once('error', (error) => { failure = error; });
    child.once('close', (code, signal) => {
      failure ??= new Error(`AcroChat stopped before its pages were ready (${code ?? signal}).`);
      resolve();
    });
  });

  const deadline = performance.now() + timeout;
  let lastError;
  try {
    while (performance.now() < deadline) {
      if (failure) throw failure;
      try {
        await checkPages(port);
        console.log('Packaged AcroChat served the lobby, OBS board, and browser assets.');
        return;
      } catch (error) {
        lastError = error;
      }
      await wait(100);
    }
    throw new Error('Packaged AcroChat did not become healthy before the smoke test timeout.', { cause: lastError });
  } finally {
    child.kill('SIGKILL');
    await closed;
    assert.equal(dirname(profile), temp);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

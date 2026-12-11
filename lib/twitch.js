const IDENTITY = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';
const EVENT_SOCKET = 'wss://eventsub.wss.twitch.tv/ws';
const CHAT_TYPE = 'channel.chat.message';
const SCOPE = 'user:read:chat';
const ONE_HOUR = 3_600_000;

class TwitchError extends Error {}

const messageFor = (error, fallback) => error instanceof TwitchError ? error.message : fallback;
const failure = message => ({ ok: false, message });
const requestSignal = connection => AbortSignal.any([connection.abort.signal, AbortSignal.timeout(9_000)]);

export function handleChat(game, { name, text, privileged = false }) {
  const command = /^(!\w+)(?:\s+([\s\S]+))?$/u.exec(text.trim());
  if (!command) return null;
  const [, word, argument = ''] = command;
  switch (word.toLowerCase()) {
    case '!join': return game.join(name);
    case '!acro': return game.submit(name, argument);
    case '!vote': return game.vote(name, Number(/^[1-9]\d{0,3}$/.exec(argument)?.[0]));
    default: break;
  }
  if (!privileged || argument) return null;
  switch (word.toLowerCase()) {
    case '!acrostart': return game.start();
    case '!acronext': return game.advance();
    case '!acroreset': return game.reset();
    default: return null;
  }
}

async function identity(fetchImpl, connection) {
  const response = await fetchImpl(`${IDENTITY}/validate`, {
    headers: { Authorization: `OAuth ${connection.token}` },
    signal: requestSignal(connection),
    redirect: 'error',
  });
  if (response.status === 401) throw new TwitchError('Twitch authorization expired or was revoked. Connect again.');
  if (!response.ok) throw new Error('Twitch validation unavailable');
  const user = await response.json();
  const { client_id: clientId, user_id: userId, login, scopes } = user;
  if (!clientId || !userId || !login || !Array.isArray(scopes) || !scopes.includes(SCOPE)) {
    throw new TwitchError('Authorize a Twitch user account with permission to read chat.');
  }
  return { clientId, userId, login };
}

function twitchHeaders(connection) {
  return { Authorization: `Bearer ${connection.token}`, 'Client-Id': connection.clientId };
}

function officialReconnect(value) {
  try {
    const url = new URL(value);
    return url.origin === new URL(EVENT_SOCKET).origin && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

export function createTwitch({
  onChat, onStatus, fetchImpl = fetch, WebSocketImpl = WebSocket, clock = globalThis,
} = {}) {
  let active = null;
  let status = { state: 'offline', channel: '', message: 'Twitch chat is offline.' };

  function update(state, channel, message) {
    status = { state, channel, message };
    onStatus?.({ ...status });
  }

  function closeSocket(link) {
    if (!link) return;
    clock.clearTimeout(link.watchdog);
    link.socket.close();
  }

  function stop() {
    if (!active) return;
    const connection = active;
    active = null;
    connection.abort.abort();
    clock.clearTimeout(connection.retry);
    clock.clearTimeout(connection.validate);
    closeSocket(connection.primary);
    closeSocket(connection.handoff);
  }

  function fail(connection, message) {
    stop();
    update('error', connection.channel, message);
    return failure(message);
  }

  function retry(connection) {
    update('connecting', connection.channel, 'Reconnecting to Twitch chat…');
    const delay = connection.retryDelay;
    connection.retryDelay = Math.min(delay * 2, 30_000);
    connection.retry = clock.setTimeout(() => openSocket(connection, EVENT_SOCKET, false), delay);
  }

  function onSocketLost(connection, link) {
    if (connection !== active) return;
    if (connection.primary === link) connection.primary = null;
    else if (connection.handoff === link) connection.handoff = null;
    else return;
    closeSocket(link);
    if (!connection.primary && !connection.handoff) retry(connection);
  }

  function watch(connection, link) {
    clock.clearTimeout(link.watchdog);
    link.watchdog = clock.setTimeout(() => onSocketLost(connection, link), link.silenceMs);
  }

  async function subscribe(connection, sessionId) {
    const response = await fetchImpl(`${HELIX}/eventsub/subscriptions`, {
      method: 'POST',
      headers: { ...twitchHeaders(connection), 'Content-Type': 'application/json' },
      signal: requestSignal(connection),
      redirect: 'error',
      body: JSON.stringify({
        type: CHAT_TYPE,
        version: '1',
        condition: { broadcaster_user_id: connection.broadcasterId, user_id: connection.userId },
        transport: { method: 'websocket', session_id: sessionId },
      }),
    });
    if (response.status === 401 || response.status === 403) {
      throw new TwitchError('Twitch denied access to this chat. Check the account and chat permission.');
    }
    if (!response.ok) throw new Error('Twitch subscription unavailable');
  }

  async function welcome(connection, link, session) {
    if (!session?.id || link.welcomed) return;
    link.welcomed = true;
    link.silenceMs = (session.keepalive_timeout_seconds || 10) * 1000 + 500;
    watch(connection, link);
    if (connection.handoff === link) {
      const previous = connection.primary;
      connection.primary = link;
      connection.handoff = null;
      closeSocket(previous);
    } else {
      try {
        await subscribe(connection, session.id);
      } catch (error) {
        if (connection === active && connection.primary === link) {
          if (error instanceof TwitchError) fail(connection, error.message);
          else onSocketLost(connection, link);
        }
        return;
      }
      if (connection !== active || connection.primary !== link) return;
    }
    connection.retryDelay = 1_000;
    link.ready = true;
    update('connected', connection.channel, `Reading chat in #${connection.channel}.`);
  }

  function notify(connection, message) {
    const event = message.payload?.event;
    if (message.payload?.subscription?.type !== CHAT_TYPE || !event) return;
    if (event.source_broadcaster_user_id && event.source_broadcaster_user_id !== connection.broadcasterId) return;
    const id = message.metadata.message_id;
    if (!id || connection.seen.has(id)) return;
    connection.seen.add(id);
    if (connection.seen.size > 1024) connection.seen.delete(connection.seen.values().next().value);
    const name = event.chatter_user_login;
    const text = event.message?.text;
    if (!name || typeof text !== 'string') return;
    const privileged = event.chatter_user_id === connection.broadcasterId
      || Boolean(event.badges?.some(badge => badge.set_id === 'moderator'));
    onChat?.({ name, text, privileged });
  }

  function openSocket(connection, url, handoff) {
    const link = { socket: new WebSocketImpl(url), silenceMs: 12_000 };
    if (handoff) connection.handoff = link;
    else connection.primary = link;
    watch(connection, link);
    link.socket.addEventListener('close', () => onSocketLost(connection, link));
    link.socket.addEventListener('error', () => onSocketLost(connection, link));
    link.socket.addEventListener('message', ({ data }) => {
      if (connection !== active || (connection.primary !== link && connection.handoff !== link)) return;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      watch(connection, link);
      const type = message?.metadata?.message_type;
      if (type === 'session_welcome') void welcome(connection, link, message.payload?.session);
      if (!link.ready) return;
      if (type === 'notification') notify(connection, message);
      if (type === 'revocation') fail(connection, 'Twitch revoked chat access. Connect again.');
      if (type === 'session_reconnect' && !connection.handoff) {
        const newUrl = message.payload?.session?.reconnect_url;
        if (officialReconnect(newUrl)) openSocket(connection, newUrl, true);
      }
    });
  }

  async function revalidate(connection) {
    let delay = ONE_HOUR;
    try {
      await identity(fetchImpl, connection);
    } catch (error) {
      if (connection !== active) return;
      if (error instanceof TwitchError) {
        fail(connection, error.message);
        return;
      }
      delay = 60_000;
    }
    if (connection === active) {
      connection.validate = clock.setTimeout(() => { void revalidate(connection); }, delay);
    }
  }

  async function connect({ token = '', channel = '' } = {}) {
    stop();
    const connection = {
      token: token.trim().replace(/^oauth:/i, ''),
      channel: channel.trim().replace(/^#/, '').toLowerCase(),
      abort: new AbortController(),
      seen: new Set(),
      retryDelay: 1_000,
    };
    active = connection;
    if (!/^[\w.~+-]+$/.test(connection.token)) return fail(connection, 'Enter a Twitch user access token.');
    if (connection.channel && !/^[a-z0-9_]{1,25}$/.test(connection.channel)) {
      return fail(connection, 'Enter a Twitch channel login.');
    }
    update('connecting', connection.channel, 'Checking Twitch authorization…');
    try {
      const { login, userId, clientId } = await identity(fetchImpl, connection);
      if (connection !== active) return failure('Twitch connection was cancelled.');
      Object.assign(connection, { clientId, userId, broadcasterId: userId, channel: connection.channel || login });
      if (connection.channel !== login) {
        const url = new URL(`${HELIX}/users`);
        url.searchParams.set('login', connection.channel);
        const response = await fetchImpl(url.href, {
          headers: twitchHeaders(connection), signal: requestSignal(connection), redirect: 'error',
        });
        if (!response.ok) throw new TwitchError('Twitch could not look up the channel.');
        const { data } = await response.json();
        connection.broadcasterId = data[0]?.id;
        if (!connection.broadcasterId) throw new TwitchError('Twitch channel was not found.');
      }
      if (connection !== active) return failure('Twitch connection was cancelled.');
      openSocket(connection, EVENT_SOCKET, false);
      connection.validate = clock.setTimeout(() => { void revalidate(connection); }, ONE_HOUR);
      return { ok: true, message: 'Connecting to Twitch chat…' };
    } catch (error) {
      if (connection !== active) return failure('Twitch connection was cancelled.');
      return fail(connection, messageFor(error, 'Could not reach Twitch. Check your connection and try again.'));
    }
  }

  return {
    connect,
    disconnect() {
      stop();
      update('offline', '', 'Twitch chat is offline.');
    },
    status: () => ({ ...status }),
  };
}

function requestAuth(fetchImpl, endpoint, values) {
  return fetchImpl(`${IDENTITY}/${endpoint}`, {
    method: 'POST', body: new URLSearchParams(values), signal: AbortSignal.timeout(9_000), redirect: 'error',
  });
}

export function createTwitchDeviceAuth({ fetchImpl = fetch, now = Date.now } = {}) {
  let requestId = 0;
  let pending = null;

  function cancel() {
    requestId++;
    pending = null;
  }

  async function begin(clientId) {
    cancel();
    const id = requestId;
    if (typeof clientId !== 'string') return failure('Enter the Twitch app’s Client ID.');
    clientId = clientId.trim();
    if (!/^[a-z\d]{1,80}$/i.test(clientId)) return failure('Enter the Twitch app’s Client ID.');
    try {
      const response = await requestAuth(fetchImpl, 'device', { client_id: clientId, scopes: SCOPE });
      if (id !== requestId) return failure('Twitch authorization was cancelled.');
      if (!response.ok) return failure('Twitch rejected the Client ID. Check that the app is registered as Public.');
      const { device_code: deviceCode, expires_in: lifetime, interval, user_code: userCode, verification_uri: verificationUrl } = await response.json();
      if (id !== requestId) return failure('Twitch authorization was cancelled.');
      const expiresAt = now() + lifetime * 1000;
      if (!deviceCode || !userCode || !Number.isInteger(lifetime) || lifetime < 1
          || !Number.isInteger(interval) || interval < 1
          || !/^https:\/\/www\.twitch\.tv\/activate(?:\?|$)/.test(verificationUrl)) {
        return failure('Twitch returned an invalid device activation. Try again.');
      }
      pending = { clientId, deviceCode, expiresAt, interval, nextPoll: now() + interval * 1000 };
      return { ok: true, message: 'Authorize AcroChat on Twitch.', verificationUrl, userCode, interval, expiresAt };
    } catch {
      return failure('Could not start Twitch authorization. Try again.');
    }
  }

  async function poll() {
    const attempt = pending;
    const waiting = { status: 'waiting', message: 'Waiting for Twitch authorization.' };
    const unavailable = { status: 'error', message: 'Twitch authorization expired or was cancelled. Start again.' };
    if (!attempt || attempt.expiresAt <= now()) {
      cancel();
      return unavailable;
    }
    if (attempt.inFlight || attempt.nextPoll > now()) return waiting;
    attempt.inFlight = true;
    attempt.nextPoll = now() + attempt.interval * 1000;
    let response;
    let body;
    try {
      response = await requestAuth(fetchImpl, 'token', {
        client_id: attempt.clientId, scopes: SCOPE, device_code: attempt.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      body = await response.json();
    } catch {
      return pending === attempt ? waiting : unavailable;
    } finally {
      attempt.inFlight = false;
    }
    if (pending !== attempt) return unavailable;
    if (response.ok && body.access_token) {
      cancel();
      return { status: 'authorized', token: body.access_token, message: 'Twitch authorization received.' };
    }
    if (body.message === 'authorization_pending') return waiting;
    if (body.message === 'slow_down' || response.status === 429) {
      attempt.interval += 5;
      attempt.nextPoll = now() + attempt.interval * 1000;
      return waiting;
    }
    if (response.status >= 500) return waiting;
    cancel();
    return { status: 'error', message: 'Twitch did not authorize the connection. Start again.' };
  }

  return { begin, poll, cancel };
}

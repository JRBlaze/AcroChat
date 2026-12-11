const PHASES = {
  lobby: 'Lobby',
  writing: 'Writing',
  voting: 'Voting',
  results: 'Results',
  finished: 'Game over',
};
const HOST_BUTTON = {
  lobby: ['start', 'Start game'],
  writing: ['next', 'End writing'],
  voting: ['next', 'Reveal votes'],
  results: ['next', 'Continue'],
  finished: ['reset', 'Open new lobby'],
};

const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const safe = value => String(value).replace(/[&<>"']/g, character => ESCAPE[character]);
const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

function put(element, html) {
  if (element.dataset.content === html) return;
  element.innerHTML = html;
  element.dataset.content = html;
}

function prompt(game) {
  const { phase, category, entryCount, voterCount, champion } = game;
  switch (phase) {
    case 'lobby': {
      const detail = game.deadline !== null ? 'You can still join before the countdown ends.'
        : game.settings.autoStart ? 'The game starts automatically once two players are in.'
          : 'The host can start the game once two players are in.';
      return ['Ready to play?', detail, 'Type <code>!join</code> in chat'];
    }
    case 'writing':
      return [category, 'Use one word for each letter, in order.',
        '<code>!acro YOUR PHRASE</code> · ' + entryCount + (entryCount === 1 ? ' entry' : ' entries')];
    case 'voting':
      return ['Pick your favorite', category, '<code>!vote NUMBER</code> · ' + count(voterCount, 'vote')];
    case 'results':
      return ['Round results', category, 'The next prompt opens when the timer ends.'];
    default:
      return champion
        ? [champion + ' wins!', 'See the final scores on the leaderboard.', '']
        : ['Game over', 'No points were scored.', ''];
  }
}

function ballotMarkup(game, overlay, serverTime) {
  if (game.ballot.length === 0) return '<p class="score-empty">No entries this round.</p>';
  const { ballotPageSize, ballotPageSeconds, phaseStartedAt } = game;
  const voting = game.phase === 'voting';
  let entries = game.ballot;
  let heading = voting ? 'Ballot' : 'Entries and scores';
  if (overlay && entries.length > ballotPageSize) {
    if (voting) {
      const pages = Math.ceil(entries.length / ballotPageSize);
      const elapsed = Math.max(0, serverTime - phaseStartedAt);
      const page = Math.floor(elapsed / (ballotPageSeconds * 1000)) % pages;
      entries = entries.slice(page * ballotPageSize, (page + 1) * ballotPageSize);
      heading += ' · Page ' + (page + 1) + ' / ' + pages;
    } else {
      entries = [...entries].sort((a, b) => Number(b.winner) - Number(a.winner)
        || b.votes - a.votes || b.points - a.points || a.number - b.number).slice(0, ballotPageSize);
      heading = 'Top entries';
    }
  }
  const rows = entries.map(entry => {
    const revealed = voting ? '' : '<small>' + safe(entry.author) + ' · ' + count(entry.votes, 'vote')
      + ' · +' + entry.points + ' pts' + (entry.winner ? ' · Round winner' : '')
      + (entry.fastest ? ' · Speed bonus' : '') + '</small>';
    const moderation = voting && !overlay
      ? '<button class="button button-secondary" type="button" data-action="remove" data-number="'
        + entry.number + '" aria-label="Hide answer ' + entry.number + '">Hide</button>'
      : '';
    return '<li class="' + (entry.winner ? 'winning-entry' : '') + '"><strong>' + entry.number + '</strong>'
      + '<span>' + safe(entry.text) + revealed + '</span>' + moderation + '</li>';
  });
  return '<h3>' + heading + '</h3><ol>' + rows.join('') + '</ol>';
}

function scoresMarkup(game, overlay) {
  if (game.participants.length === 0) return '<p class="score-empty">Waiting for players.</p>';
  const summit = game.mode === 'summit';
  const players = summit
    ? game.participants.filter(player => game.finalists.includes(player.name))
    : game.participants;
  const visible = overlay ? players.slice(0, 10) : players;
  return '<ol>' + visible.map((player, index) => (
    '<li><span class="rank">' + (index + 1) + '</span><span>' + safe(player.name)
    + '</span><span class="points">' + (summit ? player.summitScore : player.score) + ' pts</span></li>'
  )).join('') + '</ol>';
}

export function mount(document, { fetchImpl = globalThis.fetch, wait = setInterval, stop = clearInterval, now = Date.now } = {}) {
  const byId = id => document.getElementById(id);
  const overlay = document.location.pathname === '/overlay';
  const ui = Object.fromEntries([
    'phase', 'round-label', 'clock', 'prompt', 'letters', 'phase-hint', 'ballot', 'stage-footer',
    'score-count', 'scores', 'connection', 'primary', 'twitch-button', 'demo-button', 'practice',
    'notice', 'settings', 'twitch-sign-in', 'twitch-status', 'device', 'device-code', 'device-link', 'disconnect',
  ].map(id => [id, byId(id)]));
  if (overlay) {
    document.body.classList.add('overlay');
    document.querySelectorAll('.host-only, dialog').forEach(element => element.remove());
  }
  let snapshot;
  let offset = 0;
  let pendingRefresh;
  let busy = false;
  let version = 0;
  let destroyed = false;
  let activation = null;
  let twitchNotice = '';

  function drawClock() {
    const deadline = snapshot?.game.deadline;
    ui.clock.hidden = deadline == null;
    if (deadline == null) return;
    const seconds = Math.max(0, Math.ceil((deadline - now() - offset) / 1000));
    ui.clock.textContent = String(Math.floor(seconds / 60)).padStart(2, '0') + ':'
      + String(seconds % 60).padStart(2, '0');
    ui.clock.dateTime = 'PT' + seconds + 'S';
    ui.clock.dataset.urgent = String(seconds <= 5);
  }

  function drawHost() {
    const { game, twitch, demo } = snapshot;
    const [action, text] = HOST_BUTTON[game.phase];
    ui.primary.dataset.action = action;
    ui.primary.textContent = text;
    ui.primary.disabled = action === 'start' && game.participants.length < 2;
    const live = twitch.state === 'connected' || twitch.state === 'connecting';
    ui['twitch-button'].textContent = live ? 'Twitch connection' : 'Connect Twitch';
    ui['demo-button'].hidden = live || demo || game.phase !== 'lobby' || game.participants.length > 0;
    ui.practice.hidden = live;
    ui['twitch-sign-in'].hidden = live || Boolean(activation);
    ui.disconnect.hidden = !live && !activation;
    ui.device.hidden = !activation;
    if (activation) {
      ui['device-code'].textContent = activation.userCode;
      ui['device-link'].href = activation.verificationUrl;
    }
    ui['twitch-status'].textContent = twitchNotice || twitch.message;
  }

  function paint(next) {
    snapshot = next;
    const { game, twitch, demo } = snapshot;
    const { phase, mode, stage, totalStages, letters, finalists } = game;
    const finale = mode === 'summit';
    offset = game.serverTime - now();
    document.body.dataset.phase = phase;
    ui.phase.textContent = PHASES[phase];
    ui.phase.dataset.phase = phase;
    ui['round-label'].textContent = phase === 'lobby'
      ? (game.deadline === null ? 'Lobby open' : 'Starting in')
      : (finale ? 'Finale' : 'Round') + ' ' + stage + ' / ' + totalStages;
    ui['stage-footer'].textContent = finale ? 'Finalists · ' + finalists.join(' vs ') : totalStages + ' regular rounds';
    const [headline, detail, hint] = prompt(game);
    put(ui.prompt, '<h3>' + safe(headline) + '</h3><p>' + safe(detail) + '</p>');
    put(ui['phase-hint'], hint);
    ui.letters.hidden = phase !== 'writing';
    put(ui.letters, letters.map(letter => '<span>' + safe(letter) + '</span>').join(''));
    ui.ballot.hidden = !['voting', 'results', 'finished'].includes(phase);
    if (!ui.ballot.hidden) put(ui.ballot, ballotMarkup(game, overlay, game.serverTime));
    put(ui.scores, scoresMarkup(game, overlay));
    ui['score-count'].textContent = finale ? count(finalists.length, 'finalist') : count(game.participants.length, 'player');
    ui.connection.dataset.state = twitch.state;
    const connectionLabel = {
      offline: demo ? 'Local demo' : 'Local mode',
      connecting: 'Connecting Twitch',
      connected: '#' + twitch.channel,
      error: 'Twitch offline',
    };
    ui.connection.textContent = connectionLabel[twitch.state];
    if (!overlay) drawHost();
    drawClock();
  }

  async function readState(requestVersion) {
    try {
      const response = await fetchImpl('/api/state');
      if (!response.ok) throw new Error('Could not read local game state.');
      const next = await response.json();
      if (!destroyed && requestVersion === version) paint(next);
    } catch {
      if (!destroyed && requestVersion === version) {
        ui.connection.dataset.state = 'error';
        ui.connection.textContent = 'Server offline';
      }
    }
  }

  function refresh() {
    if (destroyed || busy) return;
    pendingRefresh ??= readState(version).finally(() => { pendingRefresh = null; });
    return pendingRefresh;
  }

  async function dispatch(payload) {
    if (destroyed || overlay || busy) return;
    busy = true;
    version++;
    const twitchAction = payload.action.startsWith('twitch-');
    try {
      const response = await fetchImpl('/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const reply = await response.json();
      if (destroyed) return;
      if (twitchAction) {
        if (payload.action === 'twitch-begin') {
          activation = reply.ok ? {
            ...reply, nextPoll: Math.min(reply.expiresAt, now() + reply.interval * 1000),
          } : null;
        } else if (payload.action === 'twitch-disconnect' || reply.status !== 'waiting') {
          activation = null;
        }
        twitchNotice = payload.action === 'twitch-poll' && reply.ok && reply.status === 'authorized' ? '' : reply.message;
        ui['twitch-status'].textContent = twitchNotice;
      } else {
        ui.notice.textContent = reply.message;
      }
      if (reply.state) paint(reply.state);
      return reply;
    } catch {
      if (!destroyed) {
        const notice = twitchAction ? ui['twitch-status'] : ui.notice;
        notice.textContent = 'Could not reach the local AcroChat server. Try again.';
      }
    } finally {
      busy = false;
    }
  }

  function click(event) {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-close')) {
      button.closest('dialog').close();
      return;
    }
    const { dialog, action, number } = button.dataset;
    if (dialog) {
      const panel = byId(dialog);
      if (dialog === 'settings' && snapshot) {
        const form = panel.querySelector('form');
        for (const [key, value] of Object.entries(snapshot.game.settings)) {
          const input = form.elements.namedItem(key);
          if (input.type === 'checkbox') input.checked = value;
          else input.value = value;
        }
      }
      panel.showModal();
    } else if (action) {
      const payload = action === 'remove' ? { action, number: Number(number) } : { action };
      void dispatch(payload);
    }
  }

  async function submit(event) {
    const form = event.target;
    const type = form.dataset.form;
    if (!type) return;
    event.preventDefault();
    const values = Object.fromEntries(new document.defaultView.FormData(form));
    if (type === 'settings') {
      const { autoStart, ...timers } = values;
      const settings = Object.fromEntries(Object.entries(timers).map(([key, value]) => [key, Number(value)]));
      settings.autoStart = autoStart === 'on';
      const reply = await dispatch({ action: type, settings });
      if (reply?.ok) ui.settings.close();
    } else {
      await dispatch({ action: type, ...values });
    }
  }

  async function update() {
    drawClock();
    if (activation && now() >= activation.nextPoll && !busy) {
      activation.nextPoll = now() + activation.interval * 1000;
      await dispatch({ action: 'twitch-poll' });
    }
    await refresh();
  }

  if (!overlay) {
    document.addEventListener('click', click);
    document.addEventListener('submit', submit);
  }
  const timer = wait(update, 750);
  void refresh();

  function destroy() {
    destroyed = true;
    stop(timer);
    document.removeEventListener('click', click);
    document.removeEventListener('submit', submit);
  }

  return { refresh, dispatch, destroy };
}

if (typeof document !== 'undefined') mount(document);

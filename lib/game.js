const CLIMB_LENGTHS = [3, 4, 5, 6, 7];
const SUMMIT_LENGTHS = [4, 5, 6];
const CATEGORIES = [
  'An interstellar customer complaint',
  'Things overheard at the arcade',
  'Last words before a group project',
  'Conspiracy theories about pigeons',
  'Slogans for a terrible vacation',
  'Things you should never microwave',
  'Rejected names for a theme park',
  'What the office printer really wants',
  'Bad advice for meeting an alien',
  'Headlines from a small-town newspaper',
  'Secrets of the neighborhood squirrels',
  'The worst thing to say at karaoke',
  'Pitch a late-night infomercial',
  'Rules at a haunted bowling alley',
  'Why the time machine broke',
  'Things ducks would protest',
  'Excuses for a late pizza delivery',
  'Signs your houseplant is in charge',
  'Greetings from an underwater hotel',
  'Messages on a cursed answering machine',
];

const INITIALS = [...'ABCDEFGHILMNOPRSTUW'];
const DEFAULT_SETTINGS = {
  writingSeconds: 40, votingSeconds: 25, resultsSeconds: 8,
  autoStart: false, autoStartSeconds: 15,
};
const SETTINGS_RANGES = {
  writingSeconds: [5, 180], votingSeconds: [5, 120], resultsSeconds: [2, 60], autoStartSeconds: [0, 300],
};
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 200;
const MAX_ANSWER_LENGTH = 160;
const BALLOT_PAGE_SIZE = 8;
const BALLOT_PAGE_SECONDS = 7;
const NAME = /^[A-Za-z0-9_]{1,25}$/;
const ANSWER = /^[\p{L}\p{M}\p{N}\p{P}\p{Zs}]+$/u;
const WORD_INITIAL = /^\p{L}/u;
const LEADING_PUNCTUATION = /^\p{P}+/u;

const accepted = (message) => ({ ok: true, message });
const rejected = (message) => ({ ok: false, message });

function playerId(name) {
  return typeof name === 'string' && NAME.test(name) ? name.toLowerCase() : null;
}

function sample(items, count, random) {
  const remaining = [...items];
  return Array.from({ length: count }, () => {
    const index = Math.floor(random() * remaining.length);
    return remaining.splice(index, 1)[0];
  });
}

function compareClimb(a, b) {
  return b.score - a.score || b.wins - a.wins || b.votes - a.votes;
}

function compareSummit(a, b) {
  return b.summitScore - a.summitScore || b.summitWins - a.summitWins
    || b.summitVotes - a.summitVotes || compareClimb(a, b);
}

export function createGame({ now = Date.now, random = Math.random } = {}) {
  let settings = { ...DEFAULT_SETTINGS };
  const players = new Map();
  let phase = 'lobby';
  let mode = 'climb';
  let stage = 0;
  let round = null;
  let phaseStartedAt = null;
  let deadline = null;
  let finalists = [];
  let champion = null;
  let categories = [];
  let submissionNumber = 0;

  function totalStages() {
    return mode === 'climb' ? CLIMB_LENGTHS.length : SUMMIT_LENGTHS.length;
  }

  function setPhase(nextPhase, seconds) {
    phase = nextPhase;
    phaseStartedAt = now();
    deadline = phaseStartedAt + seconds * 1000;
  }

  function syncLobbyCountdown(restart = false) {
    if (!settings.autoStart || players.size < MIN_PLAYERS) {
      phaseStartedAt = null;
      deadline = null;
    } else if (deadline === null || restart) {
      setPhase('lobby', settings.autoStartSeconds);
    }
  }

  function openRound() {
    stage += 1;
    const lengths = mode === 'climb' ? CLIMB_LENGTHS : SUMMIT_LENGTHS;
    round = {
      letters: sample(INITIALS, lengths[stage - 1], random),
      category: categories.shift(),
      entries: new Map(),
      ballot: new Map(),
      votes: new Map(),
    };
    setPhase('writing', settings.writingSeconds);
  }

  function state() {
    const revealed = phase === 'results' || phase === 'finished';
    const rankedPlayers = [...players.values()].sort(compareClimb);
    if (mode === 'summit') {
      const audience = rankedPlayers.filter((player) => !finalists.includes(player));
      rankedPlayers.splice(0, rankedPlayers.length, ...[...finalists].sort(compareSummit), ...audience);
    }
    const ballot = round ? [...round.ballot].map(([number, entry]) => {
      const item = { number, text: entry.text };
      if (revealed) {
        Object.assign(item, { author: entry.player.name, votes: entry.votes, points: entry.points,
          winner: entry.winner, fastest: entry.fastest });
      }
      return item;
    }) : [];
    return {
      phase,
      mode,
      stage,
      totalStages: totalStages(),
      letters: round ? [...round.letters] : [],
      category: round?.category ?? '',
      phaseStartedAt,
      deadline,
      serverTime: now(),
      participants: rankedPlayers.map(({ name, score, summitScore }) => ({ name, score, summitScore })),
      finalists: finalists.map(({ name }) => name),
      entryCount: round?.entries.size ?? 0,
      voterCount: round?.votes.size ?? 0,
      ballot,
      ballotPageSize: BALLOT_PAGE_SIZE,
      ballotPageSeconds: BALLOT_PAGE_SECONDS,
      champion,
      settings: { ...settings },
    };
  }

  function configure(changes) {
    if (phase !== 'lobby') return rejected('Reset to the lobby to change the timers.');
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
      return rejected('Provide timer settings as an object.');
    }
    const updated = { ...settings };
    for (const [key, value] of Object.entries(changes)) {
      if (key === 'autoStart') {
        if (typeof value !== 'boolean') return rejected('Auto-start must be enabled or disabled.');
      } else {
        if (!Object.hasOwn(SETTINGS_RANGES, key)) return rejected('That timer setting does not exist.');
        const [min, max] = SETTINGS_RANGES[key];
        if (!Number.isInteger(value) || value < min || value > max) {
          return rejected(`${key} must be a whole number from ${min} to ${max}.`);
        }
      }
      updated[key] = value;
    }
    const delayChanged = updated.autoStartSeconds !== settings.autoStartSeconds;
    settings = updated;
    syncLobbyCountdown(delayChanged);
    return accepted('Timers saved.');
  }

  function join(name) {
    const id = playerId(name);
    if (!id) return rejected('That player name is invalid.');
    if (players.has(id)) return accepted(`${players.get(id).name} is already in the game.`);
    if (mode === 'summit') return rejected('The finale is under way. You can still vote as a spectator.');
    if (players.size >= MAX_PLAYERS) return rejected('The game is full. You can still vote as a spectator.');
    players.set(id, { id, name, score: 0, wins: 0, votes: 0, summitScore: 0, summitWins: 0, summitVotes: 0 });
    if (phase === 'lobby') syncLobbyCountdown();
    return accepted(`${name} joined AcroChat.`);
  }

  function start() {
    if (phase !== 'lobby') return rejected('The game has already started.');
    if (players.size < MIN_PLAYERS) return rejected('At least two players must use !join before the game can start.');
    categories = sample(CATEGORIES, CLIMB_LENGTHS.length + SUMMIT_LENGTHS.length, random);
    openRound();
    return accepted('The game has started.');
  }

  function submit(name, answer) {
    if (phase !== 'writing' || now() >= deadline) return rejected('Entries are closed.');
    const player = players.get(playerId(name));
    if (!player) return rejected('Use !join before submitting an entry.');
    if (mode === 'summit' && !finalists.includes(player)) return rejected('Only finalists can submit in the finale.');
    if (typeof answer !== 'string' || answer.length > MAX_ANSWER_LENGTH || !ANSWER.test(answer)) {
      return rejected(`Write a phrase of up to ${MAX_ANSWER_LENGTH} characters.`);
    }
    const text = answer.trim().replace(/\p{Zs}+/gu, ' ');
    const initials = text.split(' ').map((word) => {
      const unquoted = word.normalize('NFKD').replace(LEADING_PUNCTUATION, '');
      return unquoted.match(WORD_INITIAL)?.[0].toUpperCase() ?? '';
    });
    if (initials.join(' ') !== round.letters.join(' ')) {
      return rejected(`Use one word for each initial: ${round.letters.join(' ')}.`);
    }
    round.entries.set(player.id, { player, text, submissionNumber: submissionNumber++ });
    return accepted('Entry saved.');
  }

  function vote(name, number) {
    if (phase !== 'voting' || now() >= deadline) return rejected('Voting is closed.');
    const id = playerId(name);
    if (!id) return rejected('That voter name is invalid.');
    if (mode === 'summit' && finalists.some((player) => player.id === id)) {
      return rejected('The audience votes in the finale.');
    }
    const entry = round.ballot.get(number);
    if (!entry) return rejected('Choose a number on the ballot.');
    if (entry.player.id === id) return rejected('You cannot vote for your own entry.');
    round.votes.set(id, number);
    return accepted('Vote saved.');
  }

  function remove(number) {
    if (phase !== 'voting' || now() >= deadline) return rejected('Entries can be removed during voting.');
    const entry = round.ballot.get(number);
    if (!entry) return rejected('Choose a number on the ballot.');
    round.ballot.delete(number);
    round.entries.delete(entry.player.id);
    for (const [voter, choice] of round.votes) {
      if (choice === number) round.votes.delete(voter);
    }
    return accepted(`Entry ${number} removed.`);
  }

  function reveal() {
    const entries = [...round.ballot.values()];
    for (const entry of entries) {
      Object.assign(entry, { votes: 0, points: 0, winner: false, fastest: false });
    }
    for (const number of round.votes.values()) {
      round.ballot.get(number).votes += 1;
    }
    const votedEntries = entries.filter((entry) => entry.votes > 0)
      .sort((a, b) => a.submissionNumber - b.submissionNumber);
    if (votedEntries.length) {
      votedEntries[0].fastest = true;
      const winner = votedEntries.reduce((best, entry) => (entry.votes > best.votes ? entry : best));
      winner.winner = true;
    }
    for (const entry of entries) {
      entry.points = entry.votes * 2 + (entry.winner ? 3 : 0) + (entry.fastest ? 1 : 0);
      if (mode === 'climb') {
        entry.player.score += entry.points;
        entry.player.votes += entry.votes;
        entry.player.wins += Number(entry.winner);
      } else {
        entry.player.summitScore += entry.points;
        entry.player.summitVotes += entry.votes;
        entry.player.summitWins += Number(entry.winner);
      }
    }
    setPhase('results', settings.resultsSeconds);
  }

  function advance() {
    switch (phase) {
      case 'writing': {
        const entries = sample(round.entries.values(), round.entries.size, random);
        if (!entries.length) {
          reveal();
          return accepted('No entries were submitted.');
        }
        round.ballot = new Map(entries.map((entry, index) => [index + 1, entry]));
        const pageCount = Math.ceil(entries.length / BALLOT_PAGE_SIZE);
        const votingSeconds = pageCount > 1
          ? Math.max(settings.votingSeconds, (pageCount + 1) * BALLOT_PAGE_SECONDS)
          : settings.votingSeconds;
        setPhase('voting', votingSeconds);
        return accepted('Voting is open.');
      }
      case 'voting':
        reveal();
        return accepted('Results revealed.');
      case 'results': {
        if (stage < totalStages()) {
          openRound();
          return accepted('Next round started.');
        }
        if (mode === 'climb') {
          finalists = [...players.values()].sort(compareClimb).slice(0, 2);
          mode = 'summit';
          stage = 0;
          openRound();
          return accepted('The finale has started.');
        }
        const leader = [...finalists].sort(compareSummit)[0];
        champion = leader.summitScore > 0 || leader.score > 0 ? leader.name : null;
        phase = 'finished';
        phaseStartedAt = null;
        deadline = null;
        return accepted('Game finished.');
      }
      default:
        return rejected('There is no active round.');
    }
  }

  function reset() {
    players.clear();
    phase = 'lobby';
    mode = 'climb';
    stage = 0;
    round = null;
    phaseStartedAt = null;
    deadline = null;
    finalists = [];
    champion = null;
    categories = [];
    submissionNumber = 0;
    return accepted('Returned to the lobby.');
  }

  return { state, join, start, submit, vote, remove, advance, reset, configure };
}

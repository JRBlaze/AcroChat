use super::*;
use Phase::*;
use Status::*;
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Lobby,
    Poll,
    Preview,
    Reveal,
    Writing,
    Review,
    Voting,
    Results,
    Recap,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Offline,
    Demo,
    Live,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Start { mode: Mode },
    Configure { settings: Box<Settings> },
    Approve { id: String },
    Reject { id: String },
    Block { id: String },
    Choose { number: usize },
    Chat { name: String, text: String },
    Pause,
    Resume,
    Extend,
    Close,
    Skip,
    Reroll,
    Open,
    Cancel,
    Undo,
    End,
    Rematch,
    StopRematch,
    Lobby,
    ApproveAll,
    Publish,
    Showcase,
    Script,
    Advance,
    Clear,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Pending,
    Flagged,
    Approved,
    Rejected,
}
#[derive(Clone, Serialize, Deserialize, Default)]
struct Line {
    id: String,
    name: String,
    text: String,
    message: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Story {
    lines: Vec<Line>,
    question: String,
}
#[derive(Clone)]
struct Entry {
    line: Line,
    key: String,
    at: u64,
    lot: u64,
    status: Status,
}
#[derive(Clone, Serialize, Deserialize)]
struct Slot {
    number: usize,
    line: Line,
}
#[derive(Clone)]
struct Vote {
    message: String,
    number: usize,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Score {
    name: String,
    points: usize,
    wins: usize,
    votes: usize,
    appearances: usize,
    lot: u64,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Outcome {
    line: Line,
    number: usize,
    winner: bool,
    votes: usize,
    points: usize,
    base: usize,
    top: usize,
    follow: usize,
    speed: usize,
    prediction: usize,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Round {
    number: usize,
    category: String,
    triple: [String; 3],
    question: String,
    letters: String,
    previous: Vec<Line>,
    finalists: Vec<String>,
    tiebreak: bool,
    tie: bool,
    extended: bool,
    options: Vec<usize>,
    chooser: Option<String>,
    #[serde(skip)]
    entries: HashMap<String, Entry>,
    #[serde(skip)]
    votes: HashMap<String, Vote>,
    #[serde(skip)]
    ballot: Vec<Slot>,
    #[serde(skip)]
    ballot_size: usize,
    #[serde(skip)]
    interrupted: bool,
    results: Vec<Outcome>,
    notice: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Ledger {
    scores: HashMap<String, Score>,
    stories: Vec<Story>,
    last: Option<Line>,
    champions: Vec<String>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Clock {
    end: Option<u64>,
    duration: u64,
    hold: Option<u64>,
    last_call: bool,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct History {
    #[serde(default)]
    last_pack: String,
    // Normalized names survive reordering and distinguish live from rehearsal.
    #[serde(default)]
    played_packs: HashSet<String>,
    used: HashSet<String>,
    recent: VecDeque<String>,
    blocked: HashSet<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Game {
    pub phase: Phase,
    pub phase_id: u64,
    pub revision: u64,
    pub mode: Mode,
    pub settings: Settings,
    clock: Clock,
    seed: u64,
    match_id: String,
    round: Round,
    ledger: Ledger,
    undo: Option<Box<(Ledger, Round)>>,
    live: History,
    offline: History,
    empty: u8,
    sequence: u64,
    #[serde(skip)]
    seen: HashSet<String>,
    #[serde(skip)]
    order: VecDeque<String>,
    #[serde(skip)]
    cooldowns: HashMap<String, u64>,
    #[serde(skip)]
    log: VecDeque<String>,
}

impl Game {
    fn rules(&self) -> &Settings {
        static REHEARSAL: std::sync::LazyLock<Settings> =
            std::sync::LazyLock::new(Settings::default);
        if self.demo() {
            &REHEARSAL
        } else {
            &self.settings
        }
    }
    fn history(&self) -> &History {
        if self.mode == Mode::Live {
            &self.live
        } else {
            &self.offline
        }
    }
    fn history_mut(&mut self) -> &mut History {
        if self.mode == Mode::Live {
            &mut self.live
        } else {
            &mut self.offline
        }
    }
    fn random(&mut self) -> u64 {
        let mut rng = fastrand::Rng::with_seed(self.seed);
        let n = rng.u64(..);
        self.seed = rng.get_seed();
        n
    }
    fn rounds(&self) -> usize {
        if self.demo() || self.rules().preset == Preset::Quick {
            2
        } else {
            6
        }
    }
    fn demo(&self) -> bool {
        self.mode == Mode::Demo
    }
    fn auto_publish(&self) -> bool {
        self.rules().auto_play || self.rules().hands_free
    }
    fn practice(&self) -> bool {
        !self.demo() && self.rules().practice
    }
    fn mic(&self) -> bool {
        !self.demo() && self.rules().preset == Preset::OpenMic
    }
    fn finale(&self) -> bool {
        !self.round.finalists.is_empty()
    }
    fn follow(&self) -> bool {
        !self.finale() && !self.mic() && self.round.number.is_multiple_of(2)
    }
    fn paused(&self) -> bool {
        self.clock.hold.is_some()
    }
    fn input(&self) -> bool {
        matches!(self.phase, Poll | Writing | Voting)
    }
    fn active(&self) -> bool {
        !matches!(self.phase, Lobby | Recap)
    }
    fn remaining(&self, now: u64) -> u64 {
        self.clock
            .hold
            .unwrap_or_else(|| self.clock.end.unwrap_or_default().saturating_sub(now))
    }
    fn enter(&mut self, phase: Phase, seconds: u64, now: u64) {
        self.phase = phase;
        self.revision += 1;
        self.phase_id += 1;
        self.clock = Clock {
            duration: seconds * 1000,
            end: (seconds > 0).then_some(now + seconds * 1000),
            ..Default::default()
        };
    }
    fn pause(&mut self, now: u64) {
        self.clock.hold = Some(self.remaining(now));
        self.clock.end = None;
        self.revision += 1;
    }
    // Missing votes cannot be replayed. Keep the deadline, including Last call,
    // but never award points or select a champion on a partial ballot.
    pub fn chat_gap(&mut self) {
        if self.phase == Voting && !self.paused() && !self.round.interrupted {
            self.round.interrupted = true;
            self.note("Voting interrupted. This ballot will finish without a winner.");
        } else if self.mode != Mode::Live {
            self.note("Simulated chat interruption. The clock is unchanged.");
        }
    }
    pub fn pause_for_storage(&mut self, now: u64) {
        if self.active() || self.clock.end.is_some() {
            self.pause(now);
            self.note("Could not save the show. Retry saving before resuming.");
        }
    }
    pub fn recover(&mut self, now: u64) {
        self.live.blocked.clear();
        self.offline.blocked.clear();
        self.settings.upgrade_bank();
        if self.settings.validate().is_err() {
            self.settings = Settings::default();
            self.round = Round::default();
            self.undo = None;
            self.finish("Saved rules could not be restored. Review the default settings before playing again.",now);
            self.pause(now);
            return;
        }
        if self.active() {
            // Never reconstruct pending text or votes. Reopen the interrupted prompt behind a pause.
            match self.phase {
                Results => self.enter(Results, self.rules().results, now),
                Poll => self.enter(Poll, self.rules().poll, now),
                _ => self.restart(now),
            }
            self.pause(now);
            self.note("Show recovered. Committed scores are safe. Reopen unfinished prompts for fresh entries.");
        } else {
            self.enter(self.phase, 0, now);
        }
    }
    fn note(&mut self, message: &str) {
        self.log.push_front(message.to_string());
        self.log.truncate(24);
        self.revision += 1;
    }
    fn start(&mut self, mode: Mode, seed: u64, now: u64) {
        self.mode = mode;
        self.seed = if self.demo() { 57286 } else { seed };
        self.match_id = format!("{seed:016x}");
        self.ledger = Ledger::default();
        self.undo = None;
        self.empty = 0;
        self.log.clear();
        self.cooldowns.clear();
        self.begin(1, now);
    }
    fn begin(&mut self, number: usize, now: u64) {
        self.round = Round {
            number,
            ..Default::default()
        };
        if self.demo() {
            self.round.category = "Stream mishaps".into();
            self.round.triple = [
                "Why did the stream go offline?".into(),
                "What did tech support suggest?".into(),
                "What appeared on the error screen?".into(),
            ];
            self.prompt(now);
        } else if self.rules().free_topic {
            self.round.category = "Free topic".into();
            self.round.triple = [
                "What comes to mind?".into(),
                "What happened next?".into(),
                "How did it all end?".into(),
            ];
            self.prompt(now);
        } else {
            let mut available: Vec<_> = self
                .settings
                .packs
                .iter()
                .enumerate()
                .filter(|(_, p)| {
                    p.enabled && p.pairs.iter().any(|t| !self.history().used.contains(&t[0]))
                })
                .map(|(i, _)| i)
                .collect();
            if available.is_empty() {
                self.history_mut().used.clear();
                self.begin(number, now);
                return;
            }
            if self.rules().random_packs {
                let fresh: Vec<_> = available
                    .iter()
                    .copied()
                    .filter(|&i| {
                        !self
                            .history()
                            .played_packs
                            .contains(&key(&self.settings.packs[i].name))
                    })
                    .collect();
                if !fresh.is_empty() {
                    available = fresh;
                } else {
                    // Start another pass only after exhausting eligible packs.
                    // The independent setup history still prevents repeat questions.
                    self.history_mut().played_packs.clear();
                }
                if available.len() > 1 {
                    let last = key(&self.history().last_pack);
                    available.retain(|&i| key(&self.settings.packs[i].name) != last);
                }
            }
            let n = self.random() as usize % available.len();
            self.round.options.push(available.swap_remove(n));
            if available.is_empty() || self.rules().random_packs {
                self.select(0, now)
            } else {
                let n = self.random() as usize % available.len();
                self.round.options.push(available[n]);
                self.poll(now);
            }
        }
    }
    fn poll(&mut self, now: u64) {
        if self.rules().previous_winner {
            self.round.chooser = self.ledger.last.as_ref().map(|l| l.id.clone())
        }
        self.enter(Poll, self.rules().poll, now);
    }
    fn select(&mut self, index: usize, now: u64) {
        let i = self.round.options[index];
        self.round.options.clear();
        self.round.chooser = None;
        self.round.votes.clear();
        if self.finale() {
            self.round.previous = self.ledger.stories[i].lines.clone();
            self.round.question = self.ledger.stories[i].question.clone();
        } else {
            let draw = self.random() as usize;
            let p = &self.settings.packs[i];
            let choices: Vec<_> = p
                .pairs
                .iter()
                .filter(|t| !self.history().used.contains(&t[0]))
                .collect();
            self.round.category = p.name.clone();
            self.round.triple = choices[draw % choices.len()].clone();
            let setup = self.round.triple[0].clone();
            let name = self.round.category.clone();
            let history = self.history_mut();
            // Count the winner of a poll too, never the other offered pack.
            history.played_packs.insert(key(&name));
            history.last_pack = name;
            history.used.insert(setup);
        }
        self.prompt(now);
    }
    fn prompt(&mut self, now: u64) {
        if !self.finale() {
            self.round.question = if self.follow() && self.round.previous.is_empty() {
                "What made the news today?".into()
            } else {
                self.round.triple[usize::from(self.follow())].clone()
            };
        }
        self.round.letters = if self.demo() && !self.round.tiebreak {
            if self.finale() {
                "ECNF"
            } else if self.follow() {
                "RTC"
            } else {
                "CAR"
            }
            .into()
        } else if self.mode == Mode::Offline && !self.rules().fixed.is_empty() && !self.finale() {
            self.rules().fixed.to_ascii_uppercase()
        } else {
            let length = if self.finale() {
                4
            } else {
                (self.rules().min_letters + (self.round.number - 1) / 2)
                    .min(self.rules().max_letters)
            };
            self.draw(length)
        };
        if self.rules().preview && !self.rules().auto_play {
            self.enter(Preview, 0, now)
        } else {
            self.enter(Reveal, self.rules().reveal, now)
        }
    }
    fn draw(&mut self, n: usize) -> String {
        let pool=match self.rules().difficulty{
     Difficulty::Easy=>"AAAABBBCCCCDDDDEEEFFFGGHHIIJJLLLMMMNNNOOPPPPRRRSSSSSTTTTTUWWY",
     Difficulty::Normal=>"AAAAAAAAABBBBBBBCCCCCCCCDDDDDDEEEEFFFFGGGGHHHHIIIIJJJKKLLLLLMMMMMMMNNNNOOOOPPPPPPQRRRRRRSSSSSSSSSSTTTTTTTTTTUUUVVWWWWWXYYZ",
     Difficulty::Hard=>"AAABBCCCDDEEFGGHHIIJJKKLLMMMNNOPPPQRRSSSSTTTUUVWWXYYZ"
   }.as_bytes();
        // Exhaust a tiny deterministic search after 32 rejected weighted samples.
        // There are over 250 alternating pairs even without Q, X, Z. At most
        // 128 exclusions plus the 16 recent draws can rule out that many.
        const COMMON: &[u8] = b"ABCDEFGHIJKLMNOPRSTUVWY";
        let mut attempt = 0;
        loop {
            let candidate: String = if attempt < 32 {
                (0..n)
                    .map(|_| pool[self.random() as usize % pool.len()] as char)
                    .collect()
            } else {
                let pair = attempt - 32;
                let a = COMMON[pair / COMMON.len()] as char;
                let b = COMMON[pair % COMMON.len()] as char;
                [a, b].into_iter().cycle().take(n).collect()
            };
            attempt += 1;
            if !candidate
                .as_bytes()
                .windows(3)
                .any(|w| w[0] == w[1] && w[1] == w[2])
                && candidate.matches(['X', 'Q', 'Z']).count() < 2
                && !self.settings.excluded(&candidate)
                && !self.history().recent.contains(&candidate)
            {
                self.history_mut().recent.push_front(candidate.clone());
                self.history_mut().recent.truncate(16);
                return candidate;
            }
        }
    }
    fn reopen_letters(&mut self, now: u64) {
        if self.rules().auto_play {
            self.enter(Reveal, self.rules().reveal, now);
        } else {
            self.enter(Preview, 0, now);
        }
    }
    fn restart(&mut self, now: u64) {
        self.round.votes.clear();
        self.round.entries.clear();
        self.round.results.clear();
        self.round.ballot.clear();
        self.round.extended = false;
        self.reopen_letters(now)
    }
}

include!("chat.rs");
include!("score.rs");
include!("control.rs");
include!("view.rs");
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

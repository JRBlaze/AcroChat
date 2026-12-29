impl Game {
    fn scores(&self) -> Vec<(&String, &Score)> {
        let mut ranks: Vec<_> = self.ledger.scores.iter().collect();
        ranks.sort_unstable_by_key(|(_, s)| Reverse((s.points, s.wins, s.votes, s.lot)));
        ranks
    }
    fn commits(&mut self, now: u64) {
        let total = self.round.votes.len();
        if total == 0 {
            self.round.notice = "No votes. No points awarded.".into();
            self.round.results = self
                .round
                .ballot
                .iter()
                .map(|s| Outcome {
                    line: s.line.clone(),
                    number: s.number,
                    ..Default::default()
                })
                .collect();
            self.ledger.last = None;
            self.enter(Results, self.rules().results, now);
            return;
        }
        let counts: Vec<_> = self
            .round
            .ballot
            .iter()
            .map(|s| {
                self.round
                    .votes
                    .values()
                    .filter(|v| v.number == s.number)
                    .count()
            })
            .collect();
        let max = *counts.iter().max().unwrap();
        let winners: Vec<_> = counts
            .iter()
            .enumerate()
            .filter_map(|(i, n)| (*n == max).then_some(i))
            .collect();
        let chosen = winners[self.random() as usize % winners.len()];
        let selected = self.round.ballot[chosen].clone();
        let first = self
            .round
            .ballot
            .iter()
            .zip(&counts)
            .filter(|(_, n)| **n > 0)
            .map(|(s, _)| self.round.entries[&s.line.id].at)
            .min()
            .unwrap();
        let finale = self.finale();
        let regular = !finale && !self.practice();
        let follow = self.follow();
        if !self.practice() {
            // Save only prompt context. A raid can contain thousands of votes.
            let entries = std::mem::take(&mut self.round.entries);
            let votes = std::mem::take(&mut self.round.votes);
            let ballot = std::mem::take(&mut self.round.ballot);
            let backup = self.round.clone();
            self.round.entries = entries;
            self.round.votes = votes;
            self.round.ballot = ballot;
            self.undo = Some(Box::new((self.ledger.clone(), backup)));
        }
        self.round.tie = winners.len() > 1;
        self.round.notice = match (self.round.tie, finale, self.round.tiebreak) {
            (true, true, false) => "Tied vote. One fresh tiebreak follows.",
            (true, true, true) => "Tied again. Both finalists win.",
            (true, false, _) => {
                "The winners share first place. A seeded draw chose the continuing line."
            }
            _ => "",
        }
        .into();
        let mut outcomes = vec![];
        for (i, votes) in counts.into_iter().enumerate() {
            let slot = self.round.ballot[i].clone();
            let winner = votes == max;
            let mut out = Outcome {
                line: slot.line.clone(),
                number: slot.number,
                votes,
                winner,
                ..Default::default()
            };
            let id = slot.line.id;
            if regular {
                out.base = if self.rules().per_vote {
                    votes
                } else {
                    (votes * 6).div_ceil(total)
                };
                out.top = usize::from(winner) * 2;
                out.follow = usize::from(winner && follow);
                out.speed = usize::from(self.rules().speed && self.round.entries[&id].at == first);
                out.prediction = usize::from(
                    self.rules().prediction
                        && !self.round.tie
                        && self
                            .round
                            .votes
                            .get(&id)
                            .is_some_and(|v| v.number == selected.number),
                );
                out.points = out.base + out.top + out.follow + out.speed + out.prediction;
                let lot = self.random();
                let score = self.ledger.scores.entry(id).or_insert_with(|| Score {
                    lot,
                    ..Default::default()
                });
                score.name = slot.line.name;
                score.points += out.points;
                score.votes += votes;
                score.wins += usize::from(winner);
                score.appearances += 1;
            } else if finale && winner && (!self.round.tie || self.round.tiebreak) {
                self.ledger.champions.push(id)
            }
            outcomes.push(out);
        }
        outcomes.sort_by_key(|o| Reverse((o.votes, o.number == selected.number)));
        self.round.results = outcomes;
        self.ledger.last = Some(selected.line.clone());
        if !finale && (self.mic() || follow && !self.round.previous.is_empty()) {
            let mut lines = self.round.previous.clone();
            lines.push(selected.line);
            self.ledger.stories.push(Story {
                lines,
                question: self.round.triple[2].clone(),
            });
        }
        self.enter(Results, self.rules().results, now);
    }
    fn finish(&mut self, reason: &str, now: u64) {
        self.round.notice = reason.into();
        if self.ledger.champions.is_empty() && !self.practice() {
            let best = self
                .ledger
                .scores
                .values()
                .map(|s| s.points)
                .max()
                .unwrap_or_default();
            if best > 0 {
                self.ledger.champions = self
                    .scores()
                    .into_iter()
                    .take_while(|(_, s)| s.points == best)
                    .map(|(id, _)| id.clone())
                    .collect()
            } else {
                self.round.notice.push_str(" Nobody scored. No champion.")
            }
        }
        self.round.entries.clear();
        self.round.ballot.clear();
        self.round.votes.clear();
        self.enter(
            Recap,
            if self.rules().auto_rematch || self.rules().auto_play {
                self.rules().rematch
            } else {
                0
            },
            now,
        )
    }
    fn qualify(&mut self, now: u64) {
        if self.practice() {
            self.finish("Practice complete. Scores are off.", now);
            return;
        }
        let selected: Vec<_> = self
            .scores()
            .into_iter()
            .filter(|(id, _)| !self.history().blocked.contains(*id))
            .take(3)
            .map(|(id, s)| (id.clone(), (s.points, s.wins, s.votes)))
            .collect();
        if selected.len() < 2 {
            self.finish(
                "Fewer than two eligible finalists. Regular standings decide.",
                now,
            );
            return;
        }
        self.round = Round {
            number: self.round.number,
            finalists: selected.iter().take(2).map(|(id, _)| id.clone()).collect(),
            ..Default::default()
        };
        if selected.len() > 2 && selected[1].1 == selected[2].1 {
            self.round.notice =
                "Equal points, wins and votes. A seeded draw chose the finalists.".into();
        }
        self.round.options = (0..self.ledger.stories.len()).collect();
        fastrand::Rng::with_seed(self.random()).shuffle(&mut self.round.options);
        self.round.options.truncate(2);
        match self.round.options.len() {
            0 => {
                self.round.question = "What did the witnesses say?".into();
                self.prompt(now)
            }
            1 => self.select(0, now),
            _ => self.poll(now),
        }
    }
    fn next(&mut self, now: u64) {
        if self.finale() {
            if self.round.tie && !self.round.tiebreak {
                self.round = Round {
                    number: self.round.number,
                    finalists: self.round.finalists.clone(),
                    tiebreak: true,
                    question: "What finally saved the day?".into(),
                    ..Default::default()
                };
                self.prompt(now)
            } else {
                let reason = if self.ledger.champions.is_empty() {
                    "Last Word had no deciding vote. Regular standings decide."
                } else if self.round.tie {
                    "Both finalists win the tiebreak."
                } else {
                    "Last Word decided the show."
                };
                self.finish(reason, now)
            }
            return;
        }
        let n = self.round.number;
        let reached = self.mic()
            && self.rules().target > 0
            && self
                .ledger
                .scores
                .values()
                .any(|s| s.points >= self.rules().target as usize);
        if n >= self.rounds() || reached {
            self.qualify(now)
        } else if !self.mic() && !self.follow() {
            self.round = Round {
                number: n + 1,
                triple: self.round.triple.clone(),
                category: self.round.category.clone(),
                previous: self.ledger.last.clone().into_iter().collect(),
                ..Default::default()
            };
            self.prompt(now)
        } else {
            self.begin(n + 1, now)
        }
    }
    fn lock(&mut self, now: u64) {
        if self.rules().auto_play {
            self.auto_lock(now);
            return;
        }
        if self.round.entries.is_empty() {
            self.empty += 1;
            if self.empty >= 2 && !self.finale() {
                self.reset_lobby(now);
                self.note("Two empty rounds. Start a new show when chat is ready.");
                return;
            }
        } else {
            self.empty = 0
        }
        if self.auto_publish() {
            if self.approved() >= 2 {
                self.publish(now);
                return;
            }
            if !self.round.extended {
                self.extra(now);
                return;
            }
        }
        if self.finale()
            && self.approved() < 2
            && self.round.extended
            && self
                .round
                .entries
                .values()
                .filter(|e| e.status != Rejected)
                .count()
                < 2
        {
            self.finish(
                "A finalist did not enter after extra time. Regular standings decide.",
                now,
            )
        } else {
            self.enter(Review, 0, now)
        }
    }
    // A rejected, pending or flagged entry never keeps an unattended show alive.
    fn auto_lock(&mut self, now: u64) {
        let eligible = self.approved();
        if eligible >= 2 {
            self.empty = 0;
            self.publish(now);
        } else if !self.round.extended {
            self.round.extended = true;
            self.enter(Writing, self.rules().extension, now);
        } else if self.finale() {
            self.finish(
                "Too few approved finalists after extra time. Regular standings decide.",
                now,
            );
        } else if eligible == 1 {
            self.empty = 0;
            self.showcase(now);
        } else {
            self.empty += 1;
            if self.empty >= 2 {
                self.reset_lobby(now);
                self.note("Two rounds without approved entries. Start again when chat is ready.");
            } else {
                self.ledger.last = None;
                self.next(now);
                self.note("No approved entries after extra time. Round skipped.");
            }
        }
    }
    fn extra(&mut self, now: u64) {
        self.round.extended = true;
        if self.round.entries.is_empty() {
            self.empty = self.empty.saturating_sub(1);
        }
        self.enter(Writing, self.rules().extension, now)
    }
    fn reset_lobby(&mut self, now: u64) {
        self.ledger = Ledger::default();
        self.round = Round::default();
        self.mode = Mode::Offline;
        self.undo = None;
        self.log.clear();
        self.enter(Lobby, 0, now)
    }
    fn advance(&mut self, now: u64) {
        if self.input() && !self.clock.last_call && self.rules().delay > 0 {
            self.enter(self.phase, self.rules().delay, now);
            self.clock.last_call = true;
            return;
        }
        match self.phase {
            Poll => {
                let a = self.round.votes.values().filter(|v| v.number == 1).count();
                let b = self.round.votes.len() - a;
                let choice = if a == b {
                    self.random() as usize % 2
                } else {
                    usize::from(b > a)
                };
                self.select(choice, now)
            }
            Reveal => {
                let write = if self.finale() {
                    self.rules().finale
                } else {
                    self.rules().write + (self.round.letters.len().saturating_sub(5) as u64) * 10
                };
                self.enter(Writing, write, now)
            }
            Writing => self.lock(now),
            Voting => self.commits(now),
            Results => self.next(now),
            Recap => self.start(self.mode, fastrand::u64(..), now),
            _ => {}
        }
    }
    pub fn tick(&mut self, now: u64) {
        if let Some(due) = self.clock.end
            && now >= due
        {
            let delay = self.input() && !self.clock.last_call && self.rules().delay > 0;
            if delay {
                self.advance(due)
            } else {
                self.advance(now)
            }
            if delay && self.clock.end.is_some_and(|end| end <= now) {
                self.advance(now)
            }
        }
    }
}

enum Erase<'a> {
    Message(&'a str),
    Writer(&'a str),
    All,
}
impl Erase<'_> {
    fn removes(&self, writer: &str, message: &str) -> bool {
        match self {
            Self::Message(m) => *m == message,
            Self::Writer(id) => *id == writer,
            Self::All => true,
        }
    }
}
impl Game {
    pub fn delete(&mut self, message_id: &str, now: u64) {
        self.purge(Erase::Message(message_id), now)
    }
    pub fn clear_user(&mut self, id: &str, now: u64) {
        self.purge(Erase::Writer(id), now);
        if let Some(s) = self.ledger.scores.get_mut(id) {
            s.name = "Guest".into()
        }
        if let Some(b) = self.undo.as_mut()
            && let Some(s) = b.0.scores.get_mut(id)
        {
            s.name = "Guest".into()
        }
        self.log.clear();
    }
    pub fn clear(&mut self, now: u64) {
        self.purge(Erase::All, now);
        for s in self.ledger.scores.values_mut() {
            s.name = "Guest".into()
        }
        self.undo = None;
        self.log.clear();
        if self.rules().auto_play {
            // The host hides the source and silences all output until reviewed.
            self.note("Channel cleared. Check the show before showing the overlay.");
        } else {
            self.note("Channel cleared. Check the show before resuming.");
            if self.phase != Lobby {
                self.pause(now)
            }
        }
    }
    fn purge(&mut self, target: Erase, now: u64) {
        let remove = |l: &Line| target.removes(&l.id, &l.message);
        let retract = |id: &str, v: &Vote| target.removes(id, &v.message);
        fn clean(ledger: &mut Ledger, round: &mut Round, remove: &impl Fn(&Line) -> bool) {
            round.previous.retain(|l| !remove(l));
            round.results.retain(|o| !remove(&o.line));
            if ledger.last.as_ref().is_some_and(remove) {
                ledger.last = None
            }
            ledger.stories.retain(|s| !s.lines.iter().any(remove));
        }
        let count = self.ledger.stories.len();
        clean(&mut self.ledger, &mut self.round, &remove);
        if let Some(b) = self.undo.as_mut() {
            clean(&mut b.0, &mut b.1, &remove)
        }
        self.round.entries.retain(|_, e| !remove(&e.line));
        self.round.ballot.retain(|s| !remove(&s.line));
        if self.phase == Voting {
            self.round.votes.retain(|id, v| {
                !retract(id, v) && self.round.ballot.iter().any(|s| s.number == v.number)
            });
            if self.round.ballot.len() < 2 {
                self.round.ballot.clear();
                self.round.votes.clear();
                let paused = self.paused();
                self.enter(Review, 0, now);
                if paused {
                    self.pause(now)
                }
                self.round.notice = "A choice was removed. Ballot void.".into();
                if self.rules().auto_play && !paused {
                    self.auto_lock(now);
                }
            }
        } else if self.phase == Poll {
            self.round.votes.retain(|id, v| !retract(id, v));
            if self.finale() && count != self.ledger.stories.len() {
                let paused = self.paused();
                self.qualify(now);
                if paused {
                    self.pause(now)
                }
            }
        }
        self.revision += 1;
    }

    fn showcase(&mut self, now: u64) {
        self.round.results = self
            .ordered()
            .into_iter()
            .filter(|e| e.status == Approved)
            .map(|e| Outcome {
                line: e.line.clone(),
                number: 1,
                ..Default::default()
            })
            .collect();
        self.ledger.last = None;
        self.round.notice = "Unscored showcase".into();
        self.enter(Results, self.rules().results, now)
    }
    fn can_extend(&self) -> bool {
        self.phase == Review && self.approved() < 2 && !self.round.extended
            || self.clock.duration > 0 && self.active()
    }
    // The moderator saw a specific revision. Never accept or reject an unseen edit.
    fn entry_for_review(&mut self, message: &str) -> Result<&mut Entry, String> {
        self.round
            .entries
            .values_mut()
            .find(|e| e.line.message == message)
            .ok_or_else(|| "Entry removed or edited. Check the latest submission.".to_owned())
    }
    pub fn command(&mut self, action: Action, now: u64) -> Result<(), String> {
        let previous = self.phase_id;
        self.tick(now);
        if self.phase_id != previous {
            return Err("Phase changed. Check the new controls.".into());
        }
        let ready = !self.paused();
        let review = matches!(self.phase, Writing | Review);
        match action {
            Action::Configure { settings } if self.phase == Lobby => {
                settings.validate()?;
                self.settings = *settings;
            }
            Action::Start { mode } if self.phase == Lobby => {
                self.start(mode, fastrand::u64(..), now)
            }
            Action::Pause if ready && self.phase != Lobby => self.pause(now),
            Action::Resume if !ready => {
                if self.clock.duration != 0 {
                    self.clock.end = Some(now + self.remaining(now))
                }
                self.clock.hold = None;
                self.note("Show resumed.");
                if self.phase == Review && self.rules().auto_play {
                    self.auto_lock(now);
                }
            }
            Action::Extend if self.can_extend() => {
                if self.phase == Review {
                    self.extra(now);
                    if !ready {
                        self.pause(now)
                    }
                } else {
                    let extra = self.rules().extension * 1000;
                    self.clock.duration += extra;
                    if let Some(t) = self.clock.hold.as_mut() {
                        *t += extra
                    } else {
                        self.clock.end = Some(now + self.remaining(now) + extra);
                    }
                }
            }
            Action::Close
                if ready && self.active() && self.clock.end.is_some() && !self.clock.last_call =>
            {
                self.advance(now)
            }
            Action::Choose { number }
                if ready && self.phase == Poll && (1..=2).contains(&number) =>
            {
                self.select(number - 1, now)
            }
            Action::Open if self.phase == Preview && ready => {
                self.enter(Reveal, self.rules().reveal, now)
            }
            Action::Reroll if matches!(self.phase, Preview | Reveal) => {
                self.round.letters = self.draw(self.round.letters.len());
                if self.phase == Reveal {
                    self.reopen_letters(now);
                    if !ready {
                        self.pause(now)
                    }
                }
            }
            Action::Cancel if matches!(self.phase, Reveal | Writing | Review | Voting) => {
                self.restart(now);
                if !ready {
                    self.pause(now)
                }
            }
            Action::Skip if self.active() && self.phase != Results && ready => {
                self.ledger.last = None;
                if self.finale() {
                    self.finish("Finale skipped. Regular standings decide.", now)
                } else if self.phase == Poll && !self.mic() {
                    self.round.number += 1;
                    self.next(now)
                } else {
                    self.next(now)
                }
            }
            Action::End if self.active() => {
                self.finish("Host ended the show. Regular standings decide.", now);
                if self.rules().auto_play {
                    self.clock = Clock::default();
                }
            }
            Action::Lobby if matches!(self.phase, Recap | Lobby) => self.reset_lobby(now),
            Action::Rematch if self.phase == Recap => self.start(self.mode, fastrand::u64(..), now),
            Action::StopRematch if self.phase == Recap => self.enter(Recap, 0, now),
            Action::Undo if self.undo.is_some() => {
                let (ledger, round) = *self.undo.take().unwrap();
                self.ledger = ledger;
                self.round = round;
                self.restart(now);
                self.pause(now);
                self.note("Score undone. Resume and reopen the round to replace it.");
            }
            Action::ApproveAll if review => {
                for entry in self.round.entries.values_mut() {
                    if entry.status == Pending {
                        entry.status = Approved
                    }
                }
            }
            Action::Approve { id } if review => {
                let e = self.entry_for_review(&id)?;
                if e.status == Rejected {
                    return Err("The writer must submit a new entry.".into());
                }
                e.status = Approved
            }
            Action::Reject { id } if review => self.entry_for_review(&id)?.status = Rejected,
            Action::Reject { id } if self.phase == Voting => {
                self.entry_for_review(&id)?;
                self.delete(&id, now);
            }
            Action::Block { id } if review || self.phase == Voting => {
                let id = self.entry_for_review(&id)?.line.id.clone();
                self.history_mut().blocked.insert(id.clone());
                self.clear_user(&id, now)
            }
            Action::Publish if self.phase == Review && ready && self.approved() >= 2 => {
                self.publish(now)
            }
            Action::Showcase if self.phase == Review && ready && self.approved() < 2 => {
                if self.finale() {
                    self.finish("A finalist is missing. Regular standings decide.", now)
                } else {
                    self.showcase(now)
                }
            }
            Action::Script if self.mode != Mode::Live && ready && self.input() => self.script(now),
            Action::Chat { name, text }
                if self.mode != Mode::Live
                    && self.active()
                    && !name.trim().is_empty()
                    && name.len() <= 64 =>
            {
                self.offline(name.trim(), &text, now)
            }
            Action::Advance if self.mode != Mode::Live && ready && self.clock.end.is_some() => {
                self.advance(now)
            }
            Action::Clear if self.mode != Mode::Live => self.clear(now),
            _ => return Err(
                "That action is unavailable. Check the phase, pause state and approved entries."
                    .into(),
            ),
        }
        self.revision += 1;
        Ok(())
    }
}

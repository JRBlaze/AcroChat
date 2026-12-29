impl Game {
    pub fn chat(
        &mut self,
        id: &str,
        name: &str,
        message_id: &str,
        text: &str,
        now: u64,
    ) -> Option<String> {
        self.tick(now);
        if self.mode != Mode::Live {
            return None;
        }
        self.receive(id, name, message_id, text, now, true)
    }
    fn receive(
        &mut self,
        id: &str,
        name: &str,
        message: &str,
        text: &str,
        now: u64,
        live: bool,
    ) -> Option<String> {
        if id.is_empty()
            || id.len() > 128
            || text.len() > 2048
            || message.is_empty()
            || message.len() > 128
            || self.history().blocked.contains(id)
            || !text.starts_with('!')
        {
            return None;
        }
        let (cmd, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
        let lower = cmd.to_ascii_lowercase();
        let cmd = lower.as_str();
        if !matches!(
            cmd,
            "!a" | "!acro"
                | "!vote"
                | "!v"
                | "!withdraw"
                | "!pick"
                | "!acrohelp"
                | "!score"
                | "!top"
                | "!letters"
        ) || !self.seen.insert(message.into())
        {
            return None;
        }
        self.order.push_back(message.into());
        if self.order.len() > 16384 {
            self.seen.remove(&self.order.pop_front().unwrap());
        }
        let name = safe_name(name, &self.settings.blocked);
        if live {
            if self.cooldowns.len() >= 16384 {
                self.cooldowns.retain(|_, until| *until > now);
            }
            if self.cooldowns.get(id).is_some_and(|t| *t > now) || self.cooldowns.len() >= 16384 {
                self.note("Slow down. Leave a short gap between commands.");
                return None;
            }
            self.cooldowns.insert(id.into(), now + 350);
        }
        let text = rest.trim();
        let help=match cmd{
      "!acrohelp"=>Some("Use !acro with one word per initial, then !vote and a number. Twitch shows names and chat. Only the game ballot hides writers.".to_owned()),
      "!letters" if matches!(self.phase,Reveal|Writing)=>Some(format!("{} • {} • !acro and one word per letter.",self.round.question,self.round.letters)),
      "!letters"=>Some("The next initials appear when writing opens.".to_owned()),
      "!score"=>Some(format!("{} has {} points.",name,self.ledger.scores.get(id).map_or(0,|s|s.points))),
      "!top"=>Some(format!("Standings • {}",self.scores().iter().take(3).map(|(_,s)|format!("{} {}",s.name,s.points)).collect::<Vec<_>>().join(" • "))),
      _=>None
   };
        if help.is_some() {
            return help;
        }
        let result = if self.paused() {
            Err("The show is paused.")
        } else {
            match (cmd, self.phase) {
                ("!acro" | "!a", Writing) => self.submit(id, &name, message, text),
                ("!withdraw", Writing) if text.is_empty() => {
                    self.round.entries.remove(id);
                    Ok(())
                }
                ("!v" | "!vote", Voting) | ("!pick", Poll) => self.vote(id, message, text),
                _ => Err("That command is closed. Check the current phase."),
            }
        };
        self.revision += 1;
        result.err().map(|e| {
            self.note(&format!("{name} · {e}"));
            e.to_owned()
        })
    }
    fn submit(
        &mut self,
        id: &str,
        name: &str,
        message: &str,
        text: &str,
    ) -> Result<(), &'static str> {
        if self.finale() && !self.round.finalists.iter().any(|s| s == id) {
            return Err("Only the two finalists may enter.");
        }
        let (text, key) = parse(text, &self.round.letters)?;
        if self
            .round
            .entries
            .get(id)
            .is_some_and(|e| e.line.text == text)
        {
            return Ok(());
        }
        if self
            .round
            .entries
            .iter()
            .any(|(other, e)| other != id && e.key == key && e.status != Rejected)
        {
            return Err("Someone already entered that phrase. Try a different one.");
        }
        if self.round.entries.len() >= 1024 && !self.round.entries.contains_key(id) {
            return Err("This round has reached its entry limit.");
        }
        let status = if screened(&text, &self.settings.blocked) {
            Flagged
        } else if self.auto_publish() {
            Approved
        } else {
            Pending
        };
        self.sequence += 1;
        let entry = Entry {
            line: Line {
                id: id.into(),
                name: name.into(),
                message: message.into(),
                text,
            },
            key,
            status,
            at: self.sequence,
            lot: self.random(),
        };
        self.round.entries.insert(id.into(), entry);
        Ok(())
    }
    fn vote(&mut self, id: &str, message: &str, text: &str) -> Result<(), &'static str> {
        let number = text
            .parse::<usize>()
            .ok()
            .filter(|n| n.to_string() == text)
            .unwrap_or_default();
        if self.phase == Poll {
            if self.round.chooser.as_ref().is_some_and(|c| c != id) {
                return Err("The previous winner chooses this time.");
            }
            if !(1..=2).contains(&number) {
                return Err("Choose 1 or 2.");
            }
        } else {
            if self.round.finalists.iter().any(|s| s == id) {
                return Err("Finalists cannot vote.");
            }
            let slot = self
                .round
                .ballot
                .iter()
                .find(|s| s.number == number)
                .ok_or("Vote for a number shown on screen.")?;
            if slot.line.id == id {
                return Err("Choose an answer by another writer.");
            }
        }
        if self.round.votes.len() >= 16000 && !self.round.votes.contains_key(id) {
            return Err("The vote limit has been reached.");
        }
        self.round.votes.insert(
            id.into(),
            Vote {
                number,
                message: message.into(),
            },
        );
        Ok(())
    }
    fn offline(&mut self, name: &str, text: &str, now: u64) {
        let id = format!("offline-{}", name.to_lowercase());
        self.simulate(&id, name, text, now)
    }
    fn simulate(&mut self, id: &str, name: &str, text: &str, now: u64) {
        self.sequence += 1;
        let m = format!("local-{}", self.sequence);
        if let Some(tip) = self.receive(id, name, &m, text, now, false)
            && ["!acrohelp", "!letters", "!score", "!top"]
                .iter()
                .any(|p| text.to_ascii_lowercase().starts_with(p))
        {
            self.note(&tip);
        }
    }
    fn script(&mut self, now: u64) {
        match self.phase {
            Poll => {
                if let Some(id) = self.round.chooser.clone() {
                    let name = self.ledger.scores[&id].name.clone();
                    self.simulate(&id, &name, "!pick 1", now)
                } else {
                    self.offline("Sam", "!pick 1", now)
                }
            }
            Writing => {
                let names = if self.finale() {
                    self.round
                        .finalists
                        .iter()
                        .map(|id| self.ledger.scores[id].name.clone())
                        .collect()
                } else {
                    vec!["Mira".into(), "Theo".into(), "Quinn".into()]
                };
                for (i, name) in names.iter().enumerate() {
                    let words = match self.round.letters.as_str() {
                        "CAR" => [
                            "Cat Ate Router",
                            "Chat Accidentally Rebooted",
                            "Computer Ate RAM",
                        ][i]
                            .into(),
                        "RTC" => [
                            "Reboot That Computer",
                            "Restart The Cat",
                            "Return The Cable",
                        ][i]
                            .into(),
                        "ECNF" => [
                            "Error. Cat Not Found.",
                            "Extra Cables Now Forbidden.",
                            "Everything Crashed Near Friday.",
                        ][i]
                            .into(),
                        _ => self
                            .round
                            .letters
                            .bytes()
                            .map(|b| DICTIONARY[i][(b - b'A') as usize])
                            .collect::<Vec<_>>()
                            .join(" "),
                    };
                    let text = format!("!acro {words}");
                    if let Some(id) = self.round.finalists.get(i).cloned() {
                        self.simulate(&id, name, &text, now)
                    } else {
                        self.offline(name, &text, now)
                    }
                }
            }
            _ => {
                if let Some(slot) = self
                    .round
                    .ballot
                    .iter()
                    .find(|s| {
                        s.line.text
                            == if self.follow() {
                                "Restart The Cat"
                            } else if self.finale() {
                                "Error. Cat Not Found."
                            } else {
                                "Cat Ate Router"
                            }
                    })
                    .or_else(|| self.round.ballot.first())
                {
                    let voter = if slot.line.id == "offline-sam"
                        || self.round.finalists.iter().any(|id| id == "offline-sam")
                    {
                        "Audience"
                    } else {
                        "Sam"
                    };
                    self.offline(voter, &format!("!vote {}", slot.number), now)
                }
            }
        }
    }
    fn ordered(&self) -> Vec<&Entry> {
        let mut list: Vec<_> = self.round.entries.values().collect();
        list.sort_unstable_by_key(|e| {
            (
                match e.status {
                    Rejected => 2,
                    Flagged => 1,
                    _ => 0,
                },
                self.ledger
                    .scores
                    .get(&e.line.id)
                    .map_or(0, |s| s.appearances),
                e.lot,
            )
        });
        list
    }
    fn approved(&self) -> usize {
        self.round
            .entries
            .values()
            .filter(|e| e.status == Approved)
            .count()
    }
    fn publish(&mut self, now: u64) {
        let mut ids: Vec<_> = self
            .ordered()
            .into_iter()
            .filter(|e| e.status == Approved)
            .take(8)
            .map(|e| e.line.clone())
            .collect();
        fastrand::Rng::with_seed(self.random()).shuffle(&mut ids);
        if self.demo()
            && self.round.letters == "CAR"
            && let Some(i) = ids.iter().position(|l| l.text == "Cat Ate Router")
        {
            ids.swap(i, 1);
        }
        self.round.interrupted = false;
        self.round.ballot_size = ids.len();
        self.round.ballot = ids
            .into_iter()
            .enumerate()
            .map(|(n, line)| Slot {
                number: n + 1,
                line,
            })
            .collect();
        self.round.votes.clear();
        self.enter(Voting, self.rules().vote, now)
    }
}
const DICTIONARY: [[&str; 26]; 3] = [
    [
        "Awkward",
        "Bakery",
        "Cat",
        "Drivers",
        "Enjoy",
        "Fresh",
        "Green",
        "Hats",
        "Inside",
        "Jelly",
        "Kitchens",
        "Loudly",
        "Making",
        "New",
        "Orange",
        "Pies",
        "Quietly",
        "Running",
        "Sideways",
        "Through",
        "Unusual",
        "Violet",
        "Windows",
        "Xylophones",
        "Yesterday",
        "Zoomed",
    ],
    [
        "Ants",
        "Bring",
        "Coffee",
        "Dogs",
        "Everywhere",
        "Found",
        "Giant",
        "Horses",
        "Instead",
        "Juggling",
        "Kites",
        "Like",
        "Magic",
        "Noodles",
        "Only",
        "Play",
        "Quirky",
        "Robots",
        "Serving",
        "Tiny",
        "Umbrellas",
        "Very",
        "Wild",
        "Xylophonists",
        "Yell",
        "Zippers",
    ],
    [
        "Always",
        "Baking",
        "Cookies",
        "During",
        "Emergency",
        "Friday",
        "Games",
        "Helps",
        "Invent",
        "Joyful",
        "Koalas",
        "Looking",
        "Mostly",
        "Normal",
        "Owls",
        "Promise",
        "Quick",
        "Repairs",
        "Suddenly",
        "Taking",
        "Underwater",
        "Vacations",
        "With",
        "Xeroxes",
        "Young",
        "Zebras",
    ],
];

impl Line {
    fn view(&self) -> Value {
        json!({"text":self.text,"name":self.name})
    }
}
impl Game {
    fn recap(&self) -> Vec<Vec<Value>> {
        self.ledger
            .stories
            .iter()
            .map(|story| story.lines.iter().map(Line::view).collect())
            .collect()
    }
    fn standing(&self, private: bool) -> Vec<Value> {
        self.scores().into_iter().map(|(id,s)|{
    let mut row=json!({"name":s.name,"points":s.points,"votes":s.votes,"wins":s.wins,"appearances":s.appearances});
    if private{row["id"]=json!(id);row["champion"]=json!(self.ledger.champions.contains(id))}
    row
   }).collect()
    }
    fn names(&self, ids: &[String]) -> Vec<String> {
        ids.iter()
            .filter_map(|id| self.ledger.scores.get(id).map(|s| s.name.clone()))
            .collect()
    }
    pub fn public(&self, now: u64) -> Value {
        let r = &self.round;
        let title = if r.tiebreak {
            "Tiebreak"
        } else if self.finale() {
            "Last Word"
        } else if self.mic() {
            "Open Mic"
        } else if self.follow() {
            "Follow-up"
        } else {
            "Setup"
        };
        let reveal = matches!(self.phase, Results | Recap);
        let choices: Vec<_> = if self.phase == Poll {
            r.options
                .iter()
                .map(|i| {
                    if self.finale() {
                        self.ledger.stories[*i]
                            .lines
                            .iter()
                            .map(|l| l.text.as_str())
                            .collect::<Vec<_>>()
                            .join(" / ")
                    } else {
                        self.rules().packs[*i].name.clone()
                    }
                })
                .collect()
        } else {
            vec![]
        };
        let chooser = r
            .chooser
            .as_ref()
            .filter(|_| self.phase == Poll)
            .and_then(|id| self.ledger.scores.get(id))
            .map_or("", |s| s.name.as_str());
        let results: Vec<_> = if reveal {
            r.results.iter().map(|o|json!({
    "number":o.number,"name":o.line.name,"text":o.line.text,"votes":o.votes,"winner":o.winner,"points":o.points,
    "base":o.base,"top":o.top,"follow":o.follow,"speed":o.speed,"prediction":o.prediction
   })).collect()
        } else {
            vec![]
        };
        let ballot: Vec<_> = if self.phase == Voting {
            r.ballot
                .iter()
                .map(|s| json!({"number":s.number,"text":s.line.text}))
                .collect()
        } else {
            vec![]
        };
        let previous: Vec<_> = if self.phase != Voting {
            r.previous.iter().map(Line::view).collect()
        } else {
            vec![]
        };
        let finalists = if self.phase != Voting {
            self.names(&r.finalists)
        } else {
            vec![]
        };
        let standings = if reveal { self.standing(false) } else { vec![] };
        let recap = if self.phase == Recap {
            self.recap()
        } else {
            vec![]
        };
        let letters = if matches!(self.phase, Preview | Poll | Lobby) {
            ""
        } else {
            &r.letters
        };
        json!({
          "version":1,"revision":self.revision,"phaseId":self.phase_id,"phase":self.phase,"paused":self.paused(),
          "nowMs":now,"deadlineMs":self.clock.end,"remainingMs":self.remaining(now),"durationMs":self.clock.duration,"lastCall":self.clock.last_call,
          "round":r.number,"rounds":self.rounds(),"title":title,"question":r.question,"letters":letters,
          "category":r.category,"practice":self.practice(),"finale":self.finale(),"tiebreak":r.tiebreak,"finalists":finalists,
          "notice":r.notice,"previous":previous,"choices":choices,"chooser":chooser,
          "entries":r.entries.values().filter(|e| e.status!=Rejected).count(),"votes":r.votes.len(),"ballot":ballot,
          "ballotSize":if self.phase==Voting {r.ballot_size} else {0},
          "results":results,"standings":standings,"champions":self.names(&self.ledger.champions),"recap":recap
        })
    }
    pub fn host(&self, now: u64) -> Value {
        self.host_snapshot(now, true)
    }
    /// Once the host has the current library, omit it on subsequent timer ticks.
    pub fn host_snapshot(&self, now: u64, include_settings: bool) -> Value {
        let mut ordered = self.ordered();
        let qualifying = ordered
            .iter()
            .filter(|e| matches!(e.status, Approved | Pending))
            .count();
        let featured = if matches!(self.phase, Voting | Results) {
            self.round.ballot.len()
        } else {
            qualifying.min(8)
        };
        if self.phase == Voting {
            ordered = self
                .round
                .ballot
                .iter()
                .map(|s| &self.round.entries[&s.line.id])
                .collect();
        }
        let entries:Vec<_>=ordered.iter().enumerate().map(|(n,e)|{
     let number=self.round.ballot.iter().find(|s|s.line.id==e.line.id).map_or(0,|s|s.number);
     let likely=if matches!(self.phase,Voting|Results){number!=0}else{n<featured};
     json!({"id":e.line.message,"text":e.line.text,"name":e.line.name,"number":number,"status":e.status,"likely":likely})
   }).collect();
        json!({"public":self.public(now),"mode":self.mode,"settings":include_settings.then_some(&self.settings),"matchId":self.match_id,
   "entries":entries,"qualifying":qualifying,"featured":featured,"approved":self.approved(),
   "preview":self.round.letters,"log":self.log,"canUndo":self.undo.is_some(),"canExtend":self.can_extend(),
   "scores":self.standing(true),"recap":self.recap()})
    }
}

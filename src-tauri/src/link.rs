//! Bridge from an installed chatbot to the private match. It is deliberately
//! impossible to drive the engine with a Twitch event during rehearsal.
use super::*;
use acro_twitch::{Event, Request};

pub(super) trait Transport: Send {
    fn send(&self, r: Request) -> Result<(), String>;
    fn next(&mut self) -> Option<Event>;
}
impl Transport for acro_twitch::Client {
    fn send(&self, r: Request) -> Result<(), String> {
        self.send(r)
    }
    fn next(&mut self) -> Option<Event> {
        self.try_recv()
    }
}
fn notice(view: &Value) -> Option<String> {
    let prompt = view["question"].as_str().unwrap_or_default();
    let letters = view["letters"].as_str().unwrap_or_default();
    if view["lastCall"] == true {
        return None;
    }
    match view["phase"].as_str()? {
        "poll" => Some("Choose the next prompt with !pick 1 or !pick 2.".into()),
        "writing" => Some(format!(
            "{}{} • {letters} • Type !acro and one word per initial.",
            if view["finale"] == true {
                "Finalists only • "
            } else {
                ""
            },
            prompt
        )),
        "voting" => Some(
            if view["finale"] == true {
                "Vote with !vote and the option number. Finalists sit out."
            } else {
                "Vote with !vote and the option number. No self-votes."
            }
            .into(),
        ),
        "results" => view["results"]
            .as_array()?
            .iter()
            .find(|v| v["winner"] == true)
            .map(|r| {
                format!(
                    "Top line • {} — {}",
                    r["text"].as_str().unwrap(),
                    r["name"].as_str().unwrap()
                )
            }),
        "recap" => {
            let champs = view["champions"]
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .take(8)
                .collect::<Vec<_>>();
            (!champs.is_empty()).then(|| format!("Show winners • {}", champs.join(", ")))
        }
        _ => None,
    }
}
impl Studio {
    pub(super) fn silence(&mut self) {
        self.preview_due = None;
        self.link.outgoing.clear();
        let _ = self.transport.send(Request::Phase(0));
        self.cursor = 0;
    }
    pub(super) fn session(&mut self, r: Request) -> Result<(), String> {
        self.transport.send(r)?;
        self.silence();
        if self.saved.game.mode == Mode::Live {
            self.saved.game.chat_gap();
        }
        self.link = Link {
            status: "connecting".into(),
            ..Default::default()
        };
        self.saved.restore = false;
        Ok(())
    }
    fn announce(&mut self, text: String) {
        if self.preview_due.is_none() {
            self.link.outgoing = text;
            self.preview_due = Some(self.now() + 1200);
        }
    }
    pub(super) fn flush_preview(&mut self, now: u64) {
        if self.preview_due.is_some_and(|due| now >= due) {
            self.preview_due = None;
            if self.cursor != 0
                && self.cursor == self.saved.game.phase_id
                && !self.saved.prefs.display.hidden
                && let Err(e) = self.transport.send(Request::Say {
                    phase: self.cursor,
                    text: self.link.outgoing.clone(),
                })
            {
                self.link.message = e;
                self.serial += 1;
            }
        }
    }
    pub(super) fn output(&mut self, now: u64) {
        let live = self.saved.game.mode == Mode::Live
            && self.link.status == "ready"
            && self.link.write
            && self.saved.prefs.write
            && !self.saved.prefs.display.hidden;
        let id = if live { self.saved.game.phase_id } else { 0 };
        if id == 0 && self.cursor == 0 {
            return;
        }
        let view = self.saved.game.public(now);
        let next = if view["paused"] == true { 0 } else { id };
        if next == self.cursor {
            return;
        }
        self.cursor = next;
        self.preview_due = None;
        self.link.outgoing.clear();
        if let Err(e) = self.transport.send(Request::Phase(next)) {
            self.link.message = e;
            return;
        }
        if next != 0
            && let Some(text) = notice(&view)
        {
            self.announce(text)
        }
    }
    pub(super) fn drain(&mut self, now: u64) -> bool {
        let mut changed = false;
        // A chat command can itself tick the clock. Mark an incomplete vote before
        // processing any commands at its deadline, even if Ready is in this batch.
        let events: Vec<_> = std::iter::from_fn(|| self.transport.next())
            .take(4096)
            .collect();
        let clearing = events.iter().any(|e| matches!(e, Event::Clear));
        if self.saved.game.mode == Mode::Live {
            let gap = events
                .iter()
                .any(|e| matches!(e, Event::Lost(_) | Event::Offline(_)));
            if self.link.status != "ready" || gap {
                self.saved.game.chat_gap();
            }
            if gap
                || clearing
                || events
                    .iter()
                    .any(|e| matches!(e, Event::Delete(_) | Event::ClearUser(_)))
            {
                self.silence();
            }
        }
        for event in events {
            let live = self.saved.game.mode == Mode::Live;
            match event {
                Event::Ready {
                    id,
                    login,
                    write,
                    warnings,
                } => {
                    if live && self.saved.channel != id {
                        let _ = self.transport.send(Request::Disconnect);
                        self.link = Link {
                            status: "offline".into(),
                            message:
                                "Reconnect as the original broadcaster or end the current show."
                                    .into(),
                            ..Default::default()
                        };
                        self.saved.restore = false;
                    } else {
                        self.saved.channel = id;
                        self.saved.restore = true;
                        self.link = Link {
                            status: "ready".into(),
                            login,
                            write,
                            warnings,
                            ..Default::default()
                        };
                    }
                }
                Event::Connecting => self.link.status = "connecting".into(),
                Event::Lost(message) => {
                    // Stop sending immediately. Give a quick reconnect five seconds
                    // before showing a persistent warning, even across repeated retries.
                    if self.link.status != "lost" && self.link.retry.is_none() {
                        self.link.status = "connecting".into();
                        self.link.message.clear();
                        self.link.retry = Some((now + 5000, message));
                    }
                }
                Event::Offline(message) => {
                    let message = if self.link.status == "offline" && !self.link.message.is_empty()
                    {
                        self.link.message.clone()
                    } else {
                        message
                    };
                    self.saved.restore = false;
                    self.link = Link {
                        status: "offline".into(),
                        message,
                        ..Default::default()
                    }
                }
                Event::Notice(message) => self.link.message = message,
                _ if !live || self.link.status != "ready" => continue,
                Event::Chat {
                    id,
                    name,
                    message_id,
                    text,
                    emote_only,
                } => {
                    if clearing || !text.starts_with('!') {
                        continue;
                    }
                    let reply = self.saved.game.chat(
                        &id,
                        &name,
                        &message_id,
                        if emote_only { "!acro !" } else { &text },
                        now,
                    );
                    if let Some(text) = reply
                        && self.cursor != 0
                        && self.saved.game.phase_id == self.cursor
                    {
                        self.announce(text)
                    }
                }
                Event::Delete(msg) => self.saved.game.delete(&msg, now),
                Event::ClearUser(id) => self.saved.game.clear_user(&id, now),
                Event::Clear => {
                    self.saved.game.clear(now);
                    self.saved.prefs.display.hidden = true
                }
            }
            changed = true;
        }
        if let Some((_, message)) = self.link.retry.take_if(|(due, _)| now >= *due) {
            self.link.status = "lost".into();
            self.link.message = message;
            changed = true;
        }
        changed
    }
}

#[cfg(test)]
mod link_tests {
    use super::*;
    use std::{
        collections::VecDeque,
        sync::{Arc, Mutex},
    };
    #[derive(Default, Clone)]
    struct TestChannel {
        queue: Arc<Mutex<VecDeque<Event>>>,
        out: Arc<Mutex<Vec<Request>>>,
    }
    impl Transport for TestChannel {
        fn send(&self, r: Request) -> Result<(), String> {
            self.out.lock().unwrap().push(r);
            Ok(())
        }
        fn next(&mut self) -> Option<Event> {
            self.queue.lock().unwrap().pop_front()
        }
    }
    fn ready(id: &str) -> Event {
        Event::Ready {
            id: id.into(),
            login: "host".into(),
            write: true,
            warnings: vec![],
        }
    }
    fn message(text: &str) -> Event {
        Event::Chat {
            id: "x".into(),
            name: "Mira".into(),
            text: text.into(),
            message_id: text.into(),
            emote_only: false,
        }
    }
    #[test]
    fn local_transport_only() {
        static DIR: Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/icons");
        let mock = TestChannel::default();
        let mut s =
            Studio::with_transport(Path::new(":memory:"), &DIR, Box::new(mock.clone())).unwrap();
        let event = |v| mock.queue.lock().unwrap().push_back(v);
        let act = |s: &mut Studio, v| {
            s.act(serde_json::from_value(v).unwrap(), s.saved.game.phase_id)
                .unwrap()
        };
        for a in ["connect", "abort", "disconnect", "connect"] {
            act(&mut s, json!({"type":a}));
        }
        event(Event::Offline("Cancelled".into()));
        event(Event::Lost("Waiting".into()));
        event(Event::Connecting);
        event(ready("42"));
        event(message("!a Cat Ate Router"));
        event(Event::Notice("ready".into()));
        s.pulse();
        assert!(s.saved.restore);
        s.saved.prefs.write = true;
        assert_eq!(s.saved.game.public(0)["entries"], 0);
        act(&mut s, json!({"type":"start","mode":"live"}));
        assert!(s.link.outgoing.contains("!pick"));
        assert!(
            !mock
                .out
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, Request::Say { .. }))
        );
        s.flush_preview(s.now() + 2000);
        assert!(
            mock.out
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, Request::Say { .. }))
        );
        event(message("hello"));
        event(message("!acrohelp"));
        event(message("!pick 1"));
        event(Event::Chat {
            id: "t".into(),
            name: "User".into(),
            message_id: "e".into(),
            text: "!a Kappa".into(),
            emote_only: true,
        });
        s.pulse();
        assert!(s.link.outgoing.contains("!acro"));
        event(message("!a Cat Ate Router"));
        event(Event::Delete("id".into()));
        event(Event::ClearUser("u".into()));
        event(Event::Lost("Dropped".into()));
        s.pulse();
        assert_eq!(s.saved.game.public(0)["paused"], false);
        assert!(s.link.outgoing.is_empty() && s.preview_due.is_none());
        assert_eq!(s.link.status, "connecting");
        assert!(s.link.message.is_empty());
        event(ready("42"));
        s.pulse();
        assert!(s.link.message.is_empty() && s.link.retry.is_none());
        assert!(s.preview_due.is_some());
        act(&mut s, json!({"type":"pause"}));
        assert!(s.preview_due.is_none() && s.link.outgoing.is_empty());
        assert_eq!(s.cursor, 0);
        event(Event::Lost("Brief retry".into()));
        event(ready("42"));
        s.pulse();
        assert_eq!(s.saved.game.public(0)["paused"], true);
        assert!(s.preview_due.is_none() && s.link.message.is_empty());
        act(&mut s, json!({"type":"resume"}));
        assert!(s.preview_due.is_some());
        act(&mut s, json!({"type":"choose","number":1}));
        assert!(s.link.outgoing.is_empty());
        event(message("!acrohelp"));
        event(Event::Clear);
        s.pulse();
        assert_eq!(s.saved.game.public(0)["paused"], true);
        assert!(s.saved.prefs.display.hidden);
        assert!(s.preview_due.is_none());
        event(ready("43"));
        s.pulse();
        assert_eq!(s.link.status, "offline");
        event(Event::Offline("Cancelled".into()));
        s.pulse();
        assert!(!s.saved.restore);
        assert!(
            mock.out
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, Request::Phase(0)))
        );
    }
    #[test]
    fn real_and_transient_outages_preserve_the_show_and_host_pause() {
        static DIR: Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/icons");
        let mock = TestChannel::default();
        let mut s =
            Studio::with_transport(Path::new(":memory:"), &DIR, Box::new(mock.clone())).unwrap();
        let send = |event| mock.queue.lock().unwrap().push_back(event);
        let act =
            |s: &mut Studio, action| s.act(Command::Game(action), s.saved.game.phase_id).unwrap();
        send(ready("42"));
        s.saved.game.settings.auto_play = true;
        s.saved.game.settings.random_packs = true;
        let first = act(&mut s, Action::Start { mode: Mode::Live });
        send(Event::Lost("Retrying".into()));
        s.drain(100);
        send(Event::Lost("Again".into()));
        s.drain(5000);
        assert!(s.link.message.is_empty());
        assert!(s.drain(5100));
        assert_eq!(s.link.message, "Retrying");
        assert_eq!(s.link.status, "lost");
        assert_eq!(
            s.saved.game.public(0)["deadlineMs"],
            first["public"]["deadlineMs"]
        );
        for i in 1..=100 {
            s.clock = Instant::now() - std::time::Duration::from_secs(i * 120);
            s.pulse();
            let v = s.saved.game.public(s.now());
            assert_eq!(v["paused"], false);
            assert!(v["deadlineMs"].is_number());
            assert_eq!(s.saved.game.mode, Mode::Live);
        }
        assert_ne!(s.saved.game.host(0)["matchId"], first["matchId"]);
        send(Event::Offline("Access revoked".into()));
        s.pulse();
        assert_eq!(s.link.status, "offline");
        assert_eq!(s.saved.game.public(0)["paused"], false);
        act(&mut s, Action::Pause);
        act(&mut s, Action::Resume);
        act(&mut s, Action::Pause);
        send(ready("42"));
        s.pulse();
        assert_eq!(s.saved.game.public(0)["paused"], true);
        assert!(s.link.message.is_empty());
        act(&mut s, Action::Resume);
        send(Event::Clear);
        s.pulse();
        assert!(s.saved.prefs.display.hidden && s.preview_due.is_none());
        assert_eq!(s.saved.game.public(0)["paused"], false);
        for request in [
            Request::Disconnect,
            Request::Connect { write: false },
            Request::Cancel,
        ] {
            s.session(request).unwrap();
            assert_eq!(s.saved.game.public(0)["paused"], false);
        }
    }
    #[test]
    fn restore_and_failed_transport() {
        static DIR: Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/icons");
        struct Unavailable;
        impl Transport for Unavailable {
            fn send(&self, _: Request) -> Result<(), String> {
                Err("Unavailable".to_owned())
            }
            fn next(&mut self) -> Option<Event> {
                None
            }
        }
        let mock = TestChannel::default();
        let temp = std::env::temp_dir().join(format!("acro-link-{}.sqlite", std::process::id()));
        let mut s = Studio::with_transport(&temp, &DIR, Box::new(mock.clone())).unwrap();
        s.saved.restore = true;
        s.saved.prefs.write = true;
        s.saved
            .game
            .command(Action::Start { mode: Mode::Live }, 0)
            .unwrap();
        s.commit(false).unwrap();
        drop(s);
        let mut s = Studio::with_transport(&temp, &DIR, Box::new(mock.clone())).unwrap();
        assert!(
            mock.out
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, Request::Restore { write: true }))
        );
        let restored = Studio::with_transport(&temp, &DIR, Box::new(Unavailable)).unwrap();
        assert_eq!(restored.link.message, "Unavailable");
        drop(restored);
        s.transport = Box::new(Unavailable);
        for kind in ["connect", "disconnect", "abort"] {
            assert!(
                s.act(
                    serde_json::from_value(json!({"type":kind})).unwrap(),
                    s.saved.game.phase_id
                )
                .is_err()
            );
        }
        assert!(!s.drain(0));
        s.saved.game.command(Action::Resume, 0).unwrap();
        s.link.write = true;
        s.link.status = "ready".into();
        s.output(0);
        assert_eq!(s.link.message, "Unavailable");
        s.link.message.clear();
        s.announce("hello".into());
        s.flush_preview(5000);
        assert_eq!(s.link.message, "Unavailable");
        drop(s);
        std::fs::remove_file(temp).unwrap();
        let c = acro_twitch::Client::new();
        Transport::send(&c, Request::Phase(0)).unwrap();
    }
    #[test]
    fn chat_instructions() {
        for finale in [true, false] {
            for phase in ["writing", "voting", "recap", "results"] {
                assert!(notice(&json!({"phase":phase,"finale":finale,"champions":["A"],"results":[{"winner":true,"name":"A","text":"Cat Ate Router"}]})).is_some())
            }
        }
        for bad in [
            json!({}),
            json!({"phase":"recap"}),
            json!({"phase":"results"}),
        ] {
            assert!(notice(&bad).is_none())
        }
        assert!(notice(&json!({"phase":"lobby"})).is_none());
        assert!(notice(&json!({"phase":"voting","lastCall":true})).is_none())
    }
}

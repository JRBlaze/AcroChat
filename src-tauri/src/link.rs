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
        if self.saved.game.mode == Mode::Live {
            self.saved.game.loss(self.now())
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
        // Never advance a clock through an unexpected gap. Drain bounded deliveries
        // before ticking, and batch all edits into a single snapshot.
        let events: Vec<_> = std::iter::from_fn(|| self.transport.next())
            .take(4096)
            .collect();
        if self.saved.game.mode == Mode::Live {
            // A disconnect takes precedence over a deadline in the same batch.
            if events
                .iter()
                .any(|e| matches!(e, Event::Lost(_) | Event::Offline(_) | Event::Clear))
            {
                self.saved.game.loss(now);
            }
            if events
                .iter()
                .any(|e| matches!(e, Event::Delete(_) | Event::ClearUser(_) | Event::Clear))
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
                        self.link.status = "offline".into();
                        self.link.message =
                            "Reconnect as the original broadcaster or end the current show.".into();
                        self.saved.restore = false;
                    } else {
                        self.saved.channel = id;
                        self.saved.restore = true;
                        self.link = Link {
                            status: "ready".into(),
                            login,
                            write,
                            warnings,
                            message: if live {
                                "Connection restored. Add time and resume when ready.".into()
                            } else {
                                String::new()
                            },
                            outgoing: String::new(),
                        };
                    }
                }
                Event::Connecting => self.link.status = "connecting".into(),
                Event::Lost(message) => {
                    if live {
                        self.saved.game.loss(now)
                    }
                    self.link.status = "lost".into();
                    self.link.message = message
                }
                Event::Offline(message) => {
                    let message = if self.link.status == "offline" && !self.link.message.is_empty()
                    {
                        self.link.message.clone()
                    } else {
                        message
                    };
                    if live {
                        self.saved.game.loss(now)
                    }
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
                    if !text.starts_with('!') {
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
        assert_eq!(s.saved.game.public(0)["paused"], true);
        assert!(s.link.outgoing.is_empty() && s.preview_due.is_none());
        event(ready("42"));
        s.pulse();
        act(&mut s, json!({"type":"resume"}));
        assert!(s.preview_due.is_some());
        act(&mut s, json!({"type":"choose","number":1}));
        assert!(s.link.outgoing.is_empty());
        event(Event::Clear);
        s.pulse();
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

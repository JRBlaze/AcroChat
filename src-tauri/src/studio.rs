use crate::{
    relay::{self, Feed, Listener},
    store::Store,
};
use acro_engine::{Action, Game, Mode, Pack, Phase, Settings};
use acro_twitch::Request;
use include_dir::Dir;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, time::Instant};

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Display {
    pub hidden: bool,
    compact: bool,
    muted: bool,
    volume: u8,
    reduced: bool,
}
impl Default for Display {
    fn default() -> Self {
        Self {
            hidden: false,
            compact: false,
            muted: true,
            volume: 45,
            reduced: false,
        }
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Preferences {
    display: Display,
    theme: String,
    port: u16,
    history: bool,
    write: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            display: Display::default(),
            theme: "system".into(),
            port: 8787,
            history: false,
            write: false,
        }
    }
}
#[derive(Default, Serialize, Deserialize)]
struct Saved {
    game: Game,
    prefs: Preferences,
    channel: String,
    finished: String,
    restore: bool,
}
#[derive(Serialize, Default)]
struct Link {
    #[serde(skip)]
    retry: Option<(u64, String)>,
    status: String,
    login: String,
    warnings: Vec<String>,
    message: String,
    outgoing: String,
    write: bool,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Tool {
    Connect,
    Abort,
    Disconnect,
    Hide,
    Retry,
    Copy,
    Loss,
    Erase {
        id: Option<String>,
    },
    Preferences {
        prefs: Preferences,
    },
    Save {
        prefs: Preferences,
        settings: Box<Settings>,
    },
}
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Command {
    Game(Action),
    Tool(Tool),
}

#[path = "link.rs"]
mod link;
use link::Transport;
pub struct Studio {
    write_clipboard: fn(&mut arboard::Clipboard, String) -> Result<(), arboard::Error>,
    transport: Box<dyn Transport>,
    cursor: u64,
    preview_due: Option<u64>,
    saved: Saved,
    store: Store,
    clock: Instant,
    feed: Feed,
    listener: Option<Listener>,
    assets: &'static Dir<'static>,
    serial: u64,
    settings_serial: u64,
    library_dirty: bool,
    last_tick: u64,
    revision: u64,
    last_counts: (usize, usize),
    issue: String,
    link: Link,
    dirty: bool,
    pending_undo: bool,
    installing: bool,
}
fn db_error(_: rusqlite::Error) -> String {
    "Could not read or save the local database. Check disk space and access to the application data folder, then retry.".into()
}
impl Studio {
    pub fn new(path: &Path, assets: &'static Dir<'static>) -> Result<Self, String> {
        Self::with_transport(path, assets, Box::new(acro_twitch::Client::new()))
    }
    fn with_transport(
        path: &Path,
        assets: &'static Dir<'static>,
        transport: Box<dyn Transport>,
    ) -> Result<Self, String> {
        let store = Store::open(path).map_err(db_error)?;
        let mut saved = store
            .restore::<Saved>()
            .map_err(db_error)?
            .unwrap_or_default();
        // Prior releases stored all packs inline. New checkpoints keep a separate
        // row in the same transaction, leaving an empty vector as its reference.
        if saved.game.settings.packs.is_empty() {
            saved.game.settings.packs = store.restore_library().map_err(db_error)?;
        }
        saved.game.recover(0);
        let feed = Feed::new(String::new());
        let mut studio = Self {
            write_clipboard: arboard::Clipboard::set_text,
            transport,
            cursor: 0,
            preview_due: None,
            saved,
            store,
            clock: Instant::now(),
            feed,
            listener: None,
            assets,
            serial: 0,
            settings_serial: 1,
            library_dirty: true,
            last_tick: 0,
            revision: 0,
            last_counts: (0, 0),
            issue: String::new(),
            link: Link {
                status: "offline".into(),
                ..Default::default()
            },
            dirty: false,
            pending_undo: false,
            installing: false,
        };
        if studio.saved.restore
            && let Err(e) = studio.session(Request::Restore {
                write: studio.saved.prefs.write,
            })
        {
            // A failed credential worker must not prevent offline play.
            studio.link.message = e;
            studio.saved.restore = false;
        }
        studio.broadcast();
        studio.listen();
        Ok(studio)
    }
    fn listen(&mut self) {
        if self.listener.is_none() {
            match relay::serve(self.saved.prefs.port, self.assets, self.feed.clone()) {
                Ok(l) => {
                    self.listener = Some(l);
                    self.issue.clear()
                }
                Err(e) => self.issue = e,
            }
        }
    }
    fn now(&self) -> u64 {
        self.clock.elapsed().as_millis() as u64
    }
    fn channel(&self) -> String {
        if self.saved.game.mode == Mode::Live
            || (self.saved.game.phase == Phase::Lobby && self.link.status == "ready")
        {
            format!("twitch:{}", self.saved.channel)
        } else {
            "rehearsal".into()
        }
    }
    fn broadcast(&mut self) {
        let now = self.now();
        self.output(now);
        self.serial += 1;
        self.last_tick = now;
        self.last_counts = self.feed.status();
        let view = if self.saved.prefs.display.hidden {
            json!({"version":1})
        } else {
            self.saved.game.public(now)
        };
        self.feed.send(json!({"version":1,"revision":self.serial,"view":view,"display":self.saved.prefs.display}).to_string());
    }
    fn commit(&mut self, undo: bool) -> Result<(), String> {
        let channel = self.channel();
        self.pending_undo |= undo;
        let previous = self.saved.finished.clone();
        let mut finish = None;
        let mut remove = None;
        let state;
        if self.saved.game.phase == Phase::Recap {
            state = self.saved.game.host_snapshot(self.now(), false);
            if state["public"]["practice"] == false && state["matchId"] != self.saved.finished {
                self.saved.finished = state["matchId"].as_str().unwrap().into();
                finish = Some((channel.as_str(), &state, self.saved.prefs.history))
            }
        } else if self.pending_undo && !self.saved.finished.is_empty() {
            let id = self.saved.finished.clone();
            if self.saved.game.host_snapshot(self.now(), false)["matchId"] == id {
                remove = Some((channel.as_str(), id));
                self.saved.finished.clear();
            }
        }
        self.dirty = true;
        let packs = std::mem::take(&mut self.saved.game.settings.packs);
        let saved = self
            .store
            .save_with_library(
                &self.saved,
                self.library_dirty
                    .then(|| serde_json::to_string(&packs).unwrap()),
                finish,
                remove.as_ref().map(|(c, id)| (*c, id.as_str())),
            )
            .map_err(db_error);
        self.saved.game.settings.packs = packs;
        if let Err(e) = saved {
            self.saved.finished = previous;
            return Err(e);
        }
        self.library_dirty = false;
        self.dirty = false;
        self.pending_undo = false;
        self.revision = self.saved.game.revision;
        Ok(())
    }
    pub fn pulse(&mut self) {
        let now = self.now();
        let link_changed = self.drain(now);
        self.saved.game.tick(now);
        let changed = link_changed || self.saved.game.revision != self.revision;
        if changed
            && !self.dirty
            && let Err(e) = self.commit(false)
        {
            self.saved.game.pause_for_storage(now);
            self.issue = e;
            self.broadcast()
        }
        let active = !matches!(
            self.saved.game.phase,
            Phase::Lobby | Phase::Review | Phase::Preview
        ) && (self.saved.game.phase != Phase::Recap
            || self.saved.game.settings.auto_rematch
            || self.saved.game.settings.auto_play);
        if (changed && !self.dirty)
            || self.last_counts != self.feed.status()
            || now.saturating_sub(self.last_tick) >= if active { 250 } else { 2900 }
        {
            self.broadcast()
        }
        self.flush_preview(now);
    }
    pub fn read(&self, serial: u64) -> Option<Value> {
        if serial == self.serial {
            return None;
        }
        let mut v = self
            .saved
            .game
            .host_snapshot(self.now(), serial < self.settings_serial);
        if self.saved.game.phase == Phase::Lobby && self.link.status == "ready" {
            v["mode"] = json!("live");
        }
        let (count, visits) = self.feed.status();
        for (key, val) in [
            ("serial", json!(self.serial)),
            ("prefs", json!(self.saved.prefs)),
            ("viewers", json!(count)),
            ("visits", json!(visits)),
            ("issue", json!(self.issue)),
            ("platform", json!(std::env::consts::OS)),
            ("link", json!(self.link)),
        ] {
            v[key] = val
        }
        Some(v)
    }
    pub fn records(&self, period: &str) -> Result<Value, String> {
        self.store
            .records(&self.channel(), period)
            .map_err(db_error)
    }
    fn preferences(&mut self, mut prefs: Preferences) -> Result<(), String> {
        if !matches!(prefs.theme.as_str(), "system" | "light" | "dark")
            || prefs.display.volume > 100
        {
            return Err("Check the theme and volume.".into());
        }
        if prefs.port != self.saved.prefs.port || self.listener.is_none() {
            self.listener = Some(relay::serve(prefs.port, self.assets, self.feed.clone())?);
            self.issue.clear();
        }
        prefs.display.hidden = self.saved.prefs.display.hidden;
        self.saved.prefs = prefs;
        Ok(())
    }
    pub fn begin_update(&mut self) -> Result<(), &'static str> {
        if self.installing
            || self.dirty
            || self.saved.game.phase != Phase::Lobby
            || self.link.status == "connecting"
        {
            return Err("lobby");
        }
        self.installing = true;
        Ok(())
    }
    pub fn finish_update(&mut self) {
        self.installing = false;
    }
    pub fn act(&mut self, action: Command, phase_id: u64) -> Result<Value, String> {
        if self.installing && !matches!(action, Command::Tool(Tool::Hide)) {
            return Err("AcroChat is installing an update.".into());
        }
        self.pulse();
        let now = self.now();
        let mut undo = false;
        if self.dirty
            && !matches!(
                action,
                Command::Tool(Tool::Retry | Tool::Hide | Tool::Disconnect)
            )
        {
            return Err("Retry saving the show before continuing.".into());
        }
        let configuring = matches!(
            &action,
            Command::Game(Action::Configure { .. }) | Command::Tool(Tool::Save { .. })
        );
        match action {
            Command::Game(a) => {
                if phase_id != self.saved.game.phase_id {
                    return Err("The phase changed. Check the current controls.".into());
                }
                if (matches!(a, Action::Start { mode: Mode::Live })
                    || self.saved.game.mode == Mode::Live && matches!(a, Action::Rematch))
                    && self.link.status != "ready"
                {
                    return Err("Connect the broadcaster account before live play.".into());
                }
                if matches!(a, Action::Resume) && self.link.status == "ready" {
                    self.link.message.clear()
                }
                if matches!(a, Action::Clear) && self.saved.game.mode != Mode::Live {
                    self.saved.prefs.display.hidden = true
                }
                if self.saved.game.mode == Mode::Live
                    && matches!(a, Action::Reject { .. } | Action::Block { .. })
                {
                    self.silence()
                }
                undo = matches!(a, Action::Undo);
                self.saved.game.command(a, now)?;
            }
            Command::Tool(t) => match t {
                Tool::Connect => self.session(Request::Connect {
                    write: self.saved.prefs.write,
                })?,
                Tool::Disconnect => self.session(Request::Disconnect)?,
                Tool::Abort => self.session(Request::Cancel)?,
                Tool::Hide => self.saved.prefs.display.hidden = !self.saved.prefs.display.hidden,
                Tool::Retry => {
                    self.issue.clear();
                    self.listen()
                }
                Tool::Loss if self.saved.game.mode != Mode::Live => self.saved.game.chat_gap(),
                Tool::Loss => return Err("Use only during rehearsal.".into()),
                Tool::Copy => {
                    arboard::Clipboard::new()
                        .and_then(|mut c| {
                            (self.write_clipboard)(
                                &mut c,
                                format!("http://127.0.0.1:{}/overlay", self.saved.prefs.port),
                            )
                        })
                        .map_err(|_| "Clipboard busy. Copy the address from OBS setup.")?;
                }
                Tool::Erase { id } => self.store.erase(&self.channel(), id).map_err(db_error)?,
                Tool::Preferences { prefs } => self.preferences(prefs)?,
                Tool::Save { prefs, settings } => {
                    if self.saved.game.phase != Phase::Lobby {
                        return Err("Return to the lobby before changing game rules.".into());
                    }
                    let mut configured = self.saved.game.clone();
                    configured.command(Action::Configure { settings }, now)?;
                    self.preferences(prefs)?;
                    self.saved.game = configured;
                }
            },
        }
        self.broadcast();
        if configuring {
            self.settings_serial = self.serial;
            self.library_dirty = true;
        }
        if let Err(e) = self.commit(undo) {
            self.issue = e.clone();
            self.saved.game.pause_for_storage(now);
            self.broadcast();
            return Err(e);
        }
        Ok(self.read(0).unwrap())
    }
}
pub fn pack_json(
    mut settings: Settings,
    incoming: Option<&str>,
    index: Option<usize>,
) -> Result<Pack, String> {
    let pack = if let Some(data) = incoming {
        let p: Pack = serde_json::from_str(data).map_err(
            |_| "Choose an AcroChat JSON pack with name, enabled and three questions per pair.",
        )?;
        settings.packs.push(p.clone());
        p
    } else {
        settings
            .packs
            .get(index.unwrap_or(usize::MAX))
            .ok_or("Select a pack.")?
            .clone()
    };
    settings.validate()?;
    Ok(pack)
}

#[cfg(test)]
mod tests {
    use super::*;
    static ASSETS: Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/icons");
    fn apply(s: &mut Studio, v: Value) -> Result<Value, String> {
        s.act(serde_json::from_value(v).unwrap(), s.saved.game.phase_id)
    }
    #[test]
    fn installation_only_reserves_a_saved_idle_lobby() {
        let mut s = Studio::new(Path::new(":memory:"), &ASSETS).unwrap();
        s.begin_update().unwrap();
        assert!(s.begin_update().is_err());
        assert!(apply(&mut s, json!({"type":"start","mode":"demo"})).is_err());
        apply(&mut s, json!({"type":"hide"})).unwrap();
        s.finish_update();
        s.dirty = true;
        assert!(s.begin_update().is_err());
        s.dirty = false;
        s.link.status = "connecting".into();
        assert!(s.begin_update().is_err());
        s.link.status = "offline".into();
        apply(&mut s, json!({"type":"start","mode":"demo"})).unwrap();
        assert!(s.begin_update().is_err());
    }
    #[test]
    fn safety_and_recovery() {
        let temp = std::env::temp_dir().join(format!("acro-test-{}.sqlite", std::process::id()));
        let mut s = Studio::new(&temp, &ASSETS).unwrap();
        let view = s.read(0).unwrap();
        let mut prefs = view["prefs"].clone();
        prefs["port"] = json!(3000);
        assert!(apply(&mut s, json!({"type":"preferences","prefs":prefs})).is_err());
        assert!(apply(&mut s, json!({"type":"start","mode":"live"})).is_err());
        assert!(apply(&mut s, json!({"type":"start","mode":"demo"})).is_ok());
        assert!(s.act(Command::Game(Action::Pause), 0).is_err());
        assert!(s.read(s.serial).is_none());
        apply(&mut s, json!({"type":"hide"})).unwrap();
        assert!(s.saved.prefs.display.hidden);
        apply(&mut s, json!({"type":"advance"})).unwrap();
        apply(&mut s, json!({"type":"script"})).unwrap();
        let before = s.saved.game.public(0);
        let v = apply(&mut s, json!({"type":"loss"})).unwrap();
        assert_eq!(v["public"]["paused"], false);
        assert_eq!(v["public"]["deadlineMs"], before["deadlineMs"]);
        assert_eq!(v["public"]["entries"], before["entries"]);
        assert!(v["log"][0].as_str().unwrap().contains("Simulated"));
        drop(s);
        let mut s = Studio::new(&temp, &ASSETS).unwrap();
        assert_eq!(s.read(0).unwrap()["public"]["paused"], true);
        assert_eq!(s.read(0).unwrap()["public"]["phase"], "preview");
        apply(&mut s, json!({"type":"end"})).unwrap();
        apply(&mut s, json!({"type":"erase"})).unwrap();
        assert_eq!(s.records("session").unwrap(), json!([]));
        drop(s);
        std::fs::remove_file(temp).unwrap();
    }
    #[test]
    fn settings_reach_new_or_outdated_hosts_and_survive_a_legacy_upgrade() {
        let path = std::env::temp_dir().join(format!("acro-upgrade-{}.sqlite", std::process::id()));
        let mut legacy = Saved::default();
        legacy.game.settings.bank_version = 2;
        legacy.game.settings.packs.truncate(58);
        legacy.game.settings.packs[0].name = "Personal pack".into();
        Store::open(&path)
            .unwrap()
            .save(&legacy, None, None)
            .unwrap();
        let mut s = Studio::new(&path, &ASSETS).unwrap();
        let initial = s.read(0).unwrap();
        assert_eq!(initial["settings"]["packs"].as_array().unwrap().len(), 558);
        let serial = s.serial;
        s.broadcast();
        assert!(s.read(serial).unwrap()["settings"].is_null());
        let mut settings = initial["settings"].clone();
        settings["packs"][557]["enabled"] = json!(false);
        apply(&mut s, json!({"type":"configure", "settings":settings})).unwrap();
        let changed = s.serial;
        s.broadcast();
        assert_eq!(s.read(serial).unwrap()["settings"], settings);
        assert!(s.read(changed).unwrap()["settings"].is_null());
        apply(&mut s, json!({"type":"hide"})).unwrap();
        let state = s.store.restore::<Saved>().unwrap().unwrap();
        assert!(state.game.settings.packs.is_empty());
        drop(s);
        let restored = Studio::new(&path, &ASSETS).unwrap();
        assert_eq!(restored.read(0).unwrap()["settings"], settings);
        assert_eq!(restored.saved.game.settings.packs[0].name, "Personal pack");
        drop(restored);
        // A damaged library must not be replaced with defaults and saved over.
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("UPDATE checkpoint SET snapshot='broken' WHERE id=2")
            .unwrap();
        assert!(Studio::new(&path, &ASSETS).is_err());
        db.execute_batch("DELETE FROM checkpoint WHERE id=2")
            .unwrap();
        assert!(Studio::new(&path, &ASSETS).is_err());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn automatic_rematch_keeps_the_countdown_current() {
        let mut s = Studio::new(Path::new(":memory:"), &ASSETS).unwrap();
        s.saved.game.phase = Phase::Recap;
        s.saved.game.settings.auto_play = true;
        s.revision = s.saved.game.revision;
        s.clock = Instant::now() - std::time::Duration::from_millis(500);
        s.last_tick = 0;
        let before = s.serial;
        s.pulse();
        assert!(s.serial > before);
    }
    #[test]
    fn settings_and_score_checkpoint() {
        let mut s = Studio::new(Path::new(":memory:"), &ASSETS).unwrap();
        let cfg = s.read(0).unwrap();
        let mut prefs = cfg["prefs"].clone();
        prefs["theme"] = json!("invalid");
        assert!(apply(&mut s, json!({"type":"preferences","prefs":prefs})).is_err());
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        prefs["port"] = json!(port);
        prefs["theme"] = json!("dark");
        let command = json!({"type":"save","prefs":prefs,"settings":cfg["settings"]});
        assert_eq!(
            apply(&mut s, command.clone()).unwrap()["prefs"]["port"],
            port
        );
        apply(&mut s, json!({"type":"preferences","prefs":prefs})).unwrap();
        s.link.status = "ready".into();
        s.saved.channel = "x".into();
        assert_eq!(s.read(0).unwrap()["mode"], "live");
        assert_eq!(s.records("session").unwrap(), json!([]));
        apply(&mut s, json!({"type":"start","mode":"demo"})).unwrap();
        assert!(apply(&mut s, command).is_err());
        for step in [
            "advance",
            "script",
            "advance",
            "advance",
            "approveAll",
            "publish",
            "script",
            "advance",
            "advance",
            "end",
        ] {
            apply(&mut s, json!({"type":step})).unwrap();
        }
        assert_ne!(s.records("session").unwrap(), json!([]));
        apply(&mut s, json!({"type":"undo"})).unwrap();
        assert_eq!(s.records("session").unwrap(), json!([]));
        apply(&mut s, json!({"type":"clear"})).unwrap();
        assert!(s.saved.prefs.display.hidden);
        s.saved.game.mode = Mode::Live;
        assert!(apply(&mut s, json!({"type":"block","id":"unavailable"})).is_err());
        assert!(apply(&mut s, json!({"type":"loss"})).is_err())
    }
    #[test]
    fn recover_from_failed_transaction() {
        let path =
            std::env::temp_dir().join(format!("acro-recovery-{}.sqlite", std::process::id()));
        let mut s = Studio::new(&path, &ASSETS).unwrap();
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TRIGGER reject_save BEFORE INSERT ON checkpoint BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        s.saved.game.revision += 1;
        s.pulse();
        assert!(s.dirty);
        s.last_tick = s.now() + 100;
        s.pulse();
        assert!(apply(&mut s, json!({"type":"start","mode":"demo"})).is_err());
        assert!(apply(&mut s, json!({"type":"retry"})).is_err());
        db.execute_batch("DROP TRIGGER reject_save").unwrap();
        apply(&mut s, json!({"type":"retry"})).unwrap();
        assert!(!s.dirty);
        drop(s);
        drop(db);
        std::fs::remove_file(path).unwrap()
    }
    #[test]
    fn copy_address_without_touching_user_clipboard() {
        let mut s = Studio::new(Path::new(":memory:"), &ASSETS).unwrap();
        s.saved.prefs.port = 9898;
        s.write_clipboard = |_, url| {
            assert_eq!(url, "http://127.0.0.1:9898/overlay");
            Ok(())
        };
        apply(&mut s, json!({"type":"copy"})).unwrap();
        s.write_clipboard = |_, _| Err(arboard::Error::ClipboardOccupied);
        assert!(apply(&mut s, json!({"type":"copy"})).is_err());
    }
    #[test]
    fn rebind_and_retry_do_not_disrupt_the_listener() {
        assert!(Studio::new(&std::env::temp_dir(), &ASSETS).is_err());
        let mut s = Studio::new(Path::new(":memory:"), &ASSETS).unwrap();
        let occupied = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = occupied.local_addr().unwrap().port();
        s.listener = None;
        s.saved.prefs.port = port;
        s.listen();
        assert!(s.issue.contains("unavailable"));
        drop(occupied);
        apply(&mut s, json!({"type":"retry"})).unwrap();
        assert!(s.listener.is_some() && s.issue.is_empty());
        apply(&mut s, json!({"type":"retry"})).unwrap();
        assert!(s.listener.is_some() && s.issue.is_empty());
    }
    #[test]
    fn invalid_preferences_and_interrupted_erasure() {
        let path = std::env::temp_dir().join(format!("acro-storage-{}.sqlite", std::process::id()));
        let mut s = Studio::new(&path, &ASSETS).unwrap();
        let db = rusqlite::Connection::open(&path).unwrap();
        let mut settings = Settings::default();
        let prefs = Preferences {
            port: 3000,
            ..Default::default()
        };
        assert!(
            apply(
                &mut s,
                json!({"type":"save","settings":settings,"prefs":prefs})
            )
            .is_err()
        );
        settings.packs.clear();
        assert!(
            apply(
                &mut s,
                json!({"type":"save","settings":settings,"prefs":prefs})
            )
            .is_err()
        );
        assert!(
            pack_json(
                Settings::default(),
                Some(r#"{"name":"Bad","enabled":true,"pairs":[]}"#),
                None
            )
            .is_err()
        );
        s.saved.finished = "previous".into();
        s.commit(true).unwrap();
        assert_eq!(s.saved.finished, "previous");
        db.execute_batch("DROP TABLE ledger").unwrap();
        assert!(apply(&mut s, json!({"type":"erase"})).is_err());
        db.execute_batch("UPDATE checkpoint SET snapshot='broken'")
            .unwrap();
        drop(s);
        drop(db);
        assert!(Studio::new(&path, &ASSETS).is_err());
        std::fs::remove_file(path).unwrap()
    }
    #[test]
    fn pack_validation() {
        let cfg = Settings::default();
        assert!(pack_json(cfg.clone(), Some("{}"), None).is_err());
        assert!(pack_json(cfg.clone(), None, Some(0)).is_ok());
        assert!(pack_json(cfg.clone(), None, None).is_err());
        assert!(
            pack_json(
                cfg,
                Some(r#"{"name":"Custom","enabled":true,"pairs":[["Where?","When?","Why?"]]}"#),
                None
            )
            .is_ok()
        );
    }
}

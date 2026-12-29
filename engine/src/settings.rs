use super::*;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pack {
    pub name: String,
    pub enabled: bool,
    pub pairs: Vec<[String; 3]>,
}
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Preset {
    Show,
    Quick,
    OpenMic,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Difficulty {
    Easy,
    Normal,
    Hard,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub preset: Preset,
    pub target: u32,
    pub free_topic: bool,
    pub practice: bool,
    #[serde(default)]
    pub auto_play: bool,
    #[serde(default)]
    pub random_packs: bool,
    pub auto_rematch: bool,
    pub previous_winner: bool,
    pub min_letters: usize,
    pub max_letters: usize,
    pub difficulty: Difficulty,
    pub fixed: String,
    pub exclusions: Vec<String>,
    pub blocked: Vec<String>,
    pub poll: u64,
    pub reveal: u64,
    pub write: u64,
    pub finale: u64,
    pub vote: u64,
    pub results: u64,
    pub delay: u64,
    pub extension: u64,
    pub rematch: u64,
    pub preview: bool,
    pub speed: bool,
    pub prediction: bool,
    pub per_vote: bool,
    pub hands_free: bool,
    #[serde(default)]
    pub bank_version: u8,
    pub packs: Vec<Pack>,
}
impl Default for Settings {
    fn default() -> Self {
        let packs = include_str!("packs.txt")
            .replace("\r\n", "\n")
            .trim()
            .split("\n\n")
            .map(|section| {
                let mut lines = section.lines();
                Pack {
                    name: lines.next().unwrap().into(),
                    enabled: true,
                    pairs: lines
                        .map(|l| {
                            l.split('|')
                                .map(String::from)
                                .collect::<Vec<_>>()
                                .try_into()
                                .unwrap()
                        })
                        .collect(),
                }
            })
            .collect();
        Self {
            preset: Preset::Show,
            target: 0,
            free_topic: false,
            practice: false,
            auto_play: false,
            random_packs: false,
            auto_rematch: false,
            previous_winner: false,
            min_letters: 3,
            max_letters: 5,
            difficulty: Difficulty::Normal,
            fixed: String::new(),
            exclusions: vec!["ASS".into(), "FUK".into(), "KKK".into(), "WTF".into()],
            blocked: vec!["fuck".into(), "shit".into()],
            poll: 15,
            reveal: 3,
            write: 60,
            finale: 45,
            vote: 30,
            results: 12,
            delay: 5,
            extension: 15,
            rematch: 15,
            preview: false,
            speed: false,
            prediction: false,
            per_vote: false,
            hands_free: false,
            bank_version: 2,
            packs,
        }
    }
}

impl Settings {
    /// Old profiles stored the entire edited bank. Preserve their order, disabled
    /// packs, custom work, and removed originals. Never undo later removals.
    pub(crate) fn upgrade_bank(&mut self) {
        if self.bank_version >= 2 {
            return;
        }
        let titles: std::collections::HashSet<_> =
            self.packs.iter().map(|p| key(&p.name)).collect();
        let setups: std::collections::HashSet<_> = self
            .packs
            .iter()
            .flat_map(|p| &p.pairs)
            .map(|q| key(&q[0]))
            .collect();
        for p in Self::default().packs.into_iter().skip(8) {
            if titles.contains(&key(&p.name))
                || screened(&p.name, &self.blocked)
                || p.pairs.iter().any(|q| {
                    setups.contains(&key(&q[0])) || q.iter().any(|s| screened(s, &self.blocked))
                })
            {
                continue;
            }
            self.packs.push(p);
        }
        self.bank_version = 2;
    }

    pub fn validate(&self) -> Result<(), String> {
        if !(3..=7).contains(&self.min_letters)
            || !(self.min_letters..=7).contains(&self.max_letters)
            || self.target > 10000
        {
            return Err("Use 3–7 letters in ascending range and a target up to 10,000.".into());
        }
        if [
            self.poll,
            self.reveal,
            self.write,
            self.finale,
            self.vote,
            self.results,
            self.extension,
            self.rematch,
        ]
        .into_iter()
        .any(|n| !(1..=600).contains(&n))
            || self.delay > 60
        {
            return Err("Use 1–600 seconds per timer and 0–60 seconds of delay.".into());
        }
        if self.blocked.len() > 128
            || self
                .blocked
                .iter()
                .any(|s| s.len() > 64 || key(s).is_empty())
            || self.exclusions.len() > 128
            || self
                .exclusions
                .iter()
                .any(|s| !(2..=7).contains(&s.len()) || !s.bytes().all(|b| b.is_ascii_alphabetic()))
        {
            return Err("Use up to 128 words per list. Exclusions need 2–7 letters A–Z.".into());
        }
        if !self.fixed.is_empty()
            && (!(3..=7).contains(&self.fixed.len())
                || !self.fixed.bytes().all(|b| b.is_ascii_alphabetic())
                || self.excluded(&self.fixed.to_ascii_uppercase()))
        {
            return Err("Enter 3–7 allowed letters A–Z or clear the fixed prompt.".into());
        }
        if self.packs.len() > 128 || !self.packs.iter().any(|p| p.enabled) {
            return Err("Enable at least one pack and keep up to 128 packs.".into());
        }
        let mut titles = std::collections::HashSet::new();
        let mut prompts = std::collections::HashSet::new();
        let invalid = |s: &str, limit: usize| {
            s.trim().is_empty()
                || s.chars().count() > limit
                || unsafe_text(s)
                || screened(s, &self.blocked)
                || key(s).is_empty()
        };
        for p in &self.packs {
            if invalid(&p.name, 32)
                || !titles.insert(key(&p.name))
                || !(1..=64).contains(&p.pairs.len())
            {
                return Err(
                    "Use unique, safe pack names up to 32 characters and 1–64 triples each.".into(),
                );
            }
            for (n, triple) in p.pairs.iter().enumerate() {
                if triple.iter().any(|q| invalid(q, 90)) || !prompts.insert(key(&triple[0])) {
                    return Err(format!(
                        "Check {} item {} for blocked words, links, blank or long questions (90 max), or a repeated setup.",
                        p.name,
                        n + 1
                    ));
                }
            }
        }
        Ok(())
    }
    pub(crate) fn excluded(&self, letters: &str) -> bool {
        self.exclusions
            .iter()
            .any(|s| letters.contains(&s.to_ascii_uppercase()))
    }
}

#[test]
fn old_profile_adds_only_safe_new_packs_once() {
    let mut old = Settings::default();
    old.packs.truncate(8);
    old.packs[1].enabled = false;
    old.write = 78;
    let mut data = serde_json::to_value(&old).unwrap();
    for name in ["bankVersion", "autoPlay", "randomPacks"] {
        data.as_object_mut().unwrap().remove(name);
    }
    let mut cfg: Settings = serde_json::from_value(data).unwrap();
    assert!(!cfg.auto_play && !cfg.random_packs);
    cfg.upgrade_bank();
    assert_eq!(cfg.packs.len(), 58);
    assert!(!cfg.packs[1].enabled);
    assert_eq!(cfg.write, 78);
    cfg.packs.pop();
    cfg.upgrade_bank();
    assert_eq!(cfg.packs.len(), 57);
    old.bank_version = 0;
    old.packs[1].name = "Moon colony".into();
    old.packs[2].pairs[0][0] = "Why did the tour bus stop?".into();
    old.blocked.push("pirate".into());
    old.upgrade_bank();
    assert_eq!(old.packs[1].name, "Moon colony");
    assert!(
        !old.packs
            .iter()
            .any(|p| p.name == "Pirate radio" || p.name == "Dinosaur park")
    );
    old.validate().unwrap();
}

#[test]
fn pack_integrity() {
    let mut s = Settings::default();
    assert_eq!(s.packs.len(), 58);
    assert!(s.packs.iter().skip(8).all(|p| p.pairs.len() == 4));
    assert_eq!(s.packs.iter().map(|p| p.pairs.len()).sum::<usize>(), 264);
    s.validate().unwrap();
    s.packs[0].pairs[0][0] = "site.invalid".into();
    assert!(s.validate().is_err());
    s.packs[0].name = String::new();
    assert!(s.validate().is_err());
    s.packs.clear();
    assert!(s.validate().is_err());
    s.fixed = "ass".into();
    assert!(s.validate().is_err());
    s.exclusions.push("!".into());
    assert!(s.validate().is_err());
    s.delay = 61;
    assert!(s.validate().is_err());
    s.max_letters = 2;
    assert!(s.validate().is_err());
}

use super::*;

fn automatic() -> Game {
    let mut g = Game::default();
    g.settings.auto_play = true;
    g.settings.random_packs = true;
    g.settings.preset = Preset::Quick;
    g.settings.preview = true;
    g.settings.fixed = "CAR".into();
    g.start(Mode::Offline, 42, 0);
    assert_eq!(g.phase, Reveal);
    timer(&mut g);
    g
}
#[test]
fn automatic_show_runs_on_deadlines_only() {
    let mut g = automatic();
    let mut now = 0;
    for _ in 0..40 {
        match g.phase {
            Writing | Voting if !g.clock.last_call => g.script(now),
            Recap => break,
            _ => {}
        }
        now = g.clock.end.unwrap();
        g.tick(now);
    }
    assert_eq!(g.phase, Recap);
    assert_eq!(g.ledger.champions.len(), 1);
    let old = g.round.category.clone();
    g.tick(g.clock.end.unwrap());
    assert_eq!(g.phase, Reveal);
    assert_ne!(g.round.category, old);
    act(&mut g, Action::End);
    assert!(g.clock.end.is_none());
    g.start(Mode::Demo, 2, 0);
    timer(&mut g);
    act(&mut g, Action::Script);
    timer(&mut g);
    assert_eq!(g.phase, Review);
    assert_eq!(g.approved(), 0);
}
#[test]
fn automatic_quiet_showcase_and_safe_finale() {
    let mut g = automatic();
    g.settings.blocked.push("router".into());
    say(&mut g, "A", "!a Cat Ate Router");
    timer(&mut g);
    assert!(g.round.extended);
    timer(&mut g);
    assert_eq!(g.round.number, 2);
    timer(&mut g);
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.phase, Recap);
    assert!(g.ledger.scores.is_empty());
    assert!(!g.public(0).to_string().contains("Cat Ate Router"));
    timer(&mut g);
    assert_eq!(g.phase, Reveal);
    let mut g = automatic();
    say(&mut g, "A", "!a Cat Ate Router");
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.phase, Results);
    assert_eq!(g.round.results.len(), 1);
    assert!(g.ledger.scores.is_empty());
    let mut g = automatic();
    for _ in 0..2 {
        act(&mut g, Action::Script);
        timer(&mut g);
        act(&mut g, Action::Script);
        timer(&mut g);
        timer(&mut g);
        timer(&mut g);
    }
    assert!(g.finale());
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.phase, Recap);
    assert!(g.round.notice.contains("standings"));
    act(&mut g, Action::StopRematch);
    assert!(g.clock.end.is_none());
}
#[test]
fn automatic_runs_through_quiet_packs_until_stopped() {
    for preset in [Preset::Quick, Preset::Show, Preset::OpenMic] {
        let mut g = automatic();
        g.settings.preset = preset;
        g.settings.packs.truncate(2);
        g.settings.random_packs = preset != Preset::Show;
        g.start(Mode::Live, 7, 0);
        let mut matches = 0usize;
        for _ in 0..6000 {
            let due = g.clock.end.expect("every unattended phase has a deadline");
            let before = g.phase_id;
            // Alternating gaps during a live game never stop the clock or inject
            // rehearsal diagnostics into the host's private activity.
            if matches.is_multiple_of(2) {
                g.chat_gap();
                assert_eq!(g.clock.end, Some(due));
                assert!(g.log.iter().all(|line| !line.contains("Simulated")));
            }
            g.tick(due);
            assert!(g.phase_id > before && g.mode == Mode::Live);
            assert!(!g.paused() && g.ledger.scores.is_empty());
            if g.phase == Recap {
                assert!(g.ledger.champions.is_empty());
                matches += 1;
            }
        }
        assert!(matches > 130);
        if g.phase == Recap {
            act(&mut g, Action::StopRematch);
        } else {
            act(&mut g, Action::End);
        }
        g.tick(u64::MAX);
        assert_eq!(g.phase, Recap);
        assert!(g.clock.end.is_none());
    }
}
#[test]
fn automatic_reopens_after_host_edits_and_keeps_a_manual_hold() {
    let mut g = automatic();
    act(&mut g, Action::Cancel);
    assert_eq!(g.phase, Reveal);
    act(&mut g, Action::Reroll);
    assert_eq!(g.phase, Reveal);
    timer(&mut g);
    act(&mut g, Action::Script);
    act(&mut g, Action::Clear);
    assert!(g.round.entries.is_empty() && g.clock.end.is_some() && !g.paused());
    act(&mut g, Action::Pause);
    act(&mut g, Action::Clear);
    act(&mut g, Action::Cancel);
    assert!(g.paused());
    act(&mut g, Action::Resume);
    timer(&mut g);
    assert_eq!(g.phase, Writing);
}
#[test]
fn automatic_void_respects_pauses() {
    for pause in [false, true] {
        let mut g = automatic();
        act(&mut g, Action::Script);
        timer(&mut g);
        if pause {
            act(&mut g, Action::Pause);
        }
        for _ in 0..2 {
            let id = g.round.ballot[0].line.message.clone();
            g.delete(&id, 0);
        }
        if pause {
            assert!(g.paused() && g.phase == Review);
            act(&mut g, Action::Resume);
        }
        assert_eq!(g.phase, Writing);
        assert!(g.round.extended);
    }
}
#[test]
fn timer_updates_do_not_repeat_the_question_bank() {
    let g = Game::default();
    let mut initial = g.host(0);
    let tick = g.host_snapshot(0, false);
    assert_eq!(initial["settings"]["packs"].as_array().unwrap().len(), 558);
    assert!(tick.to_string().len() * 100 < initial.to_string().len());
    initial["settings"] = serde_json::Value::Null;
    assert_eq!(tick, initial);
}

#[test]
fn random_visits_the_entire_expanded_library_before_repeating() {
    let mut g = Game::default();
    g.settings.random_packs = true;
    let mut seen = HashSet::new();
    for _ in 0..558 {
        g.start(Mode::Offline, 327, 0);
        assert!(seen.insert(g.round.category.clone()));
    }
    let last = g.round.category.clone();
    g.start(Mode::Offline, 327, 0);
    assert_ne!(g.round.category, last);
    assert_eq!(g.offline.used.len(), 559);
}

#[test]
fn random_rotation_survives_restarts_lobby_and_reordering() {
    let mut g = Game::default();
    g.settings.packs.truncate(6);
    g.settings.packs[0].enabled = false;
    g.start(Mode::Offline, 13, 0);
    assert_eq!(g.phase, Poll);
    let offered = g.settings.packs[g.round.options[1]].name.clone();
    act(&mut g, Action::Choose { number: 1 });
    let mut unique = HashSet::from([g.round.category.clone()]);
    act(&mut g, Action::End);
    act(&mut g, Action::Lobby);
    g.settings.random_packs = true;
    g.settings.packs.reverse();
    let saved = serde_json::to_string(&g).unwrap();
    let mut g: Game = serde_json::from_str(&saved).unwrap();
    g.recover(0);
    for _ in 0..4 {
        g.start(Mode::Offline, 13, 0);
        assert!(unique.insert(g.round.category.clone()));
    }
    assert!(unique.contains(&offered));
    assert!(!unique.contains(&g.settings.packs[5].name));
    assert!(g.live.played_packs.is_empty());
    let previous = g.round.category.clone();
    g.start(Mode::Offline, 13, 0);
    assert_ne!(previous, g.round.category);
    assert_eq!(g.offline.played_packs.len(), 1);
    assert_eq!(g.offline.used.len(), 6);
    g.settings.packs[5].enabled = true;
    for _ in 0..5 {
        g.start(Mode::Offline, 55, 0);
    }
    assert!(
        g.offline
            .played_packs
            .contains(&key(&g.settings.packs[5].name))
    );
    g.start(Mode::Live, 55, 0);
    assert_eq!(g.live.played_packs.len(), 1);
}
#[test]
fn random_packs_obey_enabled_pool_and_reset_only_when_exhausted() {
    let mut g = Game::default();
    g.settings.random_packs = true;
    g.settings.packs.truncate(3);
    g.settings.packs[0].enabled = false;
    for p in &mut g.settings.packs {
        p.pairs.truncate(2)
    }
    let mut seen = HashSet::new();
    let mut previous = String::new();
    for i in 0..5 {
        g.start(Mode::Offline, 8, 0);
        assert_eq!(g.phase, Reveal);
        assert_ne!(g.round.category, g.settings.packs[0].name);
        assert_ne!(g.round.category, previous);
        previous = g.round.category.clone();
        assert_eq!(seen.insert(g.round.question.clone()), i < 4);
        assert!(!g.auto_publish());
    }
}
fn act(g: &mut Game, a: Action) {
    g.command(a, 0).unwrap();
}
fn timer(g: &mut Game) {
    act(g, Action::Advance);
    if g.clock.last_call {
        act(g, Action::Advance)
    }
}
#[test]
fn demo() {
    let mut g = Game::default();
    assert_eq!(g.host(0)["public"]["phase"], "lobby");
    act(&mut g, Action::Start { mode: Mode::Demo });
    for (letters, winner) in [
        ("CAR", "Cat Ate Router"),
        ("RTC", "Restart The Cat"),
        ("ECNF", "Error. Cat Not Found."),
    ] {
        assert_eq!(g.public(0)["letters"], letters);
        timer(&mut g);
        assert_eq!(g.phase, Writing);
        act(&mut g, Action::Script);
        assert!(!g.public(0).to_string().contains(winner));
        timer(&mut g);
        act(&mut g, Action::ApproveAll);
        act(&mut g, Action::Publish);
        let p = g.public(0);
        assert!(!p.to_string().contains("Mira"));
        if letters == "CAR" {
            assert_eq!(p["ballot"][1]["text"], winner)
        }
        act(&mut g, Action::Script);
        timer(&mut g);
        assert_eq!(g.public(0)["results"][0]["text"], winner);
        timer(&mut g);
    }
    assert_eq!(g.phase, Recap);
    assert_eq!(g.public(0)["recap"][0][1]["text"], "Restart The Cat");
    assert_eq!(g.public(0)["champions"].as_array().unwrap().len(), 1);
}
fn draft() -> Game {
    let mut g = Game::default();
    g.start(Mode::Demo, 1, 0);
    timer(&mut g);
    g
}
fn say(g: &mut Game, name: &str, text: &str) {
    act(
        g,
        Action::Chat {
            name: name.into(),
            text: text.into(),
        },
    )
}
fn ballot(g: &mut Game) {
    assert_eq!(g.phase, Writing);
    act(g, Action::Script);
    timer(g);
    act(g, Action::ApproveAll);
    act(g, Action::Publish);
}
fn score(g: &mut Game) {
    timer(g);
    ballot(g);
    act(g, Action::Script);
    timer(g);
    timer(g)
}
fn finale() -> Game {
    let mut g = Game::default();
    g.start(Mode::Demo, 1, 0);
    score(&mut g);
    score(&mut g);
    assert!(g.finale());
    g
}
fn option(g: &Game, id: &str) -> usize {
    g.round
        .ballot
        .iter()
        .find(|s| s.line.id == id)
        .unwrap()
        .number
}
#[test]
fn parser_commands_and_revision() {
    let mut g = draft();
    for s in [
        "!aabc whatever",
        " !acro Cat Ate Router",
        "Cat Ate Router",
        "1",
        "!votes",
        "!hello",
    ] {
        say(&mut g, "Writer", s)
    }
    assert_eq!(g.round.entries.len(), 0);
    say(&mut g, "Writer", "!a Cat Ate Router");
    let id = g.host(0)["entries"][0]["id"].as_str().unwrap().to_owned();
    act(&mut g, Action::Approve { id: id.clone() });
    say(&mut g, "Writer", "!a CaT Wrong Router");
    say(&mut g, "Writer", "!A Cat Ate Router");
    assert_eq!(g.host(0)["entries"][0]["status"], "approved");
    say(&mut g, "Clone", "!ACRO   caT ate  Router.");
    assert_eq!(g.round.entries.len(), 1);
    say(&mut g, "Writer", "!a Corgi Ate Radio");
    assert!(g.command(Action::Approve { id: id.clone() }, 0).is_err());
    assert!(g.command(Action::Reject { id: id.clone() }, 0).is_err());
    assert!(g.command(Action::Block { id }, 0).is_err());
    assert_eq!(g.host(0)["entries"][0]["status"], "pending");
    say(&mut g, "Clone", "!ACRO   caT ate  Router.");
    say(&mut g, "Writer", "!withdraw");
    assert_eq!(g.round.entries.len(), 1);
    say(&mut g, "Writer", "!acrohelp");
    assert!(g.log[0].contains("Twitch"));
    for text in ["!score", "!top", "!letters"] {
        say(&mut g, "Writer", text)
    }
    assert!(g.log[0].contains("CAR"));
    act(&mut g, Action::Pause);
    say(&mut g, "Clone", "!withdraw");
    assert_eq!(g.round.entries.len(), 1);
    act(&mut g, Action::Resume);
    act(&mut g, Action::Clear);
    assert!(g.paused());
    assert!(g.round.entries.is_empty());
}
#[test]
fn review_draw_and_safety() {
    let mut g = draft();
    g.settings.blocked.push("router".into());
    act(&mut g, Action::Script);
    act(&mut g, Action::ApproveAll);
    assert_eq!(g.approved(), 2);
    let id = g.round.entries["offline-mira"].line.message.clone();
    assert!(g.round.entries["offline-mira"].status == Flagged);
    act(&mut g, Action::Approve { id: id.clone() });
    act(&mut g, Action::Reject { id: id.clone() });
    assert_eq!(g.host(0)["entries"][2]["status"], "rejected");
    assert!(g.command(Action::Approve { id: id.clone() }, 0).is_err());
    act(&mut g, Action::Block { id: id.clone() });
    say(&mut g, "Mira", "!a Cat Around Road");
    assert!(!g.round.entries.contains_key("offline-mira"));
    say(&mut g, "router", "!a Cat Around Road");
    assert_eq!(g.round.entries["offline-router"].line.name, "Guest");
    timer(&mut g);
    act(&mut g, Action::Publish);
    assert!(!g.public(0).to_string().contains("Cat Around Road"));
    assert!(!g.public(0).to_string().contains("Cat Ate Router"));
    say(&mut g, "Z", "!letters");
    assert!(g.log[0].contains("next"));
}
#[test]
fn vote_replacement_and_moderation() {
    let mut g = draft();
    ballot(&mut g);
    say(&mut g, "Mira", "!vote 2");
    assert!(g.round.votes.is_empty());
    say(&mut g, "Sam", "!v 1");
    say(&mut g, "Sam", "!vote 2");
    say(&mut g, "Sam", "!vote 9");
    assert_eq!(g.round.votes["offline-sam"].number, 2);
    assert_eq!(g.public(0)["votes"], 1);
    let id = g.round.votes["offline-sam"].message.clone();
    g.delete(&id, 0);
    assert!(g.round.votes.is_empty());
    say(&mut g, "Sam", "!vote 2");
    let message = g.round.ballot[1].line.message.clone();
    g.delete(&message, 0);
    assert!(g.round.votes.is_empty());
    assert_eq!(g.public(0)["ballot"][1]["number"], 3);
    say(&mut g, "Sam", "!vote 2");
    assert!(g.round.votes.is_empty());
    say(&mut g, "Sam", "!vote 1");
    act(&mut g, Action::Pause);
    assert!(g.command(Action::Reject { id: "stale".into() }, 0).is_err());
    let id = g.host(0)["entries"][0]["id"].as_str().unwrap().to_owned();
    act(&mut g, Action::Reject { id });
    assert_eq!(g.phase, Review);
    assert!(g.paused());
    assert!(g.round.votes.is_empty());
    assert!(g.command(Action::Publish, 0).is_err());
    act(&mut g, Action::Extend);
    assert!(g.paused());
    act(&mut g, Action::Resume);
    timer(&mut g);
    assert!(g.command(Action::Extend, 0).is_err());
    act(&mut g, Action::Showcase);
    assert_eq!(g.round.results.len(), 1);
    assert!(g.ledger.scores.is_empty());
}
#[test]
fn percentages_bonuses_and_ties() {
    let mut g = draft();
    ballot(&mut g);
    for (i, n) in [1, 1, 1, 1, 2, 2, 2, 3].into_iter().enumerate() {
        say(&mut g, &format!("v{i}"), &format!("!v {n}"))
    }
    timer(&mut g);
    let points: Vec<_> = g.round.results.iter().map(|r| r.points).collect();
    assert_eq!(points, vec![5, 3, 1]);
    assert_eq!(g.round.results[0].top, 2);
    timer(&mut g);
    timer(&mut g);
    ballot(&mut g);
    say(&mut g, "Fan", "!vote 1");
    say(&mut g, "Fan2", "!vote 3");
    timer(&mut g);
    assert_eq!(g.round.results[0].points, 6);
    assert_eq!(g.round.results[1].points, 6);
    assert_eq!(g.round.results[1].follow, 1);
    assert_eq!(g.ledger.stories.len(), 1);
    let mut g = draft();
    g.mode = Mode::Offline;
    g.settings.speed = true;
    g.settings.prediction = true;
    g.settings.per_vote = true;
    ballot(&mut g);
    let vote = format!("!v {}", option(&g, "offline-mira"));
    say(&mut g, "Theo", &vote);
    say(&mut g, "Fan", &vote);
    timer(&mut g);
    assert_eq!(g.round.results[0].points, 5);
    assert_eq!(g.ledger.scores["offline-theo"].points, 1);
    assert_eq!(g.host(0)["scores"][0]["points"], 5);
    say(&mut g, "Theo", "!score");
    assert!(g.log[0].contains("1 points"));
    say(&mut g, "Theo", "!top");
    assert!(g.log[0].contains("Mira 5"));
    act(&mut g, Action::Undo);
    assert!(g.ledger.scores.is_empty() && g.paused());
    assert_eq!(g.phase, Preview);
}
#[test]
fn tie_break_and_no_winner() {
    let mut g = finale();
    for i in 0..2 {
        timer(&mut g);
        say(&mut g, "Quinn", "!acro Error Cat Not Found");
        assert!(g.round.entries.is_empty());
        ballot(&mut g);
        say(&mut g, "Mira", "!vote 1");
        assert!(g.round.votes.is_empty());
        say(&mut g, "C", "!vote 1");
        say(&mut g, "D", "!vote 2");
        timer(&mut g);
        timer(&mut g);
        if i == 0 {
            assert!(g.round.tiebreak);
            assert_eq!(g.public(0)["title"], "Tiebreak");
            assert_ne!(g.round.letters, "ECNF");
        }
    }
    assert_eq!(g.phase, Recap);
    assert_eq!(g.ledger.champions.len(), 2);
    assert_eq!(g.ledger.scores["offline-theo"].points, 9);
    let mut g = finale();
    timer(&mut g);
    ballot(&mut g);
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.phase, Recap);
    assert!(g.round.notice.contains("no deciding vote"));
    let mut g = finale();
    timer(&mut g);
    timer(&mut g);
    act(&mut g, Action::Extend);
    timer(&mut g);
    assert_eq!(g.phase, Recap);
    assert_eq!(g.ledger.champions, ["offline-theo"]);
    let mut g = finale();
    timer(&mut g);
    timer(&mut g);
    act(&mut g, Action::Showcase);
    assert!(g.round.notice.contains("missing"));
    let mut g = finale();
    act(&mut g, Action::Skip);
    assert_eq!(g.phase, Recap);
}
#[test]
fn quiet_channel_and_no_votes() {
    let mut g = draft();
    timer(&mut g);
    act(&mut g, Action::Extend);
    timer(&mut g);
    assert_eq!(g.phase, Review);
    act(&mut g, Action::Skip);
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.phase, Lobby);
    let mut g = draft();
    ballot(&mut g);
    timer(&mut g);
    assert!(g.ledger.scores.is_empty());
    timer(&mut g);
    assert_eq!(g.round.question, "What made the news today?");
    act(&mut g, Action::Skip);
    assert!(g.ledger.champions.is_empty());
    assert!(g.round.notice.contains("No champion"));
    act(&mut g, Action::Rematch);
    act(&mut g, Action::End);
    act(&mut g, Action::Lobby);
    assert_eq!(g.phase, Lobby);
}
#[test]
fn chat_outage_never_changes_the_clock_or_awards_an_incomplete_vote() {
    let mut g = automatic();
    let deadline = g.clock.end;
    g.chat_gap();
    assert_eq!(g.clock.end, deadline);
    assert!(!g.paused());
    act(&mut g, Action::Script);
    timer(&mut g);
    assert_eq!(g.phase, Voting);
    act(&mut g, Action::Script);
    let votes = g.round.votes.len();
    assert!(votes > 0);
    let deadline = g.clock.end;
    g.chat_gap();
    g.chat_gap();
    assert_eq!(g.clock.end, deadline);
    assert_eq!(g.round.votes.len(), votes);
    timer(&mut g);
    assert_eq!(g.phase, Results);
    assert!(g.round.notice.contains("interrupted"));
    assert!(g.ledger.scores.is_empty() && g.undo.is_none());
    assert_eq!(
        g.round.results.iter().map(|r| r.votes).sum::<usize>(),
        votes
    );
    timer(&mut g);
    timer(&mut g);
    act(&mut g, Action::Script);
    timer(&mut g);
    act(&mut g, Action::Pause);
    g.chat_gap();
    assert!(g.paused());
    act(&mut g, Action::Resume);
    act(&mut g, Action::Script);
    timer(&mut g);
    assert!(!g.ledger.scores.is_empty());
}
#[test]
fn storage_pause_delay_and_recovery() {
    let mut g = draft();
    assert_eq!(g.remaining(0), 60000);
    g.pause_for_storage(1234);
    assert_eq!(g.remaining(9000), 58766);
    g.command(Action::Extend, 9000).unwrap();
    g.command(Action::Resume, 10000).unwrap();
    assert_eq!(g.remaining(10000), 73766);
    assert_eq!(g.host(10000)["log"][0], "Show resumed.");
    assert!(g.command(Action::Close, 83766).is_err());
    assert!(g.clock.last_call);
    assert_eq!(g.remaining(83766), 5000);
    g.command(Action::Extend, 83770).unwrap();
    g.tick(103766);
    assert_eq!(g.phase, Review);
    let mut g = draft();
    g.tick(66000);
    assert_eq!(g.phase, Review);
    let mut g = draft();
    ballot(&mut g);
    act(&mut g, Action::Script);
    timer(&mut g);
    let mut recovered: Game = serde_json::from_value(serde_json::to_value(&g).unwrap()).unwrap();
    recovered.recover(0);
    assert_eq!(recovered.phase, Results);
    assert!(recovered.paused());
    assert_eq!(recovered.ledger.scores["offline-mira"].points, 8);
    timer(&mut g);
    timer(&mut g);
    say(&mut g, "SecretWriter9107", "!a Rare Trial Cat");
    let data = serde_json::to_string(&g).unwrap();
    assert!(!data.contains("Rare Trial") && !data.contains("SecretWriter9107"));
    let mut recovered: Game = serde_json::from_str(&data).unwrap();
    recovered.recover(0);
    assert_eq!(recovered.phase, Preview);
    assert_eq!(recovered.ledger.scores["offline-mira"].points, 8);
    let mut g = Game::default();
    g.recover(0);
    g.start(Mode::Offline, 1, 0);
    g.recover(0);
    assert_eq!(g.phase, Poll);
}
#[test]
fn raid_single_commit() {
    let mut g = draft();
    for i in 0..500 {
        let a = (b'a' + (i / 26) as u8) as char;
        let b = (b'a' + (i % 26) as u8) as char;
        say(
            &mut g,
            &format!("Writer{i}"),
            &format!("!a Cat Ate R{a}{b}"),
        );
    }
    assert_eq!(g.host(0)["qualifying"], 500);
    let id = g.ordered()[0].line.id.clone();
    g.ledger.scores.insert(
        id.clone(),
        Score {
            appearances: 1,
            ..Default::default()
        },
    );
    act(&mut g, Action::ApproveAll);
    timer(&mut g);
    act(&mut g, Action::Publish);
    assert_eq!(g.round.ballot.len(), 8);
    assert!(g.round.ballot.iter().all(|s| s.line.id != id));
    for i in 0..2000 {
        say(&mut g, &format!("Voter{i}"), "!v 1");
        say(
            &mut g,
            &format!("Voter{i}"),
            &format!("!vote {}", i % 8 + 1),
        );
    }
    assert_eq!(g.public(0)["votes"], 2000);
    let snapshot = g.public(0).to_string();
    for s in [
        "Writer",
        "Voter",
        "log",
        "settings",
        "credentials",
        "scores",
        "offline-",
    ] {
        assert!(!snapshot.contains(s))
    }
    g.tick(35000);
    assert_eq!(g.phase, Results);
    for _ in 0..5 {
        g.tick(35000);
    }
    assert_eq!(
        g.ledger.scores.values().map(|s| s.votes).sum::<usize>(),
        2000
    );
    assert_eq!(g.round.results.len(), 8);
}
#[test]
fn poll_selection_and_host_controls() {
    let mut g = Game::default();
    let settings = Settings {
        preview: true,
        previous_winner: true,
        difficulty: Difficulty::Easy,
        ..Settings::default()
    };
    let cfg = serde_json::from_value(json!({"type":"configure","settings":settings})).unwrap();
    act(&mut g, cfg);
    g.start(Mode::Offline, 3, 0);
    assert_eq!(g.phase, Poll);
    let choices = g.public(0)["choices"].clone();
    assert_eq!(choices.as_array().unwrap().len(), 2);
    act(&mut g, Action::Script);
    say(&mut g, "Sam", "!pick 2");
    say(&mut g, "Sam", "!pick 9");
    timer(&mut g);
    assert_eq!(g.phase, Preview);
    assert_eq!(g.public(0)["category"], choices[1]);
    assert_eq!(g.public(0)["letters"], "");
    let first = g.round.letters.clone();
    act(&mut g, Action::Reroll);
    assert_ne!(g.round.letters, first);
    act(&mut g, Action::Open);
    act(&mut g, Action::Pause);
    act(&mut g, Action::Reroll);
    assert!(g.paused());
    act(&mut g, Action::Resume);
    act(&mut g, Action::Open);
    act(&mut g, Action::Pause);
    act(&mut g, Action::Cancel);
    assert_eq!(g.phase, Preview);
    act(&mut g, Action::Resume);
    act(&mut g, Action::Open);
    score(&mut g);
    act(&mut g, Action::Open);
    score(&mut g);
    assert_eq!(g.phase, Poll);
    assert!(!g.public(0)["chooser"].as_str().unwrap().is_empty());
    say(&mut g, "Stranger", "!pick 1");
    assert!(g.round.votes.is_empty());
    timer(&mut g); // no-vote draw
    act(&mut g, Action::Skip);
    act(&mut g, Action::Skip);
    assert_eq!(g.phase, Poll);
    act(&mut g, Action::Choose { number: 1 });
    assert_eq!(g.phase, Preview);
    let mut g = Game::default();
    g.start(Mode::Offline, 1, 0);
    act(&mut g, Action::Skip);
    assert_eq!(g.round.number, 3);
}
#[test]
fn full_show_and_exchange_deletion() {
    let mut g = Game::default();
    g.settings.difficulty = Difficulty::Hard;
    g.start(Mode::Offline, 41, 0);
    for n in 1..=6 {
        if n % 2 == 1 {
            timer(&mut g)
        }
        assert_eq!(g.round.letters.len(), 3 + (n - 1) / 2);
        score(&mut g)
    }
    assert!(g.finale());
    assert_eq!(g.phase, Poll);
    assert_eq!(g.ledger.stories.len(), 3);
    assert!(g.public(0)["choices"][0].as_str().unwrap().contains(" / "));
    act(&mut g, Action::Pause);
    let old = g.ledger.stories[0].lines[0].message.clone();
    g.delete(&old, 0);
    assert_eq!(g.ledger.stories.len(), 2);
    assert!(g.paused());
    act(&mut g, Action::Resume);
    timer(&mut g);
    score(&mut g);
    assert_eq!(g.phase, Recap);
    let id = g.round.finalists[0].clone();
    let points = g.ledger.scores[&id].points;
    g.clear_user(&id, 0);
    assert_eq!(g.ledger.scores[&id].name, "Guest");
    assert_eq!(g.ledger.scores[&id].points, points);
    assert!(!g.public(0).to_string().contains(&id));
    g.clear(0);
    assert!(g.ledger.stories.is_empty());
    assert!(g.paused());
    assert!(g.round.results.is_empty());
}
#[test]
fn open_mic_and_standalone() {
    let mut g = Game::default();
    g.settings.preset = Preset::OpenMic;
    g.settings.target = 1;
    g.settings.free_topic = true;
    g.settings.auto_rematch = true;
    g.settings.fixed = "ECNF".into();
    g.start(Mode::Offline, 5, 0);
    assert_eq!(g.public(0)["title"], "Open Mic");
    score(&mut g);
    assert!(g.finale());
    assert_eq!(g.round.previous.len(), 1);
    act(&mut g, Action::Skip);
    assert!(g.clock.end.is_some());
    act(&mut g, Action::StopRematch);
    g.tick(90000);
    assert_eq!(g.phase, Recap);
    act(&mut g, Action::Rematch);
    assert_eq!(g.round.number, 1);
    act(&mut g, Action::End);
    g.tick(15000);
    assert_eq!(g.phase, Reveal);
    let mut g = Game::default();
    g.settings.preset = Preset::OpenMic;
    g.settings.free_topic = true;
    g.start(Mode::Offline, 5, 0);
    for _ in 0..6 {
        score(&mut g)
    }
    assert_eq!(g.ledger.stories.len(), 6);
    assert_eq!(g.phase, Poll);
    timer(&mut g);
    score(&mut g);
    assert_eq!(g.phase, Recap);
    let mut g = draft();
    ballot(&mut g);
    for n in 1..=3 {
        say(&mut g, &format!("User{n}"), &format!("!vote {n}"))
    }
    timer(&mut g);
    timer(&mut g);
    act(&mut g, Action::Skip);
    assert!(g.finale());
    assert!(g.round.previous.is_empty());
    assert!(g.round.notice.contains("seeded"));
    act(&mut g, Action::Skip);
    assert_eq!(g.ledger.champions.len(), 3);
}
#[test]
fn practice_and_packs() {
    let mut g = Game::default();
    g.settings.practice = true;
    g.settings.preset = Preset::Quick;
    g.settings.packs.truncate(1);
    g.settings.packs[0].pairs.truncate(2);
    g.start(Mode::Offline, 11, 0);
    let a = g.round.question.clone();
    score(&mut g);
    score(&mut g);
    assert!(g.ledger.scores.is_empty());
    assert!(g.ledger.champions.is_empty());
    assert_eq!(g.phase, Recap);
    act(&mut g, Action::Rematch);
    assert_ne!(g.round.question, a);
    act(&mut g, Action::End);
    act(&mut g, Action::Rematch);
    assert_eq!(g.history().used.len(), 1);
}
#[test]
fn live_input_offline_fixtures_only() {
    let mut g = Game::default();
    assert_eq!(g.chat("1", "User", "abc", "!score", 0), None);
    g.settings.free_topic = true;
    g.settings.fixed = "ABCDEFGHI".into();
    g.settings.min_letters = 7;
    g.settings.max_letters = 7;
    g.start(Mode::Live, 46, 0);
    assert_eq!(g.round.letters.len(), 7);
    assert!(g.command(Action::Script, 0).is_err());
    assert!(g.command(Action::Advance, 0).is_err());
    act(&mut g, Action::Close);
    assert_eq!(g.remaining(0), 80000);
    g.round.letters = "CAR".into();
    g.chat("1", "User", "abc", "!a Cat Ate Router", 0);
    g.chat("1", "User", "abc", "!withdraw", 500);
    assert_eq!(g.round.entries.len(), 1);
    g.chat("1", "User", "def", "!withdraw", 501);
    assert!(g.round.entries.is_empty());
    g.chat("1", "User", "too-soon", "!a Cat Ate Router", 600);
    assert!(g.round.entries.is_empty());
    assert!(
        g.chat("1", "User", "x", "!score", 2000)
            .unwrap()
            .contains("0 points")
    );
    g.chat("1", "User", "last", "!a Cat Ate Router", 84999);
    assert!(g.clock.last_call);
    assert_eq!(g.round.entries.len(), 1);
    assert!(
        g.chat("2", "User", "late", "!a Coffee And Rice", 85000)
            .unwrap()
            .contains("closed")
    );
    assert_eq!(g.phase, Review);
    assert_eq!(g.round.entries.len(), 1);
}
#[test]
fn hands_free_and_caps() {
    let mut g = Game::default();
    g.settings.hands_free = true;
    g.settings.free_topic = true;
    g.settings.fixed = "CAR".into();
    g.settings.blocked.push("router".into());
    g.start(Mode::Offline, 1, 0);
    timer(&mut g);
    timer(&mut g);
    assert!(g.round.extended);
    act(&mut g, Action::Script);
    timer(&mut g);
    assert_eq!(g.phase, Voting);
    assert_eq!(g.round.ballot.len(), 2);
    assert!(!g.public(0).to_string().contains("Router"));
    assert!((1..=2).contains(&option(&g, "offline-theo")));
    let mut g = draft();
    say(&mut g, "Writer", "!a Cat Ate Router");
    let e = g.round.entries.values().next().unwrap().clone();
    for i in 0..1024 {
        g.round.entries.insert(i.to_string(), e.clone());
    }
    say(&mut g, "Extra", "!a Cat Ate Rice");
    assert!(g.log[0].contains("limit"));
    let mut g = Game::default();
    g.start(Mode::Live, 1, 0);
    for n in 0..16384 {
        let id = n.to_string();
        g.cooldowns.insert(id.clone(), 100);
        g.order.push_back(id.clone());
        g.seen.insert(id.clone());
        if n < 16000 {
            g.round.votes.insert(
                id,
                Vote {
                    message: String::new(),
                    number: 1,
                },
            );
        }
    }
    g.chat("Extra", "New", "overflow", "!pick 2", 1000);
    assert_eq!(g.order.len(), 16384);
    assert_eq!(g.cooldowns.len(), 1);
    assert!(g.log[0].contains("limit"));
    g.clear_user("1", 1000);
    assert_eq!(g.round.votes.len(), 15999);
}
#[test]
fn demo_uses_default_rules_without_mutating_preferences() {
    let mut g = Game::default();
    g.settings.practice = true;
    g.settings.auto_rematch = true;
    g.settings.hands_free = true;
    g.settings.preview = true;
    g.settings.speed = true;
    g.settings.prediction = true;
    g.settings.per_vote = true;
    g.settings.preset = Preset::OpenMic;
    g.settings.fixed = "ABC".into();
    g.settings.write = 12;
    g.settings.delay = 0;
    g.settings.vote = 1;
    let settings = serde_json::to_value(&g.settings).unwrap();
    act(&mut g, Action::Start { mode: Mode::Demo });
    assert_eq!(g.phase, Reveal);
    timer(&mut g);
    assert_eq!(g.remaining(0), 60_000);
    act(&mut g, Action::Script);
    assert_eq!(g.approved(), 0);
    act(&mut g, Action::Advance);
    assert_eq!(g.remaining(0), 5_000);
    act(&mut g, Action::Advance);
    act(&mut g, Action::ApproveAll);
    act(&mut g, Action::Publish);
    say(&mut g, "Theo", "!v 2");
    timer(&mut g);
    assert_eq!(g.ledger.scores["offline-mira"].points, 8);
    assert_eq!(g.ledger.scores["offline-theo"].points, 0);
    act(&mut g, Action::End);
    act(&mut g, Action::Lobby);
    assert_eq!(serde_json::to_value(&g.settings).unwrap(), settings);
}
#[test]
fn prompt_exhaustion_and_reproducibility() {
    let mut g = Game::default();
    let mut h = Game::default();
    g.start(Mode::Offline, 7, 0);
    h.start(Mode::Offline, 7, 0);
    assert_eq!(g.public(0), h.public(0));
    let baseline = g.clone();
    let mut exclusions = vec![];
    for _ in 0..32 {
        let word = g.draw(7);
        exclusions.push(word);
    }
    let mut blocked = baseline;
    blocked.settings.exclusions = exclusions.clone();
    blocked.settings.validate().unwrap();
    let escape = blocked.draw(7);
    assert_eq!(escape.len(), 7);
    assert!(!exclusions.contains(&escape));
    assert_ne!(escape, blocked.draw(7));
}
#[test]
fn no_input_windows_and_delayed_commands() {
    let mut g = Game::default();
    g.clear(0);
    g.pause_for_storage(0);
    g.advance(0);
    g.script(0);
    assert_eq!(g.phase, Lobby);
    let mut bad = Settings::default();
    bad.packs.clear();
    assert!(
        g.command(
            Action::Configure {
                settings: Box::new(bad)
            },
            0
        )
        .is_err()
    );
    g.start(Mode::Demo, 10, 0);
    act(&mut g, Action::Reroll);
    act(&mut g, Action::Open);
    act(&mut g, Action::Cancel);
    assert!(g.round.entries.is_empty() && !g.paused());
    let mut g = Game::default();
    g.settings.hands_free = true;
    g.settings.free_topic = true;
    g.start(Mode::Offline, 2, 0);
    timer(&mut g);
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.phase, Review);
    let mut g = finale();
    timer(&mut g);
    timer(&mut g);
    act(&mut g, Action::Extend);
    say(&mut g, "Mira", "!a Error Cat Not Found");
    timer(&mut g);
    assert_eq!(g.phase, Recap);
}
#[test]
fn refresh_and_clear_preserve_slots_and_committed_scores() {
    let mut g = draft();
    ballot(&mut g);
    let m = g.round.ballot[2].line.message.clone();
    act(&mut g, Action::Block { id: m });
    assert_eq!(g.public(0)["ballotSize"], 3);
    assert_eq!(g.public(0)["ballot"].as_array().unwrap().len(), 2);
    g.delete(&g.round.ballot[0].line.message.clone(), 0);
    assert_eq!(g.phase, Review);
    assert!(!g.paused());
    let mut g = Game::default();
    g.settings.preset = Preset::OpenMic;
    g.settings.free_topic = true;
    g.start(Mode::Offline, 2, 0);
    score(&mut g);
    score(&mut g);
    g.qualify(0);
    assert_eq!(g.phase, Poll);
    g.delete(&g.ledger.stories[0].lines[0].message.clone(), 0);
    assert!(!g.paused());
    assert_eq!(g.phase, Reveal);
    assert_eq!(g.ledger.stories.len(), 1);
}
#[test]
fn scripted_identity_and_chooser() {
    let mut g = Game::default();
    g.settings.previous_winner = true;
    g.settings.preset = Preset::OpenMic;
    g.settings.fixed = "CAR".into();
    g.start(Mode::Offline, 41, 0);
    timer(&mut g);
    timer(&mut g);
    say(&mut g, "Sam", "!a Cat Ate Router");
    say(&mut g, "Odd User", "!a Crane Ate Robot");
    timer(&mut g);
    act(&mut g, Action::ApproveAll);
    act(&mut g, Action::Publish);
    act(&mut g, Action::Script);
    assert_eq!(g.round.votes.len(), 1);
    timer(&mut g);
    timer(&mut g);
    assert_eq!(g.public(0)["chooser"], "Sam");
    act(&mut g, Action::Script);
    assert_eq!(g.round.votes.len(), 1);
    g.qualify(0);
    assert!(g.finale());
    timer(&mut g);
    act(&mut g, Action::Script);
    assert!(g.round.entries.contains_key("offline-odd user"));
    assert_eq!(g.round.entries["offline-odd user"].line.name, "Guest");
}
#[test]
fn corrupt_settings_preserve_points() {
    let mut g = finale();
    g.settings.packs.clear();
    g.recover(0);
    assert!(g.paused());
    assert_eq!(g.phase, Recap);
    assert_eq!(g.ledger.scores["offline-theo"].points, 9);
    g.settings.validate().unwrap()
}

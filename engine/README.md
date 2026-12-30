# AcroChat match engine

This crate runs the same clock, moderation, ballot, ledger and Last Word rules for offline and Twitch play. The desktop shell supplies monotonic milliseconds, checks the expected phase ID before each command, and owns connection state, persistence and session statistics. Only `Game::public` belongs on the audience feed. The private `Game::host` projection includes review rows, scores, settings and safe diagnostics. [types.ts](types.ts) describes the two shapes.

## Rehearse a show

1. Choose **Rehearse offline**. The guided game uses default time and scoring, requires review and leaves saved preferences intact. Local word screening and session blocks still apply. **Play offline** uses your custom rules.
2. Use **Advance clock** to finish the reveal, then **Add writers**. You can also send messages under a simulated name. Enter `!acro Cat Ate Router` or `!a Cat Ate Router` for CAR. Revise by sending a new valid phrase or use `!withdraw` while writing is open.
3. Advance through writing and Last call, review the candidates and publish approved entries. A flagged line needs individual approval. Watch for new revisions, which invalidate prior approvals. Pending lines never publish automatically. Hands-free mode in a custom game automatically approves only screened entries.
4. Choose **Add votes** or send `!vote 2` as a spectator. Finish voting and Last call to see the results. Repeat for RTC and ECNF. The scripted demo puts *Cat Ate Router* at 2 and continues with *Restart The Cat*. During category and story polls, choose `!pick 1` or `!pick 2`.
5. On Twitch, messages and usernames are public. The AcroChat ballot hides authors only on the game's own display. Read-only play needs no replies. If replies are enabled, `!acrohelp`, `!letters`, `!score` and `!top` request short tips or standings.

## Rules and limits

- The latest valid message per account counts. An invalid edit leaves the old entry in place. Resending the same normalized text changes nothing. The earliest active writer reserves a phrase. Duplicate checks preserve word boundaries while ignoring punctuation, capitalization and decomposable accents. Display uses Unicode NFKC and collapses whitespace. Matching treats É as E, for example. Letters with no ASCII decomposition such as Ø do not match O. Internal hyphens and apostrophes are valid. Words have a 24-character limit, with 90 characters per line.
- The host can review at most 1,024 active submissions. The ballot features up to eight approved writers, prioritizing fewer scored appearances, then a random draw among equals. The review order previews that draw. Session blocks affect the game alone. Links and control marks fail validation. Configured word matches and non-Latin text require review. Questionable names display as Guest.
- Voters may change their minds with another valid `!v` or `!vote`. Self-votes, removed choices and late messages are invalid. A deleted option leaves the remaining numbers in place and releases votes for that option. A ballot with fewer than two choices returns to review. The engine caps votes at 16,000 distinct accounts per input window and spaces live commands from one account by 350 ms.
- A scored round gives each writer six times their share of votes, rounded up. Each top answer earns two extra points and another one on a follow-up. Settings can replace the base with one point per vote, add a point to the earliest final submission earning a vote, or reward a featured writer for backing a sole winner. A tied lead credits everyone and a seeded draw chooses the continuing line. A vote-free round earns nothing.
- Three pairs use escalating letter counts by default. Quick plays one pair. Open Mic plays independent prompts until six rounds or the point target. Practice has no leaderboard. The top two eligible featured writers qualify by points, round wins, votes earned and a seeded draw. Viewers select from two completed exchanges or Open Mic winners when available. With one eligible story the show goes straight to that prompt. Without one, the engine uses a standalone question.
- Only the finalists write in Last Word. Only everyone else votes. This round adds no score. A tie prompts one fresh tiebreak and a second tie gives both the win. Missing entrants after an extension or no deciding votes return the decision to regular standings. Tied first place shares the win. No score means no champion.
- Pausing preserves remaining time. The stream-delay allowance is a separate Last call, applied once per input window. Six and seven letters add 10 and 20 seconds respectively. After interruption, reopen an unfinished prompt for fresh submissions. Persistence skips raw chat, pending submissions, votes and diagnostics. Committed points remain after moderation. Undo restores the last pre-score ledger and pauses the prompt for replay.

## Automatic play

The optional autoPlay rule includes screened approval, bypasses the letter hold, advances by monotonic deadlines and counts down to another show. After one extra window, one approved line gets an unscored showcase and zero approved lines skips the round. Automatic play continues through empty rounds and rematches until stopped. The two-empty-round lobby rule applies only to manual play. A channel clear still removes user text and the host hides the overlay. A chat gap keeps the current deadline, with no points or winner for an interrupted ballot. Missing finalists use standings. A void ballot respects pauses. An explicit end cancels the automatic countdown. Guided rehearsal continues to require approval.

The independent randomPacks option draws from enabled, unexhausted packs, using every eligible pack before repeating. Normalized titles identify played packs independently of their position. Only the selected category counts. The played set survives rematches, lobby visits and restarts. Live and offline histories are independent. A new pass avoids the previous pack when possible and keeps used setups out until the full setup pool is exhausted. Finale story polls remain available. Free topic bypasses packs. The versioned upgrade appends new packs only to legacy libraries, retaining current indices and skipping title, setup and screening conflicts.

## Pack format

The [original bank](src/packs.txt) and [expansion](src/encore.txt) contain 2,264 original triples across 558 packs. Each JSON import adds one pack. Each triple gives a setup, a follow-up and a finale question, in that order.

```json
{
  "name": "Train station",
  "enabled": true,
  "pairs": [
    ["Why is the train late?", "What did the conductor announce?", "What arrived instead?"]
  ]
}
```

Use unique pack names up to 32 characters and unique setups, with up to 90 characters per question. Keep 1–64 triples per pack, up to 1,024 packs, and at least one enabled. Remove links, control characters and locally blocked text. A single available pack bypasses the poll. Setup prompts stay out of the pool until the enabled bank is exhausted. Exclusion strings for initials use 2–7 letters A–Z. Fixed letters apply only to custom offline regular rounds.

## Verification

Run these commands from this directory.

```powershell
cargo fmt --check
rustfmt --edition 2024 --check src/chat.rs src/control.rs src/score.rs src/view.rs
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo llvm-cov --locked --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 100
```

The Windows MSVC run passed 31 engine tests, including a complete seeded demo, all presets, 500 writers and 2,000 voters, privacy, stale reviews, deletion, bounded input, score undo and interrupted recovery. LLVM recorded 100% of instrumented lines, regions and functions. This evidence covers this crate only. Branch instrumentation was unavailable. Tests use simulated chat, never live Twitch. The application-level checks cover UI, network adapters and packaging separately.

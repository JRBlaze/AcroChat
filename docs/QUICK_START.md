# AcroChat

## Install AcroChat

Download the file for your computer from [GitHub Releases](https://github.com/JRBlaze/AcroChat/releases/latest). Compare its SHA-256 digest with the entry in `SHA256SUMS.txt`.

- **Windows 11 x64** — Run the setup program and open AcroChat from Start, or extract the portable ZIP and launch `acrochat.exe`. You need the Microsoft WebView2 Runtime. The Windows binaries are unsigned and Windows may display a warning.
- **macOS 14.5 or later** — Choose the arm64 disk image for Apple silicon or x86_64 for Intel. Open it and drag AcroChat into Applications. These builds have ad hoc signatures without Developer ID or notarization. Gatekeeper may block them. An alternative is to [build locally from source](https://github.com/JRBlaze/AcroChat#build-from-source).
- **Linux x64** — On Ubuntu 24.04 install the downloaded DEB with `sudo apt install ./AcroChat*.deb` in a folder containing only that package. On compatible RPM systems use `sudo dnf install ./AcroChat*.rpm`. Use a graphical session with GTK 3 and WebKitGTK 4.1. Twitch credential storage needs a working D-Bus Secret Service keyring.

## Get updates

**Upgrading from 1.1.0 or earlier** — Install 1.2.0 or a later release manually once using the download for your computer. Keep your existing profile. The updater is included from 1.2.0 onward.

Each time you open AcroChat, it checks the latest stable release on GitHub in the background. The check makes a public HTTPS request without sending Twitch credentials, chat, scores or game settings. GitHub receives normal request information including your IP address. You can rehearse even if the request fails.

1. In the host window, choose **Updates** beside Help. A new release changes this button to **Update available** in the lobby. Choose **Check for updates** to retry at any time.
2. Return to the lobby, finish any pending sign-in and choose **Download update**. You can cancel the download. The app checks the file's signature and version before enabling installation.
3. Choose **Later** to keep playing. A verified download stays in memory until you exit or install it. It never installs on a timer.
4. Between broadcasts, choose **Update ready → Install and restart**. This briefly disconnects Twitch and the OBS source. Keep the app open during installation. Afterward, open **Updates** to check your version.

Windows uses the per-user installer. Updating from the portable ZIP creates an installed copy. Open AcroChat from Start afterward, or download the next ZIP manually if you prefer to stay portable. On Mac, move the app into Applications before updating. On Linux the updater selects the original DEB or RPM format. Allow the system authorization prompt if you want to proceed.

If a check or download fails, retry when your connection is stable. A verification failure stops installation. If the problem persists, use [the official release page](https://github.com/JRBlaze/AcroChat/releases/latest) to reinstall. Choose a setup file, DMG, DEB or RPM for manual installation. The `.app.tar.gz` files and `latest.json` are for the updater.

## Play your first show offline

Once installed, rehearsal needs no internet, Twitch account or OBS setup.

1. Choose **Rehearse offline**. The large preview is what the audience sees. Keep the host window private.
2. Wait for the three-second reveal or choose **Advance clock**. At **Why did the stream go offline?**, check that the initials read **C A R**. Choose **Add writers** to enter three sample lines.
3. Choose **Close writing**, then **Advance clock** through **Last call**. Read the lines in **Entry review**. Choose **Approve all unflagged**, then **Publish ballot**. If you changed screening rules, check any flagged line individually.
4. Check that **Cat Ate Router** is number 2. Under **Simulated chat**, enter a spectator name such as Sam and send `!vote 2`. Alternatively, choose **Add votes**. Close voting and advance through Last call. The winning line appears before the writer and score.
5. Choose **Continue**. Repeat the writing, review and voting steps for **R T C**. Use **Add writers** and **Add votes** to continue the exchange with **Restart The Cat**.
6. Repeat for the Last Word finale, **E C N F**. The scripted finalists supply two answers, including **Error. Cat Not Found.** Only spectators can vote. Continue to the recap and check both writers, the champion and standings.
7. Choose **Rematch** to play again or **Back to lobby** to configure your own show.

**Play offline** uses your saved format, timing and game rules. **Rehearse offline** uses the guided pair and default pacing, scoring and manual review. Both respect local screening. Use different simulated names for different players. You can type your own commands or use **Add picks**, **Add writers** and **Add votes** as they become available. The simulated chat never posts to Twitch.

## Put the audience view in OBS

1. Run AcroChat and OBS on the same computer. Open **OBS setup** and choose **Copy OBS URL**. The default address is `http://127.0.0.1:8787/overlay`.
2. In the scene you choose, add a **Browser** source. Leave **Local file** off. Paste the address, set width and height to **1920 × 1080** or **1280 × 720**, and keep the default transparent CSS. A 30 fps source is sufficient. Capture only the Browser source for the game. The host window contains private names, moderation actions and sign-in information. [OBS Browser Source guide](https://obsproject.com/kb/browser-source)
3. For gameplay behind the show, enable **Compact over gameplay** and save. The writing view moves to the bottom. Polls, voting, results, the recap and very long exchanges use the full canvas for readability.
4. Cues start muted with volume set to 45%. For sound, uncheck **Mute cues**, set **Volume**, save, and enable **Control audio via OBS** for one active source. Check the OBS mixer during rehearsal. The desktop preview is silent. Avoid capturing the same source again through desktop audio.
5. Choose **Start refresh test** in AcroChat. In the OBS source properties choose **Refresh cache of current page**. Look for a fresh connection in AcroChat and confirm the same phase reappears. A regular browser tab at the same address also counts as a connection. The indicator alone cannot tell you whether the scene is visible on stream.

**Emergency hide** — With the host window focused, press **Ctrl+Shift+H** (**Command+Shift+H** on Mac) or choose **Hide overlay**. This blanks the source and silences cues. The clock continues unless you also choose **Pause**. Check the host before using **Show overlay** or pressing the shortcut again.

## Connect your own Twitch channel

Only the broadcaster needs to authorize AcroChat. Start this section when you intend to connect to a real channel. You can run the entire game with read access and the browser source.

1. In the lobby choose **Connect Twitch**. Leave **Send instructions, results and requested replies as me** unchecked for read-only play. Checking it explicitly allows automated public messages under your broadcaster name, including phase instructions, results and requested help. AcroChat displays a **Chat preview** before a send. This preview does not require another click.
2. Choose **Open Twitch sign-in**. In your system browser, verify the Twitch account and requested access before authorizing. Read-only requests `user:read:chat`. Optional output adds `user:write:chat`. [Twitch installed chatbot permissions](https://dev.twitch.tv/docs/chat/authenticating/)
3. Return to AcroChat. Confirm the broadcaster name and channel. Review warnings for emote-only, followers-only, subscribers-only, slow mode or unique chat. AcroChat leaves channel settings unchanged. Shared Chat messages originating in other channels are ignored. AcroChat suppresses outgoing messages during Shared Chat.
4. Pick the show format, verify the OBS scene, then choose **Start on #yourchannel** using the displayed channel name. Viewers participate through ordinary public chat. They need no game login, extension, subscription or channel points from AcroChat. Twitch channel restrictions still apply.
5. Choose **Cancel connection** to stop pending sign-in. Use the Twitch toolbar control and **Disconnect and forget** to remove local credentials. The show keeps running. Use **Pause** or **More → End match** to stop the clock. To change between read-only and writing permission, disconnect and sign in again with the desired checkbox setting.

AcroChat uses the existing public application and a temporary sign-in listener at exactly `http://localhost:3000`. It uses S256 PKCE in the system browser and stores credentials in the operating system vault. A saved connection can be restored at launch. AcroChat checks its authorization on connection and at least hourly, refreshes credentials when possible and stops the affected session if access is revoked. You do not need a new registration, a client secret, a pasted token or a Developer Console change. [Twitch authorization](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/) · [Twitch session validation](https://dev.twitch.tv/docs/authentication/validate-tokens/)

## What viewers type

**Twitch shows messages and usernames publicly.** AcroChat hides writers on the voting board until results. No Whispers or join commands are needed.

| Command | When to use it |
| --- | --- |
| `!pick 1` or `!pick 2` | Select a category or the story for Last Word during a poll. |
| `!acro Cat Ate Router` or `!a Cat Ate Router` | Enter or revise a line for C A R while writing is open. |
| `!withdraw` | Remove your entry before writing closes. |
| `!vote 2` or `!v 2` | Choose the numbered line on the current ballot. Spectators can vote. |
| `!acrohelp`, `!letters`, `!score`, `!top` | Request rules, initials, your points or the leaders when replies are enabled. |

Start the message with the command. Capitalization does not matter. Bare numbers and conversation do not count. Enter one word for each initial in order. Allow at most 24 characters per word and 90 per line. Repeated spaces are collapsed. Internal hyphens and apostrophes are allowed. Ordinary trailing punctuation and surrounding quotation marks do not change the initials. Accents with a decomposable base letter match that letter, so É can match E. Ø does not match O. Skip links, standalone symbols, emote-only answers and extra words.

The latest valid edit or vote replaces the earlier one. A failed revision leaves the prior valid submission in place. Resending the same entry changes nothing. The earliest active writer keeps a duplicate phrase even when punctuation, case or spacing differ. Self-votes, removed numbers and late votes do not count. Leave a short gap between commands. Help and correction replies are rate-limited and may be combined or dropped.

## Run the show

Open **Settings** with **Ctrl+,** (**Command+,** on Mac). Change rules in the lobby before starting. Use **Tab** and **Shift+Tab** to move between controls, **Enter** or **Space** to activate buttons and **Escape** to dismiss a dialog. Save edits before closing.

| Format | How it plays |
| --- | --- |
| **Three pairs** | The default show has three setup and follow-up pairs. Initials progress from three to four to five letters. Everyone can enter both rounds. Each winning setup stays visible for the response. |
| **Quick pair** | One setup and follow-up, then Last Word. |
| **Open Mic** | Independent rounds until six rounds or the chosen point target. A target of zero uses all six. Chat picks a winning phrase for the finale. |

- **Game** sets the 3–7 letter range, difficulty, free topic, previous-winner choice, preview, rematches and scoring. Normal difficulty is the default. Fixed letters apply to regular rounds of a custom offline game. **Practice without points** keeps the ballot and skips competitive standings and Last Word.
- **Timing** defaults to a 15-second poll, 3-second reveal, 60-second write, manual review, 30-second vote, 12-second results and 45-second final write. Six letters add 10 writing seconds and seven add 20. The clock warns at 10 seconds. **Last call** accepts commands for 5 more seconds once per poll, writing or vote. Set it to zero to remove that allowance. **Add time** and the optional rematch countdown each default to 15 seconds.
- **Screening** accepts comma-separated blocked words and excluded letter sequences. Use 2–7 letters A–Z per exclusion. Automatic publication of screened entries is off by default. Flagged entries always need individual approval.
- **Appearance** follows the system theme by default. Choose Light or Dark for the host, reduce broadcast motion or enable local Twitch history. The host and audience views use bundled proportional Atkinson Hyperlegible Next. Native title bars and file dialogs use system typography.

When two categories are available, chat picks before each pair or independent round. The latest valid choice per account counts. A tie, no votes or a missing designated winner leads to a draw. The host can select the numbered option directly. A single eligible pack bypasses the poll. Enable **Hold letters for host preview** to inspect or reroll initials before choosing **Reveal letters**.

### Let AcroChat run the show

In the lobby, open **Settings → Game**. Use **Back to lobby** first if you are on the recap screen.

- To skip routine approvals only, open **Screening** and turn on **Publish screened answers automatically**. With two approved entries, voting opens automatically. A quiet round may still require a host decision.
- For an unattended show, enable **Automatic play** in **Game**. This includes screened publication, skips the manual letter preview and starts a cancellable rematch countdown. Your separate review, preview and rematch preferences return when you turn automatic play off. The guided **Rehearse offline** example always uses manual review.
- To skip category polls, enable **Choose a random enabled pack** in **Game**. Turn **Free topic** off to see this option. Each pair or independent Open Mic round draws from enabled packs with unused questions. Random selection plays each eligible pack once before starting another pass. At the start of a new pass it avoids the last pack when possible. Rematches, lobby visits and restarts keep your place. Live and offline draws have separate histories. A winning category counts as played if you switch from polls to random selection. Chat can still pick the finale story.
- Choose **Save changes**, then **Play offline** to try your settings. For a live show, use the button with your channel name. The host shows **Auto** while automation is active. The app never starts a live show from the lobby on its own.

Automatic play grants one extra writing window when fewer than two entries qualify. One eligible line gets an unscored showcase. With no eligible entries, play skips to the next round. Even if nobody enters for several matches, rematches continue until you stop them. An incomplete finale uses the standings. Flagged lines stay private unless explicitly approved. Keep screening rules up to date. Automated filters can miss offensive text.

Use **Pause** to intervene, **Cancel rematch** during the countdown, or **More → End match** to stop automatic play for this match. Twitch outages leave the clock running. If you paused the game yourself, reconnecting leaves it paused. A restart or a failed local save still requires your attention.

Version 1.1 adds 50 packs to older libraries once, preserving edits. A new pack is skipped if its title or a setup conflicts with existing content or a question or title triggers your blocked list.

### Moderate and recover

- Check **Entry review** as answers arrive. **In draw** marks likely selections. Approve, reject, or use **Approve all unflagged** after reviewing the text. A valid edit receives a fresh submission time and review status. If an item changed while you clicked it, inspect its latest version.
- At review, choose **Publish ballot** once at least two entries are approved. Pending lines stay private. Up to eight approved writers appear, prioritizing those with fewer scored appearances and drawing randomly among equals. Voting order stays fixed. Viewers see only the total ballot count during voting.
- With fewer than two approvals, check pending and flagged entries first. Use **Reopen writing** once for extra time. If needed, showcase a single line without points, skip the round, or use standings for an incomplete finale. A missing setup leads to a standalone prompt. With automatic play off, two consecutive empty rounds return to the lobby.
- **Remove** withdraws an option and its unsettled votes while preserving the remaining numbers. Viewers can vote again. Fewer than two choices voids the ballot and returns it to review. Twitch message deletions and user clears purge related displayed content and affected recap lines. **Block** removes a player from this game session without issuing a Twitch ban or timeout.
- Use **Pause**, **Resume**, **+15 s** or **Hold results** as needed. Closing an input phase starts Last call if enabled. Under **More**, **Cancel round** discards active entries and votes. Automatic play restarts the reveal. Manual play returns to preview. **Skip round** moves on. **Undo last score** rolls back the previous score and pauses the prompt for replay. **End match** uses standings. Review the confirmation before continuing.
- A channel clear removes user text, hides the source and suppresses outgoing messages until you choose **Show overlay**. Automatic play keeps running behind the hidden source. Manual play pauses for review. In rehearsal, **More** also offers **Simulate lost connection** and **Simulate channel clear**.
- Read **Activity** for private rejection reasons. AcroChat monitors its own Twitch chat feed. You can use Stream Manager on another computer. Keep the computer running AcroChat awake and online. If chat drops, AcroChat retries in the background. A longer interruption shows **Twitch · retrying**. If access was revoked, sign in again as the original broadcaster.
- Twitch cannot replay missed messages. Once reconnected, invite viewers to resend entries if writing is still open. A vote interrupted by a chat outage ends on schedule without points or a winner. Earlier scores are safe. The next ballot scores normally if chat stays connected.

### Score a round and decide the show

Each answer earns six times its share of valid votes, rounded up. Every top answer gets two more points, plus one on a follow-up. For a setup split of 4, 3 and 1 votes, the writers earn **5, 3 and 1 points**. No votes means no points. A tie credits every leader. A seeded draw chooses which line continues.

Optional settings replace the base with one point per vote or grant one point for the earliest final entry receiving a vote and one for a featured writer who backed the sole winner. Both bonuses start off.

The two highest-scoring eligible featured writers reach **Last Word**. Round wins, then votes earned, then a seeded draw settle qualification ties. Chat picks a completed exchange or an Open Mic winner where possible. One story is selected directly. With no story, a standalone question is used. Only the two finalists write to four fresh initials. Everyone else votes. The winning line decides the show without adding regular points.

A tied vote triggers one fresh tiebreak. Another tie shares the win. Too few finalists, a missing finalist after extra time or no deciding votes sends the decision to regular standings. Equal top scores share first place. Nobody wins if nobody scored. Use **Cancel rematch** to stop an enabled countdown.

## Edit or import question packs

Open **Settings → Packs**. The built-in bank has 2,264 question triples in 558 packs. Use **Find a pack** to filter titles. Clearing the search keeps the selected pack. Searching does not change which packs are enabled. Each triple contains a setup, follow-up and possible finale. Choose a pack and **Preview** item to edit it. Use **New**, **Add pair**, **Enabled**, **Remove pair** or **Remove pack** as needed. Export a copy before replacing favorite questions. Choose **Save changes** to keep your edits.

When upgrading, AcroChat adds the 500 new packs once and keeps your edits, custom packs and previous removals. It skips new packs that conflict with your blocked words, existing titles or setup questions. Your pack count may differ from a fresh installation.

**Import** adds one UTF-8 `.json` pack of up to 256 KiB. **Export** writes the selected pack. Use unique pack names up to 32 characters, 1–64 triples per pack and unique setup questions. Keep each question within 90 characters and avoid links, control characters and blocked words. Keep at least one of up to 1,024 packs enabled. Used setups stay out of the draw until the enabled pool runs out.

```json
{
  "name": "At the station",
  "enabled": true,
  "pairs": [
    ["Why did the train stop?", "What did the conductor say?", "What rolled in instead?"]
  ]
}
```

## Scores and local data

**Match scores** show the current game. **Score history** lists completed games for the current channel or offline rehearsal. Choose **Session**, **This month** or **All time**. Wins count show victories, Best is a single-show score, Votes indicate audience favorites, and Total adds points across shows.

Session totals reset when you close the app. Opt in under **Settings → Appearance** to retain monthly and all-time Twitch records locally, separated by channel. Offline totals stay separate. Practice does not enter standings. Turning off history stops new long-term records. To erase prior records, use **Clear** beside a player or **Reset history** for the current channel or rehearsal and confirm. Erasure applies across periods.

The recovery database is `studio.sqlite` in `com.jrblaze.acrochat` under `%LOCALAPPDATA%` on Windows, `~/Library/Application Support` on Mac or `$XDG_DATA_HOME` (normally `~/.local/share`) on Linux. It keeps preferences, the current show, settled results and credits needed for recovery. It does not archive raw chat, pending entries or individual voting history. Credentials are stored separately in the OS vault. Close AcroChat before backing up the data folder.

## If something goes wrong

| Symptom | What to do |
| --- | --- |
| The app cannot start | Check disk space and write access to the local data folder. If WebView2 is missing, setup may need internet. For an offline PC, prepare Microsoft's x64 Evergreen Standalone Installer in advance. [Microsoft WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) |
| Browser source is blank | Check **Show overlay**, the saved address and the Browser source dimensions. Keep AcroChat open on the same computer. The source blanks and retries if it loses its local connection to AcroChat. A Twitch outage leaves it visible. Run **Start refresh test** after reconnecting. |
| Port 8787 is busy | Close your other AcroChat instance or change **OBS setup → Port** to an available port from 1024–65535, excluding 3000. Save and copy the new URL to OBS. Use **Retry** after freeing the original port. |
| No cues, or doubled cues | Check **Mute cues**, volume, source audio and the mixer. Use one active audio path. A normal browser can block autoplay. The host preview stays silent. |
| Sign-in fails | Close an old sign-in tab and try again within five minutes. If another program occupies port 3000, close it normally when safe. The sign-in address is fixed and unrelated to the OBS port. Never share the callback URL, authorization code or tokens. |
| Twitch rejects the client ID | Verify the public ID against the existing AcroChat registration. A local launch can override it with `ACROCHAT_TWITCH_CLIENT_ID`. Use only the exact public ID. Leave the registered redirect and client type unchanged. |
| Commands or replies are missing | Check the current phase, initials, account eligibility, channel restrictions, Shared Chat, write permission and **Activity**. Read-only play uses the overlay. Repeated requests may be combined. No routine success replies are sent. |
| The app restarted mid-show | Check committed scores and the paused recovery view. Reconnect the original broadcaster for a live match. Resume, reopen the interrupted prompt and collect fresh entries and votes. A recovered poll or results hold can also resume. |
| A JSON pack fails | Fix the reported pack or item, fill all three fields, check for duplicates and local screening matches, then retry. Use **Export** on a valid pack as a template. |

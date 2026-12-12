# AcroChat

AcroChat is a 1990s-style word game for Twitch chat. Viewers turn a row of letters into a phrase and vote for their favorites. The top two players face off in a three-round finale. The game runs on the streamer’s computer and includes a read-only game board for OBS.

## Install AcroChat

Download the package for your computer from [GitHub Releases](https://github.com/JRBlaze/AcroChat/releases/latest). The desktop app bundles its runtime.

| System | Package | Install |
| --- | --- | --- |
| Windows x64 | `windows-x64-setup.exe` | Run the installer and open AcroChat from the Start menu. |
| macOS with Apple Silicon | `macos-arm64.dmg` | Open the disk image, drag AcroChat into Applications, and launch it. |
| macOS with an Intel processor | `macos-x64.dmg` | Open the disk image, drag AcroChat into Applications, and launch it. |
| Linux x64 or ARM64 | `.AppImage` or `.deb` for your architecture | Mark the AppImage executable and open it, or install the Debian package with `sudo apt install ./<filename>.deb`. |

The Windows installer is unsigned. The macOS app is distributed without Apple Developer ID signing or notarization, so macOS may require you to approve the downloaded application before opening it. [Apple's guidance on opening downloaded apps](https://support.apple.com/en-us/102445)

Keep the desktop app running while you use its [OBS board](http://127.0.0.1:4173/overlay). **Play a local demo** lets you try the game before connecting Twitch. Players use Twitch chat from their usual accounts.

### Update AcroChat

In the desktop app, choose **Help → Check for Updates…**. When a new version is available, choose **Download and Install**. AcroChat downloads the package for your system and verifies its SHA-256 checksum. Finish any active game before updating and reconnect Twitch after reopening AcroChat.

- **Windows** opens the installer. Follow its steps to update your current installation and keep your taskbar pin.
- **macOS** opens the disk image. Drag AcroChat into Applications and choose **Replace**.
- **Linux AppImage** replaces your current AppImage at its existing path. Close and reopen AcroChat to use the new version.
- **Linux `.deb`** opens your system’s package installer. If your desktop has no package installer, AcroChat shows the downloaded `.deb` in its folder.

### Run from source

Install Node.js 22 or later. Open a terminal in the AcroChat folder and run:

```text
npm ci --omit=dev
npm start
```

Open the [control room](http://127.0.0.1:4173/) and keep the terminal running. The source server and desktop app both use port 4173. Close the source server before opening the desktop app on the same computer.

To develop or package the desktop app, install the development dependencies:

```text
npm ci
npm run desktop
npm run package
```

If `npm start` reports that it cannot find `node` even though Node.js is installed in the standard Windows location, run the following in the same PowerShell window and retry. This updates PATH for that window only.

```powershell
$env:Path = 'C:\Program Files\nodejs;' + $env:Path
```

## Connect Twitch chat

1. In AcroChat, choose **Connect Twitch** and then **Get Twitch sign-in code**.
2. Open the Twitch activation link. Sign in with the Twitch account you stream from, confirm the code and approve AcroChat’s read-only chat access.
3. Return to AcroChat and wait for your channel name to appear. Your regular Twitch account is all you need. [Twitch device code flow](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow)

AcroChat uses a read-only Twitch EventSub connection. It reads game commands and displays the prompts, ballot, and scores on the game board. Viewers play directly from their ordinary Twitch accounts. Twitch authorization lives in memory. Reconnect after restarting the server or if Twitch’s authorization expires or is revoked. AcroChat automatically reconnects after a network interruption. [Twitch EventSub chat reference](https://dev.twitch.tv/docs/eventsub/reference/chat#channel-chat-message)

## Show the board in OBS

1. In OBS Studio on the same computer, add a **Browser** source to your scene.
2. Leave **Local file** unchecked. Set **URL** to `http://127.0.0.1:4173/overlay`, **Width** to `1920`, and **Height** to `1080`. Fit the source to your scene. [OBS Browser Source reference](https://obsproject.com/kb/browser-source)
3. Keep the control room in your own browser and use the separate [OBS board](http://127.0.0.1:4173/overlay) for the audience.

## Play from chat

| Command | What it does |
| --- | --- |
| `!join` | Enter the lobby or join during the main rounds. Two players are enough to start a game. |
| `!acro <phrase>` | During writing, submit one word per displayed letter, in order. Example for `M C S` with a space theme would be `!acro Martians Collect Souvenirs`. Send a revised phrase before time expires to replace the first one. |
| `!vote <number>` | During voting, choose a numbered entry. You can vote as a spectator. A new valid vote replaces your previous choice. |
| `!acrostart` | As the broadcaster or a moderator, open the first round. |
| `!acronext` | As the broadcaster or a moderator, end the current phase early. |
| `!acroreset` | As the broadcaster or a moderator, clear the active game and return to the lobby for a new set of joins. |

Each round moves from writing to voting to results. The board shuffles entries and hides author names until results. A public `!acro` message remains visible in Twitch chat, including its sender. You cannot vote for your own entry. The host can remove an entry from the ballot during voting, which also discards votes for that entry.

When a ballot has more than eight entries, the OBS view rotates through pages every seven seconds and keeps the same entry numbers. Voting lasts long enough to show each page and return to the first. The OBS results highlight up to eight entries with the winner and highest vote counts first. The host sees the full ballot and results in the control room.

Each vote earns **2 points**. The most-voted entry gets **3 extra points**, with earlier submission breaking a tie. The fastest submission among entries with at least one vote gets **1 extra point**. The main rounds go from three letters to seven, adding one letter per round. Rankings use points, then round wins, votes, and join order. The top two players write for three finale rounds of four, five, and six letters. The audience votes during the finale. Finale scores start at zero. Finale points decide the winner, with finale round wins and votes breaking ties before the main-round ranking. A game with zero points finishes without a champion.

Adjust the writing, voting, and results timers in the lobby. The defaults are 40, 25, and 8 seconds respectively. If viewers have stream delay, give them extra time to see the prompt and ballot before the phases close.

## Auto-start while you’re away

1. In the lobby, open **Round settings** and enable **Auto-start when two players join**.
2. Set **Auto-start delay (seconds)** and save. The default delay is 15 seconds. Use any whole number from 0 to 300. A delay of 0 starts round one as soon as the second player joins.
3. Keep AcroChat running and include its OBS Browser Source in the BRB scene so viewers can see the countdown, prompts, and scores.

The countdown begins once two different players have joined. More players can join while it runs. Once the game starts, the round timers take it through the finale automatically. Open a new lobby to run another match. To start before the countdown ends, choose **Start game** or use `!acrostart` as the broadcaster or a moderator.

## Tests and credits

Run `npm test` for the unit tests and `npm run coverage` for the 100% line, branch, and function coverage thresholds. GitHub Actions builds the packages on Windows, macOS, and Linux runners.

If you distribute a separate app based on AcroChat, use your own Public Twitch registration. Set `TWITCH_CLIENT_ID` to test its Client ID locally and use that registration in your build. [Twitch app registration](https://dev.twitch.tv/docs/authentication/register-app/)

See [Acrophobia’s history](HISTORY.md) for the original rules, chat and room features, and sources. Chela One is bundled under the [SIL Open Font License](public/chela-one-OFL.txt). [Chela One on Google Fonts](https://fonts.google.com/specimen/Chela+One?preview.script=Latn)

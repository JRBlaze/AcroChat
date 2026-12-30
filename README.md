# AcroChat

AcroChat is a desktop party game for Twitch. Viewers turn a set of initials into a punchline and vote in chat. The winning line becomes the setup for the next joke. The host runs the game locally and shows a separate audience view through an OBS Browser Source.

**[Download for Windows, macOS or Linux](https://github.com/JRBlaze/AcroChat/releases/latest)** · [Quick start](docs/QUICK_START.md) · [Automatic play and random packs](docs/QUICK_START.md#let-acrochat-run-the-show) · [Build status](https://github.com/JRBlaze/AcroChat/actions/workflows/packages.yml)

| Host window during rehearsal | Audience ballot in OBS |
| --- | --- |
| ![Private entry review with three simulated answers beside the CAR prompt](docs/images/host.png) | ![Public vote showing the numbered answers without their authors](docs/images/ballot.png) |

## Updates

Starting with version 1.2.0, AcroChat checks GitHub on startup. Choose **Updates** beside Help for a manual check. Download the signed update, then install and restart from the lobby when you are ready. The host can still start and rehearse offline.

If you have 1.1.0 or earlier, [install the latest version once](https://github.com/JRBlaze/AcroChat/releases/latest). See [how updates work](docs/QUICK_START.md#get-updates) and [how to prepare signed releases](docs/RELEASING.md).

## Try a show

1. Open **AcroChat** and choose **Rehearse offline**. This works without a Twitch account or OBS.
2. When the question appears with **C A R**, select **Add writers** or try `!acro Cat Ate Router` in simulated chat.
3. Close writing, advance past Last call and approve the entries. Publish the ballot and try `!vote 2` as a spectator.
4. For a broadcast, choose **Copy OBS URL** and paste the address into an OBS Browser Source. Keep the host window private. Twitch chat is public, even while the ballot hides the writers.

The library has **558 packs with 2,264 sets of questions**. Find a theme by name under **Settings → Packs**. Random selection uses every eligible pack before repeating, even across rematches and restarts. To run a show hands-free, go to **Settings → Game**, enable **Automatic play** and **Choose a random enabled pack**, then save. Select **Play offline** to try those settings. The guided rehearsal always uses manual review. Flagged answers stay off the ballot until reviewed. Automatic shows continue through quiet rounds and Twitch interruptions. Choose **More → End match** or **Cancel rematch** to stop.

## Build from source

Install Node.js 26 with npm and Rust 1.100.0 using rustup. The [desktop workflow](.github/workflows/packages.yml) lists the exact build steps, system dependencies and packaging checks.

| Target | Prerequisites | Output |
| --- | --- | --- |
| Windows 11 x64 | MSVC Rust toolchain, Visual Studio C++ Build Tools, Windows SDK and WebView2 | NSIS setup and standalone executable |
| macOS 14.5 or later | Apple silicon or Intel Mac with Xcode command line tools | Native app bundle. The workflow packages it as a disk image. |
| Linux x64 | Ubuntu 24.04 build environment with WebKitGTK 4.1, GTK 3, D-Bus, OpenSSL development packages and RPM tools | DEB and RPM |

```sh
npm ci
node node_modules/@tauri-apps/cli/tauri.js build -- --locked
```

The CLI builds the interface and the OBS assets before compiling the desktop app. Find the native packages in `src-tauri/target/release/bundle/`. Keep the [font license](src/OFL.txt) with standalone copies. For development, use `npm run tauri -- dev`. Vite runs on port 1420. Restart the desktop build after rebuilding the OBS bundle. The packaged app uses bundled assets and the system WebView.

## Checks

Build the frontend before compiling the desktop crate. Run these commands from the repository root. The in-process tests use synthetic chat, temporary databases and local network fixtures.

```powershell
npm run build
node --test tests/package.test.mjs tests/release.test.mjs
npm run check
npm run lint
npm run coverage
foreach ($crate in 'engine','twitch','src-tauri') {
    Push-Location $crate
    cargo fmt --check
    cargo clippy --locked --all-targets -- -D warnings
    cargo test --locked
    Pop-Location
}
foreach ($crate in 'engine','twitch') {
    cargo llvm-cov --manifest-path "$crate/Cargo.toml" --locked --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 100
}
node src/overlay/inspect.mjs
pwsh -NoProfile -File tests/desktop-coverage.ps1
# After building the release, run these in sequence.
node tests/restart.mjs src-tauri/target/release/acrochat.exe
node tests/keyboard.mjs src-tauri/target/release/acrochat.exe
node tests/modes.mjs src-tauri/target/release/acrochat.exe
```

Coverage requires cargo-llvm-cov and the matching Rust llvm-tools component. Desktop checks require local Chrome, WebView2, PowerShell 7 and Windows PowerShell with UI Automation. Close your AcroChat instance first. These tests launch a separate profile under `evidence`, use loopback ports 8787, 19981 and ephemeral local ports, exercise the native pack pickers, then close the test process. Never use a live Twitch account for automated testing. The browser inspection fixture is separate from the real desktop test. To verify a specific build, run `node tests/rehearsal.mjs release path/to/acrochat.exe`.

## Design and ownership

- [engine](engine/README.md) owns the seed, clock, eligibility, chat validation, screening, ballot, ledger, finale and public projection. [The wire types](engine/types.ts) describe phase-dependent snapshots. Only approved phase content belongs in the public projection. Match mechanics are shared by rehearsal and live play.
- [Twitch adapter](twitch/README.md) owns the existing public-client configuration, PKCE, vault, refresh, EventSub and Helix. The host stores no access tokens. [The bridge](src-tauri/src/link.rs) keeps the clock running during reconnects, filters rehearsal traffic, cancels stale previews and gates chat output. A saved identity can be restored at startup.
- [Desktop](src-tauri/src/main.rs) uses native decorations and file dialogs. Private IPC checks the main window. [Studio](src-tauri/src/studio.rs) coordinates monotonic time and blocks stale actions. [SQLite](src-tauri/src/store.rs) checkpoints state and scores together. A lock prevents simultaneous hosts using the same profile. `ACROCHAT_DATA_DIR` selects a disposable storage directory for tests. The desktop application is the only writer.
- [The relay](src-tauri/src/relay.rs) serves only the separate audience bundle and its read-only SSE feed on IPv4 loopback. It checks the host and origin, limits active viewers and discards superseded frames. The preview embeds [Stage](src/overlay/Stage.tsx) with no live audio connection. OBS status counts active browser clients and cannot identify which program opened them.
- [Host workspace](src/App.tsx), [workflow panels](src/Panels.tsx) and [settings](src/Options.tsx) use semantic HTML, native dialog focus, Lucide icons and a shared [token sheet](src/host.css). Extend these controls before adding variants. Keep semantic surfaces, text, borders, focus, disabled and reduced-motion states paired. Platform and shortcut decisions enter at the host boundary. [Stage styling](src/overlay/stage.css) scales a 1920 × 1080 composition to each viewport and measures text after the local proportional [Atkinson Hyperlegible Next](src/OFL.txt) loads. The broadcast retains its own high-contrast palette under Windows contrast themes.

The application code and artwork have no separate open-source license. The bundled font is distributed under the [SIL Open Font License](src/OFL.txt).

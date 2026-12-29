# Twitch adapter

AcroChat runs as an installed chatbot for the broadcaster’s own channel. A fresh install can rehearse with the network disconnected. Connecting or restoring a saved session requires internet access. The Rust worker never moderates Twitch accounts or changes channel settings.

## Connect and disconnect

1. Leave chat output off for read-only play. Viewers see the instructions in OBS. The game hides writers on the ballot, but Twitch chat displays each username and message to viewers.
2. Choose **Connect Twitch**. Use the system browser to sign in as the broadcaster. Verify the account and the permissions on Twitch’s consent screen. Close the browser tab when it asks you to return.
3. Confirm the account shown in the host window before starting the live game. Review warnings for emote-only, followers-only, subscribers-only, slow mode and Unique Chat. These restrictions may prevent submissions, edits or votes.
4. To allow the game to post as the broadcaster, enable chat output and reconnect. To return to a read-only authorization, disconnect, disable chat output and connect again.
5. **Disconnect** stops the adapter and removes the local credential from the OS vault. To remove the app grant at Twitch as well, use the account’s Connections settings. Cancelling an in-progress sign-in stops the temporary listener.

A broadcaster only needs the read scope for the game. The write scope adds chat prompts, results and requested replies. The adapter asks for no moderation scopes. [Twitch’s installed chatbot guide](https://dev.twitch.tv/docs/chat/authenticating/)

## Recovery

| Symptom | What to do |
| --- | --- |
| No browser opens | Check the default browser and the host’s error message. Retry the connection. |
| Localhost port 3000 is busy | Close the application that owns the port, then retry. The registered redirect cannot move to another port. OBS normally uses port 8787. |
| Sign-in was denied, cancelled or expired | Close any old sign-in tabs. Connect again and finish within five minutes. |
| Twitch rejects the client ID | Compare the public ID in the existing AcroChat registration with the single default in [lib.rs](src/lib.rs). For a local override, set the process environment variable **ACROCHAT_TWITCH_CLIENT_ID** to that exact public ID before starting AcroChat. Keep the redirect **http://localhost:3000** unchanged. Never paste access tokens, refresh tokens or a client secret into chat. |
| Windows credential error | Check access to Windows Credential Manager. Retry while signed in to the same Windows account. The adapter has no plaintext fallback. |
| Connection lost | The clock keeps running. Chat reconnects in the background and missed messages cannot be replayed. An interrupted vote finishes without a winner. If authorization ended, sign in again as the same broadcaster. |
| Chat output skipped | Review the host warning. Shared Chat suppresses output, and rate-limited or stale notices expire. Keep the OBS instructions visible. |

Twitch sends messages made with a user token to every participating channel during Shared Chat. AcroChat checks the session before each send and suppresses posts when the check fails or a shared session is active. These are separate API requests. A session could change between the check and the post. Keep chat output disabled if cross-channel posting must be impossible. [Helix Chat API](https://dev.twitch.tv/docs/api/reference/chat/)

## Integration notes

- [auth.rs](src/auth.rs) uses the existing public registration. A temporary listener binds IPv4 and IPv6 loopback before the browser opens. Only root GET callbacks addressed to localhost on port 3000 are eligible. A fresh random state binds the request to one authorization, and the PKCE verifier remains in Rust. The callback page strips the query from the current history entry, has no third-party resources and uses the bundled proportional font. [Twitch PKCE flow](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/)
- [api.rs](src/api.rs) validates the authorized user, scopes and client ID at connection and before starting a restored session. During a session, validation runs by 3,500 seconds or the reported expiration time, whichever comes first. The session serializes refreshes and stores rotated credentials in the native OS vault. Windows uses Credential Manager. Authorization revocation ends the session. [Token validation](https://dev.twitch.tv/docs/authentication/validate-tokens/) and [refresh](https://dev.twitch.tv/docs/authentication/refresh-tokens/)
- [socket.rs](src/socket.rs) consumes version 1 of **channel.chat.message**, **channel.chat.message_delete**, **channel.chat.clear_user_messages** and **channel.chat.clear**. The validated user ID supplies both conditions. The server’s welcome session ID identifies the WebSocket transport. Delivery IDs and chat message IDs use separate bounded deduplication windows. The adapter filters messages from other Shared Chat channels and suppresses AcroChat echoes. It forwards command candidates to the private Rust engine and does not persist chat. [Chat events](https://dev.twitch.tv/docs/eventsub/reference/chat/) and [Helix subscriptions](https://dev.twitch.tv/docs/api/reference/eventsub/)
- [service.rs](src/service.rs) owns one worker and bounded queues. A planned handoff keeps reading the old socket through the replacement welcome. A lost connection clears output and reports a gap. Unexpected failures back off from one to thirty seconds and establish new subscriptions. Allow five seconds for heartbeat delivery beyond the negotiated interval. Notifications and keepalives reset this deadline, including ordinary chat with no game commands. The host suppresses the retry banner for five seconds and preserves the clock and any manual hold. Temporary account check failures retry separately while EventSub stays open. Chat output waits for validation. Stream Manager activity and browser focus are independent of these checks. [WebSocket lifecycle](https://dev.twitch.tv/docs/eventsub/handling-websocket-events/)
- A new **Client** does no network work. **Request::Connect** starts authorization. **Request::Restore** uses the vault without launching the browser. **Event::Ready** supplies the immutable account ID, login, output preference and warnings. Only send **Request::Say** for an authorized live show, with the same phase and exact text as the host preview. Send **Request::Phase(0)** on hide, pause and exit. No operation can retract a chat post already accepted by Twitch.
- Notices expire after six seconds or a phase change. Equal text coalesces within fifteen seconds. The sender allows one request every two seconds, checks Helix delivery flags and reports safe drop reasons. A 429 delays further output according to the reset headers, with a minimum thirty-second hold. [Chat limits](https://dev.twitch.tv/docs/chat/) and [API rate limits](https://dev.twitch.tv/docs/api/guide/)

Keep viewer privacy notices and retention settings under review before distributing AcroChat. [Twitch Developer Services Agreement](https://legal.twitch.com/en/legal/developer-agreement/)

## Verification

Run these commands in the **twitch** directory. The coverage command requires cargo-llvm-cov and the Rust LLVM tools component.

    cargo fmt --check
    cargo clippy --all-targets --locked -- -D warnings
    cargo test --locked
    cargo llvm-cov --locked --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 100

The Windows tests use local HTTP and WebSocket fixtures, synthetic credentials, an in-memory vault, disposable ports and a browser callback substitute. They exercise the PKCE request and exact redirect, state mismatch, callback denial and timeout, occupied listener, cancellation, account continuity, refresh and revocation, all four chat events, duplicates, keepalive failure, handoff, loss, rate limits, dropped messages, stale output, Shared Chat and malformed input.

This checks the local implementation against documented payloads. Signing in to Twitch, using the real account’s OS vault, receiving live chat, server-side moderation and sending real posts remain unverified. Automated tests must stay offline.

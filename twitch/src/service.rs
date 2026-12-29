//! One cancellable worker per host. Session changes replace the event receiver,
//! so late messages from an old identity cannot reach a new show.
use super::{
    Duration, Event, Fault, Request, Result,
    api::{Api, Delivery, Identity},
    auth::{Tokens, authorize, vault},
    client_id,
    socket::{Seen, Socket},
};
use keyring::Entry;
use std::{
    cell::RefCell,
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tokio::{
    sync::mpsc,
    time::{Instant, sleep, sleep_until},
};

const RETRY: &str = "Reconnecting to Twitch chat. Some messages may be missed.";
const CLOSED: &str = "The Twitch worker stopped. Restart AcroChat.";
const REVOKED: &str = "Twitch access expired or was revoked. Choose Connect Twitch.";
const BUSY: &str = "The Twitch queue is full. Wait a moment and retry.";
const LIFETIME: Duration = Duration::from_secs(6);
type Browser = fn(&str) -> std::io::Result<()>;

enum Control {
    Login { write: bool, restore: bool },
    Cancel,
    Disconnect,
}

// The same engine phase can be paused and reopened. A generation change
// cancels messages queued before a hide, pause or reconnect.
struct Cursor {
    phase: AtomicU64,
    generation: AtomicU64,
}
impl Cursor {
    fn new(phase: u64) -> Self {
        Self {
            phase: AtomicU64::new(phase),
            generation: AtomicU64::new(0),
        }
    }
    fn set(&self, value: u64) {
        if self.phase.swap(value, Ordering::SeqCst) != value {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
    }
    fn notice(&self, phase: u64, text: String) -> Message {
        Message {
            phase,
            text,
            generation: self.generation.load(Ordering::SeqCst),
            created: Instant::now(),
        }
    }
}

struct Message {
    generation: u64,
    created: Instant,
    phase: u64,
    text: String,
}

impl Message {
    fn current(&self, phase: &Cursor) -> bool {
        self.phase != 0
            && self.phase == phase.phase.load(Ordering::SeqCst)
            && self.generation == phase.generation.load(Ordering::SeqCst)
            && self.created.elapsed() < LIFETIME
    }
}

type Command = (Control, mpsc::Sender<Event>);

pub struct Client {
    task: std::io::Result<std::thread::JoinHandle<()>>,
    control: mpsc::Sender<Command>,
    outbound: mpsc::Sender<Message>,
    phase: Arc<Cursor>,
    inbound: Mutex<Option<mpsc::Receiver<Event>>>,
}

impl Default for Client {
    fn default() -> Self {
        Self::new()
    }
}

impl Client {
    /// Inert until Connect or Restore. No network calls on a fresh launch.
    pub fn new() -> Self {
        Self::start(3000, webbrowser::open)
    }

    fn start(port: u16, open: Browser) -> Self {
        let (control, controls) = mpsc::channel(8);
        let (outbound, queue) = mpsc::channel(16);
        let phase = Arc::new(Cursor::new(0));
        let shared = phase.clone();
        let task = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .and_then(|runtime| {
                std::thread::Builder::new()
                    .name("AcroChat twitch".into())
                    .spawn(move || {
                        runtime.block_on(worker(controls, queue, shared, port, open));
                    })
            });
        Self {
            task,
            control,
            outbound,
            phase,
            inbound: Mutex::default(),
        }
    }

    pub fn send(&self, request: Request) -> std::result::Result<(), String> {
        if !self.task.as_ref().is_ok_and(|thread| !thread.is_finished()) {
            return Err(CLOSED.into());
        }
        let mode = match request {
            Request::Connect { write } => Control::Login {
                write,
                restore: false,
            },
            Request::Restore { write } => Control::Login {
                write,
                restore: true,
            },
            Request::Cancel => Control::Cancel,
            Request::Disconnect => Control::Disconnect,
            Request::Phase(phase) => {
                self.phase.set(phase);
                return Ok(());
            }
            Request::Say { phase, text } => {
                if text.trim().is_empty()
                    || text.chars().count() > 500
                    || text.chars().any(char::is_control)
                {
                    return Err("Chat messages must be one line of 1–500 characters.".into());
                }
                let notice = self.phase.notice(phase, text);
                if !notice.current(&self.phase) {
                    return Err("That Twitch message is no longer current.".into());
                }
                return self.outbound.try_send(notice).or(Err(BUSY.into()));
            }
        };
        let (tx, rx) = mpsc::channel(4096);
        let mut events = self.inbound.lock().or(Err(CLOSED))?;
        self.phase.set(0);
        self.control.try_send((mode, tx)).or(Err(BUSY))?;
        *events = Some(rx);
        Ok(())
    }

    pub fn try_recv(&mut self) -> Option<Event> {
        let slots = self.inbound.get_mut().ok()?;
        match slots.as_mut()?.try_recv() {
            Ok(event @ Event::Offline(_)) => {
                *slots = None;
                Some(event)
            }
            Ok(event) => Some(event),
            Err(mpsc::error::TryRecvError::Empty) => None,
            Err(mpsc::error::TryRecvError::Disconnected) => {
                *slots = None;
                Some(Event::Offline(CLOSED.into()))
            }
        }
    }
}

fn explain(error: Fault) -> &'static str {
    match error {
        Fault::Fatal(text) => text,
        Fault::Network => "Could not reach Twitch. Check your connection and reconnect.",
        Fault::Rate(_) => "Twitch rate limit reached. Wait before reconnecting.",
        Fault::Revoked | Fault::Unauthorized => REVOKED,
    }
}

async fn worker(
    mut controls: mpsc::Receiver<Command>,
    mut queue: mpsc::Receiver<Message>,
    phase: Arc<Cursor>,
    port: u16,
    open: Browser,
) {
    let mut command = controls.recv().await;
    while let Some((action, tx)) = command {
        // Dropping the session future closes its sockets and temporary listener.
        let result = tokio::select! {
            biased;
            result=execute(action,&tx,&mut queue,&phase,Platform{port,open:&open,build:Box::new(Api::new),credentials:Box::new(vault)})=>result,
            next=controls.recv()=>{command=next;continue;}
        };
        let _ = tx
            .send(Event::Offline(result.unwrap_or_else(explain).into()))
            .await;
        command = controls.recv().await;
    }
}

type CredentialProvider = Box<dyn FnOnce(&str) -> Result<Entry>>;

struct Platform<'a> {
    port: u16,
    open: &'a dyn Fn(&str) -> std::io::Result<()>,
    build: Box<dyn FnOnce(String) -> Result<Api>>,
    credentials: CredentialProvider,
}

async fn execute(
    action: Control,
    events: &mpsc::Sender<Event>,
    queue: &mut mpsc::Receiver<Message>,
    phase: &Cursor,
    platform: Platform<'_>,
) -> Result<&'static str> {
    let Platform {
        port,
        open,
        build,
        credentials,
    } = platform;
    let client_id = client_id(std::env::var("ACROCHAT_TWITCH_CLIENT_ID").ok());
    match action {
        Control::Cancel => Ok("Twitch sign-in cancelled."),
        Control::Disconnect => credentials(&client_id)
            .and_then(|entry| Tokens::erase(&entry))
            .map(|_| "Disconnected. Saved Twitch credentials removed."),
        Control::Login { restore, write } => {
            events
                .send(Event::Connecting)
                .await
                .or(Err(Fault::Network))?;
            let entry = credentials(&client_id)?;
            let api = build(client_id)?;
            let tokens = if restore {
                Tokens::load(&entry)?
            } else {
                let (code, verifier) =
                    authorize(&api.client_id, write, port, open, super::auth::entropy()).await?;
                api.exchange(&code, &verifier).await?
            };
            let mut session = Session {
                api,
                entry,
                tokens,
                write,
                events,
                phase,
                queue,
            };
            match session.run().await {
                Err(Fault::Revoked | Fault::Unauthorized) => {
                    Tokens::erase(&session.entry).and(Err(Fault::Revoked))
                }
                result => result.map(|_| "Disconnected."),
            }
        }
    }
}

struct Session<'a> {
    api: Api,
    entry: Entry,
    tokens: Tokens,
    write: bool,
    events: &'a mpsc::Sender<Event>,
    phase: &'a Cursor,
    queue: &'a mut mpsc::Receiver<Message>,
}

fn next_delay(elapsed: Duration, previous: u64) -> u64 {
    if elapsed > Duration::from_secs(60) {
        1
    } else {
        (previous * 2).min(30)
    }
}

struct Rate {
    next: Instant,
    recent: VecDeque<(Instant, String)>,
}

impl Rate {
    fn new() -> Self {
        Self {
            next: Instant::now(),
            recent: VecDeque::new(),
        }
    }
    fn allow(&mut self, text: &str) -> bool {
        self.recent
            .retain(|(when, _)| when.elapsed() < Duration::from_secs(15));
        if self.recent.iter().any(|(_, message)| message == text) {
            return false;
        }
        self.recent.push_back((Instant::now(), text.into()));
        self.next = Instant::now() + Duration::from_secs(2);
        true
    }
}

impl Session<'_> {
    // Only this future owns and rotates tokens. Validation and chat sends
    // serialize here while the socket reader continues accepting deliveries.
    async fn check(&mut self, force: bool, expected: Option<&str>) -> Result<Identity> {
        let check = if force {
            Err(Fault::Unauthorized)
        } else {
            self.api.validate(&self.tokens, self.write).await
        };
        let identity = match check {
            Err(Fault::Unauthorized) => {
                self.tokens = self.api.refresh(&self.tokens).await?;
                self.tokens.save(&self.entry)?;
                self.api.validate(&self.tokens, self.write).await?
            }
            result => result?,
        };
        if expected.is_some_and(|id| id != identity.id) {
            return Err(Fault::Revoked);
        }
        Ok(identity)
    }

    // A transient HTTP error does not tell us anything about the WebSocket.
    // Keep reading EventSub while retrying validation. Outbound chat waits for
    // verified credentials and the usual phase/age checks discard stale notices.
    async fn revalidate(&mut self, id: &str, mut force: bool) -> Result<Identity> {
        let mut delay = Duration::from_secs(30);
        loop {
            let wait = match self.check(force, Some(id)).await {
                Err(Fault::Network) => delay,
                Err(Fault::Rate(retry)) => retry,
                other => return other,
            };
            sleep(wait).await;
            // A refresh may already have rotated the saved credential.
            force = false;
            delay = (delay * 2).min(Duration::from_secs(120));
        }
    }

    async fn run(&mut self) -> Result<()> {
        let mut user = self.check(false, None).await?;
        self.tokens.save(&self.entry)?;
        let seen = RefCell::<Seen>::default();
        let mut rate = Rate::new();
        let mut backoff = 1;
        loop {
            let started = Instant::now();
            let failure = match self.link(&mut user, &seen, &mut rate).await {
                Err(error) => error,
                Ok(()) => return Ok(()),
            };
            self.phase.set(0);
            let wait = match failure {
                Fault::Rate(delay) => delay,
                Fault::Network | Fault::Unauthorized => Duration::from_secs(backoff),
                other => return Err(other),
            };
            self.events
                .send(Event::Lost(RETRY.into()))
                .await
                .or(Err(Fault::Network))?;
            sleep(wait).await;
            if failure == Fault::Unauthorized {
                user = self.revalidate(&user.id, true).await?;
            }
            backoff = next_delay(started.elapsed(), backoff);
        }
    }

    async fn link(
        &mut self,
        user: &mut Identity,
        seen: &RefCell<Seen>,
        rate: &mut Rate,
    ) -> Result<()> {
        if Instant::now() >= user.check_at {
            *user = self.check(false, Some(&user.id)).await?;
        }
        let warnings = self
            .api
            .settings(&self.tokens, &user.id, self.write)
            .await?;
        let socket = Socket::open(self.api.websocket.clone()).await?;
        self.api
            .subscribe(&self.tokens, &user.id, &socket.id)
            .await?;
        // Discard anything queued by a prior session before allowing new input.
        while self.queue.try_recv().is_ok() {}
        self.events
            .send(Event::Ready {
                id: user.id.clone(),
                login: user.login.clone(),
                write: self.write,
                warnings,
            })
            .await
            .or(Err(Fault::Network))?;
        let id = user.id.clone();
        let endpoint = self.api.websocket.clone();
        let events = self.events.clone();
        tokio::select! {
            result=socket.listen(&id,&events,seen,&endpoint)=>result,
            result=self.maintain(user,seen,rate)=>result,
        }
    }

    async fn maintain(
        &mut self,
        user: &mut Identity,
        seen: &RefCell<Seen>,
        rate: &mut Rate,
    ) -> Result<()> {
        loop {
            let message = tokio::select! {
                biased;
                _=async { if user.check_at>Instant::now(){sleep_until(user.check_at).await;} }=>{
                    *user=self.revalidate(&user.id, false).await?;
                    continue;
                }
                message=self.queue.recv()=>message,
            };
            let Some(message) = message else {
                return Ok(());
            };
            if !self.write
                || !message.current(self.phase)
                || rate.next >= message.created + LIFETIME
            {
                continue;
            }
            sleep_until(rate.next).await;
            if !message.current(self.phase) || !rate.allow(&message.text) {
                continue;
            }
            seen.borrow_mut().expect_echo(&message.text);
            let result = self
                .api
                .post(&self.tokens, &user.id, &message.text, &|| {
                    message.current(self.phase)
                })
                .await;
            let feedback = match result {
                Ok(Delivery::Sent(id)) => {
                    seen.borrow_mut().mark(&id);
                    continue;
                }
                Ok(Delivery::Skipped(reason)) => reason,
                Err(Fault::Rate(delay)) => {
                    rate.next = Instant::now() + delay;
                    "Twitch rate limit reached. Outdated notices will be discarded."
                }
                Err(Fault::Unauthorized) => {
                    *user = self.revalidate(&user.id, true).await?;
                    "Twitch refreshed sign-in. The last chat message was not sent."
                }
                Err(_) => "Could not verify or send a Twitch message. Check chat access.",
            };
            self.events
                .send(Event::Notice(feedback.into()))
                .await
                .or(Err(Fault::Network))?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::tests::*, socket::tests::*};
    use serde_json::json;
    use tokio::time::timeout;

    fn mock_vault() -> Entry {
        keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
        vault("test").unwrap()
    }

    fn recv(client: &mut Client) -> Event {
        let until = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(event) = client.try_recv() {
                return event;
            }
            assert!(std::time::Instant::now() < until);
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn no_network_until_requested_and_safe_cancellation() {
        assert_eq!(next_delay(Duration::from_secs(61), 10), 1);
        assert_eq!(next_delay(Duration::ZERO, 20), 30);
        let mut idle = Client::default();
        assert!(idle.try_recv().is_none());
        idle.send(Request::Cancel).unwrap();
        assert!(matches!(recv(&mut idle), Event::Offline(_)));
        drop(idle.control);
        idle.task.unwrap().join().unwrap();
        let _entry = mock_vault();
        let mut client = Client::start(0, |_| Ok(()));
        client.send(Request::Restore { write: false }).unwrap();
        assert!(matches!(recv(&mut client), Event::Connecting));
        assert!(matches!(recv(&mut client),Event::Offline(reason) if reason.contains("No saved")));
        client.send(Request::Connect { write: true }).unwrap();
        assert!(matches!(recv(&mut client), Event::Connecting));
        client.send(Request::Cancel).unwrap();
        assert!(matches!(recv(&mut client),Event::Offline(reason) if reason.contains("cancelled")));
        client.send(Request::Disconnect).unwrap();
        assert!(matches!(recv(&mut client),Event::Offline(reason) if reason.contains("removed")));
        assert!(
            client
                .send(Request::Say {
                    phase: 1,
                    text: "inactive".into()
                })
                .is_err()
        );
        client.send(Request::Phase(1)).unwrap();
        assert!(
            client
                .send(Request::Say {
                    phase: 1,
                    text: "bad\nmessage".into()
                })
                .is_err()
        );
        assert!(
            client
                .send(Request::Say {
                    phase: 1,
                    text: "sample".into()
                })
                .is_ok()
        );
        client.task = Err(std::io::Error::other("worker unavailable"));
        assert_eq!(client.send(Request::Cancel), Err(CLOSED.into()));
        let (tx, rx) = mpsc::channel(1);
        drop(tx);
        client.inbound = Mutex::new(Some(rx));
        assert!(matches!(recv(&mut client),Event::Offline(reason) if reason==CLOSED));
        for failure in [
            Fault::Fatal("safe"),
            Fault::Revoked,
            Fault::Network,
            Fault::Rate(LIFETIME),
        ] {
            assert!(!explain(failure).is_empty());
        }
    }

    #[tokio::test]
    async fn serialized_refresh_and_account_continuity() {
        let mut other = identity();
        other["user_id"] = json!("8");
        let rotated = json!({"access_token":"rotated","refresh_token":"replaced"});
        let (api, _rx) = fixtures(vec![
            (401, json!({})),
            (200, rotated),
            (200, identity()),
            (200, other),
        ])
        .await;
        let mut queue = mpsc::channel(1).1;
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &Cursor::new(0),
            events: &mpsc::channel(1).0,
            queue: &mut queue,
        };
        assert_eq!(session.check(false, None).await.unwrap().id, "7");
        assert_eq!(
            Tokens::load(&session.entry).unwrap().refresh_token,
            "replaced"
        );
        assert_eq!(session.check(false, Some("7")).await, Err(Fault::Revoked));
    }

    #[tokio::test]
    async fn live_link_isolated_to_local_fixtures() {
        let mut replies = vec![(200, identity()), (200, chat_settings(false))];
        replies.extend(vec![enabled(); 4]);
        let (mut api, _rx) = fixtures(replies).await;
        let mut revoked = frame("revocation", "3");
        revoked["payload"]["subscription"]["status"] = json!("authorization_revoked");
        api.websocket = server(vec![
            packet(frame("session_welcome", "1")),
            packet(frame("notification", "2")),
            packet(revoked),
        ])
        .await;
        let (events, mut host) = mpsc::channel(8);
        let (queue, mut messages) = mpsc::channel(1);
        queue
            .send(Cursor::new(9).notice(9, "previous match".into()))
            .await
            .unwrap();
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &Cursor::new(0),
            events: &events,
            queue: &mut messages,
        };
        assert_eq!(session.run().await, Err(Fault::Revoked));
        assert!(matches!(
            host.try_recv(),
            Ok(Event::Ready { write: false, .. })
        ));
        assert!(matches!(host.try_recv(), Ok(Event::Chat { .. })));
        drop(queue);
    }

    #[tokio::test]
    async fn account_check_retries_without_ending_a_healthy_session() {
        let (api, requests) =
            fixtures(vec![(503, json!({})), (429, json!({})), (200, identity())]).await;
        let (events, mut host) = mpsc::channel(8);
        let phase = Cursor::new(9);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &phase,
            events: &events,
            queue: &mut mpsc::channel(1).1,
        };
        tokio::time::pause();
        let start = Instant::now();
        let check = session.revalidate("7", false);
        tokio::pin!(check);
        // Step a virtual clock in small increments while the local HTTP fixture
        // services requests. No real account, wall-clock backoff or socket churn.
        loop {
            tokio::select! {
                result=&mut check => {assert_eq!(result.unwrap().id,"7"); break;},
                _=tokio::task::yield_now()=>{
                    tokio::time::advance(Duration::from_millis(5)).await;
                    assert!(start.elapsed() < Duration::from_secs(95));
                }
            }
        }
        assert_eq!(requests.len(), 3);
        assert!(start.elapsed() >= Duration::from_secs(75));
        assert!(host.try_recv().is_err());
        assert_eq!(phase.phase.load(Ordering::SeqCst), 9);
    }

    #[tokio::test]
    async fn retries_clear_stale_output_on_connection_gaps() {
        let (api, _rx) =
            fixtures(vec![(200, identity()), (503, json!({})), (429, json!({}))]).await;
        let (events, mut host) = mpsc::channel(8);
        let phase = Cursor::new(1);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &phase,
            events: &events,
            queue: &mut mpsc::channel(1).1,
        };
        let detect = async {
            for _ in 0..2 {
                assert!(matches!(host.recv().await, Some(Event::Lost(_))));
                assert_eq!(phase.phase.load(Ordering::SeqCst), 0);
            }
        };
        let outcome = timeout(
            Duration::from_secs(5),
            futures_util::future::select(Box::pin(detect), Box::pin(session.run())),
        )
        .await
        .unwrap();
        assert!(matches!(outcome, futures_util::future::Either::Left(_)));
    }

    #[tokio::test(start_paused = true)]
    async fn stale_phase_and_repeat_suppression() {
        let phase = Cursor::new(10);
        let notice = phase.notice(10, "hello".into());
        assert!(notice.current(&phase));
        assert!(!notice.current(&Cursor::new(11)));
        phase.set(0);
        phase.set(10);
        assert!(!notice.current(&phase));
        let notice = phase.notice(10, "new".into());
        let mut rate = Rate::new();
        assert!(rate.allow("hello"));
        assert!(!rate.allow("hello"));
        sleep(Duration::from_secs(16)).await;
        assert!(rate.allow("hello"));
        assert!(!notice.current(&phase));
    }

    #[tokio::test]
    async fn interactive_authorization_with_local_code_and_vault() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpStream,
        };
        for (revoked, rejected) in [(true, false), (false, false), (false, true)] {
            let port = std::net::TcpListener::bind("127.0.0.1:0")
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            let browser = |url: &str| {
                let u = url::Url::parse(url).unwrap();
                let state = u.query_pairs().find(|(key, _)| key == "state").unwrap().1;
                let request = format!(
                    "GET /?state={state}&code=test HTTP/1.1\r\nHost: localhost:3000\r\n\r\n"
                );
                tokio::spawn(async move {
                    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                    stream.write_all(request.as_bytes()).await.unwrap();
                    let mut html = Vec::new();
                    stream.read_to_end(&mut html).await.unwrap();
                    assert!(!html.is_empty());
                });
                Ok(())
            };
            let mut replies = vec![
                (200, serde_json::to_value(tokens()).unwrap()),
                (200, identity()),
                (200, chat_settings(false)),
            ];
            replies.extend(vec![enabled(); 4]);
            if rejected {
                replies = vec![(400, json!({}))];
            }
            let (mut api, _rx) = fixtures(replies).await;
            let mut packets = vec![packet(frame("session_welcome", "1"))];
            let (outgoing, mut queue) = mpsc::channel(4);
            if revoked {
                let mut revoke = frame("revocation", "2");
                revoke["payload"]["subscription"]["status"] = json!("authorization_revoked");
                packets.push(packet(revoke));
            } else {
                drop(outgoing);
            }
            api.websocket = server(packets).await;
            let _entry = mock_vault();
            let (tx, mut rx) = mpsc::channel(8);
            let outcome = execute(
                Control::Login {
                    write: false,
                    restore: false,
                },
                &tx,
                &mut queue,
                &Cursor::new(0),
                Platform {
                    port,
                    open: &browser,
                    build: Box::new(|_| Ok(api)),
                    credentials: Box::new(vault),
                },
            )
            .await;
            if rejected {
                assert!(
                    matches!(outcome,Err(Fault::Fatal(reason)) if reason.contains("Client ID"))
                );
                continue;
            }
            assert_eq!(
                outcome,
                if revoked {
                    Err(Fault::Revoked)
                } else {
                    Ok("Disconnected.")
                }
            );
            assert!(matches!(rx.try_recv(), Ok(Event::Connecting)));
            assert!(matches!(rx.try_recv(), Ok(Event::Ready { .. })));
        }
    }

    #[tokio::test]
    async fn hourly_revalidation_and_outgoing_failure_recovery() {
        for (write, status, expected) in [
            (false, 200, None),
            (true, 200, None),
            (true, 201, Some("Shared Chat")),
            (true, 401, Some("refreshed")),
            (true, 429, Some("limit")),
            (true, 503, Some("verify")),
        ] {
            let mut replies = vec![(200, identity())];
            if write {
                if status == 201 {
                    replies.push((200, json!({"data":[{}]})));
                } else {
                    replies.push((200, json!({"data":[]})));
                    replies.push((
                        status,
                        json!({"data":[{"is_sent":true,"message_id":"mine"}]}),
                    ));
                    if status == 401 {
                        replies.push((200, serde_json::to_value(tokens()).unwrap()));
                        replies.push((200, identity()));
                    }
                }
            }
            let (api, mut requests) = fixtures(replies).await;
            let (tx, mut rx) = mpsc::channel(8);
            let phase = Cursor::new(1);
            let (sender, mut messages) = mpsc::channel(8);
            sender.send(phase.notice(1, "hello".into())).await.unwrap();
            drop(sender);
            let mut session = Session {
                api,
                entry: mock_vault(),
                tokens: tokens(),
                write,
                phase: &phase,
                events: &tx,
                queue: &mut messages,
            };
            let mut user = Identity {
                id: "7".into(),
                login: "host".into(),
                check_at: Instant::now(),
            };
            session
                .maintain(&mut user, &RefCell::default(), &mut Rate::new())
                .await
                .unwrap();
            assert!(requests.try_recv().unwrap().starts_with("GET /validate"));
            assert!(user.check_at > Instant::now());
            if let Some(expected) = expected {
                assert!(matches!(rx.try_recv(),Ok(Event::Notice(note)) if note.contains(expected)));
            } else {
                assert!(rx.try_recv().is_err());
            }
            if !write {
                assert!(requests.try_recv().is_err());
            }
        }
    }

    #[tokio::test]
    async fn expired_credentials_recover_then_recheck_before_link() {
        let mut replies = vec![
            (200, identity()),
            (401, json!({})),
            (200, serde_json::to_value(tokens()).unwrap()),
            (200, identity()),
            (200, chat_settings(false)),
        ];
        replies.extend(vec![enabled(); 4]);
        let (mut api, _rx) = fixtures(replies).await;
        api.websocket = server(vec![packet(frame("session_welcome", "1"))]).await;
        let (events, mut host) = mpsc::channel(8);
        let (sender, mut messages) = mpsc::channel(2);
        drop(sender);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &Cursor::new(0),
            events: &events,
            queue: &mut messages,
        };
        timeout(Duration::from_secs(5), session.run())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(host.try_recv(), Ok(Event::Lost(_))));
        assert!(matches!(host.try_recv(), Ok(Event::Ready { .. })));
        let (api, mut requests) = fixtures(vec![(200, identity()), (403, json!({}))]).await;
        session.api = api;
        let mut expired = Identity {
            id: "7".into(),
            login: "host".into(),
            check_at: Instant::now(),
        };
        assert!(
            session
                .link(&mut expired, &RefCell::default(), &mut Rate::new())
                .await
                .is_err()
        );
        assert!(requests.try_recv().unwrap().starts_with("GET /validate"));
    }

    #[tokio::test]
    async fn duplicate_messages_and_failed_refresh_do_not_reach_chat() {
        let (api, mut requests) = fixtures(vec![(401, json!({}))]).await;
        let (sender, mut queue) = mpsc::channel(2);
        let phase = Cursor::new(1);
        sender.send(phase.notice(1, "repeat".into())).await.unwrap();
        drop(sender);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: true,
            phase: &phase,
            events: &mpsc::channel(1).0,
            queue: &mut queue,
        };
        let mut rate = Rate::new();
        rate.recent.push_back((Instant::now(), "repeat".into()));
        let mut user = Identity {
            id: "7".into(),
            login: "host".into(),
            check_at: Instant::now() + Duration::from_secs(45),
        };
        session
            .maintain(&mut user, &RefCell::default(), &mut rate)
            .await
            .unwrap();
        assert!(requests.try_recv().is_err());
        assert_eq!(session.check(true, None).await, Err(Fault::Revoked));
        assert!(requests.try_recv().unwrap().starts_with("POST /token"));
        assert_eq!(session.run().await, Err(Fault::Network));
    }

    #[test]
    fn unavailable_control_and_damaged_event_queue_are_safe() {
        let mut client = Client::new();
        let (tx, _rx) = mpsc::channel(1);
        let _worker = std::mem::replace(&mut client.control, tx);
        client.send(Request::Cancel).unwrap();
        assert_eq!(client.send(Request::Cancel), Err(BUSY.into()));
        let inbound = &client.inbound;
        let poisoned = std::panic::catch_unwind(|| {
            let _guard = inbound.lock().unwrap();
            panic!("simulate a panic while replacing an event receiver");
        });
        assert!(poisoned.is_err());
        assert_eq!(client.send(Request::Cancel), Err(CLOSED.into()));
        assert!(client.try_recv().is_none());
    }

    fn fail_vault(entry: &Entry) {
        entry
            .get_credential()
            .downcast_ref::<keyring::mock::MockCredential>()
            .unwrap()
            .set_error(keyring::Error::Invalid(
                "credential".into(),
                "unavailable".into(),
            ));
    }

    #[tokio::test]
    async fn session_setup_errors_remain_private() {
        let _entry = mock_vault();
        let (tx, rx) = mpsc::channel(8);
        let failure = |_: &str| Err(std::io::Error::other("not configured"));
        for step in 0..4 {
            let action = Control::Login {
                restore: false,
                write: false,
            };
            let events = if step == 3 {
                mpsc::channel(1).0
            } else {
                tx.clone()
            };
            let provider = Platform {
                port: 0,
                open: &failure,
                credentials: Box::new(move |id| {
                    if step == 0 {
                        Err(Fault::Network)
                    } else {
                        vault(id)
                    }
                }),
                build: Box::new(move |id| {
                    if step == 1 {
                        Err(Fault::Network)
                    } else {
                        Api::new(id)
                    }
                }),
            };
            let error = execute(
                action,
                &events,
                &mut mpsc::channel(1).1,
                &Cursor::new(0),
                provider,
            )
            .await
            .unwrap_err();
            assert!(!explain(error).contains("not configured"));
        }
        drop(rx);
    }

    #[tokio::test]
    async fn vault_failures_and_refresh_validation_fail_closed() {
        let (api, _rx) = fixtures(vec![
            (200, serde_json::to_value(tokens()).unwrap()),
            (200, serde_json::to_value(tokens()).unwrap()),
            (403, json!({})),
            (200, identity()),
            (200, identity()),
            (401, json!({})),
            (401, json!({})),
        ])
        .await;
        let (events, mut host) = mpsc::channel(8);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &Cursor::new(0),
            events: &events,
            queue: &mut mpsc::channel(1).1,
        };
        fail_vault(&session.entry);
        assert!(matches!(
            session.check(true, None).await,
            Err(Fault::Fatal(_))
        ));
        assert!(matches!(
            session.check(true, None).await,
            Err(Fault::Fatal(_))
        ));
        fail_vault(&session.entry);
        assert!(matches!(session.run().await, Err(Fault::Fatal(_))));
        assert_eq!(session.run().await, Err(Fault::Revoked));
        assert!(matches!(host.try_recv(), Ok(Event::Lost(_))));
    }

    #[tokio::test]
    async fn broken_socket_missing_subscription_and_closed_receiver() {
        let mut replies = vec![
            (403, json!({})),
            (200, chat_settings(false)),
            (200, chat_settings(false)),
            (403, json!({})),
            (200, identity()),
            (200, chat_settings(false)),
        ];
        replies.extend(vec![enabled(); 4]);
        let (mut api, _rx) = fixtures(replies).await;
        api.websocket = "invalid".into();
        let (events, host) = mpsc::channel(1);
        drop(host);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: false,
            phase: &Cursor::new(0),
            events: &events,
            queue: &mut mpsc::channel(1).1,
        };
        let mut user = Identity {
            id: "7".into(),
            login: "host".into(),
            check_at: Instant::now(),
        };
        let seen = RefCell::default();
        let mut rate = Rate::new();
        assert!(matches!(
            session.link(&mut user, &seen, &mut rate).await,
            Err(Fault::Fatal(_))
        ));
        user.check_at = Instant::now() + Duration::from_secs(60);
        assert_eq!(
            session.link(&mut user, &seen, &mut rate).await,
            Err(Fault::Network)
        );
        session.api.websocket = server(vec![packet(frame("session_welcome", "1"))]).await;
        assert!(matches!(
            session.link(&mut user, &seen, &mut rate).await,
            Err(Fault::Fatal(_))
        ));
        session.api.websocket = server(vec![packet(frame("session_welcome", "2"))]).await;
        assert_eq!(
            timeout(Duration::from_secs(4), session.run())
                .await
                .unwrap(),
            Err(Fault::Network)
        );
    }

    #[tokio::test]
    async fn terminal_validation_and_delivery_failures() {
        let (api, _rx) = fixtures(vec![
            (401, json!({})),
            (401, json!({})),
            (401, json!({})),
            (401, json!({})),
            (503, json!({})),
        ])
        .await;
        let phase = Cursor::new(10);
        let (sender, mut queue) = mpsc::channel(2);
        for text in ["first", "second"] {
            sender.send(phase.notice(10, text.into())).await.unwrap();
        }
        let (events, host) = mpsc::channel(1);
        drop(host);
        let mut session = Session {
            api,
            entry: mock_vault(),
            tokens: tokens(),
            write: true,
            phase: &phase,
            events: &events,
            queue: &mut queue,
        };
        let mut user = Identity {
            id: "7".into(),
            login: "host".into(),
            check_at: Instant::now(),
        };
        let seen = RefCell::default();
        assert_eq!(
            session.maintain(&mut user, &seen, &mut Rate::new()).await,
            Err(Fault::Revoked)
        );
        user.check_at = Instant::now() + Duration::from_secs(60);
        assert_eq!(
            session.maintain(&mut user, &seen, &mut Rate::new()).await,
            Err(Fault::Revoked)
        );
        assert_eq!(
            session.maintain(&mut user, &seen, &mut Rate::new()).await,
            Err(Fault::Network)
        );
    }
}

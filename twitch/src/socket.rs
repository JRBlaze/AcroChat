//! EventSub transport. A requested handoff keeps reading the old connection
//! until the replacement receives its welcome. A failed socket is a data gap.
use super::{Duration, Event, Fault, Result, api::TYPES};
use futures_util::{StreamExt, future::LocalBoxFuture};
use serde_json::Value;
use std::{
    cell::RefCell,
    collections::{HashSet, VecDeque},
};
use tokio::{
    net::TcpStream,
    sync::mpsc,
    time::{Instant, timeout_at},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};
use url::Url;

type Stream = WebSocketStream<MaybeTlsStream<TcpStream>>;
const CAP: usize = 16_384;
// Twitch can send the keepalive at the very end of its advertised interval.
// Allow bounded transit and scheduler jitter, including on the first heartbeat.
const DELIVERY_GRACE: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REMOVED: Fault =
    Fault::Fatal("A Twitch chat subscription ended. Check for an AcroChat update and reconnect.");

#[derive(Default)]
struct Ids {
    recent: VecDeque<String>,
    index: HashSet<String>,
}
impl Ids {
    fn insert(&mut self, id: &str) -> bool {
        if !self.index.insert(id.to_owned()) {
            return false;
        }
        self.recent.push_back(id.to_owned());
        if self.recent.len() > CAP
            && let Some(old) = self.recent.pop_front()
        {
            self.index.remove(&old);
        }
        true
    }
}

#[derive(Default)]
pub(super) struct Seen {
    deliveries: Ids,
    chats: Ids,
    outgoing: VecDeque<(Instant, String)>,
}
fn required<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or(Fault::Network)
}

// Twitch tags emotes as separate fragments. The command itself is text.
fn emote_only(message: &Value) -> bool {
    let mut has_emote = false;
    if let Some(fragments) = message["fragments"].as_array() {
        for fragment in fragments {
            if fragment["type"] == "emote" {
                has_emote = true;
                continue;
            }
            let value = fragment["text"].as_str().unwrap_or_default().trim();
            if !value.is_empty() && !matches!(value.to_ascii_lowercase().as_str(), "!a" | "!acro") {
                return false;
            }
        }
    }
    has_emote
}

impl Seen {
    pub fn mark(&mut self, id: &str) {
        self.chats.insert(id);
    }
    // If an echo precedes its Helix success response we do not yet have an ID.
    pub fn expect_echo(&mut self, text: &str) {
        if self.outgoing.len() >= 16 {
            self.outgoing.pop_front();
        }
        self.outgoing.push_back((Instant::now(), text.into()));
    }

    fn notification(&mut self, id: &str, frame: &Value) -> Result<Option<Event>> {
        let event = &frame["payload"]["event"];
        let sub = &frame["payload"]["subscription"];
        if event["broadcaster_user_id"] != id
            || event["source_broadcaster_user_id"]
                .as_str()
                .is_some_and(|s| s != id)
        {
            return Ok(None);
        }
        if sub["version"] != "1" {
            return Err(REMOVED);
        }
        let kind = required(sub, "type")?;
        if kind == TYPES[0] {
            let mid = required(event, "message_id")?;
            let user = required(event, "chatter_user_id")?;
            let message = &event["message"];
            let text = message["text"].as_str().ok_or(Fault::Network)?;
            if !text.starts_with('!')
                || !self.chats.insert(mid)
                || (user == id
                    && self
                        .outgoing
                        .iter()
                        .any(|(at, msg)| msg == text && at.elapsed() < Duration::from_secs(15)))
            {
                return Ok(None);
            }
            return Ok(Some(Event::Chat {
                id: user.into(),
                name: required(event, "chatter_user_name")?.into(),
                message_id: mid.into(),
                text: text.into(),
                emote_only: emote_only(message),
            }));
        }
        if kind == TYPES[1] {
            let mid = required(event, "message_id")?;
            self.mark(mid);
            return Ok(Some(Event::Delete(mid.into())));
        }
        if kind == TYPES[2] {
            return Ok(Some(Event::ClearUser(
                required(event, "target_user_id")?.into(),
            )));
        }
        if kind == TYPES[3] {
            return Ok(Some(Event::Clear));
        }
        Ok(None)
    }
}

fn reconnect(url: &str, base: &str) -> Result<String> {
    let target = Url::parse(url).or(Err(Fault::Network))?;
    let trusted = target.scheme() == "wss"
        && target.port().is_none()
        && target.host_str().is_some_and(|s| s.ends_with(".twitch.tv"));
    let local = base.starts_with("ws://127.0.0.1:")
        && url.starts_with("ws://127.0.0.1:")
        && target.host_str() == Some("127.0.0.1");
    if (!trusted && !local)
        || !target.username().is_empty()
        || target.password().is_some()
        || target.fragment().is_some()
    {
        return Err(Fault::Network);
    }
    Ok(url.to_owned())
}

async fn next(stream: &mut Stream) -> Result<Value> {
    loop {
        match stream.next().await {
            Some(Ok(Message::Text(text))) => {
                return serde_json::from_str(&text).or(Err(Fault::Network));
            }
            // Tungstenite queues a pong and flushes on the next read.
            // A ping does not extend the application heartbeat deadline.
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => (),
            _ => return Err(Fault::Network),
        }
    }
}

pub(super) struct Socket {
    stream: Stream,
    pub id: String,
    interval: Duration,
    deadline: Instant,
}

impl Socket {
    pub async fn open(url: String) -> Result<Self> {
        let config = WebSocketConfig::default()
            .max_message_size(Some(262144))
            .max_frame_size(Some(262144));
        let deadline = Instant::now() + CONNECT_TIMEOUT;
        // Connecting and receiving the session welcome share one budget.
        let (stream, welcome) = timeout_at(deadline, async {
            let (mut stream, _) = connect_async_with_config(url, Some(config), false)
                .await
                .or(Err(Fault::Network))?;
            let welcome = next(&mut stream).await?;
            Ok((stream, welcome))
        })
        .await
        .unwrap_or(Err(Fault::Network))?;
        if welcome["metadata"]["message_type"] != "session_welcome" {
            return Err(Fault::Network);
        }
        let session = &welcome["payload"]["session"];
        let interval = Duration::from_secs(
            session["keepalive_timeout_seconds"]
                .as_u64()
                .filter(|n| (1..=600).contains(n))
                .ok_or(Fault::Network)?,
        );
        Ok(Self {
            stream,
            id: required(session, "id")?.to_owned(),
            interval: interval + DELIVERY_GRACE,
            deadline: Instant::now() + interval + DELIVERY_GRACE,
        })
    }

    pub async fn listen(
        mut self,
        id: &str,
        events: &mpsc::Sender<Event>,
        seen: &RefCell<Seen>,
        base: &str,
    ) -> Result<()> {
        let mut handoff: LocalBoxFuture<'_, Result<Self>> = Box::pin(std::future::pending());
        loop {
            let frame = tokio::select! {
                biased;
                replacement=&mut handoff=>{
                    let fresh=replacement?;
                    // The new welcome transfers all subscriptions. Never recreate here.
                    let _=tokio::time::timeout(Duration::from_secs(1),self.stream.close(None)).await;
                    self=fresh;
                    handoff=Box::pin(std::future::pending());
                    continue;
                }
                frame=timeout_at(self.deadline,next(&mut self.stream))=>frame.or(Err(Fault::Network))??,
            };
            let meta = &frame["metadata"];
            let kind = required(meta, "message_type")?;
            if kind == "notification" || kind == "session_keepalive" {
                self.deadline = Instant::now() + self.interval;
            }
            if !seen
                .borrow_mut()
                .deliveries
                .insert(required(meta, "message_id")?)
            {
                continue;
            }
            match kind {
                "notification" => {
                    let event = seen.borrow_mut().notification(id, &frame)?;
                    if let Some(event) = event {
                        events.send(event).await.or(Err(Fault::Network))?;
                    }
                }
                "session_reconnect" => {
                    let url = reconnect(
                        required(&frame["payload"]["session"], "reconnect_url")?,
                        base,
                    )?;
                    // A planned transfer near the old heartbeat deadline still gets
                    // the normal connection budget while we keep reading this socket.
                    self.deadline = self.deadline.max(Instant::now() + CONNECT_TIMEOUT);
                    handoff = Box::pin(Self::open(url));
                }
                "revocation"
                    if frame["payload"]["subscription"]["status"] == "authorization_revoked" =>
                {
                    return Err(Fault::Revoked);
                }
                "revocation" => return Err(REMOVED),
                _ => (),
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use futures_util::SinkExt;
    use serde_json::json;
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_async;

    pub(crate) fn frame(kind: &str, delivery: &str) -> Value {
        json!({"metadata":{"message_type":kind,"message_id":delivery},"payload":{"session":{"id":"sid","keepalive_timeout_seconds":10},"subscription":{"version":"1","type":TYPES[0]},"event":{"broadcaster_user_id":"7","chatter_user_id":"72","chatter_user_name":"Test","message_id":"mid","message":{"text":"!a Test"}}}})
    }
    pub(crate) fn packet(frame: Value) -> Message {
        Message::Text(frame.to_string().into())
    }
    pub(crate) async fn server(frames: Vec<Message>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut socket = accept_async(listener.accept().await.unwrap().0)
                .await
                .unwrap();
            for frame in frames {
                let _ = socket.send(frame).await;
            }
            while let Some(Ok(_)) = socket.next().await {}
        });
        url
    }

    #[test]
    fn chat_and_moderation() {
        let mut seen = Seen::default();
        let mut data = frame("notification", "1");
        let msg = &mut data["payload"]["event"]["message"];
        msg["fragments"] = json!([{"type":"text","text":"!a "},{"type":"emote","text":"Test"}]);
        assert!(matches!(
            seen.notification("7", &data),
            Ok(Some(Event::Chat {
                emote_only: true,
                ..
            }))
        ));
        assert!(seen.notification("7", &data).unwrap().is_none());
        assert!(!emote_only(
            &json!({"fragments":[{"type":"text","text":"!a word "},{"type":"emote"}]})
        ));
        data["payload"]["event"]["message_id"] = json!("2");
        data["payload"]["event"]["source_broadcaster_user_id"] = json!("other");
        assert!(seen.notification("7", &data).unwrap().is_none());
        data["payload"]["event"]["source_broadcaster_user_id"] = json!(null);
        data["payload"]["event"]["chatter_user_id"] = json!("7");
        for _ in 0..20 {
            seen.expect_echo("!a Test");
        }
        assert!(seen.notification("7", &data).unwrap().is_none());
        data["payload"]["event"]["target_user_id"] = json!("72");
        for (key, expected) in [
            (TYPES[1], Some(Event::Delete("2".into()))),
            (TYPES[2], Some(Event::ClearUser("72".into()))),
            (TYPES[3], Some(Event::Clear)),
            ("unknown", None),
        ] {
            data["payload"]["subscription"]["type"] = json!(key);
            assert!(seen.notification("7", &data).unwrap() == expected);
        }
        data["payload"]["subscription"]["version"] = json!("9");
        assert!(matches!(seen.notification("7", &data), Err(REMOVED)));
        for n in 0..=CAP {
            seen.mark(&format!("evict-{n}"));
        }
        assert_eq!(seen.chats.index.len(), CAP);
        assert!(!seen.chats.index.contains("evict-0"));
    }

    #[test]
    fn preserve_trusted_handoff_url() {
        let url = "wss://eventsub.wss.twitch.tv/ws?challenge=raw%2B";
        assert_eq!(reconnect(url, "").unwrap(), url);
        for bad in [
            "ws://eventsub.wss.twitch.tv",
            "wss://not-twitch.tv",
            "wss://x.twitch.tv@outside.example.org",
            "ws://127.0.0.1:3000",
        ] {
            assert!(reconnect(bad, "wss://eventsub.wss.twitch.tv").is_err());
        }
    }

    #[tokio::test]
    async fn planned_handoff_keeps_chat_and_deduplicates() {
        let mut revocation = frame("revocation", "4");
        revocation["payload"]["subscription"]["status"] = json!("authorization_revoked");
        let second = server(vec![
            packet(frame("session_welcome", "w2")),
            packet(frame("session_keepalive", "k")),
            packet(frame("notification", "1")),
            packet(frame("notification", "3")),
            packet(revocation),
        ])
        .await;
        let mut switch = frame("session_reconnect", "2");
        switch["payload"]["session"]["reconnect_url"] = json!(second);
        let original = server(vec![
            packet(frame("session_welcome", "w1")),
            Message::Ping(vec![1].into()),
            Message::Pong(vec![1].into()),
            packet(frame("notification", "1")),
            packet(switch),
        ])
        .await;
        let socket = Socket::open(original.clone()).await.unwrap();
        assert_eq!(socket.id, "sid");
        let (tx, mut rx) = mpsc::channel(8);
        let result = socket
            .listen("7", &tx, &RefCell::default(), &original)
            .await;
        assert_eq!(result, Err(Fault::Revoked));
        assert!(matches!(rx.try_recv(), Ok(Event::Chat { .. })));
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn unexpected_close_bad_welcome_and_revocation() {
        let url = server(vec![packet(frame("notification", "1"))]).await;
        assert!(matches!(Socket::open(url).await, Err(Fault::Network)));
        let mut bad = frame("session_reconnect", "invalid");
        bad["payload"]["session"]["reconnect_url"] = json!("ws://outside.example.org");
        for (message, error) in [
            (packet(bad), Fault::Network),
            (Message::Close(None), Fault::Network),
            (packet(frame("revocation", "4")), REMOVED),
        ] {
            let url = server(vec![packet(frame("session_welcome", "w")), message]).await;
            let socket = Socket::open(url).await.unwrap();
            assert_eq!(
                socket
                    .listen("7", &mpsc::channel(1).0, &RefCell::default(), "")
                    .await,
                Err(error)
            );
        }
    }

    #[tokio::test]
    async fn quiet_chat_tolerates_delayed_heartbeats_and_other_broadcaster_activity() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (client, mut peer) = tokio::join!(Socket::open(url.clone()), async {
            let mut peer = accept_async(listener.accept().await.unwrap().0)
                .await
                .unwrap();
            peer.send(packet(frame("session_welcome", "welcome")))
                .await
                .unwrap();
            peer
        });
        let socket = client.unwrap();
        let seen = RefCell::default();
        let (tx, mut rx) = mpsc::channel(8);
        tokio::time::pause();
        let read = socket.listen("7", &tx, &seen, &url);
        tokio::pin!(read);
        // No AcroChat commands for several heartbeat windows. Include late
        // keepalives and ordinary chat from another broadcaster client.
        for (n, kind) in [
            "session_keepalive",
            "session_keepalive",
            "notification",
            "notification",
            "notification",
        ]
        .into_iter()
        .enumerate()
        {
            tokio::time::advance(Duration::from_secs(12)).await;
            let mut event = frame(kind, &n.to_string());
            if n == 2 || n == 3 {
                event["payload"]["event"]["chatter_user_id"] = json!("7");
                event["payload"]["event"]["message"]["text"] =
                    json!(if n == 2 { "Hello stream" } else { "" });
            }
            peer.send(packet(event)).await.unwrap();
            let mut attempts = 0;
            while seen.borrow().deliveries.index.len() <= n {
                assert!(futures_util::poll!(&mut read).is_pending());
                tokio::task::yield_now().await;
                attempts += 1;
                assert!(attempts < 10000, "fixture did not receive delivery {n}");
            }
        }
        assert!(matches!(rx.try_recv(), Ok(Event::Chat { .. })));
        assert!(rx.try_recv().is_err());
        tokio::time::advance(Duration::from_secs(16)).await;
        assert_eq!(read.await, Err(Fault::Network));
    }

    #[tokio::test]
    async fn missing_keepalive_stops_the_session() {
        let url = server(vec![packet(frame("session_welcome", "w"))]).await;
        let mut socket = Socket::open(url).await.unwrap();
        socket.deadline = Instant::now();
        assert_eq!(
            socket
                .listen("7", &mpsc::channel(1).0, &RefCell::default(), "")
                .await,
            Err(Fault::Network)
        );
    }

    #[tokio::test]
    async fn missing_welcome_data_and_connect_deadline() {
        for key in ["id", "keepalive_timeout_seconds"] {
            let mut welcome = frame("session_welcome", "welcome");
            welcome["payload"]["session"][key] = Value::Null;
            assert!(matches!(
                Socket::open(server(vec![packet(welcome)]).await).await,
                Err(Fault::Network)
            ));
        }
        assert!(matches!(
            Socket::open("bad url".into()).await,
            Err(Fault::Network)
        ));
        assert!(matches!(
            Socket::open(server(vec![Message::Close(None)]).await).await,
            Err(Fault::Network)
        ));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::time::pause();
        let connect = Socket::open(format!("ws://{addr}"));
        let response = tokio::join!(connect, async {
            let _socket = listener.accept().await.unwrap();
            tokio::time::advance(Duration::from_secs(11)).await;
        });
        assert!(matches!(response.0, Err(Fault::Network)));
    }

    #[tokio::test]
    async fn incomplete_chat_or_failed_handoff_is_a_gap() {
        let invalid = server(vec![packet(frame("notification", "bad"))]).await;
        let mut takeover = frame("session_reconnect", "switch");
        takeover["payload"]["session"]["reconnect_url"] = json!(invalid);
        let mut packets = vec![
            takeover,
            frame("session_reconnect", "missing"),
            frame("notification", "receiver_gone"),
        ];
        for key in ["message_type", "message_id"] {
            let mut broken = frame("notification", "incomplete");
            broken["metadata"][key] = Value::Null;
            packets.push(broken);
        }
        for (kind, field) in [
            (0, "/subscription/type"),
            (0, "/event/message_id"),
            (0, "/event/chatter_user_id"),
            (0, "/event/message/text"),
            (0, "/event/chatter_user_name"),
            (1, "/event/message_id"),
            (2, "/event/target_user_id"),
        ] {
            let mut broken = frame("notification", "incomplete");
            broken["payload"]["subscription"]["type"] = json!(TYPES[kind]);
            broken["payload"]["event"]["target_user_id"] = json!("72");
            *broken["payload"].pointer_mut(field).unwrap() = Value::Null;
            packets.push(broken);
        }
        for message in packets {
            let url = server(vec![packet(frame("session_welcome", "w")), packet(message)]).await;
            let socket = Socket::open(url.clone()).await.unwrap();
            let (tx, rx) = mpsc::channel(1);
            drop(rx);
            assert_eq!(
                socket.listen("7", &tx, &RefCell::default(), &url).await,
                Err(Fault::Network)
            );
        }
        assert_eq!(reconnect("invalid-address", ""), Err(Fault::Network));
    }
}

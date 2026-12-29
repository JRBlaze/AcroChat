//! Installed chatbot API. No app access token, moderator scopes or channel writes.
use super::{Duration, Fault, REDIRECT, Result, auth::Tokens};
use reqwest::{Client, RequestBuilder, header::HeaderMap, redirect::Policy};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::time::Instant;

pub(super) const TYPES: [&str; 4] = [
    "channel.chat.message",
    "channel.chat.message_delete",
    "channel.chat.clear_user_messages",
    "channel.chat.clear",
];
pub(super) const SHARED: &str = "Shared Chat is active. AcroChat will not send messages.";
const REJECTED: Fault = Fault::Fatal(
    "Twitch rejected sign-in. Verify the public Client ID in the existing console and reconnect.",
);
const PERMISSION: Fault =
    Fault::Fatal("Twitch denied chat access. Reconnect and check your permissions.");

pub(super) struct Api {
    client: Client,
    pub client_id: String,
    oauth: String,
    helix: String,
    pub websocket: String,
}

#[derive(PartialEq, Eq, Debug)]
pub(super) struct Identity {
    pub id: String,
    pub login: String,
    pub check_at: Instant,
}

pub(super) enum Delivery {
    Sent(String),
    Skipped(&'static str),
}

fn retry_after(headers: &HeaderMap) -> Duration {
    let number = |name: &str| headers.get(name)?.to_str().ok()?.parse::<u64>().ok();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let wait = number("ratelimit-reset")
        .map(|reset| reset.saturating_sub(now).saturating_add(1))
        .unwrap_or_default();
    Duration::from_secs(
        number("retry-after")
            .unwrap_or_default()
            .max(wait)
            .clamp(30, 86_400),
    )
}

async fn fetch(request: RequestBuilder, bad: Fault) -> Result<Value> {
    let response = request.send().await.or(Err(Fault::Network))?;
    match response.status().as_u16() {
        200..=299 => response.json().await.or(Err(Fault::Network)),
        401 => Err(Fault::Unauthorized),
        403 => Err(PERMISSION),
        429 => Err(Fault::Rate(retry_after(response.headers()))),
        400..=499 => Err(bad),
        _ => Err(Fault::Network),
    }
}

fn field<'a>(object: &'a Value, name: &str) -> Result<&'a str> {
    object[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(Fault::Network)
}

impl Api {
    pub fn new(client_id: String) -> Result<Self> {
        Client::builder()
            .timeout(Duration::from_secs(8))
            .redirect(Policy::none())
            .build()
            .map(|client| Self {
                client,
                client_id,
                oauth: "https://id.twitch.tv/oauth2".into(),
                helix: "https://api.twitch.tv/helix".into(),
                websocket: "wss://eventsub.wss.twitch.tv/ws?keepalive_timeout_seconds=15".into(),
            })
            .or(Err(Fault::Network))
    }

    async fn token(&self, form: &[(&str, &str)], bad: Fault) -> Result<Tokens> {
        let request = self.client.post(format!("{}/token", self.oauth)).form(form);
        let data = match fetch(request, bad).await {
            Err(Fault::Unauthorized) => return Err(bad),
            result => result?,
        };
        Ok(Tokens {
            access_token: field(&data, "access_token")?.into(),
            refresh_token: field(&data, "refresh_token")?.into(),
        })
    }

    pub async fn exchange(&self, code: &str, verifier: &str) -> Result<Tokens> {
        self.token(
            &[
                ("client_id", &self.client_id),
                ("code", code),
                ("code_verifier", verifier),
                ("grant_type", "authorization_code"),
                ("redirect_uri", REDIRECT),
            ],
            REJECTED,
        )
        .await
    }

    pub async fn refresh(&self, tokens: &Tokens) -> Result<Tokens> {
        self.token(
            &[
                ("client_id", &self.client_id),
                ("refresh_token", &tokens.refresh_token),
                ("grant_type", "refresh_token"),
            ],
            Fault::Revoked,
        )
        .await
    }

    pub async fn validate(&self, tokens: &Tokens, write: bool) -> Result<Identity> {
        let response = fetch(
            self.client
                .get(format!("{}/validate", self.oauth))
                .bearer_auth(&tokens.access_token),
            REJECTED,
        )
        .await?;
        let scopes = response["scopes"].as_array().ok_or(PERMISSION)?;
        if response["client_id"] != self.client_id
            || !scopes.iter().any(|s| s == "user:read:chat")
            || (write && !scopes.iter().any(|s| s == "user:write:chat"))
        {
            return Err(PERMISSION);
        }
        let expires = response["expires_in"].as_u64().ok_or(Fault::Network)?;
        if expires < 1 {
            return Err(Fault::Unauthorized);
        }
        Ok(Identity {
            id: field(&response, "user_id")?.to_owned(),
            login: field(&response, "login")?.to_owned(),
            check_at: Instant::now() + Duration::from_secs(expires.min(3500)),
        })
    }

    fn helix(&self, tokens: &Tokens, endpoint: &str, post: bool) -> RequestBuilder {
        let url = format!("{}/{}", self.helix, endpoint);
        let request = if post {
            self.client.post(url)
        } else {
            self.client.get(url)
        };
        request
            .bearer_auth(&tokens.access_token)
            .header("Client-Id", &self.client_id)
    }

    async fn shared(&self, tokens: &Tokens, id: &str) -> Result<bool> {
        let request = self
            .helix(tokens, "shared_chat/session", false)
            .query(&[("broadcaster_id", id)]);
        let body = fetch(request, PERMISSION).await?;
        Ok(!body["data"].as_array().ok_or(Fault::Network)?.is_empty())
    }

    pub async fn settings(&self, tokens: &Tokens, id: &str, write: bool) -> Result<Vec<String>> {
        let request = self
            .helix(tokens, "chat/settings", false)
            .query(&[("broadcaster_id", id)]);
        let body = fetch(request, PERMISSION).await?;
        let mut warnings = Vec::new();
        for (key, label) in [
            ("emote_mode", "Emote-only mode blocks commands."),
            ("follower_mode", "Only followers may play."),
            ("subscriber_mode", "Only subscribers may play."),
            ("slow_mode", "Slow mode can delay revisions and votes."),
            ("unique_chat_mode", "Unique Chat may block repeated votes."),
        ] {
            if body["data"][0][key].as_bool().ok_or(Fault::Network)? {
                warnings.push(label.into());
            }
        }
        if write && self.shared(tokens, id).await? {
            warnings.push(SHARED.into());
        }
        Ok(warnings)
    }

    pub async fn subscribe(&self, tokens: &Tokens, id: &str, session: &str) -> Result<()> {
        for kind in TYPES {
            let request = self
                .helix(tokens, "eventsub/subscriptions", true)
                .json(&json!({
                    "type":kind, "version":"1",
                    "condition":{"broadcaster_user_id":id,"user_id":id},
                    "transport":{"method":"websocket","session_id":session}
                }));
            let response = fetch(request, PERMISSION).await?;
            if response["data"][0]["status"] != "enabled" {
                return Err(PERMISSION);
            }
        }
        Ok(())
    }

    // A user token cannot set for_source_only. Require a positive check for an
    // empty Shared Chat session immediately before every message.
    pub async fn post(
        &self,
        tokens: &Tokens,
        id: &str,
        text: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Delivery> {
        if self.shared(tokens, id).await? {
            return Ok(Delivery::Skipped(SHARED));
        }
        if !current() {
            return Ok(Delivery::Skipped("Skipped an outdated Twitch message."));
        }
        let request = self.helix(tokens, "chat/messages", true).json(&json!({
            "broadcaster_id":id,"sender_id":id,"message":text
        }));
        let data = fetch(request, Fault::Fatal("Twitch rejected the chat message.")).await?;
        let result = &data["data"][0];
        if result["is_sent"] == true {
            return Ok(Delivery::Sent(field(result, "message_id")?.into()));
        }
        Ok(Delivery::Skipped(
            match result["drop_reason"]["code"].as_str() {
                Some("emote_only_mode") => "Emote-only mode blocked this message.",
                Some("slow_mode" | "rate_limit_exceeded") => "Twitch slowed this chat message.",
                Some("automod_held" | "msg_rejected") => "Twitch moderation blocked this message.",
                _ => "Twitch dropped the chat message. Check channel settings.",
            },
        ))
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::mpsc,
    };

    // Response bodies and the endpoint are constructed locally. No external
    // service, credential, account or real broadcaster is used.
    pub(crate) async fn fixtures(responses: Vec<(u16, Value)>) -> (Api, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel(128);
        tokio::spawn(async move {
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut bytes = Vec::new();
                loop {
                    let mut buffer = [0; 32];
                    let read = stream.read(&mut buffer).await.unwrap();
                    assert_ne!(read, 0);
                    bytes.extend_from_slice(&buffer[..read]);
                    let text = String::from_utf8_lossy(&bytes);
                    if let Some((headers, content)) = text.split_once("\r\n\r\n") {
                        let len = headers
                            .lines()
                            .find_map(|s| s.strip_prefix("content-length: "))
                            .unwrap_or("0")
                            .parse::<usize>()
                            .unwrap();
                        if content.len() >= len {
                            break;
                        }
                    }
                }
                let _ = tx.send(String::from_utf8(bytes).unwrap()).await;
                let reply = format!(
                    "HTTP/1.1 {status} Test\r\nConnection: close\r\nContent-type: application/json\r\nRetry-After: 45\r\n\r\n{body}"
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        let mut api = Api::new("test".into()).unwrap();
        api.oauth = base.clone();
        api.helix = base;
        api.websocket = "ws://127.0.0.1:1".into();
        (api, rx)
    }

    pub(crate) fn tokens() -> Tokens {
        Tokens {
            access_token: "sample".into(),
            refresh_token: "rotated+token".into(),
        }
    }
    pub(crate) fn identity() -> Value {
        json!({"client_id":"test","user_id":"7","login":"host","expires_in":7200,"scopes":["user:read:chat","user:write:chat"]})
    }
    pub(crate) fn chat_settings(on: bool) -> Value {
        json!({"data":[{"emote_mode":on,"subscriber_mode":on,"follower_mode":on,"slow_mode":on,"unique_chat_mode":on}]})
    }
    pub(crate) fn enabled() -> (u16, Value) {
        (202, json!({"data":[{"status":"enabled"}]}))
    }

    #[tokio::test]
    async fn exact_pkce_and_rotation() {
        let pair = serde_json::to_value(tokens()).unwrap();
        let (api, mut requests) = fixtures(vec![
            (200, pair.clone()),
            (200, pair),
            (400, json!({})),
            (401, json!({})),
        ])
        .await;
        let old = api.exchange("code", "verifier").await.unwrap();
        let posted = requests.recv().await.unwrap();
        assert!(
            posted.contains("redirect_uri=http%3A%2F%2Flocalhost%3A3000")
                && posted.ends_with("3000")
        );
        assert!(posted.contains("code_verifier=verifier") && !posted.contains("client_secret"));
        let _ = api.refresh(&old).await.unwrap();
        let posted = requests.recv().await.unwrap();
        assert!(
            posted.contains("refresh_token=rotated%2Btoken") && !posted.contains("client_secret")
        );
        for _ in 0..2 {
            assert!(matches!(api.refresh(&old).await, Err(Fault::Revoked)));
        }
    }

    #[tokio::test]
    async fn validate_identity_and_scope_before_subscribing() {
        let mut expired = identity();
        expired["expires_in"] = json!(0);
        let mut read = identity();
        read["scopes"] = json!(["user:read:chat"]);
        let mut wrong = identity();
        wrong["client_id"] = json!("other");
        let (api, _rx) = fixtures(vec![
            (200, identity()),
            (200, read.clone()),
            (200, read),
            (200, wrong),
            (200, expired),
            (401, json!({})),
            (403, json!({})),
            (429, json!({})),
            (503, json!({})),
        ])
        .await;
        let user = api.validate(&tokens(), true).await.unwrap();
        assert_eq!(user.id, "7");
        assert!(user.check_at <= Instant::now() + Duration::from_secs(3600));
        assert_eq!(api.validate(&tokens(), false).await.unwrap().login, "host");
        for fault in [
            PERMISSION,
            PERMISSION,
            Fault::Unauthorized,
            Fault::Unauthorized,
            PERMISSION,
            Fault::Rate(Duration::from_secs(45)),
            Fault::Network,
        ] {
            assert_eq!(api.validate(&tokens(), true).await, Err(fault));
        }
        let mut headers = HeaderMap::new();
        headers.insert(
            "retry-after",
            reqwest::header::HeaderValue::from_bytes(&[0xff]).unwrap(),
        );
        headers.insert("ratelimit-reset", "1".parse().unwrap());
        assert_eq!(retry_after(&headers), Duration::from_secs(30));
    }

    #[tokio::test]
    async fn v1_for_broadcaster_only_and_settings_read_only() {
        let mut replies = vec![
            (200, chat_settings(true)),
            (200, json!({"data":[{}]})),
            (200, chat_settings(false)),
        ];
        replies.extend(vec![enabled(); 4]);
        replies.push((202, json!({"data":[{"status":"disabled"}]})));
        let (api, mut requests) = fixtures(replies).await;
        assert_eq!(api.settings(&tokens(), "7", true).await.unwrap().len(), 6);
        assert!(
            api.settings(&tokens(), "7", false)
                .await
                .unwrap()
                .is_empty()
        );
        for _ in 0..3 {
            assert!(requests.recv().await.unwrap().starts_with("GET "));
        }
        api.subscribe(&tokens(), "7", "abc").await.unwrap();
        for kind in TYPES {
            let received = requests.recv().await.unwrap();
            let request: Value =
                serde_json::from_str(received.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(request["type"], kind);
            assert_eq!(request["version"], "1");
            assert_eq!(
                request["condition"],
                json!({"broadcaster_user_id":"7","user_id":"7"})
            );
            assert_eq!(
                request["transport"],
                json!({"method":"websocket","session_id":"abc"})
            );
        }
        assert_eq!(api.subscribe(&tokens(), "7", "def").await, Err(PERMISSION));
    }

    #[tokio::test]
    async fn shared_stale_dropped_and_successful_messages() {
        let empty = (200, json!({"data":[]}));
        let mut replies = vec![(200, json!({"data":[{}]})), empty.clone()];
        for code in ["emote_only_mode", "slow_mode", "automod_held", "other"] {
            replies.push(empty.clone());
            replies.push((
                200,
                json!({"data":[{"is_sent":false,"drop_reason":{"code":code,"message":"private"}}]}),
            ));
        }
        replies.extend([
            empty,
            (200, json!({"data":[{"is_sent":true,"message_id":"echo"}]})),
        ]);
        let (api, mut requests) = fixtures(replies).await;
        for valid in [true, false, true, true, true, true] {
            let result = api.post(&tokens(), "7", "sample", &|| valid).await.unwrap();
            assert!(matches!(result,Delivery::Skipped(reason) if !reason.contains("private")));
        }
        let delivered = api.post(&tokens(), "7", "sample", &|| true).await.unwrap();
        assert!(matches!(delivered,Delivery::Sent(id) if id=="echo"));
        let mut posts = 0;
        while let Some(req) = requests.recv().await {
            if req.starts_with("POST ") {
                posts += 1;
                assert!(!req.contains("for_source_only"));
                assert!(req.contains("\"message\":\"sample\""));
            }
        }
        assert_eq!(posts, 5);
    }

    #[tokio::test]
    async fn malformed_responses_do_not_authorize_or_send() {
        let mut replies = vec![(200, json!({})), (200, json!({"access_token":"test"}))];
        for key in ["scopes", "user_id", "login", "expires_in"] {
            let mut invalid = identity();
            invalid[key] = Value::Null;
            replies.push((200, invalid));
        }
        replies.extend([
            (200, json!({})),
            (200, chat_settings(false)),
            (403, json!({})),
            (200, json!({})),
            (403, json!({})),
            (200, json!({"data":[]})),
            (200, json!({"data":[{"is_sent":true}]})),
            (403, json!({})),
        ]);
        let (api, mut requests) = fixtures(replies).await;
        for _ in 0..2 {
            assert!(api.exchange("code", "test").await.is_err());
        }
        for _ in 0..4 {
            assert!(api.validate(&tokens(), true).await.is_err());
        }
        for _ in 0..2 {
            assert!(api.settings(&tokens(), "7", true).await.is_err());
        }
        for _ in 0..3 {
            assert!(api.post(&tokens(), "7", "never", &|| true).await.is_err());
        }
        assert!(api.subscribe(&tokens(), "7", "test").await.is_err());
        assert_eq!(api.validate(&tokens(), false).await, Err(Fault::Network));
        let mut posts = 0;
        while let Some(request) = requests.recv().await {
            posts += usize::from(request.starts_with("POST /chat/messages"));
        }
        assert_eq!(posts, 1);
    }
}

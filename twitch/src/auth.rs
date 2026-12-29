//! PKCE, single-use browser callback and native token store.
use super::{Duration, Fault, REDIRECT, Result};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use keyring::{Entry, Error};
use rand::{TryRngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::form_urlencoded::Serializer;

const VAULT: Fault = Fault::Fatal("Check your OS credential vault, then reconnect Twitch.");
const NO_TOKEN: Fault = Fault::Fatal("No saved Twitch sign-in. Choose Connect Twitch.");
const PORT: Fault = Fault::Fatal(
    "AcroChat needs localhost port 3000 for Twitch. Close the other app using it, then retry.",
);
const STATE: Fault =
    Fault::Fatal("Twitch sign-in did not match this request. Close the sign-in tab and try again.");
const DENIED: Fault = Fault::Fatal("Twitch did not grant permission. Reconnect to try again.");
const TIMEOUT: Fault = Fault::Fatal("Twitch sign-in expired. Choose Connect Twitch to try again.");
const BROWSER: Fault = Fault::Fatal(
    "Could not launch your default browser. Check your browser settings and try again.",
);

#[derive(Deserialize, Serialize)]
pub(super) struct Tokens {
    pub access_token: String,
    pub refresh_token: String,
}

impl Tokens {
    pub fn load(entry: &Entry) -> Result<Self> {
        let encoded = match entry.get_password() {
            Err(Error::NoEntry) => return Err(NO_TOKEN),
            result => result.or(Err(VAULT))?,
        };
        serde_json::from_str(&encoded).or(Err(VAULT))
    }

    pub fn save(&self, entry: &Entry) -> Result<()> {
        entry
            .set_password(&serde_json::json!(self).to_string())
            .or(Err(VAULT))
    }

    pub fn erase(entry: &Entry) -> Result<()> {
        match entry.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(VAULT),
        }
    }
}

pub(super) fn vault(client_id: &str) -> Result<Entry> {
    Entry::new("AcroChat.Twitch", client_id).or(Err(VAULT))
}

/// Request independent 256-bit verifier and state values in one OS call.
pub(super) fn entropy() -> Result<[u8; 64]> {
    let mut bytes = [0; 64];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map(|_| bytes)
        .or(Err(Fault::Fatal(
            "Secure sign-in unavailable. Restart AcroChat.",
        )))
}

struct Challenge {
    authorize: String,
    state: String,
    verifier: String,
}

impl Challenge {
    fn new(client_id: &str, write: bool, seed: [u8; 64]) -> Self {
        let verifier = URL_SAFE_NO_PAD.encode(&seed[..32]);
        let state = URL_SAFE_NO_PAD.encode(&seed[32..]);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let scope = if write {
            "user:read:chat user:write:chat"
        } else {
            "user:read:chat"
        };
        let query = Serializer::new(String::new())
            .extend_pairs([
                ("client_id", client_id),
                ("redirect_uri", REDIRECT),
                ("response_type", "code"),
                ("scope", scope),
                ("state", &state),
                ("code_challenge", &challenge),
                ("code_challenge_method", "S256"),
                ("force_verify", "true"),
            ])
            .finish();
        Self {
            authorize: format!("https://id.twitch.tv/oauth2/authorize?{query}"),
            state,
            verifier,
        }
    }

    // Ignore preconnects, unrelated local requests and favicon fetches.
    fn callback(&self, request: &[u8]) -> Option<Result<String>> {
        let mut headers = [httparse::EMPTY_HEADER; 48];
        let mut req = httparse::Request::new(&mut headers);
        if !req.parse(request).ok()?.is_complete() || req.method != Some("GET") {
            return None;
        }
        let mut host = req
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case("Host"));
        if !host.next()?.value.eq_ignore_ascii_case(b"localhost:3000") || host.next().is_some() {
            return None;
        }
        let query = req.path.and_then(|s| s.strip_prefix("/?"))?;
        let mut state = None;
        let mut code = None;
        let mut denied = false;
        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
            match key.as_ref() {
                "state" if state.is_none() => state = Some(value),
                "code" if code.is_none() => code = Some(value),
                "error" => denied = true,
                "state" | "code" => return Some(Err(STATE)),
                _ => (),
            }
        }
        if state.as_deref() != Some(&self.state) {
            return Some(Err(STATE));
        }
        Some(if denied {
            Err(DENIED)
        } else {
            code.filter(|v| !v.is_empty())
                .map(|v| v.into_owned())
                .ok_or(DENIED)
        })
    }

    async fn read(&self, mut socket: TcpStream) -> Option<Result<String>> {
        let mut request = [0; 8192];
        let mut len = 0;
        loop {
            let count = socket.read(&mut request[len..]).await.unwrap_or_default();
            if count == 0 {
                return None;
            }
            len += count;
            if request[..len].windows(4).any(|s| s == b"\r\n\r\n") {
                break;
            }
        }
        let result = self.callback(&request[..len]);
        if result.is_some() {
            // The response is constant. No query fields, including errors, are echoed.
            let _ = socket.write_all(browser_page().as_bytes()).await;
        }
        result
    }

    async fn receive(
        &self,
        connection: std::io::Result<(TcpStream, std::net::SocketAddr)>,
    ) -> Result<Option<String>> {
        let (socket, _) = connection.or(Err(PORT))?;
        timeout(Duration::from_secs(3), self.read(socket))
            .await
            .ok()
            .flatten()
            .transpose()
    }

    async fn wait(self, v4: TcpListener, v6: TcpListener) -> Result<(String, String)> {
        loop {
            let connection = tokio::select! {
                result=v4.accept()=>result,
                result=v6.accept()=>result,
            };
            if let Some(code) = self.receive(connection).await? {
                return Ok((code, self.verifier));
            }
        }
    }
}

fn browser_page() -> String {
    let reset = "history.replaceState(null,'','/')";
    let hash = STANDARD.encode(Sha256::digest(reset.as_bytes()));
    let font = STANDARD.encode(include_bytes!("../../src/AtkinsonHyperlegibleNext.ttf"));
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-{hash}'\r\n\r\n\
      <!doctype html><html lang=en><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>AcroChat</title><script>{reset}</script>\
      <style>@font-face{{font-family:Atkinson;src:url(data:font/ttf;base64,{font})}}\
      body{{margin:10vh 8vw;font:500 1.2rem Atkinson,sans-serif;background:#11172b;color:#fff6dc}}h1{{color:#61e6be}}</style>\
      <h1>AcroChat</h1><p>Return to AcroChat to check your sign-in. You can close this tab.</p></html>"
    )
}

pub(super) async fn authorize(
    client_id: &str,
    write: bool,
    port: u16,
    open: &dyn Fn(&str) -> std::io::Result<()>,
    seed: Result<[u8; 64]>,
) -> Result<(String, String)> {
    let v4 = TcpListener::bind(("127.0.0.1", port)).await.or(Err(PORT))?;
    let v6 = TcpListener::bind(("::1", port)).await.or(Err(PORT))?;
    let flow = Challenge::new(client_id, write, seed?);
    open(flow.authorize.as_str()).or(Err(BROWSER))?;
    timeout(Duration::from_secs(300), flow.wait(v4, v6))
        .await
        .or(Err(TIMEOUT))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tokens_survive_rotation_and_can_be_removed() {
        keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
        let entry = vault("Test").unwrap();
        assert!(matches!(Tokens::load(&entry), Err(NO_TOKEN)));
        let mut tokens = Tokens {
            access_token: "a".into(),
            refresh_token: "r".into(),
        };
        tokens.save(&entry).unwrap();
        tokens.refresh_token.push('2');
        tokens.save(&entry).unwrap();
        assert_eq!(Tokens::load(&entry).unwrap().refresh_token, "r2");
        let mock = entry
            .get_credential()
            .downcast_ref::<keyring::mock::MockCredential>()
            .unwrap();
        mock.set_error(Error::Invalid("secret".into(), "private".into()));
        assert!(matches!(Tokens::load(&entry), Err(VAULT)));
        mock.set_error(Error::Invalid("private".into(), "failure".into()));
        assert_eq!(Tokens::erase(&entry), Err(VAULT));
        Tokens::erase(&entry).unwrap();
        Tokens::erase(&entry).unwrap();
        assert!(Tokens::load(&entry).is_err());
    }

    #[test]
    fn requests_are_one_time_and_minimally_scoped() {
        let f = Challenge::new("id", false, entropy().unwrap());
        let other = Challenge::new("id", true, entropy().unwrap());
        assert_ne!(f.state, other.state);
        assert_ne!(f.verifier, other.verifier);
        assert_eq!(f.verifier.len(), 43);
        for (flow, scope) in [
            (&f, "user:read:chat"),
            (&other, "user:read:chat user:write:chat"),
        ] {
            let url = url::Url::parse(&flow.authorize).unwrap();
            let params: std::collections::HashMap<_, _> = url.query_pairs().collect();
            assert_eq!(params["scope"], scope);
            assert_eq!(params["redirect_uri"], REDIRECT);
            assert_eq!(params["code_challenge_method"], "S256");
            assert_eq!(
                params["code_challenge"],
                URL_SAFE_NO_PAD.encode(Sha256::digest(flow.verifier.as_bytes()))
            );
            assert!(!flow.authorize.as_str().contains(&flow.verifier));
            assert!(!params.contains_key("client_secret"));
        }
        let query = |q: &str| {
            f.callback(format!("GET /?{q} HTTP/1.1\r\nHost: localhost:3000\r\n\r\n").as_bytes())
        };
        assert_eq!(query("state=bad&code=none"), Some(Err(STATE)));
        assert_eq!(query("state=a&state=b"), Some(Err(STATE)));
        assert_eq!(
            query(&format!("state={}&error=access_denied", f.state)),
            Some(Err(DENIED))
        );
        assert_eq!(
            query(&format!("state={}&code=s%2B1&scope=chat", f.state)),
            Some(Ok("s+1".into()))
        );
        for request in [
            "BAD REQUEST\n",
            "GET /?state=x HTTP/1.1\r\n\r\n",
            "GET /?code=a HTTP/1.1\r\nHost: example.org\r\n\r\n",
            "POST / HTTP/1.1\r\n\r\n",
            "GET /favicon.ico HTTP/1.1\r\nHost: localhost:3000\r\n\r\n",
        ] {
            assert!(f.callback(request.as_bytes()).is_none());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn occupied_port_browser_error_and_timeout() {
        let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = socket.local_addr().unwrap().port();
        let open = &|_: &str| Ok(());
        // If another process owns the registration's port this is already the
        // desired condition. Never connect to that process or stop it.
        let _occupied = std::net::TcpListener::bind(("127.0.0.1", 3000)).ok();
        assert_eq!(
            authorize("test", false, 3000, open, entropy()).await,
            Err(PORT)
        );
        let in_use = TcpListener::bind("[::1]:0").await.unwrap();
        assert_eq!(
            authorize(
                "test",
                false,
                in_use.local_addr().unwrap().port(),
                open,
                entropy()
            )
            .await,
            Err(PORT)
        );
        assert_eq!(
            authorize("test", false, 0, open, Err(BROWSER)).await,
            Err(BROWSER)
        );
        assert_eq!(
            authorize("test", false, port, open, entropy()).await,
            Err(PORT)
        );
        assert_eq!(
            authorize(
                "test",
                false,
                0,
                &|_| Err(std::io::Error::other("browser")),
                entropy()
            )
            .await,
            Err(BROWSER)
        );
        assert_eq!(
            authorize("test", false, 0, open, entropy()).await,
            Err(TIMEOUT)
        );
    }

    #[tokio::test]
    async fn both_loopbacks_accept_one_callback_and_close() {
        for ipv6 in [false, true] {
            let f = Challenge::new("test", false, entropy().unwrap());
            let v4 = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let v6 = TcpListener::bind("[::1]:0").await.unwrap();
            let addr = if ipv6 {
                v6.local_addr()
            } else {
                v4.local_addr()
            }
            .unwrap();
            let req = format!(
                "GET /?state={}&code=TEMPORARY HTTP/1.1\r\nHost: localhost:3000\r\n\r\n",
                f.state
            );
            let send = async {
                let mut probe = TcpStream::connect(addr).await.unwrap();
                probe.write_all(b"GET / HTTP/1.1").await.unwrap();
                probe.shutdown().await.unwrap();
                assert_eq!(
                    probe.read_u8().await.unwrap_err().kind(),
                    std::io::ErrorKind::UnexpectedEof
                );
                let mut extra = TcpStream::connect(addr).await.unwrap();
                extra
                    .write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: localhost:3000\r\n\r\n")
                    .await
                    .unwrap();
                assert!(extra.read_u8().await.is_err());
                let mut stream = TcpStream::connect(addr).await.unwrap();
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut page = String::new();
                stream.read_to_string(&mut page).await.unwrap();
                assert!(page.contains("no-store") && !page.contains("TEMPORARY"));
            };
            let (result, _) = tokio::join!(f.wait(v4, v6), send);
            assert_eq!(result.unwrap().0, "TEMPORARY");
            assert!(std::net::TcpListener::bind(addr).is_ok());
        }
    }

    #[tokio::test]
    async fn failed_accept_and_bad_state_end_sign_in() {
        let f = Challenge::new("id", false, entropy().unwrap());
        assert_eq!(
            f.receive(Err(std::io::Error::other("listen"))).await,
            Err(PORT)
        );
        let v4 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let v6 = TcpListener::bind("[::1]:0").await.unwrap();
        let addr = v4.local_addr().unwrap();
        let client = async {
            let mut socket = TcpStream::connect(addr).await.unwrap();
            socket
                .write_all(b"GET /?state=wrong&code=dummy HTTP/1.1\r\nHost: localhost:3000\r\n\r\n")
                .await
                .unwrap();
            let mut html = String::new();
            socket.read_to_string(&mut html).await.unwrap();
            assert!(!html.contains("dummy"));
        };
        let (outcome, _) = tokio::join!(f.wait(v4, v6), client);
        assert_eq!(outcome, Err(STATE));
    }

    #[test]
    fn browser_response_fixture_is_self_contained() {
        let response = browser_page();
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        assert!(headers.contains("default-src 'none'"));
        assert!(headers.contains("Referrer-Policy: no-referrer"));
        assert!(body.contains("history.replaceState"));
        assert!(!body.contains("https://"));
        assert!(body.contains("font/ttf;base64,"));
        // A static, query-free response for visual QA with no actual OAuth flow.
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("callback.http"), response).unwrap();
    }
}

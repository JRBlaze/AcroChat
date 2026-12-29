//! Twitch adapter. Only explicit connection requests may start a session.
//! Tokens, authorization URLs, chat payloads and raw responses stay in Rust.
#![forbid(unsafe_code)]

const DEFAULT_CLIENT_ID: &str = "fj832t84w5osv8lq51vlmw6bs60r1s";
const REDIRECT: &str = "http://localhost:3000";

pub enum Request {
    Connect { write: bool },
    Restore { write: bool },
    Disconnect,
    Cancel,
    Phase(u64),
    Say { phase: u64, text: String },
}

#[derive(PartialEq, Eq)]
pub enum Event {
    Connecting,
    Ready {
        id: String,
        login: String,
        write: bool,
        warnings: Vec<String>,
    },
    Lost(String),
    Offline(String),
    Notice(String),
    Chat {
        id: String,
        name: String,
        message_id: String,
        text: String,
        emote_only: bool,
    },
    Delete(String),
    ClearUser(String),
    Clear,
}

fn client_id(value: Option<String>) -> String {
    value
        .filter(|id| {
            !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric())
        })
        .unwrap_or_else(|| DEFAULT_CLIENT_ID.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_registration_override() {
        assert_eq!(client_id(None), DEFAULT_CLIENT_ID);
        assert_eq!(client_id(Some("alternate1".into())), "alternate1");
        assert_eq!(client_id(Some("bad&scope=other".into())), DEFAULT_CLIENT_ID);
        assert_eq!(REDIRECT, "http://localhost:3000");
    }
}

mod auth;

use std::time::Duration;
type Result<T> = std::result::Result<T, Fault>;

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
enum Fault {
    Network,
    Unauthorized,
    Revoked,
    Fatal(&'static str),
    Rate(Duration),
}
mod api;
mod service;
mod socket;
pub use service::Client;

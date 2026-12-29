//! Read-only, single-origin broadcast transport. The HTTP task never receives the match.
use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{Method, StatusCode, header},
    response::{
        IntoResponse, Response,
        sse::{Event, Sse},
    },
    routing::get,
};
use include_dir::Dir;
use std::{
    convert::Infallible,
    net::{Ipv4Addr, TcpListener},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::sync::watch;
use tokio_stream::{StreamExt, wrappers::WatchStream};

#[derive(Clone)]
pub struct Feed {
    tx: watch::Sender<String>,
    viewers: Arc<AtomicUsize>,
    visits: Arc<AtomicUsize>,
}
impl Feed {
    pub fn new(first: String) -> Self {
        Self {
            tx: watch::channel(first).0,
            viewers: Default::default(),
            visits: Default::default(),
        }
    }
    pub fn send(&self, json: String) {
        self.tx.send_replace(json);
    }
    pub fn status(&self) -> (usize, usize) {
        (
            self.viewers.load(Ordering::Relaxed),
            self.visits.load(Ordering::Relaxed),
        )
    }
}
struct Visit(Feed);
impl Drop for Visit {
    fn drop(&mut self) {
        self.0.viewers.fetch_sub(1, Ordering::Relaxed);
    }
}
#[derive(Clone)]
struct Endpoint {
    host: String,
    assets: &'static Dir<'static>,
    feed: Feed,
    closing: watch::Receiver<bool>,
}
async fn handle(State(server): State<Endpoint>, req: Request) -> Response {
    let headers = req.headers();
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    let foreign = headers
        .get(header::ORIGIN)
        .is_some_and(|o| o.as_bytes() != format!("http://{}", server.host).as_bytes());
    let path = req.uri().path();
    if host != Some(&server.host)
        || foreign
        || req.method() != Method::GET
        || headers
            .get("sec-fetch-site")
            .is_some_and(|s| s == "cross-site")
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if path == "/events" {
        let feed = server.feed;
        if feed.viewers.fetch_add(1, Ordering::Relaxed) >= 24 {
            drop(Visit(feed));
            return StatusCode::TOO_MANY_REQUESTS.into_response();
        }
        feed.visits.fetch_add(1, Ordering::Relaxed);
        let rx = feed.tx.subscribe();
        let guard = Visit(feed);
        let mut closing = server.closing;
        let updates = WatchStream::new(rx).map(move |s| {
            let _ = &guard;
            Ok::<_, Infallible>(Event::default().data(s))
        });
        let stream =
            tokio_stream::StreamExt::take_while(updates, move |_| !*closing.borrow_and_update());
        return Sse::new(stream)
            .keep_alive(axum::response::sse::KeepAlive::new().interval(Duration::from_secs(3)))
            .into_response();
    }
    let file = match path {
        "/overlay" => "overlay.html",
        p if p.starts_with("/assets/") && !p.contains("..") => &p[1..],
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let Some(asset) = server.assets.get_file(file) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = match file.rsplit('.').next() {
        Some("js") => "text/javascript",
        Some("css") => "text/css",
        Some("ttf") => "font/ttf",
        _ => "text/html; charset=utf-8",
    };
    Response::builder().header(header::CONTENT_TYPE,mime)
 .header(header::CACHE_CONTROL,"no-store")
 .header("X-Content-Type-Options","nosniff")
 .header("Content-Security-Policy","default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'")
 .body(Body::from(asset.contents())).unwrap()
}
pub struct Listener {
    stop: watch::Sender<bool>,
    feed: Feed,
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.send_replace(true);
        self.feed.tx.send_modify(|_| {});
    }
}
// A source may keep an SSE subscription open for hours. Cancel the server on
// rebind, even if the browser has not closed its last HTTP request yet.
async fn run_until_closed<T: IntoFuture>(
    mut closing: watch::Receiver<bool>,
    server: std::io::Result<T>,
) {
    if let Ok(server) = server {
        tokio::select! {
            _ = closing.changed() => (),
            _ = server.into_future() => (),
        }
    }
}

pub fn serve(port: u16, assets: &'static Dir<'static>, feed: Feed) -> Result<Listener, String> {
    if !crate::valid_port(port) {
        return Err("Choose a port from 1024 to 65535. Port 3000 is reserved for Twitch.".into());
    }
    let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,port))
        .and_then(|l|l.set_nonblocking(true).map(|()|l))
        .map_err(|_|format!("Port {port} is unavailable. Close the other listener or choose another port in OBS setup."))?;
    let (stop, closing) = watch::channel(false);
    let ep = Endpoint {
        host: format!("127.0.0.1:{port}"),
        assets,
        feed: feed.clone(),
        closing: closing.clone(),
    };
    tauri::async_runtime::spawn(async move {
        let app = Router::new().fallback(get(handle)).with_state(ep);
        let server =
            tokio::net::TcpListener::from_std(listener).map(|socket| axum::serve(socket, app));
        run_until_closed(closing, server).await;
    });
    Ok(Listener { stop, feed })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpStream,
    };
    static TEST_ASSETS: Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/icons");
    #[test]
    fn bound_server() {
        let feed = Feed::new("first".into());
        assert!(serve(3000, &TEST_ASSETS, feed.clone()).is_err());
        let port = TcpListener::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let _handle = serve(port, &TEST_ASSETS, feed.clone()).unwrap();
        assert!(serve(port, &TEST_ASSETS, feed.clone()).is_err());
        let get = |path: &str, extra: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            write!(
                s,
                "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Connection: close\r\n\r\n"
            )
            .unwrap();
            s
        };
        let read = |s: &mut TcpStream| {
            let mut b = [0; 4096];
            let n = s.read(&mut b).unwrap();
            String::from_utf8_lossy(&b[..n]).into_owned()
        };
        assert!(read(&mut get("/events", "Origin: https://example.org\r\n")).contains("403"));
        assert!(read(&mut get("/events", "Sec-Fetch-Site: cross-site\r\n")).contains("403"));
        for p in ["/", "/command", "/overlay", "/assets/missing.js"] {
            assert!(read(&mut get(p, "")).contains("404"))
        }
        // TCP may split a header, chunk or event at any byte boundary.
        let expect_event = |socket: &mut TcpStream, text: &str| {
            let mut received = String::new();
            while !received.contains(text) {
                let chunk = read(socket);
                assert!(!chunk.is_empty() && received.len() < 16384);
                received.push_str(&chunk);
            }
        };
        let mut socket = get("/events", "");
        expect_event(&mut socket, "data: first");
        assert_eq!(feed.status(), (1, 1));
        feed.send("second".into());
        expect_event(&mut socket, "data: second");
        let mut again = get("/events", &format!("Origin: http://127.0.0.1:{port}\r\n"));
        expect_event(&mut again, "data: second");
        assert_eq!(feed.status(), (2, 2));
    }
}
#[cfg(test)]
mod request_tests {
    use super::*;
    use axum::body::to_bytes;
    use include_dir::{DirEntry, File};

    #[tokio::test]
    async fn listener_exits_on_error_or_shutdown() {
        use std::future::{pending, ready};
        type Service = std::pin::Pin<Box<dyn Future<Output = ()>>>;
        let (tx, rx) = watch::channel(false);
        run_until_closed::<Service>(
            rx.clone(),
            Err(std::io::Error::other("registration failed")),
        )
        .await;
        run_until_closed::<Service>(rx.clone(), Ok(Box::pin(ready(())))).await;
        tx.send_replace(true);
        tokio::time::timeout(
            Duration::from_secs(1),
            run_until_closed::<Service>(rx, Ok(Box::pin(pending()))),
        )
        .await
        .unwrap();
    }

    static PUBLIC: Dir = Dir::new(
        "",
        &[
            DirEntry::File(File::new("overlay.html", b"<html></html>")),
            DirEntry::File(File::new("assets/stage.js", b"run()")),
            DirEntry::File(File::new("assets/stage.css", b"body{}")),
            DirEntry::File(File::new("assets/font.ttf", &[0, 1, 0, 0])),
            DirEntry::File(File::new("index.html", b"private")),
        ],
    );
    const HOST: &str = "127.0.0.1:8787";
    fn endpoint() -> (Endpoint, Listener) {
        let feed = Feed::new("initial".into());
        let (stop, closing) = watch::channel(false);
        (
            Endpoint {
                host: HOST.to_string(),
                assets: &PUBLIC,
                feed: feed.clone(),
                closing,
            },
            Listener { stop, feed },
        )
    }
    fn request(path: &str) -> Request {
        Request::builder()
            .uri(path)
            .header(header::HOST, HOST)
            .body(Body::empty())
            .unwrap()
    }
    #[tokio::test]
    async fn only_public_assets_have_expected_mime_and_policy() {
        let (ep, _listener) = endpoint();
        for (path, mime, data) in [
            (
                "/overlay",
                "text/html; charset=utf-8",
                b"<html></html>".as_slice(),
            ),
            ("/assets/stage.js", "text/javascript", b"run()".as_slice()),
            ("/assets/stage.css", "text/css", b"body{}".as_slice()),
            ("/assets/font.ttf", "font/ttf", [0, 1, 0, 0].as_slice()),
        ] {
            let r = handle(State(ep.clone()), request(path)).await;
            assert_eq!(r.status(), StatusCode::OK);
            assert_eq!(r.headers()[header::CONTENT_TYPE], mime);
            assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(r.headers()["x-content-type-options"], "nosniff");
            let csp = r.headers()["content-security-policy"].to_str().unwrap();
            assert!(csp.contains("default-src 'self'") && csp.contains("frame-ancestors 'none'"));
            assert_eq!(to_bytes(r.into_body(), 256).await.unwrap(), data);
        }
        for path in [
            "/index.html",
            "/assets/../index.html",
            "/assets/%2E%2E/index.html",
            "/assets/missing.js",
            "/act",
        ] {
            assert_eq!(
                handle(State(ep.clone()), request(path)).await.status(),
                StatusCode::NOT_FOUND
            );
        }
        let mut missing = request("/events");
        missing.headers_mut().remove(header::HOST);
        let mut foreign = request("/events");
        foreign
            .headers_mut()
            .insert(header::HOST, "example.org".parse().unwrap());
        let mut post = request("/overlay");
        *post.method_mut() = Method::POST;
        for rejected in [missing, foreign, post] {
            assert_eq!(
                handle(State(ep.clone()), rejected).await.status(),
                StatusCode::FORBIDDEN
            );
        }
        assert_eq!(ep.feed.status(), (0, 0));
    }
    #[tokio::test]
    async fn slow_viewers_are_bounded_and_disconnect_on_listener_shutdown() {
        let (ep, listener) = endpoint();
        let mut open = vec![];
        for _ in 0..24 {
            let r = handle(State(ep.clone()), request("/events")).await;
            assert_eq!(r.headers()[header::CONTENT_TYPE], "text/event-stream");
            open.push(r)
        }
        assert_eq!(ep.feed.status(), (24, 24));
        assert_eq!(
            handle(State(ep.clone()), request("/events")).await.status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(ep.feed.status(), (24, 24));
        open.pop();
        let r = handle(State(ep.clone()), request("/events")).await;
        assert_eq!(r.status(), StatusCode::OK);
        drop(open);
        assert_eq!(ep.feed.status(), (1, 25));
        drop(listener);
        let closed = tokio::time::timeout(Duration::from_secs(2), to_bytes(r.into_body(), 64))
            .await
            .unwrap()
            .unwrap();
        assert!(closed.is_empty());
        assert_eq!(ep.feed.status(), (0, 25))
    }
}

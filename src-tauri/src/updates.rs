//! Only the private host can request an update. Never accept a URL, signature,
//! installer argument, or file from the webview.
use super::{Host, authorize};
use serde::Deserialize;
use std::time::Duration;
use tauri::{Manager, Runtime, WebviewWindow, ipc::Channel};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::{Mutex, Notify};

type Reply = Result<Option<String>, &'static str>;

#[derive(Default)]
pub struct Updates {
    pending: Mutex<Option<Package>>,
    cancel: Notify,
}

struct Package {
    update: Update,
    bytes: Option<Vec<u8>>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Check,
    Download { version: String },
    Cancel,
    Install { version: String },
}

fn source<R: Runtime>(window: &WebviewWindow<R>) -> tauri_plugin_updater::Result<Updater> {
    window
        .updater_builder()
        .timeout(Duration::from_secs(12))
        .configure_client(|client| client.https_only(true))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version.cmp_precedence(&current).is_gt()
        })
        .build()
}

fn select(
    slot: &mut Option<Package>,
    result: tauri_plugin_updater::Result<Option<Update>>,
) -> Reply {
    let candidate = result.map_err(|_| "check")?;
    *slot = None;
    let Some(mut update) = candidate else {
        return Ok(None);
    };
    let version = update.version.clone();
    let prefix = format!("https://github.com/JRBlaze/AcroChat/releases/download/v{version}/");
    if !update.download_url.as_str().starts_with(&prefix) || update.signature.is_empty() {
        return Err("invalid");
    }
    update.timeout = Some(Duration::from_secs(180));
    *slot = Some(Package {
        update,
        bytes: None,
    });
    Ok(Some(version))
}

fn progress(channel: Channel<u8>) -> impl FnMut(usize, Option<u64>) {
    let mut received = 0u64;
    let mut last = 0;
    move |chunk, total| {
        received += chunk as u64;
        if let Some(size) = total.filter(|size| *size > 0) {
            let percent = (received * 100 / size).min(100) as u8;
            if percent > last {
                last = percent;
                let _ = channel.send(percent);
            }
        }
    }
}

fn complete<T>(host: &Host, ok: bool, app: &T, restart: fn(&T)) -> Reply {
    if ok {
        restart(app);
        Ok(None)
    } else {
        host.lock().unwrap().finish_update();
        Err("install")
    }
}

#[tauri::command]
pub async fn update<R: Runtime>(
    window: WebviewWindow<R>,
    request: Request,
    channel: Channel<u8>,
) -> Reply {
    authorize(window.label()).map_err(|_| "unauthorized")?;
    let state = window.state::<Updates>();
    if matches!(request, Request::Cancel) {
        state.cancel.notify_waiters();
        return Ok(None);
    }
    let mut slot = state.pending.try_lock().map_err(|_| "busy")?;
    let expected = match request {
        Request::Download { ref version } | Request::Install { ref version } => version,
        _ => {
            let client = source(&window).or(Err("check"))?;
            return select(&mut slot, client.check().await);
        }
    };
    let package = slot
        .as_mut()
        .filter(|p| p.update.version == *expected)
        .ok_or("stale")?;
    if matches!(request, Request::Download { .. }) {
        let data = tokio::select! {
            biased;
            _ = state.cancel.notified() => return Ok(None),
            data = package.update.download(progress(channel), || {}) => data,
        };
        package.bytes = Some(data.map_err(|_| "download")?);
        return Ok(Some(expected.clone()));
    }
    let bytes = package.bytes.take().ok_or("stale")?;
    let host = window.state::<Host>();
    host.lock().unwrap().begin_update()?;
    let updater = package.update.clone();
    // install verifies the bytes again. NSIS restarts Windows builds itself.
    let installed = tauri::async_runtime::spawn_blocking(move || updater.install(bytes)).await;
    complete(
        &host,
        matches!(installed, Ok(Ok(()))),
        window.app_handle(),
        tauri::AppHandle::request_restart,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
    };
    use tauri::test::{mock_builder, mock_context, noop_assets};

    // Disposable test key, with its private half discarded. Signs only the string below.
    const PUB: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEVFRDZBMDUzMUFBNjc4MDIKUldRQ2VLWWFVNkRXN3RVRUM5YzNrK2lZN0dMOHlvbTh0Yko1bFhpRUs0djFTOEt2Qk94TlZBby8K";
    const SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRQ2VLWWFVNkRXN254U21DbVRmQ0JiSTBwbnYxZnRibXUyZnY5Z0NlV1BMcEdCN3B2R0NoeTZRdGRCU0cwcmdiTjR4L2NiWXZ5N1M5ODdKa2NtbkZ1aHFYTGhVSDBGZFFBPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NTgwNjc4CWZpbGU6c2FtcGxlCXZlcnNpb246Mi4wLjAKMGFqUElNTlRSMEVFL3NJL00rU0l3OUxqTDRyL0N2Q2ZhYlYvVGVuTFVEWE4zc1JCV3hBa0tGSmQxL1lIK3hwR3J2U05iRkZFWG1CdUVPa2NCWG1TQ3c9PQo=";
    const DATA: &str = "Harmless test bytes";
    const ASSET: &str = "https://github.com/JRBlaze/AcroChat/releases/download/v2.0.0/sample";

    fn local(body: &'static str) -> String {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut req = [0; 4096];
            let _ = stream.read(&mut req);
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
        });
        format!("http://{addr}/fixture")
    }

    #[test]
    fn progress_is_bounded_and_coalesced() {
        let hits = Arc::new(AtomicUsize::new(0));
        let count = hits.clone();
        let mut report = progress(Channel::new(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }));
        report(1, None);
        report(2, Some(0));
        report(1, Some(1000));
        report(10, Some(1000));
        report(2, Some(1000));
        report(2000, Some(1000));
        assert_eq!(hits.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn malformed_ipc_and_unconfigured_feed_cannot_install() {
        use tauri::test::{INVOKE_KEY, get_ipc_response};
        let mut ctx = mock_context(noop_assets());
        ctx.config_mut()
            .plugins
            .0
            .insert("updater".into(), json!({"pubkey":PUB}));
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(Updates::default())
            .invoke_handler(tauri::generate_handler![update])
            .build(ctx)
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let call = |body| {
            get_ipc_response(
                &window,
                tauri::webview::InvokeRequest {
                    cmd: "update".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "http://tauri.localhost".parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_owned(),
                },
            )
        };
        assert!(call(json!({})).is_err());
        assert!(
            call(json!({"request":{"type":"install","version":"2.0.0","url":"injected"}})).is_err()
        );
        assert!(call(json!({"request":{"type":"check"}})).is_err());
        assert_eq!(
            call(json!({"request":{"type":"check"},"channel":"__CHANNEL__:42"}))
                .err()
                .unwrap(),
            "check"
        );
    }

    #[tokio::test]
    async fn private_signed_lifecycle_and_failures() {
        let mut ctx = mock_context(noop_assets());
        ctx.config_mut().plugins.0.insert(
            "updater".into(),
            json!({
                "pubkey":PUB, "requireSignedVersion":true,
                "endpoints":["https://127.0.0.1:1/"]
            }),
        );
        let dir = super::super::tests::test_dir();
        let host = Arc::new(std::sync::Mutex::new(
            acrochat::studio::Studio::new(&dir.join("studio.sqlite"), &super::super::ASSETS)
                .unwrap(),
        ));
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(Updates::default())
            .manage(host.clone())
            .build(ctx)
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let other = tauri::WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let channel = || Channel::new(|_| Ok(()));
        assert_eq!(
            update(other, Request::Check, channel()).await,
            Err("unauthorized")
        );
        let run = |request| update(main.clone(), request, channel());
        assert_eq!(run(Request::Check).await, Err("check"));
        let state = main.state::<Updates>();
        let client = source(&main).unwrap();
        let manifest = |version: &str| json!({"version": version, "url":ASSET,"signature":SIG});
        for v in [
            "0.0.0",
            "3.0.0-rc.1",
            &app.package_info().version.to_string(),
        ] {
            assert!(client.restore_update(manifest(v)).unwrap().is_none());
        }
        let candidate = client.restore_update(manifest("2.0.0")).unwrap().unwrap();
        candidate.verify(DATA.as_bytes()).unwrap();
        assert!(candidate.verify(b"tampered").is_err());
        assert!(
            client
                .restore_update(manifest("2.0.1"))
                .unwrap()
                .unwrap()
                .verify(DATA.as_bytes())
                .is_err()
        );
        let mut slot = state.pending.lock().await;
        assert_eq!(run(Request::Check).await, Err("busy"));
        assert_eq!(select(&mut slot, Ok(None)), Ok(None));
        let mut invalid = candidate.clone();
        invalid.signature.clear();
        assert_eq!(select(&mut slot, Ok(Some(invalid))), Err("invalid"));
        let mut invalid = candidate.clone();
        invalid.download_url = "https://other.invalid/update".parse().unwrap();
        assert_eq!(select(&mut slot, Ok(Some(invalid))), Err("invalid"));
        assert_eq!(
            select(&mut slot, Ok(Some(candidate))),
            Ok(Some("2.0.0".into()))
        );
        drop(slot);
        let install = || Request::Install {
            version: "2.0.0".into(),
        };
        let get = || Request::Download {
            version: "2.0.0".into(),
        };
        assert_eq!(run(install()).await, Err("stale"));
        assert_eq!(
            run(Request::Download {
                version: "7.0.0".into()
            })
            .await,
            Err("stale")
        );

        // Only test code replaces the transport with a loopback fixture.
        let fixture = main
            .updater_builder()
            .no_proxy()
            .build()
            .unwrap()
            .restore_update(manifest("2.0.0"))
            .unwrap()
            .unwrap();
        let mut slot = state.pending.lock().await;
        let pkg = slot.as_mut().unwrap();
        pkg.update = fixture;
        pkg.update.download_url = "http://127.0.0.1:1/".parse().unwrap();
        drop(slot);
        let (cancelled, ack) = tokio::join!(biased; run(get()),run(Request::Cancel));
        assert_eq!((cancelled, ack), (Ok(None), Ok(None)));
        state
            .pending
            .lock()
            .await
            .as_mut()
            .unwrap()
            .update
            .download_url = local("tampered").parse().unwrap();
        assert_eq!(run(get()).await, Err("download"));
        state
            .pending
            .lock()
            .await
            .as_mut()
            .unwrap()
            .update
            .download_url = local(DATA).parse().unwrap();
        assert_eq!(run(get()).await, Ok(Some("2.0.0".into())));
        host.lock().unwrap().begin_update().unwrap();
        assert_eq!(run(install()).await, Err("lobby"));
        host.lock().unwrap().finish_update();
        // Never start a real OS installer. Re-verification must reject changed bytes.
        state.pending.lock().await.as_mut().unwrap().bytes = Some(vec![0]);
        assert_eq!(run(install()).await, Err("install"));
        app.manage(AtomicUsize::new(0));
        let restart = |handle: &tauri::AppHandle<tauri::test::MockRuntime>| {
            handle.state::<AtomicUsize>().fetch_add(1, Ordering::SeqCst);
        };
        assert_eq!(
            complete(&host, false, app.handle(), restart),
            Err("install")
        );
        assert_eq!(app.state::<AtomicUsize>().load(Ordering::SeqCst), 0);
        host.lock().unwrap().begin_update().unwrap();
        assert_eq!(complete(&host, true, app.handle(), restart), Ok(None));
        assert_eq!(app.state::<AtomicUsize>().load(Ordering::SeqCst), 1);
    }
}

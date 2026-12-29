#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod updates;
use acro_engine::{Pack, Settings};
use acrochat::studio::{Command, Studio, pack_json};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, Runtime, State, WebviewWindow};
static ASSETS: include_dir::Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/../dist-obs");
type Host = Arc<Mutex<Studio>>;

fn authorize(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Only the desktop host can run commands.".into())
    }
}
#[tauri::command]
fn snapshot<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<Host>,
    serial: u64,
) -> Result<Option<Value>, String> {
    authorize(window.label())?;
    Ok(state.lock().unwrap().read(serial))
}
#[tauri::command]
fn act<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<Host>,
    action: Command,
    phase_id: u64,
) -> Result<Value, String> {
    authorize(window.label())?;
    state.lock().unwrap().act(action, phase_id)
}
#[tauri::command]
fn records<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<Host>,
    period: String,
) -> Result<Value, String> {
    authorize(window.label())?;
    state.lock().unwrap().records(&period)
}
fn transfer(
    path: PathBuf,
    settings: Settings,
    index: Option<usize>,
) -> Result<Option<Pack>, String> {
    if path
        .extension()
        .is_none_or(|e| !e.eq_ignore_ascii_case("json"))
    {
        return Err("Choose a .json file.".into());
    }
    if index.is_some() {
        let pack = pack_json(settings, None, index)?;
        let data = serde_json::to_string_pretty(&pack).unwrap();
        std::fs::write(path, data)
            .map_err(|_| "Cannot write the file. Choose a writable location.")?;
        return Ok(None);
    }
    use std::io::Read;
    let mut data = String::new();
    std::fs::File::open(path)
        .and_then(|f| f.take(262145).read_to_string(&mut data))
        .map_err(|_| "Cannot read this file. Use a UTF-8 JSON pack.")?;
    if data.len() > 262144 {
        return Err("Choose a pack under 256 KB.".into());
    }
    pack_json(settings, Some(&data), None).map(Some)
}
#[tauri::command]
async fn pack_file<R: Runtime>(
    window: WebviewWindow<R>,
    settings: Settings,
    index: Option<usize>,
) -> Result<Option<Pack>, String> {
    choose_pack(
        &window,
        settings,
        index,
        rfd::AsyncFileDialog::pick_file,
        rfd::AsyncFileDialog::save_file,
    )
    .await
}
// The frontend never sees arbitrary paths. Keep the native picker behind this boundary.
async fn choose_pack<R: Runtime, O, S>(
    window: &WebviewWindow<R>,
    settings: Settings,
    index: Option<usize>,
    open: impl FnOnce(rfd::AsyncFileDialog) -> O,
    save: impl FnOnce(rfd::AsyncFileDialog) -> S,
) -> Result<Option<Pack>, String>
where
    O: Future<Output = Option<rfd::FileHandle>>,
    S: Future<Output = Option<rfd::FileHandle>>,
{
    authorize(window.label())?;
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(window)
        .add_filter("AcroChat question pack", &["json"]);
    let path = if index.is_some() {
        save(dialog.set_file_name("AcroChat pack.json")).await
    } else {
        open(dialog).await
    };
    match path {
        Some(file) => transfer(file.path().to_owned(), settings, index),
        None => Ok(None),
    }
}
fn setup(
    dir: tauri::Result<PathBuf>,
    clock: fn(Host) -> std::io::Result<std::thread::JoinHandle<()>>,
) -> Result<(Host, std::fs::File), Box<dyn std::error::Error>> {
    let dir = dir?;
    std::fs::create_dir_all(&dir)?;
    let lease = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(dir.join("studio.lock"))?;
    lease.try_lock()?;
    let host = Arc::new(Mutex::new(Studio::new(
        &dir.join("studio.sqlite"),
        &ASSETS,
    )?));
    clock(host.clone())?;
    Ok((host, lease))
}
fn start_clock(host: Host) -> std::io::Result<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("studio clock".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(60));
                host.lock().unwrap().pulse();
            }
        })
}
fn main() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .setup(|app| {
            let dir = app.path().app_local_data_dir().map(|default_dir| {
                std::env::var_os("ACROCHAT_DATA_DIR")
                    .map(PathBuf::from)
                    .unwrap_or(default_dir)
            });
            setup(dir, start_clock).map(|(host, lease)| {
                app.manage(lease);
                app.manage(host);
            })
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            act,
            records,
            pack_file,
            updates::update
        ])
        .build(tauri::generate_context!())
        .map(|app| {
            app.run_return(|_, _| {});
        });
    report_startup(result, rfd::MessageDialog::show)
}
fn report_startup(
    result: tauri::Result<()>,
    show: impl FnOnce(rfd::MessageDialog) -> rfd::MessageDialogResult,
) {
    if result.is_err() {
        show(rfd::MessageDialog::new().set_title("AcroChat could not start").set_description("Close any other AcroChat window. Check WebView2, disk space and permissions for AcroChat’s local data folder. Back up studio.sqlite before repairing it.").set_level(rfd::MessageLevel::Error));
    }
}
#[test]
fn private_and_validated_file_io() {
    assert!(authorize("main").is_ok());
    assert!(authorize("overlay").is_err());
    let mut s = Settings::default();
    let p = std::env::temp_dir().join(format!("acro-pack-{}.json", std::process::id()));
    assert!(transfer(p.with_extension("exe"), s.clone(), None).is_err());
    transfer(p.clone(), s.clone(), Some(0)).unwrap();
    let first = s.packs.remove(0);
    assert_eq!(
        transfer(p.clone(), s.clone(), None).unwrap().unwrap().name,
        first.name
    );
    std::fs::write(&p, vec![b'x'; 262145]).unwrap();
    assert!(transfer(p.clone(), s, None).is_err());
    std::fs::remove_file(p).unwrap();
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{future::ready, path::Path};
    use tauri::test::mock_app;
    pub(super) fn test_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "acro-ui-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        std::fs::create_dir(&path).unwrap();
        path
    }
    #[tokio::test]
    async fn ipc_is_restricted_to_main_window() {
        let app = mock_app();
        let window = |label| {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .unwrap()
        };
        let main = window("main");
        let other = window("overlay");
        let state = Arc::new(Mutex::new(
            Studio::new(Path::new(":memory:"), &ASSETS).unwrap(),
        ));
        app.manage(state);
        let start =
            || serde_json::from_str::<Command>(r#"{"type":"start","mode":"demo"}"#).unwrap();
        assert!(snapshot(other.clone(), app.state(), 0).is_err());
        assert!(records(other.clone(), app.state(), "all".into()).is_err());
        assert!(act(other.clone(), app.state(), start(), 0).is_err());
        assert!(pack_file(other, Settings::default(), None).await.is_err());
        let lobby = snapshot(main.clone(), app.state(), 0).unwrap().unwrap();
        assert_eq!(lobby["public"]["phase"], "lobby");
        assert_eq!(
            records(main.clone(), app.state(), "session".into()).unwrap(),
            serde_json::json!([])
        );
        let phase = lobby["public"]["phaseId"].as_u64().unwrap();
        let started = act(main.clone(), app.state(), start(), phase).unwrap();
        assert_eq!(started["public"]["phase"], "reveal");
        assert!(act(main, app.state(), start(), phase).is_err());
    }
    #[tokio::test]
    async fn pack_open_save_cancel_and_failure() {
        let app = mock_app();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let dir = test_dir();
        let path = dir.join("pack.JsOn");
        let mut settings = Settings::default();
        assert!(transfer(path.clone(), settings.clone(), None).is_err());
        assert!(transfer(path.clone(), settings.clone(), Some(999)).is_err());
        assert!(transfer(dir.join("missing/pack.json"), settings.clone(), Some(0)).is_err());
        let cancel = |_: rfd::AsyncFileDialog| ready(None);
        let selected = |_: rfd::AsyncFileDialog| ready(Some(rfd::FileHandle::from(path.clone())));
        let other = tauri::WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        assert!(
            choose_pack(&other, settings.clone(), Some(0), cancel, selected)
                .await
                .is_err()
        );
        assert!(
            choose_pack(&window, settings.clone(), None, cancel, selected)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            choose_pack(&window, settings.clone(), Some(0), selected, cancel)
                .await
                .unwrap()
                .is_none()
        );
        assert!(!path.exists());
        choose_pack(&window, settings.clone(), Some(0), cancel, selected)
            .await
            .unwrap();
        let pack = settings.packs.remove(0);
        let result = choose_pack(&window, settings, None, selected, cancel)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result.pairs, pack.pairs);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn reject_pack_transfer_before_invoking_native_picker() {
        use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![pack_file])
            .build(mock_context(noop_assets()))
            .unwrap();
        let other = tauri::WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let request = |body| {
            get_ipc_response(
                &other,
                tauri::webview::InvokeRequest {
                    cmd: "pack_file".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "http://tauri.localhost".parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_owned(),
                },
            )
        };
        assert!(request(serde_json::json!({})).is_err());
        assert!(
            request(serde_json::json!({"settings":Settings::default(),"index":"invalid"})).is_err()
        );
        let response = request(serde_json::json!({"settings":Settings::default(),"index":null}));
        assert_eq!(
            response.err().unwrap(),
            "Only the desktop host can run commands."
        );
    }
    #[test]
    fn startup_reports_failures_without_leaking_paths() {
        let err = || tauri::Error::Io(std::io::Error::other("sensitive path"));
        let mut shown = 0;
        let mut show = |dialog: rfd::MessageDialog| {
            shown += 1;
            let message = format!("{dialog:?}");
            assert!(message.contains("WebView2") && !message.contains("sensitive path"));
            rfd::MessageDialogResult::Ok
        };
        report_startup(Ok(()), &mut show);
        report_startup(Err(err()), &mut show);
        assert_eq!(shown, 1);
        let dir = test_dir();
        let file = dir.join("studio.sqlite");
        std::fs::write(&file, [0x77u8; 512]).unwrap();
        let no_clock = |_: Host| Err(std::io::Error::other("clock unavailable"));
        assert!(setup(Err(err()), no_clock).is_err());
        assert!(setup(Ok(file.clone()), no_clock).is_err());
        let lock = dir.join("studio.lock");
        std::fs::create_dir(&lock).unwrap();
        assert!(
            setup(Ok(dir.clone()), no_clock)
                .err()
                .unwrap()
                .is::<std::io::Error>()
        );
        std::fs::remove_dir(&lock).unwrap();
        assert!(setup(Ok(dir.clone()), no_clock).is_err());
        std::fs::remove_file(&file).unwrap();
        assert!(setup(Ok(dir.clone()), no_clock).is_err());
        let host = setup(Ok(dir.clone()), |_| {
            std::thread::Builder::new().spawn(|| {})
        })
        .unwrap();
        assert_eq!(
            host.0.lock().unwrap().read(0).unwrap()["public"]["phase"],
            "lobby"
        );
        let locked = setup(Ok(dir.clone()), no_clock).err().unwrap();
        assert!(matches!(
            locked.downcast_ref::<std::fs::TryLockError>(),
            Some(std::fs::TryLockError::WouldBlock)
        ));
        drop(host);
        std::fs::remove_file(dir.join("studio.lock")).unwrap();
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}

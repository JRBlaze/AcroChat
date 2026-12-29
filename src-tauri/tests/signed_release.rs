//! Release check. Use the updater itself, with a mock older host and no installation.
use std::{fs, path::PathBuf};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::{Builder, UpdaterExt};

#[tokio::test]
async fn release_signatures() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let mut context = mock_context(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config["plugins"]["updater"].clone());
    let app = mock_builder()
        .plugin(Builder::new().build())
        .build(context)
        .unwrap();
    let local = std::env::var_os("ACROCHAT_RELEASE_DIR").map(PathBuf::from);
    let online = std::env::var_os("ACROCHAT_VERIFY_PUBLIC").is_some();
    for key in [
        "windows-x86_64",
        "darwin-x86_64",
        "darwin-aarch64",
        "linux-x86_64-deb",
        "linux-x86_64-rpm",
    ] {
        let client = app
            .updater_builder()
            .target(key)
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .unwrap();
        let candidate = if let Some(root) = &local {
            let manifest =
                serde_json::from_slice(&fs::read(root.join("latest.json")).unwrap()).unwrap();
            client.restore_update(manifest).unwrap()
        } else if online {
            client.check().await.unwrap()
        } else {
            assert!(
                client
                    .restore_update(serde_json::json!({"version":"0.0.0","platforms":{}}))
                    .unwrap()
                    .is_none()
            );
            continue;
        };
        let mut update = candidate.expect("release must have a newer version");
        assert_eq!(update.version, env!("CARGO_PKG_VERSION"));
        let prefix = format!(
            "https://github.com/JRBlaze/AcroChat/releases/download/v{}/",
            update.version
        );
        let file = update
            .download_url
            .as_str()
            .strip_prefix(&prefix)
            .unwrap()
            .to_owned();
        assert!(!file.contains(['/', '\\']));
        let mut data = if let Some(root) = &local {
            fs::read(root.join(&file)).unwrap()
        } else {
            update.timeout = Some(std::time::Duration::from_secs(90));
            update.download(|_, _| {}, || {}).await.unwrap()
        };
        update.verify(&data).unwrap();
        data[0] ^= 1;
        assert!(update.verify(&data).is_err());
        println!("Verified {key} from {file}");
    }
}

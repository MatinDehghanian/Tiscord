//! Signed auto-updater powered by `tauri-plugin-updater`.
//! Supports both stable releases and `dev` pre-releases by resolving the newest matching
//! GitHub Release that contains a signed `latest.json` manifest, then letting Tauri verify
//! the Ed25519 signature and install the update natively.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;
use url::Url;

const RELEASES_API: &str =
    "https://api.github.com/repos/MatinDehghanian/Tiscord/releases?per_page=15";
const STABLE_LATEST_JSON: &str =
    "https://github.com/MatinDehghanian/Tiscord/releases/latest/download/latest.json";

#[derive(Default)]
pub struct PendingUpdate(pub Mutex<Option<Update>>);

#[derive(Serialize, Clone)]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

#[derive(Deserialize)]
struct GhRelease {
    draft: bool,
    prerelease: bool,
    assets: Vec<GhAsset>,
}

#[derive(Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

async fn resolve_manifest_url(include_prerelease: bool) -> Url {
    if !include_prerelease {
        return Url::parse(STABLE_LATEST_JSON).expect("static url");
    }
    let client = reqwest::Client::builder()
        .user_agent("tiscord-desktop-updater")
        .timeout(std::time::Duration::from_secs(12))
        .build();
    if let Ok(client) = client
        && let Ok(resp) = client.get(RELEASES_API).send().await
        && resp.status().is_success()
        && let Ok(releases) = resp.json::<Vec<GhRelease>>().await
    {
        for rel in releases {
            if rel.draft || (!include_prerelease && rel.prerelease) {
                continue;
            }
            if let Some(asset) = rel.assets.into_iter().find(|a| a.name == "latest.json")
                && let Ok(u) = Url::parse(&asset.browser_download_url)
            {
                return u;
            }
        }
    }
    Url::parse(STABLE_LATEST_JSON).expect("static url")
}

#[tauri::command]
pub fn updater_current_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    include_prerelease: bool,
) -> Result<Option<UpdateInfo>, String> {
    let endpoint = resolve_manifest_url(include_prerelease).await;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;

    let update = updater.check().await.map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        body: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *pending.0.lock().await = update;
    Ok(info)
}

#[tauri::command]
pub async fn updater_install(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<(), String> {
    let update = pending
        .0
        .lock()
        .await
        .take()
        .ok_or_else(|| "No pending update — check for updates first".to_string())?;

    let mut downloaded: u64 = 0;
    let app_progress = app.clone();
    update
        .download_and_install(
            move |chunk_len, content_length| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                let _ = app_progress.emit(
                    "updater-progress",
                    UpdateProgress {
                        downloaded,
                        total: content_length,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;

    // On Windows NSIS passive install the installer exits the app automatically;
    // on macOS/Linux (and as a fallback) restart explicitly into the new binary.
    app.restart();
}

//! Interactive Bot Apps & First-Class Music Player (`music-player`).
//!
//! Architecture synthesized from:
//! - **JMusicBot** (`jagrosh/MusicBot`): `FairQueue` interleaving algorithm, DJ role tier,
//!   requester ownership, linear/fair queue modes, repeat modes (`off`/`track`/`queue`).
//! - **Just-Some-Bots/MusicBot**: Persistent SQLite queue surviving restarts, Auto-Playlist
//!   fallback with shuffle & auto-yield, background next-track pre-fetching, queue/duration caps.
//! - **Muse** (`museofficial/muse`): **100% Pure-Rust Native Resolver** (`media_resolver.rs` —
//!   zero Python, zero `yt-dlp`, zero `ffmpeg`), Spotify-to-YouTube auto-conversion pipeline
//!   (API credentials optional + key-free embed/oEmbed fallback) with candidate scoring, local
//!   LRU disk cache, client-side volume normalization & speaking auto-ducking.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json,
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{io::AsyncReadExt, io::AsyncSeekExt, sync::Mutex};
use url::Url;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    media_resolver::{ArtistProfile, NativeResolver, ResolvedStream, interleave_artist_tracks},
    new_id, now,
    roles::{
        PERM_ADMINISTRATOR, PERM_MANAGE_MUSIC, PERM_MANAGE_SERVER, effective_permissions, has_perm,
    },
};

const MAX_PLAYLIST_IMPORT: usize = 100;
const MAX_SEARCH_RESULTS: usize = 10;
const STREAM_TOKEN_TTL_SECS: i64 = 6 * 3600;
const DEFAULT_CACHE_LIMIT_MB: u64 = 1024;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------- Pure-Rust Native Music Engine (no yt-dlp / ffmpeg / Python) ----------

#[derive(Clone, Debug, Serialize)]
pub struct EngineStatus {
    pub engine: String,
    pub native_rust: bool,
    pub youtube_innertube: bool,
    pub youtube_cookie_configured: bool,
    pub soundcloud_v2: bool,
    pub spotify_api_configured: bool,
    pub invidious_fallbacks: usize,
    pub piped_fallbacks: usize,
    pub proxy_configured: bool,
    pub cache_dir: String,
    pub cache_limit_mb: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct CacheStats {
    pub file_count: usize,
    pub total_bytes: u64,
    pub limit_bytes: u64,
    pub cache_dir: String,
}

#[derive(Clone)]
struct MusicRuntimeConfig {
    cache_limit_bytes: u64,
    spotify_client_id: Option<String>,
    spotify_client_secret: Option<String>,
    proxy_url: Option<String>,
}

const MUSIC_UA: &str = "Mozilla/5.0 (compatible; TiscordMusicBot/1.0)";

#[derive(Clone)]
pub struct MusicEngine {
    resolver: NativeResolver,
    cache_dir: PathBuf,
    runtime: Arc<std::sync::RwLock<MusicRuntimeConfig>>,
    http: Arc<std::sync::RwLock<Client>>,
    spotify_token: Arc<Mutex<Option<(String, i64)>>>,
    inflight_downloads: Arc<Mutex<HashSet<String>>>,
    prefetch_workers: Arc<Mutex<HashSet<String>>>,
}

impl MusicEngine {
    pub fn from_env(upload_dir: &str) -> Self {
        let cache_dir = std::env::var("TISCORD_MUSIC_CACHE_DIR")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(upload_dir).join("music-cache"));
        let cache_limit_mb = std::env::var("TISCORD_MUSIC_CACHE_LIMIT_MB")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_CACHE_LIMIT_MB)
            .clamp(64, 51_200);
        let spotify_client_id = std::env::var("SPOTIFY_CLIENT_ID")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let spotify_client_secret = std::env::var("SPOTIFY_CLIENT_SECRET")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let proxy_url = std::env::var("TISCORD_MUSIC_PROXY")
            .ok()
            .and_then(|v| crate::media_resolver::validate_proxy_url(&v).ok())
            .filter(|v| !v.is_empty());
        let http = crate::media_resolver::build_outbound_client(15, MUSIC_UA, proxy_url.as_deref())
            .unwrap_or_else(|_| {
                crate::media_resolver::build_outbound_client(15, MUSIC_UA, None)
                    .expect("music reqwest client")
            });
        Self {
            resolver: NativeResolver::from_env(),
            cache_dir,
            runtime: Arc::new(std::sync::RwLock::new(MusicRuntimeConfig {
                cache_limit_bytes: cache_limit_mb * 1024 * 1024,
                spotify_client_id,
                spotify_client_secret,
                proxy_url,
            })),
            http: Arc::new(std::sync::RwLock::new(http)),
            spotify_token: Arc::new(Mutex::new(None)),
            inflight_downloads: Arc::new(Mutex::new(HashSet::new())),
            prefetch_workers: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    fn client(&self) -> Client {
        self.http.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn apply_runtime_config(
        &self,
        yt_cookie: Option<String>,
        proxy_url: Option<String>,
        sc_client_id_override: Option<String>,
        invidious_instances: Vec<String>,
        piped_instances: Vec<String>,
        spotify_client_id: Option<String>,
        spotify_client_secret: Option<String>,
        cache_limit_mb: u64,
    ) {
        let norm_proxy = proxy_url
            .and_then(|s| crate::media_resolver::validate_proxy_url(&s).ok())
            .filter(|s| !s.is_empty());
        self.resolver.apply_config(
            sc_client_id_override,
            yt_cookie,
            norm_proxy.clone(),
            invidious_instances,
            piped_instances,
        );
        let (creds_changed, proxy_changed) = {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            let new_cid = spotify_client_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let new_sec = spotify_client_secret
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let c_changed = rt.spotify_client_id != new_cid || rt.spotify_client_secret != new_sec;
            let p_changed = rt.proxy_url != norm_proxy;
            rt.spotify_client_id = new_cid;
            rt.spotify_client_secret = new_sec;
            rt.proxy_url = norm_proxy.clone();
            rt.cache_limit_bytes = cache_limit_mb.clamp(64, 51_200) * 1024 * 1024;
            (c_changed, p_changed)
        };
        if proxy_changed
            && let Ok(new_client) =
                crate::media_resolver::build_outbound_client(15, MUSIC_UA, norm_proxy.as_deref())
        {
            *self.http.write().unwrap_or_else(|e| e.into_inner()) = new_client;
        }
        if creds_changed {
            *self.spotify_token.lock().await = None;
        }
    }

    pub fn proxy_info(&self) -> crate::media_resolver::ProxyInfo {
        self.resolver.proxy_info()
    }

    pub async fn debug_youtube(&self, input: &str) -> Value {
        self.resolver.debug_youtube(input).await
    }

    pub fn sidecar_info(&self) -> Value {
        self.resolver.sidecar_info()
    }

    pub async fn test_sidecar(&self) -> Value {
        self.resolver.test_sidecar().await
    }

    pub fn apply_sidecar_config(&self, url: Option<String>, token: Option<String>) {
        self.resolver.apply_sidecar_config(url, token);
    }

    pub async fn test_proxy(&self) -> Value {
        let info = self.proxy_info();
        let client = self.client();
        let targets = [
            ("YouTube Music", "https://music.youtube.com/robots.txt"),
            ("SoundCloud", "https://soundcloud.com/robots.txt"),
            (
                "Spotify",
                "https://open.spotify.com/oembed?url=https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
            ),
        ];
        let mut results = Vec::with_capacity(targets.len());
        for (platform, url) in targets {
            let started = std::time::Instant::now();
            match client
                .get(url)
                .timeout(Duration::from_secs(10))
                .send()
                .await
            {
                Ok(resp) => {
                    let status = resp.status();
                    results.push(json!({
                        "platform": platform,
                        "url": url,
                        "ok": status.is_success() || status.is_redirection(),
                        "status": status.as_u16(),
                        "elapsed_ms": started.elapsed().as_millis() as u64,
                        "error": Value::Null,
                    }));
                }
                Err(err) => {
                    results.push(json!({
                        "platform": platform,
                        "url": url,
                        "ok": false,
                        "status": Value::Null,
                        "elapsed_ms": started.elapsed().as_millis() as u64,
                        "error": err.to_string(),
                    }));
                }
            }
        }
        json!({
            "via_proxy": info.configured,
            "proxy": info,
            "results": results,
        })
    }

    pub fn cookie_stats(&self) -> crate::media_resolver::CookieStats {
        self.resolver.cookie_stats()
    }

    pub fn cookie_pool_views(&self) -> Vec<crate::media_resolver::CookieEntryView> {
        self.resolver.cookie_pool_views()
    }

    pub fn reset_cookie_health(&self, id: &str) {
        self.resolver.reset_cookie_health(id);
    }

    pub fn has_sc_override(&self) -> bool {
        self.resolver.has_sc_override()
    }

    pub fn fallback_lists(&self) -> (Vec<String>, Vec<String>) {
        self.resolver.fallback_lists()
    }

    pub async fn refresh_soundcloud_client_id(&self) -> ApiResult<bool> {
        self.resolver.refresh_soundcloud_client_id().await
    }

    pub async fn cache_stats(&self) -> CacheStats {
        let limit_bytes = self
            .runtime
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .cache_limit_bytes;
        let mut file_count = 0usize;
        let mut total_bytes = 0u64;
        if let Ok(mut rd) = tokio::fs::read_dir(&self.cache_dir).await {
            while let Ok(Some(e)) = rd.next_entry().await {
                if let Ok(meta) = e.metadata().await
                    && meta.is_file()
                {
                    file_count += 1;
                    total_bytes = total_bytes.saturating_add(meta.len());
                }
            }
        }
        CacheStats {
            file_count,
            total_bytes,
            limit_bytes,
            cache_dir: self.cache_dir.display().to_string(),
        }
    }

    pub async fn clear_cache(&self) -> (usize, u64) {
        let mut removed_files = 0usize;
        let mut freed_bytes = 0u64;
        let Ok(mut rd) = tokio::fs::read_dir(&self.cache_dir).await else {
            return (0, 0);
        };
        while let Ok(Some(e)) = rd.next_entry().await {
            if let Ok(meta) = e.metadata().await
                && meta.is_file()
            {
                let len = meta.len();
                if tokio::fs::remove_file(e.path()).await.is_ok() {
                    removed_files += 1;
                    freed_bytes = freed_bytes.saturating_add(len);
                }
            }
        }
        (removed_files, freed_bytes)
    }

    pub async fn test_resolve(&self, input: &str, source: &str) -> Value {
        let started = std::time::Instant::now();
        let classified = classify_input(input, source);
        let outcome: Result<(String, Vec<TrackDraft>), ApiError> = match classified {
            ClassifiedInput::Spotify { kind, id } => self
                .fetch_spotify_tracks(&kind, &id)
                .await
                .map(|(name, tracks)| {
                    (
                        name.unwrap_or_else(|| format!("spotify:{kind}:{id}")),
                        tracks,
                    )
                }),
            ClassifiedInput::YouTubeMusicUrl(u) => self
                .extract_url_tracks(&u, "ytmusic")
                .await
                .map(|tracks| ("ytmusic_url".to_string(), tracks)),
            ClassifiedInput::YouTubeUrl(u) => self
                .extract_url_tracks(&u, "youtube")
                .await
                .map(|tracks| ("youtube_url".to_string(), tracks)),
            ClassifiedInput::SoundCloudUrl(u) => self
                .extract_url_tracks(&u, "soundcloud")
                .await
                .map(|tracks| ("soundcloud_url".to_string(), tracks)),
            ClassifiedInput::DirectUrl(u) => self
                .extract_url_tracks(&u, "url")
                .await
                .map(|tracks| ("direct_url".to_string(), tracks)),
            ClassifiedInput::Search { query, source } => self
                .search(&query, &source, 3)
                .await
                .map(|tracks| (format!("search:{source}"), tracks)),
        };
        let elapsed_ms = started.elapsed().as_millis() as u64;
        match outcome {
            Ok((kind, tracks)) => {
                let sample: Vec<Value> = tracks
                    .iter()
                    .take(5)
                    .map(|t| {
                        json!({
                            "title": t.title,
                            "artist": t.artist,
                            "duration_ms": t.duration_ms,
                            "source": t.source,
                            "source_url": t.source_url,
                        })
                    })
                    .collect();
                json!({
                    "ok": true,
                    "kind": kind,
                    "elapsed_ms": elapsed_ms,
                    "count": tracks.len(),
                    "sample": sample,
                })
            }
            Err(err) => json!({
                "ok": false,
                "elapsed_ms": elapsed_ms,
                "error": format!("{err:?}"),
            }),
        }
    }

    pub async fn status(&self) -> EngineStatus {
        let (inv_count, piped_count) = self.resolver.fallback_counts();
        let (spotify_configured, cache_limit_bytes) = {
            let rt = self.runtime.read().unwrap_or_else(|e| e.into_inner());
            (
                rt.spotify_client_id.is_some() && rt.spotify_client_secret.is_some(),
                rt.cache_limit_bytes,
            )
        };
        EngineStatus {
            engine: "Tiscord Native Rust Resolver".into(),
            native_rust: true,
            youtube_innertube: true,
            youtube_cookie_configured: self.resolver.has_yt_cookie(),
            soundcloud_v2: true,
            spotify_api_configured: spotify_configured,
            invidious_fallbacks: inv_count,
            piped_fallbacks: piped_count,
            proxy_configured: self.resolver.has_proxy(),
            cache_dir: self.cache_dir.display().to_string(),
            cache_limit_mb: cache_limit_bytes / (1024 * 1024),
        }
    }

    async fn find_cached_file(&self, key: &str) -> Option<PathBuf> {
        if key.len() != 64 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        for ext in ["opus", "webm", "m4a", "mp3", "ogg", "mp4"] {
            let p = self.cache_dir.join(format!("{key}.{ext}"));
            if let Ok(meta) = tokio::fs::metadata(&p).await
                && meta.is_file()
                && meta.len() > 0
            {
                return Some(p);
            }
        }
        None
    }

    async fn evict_lru_cache(&self) {
        let Ok(mut rd) = tokio::fs::read_dir(&self.cache_dir).await else {
            return;
        };
        let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut total = 0u64;
        while let Ok(Some(e)) = rd.next_entry().await {
            if let Ok(meta) = e.metadata().await
                && meta.is_file()
            {
                let len = meta.len();
                let ts = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                total += len;
                entries.push((e.path(), len, ts));
            }
        }
        let limit = self
            .runtime
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .cache_limit_bytes;
        if total <= limit {
            return;
        }
        entries.sort_by_key(|(_, _, ts)| *ts);
        for (path, len, _) in entries {
            if total <= limit {
                break;
            }
            if tokio::fs::remove_file(&path).await.is_ok() {
                total = total.saturating_sub(len);
            }
        }
    }

    pub async fn search(
        &self,
        query: &str,
        source: &str,
        limit: usize,
    ) -> ApiResult<Vec<TrackDraft>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(vec![]);
        }
        let n = limit.clamp(1, MAX_SEARCH_RESULTS);
        match source {
            "sc" | "soundcloud" => self.resolver.search_soundcloud(q, n).await,
            "yt" | "youtube" => self.resolver.search_youtube(q, false, n).await,
            "ytmusic" | "ytm" => self.resolver.search_youtube(q, true, n).await,
            // Smart unified search: YT Music songs first, automatically falling back to SoundCloud.
            _ => {
                if let Ok(mut yt) = self.resolver.search_youtube(q, true, n).await
                    && !yt.is_empty()
                {
                    yt.truncate(n);
                    return Ok(yt);
                }
                self.resolver.search_soundcloud(q, n).await
            }
        }
    }

    pub async fn extract_url_tracks(&self, url: &str, source: &str) -> ApiResult<Vec<TrackDraft>> {
        match source {
            "youtube" | "ytmusic" => self.resolver.extract_youtube_url(url, source).await,
            "soundcloud" => self.resolver.extract_soundcloud_url(url).await,
            _ => {
                crate::media_resolver::validate_public_http_url_with_proxy(
                    url,
                    self.resolver.has_proxy(),
                )
                .await?;
                let title = Url::parse(url)
                    .ok()
                    .and_then(|u| {
                        u.path_segments()
                            .and_then(|mut s| s.next_back().map(String::from))
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Audio Stream".into());
                Ok(vec![TrackDraft {
                    title: title.chars().take(200).collect(),
                    artist: String::new(),
                    duration_ms: 0,
                    source: "url".into(),
                    source_url: url.to_string(),
                    resolved_query: url.to_string(),
                    thumbnail_url: None,
                }])
            }
        }
    }

    /// Ensures the audio for `target` is resolved via pure-Rust extractors and cached on disk.
    pub async fn ensure_cached(
        &self,
        target: &str,
        expected_title: &str,
        expected_artist: &str,
        expected_duration_ms: i64,
    ) -> ApiResult<(PathBuf, Option<ResolvedStream>)> {
        tokio::fs::create_dir_all(&self.cache_dir)
            .await
            .map_err(|e| ApiError::Internal(format!("music cache dir error: {e}")))?;
        let key = NativeResolver::cache_key(target);
        if let Some(existing) = self.find_cached_file(&key).await {
            return Ok((existing, None));
        }

        // Prevent duplicate concurrent downloads of the same key.
        {
            let mut inflight = self.inflight_downloads.lock().await;
            if inflight.contains(&key) {
                drop(inflight);
                for _ in 0..45 {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    if let Some(p) = self.find_cached_file(&key).await {
                        return Ok((p, None));
                    }
                    if !self.inflight_downloads.lock().await.contains(&key) {
                        break;
                    }
                }
                if let Some(p) = self.find_cached_file(&key).await {
                    return Ok((p, None));
                }
            } else {
                inflight.insert(key.clone());
            }
        }

        struct Guard {
            set: Arc<Mutex<HashSet<String>>>,
            key: String,
        }
        impl Drop for Guard {
            fn drop(&mut self) {
                let set = self.set.clone();
                let key = self.key.clone();
                tokio::spawn(async move {
                    set.lock().await.remove(&key);
                });
            }
        }
        let _guard = Guard {
            set: self.inflight_downloads.clone(),
            key: key.clone(),
        };

        // When the optional yt-dlp + bgutil sidecar is configured, prefer it for YouTube URLs
        // (it handles n-sig deciphering and PO Tokens natively while reusing our proxy & cookie pool).
        if let Some(vid) = crate::media_resolver::extract_youtube_video_id(target)
            && let Some(sidecar_res) = self
                .resolver
                .download_youtube_via_sidecar(&vid, &self.cache_dir, &key)
                .await
        {
            match sidecar_res {
                Ok((p, r)) => {
                    self.evict_lru_cache().await;
                    return Ok((p, Some(r)));
                }
                Err(e) => {
                    tracing::warn!(
                        video_id = %vid,
                        err = ?e,
                        "yt-dlp sidecar failed, falling back to native resolver"
                    );
                }
            }
        }

        let resolved = self
            .resolver
            .resolve_target(
                target,
                expected_title,
                expected_artist,
                expected_duration_ms,
            )
            .await?;
        let save_key_for = |stream: &ResolvedStream| -> String {
            // Never save a SoundCloud fallback under a YouTube/YT Music target's cache key,
            // otherwise future plays silently serve the old fallback audio even after YouTube recovers.
            if stream.matched_source.as_deref() == Some("soundcloud")
                && !target.contains("soundcloud.com/")
            {
                let fallback_id = stream
                    .matched_title
                    .as_deref()
                    .unwrap_or(&stream.webpage_url);
                NativeResolver::cache_key(&format!(
                    "fallback:sc:{}:{}",
                    stream.webpage_url, fallback_id
                ))
            } else {
                key.clone()
            }
        };
        let primary_key = save_key_for(&resolved);
        let (path, final_resolved) = match self
            .resolver
            .download_to_cache(&resolved, &self.cache_dir, &primary_key)
            .await
        {
            Ok(p) => (p, resolved),
            Err(dl_err) => {
                tracing::warn!(
                    target = %target,
                    title = %expected_title,
                    matched_source = ?resolved.matched_source,
                    err = ?dl_err,
                    "primary audio download failed"
                );
                // Second-line fallback: if a resolved YouTube CDN URL expired or returned 403/401
                // after probing (e.g. IP/PO-token enforcement), seamlessly try SoundCloud.
                let is_403 = matches!(
                    &dl_err,
                    ApiError::BadRequestMsg(m)
                        if m.contains("HTTP 403")
                            || m.contains("HTTP 401")
                            || m.contains("HTTP 410")
                );
                let already_sc = target.contains("soundcloud.com/")
                    || resolved.matched_source.as_deref() == Some("soundcloud");
                if is_403
                    && !already_sc
                    && !expected_title.trim().is_empty()
                    && let Some(sc_stream) = self
                        .resolver
                        .fallback_soundcloud_match(
                            expected_title,
                            expected_artist,
                            expected_duration_ms,
                        )
                        .await
                    && let Ok(p) = self
                        .resolver
                        .download_to_cache(&sc_stream, &self.cache_dir, &save_key_for(&sc_stream))
                        .await
                {
                    (p, sc_stream)
                } else {
                    return Err(dl_err);
                }
            }
        };
        self.evict_lru_cache().await;
        Ok((path, Some(final_resolved)))
    }

    async fn spotify_api_token(&self) -> Option<String> {
        let (cid, secret) = {
            let rt = self.runtime.read().unwrap_or_else(|e| e.into_inner());
            (
                rt.spotify_client_id.clone()?,
                rt.spotify_client_secret.clone()?,
            )
        };
        {
            let guard = self.spotify_token.lock().await;
            if let Some((tok, exp)) = guard.as_ref()
                && *exp > now() + 30
            {
                return Some(tok.clone());
            }
        }
        let res = self
            .client()
            .post("https://accounts.spotify.com/api/token")
            .basic_auth(&cid, Some(&secret))
            .header("content-type", "application/x-www-form-urlencoded")
            .body("grant_type=client_credentials")
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let body = res.text().await.ok()?;
        let v: Value = serde_json::from_str(&body).ok()?;
        let tok = v.get("access_token")?.as_str()?.to_string();
        let expires = v.get("expires_in").and_then(Value::as_i64).unwrap_or(3600);
        *self.spotify_token.lock().await = Some((tok.clone(), now() + expires));
        Some(tok)
    }

    /// Muse-style Spotify auto-conversion: fetches track/album/playlist metadata (using official API
    /// if configured, otherwise falling back seamlessly to Spotify's key-free public embed page).
    pub async fn fetch_spotify_tracks(
        &self,
        kind: &str,
        id: &str,
    ) -> ApiResult<(Option<String>, Vec<TrackDraft>)> {
        if let Some(token) = self.spotify_api_token().await
            && let Ok(res) = self.fetch_spotify_via_api(&token, kind, id).await
            && !res.1.is_empty()
        {
            return Ok(res);
        }
        self.fetch_spotify_via_embed(kind, id).await
    }

    async fn fetch_spotify_via_api(
        &self,
        token: &str,
        kind: &str,
        id: &str,
    ) -> ApiResult<(Option<String>, Vec<TrackDraft>)> {
        let endpoint = match kind {
            "track" => format!("https://api.spotify.com/v1/tracks/{id}"),
            "album" => format!("https://api.spotify.com/v1/albums/{id}"),
            "playlist" => format!("https://api.spotify.com/v1/playlists/{id}"),
            _ => return Err(ApiError::BadRequest("unsupported Spotify link type")),
        };
        let res = self
            .client()
            .get(&endpoint)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| ApiError::Internal(format!("Spotify API request failed: {e}")))?;
        if !res.status().is_success() {
            return Err(ApiError::BadRequest("Spotify API could not load that item"));
        }
        let body = res
            .text()
            .await
            .map_err(|e| ApiError::Internal(format!("failed to read Spotify API body: {e}")))?;
        let v: Value = serde_json::from_str(&body)
            .map_err(|e| ApiError::Internal(format!("invalid Spotify API JSON: {e}")))?;
        Ok(parse_spotify_api_json(kind, &v))
    }

    async fn fetch_spotify_via_embed(
        &self,
        kind: &str,
        id: &str,
    ) -> ApiResult<(Option<String>, Vec<TrackDraft>)> {
        let embed_url = format!("https://open.spotify.com/embed/{kind}/{id}");
        let res = self
            .client()
            .get(&embed_url)
            .send()
            .await
            .map_err(|e| ApiError::Internal(format!("failed to reach Spotify embed: {e}")))?;
        if !res.status().is_success() {
            return Err(ApiError::BadRequest(
                "could not load Spotify link (make sure the playlist/album/track is public)",
            ));
        }
        let html = res
            .text()
            .await
            .map_err(|e| ApiError::Internal(format!("failed to read Spotify embed: {e}")))?;
        if let Some(parsed) = parse_spotify_embed_html(kind, id, &html)
            && !parsed.1.is_empty()
        {
            return Ok(parsed);
        }
        // Minimal oEmbed fallback for single tracks or locked embeds.
        let oembed_url =
            format!("https://open.spotify.com/oembed?url=https://open.spotify.com/{kind}/{id}");
        if let Ok(r) = self.client().get(&oembed_url).send().await
            && r.status().is_success()
            && let Ok(text) = r.text().await
            && let Ok(v) = serde_json::from_str::<Value>(&text)
            && let Some(title) = v.get("title").and_then(Value::as_str)
        {
            let thumb = v
                .get("thumbnail_url")
                .and_then(Value::as_str)
                .map(String::from);
            let draft = TrackDraft {
                title: title.to_string(),
                artist: String::new(),
                duration_ms: 0,
                source: "spotify".into(),
                source_url: format!("https://open.spotify.com/{kind}/{id}"),
                resolved_query: format!("ytsearch1:{title} audio"),
                thumbnail_url: thumb,
            };
            return Ok((Some(title.to_string()), vec![draft]));
        }
        Err(ApiError::BadRequest(
            "could not extract tracks from Spotify link (configure SPOTIFY_CLIENT_ID/SECRET or check visibility)",
        ))
    }
}

// ---------- Pure helpers: FairQueue, source classification, Spotify parsing ----------

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackDraft {
    pub title: String,
    pub artist: String,
    pub duration_ms: i64,
    pub source: String, // youtube | ytmusic | soundcloud | spotify | url
    pub source_url: String,
    pub resolved_query: String,
    pub thumbnail_url: Option<String>,
}

/// Exact port of **JMusicBot**'s `FairQueue.add()` interleaving algorithm.
/// Returns the insertion index inside `existing_requesters` so no user monopolizes the queue.
pub fn fair_insert_index(existing_requesters: &[String], requester_id: &str) -> usize {
    let mut last_idx: Option<usize> = None;
    for (i, r) in existing_requesters.iter().enumerate().rev() {
        if r == requester_id {
            last_idx = Some(i);
            break;
        }
    }
    let mut idx = last_idx.map(|i| i + 1).unwrap_or(0);
    let mut seen = HashSet::new();
    while idx < existing_requesters.len() {
        let r = &existing_requesters[idx];
        if seen.contains(r.as_str()) {
            break;
        }
        seen.insert(r.as_str());
        idx += 1;
    }
    idx
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClassifiedInput {
    Spotify { kind: String, id: String },
    YouTubeMusicUrl(String),
    YouTubeUrl(String),
    SoundCloudUrl(String),
    DirectUrl(String),
    Search { query: String, source: String },
}

pub fn classify_input(raw: &str, default_source: &str) -> ClassifiedInput {
    let s = raw.trim();
    // Handle spotify:track:ID / spotify:playlist:ID / spotify:album:ID URIs
    if let Some(rest) = s.strip_prefix("spotify:") {
        let parts: Vec<&str> = rest.split(':').collect();
        if parts.len() >= 2
            && matches!(parts[0], "track" | "album" | "playlist")
            && parts[1].chars().all(|c| c.is_ascii_alphanumeric())
            && !parts[1].is_empty()
        {
            return ClassifiedInput::Spotify {
                kind: parts[0].to_string(),
                id: parts[1].to_string(),
            };
        }
    }

    if let Ok(url) = Url::parse(s)
        && matches!(url.scheme(), "http" | "https")
    {
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        if host == "open.spotify.com" || host.ends_with(".spotify.com") {
            let segs: Vec<&str> = url
                .path_segments()
                .map(|it| it.filter(|p| !p.is_empty()).collect())
                .unwrap_or_default();
            // Skip optional locale prefix like /intl-en/playlist/...
            let offset = if segs.first().is_some_and(|p| p.starts_with("intl-")) {
                1
            } else {
                0
            };
            if segs.len() >= offset + 2 {
                let kind = segs[offset];
                let id = segs[offset + 1];
                if matches!(kind, "track" | "album" | "playlist")
                    && !id.is_empty()
                    && id.chars().all(|c| c.is_ascii_alphanumeric())
                {
                    return ClassifiedInput::Spotify {
                        kind: kind.to_string(),
                        id: id.to_string(),
                    };
                }
            }
        }
        if host == "music.youtube.com" {
            return ClassifiedInput::YouTubeMusicUrl(s.to_string());
        }
        if host == "youtube.com"
            || host == "www.youtube.com"
            || host == "m.youtube.com"
            || host == "youtu.be"
        {
            return ClassifiedInput::YouTubeUrl(s.to_string());
        }
        if host == "soundcloud.com" || host == "www.soundcloud.com" || host == "on.soundcloud.com" {
            return ClassifiedInput::SoundCloudUrl(s.to_string());
        }
        return ClassifiedInput::DirectUrl(s.to_string());
    }

    let source = match default_source {
        "sc" | "soundcloud" => "soundcloud",
        "ytmusic" | "ytm" => "ytmusic",
        "yt" | "youtube" => "youtube",
        _ => "auto",
    };
    ClassifiedInput::Search {
        query: s.to_string(),
        source: source.to_string(),
    }
}

pub fn parse_spotify_api_json(kind: &str, v: &Value) -> (Option<String>, Vec<TrackDraft>) {
    let join_artists = |item: &Value| -> String {
        item.get("artists")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a.get("name").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default()
    };
    let track_draft = |t: &Value, fallback_cover: Option<&str>| -> Option<TrackDraft> {
        let title = t.get("name").and_then(Value::as_str)?.trim();
        let artist = join_artists(t);
        let duration_ms = t.get("duration_ms").and_then(Value::as_i64).unwrap_or(0);
        let id = t.get("id").and_then(Value::as_str).unwrap_or_default();
        let source_url = t
            .get("external_urls")
            .and_then(|u| u.get("spotify"))
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| format!("https://open.spotify.com/track/{id}"));
        let cover = t
            .get("album")
            .and_then(|a| a.get("images"))
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|img| img.get("url"))
            .and_then(Value::as_str)
            .or(fallback_cover)
            .map(String::from);
        let q = if artist.is_empty() {
            format!("ytsearch1:{title} audio")
        } else {
            format!("ytsearch1:{artist} - {title} audio")
        };
        Some(TrackDraft {
            title: title.chars().take(200).collect(),
            artist: artist.chars().take(120).collect(),
            duration_ms,
            source: "spotify".into(),
            source_url,
            resolved_query: q,
            thumbnail_url: cover,
        })
    };

    let name = v.get("name").and_then(Value::as_str).map(String::from);
    let cover = v
        .get("images")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|img| img.get("url"))
        .and_then(Value::as_str);

    let mut tracks = Vec::new();
    match kind {
        "track" => {
            if let Some(d) = track_draft(v, cover) {
                tracks.push(d);
            }
        }
        "album" => {
            if let Some(items) = v
                .get("tracks")
                .and_then(|t| t.get("items"))
                .and_then(Value::as_array)
            {
                for it in items.iter().take(MAX_PLAYLIST_IMPORT) {
                    if let Some(d) = track_draft(it, cover) {
                        tracks.push(d);
                    }
                }
            }
        }
        "playlist" => {
            if let Some(items) = v
                .get("tracks")
                .and_then(|t| t.get("items"))
                .and_then(Value::as_array)
            {
                for it in items.iter().take(MAX_PLAYLIST_IMPORT) {
                    if let Some(track) = it.get("track")
                        && let Some(d) = track_draft(track, cover)
                    {
                        tracks.push(d);
                    }
                }
            }
        }
        _ => {}
    }
    (name, tracks)
}

pub fn parse_spotify_embed_html(
    kind: &str,
    id: &str,
    html: &str,
) -> Option<(Option<String>, Vec<TrackDraft>)> {
    let marker = "id=\"__NEXT_DATA__\"";
    let start = html.find(marker)?;
    let gt = html[start..].find('>')? + start + 1;
    let end = html[gt..].find("</script>")? + gt;
    let data: Value = serde_json::from_str(html[gt..end].trim()).ok()?;
    let entity = data
        .get("props")?
        .get("pageProps")?
        .get("state")?
        .get("data")?
        .get("entity")?;
    let name = entity
        .get("name")
        .or_else(|| entity.get("title"))
        .and_then(Value::as_str)
        .map(String::from);
    let cover = entity
        .get("visualIdentity")
        .and_then(|v| v.get("image"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|i| i.get("url"))
        .and_then(Value::as_str)
        .or_else(|| {
            entity
                .get("coverArt")
                .and_then(|c| c.get("sources"))
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(|i| i.get("url"))
                .and_then(Value::as_str)
        });

    let mut tracks = Vec::new();
    if let Some(list) = entity.get("trackList").and_then(Value::as_array) {
        for item in list.iter().take(MAX_PLAYLIST_IMPORT) {
            let Some(title) = item.get("title").and_then(Value::as_str).map(str::trim) else {
                continue;
            };
            if title.is_empty() {
                continue;
            }
            let artist = item
                .get("subtitle")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .replace('\u{00a0}', " ")
                .trim()
                .to_string();
            let duration_ms = item.get("duration").and_then(Value::as_i64).unwrap_or(0);
            let uri = item.get("uri").and_then(Value::as_str).unwrap_or_default();
            let source_url = if let Some(tid) = uri.strip_prefix("spotify:track:") {
                format!("https://open.spotify.com/track/{tid}")
            } else {
                format!("https://open.spotify.com/{kind}/{id}")
            };
            let q = if artist.is_empty() {
                format!("ytsearch1:{title} audio")
            } else {
                format!("ytsearch1:{artist} - {title} audio")
            };
            tracks.push(TrackDraft {
                title: title.chars().take(200).collect(),
                artist: artist.chars().take(120).collect(),
                duration_ms,
                source: "spotify".into(),
                source_url,
                resolved_query: q,
                thumbnail_url: cover.map(String::from),
            });
        }
    } else if kind == "track"
        && let Some(title) = name.as_deref()
    {
        let artist = entity
            .get("artists")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a.get("name").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        let duration_ms = entity.get("duration").and_then(Value::as_i64).unwrap_or(0);
        let q = if artist.is_empty() {
            format!("ytsearch1:{title} audio")
        } else {
            format!("ytsearch1:{artist} - {title} audio")
        };
        tracks.push(TrackDraft {
            title: title.chars().take(200).collect(),
            artist: artist.chars().take(120).collect(),
            duration_ms,
            source: "spotify".into(),
            source_url: format!("https://open.spotify.com/track/{id}"),
            resolved_query: q,
            thumbnail_url: cover.map(String::from),
        });
    }
    Some((name, tracks))
}

// ---------- Stream Token Signing (so HTML <audio> can stream securely without JWT in URL) ----------

fn sign_stream_token(secret: &str, guild_id: &str, track_id: &str, exp: i64) -> String {
    let mut h = Sha256::new();
    h.update(secret.as_bytes());
    h.update(b":music-stream:");
    h.update(guild_id.as_bytes());
    h.update(b":");
    h.update(track_id.as_bytes());
    h.update(b":");
    h.update(exp.to_string().as_bytes());
    let sig: String = h
        .finalize()
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{exp}.{sig}")
}

fn verify_stream_token(secret: &str, guild_id: &str, track_id: &str, tok: &str) -> bool {
    let Some((exp_s, _sig)) = tok.split_once('.') else {
        return false;
    };
    let Ok(exp) = exp_s.parse::<i64>() else {
        return false;
    };
    if exp < now() {
        return false;
    }
    let expected = sign_stream_token(secret, guild_id, track_id, exp);
    expected.len() == tok.len()
        && expected
            .bytes()
            .zip(tok.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

// ---------- DB models & permissions ----------

#[derive(Clone, Debug, sqlx::FromRow, Serialize)]
pub struct MusicSettings {
    pub guild_id: String,
    pub channel_id: Option<String>,
    pub dj_role_id: Option<String>,
    pub queue_mode: String,
    pub repeat_mode: String,
    pub volume: i64,
    pub max_queue_size: i64,
    pub max_track_secs: i64,
    pub vote_skip_ratio: i64,
    pub auto_playlist_id: Option<String>,
    pub auto_playlist_shuffle: i64,
    pub auto_playlist_auto_skip: i64,
    pub current_track_id: Option<String>,
    pub is_playing: i64,
    pub position_ms: i64,
    pub started_at_ms: Option<i64>,
    pub vote_skips_json: String,
    pub history_json: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, sqlx::FromRow, Serialize)]
pub struct QueueTrack {
    pub id: String,
    pub guild_id: String,
    pub position: i64,
    pub title: String,
    pub artist: String,
    pub duration_ms: i64,
    pub source: String,
    pub source_url: String,
    pub resolved_url: Option<String>,
    pub resolved_query: String,
    pub thumbnail_url: Option<String>,
    pub requested_by: String,
    pub requested_by_name: String,
    pub is_auto: i64,
    pub status: String,
    pub error_message: Option<String>,
    #[serde(skip_serializing)]
    pub cached_file: Option<String>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct QueueTrackOut {
    #[serde(flatten)]
    pub track: QueueTrack,
    pub stream_url: String,
}

#[derive(Clone, Debug, sqlx::FromRow, Serialize)]
pub struct MusicPlaylist {
    pub id: String,
    pub guild_id: String,
    pub name: String,
    pub description: String,
    pub source_url: Option<String>,
    pub cover_url: Option<String>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, sqlx::FromRow, Serialize)]
pub struct MusicPlaylistItem {
    pub id: String,
    pub playlist_id: String,
    pub position: i64,
    pub title: String,
    pub artist: String,
    pub duration_ms: i64,
    pub source: String,
    pub source_url: String,
    pub resolved_query: String,
    pub thumbnail_url: Option<String>,
    pub created_at: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MusicRole {
    Admin,
    Dj,
    Member,
}

impl MusicRole {
    fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Dj => "dj",
            Self::Member => "member",
        }
    }
    fn is_dj(self) -> bool {
        matches!(self, Self::Admin | Self::Dj)
    }
}

async fn ensure_non_encrypted_guild(s: &AppState, guild_id: &str) -> ApiResult<()> {
    let enc: Option<(i64,)> = sqlx::query_as("SELECT is_encrypted FROM guilds WHERE id = ?")
        .bind(guild_id)
        .fetch_optional(&s.db)
        .await?;
    let (is_enc,) = enc.ok_or(ApiError::NotFound)?;
    if is_enc != 0 {
        return Err(ApiError::BadRequest(
            "server-side music bot is disabled in Post-Quantum E2EE servers",
        ));
    }
    Ok(())
}

async fn ensure_settings(s: &AppState, guild_id: &str) -> ApiResult<MusicSettings> {
    sqlx::query("INSERT OR IGNORE INTO music_settings (guild_id, updated_at) VALUES (?, ?)")
        .bind(guild_id)
        .bind(now())
        .execute(&s.db)
        .await?;
    let st: MusicSettings = sqlx::query_as("SELECT * FROM music_settings WHERE guild_id = ?")
        .bind(guild_id)
        .fetch_one(&s.db)
        .await?;
    Ok(st)
}

async fn resolve_music_role(
    s: &AppState,
    guild_id: &str,
    user_id: &str,
    settings: &MusicSettings,
) -> ApiResult<MusicRole> {
    let perms = effective_permissions(s, guild_id, user_id)
        .await?
        .ok_or(ApiError::Forbidden("not a member of this server"))?;
    if has_perm(perms, PERM_ADMINISTRATOR) || has_perm(perms, PERM_MANAGE_SERVER) {
        return Ok(MusicRole::Admin);
    }
    if has_perm(perms, PERM_MANAGE_MUSIC) {
        return Ok(MusicRole::Dj);
    }
    if let Some(ref dj_rid) = settings.dj_role_id {
        let has_dj_role: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM member_roles WHERE guild_id = ? AND user_id = ? AND role_id = ?",
        )
        .bind(guild_id)
        .bind(user_id)
        .bind(dj_rid)
        .fetch_one(&s.db)
        .await?;
        if has_dj_role > 0 {
            return Ok(MusicRole::Dj);
        }
    }
    Ok(MusicRole::Member)
}

fn effective_position_ms(st: &MusicSettings, now_millis: i64) -> i64 {
    if st.is_playing != 0
        && let Some(started) = st.started_at_ms
    {
        return (now_millis - started).max(0);
    }
    st.position_ms.max(0)
}

fn parse_string_vec(json_str: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(json_str).unwrap_or_default()
}

fn decorate_track(secret: &str, track: QueueTrack) -> QueueTrackOut {
    let exp = now() + STREAM_TOKEN_TTL_SECS;
    let tok = sign_stream_token(secret, &track.guild_id, &track.id, exp);
    let stream_url = format!(
        "/api/guilds/{}/music/stream/{}?st={tok}",
        track.guild_id, track.id
    );
    QueueTrackOut { track, stream_url }
}

async fn load_queue(s: &AppState, guild_id: &str) -> ApiResult<Vec<QueueTrack>> {
    let rows: Vec<QueueTrack> = sqlx::query_as(
        "SELECT * FROM music_queue WHERE guild_id = ? ORDER BY position ASC, created_at ASC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;
    Ok(rows)
}

async fn load_playlists_json(s: &AppState, guild_id: &str) -> ApiResult<Vec<Value>> {
    let pls: Vec<MusicPlaylist> =
        sqlx::query_as("SELECT * FROM music_playlists WHERE guild_id = ? ORDER BY updated_at DESC")
            .bind(guild_id)
            .fetch_all(&s.db)
            .await?;
    let mut out = Vec::with_capacity(pls.len());
    for pl in pls {
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM music_playlist_items WHERE playlist_id = ?")
                .bind(&pl.id)
                .fetch_one(&s.db)
                .await?;
        let items: Vec<MusicPlaylistItem> = sqlx::query_as(
            "SELECT * FROM music_playlist_items WHERE playlist_id = ? ORDER BY position ASC LIMIT 50",
        )
        .bind(&pl.id)
        .fetch_all(&s.db)
        .await?;
        out.push(json!({
            "id": pl.id,
            "guild_id": pl.guild_id,
            "name": pl.name,
            "description": pl.description,
            "source_url": pl.source_url,
            "cover_url": pl.cover_url,
            "created_by": pl.created_by,
            "created_at": pl.created_at,
            "updated_at": pl.updated_at,
            "item_count": count,
            "items": items,
        }));
    }
    Ok(out)
}

async fn build_state_payload(
    s: &AppState,
    guild_id: &str,
    my_role: Option<MusicRole>,
) -> ApiResult<Value> {
    let st = ensure_settings(s, guild_id).await?;
    let queue_raw = load_queue(s, guild_id).await?;
    let vote_skips = parse_string_vec(&st.vote_skips_json);
    let listeners = count_voice_listeners(s, guild_id, st.channel_id.as_deref()).await;
    let vote_skip_needed = ((listeners.max(1) as f64) * (st.vote_skip_ratio as f64 / 100.0))
        .ceil()
        .max(1.0) as usize;
    let now_m = now_ms();
    let pos = effective_position_ms(&st, now_m);
    let current = st
        .current_track_id
        .as_deref()
        .and_then(|cid| queue_raw.iter().find(|t| t.id == cid).cloned())
        .map(|t| decorate_track(&s.config.jwt_secret, t));
    let queue: Vec<QueueTrackOut> = queue_raw
        .into_iter()
        .map(|t| decorate_track(&s.config.jwt_secret, t))
        .collect();
    let playlists = load_playlists_json(s, guild_id).await?;
    let engine = s.music.status().await;

    Ok(json!({
        "guild_id": guild_id,
        "server_time_ms": now_m,
        "my_role": my_role.map(MusicRole::as_str),
        "settings": {
            "channel_id": st.channel_id,
            "dj_role_id": st.dj_role_id,
            "queue_mode": st.queue_mode,
            "repeat_mode": st.repeat_mode,
            "volume": st.volume,
            "max_queue_size": st.max_queue_size,
            "max_track_secs": st.max_track_secs,
            "vote_skip_ratio": st.vote_skip_ratio,
            "auto_playlist_id": st.auto_playlist_id,
            "auto_playlist_shuffle": st.auto_playlist_shuffle != 0,
            "auto_playlist_auto_skip": st.auto_playlist_auto_skip != 0,
        },
        "playback": {
            "is_playing": st.is_playing != 0,
            "position_ms": pos,
            "started_at_ms": st.started_at_ms,
            "current_track_id": st.current_track_id,
            "current_track": current,
            "vote_skips": vote_skips,
            "vote_skip_needed": vote_skip_needed,
            "listeners": listeners,
        },
        "queue": queue,
        "playlists": playlists,
        "engine": engine,
    }))
}

async fn count_voice_listeners(s: &AppState, guild_id: &str, channel_id: Option<&str>) -> usize {
    if let Some(cid) = channel_id {
        let count = s.hub.voice_in_channel(cid).await.len();
        if count > 0 {
            return count;
        }
    }
    s.hub.voice_in_guild(guild_id).await.len()
}

async fn broadcast_music_state(s: &AppState, guild_id: &str) {
    if let Ok(payload) = build_state_payload(s, guild_id, None).await {
        crate::roles::broadcast_guild_event(s, guild_id, "music.state", &payload).await;
    }
}

async fn renumber_queue(s: &AppState, guild_id: &str) -> ApiResult<()> {
    let ids: Vec<(String,)> = sqlx::query_as(
        "SELECT id FROM music_queue WHERE guild_id = ? ORDER BY position ASC, created_at ASC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;
    for (idx, (id,)) in ids.into_iter().enumerate() {
        sqlx::query("UPDATE music_queue SET position = ? WHERE id = ?")
            .bind(idx as i64)
            .bind(&id)
            .execute(&s.db)
            .await?;
    }
    Ok(())
}

async fn mark_track_ready(
    s: &AppState,
    track_id: &str,
    path: &Path,
    resolved: Option<&ResolvedStream>,
) {
    let filename = path
        .file_name()
        .and_then(|f| f.to_str())
        .unwrap_or_default();
    if let Some(r) = resolved {
        let _ = sqlx::query(
            "UPDATE music_queue SET
                status = 'ready',
                cached_file = ?,
                resolved_url = ?,
                error_message = NULL,
                source = COALESCE(?, source),
                title = COALESCE(?, title),
                artist = COALESCE(?, artist),
                duration_ms = CASE WHEN ? IS NOT NULL AND ? > 0 THEN ? ELSE duration_ms END,
                thumbnail_url = COALESCE(?, thumbnail_url)
             WHERE id = ?",
        )
        .bind(filename)
        .bind(&r.webpage_url)
        .bind(r.matched_source.as_deref())
        .bind(
            r.matched_title
                .as_deref()
                .map(|t| t.chars().take(200).collect::<String>()),
        )
        .bind(
            r.matched_artist
                .as_deref()
                .map(|a| a.chars().take(120).collect::<String>()),
        )
        .bind(r.matched_duration_ms)
        .bind(r.matched_duration_ms)
        .bind(r.matched_duration_ms)
        .bind(r.matched_thumbnail.as_deref())
        .bind(track_id)
        .execute(&s.db)
        .await;
    } else {
        let _ = sqlx::query(
            "UPDATE music_queue SET status = 'ready', cached_file = ?, error_message = NULL WHERE id = ?",
        )
        .bind(filename)
        .bind(track_id)
        .execute(&s.db)
        .await;
    }
}

async fn mark_track_error(s: &AppState, guild_id: &str, track_id: &str, msg: &str) {
    let _ = sqlx::query("UPDATE music_queue SET status = 'error', error_message = ? WHERE id = ?")
        .bind(msg.chars().take(240).collect::<String>())
        .bind(track_id)
        .execute(&s.db)
        .await;
    // Stop server playback clock immediately if the currently active track failed!
    let _ = sqlx::query(
        "UPDATE music_settings SET is_playing = 0, position_ms = 0, started_at_ms = NULL, updated_at = ?
         WHERE guild_id = ? AND current_track_id = ?",
    )
    .bind(now())
    .bind(guild_id)
    .bind(track_id)
    .execute(&s.db)
    .await;
}

/// Spawns background native Rust pre-fetching for the current & next tracks (Just-Some-Bots/MusicBot pattern).
fn spawn_prefetch(s: AppState, guild_id: String, track_id: String) {
    tokio::spawn(async move {
        let row: Option<QueueTrack> =
            sqlx::query_as("SELECT * FROM music_queue WHERE id = ? AND guild_id = ?")
                .bind(&track_id)
                .bind(&guild_id)
                .fetch_optional(&s.db)
                .await
                .ok()
                .flatten();
        let Some(track) = row else { return };
        if track.status == "ready" && track.cached_file.is_some() {
            return;
        }
        let target = if !track.resolved_query.is_empty() {
            track.resolved_query.clone()
        } else {
            track.source_url.clone()
        };
        let _ = sqlx::query(
            "UPDATE music_queue SET status = 'resolving', error_message = NULL WHERE id = ?",
        )
        .bind(&track_id)
        .execute(&s.db)
        .await;
        broadcast_music_state(&s, &guild_id).await;

        match s
            .music
            .ensure_cached(&target, &track.title, &track.artist, track.duration_ms)
            .await
        {
            Ok((path, resolved)) => {
                mark_track_ready(&s, &track_id, &path, resolved.as_ref()).await;
            }
            Err(e) => {
                let msg = match e {
                    ApiError::ServiceUnavailable(m) => m.to_string(),
                    ApiError::BadRequest(m) => m.to_string(),
                    ApiError::BadRequestMsg(m) => m,
                    ApiError::Internal(m) => m,
                    _ => "failed to resolve audio".into(),
                };
                mark_track_error(&s, &guild_id, &track_id, &msg).await;
            }
        }
        broadcast_music_state(&s, &guild_id).await;
    });
}

async fn prefetch_current_and_next(s: &AppState, guild_id: &str) {
    // At most one sequential lookahead pre-resolver worker per guild (checks up to 6 upcoming tracks
    // ahead of playback so fallbacks/errors and real metadata are known BEFORE their turn arrives!).
    {
        let mut workers = s.music.prefetch_workers.lock().await;
        if workers.contains(guild_id) {
            return;
        }
        workers.insert(guild_id.to_string());
    }
    let s = s.clone();
    let gid = guild_id.to_string();
    tokio::spawn(async move {
        struct WorkerGuard {
            set: Arc<Mutex<HashSet<String>>>,
            gid: String,
        }
        impl Drop for WorkerGuard {
            fn drop(&mut self) {
                let set = self.set.clone();
                let gid = self.gid.clone();
                tokio::spawn(async move {
                    set.lock().await.remove(&gid);
                });
            }
        }
        let _guard = WorkerGuard {
            set: s.music.prefetch_workers.clone(),
            gid: gid.clone(),
        };

        for _ in 0..6 {
            let Ok(queue) = load_queue(&s, &gid).await else {
                break;
            };
            let Ok(st) = ensure_settings(&s, &gid).await else {
                break;
            };
            let idx = st
                .current_track_id
                .as_deref()
                .and_then(|cid| queue.iter().position(|t| t.id == cid))
                .unwrap_or(0);
            let next_queued = queue
                .iter()
                .skip(idx)
                .take(6)
                .find(|t| t.cached_file.is_none() && t.status == "queued")
                .cloned();
            let Some(track) = next_queued else { break };
            let target = if !track.resolved_query.is_empty() {
                track.resolved_query.clone()
            } else {
                track.source_url.clone()
            };
            let _ = sqlx::query(
                "UPDATE music_queue SET status = 'resolving', error_message = NULL WHERE id = ?",
            )
            .bind(&track.id)
            .execute(&s.db)
            .await;
            broadcast_music_state(&s, &gid).await;

            match s
                .music
                .ensure_cached(&target, &track.title, &track.artist, track.duration_ms)
                .await
            {
                Ok((path, resolved)) => {
                    mark_track_ready(&s, &track.id, &path, resolved.as_ref()).await;
                }
                Err(e) => {
                    let msg = match e {
                        ApiError::ServiceUnavailable(m) => m.to_string(),
                        ApiError::BadRequest(m) => m.to_string(),
                        ApiError::BadRequestMsg(m) => m,
                        ApiError::Internal(m) => m,
                        _ => "failed to resolve audio".into(),
                    };
                    mark_track_error(&s, &gid, &track.id, &msg).await;
                }
            }
            broadcast_music_state(&s, &gid).await;
            // Small polite pause between background lookups to reduce rate-limiting.
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    });
}

async fn pull_auto_playlist_track(
    s: &AppState,
    guild_id: &str,
    st: &MusicSettings,
) -> ApiResult<Option<QueueTrack>> {
    let Some(ref pid) = st.auto_playlist_id else {
        return Ok(None);
    };
    let items: Vec<MusicPlaylistItem> = sqlx::query_as(
        "SELECT * FROM music_playlist_items WHERE playlist_id = ? ORDER BY position ASC",
    )
    .bind(pid)
    .fetch_all(&s.db)
    .await?;
    if items.is_empty() {
        return Ok(None);
    }
    let pick_idx = if st.auto_playlist_shuffle != 0 {
        (now_ms() as usize) % items.len()
    } else {
        0
    };
    let it = &items[pick_idx];
    let tid = new_id();
    let max_pos: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(position), -1) FROM music_queue WHERE guild_id = ?",
    )
    .bind(guild_id)
    .fetch_one(&s.db)
    .await?;
    sqlx::query(
        "INSERT INTO music_queue (id, guild_id, position, title, artist, duration_ms, source, source_url, resolved_query, thumbnail_url, requested_by, requested_by_name, is_auto, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system', 'Auto-Playlist', 1, 'queued', ?)",
    )
    .bind(&tid)
    .bind(guild_id)
    .bind(max_pos + 1)
    .bind(&it.title)
    .bind(&it.artist)
    .bind(it.duration_ms)
    .bind(&it.source)
    .bind(&it.source_url)
    .bind(&it.resolved_query)
    .bind(&it.thumbnail_url)
    .bind(now())
    .execute(&s.db)
    .await?;
    let row: QueueTrack = sqlx::query_as("SELECT * FROM music_queue WHERE id = ?")
        .bind(&tid)
        .fetch_one(&s.db)
        .await?;
    Ok(Some(row))
}

async fn advance_track(s: &AppState, guild_id: &str, force_skip: bool) -> ApiResult<()> {
    let st = ensure_settings(s, guild_id).await?;
    let queue = load_queue(s, guild_id).await?;
    let now_m = now_ms();

    if queue.is_empty() {
        if let Some(auto) = pull_auto_playlist_track(s, guild_id, &st).await? {
            sqlx::query(
                "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
            )
            .bind(&auto.id)
            .bind(now_m)
            .bind(now())
            .bind(guild_id)
            .execute(&s.db)
            .await?;
            prefetch_current_and_next(s, guild_id).await;
            return Ok(());
        }
        sqlx::query(
            "UPDATE music_settings SET current_track_id = NULL, is_playing = 0, position_ms = 0, started_at_ms = NULL, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(now())
        .bind(guild_id)
        .execute(&s.db)
        .await?;
        return Ok(());
    }

    let cur_idx = st
        .current_track_id
        .as_deref()
        .and_then(|cid| queue.iter().position(|t| t.id == cid));

    if !force_skip
        && st.repeat_mode == "track"
        && let Some(idx) = cur_idx
    {
        let next_id = &queue[idx].id;
        sqlx::query(
            "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(next_id)
        .bind(now_m)
        .bind(now())
        .bind(guild_id)
        .execute(&s.db)
        .await?;
        return Ok(());
    }

    // Remove finished or skipped tracks from the queue (unless queue-loop is active and it ended naturally).
    let next_track: Option<QueueTrack> = if let Some(idx) = cur_idx {
        let finished = &queue[idx];
        let after = if idx + 1 < queue.len() {
            Some(queue[idx + 1].clone())
        } else {
            queue.first().filter(|t| t.id != finished.id).cloned()
        };
        if !force_skip && st.repeat_mode == "queue" {
            let max_pos: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(position), -1) FROM music_queue WHERE guild_id = ?",
            )
            .bind(guild_id)
            .fetch_one(&s.db)
            .await?;
            sqlx::query("UPDATE music_queue SET position = ? WHERE id = ?")
                .bind(max_pos + 1)
                .bind(&finished.id)
                .execute(&s.db)
                .await?;
            renumber_queue(s, guild_id).await?;
            after.or_else(|| Some(finished.clone()))
        } else {
            sqlx::query("DELETE FROM music_queue WHERE id = ? AND guild_id = ?")
                .bind(&finished.id)
                .bind(guild_id)
                .execute(&s.db)
                .await?;
            renumber_queue(s, guild_id).await?;
            after
        }
    } else {
        queue.first().cloned()
    };

    if let Some(next) = next_track {
        sqlx::query(
            "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(&next.id)
        .bind(now_m)
        .bind(now())
        .bind(guild_id)
        .execute(&s.db)
        .await?;
        prefetch_current_and_next(s, guild_id).await;
    } else if let Some(auto) = pull_auto_playlist_track(s, guild_id, &st).await? {
        sqlx::query(
            "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(&auto.id)
        .bind(now_m)
        .bind(now())
        .bind(guild_id)
        .execute(&s.db)
        .await?;
        prefetch_current_and_next(s, guild_id).await;
    } else {
        sqlx::query(
            "UPDATE music_settings SET current_track_id = NULL, is_playing = 0, position_ms = 0, started_at_ms = NULL, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(now())
        .bind(guild_id)
        .execute(&s.db)
        .await?;
    }
    Ok(())
}

// ---------- REST Handlers ----------

pub async fn get_music_state(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let my_role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    Ok(Json(
        build_state_payload(&s, &guild_id, Some(my_role)).await?,
    ))
}

#[derive(Deserialize)]
pub struct ArtistSearchQuery {
    pub q: String,
}

pub async fn search_artists(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Query(q): Query<ArtistSearchQuery>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let _ = resolve_music_role(&s, &guild_id, &me, &st).await?;
    s.action_limiter.check(
        "music-artist-search",
        &me,
        Duration::from_secs(60),
        30,
        "too many artist searches, slow down",
    )?;
    let query = q.q.trim();
    if query.is_empty() {
        return Ok(Json(json!({ "artists": [] })));
    }
    let artists = s.music.resolver.search_artists(query, 8).await?;
    Ok(Json(json!({ "artists": artists })))
}

#[derive(Deserialize)]
pub struct ArtistRadioBody {
    pub artists: Vec<ArtistProfile>,
    #[serde(default = "default_radio_count")]
    pub count: usize,
    #[serde(default = "default_true")]
    pub shuffle: bool,
    #[serde(default)]
    pub channel_id: Option<String>,
}
fn default_radio_count() -> usize {
    20
}
fn default_true() -> bool {
    true
}

pub async fn start_artist_radio(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Json(b): Json<ArtistRadioBody>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    if b.artists.is_empty() {
        return Err(ApiError::BadRequest("select at least one artist"));
    }
    if b.artists.len() > 10 {
        return Err(ApiError::BadRequest(
            "at most 10 artists can be mixed at once",
        ));
    }
    s.action_limiter.check(
        "music-artist-radio",
        &me,
        Duration::from_secs(60),
        20,
        "too many artist radio requests",
    )?;

    let total_count = b.count.clamp(5, 50);
    let per_artist =
        ((total_count as f64 / b.artists.len() as f64).ceil() as usize + 4).clamp(6, 30);

    let mut handles = Vec::with_capacity(b.artists.len());
    for artist in &b.artists {
        let resolver = s.music.resolver.clone();
        let a = artist.clone();
        handles.push(tokio::spawn(async move {
            resolver
                .fetch_artist_tracks(&a, per_artist)
                .await
                .unwrap_or_default()
        }));
    }
    let mut pools = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(tracks) = h.await
            && !tracks.is_empty()
        {
            pools.push(tracks);
        }
    }
    if pools.is_empty() {
        return Err(ApiError::BadRequest(
            "could not find verified tracks for the selected artist(s)",
        ));
    }

    let tracks = interleave_artist_tracks(pools, total_count, b.shuffle);
    if tracks.is_empty() {
        return Err(ApiError::BadRequest(
            "no tracks matched the selected artist(s)",
        ));
    }

    let (username,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;
    let mut queue = load_queue(&s, &guild_id).await?;
    let room_left = (st.max_queue_size as usize).saturating_sub(queue.len());
    if room_left == 0 {
        return Err(ApiError::BadRequest("queue is full"));
    }

    let base_pos = queue.len() as i64;
    let mut first_added: Option<String> = None;
    let mut added_count = 0usize;
    for (idx, d) in tracks.into_iter().take(room_left).enumerate() {
        let tid = new_id();
        if first_added.is_none() {
            first_added = Some(tid.clone());
        }
        sqlx::query(
            "INSERT INTO music_queue (id, guild_id, position, title, artist, duration_ms, source, source_url, resolved_query, thumbnail_url, requested_by, requested_by_name, is_auto, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'queued', ?)",
        )
        .bind(&tid)
        .bind(&guild_id)
        .bind(base_pos + idx as i64)
        .bind(d.title.chars().take(200).collect::<String>())
        .bind(d.artist.chars().take(120).collect::<String>())
        .bind(d.duration_ms.max(0))
        .bind(&d.source)
        .bind(d.source_url.chars().take(512).collect::<String>())
        .bind(d.resolved_query.chars().take(512).collect::<String>())
        .bind(d.thumbnail_url.as_deref().map(|u| u.chars().take(512).collect::<String>()))
        .bind(&me)
        .bind(&username)
        .bind(now())
        .execute(&s.db)
        .await?;
        added_count += 1;
    }

    let bind_channel = b.channel_id.as_deref().or(st.channel_id.as_deref());
    if let Some(cid) = bind_channel {
        sqlx::query("UPDATE music_settings SET channel_id = ? WHERE guild_id = ?")
            .bind(cid)
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
    }

    queue = load_queue(&s, &guild_id).await?;
    let cur_valid = st
        .current_track_id
        .as_deref()
        .is_some_and(|cid| queue.iter().any(|t| t.id == cid));
    let playing_auto = st
        .current_track_id
        .as_deref()
        .and_then(|cid| queue.iter().find(|t| t.id == cid))
        .is_some_and(|t| t.is_auto != 0);

    if (!cur_valid || (playing_auto && st.auto_playlist_auto_skip != 0))
        && let Some(ref fid) = first_added
    {
        sqlx::query(
            "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(fid)
        .bind(now_ms())
        .bind(now())
        .bind(&guild_id)
        .execute(&s.db)
        .await?;
    }

    prefetch_current_and_next(&s, &guild_id).await;
    broadcast_music_state(&s, &guild_id).await;

    let state = build_state_payload(&s, &guild_id, Some(role)).await?;
    Ok(Json(json!({
        "added_count": added_count,
        "artists_used": b.artists.len(),
        "state": state,
    })))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: String,
    #[serde(default = "default_source")]
    pub source: String,
}
fn default_source() -> String {
    "auto".into()
}

pub async fn search_music(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let _ = resolve_music_role(&s, &guild_id, &me, &st).await?;
    s.action_limiter.check(
        "music-search",
        &me,
        Duration::from_secs(60),
        30,
        "too many music searches, slow down",
    )?;
    let query = q.q.trim();
    if query.is_empty() {
        return Ok(Json(json!({ "results": [], "playlist_name": null })));
    }
    match classify_input(query, &q.source) {
        ClassifiedInput::Spotify { kind, id } => {
            let (name, tracks) = s.music.fetch_spotify_tracks(&kind, &id).await?;
            Ok(Json(
                json!({ "results": tracks, "playlist_name": name, "source": "spotify" }),
            ))
        }
        ClassifiedInput::YouTubeMusicUrl(u) => {
            let tracks = s.music.extract_url_tracks(&u, "ytmusic").await?;
            Ok(Json(
                json!({ "results": tracks, "playlist_name": null, "source": "ytmusic" }),
            ))
        }
        ClassifiedInput::YouTubeUrl(u) => {
            let tracks = s.music.extract_url_tracks(&u, "youtube").await?;
            Ok(Json(
                json!({ "results": tracks, "playlist_name": null, "source": "youtube" }),
            ))
        }
        ClassifiedInput::SoundCloudUrl(u) => {
            let tracks = s.music.extract_url_tracks(&u, "soundcloud").await?;
            Ok(Json(
                json!({ "results": tracks, "playlist_name": null, "source": "soundcloud" }),
            ))
        }
        ClassifiedInput::DirectUrl(u) => {
            let tracks = s.music.extract_url_tracks(&u, "url").await?;
            Ok(Json(
                json!({ "results": tracks, "playlist_name": null, "source": "url" }),
            ))
        }
        ClassifiedInput::Search { query, source } => {
            let results = s.music.search(&query, &source, 8).await?;
            Ok(Json(
                json!({ "results": results, "playlist_name": null, "source": source }),
            ))
        }
    }
}

#[derive(Deserialize)]
pub struct EnqueueBody {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub track: Option<TrackDraft>,
    #[serde(default)]
    pub play_next: bool,
    #[serde(default)]
    pub channel_id: Option<String>,
}

pub async fn enqueue_music(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Json(b): Json<EnqueueBody>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    if b.play_next && !role.is_dj() {
        return Err(ApiError::Forbidden("DJ role required to play next"));
    }
    s.action_limiter.check(
        "music-enqueue",
        &me,
        Duration::from_secs(60),
        40,
        "too many queue requests",
    )?;

    let (playlist_name, drafts): (Option<String>, Vec<TrackDraft>) = if let Some(t) = b.track {
        if t.title.trim().is_empty() || t.source_url.trim().is_empty() {
            return Err(ApiError::BadRequest("invalid track payload"));
        }
        (None, vec![t])
    } else {
        let q = b.query.as_deref().unwrap_or_default().trim();
        if q.is_empty() {
            return Err(ApiError::BadRequest(
                "provide a search query, URL, or track",
            ));
        }
        match classify_input(q, &b.source) {
            ClassifiedInput::Spotify { kind, id } => {
                s.music.fetch_spotify_tracks(&kind, &id).await?
            }
            ClassifiedInput::YouTubeMusicUrl(u) => {
                (None, s.music.extract_url_tracks(&u, "ytmusic").await?)
            }
            ClassifiedInput::YouTubeUrl(u) => {
                (None, s.music.extract_url_tracks(&u, "youtube").await?)
            }
            ClassifiedInput::SoundCloudUrl(u) => {
                (None, s.music.extract_url_tracks(&u, "soundcloud").await?)
            }
            ClassifiedInput::DirectUrl(u) => (None, s.music.extract_url_tracks(&u, "url").await?),
            ClassifiedInput::Search { query, source } => {
                let mut res = s.music.search(&query, &source, 1).await?;
                if res.is_empty() {
                    return Err(ApiError::NotFound);
                }
                (None, vec![res.remove(0)])
            }
        }
    };

    if drafts.is_empty() {
        return Err(ApiError::BadRequest("no tracks found to queue"));
    }

    let (username,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;

    let mut queue = load_queue(&s, &guild_id).await?;
    let max_queue = st.max_queue_size as usize;
    let max_dur_ms = st.max_track_secs * 1000;
    let room_left = max_queue.saturating_sub(queue.len());
    if room_left == 0 {
        return Err(ApiError::BadRequest("queue is full"));
    }

    // Track current playing position for play_next & auto-skip logic.
    let cur_idx = st
        .current_track_id
        .as_deref()
        .and_then(|cid| queue.iter().position(|t| t.id == cid));
    let playing_auto = cur_idx
        .and_then(|i| queue.get(i))
        .is_some_and(|t| t.is_auto != 0);

    let mut added_ids = Vec::new();
    let mut skipped_long = 0usize;
    let mut existing_requesters: Vec<String> = queue
        .iter()
        .skip(cur_idx.unwrap_or(0))
        .map(|t| t.requested_by.clone())
        .collect();
    let tail_base = cur_idx.unwrap_or(0);
    let play_next_base = cur_idx.map(|i| i + 1).unwrap_or(0);

    let mut insert_cursor = 0usize;
    for d in drafts.into_iter().take(room_left) {
        if d.duration_ms > 0 && d.duration_ms > max_dur_ms && !role.is_dj() {
            skipped_long += 1;
            continue;
        }
        let tid = new_id();
        let norm_source = match d.source.as_str() {
            "youtube" | "ytmusic" | "soundcloud" | "spotify" | "url" => d.source.as_str(),
            _ => "youtube",
        };
        let resolved_q = if !d.resolved_query.trim().is_empty() {
            d.resolved_query.clone()
        } else if norm_source == "spotify" {
            if d.artist.is_empty() {
                format!("ytsearch1:{} audio", d.title)
            } else {
                format!("ytsearch1:{} - {} audio", d.artist, d.title)
            }
        } else {
            d.source_url.clone()
        };

        let target_pos = if b.play_next {
            let p = play_next_base + insert_cursor;
            insert_cursor += 1;
            p
        } else if st.queue_mode == "fair" {
            let rel = fair_insert_index(&existing_requesters, &me);
            let min_rel = if cur_idx.is_some() { 1 } else { 0 };
            let rel = rel.max(min_rel);
            existing_requesters.insert(rel, me.clone());
            tail_base + rel
        } else {
            let p = tail_base + existing_requesters.len();
            existing_requesters.push(me.clone());
            p
        };

        // Shift positions >= target_pos to make space deterministically.
        sqlx::query(
            "UPDATE music_queue SET position = position + 1 WHERE guild_id = ? AND position >= ?",
        )
        .bind(&guild_id)
        .bind(target_pos as i64)
        .execute(&s.db)
        .await?;

        sqlx::query(
            "INSERT INTO music_queue (id, guild_id, position, title, artist, duration_ms, source, source_url, resolved_query, thumbnail_url, requested_by, requested_by_name, is_auto, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'queued', ?)",
        )
        .bind(&tid)
        .bind(&guild_id)
        .bind(target_pos as i64)
        .bind(d.title.chars().take(200).collect::<String>())
        .bind(d.artist.chars().take(120).collect::<String>())
        .bind(d.duration_ms.max(0))
        .bind(norm_source)
        .bind(d.source_url.chars().take(512).collect::<String>())
        .bind(resolved_q.chars().take(512).collect::<String>())
        .bind(d.thumbnail_url.as_deref().map(|u| u.chars().take(512).collect::<String>()))
        .bind(&me)
        .bind(&username)
        .bind(now())
        .execute(&s.db)
        .await?;
        added_ids.push(tid);
    }

    if added_ids.is_empty() {
        if skipped_long > 0 {
            return Err(ApiError::BadRequest(
                "track exceeds the server's maximum duration limit",
            ));
        }
        return Err(ApiError::BadRequest("no tracks could be queued"));
    }

    renumber_queue(&s, &guild_id).await?;
    queue = load_queue(&s, &guild_id).await?;

    // Auto-start playback if nothing was playing, or yield auto-playlist when a user queues a track.
    let bind_channel = b.channel_id.as_deref().or(st.channel_id.as_deref());
    if let Some(cid) = bind_channel {
        sqlx::query("UPDATE music_settings SET channel_id = ? WHERE guild_id = ?")
            .bind(cid)
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
    }
    if st.current_track_id.is_none()
        || !queue
            .iter()
            .any(|t| Some(t.id.as_str()) == st.current_track_id.as_deref())
        || (playing_auto && st.auto_playlist_auto_skip != 0)
    {
        let start_id = &added_ids[0];
        sqlx::query(
            "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(start_id)
        .bind(now_ms())
        .bind(now())
        .bind(&guild_id)
        .execute(&s.db)
        .await?;
    }

    prefetch_current_and_next(&s, &guild_id).await;
    broadcast_music_state(&s, &guild_id).await;

    let state = build_state_payload(&s, &guild_id, Some(role)).await?;
    Ok(Json(json!({
        "added_count": added_ids.len(),
        "skipped_long": skipped_long,
        "playlist_name": playlist_name,
        "state": state,
    })))
}

#[derive(Deserialize)]
pub struct MoveBody {
    pub direction: Option<String>, // "up" | "down" | "top"
    pub to_index: Option<usize>,
}

pub async fn move_queue_track(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath((guild_id, track_id)): AxumPath<(String, String)>,
    Json(b): Json<MoveBody>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    if !role.is_dj() {
        return Err(ApiError::Forbidden("DJ role required to reorder the queue"));
    }
    let mut queue = load_queue(&s, &guild_id).await?;
    let Some(idx) = queue.iter().position(|t| t.id == track_id) else {
        return Err(ApiError::NotFound);
    };
    let len = queue.len();
    let target = if let Some(to) = b.to_index {
        to.min(len.saturating_sub(1))
    } else {
        match b.direction.as_deref() {
            Some("up") => idx.saturating_sub(1),
            Some("down") => (idx + 1).min(len.saturating_sub(1)),
            Some("top") => st
                .current_track_id
                .as_deref()
                .and_then(|cid| queue.iter().position(|t| t.id == cid))
                .map(|c| (c + 1).min(len.saturating_sub(1)))
                .unwrap_or(0),
            _ => idx,
        }
    };
    if target != idx {
        let item = queue.remove(idx);
        queue.insert(target, item);
        for (pos, t) in queue.iter().enumerate() {
            sqlx::query("UPDATE music_queue SET position = ? WHERE id = ?")
                .bind(pos as i64)
                .bind(&t.id)
                .execute(&s.db)
                .await?;
        }
        prefetch_current_and_next(&s, &guild_id).await;
        broadcast_music_state(&s, &guild_id).await;
    }
    Ok(Json(build_state_payload(&s, &guild_id, Some(role)).await?))
}

pub async fn remove_queue_track(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath((guild_id, track_id)): AxumPath<(String, String)>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    let row: Option<QueueTrack> =
        sqlx::query_as("SELECT * FROM music_queue WHERE id = ? AND guild_id = ?")
            .bind(&track_id)
            .bind(&guild_id)
            .fetch_optional(&s.db)
            .await?;
    let track = row.ok_or(ApiError::NotFound)?;
    if !role.is_dj() && track.requested_by != me {
        return Err(ApiError::Forbidden(
            "only the requester or a DJ can remove this track",
        ));
    }
    let was_current = st.current_track_id.as_deref() == Some(track_id.as_str());
    sqlx::query("DELETE FROM music_queue WHERE id = ? AND guild_id = ?")
        .bind(&track_id)
        .bind(&guild_id)
        .execute(&s.db)
        .await?;
    renumber_queue(&s, &guild_id).await?;
    if was_current {
        advance_track(&s, &guild_id, true).await?;
    }
    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(build_state_payload(&s, &guild_id, Some(role)).await?))
}

pub async fn clear_queue(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    if !role.is_dj() {
        return Err(ApiError::Forbidden("DJ role required to clear the queue"));
    }
    sqlx::query("DELETE FROM music_queue WHERE guild_id = ?")
        .bind(&guild_id)
        .execute(&s.db)
        .await?;
    sqlx::query(
        "UPDATE music_settings SET current_track_id = NULL, is_playing = 0, position_ms = 0, started_at_ms = NULL, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
    )
    .bind(now())
    .bind(&guild_id)
    .execute(&s.db)
    .await?;
    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(build_state_payload(&s, &guild_id, Some(role)).await?))
}

#[derive(Deserialize)]
pub struct ControlBody {
    pub action: String,
    #[serde(default)]
    pub position_ms: Option<i64>,
    #[serde(default)]
    pub volume: Option<i64>,
    #[serde(default)]
    pub repeat_mode: Option<String>,
    #[serde(default)]
    pub queue_mode: Option<String>,
    #[serde(default)]
    pub track_id: Option<String>,
}

pub async fn control_music(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Json(b): Json<ControlBody>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    let now_m = now_ms();

    match b.action.as_str() {
        "vote_skip" => {
            if st.current_track_id.is_none() {
                return Err(ApiError::BadRequest("nothing is playing"));
            }
            let mut votes = parse_string_vec(&st.vote_skips_json);
            if !votes.contains(&me) {
                votes.push(me.clone());
            }
            let listeners = count_voice_listeners(&s, &guild_id, st.channel_id.as_deref()).await;
            let needed = ((listeners.max(1) as f64) * (st.vote_skip_ratio as f64 / 100.0))
                .ceil()
                .max(1.0) as usize;
            if votes.len() >= needed {
                advance_track(&s, &guild_id, true).await?;
            } else {
                sqlx::query("UPDATE music_settings SET vote_skips_json = ?, updated_at = ? WHERE guild_id = ?")
                    .bind(serde_json::to_string(&votes).unwrap_or_else(|_| "[]".into()))
                    .bind(now())
                    .bind(&guild_id)
                    .execute(&s.db)
                    .await?;
            }
        }
        "ended" => {
            // Only advance if the ended track matches current_track_id (prevents duplicate skips from N clients).
            if b.track_id.as_deref() == st.current_track_id.as_deref()
                && st.current_track_id.is_some()
            {
                advance_track(&s, &guild_id, false).await?;
            }
        }
        "pause" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to pause"));
            }
            let pos = effective_position_ms(&st, now_m);
            sqlx::query(
                "UPDATE music_settings SET is_playing = 0, position_ms = ?, started_at_ms = NULL, updated_at = ? WHERE guild_id = ?",
            )
            .bind(pos)
            .bind(now())
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
        }
        "resume" | "play" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to control playback"));
            }
            if st.current_track_id.is_none() {
                advance_track(&s, &guild_id, true).await?;
            } else {
                let cur_status: Option<String> = sqlx::query_scalar(
                    "SELECT status FROM music_queue WHERE id = ? AND guild_id = ?",
                )
                .bind(st.current_track_id.as_deref())
                .bind(&guild_id)
                .fetch_optional(&s.db)
                .await?;
                if cur_status.as_deref() == Some("error") {
                    return Err(ApiError::BadRequest(
                        "this track failed to load — retry, skip, or remove it",
                    ));
                }
                let started = now_m - st.position_ms.max(0);
                sqlx::query(
                    "UPDATE music_settings SET is_playing = 1, started_at_ms = ?, updated_at = ? WHERE guild_id = ?",
                )
                .bind(started)
                .bind(now())
                .bind(&guild_id)
                .execute(&s.db)
                .await?;
                prefetch_current_and_next(&s, &guild_id).await;
            }
        }
        "retry" => {
            let tid = b
                .track_id
                .as_deref()
                .or(st.current_track_id.as_deref())
                .ok_or(ApiError::BadRequest("missing track_id"))?;
            let row: Option<(String,)> = sqlx::query_as(
                "SELECT requested_by FROM music_queue WHERE id = ? AND guild_id = ?",
            )
            .bind(tid)
            .bind(&guild_id)
            .fetch_optional(&s.db)
            .await?;
            let (requester,) = row.ok_or(ApiError::NotFound)?;
            if !role.is_dj() && requester != me {
                return Err(ApiError::Forbidden(
                    "only the requester or a DJ can retry this track",
                ));
            }
            sqlx::query(
                "UPDATE music_queue SET status = 'queued', error_message = NULL, cached_file = NULL, resolved_url = NULL WHERE id = ? AND guild_id = ?",
            )
            .bind(tid)
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
            if st.current_track_id.as_deref() == Some(tid) {
                sqlx::query(
                    "UPDATE music_settings SET is_playing = 1, position_ms = 0, started_at_ms = ?, updated_at = ? WHERE guild_id = ?",
                )
                .bind(now_m)
                .bind(now())
                .bind(&guild_id)
                .execute(&s.db)
                .await?;
            }
            spawn_prefetch(s.clone(), guild_id.clone(), tid.to_string());
        }
        "stop" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to stop playback"));
            }
            sqlx::query(
                "UPDATE music_settings SET is_playing = 0, position_ms = 0, started_at_ms = NULL, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
            )
            .bind(now())
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
        }
        "skip" | "next" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden(
                    "DJ role required to force-skip (use Vote Skip)",
                ));
            }
            advance_track(&s, &guild_id, true).await?;
        }
        "prev" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to jump backwards"));
            }
            let queue = load_queue(&s, &guild_id).await?;
            if let Some(cur) = st
                .current_track_id
                .as_deref()
                .and_then(|cid| queue.iter().position(|t| t.id == cid))
            {
                let prev_idx = if cur > 0 { cur - 1 } else { 0 };
                let tid = &queue[prev_idx].id;
                sqlx::query(
                    "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
                )
                .bind(tid)
                .bind(now_m)
                .bind(now())
                .bind(&guild_id)
                .execute(&s.db)
                .await?;
                prefetch_current_and_next(&s, &guild_id).await;
            }
        }
        "play_track" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to jump to a track"));
            }
            let tid = b
                .track_id
                .as_deref()
                .ok_or(ApiError::BadRequest("missing track_id"))?;
            let status: Option<String> =
                sqlx::query_scalar("SELECT status FROM music_queue WHERE id = ? AND guild_id = ?")
                    .bind(tid)
                    .bind(&guild_id)
                    .fetch_optional(&s.db)
                    .await?;
            let status = status.ok_or(ApiError::NotFound)?;
            if status == "error" {
                return Err(ApiError::BadRequest(
                    "this track failed to load — retry or remove it first",
                ));
            }
            sqlx::query(
                "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
            )
            .bind(tid)
            .bind(now_m)
            .bind(now())
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
            prefetch_current_and_next(&s, &guild_id).await;
        }
        "seek" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to seek"));
            }
            let pos = b.position_ms.unwrap_or(0).max(0);
            let started = if st.is_playing != 0 {
                Some(now_m - pos)
            } else {
                None
            };
            sqlx::query(
                "UPDATE music_settings SET position_ms = ?, started_at_ms = ?, updated_at = ? WHERE guild_id = ?",
            )
            .bind(pos)
            .bind(started)
            .bind(now())
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
        }
        "shuffle" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to shuffle the queue"));
            }
            let queue = load_queue(&s, &guild_id).await?;
            let start = st
                .current_track_id
                .as_deref()
                .and_then(|cid| queue.iter().position(|t| t.id == cid))
                .map(|i| i + 1)
                .unwrap_or(0);
            if start < queue.len() {
                let mut upcoming: Vec<QueueTrack> = queue[start..].to_vec();
                // Fisher-Yates using random UUID bytes.
                for i in (1..upcoming.len()).rev() {
                    let b = *uuid::Uuid::new_v4().as_bytes();
                    let j = u64::from_le_bytes(b[0..8].try_into().unwrap()) as usize % (i + 1);
                    upcoming.swap(i, j);
                }
                for (offset, t) in upcoming.iter().enumerate() {
                    sqlx::query("UPDATE music_queue SET position = ? WHERE id = ?")
                        .bind((start + offset) as i64)
                        .bind(&t.id)
                        .execute(&s.db)
                        .await?;
                }
                prefetch_current_and_next(&s, &guild_id).await;
            }
        }
        "set_volume" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden(
                    "DJ role required to change server volume",
                ));
            }
            let vol = b.volume.unwrap_or(80).clamp(0, 200);
            sqlx::query("UPDATE music_settings SET volume = ?, updated_at = ? WHERE guild_id = ?")
                .bind(vol)
                .bind(now())
                .bind(&guild_id)
                .execute(&s.db)
                .await?;
        }
        "set_repeat" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden(
                    "DJ role required to change repeat mode",
                ));
            }
            let mode = match b.repeat_mode.as_deref() {
                Some("track") => "track",
                Some("queue") => "queue",
                _ => "off",
            };
            sqlx::query(
                "UPDATE music_settings SET repeat_mode = ?, updated_at = ? WHERE guild_id = ?",
            )
            .bind(mode)
            .bind(now())
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
        }
        "set_queue_mode" => {
            if !role.is_dj() {
                return Err(ApiError::Forbidden("DJ role required to change queue mode"));
            }
            let mode = match b.queue_mode.as_deref() {
                Some("linear") => "linear",
                _ => "fair",
            };
            sqlx::query(
                "UPDATE music_settings SET queue_mode = ?, updated_at = ? WHERE guild_id = ?",
            )
            .bind(mode)
            .bind(now())
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
        }
        _ => return Err(ApiError::BadRequest("unknown music control action")),
    }

    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(build_state_payload(&s, &guild_id, Some(role)).await?))
}

#[derive(Deserialize)]
pub struct UpdateSettingsBody {
    #[serde(default)]
    pub dj_role_id: Option<Option<String>>,
    #[serde(default)]
    pub queue_mode: Option<String>,
    #[serde(default)]
    pub repeat_mode: Option<String>,
    #[serde(default)]
    pub volume: Option<i64>,
    #[serde(default)]
    pub max_queue_size: Option<i64>,
    #[serde(default)]
    pub max_track_secs: Option<i64>,
    #[serde(default)]
    pub vote_skip_ratio: Option<i64>,
    #[serde(default)]
    pub auto_playlist_id: Option<Option<String>>,
    #[serde(default)]
    pub auto_playlist_shuffle: Option<bool>,
    #[serde(default)]
    pub auto_playlist_auto_skip: Option<bool>,
}

pub async fn update_music_settings(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Json(b): Json<UpdateSettingsBody>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    if role != MusicRole::Admin {
        return Err(ApiError::Forbidden(
            "Manage Server permission required to change Music Bot settings",
        ));
    }

    let dj_role_id = match b.dj_role_id {
        Some(Some(ref rid)) => {
            let rid = rid.trim();
            if rid.is_empty() {
                None
            } else {
                let exists: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM guild_roles WHERE id = ? AND guild_id = ?",
                )
                .bind(rid)
                .bind(&guild_id)
                .fetch_one(&s.db)
                .await?;
                if exists == 0 {
                    return Err(ApiError::BadRequest("DJ role not found in this server"));
                }
                Some(rid.to_string())
            }
        }
        Some(None) => None,
        None => st.dj_role_id,
    };

    let auto_playlist_id = match b.auto_playlist_id {
        Some(Some(ref pid)) => {
            let pid = pid.trim();
            if pid.is_empty() {
                None
            } else {
                let exists: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM music_playlists WHERE id = ? AND guild_id = ?",
                )
                .bind(pid)
                .bind(&guild_id)
                .fetch_one(&s.db)
                .await?;
                if exists == 0 {
                    return Err(ApiError::BadRequest(
                        "auto-playlist not found in this server",
                    ));
                }
                Some(pid.to_string())
            }
        }
        Some(None) => None,
        None => st.auto_playlist_id,
    };

    let queue_mode = match b.queue_mode.as_deref() {
        Some("linear") => "linear",
        Some("fair") => "fair",
        _ => st.queue_mode.as_str(),
    };
    let repeat_mode = match b.repeat_mode.as_deref() {
        Some("track") => "track",
        Some("queue") => "queue",
        Some("off") => "off",
        _ => st.repeat_mode.as_str(),
    };
    let volume = b.volume.unwrap_or(st.volume).clamp(0, 200);
    let max_queue = b
        .max_queue_size
        .unwrap_or(st.max_queue_size)
        .clamp(10, 1000);
    let max_secs = b
        .max_track_secs
        .unwrap_or(st.max_track_secs)
        .clamp(60, 14400);
    let vote_ratio = b
        .vote_skip_ratio
        .unwrap_or(st.vote_skip_ratio)
        .clamp(1, 100);
    let auto_shuffle = b
        .auto_playlist_shuffle
        .map(|v| if v { 1i64 } else { 0i64 })
        .unwrap_or(st.auto_playlist_shuffle);
    let auto_skip = b
        .auto_playlist_auto_skip
        .map(|v| if v { 1i64 } else { 0i64 })
        .unwrap_or(st.auto_playlist_auto_skip);

    sqlx::query(
        "UPDATE music_settings SET dj_role_id = ?, queue_mode = ?, repeat_mode = ?, volume = ?, max_queue_size = ?, max_track_secs = ?, vote_skip_ratio = ?, auto_playlist_id = ?, auto_playlist_shuffle = ?, auto_playlist_auto_skip = ?, updated_at = ? WHERE guild_id = ?",
    )
    .bind(dj_role_id)
    .bind(queue_mode)
    .bind(repeat_mode)
    .bind(volume)
    .bind(max_queue)
    .bind(max_secs)
    .bind(vote_ratio)
    .bind(auto_playlist_id)
    .bind(auto_shuffle)
    .bind(auto_skip)
    .bind(now())
    .bind(&guild_id)
    .execute(&s.db)
    .await?;

    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(build_state_payload(&s, &guild_id, Some(role)).await?))
}

#[derive(Deserialize)]
pub struct StreamQuery {
    #[serde(default)]
    pub st: Option<String>,
}

fn content_type_for_path(p: &Path) -> &'static str {
    match p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "opus" => "audio/opus",
        "webm" => "audio/webm",
        "m4a" | "mp4" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        _ => "application/octet-stream",
    }
}

pub async fn stream_track(
    State(s): State<AppState>,
    AxumPath((guild_id, track_id)): AxumPath<(String, String)>,
    Query(q): Query<StreamQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let valid_token = q
        .st
        .as_deref()
        .is_some_and(|tok| verify_stream_token(&s.config.jwt_secret, &guild_id, &track_id, tok));
    if !valid_token {
        return Err(ApiError::Unauthorized);
    }

    let row: Option<QueueTrack> =
        sqlx::query_as("SELECT * FROM music_queue WHERE id = ? AND guild_id = ?")
            .bind(&track_id)
            .bind(&guild_id)
            .fetch_optional(&s.db)
            .await?;
    let track = row.ok_or(ApiError::NotFound)?;

    let target = if !track.resolved_query.is_empty() {
        track.resolved_query.clone()
    } else {
        track.source_url.clone()
    };

    let (path, resolved) = match s
        .music
        .ensure_cached(&target, &track.title, &track.artist, track.duration_ms)
        .await
    {
        Ok(res) => res,
        Err(e) => {
            let msg = match &e {
                ApiError::ServiceUnavailable(m) => (*m).to_string(),
                ApiError::BadRequest(m) => (*m).to_string(),
                ApiError::BadRequestMsg(m) => m.clone(),
                ApiError::Internal(m) => m.clone(),
                _ => "failed to stream audio".into(),
            };
            mark_track_error(&s, &guild_id, &track_id, &msg).await;
            broadcast_music_state(&s, &guild_id).await;
            return Err(e);
        }
    };

    mark_track_ready(&s, &track_id, &path, resolved.as_ref()).await;
    if resolved
        .as_ref()
        .is_some_and(|r| r.matched_source.is_some())
    {
        broadcast_music_state(&s, &guild_id).await;
    }

    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| ApiError::Internal(format!("open cached audio: {e}")))?;
    let file_len = file
        .metadata()
        .await
        .map_err(|e| ApiError::Internal(format!("stat cached audio: {e}")))?
        .len();
    let ctype = content_type_for_path(&path);

    // HTTP Range support for smooth instant seeking in HTMLAudioElement.
    if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some(spec) = range_hdr.strip_prefix("bytes=")
        && let Some((start_s, end_s)) = spec.split_once('-')
    {
        let start = start_s.parse::<u64>().unwrap_or(0);
        if start < file_len {
            let end = end_s
                .parse::<u64>()
                .ok()
                .map(|e| e.min(file_len - 1))
                .unwrap_or(file_len - 1);
            let chunk_len = end - start + 1;
            let _ = file.seek(std::io::SeekFrom::Start(start)).await;
            let mut buf = vec![0u8; chunk_len as usize];
            file.read_exact(&mut buf)
                .await
                .map_err(|e| ApiError::Internal(format!("read range: {e}")))?;
            return Ok((
                StatusCode::PARTIAL_CONTENT,
                [
                    (header::CONTENT_TYPE, ctype.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                    (header::CONTENT_LENGTH, chunk_len.to_string()),
                    (
                        header::CONTENT_RANGE,
                        format!("bytes {start}-{end}/{file_len}"),
                    ),
                    (header::CACHE_CONTROL, "private, max-age=3600".to_string()),
                ],
                Body::from(buf),
            )
                .into_response());
        }
    }

    let mut buf = Vec::with_capacity(file_len as usize);
    file.read_to_end(&mut buf)
        .await
        .map_err(|e| ApiError::Internal(format!("read cached audio: {e}")))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, ctype.to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, file_len.to_string()),
            (header::CACHE_CONTROL, "private, max-age=3600".to_string()),
        ],
        Body::from(buf),
    )
        .into_response())
}

// ---------- Playlists ----------

#[derive(Deserialize)]
pub struct CreatePlaylistBody {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub save_current_queue: bool,
}

pub async fn create_playlist(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
    Json(b): Json<CreatePlaylistBody>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let _ = resolve_music_role(&s, &guild_id, &me, &st).await?;

    let name = b.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(ApiError::BadRequest(
            "playlist name must be 1-80 characters",
        ));
    }
    let desc = b.description.trim().chars().take(300).collect::<String>();
    let pid = new_id();
    let ts = now();
    let mut items: Vec<TrackDraft> = Vec::new();
    let mut cover_url: Option<String> = None;

    if b.save_current_queue {
        let q = load_queue(&s, &guild_id).await?;
        for t in q {
            if cover_url.is_none() {
                cover_url = t.thumbnail_url.clone();
            }
            items.push(TrackDraft {
                title: t.title,
                artist: t.artist,
                duration_ms: t.duration_ms,
                source: t.source,
                source_url: t.source_url,
                resolved_query: t.resolved_query,
                thumbnail_url: t.thumbnail_url,
            });
        }
    } else if let Some(ref src) = b.source_url
        && !src.trim().is_empty()
    {
        match classify_input(src, "yt") {
            ClassifiedInput::Spotify { kind, id } => {
                let (_, tr) = s.music.fetch_spotify_tracks(&kind, &id).await?;
                items = tr;
            }
            ClassifiedInput::YouTubeMusicUrl(u) => {
                items = s.music.extract_url_tracks(&u, "ytmusic").await?;
            }
            ClassifiedInput::YouTubeUrl(u) => {
                items = s.music.extract_url_tracks(&u, "youtube").await?;
            }
            ClassifiedInput::SoundCloudUrl(u) => {
                items = s.music.extract_url_tracks(&u, "soundcloud").await?;
            }
            ClassifiedInput::DirectUrl(u) => {
                items = s.music.extract_url_tracks(&u, "url").await?;
            }
            ClassifiedInput::Search { .. } => {
                return Err(ApiError::BadRequest("invalid playlist URL"));
            }
        }
        cover_url = items.first().and_then(|t| t.thumbnail_url.clone());
    }

    sqlx::query(
        "INSERT INTO music_playlists (id, guild_id, name, description, source_url, cover_url, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&pid)
    .bind(&guild_id)
    .bind(name)
    .bind(&desc)
    .bind(b.source_url.as_deref().map(str::trim).filter(|v| !v.is_empty()))
    .bind(&cover_url)
    .bind(&me)
    .bind(ts)
    .bind(ts)
    .execute(&s.db)
    .await?;

    for (idx, it) in items.iter().take(MAX_PLAYLIST_IMPORT).enumerate() {
        sqlx::query(
            "INSERT INTO music_playlist_items (id, playlist_id, position, title, artist, duration_ms, source, source_url, resolved_query, thumbnail_url, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(&pid)
        .bind(idx as i64)
        .bind(&it.title)
        .bind(&it.artist)
        .bind(it.duration_ms)
        .bind(&it.source)
        .bind(&it.source_url)
        .bind(&it.resolved_query)
        .bind(&it.thumbnail_url)
        .bind(ts)
        .execute(&s.db)
        .await?;
    }

    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(
        json!({ "id": pid, "name": name, "item_count": items.len() }),
    ))
}

pub async fn delete_playlist(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath((guild_id, pid)): AxumPath<(String, String)>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    let creator: Option<(String,)> =
        sqlx::query_as("SELECT created_by FROM music_playlists WHERE id = ? AND guild_id = ?")
            .bind(&pid)
            .bind(&guild_id)
            .fetch_optional(&s.db)
            .await?;
    let (created_by,) = creator.ok_or(ApiError::NotFound)?;
    if !role.is_dj() && created_by != me {
        return Err(ApiError::Forbidden(
            "only the playlist creator or a DJ can delete it",
        ));
    }
    sqlx::query("DELETE FROM music_playlists WHERE id = ? AND guild_id = ?")
        .bind(&pid)
        .bind(&guild_id)
        .execute(&s.db)
        .await?;
    if st.auto_playlist_id.as_deref() == Some(pid.as_str()) {
        sqlx::query("UPDATE music_settings SET auto_playlist_id = NULL WHERE guild_id = ?")
            .bind(&guild_id)
            .execute(&s.db)
            .await?;
    }
    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(json!({ "deleted": true })))
}

pub async fn queue_playlist(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath((guild_id, pid)): AxumPath<(String, String)>,
) -> ApiResult<Json<Value>> {
    ensure_non_encrypted_guild(&s, &guild_id).await?;
    let st = ensure_settings(&s, &guild_id).await?;
    let role = resolve_music_role(&s, &guild_id, &me, &st).await?;
    let exists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM music_playlists WHERE id = ? AND guild_id = ?")
            .bind(&pid)
            .bind(&guild_id)
            .fetch_one(&s.db)
            .await?;
    if exists == 0 {
        return Err(ApiError::NotFound);
    }
    let items: Vec<MusicPlaylistItem> = sqlx::query_as(
        "SELECT * FROM music_playlist_items WHERE playlist_id = ? ORDER BY position ASC",
    )
    .bind(&pid)
    .fetch_all(&s.db)
    .await?;
    if items.is_empty() {
        return Err(ApiError::BadRequest("playlist is empty"));
    }
    let (username,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;
    let mut queue = load_queue(&s, &guild_id).await?;
    let room = (st.max_queue_size as usize).saturating_sub(queue.len());
    if room == 0 {
        return Err(ApiError::BadRequest("queue is full"));
    }
    let mut first_id: Option<String> = None;
    let base_pos = queue.len() as i64;
    for (idx, it) in items.into_iter().take(room).enumerate() {
        let tid = new_id();
        if first_id.is_none() {
            first_id = Some(tid.clone());
        }
        sqlx::query(
            "INSERT INTO music_queue (id, guild_id, position, title, artist, duration_ms, source, source_url, resolved_query, thumbnail_url, requested_by, requested_by_name, is_auto, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'queued', ?)",
        )
        .bind(&tid)
        .bind(&guild_id)
        .bind(base_pos + idx as i64)
        .bind(&it.title)
        .bind(&it.artist)
        .bind(it.duration_ms)
        .bind(&it.source)
        .bind(&it.source_url)
        .bind(&it.resolved_query)
        .bind(&it.thumbnail_url)
        .bind(&me)
        .bind(&username)
        .bind(now())
        .execute(&s.db)
        .await?;
    }
    queue = load_queue(&s, &guild_id).await?;
    if (st.current_track_id.is_none()
        || !queue
            .iter()
            .any(|t| Some(t.id.as_str()) == st.current_track_id.as_deref()))
        && let Some(ref fid) = first_id
    {
        sqlx::query(
            "UPDATE music_settings SET current_track_id = ?, is_playing = 1, position_ms = 0, started_at_ms = ?, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
        )
        .bind(fid)
        .bind(now_ms())
        .bind(now())
        .bind(&guild_id)
        .execute(&s.db)
        .await?;
    }
    prefetch_current_and_next(&s, &guild_id).await;
    broadcast_music_state(&s, &guild_id).await;
    Ok(Json(build_state_payload(&s, &guild_id, Some(role)).await?))
}

// ---------- Guild Interactive Bot Apps Registry ----------

pub async fn list_guild_apps(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    AxumPath(guild_id): AxumPath<String>,
) -> ApiResult<Json<Value>> {
    let perms = effective_permissions(&s, &guild_id, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member of this server"))?;
    let is_enc: i64 = sqlx::query_scalar("SELECT is_encrypted FROM guilds WHERE id = ?")
        .bind(&guild_id)
        .fetch_optional(&s.db)
        .await?
        .ok_or(ApiError::NotFound)?;

    let engine = s.music.status().await;
    let built_in = json!([
        {
            "id": "music-player",
            "name": "Music Player",
            "tagline": "Interactive collaborative DJ player powered by Tiscord's native Rust resolver (YouTube Music, SoundCloud & Spotify playlist import).",
            "category": "Audio & Media",
            "ui_mode": "embedded_panel",
            "available": is_enc == 0,
            "enabled": is_enc == 0,
            "capabilities": [
                "Live search (YouTube, YT Music, SoundCloud)",
                "Spotify playlist → YouTube auto-matching",
                "JMusicBot FairQueue & DJ Role",
                "Persistent queue & Auto-Playlist fallback",
                "Synced playback with auto-ducking",
            ],
            "engine": engine,
        }
    ]);

    type BotRow = (String, String, Option<String>, Option<i64>);
    let bots: Vec<BotRow> = sqlx::query_as(
        "SELECT u.id, u.username, u.bio, u.avatar_updated_at
         FROM guild_members gm
         JOIN users u ON u.id = gm.user_id
         WHERE gm.guild_id = ? AND u.is_bot = 1
         ORDER BY u.username ASC",
    )
    .bind(&guild_id)
    .fetch_all(&s.db)
    .await?;

    let mut installed_bots = Vec::with_capacity(bots.len());
    for (bid, username, bio, av) in bots {
        type CmdRow = (String, String, String, String);
        let cmds: Vec<CmdRow> = sqlx::query_as(
            "SELECT id, name, description, options_json FROM bot_slash_commands
             WHERE bot_id = ? AND (guild_id = ? OR guild_id IS NULL)
             ORDER BY name ASC",
        )
        .bind(&bid)
        .bind(&guild_id)
        .fetch_all(&s.db)
        .await?;
        installed_bots.push(json!({
            "id": bid,
            "username": username,
            "bio": bio,
            "avatar_updated_at": av,
            "commands": cmds.into_iter().map(|(id, name, description, opts)| json!({
                "id": id,
                "name": name,
                "description": description,
                "options": serde_json::from_str::<Value>(&opts).unwrap_or(json!([])),
            })).collect::<Vec<_>>(),
        }));
    }

    Ok(Json(json!({
        "guild_id": guild_id,
        "is_encrypted": is_enc != 0,
        "can_manage_server": has_perm(perms, PERM_MANAGE_SERVER),
        "can_manage_music": has_perm(perms, PERM_MANAGE_MUSIC) || has_perm(perms, PERM_MANAGE_SERVER),
        "built_in_apps": built_in,
        "guild_bots": installed_bots,
    })))
}

// ---------- Superadmin Helpers (panel-authenticated, no chat JWT required) ----------

pub async fn admin_guild_state(s: &AppState, guild_id: &str) -> ApiResult<Value> {
    ensure_non_encrypted_guild(s, guild_id).await?;
    let _ = ensure_settings(s, guild_id).await?;
    let mut payload = build_state_payload(s, guild_id, Some(MusicRole::Admin)).await?;
    let roles: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, name FROM guild_roles WHERE guild_id = ? ORDER BY position DESC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;
    let voice_channels: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, name FROM channels WHERE guild_id = ? AND kind = 'voice' ORDER BY position ASC",
    )
    .bind(guild_id)
    .fetch_all(&s.db)
    .await?;
    let app_enabled: Option<i64> = sqlx::query_scalar(
        "SELECT enabled FROM guild_bot_apps WHERE guild_id = ? AND app_id = 'music-player'",
    )
    .bind(guild_id)
    .fetch_optional(&s.db)
    .await?;
    if let Some(obj) = payload.as_object_mut() {
        obj.insert(
            "roles".into(),
            json!(
                roles
                    .into_iter()
                    .map(|(id, name)| json!({"id": id, "name": name}))
                    .collect::<Vec<_>>()
            ),
        );
        obj.insert(
            "voice_channels".into(),
            json!(
                voice_channels
                    .into_iter()
                    .map(|(id, name)| json!({"id": id, "name": name}))
                    .collect::<Vec<_>>()
            ),
        );
        obj.insert("app_enabled".into(), json!(app_enabled.unwrap_or(1) != 0));
    }
    Ok(payload)
}

pub async fn admin_update_settings(
    s: &AppState,
    guild_id: &str,
    b: UpdateSettingsBody,
) -> ApiResult<Value> {
    ensure_non_encrypted_guild(s, guild_id).await?;
    let st = ensure_settings(s, guild_id).await?;

    let dj_role_id = match b.dj_role_id {
        Some(Some(ref rid)) => {
            let rid = rid.trim();
            if rid.is_empty() {
                None
            } else {
                let exists: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM guild_roles WHERE id = ? AND guild_id = ?",
                )
                .bind(rid)
                .bind(guild_id)
                .fetch_one(&s.db)
                .await?;
                if exists == 0 {
                    return Err(ApiError::BadRequest("DJ role not found in this server"));
                }
                Some(rid.to_string())
            }
        }
        Some(None) => None,
        None => st.dj_role_id,
    };

    let auto_playlist_id = match b.auto_playlist_id {
        Some(Some(ref pid)) => {
            let pid = pid.trim();
            if pid.is_empty() {
                None
            } else {
                let exists: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM music_playlists WHERE id = ? AND guild_id = ?",
                )
                .bind(pid)
                .bind(guild_id)
                .fetch_one(&s.db)
                .await?;
                if exists == 0 {
                    return Err(ApiError::BadRequest(
                        "auto-playlist not found in this server",
                    ));
                }
                Some(pid.to_string())
            }
        }
        Some(None) => None,
        None => st.auto_playlist_id,
    };

    let queue_mode = match b.queue_mode.as_deref() {
        Some("linear") => "linear",
        Some("fair") => "fair",
        _ => st.queue_mode.as_str(),
    };
    let repeat_mode = match b.repeat_mode.as_deref() {
        Some("track") => "track",
        Some("queue") => "queue",
        Some("off") => "off",
        _ => st.repeat_mode.as_str(),
    };
    let volume = b.volume.unwrap_or(st.volume).clamp(0, 200);
    let max_queue = b
        .max_queue_size
        .unwrap_or(st.max_queue_size)
        .clamp(10, 1000);
    let max_secs = b
        .max_track_secs
        .unwrap_or(st.max_track_secs)
        .clamp(60, 14400);
    let vote_ratio = b
        .vote_skip_ratio
        .unwrap_or(st.vote_skip_ratio)
        .clamp(1, 100);
    let auto_shuffle = b
        .auto_playlist_shuffle
        .map(|v| if v { 1i64 } else { 0i64 })
        .unwrap_or(st.auto_playlist_shuffle);
    let auto_skip = b
        .auto_playlist_auto_skip
        .map(|v| if v { 1i64 } else { 0i64 })
        .unwrap_or(st.auto_playlist_auto_skip);

    sqlx::query(
        "UPDATE music_settings SET dj_role_id = ?, queue_mode = ?, repeat_mode = ?, volume = ?, max_queue_size = ?, max_track_secs = ?, vote_skip_ratio = ?, auto_playlist_id = ?, auto_playlist_shuffle = ?, auto_playlist_auto_skip = ?, updated_at = ? WHERE guild_id = ?",
    )
    .bind(dj_role_id)
    .bind(queue_mode)
    .bind(repeat_mode)
    .bind(volume)
    .bind(max_queue)
    .bind(max_secs)
    .bind(vote_ratio)
    .bind(auto_playlist_id)
    .bind(auto_shuffle)
    .bind(auto_skip)
    .bind(now())
    .bind(guild_id)
    .execute(&s.db)
    .await?;

    broadcast_music_state(s, guild_id).await;
    admin_guild_state(s, guild_id).await
}

pub async fn admin_control_guild(s: &AppState, guild_id: &str, action: &str) -> ApiResult<Value> {
    ensure_non_encrypted_guild(s, guild_id).await?;
    let st = ensure_settings(s, guild_id).await?;
    let now_m = now_ms();
    match action {
        "pause" => {
            if st.is_playing != 0 {
                let elapsed = st.started_at_ms.map(|t| (now_m - t).max(0)).unwrap_or(0);
                sqlx::query(
                    "UPDATE music_settings SET is_playing = 0, position_ms = ?, started_at_ms = NULL, updated_at = ? WHERE guild_id = ?",
                )
                .bind(st.position_ms.saturating_add(elapsed))
                .bind(now())
                .bind(guild_id)
                .execute(&s.db)
                .await?;
            }
        }
        "resume" => {
            if st.current_track_id.is_some() && st.is_playing == 0 {
                sqlx::query(
                    "UPDATE music_settings SET is_playing = 1, started_at_ms = ?, updated_at = ? WHERE guild_id = ?",
                )
                .bind(now_m)
                .bind(now())
                .bind(guild_id)
                .execute(&s.db)
                .await?;
            }
        }
        "stop" => {
            sqlx::query(
                "UPDATE music_settings SET is_playing = 0, position_ms = 0, started_at_ms = NULL, current_track_id = NULL, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
            )
            .bind(now())
            .bind(guild_id)
            .execute(&s.db)
            .await?;
        }
        "skip" => {
            advance_track(s, guild_id, false).await?;
        }
        "clear_queue" => {
            sqlx::query("DELETE FROM music_queue WHERE guild_id = ?")
                .bind(guild_id)
                .execute(&s.db)
                .await?;
            sqlx::query(
                "UPDATE music_settings SET current_track_id = NULL, is_playing = 0, position_ms = 0, started_at_ms = NULL, vote_skips_json = '[]', updated_at = ? WHERE guild_id = ?",
            )
            .bind(now())
            .bind(guild_id)
            .execute(&s.db)
            .await?;
        }
        _ => return Err(ApiError::BadRequest("unknown admin music action")),
    }
    broadcast_music_state(s, guild_id).await;
    admin_guild_state(s, guild_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fair_queue_interleaves_by_requester() {
        let mut q = Vec::new();
        let push = |q: &mut Vec<String>, user: &str| {
            let idx = fair_insert_index(q, user);
            q.insert(idx, user.to_string());
        };
        push(&mut q, "A");
        push(&mut q, "A");
        push(&mut q, "A");
        assert_eq!(q, vec!["A", "A", "A"]);

        // B's first track jumps ahead of A's 2nd and 3rd track (round 1: A, B)
        push(&mut q, "B");
        assert_eq!(q, vec!["A", "B", "A", "A"]);

        // C gets interleaved cleanly into the first round (round 1: A, B, C)
        push(&mut q, "C");
        assert_eq!(q, vec!["A", "B", "C", "A", "A"]);

        // A's 4th track goes after A's existing cluster
        push(&mut q, "A");
        assert_eq!(q, vec!["A", "B", "C", "A", "A", "A"]);

        // B's 2nd track joins round 2 right after A's 2nd turn rather than the very end
        push(&mut q, "B");
        assert_eq!(q, vec!["A", "B", "C", "A", "B", "A", "A"]);
    }

    #[test]
    fn classify_input_detects_all_supported_sources() {
        assert_eq!(
            classify_input(
                "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc",
                "yt"
            ),
            ClassifiedInput::Spotify {
                kind: "playlist".into(),
                id: "37i9dQZF1DXcBWIGoYBM5M".into()
            }
        );
        assert_eq!(
            classify_input(
                "https://open.spotify.com/intl-en/track/4cOdK2wGLETKBW3PvgPWqT",
                "yt"
            ),
            ClassifiedInput::Spotify {
                kind: "track".into(),
                id: "4cOdK2wGLETKBW3PvgPWqT".into()
            }
        );
        assert_eq!(
            classify_input("spotify:album:1DFixLWuPkv3KT3TnV35m3", "yt"),
            ClassifiedInput::Spotify {
                kind: "album".into(),
                id: "1DFixLWuPkv3KT3TnV35m3".into()
            }
        );
        assert!(matches!(
            classify_input("https://music.youtube.com/watch?v=dQw4w9WgXcQ", "yt"),
            ClassifiedInput::YouTubeMusicUrl(_)
        ));
        assert!(matches!(
            classify_input("https://youtu.be/dQw4w9WgXcQ", "yt"),
            ClassifiedInput::YouTubeUrl(_)
        ));
        assert!(matches!(
            classify_input("https://soundcloud.com/artist/track", "yt"),
            ClassifiedInput::SoundCloudUrl(_)
        ));
        assert_eq!(
            classify_input("radiohead creep", "sc"),
            ClassifiedInput::Search {
                query: "radiohead creep".into(),
                source: "soundcloud".into()
            }
        );
    }

    #[test]
    fn spotify_embed_html_parses_playlist_tracks_for_youtube_matching() {
        let html = r#"<html><head></head><body><script id="__NEXT_DATA__" type="application/json">{
            "props":{"pageProps":{"state":{"data":{"entity":{
                "name":"Chill Coding",
                "coverArt":{"sources":[{"url":"https://i.scdn.co/image/cover1"}]},
                "trackList":[
                    {"title":"Midnight City","subtitle":"M83","duration":243000,"uri":"spotify:track:1eyzqe2QqGZUmfcPZtrIyt"},
                    {"title":"Resonance","subtitle":"HOME","duration":212000,"uri":"spotify:track:1TuopWDIuDi1553081zvuU"}
                ]
            }}}}}
        }</script></body></html>"#;
        let (name, tracks) = parse_spotify_embed_html("playlist", "abc", html).expect("parsed");
        assert_eq!(name.as_deref(), Some("Chill Coding"));
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].title, "Midnight City");
        assert_eq!(tracks[0].artist, "M83");
        assert_eq!(tracks[0].source, "spotify");
        assert_eq!(
            tracks[0].resolved_query,
            "ytsearch1:M83 - Midnight City audio"
        );
        assert_eq!(
            tracks[0].source_url,
            "https://open.spotify.com/track/1eyzqe2QqGZUmfcPZtrIyt"
        );
        assert_eq!(tracks[1].duration_ms, 212000);
    }

    #[test]
    fn stream_token_roundtrip_and_tamper_rejection() {
        let secret = "super-secret-jwt-key";
        let exp = now() + 600;
        let tok = sign_stream_token(secret, "g1", "t1", exp);
        assert!(verify_stream_token(secret, "g1", "t1", &tok));
        assert!(!verify_stream_token(secret, "g2", "t1", &tok));
        assert!(!verify_stream_token(secret, "g1", "t2", &tok));
        assert!(!verify_stream_token("other", "g1", "t1", &tok));
        let expired = sign_stream_token(secret, "g1", "t1", now() - 10);
        assert!(!verify_stream_token(secret, "g1", "t1", &expired));
    }
}

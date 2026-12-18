# Changelog

All notable changes to Tiscord are documented in this file.

## [Unreleased]

## [0.4.7] - 2026-12-19

### Added
- **Interactive Bot Apps & Music Player UI**: First-class embedded Bot Apps panel (`Music & Bot Apps` button in the guild sidebar, `Music` shortcut in voice channels, and a live `MusicMiniDock` above the user bar) with 5 tabs (`Music Player`, `Artists`, `Playlists`, `DJ & Roles`, `Bots & Apps`) and personal bot account management wired to `/api/bots`.
- **100% Pure-Rust Native Media Resolver** (`crates/server/src/media_resolver.rs`): Zero external binaries (`yt-dlp`, Python, `ffmpeg` removed from `deploy/Dockerfile`). Supports YouTube & YouTube Music via InnerTube (`WEB`, `WEB_REMIX`, `ANDROID_VR`, `ANDROID`, `IOS`, `TVHTML5_SIMPLY_EMBEDDED_PLAYER`, playlist `playlistVideoRenderer` + `lockupViewModel`, chunked HTTP Range downloads), SoundCloud API v2 (auto `client_id` discovery, progressive MP3 & unencrypted HLS `.m3u8` segment concatenation), Spotify track/album/playlist auto-conversion (optional official API + key-free embed/oEmbed fallback), SSRF-safe direct audio URLs, optional `TISCORD_YOUTUBE_COOKIE`, and optional `TISCORD_INVIDIOUS_INSTANCES` / `TISCORD_PIPED_INSTANCES` fallbacks.
- **Artist Radio & Multi-Artist Shuffle**: Verify official artist profiles (`YT Music` / `SoundCloud`) before queuing their top songs, or select up to 10 artists for round-robin shuffled mixes (`GET /api/guilds/{id}/music/artists`, `POST /api/guilds/{id}/music/artist-radio`).
- **DJ Role & Collaborative Queue**: Added `PERM_MANAGE_MUSIC` (`1 << 27`), per-guild `dj_role_id`, JMusicBot-style `FairQueue` interleaving (`linear`/`fair`), `Vote Skip`, requester track ownership, persistent SQLite queue, `Auto-Playlist` fallback, LRU disk cache, and Muse-style speaking auto-ducking.
- **Windows Native Self-Excluding Screen-Share Audio**: Added WASAPI Process Loopback capture (`PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`) for native DXGI/GDI screen sharing on Windows 10 2004+ / Windows 11 so Tiscord's own audio is excluded automatically, matching macOS ScreenCaptureKit.

### Changed & Fixed
- Unified smart search automatically searches YouTube Music first and falls back to SoundCloud without requiring a manual source toggle.
- Skipped and finished tracks are automatically removed from the queue (respecting `Repeat 1` replay and `Repeat All` queue rotation).
- Seamless YouTube → SoundCloud fallback across all YouTube, YT Music, Spotify, and Artist Radio tracks, rejecting unwanted variants (`remix`, `cover`, `slowed`, `reverb`, `live`, etc.) unless requested, and updating real matched title, artist, duration, thumbnail, and source badge in the database.
- Proactive sequential lookahead worker pre-resolves and caches up to 6 upcoming tracks ahead of playback.
- Failed tracks stop the playback clock, hide the `Play` button, and expose `Retry`, `Search Alternative`, and `Delete` actions; unknown durations read real duration from `<audio>` metadata so seeking works reliably.
- Artwork uses `<TrackArt />` with `referrerPolicy="no-referrer"` and clean icon fallbacks to prevent broken Google/YouTube CDN thumbnails.
- Browser/WebView2 screen-share audio now requests `restrictOwnAudio: true`, `suppressLocalAudioPlayback: true`, and `selfBrowserSurface: "exclude"` (with safe fallback on older browsers/WebViews) to prevent Tiscord audio echo, and defaults `suppressLocalAudioPlayback` to `true`.
- Settings modals (user, server, and channel) now scroll the sidebar navigation and content pane independently on desktop and mobile.

## [0.4.6] - 2026-12-18

### Added
- **Camera Background Effects**: Blur and Virtual backgrounds now use ML person segmentation (MediaPipe Tasks Vision `ImageSegmenter` with the Selfie Segmenter model, GPU with CPU fallback) so only the background is blurred/replaced while the user stays sharp, with temporally smoothed, feathered mask edges. The WASM runtime and model are bundled same-origin (offline-capable and compatible with the desktop CSP) and lazy-loaded only when an effect is enabled; the previous oval vignette remains as a fallback while the model loads or when ML is unavailable. Applies identically in Settings preview and live calls.

## [0.4.5] - 2026-12-18

### Added
- **CI & Supply Chain**: Added `test:protocol`, Vitest coverage (`test:coverage`), and UI regression test suites to UI CI, `rustfmt`/`clippy` checks across both Rust workspaces on Linux/macOS/Windows, Dependabot configuration (Cargo, npm, Docker, GitHub Actions), CodeQL + Trivy SARIF + dual-workspace `cargo audit`/`npm audit` security workflow, Windows/Linux ARM64 release targets, and automated `SHA256SUMS` verification.
- **Desktop**: macOS Dock reopen handling, deep-link invite routing (`tiscord://join`), debounced atomic window geometry persistence with off-screen monitor & title-bar clamping, two-way tray status & unread badge sync, bounded redacted local diagnostics & non-deadlocking panic logging, Win32 `ShellExecuteW` validated system browser opening (no `cmd.exe`), global hotkey startup sync & capability notices, cross-platform idle detection, OS permission settings shortcuts, native spellcheck preservation for text inputs, desktop zoom shortcuts (0.7–2.0), macOS native menus, and MediaSession integration across voice channels and direct calls.
- **Server & Security**: Graceful SIGTERM/SIGINT shutdown with WebSocket `CloseFrame(1001)`, `/readyz` 503 draining, and bounded `AckerBuffer` flush; `/healthz` & `/readyz` probes with Docker Compose healthcheck; per-session server-side logout/revocation (`user_sessions`) that also closes active WebSockets; configurable CORS allowlist (`TISCORD_CORS_ORIGINS`) exposing `X-Request-Id`; security response headers (CSP, `Permissions-Policy`, `nosniff`); user TOTP 2FA (`user_totp.rs`, AES-256-GCM at-rest encryption, 80-bit salted CAS single-use recovery codes, independent of admin RBAC TOTP); configured OIDC/SSO flow with PKCE (`S256`), `nonce`, server-side code exchange, and JWKS/HS256 ID-token verification (fail-closed when unconfigured); account data export & FK-safe confirmed deletion; structured JSON request logging with `X-Request-Id`; loopback/token-gated Prometheus `/metrics` with route-template cardinality protection & bounded OTel exporter; `/api/v1/*` parity across public REST & hub-managed endpoints with OpenAPI 3.1 route catalog and machine-readable `ApiError.code`; permission-gated voice channel status & pre-Watch stream thumbnails (`/api/v1/channels/{id}/voice-status`, blocked in E2EE guilds); WebSocket `session_id`/`seq` resume buffer with fail-closed channel/group/thread re-validation; unified cursor pagination across list endpoints; SQLite FTS5 (`unicode61`) Persian/English search; and backend APIs for P2 features (filtered guild search, polls, bookmarks, edit history, private threads, bot slash commands/interactions, rich presence, connections, per-guild profiles, timed status, DM privacy, group call tokens).
- **Voice, Video & Capture**: Shared camera device/quality/effect pipeline (`camera.ts`) across Settings preview and live voice/direct calls with recoverable unplug handling, Picture-in-Picture & Popout stream viewer surviving channel switches and closing cleanly on stream/call end (`streamWatch.ts`), Windows DXGI Desktop Duplication capturer with automatic GDI fallback, DXGI re-acquisition, and RAII-safe WASAPI loopback probing (`screen/dxgi.rs`, `docs/V04_WINDOWS_CAPTURE.md`), and cross-platform capture transport analysis (`docs/V05_SELECTIVE_CAPTURE.md`).
- **UI & Accessibility**: React `ErrorBoundary` recovery with desktop diagnostics logging, E2EE device revocation panel, Skip Link & modal/lightbox focus trapping with restoration, high-contrast & reduced-motion CSS rules, RTL/LTR bidi isolation, PWA maskable icons, and foundational UI helpers for i18n, view state, virtual list, optimistic messaging, upload progress, call reconnect, emoji/GIF, unread boundary, voice notes, push-to-mute, and streamer mode.

## [0.4.0] - 2026-04-01

- Core v0.4.0 release with Hybrid Node Discovery, Post-Quantum E2EE (X-Wing ML-KEM-768 + X25519 + SFrame), RustDesk view-only screen relay, and Superadmin RBAC panel.

# Tiscord

Lightweight, self-hostable voice chat: TeamSpeak-style simplicity with Discord-style features
(servers, text + voice channels, screen share, friends) and an **Ask to Remote Desktop** feature
for Close Friends. Windows, macOS and web.

## How it is built (reuse first)

| Concern | Component | License |
|---|---|---|
| Voice, video, screen share, TURN | [LiveKit server](https://github.com/livekit/livekit) + livekit-client / Rust SDK | Apache-2.0 |
| API + realtime | axum, tokio, sqlx (SQLite) | MIT / Apache-2.0 |
| Auth | argon2 password hashes, JWT | MIT / Apache-2.0 |
| UI | React + [Glisse](https://github.com/0kzh/glisse) (Liquid Glass components, MIT) | MIT |
| Noise suppression | RNNoise via `@sapphi-red/web-noise-suppressor` (runs on-device) | MIT / BSD-3 |
| Desktop app | Tauri 2 wrapping `apps/ui` | MIT / Apache-2.0 |
| Remote input injection | enigo | MIT |

RustDesk was evaluated and not embedded: it is AGPL-3.0.

## Run it

```sh
cd deploy
export TISCORD_JWT_SECRET=$(openssl rand -hex 32)
docker compose up --build
# open http://localhost:8080
```

The web UI is built with `cd apps/ui && npm ci && npm run build` (Docker does this for you).
For development: run a LiveKit server (`livekit-server --dev`, key `devkey`, secret `secret`; then set
`LIVEKIT_API_SECRET=secret`) and `cargo run -p tiscord-server`.
Browsers only expose the microphone and screen capture on `https://` or `localhost`, so put a TLS
reverse proxy (and `wss://` LiveKit URL) in front for real deployments.

Config (env): `TISCORD_BIND`, `DATABASE_URL`, `TISCORD_JWT_SECRET`, `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `TISCORD_WEB_DIR` (default `apps/ui/dist`).

## Ask to Remote Desktop: rules enforced by the server

1. Both users must have marked each other as **Close Friend** (mutual; one-sided is not enough).
2. The host must be online and must **accept every session** and choose `view` or `control`.
3. Session tokens are 5 minutes long. The controller can never publish media, and can send input
   events (data channel) only in `control` mode.
4. Either side can end the session; removing the Close Friend flag ends open sessions instantly.

Host side (desktop app only): control mode needs a **second, native confirmation dialog** that web
content cannot click, input is injected only while that grant is active, only from the session's
authenticated peer, and `Ctrl/Cmd+Alt+Shift+Q` revokes it instantly (also releases held keys/buttons).
The browser can host view-only sessions and can act as controller.

Known gaps: server-side eviction via LiveKit RoomService when a session ends (today the tokens are
5 minutes and the clients disconnect); screen capture uses the webview's `getDisplayMedia`, which
may not work in macOS's WKWebView, so a native capture path (xcap) may be needed there; Windows
elevated/UAC windows and the macOS login screen cannot be controlled.

## Desktop app

```sh
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev   # Linux only
cd apps/desktop && npm i && npx tauri dev   # builds apps/ui automatically
```
Enter your server URL on the login screen. On macOS grant Screen Recording and Accessibility when asked.
The UI is bundled by Vite (`apps/ui`), including `livekit-client`, so the app never loads code from a CDN.
For UI development: run the server on :8080, then `cd apps/ui && npm i && npm run dev` (proxies /api and /ws).

## Roadmap

1. Push-to-talk global hotkey, tray, native screen capture fallback for macOS.
2. Server-side session eviction through LiveKit RoomService.
3. DMs, roles/permissions, file upload, presence, reconnection polish.
4. Installers, code signing, auto-update.

## Tests

`cargo test -p tiscord-server -p tiscord-remote` covers the policy: mutual Close Friend requirement, host consent, view/control token
scoping, revocation, the guild/text/voice-token flow, and the host-side input gate (no injection without a control grant).

License: MIT.

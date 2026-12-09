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
| Desktop app (planned) | Tauri 2 wrapping `apps/web` | MIT / Apache-2.0 |
| Remote input injection (planned) | enigo | MIT |

RustDesk was evaluated and not embedded: it is AGPL-3.0.

## Run it

```sh
cd deploy
export TISCORD_JWT_SECRET=$(openssl rand -hex 32)
docker compose up --build
# open http://localhost:8080
```

For development: run a LiveKit server (`livekit-server --dev`, key `devkey`, secret `secret`; then set
`LIVEKIT_API_SECRET=secret`) and `cargo run -p tiscord-server`.
Browsers only expose the microphone and screen capture on `https://` or `localhost`, so put a TLS
reverse proxy (and `wss://` LiveKit URL) in front for real deployments.

Config (env): `TISCORD_BIND`, `DATABASE_URL`, `TISCORD_JWT_SECRET`, `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `TISCORD_WEB_DIR`.

## Ask to Remote Desktop: rules enforced by the server

1. Both users must have marked each other as **Close Friend** (mutual; one-sided is not enough).
2. The host must be online and must **accept every session** and choose `view` or `control`.
3. Session tokens are 5 minutes long. The controller can never publish media, and can send input
   events (data channel) only in `control` mode.
4. Either side can end the session; removing the Close Friend flag ends open sessions instantly.

Status: server policy, API, tests and the web **view-only** flow are done. Host-side input
injection (enigo) and capture require the Tauri desktop app and are the next milestone.
Server-side participant eviction through LiveKit's RoomService is also still to do; today ending a
session notifies both clients and stops new tokens being issued.

## Roadmap

1. Tauri 2 desktop shell, push-to-talk global hotkey, tray.
2. Desktop host agent: screen capture + enigo input, control mode, always-visible banner.
3. DMs, roles/permissions, file upload, presence, reconnection polish.
4. Installers, code signing, auto-update.

## Tests

`cargo test` covers the policy: mutual Close Friend requirement, host consent, view/control token
scoping, revocation, plus the guild/text/voice-token flow.

License: MIT.

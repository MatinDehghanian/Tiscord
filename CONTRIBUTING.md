# Contributing to Tiscord

Thanks for your interest in contributing to **Tiscord**!

## Development Setup

### Prerequisites
- **Rust** (stable toolchain, edition 2024) + `clippy`
- **Node.js 22+** and `npm`
- **LiveKit server** (`livekit-server --dev`) for local voice/video/screen-share testing
- **Linux desktop builds only**: `libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev`

### Running Locally
```sh
# Terminal 1: LiveKit dev server
livekit-server --dev

# Terminal 2: Rust API & WebSocket server
LIVEKIT_API_SECRET=secret cargo run -p tiscord-server

# Terminal 3: Vite UI dev server (with hot reload, proxied to :8080)
cd apps/ui && npm ci && npm run dev
```

## Project Layout

- `crates/server` — Axum HTTP/WS server, SQLite migrations (`migrations/`), RBAC/governance, default `Squad` seeding, LiveKit token & RoomService integration
- `crates/remote` — Remote desktop input gate and OS input injection (`enigo`)
- `apps/ui` — React 19 + TypeScript + Vite web/desktop frontend
- `apps/desktop` — Tauri 2 desktop wrapper (tray icon, native dialogs, global shortcuts, game process detector)
- `deploy` — Docker, Docker Compose, LiveKit config, and Caddy TLS reverse proxy

## Checks Before Opening a Pull Request

Please make sure all CI checks pass locally before submitting a PR:

```sh
# 1. Server & remote tests + strict Clippy
cargo test -p tiscord-server -p tiscord-remote
cargo clippy -p tiscord-server -p tiscord-remote --all-targets -- -D warnings

# 2. Frontend typecheck & production build
cd apps/ui && npm run build

# 3. Desktop crate tests
cargo test -p tiscord-desktop
```

## Pull Request Guidelines

- Keep PRs focused and well-described, explaining *why* a change is needed and how it was verified.
- Add integration tests in `crates/server/src/main.rs` for new backend endpoints, permission rules, or security fixes.
- Never commit local databases (`*.db`), `uploads/`, `.env`, or real credentials.

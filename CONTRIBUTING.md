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

For regional deployment work, read the [node architecture and continuation checklist](docs/NODE_ARCHITECTURE.md) first. Keep its implementation status, installer options and tests in sync.

- `crates/server` — Axum HTTP/WS server, SQLite migrations (`migrations/`), RBAC/governance, default `Squad` seeding, LiveKit token & RoomService integration
- `crates/crypto` — shared cryptography library. Changes run checks for both consumers.
- `apps/desktop/remote` — Remote desktop input gate and OS input injection (`enigo`)
- `apps/ui` — React 19 + TypeScript + Vite web/desktop frontend
- `apps/desktop` — Tauri 2 desktop wrapper (tray icon, native dialogs, global shortcuts, game process detector)
- `deploy` — Docker, Docker Compose, LiveKit config, and Caddy TLS reverse proxy

## Checks Before Opening a Pull Request

Please make sure all CI checks pass locally before submitting a PR:

```sh
# 1. Server and shared crypto
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings

# 2. Frontend typecheck & production build
npm --prefix apps/ui run build
npm --prefix apps/ui run test:voice

# 3. Desktop and remote
cargo test --locked --manifest-path apps/desktop/Cargo.toml --workspace
cargo clippy --locked --manifest-path apps/desktop/Cargo.toml -p tiscord-remote --all-targets -- -D warnings

# 4. Installer and web deployment on Linux
bash scripts/test-deploy.sh
```

## Independent releases

The root Cargo workspace and lockfile belong to the server and shared crypto library. The desktop workspace under `apps/desktop` has its own lockfile. Both workspaces consume `crates/crypto`. When its dependencies change, refresh both lockfiles.

| Component | Check current version | Example bump | Tag for that example |
|---|---|---|---|
| Desktop and web client | `node scripts/version.mjs client` | `node scripts/version.mjs client --set 0.3.9` | `client-v0.3.9` |
| Server | `node scripts/version.mjs server` | `node scripts/version.mjs server --set 0.3.8` | `server-v0.3.8` |

Run the command for one component from the repository root. Review and commit the changed manifests and lockfiles. Tag that commit and push only its matching tag. The workflows check the chosen version before publishing. Use a suffix such as `-dev.1` for a prerelease.

```sh
# Example after committing the client bump
git tag client-v0.3.9
git push origin client-v0.3.9
```

Client tags publish desktop bundles and signed updater metadata on GitHub Releases, plus a versioned `tiscord-web` image. Legacy `vX.Y.Z` tags are client-only aliases. Server tags publish the `tiscord` image to GHCR. This keeps the desktop updater's latest release endpoint dedicated to the client. Make both GHCR packages public for anonymous installer pulls.

On `main` and `dev`, changes to `apps/ui` publish the web branch image. Changes to the server workspace or its Dockerfile publish the server branch image. Desktop-only changes run client checks. A change to shared crypto runs both sets of Rust checks and refreshes the server image.

## Pull Request Guidelines

- Keep PRs focused and well-described, explaining *why* a change is needed and how it was verified.
- Add integration tests in `crates/server/src/main.rs` for new backend endpoints, permission rules, or security fixes.
- Never commit local databases (`*.db`), `uploads/`, `.env`, or real credentials.

<div align="center">
  <img src="apps/ui/public/icon-512.png" alt="Tiscord Logo" width="104" height="104" />
  <h1>Tiscord</h1>
  <p>
    <strong>Lightweight, self-hosted private voice &amp; community chat</strong> — TeamSpeak-grade audio simplicity meets Discord-grade community features, plus mutually consented <strong>Ask to Remote Desktop</strong> for Close Friends.
  </p>
  <p>
    <img src="https://img.shields.io/badge/Backend-Rust%20%2F%20Axum-orange?style=flat-square&logo=rust" alt="Rust Axum" />
    <img src="https://img.shields.io/badge/Frontend-React%2019%20%2F%20Vite-61dafb?style=flat-square&logo=react" alt="React 19" />
    <img src="https://img.shields.io/badge/Desktop-Tauri%202-24C8DB?style=flat-square&logo=tauri" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Voice%20%26%20Video-LiveKit%20SFU-5865F2?style=flat-square" alt="LiveKit SFU" />
    <img src="https://img.shields.io/badge/License-MIT-23a55a?style=flat-square" alt="MIT License" />
  </p>
  <p>
    <a href="#screenshots">Screenshots</a> &bull;
    <a href="#key-features">Key Features</a> &bull;
    <a href="#quick-start-docker-compose">Quick Start</a> &bull;
    <a href="#desktop-app-tauri-2">Desktop App</a> &bull;
    <a href="#ask-to-remote-desktop-security-rules">Remote Desktop</a> &bull;
    <a href="SECURITY.md">Security</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshots/dark-workspace.png" alt="Tiscord Dark Theme — Default Squad Hub Server" width="100%" />
</p>

Built for **private self-hosted communities** on **Web**, **Windows**, **macOS**, and **Linux**: every fresh deployment automatically boots with a pre-configured **Squad** Main Hub Server (bundled icon, banner, default hoisted roles, read-only guide channels, AFK lounge, and auto-join for new members) and role-based server-creation quotas so your private host stays organized and secure.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/dark-workspace.png" alt="Dark Theme Workspace" />
      <br />
      <strong>Dark Theme &amp; Default Squad Hub</strong>
      <br />
      <sub>Bundled server icon &amp; banner, hoisted roles, pinned guides, voice rooms &amp; AFK lounge</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/light-theme-profile.png" alt="Light Theme & Mini Profile" />
      <br />
      <strong>Light Theme, Mini Profile &amp; Game Activity</strong>
      <br />
      <sub>Custom status bubble, user banner, role badges &amp; live detected game presence</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/server-roles-quota.png" alt="Roles & Server Creation Quotas" />
      <br />
      <strong>24-Bit RBAC, Drag-Sort Roles &amp; Creation Quotas</strong>
      <br />
      <sub>Hoisted role icons, drag-and-drop hierarchy &amp; Primary Hub per-role server quotas</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/security-governance.png" alt="Security & Platform Governance" />
      <br />
      <strong>Security, Anti-Raid &amp; Platform Governance</strong>
      <br />
      <sub>Invite lockdown, verification levels, open/closed signups, auto-join &amp; anti-abuse caps</sub>
    </td>
  </tr>
</table>

---

## Key Features

### Voice & TeamSpeak-Grade Audio
- Ultra-low-latency voice, video, and screen sharing powered by **LiveKit SFU**
- On-device **RNNoise** neural noise suppression, **Push-to-Talk**, and custom audio input/output selection
- **Per-user volume (0–200% boost)** and **Local Mute** (mute someone just for yourself)
- **Server Mute / Server Deafen**, **Disconnect**, **Priority Speaker**, **Whisper Lists**, **Poke**, **Soundboard**, **Password-Protected Voice Channels**, and automatic **AFK Channel** movement
- **Drag & Drop Voice Moderation**: moderators with `Move Members` can drag any voice participant directly onto another voice channel

### Private Self-Hosted Governance & 24-Bit RBAC
- **Embedded Default Hub Server (`Squad`)**: first registered user (or optional `TISCORD_ADMIN_USER`/`TISCORD_ADMIN_PASS` on boot) becomes Instance Owner with a complete ready-to-use server (`Start Here`, `Community`, `Voice & Gaming`, pinned guides, default roles)
- **Role-Based Server Creation Quotas**: configure `max_owned_servers` per role inside your Primary Hub Server (`0` = blocked, `1..10`, or `Unlimited`) so only trusted roles (e.g. `VIP`, `Moderator`, `Founder`) can create additional servers
- **Platform Governance (`Security & Limits`)**: open/closed registrations, auto-join new users to the main server, emergency **Pause All Invites** lockdown, **Chat Verification Levels** (account age / membership duration), global anti-abuse limits (channels, categories, roles, members, max upload MB), and password-verified **Ownership Transfer**
- **24-Bit Granular Permissions & Per-Channel Overrides** with strict anti-privilege-escalation and role hierarchy enforcement

### Discord-Grade Community & UX
- **Zero-Lag React 19 UI** with Dark & Light themes, custom portal dropdowns, app-wide right-click context menus, bundled **Inter** + **Vazirmatn** (full English + Persian/RTL support)
- **Drag & Drop Sorting** for servers in the rail, categories, channels (within & across categories), voice participants, and role hierarchy
- **Rich Chat**: Markdown, replies, emoji reactions, pins, threads, full-text search (`Ctrl+F`), slowmode, AutoMod (word filter, link blocking, mention cap, auto-timeout), instant attachment preview & image lightbox, and **SSRF-safe Website Link Previews** (with automatic `https://` normalization for bare domains)
- **Server Pro Tools**: Custom Server Icon & Banner with cropper, User Profile Banner/Bio/Status bubble, Custom Emojis & Stickers, Managed Invites (expiry & max uses), Bans with reasons + message purge, Audit Log, and Server Templates
- **Friends, Calls & Game Activity**: 1-on-1 DMs, Voice/Video calls, server-backed **Game Activity Detection**, and **Ask to Remote Desktop** for mutual Close Friends

---

## Architecture (Reuse First)

| Concern | Component | License |
|---|---|---|
| Voice, video, screen share, TURN | [LiveKit server](https://github.com/livekit/livekit) + `livekit-client` / Rust SDK | Apache-2.0 |
| API + realtime WebSockets | `axum`, `tokio`, `sqlx` (SQLite WAL) | MIT / Apache-2.0 |
| Authentication & security | `argon2` (Argon2id), JWT, per-IP & per-user rate limiters | MIT / Apache-2.0 |
| Frontend UI | React 19 + Vite + Lucide icons + bundled Inter & Vazirmatn | MIT |
| Noise suppression | RNNoise via `@sapphi-red/web-noise-suppressor` (on-device WASM) | MIT / BSD-3 |
| Desktop app | Tauri 2 (`apps/desktop`) wrapping `apps/ui` | MIT / Apache-2.0 |
| Remote input injection | `enigo` | MIT |

*(RustDesk was evaluated and intentionally not embedded due to AGPL-3.0.)*

---

## Quick Start (Docker Compose)

```sh
cd deploy
cp .env.example .env
# Edit deploy/.env and set TISCORD_JWT_SECRET and LIVEKIT_API_SECRET
# (Update matching key/secret in deploy/livekit.yaml)
docker compose up -d --build
# Open http://localhost:8080
```

### Production HTTPS / WSS (Automatic Let's Encrypt via Caddy)
Browsers only expose microphone and screen capture over `https://` or `localhost`. For real servers:
1. Set `TISCORD_DOMAIN`, `LIVEKIT_DOMAIN`, `LIVEKIT_URL=wss://<LIVEKIT_DOMAIN>`, and strong secrets in `deploy/.env`.
2. Start with the TLS profile:

```sh
cd deploy
docker compose --profile tls up -d --build
```

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `TISCORD_BIND` | `0.0.0.0:8080` | HTTP/WS bind address |
| `DATABASE_URL` | `sqlite://tiscord.db?mode=rwc` | SQLite database connection URL |
| `TISCORD_JWT_SECRET` | *(required in prod)* | Long random secret (`openssl rand -hex 32`) |
| `LIVEKIT_URL` | `ws://localhost:7880` | Public LiveKit URL for clients (`wss://` in prod) |
| `LIVEKIT_HTTP_URL` | derived from `LIVEKIT_URL` | Internal HTTP URL for LiveKit RoomService calls |
| `LIVEKIT_API_KEY` | `devkey` | LiveKit API key (must match `livekit.yaml`) |
| `LIVEKIT_API_SECRET` | *(required in prod)* | LiveKit API secret (must match `livekit.yaml`) |
| `TISCORD_WEB_DIR` | `apps/ui/dist` | Path to built web UI static assets |
| `TISCORD_UPLOAD_DIR` | `uploads` | Directory for attachments, avatars, icons, banners, emojis, stickers, sounds |
| `TISCORD_SEED_DEFAULT_GUILD` | `true` | Auto-seed the default **Squad** Main Hub Server on fresh installs |
| `TISCORD_ADMIN_USER` | *(optional)* | Unattended first-boot owner username (requires `TISCORD_ADMIN_PASS`) |
| `TISCORD_ADMIN_PASS` | *(optional)* | Unattended first-boot owner password (8–128 chars) |
| `TISCORD_INSTANCE_OWNER` | *(optional)* | Override/bootstrap instance owner by username or user ID |
| `TISCORD_PRIMARY_GUILD` | *(optional)* | Override/bootstrap Primary Hub Server by name or guild ID |

---

## Local Development

```sh
# 1. Start a local LiveKit dev server (key: devkey, secret: secret)
livekit-server --dev

# 2. Build UI once (or run Vite dev server in another terminal)
cd apps/ui && npm ci && npm run build

# 3. Run the Rust server
LIVEKIT_API_SECRET=secret cargo run -p tiscord-server
# Open http://localhost:8080

# Optional: hot-reload UI dev server (proxies /api and /ws to :8080)
cd apps/ui && npm run dev
```

### Desktop App (Tauri 2)

```sh
# Linux system dependencies only:
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev

cd apps/desktop && npm i && npx tauri dev
```

Enter your server URL on the login screen. On macOS, grant Screen Recording and Accessibility permissions when prompted.

---

## Ask to Remote Desktop (Security Rules)

1. Both users must have mutually marked each other as **Close Friend** (one-sided is rejected).
2. The host must be online and explicitly **accept every session**, choosing `view` or `control`.
3. Session tokens expire in 5 minutes; the controller can never publish media and can only send input events in `control` mode.
4. Either side can end the session at any time; removing Close Friend or disconnecting evicts the LiveKit room server-side via `RoomService`.
5. On the desktop host, `control` mode requires a **second native OS confirmation dialog** that web content cannot click, input injection is bound to the active session ID and authenticated peer, and **`Ctrl/Cmd+Alt+Shift+Q`** immediately revokes control and releases all held keys/buttons.

---

## Testing & Verification

```sh
# Backend & remote policy tests + strict Clippy
cargo test -p tiscord-server -p tiscord-remote
cargo clippy -p tiscord-server -p tiscord-remote --all-targets -- -D warnings

# Frontend typecheck & production build
cd apps/ui && npm run build

# Desktop crate tests
cargo test -p tiscord-desktop
```

---

## Security & Contributing

- Security model and responsible disclosure: see [SECURITY.md](SECURITY.md)
- Development guidelines and pull requests: see [CONTRIBUTING.md](CONTRIBUTING.md)

## License

Licensed under the [MIT License](LICENSE).

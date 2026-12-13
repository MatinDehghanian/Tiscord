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
    <img src="https://img.shields.io/badge/License-AGPL--3.0-23a55a?style=flat-square" alt="AGPL-3.0 License" />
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

> [!TIP]
> **Want to test the newest features?** The `dev` branch has its own guide and a one-command installer:
> see **[README.dev.md](README.dev.md)**.
>
> ```sh
> curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/dev/install.sh | sudo bash
> ```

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
      <strong>52-Bit RBAC, Drag-Sort Roles &amp; Creation Quotas</strong>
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

### Post-Quantum End-to-End Encrypted Servers (iMessage PQ3 / Discord DAVE Grade)
- **One-Click Encrypted Servers**: check **Enable Post-Quantum E2EE** when creating a server to permanently enable zero-knowledge encryption (immutable — cannot be downgraded)
- **Hybrid Post-Quantum Cryptography (`X-Wing`)**: combines NIST FIPS 203 **ML-KEM-768** + **X25519** + **SHA3-256** (`crates/crypto` natively on Desktop / Server + byte-for-byte compatible `@noble/post-quantum` on Web) with **AES-256-GCM** and **Ed25519** signed epoch commits
- **Full Coverage**: messages, edits, replies, pins, threads, multi-file attachments (up to 10 per message, encrypted client-side with JPEG, PNG and WebP metadata removal, ThumbHash blur previews, `blob.enc` metadata stripping + SHA-256 verification), **Text-in-Voice**, **256-bit SFrame LiveKit voice/video/screen-share**, and optional **PQ-E2EE 1-on-1 DMs, Group DMs &amp; Saved Messages**
- **Key verification** uses signed device bindings, signed epoch transitions, owner-signed admission, safety numbers and local encryption pins. See [the security model](SECURITY.md) for key retention, trust assumptions and recovery limits.

### Sovereign Multi-Node Architecture (Zero-SPOF Regional Resilience)
- **Connect Multiple Independent Nodes in One App**: link completely autonomous Tiscord nodes across countries (e.g., an **Iran** edge node for intranet/blackout resilience + a **Germany** node for European gaming / VPN routes)
- **Zero Single Point of Failure**: every node runs its own SQLite + LiveKit stack with **parallel independent WebSockets** and **multi-endpoint fallback URLs** — if one country or node goes offline, your other nodes and servers stay 100% live
- **Unified Cryptographic Identity**: sign in across any number of nodes with one local **Ed25519 Master Identity** via domain-bound challenge-response (`POST /api/auth/key/challenge` + `verify`), backed by an optional zero-knowledge Argon2id + AES-256-GCM Recovery Vault
- **Cross-Node UX**: unified server rail with country pills (`IR`, `DE`, …) and lock badges, node selector when creating servers, live RTT latency probes, and cross-node invite codes (`CODE@host`)

### Voice & TeamSpeak-Grade Audio
- Ultra-low-latency voice, video, and screen sharing powered by **LiveKit SFU**
- On-device **RNNoise** neural noise suppression, **Push-to-Talk**, and custom audio input/output selection
- **Per-user volume (0–200% boost)** and **Local Mute** (mute someone just for yourself)
- **Server Mute / Server Deafen**, **Disconnect**, **Priority Speaker**, **Whisper Lists**, **Poke**, **Soundboard**, **Password-Protected Voice Channels**, and automatic **AFK Channel** movement
- **Drag & Drop Voice Moderation**: moderators with `Move Members` can drag any voice participant directly onto another voice channel
- **LiveKit Voice-Ingress & Text-in-Voice**: cryptographic LiveKit webhook synchronization (`POST /api/livekit/webhook`) eliminating ghost voice states, >4K video DoS protection, call duration summaries, and built-in **Text-in-Voice** chat drawers right beside live streams

### Private Self-Hosted Governance, 52-Bit RBAC, Bots & Webhooks
- **Embedded Default Hub Server (`Squad`)**: first registered user (or optional `TISCORD_ADMIN_USER`/`TISCORD_ADMIN_PASS` on boot) becomes Instance Owner with a complete ready-to-use server (`Start Here`, `Community`, `Voice & Gaming`, pinned guides, default roles)
- **Role-Based Server Creation Quotas**: configure `max_owned_servers` per role inside your Primary Hub Server (`0` = blocked, `1..10`, or `Unlimited`) so only trusted roles (e.g. `VIP`, `Moderator`, `Founder`) can create additional servers
- **Platform Governance (`Security & Limits`)**: open/closed registrations, auto-join new users to the main server, emergency **Pause All Invites** lockdown, **Chat Verification Levels** (account age / membership duration), global anti-abuse limits (channels, categories, roles, members, max upload MB), and password-verified **Ownership Transfer**
- **52-Bit Granular Permissions, Dynamic Visibility Diffing & Per-Channel Overrides** with real-time channel reveal/revocation, strict anti-privilege-escalation, and role hierarchy enforcement
- **Webhooks, Bot Accounts & Masquerade**: Discord & GitHub-compatible incoming channel webhooks, first-class `Authorization: Bot <token>` REST + Gateway accounts, and `PERM_MASQUERADE` custom per-message display name/color/SSRF-proxied avatar for Matrix/Telegram bridges (strictly isolated from PQ-E2EE servers to preserve zero-knowledge)

### Discord-Grade Community, Media Pipeline & Realtime UX
- **Zero-Lag React 19 UI** with Dark & Light themes, custom portal dropdowns, app-wide right-click context menus, bundled **Inter** + **Vazirmatn** + **KaTeX** (full English, Persian/RTL & offline LaTeX math with zero external CDNs)
- **Elixir-Style Hardened Gateway**: bounded per-socket queues with priority shedding, binary **MessagePack** WebSocket framing (`/ws?format=msgpack`), Write-Coalescing **Acker** cross-device unread/mention sync, and `Idempotency-Key` retry deduplication
- **Autumn-Grade Media Engine**: up to **10 attachments per message** with per-file **Spoiler** toggles, magic-byte MIME verification, 40MP anti-bomb guard, automatic **JPEG, PNG and WebP metadata removal**, **SHA-256 CAS deduplication**, `1280px` **WebP** previews, instant **ThumbHash** placeholders, `HTTP Range (206)` video/audio streaming, and background orphan reaping
- **Drag & Drop Sorting** for servers in the rail, categories, channels (within & across categories), voice participants, and role hierarchy
- **Rich Chat**: Markdown, **offline KaTeX math** (`$...$` & `$$...$$`), **multi-language code syntax highlighting**, DFA mention parser, replies, emoji reactions, pins, threads, `(created_at, rowid)`-exact `nearby` history jump, full-text search (`Ctrl+F`), slowmode, AutoMod, and **SSRF-safe Website Link Previews**
- **Server Pro Tools**: Custom Server Icon & Banner with cropper, User Profile Banner/Bio/Status bubble, Custom Emojis & Stickers, Managed Invites (expiry & max uses), Bans with reasons + message purge, Audit Log, and Server Templates
- **Friends, Group DMs, Saved Messages, Calls & Remote Desktop**: 1-on-1 DMs, **Group DMs** (up to 25 friends + group LiveKit rooms), **Saved Messages** personal vault, Voice/Video calls, server-backed **Game Activity Detection**, and **Ask to Remote Desktop** for mutual Close Friends

---

## Architecture (Reuse First)

| Concern | Component | License |
|---|---|---|
| Voice, video, screen share, TURN | [LiveKit server](https://github.com/livekit/livekit) + `livekit-client` (256-bit SFrame E2EE) | Apache-2.0 |
| Post-Quantum E2EE core | `crates/crypto` (`x-wing` ML-KEM-768+X25519, `ed25519-dalek`, `aes-gcm`) & `@noble/post-quantum` | MIT / Apache-2.0 |
| API + realtime WebSockets | `axum`, `tokio`, `sqlx` (SQLite WAL) | MIT / Apache-2.0 |
| Authentication & key storage | Ed25519 Key Auth, `argon2` (Argon2id), JWT, `keyring` OS Keychain (Desktop) | MIT / Apache-2.0 |
| Frontend UI | React 19 + Vite + Lucide icons + bundled Inter & Vazirmatn (zero external CDNs) | MIT |
| Noise suppression | RNNoise via `@sapphi-red/web-noise-suppressor` (on-device WASM) | MIT / BSD-3 |
| Desktop app | Tauri 2 (`apps/desktop`) wrapping `apps/ui` | MIT / Apache-2.0 |
| Remote input injection | `enigo` | MIT |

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

### Mobile installation and background notifications

Open your Tiscord server over HTTPS. On Android, choose **Install app** from the browser menu. On iPhone and iPad, use Safari’s **Share → Add to Home Screen**, then open Tiscord from its new icon. Use **Settings → Notifications → Background push** to enable notifications on each device. Push subscriptions belong to the server origin the browser is visiting. The bell in a server, channel, or conversation saves its notification preference to your account on that node.

The node creates and stores its VAPID key in SQLite. Keep that database when updating or moving the node. Web Push requires outbound HTTPS access to the browser’s push provider. You can set `TISCORD_VAPID_SUBJECT` in the server process environment to a public HTTPS contact URL or a `mailto:` URI. Push payloads contain a destination and a generic event label. For encrypted rooms, mentions-only mode cannot match messages whose text the node cannot read.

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
| `TISCORD_NODE_NAME` | *(unset)* | Optional override. Leave empty to retain the label saved in Security & Limits. |
| `TISCORD_PUBLIC_URL` | *(see below)* | Comma-separated trusted origins for key sign-in and device linking, including the scheme and any non-default port. |
| `TISCORD_NODE_REGION` | *(optional)* | Human-readable node location (e.g. `Tehran`, `Frankfurt`) |
| `TISCORD_NODE_COUNTRY` | *(optional)* | 2-letter ISO country code badge shown in the server rail (e.g. `IR`, `DE`) |
| `TISCORD_SEED_DEFAULT_GUILD` | `true` | Auto-seed the default **Squad** Main Hub Server on fresh installs |
| `TISCORD_ADMIN_USER` | *(optional)* | Unattended first-boot owner username (requires `TISCORD_ADMIN_PASS`) |
| `TISCORD_ADMIN_PASS` | *(optional)* | Unattended first-boot owner password (8–128 chars) |
| `TISCORD_INSTANCE_OWNER` | *(optional)* | Override/bootstrap instance owner by username or user ID |
| `TISCORD_PRIMARY_GUILD` | *(optional)* | Override/bootstrap Primary Hub Server by name or guild ID |

Set `TISCORD_PUBLIC_URL` to the origins users actually open, for example `https://chat.example.org,https://mirror.example.org`. Without it the server uses HTTPS on `TISCORD_DOMAIN` when configured. The local development fallback accepts HTTP on localhost and 127.0.0.1 at ports 8080 and 5173. Configure only trusted mirrors. Node IDs detect configuration mistakes and are public.

For key-only sign-in, download an encrypted identity backup in Security and store its recovery key separately. The sign-in screen accepts both before authentication. Restoring creates a new device that needs a fresh admission. The server vault is available to authenticated sessions.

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
# Backend, PQ-E2EE crypto core, remote policy & desktop tests + strict Clippy
cargo test -p tiscord-crypto -p tiscord-server -p tiscord-remote -p tiscord-desktop
cargo clippy -p tiscord-crypto -p tiscord-server -p tiscord-remote -p tiscord-desktop --all-targets -- -D warnings

# Build the local server for the two-account client protocol test
cargo build -p tiscord-server
cd apps/ui && npm run build && npm run test:protocol
```

---

## Security & Contributing

- Security model and responsible disclosure: see [SECURITY.md](SECURITY.md)
- Development guidelines and pull requests: see [CONTRIBUTING.md](CONTRIBUTING.md)

## License

Licensed under the [GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)](LICENSE).

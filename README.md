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
    <img src="https://img.shields.io/badge/Voice%20%26%20Video-LiveKit%20%2B%20RustDesk-5865F2?style=flat-square" alt="LiveKit + RustDesk" />
    <img src="https://img.shields.io/badge/License-AGPL--3.0-23a55a?style=flat-square" alt="AGPL-3.0 License" />
    <a href="https://nowpayments.io/donation/MattDev"><img src="https://img.shields.io/badge/Donate-NOWPayments-ff6b81?style=flat-square&logo=heart" alt="Donate via NOWPayments" /></a>
  </p>
  <p>
    <a href="#screenshots">Screenshots</a> &bull;
    <a href="#key-features">Key Features</a> &bull;
    <a href="#superadmin-panel-admin">Superadmin Panel</a> &bull;
    <a href="#install-the-stable-release">Install</a> &bull;
    <a href="#updates">Updates</a> &bull;
    <a href="#desktop-app-tauri-2">Desktop App</a> &bull;
    <a href="#support--donate">Support &amp; Donate</a> &bull;
    <a href="SECURITY.md">Security</a>
  </p>
  <p>
    <sub>If Tiscord helps your community stay private and self-hosted, please consider <a href="https://github.com/MatinDehghanian/Tiscord"><strong>starring the repo on GitHub</strong></a> or <a href="https://nowpayments.io/donation/MattDev"><strong>supporting development with a donation</strong></a>.</sub>
  </p>
</div>

## Install the stable release

Use the **`main` branch** for a regular installation. For preview builds, follow the [`dev` guide](README.dev.md).

1. **Prepare a Linux server.** Use an x86_64 or arm64 host with root or sudo access, Bash and curl. Allow TCP ports **80, 443 and 7881** and UDP ports **50000–50100** in your provider's firewall. The installer sets up Docker Compose, Tiscord, LiveKit and Caddy.
2. **Connect over SSH** and run the stable installer on the server.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/main/install.sh | sudo TISCORD_BRANCH=main bash
   ```

3. **Choose a role and connection.** Press Enter for Standalone Server, then Enter for automatic HTTPS with an `sslip.io` address. For your own domain, first point two DNS A records such as `chat.example.com` and `lk.chat.example.com` at the server's public IPv4 address, then choose option 2 in the connection menu. Use DNS-only records if you use Cloudflare.
4. **Create the owner account.** Enter a username and password, or leave the password blank to generate one. Save the login and URL printed at the end. The installer stores the configuration in `/opt/tiscord/deploy/.env`.
5. **Sign in.** Open the HTTPS URL in a browser or enter it in the [desktop client](https://github.com/MatinDehghanian/Tiscord/releases/latest). Run `sudo tiscord status` to check the services or `sudo tiscord logs tiscord` to investigate startup errors.

For a host already using TCP 443, see [alternate HTTPS and media ports](docs/NODE_ARCHITECTURE.md#shared-test-hosts). Unattended installs keep the owner password out of the installation log. Run `sudo tiscord info` privately to retrieve it.

## Deployment roles

Run `bash install.sh --plan` in a checkout to see the choices without root or changes to the host. Use one deployment per host. The installer saves `TISCORD_ROLE` in `deploy/.env`. Check it with `sudo tiscord node`.

| Choice | `TISCORD_ROLE` | Current behavior |
|---|---|---|
| 1. Standalone Server | `standalone` | Default. Independent web, API, SQLite, uploads and LiveKit. |
| 2. Primary Server | `primary` | Same full stack, marked as the intended primary. All traffic stays local by default. |
| 3. Full Replica Node | `replica` | [Full database and uploads standby](docs/NODE_ARCHITECTURE.md#full-replica) with manual handoff. |
| 4. Edge Node | `edge` | LiveKit with HTTPS on a dedicated host. Optional local channel mirror. No Tiscord login, API or file service. |
| 5. Hybrid Node | `hybrid` | [Regional outage room](docs/NODE_ARCHITECTURE.md#hybrid-outage-room) for approved browsers, local audio and queued messages. |

For a Germany primary and an optional Iran media host, start with the [installation and verification guide](docs/NODE_ARCHITECTURE.md#installation). Keep the primary on its local LiveKit for normal use. Use the [backend registry](docs/NODE_ARCHITECTURE.md#backend-registry), [room policy](docs/NODE_ARCHITECTURE.md#room-policy) and [peer enrollment](docs/NODE_ARCHITECTURE.md#peer-enrollment) for microphone-only regional calls. Replacing the default LiveKit endpoint changes all calls. A separate [durable sync grant](docs/NODE_ARCHITECTURE.md#durable-channel-sync) lets an enrolled Edge pull one text channel. Full replica handoff requires operator access to both hosts.

## Updates

**Already running the combined image?** Run `sudo tiscord backup` and then `sudo tiscord update` once. This installs the new commands and mounts the web volume while keeping your database, uploads and configuration. Manual Compose users can follow the [migration steps](#independent-client-and-server-updates).

To update the server and its hosted web client together, run this on the server.

```sh
sudo tiscord update both
```

The installer pulls both images in parallel, prepares any necessary source builds, then checks the updated API before switching the web files. LiveKit and Caddy keep running. A server restart can briefly interrupt connections. Refresh the browser to load the new client.

| Command | Scope |
|---|---|
| `sudo tiscord update both` | Server and hosted web client |
| `sudo tiscord update web` | Web client only, leaving the server running |
| `sudo tiscord update server` | API and WebSocket server only |
| `sudo tiscord update` or `sudo tiscord update all` | Full installation, including LiveKit, Caddy when enabled, and the management command |

Updates follow the installed branch. Existing servers without a saved role default to `standalone`. On an edge use `sudo tiscord update all` to refresh only the media stack and helper. Component updates and database backups apply to full servers. Each desktop user can update separately through **Settings → Updates**.

<p align="center">
  <img src="docs/screenshots/dark-workspace.png" alt="Tiscord Dark Theme — Default Squad Hub Server" width="100%" />
</p>

Built for **private self-hosted communities** on **Web**, **Windows**, **macOS**, and **Linux**. Fresh full servers default to a pre-configured **Squad** Main Hub Server (bundled icon, banner, default hoisted roles, read-only guide channels, AFK lounge, and auto-join for new members) and role-based server-creation quotas.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/dark-workspace.png" alt="Dark Theme Workspace — Squad Hub, PQ-E2EE & Offline KaTeX" />
      <br />
      <strong>Dark Theme, Default Squad Hub &amp; PQ-E2EE</strong>
      <br />
      <sub>Bundled server banner, hoisted roles, offline KaTeX math, syntax-highlighted code, voice rooms &amp; PQ-E2EE server badges</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/light-theme-profile.png" alt="Light Theme & Mini Profile" />
      <br />
      <strong>Light Theme, Mini Profile &amp; Status</strong>
      <br />
      <sub>Crisp Light theme, custom status bubble, About Me bio, role pills &amp; live detected game presence</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/settings-voice-audio.png" alt="Voice & Audio Settings with Sonora WASM, RNNoise and Local Mic Test" />
      <br />
      <strong>Sonora WASM Audio, RNNoise &amp; Local Mic Test</strong>
      <br />
      <sub>Processed local microphone loopback test, on-device RNNoise &amp; Sonora AEC3/AGC2 DSP, and per-device audio controls</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/superadmin-overview.png" alt="Standalone Superadmin Panel Overview" />
      <br />
      <strong>Standalone Superadmin Panel (<code>/admin/</code>)</strong>
      <br />
      <sub>Isolated admin sessions, live alerts, Primary Hub governance, pre-change impact preview &amp; media backend inventory</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/superadmin-access-2fa.png" alt="Multi-Admin RBAC and TOTP 2FA" />
      <br />
      <strong>Multi-Admin RBAC &amp; Encrypted TOTP 2FA</strong>
      <br />
      <sub>Four panel roles (Owner, Policy Admin, Operator with host scope, Auditor), AES-256-GCM encrypted TOTP &amp; console recovery</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/superadmin-recovery-budgets.png" alt="Regional Traffic Budgets and Restore Drill Confidence" />
      <br />
      <strong>Regional Budgets, Telemetry &amp; Restore Confidence</strong>
      <br />
      <sub>Restart-safe monthly traffic estimates with optional auto-block, live host telemetry, and verified backup/restore drills</sub>
    </td>
  </tr>
</table>

---

## Superadmin Panel (`/admin/`)

Installation-wide governance, Primary Hub administration, regional voice routing, Hybrid device grants, and managed host operations live in a dedicated web application embedded into the Rust server binary at `/admin/` (see [docs/SUPERADMIN_PANEL.md](docs/SUPERADMIN_PANEL.md)).

- **Strict session isolation**: chat JWTs and bot credentials are never accepted on `/api/admin/*`. Panel sessions live in memory (30-minute TTL) and support active session listing/revocation and single-use host console recovery codes (`docker compose exec -T tiscord tiscord-server admin-code`).
- **Four-role RBAC & TOTP 2FA**: delegate access across **Owner**, **Policy Admin** (Hub & policy only), **Operator** (voice routing & assigned hosts only), and read-only **Auditor** — independent of Primary Hub roles. Any panel account can enable RFC 6238 TOTP 2FA (secrets encrypted at rest with AES-256-GCM).
- **Safe policy & support tools**: preview affected servers and user quota changes before saving (`POST /api/admin/policy/preview`), diagnose why any account can or cannot create servers without signing into their account, and transfer Installation Ownership independently of Primary Hub ownership.
- **Routing, Hybrid & host operations**: inspect active rooms vs. next-call routing per voice channel, manage Hybrid outage rooms and browser device keys (moved out of the client into **Settings → Devices** for users and `/admin/` for operators), enroll outbound-only host agents (`scripts/node_agent.py`) for staged Git updates, track live disk/memory/CPU/service/Hybrid/Replica telemetry, enforce optional monthly regional traffic budgets, and record verified test-host restore drills.

---

## Key Features

### Post-Quantum End-to-End Encrypted Servers (iMessage PQ3 / Discord DAVE Grade)
- **One-Click Encrypted Servers**: check **Enable Post-Quantum E2EE** when creating a server to permanently enable zero-knowledge encryption (immutable — cannot be downgraded)
- **Hybrid Post-Quantum Cryptography (`X-Wing`)**: combines NIST FIPS 203 **ML-KEM-768** + **X25519** + **SHA3-256** (`crates/crypto` natively on Desktop / Server + byte-for-byte compatible `@noble/post-quantum` on Web) with **AES-256-GCM** and **Ed25519** signed epoch commits
- **Full Coverage**: messages, edits, replies, pins, threads, multi-file attachments (up to 10 per message, encrypted client-side with JPEG, PNG and WebP metadata removal, ThumbHash blur previews, `blob.enc` metadata stripping + SHA-256 verification), **Text-in-Voice**, **256-bit SFrame LiveKit voice, camera and shared audio**, RustDesk screen frames bound to the encrypted room epoch, and optional **PQ-E2EE 1-on-1 DMs, Group DMs &amp; Saved Messages**
- **Key verification** uses signed device bindings, signed epoch transitions, owner-signed admission, safety numbers and local encryption pins. See [the security model](SECURITY.md) for key retention, trust assumptions and recovery limits.

### Independent servers in one client
- Each full server has its own SQLite database, uploads and WebSocket connection. Adding a second server does not copy accounts, channels, messages or attachments.
- Fallback URLs are published by the installation's `/admin/` panel and pinned to the same verified server identity. An independent server or a LiveKit edge cannot serve as a mirror of your chat history.
- **Unified Cryptographic Identity**: sign in across any number of nodes with one local **Ed25519 Master Identity** via domain-bound challenge-response (`POST /api/auth/key/challenge` + `verify`), backed by an optional zero-knowledge Argon2id + AES-256-GCM Recovery Vault
- **Cross-Node UX**: unified server rail with country pills (`IR`, `DE`, …) and lock badges, streamlined **Connected accounts** switcher, personal **Settings → Devices** regional outage setup, and cross-node invite codes (`CODE@host`)

### Voice, Sonora WASM Audio & Fullscreen RustDesk Screen Share
- Voice and camera use **LiveKit SFU**. [Screen sharing in voice channels and direct calls](docs/RUSTDESK_SCREEN_SHARE.md) uses the **RustDesk `hbbr`** relay for video, with **Fullscreen / Full-Window Watch** (`Esc` or double-click to toggle without interrupting voice or video).
- On-device **Sonora WASM** (AEC3 echo cancellation, AGC2 automatic gain control, and noise suppression), **RNNoise**, **Push-to-Talk**, custom audio input/output selection, and a processed **Local Microphone Test** (**Settings → Voice & Audio → Test mic**) that temporarily mutes/deafens live calls while looping back your real DSP chain
- **Per-user volume (0–200% boost)** and **Local Mute** (mute someone just for yourself)
- **Server Mute / Server Deafen**, **Disconnect**, **Priority Speaker**, **Whisper Lists**, **Poke**, **Soundboard**, **Password-Protected Voice Channels**, and automatic **AFK Channel** movement
- **Drag & Drop Voice Moderation**: moderators with `Move Members` can drag any voice participant directly onto another voice channel
- **LiveKit Voice-Ingress & Text-in-Voice**: cryptographic LiveKit webhook synchronization (`POST /api/livekit/webhook`) eliminating ghost voice states, >4K video DoS protection, call duration summaries, and built-in **Text-in-Voice** chat drawers right beside live streams

### Private Self-Hosted Governance, 52-Bit RBAC, Bots & Webhooks
- **Embedded Default Hub Server (`Squad`)**: first registered user (or optional `TISCORD_ADMIN_USER`/`TISCORD_ADMIN_PASS` on boot) becomes Installation Owner with a complete ready-to-use server (`Start Here`, `Community`, `Voice & Gaming`, pinned guides, default roles)
- **Role-Based Server Creation Quotas**: configure `max_owned_servers` per role inside your Primary Hub Server via `/admin/` (`0` = blocked, `1..100`, or `-1` Unlimited) so only trusted roles can create additional servers
- **Server-Enforced Governance (`/admin/`)**: open/closed registrations, auto-join new users to the main server, emergency **Pause All Invites** lockdown, **Chat Verification Levels**, global anti-abuse limits (channels, categories, roles, members, max upload MB), and separate Hub vs. Installation ownership transfers
- **52-Bit Granular Permissions, Dynamic Visibility Diffing & Per-Channel Overrides** with real-time channel reveal/revocation, strict anti-privilege-escalation, and role hierarchy enforcement
- **Webhooks, Bot Accounts & Masquerade**: Discord & GitHub-compatible incoming channel webhooks, first-class `Authorization: Bot <token>` REST + Gateway accounts, and `PERM_MASQUERADE` custom per-message display name/color/SSRF-proxied avatar for Matrix/Telegram bridges (strictly isolated from PQ-E2EE servers to preserve zero-knowledge)

### Discord-Grade Community, Media Pipeline & Realtime UX
- **Zero-Lag React 19 UI** with Dark & Light themes, custom portal dropdowns, app-wide right-click context menus, bundled **Inter** + **Vazirmatn** + **KaTeX** (full English, Persian/RTL & offline LaTeX math with zero external CDNs), and built-in **Settings → Help** for quick GitHub & donation links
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
| Screen video | [RustDesk relay](https://github.com/rustdesk/rustdesk-server), WebCodecs and [desktop capture adapters](apps/desktop/src-tauri/src/screen/NOTICE.md) | AGPL-3.0, MIT |
| Voice, camera, shared audio, TURN | [LiveKit server](https://github.com/livekit/livekit) + `livekit-client` (256-bit SFrame E2EE) | Apache-2.0 |
| Post-Quantum E2EE core | `crates/crypto` (`x-wing` ML-KEM-768+X25519, `ed25519-dalek`, `aes-gcm`) & `@noble/post-quantum` | MIT / Apache-2.0 |
| API + realtime WebSockets | `axum`, `tokio`, `sqlx` (SQLite WAL) | MIT / Apache-2.0 |
| Authentication & key storage | Ed25519 Key Auth, `argon2` (Argon2id), JWT, `keyring` OS Keychain (Desktop) | MIT / Apache-2.0 |
| Frontend UI | React 19 + Vite + Lucide icons + bundled Inter & Vazirmatn (zero external CDNs) | MIT |
| Audio DSP | **Sonora WASM** (AEC3, AGC2, NS) & **RNNoise** via `@sapphi-red/web-noise-suppressor` | MIT / BSD-3 |
| Superadmin panel & host agent | Embedded `/admin/` web app (`apps/admin`), `scripts/node_agent.py` | AGPL-3.0 |
| Desktop app | Tauri 2 (`apps/desktop`) wrapping `apps/ui` | MIT / Apache-2.0 |
| Remote input injection | `enigo` | MIT |

---

## Quick Start (Docker Compose)

For a manual installation on Linux, clone the stable branch and prepare the configuration.

```sh
git clone --branch main --depth 1 https://github.com/MatinDehghanian/Tiscord.git
cd Tiscord/deploy
cp .env.example .env
```

Generate two different secrets by running `openssl rand -hex 32` twice. Set `TISCORD_JWT_SECRET` and `LIVEKIT_API_SECRET` in `.env`. In `livekit.yaml`, set the value under `keys.devkey` to the same LiveKit secret. If you change `LIVEKIT_API_KEY`, also change the key name and `webhook.api_key`. For a public installation, configure [HTTPS](#production-https--wss-automatic-lets-encrypt-via-caddy) before starting.

```sh
docker compose up -d --build
docker compose ps
```

For local testing, open `http://localhost:8080`. The first registered account becomes the owner unless you configured an owner account in advance.

### Independent client and server updates

The desktop app and web client share a client version. The Rust API and WebSocket server has its own version. Open **Network Nodes** to see the client version and the version reported by each server.

Compose runs the `web` container once to publish a complete UI bundle to a shared volume. The `tiscord` server reads that volume at `/srv/web/current`. The website, API and WebSocket keep the same public address. The server image alone provides the API and WebSocket. A standalone server can also serve a separately built UI through `TISCORD_WEB_DIR`.

**Manual migration from the combined image** — back up your data, update the existing checkout and run `docker compose up -d --build` once in the same `deploy/` directory. Keep the existing Compose project name so the database and uploads stay on the same volume. Include `--profile tls` if you use bundled Caddy.

| What to update | Installer command | Manual Compose with prebuilt images, from `deploy/` |
|---|---|---|
| Server and hosted web client | `sudo tiscord update both` | `docker compose pull tiscord web && docker compose up -d --no-deps tiscord && docker compose run --rm --no-deps web` |
| Web client, keeping voice and chat connected | `sudo tiscord update web` | `docker compose pull web && docker compose run --rm --no-deps web` |
| API and WebSocket server | `sudo tiscord update server` | `docker compose pull tiscord && docker compose up -d --no-deps tiscord` |
| Desktop client | Settings → Updates | Download the desktop installer from GitHub Releases |

Use `docker compose build web` or `docker compose build tiscord` in place of the corresponding pull for source builds. Refresh the browser to load a new web client. See [Independent releases](CONTRIBUTING.md#independent-releases) for tags and version management.

### Production HTTPS / WSS (Automatic Let's Encrypt via Caddy)
Browsers only expose microphone and screen capture over `https://` or `localhost`. For real servers:
1. Point both DNS records at the host and allow the [installation ports](#install-the-stable-release).
2. Set `TISCORD_DOMAIN=chat.example.com`, `LIVEKIT_DOMAIN=lk.chat.example.com` and `LIVEKIT_URL=wss://lk.chat.example.com` in `deploy/.env`, substituting your actual domains.
3. Start with the TLS profile from the `deploy/` directory.

```sh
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
| `TISCORD_IMAGE` | `ghcr.io/matindehghanian/tiscord:main` | Compose server image |
| `TISCORD_WEB_IMAGE` | `ghcr.io/matindehghanian/tiscord-web:main` | Compose web client image |
| `TISCORD_UPLOAD_DIR` | `uploads` | Directory for attachments, avatars, icons, banners, emojis, stickers, sounds |
| `TISCORD_NODE_NAME` | *(unset)* | Optional override. Leave empty to retain the label saved in `/admin/`. |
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
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --manifest-path apps/desktop/Cargo.toml --workspace
cargo clippy --locked --manifest-path apps/desktop/Cargo.toml -p tiscord-remote --all-targets -- -D warnings

# Build the local server for the two-account client protocol test
cargo build -p tiscord-server
cd apps/ui && npm run build && npm run test:protocol
```

---

## Support & Donate

Tiscord is 100% free, open-source (**AGPL-3.0**), and self-hosted with zero ads, paywalls, or telemetry tracking.

- **Star on GitHub**: if Tiscord is useful to you or your community, please give the repository a ⭐ at **[github.com/MatinDehghanian/Tiscord](https://github.com/MatinDehghanian/Tiscord)** — it helps others discover self-hosted private communication!
- **Donate**: support ongoing development, test VPS infrastructure, and desktop releases via **[NOWPayments](https://nowpayments.io/donation/MattDev)** (`https://nowpayments.io/donation/MattDev`).

<p align="center">
  <img src="docs/screenshots/settings-help.png" alt="Settings — Help, GitHub Star & Donate" width="78%" />
</p>

---

## Security & Contributing

- Security model and responsible disclosure: see [SECURITY.md](SECURITY.md)
- Development guidelines and pull requests: see [CONTRIBUTING.md](CONTRIBUTING.md)

## License

Licensed under the [GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)](LICENSE).

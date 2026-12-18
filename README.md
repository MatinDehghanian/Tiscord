<div align="center">
  <img src="apps/ui/public/icon-512.png" alt="Tiscord Logo" width="104" height="104" />
  <h1>Tiscord</h1>
  <p>
    <strong>Lightweight, self-hosted private voice &amp; community chat</strong> — TeamSpeak-grade audio simplicity meets Discord-grade community features, Post-Quantum E2EE, a standalone Superadmin Panel, and mutually consented <strong>Ask to Remote Desktop</strong> for Close Friends.
  </p>
  <p>
    <img src="https://img.shields.io/badge/Backend-Rust%20%2F%20Axum-orange?style=flat-square&logo=rust" alt="Rust Axum" />
    <img src="https://img.shields.io/badge/Frontend-React%2019%20%2F%20Vite-61dafb?style=flat-square&logo=react" alt="React 19" />
    <img src="https://img.shields.io/badge/Desktop-Tauri%202-24C8DB?style=flat-square&logo=tauri" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Voice%20%26%20Video-LiveKit%20%2B%20RustDesk-5865F2?style=flat-square" alt="LiveKit + RustDesk" />
    <img src="https://img.shields.io/badge/License-AGPL--3.0-23a55a?style=flat-square" alt="AGPL-3.0 License" />
    <a href="https://github.com/MatinDehghanian/Tiscord/stargazers"><img src="https://img.shields.io/github/stars/MatinDehghanian/Tiscord?style=flat-square&logo=github&color=f5b82e" alt="GitHub Stars" /></a>
    <a href="https://nowpayments.io/donation/MattDev"><img src="https://img.shields.io/badge/Donate-NOWPayments-ff6b81?style=flat-square&logo=heart" alt="Donate via NOWPayments" /></a>
  </p>
  <p>
    <a href="#download-desktop-app">Download</a> &bull;
    <a href="#screenshots">Screenshots</a> &bull;
    <a href="#install-the-stable-release">Install Server</a> &bull;
    <a href="#superadmin-panel-admin">Superadmin Panel</a> &bull;
    <a href="#key-features">Key Features</a> &bull;
    <a href="#updates">Updates</a> &bull;
    <a href="#quick-start-docker-compose">Manual Compose</a> &bull;
    <a href="#support--donate">Support &amp; Donate</a> &bull;
    <a href="SECURITY.md">Security</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshots/dark-workspace.png" alt="Tiscord Dark Theme — Default Squad Hub Server" width="100%" />
</p>

Built for **private self-hosted communities** on **Web**, **Windows**, **macOS**, and **Linux**. Fresh full servers ship with a ready-to-use **Squad** Primary Hub (bundled icon & banner, hoisted roles, read-only guides, voice rooms, AFK lounge, and auto-join) plus an embedded **`/admin/` Superadmin Panel**.

> [!TIP]
> Enjoying Tiscord? Giving the repo a **[star on GitHub](https://github.com/MatinDehghanian/Tiscord)** or **[donating via NOWPayments](https://nowpayments.io/donation/MattDev)** helps more self-hosters discover private voice & chat and directly supports ongoing development.

---

## Download Desktop App

<div align="center">
  <p>
    <a href="https://github.com/MatinDehghanian/Tiscord/releases/latest">
      <img src="https://img.shields.io/github/v/release/MatinDehghanian/Tiscord?style=flat-square&logo=github&label=Latest%20Release&color=5865F2" alt="Latest Release" />
    </a>
    <a href="https://github.com/MatinDehghanian/Tiscord/releases">
      <img src="https://img.shields.io/github/downloads/MatinDehghanian/Tiscord/total?style=flat-square&logo=github&label=Total%20Downloads&color=23a55a" alt="Total Downloads" />
    </a>
  </p>

  <table>
    <tr>
      <th width="33%" align="center">macOS</th>
      <th width="33%" align="center">Windows</th>
      <th width="34%" align="center">Linux</th>
    </tr>
    <tr>
      <td align="center" valign="top">
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord_0.4.0_aarch64.dmg">
          <img src="https://img.shields.io/badge/Apple%20Silicon-M--Series-111111?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS Apple Silicon (M-Series)" />
        </a>
        <br />
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord_0.4.0_x64.dmg">
          <img src="https://img.shields.io/badge/Intel%20Mac-x64%20.dmg-4b5563?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS Intel (x64)" />
        </a>
        <br />
        <sub>macOS 12.3+ · Native ScreenCaptureKit &amp; system audio</sub>
      </td>
      <td align="center" valign="top">
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord_0.4.0_x64-setup.exe">
          <img src="https://img.shields.io/badge/Windows-Installer%20.exe-0078D4?style=for-the-badge&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxwYXRoIGQ9Ik0wIDMuNDUgOS44IDIuMXY5LjQ1SDB6bTEwLjktMS41TDI0IDB2MTEuNTVIMTAuOXpNMCAxMi42aDkuOHY5LjQ1TDAgMjAuN3ptMTAuOSAwSDI0VjI0bC0xMy4xLTEuOTV6Ii8+PC9zdmc+" alt="Download Windows Installer (.exe)" />
        </a>
        <br />
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord_0.4.0_x64_en-US.msi">
          <img src="https://img.shields.io/badge/Windows-MSI%20Package-3b82f6?style=for-the-badge&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxwYXRoIGQ9Ik0wIDMuNDUgOS44IDIuMXY5LjQ1SDB6bTEwLjktMS41TDI0IDB2MTEuNTVIMTAuOXpNMCAxMi42aDkuOHY5LjQ1TDAgMjAuN3ptMTAuOSAwSDI0VjI0bC0xMy4xLTEuOTV6Ii8+PC9zdmc+" alt="Download Windows MSI Package (.msi)" />
        </a>
        <br />
        <sub>Windows 10/11 (64-bit) · Signed auto-updater</sub>
      </td>
      <td align="center" valign="top">
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord_0.4.0_amd64.AppImage">
          <img src="https://img.shields.io/badge/Linux-AppImage-E95420?style=for-the-badge&logo=linux&logoColor=white" alt="Download Linux AppImage" />
        </a>
        <br />
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord_0.4.0_amd64.deb">
          <img src="https://img.shields.io/badge/Debian%20%2F%20Ubuntu-.deb-A81D33?style=for-the-badge&logo=debian&logoColor=white" alt="Download Debian/Ubuntu .deb" />
        </a>
        <br />
        <a href="https://github.com/MatinDehghanian/Tiscord/releases/download/client-v0.4.0/Tiscord-0.4.0-1.x86_64.rpm">
          <img src="https://img.shields.io/badge/Fedora%20%2F%20RHEL-.rpm-294172?style=for-the-badge&logo=fedora&logoColor=white" alt="Download Fedora/RHEL .rpm" />
        </a>
        <br />
        <sub>x86_64 · Web, Android &amp; iOS PWA also supported</sub>
      </td>
    </tr>
  </table>

  <p>
    <sub>
      Built-in signed auto-updates via <strong>Settings &rarr; Updates</strong> &bull;
      Need pre-releases, signatures (<code>.sig</code>), or older versions? Browse <a href="https://github.com/MatinDehghanian/Tiscord/releases"><strong>All GitHub Releases</strong></a>.
    </sub>
  </p>
</div>

> [!NOTE]
> **macOS first launch:** Open-source builds are not Apple-notarized yet, so macOS Gatekeeper may show *"Tiscord is damaged and can't be opened"* after downloading from a browser. After dragging Tiscord to **Applications**, clear the browser quarantine attribute once:
> ```sh
> xattr -cr /Applications/Tiscord.app
> ```

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/dark-workspace.png" alt="Dark Theme Workspace — Squad Hub, PQ-E2EE & Offline KaTeX" />
      <br />
      <strong>Dark Theme, Squad Hub &amp; PQ-E2EE</strong>
      <br />
      <sub>Bundled banner, hoisted roles, offline KaTeX math, Rust syntax highlighting, voice rooms &amp; PQ-E2EE lock badges</sub>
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
      <sub>Processed local microphone loopback test, on-device RNNoise &amp; Sonora AEC3/AGC2 DSP, and per-device controls</sub>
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
      <sub>Restart-safe monthly traffic estimates with optional auto-block, live host telemetry &amp; verified restore drills</sub>
    </td>
  </tr>
</table>

---

## Install the Stable Release

> [!NOTE]
> Use the **`main` branch** for production communities. Want preview builds and bleeding-edge features? Follow the [`dev` branch guide](README.dev.md).

1. **Prepare a Linux host** (`x86_64` or `arm64`) with root/sudo access, Bash, and `curl`. Open TCP **80, 443, 7881** and UDP **50000–50100** in your provider's firewall.
2. **Run the one-command installer** (sets up Docker Compose, Tiscord, LiveKit, RustDesk `hbbr`, and Caddy):

   ```sh
   curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/main/install.sh | sudo TISCORD_BRANCH=main bash
   ```

3. **Choose role & domain.** Press Enter for **Standalone Server**, then Enter for free automatic HTTPS via `sslip.io`. For your own domain, point two DNS `A` records (`chat.example.com` and `lk.chat.example.com`) to your server's IPv4 address first, then select option 2.
4. **Create the owner account.** Enter a username and password (or leave the password blank to auto-generate a strong one). Configuration is saved to `/opt/tiscord/deploy/.env`.
5. **Sign in.** Open your HTTPS URL in a browser or connect from the [desktop app](#download-desktop-app). Use `sudo tiscord status` or `sudo tiscord logs tiscord` to inspect services.

> [!TIP]
> - Using **Cloudflare**? Set both DNS records to **DNS only** (grey cloud) so Caddy can issue certificates and WebRTC traffic is not proxied.
> - Port 443 already in use? See [alternate HTTPS and media ports](docs/NODE_ARCHITECTURE.md#shared-test-hosts).
> - Unattended installs never print the owner password to logs — run `sudo tiscord info` privately to retrieve it.

### Deployment Roles

Run `bash install.sh --plan` in a checkout to preview choices without root or host changes. Check a server's saved role with `sudo tiscord node`.

| Choice | `TISCORD_ROLE` | Role Summary |
|---|---|---|
| 1. Standalone Server | `standalone` | **Default.** Independent web, API, SQLite, uploads, RustDesk `hbbr`, and LiveKit. |
| 2. Primary Server | `primary` | Full stack marked as the authoritative primary; all traffic stays local by default. |
| 3. Full Replica Node | `replica` | [Full database & uploads standby](docs/NODE_ARCHITECTURE.md#full-replica) with fenced manual handoff. |
| 4. Edge Node | `edge` | Dedicated HTTPS LiveKit host with optional local channel mirror; no Tiscord API or login. |
| 5. Hybrid Node | `hybrid` | [Regional outage room](docs/NODE_ARCHITECTURE.md#hybrid-outage-room) for approved browsers, local audio, and queued messages. |

> [!IMPORTANT]
> Deploying a **Germany Primary + Iran Edge/Hybrid** topology? Start with the [installation and verification guide](docs/NODE_ARCHITECTURE.md#installation). Keep the primary on its local LiveKit for normal traffic and use the [backend registry](docs/NODE_ARCHITECTURE.md#backend-registry), [room policy](docs/NODE_ARCHITECTURE.md#room-policy), and [peer enrollment](docs/NODE_ARCHITECTURE.md#peer-enrollment) for microphone-only regional calls.

---

## Superadmin Panel (`/admin/`)

Installation governance, Primary Hub administration, regional voice routing, Hybrid device grants, and managed host operations live in a dedicated web app embedded inside the Rust server binary at `/admin/` (full design & rollout plan in [docs/SUPERADMIN_PANEL.md](docs/SUPERADMIN_PANEL.md)).

> [!IMPORTANT]
> **Strict credential isolation:** normal chat JWTs and bot tokens are rejected on every `/api/admin/*` route, and chat sessions are blocked from mutating the Primary Hub server-side. If the installation owner has no password or loses their 2FA device, run `docker compose exec -T tiscord tiscord-server admin-code` on the host for a single-use 5-minute console recovery code.

- **Four-Role RBAC & Encrypted TOTP 2FA**: delegate panel access independently of Primary Hub roles across **Owner**, **Policy Admin** (Hub & policy only), **Operator** (voice routing & assigned hosts only), and read-only **Auditor**. Any panel user can enable RFC 6238 TOTP 2FA (secrets encrypted at rest with AES-256-GCM bound to `user_id`).
- **Pre-Change Policy Preview & Support Diagnostics**: preview how many existing servers exceed lowered limits and how many accounts' quotas change when switching Primary Hub (`POST /api/admin/policy/preview`), diagnose *"Why can't this user create a server?"* without signing into their account, and transfer Installation Ownership independently of Hub ownership.
- **Voice Route Preview & Hybrid Management**: inspect active room placement separately from next-call routing, media restrictions, maintenance drains, and budget blocks; grant/revoke Hybrid outage browser keys (users copy their device key from **Settings → Devices**).
- **Host Agent, Telemetry, Budgets & Restore Drills**: enroll outbound-only host agents (`scripts/node_agent.py`) for staged Git updates, monitor live disk/memory/CPU/service/Hybrid/Replica telemetry and active alerts, track restart-safe monthly regional traffic with optional auto-block on new rooms, and record verified test-host restore drills.

---

## Updates

> [!WARNING]
> **Upgrading from the older combined image?** Run `sudo tiscord backup` and then `sudo tiscord update` once to mount the split web volume and install the component update commands while preserving your database, uploads, and `.env`.

To update both the Rust server and hosted web client together while keeping LiveKit and Caddy running:

```sh
sudo tiscord update both
```

| Command | Scope |
|---|---|
| `sudo tiscord update both` | Server and hosted web client (recommended) |
| `sudo tiscord update web` | Web client only — zero API/voice interruption |
| `sudo tiscord update server` | Rust API and WebSocket server only |
| `sudo tiscord update` / `update all` | Full stack including LiveKit, Caddy, and `tiscord` CLI |

> [!TIP]
> On an **Edge** node, use `sudo tiscord update all`. Desktop clients update independently via **Settings → Updates**.

---

## Key Features

### Post-Quantum End-to-End Encrypted Servers (iMessage PQ3 / Discord DAVE Grade)

> [!NOTE]
> Ticking **Enable Post-Quantum E2EE** when creating a server enables zero-knowledge encryption permanently (immutable — cannot be downgraded). Review trust assumptions and recovery limits in [SECURITY.md](SECURITY.md).

- **Hybrid Post-Quantum Cryptography (`X-Wing`)**: NIST FIPS 203 **ML-KEM-768** + **X25519** + **SHA3-256** (`crates/crypto` natively + byte-for-byte compatible `@noble/post-quantum` on Web) with **AES-256-GCM** and **Ed25519** signed epoch commits.
- **Full Coverage**: messages, edits, replies, pins, threads, multi-file attachments (up to 10/message with client-side metadata stripping, ThumbHash blur previews, and SHA-256 verification), **Text-in-Voice**, **256-bit SFrame** LiveKit voice/camera/shared audio, epoch-bound RustDesk screen frames, and optional **PQ-E2EE DMs, Group DMs & Saved Messages**.
- **Verifiable Identity**: signed device bindings, signed epoch transitions, owner-signed admission, safety numbers, and local encryption pins.

### Voice, Sonora WASM Audio & Fullscreen RustDesk Screen Share

- **LiveKit SFU + RustDesk `hbbr` Video**: LiveKit carries audio, camera, and room signaling while [RustDesk `hbbr`](docs/RUSTDESK_SCREEN_SHARE.md) relays screen-share video with **Fullscreen / Full-Window Watch** (`Esc` or double-click to toggle without interrupting voice or video).
- **On-Device DSP & Local Mic Test**: **Sonora WASM** (AEC3 echo cancellation, AGC2, noise suppression), **RNNoise**, **Push-to-Talk**, custom I/O selection, and **Settings → Voice & Audio → Test mic** to hear your real processed mic chain locally while live calls stay safely muted/deafened.
- **TeamSpeak-Grade Controls**: per-user volume (`0–200%`), Local Mute, Server Mute/Deafen, Priority Speaker, Whisper Lists, Poke, Soundboard, password-protected voice channels, automatic AFK channel movement, drag-and-drop member moving, cryptographic LiveKit webhooks, and **Text-in-Voice**.

### Sovereign Multi-Node & Unified Cryptographic Identity

- **Independent Installations in One Client**: each server owns its own SQLite database, uploads, and WebSocket connection. Fallback URLs are published via `/admin/` and pinned to the verified server identity.
- **One Local Ed25519 Master Identity**: domain-bound challenge-response login (`POST /api/auth/key/challenge` + `verify`) with an optional zero-knowledge Argon2id + AES-256-GCM Recovery Vault.
- **Multi-Node UX**: country pills (`DE`, `IR`, …), lock badges, streamlined **Connected accounts** switcher, personal **Settings → Devices** regional outage access, and cross-node invites (`CODE@host`).

### Discord-Grade Community, Governance & Media Pipeline

- **52-Bit Granular RBAC & Bots**: hoisted role icons, drag-and-drop role hierarchy, per-channel role & member overrides with real-time visibility diffing, Discord/GitHub-compatible webhooks, `Authorization: Bot <token>` REST + Gateway accounts, and `PERM_MASQUERADE` for bridges (isolated from PQ-E2EE servers).
- **Autumn-Grade Media & Hardened Gateway**: up to 10 attachments per message with per-file **Spoilers**, magic-byte MIME checks, 40MP anti-bomb guard, automatic EXIF/GPS stripping, SHA-256 CAS deduplication, WebP previews, ThumbHash placeholders, `HTTP Range (206)` streaming, binary **MessagePack** WebSockets (`/ws?format=msgpack`), priority shedding, cross-device unread sync, and `Idempotency-Key` retries.
- **Zero-CDN React 19 UI**: Dark & Light themes, bundled **Inter** + **Vazirmatn** (English & Persian/RTL) + offline **KaTeX** math, syntax-highlighted code blocks, replies, reactions, threads, search (`Ctrl+F`), slowmode, AutoMod, SSRF-safe link previews, custom emojis/stickers, **Group DMs** (up to 25), **Saved Messages**, **Game Activity Detection**, and **Settings → Help**.

---

## Ask to Remote Desktop (Security Rules)

> [!CAUTION]
> Hosting remote control requires the Tauri desktop app, a **second native OS confirmation dialog** that web content cannot click, and binds input injection to the active session ID and authenticated peer. Press **`Ctrl/Cmd + Alt + Shift + Q`** at any time to immediately revoke control and release all held keys/buttons.

1. Both users must have mutually marked each other as **Close Friend** (one-sided is rejected).
2. The host must be online and explicitly **accept every session**, choosing `view` or `control`.
3. Session tokens expire in 5 minutes; the controller can never publish media and can only inject input in `control` mode.
4. Either side can end the session anytime; removing Close Friend or disconnecting evicts the LiveKit room server-side via `RoomService`.

---

## Architecture (Reuse First)

| Concern | Component | License |
|---|---|---|
| Screen video | [RustDesk relay](https://github.com/rustdesk/rustdesk-server), WebCodecs & [desktop capture adapters](apps/desktop/src-tauri/src/screen/NOTICE.md) | AGPL-3.0, MIT |
| Voice, camera, shared audio, TURN | [LiveKit server](https://github.com/livekit/livekit) + `livekit-client` (256-bit SFrame E2EE) | Apache-2.0 |
| Post-Quantum E2EE core | `crates/crypto` (`x-wing` ML-KEM-768+X25519, `ed25519-dalek`, `aes-gcm`) & `@noble/post-quantum` | MIT / Apache-2.0 |
| API + realtime WebSockets | `axum`, `tokio`, `sqlx` (SQLite WAL) | MIT / Apache-2.0 |
| Authentication & key storage | Ed25519 Key Auth, `argon2` (Argon2id), JWT, `keyring` OS Keychain | MIT / Apache-2.0 |
| Frontend UI | React 19 + Vite + Lucide + bundled Inter, Vazirmatn & KaTeX (zero CDNs) | MIT |
| Audio DSP | **Sonora WASM** (AEC3, AGC2, NS) & **RNNoise** (`@sapphi-red/web-noise-suppressor`) | MIT / BSD-3 |
| Superadmin panel & host agent | Embedded `/admin/` web app (`apps/admin`), `scripts/node_agent.py` | AGPL-3.0 |
| Desktop app & remote input | Tauri 2 (`apps/desktop`) + `enigo` | MIT / Apache-2.0 |

---

## Quick Start (Docker Compose)

> [!IMPORTANT]
> Browsers only expose microphone and screen capture over **`https://`** or `localhost`. For public servers, configure DNS and run with `--profile tls` so Caddy provisions Let's Encrypt certificates automatically.

```sh
git clone --branch main --depth 1 https://github.com/MatinDehghanian/Tiscord.git
cd Tiscord/deploy
cp .env.example .env
# Generate two secrets (`openssl rand -hex 32`) for TISCORD_JWT_SECRET and LIVEKIT_API_SECRET
# Put the same LiveKit secret in deploy/livekit.yaml under keys.devkey

docker compose up -d --build                 # Local HTTP → http://localhost:8080
docker compose --profile tls up -d --build   # Production HTTPS (set TISCORD_DOMAIN & LIVEKIT_DOMAIN)
```

<details>
<summary><strong>Independent client &amp; server Compose commands &amp; mobile PWA push notes</strong></summary>

#### Independent client and server updates

Compose runs the `web` container once to publish the UI bundle to a shared volume (`/srv/web/current`). Keep the same Compose project name when migrating from the old combined image so database and uploads volumes stay intact.

| What to update | Installer command | Manual Compose (from `deploy/`) |
|---|---|---|
| Server + hosted web client | `sudo tiscord update both` | `docker compose pull tiscord web && docker compose up -d --no-deps tiscord && docker compose run --rm --no-deps web` |
| Web client only | `sudo tiscord update web` | `docker compose pull web && docker compose run --rm --no-deps web` |
| API & WebSocket server | `sudo tiscord update server` | `docker compose pull tiscord && docker compose up -d --no-deps tiscord` |
| Desktop client | **Settings → Updates** | Download installer from [GitHub Releases](https://github.com/MatinDehghanian/Tiscord/releases) |

See [Independent releases](CONTRIBUTING.md#independent-releases) for tag conventions.

#### Mobile PWA & background push notifications

Open your HTTPS Tiscord URL on Android (**Install app**) or iOS Safari (**Share → Add to Home Screen**), then enable **Settings → Notifications → Background push**. The node generates and persists its VAPID key inside SQLite (keep the database when moving hosts). Optionally set `TISCORD_VAPID_SUBJECT` to an HTTPS contact URL or `mailto:` URI. For encrypted rooms, mentions-only push cannot inspect ciphertext.

</details>

<details>
<summary><strong>Environment variables reference</strong></summary>

| Variable | Default | Description |
|---|---|---|
| `TISCORD_BIND` | `0.0.0.0:8080` | HTTP/WS bind address |
| `TISCORD_ROLE` | `standalone` | Deployment role (`standalone`, `primary`, `replica`, `edge`, `hybrid`) |
| `DATABASE_URL` | `sqlite://tiscord.db?mode=rwc` | SQLite database connection URL |
| `TISCORD_JWT_SECRET` | *(required in prod)* | Long random secret (`openssl rand -hex 32`) |
| `TISCORD_TOTP_KEY` | *(falls back to JWT secret)* | Optional dedicated secret for encrypting Superadmin TOTP 2FA seeds |
| `TISCORD_TRUSTED_PROXIES` | `127.0.0.1,::1` | Comma-separated reverse proxy IPs trusted to supply `X-Forwarded-For` |
| `TISCORD_HBBR_WS` | `127.0.0.1:21119` | Loopback address of the private RustDesk `hbbr` relay |
| `TISCORD_HBBR_PORT` | `21119` | Host loopback port for Compose `hbbr` service |
| `LIVEKIT_URL` | `ws://localhost:7880` | Public LiveKit URL for clients (`wss://` in prod) |
| `LIVEKIT_HTTP_URL` | derived from `LIVEKIT_URL` | Internal HTTP URL for LiveKit RoomService calls |
| `LIVEKIT_API_KEY` | `devkey` | LiveKit API key (must match `livekit.yaml`) |
| `LIVEKIT_API_SECRET` | *(required in prod)* | LiveKit API secret (must match `livekit.yaml`) |
| `TISCORD_MEDIA_REGISTRY` | *(optional)* | Path to JSON regional media backend registry |
| `TISCORD_PEER_KEY_FILE` | *(optional)* | Path to Primary Ed25519 peer authority key (`/data/peer-authority.key`) |
| `TISCORD_VAPID_SUBJECT` | *(optional)* | Contact URL or `mailto:` URI for Web Push VAPID notifications |
| `TISCORD_WEB_DIR` | `apps/ui/dist` | Path to built web UI static assets |
| `TISCORD_IMAGE` | `ghcr.io/matindehghanian/tiscord:main` | Compose server image |
| `TISCORD_WEB_IMAGE` | `ghcr.io/matindehghanian/tiscord-web:main` | Compose web client image |
| `TISCORD_UPLOAD_DIR` | `uploads` | Directory for attachments, avatars, icons, banners, emojis, stickers, sounds |
| `TISCORD_PUBLIC_URL` | *(see below)* | Comma-separated trusted origins for key sign-in and device linking |
| `TISCORD_NODE_NAME` | *(unset)* | Optional override. Leave empty to retain the label saved in `/admin/` |
| `TISCORD_NODE_REGION` | *(optional)* | Human-readable node location (e.g. `Tehran`, `Frankfurt`) |
| `TISCORD_NODE_COUNTRY` | *(optional)* | 2-letter ISO country badge shown in the server rail (e.g. `IR`, `DE`) |
| `TISCORD_SEED_DEFAULT_GUILD` | `true` | Auto-seed the default **Squad** Primary Hub on fresh installs |
| `TISCORD_ADMIN_USER` | *(optional)* | Unattended first-boot owner username (requires `TISCORD_ADMIN_PASS`) |
| `TISCORD_ADMIN_PASS` | *(optional)* | Unattended first-boot owner password (8–128 chars) |
| `TISCORD_INSTANCE_OWNER` | *(optional)* | Override/bootstrap instance owner by username or user ID |
| `TISCORD_PRIMARY_GUILD` | *(optional)* | Override/bootstrap Primary Hub by name or guild ID |

Set `TISCORD_PUBLIC_URL` to the exact origins users open (e.g. `https://chat.example.org,https://mirror.example.org`). Without it, the server uses `https://<TISCORD_DOMAIN>` or localhost/127.0.0.1 for local dev.

</details>

---

## Local Development & Testing

```sh
# 1. Start local LiveKit + RustDesk hbbr relay
livekit-server --dev
docker run -d --rm --name tiscord-hbbr -p 127.0.0.1:21119:21119 rustdesk/rustdesk-server:1.1.14 hbbr

# 2. Build the web UI once and start the Rust server (http://localhost:8080 & /admin/)
cd apps/ui && npm ci && npm run build && cd ../..
LIVEKIT_API_SECRET=secret cargo run -p tiscord-server

# Optional: hot-reload UI on :5173
cd apps/ui && npm run dev
```

<details>
<summary><strong>Desktop app (Tauri 2) &amp; full test/verification commands</strong></summary>

### Desktop App (Tauri 2)

```sh
# Linux system dependencies only:
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev

cd apps/desktop && npm i && npx tauri dev
```

Enter your server URL on the login screen. On macOS, grant Screen Recording and Accessibility permissions when prompted.

### Verification Suite

```sh
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --manifest-path apps/desktop/Cargo.toml --workspace
cargo clippy --locked --manifest-path apps/desktop/Cargo.toml -p tiscord-remote --all-targets -- -D warnings
cargo build --locked -p tiscord-server
cd apps/ui && npm run build && npm run test:voice && npm run test:hybrid && npm run test:references
cd ../.. && bash scripts/test-deploy.sh
```

</details>

---

## Support & Donate

Tiscord is 100% free, open-source (**AGPL-3.0**), and self-hosted with zero ads, paywalls, or telemetry tracking.

> [!TIP]
> - **Star on GitHub** — If Tiscord helps your community, please drop a ⭐ at **[github.com/MatinDehghanian/Tiscord](https://github.com/MatinDehghanian/Tiscord)**!
> - **Donate** — Support development, test VPS infrastructure, and multi-platform releases via **[NOWPayments](https://nowpayments.io/donation/MattDev)** (`https://nowpayments.io/donation/MattDev`).

<p align="center">
  <img src="docs/screenshots/settings-help.png" alt="Settings — Help, GitHub Star & Donate" width="78%" />
</p>

---

## Security, Contributing & License

- **Security & responsible disclosure:** [SECURITY.md](SECURITY.md)
- **Contributing & independent releases:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **License:** [GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)](LICENSE)

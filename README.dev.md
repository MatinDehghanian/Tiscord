<div align="center">
  <img src="apps/ui/public/icon-512.png" alt="Tiscord Logo" width="88" height="88" />
  <h1>Tiscord — <code>dev</code> branch</h1>
  <p><strong>Preview builds for testers.</strong> Newest features first, rough edges included.</p>
</div>

> [!WARNING]
> `dev` is **unstable**. Features may change or break between updates, and database migrations are not
> guaranteed to be reversible. Don't run your main community on it. Use a throwaway VPS or a test machine,
> and take a backup before you update (`tiscord backup`).
>
> For the stable version, use the [`main` branch](https://github.com/MatinDehghanian/Tiscord/tree/main) and its [README](README.md).

---

## Contents

- [What's new on dev](#whats-new-on-dev)
- [Ez-mode install (one command)](#ez-mode-install-one-command)
- [Installer options](#installer-options)
- [Managing your test server](#managing-your-test-server)
- [Restricted networks (Iran, etc.)](#restricted-networks-iran-etc)
- [Manual install & local development](#manual-install--local-development)
- [What to test](#what-to-test)
- [Reporting bugs](#reporting-bugs)
- [Troubleshooting](#troubleshooting)

---

## What's new on dev

Compared to the previous release, `v0.4.0` adds:

| Area | What to look at |
|---|---|
| **Superadmin Panel (`/admin/`)** | Standalone web app embedded in the Rust binary with isolated sessions, 4-role RBAC (Owner, Policy Admin, Operator, Auditor), AES-256-GCM TOTP 2FA, Primary Hub governance, pre-change policy previews, voice route previews, and outbound host agent (`node_agent.py`) telemetry & monthly traffic budgets. |
| **RustDesk Screen Share & Native Capture** | Private RustDesk `hbbr` video transport with WebCodecs, Fullscreen/Full-Window Watch, and consent-gated native desktop display capture (macOS ScreenCaptureKit + opt-in system audio, Windows GDI, Linux X11). |
| **Sonora WASM Audio & Mic Test** | On-device Sonora WASM DSP (AEC3, AGC2, NS), RNNoise, and **Settings → Voice & Audio → Test mic** local loopback monitor. |
| **Regional Edge, Hybrid & Full Replica Nodes** | Dedicated Edge media hosts with Ed25519 peer enrollment & per-channel routing, delegated Hybrid outage rooms with automatic client failover/recovery, and epoch-fenced Full Replica standby with manual handoff. |
| **Hide Members Privacy Mode & 52-bit RBAC** | Server-enforced member list hiding across REST, WebSockets, profiles, typing, and voice/presence events, plus hardened channel overrides and server quotas. |
| **Post-Quantum E2EE & Multi-Node** | X-Wing (`ML-KEM-768` + `X25519`) E2EE servers/DMs/voice, Ed25519 key sign-in, cross-node invites (`CODE@host`), and personal **Settings → Devices** regional outage access. |

The full feature list is in the main [README](README.md#key-features).

**Screen sharing** · [RustDesk video transport](docs/RUSTDESK_SCREEN_SHARE.md) is required for voice channels and direct calls. Both the standard screen picker and the optional desktop capture adapter use the private RustDesk `hbbr` relay. LiveKit carries audio, camera and room signaling. Update server and client together.

---

## Ez-mode install (one command)

**You need:** a Linux VPS (Ubuntu 22.04+/Debian 12 recommended, x86_64 or arm64) with **1 vCPU, 2 GB RAM and 10 GB disk**, plus root access.
You don't need a domain: the installer can give you a free HTTPS domain automatically.

For the [stable installation](README.md#install-the-stable-release), use `main`. For a preview, connect over SSH and set `TISCORD_BRANCH=dev` explicitly. The installer defaults to `main` even when downloaded from a different branch.

```sh
curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/dev/install.sh | sudo TISCORD_BRANCH=dev bash
```

Choose **Standalone Server** for the steps below. See [deployment roles](README.md#deployment-roles) for the other choices. To inspect the roles implemented by a particular branch, run `bash install.sh --plan` from that checkout.

1. Check your OS, RAM and disk, and add a swap file on small VPSes so the build doesn't run out of memory.
2. Install **git, curl, openssl and Docker + Compose**. If `get.docker.com` is unreachable, it uses your distro's packages instead.
3. Clone the `dev` branch into `/opt/tiscord`.
4. Ask you a few questions (Enter accepts the default):
   - **How to reach the server.** Options:
     - Free automatic HTTPS domain `<your-ip>.sslip.io` (default)
     - Your own domain
     - Plain HTTP (LAN testing only)
   - **Owner username and password.** If you leave the password empty, a strong one is generated for you.
5. Generate all secrets (JWT, LiveKit key/secret) and write `deploy/.env`.
6. Open the firewall ports (ufw or firewalld), then build and start **Tiscord + LiveKit + RustDesk hbbr + Caddy**. Caddy gets a Let's Encrypt certificate automatically.
7. Print your URL and owner login, and install a `tiscord` management command.

The installer pulls separate multi-arch images for the server and web client. If a branch image is unavailable, the installer builds only that component from source. Use `TISCORD_BUILD_LOCAL=1` to force a local build of the selected components.

### Using your own domain

Create **two DNS A records** that point to your server's IP:

| Name | Purpose |
|---|---|
| `chat.example.com` | Web app and API |
| `lk.chat.example.com` | Voice and video (LiveKit) |

If you use Cloudflare, set both records to **DNS only** (grey cloud). Then pick option 2 in the installer, or run:

```sh
curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/dev/install.sh \
  | sudo TISCORD_BRANCH=dev TISCORD_DOMAIN=chat.example.com LIVEKIT_DOMAIN=lk.chat.example.com bash
```

### Ports

| Port | Protocol | Used for |
|---|---|---|
| 80, 443 | TCP | HTTPS and certificates (Caddy) |
| 7881 | TCP | WebRTC over TCP (fallback) |
| 50000–50100 | UDP | Voice, camera and shared audio |

The installer opens these on the host firewall. If your provider also has a **cloud firewall or security group** (Hetzner, AWS, Oracle, …), allow them there too.

---

## Installer options

Every question can be answered in advance with an environment variable. This is useful for scripts and unattended installs:

```sh
curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/dev/install.sh \
  | sudo TISCORD_BRANCH=dev TISCORD_ADMIN_USER=matin TISCORD_YES=1 bash
```

| Variable | Default | Meaning |
|---|---|---|
| `TISCORD_BRANCH` | `main` | Set to `dev` for preview builds |
| `TISCORD_ROLE` | `standalone` | `standalone`, `primary`, [`replica`](docs/NODE_ARCHITECTURE.md#full-replica), `edge` or [`hybrid`](docs/NODE_ARCHITECTURE.md#hybrid-outage-room). |
| `TISCORD_PRIMARY_URL` | required for edge | HTTPS origin receiving LiveKit webhooks, e.g. `https://chat.example.com` |
| `TISCORD_NODE_NAME`, `TISCORD_NODE_REGION`, `TISCORD_NODE_COUNTRY` | empty | Fresh full server labels, e.g. `Germany`, `Frankfurt`, `DE` |
| `TISCORD_DIR` | `/opt/tiscord` | Install directory |
| `TISCORD_MODE` | `tls` | `tls` (HTTPS via Caddy) or `http` (direct IP and port, testing only) |
| `TISCORD_PORT` | `8080` | HTTP/WebSocket port on the host, saved in `deploy/.env` |
| `TISCORD_DOMAIN` | *(empty → `<ip>.sslip.io`)* | Domain for the web app |
| `LIVEKIT_DOMAIN` | `lk.<TISCORD_DOMAIN>` | Domain for voice. Supply a separate DNS name explicitly on an edge. |
| `TISCORD_ADMIN_USER` | `admin` | Owner account created on first boot |
| `TISCORD_ADMIN_PASS` | *(random)* | Owner password (8+ characters) |
| `TISCORD_IMAGE` | `ghcr.io/matindehghanian/tiscord:<branch>` | Prebuilt server Docker image to pull |
| `TISCORD_WEB_IMAGE` | `ghcr.io/matindehghanian/tiscord-web:<branch>` | Prebuilt web client image to pull |
| `TISCORD_BUILD_LOCAL` | `0` | Set to `1` to build from source instead of pulling |
| `DOCKER_MIRROR` | *(none)* | Docker Hub mirror, for example `https://docker.arvancloud.ir` |
| `TISCORD_SKIP_SWAP` | `0` | Set to `1` to skip creating a swap file |
| `TISCORD_YES` | `0` | Set to `1` to never ask and always use defaults |

> [!NOTE]
> Run `sudo tiscord backup` and then `sudo tiscord update` once when migrating from the combined image. This mounts the web volume and installs the component update commands.
> Your `deploy/.env`, database and uploads are kept.

If the default port is occupied, run `sudo TISCORD_PORT=8090 tiscord update` on an existing installer-managed server. Future updates reuse the saved port. If you run your own reverse proxy, point its Tiscord upstream at `127.0.0.1:8090`.

---

## Managing your test server

**Owner panel.** Build this branch's server and client together. Open `/admin/` on the API host over HTTPS (locally, `http://127.0.0.1:8080/admin/`). Use the installation owner's credentials. For a passwordless owner, run `docker compose exec -T tiscord tiscord-server admin-code` privately from the active host's `deploy/` directory and enter the single-use code within five minutes. The [panel](docs/SUPERADMIN_PANEL.md) manages registration, the primary hub, limits, role quotas, API node identity and voice routing. Its assets ship in the Rust binary.

The installer adds a `tiscord` command. Run these commands as root or prefix them with `sudo`.

```sh
tiscord status        # container status
tiscord node          # saved role and endpoints
tiscord logs          # follow all logs   (tiscord logs tiscord | livekit | caddy)
tiscord update        # refresh the full stack on the current branch (same as update all)
tiscord update both   # update the server and web client together, leaving LiveKit and Caddy running
tiscord update web    # replace the web client without restarting the server
tiscord update server # update just the Rust server
tiscord backup        # archive the database + uploads to /opt/tiscord/backup-*.tar.gz
tiscord restart       # apply edits to /opt/tiscord/deploy/.env
tiscord info          # show the URL and owner login again
tiscord uninstall     # remove everything (asks first)
```

**Desktop app:** download the latest prebuilt installer (Windows `.exe`/`.msi`, macOS Apple Silicon & Intel `.dmg`, Linux `.AppImage`/`.deb`/`.rpm`) from [GitHub Releases](https://github.com/MatinDehghanian/Tiscord/releases), or build from source [below](#desktop-app), and enter your server URL (`https://…`) on the login screen.
**Mobile and web:** just open the URL in a browser.

> [!TIP]
> **Independent releases** — use `client-vX.Y.Z` for the desktop installers and web image, or `server-vX.Y.Z` for the Rust server image. See [the release guide](CONTRIBUTING.md#independent-releases).

---

## Restricted networks (Iran, etc.)

If Docker Hub or `get.docker.com` is blocked or rate-limited where your server is:

- The installer automatically falls back to the distro's `docker.io` package.
- Pass a registry mirror so base images (`rust`, `node`, `livekit`, `caddy`) can be pulled:

  ```sh
  curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/dev/install.sh \
    | sudo TISCORD_BRANCH=dev DOCKER_MIRROR=https://docker.arvancloud.ir bash
  ```

- If UDP is throttled, voice falls back to TCP port 7881. For very restrictive networks, enable LiveKit's TURN/TLS server. See the comments in [`deploy/livekit.yaml`](deploy/livekit.yaml).
- A second full installation gives you a separate community with its own data. A dedicated media edge still needs a reachable Tiscord server. See the [regional outage design and test plan](docs/NODE_ARCHITECTURE.md) before deploying a second host. On an edge use `tiscord update all` and `tiscord logs livekit`. There is no owner account or database to back up.

---

## Manual install & local development

### Docker Compose (without the installer)

```sh
git clone -b dev https://github.com/MatinDehghanian/Tiscord.git
cd Tiscord/deploy
cp .env.example .env      # set TISCORD_JWT_SECRET and LIVEKIT_API_SECRET
# also put the same LiveKit key/secret into deploy/livekit.yaml
printf '\nTISCORD_IMAGE=ghcr.io/matindehghanian/tiscord:dev\nTISCORD_WEB_IMAGE=ghcr.io/matindehghanian/tiscord-web:dev\n' >> .env
docker compose up -d --build                  # http://localhost:8080
docker compose --profile tls up -d --build    # with HTTPS (set TISCORD_DOMAIN / LIVEKIT_DOMAIN)
```

### From source (hacking on dev)

Prerequisites: **Rust (stable)**, **Node.js 22**, and [`livekit-server`](https://docs.livekit.io/home/self-hosting/local/).

```sh
git clone -b dev https://github.com/MatinDehghanian/Tiscord.git && cd Tiscord

# Screen video needs the private relay. Only the API connects to this port.
docker run -d --rm --name tiscord-hbbr -p 127.0.0.1:21119:21119 rustdesk/rustdesk-server:1.1.14 hbbr
livekit-server --dev                                   # terminal 1 (key: devkey, secret: secret)
cd apps/ui && npm ci && npm run build && cd ../..      # build the web UI once
LIVEKIT_API_SECRET=secret cargo run -p tiscord-server  # terminal 2 → http://localhost:8080
cd apps/ui && npm run dev                              # optional: hot-reload UI on :5173
```

The UI ships a prebuilt Sonora WebAssembly module. To regenerate it after changing the Rust wrapper or its dependencies, run these commands from the repository root.

```sh
rustup target add wasm32-unknown-unknown
cargo build --locked --release --target wasm32-unknown-unknown --target-dir target/sonora-wasm --manifest-path apps/ui/sonora-wasm/Cargo.toml
node -e "require('node:fs').copyFileSync('target/sonora-wasm/wasm32-unknown-unknown/release/tiscord_sonora.wasm', 'apps/ui/sonora-wasm/sonora.wasm')"
```

Update the [Sonora license notices](apps/ui/public/sonora-licenses.txt) when changing its bundled dependencies.

### Desktop app

```sh
# Linux only:
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev
cd apps/desktop && npm i && npx tauri dev
```

On Windows you also need the Visual Studio **C++ Build Tools** (MSVC linker).

### Tests

```sh
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --manifest-path apps/desktop/Cargo.toml --workspace
cargo clippy --locked --manifest-path apps/desktop/Cargo.toml -p tiscord-remote --all-targets -- -D warnings
cargo build --locked -p tiscord-server
cd apps/ui && npm run build && npm run test:voice && npm run test:hybrid && npm run test:references
cd ../.. && bash scripts/test-deploy.sh
```

---

## What to test

These are the areas where feedback helps most:

- [ ] **Sign-up and owner bootstrap.** Is the owner account created, and does the default *Squad* server appear?
- [ ] **E2EE server.** Create one, then try messages, edits, replies, threads, attachments, and voice with E2EE on, across 2+ accounts and devices.
- [ ] **Key identity.** Download an encrypted identity backup, sign in on a new device with it, and complete device admission.
- [ ] **Multi-node.** Add a second node in the Node Manager, use a cross-node invite (`CODE@host`), and take one node offline.
- [ ] **Voice.** Push-to-talk, noise suppression, per-user volume, moving users by drag and drop, screen share, AFK move.
- [ ] **Voice preferences.** Mute, deafen, restart and join another server or a direct call. Undeafening should preserve the earlier mute. Click the signal icon to inspect connection quality.
- [ ] **Screen sharing.** Start a 5 FPS share with audio. Check that another participant hears one chime and sees LIVE beside the name. Picture and shared audio should start only after LIVE → Watch and stop together when viewing ends.
- [ ] **RustDesk capture preview.** In an unencrypted voice channel or a direct call, select a display on macOS 12.3+, Windows or local Linux X11. Cancel the confirmation once, then start a new share and check Watch from a browser. System audio is opt-in on macOS 13+. Closing the main window or pressing Ctrl/Cmd+Alt+Shift+Q should stop native capture. Reopen the picker and verify that the standard source is selected.
- [ ] **Desktop settings.** Check Settings → Startup on an installed build. In Notifications, send a test alert and verify background DMs with the window hidden.
- [ ] **Password recovery.** On a test account, save a code from Settings → Password. Log out and use Forgot password. Confirm the old password and used code no longer work.
- [ ] **Group DMs and calls.** Create a group, add and remove members, start a group call.
- [ ] **Bots and webhooks.** Post with a Discord-style webhook and with a GitHub webhook; use a bot token over REST and the gateway.
- [ ] **Uploads.** 10 files at once, spoilers, large videos (seeking), and checking that EXIF/GPS metadata is stripped.
- [ ] **Desktop.** Game detection, rich presence, *Ask to Remote Desktop* between Close Friends.

---

## Reporting bugs

Open an issue with the title prefixed `[dev]` and include:

1. **The commit you're running:** `git -C /opt/tiscord rev-parse --short HEAD`
2. **Client:** browser + version, or desktop OS.
3. **Steps to reproduce**, what you expected, and what happened instead.
4. **Logs:** `tiscord logs tiscord` (and `livekit` for voice issues), plus the browser console (F12).

> [!CAUTION]
> Logs and `.env` can contain secrets and usernames. Remove `TISCORD_JWT_SECRET`, `LIVEKIT_API_SECRET`,
> passwords and tokens before posting. Report security vulnerabilities **privately**, as described in [SECURITY.md](SECURITY.md).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Build killed / `exit code 137` | Out of memory. Make sure swap exists (`swapon --show`) or use a 2 GB+ VPS, then re-run the installer. |
| `HTTPS isn't ready` / certificate errors | DNS must point to the server and ports 80/443 must be open (check the cloud firewall too). See `tiscord logs caddy`. |
| Page loads but **voice doesn't connect** | Allow UDP 50000–50100 and TCP 7881. Check that `lk.` resolves to the server. See `tiscord logs livekit`. |
| Mic or screen share unavailable | Use HTTPS or localhost. Screen sharing requires WebCodecs, a working LiveKit control URL, WebSocket upgrades at `/ws/screen` and a running `hbbr` service on Primary. |
| `unconfigured key origin` on key sign-in | `TISCORD_PUBLIC_URL` in `deploy/.env` must exactly match the URL you open (scheme + host + port). Then run `tiscord restart`. |
| Image pulls fail / `toomanyrequests` | Re-run with `DOCKER_MIRROR=…` (see [Restricted networks](#restricted-networks-iran-etc)). |
| Want a clean slate | `tiscord uninstall`, then run the installer again. |

---

Licensed under [AGPL-3.0-or-later](LICENSE).

# Regional nodes and outage recovery

**Continuation checkpoint · 2026-12-16** · Baseline `6cea408` · Server 0.3.7 · Client 0.3.8

## خلاصه برای ادامهٔ کار

**کار در حال انجام** · [اشتراک صفحه با RustDesk](RUSTDESK_SCREEN_SHARE.md) تصویر را در کانال صوتی و تماس مستقیم از رلهٔ خصوصی Primary می‌فرستد. صدا و دوربین روی LiveKit می‌مانند. کار باقی‌ماندهٔ نودها در [چک‌لیست پیاده‌سازی](#implementation-checklist) آمده است.

در حالت عادی همه‌چیز از آلمان سرویس می‌گیرد، حتی وقتی پینگ ایران بهتر است. هدف کاهش هزینهٔ ترافیک ایران است. در آینده کاربران یک اتاق می‌توانند با اجازهٔ مدیر، صدای زنده را از ایران عبور دهند. فایل، ویس ضبط‌شده و دانلودها همچنان روی آلمان می‌مانند. هنگام قطع اینترنت بین‌الملل، کاربران مجاز باید بتوانند داخل ایران چت کنند، فایل بفرستند و وارد ویس شوند. پس از اتصال، تغییرات هر دو طرف باید بدون تکرار یا حذف ناخواسته ادغام شوند.

نصب مستقل و اتصال آزمایشی Edge روی دو میزبان لینوکسی بررسی شد. تماس دوطرفه با UDP و TCP، وب‌هوک، آپلود، اجرای دوبارهٔ نصب‌کننده و بازگشت به مسیر محلی موفق بود. هر دو بار نسخهٔ ایمیج‌ها یکسان بود. رجیستری روی Primary مقصد هر اتاق صوتی را در SQLite نگه می‌دارد. سیاست اتاق روی دو میزبان تست شد. مدیر برای هر کانال، مقصدهای مجاز اپراتور را فعال می‌کند. اولین نفر منطقه را انتخاب می‌کند. مسیر پیش‌فرض محلی است و Edge فقط میکروفون می‌پذیرد. آمار هر میزبان با `tiscord traffic` در دسترس است. ثبت یک‌بارمصرف همتای صوتی، تعویض کلید و لغو آن روی هر دو سرور آزمایش شد. همگام‌سازی یک‌طرفهٔ یک کانال با مجوز جدا، قطع شبکه، راه‌اندازی مجدد و ادامهٔ دانلود روی هر دو میزبان آزمایش شد. انتقال کامل، جلوگیری از دو نویسنده و برگشت به میزبان اول در دو نمونهٔ جدا تأیید شد. نسخهٔ محدود Hybrid برای یک کانال متنی و یک اتاق صوتی اختیاری با دو قطعی و بازگشت آزمایش شد. سوییچ خودکار کلاینت اصلی و بازگشت آن در Chrome روی دو میزبان آزمایش شد. در نسخهٔ مک هم سوییچ خودکار، باز شدن برنامه وسط قطعی، صدای دوطرفه با سیگنال آزمایشی و برگشت به نود اصلی تأیید شد. تماس قبلی خودکار منتقل نمی‌شود و چت رمزنگاری‌شدهٔ آفلاین پشتیبانی نمی‌شود. بعد از هر مرحله همین فایل را با نتیجهٔ تست‌ها و قدم بعدی به‌روز کن. هیچ کلید، توکن یا رمز واقعی در این فایل ننویس.

## What works today

| Installer choice | Deployed services | Data and limits |
|---|---|---|
| 1 · `standalone` | API, web, LiveKit, optional Caddy | Independent community. Default for unattended installs and older deployments. |
| 2 · `primary` | Same services as standalone | Optional media peer enrollment with the registry overlay. A separate grant enables one text channel per enrolled backend. |
| 3 · `replica` | Stopped API and local web bundle | Full SQLite and upload standby with [controlled handoff](#full-replica). |
| 4 · `edge` | LiveKit, optional bundled Caddy | Independent media host. No API, web or account database. Optional local channel mirror via CLI. |
| 5 · `hybrid` | Regional UI, gateway, LiveKit, optional Caddy | [Delegated outage room](#hybrid-outage-room) with local writes and reconciliation. |

**Are the databases shared?** Each full server has a local SQLite database in WAL mode at `/data/tiscord.db` and local files in `/data/uploads` in the Compose data volume. The server persists `node_id` in `app_settings`. Presence, sockets and live call state are transient. Client key sign-in across servers does not replicate accounts or permissions. A saved fallback URL must represent the same server identity. Never point it at an unrelated regional server. Never copy a live SQLite file between writers.

## Installation

Use the installer from the same branch as the deployment files. The commands below assume these changes are present on `main`. For another published branch, change both the download path and `TISCORD_BRANCH`. To review a local checkout without downloading or installing anything, use `bash install.sh --plan` or `TISCORD_ROLE=hybrid bash install.sh --plan`. A real install fetches its own checkout.

### Germany · full server

Point `chat.example.com` and `lk.de.example.com` directly to the German host. Substitute your domains in all commands. Use the [Linux prerequisites and ports](../README.md#install-the-stable-release).

```sh
curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/main/install.sh \
  | sudo TISCORD_BRANCH=main TISCORD_ROLE=primary TISCORD_MODE=tls \
    TISCORD_DOMAIN=chat.example.com LIVEKIT_DOMAIN=lk.de.example.com \
    TISCORD_NODE_NAME=Germany TISCORD_NODE_REGION=Frankfurt TISCORD_NODE_COUNTRY=DE bash
```

Save the owner login privately. Check `sudo tiscord node`, `sudo tiscord status` and `curl -fsS https://chat.example.com/api/node/info`. Confirm a two-user call and an upload work. Leave the local LiveKit endpoints in place for the low-cost policy.

For an installer-managed standalone server, take a backup, save `deploy/.env` separately and run `sudo TISCORD_ROLE=primary tiscord update all` to mark it as primary. This preserves the existing database, keys, URLs and labels. Edit labels in `deploy/.env` if necessary and run `sudo tiscord restart`. Other role conversions are blocked. A role label alone provides no redundancy. Keep tested, independent backups.

### Iran · optional dedicated media host

Use a **separate Linux host**. Point the DNS-only name `lk.ir.example.com` to that host. Allow incoming TCP 80, 443 and 7881 and UDP 50000–50100. Restrict direct public access to port 7880. The host needs outbound HTTPS to the primary for signed webhooks. An existing TLS proxy must forward WebSocket and HTTP traffic for that hostname to `127.0.0.1:7880`.

```sh
curl -fsSL https://raw.githubusercontent.com/MatinDehghanian/Tiscord/main/install.sh \
  | sudo TISCORD_BRANCH=main TISCORD_ROLE=edge \
    TISCORD_PRIMARY_URL=https://chat.example.com LIVEKIT_DOMAIN=lk.ir.example.com bash
```

Use two distinct DNS names. The primary origin takes HTTPS with an optional port and no credentials, path or query. The installer generates dedicated credentials in `/opt/tiscord/deploy/.env`, writes the webhook destination `https://chat.example.com/api/livekit/webhook` and uses `docker-compose.edge.yml`. It makes no changes to Germany.

1. Run `sudo tiscord node` and `sudo tiscord status`. Expect `livekit` and, for bundled TLS, `caddy`. No server, web image, owner or database should appear.
2. Verify `curl -fsS https://lk.ir.example.com/` from a client network. Inspect `sudo tiscord logs livekit` and `sudo tiscord logs caddy` if needed. The installer's localhost probe alone cannot verify public TLS or media transport.
3. Use `sudo tiscord update all` for maintenance. This recreates edge services and can interrupt calls. Component updates and `tiscord backup` are unavailable. Keep a protected copy of the edge `.env`. After changing endpoints there, rerun the full update to regenerate the webhook.

### Manual pairing for a dedicated test server

**Skip pairing on the German production server for the intended cost policy.** This legacy procedure replaces the default backend for all unassigned rooms, DM calls, group calls, camera and screen audio. Screen video still traverses Primary. For per-channel testing use the [backend registry](#backend-registry). Uploads and recorded voice messages still use the API. An edge without any configured routes receives no calls from that server.

1. Use a separate test Tiscord instance with its own HTTPS origin as the edge's `TISCORD_PRIMARY_URL`. Save its original LiveKit settings. Drain calls first.
2. Transfer only `LIVEKIT_URL`, `LIVEKIT_HTTP_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` from the edge's protected `.env` to the test API process environment through a private channel. The URLs should be `wss://lk.ir.example.com` for clients and `https://lk.ir.example.com` for RoomService. Do not copy entire environment files or send credentials to clients.
3. For manual Compose, replace those four values in the test server's `deploy/.env` and run `docker compose up -d --no-deps --force-recreate tiscord` from `deploy/`. Leave the local LiveKit config unchanged. Avoid a full installer rerun while testing because it regenerates the local LiveKit config from the same credentials.
4. Join from two networks, verify audio both ways, check the selected media endpoint and confirm participant leave and room cleanup reach the test API. Check signed webhook handling and RoomService connectivity. Test a file upload separately. A healthy HTTPS endpoint cannot prove that WebRTC works.
5. To roll back, restore the four original settings and recreate only `tiscord` again. Rejoin a room and verify the original endpoint. Keep the primary on German LiveKit until regional routing is available.

### Shared test hosts

On a fresh TLS install, use a matching port suffix on both names, for example `TISCORD_DOMAIN=chat.example.com:8443 LIVEKIT_DOMAIN=lk.de.example.com:8443`. On the edge use `TISCORD_PRIMARY_URL=https://chat.example.com:8443 LIVEKIT_DOMAIN=lk.ir.example.com:8443`. The two machines may choose different HTTPS ports. Keep TCP 80 reachable for certificate issuance. Enter the explicit HTTPS URL including the port in the client. The interactive installer offers an alternate port when 443 is occupied. Existing services keep running. With an external proxy on a fresh install, forward to the loopback listeners on the same host.

Set `LIVEKIT_UDP_START=30000` on each fresh host to use UDP 30000–30100. The default remains 50000–50100. The installer stores the start port in the protected environment file and reuses it on updates. Allow the chosen range, TCP 7881 and the chosen HTTPS port through the provider firewall. Keep the LiveKit control listener private. Use `sudo tiscord info` in a private terminal for the initial owner login after an unattended install. Do not paste its output into logs.

### Verification from the two hosts

Run [check_edge.py](../scripts/check_edge.py) with Python 3 on the test hosts. It checks the installed configuration, running service image IDs, HTTPS, a filtered [LiveKit ListRooms request](https://docs.livekit.io/reference/other/roomservice-api/) and the webhook receiver using a synthetic event. It does not change the routing. Run the first command on the primary before pairing, the second on both machines after pairing, and the last on the primary after restoring the four original settings. For a nonstandard port include the suffix in each hostname.

```sh
sudo python3 scripts/check_edge.py --primary chat.example.com --media lk.de.example.com --phase baseline
sudo python3 scripts/check_edge.py --primary chat.example.com --media lk.ir.example.com --phase paired
sudo python3 scripts/check_edge.py --primary chat.example.com --media lk.de.example.com --phase rollback
```

For media, run [check_media.py](../scripts/check_media.py) concurrently on two separate client networks. Use a disposable seeded Squad with auto-join enabled and an empty first voice channel. Each client publishes a synthetic tone to that room. Use distinct test users, with each test password supplied on stdin from a private file. Add `--register` once for a fresh test user. Keep SDK diagnostic logs private. The clients connect without a Tiscord WebSocket so voice state in the API depends on actual LiveKit events.

```sh
# In an isolated test client with Python 3.12
python3 -m pip install livekit==1.3.0
python3 scripts/check_media.py --primary chat.example.com --media lk.ir.example.com \
  --user ProbeA --transport udp < /path/to/private-test-password
```

Repeat with `--transport tcp` on both clients after denying outbound UDP to the media range **only inside the disposable clients**. The argument checks the selected transport. It does not modify networking. Repeat UDP after the edge update and again with the original media hostname after rollback. Confirm the test room disappears from RoomService. Exercise an upload and compare the downloaded bytes on the primary.

### Lab results

Two Ubuntu 24.04.5 x86_64 hosts in Amsterdam and London ran Docker 29.10.1 and Compose 5.8.1. Their existing TCP 443 listeners stayed in place. The lab used DNS-only sslip.io names, TCP 80/8443/7881 and UDP 30000–30100. Tiscord 0.3.7, LiveKit 1.14.0 and Caddy 2.11.9 ran from the published images with the working-tree installer. The table records the immutable local image IDs, not registry manifest digests.

| Service | Running image ID |
|---|---|
| Tiscord API | `sha256:7e50e9643092baad72280882afb1e0d26b09531bd7f5145ee5e53d756fb8c7bf` |
| LiveKit | `sha256:b0d5e14b41154c43a4b0128f58f82be2aa2ed1eaddbc4bb9aec2913b4fc23df2` |
| Caddy | `sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0` |

- Public HTTPS and WSS, authenticated RoomService and signed webhook delivery passed. A changed body returned 401. Only LiveKit and Caddy ran in the edge Compose project.
- Both clients received at least 50 non-silent frames each on the local backend, on the edge over UDP, and on the edge over TCP 7881 when media UDP was unavailable. The API observed both joins and departures. RoomService returned zero matching rooms after cleanup. A separate upload to the primary downloaded byte-for-byte unchanged.
- The full installer pulled and recreated the edge with unchanged image IDs. It retained credentials and routing. A second UDP call succeeded. This validates the update procedure on the same versions. Repeat on the next release before claiming cross-version compatibility.
- Restoring the original primary configuration and recreating only the API restored local voice. A subsequent full primary update and a fresh two-client UDP call passed. The edge remains independent. No regional policy or replication was enabled.

## Backend registry

The API automatically maps the existing `LIVEKIT_*` settings to `default`. Keep those settings local on the primary. The global pairing procedure above is for older deployments. Drain active rooms before upgrading to migration 0021, back up SQLite and keep a matching API build for rollback. New rooms get a unique physical name on each activation.

To add a backend on an installer-managed primary:

1. Keep the Edge webhook pointed at the primary. Create a root-only directory `/etc/tiscord/media` (0700). Put just the Edge's two literal lines `LIVEKIT_API_KEY=...` and `LIVEKIT_API_SECRET=...` in `edge1.env` (0600). Use distinct keys and secrets for every backend.
2. Write `registry.json` in the same directory. Replace the sample channel ID and origins. Only the public WSS URL, backend ID and region are returned as route metadata to authorized clients. The control origin must be reachable over trusted HTTPS from the API.
3. For the installer with a generated override, set `COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml:docker-compose.media.yml` in `deploy/.env`. Preserve any custom overlays. Run `docker compose config --quiet` and recreate only the API with `docker compose up -d --no-deps --force-recreate tiscord` using an image built from this revision. Outside Compose, set `TISCORD_MEDIA_REGISTRY` to the JSON path. Restart the API to reload changes.

```json
[
  {
    "id": "edge1", "region": "Test region", "status": "active",
    "capabilities": ["guild_voice"], "max_rooms": 2,
    "public_url": "wss://media.example.org",
    "control_url": "https://control.example.org",
    "credential_ref": "edge1", "channels": ["replace-with-voice-channel-id"]
  }
]
```

- Clients send `{"media_registry":1}` to the existing voice token endpoint. Without an explicit choice, new rooms use the primary. See [room policy](#room-policy) to enable regional choices. Legacy first joins and unmapped channels use `default`. A legacy client joining a pinned Edge room receives 409 to avoid splitting the call. DM, group, whisper and remote sessions stay on the default.
- Reservations count against capacity. Draining accepts existing rooms only. Disabled blocks new tokens. Remove a route before draining if new rooms should start locally. Keep endpoint IDs, origins and credentials stable until rooms finish. Missing assigned endpoints fail closed.
- The API verifies each webhook signature, body digest, backend and physical room. A matching finish releases its assignment. Every five minutes, reservations older than the one-hour token lifetime plus one minute are eligible for removal only after RoomService confirms absence.
- For a registered Edge run `scripts/check_edge.py` with `--phase paired --registry-edge` on the Edge. Use `scripts/check_media.py` on both clients with `--registry --channel-index 0 --select-backend edge1 --expect-backend edge1 --check-audio-only`, then another voice channel with `--channel-index 1 --expect-backend default` and the matching media hostname. Indices follow the API’s voice channel order.

### Registry lab verification · 2026-12-14

The same two hosts ran a working-tree API (unoptimized Rust lab image) and web build on the primary. The earlier image table records the installer baseline. The primary's default LiveKit remained local. Only Lobby was mapped to the Edge. No published image was updated.

- All 43 Rust and 39 client tests passed, including 12 concurrent first joins, room capacity, draining, disabled routes, old clients and stale callbacks.
- Parallel token requests for Lobby and Gaming Squad returned consistent, distinct routes. Both physical names survived an API restart. Correctly signed finish events sent by the other backend returned 403 in both directions. A changed webhook body returned 401.
- Each of two clients decoded at least 50 non-silent frames on both routes over UDP and on the Edge over TCP 7881 with media UDP blocked only inside each test client's network namespace. The primary's moderator disconnect removed the probe from the Edge participant list and disconnected the SDK.
- After departure the API cleared presence, SQLite released both reservations and both RoomService endpoints reported no matching rooms. Reopening Lobby created a new physical name.

## Room policy

Migration 0022 starts with an empty allowlist for every channel. Existing registry `channels` entries now define eligibility. A channel can appear on multiple hosts. Existing room assignments persist until finish. Drain old rooms and let pre-upgrade tokens expire before relying on microphone-only grants.

1. Add eligible voice channel IDs to each backend in the registry and restart the API. The installation owner selects destinations in **[Administration](SUPERADMIN_PANEL.md) → Nodes & voice → Voice routing** at `/admin/`. The panel sends `voice_backends` to `PUT /api/admin/channels/{id}/regions`. An empty array restores local-only routing for future calls. Changes are audited. The ordinary channel update endpoint rejects regional settings.
2. Clients detecting `room-policy-v1` read `GET /api/channels/{id}/voice-policy` before joining. The first token locks the room. To select a region send `{"media_registry":1,"backend_id":"edge1"}` to the voice-token endpoint. A conflicting explicit choice gets 409. The client must refresh before joining. Changes to the allowlist apply to the next call.
3. Primary stays available by default. All extra backends use LiveKit microphone-only source grants with data publishing disabled. Listeners without speaking permission receive no source grant. The UI shows the region, warns about traffic costs and disables camera and screen sharing. There is no automatic failover during a call.

### Local traffic counters

For a loopback-bound LiveKit host, set `LIVEKIT_METRICS_PORT=16789` or another unused TCP port in the installer environment on first install or in `deploy/.env` before a full reconfiguration. Keep metrics private. Verify the listener is on 127.0.0.1. Run `sudo tiscord traffic` on each host. It sums LiveKit Prometheus `livekit_packet_bytes` by direction across all rooms since the last LiveKit restart. These estimates exclude HTTP uploads and other services. Use provider billing data for costs.

### Room policy lab verification

On 2026-12-15 the two existing lab hosts tested the working-tree API and web build. Lobby allowed the London Edge. Gaming Squad remained local. Both hosts ran real SDK clients with synthetic microphone input.

- Non-admin edits, unlisted IDs, unauthorized channels and conflicting selections failed. Removing an allowance preserved the active room. With no explicit selection Lobby started locally.
- Both clients received 50 non-silent frames each on the Edge and Primary. LiveKit denied camera and screen publications on the Edge. Both reservations and physical rooms cleared after exit.
- Text, WAV and Ogg/Opus voice attachments downloaded byte-for-byte from the primary. Both local traffic counters increased on their respective calls. All 43 Rust tests, 41 client tests and installer regression tests passed.

## Peer enrollment

Enrollment starts with media access only. Each installation keeps its physical node ID. The primary also persists a logical community ID in migration 0023. Discovery exposes both IDs. Trust comes from an out-of-band public key exchange and proof of possession. An Edge runs the CLI on demand and keeps no user database.

### Pair a registered Edge

Use the matching installer, API and CLI from this revision. First configure the [backend registry](#backend-registry) with a dedicated LiveKit key and WSS endpoint. The media Compose overlay sets `TISCORD_PEER_KEY_FILE=/data/peer-authority.key`. On first boot the API creates that owner-only Ed25519 seed and pins its public key in SQLite. Protect it separately from a database export. Backups of the entire data volume **include the private key**. A missing or mismatched key at the configured path prevents startup. Without this setting the enrollment endpoint is disabled.

The Edge needs Python 3 and the distribution's `python3-cryptography` package. Verify the SSH hosts and use synchronized clocks. In the example, `primary` and `edge` are trusted SSH aliases with noninteractive sudo. Replace `edge1` with the registered backend ID. Run from an operator shell with shell tracing disabled.

```bash
set -eo pipefail
ssh edge 'sudo -n tiscord peer init'
ssh primary 'sudo -n tiscord peer list'
```

Check the Edge node UUID and public key over your trusted channel. Assign those two public values to `NODE` and `KEY`. Verify the authority fingerprint or public key with the primary operator. Keep the invitation off the command line and out of logs.

```bash
ssh primary "sudo -n tiscord peer invite edge1 $NODE $KEY" |
  ssh edge 'sudo -n tiscord peer enroll'
ssh edge 'sudo -n tiscord peer check'
ssh primary 'sudo -n tiscord peer list'
```

The invitation expires in ten minutes. It binds a random 256-bit secret to one node, public key, backend and endpoint. Only its hash is stored. Issuing another invitation for that backend cancels the previous one. Successful redemption and credential registration share a SQLite transaction. Existing manual registry routes continue working until enrolled.

### Protocol and lifecycle

- The Edge signs the exact base64url payload of `POST /api/peers/exchange` using Ed25519. The primary checks the community, physical IDs, credential, endpoint, timestamp and scope. Both peers must support version 1. The enrollment capability is `guild_voice`. The Edge validates a signed 60-second response bound to the request digest and negotiated capability. The primary rejects duplicate signed payloads across restarts. Enrollment alone grants no chat, file, account or synchronization privileges.
- Run `sudo tiscord peer rotate` on the Edge. The current and proposed keys both sign the transition under distinct domain tags. The Edge stages the new key before sending. If the reply is lost, run `sudo tiscord peer check` to reconcile. The Edge identity lives under `/etc/tiscord/peer`, outside the checkout. Preserve it across updates and retire it separately on decommission.
- Run `sudo tiscord peer revoke edge1` on the primary. This cancels pending invitations, blocks the peer protocol, hides availability and denies new media tokens and webhook effects. Drain calls first when possible. Existing LiveKit sessions and already signed access tokens have their own lifetime. If a host is compromised, isolate it and replace its LiveKit credentials separately. Peer rotation covers the Edge signing key. Changing the primary authority requires a separate coordinated trust reset.
- To re-enroll the same revoked Edge, use `sudo tiscord peer prepare` to stage a fresh public key, update `NODE` and `KEY` and repeat the invitation pipe. Retired keys cannot be reused. Keep the original authority, community, backend and endpoint pins.

### Peer enrollment lab verification

On 2026-12-16 the existing primary and London Edge negotiated v1 over HTTPS. Both peers rejected invalid credentials in the lifecycle tests. The primary rejected replay, an altered signature, unknown versions, excessive scope, a different community and expired requests. The Edge rotated its signing key and the prior key stopped working. Following revocation and API recreation, the Edge received 401 and the primary refused a new regional reservation. A fresh key restored the same Edge identity and replaying its invitation failed. Both clients then decoded 50 non-silent frames each over UDP and both hosts cleared the test room. Run `python3 -B scripts/test_peer.py` for client receipt and interrupted rotation tests and `cargo test --locked --workspace` for the server suite.

## Durable channel sync

Use the API with migration 0024 and the matching CLI on both hosts. The primary remains the only writer. An enrolled Edge can pull one text channel into a local SQLite mirror. No sync runs by default. The mirror has no client API, offline writes or automatic promotion.

**Grant only to a trusted host.** The signed `channel_sync_v1` grant gives the host access to existing and future messages and linked attachment bytes for the channel. The primary can retain earlier message versions in the last 2,048 events until eviction or revocation. Ciphertext stays opaque. The projection excludes account credentials, private identity keys and recovery secrets.

On the primary, replace `edge1` and set `CHANNEL` to the text channel UUID. Copy the returned stream UUID to the Edge as `STREAM`.

```sh
sudo tiscord peer sync-grant edge1 "$CHANNEL"
sudo tiscord peer list
```

On the Edge, run once for messages and attachment manifests. Use the second command to include file contents and poll in the foreground every 15 seconds.

```sh
sudo tiscord peer sync "$STREAM"
sudo tiscord peer sync "$STREAM" --blobs --watch
```

- Rerun after interruption. Each cycle processes up to `--budget` pages or chunks (default 256, range 1–4096). Allow at least two for file progress. Transient failures retry up to four total attempts with backoff. The file flag controls bandwidth only.
- Monitor `phase`, `cursor` and `head` for message progress. Check `pending` separately for incomplete files. The root-only mirror lives at `/var/lib/tiscord/sync/<stream>.sqlite3`. Monitor free space for staged snapshots and downloaded files.
- SQLite triggers record changes in the message transaction. The Edge stages 16-message pages, catches up from the initial watermark and switches snapshots atomically. It commits inbox entries, tombstones and cursor together. A gap beyond the retained window requires a new snapshot. Downloads checkpoint 128 KiB chunks and verify SHA-256 before marking files complete.
- To propagate channel deletion, let the receiver reach `closed` before removing the grant. Run `sudo tiscord peer sync-revoke edge1` on the primary to stop future pulls and remove its outbox. Peer revocation also removes the grant. Revocation cannot erase previously copied data. Retire local files and backups separately.

### Durable sync lab verification · 2026-12-16

The primary and London Edge ran revisions `f82ffaa` and `f5a6d19` together with a temporary test guild. The receiver copied three messages and stopped at byte 131,072 of 459,000. Isolating its network namespace exhausted retries without losing progress. After an edit, deletion, insertion and primary API restart, a fresh receiver caught up and resumed at byte 131,072. SHA-256 matched and replaying the changes twice produced no duplicates.

An unknown stream returned 403 and an attachment from another channel returned 404. A second 350,000-byte file stayed pending until requested. Both downloads totaled 809,000 bytes. Removing the second attachment cleared its chunks. Deleting the guild closed the stream at cursor 8 with zero messages and files. Revoking the grant returned subsequent pulls to 403 while the media peer check succeeded. SQLite sufficed for this recovery test. Throughput and maximum sustainable backlog remain unmeasured.

Run `python3 -B scripts/test_channel_sync.py` for receiver tests and `cargo test --locked --workspace` for server tests.

## Full replica

This mode keeps a cold standby of the entire SQLite database and uploads, including private account records, direct messages and encrypted content. Use a second trusted Linux host with encrypted storage, the same server image ID, local Docker volumes, Python 3.10+ and working backups. An Edge enrollment grants no access. The operator runs the controller over two verified SSH connections. Only the operator machine needs access to both hosts.

### Prepare and follow

1. Use a matching release on both hosts. On a fresh host use `sudo TISCORD_ROLE=replica bash install.sh` with the same branch and a pinned API image. This creates a stopped API container and a fenced volume, publishes the web bundle locally and leaves the firewall closed. Never reuse an Edge volume. Existing primary installs must run the new binary before pairing.
2. Provision production origins, JWT signing configuration and any media registry and peer authority separately. The transfer excludes environment files and the peer signing file. For a registered primary, install the matching overlay and provision the same protected `/data/peer-authority.key` on the target. Preserve the same public origin for key login. Apply changes to the stopped container with `docker compose up --no-start --no-deps tiscord` in the deployment directory. Prepare LiveKit separately with `docker compose up -d --no-deps livekit`. Route the public proxy only after promotion.
3. On the operator machine verify SSH host keys and noninteractive sudo, then run the following from the matching checkout. Replace the aliases with your own. The defaults assume `/opt/tiscord` and `deploy-tiscord-1`. See `sync --help` for overrides.

```sh
python3 scripts/replica.py sync primary standby
python3 scripts/replica.py sync primary standby --watch 60
```

Each cycle backs up live SQLite with its WAL, checks database integrity and foreign keys, inventories uploads and verifies SHA-256, attachment sizes and content-addressed paths. A changing inventory fails the cycle. The next cycle retries. The entire database crosses the operator connection each cycle. Verified unchanged media use local hard links. Budget for hashing all files, bandwidth on both legs and two generations of storage. Large or constantly changing upload trees may need a quiet window.

Inspect `sudo tiscord replica` on each host. Compare epoch and snapshot watermark, then check database capture age and media verification age separately. An interrupted or corrupt transfer leaves the prior standby generation available. The watermark counts snapshots, not individual writes. An unplanned loss can cost all changes since the last complete generation. The polling interval alone provides no upper bound.

### Handoff and return

Stop the watch loop, drain traffic and ensure the standby has a successful sync. Run the first command and wait for the local identity probe before switching the proxy. Users reconnect. Active sockets and live calls do not migrate.

```sh
python3 scripts/replica.py handoff primary standby
# To return later, resync in reverse before handing back.
python3 scripts/replica.py sync standby primary
python3 scripts/replica.py handoff standby primary
```

The source persists a fence bound to the destination, stops its API and obtains the exclusive writer lock before taking the final snapshot. The destination verifies the data, replaces the database and uploads under lock, persists the next epoch and starts its API. The logical community and API node IDs persist. The two host IDs remain distinct. API and peer CLI startup both check the fence. Installation labels remain unchanged after handoff.

If a handoff breaks, inspect both states. Retry in the same direction only while the original is fenced and the destination is still standby. If the destination is active, repair or restart that writer. Never delete the fence, restore stale control files, downgrade to an unguarded binary or start a cloned active volume. A failed ping cannot authorize promotion. An unreachable primary requires operator recovery and independent fencing. There is no automatic failover or forced promotion. Keep independent backups because deletions replicate too.

### Full replica lab verification

On 2026-12-16 two isolated Compose projects ran the same Linux API build on the existing Amsterdam and London hosts. Both listeners were loopback-only. Public routing and the installed Edge role stayed unchanged. The installer routing tests ran with mocks. The transfer, database restore, Docker stops, startup checks and API requests ran against real containers.

- A 2,711,552-byte database and 600,000-byte attachment took 7.79 seconds to copy. The next cycle sent the database alone. A direct attempt to start the standby failed before opening SQLite.
- After the second sync, the client deleted one message and added another. The handoff to epoch 2 took 27.86 seconds including SSH startup, Docker stop, final copy and API identity check. The former primary rejected a direct restart. The client signed in again, verified the attachment byte for byte and wrote a third message.
- Reverse sync and handoff to epoch 3 took 7.78 and 28.48 seconds respectively. The former writer again rejected startup. Both IDs, account ID, all three expected messages and the attachment matched. The deleted message stayed absent. Observed loss was zero committed test writes across both planned switches. This does not measure DNS cutover, in-flight operations, a lost primary or production load.
- Run `python3 -B scripts/test_replica.py` for generation, corruption, missing attachment, deletion, WAL and replay checks. Run `cargo test --locked --workspace` for the writer guard and `bash scripts/test-deploy.sh` for the installer.

## Hybrid outage room

A dedicated hybrid host adds a local web room to the media role. It can accept signed operations while the primary remains writable elsewhere. The main client opens the delegated room automatically for the selected, approved account. The separate page at `https://REGIONAL_DOMAIN/hybrid/` remains available for manual use with its own grant. A client-only connection failure does not enable regional writes.

| Setting | Default |
|---|---|
| Delegation | One plaintext guild text channel, up to 32 approved browser keys per backend, one optional voice channel |
| Cached history | Latest 1,000 plaintext messages, filenames only for historical files |
| Authorization | 24 hours from the last signed refresh, 15-minute local sessions, one-use 60-second login challenges |
| Storage | 2 GiB queue including quarantined operations, up to 50,000 pending entries, 64 MiB free-space reserve, one 8 MiB file per message |
| Detection | Five consecutive transport failures, polling every 10 seconds, backing off to 60 seconds during a prolonged outage |
| Return | Signed refresh, queue drain and at least 120 seconds of stability, evaluated on the next poll |

### Install and authorize

Use matching builds containing migration 0025. The hybrid host needs trusted local DNS and TLS that remain reachable during isolation. Use a fresh Linux host with Docker and protected storage. Keep the existing Edge in service if it already handles live calls. For this branch run the matching checkout's installer with the correct branch name. Replace both domains.

```sh
sudo TISCORD_BRANCH=feat/new-node-types TISCORD_ROLE=hybrid \
  TISCORD_PRIMARY_URL=https://chat.example.com LIVEKIT_DOMAIN=region.example.com bash install.sh
```

The installer builds the regional UI and service, starts local LiveKit and serves both via Caddy. For an external proxy forward `/hybrid/*` to `127.0.0.1:8791` with the original Host and all other paths to LiveKit. Keep the listener private. Provision the [registry](#backend-registry) and [enroll the host](#peer-enrollment) as a media peer. Keep `/etc/tiscord/peer` private. No primary database, user password, JWT signing key or encrypted chat keys are needed locally.

1. While online, select the primary in **Manage Network Nodes → Automatic regional access → Copy device key**. For the standalone page, open the regional URL instead. Each origin and installation needs separate approval. The browser generates a non-exportable Ed25519 signing key in IndexedDB. Verify the displayed public key with the account owner over a trusted channel. Clearing site storage requires reapproval.
2. On the primary, set the backend ID, text channel UUID, user UUID and browser public key. Set `VOICE=-` for text only. Otherwise choose a voice UUID in the same guild and enable the backend in both the registry and [room policy](#room-policy). Password-protected and capacity-limited rooms are unavailable locally. Use the same channel settings for every device on that backend.
3. Run the first command for each browser. Record the returned device ID for revocation. Peer enrollment and read-only sync grants alone never authorize writes.

```sh
sudo tiscord peer hybrid-grant "$BACKEND" "$TEXT" "$VOICE" "$USER_ID" "$PUBLIC_KEY"
sudo tiscord peer list
```

In the main client click **Check approval** and wait for **Ready** with the correct region. Allow the gateway to sync before disconnecting. Use matching API, gateway and client builds. Browsers need HTTPS, IndexedDB and Ed25519 support. The service worker prepares the root page and public JS and CSS for offline reload on the primary origin. It excludes API responses, tokens and message history.

The client pins the regional endpoint and peer key from authenticated `GET /api/me/hybrid?key=…`. After two failed primary checks it verifies a fresh, nonce-bound signed status. Only an isolated peer with an unexpired matching grant may open the room. Regional login uses a device signature and a separate session. The primary token stays on the primary. During recovery the room becomes read-only. Once the gateway reports connected after reconciliation and the stability interval, the client reconnects to the primary.

On the primary, `sudo tiscord peer hybrid-revoke "$DEVICE_ID"` removes one grant and `sudo tiscord peer hybrid-disable "$BACKEND"` removes the entire delegation. Remote revocation cannot reach an isolated host until it reconnects. Access can therefore remain valid for up to 24 hours. An untrusted host must be isolated separately. A session-version change or leaving the guild removes the corresponding browser grants. Recheck permissions before extending any lease.

### Operation and limitations

- On the regional host use `sudo tiscord hybrid status` for state, last sync, lease expiry, queue, failed operations and payload counters. Counters estimate serialized application bytes and exclude transport overhead. `sudo tiscord hybrid review` lists quarantined IDs. Preserve the regional data volume for manual review. There is no automatic conflict overwrite.
- `sudo tiscord hybrid pause` locks access. `sudo tiscord hybrid isolate` simulates an outage using existing grants without renewing them. `sudo tiscord hybrid auto` resumes health checks. Allow one polling cycle for control changes. Root access is required.
- The local page supports new messages, edits and deletions of cached own messages, queued downloads and microphone-only audio in a separate regional room. Users see local delivery states. Existing calls do not migrate. The gateway stops issuing tokens and requests room deletion on recovery or lease loss. Camera, screen sharing, offline account creation, administration, direct messages and encrypted rooms are excluded.
- The primary signs topology and grants through the existing peer protocol. Unchanged history uses a cursor. When that changes the peers exchange an index of SHA-256 hashes, send missing records and atomically replace the bounded history. A signed operation carries the device grant, stream, stable ID and edit base revision. The primary rechecks access, applies normal message validation and commits the receipt with the message. Conflicts and revoked writes remain local. The gateway resumes 128 KiB chunks and clears local file bytes only after a signed receipt covering the digest. Files arrive as opaque downloads.
- Use encrypted storage. The queue budget is separate from SQLite journals, cached history and temporary storage. Leave additional free space. A local acknowledgement is not evidence of delivery to the primary. Keep independent backups. Device and permission changes made during isolation can invalidate queued operations.

### Hybrid lab verification

On 2026-12-16 Chrome ran the main web client against separate test services on both hosts. After approval, stopping the test primary proxy triggered automatic entry in about 58 seconds. A queued message survived offline reload. Chrome returned to the same node 134 seconds after proxy restart. The primary stored exactly one copy and no regional request carried the primary token. Run `node --test tests/hybrid.test.mjs` in `apps/ui` for the identity and challenge checks. On the same date, a macOS Tauri test build opened the regional room automatically after five failed peer probes. Starting the app during a second outage also worked with the saved device key. The test used separate services on both hosts, loopback forwards over SSH, test transport mapping and synthetic audio. It did not exercise public TLS, physical audio devices, Windows or Linux desktops.

Two LiveKit SDK clients verified decoded 600 Hz and 1,000 Hz tones in both directions on the primary and in isolation. In a separate run the macOS WebView sent 600 Hz to a second account on the Edge and measured the returning 1,000 Hz tone at the nearest FFT bin (996 Hz). Recovery disconnected regional audio and made chat read-only. The gateway reported connected after 129 seconds of stable sync. The desktop returned to the original guild. Fresh primary calls passed the duplex check three consecutive times. Joining voice requires a user action. Use **Leave current call** if needed, then **Join local audio**. Use **Enable sound** if playback is blocked.

For a dedicated test room with two distinct test accounts, pipe a JSON array containing their two fresh voice responses (each with `url` and `token`) into `python3 scripts/probe_hybrid_audio.py` with Python 3.11+, livekit and numpy. Keep tokens out of logs. For regional recovery add `--wait-for-drain 100`, restore the primary after both tones pass and verify that both participants disconnect. Check the gateway state before obtaining fresh primary tokens and running the check again.

On 2026-12-16 isolated services on the Amsterdam and London hosts used an HTTPS test origin through a loopback SSH tunnel. The original installations and public routes stayed in service. Stopping only the test proxy kept the primary writable. Five failed probes enabled regional writes with four cached messages. A real SDK client published local microphone audio and reported outbound RTP packets.

Two browser-equivalent keys submitted six operations twice. One concurrent edit and one edit against a deleted message conflicted. One revoked device was denied. Three operations committed, including a 600,000-byte attachment. Dropping the receipt after a commit produced no duplicate on retry. Another interruption and restart at byte 131,072 preserved the checkpoint. Both histories converged to the same four messages. The downloaded file matched byte for byte and the primary retained three receipts and zero staging chunks. The regional service returned to connected after 130 seconds. A subsequent refresh reused four hashes and transferred one new message. Switching the test guild to encrypted blocked local access and cleared history.

Run `cargo test --locked --workspace`, `python3 -B scripts/test_hybrid.py` with aiohttp and cryptography installed, and `bash scripts/test-deploy.sh` on Linux. Tests cover clock rollback, expiry, full storage, tampering, duplicate delivery, interrupted transfer, revocation and the stability threshold. Installer routing was mocked. A separate headless browser smoke test used a simulated endpoint. Public TLS cutover and production-scale load remain unverified.

## Intended routing policy

The following sections describe the broader target. The operating guide above lists the supported subset. The preferred arrangement is Germany as primary and Iran as hybrid. A full replica is a separate, higher-bandwidth option for operators who require a complete standby.

| Traffic | Normal operation | Iran isolated from Germany | Link restored |
|---|---|---|---|
| Web, authentication, API, WebSocket | Germany, even if Iran has lower RTT | Local UI and session for previously authorized devices | Revalidate access and reconnect after convergence |
| Chat and history | Write in Germany. Sync selected text and metadata in the background | Read cached history and accept durable local messages | Merge both histories and reconcile edits and deletions |
| Attachments, pictures, videos, voice notes | Upload and download directly in Germany. No bulk mirror by default | Save new files locally. Mark missing historical files unavailable | Resume transfer to Germany and verify receipts |
| Live calls | Germany by default. Allow an authorized room to select Iran for audio | New local rooms in Iran | Drain existing rooms. Default new rooms to Germany |
| Camera, screen share, remote sessions | Germany. Disable on an audio-only edge | Disable by default unless explicitly budgeted and permitted | Restore normal policy for new sessions |

Selecting a room region must apply to the entire room. A participant cannot independently change SFUs and still hear the other participants without a media bridge. Show the region, cost policy and any disabled features before joining. Enforce permitted track sources on the server. Keep an existing call on its chosen backend until it ends or users explicitly reconnect. Do not silently move high-bandwidth tracks to Iran.

## Failure and recovery model

**Lightweight edge.** First serve real-time media only. Future optional attachment caching or message forwarding needs an explicit capability, limits, authorization checks and eviction rules. A forwarding edge depends on its upstream and cannot provide offline chat.

**Full replica.** Bootstrap from a consistent database snapshot with an event watermark and verified media manifest. Follow all durable changes, including deletions. Track database and blob lag separately. Keep the standby read-only until the old writer has been fenced and a new writer epoch granted. A failed ping cannot authorize promotion. If fencing is impossible, require operator intervention. Rebuild or catch up the former primary before reversing roles. Preserve logical server identity, provision signing material separately and expect clients to reconnect. A replica can propagate accidental deletion, so retain independent backups.

**Hybrid.** Germany may remain writable for the rest of the world throughout an Iranian outage. Neither side can assume the other has stopped. Proposed states and transitions follow.

1. **Connected.** Pre-provision a locally reachable domain, DNS, trusted TLS, web assets, API and LiveKit before a blackout. Cache signed topology with expiry and distinct physical peer identities. Sync only the minimum allowed users, device public keys, revocations, memberships, roles, channel ACLs, encryption envelopes and a bounded message history. Default to zero historical attachment bytes. Make thumbnails, retention, bandwidth and disk quotas explicit.
2. **Suspected partition.** Check both client reachability and inter-site health with multiple failures, backoff and an operator override. Distinguish a client problem from a regional outage. Stay on Germany when healthy. Display degraded status and last successful sync. Keep independent server identity checks intact.
3. **Isolated.** Allow eligible devices to prove possession against the trusted local origin. Apply a bounded authorization lease. Deny expired or unknown grants and block new registrations, privilege changes, recovery, new device linking and key administration while disconnected. A remote revocation may be unknown until reconnect. Show this limitation to operators. If valid encryption state is missing, keep the affected room unavailable. Never downgrade encryption.
4. **Local writes.** Commit each accepted message and its outbox event in one transaction. Assign globally unique message and attachment IDs and reuse a stable operation ID on retries. Persist local files before acknowledging them. Show queued, delivered and failed states. Apply quotas and backpressure before disk exhaustion. Do not claim global delivery while isolated.
5. **Reconcile.** Authenticate both peers, check protocol compatibility, apply revocations and reconcile authorization first. Exchange missing event ranges in both directions. Deduplicate by stable event ID and advance each origin's cursor only after durable application. Preserve per-origin order and causal references. Use revisions for edits, retain deletion tombstones and quarantine conflicting or unauthorized changes for review. Avoid last-writer-wins based on wall clocks. Prevent duplicate notifications, bots and webhook side effects.
6. **Return.** Resume chunked uploads of locally created files, verify size and digest over stored bytes, persist acknowledgements and reconcile references before garbage collection. Keep the local copy until verification and retention conditions are met. After a stable health window and verified catch-up, direct new traffic to Germany. Drain calls, show pending work and resume safely if another outage starts midway.

## Implementation checklist

- [x] Separate server and client versioning and updates. Preserve `tiscord update both` on full hosts.
- [x] Add role selection, media-only Compose and TLS configuration, preview guards, operator docs and mock installer tests.
- [x] **Validate the edge on two disposable Linux hosts.** DNS, TLS, signed webhooks, RoomService, UDP, TCP fallback, same-version update and routing rollback passed. See [lab results](#lab-results).
- [x] **Introduce a backend registry.** Model endpoint ID, region, capabilities, public WSS, private control URL, credential reference, status and limits. Migrate existing single-backend settings to a default entry. Store room-to-backend assignments atomically. Bind token issuance, webhook verification, moderation and room cleanup to that assignment. Reject events from the wrong backend. Keep old clients on the default route.
- [x] **Expose room policy.** Add admin allowlists, audio-only enforcement, room choice, a region badge and per-host traffic counters. Prove that selecting Iran does not move uploads, voice notes or unrelated rooms. Keep DM, group and remote routes on the default until each is explicitly covered.
- [x] **Enroll peers.** Separate logical community identity from physical node ID. Define signed capabilities, one-use enrollment, scoped credentials, rotation and revocation. Negotiate protocol versions. Never use public `node_id` or a shared database path as proof of trust.
- [x] **Build durable sync.** Implement snapshot plus cursor, transactional outbox, inbox uniqueness, retries, replay bounds, tombstones and resumable blob manifests. Start with one channel, two databases and restart tests. Keep ciphertext opaque. Exclude plaintext identity keys and recovery secrets. Decide storage based on measurements. PostgreSQL and object storage remain options.
- [x] **Verify full replica restore and writer fencing.** Measure recovery time and maximum data loss, verify identity continuity, rehearse promotion and rollback.
- [x] **Verify macOS desktop switching and duplex regional audio.** See [two-host results](#hybrid-lab-verification).
- [x] **Connect the main web client to Hybrid.** Verify signed discovery, offline reload, queued delivery and automatic return on two hosts.
- [x] **Verify a delegated hybrid room under partition.** See [defaults](#hybrid-outage-room) and [two-host results](#hybrid-lab-verification).
- [x] **[RustDesk screen transport](RUSTDESK_SCREEN_SHARE.md).** Route voice channel and direct call screen frames through a loopback-only hbbr via `/ws/screen`. Keep audio-only routes microphone-only.
- [ ] **Physical display checks.** Measure motion, audio synchronization and uplink with one and three viewers on desktop hardware.
- [ ] **Regional follow-up — check Windows and Linux desktops and physical audio devices.** Test permissions, playback and recovery. Keep encrypted rooms disabled until epoch and device recovery tests pass.

## Code map and verification

**Last verification, 2026-12-16.** See [hybrid results](#hybrid-lab-verification). See [full replica results](#full-replica-lab-verification) and [channel sync results](#durable-sync-lab-verification--2026-12-16). See [peer enrollment results](#peer-enrollment-lab-verification). See [room policy results](#room-policy-lab-verification). See [registry results](#registry-lab-verification--2026-12-14) for the working-tree run. Linux installer mocks, installer plans, Compose configuration and real media checks passed. The lab used the local installer with a checkout of `6cea408`. Until the updated installer is published, use the matching local script for custom ports. The CLI rejects an older installer that would lose the configured UDP range.

| Start here | Responsibility |
|---|---|
| `install.sh`, `deploy/docker-compose.yml`, `deploy/docker-compose.edge.yml`, `deploy/Caddyfile.edge` | Role selection, persisted configuration, scoped startup and updates |
| `crates/server/src/main.rs`, `config.rs`, `node_info.rs`, `hub.rs` | Boot, database, node discovery, live state |
| `crates/server/src/api.rs`, `uploads.rs` | Message writes, media storage and authorization |
| `crates/server/src/calls.rs`, `groups.rs`, `community.rs`, `remote.rs`, `api.rs` | Default call routes and guild voice tokens |
| `crates/server/src/peers.rs`, `scripts/peer.py`, `scripts/test_peer.py` | Enrollment authority, signed exchanges and Edge key lifecycle |
| `crates/server/migrations/0024_channel_sync.sql`, `crates/server/src/channel_sync.rs`, `scripts/channel_sync.py` | Channel grants, transactional changes and durable receiver |
| `crates/server/src/hybrid.rs`, `scripts/hybrid.py`, `apps/hybrid`, `deploy/docker-compose.hybrid.yml` | Delegation, outage UI and regional reconciliation |
| `crates/server/src/writer.rs`, `scripts/replica.py`, `scripts/test_replica.py` | Writer locks, full snapshots, verification and handoff |
| `crates/server/src/media.rs`, `media_tests.rs`, `deploy/docker-compose.media.yml` | Registry, room assignments, reconciliation and integration tests |
| `crates/server/src/livekit.rs`, `voice_ingress.rs` | RoomService and signed `POST /api/livekit/webhook` events |
| `apps/ui/src/lib/nodes.ts` | Independent connections, identity checks and fallback handling |
| `scripts/test-deploy.sh`, `.github/workflows/deploy-ci.yml` | Mock installer regression tests and Compose validation |

Resume from the repository root. Read the working tree before changing it. Update the checkpoint after each milestone with the last verified revision, pending migrations and any failed checks.

```sh
git status --short
git log -3 --oneline
git diff --check
bash install.sh --plan
bash scripts/test-deploy.sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env.example --profile tls config --quiet
LIVEKIT_DOMAIN=lk.example.com docker compose -f deploy/docker-compose.edge.yml --profile tls config --services
```

The mock suite checks routing, config persistence, invalid roles, blocked conversions, command scope and web bundle switching. It does not start containers. Run [the project checks](../CONTRIBUTING.md#checks-before-opening-a-pull-request) when changing Rust or UI code.

Before calling regional recovery complete, simulate a one-way partition while Germany continues accepting writes. Exercise two concurrent edits, deletion versus edit, duplicate delivery, clock skew, a revoked device, a missing encryption epoch, disk exhaustion, interrupted upload, restart before acknowledgment and a second outage during reconciliation. Verify both histories converge, deleted content stays deleted, unauthorized data stays inaccessible and every retained attachment matches its digest. Record bytes transferred by region, sync lag, rejected writes and drain time. Do not expand the supported scope until those cases pass for the new features.

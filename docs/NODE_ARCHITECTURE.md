# Regional nodes and outage recovery

**Continuation checkpoint · 2026-12-13** · Baseline `db25094` · Server 0.3.7 · Client 0.3.8

## خلاصه برای ادامهٔ کار

در حالت عادی همه‌چیز از آلمان سرویس می‌گیرد، حتی وقتی پینگ ایران بهتر است. هدف کاهش هزینهٔ ترافیک ایران است. در آینده کاربران یک اتاق می‌توانند با اجازهٔ مدیر، صدای زنده را از ایران عبور دهند. فایل، ویس ضبط‌شده و دانلودها همچنان روی آلمان می‌مانند. هنگام قطع اینترنت بین‌الملل، کاربران مجاز باید بتوانند داخل ایران چت کنند، فایل بفرستند و وارد ویس شوند. پس از اتصال، تغییرات هر دو طرف باید بدون تکرار یا حذف ناخواسته ادغام شوند.

تا این مرحله نصب مستقل LiveKit اضافه شده است. سرور اصلی هنوز فقط یک مقصد برای همهٔ تماس‌ها دارد. انتخاب منطقه برای هر اتاق، همگام‌سازی و کار در زمان قطعی هنوز پیاده نشده‌اند. برای ادامه ابتدا وضعیت گیت و تست‌های نصب را بررسی کن و سپس از اولین مرحلهٔ باز در [برنامهٔ اجرا](#implementation-checklist) شروع کن. بعد از هر مرحله همین فایل را با نتیجهٔ تست‌ها و قدم بعدی به‌روز کن. هیچ کلید، توکن یا رمز واقعی در این فایل ننویس.

## What works today

| Installer choice | Deployed services | Data and limits |
|---|---|---|
| 1 · `standalone` | API, web, LiveKit, optional Caddy | Independent community. Default for unattended installs and older deployments. |
| 2 · `primary` | Same services as standalone | Records the intended primary in the installer. No peers, enrollment or synchronization yet. |
| 3 · `replica` | Preview only | Intended for a full copy with controlled promotion. Installation exits before host changes. |
| 4 · `edge` | LiveKit, optional bundled Caddy | Independent media host. No API, web, account database, stored messages or attachments. |
| 5 · `hybrid` | Preview only | Intended for limited background sync and local writes during a partition. Installation exits before host changes. |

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

Use two distinct DNS names. The primary origin takes HTTPS with no credentials, port, path or query. The installer generates dedicated credentials in `/opt/tiscord/deploy/.env`, writes the webhook destination `https://chat.example.com/api/livekit/webhook` and uses `docker-compose.edge.yml`. It makes no changes to Germany.

1. Run `sudo tiscord node` and `sudo tiscord status`. Expect `livekit` and, for bundled TLS, `caddy`. No server, web image, owner or database should appear.
2. Verify `curl -fsS https://lk.ir.example.com/` from a client network. Inspect `sudo tiscord logs livekit` and `sudo tiscord logs caddy` if needed. The installer's localhost probe alone cannot verify public TLS or media transport.
3. Use `sudo tiscord update all` for maintenance. This recreates edge services and can interrupt calls. Component updates and `tiscord backup` are unavailable. Keep a protected copy of the edge `.env`. After changing endpoints there, rerun the full update to regenerate the webhook.

### Manual pairing for a dedicated test server

**Skip pairing on the German production server for the intended cost policy.** Today the API selects one backend for the entire instance. Pairing changes every live room, DM call, group call, video and screen share. Uploads and recorded voice messages still use the API. An unpaired edge receives no calls from that server.

1. Use a separate test Tiscord instance with its own HTTPS origin as the edge's `TISCORD_PRIMARY_URL`. Save its original LiveKit settings. Drain calls first.
2. Transfer only `LIVEKIT_URL`, `LIVEKIT_HTTP_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` from the edge's protected `.env` to the test API process environment through a private channel. The URLs should be `wss://lk.ir.example.com` for clients and `https://lk.ir.example.com` for RoomService. Do not copy entire environment files or send credentials to clients.
3. For manual Compose, replace those four values in the test server's `deploy/.env` and run `docker compose up -d --no-deps --force-recreate tiscord` from `deploy/`. Leave the local LiveKit config unchanged. Avoid a full installer rerun while testing because it regenerates the local LiveKit config from the same credentials.
4. Join from two networks, verify audio both ways, check the selected media endpoint and confirm participant leave and room cleanup reach the test API. Check signed webhook handling and RoomService connectivity. Test a file upload separately. A healthy HTTPS endpoint cannot prove that WebRTC works.
5. To roll back, restore the four original settings and recreate only `tiscord` again. Rejoin a room and verify the original endpoint. Keep the primary on German LiveKit until regional routing is available.

## Intended routing policy

The following sections describe planned behavior. The preferred arrangement is Germany as primary and Iran as hybrid. A full replica is a separate, higher-bandwidth option for operators who require a complete standby.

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
- [ ] **Next — validate the edge on two disposable Linux hosts.** Check DNS, TLS, signed webhooks, RoomService, UDP and TCP fallback, upgrade and rollback. Record tested image versions. Keep production routing unchanged.
- [ ] **Introduce a backend registry.** Model endpoint ID, region, capabilities, public WSS, private control URL, credential reference, status and limits. Migrate existing single-backend settings to a default entry. Store room-to-backend assignments atomically. Bind token issuance, webhook verification, moderation and room cleanup to that assignment. Reject events from the wrong backend. Keep old clients on the default route.
- [ ] **Expose room policy.** Add admin allowlists, audio-only enforcement, room choice, a region badge and per-host traffic counters. Prove that selecting Iran does not move uploads, voice notes or unrelated rooms. Keep DM, group and remote routes on the default until each is explicitly covered.
- [ ] **Enroll peers.** Separate logical community identity from physical node ID. Define signed capabilities, one-use enrollment, scoped credentials, rotation and revocation. Negotiate protocol versions. Never use public `node_id` or a shared database path as proof of trust.
- [ ] **Build durable sync.** Implement snapshot plus cursor, transactional outbox, inbox uniqueness, retries, replay bounds, tombstones and resumable blob manifests. Start with one channel, two databases and restart tests. Keep ciphertext opaque. Exclude plaintext identity keys and recovery secrets. Decide storage based on measurements. PostgreSQL and object storage remain options.
- [ ] **Enable full replica only after restore and fencing tests.** Measure recovery time and maximum data loss, verify identity continuity, rehearse promotion and rollback.
- [ ] **Enable hybrid only after partition tests.** Add local boot and device auth, authorization leases, local file storage, regional call handling, outage banner, reconciliation, metrics and manual controls. Require explicit defaults for history length, stale permissions, quotas, failure thresholds and failback delay before rollout.

## Code map and verification

**Last local check, 2026-12-13.** The Linux mock suite passed for the installer changes in this working tree, including a missing edge configuration, preserved secrets and blocked component updates. YAML parsing, local documentation links and whitespace checks passed. Docker was unavailable locally. Compose validation is wired into deployment CI. Container startup, public TLS, real calls and webhook delivery still need verification.

| Start here | Responsibility |
|---|---|
| `install.sh`, `deploy/docker-compose.yml`, `deploy/docker-compose.edge.yml`, `deploy/Caddyfile.edge` | Role selection, persisted configuration, scoped startup and updates |
| `crates/server/src/main.rs`, `config.rs`, `node_info.rs`, `hub.rs` | Boot, database, node discovery, live state |
| `crates/server/src/api.rs`, `uploads.rs` | Message writes, media storage and authorization |
| `crates/server/src/calls.rs`, `groups.rs`, `community.rs`, `remote.rs`, `api.rs` | Audit every token and endpoint response before adding room routing |
| `crates/server/src/livekit.rs`, `voice_ingress.rs` | RoomService and signed `POST /api/livekit/webhook` events |
| `apps/ui/src/lib/nodes.ts` | Independent connections, identity checks and fallback handling |
| `scripts/test-deploy.sh`, `.github/workflows/deploy-ci.yml` | Mock installer regression tests and Compose validation |

Resume from the repository root. Read the working tree before changing it. The baseline commit predates this file. Update the checkpoint after each milestone with the last verified revision, pending migrations and any failed checks.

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

Before calling regional recovery complete, simulate a one-way partition while Germany continues accepting writes. Exercise two concurrent edits, deletion versus edit, duplicate delivery, clock skew, a revoked device, a missing encryption epoch, disk exhaustion, interrupted upload, restart before acknowledgment and a second outage during reconciliation. Verify both histories converge, deleted content stays deleted, unauthorized data stays inaccessible and every retained attachment matches its digest. Record bytes transferred by region, sync lag, rejected writes and drain time. Keep both preview gates closed until their respective acceptance tests pass.

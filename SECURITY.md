# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Tiscord**, please **do not** open a public GitHub issue with exploit details.

Instead, report it privately via GitHub **Security Advisories** (*Security → Advisories → Report a vulnerability* in this repository) or contact the maintainer directly through their GitHub profile. Include:

- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof of concept
- Any suggested fix or mitigation (optional)

We aim to acknowledge reports within 48 hours and coordinate a fix before public disclosure.

---

## Production Deployment Checklist

Before exposing a self-hosted Tiscord server to the internet:

1. **Always set a strong `TISCORD_JWT_SECRET`** (at least 32 random bytes, e.g. `openssl rand -hex 32`). Never use the development fallback secret.
2. **Replace default LiveKit credentials** in both `deploy/livekit.yaml` and `deploy/.env` (`LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`).
3. **Terminate TLS (`https://` and `wss://`)** in front of both Tiscord and LiveKit (for example using `docker compose --profile tls up -d --build` with Caddy).
4. **Lock down registrations once your group has joined**: open **Server Settings → Security & Limits** in your Primary Hub Server and switch **New Account Registrations** to *Closed*, or set a **Verification Level** / **Pause All Invites** as needed.
5. **Review Role Server-Creation Quotas**: keep `@everyone` at `0` servers unless you want members to create additional servers on your host.

---

## Built-In Security Controls

- **Passwords & Auth**: Argon2id password hashing with password length bounds (8–128 chars to prevent Argon2 CPU DoS), signed JWTs, and per-IP auth rate limiting.
- **Role Hierarchy & Anti-Escalation**: 24-bit RBAC permissions enforced server-side; non-admin role managers cannot grant permissions they lack, edit/delete/assign roles at or above their own rank, or modify Primary Hub server-creation quotas.
- **Channel & Upload Isolation**: Channel attachment uploads require `VIEW_CHANNEL | SEND_MESSAGES | ATTACH_FILES` and non-timed-out status; attachment downloads enforce channel `VIEW_CHANNEL` visibility and respect dynamic `max_upload_mb` limits.
- **SSRF Protection**: Link preview unfurling validates URL schemes, blocks private/loopback/link-local/metadata IP ranges, caps redirects and body size, and proxies only validated raster images.
- **Anti-Abuse Rate Limiters & Caps**: Per-user sliding-window limiters for messages, uploads, and resource creation, plus configurable instance-wide maximums for channels, categories, roles, members, and upload sizes.
- **Remote Desktop Hardening**: Mutual Close Friend check, per-session host acceptance, scoped 5-minute LiveKit tokens, native OS control confirmation dialog on desktop, server-side room eviction on revoke/disconnect, and `Ctrl/Cmd+Alt+Shift+Q` global emergency kill switch.

---

## Post-Quantum E2EE & Multi-Node Security Model

### Cryptographic Design
- **Hybrid Post-Quantum Key Exchange**: `X-Wing` (`ML-KEM-768` FIPS 203 + `X25519` + `SHA3-256`) defends against *Harvest Now, Decrypt Later* quantum adversaries while remaining at least as strong as classical `X25519`.
- **Authenticated Encryption**: `AES-256-GCM` (256-bit keys for 128-bit post-quantum Grover security) with strict AAD binding (`group_id`, `epoch`, `sender_device_id`, `counter`) and 256-byte bucket padding to reduce message length leakage.
- **Attachments**: Encrypted client-side with a fresh random 256-bit `AES-256-GCM` key + SHA-256 plaintext hash stored inside the encrypted message envelope. The server scrubs uploaded filename/MIME to `blob.enc` / `application/octet-stream`.
- **Voice, Video & Screen Share**: End-to-end encrypted in WebRTC using LiveKit's **SFrame 256-bit AES-GCM** worker with per-sender keys derived via HKDF-SHA256 from the voice channel's PQ-E2EE epoch secret. LiveKit SFU forwards only opaque encrypted frames.
- **Forward Secrecy & PCS**: Automatic PQ3-style epoch rekeying every 50 messages, plus immediate Post-Compromise Security (PCS) reset epochs whenever a member is kicked/banned or a device is revoked.
- **Anti-SSH-Injection Admission**: New members/devices in encrypted servers cannot read or receive epoch keys until an existing admin explicitly approves their device key (or validates an out-of-band signed ticket). Even an attacker with root SQLite access who inserts a rogue row into `guild_members` receives zero group secrets.
- **Anti-Downgrade & Zero Server Leakage**: `is_encrypted` is immutable once created; clients locally pin encrypted guilds and lock sending if a server ever reports a downgrade; server-side link previews, AutoMod content scanning, and SQLite `LIKE` search are disabled on encrypted servers.

### Critical Guidance: Desktop App vs. Web Client under Active Root SSH Compromise
- **Passive SSH Compromise** (reading `tiscord.db`, `uploads/`, memory dumps, or LiveKit traffic): **Both Desktop and Web clients** protect message, file, and voice confidentiality.
- **Active Root SSH Compromise** (an attacker modifying files on the server host in real time):
  - **Use the Tauri Desktop App (`apps/desktop`)** for high-security encrypted servers! Its UI and Rust crypto engine (`crates/crypto`) are signed and bundled locally on your device, and private keys are stored in the **OS Keychain** (Windows Credential Manager / macOS Keychain / Linux Secret Service) — a compromised server cannot inject malicious JavaScript to exfiltrate your keys.
  - A standard web browser loads JS/HTML directly from the server on every visit, so no browser-served app can defend against a root attacker who actively tampers with the served JS bundle.
- **Metadata Boundaries**: Like Signal/Discord DAVE, the Delivery Service still observes account usernames, guild/channel membership lists, timestamps, IP addresses, and ciphertext bucket sizes. For network-level privacy across regional nodes, pair Sovereign Multi-Node routing with TLS/TURN or a trusted VPN.

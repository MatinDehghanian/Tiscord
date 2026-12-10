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

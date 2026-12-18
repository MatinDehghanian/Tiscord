# Changelog

All notable changes to Tiscord are documented in this file.

## [Unreleased]

### Added
- **CI & Supply Chain**: Added `test:protocol` to UI CI, `rustfmt`/`clippy` checks across both Rust workspaces, Dependabot configuration, CodeQL + Trivy + `cargo audit`/`npm audit` security workflow, Windows/Linux ARM64 release targets, and automated `SHA256SUMS` verification.
- **Desktop**: macOS Dock reopen handling, deep-link invite routing (`tiscord://join`), window geometry persistence with off-screen monitor clamping, two-way tray status & unread badge sync, bounded redacted local diagnostics & panic logging, validated system browser opening, global hotkey capability notices, cross-platform idle detection, OS permission settings shortcuts, native spellcheck preservation, zoom shortcuts, macOS native menus, and MediaSession integration.
- **Server & Security**: Graceful SIGTERM/SIGINT shutdown with WebSocket `CloseFrame(1001)` and bounded `AckerBuffer` flush, `/healthz` & `/readyz` probes with Docker Compose healthcheck, per-session server-side logout/revocation (`user_sessions`), configurable CORS allowlist (`TISCORD_CORS_ORIGINS`), security response headers (CSP, `Permissions-Policy`, `nosniff`), user TOTP 2FA with single-use recovery codes, account data export & confirmed deletion, structured JSON request logging with `X-Request-Id`, Prometheus `/metrics` & resilient OTLP tracing, `/api/v1/` OpenAPI 3.1 + Swagger docs + machine-readable error codes, WebSocket `session_id`/`seq` resume buffer with permission re-validation, unified cursor pagination across list endpoints, and SQLite FTS5 (`unicode61`) Persian/English message search.
- **UI & Accessibility**: React `ErrorBoundary` recovery, E2EE device revocation panel, Skip Link & modal focus trapping, high-contrast & reduced-motion readability rules, Persian/English i18n with fallback and RTL/LTR bidi isolation, account-scoped view state persistence, cancellable upload progress helper, bounded call reconnection controller, and PWA maskable icons + offline shell caching.

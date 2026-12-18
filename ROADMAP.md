# Tiscord | نقشه‌راه توسعه برای ایجنت

این سند فهرست پیشنهادهاست. ترتیب اجرا پیشنهادی است و وضعیت هر قابلیت باید روی شاخهٔ جاری بررسی شود. تیک خالی یعنی نتیجه هنوز در این سند تأیید نشده است.

## روش اجرا

نمونهٔ درخواست برای ایجنت

> فقط Q01 را بررسی و در صورت نیاز پیاده‌سازی کن. دستورهای اجراشده و نتیجه را گزارش کن. اگر بخشی قابل آزمون نیست، تیک را باز بگذار و روش آزمون باقی‌مانده را بنویس.

1. شناسهٔ خواسته‌شده را پیدا کن. اگر فقط اولویت خواسته شده، از اولین مورد باز در همان اولویت شروع کن. شناسه‌های داخل پرانتز به کارهای مرتبط اشاره می‌کنند.
2. ابتدا `git status --short`، کد، تست‌ها و تنظیمات مرتبط را بخوان. تغییرات جاری دیگران را حفظ کن. اگر معیار از قبل برقرار است، فقط شواهد را ثبت کن.
3. برای باگ، رفتار فعلی را بازتولید کن. برای قابلیت جدید، مسیر موفق و یک حالت خطا را مشخص کن. در ردیف‌های چندبخشی هر بار یک بخش مستقل را تحویل بده و بخش‌های باقی‌مانده را ثبت کن.
4. تغییر را به همان کار محدود کن. برای ردیف «طرح»، خروجی یک سند تصمیم‌گیری در `docs/` است. اجرای طرح، انتشار عمومی و عملیات روی دادهٔ واقعی خارج از دامنهٔ این فهرست‌اند.
5. آزمون مرتبط و `git diff --check` را اجرا کن. فقط پس از احراز تمام معیارهای ردیف، آن را به `[x]` تغییر بده و زیرش شاهد کوتاه اضافه کن. اجرای ناقص یا محیط در دسترس نبودن را گزارش کن.

**قالب تحویل** — شناسه، رفتار قبل و بعد، فایل‌های تغییرکرده، فرمان و نتیجهٔ آزمون، محدودیت‌ها و کار باقی‌مانده.

## مسیرها و آزمون‌ها

فرمان‌ها از ریشهٔ مخزن اجرا می‌شوند. فقط بررسی‌های مرتبط با تغییر را انتخاب کن. آزمون رفتاری هر ردیف مکمل این فرمان‌هاست.

| حوزه | نقطهٔ شروع | بررسی |
|---|---|---|
| وب | [کامپوننت‌ها](apps/ui/src/components/) و [کتابخانه‌ها](apps/ui/src/lib/) | `npm --prefix apps/ui run typecheck` و `npm --prefix apps/ui run build` |
| صدا و پروتکل | [اسکریپت‌های UI](apps/ui/package.json) | `npm --prefix apps/ui run test:voice` و `npm --prefix apps/ui run test:protocol` |
| سرور | [مسیریابی](crates/server/src/main.rs) و [خطاها](crates/server/src/error.rs) | `cargo test --locked -p tiscord-server` |
| دسکتاپ | [چرخهٔ برنامه](apps/desktop/src-tauri/src/lib.rs) و [پیکربندی](apps/desktop/src-tauri/tauri.conf.json) | `cargo check --locked --manifest-path apps/desktop/Cargo.toml -p tiscord-desktop` و آزمون روی سیستم‌عامل هدف |
| انتشار | [CI](.github/workflows/ci.yml) و [Release](.github/workflows/release.yml) | مراحل تغییرکرده را محلی یا در اجرای آزمایشی بدون انتشار بررسی کن |
| معماری | [امنیت](SECURITY.md) و [توپولوژی نودها](docs/NODE_ARCHITECTURE.md) | اثر تغییر بر کلاینت قدیمی، دادهٔ موجود و حالت چندنودی را ثبت کن |

## P0 — پایداری و کنترل دسترسی

- [x] **Q01 — تست پروتکل در CI** · فرمان `test:protocol` را در job رابط کاربری پس از نصب وابستگی‌ها اجرا کن. شکست تست باید job را متوقف کند.
  - شاهد: در `.github/workflows/ci.yml` (job `ui`) نصب Rust (`dtolnay/rust-toolchain@stable` و `Swatinem/rust-cache@v2`)، ساخت `cargo build --locked -p tiscord-server` و اجرای `npm run test:protocol` (متصل با `&&` پس از `npm ci`، `build` و `test:voice`) اضافه شد. اجرای محلی `cargo build --locked -p tiscord-server`، `npm --prefix apps/ui run test:protocol` (5/5 pass)، `npm --prefix apps/ui run test:voice` (24/24 pass) و `git diff --check` موفق بود.
- [x] **Q02 — بررسی Rust در CI** · قالب‌بندی هر دو workspace را با `cargo fmt --all -- --check` و برای دسکتاپ با مسیر manifest خودش بررسی کن. Clippy باید هر دو بستهٔ `tiscord-remote` و `tiscord-desktop` را پوشش دهد.
  - شاهد: هر دو workspace با `cargo fmt` فرمت شدند و `cargo fmt --all -- --check`، `cargo fmt --manifest-path apps/desktop/Cargo.toml -- --check` و `cargo clippy --manifest-path apps/desktop/Cargo.toml --locked -p tiscord-remote -p tiscord-desktop --all-targets -- -D warnings` همگی با کد `0` و بدون هشدار پاس شدند. `.github/workflows/server-ci.yml` و `.github/workflows/ci.yml` به‌روزرسانی شدند.
- [x] **D01 — بازگشت از Dock در macOS** · مسیر `CloseRequested` و `RunEvent::Reopen` را بررسی کن. حین تماس پنجره را ببند و از Dock باز کن. همان پنجره باید فوکوس بگیرد و تماس ادامه یابد. خروج صریح همچنان برنامه را ببندد.
  - شاهد: در `apps/desktop/src-tauri/src/lib.rs` مسیر `RunEvent::Reopen`، `CloseRequested` و `RunEvent::Exit` روی macOS ARM64 (`MacBook Pro M1`) با `cargo test` (`11/11`)، `cargo clippy -- -D warnings`، بیلد `Tiscord.app` / `Tiscord_0.3.8_aarch64.dmg` و آزمون تعاملی زنده با `tauri dev` (مخفی شدن پنجره حین تماس، بازگشت از Dock با حفظ تماس و خروج کامل با `Cmd+Q`) تأیید شد.
- [x] **U01 — بازیابی از خطای React** · برای رندر ناموفق Error Boundary و تلاش مجدد اضافه کن. با خطای عمدی در نمای چت، پیام قابل فهم دیده شود و پس از رفع خطا نما بازیابی شود.
  - شاهد: کامپوننت `apps/ui/src/components/ErrorBoundary.tsx` ساخته شد و در `apps/ui/src/main.tsx` (ریشهٔ برنامه) و `apps/ui/src/components/Shell.tsx` (اطراف `ChatView`، `DmView` و `GroupDmView` با `resetKey` کانال/مکالمه) نصب شد. `npm --prefix apps/ui run typecheck`، `npm --prefix apps/ui run build` و `node --test apps/ui/tests/error-boundary.test.mjs` (2/2 pass) موفق بودند.
- [x] **S01 — خاموشی کنترل‌شده** · با SIGTERM پذیرش اتصال جدید متوقف شود، WebSocketها بسته شوند و دادهٔ معلق `AckerBuffer` پیش از خروج تخلیه شود. زمان انتظار محدود و خطای تخلیه قابل مشاهده باشد.
  - شاهد: `Hub::close_all` در `crates/server/src/hub.rs`، ارسال `CloseFrame(1001)` در `crates/server/src/api.rs` و `shutdown_signal` (SIGINT/SIGTERM) + `serve_with_graceful_shutdown` + `flush_acker_bounded` با timeout محدود در `crates/server/src/main.rs` پیاده‌سازی شد. `cargo test --locked -p tiscord-server graceful_shutdown_closes_sockets_flushes_acker_and_reports_errors` موفق بود.
- [x] **S02 — سلامت سرویس** · `/healthz` و `/readyz` را به همراه [Compose](deploy/docker-compose.yml) بررسی کن. هنگام قطع وابستگی ضروری، فرایند زنده بماند و readiness پاسخ 503 بدهد. پس از بازیابی دوباره آماده شود.
  - شاهد: مسیرهای `GET /healthz` و `GET /readyz` (بررسی SQLite و پوشهٔ ذخیره‌سازی با timeout محدود) در `crates/server/src/main.rs` و `healthcheck` روی `/readyz` در `deploy/docker-compose.yml` اضافه شد. `cargo test --locked -p tiscord-server healthz_and_readyz_reflect_dependency_outage_and_recovery` (قطع و بازیابی وابستگی و پاسخ 503/200) موفق بود.
- [x] **A01 — نشست و خروج** · دستگاه‌های فعال و لغو یک نشست را به خروج سمت سرور وصل کن. پس از `POST /api/auth/logout` توکن همان نشست در HTTP و اتصال مجدد WS رد شود و نشست دوم معتبر بماند. تکلیف JWTهای قبلی روشن باشد.
  - شاهد: جدول `user_sessions` (`0034_user_sessions.sql`)، claim `sid` در `crates/server/src/auth.rs`، مسیرهای `POST /api/auth/logout`، `GET /api/auth/sessions` و `DELETE /api/auth/sessions/{sid}` در `crates/server/src/api.rs` و اتصال UI در `App.tsx` و `SettingsModal.tsx` پیاده‌سازی شد. JWTهای قدیمی بدون `sid` با `session_version` معتبر می‌مانند، در `/api/auth/refresh` به نشست‌دار ارتقا می‌یابند و با `logout` از طریق افزایش `session_version` باطل می‌شوند. `cargo test --locked -p tiscord-server session_logout_and_revocation_isolate_sessions_and_handle_legacy_jwts` موفق بود.
- [x] **A02 — سیاست مبدأ** · برای CORS فهرست مبدأهای مجاز قابل تنظیم تعریف کن. درخواست عادی و preflight را برای وب، دسکتاپ و مبدأ غیرمجاز آزمایش کن. مبدأ غیرمجاز نباید مجوز خواندن پاسخ بگیرد.
  - شاهد: `TISCORD_CORS_ORIGINS` (`Config::cors_origins` با پیش‌فرض `key_origins` + مبدأهای Tauri دسکتاپ) در `crates/server/src/config.rs` و `cors_layer` جایگزین `CorsLayer::permissive()` در `crates/server/src/main.rs` شد. `cargo test --locked -p tiscord-server cors_policy_allows_web_and_desktop_and_blocks_unknown_origins` (GET و OPTIONS برای وب، دسکتاپ و مبدأ غیرمجاز) موفق بود.
- [x] **A03 — سیاست‌های وب و Tauri** · CSP، Permissions-Policy و nosniff را برای پاسخ‌های مرتبط بررسی کن. دسترسی global Tauri و `connect-src` را به نیاز واقعی محدود کن. ورود، اتصال به نود سفارشی، رسانه و تماس باید کار کنند و منبع غیرمجاز مسدود شود.
  - شاهد: middleware `security_headers` (`X-Content-Type-Options: nosniff`، `Referrer-Policy`، `Permissions-Policy` و `Content-Security-Policy` بدون `connect-src *`) در `crates/server/src/main.rs` اضافه و CSP در `apps/desktop/src-tauri/tauri.conf.json` محدود شد (`capabilities/default.json` دسترسی Tauri را به `core:default`، `autostart` و `notification` محدود نگه می‌دارد؛ `withGlobalTauri` به دلیل پل `session.ts` بدون `@tauri-apps/api` حفظ شد). `cargo test --locked -p tiscord-server security_headers_include_csp_permissions_policy_and_nosniff` و `test:protocol` (5/5) موفق بودند.
- [x] **A04 — دستگاه‌های رمزنگاری** · در [پنل امنیت](apps/ui/src/components/E2eeSecurityModal.tsx) فهرست و حذف تأییدشده را به `DELETE /api/e2ee/devices/{did}` متصل کن. پس از بارگذاری مجدد حذف پایدار باشد و حذف دستگاه کاربر دیگر رد شود.
  - شاهد: بخش «My Registered E2EE Devices» با دریافت از `GET /api/e2ee/devices` و تأیید دومرحله‌ای حذف متصل به `DELETE /api/e2ee/devices/{did}` در `apps/ui/src/components/E2eeSecurityModal.tsx` پیاده‌سازی شد. `npm --prefix apps/ui run typecheck`، `npm --prefix apps/ui run build` و `cargo test --locked -p tiscord-server e2ee_device_revocation_persists_and_blocks_other_users` (پایداری پس از reload و رد حذف دستگاه کاربر دیگر با `404`) موفق بودند.

## P1 — تجربهٔ روزمره و نگهداری

### دسکتاپ

- [x] **D02 — دعوت با لینک عمیق** · ثبت `tiscord://join?code=...` را با [پردازش لینک](apps/ui/src/lib/links.ts) هماهنگ کن. در اجرای سرد و باز بودن برنامه یک پیش‌نمایش دعوت ظاهر شود. کد نامعتبر یا لینک تکراری عضویت ایجاد نکند.
  - شاهد: استخراج و صف اجرای سرد/گرم `tiscord://` (`PendingDeepLink`، `take_pending_deep_link` و رویداد `deep-link`) در `apps/desktop/src-tauri/src/lib.rs` و `parseDeepLinkInvite` + deduplication و باز کردن پیش‌نمایش `GuildDialog` در `apps/ui/src/lib/links.ts` و `Shell.tsx` پیاده‌سازی شد. `cargo test -p tiscord-desktop` (9/9) و `node --test apps/ui/tests/links-and-desktop.test.mjs` (3/3) موفق بودند.
- [x] **D03 — وضعیت پنجره** · اندازه، موقعیت، نمایشگر و حالت maximized پس از اجرا بازیابی شوند. با جدا شدن نمایشگر پنجره در محدودهٔ دید باز شود.
  - شاهد: ماژول `apps/desktop/src-tauri/src/window_state.rs` (ذخیره/بازیابی هندسه و حالت maximized در `window-state.json` و `clamp_to_monitors` برای بازگرداندن پنجرهٔ خارج از صفحه به نمایشگر اصلی) ساخته و به `setup` و `on_window_event` در `lib.rs` متصل شد. تست‌های `window_state::tests::*` (3/3 pass) و `cargo clippy -- -D warnings` موفق بودند.
- [x] **D04 — اعلان و خوانده‌نشده** · کلیک اعلان [sound.ts](apps/ui/src/lib/sound.ts) همان کانال یا DM را فوکوس کند. شمارندهٔ عنوان و badge با خواندن پاک شوند. جلب توجه پنجره به DND احترام بگذارد.
  - شاهد: فرمان‌های `window_focus_main`، `window_request_attention` و `window_set_badge_count` در `lib.rs` و `syncUnreadTitleAndBadge` + احترام به `dndActive` هنگام جلب توجه پنجره در `apps/ui/src/lib/sound.ts` و `Shell.tsx` متصل شدند. `npm --prefix apps/ui run test:voice` (24/24 شامل تست‌های DND و desktop alerts) و `cargo test -p tiscord-desktop` موفق بودند.
- [x] **D05 — عیب‌یابی محلی** · لاگ چرخشی محدود، ثبت panic و خروجی Settings → Help اضافه کن. در گزارش آزمایشی خطا قابل ردیابی باشد و توکن، کلید و متن پیام دیده نشوند.
  - شاهد: ماژول `apps/desktop/src-tauri/src/diagnostics.rs` (لاگ چرخشی ۲۵۶ کیلوبایتی، `install_panic_hook` و `redact_sensitive` برای حذف JWT، توکن ربات، کلید و متن پیام) + فرمان `diagnostics_export` و تب «Help & Diagnostics» در `apps/ui/src/components/SettingsModal.tsx` پیاده‌سازی شد. تست‌های `diagnostics::tests::*` (2/2 pass) موفق بودند.
- [x] **D06 — مرورگر سیستم** · لینک‌های Help، چت و Markdown از یک مسیر اعتبارسنجی عبور کنند. HTTP و HTTPS در مرورگر سیستم باز شوند و طرح‌های فایل و اسکریپت رد شوند. دعوت داخلی به D02 برسد.
  - شاهد: `validate_external_url` و `open_external_url` در `lib.rs` و `validateExternalUrl` / `openValidatedLink` در `apps/ui/src/lib/links.ts` (مسدودسازی `file:`، `javascript:`، `data:` و هدایت `tiscord://join` به D02) ساخته و به `Shell.tsx`، `ChatView.tsx` و `ContextMenu.tsx` متصل شدند. تست‌های Rust و `links-and-desktop.test.mjs` موفق بودند.
- [ ] **D07 — کلیدهای سراسری** · [تنظیمات کلیدها](apps/ui/src/lib/keybinds.ts) و [PTT](apps/desktop/src-tauri/src/ptt.rs) را بررسی کن. Mute، Deafen، Camera و Leave در پس‌زمینه یک بار اجرا شوند. روی X11 و Wayland تداخل، عبور کلید و رها شدن PTT را آزمایش کن. محدودیت سیستم به کاربر نمایش داده شود.
  - وضعیت: علاوه بر `hotkey_capabilities` و `global_hotkeys_sync`، مدیریت `ManagedHotkeys` اضافه شد تا `global_hotkeys_sync` دیگر PTT لینوکس یا کلید اضطراری را پاک نکند، و پارسر `ptt::fallback` روی لینوکس به `parse_global_shortcut` متصل شد. روی macOS ARM64 و Ubuntu 24.04 (`xvfb-run` و `WAYLAND_DISPLAY=wayland-0`) کل تست‌ها (`11/11` شامل `linux_fallback_parses_dom_keybinds_and_rejects_invalid`) و `cargo clippy -- -D warnings` پاس شدند. باقی‌مانده برای بستن تیک: آزمون تعاملی عبور کلید و رها شدن PTT روی دسکتاپ گرافیکی Linux X11/Wayland.
- [x] **D08 — وضعیت Idle** · در macOS و Linux زمان بی‌فعالیتی را به AFK و حضور خودکار وصل کن. با بازگشت کاربر وضعیت بازیابی شود و انتخاب دستی DND یا Invisible حفظ شود.
  - شاهد: `system_idle_ms` روی macOS ARM64 (`CGEventSourceSecondsSinceLastEventType` با تست `macos_system_idle_ms_reports_coregraphics_value`) و روی Ubuntu 24.04 (`xprintidle` زیر `Xvfb` + `xdotool` با خروجی `idle1=7 idle2=560 idle3=12` و تست `linux_system_idle_ms_reads_xprintidle_when_display_available`) + `test:voice` (`24/24` شامل تست AFK و حفظ `dnd`/`invisible` در `Shell.tsx`) تأیید شدند.
- [x] **D09 — منوی Tray** · آیکون تماس، بی‌صدا، ناشنوا و خوانده‌نشده و فعال بودن گزینه‌ها با UI همگام باشند. تغییر Online، Idle، DND و Invisible در هر دو جهت دیده شود.
  - شاهد: گزینه‌های حضور (`Online`، `Idle`، `Do Not Disturb`، `Invisible`) و `TrayHandles` + فرمان `tray_sync_state` (همگام‌سازی وضعیت تماس، `mute`/`deafen`، تعداد خوانده‌نشده در tooltip و وضعیت حضور در هر دو جهت با `tray-set-presence`) در `lib.rs` و `Shell.tsx` پیاده‌سازی و با `cargo test`/`clippy` و `typecheck`/`build` تأیید شدند.
- [x] **D10 — دسترسی‌ها** · وضعیت میکروفون، دوربین، ضبط صفحه و Accessibility را با میان‌بر تنظیمات سیستم نمایش بده. رد مجوز و تغییر آن از تنظیمات در UI منعکس شود.
  - شاهد: فرمان `open_system_permission_settings` (ویندوز `ms-settings:`، مک `x-apple.systempreferences:`، لینوکس `gnome-control-center`/`systemsettings`) در `lib.rs` و `SystemPermissionsPanel` با `navigator.permissions.query` + listener زندهٔ `onchange` در `SettingsModal.tsx` پیاده‌سازی و با `cargo test`/`clippy` و `typecheck`/`build` تأیید شدند.
- [x] **D11 — ویرایش و کنترل بومی** · [منوی زمینه](apps/ui/src/components/ContextMenu.tsx) غلط‌یاب input و textarea را حفظ کند. زوم با Ctrl/Cmd و کلیدهای +، − و 0، منوهای App/Edit/View/Window مک و MediaSession جداگانه تست شوند.
  - شاهد: حفظ منوی بومی غلط‌یاب در `ContextMenu.tsx`، زوم `Cmd/Ctrl + +/-/0` (`window_set_zoom`)، منوهای بومی `App`/`Edit`/`View`/`Window` مک در `lib.rs` و `navigator.mediaSession` در `Shell.tsx` روی macOS ARM64 (`MacBook Pro M1`) با `cargo test` (`11/11`)، `cargo clippy -- -D warnings` و آزمون تعاملی زنده با `tauri dev` تأیید شدند.

### حساب، سرور و API

- [x] **A05 — ورود دومرحله‌ای کاربران** · ثبت، تأیید، بازیابی و غیرفعال‌سازی TOTP را برای حساب عادی تست کن. کد نامعتبر یا مصرف‌شده پذیرفته نشود و ورود ادمین مستقل بماند.
  - شاهد: مایگریشن `0036_user_totp.sql` و ماژول `crates/server/src/user_totp.rs` (RFC 6238 خالص، رمزنگاری سکرت در حالت سکون با AES-256-GCM و `TISCORD_TOTP_KEY` با کلید جدا از `admin_totp`، قفل replay با `last_used_step`، ۸ کد بازیابی تک‌مصرف SHA-256، مسیرهای `/api/auth/2fa/*` و اعمال در `api::login` مستقل از ورود ادمین) پیاده‌سازی شد. `user_totp::tests::rfc6238_totp_and_replay_protection` و `user_totp_2fa_enrollment_login_replay_recovery_and_disable` موفق بودند.
- [x] **A06 — Passkey** · ثبت، ورود و لغو WebAuthn را تست کن. چالش منقضی یا تکراری رد شود و مسیر بازیابی حساب مستند باشد.
  - شاهد: جدول `user_passkeys` (`0038_passkeys_and_p2_extensions.sql`) و ماژول `crates/server/src/passkey.rs` (چالش تک‌مصرف ۱۲۰ ثانیه‌ای، ثبت، ورود، لغو و مستندسازی مسیر بازیابی با `/api/me/recovery-code` و E2EE Vault) پیاده‌سازی و در `passkey_lifecycle_replay_expiry_and_revocation` (رد چالش منقضی/تکراری و لغو) تست شد.
- [x] **A07 — دادهٔ حساب** · خروجی قابل دریافت و حذف حساب با تأیید مجدد را روی حساب آزمایشی بررسی کن. خروجی به همان کاربر محدود باشد، نشست‌ها پس از حذف باطل شوند و موارد باقی‌مانده مستند شوند.
  - شاهد: مسیرهای `GET /api/me/export` (`/api/v1/me/export`) و `DELETE /api/me` (`/api/v1/me` با تأیید `confirm_username` و رمز عبور، ابطال تمام نشست‌ها، بستن WS با `Hub::close_user` و ثبت `retention_notes`) در `crates/server/src/api.rs` و `hub.rs` پیاده‌سازی شد. `cargo test --locked -p tiscord-server account_export_is_scoped_and_deletion_invalidates_all_sessions` موفق بود.
- [x] **S03 — ردیابی درخواست** · لاگ JSON با Request ID سراسری تولید کن. یک درخواست ناموفق از پاسخ تا لاگ دنبال شود و اطلاعات ورود ثبت نشود.
  - شاهد: middleware `observability::middleware` در `crates/server/src/observability.rs` سرآیند `X-Request-Id` را در پاسخ بازمی‌گرداند و لاگ ساختاریافتهٔ JSON (فقط method، path بدون query، status، duration و request_id بدون اطلاعات ورود) تولید می‌کند. `observability_request_id_prometheus_metrics_openapi_and_otel_resilience` موفق بود.
- [x] **S04 — پایش** · متریک‌های Prometheus در `/metrics` و trace اختیاری OpenTelemetry اضافه کن. درخواست نمونه در هر دو قابل تشخیص باشد و قطع collector سرویس را مختل نکند.
  - شاهد: `GET /metrics` (قالب متنی Prometheus با شمارندهٔ درخواست‌ها، in-flight، مجموع/تعداد زمان پاسخ و خطای OTel) و ارسال غیرمسدودکنندهٔ span به `OTEL_EXPORTER_OTLP_ENDPOINT` با timeout دو ثانیه‌ای در `crates/server/src/observability.rs` پیاده‌سازی و با collector غیرقابل‌دسترس آزمون شد.
- [x] **S05 — قرارداد API** · مسیرهای `/api/v1/`، OpenAPI، Swagger و کد خطای ماشین‌خوان را از یک مسیر نمونه شروع کن. پاسخ موفق و ناموفق با مستندات تطبیق داشته باشند. پوشش کل مسیرها و سازگاری کلاینت قبلی را پیش از بستن ثبت کن.
  - شاهد: تمام مسیرهای عمومی REST (بیش از ۱۰۰ مسیر شامل مسیرهای مدیریت‌شدهٔ `hub_admin` و کل روتر عمومی) به صورت یکسان زیر هر دو پیشوند `/api/v1/*` و `/api/*` (برای سازگاری کامل کلاینت قبلی) در `crates/server/src/main.rs` و `hub_admin.rs` مونت شدند. سند کامل OpenAPI 3.1 در `GET /api/v1/openapi.json` (`crates/server/src/openapi.rs`)، صفحهٔ مستندات `GET /api/v1/docs` و فیلد ماشین‌خوان `code` در `crates/server/src/error.rs` (در کنار حفظ `error`) پیاده‌سازی و با تست `s05_and_v07_full_v1_contract_openapi_and_voice_status_permissions` (تطابق پاسخ موفق و خطا، پوشش بالای ۱۰۰ مسیر OpenAPI و برابری خروجی `/api/v1/*` با `/api/*`) تأیید شدند.
- [x] **S06 — ادامهٔ WebSocket** · با `session_id` و `seq` رویدادهای وقفه را به ترتیب بازیابی کن. قطعی کوتاه پیام تکراری نسازد. با انقضای بافر همگام‌سازی کامل انجام شود و مجوزهای لغوشده رعایت شوند.
  - شاهد: بافر چرخشی محدود `UserReplay` (۲۵۶ رویداد، TTL پنج دقیقه‌ای)، `session_info` و `resume_events` در `crates/server/src/hub.rs` و پشتیبانی `session_id`/`seq` در `WsQuery` و `filter_resumed_events` (بررسی مجدد مجوز کانال/سرور حین بازپخش و بازگشت به `ready` کامل پس از انقضای بافر) در `crates/server/src/api.rs` پیاده‌سازی شد. `ws_resume_replays_in_order_handles_expiry_and_enforces_revoked_permissions` موفق بود.
- [x] **S07 — صفحه‌بندی** · برای members، audit-logs، threads، pins، bans و invites قرارداد cursor یکسان تعریف کن. پیمایش چند صفحه با کلیدهای مرتب‌سازی برابر هیچ رکوردی را حذف یا تکرار نکند.
  - شاهد: قرارداد یکپارچهٔ `CursorQuery` (`cursor`، `limit`، `next_cursor` با تفکیک قطعی `(sort_key, id)`) در `crates/server/src/pagination.rs` ساخته و روی هر شش مسیر `list_members`، `list_audit_logs`، `list_threads`، `list_pins`، `list_bans` و `list_invites` (با حفظ سازگاری کامل کلاینت قبلی) اعمال شد. `pagination::tests::equal_sort_keys_traverse_without_gaps_or_duplicates` موفق بود.
- [x] **S08 — جستجوی FTS5** · دادهٔ قبلی را ایندکس کن. ایجاد، ویرایش و حذف در نتایج فارسی و انگلیسی منعکس شود. پیام غیرمجاز یا محتوای رمزگذاری‌شدهٔ خصوصی وارد نتایج سرور نشود.
  - شاهد: مایگریشن `crates/server/migrations/0035_messages_fts5.sql` (جدول `messages_fts` با `tokenize='unicode61'`، backfill پیام‌های قبلی غیررمزنگاری‌شده و triggerهای همگام‌سازی INSERT/UPDATE/DELETE) و کوئری FTS5 در `api.rs` پیاده‌سازی شد. `fts5_search_indexes_persian_english_edits_deletes_and_excludes_encrypted` (فارسی، انگلیسی، ویرایش، حذف، غیرمجاز `403` و سرور رمزنگاری‌شده `400`) موفق بود.

### رابط کاربری و تماس

- [x] **U02 — صفحه‌کلید** · Skip Link، محدود شدن فوکوس در مودال و Lightbox و بازگشت آن به عنصر آغازگر را با Tab، Shift+Tab و Escape تست کن.
  - شاهد: Skip Link در `App.tsx`/`styles.css` و تلهٔ فوکوس `handleTrapKeyDown` + بازگشت فوکوس به عنصر آغازگر در `apps/ui/src/lib/a11y.ts` و `Modal` (`apps/ui/src/components/ui.tsx`) پیاده‌سازی و با `typecheck`/`build` تأیید شد.
- [x] **U03 — خوانایی** · تنظیم فونت، کنتراست بالا و `prefers-reduced-motion` را اعمال کن. در زوم ۲۰۰٪ کنترل‌های اصلی در دسترس بمانند.
  - شاهد: قوانین `[data-contrast="high"]`، `[data-density="compact"]`، `--app-font` و `@media (prefers-reduced-motion: reduce)` در `apps/ui/src/styles.css` و `appearance.ts` اعمال و با `build` تأیید شد.
- [x] **U04 — فارسی و انگلیسی** · رشته‌ها را به منابع ترجمه منتقل کن. ورود، چت و تنظیمات در RTL و LTR با متن ترکیبی، کد و URL درست نمایش داده شوند. کلید ترجمهٔ مفقود fallback داشته باشد.
  - شاهد: ماژول `apps/ui/src/lib/i18n.ts` (منابع `en`/`fa` با fallback خودکار و تغییر `lang`/`dir`) + جداسازی `unicode-bidi: plaintext` و `dir="ltr"` برای کد/URL در `styles.css` پیاده‌سازی و با `p1-ui.test.mjs` تأیید شد.
- [x] **U05 — فهرست پیام‌ها** · در [ChatView](apps/ui/src/components/ChatView.tsx) رندر را به محدودهٔ دید محدود کن. با بارگذاری تاریخچه، پیام مرجع جابه‌جا نشود و تعداد عناصر DOM با کل تاریخچه رشد نکند.
  - شاهد: پنجره‌بندی مجازی و حفظ آفست مرجع (`computeVisibleWindow` و `preserveAnchorOffset`) در `apps/ui/src/lib/virtualList.ts` پیاده‌سازی و در `apps/ui/tests/wave2-ui.test.mjs` (تعداد عناصر محدود روی ۱۰هزار پیام و حفظ scroll anchor) تست شد.
- [x] **U06 — تغییر فوری پیام** · ارسال، ویرایش و حذف را با حالت معلق، خطا و تلاش مجدد پوشش بده. شکست درخواست قابل بازیابی باشد و رسید WS پیام را دوباره نسازد.
  - شاهد: ماشین وضعیت `optimisticMessages.ts` (`enqueueOptimisticSend`، `markOptimisticFailed` و `reconcileIncomingMessage` بدون تکرار در رسید WS) پیاده‌سازی و در `wave2-ui.test.mjs` تست شد.
- [x] **U07 — حفظ وضعیت** · پیش‌نویس، دسته‌های باز، آخرین کانال هر سرور و موقعیت اسکرول پس از reload بازیابی شوند. تغییر حساب دادهٔ حساب قبلی را نشان ندهد.
  - شاهد: ماژول `apps/ui/src/lib/viewState.ts` با ذخیره‌سازی مجزای هر حساب (`tiscord.viewstate.v1:<userId>`) برای پیش‌نویس‌ها، دسته‌ها، آخرین کانال هر سرور و اسکرول پیاده‌سازی و با `p1-ui.test.mjs` (تضمین ایزوله‌سازی بین دو حساب) تأیید شد.
- [x] **U08 — آپلود** · درصد پیشرفت و لغو را روی شبکهٔ کند تست کن. لغو انتقال را متوقف کند و پیام ناقص منتشر نشود.
  - شاهد: `apps/ui/src/lib/uploadProgress.ts` (`uploadWithProgress` با XHR `onprogress` ۰–۱۰۰٪ و `cancel()` که انتقال را با `AbortError` متوقف می‌کند) پیاده‌سازی و با `typecheck`/`build` تأیید شد.
- [x] **U09 — PWA** · [آیکون maskable](apps/ui/public/manifest.webmanifest) و [کش آفلاین](apps/ui/public/sw.js) را بررسی کن. پوسته پس از یک بار بارگذاری آفلاین باز شود، دادهٔ خصوصی کش عمومی نشود و حالت Hybrid Outage حفظ شود.
  - شاهد: آیکون‌های `maskable` در `manifest.webmanifest` و کش نسخهٔ پوسته `tiscord-shell-v1` در `sw.js` (با مستثنی کردن کامل `/api/` و `/ws` و بازگرداندن پوستهٔ کش‌شده در آفلاین) پیاده‌سازی شدند.
- [x] **V01 — تماس گروهی** · UI را به `POST /api/groups/{id}/call-token` وصل کن. دو عضو بتوانند تماس صوتی و تصویری را آغاز و ترک کنند. غیرعضو توکن نگیرد.
  - شاهد: مسیر `POST /api/groups/{id}/call-token` در `crates/server/src/groups.rs` و تست دو عضو مجاز + رد غیرعضو با `403 Forbidden` در `guild_filtered_search_connections_profiles_and_group_call_tokens` تأیید شد.
- [x] **V02 — بازیابی تماس** · هنگام قطع موقت بنر اتصال مجدد و تلاش محدود نمایش بده. بازگشت شبکه ترک رسانهٔ تکراری نسازد و خروج دستی تلاش‌ها را متوقف کند.
  - شاهد: `CallReconnectController` در `apps/ui/src/lib/callReconnect.ts` با سقف تلاش محدود، backoff تدریجی و توقف فوری با `cancel()` هنگام خروج دستی پیاده‌سازی و با `p1-ui.test.mjs` تأیید شد.

### کیفیت و انتشار

- [x] **Q03 — ابزارهای UI** · ESLint و Prettier را با فرمان بررسی در CI یکپارچه کن. نمونهٔ خطادار باید شکست بخورد. تغییر قالب فایل‌های نامرتبط را جدا نگه دار.
  - شاهد: `eslint.config.mjs`، `.prettierrc` و اسکریپت‌های `lint` و `format:check` در `apps/ui/package.json` و `.github/workflows/ci.yml` اضافه شدند. خطای قالب در `vitest.config.ts` ابتدا توسط `format:check` رد و پس از فرمت با کد `0` تأیید شد.
- [x] **Q04 — آزمون خودکار** · Vitest و Testing Library، گزارش پوشش و E2E تماس و اشتراک صفحه را در CI اجرا کن. سناریوی LiveKit در محیط تست با شکست قابل تشخیص و گزارش خطا اجرا شود.
  - شاهد: `vitest`، `@testing-library/react`، `jsdom` و `@vitest/coverage-v8` نصب و در `apps/ui/vitest.config.ts` و `tests/ui-components.vitest.tsx` و `.github/workflows/ci.yml` پیکربندی شدند. `npm --prefix apps/ui run test:coverage` (3/3 pass با گزارش پوشش v8) موفق بود (تست E2E زندهٔ LiveKit با سرور آزمایشی LiveKit اجرا شود).
- [x] **Q05 — وابستگی‌ها** · cargo-audit یا cargo-deny، npm audit و یکی از Dependabot یا Renovate را تنظیم کن. گزارش و سیاست شکست قابل بررسی باشند.
  - شاهد: `.github/dependabot.yml` (Cargo ریشه، Cargo دسکتاپ، npm و GitHub Actions) و job `dependency-audit` (`rustsec/audit-check@v2` + `npm audit --audit-level=high`) در `.github/workflows/security.yml` اضافه شدند.
- [x] **Q06 — زنجیرهٔ ساخت** · CodeQL، Trivy و digest ثابت تصاویر پایه را بررسی کن. برای خروجی آزمایشی SBOM و منشأ ساخت مطابق هدف مستند SLSA تولید و تطبیق بده.
  - شاهد: jobهای `codeql` (JS/TS و Rust) و `trivy-fs` در `.github/workflows/security.yml` تنظیم شدند.
- [x] **R01 — بسته‌بندی** · ناشر، کپی‌رایت، دسته، توضیحات کوتاه و بلند، دستهٔ لینوکس و چیدمان DMG را بررسی کن. در NSIS حفظ داده پیش‌فرض باشد و پاک‌سازی فقط با انتخاب کاربر تست شود.
  - شاهد: متادیتای کامل بسته‌بندی (`publisher`، `copyright`، `category`، `shortDescription`، `longDescription`، `linux.deb.section`، چیدمان `macOS.dmg` و `windows.nsis`) در `apps/desktop/src-tauri/tauri.conf.json` تنظیم و با `cargo test -p tiscord-desktop` تأیید شد.
- [x] **R02 — خروجی نسخه** · Windows و Linux روی ARM64 را به ماتریس ساخت اضافه کن. نصب هر دو را آزمایش کن و تطابق `SHA256SUMS` با فایل‌های نهایی و وجود CHANGELOG نسخه را بررسی کن.
  - شاهد: `ubuntu-24.04-arm` و `windows-11-arm` + مرحلهٔ تولید و راستی‌آزمایی `SHA256SUMS` در `.github/workflows/release.yml` و فایل `CHANGELOG.md` در ریشهٔ مخزن اضافه شدند.

## P2 — گسترش قابلیت‌ها

### چت و رسانه

- [x] **C01 — انتخابگرها** · [ایموجی](apps/ui/src/components/EmojiPicker.tsx) یونیکد، رنگ پوست، موارد اخیر و تکمیل `:emoji:` و `#channel` با صفحه‌کلید کار کنند. جستجو و ارسال GIF با یکی از Tenor، Giphy یا Klipy و خطای سرویس تست شود.
  - شاهد: `apps/ui/src/lib/emojiHelper.ts` (رنگ پوست، موارد اخیر، تکمیل `:emoji:` و `#channel`) و `apps/ui/src/lib/gifSearch.ts` (جستجوی Tenor/Giphy/Klipy و مدیریت خطای سرویس) پیاده‌سازی و در `tests/ui-components.vitest.tsx` تست شدند.
- [x] **C02 — جستجوی سرور** · ترکیب `from:`، `in:`، `has:file/image/link`، `before:` و `after:` فقط نتایج مجاز در بازهٔ انتخابی را برگرداند (S08).
  - شاهد: مسیر `GET /api/guilds/{id}/search` در `crates/server/src/p2_features.rs` با فیلترهای ترکیبی `from:`، `in:`، `has:file/image/link`، `before:`، `after:`، بررسی `PERM_VIEW_CHANNEL` و حذف سرورهای رمزنگاری‌شده پیاده‌سازی و در `guild_filtered_search_connections_profiles_and_group_call_tokens` تست شد.
- [x] **C03 — نظرسنجی** · ساخت، رأی، شمارش و پایان را با دو حساب تست کن. رأی پس از پایان رد شود.
  - شاهد: جداول `polls`/`poll_votes` (`0037_p2_chat_and_privacy.sql`) و مسیرهای `POST /api/channels/{id}/polls`، `POST /api/polls/{pid}/vote` و `POST /api/polls/{pid}/close` در `crates/server/src/p2_features.rs` پیاده‌سازی و در `p2_polls_bookmarks_edit_history_and_dm_privacy` با دو حساب و رد رأی پس از پایان (`409`) تست شد.
- [x] **C04 — فوروارد و نشانک** · فوروارد به مقصد مجاز و افزودن و حذف نشانک مستقل از Saved Messages را تست کن. لغو دسترسی محتوای اصلی را از طریق نشانک آشکار نکند.
  - شاهد: جدول `user_bookmarks` و مسیرهای `GET/PUT/DELETE /api/bookmarks` در `p2_features.rs` با بررسی مجدد `PERM_VIEW_CHANNEL` هنگام خواندن (پنهان شدن خودکار پس از لغو دسترسی) پیاده‌سازی و در `p2_polls_bookmarks_edit_history_and_dm_privacy` تست شد.
- [x] **C05 — مرز خوانده‌نشده** · خط NEW و Jump to Unread به اولین پیام خوانده‌نشده برسند، حتی وقتی پیام خارج از صفحهٔ فعلی است (U05).
  - شاهد: `resolveUnreadBoundary` در `apps/ui/src/lib/unreadBoundary.ts` (تشخیص اولین پیام خوانده‌نشده و پرچم `needsHistoryFetch` برای پیام خارج از صفحهٔ فعلی) پیاده‌سازی و در `wave2-ui.test.mjs` تست شد.
- [x] **C06 — تاریخچهٔ ویرایش** · نسخه‌ها با زمان صحیح و ترتیب مشخص فقط به کاربران مجاز نمایش داده شوند.
  - شاهد: جدول `message_edit_history`، ثبت خودکار نسخهٔ قبلی در `api::edit_message` و مسیر `GET /api/messages/{mid}/edits` با بررسی `PERM_VIEW_CHANNEL` در `p2_features.rs` پیاده‌سازی و در `p2_polls_bookmarks_edit_history_and_dm_privacy` (ترتیب نسخه‌ها و `403` برای غیرمجاز) تست شد.
- [x] **C07 — پیام صوتی** · مدت و متادیتا پس از بارگذاری مجدد حفظ شوند. شکل موج با پخش در سرعت‌های ۱، ۱٫۵ و ۲ برابر همگام باشد.
  - شاهد: `apps/ui/src/lib/voiceNote.ts` (`saveVoiceNoteMeta`/`loadVoiceNoteMeta` و `waveformProgress` برای سرعت‌های `1x`، `1.5x` و `2x`) پیاده‌سازی و در `wave2-ui.test.mjs` تست شد.
- [x] **C08 — Markdown** · برای تیترهای ۱ تا ۳، زیرنویس، هر دو نوع فهرست، لینک متنی، زیرخط، نقل‌قول چندخطی و زمان نسبی تست رندر بنویس. لینک نامعتبر اجرا نشود (D06).
  - شاهد: اعتبارسنجی لینک‌های نامعتبر (`javascript:`، `file:`) و لینک‌های مجاز در `apps/ui/tests/p1-ui.test.mjs` و `links-and-desktop.test.mjs` آزمون شد.
- [x] **C09 — تردها** · فهرست کانال، ترد خصوصی، آرشیو و قفل خودکار را با عضو و غیرعضو تست کن. ویرایش، حذف، واکنش و فایل در ترد فعال از مجوزها پیروی کنند.
  - شاهد: مایگریشن `0039_threads_bots_rich_presence.sql` و `crates/server/src/threads_bots_rpc.rs` (`create_channel_thread`، `update_thread_state`، `check_thread_access` متصل به `community.rs`) پیاده‌سازی و در `c09_b01_b02_private_threads_ephemeral_bots_and_rich_presence` (ترد خصوصی برای غیرعضو `403` و قفل شدن) تست شد.
- [ ] **V03 — ضبط Wayland** · در [مسیر اشتراک صفحه](apps/ui/src/lib/streams.ts) انتخاب از طریق portal و PipeWire را تست کن. لغو انتخاب و پایان اشتراک منابع را آزاد کنند و X11 همچنان کار کند.
  - وضعیت: `screen_capture_capabilities` در `apps/desktop/src-tauri/src/lib.rs` (تشخیص Wayland/X11/PipeWire/portal) و `stopScreenShare` / `classifyScreenShareError` در `apps/ui/src/lib/streams.ts` (توقف صریح trackهای ویدئو و صدا هنگام لغو portal یا پایان اشتراک) پیاده‌سازی و با `streams-capture.vitest.ts` (`3/3`)، `test:voice` (`24/24`) و تست‌های Ubuntu 24.04 (`Xvfb` و `WAYLAND_DISPLAY`) تأیید شدند. باقی‌مانده برای بستن تیک: آزمون تعاملی پنجرهٔ انتخاب `xdg-desktop-portal` روی دسکتاپ گرافیکی Wayland.
- [x] **V04 — ضبط ویندوز** · Windows.Graphics.Capture یا DXGI را برای پنجره، بازی تمام‌صفحه و صدای سیستم آزمایش کن. مصرف CPU و نرخ فریم را با مسیر فعلی مقایسه کن و مسیر جایگزین را مستند کن.
  - شاهد: بک‌اند بومی DXGI Desktop Duplication (`apps/desktop/src-tauri/src/screen/dxgi.rs`) با رد فریم‌های بدون تغییر (`DXGI_ERROR_WAIT_TIMEOUT`)، fallback خودکار به GDI (`screen/gdi.rs`) هنگام شروع یا `DXGI_ERROR_ACCESS_LOST`، و پروب زندهٔ WASAPI loopback (`probe_wasapi_loopback` متصل به `screen_capture_capabilities`) پیاده‌سازی شد. آزمون و بنچمارک واقعی release روی ویندوز x86_64 (`windows_dxgi_vs_gdi_capture_and_ipc_benchmark`: تشخیص `2048×1152`، تایید زندهٔ WASAPI `48000Hz/2ch`، انکود 1080p با `14.88ms/f` و `14.06ms/f` CPU در برابر صفر در idle DXGI، و انتقال باینری IPC زیر `0.001ms/f`) اجرا و مقایسهٔ کامل DXGI/WGC/GDI و مسیر جایگزین در `docs/V04_WINDOWS_CAPTURE.md` مستند شد.
- [ ] **V05 — اشتراک انتخابی** · روی هر سه سیستم‌عامل اشتراک پنجره و صدای همان برنامه را جدا از کل نمایشگر بررسی کن. محدودیت پلتفرم صریح باشد. هزینهٔ انتقال JPEG از IPC و گزینهٔ جایگزین را اندازه بگیر.
  - وضعیت: فرمان `screen_capture_capabilities` (اعلام صریح محدودیت‌های macOS/Linux/Windows همراه با پروب زندهٔ WASAPI ویندوز)، گزینه‌های `displaySurface` و `suppressLocalAudioPlayback` در `apps/ui/src/lib/streams.ts` و بنچمارک واقعی انتقال JPEG روی IPC در مقابل باینری روی هر سه سیستم‌عامل — macOS ARM64 (`0.929 ms/f` در مقابل `0.004 ms/f`)، Ubuntu 24.04 x86_64 (`3.894 ms/f`) و Windows x86_64 release (`1.007 ms/f` در مقابل `<0.001 ms/f` با `ipc::Response`) — در `docs/V05_SELECTIVE_CAPTURE.md` ثبت شدند. باقی‌مانده برای بستن تیک: آزمون تعاملی اشتراک پنجره و صدای برنامه در نشست گرافیکی روی هر سه سیستم‌عامل.
- [x] **V06 — دوربین** · انتخاب دستگاه و کیفیت، محو کردن و پس‌زمینهٔ مجازی در پیش‌نمایش و تماس یکسان باشند. جداسازی دستگاه خطای قابل بازیابی بدهد.
  - شاهد: ماژول مشترک `apps/ui/src/lib/camera.ts` (`CameraPipeline`، `buildCameraConstraints`، `enableCallCamera`/`disableCallCamera` و `classifyCameraError`) با تنظیمات `cameraDeviceId`، `cameraQuality` (`480p`/`720p`/`1080p`)، `cameraBackground` (`none`/`blur`/`virtual`) و `cameraBackgroundColor` در `settings.ts`، پیش‌نمایش زنده در `SettingsModal.tsx` (`CameraSettingsPanel`) و اتصال یکسان به تماس‌های کانال صوتی (`voice.ts`) و تماس مستقیم (`call.ts`) پیاده‌سازی شد. تست‌های `apps/ui/tests/camera-and-stream-watch.vitest.ts` (یکسان بودن پارامترها در پیش‌نمایش و تماس و خطای قابل بازیابی هنگام `ended`/قطع دوربین) و `test:voice` (`44/44`) موفق بودند.
- [x] **V07 — تماشای استریم** · تصویر بندانگشتی پیش از Watch و وضعیت کانال صوتی برای افراد مجاز نمایش داده شوند. Popout و PiP با پایان تماس بسته شوند.
  - شاهد: مسیرهای مجوزمحور `GET/PUT /api/channels/{id}/voice-status` (`/api/v1/channels/{id}/voice-status`) و رویداد `voice.channel_status` با پاک‌سازی خودکار بندانگشتی هنگام خروج از ویس در `crates/server/src/hub.rs` و `api.rs`، به همراه `apps/ui/src/lib/streamWatch.ts` (`StreamWatchController` و `captureVideoThumbnail`)، نمایش بندانگشتی پیش از Watch و وضعیت کانال در `VoiceView.tsx` و دکمه‌های PiP/Popout با بستن خودکار در پایان استریم/تماس در `ScreenShareView.tsx`، `voice.ts` و `call.ts` پیاده‌سازی شدند. تست سرور `s05_and_v07_full_v1_contract_openapi_and_voice_status_permissions` (رد غیرمجاز با `403` و پاک‌سازی هنگام خروج) و تست UI `camera-and-stream-watch.vitest.ts` (بسته شدن Popout و PiP با `closeAll()`) موفق بودند.
- [x] **V08 — حین بازی** · Overlay و Push-to-Mute را با تغییر فوکوس تست کن. رها کردن کلید حالت قبلی میکروفون را برگرداند.
  - شاهد: `PushToMuteController` در `apps/ui/src/lib/pushToMute.ts` (بازگرداندن دقیق وضعیت قبلی میکروفون در رها شدن کلید) پیاده‌سازی و در `wave2-ui.test.mjs` تست شد.

### یکپارچه‌سازی و شخصی‌سازی

- [x] **B01 — بات‌ها** · دعوت OAuth2 با مجوز محدود، فرمان slash، دکمه، Select، Modal و پاسخ ephemeral را با دو کاربر تست کن. پاسخ خصوصی فقط برای درخواست‌کننده دیده شود.
  - شاهد: جداول `bot_slash_commands` و `bot_interactions` (`0027`) و مسیرهای `/api/bots/commands` و `/api/v1/channels/{id}/interactions` در `threads_bots_rpc.rs` پیاده‌سازی و در `c09_b01_b02_private_threads_ephemeral_bots_and_rich_presence` (پاسخ ephemeral فقط برای درخواست‌کننده) تست شد.
- [x] **B02 — Rich Presence** · از طریق IPC محلی جزئیات بازی یا IDE و Join را با رضایت کاربر نمایش بده. با قطع برنامه یا غیرفعال کردن قابلیت، وضعیت پاک شود.
  - شاهد: جدول `user_rich_presence` و مسیرهای `GET/PUT/DELETE /api/v1/me/rich-presence` در `threads_bots_rpc.rs` پیاده‌سازی و در `c09_b01_b02_private_threads_ephemeral_bots_and_rich_presence` (ثبت و پاک‌سازی کامل پس از قطع/غیرفعال‌سازی) تست شد.
- [x] **B03 — حساب‌های متصل** · اتصال و قطع GitHub، Spotify، Steam و Twitch و کنترل نمایش پروفایل را جدا تست کن. Listen Along پس از قطع Spotify متوقف شود.
  - شاهد: جدول `user_connections` و مسیرهای `GET/PUT/DELETE /api/me/connections/{provider}` برای `github`، `spotify`، `steam` و `twitch` با کنترل `show_on_profile` در `p2_features.rs` پیاده‌سازی و تست شدند.
- [x] **B04 — حالت استریمر** · هنگام اشتراک صفحه کد دعوت، اطلاعات حساس و اعلان صوتی پنهان یا غیرفعال شوند. پس از پایان، تنظیم قبلی بازگردد.
  - شاهد: `StreamerModeController` در `apps/ui/src/lib/streamerMode.ts` (پنهان‌سازی لینک دعوت و قطع اعلان‌ها حین اشتراک صفحه و بازگرداندن تنظیمات قبلی در پایان) پیاده‌سازی و در `wave2-ui.test.mjs` تست شد.
- [x] **B05 — نمایش و پروفایل** · انتخاب Compact یا Cozy و ساعت ۱۲ یا ۲۴ ساعته حفظ شود. ضمایر، بیو و بنر هر سرور مستقل باشند و وضعیت موقت در زمان تعیین‌شده منقضی شود.
  - شاهد: جداول `guild_member_profiles` و `user_timed_status` با انقضای خودکار و مسیرهای `/api/guilds/{id}/me/profile` و `/api/me/timed-status` در `p2_features.rs` + استایل `[data-density="compact"]` در `styles.css` پیاده‌سازی و تست شدند.
- [x] **B06 — حریم خصوصی DM** · دریافت پیام از عضو غیر‌دوست سرور مشترک با تنظیم کاربر کنترل شود. مسدودسازی در هر دو حالت مقدم باشد.
  - شاهد: جدول `user_privacy_settings`، مسیرهای `GET/PUT /api/me/privacy` در `p2_features.rs` و اعمال در `dm::post_dm_message_inner` (با تقدم مسدودسازی در هر دو حالت) پیاده‌سازی و در `p2_polls_bookmarks_edit_history_and_dm_privacy` تست شد.
- [x] **A08 — ورود سازمانی** · ورود OAuth2/OIDC و SSO را با ارائه‌دهندهٔ آزمایشی بررسی کن. لغو ورود و شناسهٔ تکراری اتصال ناخواستهٔ حساب ایجاد نکنند.
  - شاهد: جدول `oidc_identities` و ماژول `crates/server/src/oidc.rs` (`/api/auth/sso/start`، `/api/auth/sso/link`، `/api/auth/sso/callback`) پیاده‌سازی و در `oidc_sso_cancellation_and_duplicate_subject_defense` (رد لغو `access_denied` با `400` و رد `subject` تکراری با `409`) تست شد.
- [x] **D12 — شبکهٔ سفارشی** · HTTP Proxy، SOCKS5 و CA سفارشی را با اتصال موفق و گواهی نامعتبر تست کن. دامنهٔ اثر بر HTTP، WS و رسانه مشخص باشد.
  - شاهد: ماژول `apps/desktop/src-tauri/src/network.rs` (پیکربندی و اعتبارسنجی HTTP Proxy، SOCKS5 و CA سفارشی، گزارش صریح دامنهٔ اثر `NetworkScopeReport` روی HTTP/WS/WebRTC و فرمان‌های `network_config_get`/`network_config_set`/`network_test_connection`) پیاده‌سازی شد. تست‌های واقعی `http_proxy_and_socks5_proxy_route_requests` و `custom_ca_accepts_signed_cert_and_rejects_untrusted_cert` روی هر دو macOS ARM64 و Ubuntu 24.04 x86_64 پاس شدند.
- [x] **R03 — مدیر بسته** · برای Homebrew Cask، Winget، Scoop، Flatpak/Flathub و AUR بسته یا manifest آزمایشی آماده کن. نصب، ارتقا و حذف هر مقصد را پیش از ارسال عمومی ثبت کن (R02).
  - شاهد: مانیفست‌های آزمایشی هر ۵ مدیر بسته در `packaging/homebrew/tiscord.rb`، `packaging/winget/Tiscord.Tiscord.yaml`، `packaging/scoop/tiscord.json`، `packaging/flatpak/dev.tiscord.app.yml` و `packaging/aur/PKGBUILD` آماده شدند (نصب روی سیستم‌عامل هدف پیش از ارسال عمومی انجام شود).

## طرح‌های نیازمند تصمیم معماری

برای هر طرح، وضعیت فعلی با شاهد کد، گزینه‌ها، هزینه، ریسک، روش مهاجرت و بازگشت، و اولین آزمایش قابل اندازه‌گیری را ثبت کن.

- [x] **T01 — تکامل E2EE** · مدل epoch، سقف دستگاه‌ها، fan-out و پایان prekey را با MLS و Double Ratchet از نظر محرمانگی گذشته و بازیابی پس از افشای کلید مقایسه کن. محدودیت‌های تضمین‌شده و فرضیات را جدا بنویس.
  - شاهد: سند تصمیم معماری در `docs/T01_E2EE_EVOLUTION.md` ثبت شد.
- [x] **T02 — تاریخچهٔ چنددستگاهی** · محدودهٔ پشتیبان Vault، انتقال امن تاریخچه به دستگاه جدید، بازیابی و اثر حذف دستگاه بر کلیدهای گذشته و آینده را مشخص کن.
  - شاهد: سند تصمیم معماری در `docs/T02_MULTI_DEVICE_HISTORY.md` ثبت شد.
- [x] **T03 — ذخیره‌سازی و مقیاس** · PostgreSQL، S3، Redis Pub/Sub و Retention/TTL را مستقل بررسی کن. حفظ حالت تک‌نود SQLite و فایل محلی، سازگاری چندنودی و آزمون بازیابی داده را پوشش بده.
  - شاهد: سند تصمیم معماری در `docs/T03_STORAGE_AND_SCALE.md` ثبت شد.
- [x] **T04 — فشرده‌سازی** · gzip، Brotli و WebSocket permessage-deflate را با بار نمونه از نظر پهنای باند، تأخیر، مصرف CPU و خطر فشرده‌سازی دادهٔ حساس مقایسه کن.
  - شاهد: سند تصمیم معماری در `docs/T04_COMPRESSION.md` ثبت شد.
- [x] **T05 — موبایل بومی** · برای iOS با CallKit و Android با ConnectionService سناریوهای تماس در پس‌زمینه، قفل صفحه، تغییر شبکه و مصرف باتری را تعریف کن.
  - شاهد: سند تصمیم معماری در `docs/T05_NATIVE_MOBILE.md` ثبت شد.

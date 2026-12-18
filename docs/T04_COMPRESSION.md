# T04 — فشرده‌سازی (gzip، Brotli و WebSocket permessage-deflate)

## ۱. وضعیت فعلی (با شاهد کد)
- در [crates/server/src/main.rs](../crates/server/src/main.rs) هیچ لایهٔ فشرده‌سازی HTTP (`CompressionLayer`) فعال نیست و WebSocket در [crates/server/src/api.rs](../crates/server/src/api.rs) از دو فرمت `Json` و `MsgPack` (فشرده‌تر از JSON) بدون `permessage-deflate` استفاده می‌کند.
- در استقرار TLS با [deploy/Caddyfile](../deploy/Caddyfile)، Caddy می‌تواند فشرده‌سازی را در لایهٔ reverse proxy انجام دهد اما به‌طور پیش‌فرض `encode` تنظیم نشده است.

## ۲. مقایسهٔ گزینه‌ها

| روش | کاهش پهنای باند (تخمینی) | مصرف CPU / RAM | ریسک امنیتی (BREACH / CRIME) |
|---|---|---|---|
| **Brotli (از پیش فشرده برای Asset استاتیک UI)** | ۶۵–۷۵٪ روی JS/CSS | تقریباً صفر در زمان اجرا | **بدون ریسک** (فایل‌های عمومی استاتیک) |
| **gzip / Brotli پویا روی API JSON** | ۵۰–۷۰٪ روی فهرست پیام‌ها | متوسط (سطح ۴–۵) | **ریسک BREACH** اگر دادهٔ حساس (توکن/راز) با ورودی کاربر در یک پاسخ فشرده شود |
| **WS `permessage-deflate`** | ۳۰–۵۰٪ روی JSON، <۱۰٪ روی MsgPack | بالا (~64–256 KB RAM به ازای هر اتصال!) | ریسک side-channel روی پیام‌های رمزنگاری‌نشده؛ بی‌فایده روی ciphertext E2EE |

## ۳. تصمیم پیشنهادی، مهاجرت و بازگشت
- **توصیه**:
  1. فعال‌سازی پیش‌فشرده‌سازی Brotli/gzip برای فایل‌های استاتیک `apps/ui/dist` (بیشترین سود با صفر ریسک امنیتی و CPU).
  2. عدم فعال‌سازی `permessage-deflate` روی WebSocket (چون MsgPack از قبل موجود است و ciphertext E2EE فشرده‌پذیر نیست، در حالی که RAM هر اتصال را به‌شدت افزایش می‌دهد).
  3. در صورت فعال‌سازی gzip روی API غیررمزنگاری‌شده، استثنا کردن مسیرهای احراز هویت (`/api/auth/*`, `/api/me/vault`) برای جلوگیری از BREACH.
- **بازگشت**: کنترل کامل از طریق هدر/تنظیم proxy یا feature flag بدون تغییر پروتکل کلاینت.

## ۴. اولین آزمایش قابل اندازه‌گیری
- مقایسهٔ حجم انتقال، p95 latency و مصرف CPU روی نمونهٔ `GET /api/channels/{id}/messages?limit=50` و بارگذاری اولیهٔ `apps/ui/dist` با و بدون Brotli استاتیک و مقایسهٔ JSON در برابر MsgPack در WebSocket.

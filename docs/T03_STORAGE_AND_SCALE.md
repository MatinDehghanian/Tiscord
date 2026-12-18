# T03 — ذخیره‌سازی و مقیاس (SQLite/Local در برابر PostgreSQL/S3/Redis)

## ۱. وضعیت فعلی (با شاهد کد)
- **دیتابیس**: `sqlx::SqlitePool` با WAL و ۲۵ مایگریشن در [crates/server/src/main.rs](../crates/server/src/main.rs) و [crates/server/migrations/](../crates/server/migrations/).
- **فایل‌ها**: ذخیره‌سازی CAS محلی زیر `TISCORD_UPLOAD_DIR` در [crates/server/src/uploads.rs](../crates/server/src/uploads.rs).
- **Realtime Fan-Out**: `Hub` کاملاً درون‌حافظه‌ای (in-memory) در [crates/server/src/hub.rs](../crates/server/src/hub.rs).
- **محدودیت مقیاس**: عالی برای استقرار تک‌نود sovereign (نصب تک‌باینری با صفر وابستگی)، اما برای چند replica پشت Load Balancer، `Hub` درون‌حافظه‌ای و فایل‌های محلی بین replicaها همگام نیستند.

## ۲. بررسی مستقل هر مؤلفه
1. **PostgreSQL**: مناسب برای > 5000 کاربر هم‌زمان یا نیاز به چند replica نوشتن. هزینه: نیاز به دوگانه کردن کوئری‌های SQLite-specific (`rowid`، `FTS5` → `tsvector`). توصیه: حفظ SQLite به‌عنوان پیش‌فرض تک‌نود و معرفی trait `StorageBackend` فقط در صورت عبور از سقف تک‌نود.
2. **S3-Compatible Object Storage**: جداسازی `BlobStore` (`LocalFsStore` پیش‌فرض + `S3Store` اختیاری) در `uploads.rs` با کمترین ریسک؛ مناسب برای فایل‌های بزرگ و CDN بدون تغییر دیتابیس.
3. **Redis Pub/Sub**: فقط زمانی لازم است که بیش از یک فرایند `tiscord-server` روی یک نود اجرا شود تا `Hub::send` و `presence`/`voice` بین replicaها پخش شوند.
4. **Retention / TTL**: پاک‌سازی زمان‌بندی‌شدهٔ `audit_logs`، `user_sessions` لغوشده، `messages` منقضی و فایل‌های یتیم (توسعهٔ `spawn_orphan_reaper` موجود در `uploads.rs`).

## ۳. هزینه، ریسک، مهاجرت و بازگشت
- **اصل کلیدی**: استقرار تک‌نود SQLite + فایل محلی **باید همواره بدون تنظیم اضافه کار کند**.
- **مهاجرت و بازگشت**: پیاده‌سازی `BlobStore` و `EventBus` پشت trait با انتخاب از طریق env (`TISCORD_STORAGE_BACKEND=local|s3`، `TISCORD_EVENT_BUS=memory|redis`)؛ بازگشت با برگرداندن env به `local`/`memory` بدون تغییر اسکیما.

## ۴. اولین آزمایش قابل اندازه‌گیری
- اجرای تست بار نوشتن پیام و آپلود فایل روی SQLite WAL (هدف: اندازه‌گیری p95 latency در ۵۰۰ پیام/ثانیه و بررسی آستانهٔ `SQLITE_BUSY`) و آزمون بازیابی بکاپ (`sqlite3 .backup` + restore + بررسی `/readyz`).

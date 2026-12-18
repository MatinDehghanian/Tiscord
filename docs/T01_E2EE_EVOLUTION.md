# T01 — تکامل E2EE (مقایسهٔ مدل Epoch فعلی با MLS و Double Ratchet)

## ۱. وضعیت فعلی (با شاهد کد)
- **کریپتوگرافی پایه**: [crates/crypto/src/lib.rs](../crates/crypto/src/lib.rs) از X-Wing (`ML-KEM-768 + X25519`)، `AES-256-GCM`، `Ed25519` و `HKDF-SHA256` استفاده می‌کند.
- **مدل گروهی فعلی**: در [crates/server/src/e2ee.rs](../crates/server/src/e2ee.rs) و [apps/ui/src/lib/crypto/e2eeManager.ts](../apps/ui/src/lib/crypto/e2eeManager.ts) هر کانال/گروه رمزنگاری‌شده یک `epoch` خطی دارد که هنگام عضویت/لغو دستگاه یا هر ۵۰ پیام (auto-ratchet) کلید جدید تولید و با X-Wing برای تک‌تک دستگاه‌های پذیرفته‌شده (`fan-out` خطی $O(N)$) بسته‌بندی (`wrapped_secret`) می‌شود.
- **Prekey / KeyPackage**: مصرف تک‌بارهٔ `pq_key_packages` هنگام commit و حذف محلی کلید پس از unwrap ([apps/ui/tests/protocol.test.mjs](../apps/ui/tests/protocol.test.mjs#L230-L231)).
- **محدودیت‌های فعلی**: هزینهٔ commit به‌صورت خطی $O(N)$ با تعداد دستگاه‌ها رشد می‌کند (سقف سخت‌کدشدهٔ سمت سرور `1000` دستگاه در [crates/server/src/e2ee.rs](../crates/server/src/e2ee.rs#L934) و سقف عملی چند ده تا چند صد دستگاه)، و اگر دستگاهی برای مدت طولانی آفلاین باشد و `pq_key_packages` آن تمام شود، commit جدید تا زمان شارژ مجدد با کلید identity/last-resort با کاهش Forward Secrecy مواجه می‌شود.

## ۲. گزینه‌ها و مقایسه

| معیار | مدل Epoch فعلی (X-Wing Fan-Out) | MLS (RFC 9420 + PQ TreeKEM) | Double Ratchet (Pairwise / Sender Keys) |
|---|---|---|---|
| **محرمانگی گذشته (Forward Secrecy)** | در سطح Epoch (هر ۵۰ پیام یا تغییر عضویت) | در سطح Epoch + درخت Ratchet کلید پیام | در سطح تک‌پیام (بهترین برای DM دوطرفه) |
| **بازیابی پس از افشای کلید (PCS)** | با Commit/Rotate جدید و لغو دستگاه ($O(N)$) | با UpdatePath در درخت ($O(\log N)$) | با DH/PQ ratchet بعدی در DM ($O(1)$) |
| **هزینهٔ Fan-Out در گروه $N$ دستگاهی** | $O(N)$ کپسوله‌سازی X-Wing | $O(\log N)$ کپسوله‌سازی | $O(N)$ برای Sender Key توزیع، $O(1)$ ارسال |
| **پایان Prekey (KeyPackage exhaustion)** | نیازمند fallback last-resort یا انتظار آنلاین | نیازمند استخر KeyPackage + last-resort (RFC 9420 §16.8) | نیازمند X3DH/PQXDH signed prekey fallback |
| **پیچیدگی پیاده‌سازی و ممیزی** | پایین (موجود و تست‌شده) | بالا (مدیریت درخت، fork resolution، external commits) | متوسط برای DM، ناکافی برای گروه‌های بزرگ بدون TreeKEM |

## ۳. تضمین‌ها در برابر فرضیات
- **تضمین‌شده**: سرور محتوای پیام و کلیدهای epoch را نمی‌بیند؛ زنجیرهٔ `prev_epoch_hash` و امضای `signature` جلوی تزریق/downgrade سرور را می‌گیرد؛ لغو دستگاه فوراً آن را از epoch بعدی حذف می‌کند.
- **فرضیات**: کلاینت وب در معرض XSS نود میزبان است (دسکتاپ با OS Keychain قوی‌تر است)؛ امنیت PCS مستلزم پاک شدن واقعی کلیدهای قدیمی از حافظه و دیسک دستگاه است.

## ۴. هزینه، ریسک، مهاجرت و بازگشت
- **پیشنهاد مرحله‌ای**: (۱) نگه داشتن مدل X-Wing Epoch برای گروه‌های تا ۱۰۰ دستگاه با افزودن `last_resort_key_package` و هشدار اتمام استخر؛ (۲) استفاده از Double Ratchet برای DM دوطرفه؛ (۳) ارزیابی OpenMLS با PQ ciphersuite فقط برای سرورهای بالای ۱۰۰ دستگاه.
- **مهاجرت و بازگشت**: فیلد `encryption_version` (`1` = X-Wing Epoch، `2` = MLS/Ratchet) امکان هم‌زیستی هم‌زمان و بازگشت بدون از دست رفتن پیام‌های قدیمی را می‌دهد.

## ۵. اولین آزمایش قابل اندازه‌گیری
- بنچمارک زمان و حجم payload یک `commit_epoch` با `N = 10, 50, 100, 250` دستگاه در `crates/crypto` (هدف: < 150ms در `N = 50` و اندازه‌گیری دقیق آستانهٔ نیاز به MLS).

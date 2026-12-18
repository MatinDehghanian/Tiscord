# T05 — موبایل بومی (iOS CallKit و Android ConnectionService)

## ۱. وضعیت فعلی (با شاهد کد)
- کلاینت فعلی یک وب‌اپ React/PWA ([apps/ui/public/manifest.webmanifest](../apps/ui/public/manifest.webmanifest)، [apps/ui/public/sw.js](../apps/ui/public/sw.js)) و کلاینت دسکتاپ Tauri 2 ([apps/desktop/src-tauri/](../apps/desktop/src-tauri/)) است.
- اعلان تماس و پیام در موبایل فعلاً از طریق Web Push ([crates/server/src/notifications.rs](../crates/server/src/notifications.rs)) انجام می‌شود؛ در نتیجه تماس صوتی/تصویری در حالت قفل صفحه یا پس‌زمینه توسط iOS/Android متوقف می‌شود و با رابط تماس بومی سیستم‌عامل یکپارچه نیست.

## ۲. گزینه‌های معماری
1. **Tauri 2 Mobile (iOS/Android) + پلاگین بومی CallKit / ConnectionService**: اشتراک حداکثری با UI فعلی React و هستهٔ Rust (`tiscord-crypto`)، با یک لایهٔ پلاگین Swift (PushKit + CallKit) و Kotlin (FCM + Telecom `ConnectionService` + Foreground Service).
2. **کلاینت کاملاً بومی (SwiftUI + Jetpack Compose) با هستهٔ مشترک Rust (UniFFI)**: بهترین مصرف باتری و تجربهٔ بومی، اما دو برابر هزینهٔ نگهداری UI.

## ۳. سناریوهای کلیدی قابل آزمون
1. **تماس ورودی در پس‌زمینه / قفل صفحه**:
   - **iOS**: دریافت VoIP Push از APNs (PushKit) → گزارش فوری به `CXProvider.reportNewIncomingCall` در < 2s (الزام سخت‌گیرانهٔ iOS) → اتصال به LiveKit پس از پاسخ.
   - **Android**: دریافت High-Priority FCM / UnifiedPush → ایجاد `ConnectionService` + `ForegroundService` (`microphone` + `mediaPlayback`).
2. **تغییر شبکه (Wi-Fi ↔ 5G/LTE)**: بازسازی ICE/LiveKit بدون قطع نشست CallKit/ConnectionService، با بنر وضعیت اتصال مجدد و سقف تلاش محدود (هم‌راستا با V02).
3. **مصرف باتری**: نبودن polling در پس‌زمینه؛ اتکا به PushKit/FCM برای بیداری، و آزادسازی فوری audio session پس از `CXEndCallAction` / `onDisconnect`.

## ۴. هزینه، ریسک، مهاجرت و بازگشت
- **ریسک اصلی**: در iOS اگر VoIP Push دریافت شود و `reportNewIncomingCall` فراخوانی نشود، سیستم‌عامل برنامه را kill و VoIP Push را غیرفعال می‌کند. همچنین نیاز به سرور relay برای APNs/FCM در مدل self-hosted (یا UnifiedPush روی Android) باید بدون افشای محتوای پیام (فقط wake-up payload) طراحی شود.
- **مهاجرت و بازگشت**: شروع با Tauri 2 Mobile + پلاگین بومی به‌عنوان کانال آزمایشی جداگانه بدون تأثیر بر کلاینت وب/دسکتاپ موجود.

## ۵. اولین آزمایش قابل اندازه‌گیری
- ساخت نمونهٔ آزمایشی (PoC) دریافت تماس در حالت قفل صفحه روی یک دستگاه iOS و یک دستگاه Android و اندازه‌گیری: (۱) زمان بیداری تا نمایش صفحهٔ تماس (< 3s)، (۲) تداوم صوت حین سوئیچ Wi-Fi به LTE (< 4s قطع موقت)، و (۳) افت باتری در یک تماس صوتی ۳۰ دقیقه‌ای با صفحهٔ خاموش.

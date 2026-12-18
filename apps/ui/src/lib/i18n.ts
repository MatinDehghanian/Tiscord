import { useSyncExternalStore } from "react";

export type Locale = "en" | "fa";

const STORAGE_KEY = "tiscord.locale";

const en = {
  "app.skipToContent": "Skip to main content",
  "auth.login": "Sign in",
  "auth.register": "Create account",
  "auth.username": "Username",
  "auth.password": "Password",
  "auth.totpCode": "2FA Code",
  "auth.logout": "Log out",
  "chat.placeholder": "Message #{channel}",
  "chat.send": "Send",
  "chat.retry": "Try again",
  "chat.uploadCancel": "Cancel upload",
  "chat.reconnecting": "Reconnecting to call…",
  "chat.jumpToUnread": "Jump to unread",
  "chat.newDivider": "NEW",
  "settings.title": "Settings",
  "settings.language": "Language",
  "settings.highContrast": "High contrast",
  "settings.fontScale": "Font size",
  "settings.density": "Message density",
  "settings.streamerMode": "Streamer mode",
  "settings.helpDiagnostics": "Help & Diagnostics",
  "voice.groupCall": "Start group call",
  "voice.leaveCall": "Leave call",
  "error.generic": "Something went wrong",
} as const;

export type TranslationKey = keyof typeof en;

const fa: Partial<Record<TranslationKey, string>> = {
  "app.skipToContent": "پرش به محتوای اصلی",
  "auth.login": "ورود",
  "auth.register": "ساخت حساب",
  "auth.username": "نام کاربری",
  "auth.password": "رمز عبور",
  "auth.totpCode": "کد ورود دومرحله‌ای",
  "auth.logout": "خروج",
  "chat.placeholder": "پیام در #{channel}",
  "chat.send": "ارسال",
  "chat.retry": "تلاش مجدد",
  "chat.uploadCancel": "لغو آپلود",
  "chat.reconnecting": "در حال اتصال مجدد به تماس…",
  "chat.jumpToUnread": "پرش به پیام‌های خوانده‌نشده",
  "chat.newDivider": "جدید",
  "settings.title": "تنظیمات",
  "settings.language": "زبان",
  "settings.highContrast": "کنتراست بالا",
  "settings.fontScale": "اندازهٔ فونت",
  "settings.density": "تراکم پیام‌ها",
  "settings.streamerMode": "حالت استریمر",
  "settings.helpDiagnostics": "راهنما و عیب‌یابی",
  "voice.groupCall": "آغاز تماس گروهی",
  "voice.leaveCall": "ترک تماس",
  "error.generic": "خطایی رخ داد",
};

const dictionaries: Record<Locale, Partial<Record<TranslationKey, string>>> = { en, fa };

let currentLocale: Locale = (() => {
  if (typeof localStorage === "undefined") return "en";
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved === "fa" ? "fa" : "en";
})();

const listeners = new Set<() => void>();

export function applyLocaleToDocument(locale: Locale) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === "fa" ? "rtl" : "ltr";
}

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(locale: Locale) {
  if (currentLocale === locale) return;
  currentLocale = locale;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, locale);
  }
  applyLocaleToDocument(locale);
  listeners.forEach((fn) => fn());
}

export function useLocale(): Locale {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getLocale,
    () => "en",
  );
}

/** Translates a key in the active locale with automatic fallback to English and placeholder interpolation. */
export function t(key: TranslationKey | string, vars?: Record<string, string | number>, locale: Locale = currentLocale): string {
  const dict = dictionaries[locale] ?? en;
  let template = (dict as Record<string, string | undefined>)[key] ?? (en as Record<string, string | undefined>)[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

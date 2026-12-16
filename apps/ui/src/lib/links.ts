// Automatic URL & bare-domain detection with safe https:// normalization.

export interface LinkMatch {
  start: number;
  end: number;
  raw: string;
  href: string;
}

// Well-known gTLDs, tech/media/gaming TLDs, and major ccTLDs.
// File extensions (zip, mov, py, rs, md, sh, js, ts, png, jpg, pdf, exe, ...)
// and short English words prone to missing-space typos (at, by, in, is, it, no, as, am, do, my)
// are intentionally excluded from bare-domain matching (they still match with https:// or www.).
const KNOWN_TLDS = new Set([
  // Classic gTLDs
  "com", "org", "net", "edu", "gov", "mil", "int", "info", "biz", "name", "pro",
  // Popular tech, web, media & gaming TLDs
  "io", "ai", "app", "dev", "gg", "tv", "me", "co", "xyz", "site", "online", "store",
  "shop", "tech", "cloud", "digital", "games", "game", "play", "live", "news", "blog",
  "media", "studio", "design", "art", "music", "video", "stream", "club", "fun",
  "world", "life", "today", "space", "page", "link", "click", "wiki", "docs", "tools",
  "software", "systems", "network", "solutions", "services", "agency", "company",
  "center", "group", "team", "work", "zone", "plus", "top", "vip", "win", "one", "lol",
  "wtf", "icu", "buzz", "run", "host", "press", "chat", "social", "community", "forum",
  "support", "help", "guide", "download", "bot", "bio", "ink", "fyi", "fm", "to", "cc",
  "ly", "so", "be", "ws", "vc", "im", "la", "re", "st",
  // Country-code TLDs (ccTLDs)
  "ir", "uk", "de", "fr", "es", "nl", "ru", "ua", "tr", "ae", "sa", "qa", "kw", "bh",
  "om", "iq", "af", "pk", "cn", "jp", "kr", "tw", "hk", "sg", "id", "th", "vn", "ph",
  "au", "nz", "ca", "us", "mx", "br", "ar", "cl", "pe", "za", "eg", "ma", "ng", "ke",
  "eu", "ch", "se", "dk", "fi", "ie", "pt", "gr", "cz", "sk", "hu", "ro", "bg", "hr",
  "si", "lt", "lv", "ee", "lu", "il", "az", "ge", "kz", "uz", "tj", "cy", "mt",
]);

const CANDIDATE_RE =
  /(?:https?|tiscord):\/\/[^\s<>"'`،؛؟«»]+|www\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,24}(?::\d{1,5})?(?:[/?#][^\s<>"'`،؛؟«»]*)?|(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,24}(?::\d{1,5})?(?:[/?#][^\s<>"'`،؛؟«»]*)?/g;

const PREV_BLOCK_RE = /[a-zA-Z0-9@._/-]/;
const SIMPLE_TRAIL_RE = /[.,!?;:'"،؛؟«»]$/;

function countChar(s: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === ch) n++;
  return n;
}

function trimTrailingPunct(raw: string): string {
  let s = raw;
  while (s.length > 0) {
    if (SIMPLE_TRAIL_RE.test(s)) {
      s = s.slice(0, -1);
      continue;
    }
    const last = s[s.length - 1];
    if (last === ")" && countChar(s, ")") > countChar(s, "(")) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === "]" && countChar(s, "]") > countChar(s, "[")) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === "}" && countChar(s, "}") > countChar(s, "{")) {
      s = s.slice(0, -1);
      continue;
    }
    break;
  }
  return s;
}

export function findLinks(text: string): LinkMatch[] {
  const results: LinkMatch[] = [];
  for (const m of text.matchAll(CANDIDATE_RE)) {
    const start = m.index ?? 0;
    if (start > 0) {
      const prev = text[start - 1];
      if (PREV_BLOCK_RE.test(prev)) continue;
      // Reject ASCII pseudo-schemes like "mailto:foo.com" or "js:bar.com",
      // while allowing non-ASCII prefixes like "لینک:example.ir".
      if (prev === ":" && start >= 2 && /[a-zA-Z]/.test(text[start - 2])) continue;
    }

    const raw = trimTrailingPunct(m[0]);
    if (!raw) continue;
    const end = start + raw.length;

    const hasScheme = /^(?:https?|tiscord):\/\//i.test(raw);
    const hasWww = !hasScheme && /^www\./i.test(raw);

    // Avoid matching the local part of an email address (e.g. "first.ir@gmail.com").
    if (!hasScheme && text[end] === "@") continue;

    const href = hasScheme ? raw : `https://${raw}`;
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      continue;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:" &&
        !(parsed.protocol === "tiscord:" && parsed.hostname === "join" && parsed.searchParams.has("code"))) continue;
    if (!parsed.hostname) continue;

    if (!hasScheme) {
      const parts = parsed.hostname.split(".");
      if (parts.length < 2) continue;
      const tld = parts[parts.length - 1].toLowerCase();
      if (!/^[a-z]{2,24}$/.test(tld)) continue;
      if (!hasWww && !KNOWN_TLDS.has(tld)) continue;
    }

    results.push({ start, end, raw, href });
  }
  return results;
}

/** Prepend https:// to detected bare/www domains in outgoing message text. */
export function normalizeLinksInText(text: string): string {
  const links = findLinks(text);
  if (links.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const link of links) {
    out += text.slice(cursor, link.start);
    out += link.href;
    cursor = link.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Extract up to `limit` unique normalized URLs for link previews. */
export function extractUrls(text: string, limit = 2): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const link of findLinks(text)) {
    if (!seen.has(link.href)) {
      seen.add(link.href);
      found.push(link.href);
      if (found.length >= limit) break;
    }
  }
  return found;
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

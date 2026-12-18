// C01: Unicode emoji skin tones, recent history persistence, and :emoji: / #channel keyboard completion.

export type SkinTone = "" | "\u{1F3FB}" | "\u{1F3FC}" | "\u{1F3FD}" | "\u{1F3FE}" | "\u{1F3FF}";

const RECENTS_KEY = "tiscord.emoji.recents.v1";

export const SKIN_TONES: SkinTone[] = ["", "\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"];

export function applySkinTone(baseEmoji: string, tone: SkinTone): string {
  if (!tone) return baseEmoji;
  // Strip variation selector before appending Fitzpatrick skin tone modifier.
  return baseEmoji.replace(/\uFE0F$/, "") + tone;
}

export function recordRecentEmoji(emoji: string, max = 24): string[] {
  const cur = getRecentEmojis().filter((e) => e !== emoji);
  const next = [emoji, ...cur].slice(0, max);
  if (typeof localStorage !== "undefined") {
    try { localStorage.setItem(RECENTS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }
  return next;
}

export function getRecentEmojis(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export interface AutocompleteMatch {
  kind: "emoji" | "channel";
  token: string;
  items: { id: string; label: string; insert: string }[];
}

export function findComposerAutocomplete(
  text: string,
  cursor: number,
  emojis: { shortcode: string; value: string }[],
  channels: { id: string; name: string }[],
): AutocompleteMatch | null {
  const before = text.slice(0, cursor);
  const emojiMatch = before.match(/(?:^|\s):([a-z0-9_+-]{1,32})$/i);
  if (emojiMatch) {
    const q = emojiMatch[1].toLowerCase();
    const items = emojis
      .filter((e) => e.shortcode.toLowerCase().includes(q))
      .slice(0, 8)
      .map((e) => ({ id: e.shortcode, label: `:${e.shortcode}:`, insert: e.value }));
    return items.length > 0 ? { kind: "emoji", token: `:${emojiMatch[1]}`, items } : null;
  }
  const chanMatch = before.match(/(?:^|\s)#([a-z0-9_-]{1,32})$/i);
  if (chanMatch) {
    const q = chanMatch[1].toLowerCase();
    const items = channels
      .filter((c) => c.name.toLowerCase().includes(q))
      .slice(0, 8)
      .map((c) => ({ id: c.id, label: `#${c.name}`, insert: `<#${c.id}>` }));
    return items.length > 0 ? { kind: "channel", token: `#${chanMatch[1]}`, items } : null;
  }
  return null;
}

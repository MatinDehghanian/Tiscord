// Categorized, searchable Emoji & Sticker Picker supporting Unicode categories, Custom Server Emojis, and Server Stickers.
import { Search, Sticker } from "lucide-react";
import { useMemo, useState } from "react";

import { emojiUrl, type GuildEmoji, type GuildSticker, stickerUrl } from "../lib/api";

interface EmojiEntry {
  char: string;
  kw: string;
}

const CATEGORIES: { id: string; label: string; icon: string; items: EmojiEntry[] }[] = [
  {
    id: "smileys",
    label: "Smileys",
    icon: "😀",
    items: [
      { char: "😀", kw: "grin happy smile" },
      { char: "😂", kw: "laugh lol joy tears" },
      { char: "🤣", kw: "rofl laugh floor" },
      { char: "😊", kw: "blush smile cute" },
      { char: "😍", kw: "love heart eyes" },
      { char: "🥰", kw: "love adore hearts" },
      { char: "😎", kw: "cool sunglasses" },
      { char: "🤩", kw: "star struck wow" },
      { char: "🤔", kw: "think hmm" },
      { char: "😮", kw: "wow surprised omg" },
      { char: "🤯", kw: "mind blown explode" },
      { char: "😴", kw: "sleep tired zzz" },
      { char: "🥳", kw: "party celebrate" },
      { char: "😏", kw: "smirk" },
      { char: "😅", kw: "sweat nervous laugh" },
      { char: "😭", kw: "cry sob sad" },
      { char: "😢", kw: "sad tear" },
      { char: "😡", kw: "angry mad rage" },
      { char: "🤬", kw: "curse angry" },
      { char: "😱", kw: "scream shock fear" },
      { char: "🥶", kw: "cold freeze" },
      { char: "🥵", kw: "hot heat" },
      { char: "🤡", kw: "clown" },
      { char: "💀", kw: "skull dead rip" },
    ],
  },
  {
    id: "gestures",
    label: "Gestures",
    icon: "👍",
    items: [
      { char: "👍", kw: "thumbs up ok yes like" },
      { char: "👎", kw: "thumbs down no dislike" },
      { char: "👏", kw: "clap applause bravo" },
      { char: "🙌", kw: "hands up hooray" },
      { char: "🙏", kw: "pray please thanks" },
      { char: "🤝", kw: "handshake deal gg" },
      { char: "💪", kw: "muscle strong flex" },
      { char: "✌️", kw: "peace victory gg" },
      { char: "🤞", kw: "fingers crossed luck" },
      { char: "👌", kw: "ok perfect nice" },
      { char: "🫡", kw: "salute respect" },
      { char: "👋", kw: "wave hello bye" },
      { char: "👀", kw: "eyes look watch" },
      { char: "🧠", kw: "brain smart iq" },
      { char: "🫶", kw: "heart hands love" },
      { char: "🫵", kw: "point you" },
    ],
  },
  {
    id: "gaming",
    label: "Gaming & Fun",
    icon: "🎮",
    items: [
      { char: "🎮", kw: "game controller gaming" },
      { char: "🏆", kw: "trophy win champion" },
      { char: "🥇", kw: "gold first medal" },
      { char: "🎯", kw: "target bullseye aim" },
      { char: "🔥", kw: "fire lit hot flame" },
      { char: "⚡", kw: "lightning fast zap" },
      { char: "💥", kw: "boom explosion" },
      { char: "🎉", kw: "party confetti tada" },
      { char: "🚀", kw: "rocket launch moon" },
      { char: "💎", kw: "diamond gem" },
      { char: "👑", kw: "crown king queen" },
      { char: "⚔️", kw: "swords fight battle" },
      { char: "🛡️", kw: "shield defend tank" },
      { char: "💣", kw: "bomb" },
      { char: "🎲", kw: "dice rng luck" },
      { char: "🎵", kw: "music note" },
      { char: "🎧", kw: "headphones voice" },
      { char: "🎤", kw: "mic voice" },
    ],
  },
  {
    id: "symbols",
    label: "Hearts & Symbols",
    icon: "❤️",
    items: [
      { char: "❤️", kw: "heart love red" },
      { char: "🧡", kw: "orange heart" },
      { char: "💛", kw: "yellow heart" },
      { char: "💚", kw: "green heart" },
      { char: "💙", kw: "blue heart" },
      { char: "💜", kw: "purple heart" },
      { char: "💔", kw: "broken heart" },
      { char: "💯", kw: "100 hundred perfect" },
      { char: "✅", kw: "check yes done" },
      { char: "❌", kw: "cross no wrong" },
      { char: "⚠️", kw: "warning alert" },
      { char: "❓", kw: "question what" },
      { char: "❗", kw: "exclamation alert" },
      { char: "⭐", kw: "star favorite" },
      { char: "✨", kw: "sparkles magic" },
      { char: "🔔", kw: "bell notify poke" },
    ],
  },
  {
    id: "objects",
    label: "Objects & Food",
    icon: "☕",
    items: [
      { char: "☕", kw: "coffee cafe" },
      { char: "🍕", kw: "pizza food" },
      { char: "🍔", kw: "burger food" },
      { char: "🍿", kw: "popcorn movie drama" },
      { char: "🍺", kw: "beer cheers" },
      { char: "🎂", kw: "cake birthday" },
      { char: "💻", kw: "laptop code dev" },
      { char: "🖥️", kw: "desktop pc monitor" },
      { char: "📱", kw: "phone mobile" },
      { char: "🔒", kw: "lock private password" },
      { char: "📌", kw: "pin" },
      { char: "📎", kw: "paperclip attach" },
      { char: "🗑️", kw: "trash delete" },
      { char: "⏱️", kw: "timer clock" },
      { char: "🌙", kw: "moon night idle" },
      { char: "☀️", kw: "sun day light" },
    ],
  },
];

/** Renders either a Unicode emoji or a custom server reaction (`custom:<id>:<name>`). */
export function ReactionIcon({ emoji }: { emoji: string }) {
  if (emoji.startsWith("custom:")) {
    const [, id, name] = emoji.split(":");
    if (id && name) {
      return <img className="rx-custom-img" src={emojiUrl(id)} alt={`:${name}:`} title={`:${name}:`} />;
    }
  }
  return <span className="rx-emoji">{emoji}</span>;
}

export function EmojiPicker({
  guildEmojis = [],
  guildStickers = [],
  mode,
  onPick,
  onPickSticker,
}: {
  guildEmojis?: GuildEmoji[];
  guildStickers?: GuildSticker[];
  /** "text" inserts `:name:` for custom emojis; "reaction" returns `custom:<id>:<name>`. */
  mode: "text" | "reaction";
  onPick: (value: string) => void;
  onPickSticker?: (sticker: GuildSticker) => void;
}) {
  const showStickers = mode === "text" && guildStickers.length > 0 && !!onPickSticker;
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<string>(guildEmojis.length > 0 ? "server" : "smileys");

  const q = query.trim().toLowerCase();

  const filteredCustom = useMemo(() => {
    if (!q) return guildEmojis;
    return guildEmojis.filter((e) => e.name.toLowerCase().includes(q));
  }, [guildEmojis, q]);

  const filteredStickers = useMemo(() => {
    if (!showStickers) return [];
    if (!q) return guildStickers;
    return guildStickers.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
    );
  }, [guildStickers, q, showStickers]);

  const filteredUnicode = useMemo(() => {
    if (q) {
      return CATEGORIES.flatMap((c) => c.items).filter((e) => e.kw.includes(q) || e.char.includes(q));
    }
    return (CATEGORIES.find((c) => c.id === cat) ?? CATEGORIES[0]).items;
  }, [cat, q]);

  return (
    <div className="emoji-picker" onClick={(e) => e.stopPropagation()}>
      <div className="ep-search">
        <Search size={13} strokeWidth={2} />
        <input
          type="text"
          placeholder={showStickers ? "Search emojis & stickers…" : "Search emojis…"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
      </div>

      {!q && (
        <div className="ep-tabs">
          {guildEmojis.length > 0 && (
            <button
              type="button"
              className={"ep-tab" + (cat === "server" ? " active" : "")}
              title="Server Emojis"
              onClick={() => setCat("server")}
            >
              <img className="ep-tab-img" src={emojiUrl(guildEmojis[0].id)} alt="" />
            </button>
          )}
          {showStickers && (
            <button
              type="button"
              className={"ep-tab" + (cat === "stickers" ? " active" : "")}
              title="Server Stickers"
              onClick={() => setCat("stickers")}
            >
              <Sticker size={15} strokeWidth={1.9} />
            </button>
          )}
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              className={"ep-tab" + (cat === c.id ? " active" : "")}
              title={c.label}
              onClick={() => setCat(c.id)}
            >
              {c.icon}
            </button>
          ))}
        </div>
      )}

      <div className="ep-grid-wrap">
        {(q || cat === "stickers") && filteredStickers.length > 0 && onPickSticker && (
          <div className="ep-sec">
            <div className="ep-sec-title">Server Stickers</div>
            <div className="ep-sticker-grid">
              {filteredStickers.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  className="ep-sticker-cell"
                  title={st.description ? `${st.name} — ${st.description}` : st.name}
                  onClick={() => onPickSticker(st)}
                >
                  <img src={stickerUrl(st.id)} alt={st.name} />
                  <span>{st.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {(q || cat === "server") && filteredCustom.length > 0 && (
          <div className="ep-sec">
            <div className="ep-sec-title">Server Emojis</div>
            <div className="ep-grid">
              {filteredCustom.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className="ep-cell"
                  title={`:${e.name}:`}
                  onClick={() => onPick(mode === "reaction" ? `custom:${e.id}:${e.name}` : `:${e.name}: `)}
                >
                  <img className="ep-custom-img" src={emojiUrl(e.id)} alt={`:${e.name}:`} />
                </button>
              ))}
            </div>
          </div>
        )}

        {(q || (cat !== "server" && cat !== "stickers")) && (
          <div className="ep-sec">
            {!q && <div className="ep-sec-title">{(CATEGORIES.find((c) => c.id === cat) ?? CATEGORIES[0]).label}</div>}
            <div className="ep-grid">
              {filteredUnicode.map((e, i) => (
                <button
                  key={`${e.char}-${i}`}
                  type="button"
                  className="ep-cell"
                  title={e.kw}
                  onClick={() => onPick(e.char)}
                >
                  {e.char}
                </button>
              ))}
            </div>
            {q && filteredUnicode.length === 0 && filteredCustom.length === 0 && filteredStickers.length === 0 && (
              <p className="ep-empty">No results match "{query}".</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

import katex from "katex";
import "katex/dist/katex.min.css";
import { Check, Copy } from "lucide-react";
import { Fragment, type ReactNode, useMemo, useState } from "react";

import { emojiUrl, type GuildEmoji, stickerUrl } from "./api";
import { MessageReference } from "../components/MessageReferences";
import { linkKind, parseInternalLink } from "./internalLinks";
import { findLinks } from "./links";

function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (open) return <span className="md-spoiler open">{children}</span>;
  return (
    <span className="md-spoiler" role="button" tabIndex={0} title="Click to reveal spoiler"
      onClick={() => setOpen(true)} onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(true); }
      }}>
      <span inert style={{ visibility: "hidden" }}>{children}</span>
    </span>
  );
}

// ---------- Built-in Zero-Dependency Multi-Language Syntax Highlighter ----------

const COMMON_KW = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "crate",
  "def", "default", "defer", "delete", "do", "dyn", "elif", "else", "enum", "export", "extends",
  "extern", "false", "finally", "fn", "for", "from", "func", "function", "go", "if", "impl",
  "implements", "import", "in", "interface", "is", "lambda", "let", "loop", "match", "mod",
  "move", "mut", "namespace", "new", "nil", "none", "None", "not", "null", "of", "or", "package",
  "pass", "priv", "private", "protected", "pub", "public", "raise", "readonly", "ref", "return",
  "select", "self", "Self", "static", "struct", "super", "switch", "then", "throw", "trait",
  "true", "True", "False", "try", "type", "typeof", "unsafe", "use", "var", "void", "where",
  "while", "with", "yield",
]);

const SQL_KW = new Set([
  "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create",
  "table", "index", "alter", "drop", "join", "left", "right", "inner", "outer", "on", "as",
  "and", "or", "not", "null", "is", "in", "exists", "group", "by", "order", "asc", "desc",
  "limit", "offset", "having", "primary", "key", "foreign", "references", "unique", "default",
  "check", "cascade", "conflict", "do", "nothing", "coalesce", "case", "when", "then", "else",
  "end", "distinct", "union", "all", "begin", "commit", "rollback", "pragma",
]);

const BUILTIN_TYPES = new Set([
  "bool", "boolean", "byte", "char", "f32", "f64", "float", "i8", "i16", "i32", "i64", "i128",
  "int", "isize", "number", "object", "str", "string", "symbol", "u8", "u16", "u32", "u64",
  "u128", "uint", "unknown", "usize", "never", "any", "bigint", "Option", "Result", "Some",
  "Ok", "Err", "Vec", "String", "Box", "Arc", "Rc", "HashMap", "HashSet", "Promise", "Array",
  "Map", "Set", "Record", "INTEGER", "TEXT", "REAL", "BLOB",
]);

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(0x[0-9a-fA-F_]+|0b[01_]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?[a-zA-Z0-9_]*)\b|\b([a-zA-Z_][a-zA-Z0-9_]*)(!)?/g;

function highlightCode(code: string, rawLang: string): ReactNode {
  const lang = rawLang.trim().toLowerCase();
  if (lang === "text" || lang === "plain" || lang === "txt") return code;

  const isSql = lang === "sql" || lang === "sqlite" || lang === "postgres";
  const isHashComment =
    lang === "py" ||
    lang === "python" ||
    lang === "sh" ||
    lang === "bash" ||
    lang === "zsh" ||
    lang === "yaml" ||
    lang === "yml" ||
    lang === "toml" ||
    lang === "ps1" ||
    lang === "powershell" ||
    lang === "dockerfile";

  const nodes: ReactNode[] = [];
  let cursor = 0;
  let k = 0;

  for (const m of code.matchAll(TOKEN_RE)) {
    const idx = m.index ?? 0;
    const full = m[0];
    const [comment, str, num, ident, bang] = [m[1], m[2], m[3], m[4], m[5]];

    if (comment) {
      if (comment.startsWith("#") && !isHashComment && lang !== "") {
        // In Rust/C/C++, `#` is an attribute/preprocessor directive rather than a plain comment.
        if (idx > cursor) nodes.push(code.slice(cursor, idx));
        nodes.push(
          <span key={k++} className="tok-typ">
            {full}
          </span>,
        );
        cursor = idx + full.length;
        continue;
      }
      if (comment.startsWith("--") && !isSql) {
        continue;
      }
      if (idx > cursor) nodes.push(code.slice(cursor, idx));
      nodes.push(
        <span key={k++} className="tok-com">
          {full}
        </span>,
      );
      cursor = idx + full.length;
    } else if (str) {
      if (idx > cursor) nodes.push(code.slice(cursor, idx));
      // JSON / YAML key detection when followed by `:`
      const after = code.slice(idx + full.length);
      const isKey = (lang === "json" || lang === "js" || lang === "ts") && /^\s*:/.test(after);
      nodes.push(
        <span key={k++} className={isKey ? "tok-fn" : "tok-str"}>
          {full}
        </span>,
      );
      cursor = idx + full.length;
    } else if (num) {
      if (idx > cursor) nodes.push(code.slice(cursor, idx));
      nodes.push(
        <span key={k++} className="tok-num">
          {full}
        </span>,
      );
      cursor = idx + full.length;
    } else if (ident) {
      const nextCh = code[idx + full.length];
      let cls: string | null = null;
      if (bang === "!") {
        cls = "tok-fn";
      } else if (isSql && SQL_KW.has(ident.toLowerCase())) {
        cls = "tok-kw";
      } else if (!isSql && COMMON_KW.has(ident)) {
        cls = "tok-kw";
      } else if (BUILTIN_TYPES.has(ident) || (/^[A-Z][a-zA-Z0-9_]*$/.test(ident) && ident.length > 1)) {
        cls = "tok-typ";
      } else if (nextCh === "(") {
        cls = "tok-fn";
      }
      if (cls) {
        if (idx > cursor) nodes.push(code.slice(cursor, idx));
        nodes.push(
          <span key={k++} className={cls}>
            {full}
          </span>,
        );
        cursor = idx + full.length;
      }
    }
  }

  if (nodes.length === 0) return code;
  if (cursor < code.length) nodes.push(code.slice(cursor));
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const highlighted = useMemo(() => highlightCode(code, lang), [code, lang]);
  function copy() {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="md-code-block" dir="ltr">
      <div className="md-code-head">
        <span>{lang || "code"}</span>
        <button type="button" className="md-copy-btn" onClick={copy} aria-label="Copy code">
          {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.8} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre>
        <code>{highlighted}</code>
      </pre>
    </div>
  );
}

// ---------- Local KaTeX Math Rendering (Zero External CDN) ----------

function MathFormula({ tex, display }: { tex: string; display: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        trust: false,
        strict: "ignore",
        output: "htmlAndMathml",
      });
    } catch {
      return null;
    }
  }, [tex, display]);

  if (!html) {
    return <code className="md-code">{display ? `$$${tex}$$` : `$${tex}$`}</code>;
  }
  if (display) {
    return <div className="md-math-block" dir="ltr" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return <span className="md-math-inline" dir="ltr" dangerouslySetInnerHTML={{ __html: html }} />;
}

const MENTION_RE = /(^|[\s(،:«])@([a-zA-Z0-9_.-]{2,32})\b/g;
const REFERENCE_RE = /<(#|@&|@!?)([a-zA-Z0-9_-]{2,64})>|(?<![\p{L}\p{N}_/])#([\p{L}\p{N}\p{M}_\u200c-]+)/gu;

export function mentionsUser(text: string, username: string): boolean {
  if (!username) return false;
  const target = username.toLowerCase();
  for (const m of text.matchAll(MENTION_RE)) {
    const u = m[2].toLowerCase();
    if (u === target || u === "everyone" || u === "here") return true;
  }
  return false;
}

const CUSTOM_EMOJI_RE = /:([a-zA-Z0-9_]{2,32}):/g;

function renderCustomEmojis(text: string, emojiMap: Map<string, GuildEmoji> | null, keyPrefix: string): ReactNode {
  if (!emojiMap || emojiMap.size === 0 || !text.includes(":")) return text;
  const out: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  for (const m of text.matchAll(CUSTOM_EMOJI_RE)) {
    const idx = m.index ?? 0;
    const found = emojiMap.get(m[1].toLowerCase());
    if (!found) continue;
    if (idx > cursor) out.push(text.slice(cursor, idx));
    out.push(
      <img
        key={`${keyPrefix}-ce-${i++}`}
        className="inline-custom-emoji"
        src={emojiUrl(found.id)}
        alt={`:${found.name}:`}
        title={`:${found.name}:`}
      />,
    );
    cursor = idx + m[0].length;
  }
  if (out.length === 0) return text;
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

function renderReferences(
  text: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
): ReactNode {
  if (!text.includes("<") && !text.includes("#")) return renderCustomEmojis(text, emojiMap, keyPrefix);
  const out: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  for (const m of text.matchAll(REFERENCE_RE)) {
    const idx = m.index ?? 0;
    const kind = m[1] ?? "#";
    const target = m[2] ?? m[3];
    if (idx > cursor) {
      out.push(
        <Fragment key={`${keyPrefix}-ep-${i}`}>
          {renderCustomEmojis(text.slice(cursor, idx), emojiMap, `${keyPrefix}-ec-${i}`)}
        </Fragment>,
      );
    }
    out.push(<MessageReference key={`${keyPrefix}-pill-${i++}`} kind={kind} target={target} explicit={!!m[1]} />);
    cursor = idx + m[0].length;
  }
  if (out.length === 0) return renderCustomEmojis(text, emojiMap, keyPrefix);
  if (cursor < text.length) {
    out.push(
      <Fragment key={`${keyPrefix}-eptail`}>
        {renderCustomEmojis(text.slice(cursor), emojiMap, `${keyPrefix}-ectail`)}
      </Fragment>,
    );
  }
  return out;
}

function renderMentions(
  text: string,
  selfName: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
): ReactNode {
  const selfLow = selfName.toLowerCase();
  const out: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    const idx = m.index ?? 0;
    const prefix = m[1];
    const user = m[2];
    const mentionStart = idx + prefix.length;
    if (mentionStart > cursor) {
      out.push(
        <Fragment key={`${keyPrefix}-t-${i}`}>
          {renderReferences(text.slice(cursor, mentionStart), emojiMap, `${keyPrefix}-ct-${i}`)}
        </Fragment>,
      );
    }
    const low = user.toLowerCase();
    const isMe = low === selfLow || low === "everyone" || low === "here";
    out.push(
      <MessageReference key={`${keyPrefix}-m-${i++}`} kind="@" target={user} me={isMe} />,
    );
    cursor = mentionStart + 1 + user.length;
  }
  if (out.length === 0) return renderReferences(text, emojiMap, keyPrefix);
  if (cursor < text.length) {
    out.push(
      <Fragment key={`${keyPrefix}-tail`}>
        {renderReferences(text.slice(cursor), emojiMap, `${keyPrefix}-ctail`)}
      </Fragment>,
    );
  }
  return out;
}

const INLINE_FMT_RE = /(\|\|[^\n]+?\|\||\*\*[^\n*]+?\*\*|~~[^\n~]+?~~|\*(?!\s)[^\n*]+?(?<!\s)\*)/g;

function renderFormattedSegment(
  text: string,
  selfName: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
): ReactNode {
  const out: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE_FMT_RE)) {
    const idx = m.index ?? 0;
    const tok = m[0];
    if (idx > cursor) out.push(renderMentions(text.slice(cursor, idx), selfName, emojiMap, `${keyPrefix}-t-${i}`));
    if (tok.startsWith("||") && tok.endsWith("||")) {
      out.push(
        <Spoiler key={`${keyPrefix}-s-${i}`}>
          {renderMentions(tok.slice(2, -2), selfName, emojiMap, `${keyPrefix}-si-${i}`)}
        </Spoiler>,
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      out.push(
        <strong key={`${keyPrefix}-b-${i}`}>
          {renderMentions(tok.slice(2, -2), selfName, emojiMap, `${keyPrefix}-bi-${i}`)}
        </strong>,
      );
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      out.push(
        <del key={`${keyPrefix}-d-${i}`}>
          {renderMentions(tok.slice(2, -2), selfName, emojiMap, `${keyPrefix}-di-${i}`)}
        </del>,
      );
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      out.push(
        <em key={`${keyPrefix}-e-${i}`}>
          {renderMentions(tok.slice(1, -1), selfName, emojiMap, `${keyPrefix}-ei-${i}`)}
        </em>,
      );
    }
    cursor = idx + tok.length;
    i++;
  }
  if (out.length === 0) return renderMentions(text, selfName, emojiMap, keyPrefix);
  if (cursor < text.length) out.push(renderMentions(text.slice(cursor), selfName, emojiMap, `${keyPrefix}-tail`));
  return out;
}

function renderLinksAndFormat(
  text: string,
  selfName: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
): ReactNode {
  const links = findLinks(text);
  if (links.length === 0) return renderFormattedSegment(text, selfName, emojiMap, keyPrefix);
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    if (link.start > cursor) {
      nodes.push(
        <Fragment key={`${keyPrefix}-p-${i}`}>
          {renderFormattedSegment(text.slice(cursor, link.start), selfName, emojiMap, `${keyPrefix}-f-${i}`)}
        </Fragment>,
      );
    }
    const internal = parseInternalLink(link.href);
    nodes.push(
      <a key={`${keyPrefix}-a-${i}`} className="msg-link" href={link.href} target="_blank" rel="noopener noreferrer">
        {internal ? <bdi>{linkKind(internal)} · {new URL(internal.nodeUrl).host}</bdi> : link.raw}
      </a>,
    );
    cursor = link.end;
  }
  if (cursor < text.length) {
    nodes.push(
      <Fragment key={`${keyPrefix}-end`}>
        {renderFormattedSegment(text.slice(cursor), selfName, emojiMap, `${keyPrefix}-fe`)}
      </Fragment>,
    );
  }
  return nodes;
}

// Combined inline code (`...`) + inline KaTeX math ($...$, Pandoc no-edge-space rule so "$100 to $200" stays plain text).
const INLINE_CODE_OR_MATH_RE =
  /``([^`\n]+?)``|`([^`\n]+)`|(?<![\\a-zA-Z0-9$])\$(?!\s)([^\n$]+?)(?<!\s|\\)\$(?![0-9$])/g;

function renderInline(
  text: string,
  selfName: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
): ReactNode {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE_CODE_OR_MATH_RE)) {
    const idx = m.index ?? 0;
    const codeSpan = m[1] ?? m[2];
    const mathSpan = m[3];
    if (mathSpan !== undefined && /^\d+(?:[.,]\d+)?$/.test(mathSpan)) {
      continue;
    }
    if (idx > cursor) {
      nodes.push(
        <Fragment key={`${keyPrefix}-pre-${i}`}>
          {renderLinksAndFormat(text.slice(cursor, idx), selfName, emojiMap, `${keyPrefix}-l-${i}`)}
        </Fragment>,
      );
    }
    if (codeSpan !== undefined) {
      nodes.push(codeSpan.startsWith("#") && codeSpan.length > 1 ?
        <MessageReference key={`${keyPrefix}-c-${i}`} kind="#" target={codeSpan.slice(1)} code /> :
        <code key={`${keyPrefix}-c-${i}`} className="md-code">
          {codeSpan}
        </code>,
      );
    } else if (mathSpan !== undefined) {
      nodes.push(<MathFormula key={`${keyPrefix}-km-${i}`} tex={mathSpan} display={false} />);
    }
    cursor = idx + m[0].length;
    i++;
  }
  if (nodes.length === 0) return renderLinksAndFormat(text, selfName, emojiMap, keyPrefix);
  if (cursor < text.length) {
    nodes.push(
      <Fragment key={`${keyPrefix}-post`}>
        {renderLinksAndFormat(text.slice(cursor), selfName, emojiMap, `${keyPrefix}-le`)}
      </Fragment>,
    );
  }
  return nodes;
}

function renderTextBlocks(
  segment: string,
  selfName: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
  suffix?: ReactNode,
): ReactNode[] {
  const lines = segment.split("\n");
  const blocks: ReactNode[] = [];
  let quoteBuf: string[] = [];
  let paraBuf: string[] = [];
  let bi = 0;

  const flushQuote = () => {
    if (quoteBuf.length === 0) return;
    const text = quoteBuf.join("\n");
    blocks.push(
      <blockquote key={`${keyPrefix}-q-${bi++}`} className="md-quote">
        {renderInline(text, selfName, emojiMap, `${keyPrefix}-qi-${bi}`)}
      </blockquote>,
    );
    quoteBuf = [];
  };

  const flushPara = (withSuffix = false) => {
    if (paraBuf.length === 0 && !withSuffix) return;
    const text = paraBuf.join("\n");
    blocks.push(
      <p key={`${keyPrefix}-p-${bi++}`}>
        {renderInline(text, selfName, emojiMap, `${keyPrefix}-pi-${bi}`)}
        {withSuffix ? suffix : null}
      </p>,
    );
    paraBuf = [];
  };

  for (const line of lines) {
    if (/^>\s?/.test(line)) {
      flushPara();
      quoteBuf.push(line.replace(/^>\s?/, ""));
    } else {
      flushQuote();
      paraBuf.push(line);
    }
  }
  flushQuote();
  flushPara(Boolean(suffix));
  return blocks;
}

// Match either fenced codeblocks (```lang\n...\n```) OR block display math ($$...$$).
const BLOCK_FENCE_OR_MATH_RE = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```|\$\$([\s\S]+?)\$\$/g;
const STICKER_ONLY_RE = /^\[sticker:([a-zA-Z0-9-]{8,40}):([^\]]{1,40})\]$/;

export function RichMessage({
  content,
  selfName,
  edited,
  guildEmojis,
}: {
  content: string;
  selfName: string;
  edited?: boolean;
  guildEmojis?: GuildEmoji[];
}) {
  const editedEl = edited ? <span className="edited"> (edited)</span> : null;
  const stickerMatch = content.trim().match(STICKER_ONLY_RE);
  if (stickerMatch) {
    const [, sid, sname] = stickerMatch;
    return (
      <div className="msg-sticker-wrap">
        <img className="msg-sticker" src={stickerUrl(sid)} alt={sname} title={sname} loading="lazy" />
        {editedEl}
      </div>
    );
  }
  const emojiMap =
    guildEmojis && guildEmojis.length > 0
      ? new Map(guildEmojis.map((e) => [e.name.toLowerCase(), e]))
      : null;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let idx = 0;

  for (const m of content.matchAll(BLOCK_FENCE_OR_MATH_RE)) {
    const start = m.index ?? 0;
    const before = content.slice(cursor, start).replace(/\n$/, "");
    if (before.length > 0) {
      parts.push(...renderTextBlocks(before, selfName, emojiMap, `b-${idx}`));
    }
    if (m[3] !== undefined) {
      parts.push(<MathFormula key={`mb-${idx}`} tex={m[3].trim()} display />);
    } else {
      parts.push(<CodeBlock key={`cb-${idx}`} lang={m[1]} code={m[2].replace(/\n$/, "")} />);
    }
    cursor = start + m[0].length;
    if (content[cursor] === "\r") cursor++;
    if (content[cursor] === "\n") cursor++;
    idx++;
  }

  const tail = content.slice(cursor);
  if (tail.length > 0) {
    parts.push(...renderTextBlocks(tail, selfName, emojiMap, `b-tail`, editedEl));
  } else if (editedEl) {
    parts.push(<div key="ed-tail">{editedEl}</div>);
  }

  return <div className="msg-rich">{parts}</div>;
}

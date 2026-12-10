import { Check, Copy } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

import { emojiUrl, type GuildEmoji, stickerUrl } from "./api";
import { findLinks } from "./links";

function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className={"md-spoiler" + (open ? " open" : "")}
      title={open ? undefined : "Click to reveal spoiler"}
      onClick={() => setOpen(true)}
    >
      <span>{children}</span>
    </button>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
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
        <code>{code}</code>
      </pre>
    </div>
  );
}

const MENTION_RE = /(^|[\s(،:«])@([a-zA-Z0-9_.-]{2,32})\b/g;

export function mentionsUser(text: string, username: string): boolean {
  if (!username) return false;
  const target = username.toLowerCase();
  for (const m of text.matchAll(MENTION_RE)) {
    if (m[2].toLowerCase() === target) return true;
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
          {renderCustomEmojis(text.slice(cursor, mentionStart), emojiMap, `${keyPrefix}-ct-${i}`)}
        </Fragment>,
      );
    }
    const isMe = user.toLowerCase() === selfLow;
    out.push(
      <span key={`${keyPrefix}-m-${i++}`} className={"md-mention" + (isMe ? " me" : "")}>
        @{user}
      </span>,
    );
    cursor = mentionStart + 1 + user.length;
  }
  if (out.length === 0) return renderCustomEmojis(text, emojiMap, keyPrefix);
  if (cursor < text.length) {
    out.push(
      <Fragment key={`${keyPrefix}-tail`}>
        {renderCustomEmojis(text.slice(cursor), emojiMap, `${keyPrefix}-ctail`)}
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
    nodes.push(
      <a key={`${keyPrefix}-a-${i}`} className="msg-link" href={link.href} target="_blank" rel="noopener noreferrer">
        {link.raw}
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

const INLINE_CODE_RE = /`([^`\n]+)`/g;

function renderInline(
  text: string,
  selfName: string,
  emojiMap: Map<string, GuildEmoji> | null,
  keyPrefix: string,
): ReactNode {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE_CODE_RE)) {
    const idx = m.index ?? 0;
    if (idx > cursor) {
      nodes.push(
        <Fragment key={`${keyPrefix}-pre-${i}`}>
          {renderLinksAndFormat(text.slice(cursor, idx), selfName, emojiMap, `${keyPrefix}-l-${i}`)}
        </Fragment>,
      );
    }
    nodes.push(
      <code key={`${keyPrefix}-c-${i}`} className="md-code">
        {m[1]}
      </code>,
    );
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

const FENCE_RE = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g;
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

  for (const m of content.matchAll(FENCE_RE)) {
    const start = m.index ?? 0;
    const before = content.slice(cursor, start).replace(/\n$/, "");
    if (before.length > 0) {
      parts.push(...renderTextBlocks(before, selfName, emojiMap, `b-${idx}`));
    }
    parts.push(<CodeBlock key={`cb-${idx}`} lang={m[1]} code={m[2].replace(/\n$/, "")} />);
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

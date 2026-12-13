import { type ComponentProps, type RefObject, useLayoutEffect, useRef } from "react";

const mentionPattern = /<(@!?|@&|#)[\w-]{2,64}>|(?<![\p{L}\p{N}_@])@[a-zA-Z0-9_.-]{2,32}/gu;
const encoder = new TextEncoder();
const messageLimit = 4000;

export function messageSize(content: string, encrypted = false) {
  const size = encrypted ? Array.from(content).length : encoder.encode(content).length;
  return { size, remaining: messageLimit - size, over: size > messageLimit, unit: encrypted ? "characters" : "bytes" };
}

export function MessageCount({ count }: { count: ReturnType<typeof messageSize> }) {
  return <span className={"message-count" + (count.over ? " over" : "")} aria-label={
    count.over ? `${-count.remaining} ${count.unit} over the message limit` : `${count.remaining} ${count.unit} remaining`
  }>{count.size.toLocaleString()} / {messageLimit.toLocaleString()} {count.unit}</span>;
}

type Mention = { id: string; username: string };
type EditorProps = Omit<ComponentProps<"textarea">, "ref" | "value"> & {
  editorRef?: RefObject<HTMLTextAreaElement | null>;
  value: string;
  users: Mention[];
};

export function MentionEditor({ editorRef, value, users, onScroll, className = "", ...props }: EditorProps) {
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const inputRef = editorRef ?? fallbackRef;
  const mentions = value.includes("@") || value.includes("<#") ? Array.from(value.matchAll(mentionPattern)).filter(match => {
    const token = match[0];
    if (token.startsWith("<")) return true;
    const username = token.slice(1).toLowerCase();
    return username === "everyone" || username === "here" || users.some(user => user.username.toLowerCase() === username);
  }) : [];
  function syncScroll() {
    if (mirrorRef.current && inputRef.current) mirrorRef.current.scrollTop = inputRef.current.scrollTop;
  }
  useLayoutEffect(syncScroll, [value]);
  let end = 0;
  const highlighted = mentions.map(match => {
    const start = match.index;
    const prefix = value.slice(end, start);
    end = start + match[0].length;
    return <span key={start}>{prefix}<mark>{match[0]}</mark></span>;
  });
  return <div className="mention-editor">
    {mentions.length > 0 && <div ref={mirrorRef} className={`composer-input ${className} mention-mirror`} aria-hidden="true" dir="auto">
      {highlighted}{value.slice(end)}{"\u200b"}
    </div>}
    <textarea maxLength={16_000} {...props} className={`composer-input ${className} mention-input`} dir="auto" ref={inputRef}
      value={value} onScroll={event => { syncScroll(); onScroll?.(event); }} />
  </div>;
}

import { Glass, Input, ScrollArea } from "glisse";
import { Hash, SendHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { api, type Channel, type Message } from "../lib/api";
import { on } from "../lib/events";
import { toast } from "../lib/toast";
import { dayOf, timeOf } from "../lib/util";
import { Avatar } from "./Avatar";

export function ChatView({ channel, selfName }: { channel: Channel; selfName: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const bottom = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    let live = true;
    setLoading(true); setMessages([]); stick.current = true;
    api<Message[]>(`/channels/${channel.id}/messages`).then((m) => live && (setMessages((prev) => { const seen = new Set(m.map((x) => x.id)); return [...m, ...prev.filter((x) => !seen.has(x.id))]; }), setLoading(false))).catch((e) => toast(e.message, "error"));
    const off = on("message", (m: Message) => {
      if (m.channel_id === channel.id) setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
    });
    return () => { live = false; off(); };
  }, [channel.id]);

  useLayoutEffect(() => { if (stick.current) bottom.current?.scrollIntoView({ block: "end" }); }, [messages]);

  async function send() {
    const content = draft.trim();
    if (!content) return;
    setDraft("");
    try { await api(`/channels/${channel.id}/messages`, "POST", { content }); } catch (e) { toast((e as Error).message, "error"); setDraft(content); }
  }

  let lastDay = "";
  return (
    <section className="chat">
      <ScrollArea className="messages" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {!loading && messages.length === 0 && (
          <div className="empty"><Hash size={40} /><h3>Welcome to #{channel.name}</h3><p>This is the start of the channel. Say hi!</p></div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const day = dayOf(m.created_at);
          const newDay = day !== lastDay; lastDay = day;
          const grouped = !newDay && prev && prev.author_id === m.author_id && m.created_at - prev.created_at < 300;
          return (
            <div key={m.id}>
              {newDay && <div className="day"><span>{day}</span></div>}
              <div className={"msg" + (grouped ? " grouped" : "")}>
                {grouped ? <time className="gutter">{timeOf(m.created_at)}</time> : <Avatar name={m.author} size={40} />}
                <div className="body">
                  {!grouped && <div className="meta"><b className={m.author === selfName ? "me" : ""}>{m.author}</b><time>{timeOf(m.created_at)}</time></div>}
                  <p>{m.content}</p>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </ScrollArea>
      <Glass className="composer" variant="regular">
        <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <Input aria-label={`Message #${channel.name}`} placeholder={`Message #${channel.name}`} value={draft} onValueChange={setDraft} maxLength={4000} autoComplete="off" />
          <button type="submit" className="send" aria-label="Send message" disabled={!draft.trim()}><SendHorizontal size={18} /></button>
        </form>
      </Glass>
    </section>
  );
}

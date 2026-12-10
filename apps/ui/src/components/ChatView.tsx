import { Button, Glass, ScrollArea } from "glisse";
import { Check, Download, FileText, Hash, MessageCircle, Paperclip, Pencil, SendHorizontal, Trash2, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { api, type Attachment, type Channel, type DmMessage, fetchAttachmentBlob, type Message, uploadFile, type User } from "../lib/api";
import { on, send as sendWs } from "../lib/events";
import { toast } from "../lib/toast";
import { dayOf, timeOf } from "../lib/util";
import { Avatar } from "./Avatar";

interface TimelineMsg {
  id: string;
  authorId: string;
  author: string;
  content: string;
  createdAt: number;
  editedAt?: number | null;
  attachment?: Attachment | null;
}

const blobCache = new Map<string, string>();
const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);

function AttachmentView({ att }: { att: Attachment }) {
  const isImage = att.mime.startsWith("image/");
  const [url, setUrl] = useState<string | null>(() => (isImage ? blobCache.get(att.id) ?? null : null));

  useEffect(() => {
    if (!isImage || url) return;
    let live = true;
    fetchAttachmentBlob(att.id)
      .then((blob) => {
        const obj = URL.createObjectURL(blob);
        blobCache.set(att.id, obj);
        if (live) setUrl(obj);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [att.id, isImage, url]);

  async function download() {
    try {
      let href = blobCache.get(att.id);
      if (!href) {
        const blob = await fetchAttachmentBlob(att.id);
        href = URL.createObjectURL(blob);
        blobCache.set(att.id, href);
      }
      const a = document.createElement("a");
      a.href = href;
      a.download = att.filename;
      a.click();
    } catch {
      toast("Failed to download file", "error");
    }
  }

  if (isImage) {
    return (
      <div className="att-img-wrap">
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" title={att.filename}>
            <img className="att-img" src={url} alt={att.filename} loading="lazy" />
          </a>
        ) : (
          <div className="att-loading">Loading {att.filename}…</div>
        )}
      </div>
    );
  }

  return (
    <div className="att-file">
      <FileText size={18} />
      <div className="att-meta">
        <b>{att.filename}</b>
        <small>{formatBytes(att.size)}</small>
      </div>
      <Button size="sm" icon={<Download size={14} />} aria-label={`Download ${att.filename}`} onClick={() => void download()} />
    </div>
  );
}

const URL_RE = /(https?:\/\/[^\s<]+)/g;

function renderRichText(text: string): ReactNode {
  const parts = text.split(URL_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <a key={idx} className="msg-link" href={part} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

interface TimelineProps {
  threadKey: string;
  uploadScope: "channel" | "dm";
  uploadScopeId: string;
  placeholder: string;
  emptyTitle: string;
  emptySubtitle: string;
  emptyIcon: ReactNode;
  selfId: string;
  selfName: string;
  canModerate: boolean;
  loadPage: (before?: number) => Promise<TimelineMsg[]>;
  onSend: (content: string, attachmentId?: string) => Promise<unknown>;
  onEdit: (id: string, content: string) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
  onTyping: () => void;
  subscribe: (handlers: {
    onAdd: (m: TimelineMsg) => void;
    onUpdate: (m: TimelineMsg) => void;
    onDelete: (id: string) => void;
    onTyping: (username: string) => void;
  }) => () => void;
}

function MessageTimeline({
  threadKey,
  uploadScope,
  uploadScopeId,
  placeholder,
  emptyTitle,
  emptySubtitle,
  emptyIcon,
  selfId,
  selfName,
  canModerate,
  loadPage,
  onSend,
  onEdit,
  onDelete,
  onTyping,
  subscribe,
}: TimelineProps) {
  const [messages, setMessages] = useState<TimelineMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [pendingAtt, setPendingAtt] = useState<Attachment | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [typers, setTypers] = useState<Record<string, number>>({});

  const bottom = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const lastTypingSent = useRef(0);
  const preserveScroll = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setMessages([]);
    setPendingAtt(null);
    setHasMore(false);
    setEditingId(null);
    setTypers({});
    stick.current = true;

    loadPage()
      .then((page) => {
        if (!live) return;
        setMessages((prev) => {
          const seen = new Set(page.map((x) => x.id));
          return [...page, ...prev.filter((x) => !seen.has(x.id))];
        });
        setHasMore(page.length >= 50);
        setLoading(false);
      })
      .catch((e) => {
        if (live) {
          toast((e as Error).message, "error");
          setLoading(false);
        }
      });

    const off = subscribe({
      onAdd: (m) => {
        setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
        setTypers((prev) => {
          if (!(m.author in prev)) return prev;
          const next = { ...prev };
          delete next[m.author];
          return next;
        });
      },
      onUpdate: (m) => {
        setMessages((prev) => prev.map((x) => (x.id === m.id ? m : x)));
      },
      onDelete: (id) => {
        setMessages((prev) => prev.filter((x) => x.id !== id));
      },
      onTyping: (username) => {
        setTypers((prev) => ({ ...prev, [username]: Date.now() + 4000 }));
      },
    });
    return () => {
      live = false;
      off();
    };
  }, [threadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Expire stale typing indicators.
  useEffect(() => {
    const names = Object.keys(typers);
    if (names.length === 0) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setTypers((prev) => {
        const next: Record<string, number> = {};
        let changed = false;
        for (const [k, exp] of Object.entries(prev)) {
          if (exp > now) next[k] = exp;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [typers]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (preserveScroll.current !== null && el) {
      const delta = el.scrollHeight - preserveScroll.current;
      el.scrollTop += delta;
      preserveScroll.current = null;
      return;
    }
    if (stick.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasMore || messages.length === 0) return;
    setLoadingOlder(true);
    const oldest = messages[0].createdAt;
    preserveScroll.current = scrollRef.current?.scrollHeight ?? null;
    try {
      const older = await loadPage(oldest);
      setHasMore(older.length >= 50);
      setMessages((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const fresh = older.filter((x) => !seen.has(x.id));
        return fresh.length ? [...fresh, ...prev] : prev;
      });
    } catch (e) {
      preserveScroll.current = null;
      toast((e as Error).message, "error");
    } finally {
      setLoadingOlder(false);
    }
  }, [hasMore, loadPage, loadingOlder, messages]);

  async function handleFile(file: File | undefined | null) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast("File exceeds the 10 MB limit", "error");
      return;
    }
    setUploading(true);
    try {
      setPendingAtt(await uploadFile(uploadScope, uploadScopeId, file));
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function submit() {
    const content = draft.trim();
    const att = pendingAtt;
    if (!content && !att) return;
    setDraft("");
    setPendingAtt(null);
    if (composerRef.current) composerRef.current.style.height = "";
    try {
      await onSend(content, att?.id);
    } catch (e) {
      toast((e as Error).message, "error");
      setDraft(content);
      setPendingAtt(att);
    }
  }

  async function saveEdit() {
    if (!editingId) return;
    const content = editDraft.trim();
    if (!content) return;
    const id = editingId;
    setEditingId(null);
    try {
      await onEdit(id, content);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function remove(id: string) {
    try {
      await onDelete(id);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  function onDraftChange(val: string) {
    setDraft(val);
    if (composerRef.current) {
      composerRef.current.style.height = "auto";
      composerRef.current.style.height = Math.min(composerRef.current.scrollHeight, 130) + "px";
    }
    const now = Date.now();
    if (val.trim() && now - lastTypingSent.current > 2500) {
      lastTypingSent.current = now;
      onTyping();
    }
  }

  const typingList = Object.keys(typers);
  let lastDay = "";

  return (
    <section
      className={"chat" + (dragging ? " drag-over" : "")}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void handleFile(e.dataTransfer.files?.[0]);
      }}
    >
      <ScrollArea
        ref={scrollRef}
        className="messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (el.scrollTop < 60 && hasMore && !loadingOlder) void loadOlder();
        }}
      >
        {hasMore && (
          <div className="load-older">
            <Button size="sm" loading={loadingOlder} onClick={() => void loadOlder()}>
              Load older messages
            </Button>
          </div>
        )}
        {!loading && messages.length === 0 && (
          <div className="empty">
            {emptyIcon}
            <h3>{emptyTitle}</h3>
            <p>{emptySubtitle}</p>
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const day = dayOf(m.createdAt);
          const newDay = day !== lastDay;
          lastDay = day;
          const grouped = !newDay && prev && prev.authorId === m.authorId && m.createdAt - prev.createdAt < 300;
          const mine = m.authorId === selfId;
          const canDelete = mine || canModerate;
          const isEditing = editingId === m.id;
          return (
            <div key={m.id}>
              {newDay && <div className="day"><span>{day}</span></div>}
              <div className={"msg" + (grouped ? " grouped" : "")}>
                {grouped ? <time className="gutter">{timeOf(m.createdAt)}</time> : <Avatar name={m.author} size={40} />}
                <div className="body">
                  {!grouped && (
                    <div className="meta">
                      <b className={m.author === selfName ? "me" : ""}>{m.author}</b>
                      <time>{timeOf(m.createdAt)}</time>
                      {m.editedAt && <span className="edited">(edited)</span>}
                    </div>
                  )}
                  {isEditing ? (
                    <div className="edit-box">
                      <textarea
                        className="composer-input edit-input"
                        value={editDraft}
                        rows={2}
                        maxLength={4000}
                        autoFocus
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void saveEdit(); }
                          if (e.key === "Escape") setEditingId(null);
                        }}
                      />
                      <div className="edit-actions">
                        <Button size="sm" icon={<Check size={14} />} variant="filled" aria-label="Save edit" onClick={() => void saveEdit()} />
                        <Button size="sm" icon={<X size={14} />} aria-label="Cancel edit" onClick={() => setEditingId(null)} />
                      </div>
                    </div>
                  ) : (
                    <>
                      {m.content && (
                        <p>
                          {renderRichText(m.content)}
                          {grouped && m.editedAt && <span className="edited"> (edited)</span>}
                        </p>
                      )}
                      {m.attachment && <AttachmentView att={m.attachment} />}
                    </>
                  )}
                </div>
                {!isEditing && (mine || canDelete) && (
                  <div className="msg-actions">
                    {mine && (
                      <button
                        type="button"
                        className="msg-act"
                        aria-label="Edit message"
                        title="Edit"
                        onClick={() => { setEditingId(m.id); setEditDraft(m.content); }}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        className="msg-act danger"
                        aria-label="Delete message"
                        title="Delete"
                        onClick={() => void remove(m.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </ScrollArea>

      {typingList.length > 0 && (
        <div className="typing-bar" aria-live="polite">
          {typingList.length === 1
            ? `${typingList[0]} is typing…`
            : `${typingList.slice(0, 3).join(", ")} are typing…`}
        </div>
      )}

      {pendingAtt && (
        <div className="att-pending">
          <FileText size={15} />
          <span>{pendingAtt.filename} ({formatBytes(pendingAtt.size)})</span>
          <button type="button" className="msg-act" aria-label="Remove attachment" onClick={() => setPendingAtt(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      <Glass className="composer" variant="regular">
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input
            ref={fileRef}
            type="file"
            hidden
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          <Button
            size="sm"
            loading={uploading}
            icon={<Paperclip size={16} />}
            aria-label="Attach file"
            title="Attach file (max 10 MB)"
            onClick={() => fileRef.current?.click()}
          />
          <textarea
            ref={composerRef}
            className="composer-input"
            aria-label={placeholder}
            placeholder={placeholder}
            value={draft}
            rows={1}
            maxLength={4000}
            onChange={(e) => onDraftChange(e.target.value)}
            onPaste={(e) => {
              const file = [...e.clipboardData.items].find((i) => i.kind === "file")?.getAsFile();
              if (file) {
                e.preventDefault();
                void handleFile(file);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <button type="submit" className="send" aria-label="Send message" disabled={(!draft.trim() && !pendingAtt) || uploading}>
            <SendHorizontal size={18} />
          </button>
        </form>
      </Glass>
    </section>
  );
}

const fromChannelMsg = (m: Message): TimelineMsg => ({
  id: m.id,
  authorId: m.author_id,
  author: m.author,
  content: m.content,
  createdAt: m.created_at,
  editedAt: m.edited_at,
  attachment: m.attachment,
});

const fromDmMsg = (m: DmMessage): TimelineMsg => ({
  id: m.id,
  authorId: m.sender_id,
  author: m.sender,
  content: m.content,
  createdAt: m.created_at,
  editedAt: m.edited_at,
  attachment: m.attachment,
});

export function ChatView({
  channel,
  selfId,
  selfName,
  canModerate,
}: {
  channel: Channel;
  selfId: string;
  selfName: string;
  canModerate: boolean;
}) {
  return (
    <MessageTimeline
      threadKey={`ch:${channel.id}`}
      uploadScope="channel"
      uploadScopeId={channel.id}
      placeholder={`Message #${channel.name} (Shift+Enter for new line)`}
      emptyTitle={`Welcome to #${channel.name}`}
      emptySubtitle="This is the start of the channel. Say hi!"
      emptyIcon={<Hash size={40} />}
      selfId={selfId}
      selfName={selfName}
      canModerate={canModerate}
      loadPage={async (before) => {
        const q = before ? `?before=${before}&limit=50` : "?limit=50";
        return (await api<Message[]>(`/channels/${channel.id}/messages${q}`)).map(fromChannelMsg);
      }}
      onSend={(content, attachment_id) => api(`/channels/${channel.id}/messages`, "POST", { content, attachment_id })}
      onEdit={(id, content) => api(`/channels/${channel.id}/messages/${id}`, "PATCH", { content })}
      onDelete={(id) => api(`/channels/${channel.id}/messages/${id}`, "DELETE")}
      onTyping={() => sendWs("typing.channel", { channel_id: channel.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onTyping }) => {
        const u1 = on("message", (m: Message) => { if (m.channel_id === channel.id) onAdd(fromChannelMsg(m)); });
        const u2 = on("message.updated", (m: Message) => { if (m.channel_id === channel.id) onUpdate(fromChannelMsg(m)); });
        const u3 = on("message.deleted", (d: { id: string; channel_id: string }) => { if (d.channel_id === channel.id) onDelete(d.id); });
        const u4 = on("typing", (d: { scope: string; channel_id?: string; username: string }) => {
          if (d.scope === "channel" && d.channel_id === channel.id) onTyping(d.username);
        });
        return () => { u1(); u2(); u3(); u4(); };
      }}
    />
  );
}

export function DmView({
  peer,
  selfId,
  selfName,
}: {
  peer: User;
  selfId: string;
  selfName: string;
}) {
  return (
    <MessageTimeline
      threadKey={`dm:${peer.id}`}
      uploadScope="dm"
      uploadScopeId={peer.id}
      placeholder={`Message @${peer.username} (Shift+Enter for new line)`}
      emptyTitle={`Direct messages with ${peer.username}`}
      emptySubtitle="This is the beginning of your private conversation."
      emptyIcon={<MessageCircle size={40} />}
      selfId={selfId}
      selfName={selfName}
      canModerate={false}
      loadPage={async (before) => {
        const q = before ? `?before=${before}&limit=50` : "?limit=50";
        return (await api<DmMessage[]>(`/dms/${peer.id}/messages${q}`)).map(fromDmMsg);
      }}
      onSend={(content, attachment_id) => api(`/dms/${peer.id}/messages`, "POST", { content, attachment_id })}
      onEdit={(id, content) => api(`/dms/${peer.id}/messages/${id}`, "PATCH", { content })}
      onDelete={(id) => api(`/dms/${peer.id}/messages/${id}`, "DELETE")}
      onTyping={() => sendWs("typing.dm", { peer_id: peer.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onTyping }) => {
        const belongs = (s: string, r: string) => (s === peer.id && r === selfId) || (s === selfId && r === peer.id);
        const u1 = on("dm.message", (m: DmMessage) => { if (belongs(m.sender_id, m.recipient_id)) onAdd(fromDmMsg(m)); });
        const u2 = on("dm.updated", (m: DmMessage) => { if (belongs(m.sender_id, m.recipient_id)) onUpdate(fromDmMsg(m)); });
        const u3 = on("dm.deleted", (d: { id: string; sender_id: string; recipient_id: string }) => {
          if (belongs(d.sender_id, d.recipient_id)) onDelete(d.id);
        });
        const u4 = on("typing", (d: { scope: string; peer_id?: string; username: string }) => {
          if (d.scope === "dm" && d.peer_id === peer.id) onTyping(d.username);
        });
        return () => { u1(); u2(); u3(); u4(); };
      }}
    />
  );
}

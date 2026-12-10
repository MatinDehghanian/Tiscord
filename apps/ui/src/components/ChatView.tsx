import { Check, Download, ExternalLink, FileArchive, FileText, Film, Globe, Hash, MessageSquare, Music, Paperclip, Pencil, SendHorizontal, Trash2, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  api,
  type Attachment,
  type Channel,
  type DmMessage,
  fetchAttachmentBlob,
  fetchLinkPreview,
  fetchLinkPreviewImage,
  type LinkPreview,
  type Message,
  uploadFile,
  type User,
} from "../lib/api";
import { on, send as sendWs } from "../lib/events";
import { extractUrls, findLinks, hostnameOf, normalizeLinksInText } from "../lib/links";
import { toast } from "../lib/toast";
import { dayOf, timeOf } from "../lib/util";
import { Avatar } from "./Avatar";
import { Button, Spinner } from "./ui";

interface TimelineMsg {
  id: string;
  authorId: string;
  author: string;
  content: string;
  createdAt: number;
  editedAt?: number | null;
  attachment?: Attachment | null;
}

interface PendingFile {
  file: File;
  previewUrl: string;
  kind: "image" | "video" | "audio" | "file";
}

const blobCache = new Map<string, string>();
const previewCache = new Map<string, LinkPreview | null>();
const previewInflight = new Map<string, Promise<LinkPreview | null>>();
const previewImgCache = new Map<string, string>();
const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;

function getLinkPreview(url: string): Promise<LinkPreview | null> {
  if (previewCache.has(url)) return Promise.resolve(previewCache.get(url) ?? null);
  let p = previewInflight.get(url);
  if (!p) {
    p = fetchLinkPreview(url)
      .then((res) => {
        previewCache.set(url, res);
        previewInflight.delete(url);
        return res;
      })
      .catch(() => {
        previewCache.set(url, null);
        previewInflight.delete(url);
        return null;
      });
    previewInflight.set(url, p);
  }
  return p;
}

function LinkPreviewCard({ url }: { url: string }) {
  const [data, setData] = useState<LinkPreview | null>(() => previewCache.get(url) ?? null);
  const [imgSrc, setImgSrc] = useState<string | null>(() => {
    const img = previewCache.get(url)?.image;
    return img ? previewImgCache.get(img) ?? null : null;
  });
  const [iconSrc, setIconSrc] = useState<string | null>(() => {
    const ico = previewCache.get(url)?.icon;
    return ico ? previewImgCache.get(ico) ?? null : null;
  });

  useEffect(() => {
    if (previewCache.has(url)) {
      setData(previewCache.get(url) ?? null);
      return;
    }
    let live = true;
    void getLinkPreview(url).then((p) => { if (live) setData(p); });
    return () => { live = false; };
  }, [url]);

  useEffect(() => {
    const imgUrl = data?.image;
    if (!imgUrl) return;
    if (previewImgCache.has(imgUrl)) {
      setImgSrc(previewImgCache.get(imgUrl) ?? null);
      return;
    }
    let live = true;
    fetchLinkPreviewImage(imgUrl)
      .then((blob) => {
        const obj = URL.createObjectURL(blob);
        previewImgCache.set(imgUrl, obj);
        if (live) setImgSrc(obj);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [data?.image]);

  useEffect(() => {
    const iconUrl = data?.icon;
    if (!iconUrl) return;
    if (previewImgCache.has(iconUrl)) {
      setIconSrc(previewImgCache.get(iconUrl) ?? null);
      return;
    }
    let live = true;
    fetchLinkPreviewImage(iconUrl)
      .then((blob) => {
        const obj = URL.createObjectURL(blob);
        previewImgCache.set(iconUrl, obj);
        if (live) setIconSrc(obj);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [data?.icon]);

  if (!data || (!data.title && !data.description && !imgSrc)) return null;

  return (
    <a className="link-card" href={data.url || url} target="_blank" rel="noopener noreferrer">
      <div className="link-card-body">
        <div className="link-site">
          {iconSrc ? <img className="link-favicon" src={iconSrc} alt="" /> : <Globe size={12} strokeWidth={1.8} />}
          <span dir="auto">{data.site_name || hostnameOf(url)}</span>
          <ExternalLink size={11} strokeWidth={1.8} />
        </div>
        {data.title && <div className="link-title" dir="auto">{data.title}</div>}
        {data.description && <p className="link-desc" dir="auto">{data.description}</p>}
      </div>
      {imgSrc && <img className="link-img" src={imgSrc} alt="" loading="lazy" />}
    </a>
  );
}

function classifyMime(mime: string): PendingFile["kind"] {
  if (/^image\/(png|jpeg|gif|webp)$/i.test(mime)) return "image";
  if (/^video\/(mp4|webm)$/i.test(mime)) return "video";
  if (/^audio\/(mpeg|ogg|wav)$/i.test(mime)) return "audio";
  return "file";
}

function fileIconFor(filename: string, mime: string) {
  if (mime.startsWith("video/")) return <Film size={22} strokeWidth={1.7} />;
  if (mime.startsWith("audio/")) return <Music size={22} strokeWidth={1.7} />;
  if (mime === "application/zip" || /\.(zip|rar|7z|tar|gz)$/i.test(filename)) return <FileArchive size={22} strokeWidth={1.7} />;
  return <FileText size={22} strokeWidth={1.7} />;
}

function renderRichText(text: string): ReactNode {
  const links = findLinks(text);
  if (links.length === 0) return text;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    if (link.start > cursor) nodes.push(text.slice(cursor, link.start));
    nodes.push(
      <a key={i} className="msg-link" href={link.href} target="_blank" rel="noopener noreferrer">
        {link.raw}
      </a>,
    );
    cursor = link.end;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function AttachmentView({
  att,
  onZoomImage,
}: {
  att: Attachment;
  onZoomImage: (src: string, filename: string) => void;
}) {
  const kind = classifyMime(att.mime);
  const needsBlob = kind !== "file";
  const [url, setUrl] = useState<string | null>(() => (needsBlob ? blobCache.get(att.id) ?? null : null));

  useEffect(() => {
    if (!needsBlob || url) return;
    let live = true;
    fetchAttachmentBlob(att.id)
      .then((blob) => {
        const obj = URL.createObjectURL(blob);
        blobCache.set(att.id, obj);
        if (live) setUrl(obj);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [att.id, needsBlob, url]);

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

  if (kind === "image") {
    return (
      <div className="att-img-wrap">
        {url ? (
          <button type="button" className="att-img-btn" title={`View ${att.filename}`} onClick={() => onZoomImage(url, att.filename)}>
            <img className="att-img" src={url} alt={att.filename} loading="lazy" />
          </button>
        ) : (
          <div className="att-loading">Loading {att.filename}…</div>
        )}
      </div>
    );
  }

  if (kind === "video") {
    return (
      <div className="att-img-wrap">
        {url ? (
          <video className="att-video" src={url} controls preload="metadata" />
        ) : (
          <div className="att-loading">Loading {att.filename}…</div>
        )}
      </div>
    );
  }

  if (kind === "audio") {
    return (
      <div className="att-audio-card">
        <div className="att-audio-head">
          <Music size={15} strokeWidth={1.8} />
          <b>{att.filename}</b>
          <small>{formatBytes(att.size)}</small>
        </div>
        {url ? <audio className="att-audio" src={url} controls preload="metadata" /> : <div className="att-loading">Loading…</div>}
      </div>
    );
  }

  return (
    <div className="att-file">
      {fileIconFor(att.filename, att.mime)}
      <div className="att-meta">
        <b>{att.filename}</b>
        <small>{formatBytes(att.size)}</small>
      </div>
      <Button size="sm" variant="ghost" icon={<Download size={15} strokeWidth={1.8} />} aria-label={`Download ${att.filename}`} onClick={() => void download()} />
    </div>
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
  const [pending, setPending] = useState<PendingFile | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [typers, setTypers] = useState<Record<string, number>>({});
  const [lightbox, setLightbox] = useState<{ src: string; filename: string } | null>(null);

  const bottom = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const lastTypingSent = useRef(0);
  const preserveScroll = useRef<number | null>(null);

  const clearPending = useCallback((revoke = true) => {
    setPending((prev) => {
      if (prev && revoke) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setMessages([]);
    clearPending(true);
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
      onUpdate: (m) => setMessages((prev) => prev.map((x) => (x.id === m.id ? m : x))),
      onDelete: (id) => setMessages((prev) => prev.filter((x) => x.id !== id)),
      onTyping: (username) => setTypers((prev) => ({ ...prev, [username]: Date.now() + 4000 })),
    });
    return () => {
      live = false;
      off();
    };
  }, [threadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (Object.keys(typers).length === 0) return;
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
      el.scrollTop += el.scrollHeight - preserveScroll.current;
      preserveScroll.current = null;
      return;
    }
    if (stick.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasMore || messages.length === 0) return;
    setLoadingOlder(true);
    preserveScroll.current = scrollRef.current?.scrollHeight ?? null;
    try {
      const older = await loadPage(messages[0].createdAt);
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

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLightbox(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  function handleFile(file: File | undefined | null) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast("File exceeds the 10 MB limit", "error");
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    setPending((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return { file, previewUrl, kind: classifyMime(file.type) };
    });
    if (fileRef.current) fileRef.current.value = "";
    composerRef.current?.focus();
  }

  async function submit() {
    const content = normalizeLinksInText(draft.trim());
    const staged = pending;
    if ((!content && !staged) || sending) return;
    setSending(true);
    try {
      let attachmentId: string | undefined;
      if (staged) {
        const uploaded = await uploadFile(uploadScope, uploadScopeId, staged.file);
        attachmentId = uploaded.id;
        // Reuse local object URL so the sent message renders immediately with zero re-download.
        blobCache.set(uploaded.id, staged.previewUrl);
      }
      setDraft("");
      clearPending(false);
      if (composerRef.current) composerRef.current.style.height = "";
      await onSend(content, attachmentId);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSending(false);
    }
  }

  async function saveEdit() {
    if (!editingId) return;
    const content = normalizeLinksInText(editDraft.trim());
    if (!content) return;
    const id = editingId;
    setEditingId(null);
    try {
      await onEdit(id, content);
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
      <div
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
          <div className="empty-state">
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
                {grouped ? <time className="gutter">{timeOf(m.createdAt)}</time> : <Avatar name={m.author} size={38} />}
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
                        <Button size="sm" variant="primary" icon={<Check size={14} />} onClick={() => void saveEdit()}>Save</Button>
                        <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={() => setEditingId(null)}>Cancel</Button>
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
                      {m.content && extractUrls(m.content).length > 0 && (
                        <div className="link-previews">
                          {extractUrls(m.content).map((u) => (
                            <LinkPreviewCard key={u} url={u} />
                          ))}
                        </div>
                      )}
                      {m.attachment && (
                        <AttachmentView
                          att={m.attachment}
                          onZoomImage={(src, filename) => setLightbox({ src, filename })}
                        />
                      )}
                    </>
                  )}
                </div>
                {!isEditing && (mine || canDelete) && (
                  <div className="msg-actions">
                    {mine && (
                      <button type="button" className="msg-act" aria-label="Edit message" title="Edit" onClick={() => { setEditingId(m.id); setEditDraft(m.content); }}>
                        <Pencil size={14} strokeWidth={1.8} />
                      </button>
                    )}
                    {canDelete && (
                      <button type="button" className="msg-act danger" aria-label="Delete message" title="Delete" onClick={() => void onDelete(m.id).catch((e) => toast((e as Error).message, "error"))}>
                        <Trash2 size={14} strokeWidth={1.8} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      {typingList.length > 0 && (
        <div className="typing-bar" aria-live="polite">
          {typingList.length === 1 ? `${typingList[0]} is typing…` : `${typingList.slice(0, 3).join(", ")} are typing…`}
        </div>
      )}

      {pending && (
        <div className="att-preview-tray">
          <div className={"att-preview-card" + (sending ? " busy" : "")}>
            <button
              type="button"
              className="att-preview-remove"
              aria-label="Remove attachment"
              title="Remove attachment"
              disabled={sending}
              onClick={() => clearPending(true)}
            >
              <X size={14} strokeWidth={2.2} />
            </button>

            {pending.kind === "image" ? (
              <div className="att-preview-media">
                <img src={pending.previewUrl} alt={pending.file.name} />
                {sending && <div className="att-preview-busy"><Spinner size={20} /></div>}
              </div>
            ) : pending.kind === "video" ? (
              <div className="att-preview-media">
                <video src={pending.previewUrl} muted preload="metadata" />
                {sending && <div className="att-preview-busy"><Spinner size={20} /></div>}
              </div>
            ) : pending.kind === "audio" ? (
              <div className="att-preview-audio">
                <Music size={20} strokeWidth={1.8} />
                <audio src={pending.previewUrl} controls preload="metadata" />
              </div>
            ) : (
              <div className="att-preview-icon">
                {fileIconFor(pending.file.name, pending.file.type)}
              </div>
            )}

            <div className="att-preview-caption">
              <b title={pending.file.name}>{pending.file.name}</b>
              <small>{sending ? "Uploading…" : formatBytes(pending.file.size)}</small>
            </div>
          </div>
        </div>
      )}

      <div className="composer-wrap">
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input ref={fileRef} type="file" hidden onChange={(e) => handleFile(e.target.files?.[0])} />
          <Button
            size="sm"
            variant="ghost"
            disabled={sending}
            icon={<Paperclip size={17} strokeWidth={1.8} />}
            aria-label="Attach file"
            title="Attach file or paste image (max 10 MB)"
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
                handleFile(file);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={sending}
            icon={<SendHorizontal size={16} strokeWidth={1.8} />}
            aria-label="Send message"
            disabled={!draft.trim() && !pending}
          />
        </form>
      </div>

      {lightbox && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label={lightbox.filename} onClick={() => setLightbox(null)}>
          <div className="lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-bar">
              <span>{lightbox.filename}</span>
              <div className="lightbox-actions">
                <a className="ui-btn ui-btn-secondary ui-btn-sm" href={lightbox.src} download={lightbox.filename}>
                  <Download size={14} strokeWidth={1.8} />
                  <span>Download</span>
                </a>
                <button type="button" className="ui-close" aria-label="Close" onClick={() => setLightbox(null)}>
                  <X size={16} strokeWidth={2} />
                </button>
              </div>
            </div>
            <img className="lightbox-img" src={lightbox.src} alt={lightbox.filename} />
          </div>
        </div>
      )}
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
      placeholder={`Message #${channel.name}`}
      emptyTitle={`Welcome to #${channel.name}`}
      emptySubtitle="This is the start of the channel. Say hi, drag a file, or paste a screenshot."
      emptyIcon={<Hash size={36} strokeWidth={1.5} />}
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
      placeholder={`Message @${peer.username}`}
      emptyTitle={`Chat with ${peer.username}`}
      emptySubtitle="This is the start of your private conversation."
      emptyIcon={<MessageSquare size={36} strokeWidth={1.5} />}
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

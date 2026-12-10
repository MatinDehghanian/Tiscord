import {
  Check,
  Clock,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  Film,
  Globe,
  Hash,
  MessageSquare,
  MessageSquareText,
  Music,
  Paperclip,
  Pencil,
  Pin,
  Reply,
  Search,
  SendHorizontal,
  Smile,
  SmilePlus,
  Trash2,
  User as UserIcon,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  api,
  type Attachment,
  type Channel,
  type DmMessage,
  fetchAttachmentBlob,
  fetchLinkPreview,
  fetchLinkPreviewImage,
  type GuildEmoji,
  type GuildSticker,
  type LinkPreview,
  type Message,
  type Reaction,
  type ReplyRef,
  type ThreadInfo,
  uploadFile,
  type User,
} from "../lib/api";
import { on, send as sendWs } from "../lib/events";
import { extractUrls, hostnameOf, normalizeLinksInText } from "../lib/links";
import { mentionsUser, RichMessage } from "../lib/markdown";
import { toast } from "../lib/toast";
import { dayOf, timeOf } from "../lib/util";
import { Avatar } from "./Avatar";
import { PinsDrawer } from "./ChatPanels";
import { type CtxItem, openContextMenu } from "./ContextMenu";
import { EmojiPicker, ReactionIcon } from "./EmojiPicker";
import { Button, Spinner } from "./ui";

const QUICK_EMOJIS = ["👍", "❤️", "😂", "🔥", "🎉", "👀", "😮", "😢", "🙏", "💯"];

interface TimelineMsg {
  id: string;
  authorId: string;
  author: string;
  authorAvatarUpdatedAt?: number | null;
  content: string;
  createdAt: number;
  editedAt?: number | null;
  pinnedAt?: number | null;
  threadId?: string | null;
  threadCount?: number;
  attachment?: Attachment | null;
  replyTo?: ReplyRef | null;
  reactions: Reaction[];
}

interface ReactionEvent {
  messageId: string;
  emoji: string;
  userId: string;
  added: boolean;
  count: number;
}

interface PendingFile {
  file: File;
  previewUrl: string;
  kind: "image" | "video" | "audio" | "file";
}

export interface MentionCandidate {
  id: string;
  username: string;
  avatar_updated_at?: number | null;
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

function applyReactionEvent(list: Reaction[], ev: ReactionEvent, selfId: string): Reaction[] {
  const idx = list.findIndex((r) => r.emoji === ev.emoji);
  const isMe = ev.userId === selfId;
  if (ev.count <= 0) {
    return idx >= 0 ? list.filter((_, i) => i !== idx) : list;
  }
  if (idx >= 0) {
    const next = [...list];
    next[idx] = { emoji: ev.emoji, count: ev.count, me: isMe ? ev.added : next[idx].me };
    return next;
  }
  return [...list, { emoji: ev.emoji, count: ev.count, me: isMe && ev.added }];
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
  mentionUsers: MentionCandidate[];
  avatarVersions: Record<string, number | null>;
  guildEmojis?: GuildEmoji[];
  guildStickers?: GuildSticker[];
  slowmodeSecs?: number;
  pinsChannelId?: string;
  pinsOpen?: boolean;
  onClosePins?: () => void;
  searchOpen: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
  onPin?: (id: string, pin: boolean) => Promise<unknown>;
  onOpenThread?: (msgId: string) => void;
  loadPage: (before?: number) => Promise<TimelineMsg[]>;
  onSearch: (query: string) => Promise<TimelineMsg[]>;
  onSend: (content: string, attachmentId?: string, replyToId?: string) => Promise<unknown>;
  onEdit: (id: string, content: string) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
  onReact: (id: string, emoji: string) => Promise<unknown>;
  onTyping: () => void;
  subscribe: (handlers: {
    onAdd: (m: TimelineMsg) => void;
    onUpdate: (m: TimelineMsg) => void;
    onDelete: (id: string) => void;
    onReaction: (ev: ReactionEvent) => void;
    onPinChange?: (id: string, pinnedAt: number | null) => void;
    onThreadChange?: (parentMsgId: string, threadId: string, count: number) => void;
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
  mentionUsers,
  avatarVersions,
  guildEmojis,
  guildStickers,
  slowmodeSecs,
  pinsChannelId,
  pinsOpen,
  onClosePins,
  searchOpen,
  onSetSearchOpen,
  onOpenProfile,
  onPin,
  onOpenThread,
  loadPage,
  onSearch,
  onSend,
  onEdit,
  onDelete,
  onReact,
  onTyping,
  subscribe,
}: TimelineProps) {
  const [messages, setMessages] = useState<TimelineMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PendingFile | null>(null);
  const [replyingTo, setReplyingTo] = useState<TimelineMsg | null>(null);
  const [pickerMsgId, setPickerMsgId] = useState<string | null>(null);
  const [composerEmojiOpen, setComposerEmojiOpen] = useState(false);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [typers, setTypers] = useState<Record<string, number>>({});
  const [lightbox, setLightbox] = useState<{ src: string; filename: string } | null>(null);

  // Search state
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<TimelineMsg[] | null>(null);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // @mention autocomplete state
  const [mentionIdx, setMentionIdx] = useState(0);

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
    setReplyingTo(null);
    setPickerMsgId(null);
    setHasMore(false);
    setEditingId(null);
    setTypers({});
    setSearchTerm("");
    setSearchResults(null);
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
      onReaction: (ev) =>
        setMessages((prev) =>
          prev.map((m) => (m.id === ev.messageId ? { ...m, reactions: applyReactionEvent(m.reactions, ev, selfId) } : m)),
        ),
      onPinChange: (id, pinnedAt) =>
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, pinnedAt } : m))),
      onThreadChange: (parentMsgId, threadId, count) =>
        setMessages((prev) =>
          prev.map((m) => (m.id === parentMsgId ? { ...m, threadId, threadCount: count } : m)),
        ),
      onTyping: (username) => setTypers((prev) => ({ ...prev, [username]: Date.now() + 4000 })),
    });
    return () => {
      live = false;
      off();
    };
  }, [threadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl+F / Cmd+F opens in-thread search; Escape closes picker or search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        onSetSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (e.key === "Escape") {
        if (pickerMsgId) setPickerMsgId(null);
        else if (composerEmojiOpen) setComposerEmojiOpen(false);
        else if (searchOpen) onSetSearchOpen(false);
        else if (replyingTo) setReplyingTo(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSetSearchOpen, pickerMsgId, replyingTo, searchOpen]);

  useEffect(() => {
    if (searchOpen) window.setTimeout(() => searchInputRef.current?.focus(), 0);
    else {
      setSearchTerm("");
      setSearchResults(null);
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!pickerMsgId) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest(".emoji-pop, .msg-act")) setPickerMsgId(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [pickerMsgId]);

  useEffect(() => {
    const q = searchTerm.trim();
    if (!searchOpen || !q) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    let live = true;
    const t = window.setTimeout(() => {
      onSearch(q)
        .then((res) => { if (live) { setSearchResults(res); setSearching(false); } })
        .catch(() => { if (live) setSearching(false); });
    }, 220);
    return () => { live = false; window.clearTimeout(t); };
  }, [onSearch, searchOpen, searchTerm]);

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

  const jumpToMessage = useCallback((id: string) => {
    const el = scrollRef.current?.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlashId(id);
      window.setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 1600);
    } else {
      toast("Message is outside the currently loaded page — load older messages to view it");
    }
  }, []);

  // Active @mention query at end of composer text.
  const activeMention = useMemo(() => {
    const m = draft.match(/(?:^|[\s(])@([a-zA-Z0-9_.-]{0,24})$/);
    if (!m) return null;
    const query = m[1].toLowerCase();
    const list = mentionUsers
      .filter((u) => u.username.toLowerCase().includes(query))
      .slice(0, 6);
    if (list.length === 0) return null;
    if (list.length === 1 && list[0].username.toLowerCase() === query) return null;
    return { tokenLen: m[1].length + 1, items: list };
  }, [draft, mentionUsers]);

  useEffect(() => { setMentionIdx(0); }, [activeMention?.items.length]);

  function applyMention(username: string) {
    if (!activeMention) return;
    const next = draft.slice(0, draft.length - activeMention.tokenLen) + `@${username} `;
    setDraft(next);
    composerRef.current?.focus();
  }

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
    const replyId = replyingTo?.id;
    if ((!content && !staged) || sending) return;
    setSending(true);
    try {
      let attachmentId: string | undefined;
      if (staged) {
        const uploaded = await uploadFile(uploadScope, uploadScopeId, staged.file);
        attachmentId = uploaded.id;
        blobCache.set(uploaded.id, staged.previewUrl);
      }
      setDraft("");
      clearPending(false);
      setReplyingTo(null);
      if (composerRef.current) composerRef.current.style.height = "";
      await onSend(content, attachmentId, replyId);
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

  function triggerReact(msgId: string, emoji: string) {
    setPickerMsgId(null);
    void onReact(msgId, emoji).catch((e) => toast((e as Error).message, "error"));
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
      {pinsChannelId && pinsOpen && onClosePins && (
        <PinsDrawer
          open={pinsOpen}
          channelId={pinsChannelId}
          selfName={selfName}
          canManagePins={canModerate}
          guildEmojis={guildEmojis}
          onJump={jumpToMessage}
          onClose={onClosePins}
        />
      )}

      {searchOpen && (
        <div className="search-bar">
          <div className="search-input-wrap">
            <Search size={15} strokeWidth={1.8} />
            <input
              ref={searchInputRef}
              className="search-input"
              aria-label="Search messages"
              placeholder="Search messages in this conversation…"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            {searching && <Spinner size={14} />}
            <button type="button" className="ui-close" aria-label="Close search" onClick={() => onSetSearchOpen(false)}>
              <X size={15} strokeWidth={2} />
            </button>
          </div>
          {searchResults !== null && (
            <div className="search-results">
              {searchResults.length === 0 ? (
                <div className="search-empty">No matching messages found.</div>
              ) : (
                searchResults.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="search-hit"
                    onClick={() => {
                      onSetSearchOpen(false);
                      jumpToMessage(r.id);
                    }}
                  >
                    <div className="search-hit-meta">
                      <b>{r.author}</b>
                      <time>{dayOf(r.createdAt)} · {timeOf(r.createdAt)}</time>
                    </div>
                    <span className="search-hit-text">{r.content}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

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
          const grouped =
            !newDay && !m.replyTo && prev && prev.authorId === m.authorId && m.createdAt - prev.createdAt < 300;
          const mine = m.authorId === selfId;
          const canDelete = mine || canModerate;
          const isEditing = editingId === m.id;
          const isMentioned = !mine && mentionsUser(m.content, selfName);
          const avVer = m.authorId in avatarVersions ? avatarVersions[m.authorId] : m.authorAvatarUpdatedAt;
          return (
            <div key={m.id}>
              {newDay && <div className="day"><span>{day}</span></div>}
              <div
                data-msg-id={m.id}
                className={
                  "msg" +
                  (grouped ? " grouped" : "") +
                  (isMentioned ? " mentioned" : "") +
                  (flashId === m.id ? " flash" : "")
                }
                onContextMenu={(e) => {
                  const anchorEl = (e.target instanceof HTMLElement ? e.target : null)?.closest("a[href]") as HTMLAnchorElement | null;
                  const sel = window.getSelection()?.toString().trim();
                  const items: CtxItem[] = [
                    { kind: "emojis", emojis: QUICK_EMOJIS.slice(0, 6), onPick: (em) => triggerReact(m.id, em) },
                    "separator",
                    {
                      label: "Reply",
                      icon: <Reply size={14} strokeWidth={1.8} />,
                      onSelect: () => { setReplyingTo(m); composerRef.current?.focus(); },
                    },
                    ...(onOpenThread
                      ? [{
                          label: m.threadId ? "Open Thread" : "Start Thread",
                          icon: <MessageSquareText size={14} strokeWidth={1.8} />,
                          onSelect: () => onOpenThread(m.id),
                        }]
                      : []),
                    ...(onPin && canModerate
                      ? [{
                          label: m.pinnedAt ? "Unpin Message" : "Pin Message",
                          icon: <Pin size={14} strokeWidth={1.8} />,
                          onSelect: () => void onPin(m.id, !m.pinnedAt).catch((err) => toast((err as Error).message, "error")),
                        }]
                      : []),
                    ...(sel
                      ? [{
                          label: "Copy Selection",
                          icon: <Copy size={14} strokeWidth={1.8} />,
                          onSelect: () => { void navigator.clipboard?.writeText(sel); toast("Copied selection"); },
                        }]
                      : []),
                    ...(m.content
                      ? [{
                          label: "Copy Message Text",
                          icon: <Copy size={14} strokeWidth={1.8} />,
                          onSelect: () => { void navigator.clipboard?.writeText(m.content); toast("Message copied"); },
                        }]
                      : []),
                    ...(anchorEl?.href
                      ? [
                          {
                            label: "Open Link",
                            icon: <ExternalLink size={14} strokeWidth={1.8} />,
                            onSelect: () => window.open(anchorEl.href, "_blank", "noopener,noreferrer"),
                          },
                          {
                            label: "Copy Link",
                            icon: <Copy size={14} strokeWidth={1.8} />,
                            onSelect: () => { void navigator.clipboard?.writeText(anchorEl.href); toast("Link copied"); },
                          },
                        ]
                      : []),
                    {
                      label: `View ${m.author}'s Profile`,
                      icon: <UserIcon size={14} strokeWidth={1.8} />,
                      onSelect: () => onOpenProfile(m.authorId, m.author, { x: e.clientX, y: e.clientY }),
                    },
                    "separator",
                    ...(mine
                      ? [{
                          label: "Edit Message",
                          icon: <Pencil size={14} strokeWidth={1.8} />,
                          onSelect: () => { setEditingId(m.id); setEditDraft(m.content); },
                        }]
                      : []),
                    ...(canDelete
                      ? [{
                          label: "Delete Message",
                          icon: <Trash2 size={14} strokeWidth={1.8} />,
                          destructive: true,
                          onSelect: () => void onDelete(m.id).catch((err) => toast((err as Error).message, "error")),
                        }]
                      : []),
                  ];
                  openContextMenu(e, items);
                }}
              >
                {grouped ? (
                  <time className="gutter">{timeOf(m.createdAt)}</time>
                ) : (
                  <button
                    type="button"
                    className="avatar-btn"
                    aria-label={`View ${m.author}'s profile`}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      onOpenProfile(m.authorId, m.author, { x: r.right + 8, y: r.top });
                    }}
                  >
                    <Avatar name={m.author} userId={m.authorId} avatarUpdatedAt={avVer} size={38} />
                  </button>
                )}
                <div className="body">
                  {m.replyTo && (
                    <button
                      type="button"
                      className="reply-ref"
                      onClick={() => jumpToMessage(m.replyTo!.id)}
                    >
                      <CornerUpLeft size={12} strokeWidth={2} />
                      <b>{m.replyTo.author}</b>
                      <span dir="auto">{m.replyTo.content}</span>
                    </button>
                  )}
                  {!grouped && (
                    <div className="meta">
                      <button
                        type="button"
                        className={"author-btn" + (m.author === selfName ? " me" : "")}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          onOpenProfile(m.authorId, m.author, { x: r.left, y: r.bottom + 6 });
                        }}
                      >
                        {m.author}
                      </button>
                      <time>{timeOf(m.createdAt)}</time>
                      {m.editedAt && <span className="edited">(edited)</span>}
                      {m.pinnedAt && (
                        <span className="pinned-tag" title="Pinned message">
                          <Pin size={11} strokeWidth={2} />
                          <span>Pinned</span>
                        </span>
                      )}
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
                        <RichMessage
                          content={m.content}
                          selfName={selfName}
                          edited={grouped && !!m.editedAt}
                          guildEmojis={guildEmojis}
                        />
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
                      {m.reactions.length > 0 && (
                        <div className="reactions-row">
                          {m.reactions.map((r) => (
                            <button
                              key={r.emoji}
                              type="button"
                              className={"reaction-pill" + (r.me ? " me" : "")}
                              onClick={() => triggerReact(m.id, r.emoji)}
                            >
                              <ReactionIcon emoji={r.emoji} />
                              <span className="rx-count">{r.count}</span>
                            </button>
                          ))}
                          <button
                            type="button"
                            className="reaction-pill add"
                            aria-label="Add reaction"
                            title="Add reaction"
                            onClick={() => setPickerMsgId((cur) => (cur === m.id ? null : m.id))}
                          >
                            <SmilePlus size={13} strokeWidth={1.8} />
                          </button>
                        </div>
                      )}
                      {m.threadId && onOpenThread && (
                        <button type="button" className="thread-chip" onClick={() => onOpenThread(m.id)}>
                          <MessageSquareText size={13} strokeWidth={2} />
                          <span>
                            {m.threadCount && m.threadCount > 0
                              ? `${m.threadCount} ${m.threadCount === 1 ? "reply" : "replies"} in Thread`
                              : "View Thread"}
                          </span>
                        </button>
                      )}
                    </>
                  )}
                </div>

                {!isEditing && (
                  <div className={"msg-actions" + (pickerMsgId === m.id ? " open" : "")}>
                    <button
                      type="button"
                      className="msg-act"
                      aria-label="Add reaction"
                      title="React"
                      onClick={() => setPickerMsgId((cur) => (cur === m.id ? null : m.id))}
                    >
                      <SmilePlus size={14} strokeWidth={1.8} />
                    </button>
                    <button
                      type="button"
                      className="msg-act"
                      aria-label="Reply to message"
                      title="Reply"
                      onClick={() => {
                        setReplyingTo(m);
                        composerRef.current?.focus();
                      }}
                    >
                      <Reply size={14} strokeWidth={1.8} />
                    </button>
                    {onOpenThread && (
                      <button
                        type="button"
                        className="msg-act"
                        aria-label={m.threadId ? "Open thread" : "Start thread"}
                        title={m.threadId ? "Open thread" : "Start thread"}
                        onClick={() => onOpenThread(m.id)}
                      >
                        <MessageSquareText size={14} strokeWidth={1.8} />
                      </button>
                    )}
                    {onPin && canModerate && (
                      <button
                        type="button"
                        className="msg-act"
                        aria-label={m.pinnedAt ? "Unpin message" : "Pin message"}
                        title={m.pinnedAt ? "Unpin" : "Pin"}
                        onClick={() => void onPin(m.id, !m.pinnedAt).catch((e) => toast((e as Error).message, "error"))}
                      >
                        <Pin size={14} strokeWidth={1.8} />
                      </button>
                    )}
                    {mine && (
                      <button
                        type="button"
                        className="msg-act"
                        aria-label="Edit message"
                        title="Edit"
                        onClick={() => { setEditingId(m.id); setEditDraft(m.content); }}
                      >
                        <Pencil size={14} strokeWidth={1.8} />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        className="msg-act danger"
                        aria-label="Delete message"
                        title="Delete"
                        onClick={() => void onDelete(m.id).catch((e) => toast((e as Error).message, "error"))}
                      >
                        <Trash2 size={14} strokeWidth={1.8} />
                      </button>
                    )}
                    {pickerMsgId === m.id && (
                      <div className="emoji-pop-rich" role="menu" aria-label="Pick reaction">
                        <EmojiPicker
                          guildEmojis={guildEmojis}
                          mode="reaction"
                          onPick={(em) => triggerReact(m.id, em)}
                        />
                      </div>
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
        {activeMention && (
          <div className="mention-pop" role="listbox" aria-label="Mention user">
            {activeMention.items.map((u, idx) => (
              <button
                key={u.id}
                type="button"
                role="option"
                aria-selected={idx === mentionIdx}
                className={"mention-opt" + (idx === mentionIdx ? " active" : "")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyMention(u.username);
                }}
              >
                <Avatar name={u.username} userId={u.id} avatarUpdatedAt={u.avatar_updated_at} size={22} />
                <span>@{u.username}</span>
              </button>
            ))}
          </div>
        )}

        {replyingTo && (
          <div className="reply-bar">
            <Reply size={14} strokeWidth={2} />
            <span>
              Replying to <b>{replyingTo.author}</b>
            </span>
            <small dir="auto">{replyingTo.content || "[Attachment]"}</small>
            <button type="button" className="ui-close" aria-label="Cancel reply" onClick={() => setReplyingTo(null)}>
              <X size={14} strokeWidth={2} />
            </button>
          </div>
        )}

        {composerEmojiOpen && (
          <div className="composer-emoji-pop">
            <EmojiPicker
              guildEmojis={guildEmojis}
              guildStickers={guildStickers}
              mode="text"
              onPick={(txt) => {
                setDraft((d) => d + txt);
                setComposerEmojiOpen(false);
                composerRef.current?.focus();
              }}
              onPickSticker={(st) => {
                setComposerEmojiOpen(false);
                const replyId = replyingTo?.id;
                setReplyingTo(null);
                void onSend(`[sticker:${st.id}:${st.name}]`, undefined, replyId).catch((err) =>
                  toast((err as Error).message, "error"),
                );
              }}
            />
          </div>
        )}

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
              if (activeMention) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIdx((i) => (i + 1) % activeMention.items.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIdx((i) => (i - 1 + activeMention.items.length) % activeMention.items.length);
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  applyMention(activeMention.items[mentionIdx]?.username ?? activeMention.items[0].username);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <Button
            size="sm"
            variant={composerEmojiOpen ? "secondary" : "ghost"}
            icon={<Smile size={17} strokeWidth={1.8} />}
            aria-label="Insert emoji"
            title="Emoji picker"
            onClick={() => setComposerEmojiOpen((o) => !o)}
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
        {slowmodeSecs && slowmodeSecs > 0 ? (
          <div className="slowmode-hint">
            <Clock size={12} strokeWidth={2} />
            <span>
              Slowmode enabled — 1 message every{" "}
              {slowmodeSecs >= 3600
                ? `${Math.round(slowmodeSecs / 3600)}h`
                : slowmodeSecs >= 60
                  ? `${Math.round(slowmodeSecs / 60)}m`
                  : `${slowmodeSecs}s`}
              {canModerate ? " (Moderators bypass)" : ""}
            </span>
          </div>
        ) : null}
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
  authorAvatarUpdatedAt: m.author_avatar_updated_at,
  content: m.content,
  createdAt: m.created_at,
  editedAt: m.edited_at,
  pinnedAt: m.pinned_at,
  threadId: m.thread_id,
  threadCount: m.thread_count ?? 0,
  attachment: m.attachment,
  replyTo: m.reply_to,
  reactions: m.reactions ?? [],
});

const fromDmMsg = (m: DmMessage): TimelineMsg => ({
  id: m.id,
  authorId: m.sender_id,
  author: m.sender,
  authorAvatarUpdatedAt: m.sender_avatar_updated_at,
  content: m.content,
  createdAt: m.created_at,
  editedAt: m.edited_at,
  attachment: m.attachment,
  replyTo: m.reply_to,
  reactions: m.reactions ?? [],
});

export function ChatView({
  channel,
  selfId,
  selfName,
  canModerate,
  mentionUsers,
  avatarVersions,
  guildEmojis,
  guildStickers,
  pinsOpen,
  onClosePins,
  onOpenThread,
  searchOpen,
  onSetSearchOpen,
  onOpenProfile,
}: {
  channel: Channel;
  selfId: string;
  selfName: string;
  canModerate: boolean;
  mentionUsers: MentionCandidate[];
  avatarVersions: Record<string, number | null>;
  guildEmojis?: GuildEmoji[];
  guildStickers?: GuildSticker[];
  pinsOpen?: boolean;
  onClosePins?: () => void;
  onOpenThread?: (thread: ThreadInfo) => void;
  searchOpen: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
}) {
  return (
    <MessageTimeline
      threadKey={`ch:${channel.id}`}
      uploadScope="channel"
      uploadScopeId={channel.id}
      placeholder={`Message #${channel.name}`}
      emptyTitle={`Welcome to #${channel.name}`}
      emptySubtitle="This is the start of the channel. Say hi, use **markdown**, drag a file, or paste a screenshot."
      emptyIcon={<Hash size={36} strokeWidth={1.5} />}
      selfId={selfId}
      selfName={selfName}
      canModerate={canModerate}
      mentionUsers={mentionUsers}
      avatarVersions={avatarVersions}
      guildEmojis={guildEmojis}
      guildStickers={guildStickers}
      slowmodeSecs={channel.slowmode_secs}
      pinsChannelId={channel.id}
      pinsOpen={pinsOpen}
      onClosePins={onClosePins}
      searchOpen={searchOpen}
      onSetSearchOpen={onSetSearchOpen}
      onOpenProfile={onOpenProfile}
      onPin={(id, pin) => api(`/channels/${channel.id}/pins/${id}`, pin ? "PUT" : "DELETE")}
      onOpenThread={
        onOpenThread
          ? (msgId) => {
              void api<ThreadInfo>(`/channels/${channel.id}/messages/${msgId}/thread`, "POST", {})
                .then((t) => onOpenThread(t))
                .catch((e) => toast((e as Error).message, "error"));
            }
          : undefined
      }
      loadPage={async (before) => {
        const q = before ? `?before=${before}&limit=50` : "?limit=50";
        return (await api<Message[]>(`/channels/${channel.id}/messages${q}`)).map(fromChannelMsg);
      }}
      onSearch={async (query) =>
        (await api<Message[]>(`/channels/${channel.id}/messages?q=${encodeURIComponent(query)}&limit=25`)).map(fromChannelMsg)
      }
      onSend={(content, attachment_id, reply_to_id) =>
        api(`/channels/${channel.id}/messages`, "POST", { content, attachment_id, reply_to_id })
      }
      onEdit={(id, content) => api(`/channels/${channel.id}/messages/${id}`, "PATCH", { content })}
      onDelete={(id) => api(`/channels/${channel.id}/messages/${id}`, "DELETE")}
      onReact={(id, emoji) => api(`/channels/${channel.id}/messages/${id}/reactions`, "PUT", { emoji })}
      onTyping={() => sendWs("typing.channel", { channel_id: channel.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onReaction, onPinChange, onThreadChange, onTyping }) => {
        const u1 = on("message", (m: Message) => { if (m.channel_id === channel.id) onAdd(fromChannelMsg(m)); });
        const u2 = on("message.updated", (m: Message) => { if (m.channel_id === channel.id) onUpdate(fromChannelMsg(m)); });
        const u3 = on("message.deleted", (d: { id: string; channel_id: string }) => { if (d.channel_id === channel.id) onDelete(d.id); });
        const u4 = on("message.reaction", (d: { channel_id: string; message_id: string; emoji: string; user_id: string; added: boolean; count: number }) => {
          if (d.channel_id === channel.id) {
            onReaction({ messageId: d.message_id, emoji: d.emoji, userId: d.user_id, added: d.added, count: d.count });
          }
        });
        const u5 = on("typing", (d: { scope: string; channel_id?: string; username: string }) => {
          if (d.scope === "channel" && d.channel_id === channel.id) onTyping(d.username);
        });
        const u6 = on("message.pinned", (d: { channel_id: string; id: string; pinned_at: number | null }) => {
          if (d.channel_id === channel.id) onPinChange?.(d.id, d.pinned_at);
        });
        const u7 = on("thread.created", (t: ThreadInfo) => {
          if (t.channel_id === channel.id) onThreadChange?.(t.parent_message_id, t.id, t.message_count ?? 0);
        });
        const u8 = on("thread.message", (d: { channel_id: string; parent_message_id: string; message_count: number; message: { thread_id: string } }) => {
          if (d.channel_id === channel.id) onThreadChange?.(d.parent_message_id, d.message.thread_id, d.message_count);
        });
        return () => { u1(); u2(); u3(); u4(); u5(); u6(); u7(); u8(); };
      }}
    />
  );
}

export function DmView({
  peer,
  selfId,
  selfName,
  avatarVersions,
  searchOpen,
  onSetSearchOpen,
  onOpenProfile,
}: {
  peer: User;
  selfId: string;
  selfName: string;
  avatarVersions: Record<string, number | null>;
  searchOpen: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
}) {
  const mentionUsers = useMemo(
    () => [{ id: peer.id, username: peer.username, avatar_updated_at: peer.avatar_updated_at }],
    [peer.avatar_updated_at, peer.id, peer.username],
  );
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
      mentionUsers={mentionUsers}
      avatarVersions={avatarVersions}
      searchOpen={searchOpen}
      onSetSearchOpen={onSetSearchOpen}
      onOpenProfile={onOpenProfile}
      loadPage={async (before) => {
        const q = before ? `?before=${before}&limit=50` : "?limit=50";
        return (await api<DmMessage[]>(`/dms/${peer.id}/messages${q}`)).map(fromDmMsg);
      }}
      onSearch={async (query) =>
        (await api<DmMessage[]>(`/dms/${peer.id}/messages?q=${encodeURIComponent(query)}&limit=25`)).map(fromDmMsg)
      }
      onSend={(content, attachment_id, reply_to_id) =>
        api(`/dms/${peer.id}/messages`, "POST", { content, attachment_id, reply_to_id })
      }
      onEdit={(id, content) => api(`/dms/${peer.id}/messages/${id}`, "PATCH", { content })}
      onDelete={(id) => api(`/dms/${peer.id}/messages/${id}`, "DELETE")}
      onReact={(id, emoji) => api(`/dms/${peer.id}/messages/${id}/reactions`, "PUT", { emoji })}
      onTyping={() => sendWs("typing.dm", { peer_id: peer.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onReaction, onTyping }) => {
        const belongs = (s: string, r: string) => (s === peer.id && r === selfId) || (s === selfId && r === peer.id);
        const u1 = on("dm.message", (m: DmMessage) => { if (belongs(m.sender_id, m.recipient_id)) onAdd(fromDmMsg(m)); });
        const u2 = on("dm.updated", (m: DmMessage) => { if (belongs(m.sender_id, m.recipient_id)) onUpdate(fromDmMsg(m)); });
        const u3 = on("dm.deleted", (d: { id: string; sender_id: string; recipient_id: string }) => {
          if (belongs(d.sender_id, d.recipient_id)) onDelete(d.id);
        });
        const u4 = on("dm.reaction", (d: { peer_a: string; peer_b: string; message_id: string; emoji: string; user_id: string; added: boolean; count: number }) => {
          if (belongs(d.peer_a, d.peer_b)) {
            onReaction({ messageId: d.message_id, emoji: d.emoji, userId: d.user_id, added: d.added, count: d.count });
          }
        });
        const u5 = on("typing", (d: { scope: string; peer_id?: string; username: string }) => {
          if (d.scope === "dm" && d.peer_id === peer.id) onTyping(d.username);
        });
        return () => { u1(); u2(); u3(); u4(); u5(); };
      }}
    />
  );
}

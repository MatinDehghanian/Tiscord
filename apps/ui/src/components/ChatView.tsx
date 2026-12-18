import {
  AlertTriangle,
  Bookmark,
  Check,
  Clock,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  FileText,
  Film,
  Globe,
  Hash,
  Lock,
  MessageSquare,
  MessageSquareText,
  Music,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Reply,
  Search,
  SendHorizontal,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smile,
  SmilePlus,
  Trash2,
  Unlock,
  User as UserIcon,
  X,
} from "lucide-react";
import { createContext, memo, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { thumbHashToDataURL } from "thumbhash";

import {
  api,
  type Attachment,
  type Channel,
  type DmGroup,
  type DmMessage,
  fetchAttachmentBlob,
  type GroupMessage,
  fetchAttachmentPreviewBlob,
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
import { getFocusableElements, handleTrapKeyDown } from "../lib/a11y";
import {
  type DecryptedAttachmentMeta,
  dmGroupIdFor,
  e2eeManager,
  useE2ee,
} from "../lib/crypto/e2eeManager";
import { on, send as sendWs } from "../lib/events";
import { InternalLinkCard } from "./InternalLinkCard";
import { copyInternalLink, parseInternalLink, profileLink, serverLink } from "../lib/internalLinks";
import { extractUrls, hostnameOf, normalizeLinksInText } from "../lib/links";
import { mentionsUser, RichMessage } from "../lib/markdown";
import { nodeManager } from "../lib/nodes";
import { isDesktop } from "../lib/session";
import { toast } from "../lib/toast";
import { dayOf, timeOf } from "../lib/util";
import { AnchoredPopup } from "./AnchoredPopup";
import { Avatar } from "./Avatar";
import { MentionEditor, MessageCount, messageSize } from "./MentionEditor";
import { PinsDrawer } from "./ChatPanels";
import { type CtxItem, openContextMenu } from "./ContextMenu";
import { ChatAudio, VoiceRecorder } from "./ChatAudio";
import { EmojiPicker, ReactionIcon } from "./EmojiPicker";
import { Button, Spinner } from "./ui";

const QUICK_EMOJIS = ["👍", "❤️", "😂", "🔥", "🎉", "👀", "😮", "😢", "🙏", "💯"];

interface TimelineMsg {
  id: string;
  authorId: string;
  author: string;
  authorAvatarUpdatedAt?: number | null;
  authorIsBot?: boolean;
  webhookId?: string | null;
  masqueradeAvatar?: string | null;
  masqueradeColor?: string | null;
  content: string;
  createdAt: number;
  editedAt?: number | null;
  pinnedAt?: number | null;
  threadId?: string | null;
  threadCount?: number;
  attachment?: Attachment | null;
  attachments?: Attachment[];
  encryptedAttachment?: DecryptedAttachmentMeta | null;
  encryptedAttachments?: DecryptedAttachmentMeta[];
  replyTo?: ReplyRef | null;
  reactions: Reaction[];
  encrypted?: boolean;
  decryptError?: string | null;
}

interface ReactionEvent {
  messageId: string;
  emoji: string;
  userId: string;
  added: boolean;
  count: number;
}

interface PendingFile {
  id: string;
  file: File;
  previewUrl: string;
  kind: "image" | "video" | "audio" | "file";
  spoiler: boolean;
}

export interface MentionCandidate {
  nickname?: string | null;
  id: string;
  username: string;
  avatar_updated_at?: number | null;
}

const blobCache = new Map<string, string>();
const thumbHashUrlCache = new Map<string, string>();
const MAX_ATTACHMENTS = 10;
export const UploadLimit = createContext<number | null>(null);
export interface MessageDestination {
  target: string;
  message: string;
  consume: () => void;
}
export const NotificationMessage = createContext<MessageDestination | null>(null);

function ProxiedExternalAvatar({
  url,
  name,
  size = 38,
}: {
  url: string;
  name: string;
  size?: number;
}) {
  const key = `masq:${url}`;
  const [src, setSrc] = useState<string | null>(() => blobCache.get(key) ?? null);

  useEffect(() => {
    const cached = blobCache.get(key);
    if (cached) {
      setSrc(cached);
      return;
    }
    let live = true;
    fetchLinkPreviewImage(url)
      .then((blob) => {
        const objUrl = URL.createObjectURL(blob);
        blobCache.set(key, objUrl);
        if (live) setSrc(objUrl);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, url]);

  if (!src) {
    return <Avatar name={name} size={size} />;
  }
  return (
    <img
      src={src}
      alt={name}
      className="avatar-img"
      style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover" }}
    />
  );
}

function getThumbHashDataUrl(b64?: string | null): string | null {
  if (!b64) return null;
  const hit = thumbHashUrlCache.get(b64);
  if (hit) return hit;
  try {
    const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(norm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = thumbHashToDataURL(bytes);
    thumbHashUrlCache.set(b64, url);
    return url;
  } catch {
    return null;
  }
}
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

const LinkPreviews = memo(function LinkPreviews({ content, localOnly }: { content: string; localOnly: boolean }) {
  const cards = extractUrls(content).map(url => {
    const link = parseInternalLink(url);
    if (link) return <InternalLinkCard key={url} url={url} link={link} localOnly={localOnly} />;
    if (localOnly || /^tiscord:/i.test(url) || /[?&](?:invite|tiscord|tiscord-user)=/i.test(url)) return null;
    return <LinkPreviewCard key={url} url={url} />;
  });
  return cards.some(Boolean) ? <div className="link-previews">{cards}</div> : null;
});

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
  if (/^audio\/(mpeg|ogg|wav|webm|mp4)$/i.test(mime)) return "audio";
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
  encryptedMeta,
  inGrid = false,
  onZoomImage,
}: {
  att: Attachment;
  encryptedMeta?: DecryptedAttachmentMeta | null;
  inGrid?: boolean;
  onZoomImage: (src: string, filename: string, replaces?: string) => void;
}) {
  const effectiveName = encryptedMeta?.filename || att.filename;
  const effectiveMime = encryptedMeta?.mime || att.mime;
  const effectiveSize = encryptedMeta?.size ?? att.size;
  const width = encryptedMeta?.width ?? att.width ?? null;
  const height = encryptedMeta?.height ?? att.height ?? null;
  const thumbUrl = useMemo(
    () => getThumbHashDataUrl(encryptedMeta?.thumbhash_b64 ?? att.thumbhash_b64),
    [att.thumbhash_b64, encryptedMeta?.thumbhash_b64],
  );
  const isSpoiler = Boolean(encryptedMeta?.spoiler ?? att.spoiler);
  const [revealed, setRevealed] = useState(() => !isSpoiler);

  // WebM and MP4 magic bytes identify the container, even for audio-only recordings.
  const kind = /^voice-\d+\.(webm|mp4|ogg)$/i.test(effectiveName) ? "audio" : classifyMime(effectiveMime);
  const needsBlob = kind !== "file" && (revealed || kind === "image");
  const [loadFailed, setLoadFailed] = useState(false);
  const usePreviewEndpoint = kind === "image" && !encryptedMeta && Boolean(att.has_preview);
  const fullCacheKey = encryptedMeta ? `enc:${att.id}` : att.id;
  const displayCacheKey = usePreviewEndpoint ? `prev:${att.id}` : fullCacheKey;
  const [url, setUrl] = useState<string | null>(() =>
    needsBlob ? blobCache.get(displayCacheKey) ?? blobCache.get(fullCacheKey) ?? null : null,
  );

  const resolveFullBlob = useCallback(async () => {
    const raw = await fetchAttachmentBlob(att.id);
    if (encryptedMeta) {
      return e2eeManager.decryptAttachmentBlob(raw, encryptedMeta);
    }
    return raw;
  }, [att.id, encryptedMeta]);

  useEffect(() => {
    if (!needsBlob || url || loadFailed) return;
    let live = true;
    const loader = usePreviewEndpoint ? () => fetchAttachmentPreviewBlob(att.id).catch(resolveFullBlob) : resolveFullBlob;
    loader()
      .then((blob) => {
        if (!live) return;
        const obj = URL.createObjectURL(blob);
        blobCache.set(displayCacheKey, obj);
        setUrl(obj);
      })
      .catch(() => { if (live) setLoadFailed(true); });
    return () => {
      live = false;
    };
  }, [att.id, displayCacheKey, needsBlob, resolveFullBlob, url, usePreviewEndpoint, loadFailed]);

  async function download() {
    try {
      let href = blobCache.get(fullCacheKey);
      if (!href) {
        const blob = await resolveFullBlob();
        href = URL.createObjectURL(blob);
        blobCache.set(fullCacheKey, href);
      }
      const a = document.createElement("a");
      a.href = href;
      a.download = effectiveName;
      a.click();
    } catch {
      toast("Failed to download or decrypt file", "error");
    }
  }

  async function handleImageClick() {
    if (!revealed) {
      setRevealed(true);
      return;
    }
    if (!url) return;
    if (usePreviewEndpoint && !blobCache.has(fullCacheKey)) {
      onZoomImage(url, effectiveName);
      resolveFullBlob()
        .then((blob) => {
          const fullObj = URL.createObjectURL(blob);
          blobCache.set(fullCacheKey, fullObj);
          onZoomImage(fullObj, effectiveName, url);
        })
        .catch(() => {});
      return;
    }
    onZoomImage(blobCache.get(fullCacheKey) ?? url, effectiveName);
  }

  if (loadFailed) return (
    <div className="att-file" role="status">
      <span>Could not load attachment</span>
      <Button size="sm" onClick={() => setLoadFailed(false)}>Retry</Button>
      <Button size="sm" onClick={() => void download()}>Download</Button>
    </div>
  );

  if (kind === "image") {
    const ratioStyle =
      !inGrid && width && height && width > 0 && height > 0
        ? { aspectRatio: `${width} / ${height}`, width: `min(${Math.min(width, 420)}px, 100%)` }
        : undefined;
    return (
      <div className={"att-img-wrap" + (inGrid ? " in-grid" : "")}>
        <button
          type="button"
          className={"att-img-btn" + (!revealed ? " spoiler-hidden" : "")}
          style={{
            ...ratioStyle,
            ...(thumbUrl && !url ? { backgroundImage: `url(${thumbUrl})`, backgroundSize: "cover" } : {}),
          }}
          title={!revealed ? "Reveal spoiler" : `View ${effectiveName}`}
          onClick={() => void handleImageClick()}
        >
          {url ? (
            <img className="att-img" src={url} alt={effectiveName} loading="lazy" />
          ) : thumbUrl ? (
            <img className="att-img att-thumbhash" src={thumbUrl} alt="" aria-hidden="true" />
          ) : (
            <div className="att-loading">Loading {effectiveName}…</div>
          )}
          {!revealed && (
            <span className="att-spoiler-badge">
              <Eye size={13} strokeWidth={2} />
              <span>SPOILER</span>
            </span>
          )}
        </button>
      </div>
    );
  }

  if (kind === "video") {
    return (
      <div className="att-img-wrap">
        {!revealed ? (
          <button type="button" className="att-video-spoiler" onClick={() => setRevealed(true)}>
            <Film size={20} strokeWidth={1.8} />
            <span>SPOILER · {effectiveName}</span>
            <small>Click to reveal video</small>
          </button>
        ) : url ? (
          <video className="att-video" src={url} controls preload="metadata" />
        ) : (
          <div className="att-loading">Loading {effectiveName}…</div>
        )}
      </div>
    );
  }

  if (kind === "audio") {
    if (!revealed) return <Button size="sm" onClick={() => setRevealed(true)}>Reveal audio spoiler</Button>;
    return url ? <ChatAudio key={url} url={url} name={effectiveName} size={formatBytes(effectiveSize)} download={download} />
      : <div className="att-loading">Loading…</div>;
  }

  return (
    <div className="att-file">
      {fileIconFor(effectiveName, effectiveMime)}
      <div className="att-meta">
        <b>{isSpoiler && !revealed ? "Spoiler Attachment" : effectiveName}</b>
        <small>
          {formatBytes(effectiveSize)}
          {encryptedMeta ? " · PQ-E2EE" : ""}
          {isSpoiler ? " · Spoiler" : ""}
        </small>
      </div>
      {isSpoiler && !revealed ? (
        <Button size="sm" variant="secondary" icon={<Eye size={14} />} onClick={() => setRevealed(true)}>
          Reveal
        </Button>
      ) : (
        <Button size="sm" variant="ghost" icon={<Download size={15} strokeWidth={1.8} />} aria-label={`Download ${effectiveName}`} onClick={() => void download()} />
      )}
    </div>
  );
}

function MessageAttachments({
  attachments,
  encryptedAttachments,
  onZoomImage,
}: {
  attachments: Attachment[];
  encryptedAttachments?: DecryptedAttachmentMeta[];
  onZoomImage: (src: string, filename: string, replaces?: string) => void;
}) {
  if (attachments.length === 0) return null;
  const metaById = new Map<string, DecryptedAttachmentMeta>();
  for (const em of encryptedAttachments ?? []) {
    if (em?.id) metaById.set(em.id, em);
  }
  const resolved = attachments.map((att, idx) => {
    const meta = metaById.get(att.id) ?? encryptedAttachments?.[idx] ?? null;
    const effectiveMime = meta?.mime || att.mime;
    return { att, meta, isImage: classifyMime(effectiveMime) === "image" };
  });
  const images = resolved.filter((x) => x.isImage);
  const others = resolved.filter((x) => !x.isImage);

  return (
    <div className="att-stack">
      {images.length === 1 && (
        <AttachmentView
          key={images[0].att.id}
          att={images[0].att}
          encryptedMeta={images[0].meta}
          onZoomImage={onZoomImage}
        />
      )}
      {images.length > 1 && (
        <div className={`att-gallery count-${Math.min(images.length, 4)}`}>
          {images.map(({ att, meta }) => (
            <AttachmentView key={att.id} att={att} encryptedMeta={meta} inGrid onZoomImage={onZoomImage} />
          ))}
        </div>
      )}
      {others.map(({ att, meta }) => (
        <AttachmentView key={att.id} att={att} encryptedMeta={meta} onZoomImage={onZoomImage} />
      ))}
    </div>
  );
}

interface TimelineProps {
  threadKey: string;
  uploadScope: "channel" | "dm" | "saved" | "group";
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
  pinsGuildId?: string;
  pinsNodeId?: string;
  pinsEncrypted?: boolean;
  pinsOpen?: boolean;
  onClosePins?: () => void;
  searchOpen: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
  onPin?: (id: string, pin: boolean) => Promise<unknown>;
  onOpenThread?: (msgId: string) => void;
  topBanner?: ReactNode;
  encryptUploads?: boolean;
  disableLinkPreviews?: boolean;
  localSearchOnly?: boolean;
  sendBlockedReason?: string | null;
  reloadKey?: number;
  loadPage: (before?: number, beforeId?: string) => Promise<TimelineMsg[]>;
  loadNearby?: (messageId: string) => Promise<TimelineMsg[]>;
  onSearch: (query: string) => Promise<TimelineMsg[]>;
  onSend: (
    content: string,
    attachmentIds?: string[],
    replyToId?: string,
    encryptedAttachments?: DecryptedAttachmentMeta[],
  ) => Promise<unknown>;
  onEdit: (id: string, content: string, encrypted: boolean) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
  onReact: (id: string, emoji: string) => Promise<{ added: boolean; count: number }>;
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

function MessageTimeline(props: TimelineProps) {
  // A new conversation owns its requests, pending uploads, editor and search state.
  // Keep draft text in memory only, scoped to this signed-in view.
  const drafts = useRef(new Map<string, string>());
  const id = JSON.stringify([props.selfId, props.threadKey]);
  return <Conversation key={id} {...props} drafts={drafts.current} draftId={id} />;
}

function Conversation({
  drafts,
  draftId,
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
  pinsGuildId,
  pinsNodeId,
  pinsEncrypted,
  pinsOpen,
  onClosePins,
  searchOpen,
  onSetSearchOpen,
  onOpenProfile,
  onPin,
  onOpenThread,
  topBanner,
  encryptUploads,
  disableLinkPreviews,
  localSearchOnly,
  sendBlockedReason,
  reloadKey,
  loadPage,
  loadNearby,
  onSearch,
  onSend,
  onEdit,
  onDelete,
  onReact,
  onTyping,
  subscribe,
}: TimelineProps & { drafts: Map<string, string>; draftId: string }) {
  const maxUploadMb = useContext(UploadLimit);
  const maxFileSize = (maxUploadMb ?? 50) * 1024 * 1024;
  const maxSourceSize = maxFileSize - (encryptUploads ? 16 : 0);
  const notificationMessage = useContext(NotificationMessage);
  const jumped = useRef<typeof notificationMessage>(null);
  const [messages, setMessages] = useState<TimelineMsg[]>([]);
  const [draft, setDraft] = useState(() => drafts.get(draftId) ?? "");
  const draftSize = messageSize(normalizeLinksInText(draft.trim()), encryptUploads);
  useLayoutEffect(() => {
    if (draft) drafts.set(draftId, draft);
    else drafts.delete(draftId);
  }, [draft, draftId, drafts]);
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [replyingTo, setReplyingTo] = useState<TimelineMsg | null>(null);
  const [picker, setPicker] = useState<{ id: string | null; anchor: HTMLElement } | null>(null);
  const pickerMsgId = picker?.id;
  const composerEmojiOpen = picker?.id === null;
  function togglePicker(id: string | null, anchor: HTMLElement) {
    setPicker(prev => prev?.anchor === anchor ? null : { id, anchor });
  }
  const [flashId, setFlashId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const editSize = messageSize(normalizeLinksInText(editDraft.trim()), messages.find(m => m.id === editingId)?.encrypted);
  const [typers, setTypers] = useState<Record<string, number>>({});
  const [lightbox, setLightbox] = useState<{ src: string; filename: string } | null>(null);
  const [detachedSlice, setDetachedSlice] = useState(false);
  const detachedRef = useRef(false);

  // Search state
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<TimelineMsg[] | null>(null);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // @mention autocomplete state
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionCursor, setMentionCursor] = useState(() => draft.length);

  const bottom = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const lastTypingSent = useRef(0);
  const preserveScroll = useRef<number | null>(null);

  const previews = useRef(new Set<string>());
  useEffect(() => {
    const urls = previews.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const removePendingFile = useCallback((id: string) => {
    if (previews.current.delete(id)) URL.revokeObjectURL(id);
    setPendingFiles(prev => prev.filter(p => p.id !== id));
  }, []);

  const togglePendingSpoiler = useCallback((id: string) => {
    setPendingFiles((prev) => prev.map((p) => (p.id === id ? { ...p, spoiler: !p.spoiler } : p)));
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setMessages([]);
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
        if (!detachedRef.current) {
          setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
        }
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
  }, [threadKey, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl+F / Cmd+F opens in-thread search; Escape closes picker or search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.ui-backdrop, .lightbox, .mini-profile, .call-overlay, [role="menu"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        onSetSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (e.key === "Escape") {
        if (searchOpen) onSetSearchOpen(false);
        else if (pinsOpen) onClosePins?.();
        else if (replyingTo) setReplyingTo(null);
        else return;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSetSearchOpen, replyingTo, searchOpen, pinsOpen, onClosePins]);

  useEffect(() => {
    if (searchOpen) window.setTimeout(() => searchInputRef.current?.focus(), 0);
    else {
      setSearchTerm("");
      setSearchResults(null);
    }
  }, [searchOpen]);

  const search = useRef(onSearch);
  useLayoutEffect(() => { search.current = onSearch; });
  const searchable = localSearchOnly ? messages : null;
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
      if (searchable) {
        const lower = q.toLowerCase();
        const hits = searchable.filter(
          (m) =>
            m.content.toLowerCase().includes(lower) ||
            m.author.toLowerCase().includes(lower) ||
            (m.encryptedAttachments?.some((a) => a.filename.toLowerCase().includes(lower)) ??
              m.encryptedAttachment?.filename.toLowerCase().includes(lower) ??
              false),
        );
        if (live) {
          setSearchResults(hits);
          setSearching(false);
        }
        return;
      }
      search.current(q)
        .then((res) => { if (live) { setSearchResults(res); setSearching(false); } })
        .catch(e => { if (live) { setSearching(false); setSearchResults(null); toast(e.message || "Search failed", "error"); } });
    }, 220);
    return () => { live = false; window.clearTimeout(t); };
  }, [searchable, searchOpen, searchTerm]);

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
      const older = await loadPage(messages[0].createdAt, messages[0].id);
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

  const lightboxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!lightbox) return;
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = lightboxRef.current;
    if (container) {
      const first = getFocusableElements(container)[0];
      if (first && !container.contains(document.activeElement)) first.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !lightboxRef.current) return;
      handleTrapKeyDown(e, lightboxRef.current, () => setLightbox(null));
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (prev && document.contains(prev)) prev.focus();
    };
  }, [lightbox]);

  const returnToLatest = useCallback(async () => {
    setLoading(true);
    try {
      const page = await loadPage();
      detachedRef.current = false;
      setDetachedSlice(false);
      stick.current = true;
      setMessages(page);
      setHasMore(page.length >= 50);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [loadPage]);

  const jumpToMessage = useCallback(
    (id: string) => {
      const el = scrollRef.current?.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setFlashId(id);
        window.setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 1600);
        return;
      }
      if (!loadNearby) {
        toast("Message is outside the currently loaded page — load older messages to view it");
        return;
      }
      void loadNearby(id)
        .then((slice) => {
          if (!slice.some((x) => x.id === id)) {
            toast("Referenced message could not be found", "error");
            return;
          }
          stick.current = false;
          detachedRef.current = true;
          setDetachedSlice(true);
          setHasMore(true);
          setMessages(slice);
          window.setTimeout(() => {
            const target = scrollRef.current?.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
            target?.scrollIntoView({ behavior: "smooth", block: "center" });
            setFlashId(id);
            window.setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 1600);
          }, 45);
        })
        .catch(() => {
          toast("Referenced message is no longer available", "error");
        });
    },
    [loadNearby],
  );

  useEffect(() => {
    if (!loading && notificationMessage?.target === uploadScopeId && jumped.current !== notificationMessage) {
      jumped.current = notificationMessage;
      jumpToMessage(notificationMessage.message);
      notificationMessage.consume();
    }
  }, [loading, notificationMessage, uploadScopeId, jumpToMessage]);

  // Active @mention query at end of composer text.
  const activeMention = useMemo(() => {
    const m = draft.slice(0, mentionCursor).match(/(?:^|[\s(،:«])@([a-zA-Z0-9_.-]{0,32})$/);
    if (!m) return null;
    const query = m[1].toLowerCase();
    const list = mentionUsers
      .filter((u) => u.username.toLowerCase().includes(query) || u.nickname?.toLowerCase().includes(query))
      .slice(0, 6);
    if (list.length === 0) return null;
    if (list.length === 1 && list[0].username.toLowerCase() === query) return null;
    return { start: mentionCursor - m[1].length - 1, items: list };
  }, [draft, mentionCursor, mentionUsers]);

  useEffect(() => { setMentionIdx(0); }, [activeMention?.items.length]);

  function applyMention(username: string) {
    if (!activeMention) return;
    const insert = `@${username} `;
    const rest = draft.slice(mentionCursor).replace(/^[a-zA-Z0-9_.-]+/, "");
    setDraft(draft.slice(0, activeMention.start) + insert + rest);
    const cursor = activeMention.start + insert.length;
    setMentionCursor(cursor);
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(cursor, cursor);
    });
  }

  function handleFiles(input: FileList | File[] | undefined | null) {
    if (!input) return;
    const list = Array.from(input);
    if (list.length === 0) return;

    const valid: File[] = [];
    for (const file of list) {
      if (file.size > maxSourceSize) {
        toast(`"${file.name}" exceeds the ${maxUploadMb ?? 50} MiB per-file limit`, "error");
        continue;
      }
      if (file.type === "image/gif" && !window.confirm("GIF files keep their original metadata, which may contain personal information. Share this GIF?")) continue;
      valid.push(file);
    }
    if (valid.length === 0) return;

    const slots = MAX_ATTACHMENTS - pendingFiles.length;
    if (slots <= 0) {
      toast(`You can attach up to ${MAX_ATTACHMENTS} files per message`, "error");
      return;
    }
    if (valid.length > slots) toast(`Attached the first ${slots} file(s) (max ${MAX_ATTACHMENTS} per message)`);
    const added = valid.slice(0, slots).map(file => {
      const previewUrl = URL.createObjectURL(file);
      previews.current.add(previewUrl);
      return { id: previewUrl, file, previewUrl, kind: classifyMime(file.type), spoiler: false };
    });
    setPendingFiles(prev => [...prev, ...added]);
    if (fileRef.current) fileRef.current.value = "";
    composerRef.current?.focus();
  }

  async function submit() {
    if (sendBlockedReason) {
      toast(sendBlockedReason, "error");
      return;
    }
    const content = normalizeLinksInText(draft.trim());
    if (draftSize.over) {
      toast("Shorten the message before sending", "error");
      return;
    }
    const staged = pendingFiles;
    if (staged.some(item => item.file.size > maxSourceSize)) {
      toast(`Remove attachments above the ${maxUploadMb ?? 50} MiB per-file limit`, "error");
      return;
    }
    const replyId = replyingTo?.id;
    if ((!content && staged.length === 0) || sending) return;
    setSending(true);
    try {
      const attachmentIds: string[] = [];
      const encryptedMetas: DecryptedAttachmentMeta[] = [];
      for (const item of staged) {
        if (encryptUploads) {
          const enc = await e2eeManager.encryptFileForUpload(item.file, item.spoiler);
          if (enc.encryptedFile.size > maxFileSize) {
            throw new Error(`"${item.file.name}" exceeds the ${maxUploadMb ?? 50} MiB limit after encryption`);
          }
          const uploaded = await uploadFile(uploadScope, uploadScopeId, enc.encryptedFile, item.spoiler);
          attachmentIds.push(uploaded.id);
          encryptedMetas.push({ id: uploaded.id, ...enc.meta });
        } else {
          const uploaded = await uploadFile(uploadScope, uploadScopeId, item.file, item.spoiler);
          attachmentIds.push(uploaded.id);
        }
      }
      await onSend(
        content,
        attachmentIds.length > 0 ? attachmentIds : undefined,
        replyId,
        encryptedMetas.length > 0 ? encryptedMetas : undefined,
      );
      staged.forEach((item, index) => {
        if (previews.current.delete(item.previewUrl)) {
          blobCache.set((encryptUploads ? "enc:" : "") + attachmentIds[index], item.previewUrl);
        }
      });
      setPendingFiles(prev => prev.filter(item => !staged.includes(item)));
      if (drafts.get(draftId) === draft) drafts.delete(draftId);
      setDraft(current => current === draft ? "" : current);
      setReplyingTo(current => current?.id === replyId ? null : current);
      if (composerRef.current?.value === draft) composerRef.current.style.height = "";
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSending(false);
    }
  }

  async function saveEdit() {
    if (!editingId) return;
    const content = normalizeLinksInText(editDraft.trim());
    if (!content || editSize.over) return;
    const id = editingId;
    try {
      const original = messages.find((m) => m.id === id);
      if (!original || original.decryptError) throw new Error("Cannot edit an unavailable message");
      await onEdit(id, content, !!original.encrypted);
      setEditingId(current => current === id ? null : current);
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
    setPicker(null);
    void onReact(msgId, emoji).then(({ added, count }) => {
      const event = { messageId: msgId, emoji, userId: selfId, added, count };
      setMessages(prev => prev.map(m => m.id === msgId
        ? { ...m, reactions: applyReactionEvent(m.reactions, event, selfId) } : m));
    }).catch(e => toast(e instanceof Error ? e.message : "Could not update reaction", "error"));
  }

  const nicknames = useMemo(() => new Map(mentionUsers.map(m => [m.id, m.nickname])), [mentionUsers]);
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
        handleFiles(e.dataTransfer.files);
      }}
    >
      {topBanner}
      {pinsChannelId && pinsOpen && onClosePins && (
        <PinsDrawer
          nicknames={nicknames}
          open={pinsOpen}
          channelId={pinsChannelId}
          guildId={pinsGuildId}
          nodeId={pinsNodeId}
          isEncrypted={pinsEncrypted}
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
            !newDay &&
            !m.replyTo &&
            prev &&
            prev.authorId === m.authorId &&
            prev.author === m.author &&
            prev.webhookId === m.webhookId &&
            m.createdAt - prev.createdAt < 300;
          const mine = m.authorId === selfId && !m.webhookId;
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
                    ...(uploadScope === "channel" && pinsGuildId ? [{
                      label: "Copy Message Link",
                      icon: <ExternalLink size={14} />,
                      onSelect: () => void copyInternalLink(serverLink(pinsGuildId, pinsNodeId, uploadScopeId, m.id)),
                    }] : []),
                    ...(anchorEl?.href
                      ? [
                          {
                            label: "Open Link",
                            icon: <ExternalLink size={14} strokeWidth={1.8} />,
                            onSelect: () => anchorEl.click(),
                          },
                          {
                            label: "Copy Link",
                            icon: <Copy size={14} strokeWidth={1.8} />,
                            onSelect: () => { void navigator.clipboard?.writeText(anchorEl.href); toast("Link copied"); },
                          },
                        ]
                      : []),
                    ...(!m.webhookId ? [{
                      label: "Copy Profile Link",
                      icon: <Copy size={14} />,
                      onSelect: () => void copyInternalLink(profileLink(m.authorId, pinsNodeId)),
                    }] : []),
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
                      if (m.webhookId) return;
                      const r = e.currentTarget.getBoundingClientRect();
                      onOpenProfile(m.authorId, m.author, { x: r.right + 8, y: r.top });
                    }}
                  >
                    {m.masqueradeAvatar ? (
                      <ProxiedExternalAvatar url={m.masqueradeAvatar} name={m.author} size={38} />
                    ) : (
                      <Avatar name={m.author} userId={m.authorId} avatarUpdatedAt={avVer} size={38} />
                    )}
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
                        className={"author-btn" + (m.author === selfName && !m.webhookId && !m.authorIsBot ? " me" : "")}
                        style={m.masqueradeColor ? { color: m.masqueradeColor } : undefined}
                        onClick={(e) => {
                          if (m.webhookId) return;
                          const r = e.currentTarget.getBoundingClientRect();
                          onOpenProfile(m.authorId, m.author, { x: r.left, y: r.bottom + 6 });
                        }}
                      >
                        {(!m.webhookId && !m.authorIsBot && nicknames.get(m.authorId)) || m.author}
                      </button>
                      {m.webhookId ? (
                        <span className="bot-tag webhook" title="Incoming Channel Webhook">WEBHOOK</span>
                      ) : m.authorIsBot ? (
                        <span className="bot-tag" title="Verified Bot Account">BOT</span>
                      ) : null}
                      <time>{timeOf(m.createdAt)}</time>
                      {m.encrypted && (
                        <span className="pinned-tag" title="Post-Quantum End-to-End Encrypted (X-Wing ML-KEM-768)">
                          <Lock size={10} strokeWidth={2.2} style={{ color: "#23a55a" }} />
                        </span>
                      )}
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
                      <MentionEditor
                        className="edit-input"
                        value={editDraft}
                        users={mentionUsers}
                        aria-label="Edit message"
                        aria-invalid={editSize.over}
                        rows={2}
                        autoFocus
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void saveEdit(); }
                          if (e.key === "Escape") { e.preventDefault(); setEditingId(null); }
                        }}
                      />
                      <div className="edit-actions">
                        <MessageCount count={editSize} />
                        <Button size="sm" variant="primary" disabled={!editDraft.trim() || editSize.over} icon={<Check size={14} />} onClick={() => void saveEdit()}>Save</Button>
                        <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={() => setEditingId(null)}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {m.decryptError ? (
                        <div className="e2ee-locked-msg">
                          <Lock size={13} strokeWidth={2} />
                          <span>{m.decryptError}</span>
                        </div>
                      ) : m.content ? (
                        <RichMessage
                          content={m.content}
                          selfName={selfName}
                          edited={grouped && !!m.editedAt}
                          guildEmojis={guildEmojis}
                        />
                      ) : null}
                      {!m.decryptError && m.content && (
                        <LinkPreviews content={m.content} localOnly={Boolean(disableLinkPreviews || m.encrypted)} />
                      )}
                      {!m.decryptError && (m.attachments?.length || m.attachment) ? (
                        <MessageAttachments
                          attachments={m.attachments && m.attachments.length > 0 ? m.attachments : m.attachment ? [m.attachment] : []}
                          encryptedAttachments={
                            m.encryptedAttachments && m.encryptedAttachments.length > 0
                              ? m.encryptedAttachments
                              : m.encryptedAttachment
                                ? [m.encryptedAttachment]
                                : undefined
                          }
                          onZoomImage={(src, filename, replaces) =>
                            setLightbox(prev => replaces && prev?.src !== replaces ? prev : { src, filename })}
                        />
                      ) : null}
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
                            onClick={e => togglePicker(m.id, e.currentTarget)}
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
                      onClick={e => togglePicker(m.id, e.currentTarget)}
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
                    {picker && pickerMsgId === m.id && (
                      <AnchoredPopup anchor={picker.anchor} className="emoji-pop-rich" label="Pick reaction" dismiss={() => setPicker(null)}>
                        <EmojiPicker
                          guildEmojis={guildEmojis}
                          mode="reaction"
                          onPick={(em) => triggerReact(m.id, em)}
                        />
                      </AnchoredPopup>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      {detachedSlice && (
        <div className="detached-history-bar">
          <span>Viewing older message history</span>
          <Button size="sm" variant="primary" onClick={() => void returnToLatest()}>
            Jump to Present
          </Button>
        </div>
      )}

      {typingList.length > 0 && (
        <div className="typing-bar" aria-live="polite">
          {typingList.length === 1 ? `${typingList[0]} is typing…` : `${typingList.slice(0, 3).join(", ")} are typing…`}
        </div>
      )}

      {pendingFiles.length > 0 && (
        <div className="att-preview-tray">
          {pendingFiles.map((item) => (
            <div key={item.id} className={"att-preview-card" + (sending ? " busy" : "")}>
              <div className="att-preview-controls">
                <button
                  type="button"
                  className={"att-preview-action" + (item.spoiler ? " active" : "")}
                  aria-label={item.spoiler ? "Remove spoiler tag" : "Mark as spoiler"}
                  title={item.spoiler ? "Spoiler enabled (click to disable)" : "Mark as Spoiler"}
                  disabled={sending}
                  onClick={() => togglePendingSpoiler(item.id)}
                >
                  {item.spoiler ? <EyeOff size={13} strokeWidth={2.2} /> : <Eye size={13} strokeWidth={2} />}
                </button>
                <button
                  type="button"
                  className="att-preview-remove"
                  aria-label="Remove attachment"
                  title="Remove attachment"
                  disabled={sending}
                  onClick={() => removePendingFile(item.id)}
                >
                  <X size={14} strokeWidth={2.2} />
                </button>
              </div>

              {item.kind === "image" ? (
                <div className={"att-preview-media" + (item.spoiler ? " spoiler" : "")}>
                  <img src={item.previewUrl} alt={item.file.name} />
                  {item.spoiler && <span className="att-spoiler-pill">SPOILER</span>}
                  {sending && <div className="att-preview-busy"><Spinner size={20} /></div>}
                </div>
              ) : item.kind === "video" ? (
                <div className={"att-preview-media" + (item.spoiler ? " spoiler" : "")}>
                  <video src={item.previewUrl} muted preload="metadata" />
                  {item.spoiler && <span className="att-spoiler-pill">SPOILER</span>}
                  {sending && <div className="att-preview-busy"><Spinner size={20} /></div>}
                </div>
              ) : item.kind === "audio" ? (
                <div className="att-preview-audio">
                  <Music size={20} strokeWidth={1.8} />
                  <audio src={item.previewUrl} controls preload="metadata" />
                </div>
              ) : (
                <div className="att-preview-icon">
                  {fileIconFor(item.file.name, item.file.type)}
                </div>
              )}

              <div className="att-preview-caption">
                <b title={item.file.name}>{item.file.name}</b>
                <small>
                  {sending ? "Uploading…" : formatBytes(item.file.size)}
                  {item.spoiler ? " · Spoiler" : ""}
                </small>
              </div>
            </div>
          ))}
          {pendingFiles.length < MAX_ATTACHMENTS && !sending && (
            <button
              type="button"
              className="att-preview-add"
              title={`Add another file (${pendingFiles.length}/${MAX_ATTACHMENTS})`}
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={20} strokeWidth={2} />
              <span>Add file</span>
              <small>{pendingFiles.length}/{MAX_ATTACHMENTS}</small>
            </button>
          )}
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
                <span className="nav-label">{u.nickname ? `${u.nickname} · @${u.username}` : `@${u.username}`}</span>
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
          <AnchoredPopup anchor={picker.anchor} className="composer-emoji-pop" label="Insert emoji" dismiss={() => setPicker(null)}>
            <EmojiPicker
              guildEmojis={guildEmojis}
              guildStickers={guildStickers}
              mode="text"
              onPick={(txt) => {
                setDraft((d) => d + txt);
                setPicker(null);
                composerRef.current?.focus();
              }}
              onPickSticker={(st) => {
                setPicker(null);
                const replyId = replyingTo?.id;
                void onSend(`[sticker:${st.id}:${st.name}]`, undefined, replyId).then(() => setReplyingTo(current => current?.id === replyId ? null : current)).catch((err) =>
                  toast((err as Error).message, "error"),
                );
              }}
            />
          </AnchoredPopup>
        )}

        <form className="composer" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => handleFiles(e.target.files)} />
          <Button
            size="sm"
            variant="ghost"
            disabled={sending}
            icon={<Paperclip size={17} strokeWidth={1.8} />}
            aria-label="Attach files"
            title={`Attach up to ${MAX_ATTACHMENTS} files${maxUploadMb ? `, ${maxUploadMb} MiB each` : ""}, or paste images`}
            onClick={() => fileRef.current?.click()}
          />
          <VoiceRecorder key={threadKey} onFile={file => handleFiles([file])}
            disabled={sending || pendingFiles.length >= MAX_ATTACHMENTS} />
          <MentionEditor
            editorRef={composerRef}
            users={mentionUsers}
            aria-label={placeholder}
            aria-describedby="composer-limits"
            aria-invalid={draftSize.over}
            placeholder={placeholder}
            value={draft}
            rows={1}
            onChange={e => { setMentionCursor(e.currentTarget.selectionStart); onDraftChange(e.currentTarget.value); }}
            onSelect={e => setMentionCursor(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              const pasted = [...e.clipboardData.items]
                .filter((i) => i.kind === "file")
                .map((i) => i.getAsFile())
                .filter((f): f is File => Boolean(f));
              if (pasted.length > 0) {
                e.preventDefault();
                handleFiles(pasted);
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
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
            onClick={e => togglePicker(null, e.currentTarget)}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={sending}
            icon={<SendHorizontal size={16} strokeWidth={1.8} />}
            aria-label="Send message"
            disabled={draftSize.over || (!draft.trim() && pendingFiles.length === 0)}
          />
        </form>
        <div className="composer-limits" id="composer-limits">
          <span>{pendingFiles.length}/{MAX_ATTACHMENTS} files{maxUploadMb ? ` · ${maxUploadMb} MiB each` : ""}</span>
          <MessageCount count={draftSize} />
        </div>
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
        <div ref={lightboxRef} className="lightbox" role="dialog" aria-modal="true" aria-label={lightbox.filename} onClick={() => setLightbox(null)}>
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

const fromChannelMsg = (m: Message): TimelineMsg => {
  const atts = m.attachments && m.attachments.length > 0 ? m.attachments : m.attachment ? [m.attachment] : [];
  return {
    id: m.id,
    authorId: m.author_id,
    author: m.masquerade?.name || m.author,
    authorAvatarUpdatedAt: m.author_avatar_updated_at,
    authorIsBot: Boolean(m.author_is_bot),
    webhookId: m.webhook_id ?? null,
    masqueradeAvatar: m.masquerade?.avatar ?? null,
    masqueradeColor: m.masquerade?.color ?? null,
    content: m.content,
    createdAt: m.created_at,
    editedAt: m.edited_at,
    pinnedAt: m.pinned_at,
    threadId: m.thread_id,
    threadCount: m.thread_count ?? 0,
    attachment: atts[0] ?? m.attachment ?? null,
    attachments: atts,
    replyTo: m.reply_to,
    reactions: m.reactions ?? [],
  };
};

const fromDmMsg = (m: DmMessage): TimelineMsg => {
  const atts = m.attachments && m.attachments.length > 0 ? m.attachments : m.attachment ? [m.attachment] : [];
  return {
    id: m.id,
    authorId: m.sender_id,
    author: m.sender,
    authorAvatarUpdatedAt: m.sender_avatar_updated_at,
    content: m.content,
    createdAt: m.created_at,
    editedAt: m.edited_at,
    attachment: atts[0] ?? m.attachment ?? null,
    attachments: atts,
    replyTo: m.reply_to,
    reactions: m.reactions ?? [],
  };
};

async function decodeChannelMsg(
  m: Message,
  nodeId: string | null,
  guildId: string | undefined,
  isEncryptedGuild: boolean,
): Promise<TimelineMsg> {
  const base = fromChannelMsg(m);
  const enc = (m.encryption_version ?? 0) > 0 || isEncryptedGuild;
  if (!enc) return base;
  if (!nodeId || !m.encryption_version) return { ...base, content: "", attachments: [], attachment: null, replyTo: null, encrypted: true, decryptError: "Unverified plaintext in encrypted channel" };
  const res = await e2eeManager.decryptMessageContent(nodeId, m.channel_id, m.id, m.content, m.author_id, m.sender_device_id, m.e2ee_epoch, "text", guildId);
  const resolvedReply = m.reply_to
    ? {
        ...m.reply_to,
        content: e2eeManager.getCachedDecrypted(nodeId, m.channel_id, m.reply_to.id)?.text || "[Encrypted message]",
      }
    : null;
  if (!res.ok) {
    return {
      ...base,
      content: "",
      attachments: [], attachment: null, replyTo: null,
      encrypted: true,
      decryptError: res.reason,
    };
  }
  const encAtts =
    res.payload.attachments && res.payload.attachments.length > 0
      ? res.payload.attachments
      : res.payload.attachment
        ? [res.payload.attachment]
        : [];
  return {
    ...base,
    author: res.payload.senderName ?? base.authorId,
    content: res.payload.text,
    encryptedAttachment: encAtts[0] ?? null,
    encryptedAttachments: encAtts,
    replyTo: resolvedReply,
    encrypted: true,
    decryptError: null,
  };
}

async function decodeDmMsg(m: DmMessage, nodeId: string | null, groupId: string): Promise<TimelineMsg> {
  const base = fromDmMsg(m);
  if ((m.encryption_version ?? 0) === 0 || !nodeId) return base;
  const res = await e2eeManager.decryptMessageContent(nodeId, groupId, m.id, m.content, m.sender_id, m.sender_device_id, m.e2ee_epoch, "dm");
  const resolvedReply = m.reply_to
    ? {
        ...m.reply_to,
        content: e2eeManager.getCachedDecrypted(nodeId, groupId, m.reply_to.id)?.text || "[Encrypted message]",
      }
    : null;
  if (!res.ok) {
    return { ...base, content: "", attachment: null, attachments: [], replyTo: null, encrypted: true, decryptError: res.reason };
  }
  const encAtts =
    res.payload.attachments && res.payload.attachments.length > 0
      ? res.payload.attachments
      : res.payload.attachment
        ? [res.payload.attachment]
        : [];
  return {
    ...base,
    author: res.payload.senderName ?? base.authorId,
    content: res.payload.text,
    encryptedAttachment: encAtts[0] ?? null,
    encryptedAttachments: encAtts,
    replyTo: resolvedReply,
    encrypted: true,
    decryptError: null,
  };
}

export function ChatView({
  channel,
  guildId,
  nodeId,
  isEncrypted,
  onOpenSecurity,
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
  guildId?: string;
  nodeId?: string;
  isEncrypted?: boolean;
  onOpenSecurity?: () => void;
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
  useE2ee();
  const effectiveNodeId = nodeId ?? nodeManager.getActiveNodeId() ?? "";
  const enc = Boolean(isEncrypted) || e2eeManager.requiresEncryption(effectiveNodeId, guildId ?? channel.guild_id);
  const downgradeAlert = enc || guildId ? e2eeManager.getDowngradeAlert(effectiveNodeId, guildId ?? channel.guild_id) : null;
  const groupState = enc && effectiveNodeId ? e2eeManager.getGroupState(effectiveNodeId, channel.id) : null;
  const [e2eeReload, setE2eeReload] = useState(0);

  useEffect(() => {
    if (!enc || !effectiveNodeId) return;
    let live = true;
    void e2eeManager
      .syncGroup(effectiveNodeId, channel.id, "text", guildId ?? channel.guild_id)
      .then(() => {
        if (live) setE2eeReload((n) => n + 1);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [enc, effectiveNodeId, channel.id, channel.guild_id, guildId]);

  useEffect(() => {
    if (!enc) return;
    setE2eeReload((n) => n + 1);
  }, [enc, groupState?.currentEpoch, groupState?.verificationCode]);

  const sendBlockedReason = downgradeAlert
    ? downgradeAlert
    : enc && groupState?.pendingAdmission
      ? "Your device is waiting for admin key approval before sending messages in this encrypted server."
      : null;

  const topBanner = downgradeAlert ? (
    <div className="e2ee-banner danger">
      <ShieldAlert size={15} strokeWidth={2} />
      <span>{downgradeAlert}</span>
      {onOpenSecurity && (
        <div className="e2ee-banner-actions">
          <Button size="sm" variant="danger" onClick={onOpenSecurity}>Inspect Security</Button>
        </div>
      )}
    </div>
  ) : enc ? (
    <div className={"e2ee-banner" + (groupState?.pendingAdmission ? " warn" : "")}>
      {groupState?.pendingAdmission ? (
        <AlertTriangle size={15} strokeWidth={2} />
      ) : (
        <ShieldCheck size={15} strokeWidth={2} style={{ color: "#23a55a" }} />
      )}
      <span>
        {groupState?.pendingAdmission ? (
          <>
            <strong>Pending Key Admission:</strong> Waiting for a server admin to approve your device key (SSH-attack protection).
          </>
        ) : (
          <>
            <strong>Post-Quantum E2EE</strong> · X-Wing (ML-KEM-768 + X25519) · Epoch #{groupState?.currentEpoch || 1}
            {!isDesktop && " · Tip: use Desktop App for active-SSH defense"}
          </>
        )}
      </span>
      {onOpenSecurity && (
        <div className="e2ee-banner-actions">
          <Button size="sm" variant="ghost" icon={<Shield size={13} />} onClick={onOpenSecurity}>
            Verify &amp; Keys
          </Button>
        </div>
      )}
    </div>
  ) : null;

  return (
    <MessageTimeline
      threadKey={`ch:${effectiveNodeId}:${channel.id}`}
      uploadScope="channel"
      uploadScopeId={channel.id}
      placeholder={enc ? `Encrypted message #${channel.name} (X-Wing PQ-E2EE)` : `Message #${channel.name}`}
      emptyTitle={enc ? `Encrypted #${channel.name}` : `Welcome to #${channel.name}`}
      emptySubtitle={
        enc
          ? "Messages, attachments, and voice are end-to-end encrypted with X-Wing (ML-KEM-768 + X25519) + AES-256-GCM. Link previews & server search are disabled for privacy."
          : "This is the start of the channel. Say hi, use **markdown**, drag a file, or paste a screenshot."
      }
      emptyIcon={enc ? <Lock size={36} strokeWidth={1.5} /> : <Hash size={36} strokeWidth={1.5} />}
      selfId={selfId}
      selfName={selfName}
      canModerate={canModerate}
      mentionUsers={mentionUsers}
      avatarVersions={avatarVersions}
      guildEmojis={guildEmojis}
      guildStickers={guildStickers}
      slowmodeSecs={channel.slowmode_secs}
      pinsChannelId={channel.id}
      pinsGuildId={guildId ?? channel.guild_id}
      pinsNodeId={effectiveNodeId}
      pinsEncrypted={enc}
      pinsOpen={pinsOpen}
      onClosePins={onClosePins}
      searchOpen={searchOpen}
      onSetSearchOpen={onSetSearchOpen}
      onOpenProfile={onOpenProfile}
      topBanner={topBanner}
      encryptUploads={enc}
      disableLinkPreviews={enc}
      localSearchOnly={enc}
      sendBlockedReason={sendBlockedReason}
      reloadKey={enc ? e2eeReload : 0}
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
      loadPage={async (before, beforeId) => {
        const q = before ? `?before=${before}&before_id=${encodeURIComponent(beforeId ?? "")}&limit=50` : "?limit=50";
        const rows = await api<Message[]>(`/channels/${channel.id}/messages${q}`);
        return Promise.all(rows.map((m) => decodeChannelMsg(m, effectiveNodeId, guildId ?? channel.guild_id, enc)));
      }}
      loadNearby={async (msgId) => {
        const rows = await api<Message[]>(`/channels/${channel.id}/messages?nearby=${encodeURIComponent(msgId)}&limit=50`);
        return Promise.all(rows.map((m) => decodeChannelMsg(m, effectiveNodeId, guildId ?? channel.guild_id, enc)));
      }}
      onSearch={async (query) => {
        const rows = await api<Message[]>(`/channels/${channel.id}/messages?q=${encodeURIComponent(query)}&limit=25`);
        return Promise.all(rows.map((m) => decodeChannelMsg(m, effectiveNodeId, guildId ?? channel.guild_id, enc)));
      }}
      onSend={async (content, attachment_ids, reply_to_id, encryptedAttachments) => {
        if (enc) {
          const wrapped = await e2eeManager.encryptPayloadForGroup(
            effectiveNodeId,
            channel.id,
            "text",
            {
              v: 1,
              text: content,
              attachment: encryptedAttachments?.[0] ?? null,
              attachments: encryptedAttachments,
            },
            guildId ?? channel.guild_id,
          );
          return api(`/channels/${channel.id}/messages`, "POST", {
            content: wrapped.content,
            attachment_id: attachment_ids?.[0],
            attachment_ids,
            reply_to_id,
            encryption_version: wrapped.encryption_version,
            e2ee_epoch: wrapped.e2ee_epoch,
            sender_device_id: wrapped.sender_device_id,
          });
        }
        return api(`/channels/${channel.id}/messages`, "POST", {
          content,
          attachment_id: attachment_ids?.[0],
          attachment_ids,
          reply_to_id,
        });
      }}
      onEdit={async (id, content) => {
        if (enc) {
          const prev = e2eeManager.getCachedDecrypted(effectiveNodeId, channel.id, id);
          const wrapped = await e2eeManager.encryptPayloadForGroup(
            effectiveNodeId,
            channel.id,
            "text",
            {
              v: 1,
              text: content,
              attachment: prev?.attachment ?? null,
              attachments: prev?.attachments,
            },
            guildId ?? channel.guild_id,
          );
          return api(`/channels/${channel.id}/messages/${id}`, "PATCH", {
            content: wrapped.content,
            encryption_version: wrapped.encryption_version,
            e2ee_epoch: wrapped.e2ee_epoch,
            sender_device_id: wrapped.sender_device_id,
          });
        }
        return api(`/channels/${channel.id}/messages/${id}`, "PATCH", { content });
      }}
      onDelete={(id) => api(`/channels/${channel.id}/messages/${id}`, "DELETE")}
      onReact={(id, emoji) => api(`/channels/${channel.id}/messages/${id}/reactions`, "PUT", { emoji })}
      onTyping={() => sendWs("typing.channel", { channel_id: channel.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onReaction, onPinChange, onThreadChange, onTyping }) => {
        const u1 = on("message", (m: Message) => {
          if (m.channel_id === channel.id) {
            void decodeChannelMsg(m, effectiveNodeId, guildId ?? channel.guild_id, enc).then(onAdd);
          }
        });
        const u2 = on("message.updated", (m: Message) => {
          if (m.channel_id === channel.id) {
            void decodeChannelMsg(m, effectiveNodeId, guildId ?? channel.guild_id, enc).then(onUpdate);
          }
        });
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
  onOpenSecurity,
}: {
  peer: User;
  selfId: string;
  selfName: string;
  avatarVersions: Record<string, number | null>;
  searchOpen: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
  onOpenSecurity?: () => void;
}) {
  useE2ee();
  const nodeId = nodeManager.getActiveNodeId() ?? "";
  const isSaved = peer.id === selfId;
  const groupId = isSaved ? `saved:${selfId}` : dmGroupIdFor(selfId, peer.id);
  const prefKey = `tiscord.dm_e2ee.${nodeId}.${groupId}`;
  const [dmPreference, setDmPreference] = useState(() => ({ key: prefKey, enabled: localStorage.getItem(prefKey) === "1" }));
  const dmEncrypted = dmPreference.key === prefKey ? dmPreference.enabled : localStorage.getItem(prefKey) === "1";
  const [dmReload, setDmReload] = useState(0);
  const groupState = nodeId ? e2eeManager.getGroupState(nodeId, groupId) : null;


  useEffect(() => {
    if (!dmEncrypted || !nodeId) return;
    let live = true;
    void e2eeManager
      .syncGroup(nodeId, groupId, "dm")
      .then(() => { if (live) setDmReload((n) => n + 1); })
      .catch(() => {});
    return () => { live = false; };
  }, [dmEncrypted, nodeId, groupId]);

  useEffect(() => {
    if (groupState?.currentEpoch) setDmReload((n) => n + 1);
  }, [groupState?.currentEpoch, groupState?.verificationCode]);

  function toggleDmE2ee() {
    const next = !dmEncrypted;
    setDmPreference({ key: prefKey, enabled: next });
    localStorage.setItem(prefKey, next ? "1" : "0");
    if (next && nodeId) {
      void e2eeManager
        .syncGroup(nodeId, groupId, "dm")
        .then(() => toast(isSaved ? "Post-Quantum E2EE enabled for Saved Messages" : "Post-Quantum E2EE enabled for this DM"))
        .catch((e) => toast(e instanceof Error ? e.message : "Could not initialize encryption", "error"));
    }
  }

  const dmBanner = (
    <div className={"e2ee-banner" + (dmEncrypted ? "" : " warn")}>
      {dmEncrypted ? (
        <Lock size={14} strokeWidth={2.2} style={{ color: "#23a55a" }} />
      ) : (
        <Unlock size={14} strokeWidth={2} />
      )}
      <span>
        {dmEncrypted ? (
          <>
            <strong>{isSaved ? "PQ-E2EE Saved Vault Active" : "PQ-E2EE DM Active"}</strong> · X-Wing (ML-KEM-768 + X25519)
            {groupState?.currentEpoch ? ` · Epoch #${groupState.currentEpoch}` : ""}
          </>
        ) : isSaved ? (
          "Personal scratchpad — enable PQ-E2EE to encrypt your notes & files across your own devices."
        ) : (
          "Standard DM — enable PQ-E2EE so even this node cannot read messages."
        )}
      </span>
      <div className="e2ee-banner-actions">
        {dmEncrypted && onOpenSecurity && (
          <Button size="sm" variant="ghost" icon={<Shield size={13} />} onClick={onOpenSecurity}>
            Keys
          </Button>
        )}
        <Button size="sm" variant={dmEncrypted ? "ghost" : "secondary"} onClick={toggleDmE2ee}>
          {dmEncrypted ? "Disable E2EE" : "Enable PQ-E2EE"}
        </Button>
      </div>
    </div>
  );

  const mentionUsers = useMemo(
    () => (isSaved ? [] : [{ id: peer.id, username: peer.username, avatar_updated_at: peer.avatar_updated_at }]),
    [isSaved, peer.avatar_updated_at, peer.id, peer.username],
  );
  return (
    <MessageTimeline
      threadKey={`dm:${nodeId}:${peer.id}`}
      uploadScope={isSaved ? "saved" : "dm"}
      uploadScopeId={peer.id}
      placeholder={
        isSaved
          ? dmEncrypted
            ? "Write an encrypted note to Saved Messages (X-Wing PQ-E2EE)…"
            : "Write a note, code snippet, $math$, link, or drop files to Saved Messages…"
          : dmEncrypted
            ? `Encrypted DM to @${peer.username} (X-Wing PQ-E2EE)`
            : `Message @${peer.username}`
      }
      emptyTitle={isSaved ? "Saved Messages" : `Chat with ${peer.username}`}
      emptySubtitle={
        isSaved
          ? "Your personal cloud scratchpad for notes, code blocks, LaTeX math, links, and up to 10 attachments per message."
          : dmEncrypted
            ? "Post-Quantum End-to-End Encryption is enabled for this conversation."
            : "This is the start of your private conversation."
      }
      emptyIcon={
        isSaved ? (
          <Bookmark size={36} strokeWidth={1.5} />
        ) : dmEncrypted ? (
          <Lock size={36} strokeWidth={1.5} />
        ) : (
          <MessageSquare size={36} strokeWidth={1.5} />
        )
      }
      selfId={selfId}
      selfName={selfName}
      canModerate={false}
      mentionUsers={mentionUsers}
      avatarVersions={avatarVersions}
      searchOpen={searchOpen}
      onSetSearchOpen={onSetSearchOpen}
      onOpenProfile={onOpenProfile}
      topBanner={dmBanner}
      encryptUploads={dmEncrypted}
      disableLinkPreviews={dmEncrypted}
      localSearchOnly={dmEncrypted}
      reloadKey={dmReload}
      loadPage={async (before, beforeId) => {
        const q = before ? `?before=${before}&before_id=${encodeURIComponent(beforeId ?? "")}&limit=50` : "?limit=50";
        const rows = await api<DmMessage[]>(`/dms/${peer.id}/messages${q}`);
        return Promise.all(rows.map((m) => decodeDmMsg(m, nodeId, groupId)));
      }}
      loadNearby={async (msgId) => {
        const rows = await api<DmMessage[]>(`/dms/${peer.id}/messages?nearby=${encodeURIComponent(msgId)}&limit=50`);
        return Promise.all(rows.map((m) => decodeDmMsg(m, nodeId, groupId)));
      }}
      onSearch={async (query) => {
        const rows = await api<DmMessage[]>(`/dms/${peer.id}/messages?q=${encodeURIComponent(query)}&limit=25`);
        return Promise.all(rows.map((m) => decodeDmMsg(m, nodeId, groupId)));
      }}
      onSend={async (content, attachment_ids, reply_to_id, encryptedAttachments) => {
        if (dmEncrypted) {
          const wrapped = await e2eeManager.encryptPayloadForGroup(nodeId, groupId, "dm", {
            v: 1,
            text: content,
            attachment: encryptedAttachments?.[0] ?? null,
            attachments: encryptedAttachments,
          });
          return api(`/dms/${peer.id}/messages`, "POST", {
            content: wrapped.content,
            attachment_id: attachment_ids?.[0],
            attachment_ids,
            reply_to_id,
            encryption_version: wrapped.encryption_version,
            e2ee_epoch: wrapped.e2ee_epoch,
            sender_device_id: wrapped.sender_device_id,
          });
        }
        return api(`/dms/${peer.id}/messages`, "POST", {
          content,
          attachment_id: attachment_ids?.[0],
          attachment_ids,
          reply_to_id,
        });
      }}
      onEdit={async (id, content, wasEncrypted) => {
        if (wasEncrypted) {
          const prev = e2eeManager.getCachedDecrypted(nodeId, groupId, id);
          const wrapped = await e2eeManager.encryptPayloadForGroup(nodeId, groupId, "dm", {
            v: 1,
            text: content,
            attachment: prev?.attachment ?? null,
            attachments: prev?.attachments,
          });
          return api(`/dms/${peer.id}/messages/${id}`, "PATCH", {
            content: wrapped.content,
            encryption_version: wrapped.encryption_version,
            e2ee_epoch: wrapped.e2ee_epoch,
            sender_device_id: wrapped.sender_device_id,
          });
        }
        return api(`/dms/${peer.id}/messages/${id}`, "PATCH", { content });
      }}
      onDelete={(id) => api(`/dms/${peer.id}/messages/${id}`, "DELETE")}
      onReact={(id, emoji) => api(`/dms/${peer.id}/messages/${id}/reactions`, "PUT", { emoji })}
      onTyping={() => sendWs("typing.dm", { peer_id: peer.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onReaction, onTyping }) => {
        const belongs = (s: string, r: string) => (s === peer.id && r === selfId) || (s === selfId && r === peer.id);
        const u1 = on("dm.message", (m: DmMessage) => {
          if (belongs(m.sender_id, m.recipient_id)) void decodeDmMsg(m, nodeId, groupId).then(onAdd);
        });
        const u2 = on("dm.updated", (m: DmMessage) => {
          if (belongs(m.sender_id, m.recipient_id)) void decodeDmMsg(m, nodeId, groupId).then(onUpdate);
        });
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

const fromGroupMsg = (m: GroupMessage): TimelineMsg => {
  const atts = m.attachments && m.attachments.length > 0 ? m.attachments : m.attachment ? [m.attachment] : [];
  return {
    id: m.id,
    authorId: m.author_id,
    author: m.author,
    authorAvatarUpdatedAt: m.author_avatar_updated_at,
    content: m.system_event ? `*${m.content}*` : m.content,
    createdAt: m.created_at,
    editedAt: m.edited_at,
    attachment: atts[0] ?? m.attachment ?? null,
    attachments: atts,
    replyTo: m.reply_to,
    reactions: m.reactions ?? [],
  };
};

async function decodeGroupMsg(
  m: GroupMessage,
  nodeId: string | null,
  e2eeGroupId: string,
  isEncryptedGroup: boolean,
): Promise<TimelineMsg> {
  const base = fromGroupMsg(m);
  const enc = (m.encryption_version ?? 0) > 0 || isEncryptedGroup;
  if (!enc) return base;
  if (!nodeId || !m.encryption_version) return { ...base, content: "", attachments: [], attachment: null, replyTo: null, encrypted: true, decryptError: "Unverified plaintext in encrypted group" };
  const res = await e2eeManager.decryptMessageContent(nodeId, e2eeGroupId, m.id, m.content, m.author_id, m.sender_device_id, m.e2ee_epoch, "dm");
  const resolvedReply = m.reply_to
    ? {
        ...m.reply_to,
        content: e2eeManager.getCachedDecrypted(nodeId, e2eeGroupId, m.reply_to.id)?.text || "[Encrypted message]",
      }
    : null;
  if (!res.ok) {
    return { ...base, content: "", attachment: null, attachments: [], replyTo: null, encrypted: true, decryptError: res.reason };
  }
  const encAtts =
    res.payload.attachments && res.payload.attachments.length > 0
      ? res.payload.attachments
      : res.payload.attachment
        ? [res.payload.attachment]
        : [];
  return {
    ...base,
    author: res.payload.senderName ?? base.authorId,
    content: res.payload.text,
    encryptedAttachment: encAtts[0] ?? null,
    encryptedAttachments: encAtts,
    replyTo: resolvedReply,
    encrypted: true,
    decryptError: null,
  };
}

export function GroupDmView({
  group,
  selfId,
  selfName,
  avatarVersions,
  searchOpen,
  onSetSearchOpen,
  onOpenProfile,
  onOpenSecurity,
}: {
  group: DmGroup;
  selfId: string;
  selfName: string;
  avatarVersions: Record<string, number | null>;
  searchOpen: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onOpenProfile: (userId: string, username: string, anchor: { x: number; y: number }) => void;
  onOpenSecurity?: () => void;
}) {
  useE2ee();
  const nodeId = nodeManager.getActiveNodeId() ?? "";
  const enc = Boolean(group.is_encrypted);
  const e2eeGroupId = `gdm:${group.id}`;
  const groupState = enc && nodeId ? e2eeManager.getGroupState(nodeId, e2eeGroupId) : null;
  const [gdmReload, setGdmReload] = useState(0);

  useEffect(() => {
    if (!enc || !nodeId) return;
    let live = true;
    void e2eeManager
      .syncGroup(nodeId, e2eeGroupId, "dm")
      .then(() => { if (live) setGdmReload((n) => n + 1); })
      .catch(() => {});
    return () => { live = false; };
  }, [enc, nodeId, e2eeGroupId, group.members.length]);

  useEffect(() => {
    if (enc && groupState?.currentEpoch) setGdmReload((n) => n + 1);
  }, [enc, groupState?.currentEpoch, groupState?.verificationCode]);

  const topBanner = enc ? (
    <div className="e2ee-banner">
      <ShieldCheck size={15} strokeWidth={2} style={{ color: "#23a55a" }} />
      <span>
        <strong>PQ-E2EE Group DM</strong> · X-Wing (ML-KEM-768 + X25519) · Epoch #{groupState?.currentEpoch || 1}
      </span>
      {onOpenSecurity && (
        <div className="e2ee-banner-actions">
          <Button size="sm" variant="ghost" icon={<Shield size={13} />} onClick={onOpenSecurity}>
            Keys
          </Button>
        </div>
      )}
    </div>
  ) : null;

  const mentionUsers = useMemo(
    () =>
      group.members
        .filter((m) => m.id !== selfId)
        .map((m) => ({ id: m.id, username: m.username, avatar_updated_at: m.avatar_updated_at })),
    [group.members, selfId],
  );

  return (
    <MessageTimeline
      threadKey={`gdm:${nodeId}:${group.id}`}
      uploadScope="group"
      uploadScopeId={group.id}
      placeholder={enc ? `Encrypted message to ${group.name} (X-Wing PQ-E2EE)` : `Message ${group.name}`}
      emptyTitle={group.name}
      emptySubtitle={
        enc
          ? "Post-Quantum End-to-End Encrypted Group DM with your friends."
          : `Group conversation with ${group.members.map((m) => m.username).join(", ")}.`
      }
      emptyIcon={enc ? <Lock size={36} strokeWidth={1.5} /> : <MessageSquare size={36} strokeWidth={1.5} />}
      selfId={selfId}
      selfName={selfName}
      canModerate={group.owner_id === selfId}
      mentionUsers={mentionUsers}
      avatarVersions={avatarVersions}
      searchOpen={searchOpen}
      onSetSearchOpen={onSetSearchOpen}
      onOpenProfile={onOpenProfile}
      topBanner={topBanner}
      encryptUploads={enc}
      disableLinkPreviews={enc}
      localSearchOnly={enc}
      reloadKey={enc ? gdmReload : 0}
      loadPage={async (before, beforeId) => {
        const q = before ? `?before=${before}&before_id=${encodeURIComponent(beforeId ?? "")}&limit=50` : "?limit=50";
        const rows = await api<GroupMessage[]>(`/groups/${group.id}/messages${q}`);
        return Promise.all(rows.map((m) => decodeGroupMsg(m, nodeId, e2eeGroupId, enc)));
      }}
      loadNearby={async (msgId) => {
        const rows = await api<GroupMessage[]>(`/groups/${group.id}/messages?nearby=${encodeURIComponent(msgId)}&limit=50`);
        return Promise.all(rows.map((m) => decodeGroupMsg(m, nodeId, e2eeGroupId, enc)));
      }}
      onSearch={async (query) => {
        const rows = await api<GroupMessage[]>(`/groups/${group.id}/messages?q=${encodeURIComponent(query)}&limit=25`);
        return Promise.all(rows.map((m) => decodeGroupMsg(m, nodeId, e2eeGroupId, enc)));
      }}
      onSend={async (content, attachment_ids, reply_to_id, encryptedAttachments) => {
        if (enc) {
          const wrapped = await e2eeManager.encryptPayloadForGroup(nodeId, e2eeGroupId, "dm", {
            v: 1,
            text: content,
            attachment: encryptedAttachments?.[0] ?? null,
            attachments: encryptedAttachments,
          });
          return api(`/groups/${group.id}/messages`, "POST", {
            content: wrapped.content,
            attachment_id: attachment_ids?.[0],
            attachment_ids,
            reply_to_id,
            encryption_version: wrapped.encryption_version,
            e2ee_epoch: wrapped.e2ee_epoch,
            sender_device_id: wrapped.sender_device_id,
          });
        }
        return api(`/groups/${group.id}/messages`, "POST", {
          content,
          attachment_id: attachment_ids?.[0],
          attachment_ids,
          reply_to_id,
        });
      }}
      onEdit={async (id, content) => {
        if (enc) {
          const prev = e2eeManager.getCachedDecrypted(nodeId, e2eeGroupId, id);
          const wrapped = await e2eeManager.encryptPayloadForGroup(nodeId, e2eeGroupId, "dm", {
            v: 1,
            text: content,
            attachment: prev?.attachment ?? null,
            attachments: prev?.attachments,
          });
          return api(`/groups/${group.id}/messages/${id}`, "PATCH", {
            content: wrapped.content,
            encryption_version: wrapped.encryption_version,
            e2ee_epoch: wrapped.e2ee_epoch,
            sender_device_id: wrapped.sender_device_id,
          });
        }
        return api(`/groups/${group.id}/messages/${id}`, "PATCH", { content });
      }}
      onDelete={(id) => api(`/groups/${group.id}/messages/${id}`, "DELETE")}
      onReact={(id, emoji) => api(`/groups/${group.id}/messages/${id}/reactions`, "PUT", { emoji })}
      onTyping={() => sendWs("typing.group", { group_id: group.id })}
      subscribe={({ onAdd, onUpdate, onDelete, onReaction, onTyping }) => {
        const u1 = on("group.message", (m: GroupMessage) => {
          if (m.group_id === group.id) void decodeGroupMsg(m, nodeId, e2eeGroupId, enc).then(onAdd);
        });
        const u2 = on("group.updated_message", (m: GroupMessage) => {
          if (m.group_id === group.id) void decodeGroupMsg(m, nodeId, e2eeGroupId, enc).then(onUpdate);
        });
        const u3 = on("group.deleted_message", (d: { id: string; group_id: string }) => {
          if (d.group_id === group.id) onDelete(d.id);
        });
        const u4 = on("group.reaction", (d: { group_id: string; message_id: string; emoji: string; user_id: string; added: boolean; count: number }) => {
          if (d.group_id === group.id) {
            onReaction({ messageId: d.message_id, emoji: d.emoji, userId: d.user_id, added: d.added, count: d.count });
          }
        });
        const u5 = on("typing", (d: { scope: string; group_id?: string; username: string }) => {
          if (d.scope === "group" && d.group_id === group.id) onTyping(d.username);
        });
        return () => { u1(); u2(); u3(); u4(); u5(); };
      }}
    />
  );
}

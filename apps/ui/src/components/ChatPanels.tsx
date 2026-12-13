// Pinned Messages drawer & right-hand Message Thread side panel.
import { Lock, MessageSquareText, Pin, SendHorizontal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  api,
  type GuildEmoji,
  type Member,
  type PinnedMessage,
  type ThreadInfo,
  type ThreadMessage,
} from "../lib/api";
import { e2eeManager } from "../lib/crypto/e2eeManager";
import { on } from "../lib/events";
import { RichMessage } from "../lib/markdown";
import { nodeManager } from "../lib/nodes";
import { toast } from "../lib/toast";
import { timeOf } from "../lib/util";
import { Avatar } from "./Avatar";
import { MentionEditor, MessageCount, messageSize } from "./MentionEditor";
import { Button, Spinner } from "./ui";

async function decodePin(
  p: PinnedMessage,
  channelId: string,
  nodeId: string,
  guildId?: string,
  isEncrypted?: boolean,
): Promise<PinnedMessage> {
  if (!p.encryption_version && !isEncrypted && !e2eeManager.requiresEncryption(nodeId,guildId)) return p;
  if (!nodeId || !p.encryption_version) return { ...p, content: "Unverified plaintext in encrypted channel" };
  const res = await e2eeManager.decryptMessageContent(nodeId, channelId, p.id, p.content, p.author_id, p.sender_device_id, p.e2ee_epoch, "text", guildId);
  if (!res.ok) {
    return { ...p, content: `🔒 Locked message (${res.reason})` };
  }
  return {
    ...p,
    author: res.payload.senderName ?? p.author_id,
    content: res.payload.text || (res.payload.attachment ? `[Encrypted Attachment: ${res.payload.attachment.filename}]` : ""),
  };
}

async function decodeThreadMsg(
  m: ThreadMessage,
  thread: ThreadInfo,
  nodeId: string,
  isEncrypted?: boolean,
): Promise<ThreadMessage> {
  if (!m.encryption_version && !isEncrypted && !e2eeManager.requiresEncryption(nodeId,thread.guild_id)) return m;
  if (!nodeId || !m.encryption_version) return { ...m, content: "Unverified plaintext in encrypted thread" };
  const res = await e2eeManager.decryptMessageContent(
    nodeId,
    thread.channel_id,
    m.id,
    m.content,
    m.author_id, m.sender_device_id, m.e2ee_epoch,
    "text",
    thread.guild_id,
    thread.id,
  );
  if (!res.ok) {
    return { ...m, content: `🔒 Locked message (${res.reason})` };
  }
  return { ...m, author: res.payload.senderName ?? m.author_id, content: res.payload.text };
}

export function PinsDrawer({
  nicknames,
  open,
  channelId,
  guildId,
  nodeId,
  isEncrypted,
  selfName,
  canManagePins,
  guildEmojis,
  onJump,
  onClose,
}: {
  nicknames: Map<string, string | null | undefined>;
  open: boolean;
  channelId: string;
  guildId?: string;
  nodeId?: string;
  isEncrypted?: boolean;
  selfName: string;
  canManagePins: boolean;
  guildEmojis?: GuildEmoji[];
  onJump: (msgId: string) => void;
  onClose: () => void;
}) {
  const [pins, setPins] = useState<PinnedMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const effectiveNodeId = nodeId ?? nodeManager.getActiveNodeId() ?? "";

  const loadPins = useCallback(async () => {
    const raw = await api<PinnedMessage[]>(`/channels/${channelId}/pins`);
    return Promise.all(raw.map((p) => decodePin(p, channelId, effectiveNodeId, guildId, isEncrypted)));
  }, [channelId, effectiveNodeId, guildId, isEncrypted]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    loadPins()
      .then((list) => { if (live) setPins(list); })
      .catch((e) => toast((e as Error).message, "error"))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [open, loadPins]);

  useEffect(() => {
    if (!open) return;
    return on("message.pinned", (d: { channel_id: string }) => {
      if (d.channel_id === channelId) {
        loadPins().then(setPins).catch(() => {});
      }
    });
  }, [open, channelId, loadPins]);

  if (!open) return null;

  async function unpin(id: string) {
    try {
      await api(`/channels/${channelId}/pins/${id}`, "DELETE");
      setPins((prev) => prev.filter((p) => p.id !== id));
      toast("Message unpinned");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  return (
    <div className="pins-popover" role="dialog" aria-label="Pinned messages">
      <div className="pins-head">
        <div className="pins-title">
          <Pin size={15} strokeWidth={2} />
          <span>Pinned Messages</span>
          {isEncrypted && <Lock size={12} strokeWidth={2.2} style={{ color: "#23a55a" }} />}
          <small>{pins.length}</small>
        </div>
        <button type="button" className="ui-close" aria-label="Close pins" onClick={onClose}>
          <X size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="pins-body">
        {loading ? (
          <div className="search-empty"><Spinner size={18} /></div>
        ) : pins.length === 0 ? (
          <div className="search-empty">No pinned messages in this channel yet.</div>
        ) : (
          pins.map((p) => (
            <div className="pin-card" key={p.id}>
              <div className="pin-meta">
                <Avatar name={p.author} userId={p.author_id} avatarUpdatedAt={p.author_avatar_updated_at} size={22} />
                <b>{nicknames.get(p.author_id) || p.author}</b>
                <time>{timeOf(p.created_at)}</time>
                <div className="pin-acts">
                  <button
                    type="button"
                    className="pin-jump"
                    onClick={() => {
                      onJump(p.id);
                      onClose();
                    }}
                  >
                    Jump
                  </button>
                  {canManagePins && (
                    <button type="button" className="toast-x" title="Unpin" aria-label="Unpin message" onClick={() => void unpin(p.id)}>
                      <Trash2 size={12} strokeWidth={1.8} />
                    </button>
                  )}
                </div>
              </div>
              <div className="pin-content">
                <RichMessage content={p.content || "[Attachment]"} selfName={selfName} guildEmojis={guildEmojis} />
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function ThreadPanel({
  members,
  thread,
  nodeId,
  isEncrypted,
  selfName,
  avatarVersions,
  guildEmojis,
  onClose,
}: {
  thread: ThreadInfo | null;
  nodeId?: string;
  isEncrypted?: boolean;
  selfName: string;
  members: Member[];
  avatarVersions: Record<string, number | null>;
  guildEmojis?: GuildEmoji[];
  onClose: () => void;
}) {
  const nicknames = new Map(members.map(m => [m.id, m.nickname]));
  const [msgs, setMsgs] = useState<ThreadMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const effectiveNodeId = nodeId ?? nodeManager.getActiveNodeId() ?? "";
  const encrypted = Boolean(isEncrypted || (thread && e2eeManager.requiresEncryption(effectiveNodeId, thread.guild_id)));
  const count = messageSize(draft.trim(), encrypted);

  useEffect(() => {
    if (!thread) return;
    let live = true;
    setLoading(true);
    setMsgs([]);
    api<ThreadMessage[]>(`/threads/${thread.id}/messages`)
      .then((raw) => Promise.all(raw.map((m) => decodeThreadMsg(m, thread, effectiveNodeId, isEncrypted))))
      .then((list) => {
        if (!live) return;
        setMsgs(prev => {
          const ids = new Set(list.map(m => m.id));
          return [...list, ...prev.filter(m => !ids.has(m.id))];
        });
        window.setTimeout(() => endRef.current?.scrollIntoView({ behavior: "instant" }), 20);
      })
      .catch((e) => toast((e as Error).message, "error"))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [thread, effectiveNodeId, isEncrypted]);

  useEffect(() => {
    if (!thread) return;
    return on("thread.message", (d: { message: ThreadMessage }) => {
      if (d.message.thread_id !== thread.id) return;
      void decodeThreadMsg(d.message, thread, effectiveNodeId, isEncrypted).then((decoded) => {
        setMsgs((prev) => (prev.some((x) => x.id === decoded.id) ? prev : [...prev, decoded]));
        window.setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 20);
      });
    });
  }, [thread, effectiveNodeId, isEncrypted]);

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  if (!thread) return null;

  async function submit() {
    if (!thread || !draft.trim() || sending || count.over) return;
    setSending(true);
    const content = draft.trim();
    try {
      if (encrypted) {
        const wrapped = await e2eeManager.encryptPayloadForGroup(
          effectiveNodeId,
          thread.channel_id,
          "text",
          { v: 1, text: content, threadId: thread.id },
          thread.guild_id,
        );
        await api(`/threads/${thread.id}/messages`, "POST", {
          content: wrapped.content,
          encryption_version: wrapped.encryption_version,
          e2ee_epoch: wrapped.e2ee_epoch,
          sender_device_id: wrapped.sender_device_id,
        });
      } else {
        await api(`/threads/${thread.id}/messages`, "POST", { content });
      }
      setDraft(current => current.trim() === content ? "" : current);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSending(false);
    }
  }

  return (
    <aside className="thread-pane" aria-label={`Thread ${thread.name}`}>
      <header className="thread-head">
        <div className="thread-title">
          {isEncrypted ? (
            <Lock size={15} strokeWidth={2} style={{ color: "#23a55a" }} />
          ) : (
            <MessageSquareText size={16} strokeWidth={1.8} />
          )}
          <div className="thread-title-meta">
            <b>{thread.name}</b>
            <small>
              {msgs.length} {msgs.length === 1 ? "reply" : "replies"}
              {isEncrypted ? " · PQ-E2EE" : ""}
            </small>
          </div>
        </div>
        <button type="button" className="ui-close" aria-label="Close thread" onClick={onClose}>
          <X size={16} strokeWidth={2} />
        </button>
      </header>

      <div className="thread-msgs">
        {loading ? (
          <div className="search-empty"><Spinner size={20} /></div>
        ) : msgs.length === 0 ? (
          <div className="search-empty">No replies in this thread yet. Start the discussion below.</div>
        ) : (
          msgs.map((m) => {
            const avVer = m.author_id in avatarVersions ? avatarVersions[m.author_id] : m.author_avatar_updated_at;
            return (
              <div className="thread-msg" key={m.id}>
                <Avatar name={m.author} userId={m.author_id} avatarUpdatedAt={avVer} size={28} />
                <div className="body">
                  <div className="meta">
                    <b className={m.author === selfName ? "me" : ""}>{nicknames.get(m.author_id) || m.author}</b>
                    <time>{timeOf(m.created_at)}</time>
                  </div>
                  <RichMessage content={m.content} selfName={selfName} guildEmojis={guildEmojis} />
                </div>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <form className="thread-composer" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <MentionEditor
          users={members}
          placeholder={isEncrypted ? `Encrypted reply in ${thread.name}…` : `Reply in ${thread.name}…`}
          aria-label="Thread reply"
          aria-invalid={count.over}
          value={draft}
          rows={1}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
          }}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          loading={sending}
          disabled={!draft.trim() || count.over}
          icon={<SendHorizontal size={14} strokeWidth={1.8} />}
          aria-label="Send thread reply"
        />
      </form>
      <div className="thread-message-count"><MessageCount count={count} /></div>
    </aside>
  );
}

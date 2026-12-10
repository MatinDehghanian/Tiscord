// Pinned Messages drawer & right-hand Message Thread side panel.
import { MessageSquareText, Pin, SendHorizontal, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  api,
  type GuildEmoji,
  type PinnedMessage,
  type ThreadInfo,
  type ThreadMessage,
} from "../lib/api";
import { on } from "../lib/events";
import { RichMessage } from "../lib/markdown";
import { toast } from "../lib/toast";
import { timeOf } from "../lib/util";
import { Avatar } from "./Avatar";
import { Button, Spinner } from "./ui";

export function PinsDrawer({
  open,
  channelId,
  selfName,
  canManagePins,
  guildEmojis,
  onJump,
  onClose,
}: {
  open: boolean;
  channelId: string;
  selfName: string;
  canManagePins: boolean;
  guildEmojis?: GuildEmoji[];
  onJump: (msgId: string) => void;
  onClose: () => void;
}) {
  const [pins, setPins] = useState<PinnedMessage[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    api<PinnedMessage[]>(`/channels/${channelId}/pins`)
      .then(setPins)
      .catch((e) => toast((e as Error).message, "error"))
      .finally(() => setLoading(false));
  }, [open, channelId]);

  useEffect(() => {
    if (!open) return;
    return on("message.pinned", (d: { channel_id: string }) => {
      if (d.channel_id === channelId) {
        api<PinnedMessage[]>(`/channels/${channelId}/pins`).then(setPins).catch(() => {});
      }
    });
  }, [open, channelId]);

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
                <b>{p.author}</b>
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
  thread,
  selfName,
  avatarVersions,
  guildEmojis,
  onClose,
}: {
  thread: ThreadInfo | null;
  selfName: string;
  avatarVersions: Record<string, number | null>;
  guildEmojis?: GuildEmoji[];
  onClose: () => void;
}) {
  const [msgs, setMsgs] = useState<ThreadMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!thread) return;
    setLoading(true);
    setMsgs([]);
    api<ThreadMessage[]>(`/threads/${thread.id}/messages`)
      .then((list) => {
        setMsgs(list);
        window.setTimeout(() => endRef.current?.scrollIntoView({ behavior: "instant" }), 20);
      })
      .catch((e) => toast((e as Error).message, "error"))
      .finally(() => setLoading(false));
  }, [thread]);

  useEffect(() => {
    if (!thread) return;
    return on("thread.message", (d: { message: ThreadMessage }) => {
      if (d.message.thread_id !== thread.id) return;
      setMsgs((prev) => (prev.some((x) => x.id === d.message.id) ? prev : [...prev, d.message]));
      window.setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 20);
    });
  }, [thread]);

  if (!thread) return null;

  async function submit() {
    if (!thread || !draft.trim() || sending) return;
    setSending(true);
    const content = draft.trim();
    try {
      await api(`/threads/${thread.id}/messages`, "POST", { content });
      setDraft("");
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
          <MessageSquareText size={16} strokeWidth={1.8} />
          <div className="thread-title-meta">
            <b>{thread.name}</b>
            <small>{msgs.length} {msgs.length === 1 ? "reply" : "replies"}</small>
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
                    <b className={m.author === selfName ? "me" : ""}>{m.author}</b>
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
        <input
          type="text"
          placeholder={`Reply in ${thread.name}…`}
          maxLength={4000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          loading={sending}
          disabled={!draft.trim()}
          icon={<SendHorizontal size={14} strokeWidth={1.8} />}
          aria-label="Send thread reply"
        />
      </form>
    </aside>
  );
}

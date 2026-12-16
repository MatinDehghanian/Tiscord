import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, nodeApi, type Guild, type Member, type User, type VoiceMember } from "../lib/api";
import { onAnyNode } from "../lib/events";
import { nodeManager, useNodes } from "../lib/nodes";
import { groupVoicePreview } from "../lib/voicePreview";
import { Avatar } from "./Avatar";

type Summary = { total: number; online: number; members: User[] };

type Props = { guild: Guild; anchor: HTMLElement; roster?: VoiceMember[]; members: Member[] };

export const ServerPreview = memo(function ServerPreview({ guild, anchor, roster, members }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const [remote, setRemote] = useState<VoiceMember[]>([]);
  const local = roster !== undefined;
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { nodes, activeNodeId } = useNodes();
  const node = nodes.find(n => n.id === (guild._nodeId ?? activeNodeId));
  const nodeId = node?.id;
  const offline = node?.status === "offline";

  useEffect(() => {
    if (!nodeId || offline) return;
    let live = true;
    let version = 0;
    let timer: number | undefined;
    function refresh() {
      timer = undefined;
      const request = ++version;
      nodeApi<Summary>(nodeId!, `/guilds/${guild.id}/online`).then(data => {
        if (live && request === version) {
          setSummary(data);
          setFailed(null);
        }
      }).catch(e => { if (live && request === version) setFailed(failureReason(e)); });
    }
    refresh();
    const off = ["presence.update", "guild.member_joined", "guild.member_left"].map(event =>
      onAnyNode(event, (data, id) => {
        if (id === nodeId && (!data.guild_id || data.guild_id === guild.id)) {
          timer ??= window.setTimeout(refresh, 300);
        }
      })
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
      off.forEach(unsubscribe => unsubscribe());
    };
  }, [nodeId, offline, guild.id]);

  useEffect(() => {
    if (local || !nodeId || offline) return;
    let live = true;
    const people = new Map<string, VoiceMember>();
    const pending = new Map<string, VoiceMember & { joined: boolean }>();
    let ready = false;
    function apply(event: VoiceMember & { joined: boolean }) {
      if (event.joined) people.set(event.user_id, event);
      else people.delete(event.user_id);
    }
    const off = onAnyNode("voice.state", (event, id) => {
      if (id !== nodeId || event.guild_id !== guild.id) return;
      if (!ready) {
        pending.set(event.user_id, event);
        return;
      }
      const previous = people.get(event.user_id);
      if (event.joined ? previous?.channel_id === event.channel_id : !previous) return;
      apply(event);
      setRemote([...people.values()]);
    });
    nodeApi<VoiceMember[]>(nodeId, `/guilds/${guild.id}/voice`).then(snapshot => {
      if (!live) return;
      for (const person of snapshot) people.set(person.user_id, person);
      pending.forEach(apply);
      pending.clear();
      ready = true;
      setRemote([...people.values()]);
    }).catch(() => { if (live) setRemote([]); });
    return () => { live = false; off(); };
  }, [guild.id, nodeId, offline, local]);

  const rooms = useMemo(() => groupVoicePreview(roster ?? remote), [roster, remote]);
  const users: User[] | undefined = local ? members : summary?.members;
  const profiles = useMemo(() => {
    const byId = new Map<string, User & { guild_avatar_key?: string | null }>();
    for (const user of users ?? []) byId.set(user.id, user);
    return byId;
  }, [users]);

  useLayoutEffect(() => {
    const el = card.current!;
    function position() {
      const rect = anchor.getBoundingClientRect();
      el.style.top = Math.max(8, Math.min(rect.top, window.innerHeight - el.offsetHeight - 8)) + "px";
      el.style.left = Math.max(8, Math.min(rect.right + 12, window.innerWidth - el.offsetWidth - 8)) + "px";
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    window.addEventListener("resize", position);
    return () => { observer.disconnect(); window.removeEventListener("resize", position); };
  }, [anchor]);

  return createPortal(
    <div ref={card} role="tooltip" id="server-preview" className="server-preview">
      <strong>{guild.name}{guild.is_encrypted && " · PQ-E2EE"}</strong>
      {node && <small>{nodeManager.nodeDisplayName(node)} · {nodeManager.nodeVersionLabel(node)}</small>}
      {offline || failed ? <small>{offline ? "Node offline" : `Presence unavailable — ${failed}`}</small> : !summary ? (
        <small>Loading members…</small>
      ) : <>
        <div className="server-count"><i />{summary.online} online <span>·</span> {summary.total} members</div>
        {rooms.visible.length > 0 && (
          <div className="preview-voice">
            {rooms.visible.map(room => (
              <div key={room.id} className="preview-room" role="group"
                aria-label={`Voice channel, ${room.count} participants: ${room.people.map(p => p.username).join(", ")}`}>
                {room.people.map(person => {
                  const profile = profiles.get(person.user_id);
                  return <Avatar key={person.user_id} size={26} nodeId={nodeId} userId={person.user_id}
                    name={person.username} guildAvatarKey={profile?.guild_avatar_key}
                    avatarUpdatedAt={profile ? profile.avatar_updated_at : "unknown"} />;
                })}
                {room.count > room.people.length && <span>+{room.count - room.people.length}</span>}
              </div>
            ))}
            {rooms.hidden > 0 && <small>+{rooms.hidden} more voice {rooms.hidden === 1 ? "channel" : "channels"}</small>}
          </div>
        )}
      </>}
    </div>, document.body
  );
});

function failureReason(e: unknown): string {
  const status = e instanceof ApiError ? e.status : 0;
  if (status === 404) return "node is outdated";
  if (status === 403) return "not a member";
  if (status === 401) return "session expired";
  if (status >= 500) return `server error (${status})`;
  if (status) return `HTTP ${status}`;
  return "network error";
}

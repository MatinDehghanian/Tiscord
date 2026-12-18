import { ArrowUpRight, Hash, MessageSquare, Server, UserRound, UserPlus, Volume2 } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { nodeApi, type Guild, type Channel, type Message, type User } from "../lib/api";
import { Avatar } from "./Avatar";
import { nodeManager } from "../lib/nodes";
import { linkKind, type InternalLink } from "../lib/internalLinks";

export const LinkDirectory = createContext<{ guilds: Guild[]; channels: Channel[]; profiles?: ReadonlyMap<string, User> }>({ guilds: [], channels: [] });

// Share concurrent requests only. A later preview must recheck access after role changes.
const pending = new Map<string, Promise<unknown>>();
function lookup<T>(nodeId: string, path: string): Promise<T> {
  const key = JSON.stringify([nodeId, nodeManager.getNode(nodeId)?.user?.id, path]);
  const existing = pending.get(key);
  if (existing) return existing as Promise<T>;
  const request = nodeApi<T>(nodeId, path).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

export function lookupProfile(nodeId: string, userId: string) {
  return lookup<User>(nodeId, `/users/${encodeURIComponent(userId)}/profile`).then(p => {
    if (p.id !== userId || !p.username) throw new Error("Profile unavailable");
    return p;
  });
}

type Detail = { person?: User; channel?: Channel; excerpt?: string; invite?: { name: string; members: number } };

export function InternalLinkCard({ url, link, localOnly }: { url: string; link: InternalLink; localOnly: boolean }) {
  const { guilds, channels, profiles } = useContext(LinkDirectory);
  const node = nodeManager.findNodeByUrl(link.nodeUrl);
  const guild = node && guilds.find(g => (g._nodeId ?? nodeManager.getActiveNodeId()) === node.id &&
    (link.invite ? g.invite_code === link.invite : g.id === link.guild));
  const local = guild && channels.find(c => c.guild_id === guild.id && c.id === link.channel);
  const ref = useRef<HTMLAnchorElement>(null);
  const [detail, setDetail] = useState<Detail>({});
  const { channel, message, invite, profile } = link;
  const known = profile && node?.id === nodeManager.getActiveNodeId() ? profiles?.get(profile) : undefined;
  const nodeId = node?.token && node.status !== "offline" ? node.id : undefined;
  const guildId = guild?.id;
  const encrypted = guild?.is_encrypted;
  useEffect(() => {
    setDetail({});
    if (localOnly || !nodeId) return;
    if (known) return;
    if (!profile && !invite && (!guildId || !channel || (local && !message))) return;
    let live = true;
    async function load(id: string, gid: string, cid: string) {
      const room = local ?? (await lookup<Channel[]>(id, `/guilds/${gid}/channels`))
        .find(c => c.id === cid && c.guild_id === gid);
      if (!live || !room) return;
      setDetail({ channel: room });
      if (!message || encrypted) return;
      const rows = await lookup<Message[]>(id, `/channels/${cid}/messages?nearby=${message}&limit=3`);
      const m = rows.find(row => row.id === message && row.channel_id === cid);
      if (!live || !m || m.encryption_version) return;
      const body = m.content.replace(/\|\|[\s\S]*?\|\|/g, "[Spoiler]").replace(/\s+/g, " ").trim();
      setDetail({ channel: room, excerpt: `${m.author} · ${body.slice(0, 180) || "Attachment"}` });
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      if (profile) {
        void lookupProfile(nodeId, profile).then(person => { if (live) setDetail({ person }); })
          .catch(() => { /* Keep a generic card when the profile is unavailable. */ });
      } else if (invite) {
        void lookup<{ name: string; members: number }>(nodeId, `/guilds/invite-preview?code=${encodeURIComponent(invite)}`)
          .then(info => { if (live) setDetail({ invite: info }); })
          .catch(() => { /* Older nodes still support joining via the invite dialog. */ });
      } else if (guildId && channel) {
        void load(nodeId, guildId, channel).catch(() => { /* Keep the destination card. */ });
      }
    });
    observer.observe(ref.current!);
    return () => { live = false; observer.disconnect(); };
  }, [nodeId, node?.user?.id, guildId, channel, message, invite, profile, known, encrypted, localOnly, local]);

  const room = local ?? detail.channel;
  const person = known ?? (!localOnly && nodeId ? detail.person : undefined);
  const Icon = profile ? UserRound : link.invite ? UserPlus : message ? MessageSquare : room?.kind === "voice" ? Volume2 : channel ? Hash : Server;
  const kind = linkKind(link);
  const name = [detail.invite?.name ?? guild?.name, room && (room.kind === "text" ? "#" : "") + room.name].filter(Boolean).join(" · ");
  return (
    <a ref={ref} className="link-card internal-card" href={url} target="_blank" rel="noopener noreferrer">
      {person ? <Avatar size={40} nodeId={nodeId} userId={person.id} name={person.username}
        guildAvatarKey={null} avatarUpdatedAt={person.avatar_updated_at} /> :
        <span className="internal-icon"><Icon size={20} /></span>}
      <span className="link-card-body">
        <span className="link-site"><span>{kind} · {new URL(link.nodeUrl).host}</span></span>
        <span className="link-title">{person ? "@" + person.username : name || (link.invite ? "Review invitation" : "Open in Tiscord")}</span>
        {detail.invite && <span className="link-desc">{detail.invite.members} members · Review invitation</span>}
        {guild && !localOnly && !encrypted && detail.excerpt && <span className="link-desc" dir="auto">{detail.excerpt}</span>}
      </span>
      <ArrowUpRight size={16} />
    </a>
  );
}

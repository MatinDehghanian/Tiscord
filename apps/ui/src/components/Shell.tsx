import { Button, Glass, Input, Menu, Modal, ScrollArea, SegmentedControl } from "glisse";
import { ChevronDown, Hash, Headphones, HeadphoneOff, LogOut, Mic, MicOff, Monitor, MonitorOff, PhoneOff, Plus, Settings, Volume2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { api, type Channel, type FriendsResponse, type Guild, type Member, type User, type VoiceMember } from "../lib/api";
import { on, onStatus, connectionStatus } from "../lib/events";
import { toast } from "../lib/toast";
import { useVoice, voice } from "../lib/voice";
import { useSyncExternalStore } from "react";
import { Avatar } from "./Avatar";
import { ChatView } from "./ChatView";
import { FriendsPanel } from "./FriendsPanel";
import { RemoteLayer } from "./RemoteLayer";
import { SettingsModal } from "./SettingsModal";
import { VoiceView } from "./VoiceView";

const EMPTY_FRIENDS: FriendsResponse = { friends: [], incoming: [], outgoing: [] };

export function Shell({ user, onLogout, onChangeServer }: { user: User; onLogout: () => void; onChangeServer: () => void }) {
  const [guilds, setGuilds] = useState<Guild[]>([]);
  const [guildId, setGuildId] = useState<string | null>(localStorage.getItem("tiscord.guild"));
  const [channels, setChannels] = useState<Channel[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [textId, setTextId] = useState<string | null>(null);
  const [view, setView] = useState<"chat" | "voice">("chat");
  const [presence, setPresence] = useState<VoiceMember[]>([]);
  const [friends, setFriends] = useState<FriendsResponse>(EMPTY_FRIENDS);
  const [side, setSide] = useState("friends");
  const [dialog, setDialog] = useState<null | "guild" | "channel" | "settings">(null);
  const v = useVoice();
  const conn = useSyncExternalStore(onStatus, connectionStatus);

  const guild = guilds.find((g) => g.id === guildId) ?? null;
  const textChannels = channels.filter((c) => c.kind === "text");
  const voiceChannels = channels.filter((c) => c.kind === "voice");
  const textChannel = textChannels.find((c) => c.id === textId) ?? textChannels[0] ?? null;

  const loadGuilds = useCallback(async () => {
    const gs = await api<Guild[]>("/guilds");
    setGuilds(gs);
    setGuildId((cur) => (gs.some((g) => g.id === cur) ? cur : gs[0]?.id ?? null));
  }, []);
  const loadFriends = useCallback(() => { api<FriendsResponse>("/friends").then(setFriends).catch(() => {}); }, []);
  const loadChannels = useCallback(async (id: string) => {
    const [ch, mem, vs] = await Promise.all([api<Channel[]>(`/guilds/${id}/channels`), api<Member[]>(`/guilds/${id}/members`), api<VoiceMember[]>(`/guilds/${id}/voice`)]);
    setChannels(ch); setMembers(mem); setPresence(vs);
  }, []);

  useEffect(() => { loadGuilds().catch((e) => toast(e.message, "error")); loadFriends(); }, [loadGuilds, loadFriends]);
  useEffect(() => { const t = setInterval(loadFriends, 30000); return () => clearInterval(t); }, [loadFriends]);
  useEffect(() => { if (guildId) { localStorage.setItem("tiscord.guild", guildId); setTextId(null); loadChannels(guildId).catch((e) => toast(e.message, "error")); } }, [guildId, loadChannels]);
  useEffect(() => on("open", () => { loadFriends(); if (guildId) loadChannels(guildId).catch(() => {}); }), [guildId, loadFriends, loadChannels]);
  useEffect(() => on("friend.request", loadFriends), [loadFriends]);
  useEffect(() => on("friend.accepted", loadFriends), [loadFriends]);
  useEffect(() => on("voice.state", (d: VoiceMember & { joined: boolean }) => {
    setPresence((prev) => {
      const rest = prev.filter((p) => p.user_id !== d.user_id);
      return d.joined ? [...rest, d] : rest;
    });
  }), []);
  useEffect(() => { if (v.error) { toast(v.error, "error"); voice.clearError(); } }, [v.error]);
  useEffect(() => { if (v.status === "idle" && view === "voice") setView("chat"); }, [v.status, view]);

  const byChannel = useMemo(() => {
    const m = new Map<string, VoiceMember[]>();
    for (const p of presence) m.set(p.channel_id, [...(m.get(p.channel_id) ?? []), p]);
    return m;
  }, [presence]);

  function openVoice(c: Channel) {
    setView("voice");
    void voice.join(c);
  }

  return (
    <div className="shell">
      <nav className="rail" aria-label="Servers">
        <Glass className="rail-inner" variant="regular">
          {guilds.map((g) => (
            <Button key={g.id} className={"guild" + (g.id === guildId ? " active" : "")} aria-label={g.name} title={g.name} variant={g.id === guildId ? "filled" : "glass"} onClick={() => setGuildId(g.id)}>
              {g.name.slice(0, 2)}
            </Button>
          ))}
          <Button className="guild" aria-label="Create or join a server" title="Create or join a server" icon={<Plus size={20} />} onClick={() => setDialog("guild")} />
        </Glass>
      </nav>

      <aside className="sidebar">
        <Glass className="panel channels" variant="regular">
          <div className="guild-head">
            <b>{guild?.name ?? "Tiscord"}</b>
            {guild && (
              <Menu aria-label="Server menu" icon={<ChevronDown size={16} />} align="end" items={[
                { label: `Copy invite code (${guild.invite_code})`, onSelect: () => { void navigator.clipboard?.writeText(guild.invite_code); toast("Invite code copied"); } },
                ...(guild.owner_id === user.id ? [{ label: "Create channel", onSelect: () => setDialog("channel") }] : []),
              ]} />
            )}
          </div>
          <ScrollArea className="channel-scroll">
            {!guild && <p className="hint pad">Create a server or join one with an invite code.</p>}
            {textChannels.length > 0 && <h4>Text channels</h4>}
            {textChannels.map((c) => (
              <button key={c.id} className={"chan" + (view === "chat" && textChannel?.id === c.id ? " sel" : "")} onClick={() => { setTextId(c.id); setView("chat"); }}>
                <Hash size={17} /> {c.name}
              </button>
            ))}
            {voiceChannels.length > 0 && <h4>Voice channels</h4>}
            {voiceChannels.map((c) => {
              const inside = byChannel.get(c.id) ?? [];
              const here = v.channel?.id === c.id && v.status !== "idle";
              return (
                <div key={c.id}>
                  <button className={"chan" + (here && view === "voice" ? " sel" : "")} onClick={() => (here ? setView("voice") : openVoice(c))}>
                    <Volume2 size={17} /> {c.name}
                  </button>
                  {inside.map((p) => (
                    <div className={"vmember" + (v.peers.find((x) => x.identity === p.user_id)?.speaking ? " speaking" : "")} key={p.user_id}>
                      <Avatar name={p.username} size={22} speaking={v.peers.find((x) => x.identity === p.user_id)?.speaking} /> {p.username}
                    </div>
                  ))}
                </div>
              );
            })}
          </ScrollArea>

          {v.status !== "idle" && v.channel && (
            <div className="dock">
              <button className="dock-info" onClick={() => setView("voice")}>
                <span className={"dot" + (v.status === "connected" ? " ok" : "")} />
                <span><b>{v.status === "connected" ? "Voice connected" : "Connecting…"}</b><small>{v.channel.name}</small></span>
              </button>
              <Button size="sm" aria-label={v.sharing ? "Stop sharing screen" : "Share your screen"} title={v.sharing ? "Stop sharing" : "Share your screen"} variant={v.sharing ? "filled" : "glass"} icon={v.sharing ? <MonitorOff size={16} /> : <Monitor size={16} />} onClick={() => void voice.toggleShare()} />
              <Button size="sm" destructive aria-label="Disconnect from voice" title="Disconnect" icon={<PhoneOff size={16} />} onClick={() => void voice.leave()} />
            </div>
          )}

          <div className="userbar">
            <Avatar name={user.username} size={36} online={conn === "open"} />
            <div className="who"><b>{user.username}</b><small>{conn === "open" ? "Online" : "Reconnecting…"}</small></div>
            <Button size="sm" variant={v.muted ? "filled" : "glass"} destructive={v.muted} aria-label={v.muted ? "Unmute" : "Mute"} title={v.muted ? "Unmute" : "Mute"} icon={v.muted ? <MicOff size={17} /> : <Mic size={17} />} onClick={() => void voice.toggleMute()} />
            <Button size="sm" variant={v.deafened ? "filled" : "glass"} destructive={v.deafened} aria-label={v.deafened ? "Undeafen" : "Deafen"} title={v.deafened ? "Undeafen" : "Deafen"} icon={v.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />} onClick={() => void voice.toggleDeafen()} />
            <Button size="sm" aria-label="Settings" title="Settings" icon={<Settings size={17} />} onClick={() => setDialog("settings")} />
          </div>
        </Glass>
      </aside>

      <main className="main">
        <Glass className="panel main-panel" variant="regular">
          {view === "voice" && v.channel ? <VoiceView /> : textChannel ? (
            <>
              <header className="main-head"><Hash size={20} /><b>{textChannel.name}</b></header>
              <ChatView channel={textChannel} selfName={user.username} />
            </>
          ) : (
            <div className="empty"><Hash size={44} /><h3>No channel selected</h3><p>Pick a channel on the left, or create a server with the + button.</p></div>
          )}
        </Glass>
      </main>

      <aside className="right">
        <SegmentedControl aria-label="Side panel" items={[{ value: "friends", label: "Friends" }, { value: "members", label: "Members" }]} value={side} onValueChange={setSide} />
        {side === "friends" ? <FriendsPanel data={friends} reload={loadFriends} /> : (
          <Glass className="panel friends" variant="regular">
            <h3>Members — {members.length}</h3>
            <ScrollArea className="friend-scroll">
              {members.map((m) => (
                <div className={"friend" + (m.online ? "" : " off")} key={m.id}>
                  <Avatar name={m.username} size={34} online={m.online} />
                  <div className="who"><b>{m.username}</b>{m.id === guild?.owner_id && <small>Owner</small>}</div>
                </div>
              ))}
            </ScrollArea>
          </Glass>
        )}
        <Button className="logout" size="sm" icon={<LogOut size={15} />} onClick={onLogout}>Log out</Button>
      </aside>

      <GuildDialog open={dialog === "guild"} onClose={() => setDialog(null)} onDone={(g) => { setDialog(null); void loadGuilds().then(() => setGuildId(g.id)); }} />
      <ChannelDialog open={dialog === "channel"} guild={guild} onClose={() => setDialog(null)} onDone={() => { setDialog(null); if (guild) void loadChannels(guild.id); }} />
      <SettingsModal open={dialog === "settings"} onClose={() => setDialog(null)} user={user} onLogout={onLogout} onChangeServer={onChangeServer} />
      <RemoteLayer />
    </div>
  );
}

function GuildDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (g: Guild) => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  async function run(p: Promise<Guild>) {
    try { onDone(await p); setName(""); setCode(""); } catch (e) { toast((e as Error).message, "error"); }
  }
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Add a server" size="sm">
      <div className="stack">
        <label className="field-label" htmlFor="gname">Create your own</label>
        <Input id="gname" placeholder="Server name" value={name} onValueChange={setName} />
        <Button variant="filled" disabled={!name.trim()} onClick={() => void run(api<Guild>("/guilds", "POST", { name }))}>Create server</Button>
        <div className="or"><span>or</span></div>
        <label className="field-label" htmlFor="gcode">Join with an invite code</label>
        <Input id="gcode" placeholder="Invite code" value={code} onValueChange={setCode} />
        <Button disabled={!code.trim()} onClick={() => void run(api<Guild>("/guilds/join", "POST", { code }))}>Join server</Button>
      </div>
    </Modal>
  );
}

function ChannelDialog({ open, guild, onClose, onDone }: { open: boolean; guild: Guild | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("text");
  async function create() {
    if (!guild) return;
    try { await api(`/guilds/${guild.id}/channels`, "POST", { name, kind }); setName(""); onDone(); } catch (e) { toast((e as Error).message, "error"); }
  }
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Create channel" size="sm">
      <div className="stack">
        <SegmentedControl aria-label="Channel type" items={[{ value: "text", label: "Text" }, { value: "voice", label: "Voice" }]} value={kind} onValueChange={setKind} />
        <Input aria-label="Channel name" placeholder="new-channel" value={name} onValueChange={setName} />
        <Button variant="filled" disabled={!name.trim()} onClick={() => void create()}>Create channel</Button>
      </div>
    </Modal>
  );
}

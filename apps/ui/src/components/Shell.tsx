import { Button, ContextMenu, Dialog, Glass, Input, Menu, Modal, ScrollArea, SegmentedControl } from "glisse";
import {
  ChevronDown,
  Hash,
  HeadphoneOff,
  Headphones,
  LogOut,
  Menu as MenuIcon,
  MessageCircle,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  PhoneOff,
  Plus,
  Settings,
  Users,
  Video,
  VideoOff,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import {
  api,
  type Channel,
  type DmMessage,
  type FriendsResponse,
  type Guild,
  type Member,
  type Message,
  type User,
  type VoiceMember,
} from "../lib/api";
import { connectionStatus, on, onStatus } from "../lib/events";
import { toast } from "../lib/toast";
import { useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { ChatView, DmView } from "./ChatView";
import { FriendsPanel } from "./FriendsPanel";
import { RemoteLayer } from "./RemoteLayer";
import { SettingsModal } from "./SettingsModal";
import { VoiceView } from "./VoiceView";

const EMPTY_FRIENDS: FriendsResponse = { friends: [], incoming: [], outgoing: [], blocked: [] };

type ConfirmState = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  run: () => Promise<void>;
} | null;

type RenameState = {
  title: string;
  initial: string;
  save: (name: string) => Promise<void>;
} | null;

export function Shell({ user, onLogout, onChangeServer }: { user: User; onLogout: () => void; onChangeServer: () => void }) {
  const [guilds, setGuilds] = useState<Guild[]>([]);
  const [guildId, setGuildId] = useState<string | null>(localStorage.getItem("tiscord.guild"));
  const [channels, setChannels] = useState<Channel[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [textId, setTextId] = useState<string | null>(null);
  const [dmPeer, setDmPeer] = useState<User | null>(null);
  const [view, setView] = useState<"chat" | "voice" | "dm">("chat");
  const [presence, setPresence] = useState<VoiceMember[]>([]);
  const [friends, setFriends] = useState<FriendsResponse>(EMPTY_FRIENDS);
  const [unreadChannels, setUnreadChannels] = useState<Record<string, number>>({});
  const [unreadDms, setUnreadDms] = useState<Record<string, number>>({});
  const [side, setSide] = useState("friends");
  const [drawer, setDrawer] = useState<null | "channels" | "right">(null);
  const [dialog, setDialog] = useState<null | "guild" | "channel" | "settings">(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [rename, setRename] = useState<RenameState>(null);
  const v = useVoice();
  const conn = useSyncExternalStore(onStatus, connectionStatus);

  const guild = guilds.find((g) => g.id === guildId) ?? null;
  const textChannels = channels.filter((c) => c.kind === "text");
  const voiceChannels = channels.filter((c) => c.kind === "voice");
  const textChannel = textChannels.find((c) => c.id === textId) ?? textChannels[0] ?? null;
  const myRole = members.find((m) => m.id === user.id)?.role ?? (guild?.owner_id === user.id ? "owner" : "member");
  const canManage = myRole === "owner" || myRole === "admin";

  const loadGuilds = useCallback(async () => {
    const gs = await api<Guild[]>("/guilds");
    setGuilds(gs);
    setGuildId((cur) => (gs.some((g) => g.id === cur) ? cur : gs[0]?.id ?? null));
  }, []);
  const loadFriends = useCallback(() => {
    api<FriendsResponse>("/friends").then(setFriends).catch(() => {});
  }, []);
  const loadChannels = useCallback(async (id: string) => {
    const [ch, mem, vs] = await Promise.all([
      api<Channel[]>(`/guilds/${id}/channels`),
      api<Member[]>(`/guilds/${id}/members`),
      api<VoiceMember[]>(`/guilds/${id}/voice`),
    ]);
    setChannels(ch);
    setMembers(mem);
    setPresence(vs);
  }, []);

  useEffect(() => {
    loadGuilds().catch((e) => toast(e.message, "error"));
    loadFriends();
  }, [loadGuilds, loadFriends]);

  useEffect(() => {
    if (guildId) {
      localStorage.setItem("tiscord.guild", guildId);
      setTextId(null);
      loadChannels(guildId).catch((e) => toast(e.message, "error"));
    } else {
      setChannels([]);
      setMembers([]);
      setPresence([]);
    }
  }, [guildId, loadChannels]);

  // Re-sync after reconnect
  useEffect(
    () =>
      on("open", () => {
        loadFriends();
        void loadGuilds().catch(() => {});
        if (guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadFriends, loadGuilds, loadChannels],
  );

  // Friends & live presence events
  useEffect(() => on("friend.request", loadFriends), [loadFriends]);
  useEffect(() => on("friend.accepted", loadFriends), [loadFriends]);
  useEffect(() => on("friend.updated", loadFriends), [loadFriends]);
  useEffect(
    () =>
      on("presence.update", (d: { user_id: string; online: boolean }) => {
        setFriends((prev) => ({
          ...prev,
          friends: prev.friends.map((f) => (f.id === d.user_id ? { ...f, online: d.online } : f)),
        }));
        setMembers((prev) => prev.map((m) => (m.id === d.user_id ? { ...m, online: d.online } : m)));
      }),
    [],
  );

  // Live guild / channel / member sync
  useEffect(
    () =>
      on("guild.updated", (g: Guild) => {
        setGuilds((prev) => prev.map((x) => (x.id === g.id ? g : x)));
      }),
    [],
  );
  useEffect(
    () =>
      on("guild.deleted", (d: { id: string }) => {
        setGuilds((prev) => {
          const rest = prev.filter((x) => x.id !== d.id);
          if (guildId === d.id) setGuildId(rest[0]?.id ?? null);
          return rest;
        });
        toast("A server was deleted");
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.channel_created", (ch: Channel) => {
        if (ch.guild_id === guildId) {
          setChannels((prev) => (prev.some((x) => x.id === ch.id) ? prev : [...prev, ch]));
        }
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.channel_updated", (ch: Channel) => {
        if (ch.guild_id === guildId) {
          setChannels((prev) => prev.map((x) => (x.id === ch.id ? ch : x)));
        }
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.channel_deleted", (d: { guild_id: string; id: string }) => {
        if (d.guild_id === guildId) {
          setChannels((prev) => prev.filter((x) => x.id !== d.id));
          if (v.channel?.id === d.id) void voice.leave();
        }
      }),
    [guildId, v.channel?.id],
  );
  useEffect(
    () =>
      on("guild.member_joined", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadChannels],
  );
  useEffect(
    () =>
      on("guild.member_role", (d: { guild_id: string; user_id: string; role: Member["role"] }) => {
        if (d.guild_id === guildId) {
          setMembers((prev) => prev.map((m) => (m.id === d.user_id ? { ...m, role: d.role } : m)));
        }
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.member_left", (d: { guild_id: string; user_id: string; kicked?: boolean; banned?: boolean }) => {
        if (d.user_id === user.id) {
          setGuilds((prev) => {
            const rest = prev.filter((g) => g.id !== d.guild_id);
            if (guildId === d.guild_id) setGuildId(rest[0]?.id ?? null);
            return rest;
          });
          if (d.banned) toast("You were banned from a server", "error");
          else if (d.kicked) toast("You were kicked from a server", "error");
          return;
        }
        if (d.guild_id === guildId) {
          setMembers((prev) => prev.filter((m) => m.id !== d.user_id));
        }
      }),
    [guildId, user.id],
  );

  // Voice presence & unread counters
  useEffect(
    () =>
      on("voice.state", (d: VoiceMember & { joined: boolean }) => {
        if (d.guild_id !== guildId) return;
        setPresence((prev) => {
          const rest = prev.filter((p) => p.user_id !== d.user_id);
          return d.joined ? [...rest, d] : rest;
        });
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("message", (m: Message) => {
        if (m.author_id === user.id) return;
        if (view === "chat" && textChannel?.id === m.channel_id) return;
        setUnreadChannels((prev) => ({ ...prev, [m.channel_id]: (prev[m.channel_id] ?? 0) + 1 }));
      }),
    [textChannel?.id, user.id, view],
  );
  useEffect(
    () =>
      on("dm.message", (m: DmMessage) => {
        if (m.sender_id === user.id) return;
        if (view === "dm" && dmPeer?.id === m.sender_id) return;
        setUnreadDms((prev) => ({ ...prev, [m.sender_id]: (prev[m.sender_id] ?? 0) + 1 }));
        toast(`New message from ${m.sender}`);
      }),
    [dmPeer?.id, user.id, view],
  );

  useEffect(() => {
    if (v.error) {
      toast(v.error, "error");
      voice.clearError();
    }
  }, [v.error]);
  useEffect(() => {
    if (v.status === "idle" && view === "voice") setView("chat");
  }, [v.status, view]);

  const byChannel = useMemo(() => {
    const m = new Map<string, VoiceMember[]>();
    for (const p of presence) m.set(p.channel_id, [...(m.get(p.channel_id) ?? []), p]);
    return m;
  }, [presence]);

  function openText(c: Channel) {
    setTextId(c.id);
    setView("chat");
    setDrawer(null);
    setUnreadChannels((prev) => {
      if (!prev[c.id]) return prev;
      const next = { ...prev };
      delete next[c.id];
      return next;
    });
  }

  function openVoice(c: Channel) {
    setView("voice");
    setDrawer(null);
    void voice.join(c);
  }

  function openDm(peer: User) {
    setDmPeer(peer);
    setView("dm");
    setDrawer(null);
    setUnreadDms((prev) => {
      if (!prev[peer.id]) return prev;
      const next = { ...prev };
      delete next[peer.id];
      return next;
    });
  }

  const totalUnreadDms = Object.values(unreadDms).reduce((a, b) => a + b, 0);

  const serverMenuItems = useMemo(() => {
    if (!guild) return [];
    const items: Parameters<typeof Menu>[0]["items"] = [
      {
        label: `Copy invite code (${guild.invite_code})`,
        onSelect: () => {
          void navigator.clipboard?.writeText(guild.invite_code);
          toast("Invite code copied");
        },
      },
    ];
    if (canManage) {
      items.push(
        {
          label: "Regenerate invite code",
          onSelect: () => {
            api<Guild>(`/guilds/${guild.id}/invite`, "POST")
              .then((g) => {
                setGuilds((prev) => prev.map((x) => (x.id === g.id ? g : x)));
                toast(`New invite code: ${g.invite_code}`);
              })
              .catch((e) => toast((e as Error).message, "error"));
          },
        },
        {
          label: "Rename server",
          onSelect: () =>
            setRename({
              title: "Rename server",
              initial: guild.name,
              save: async (name) => {
                await api(`/guilds/${guild.id}`, "PATCH", { name });
                toast("Server renamed");
              },
            }),
        },
        { label: "Create channel", onSelect: () => setDialog("channel") },
      );
    }
    items.push("separator");
    if (guild.owner_id === user.id) {
      items.push({
        label: "Delete server",
        destructive: true,
        onSelect: () =>
          setConfirm({
            title: `Delete "${guild.name}"?`,
            description: "All channels and messages in this server will be permanently deleted.",
            confirmLabel: "Delete server",
            destructive: true,
            run: async () => {
              await api(`/guilds/${guild.id}`, "DELETE");
              toast("Server deleted");
            },
          }),
      });
    } else {
      items.push({
        label: "Leave server",
        destructive: true,
        onSelect: () =>
          setConfirm({
            title: `Leave "${guild.name}"?`,
            description: "You'll need an invite code to rejoin later.",
            confirmLabel: "Leave server",
            destructive: true,
            run: async () => {
              await api(`/guilds/${guild.id}/leave`, "POST");
              toast(`Left ${guild.name}`);
            },
          }),
      });
    }
    return items;
  }, [canManage, guild, user.id]);

  function renderChannelRow(c: Channel, el: React.ReactElement) {
    if (!canManage || !guild) return <div key={c.id}>{el}</div>;
    return (
      <ContextMenu
        key={c.id}
        aria-label={`Options for ${c.name}`}
        items={[
          {
            label: "Rename channel",
            onSelect: () =>
              setRename({
                title: "Rename channel",
                initial: c.name,
                save: async (name) => {
                  await api(`/guilds/${guild.id}/channels/${c.id}`, "PATCH", { name });
                  toast("Channel renamed");
                },
              }),
          },
          "separator",
          {
            label: "Delete channel",
            destructive: true,
            onSelect: () =>
              setConfirm({
                title: `Delete #${c.name}?`,
                description: "Messages in this channel will be permanently removed.",
                confirmLabel: "Delete channel",
                destructive: true,
                run: async () => {
                  await api(`/guilds/${guild.id}/channels/${c.id}`, "DELETE");
                  toast("Channel deleted");
                },
              }),
          },
        ]}
      >
        {el}
      </ContextMenu>
    );
  }

  return (
    <div className="shell">
      <nav className="rail" aria-label="Servers">
        <Glass className="rail-inner" variant="regular">
          {guilds.map((g) => (
            <Button
              key={g.id}
              className={"guild" + (g.id === guildId && view !== "dm" ? " active" : "")}
              aria-label={g.name}
              title={g.name}
              variant={g.id === guildId && view !== "dm" ? "filled" : "glass"}
              onClick={() => {
                setGuildId(g.id);
                if (view === "dm") setView("chat");
              }}
            >
              {g.name.slice(0, 2)}
            </Button>
          ))}
          <Button
            className="guild"
            aria-label="Create or join a server"
            title="Create or join a server"
            icon={<Plus size={20} />}
            onClick={() => setDialog("guild")}
          />
        </Glass>
      </nav>

      <aside className={"sidebar" + (drawer === "channels" ? " drawer-open" : "")}>
        <Glass className="panel channels" variant="regular">
          <div className="guild-head">
            <b>{guild?.name ?? "Tiscord"}</b>
            {guild && <Menu aria-label="Server menu" icon={<ChevronDown size={16} />} align="end" items={serverMenuItems} />}
          </div>
          <ScrollArea className="channel-scroll">
            {!guild && <p className="hint pad">Create a server or join one with an invite code.</p>}
            {textChannels.length > 0 && <h4>Text channels</h4>}
            {textChannels.map((c) => {
              const unread = unreadChannels[c.id] ?? 0;
              return renderChannelRow(
                c,
                <button
                  className={"chan" + (view === "chat" && textChannel?.id === c.id ? " sel" : "") + (unread > 0 ? " unread" : "")}
                  onClick={() => openText(c)}
                >
                  <Hash size={17} /> <span className="chan-name">{c.name}</span>
                  {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
                </button>,
              );
            })}
            {voiceChannels.length > 0 && <h4>Voice channels</h4>}
            {voiceChannels.map((c) => {
              const inside = byChannel.get(c.id) ?? [];
              const here = v.channel?.id === c.id && v.status !== "idle";
              return renderChannelRow(
                c,
                <div>
                  <button
                    className={"chan" + (here && view === "voice" ? " sel" : "")}
                    onClick={() => (here ? (setView("voice"), setDrawer(null)) : openVoice(c))}
                  >
                    <Volume2 size={17} /> <span className="chan-name">{c.name}</span>
                  </button>
                  {inside.map((p) => (
                    <div
                      className={"vmember" + (v.peers.find((x) => x.identity === p.user_id)?.speaking ? " speaking" : "")}
                      key={p.user_id}
                    >
                      <Avatar name={p.username} size={22} speaking={v.peers.find((x) => x.identity === p.user_id)?.speaking} />{" "}
                      {p.username}
                    </div>
                  ))}
                </div>,
              );
            })}
          </ScrollArea>

          {v.status !== "idle" && v.channel && (
            <div className="dock">
              <button className="dock-info" onClick={() => setView("voice")}>
                <span className={"dot" + (v.status === "connected" ? " ok" : "")} />
                <span>
                  <b>{v.status === "connected" ? "Voice connected" : "Connecting…"}</b>
                  <small>{v.channel.name}</small>
                </span>
              </button>
              <Button
                size="sm"
                aria-label={v.cameraOn ? "Turn off camera" : "Turn on camera"}
                title={v.cameraOn ? "Turn off camera" : "Turn on camera"}
                variant={v.cameraOn ? "filled" : "glass"}
                icon={v.cameraOn ? <VideoOff size={16} /> : <Video size={16} />}
                onClick={() => void voice.toggleCamera()}
              />
              <Button
                size="sm"
                aria-label={v.sharing ? "Stop sharing screen" : "Share your screen"}
                title={v.sharing ? "Stop sharing" : "Share your screen"}
                variant={v.sharing ? "filled" : "glass"}
                icon={v.sharing ? <MonitorOff size={16} /> : <Monitor size={16} />}
                onClick={() => void voice.toggleShare()}
              />
              <Button
                size="sm"
                destructive
                aria-label="Disconnect from voice"
                title="Disconnect"
                icon={<PhoneOff size={16} />}
                onClick={() => void voice.leave()}
              />
            </div>
          )}

          <div className="userbar">
            <Avatar name={user.username} size={36} online={conn === "open"} />
            <div className="who">
              <b>{user.username}</b>
              <small>{conn === "open" ? "Online" : "Reconnecting…"}</small>
            </div>
            <Button
              size="sm"
              variant={v.muted ? "filled" : "glass"}
              destructive={v.muted}
              aria-label={v.muted ? "Unmute" : "Mute"}
              title={v.muted ? "Unmute" : "Mute"}
              icon={v.muted ? <MicOff size={17} /> : <Mic size={17} />}
              onClick={() => void voice.toggleMute()}
            />
            <Button
              size="sm"
              variant={v.deafened ? "filled" : "glass"}
              destructive={v.deafened}
              aria-label={v.deafened ? "Undeafen" : "Deafen"}
              title={v.deafened ? "Undeafen" : "Deafen"}
              icon={v.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}
              onClick={() => void voice.toggleDeafen()}
            />
            <Button size="sm" aria-label="Settings" title="Settings" icon={<Settings size={17} />} onClick={() => setDialog("settings")} />
          </div>
        </Glass>
      </aside>

      <main className="main">
        <Glass className="panel main-panel" variant="regular">
          <div className="drawer-bar">
            <Button
              className="show-channels"
              size="sm"
              icon={<MenuIcon size={16} />}
              aria-label="Toggle channels"
              onClick={() => setDrawer((d) => (d === "channels" ? null : "channels"))}
            />
            <span className="drawer-spacer" />
            <Button
              className="show-right"
              size="sm"
              icon={<Users size={16} />}
              aria-label="Toggle friends and members"
              onClick={() => setDrawer((d) => (d === "right" ? null : "right"))}
            >
              {totalUnreadDms > 0 ? String(totalUnreadDms) : undefined}
            </Button>
          </div>

          {view === "voice" && v.channel ? (
            <VoiceView />
          ) : view === "dm" && dmPeer ? (
            <>
              <header className="main-head">
                <MessageCircle size={19} />
                <Avatar name={dmPeer.username} size={26} online={friends.friends.find((f) => f.id === dmPeer.id)?.online} />
                <b>{dmPeer.username}</b>
                <span className="head-sub">Direct Message</span>
              </header>
              <DmView peer={dmPeer} selfId={user.id} selfName={user.username} />
            </>
          ) : textChannel ? (
            <>
              <header className="main-head">
                <Hash size={20} />
                <b>{textChannel.name}</b>
              </header>
              <ChatView channel={textChannel} selfId={user.id} selfName={user.username} canModerate={canManage} />
            </>
          ) : (
            <div className="empty">
              <Hash size={44} />
              <h3>No channel selected</h3>
              <p>Pick a channel on the left, message a friend on the right, or create a server with the + button.</p>
            </div>
          )}
        </Glass>
      </main>

      {drawer && <div className="drawer-scrim" onClick={() => setDrawer(null)} aria-hidden="true" />}

      <aside className={"right" + (drawer === "right" ? " drawer-open" : "")}>
        <SegmentedControl
          aria-label="Side panel"
          items={[
            { value: "friends", label: totalUnreadDms > 0 ? `Friends (${totalUnreadDms})` : "Friends" },
            { value: "members", label: "Members" },
          ]}
          value={side}
          onValueChange={setSide}
        />
        {side === "friends" ? (
          <FriendsPanel
            data={friends}
            reload={loadFriends}
            onOpenDm={openDm}
            activeDmId={view === "dm" ? dmPeer?.id ?? null : null}
            unreadDms={unreadDms}
          />
        ) : (
          <Glass className="panel friends" variant="regular">
            <h3>Members — {members.length}</h3>
            <ScrollArea className="friend-scroll">
              {members.map((m) => {
                const canKick =
                  guild &&
                  m.id !== user.id &&
                  ((myRole === "owner" && m.role !== "owner") || (myRole === "admin" && m.role === "member"));
                const canPromote = guild && myRole === "owner" && m.id !== user.id && m.role !== "owner";
                const rowEl = (
                  <div className={"friend" + (m.online ? "" : " off")}>
                    <Avatar name={m.username} size={34} online={m.online} />
                    <div className="who">
                      <b>{m.username}</b>
                      {m.role !== "member" && <small className="role-tag">{m.role === "owner" ? "Owner" : "Admin"}</small>}
                    </div>
                  </div>
                );
                if (!canKick && !canPromote) return <div key={m.id}>{rowEl}</div>;
                const items: Parameters<typeof ContextMenu>[0]["items"] = [];
                if (canPromote && guild) {
                  const nextRole = m.role === "admin" ? "member" : "admin";
                  items.push({
                    label: nextRole === "admin" ? "Make Admin" : "Remove Admin",
                    onSelect: () => {
                      api(`/guilds/${guild.id}/members/${m.id}/role`, "PUT", { role: nextRole })
                        .then(() => toast(`${m.username} is now ${nextRole}`))
                        .catch((e) => toast((e as Error).message, "error"));
                    },
                  });
                }
                if (canKick && guild) {
                  if (items.length) items.push("separator");
                  items.push(
                    {
                      label: "Kick member",
                      destructive: true,
                      onSelect: () =>
                        setConfirm({
                          title: `Kick ${m.username}?`,
                          description: "They can rejoin later if they have a valid invite code.",
                          confirmLabel: "Kick",
                          destructive: true,
                          run: async () => {
                            await api(`/guilds/${guild.id}/members/${m.id}`, "DELETE");
                            toast(`Kicked ${m.username}`);
                          },
                        }),
                    },
                    {
                      label: "Ban member",
                      destructive: true,
                      onSelect: () =>
                        setConfirm({
                          title: `Ban ${m.username}?`,
                          description: "They will be removed and prevented from rejoining this server.",
                          confirmLabel: "Ban",
                          destructive: true,
                          run: async () => {
                            await api(`/guilds/${guild.id}/members/${m.id}?ban=true`, "DELETE");
                            toast(`Banned ${m.username}`);
                          },
                        }),
                    },
                  );
                }
                return (
                  <ContextMenu key={m.id} aria-label={`Options for ${m.username}`} items={items}>
                    {rowEl}
                  </ContextMenu>
                );
              })}
            </ScrollArea>
          </Glass>
        )}
        <Button className="logout" size="sm" icon={<LogOut size={15} />} onClick={onLogout}>
          Log out
        </Button>
      </aside>

      <GuildDialog
        open={dialog === "guild"}
        onClose={() => setDialog(null)}
        onDone={(g) => {
          setDialog(null);
          void loadGuilds().then(() => {
            setGuildId(g.id);
            setView("chat");
          });
        }}
      />
      <ChannelDialog
        open={dialog === "channel"}
        guild={guild}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          if (guild) void loadChannels(guild.id);
        }}
      />
      <SettingsModal open={dialog === "settings"} onClose={() => setDialog(null)} user={user} onLogout={onLogout} onChangeServer={onChangeServer} />
      <RenameDialog state={rename} onClose={() => setRename(null)} />
      <Dialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        actions={
          confirm && (
            <>
              <Button onClick={() => setConfirm(null)}>Cancel</Button>
              <Button
                variant="filled"
                destructive={confirm.destructive}
                onClick={() => {
                  const fn = confirm.run;
                  setConfirm(null);
                  void fn().catch((e) => toast((e as Error).message, "error"));
                }}
              >
                {confirm.confirmLabel}
              </Button>
            </>
          )
        }
      />
      <RemoteLayer />
    </div>
  );
}

function RenameDialog({ state, onClose }: { state: RenameState; onClose: () => void }) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (state) setName(state.initial);
  }, [state]);
  async function submit() {
    if (!state || !name.trim()) return;
    try {
      await state.save(name.trim());
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  return (
    <Modal open={!!state} onOpenChange={(o) => !o && onClose()} title={state?.title ?? "Rename"} size="sm">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Input aria-label="New name" placeholder="Name" value={name} onValueChange={setName} autoFocus />
        <Button type="submit" variant="filled" disabled={!name.trim()}>Save</Button>
      </form>
    </Modal>
  );
}

function GuildDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (g: Guild) => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  async function run(p: Promise<Guild>) {
    try {
      onDone(await p);
      setName("");
      setCode("");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Add a server" size="sm">
      <div className="stack">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(api<Guild>("/guilds", "POST", { name })); }}>
          <label className="field-label" htmlFor="gname">Create your own</label>
          <Input id="gname" placeholder="Server name" value={name} onValueChange={setName} />
          <Button type="submit" variant="filled" disabled={!name.trim()}>Create server</Button>
        </form>
        <div className="or"><span>or</span></div>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void run(api<Guild>("/guilds/join", "POST", { code })); }}>
          <label className="field-label" htmlFor="gcode">Join with an invite code</label>
          <Input id="gcode" placeholder="Invite code" value={code} onValueChange={setCode} />
          <Button type="submit" disabled={!code.trim()}>Join server</Button>
        </form>
      </div>
    </Modal>
  );
}

function ChannelDialog({ open, guild, onClose, onDone }: { open: boolean; guild: Guild | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("text");
  async function create() {
    if (!guild || !name.trim()) return;
    try {
      await api(`/guilds/${guild.id}/channels`, "POST", { name, kind });
      setName("");
      onDone();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Create channel" size="sm">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <SegmentedControl aria-label="Channel type" items={[{ value: "text", label: "Text" }, { value: "voice", label: "Voice" }]} value={kind} onValueChange={setKind} />
        <Input aria-label="Channel name" placeholder="new-channel" value={name} onValueChange={setName} />
        <Button type="submit" variant="filled" disabled={!name.trim()}>Create channel</Button>
      </form>
    </Modal>
  );
}

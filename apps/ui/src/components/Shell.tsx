import {
  ArrowRightLeft,
  Ban,
  BellRing,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Crown,
  FolderPlus,
  Hash,
  HeadphoneOff,
  Headphones,
  Lock,
  LogOut,
  Menu as MenuIcon,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  MonitorUp,
  MoreHorizontal,
  Music,
  Pencil,
  Phone,
  PhoneOff,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Star,
  SunMoon,
  Trash2,
  User as UserIcon,
  UserMinus,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useActivity } from "../lib/activity";
import {
  api,
  type Channel,
  type ChannelCategory,
  type DmMessage,
  type FriendsResponse,
  type GameActivity,
  gameIconUrl,
  type Guild,
  guildBannerUrl,
  type GuildEmoji,
  guildIconUrl,
  type GuildRole,
  type GuildSticker,
  type InstancePolicyResponse,
  type Member,
  type Message,
  type PresenceStatus,
  type ServerTemplate,
  type SoundboardClip,
  type ThreadInfo,
  type User,
  type UserServerQuota,
  type VoiceMember,
} from "../lib/api";
import { callEngine } from "../lib/call";
import { connectionStatus, on, onStatus } from "../lib/events";
import { mentionsUser } from "../lib/markdown";
import { hasPerm, PERM, PERM_ALL } from "../lib/permissions";
import { remote } from "../lib/remote";
import { getSettings, updateSettings } from "../lib/settings";
import { notifyDesktop, playMessageSound, setDndMode } from "../lib/sound";
import { toast } from "../lib/toast";
import { useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { CallLayer } from "./CallLayer";
import { CategoryDialog, ChannelSettingsModal } from "./ChannelSettingsModal";
import { ThreadPanel } from "./ChatPanels";
import { ChatView, DmView } from "./ChatView";
import { type CtxItem, openContextMenu, setContextMenuFallback } from "./ContextMenu";
import { FriendsPanel } from "./FriendsPanel";
import { MiniProfile, type MiniProfileData } from "./MiniProfile";
import { RemoteLayer } from "./RemoteLayer";
import { MemberRolesModal } from "./RolesModal";
import { ServerSettingsModal, type ServerSettingsTab } from "./ServerSettingsModal";
import { SettingsModal } from "./SettingsModal";
import { TiscordLogo } from "./TiscordLogo";
import {
  ChannelPasswordModal,
  PokeLayer,
  PokeSendModal,
  SoundboardModal,
  StreamPickerModal,
  WhisperModal,
} from "./VoiceExtras";
import { type VoiceModPayload, VoiceView } from "./VoiceView";
import { Button, ConfirmDialog, DropdownMenu, Input, type MenuItem, Modal, Segmented, Select } from "./ui";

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

type DragPayload =
  | { kind: "guild"; id: string }
  | { kind: "category"; id: string }
  | { kind: "channel"; id: string; chKind: "text" | "voice"; categoryId: string | null }
  | { kind: "vmember"; userId: string; fromChannelId: string };

type DropHint = {
  targetType: "guild" | "category" | "channel" | "uncat";
  targetId: string;
  position: "before" | "after" | "inside";
} | null;

export function Shell({
  user,
  onUserUpdate,
  onLogout,
  onChangeServer,
}: {
  user: User;
  onUserUpdate: (patch: Partial<User>) => void;
  onLogout: () => void;
  onChangeServer: () => void;
}) {
  const [guilds, setGuilds] = useState<Guild[]>([]);
  const [guildOrder, setGuildOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`tiscord.guild_order.${user.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const dragRef = useRef<DragPayload | null>(null);
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [dropHint, setDropHint] = useState<DropHint>(null);
  const [section, setSection] = useState<"home" | "guild">(localStorage.getItem("tiscord.guild") ? "guild" : "home");
  const [guildId, setGuildId] = useState<string | null>(localStorage.getItem("tiscord.guild"));
  const [channels, setChannels] = useState<Channel[]>([]);
  const [categories, setCategories] = useState<ChannelCategory[]>([]);
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<GuildRole[]>([]);
  const [emojis, setEmojis] = useState<GuildEmoji[]>([]);
  const [stickers, setStickers] = useState<GuildSticker[]>([]);
  const [sounds, setSounds] = useState<SoundboardClip[]>([]);
  const [textId, setTextId] = useState<string | null>(null);
  const [dmPeer, setDmPeer] = useState<User | null>(null);
  const [homeTab, setHomeTab] = useState<"friends" | "dm">("friends");
  const [guildView, setGuildView] = useState<"chat" | "voice">("chat");
  const [showMembers, setShowMembers] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [activeThread, setActiveThread] = useState<ThreadInfo | null>(null);
  const [mobileNav, setMobileNav] = useState(false);

  const [presence, setPresence] = useState<VoiceMember[]>([]);
  const [friends, setFriends] = useState<FriendsResponse>(EMPTY_FRIENDS);
  const [instancePolicy, setInstancePolicy] = useState<InstancePolicyResponse | null>(null);
  const [unreadChannels, setUnreadChannels] = useState<Record<string, number>>({});
  const [unreadDms, setUnreadDms] = useState<Record<string, number>>({});

  const [dialog, setDialog] = useState<null | "guild" | "channel" | "category" | "settings">(null);
  const [serverSettingsTab, setServerSettingsTab] = useState<ServerSettingsTab | null>(null);
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null);
  const [assignRolesFor, setAssignRolesFor] = useState<Member | null>(null);
  const [banTarget, setBanTarget] = useState<Member | null>(null);
  const [channelDefaultKind, setChannelDefaultKind] = useState<"text" | "voice">("text");
  const [channelDefaultCat, setChannelDefaultCat] = useState<string>("");
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [rename, setRename] = useState<RenameState>(null);
  const [miniProfile, setMiniProfile] = useState<MiniProfileData | null>(null);
  const [pokeTarget, setPokeTarget] = useState<{ id: string; username: string; guildId?: string | null } | null>(null);
  const [pwChannel, setPwChannel] = useState<Channel | null>(null);
  const [soundboardOpen, setSoundboardOpen] = useState(false);
  const [whisperOpen, setWhisperOpen] = useState(false);
  const [streamPickerOpen, setStreamPickerOpen] = useState(false);

  const v = useVoice();
  const act = useActivity();
  const conn = useSyncExternalStore(onStatus, connectionStatus);

  const guild = guilds.find((g) => g.id === guildId) ?? null;
  const textChannels = channels.filter((c) => c.kind === "text");
  const voiceChannels = channels.filter((c) => c.kind === "voice");
  const textChannel = textChannels.find((c) => c.id === textId) ?? textChannels[0] ?? null;
  const myMember = members.find((m) => m.id === user.id);
  const myRole = myMember?.role ?? (guild?.owner_id === user.id ? "owner" : "member");
  const myPerms = myMember?.permissions ?? (guild?.owner_id === user.id ? PERM_ALL : 0);
  const canManageServer = hasPerm(myPerms, PERM.MANAGE_SERVER);
  const canManageRoles = hasPerm(myPerms, PERM.MANAGE_ROLES);
  const canManageChannels = hasPerm(myPerms, PERM.MANAGE_CHANNELS);
  const canManageMessages = hasPerm(myPerms, PERM.MANAGE_MESSAGES);
  const canKickPerm = hasPerm(myPerms, PERM.KICK_MEMBERS);
  const canBanPerm = hasPerm(myPerms, PERM.BAN_MEMBERS);
  const canVoiceMute = hasPerm(myPerms, PERM.VOICE_MUTE_MEMBERS);
  const canVoiceDeafen = hasPerm(myPerms, PERM.VOICE_DEAFEN_MEMBERS);
  const canVoiceMove = hasPerm(myPerms, PERM.VOICE_MOVE_MEMBERS);
  const canUseSoundboard = hasPerm(myPerms, PERM.USE_SOUNDBOARD);
  const canPokeGuild = hasPerm(myPerms, PERM.POKE_MEMBERS);
  const canCreateInvites = hasPerm(myPerms, PERM.CREATE_INVITES);
  const canManageExpressions = hasPerm(myPerms, PERM.MANAGE_EXPRESSIONS);
  const canViewAudit = hasPerm(myPerms, PERM.VIEW_AUDIT_LOG);
  const canOpenSecurity = Boolean(
    canManageServer ||
      guild?.owner_id === user.id ||
      (guild?.is_primary && instancePolicy?.quota.is_instance_admin),
  );
  const canOpenServerSettings =
    canManageServer ||
    canManageRoles ||
    canBanPerm ||
    canKickPerm ||
    canCreateInvites ||
    canManageExpressions ||
    canViewAudit ||
    canOpenSecurity;

  const memberRank = (m: Member) =>
    m.role === "owner" ? Number.MAX_SAFE_INTEGER : m.role === "admin" ? 1_000_000 : Math.max(0, ...(m.roles ?? []).map((r) => r.position));
  const myRank = myMember ? memberRank(myMember) : guild?.owner_id === user.id ? Number.MAX_SAFE_INTEGER : 0;
  const canActOn = (m: Member) => !!guild && (m.id === user.id || myRank === Number.MAX_SAFE_INTEGER || memberRank(m) < myRank);

  const loadGuilds = useCallback(async () => {
    const gs = await api<Guild[]>("/guilds");
    setGuilds(gs);
    if (gs.length === 0) {
      setGuildId(null);
      setSection("home");
    } else {
      setGuildId((cur) => (gs.some((g) => g.id === cur) ? cur : gs[0].id));
    }
  }, []);

  const loadFriends = useCallback(() => {
    api<FriendsResponse>("/friends").then(setFriends).catch(() => {});
  }, []);

  const loadInstancePolicy = useCallback(() => {
    api<InstancePolicyResponse>("/instance/policy").then(setInstancePolicy).catch(() => {});
  }, []);

  const loadChannels = useCallback(async (id: string) => {
    const [ch, mem, vs, rl, cats, ems, stks, snds] = await Promise.all([
      api<Channel[]>(`/guilds/${id}/channels`),
      api<Member[]>(`/guilds/${id}/members`),
      api<VoiceMember[]>(`/guilds/${id}/voice`),
      api<GuildRole[]>(`/guilds/${id}/roles`).catch(() => [] as GuildRole[]),
      api<ChannelCategory[]>(`/guilds/${id}/categories`).catch(() => [] as ChannelCategory[]),
      api<GuildEmoji[]>(`/guilds/${id}/emojis`).catch(() => [] as GuildEmoji[]),
      api<GuildSticker[]>(`/guilds/${id}/stickers`).catch(() => [] as GuildSticker[]),
      api<SoundboardClip[]>(`/guilds/${id}/soundboard`).catch(() => [] as SoundboardClip[]),
    ]);
    setChannels(ch);
    setMembers(mem);
    setPresence(vs);
    setRoles(rl);
    setCategories(cats);
    setEmojis(ems);
    setStickers(stks);
    setSounds(snds);
  }, []);

  useEffect(() => {
    loadGuilds().catch((e) => toast(e.message, "error"));
    loadFriends();
    loadInstancePolicy();
  }, [loadGuilds, loadFriends, loadInstancePolicy]);

  useEffect(() => {
    setDndMode(user.presence_status === "dnd");
  }, [user.presence_status]);

  useEffect(() => {
    if (guild) {
      voice.configureAfk(guild.id, guild.afk_channel_id ?? null, guild.afk_timeout_secs ?? 300);
    }
  }, [guild?.id, guild?.afk_channel_id, guild?.afk_timeout_secs]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (guildId && guilds.some((g) => g.id === guildId)) {
      localStorage.setItem("tiscord.guild", guildId);
      setTextId(null);
      setPinsOpen(false);
      setActiveThread(null);
      loadChannels(guildId).catch((e) => toast(e.message, "error"));
    } else if (!guildId) {
      localStorage.removeItem("tiscord.guild");
      setChannels([]);
      setCategories([]);
      setMembers([]);
      setPresence([]);
      setRoles([]);
      setEmojis([]);
      setStickers([]);
      setSounds([]);
      setPinsOpen(false);
      setActiveThread(null);
    }
  }, [guildId, guilds.length, loadChannels]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () =>
      on("open", () => {
        loadFriends();
        loadInstancePolicy();
        void loadGuilds().catch(() => {});
        if (guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadFriends, loadInstancePolicy, loadGuilds, loadChannels],
  );

  useEffect(
    () =>
      on("friend.request", () => {
        loadFriends();
        if (!v.deafened) playMessageSound();
        notifyDesktop("Tiscord — Friend Request", "You received a new friend request");
      }),
    [loadFriends, v.deafened],
  );
  useEffect(() => on("friend.accepted", loadFriends), [loadFriends]);
  useEffect(() => on("friend.updated", loadFriends), [loadFriends]);

  useEffect(
    () =>
      on("user.updated", (d: { id: string; status_text?: string | null; avatar_updated_at?: number | null; bio?: string | null; banner_updated_at?: number | null }) => {
        if (d.id === user.id) {
          onUserUpdate({
            status_text: d.status_text ?? null,
            avatar_updated_at: d.avatar_updated_at ?? null,
            bio: d.bio ?? null,
            banner_updated_at: d.banner_updated_at ?? null,
          });
        }
        setMembers((prev) =>
          prev.map((m) =>
            m.id === d.id
              ? {
                  ...m,
                  status_text: d.status_text ?? null,
                  avatar_updated_at: d.avatar_updated_at ?? null,
                  bio: d.bio ?? null,
                  banner_updated_at: d.banner_updated_at ?? null,
                }
              : m,
          ),
        );
        setFriends((prev) => ({
          ...prev,
          friends: prev.friends.map((f) =>
            f.id === d.id
              ? {
                  ...f,
                  status_text: d.status_text ?? null,
                  avatar_updated_at: d.avatar_updated_at ?? null,
                  bio: d.bio ?? null,
                  banner_updated_at: d.banner_updated_at ?? null,
                }
              : f,
          ),
        }));
      }),
    [onUserUpdate, user.id],
  );

  useEffect(
    () =>
      on("activity.update", (d: { user_id: string; activity: GameActivity | null }) => {
        setMembers((prev) => prev.map((m) => (m.id === d.user_id ? { ...m, activity: d.activity } : m)));
        setFriends((prev) => ({
          ...prev,
          friends: prev.friends.map((f) => (f.id === d.user_id ? { ...f, activity: d.activity } : f)),
        }));
      }),
    [],
  );

  // Register app-wide fallback custom context menu for background / general right-clicks.
  useEffect(() => {
    setContextMenuFallback(() => {
      const theme = getSettings().theme;
      const items: CtxItem[] = [
        {
          label: "Search Messages",
          icon: <Search size={14} strokeWidth={1.8} />,
          shortcut: "Ctrl+F",
          onSelect: () => setSearchOpen(true),
        },
        {
          label: showMembers ? "Hide Members List" : "Show Members List",
          icon: <Users size={14} strokeWidth={1.8} />,
          onSelect: () => setShowMembers((m) => !m),
        },
        "separator",
        {
          label: theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
          icon: <SunMoon size={14} strokeWidth={1.8} />,
          onSelect: () => updateSettings({ theme: theme === "dark" ? "light" : "dark" }),
        },
        {
          label: "Settings",
          icon: <Settings size={14} strokeWidth={1.8} />,
          onSelect: () => setDialog("settings"),
        },
        {
          label: "Reload",
          icon: <RefreshCw size={14} strokeWidth={1.8} />,
          onSelect: () => window.location.reload(),
        },
      ];
      return items;
    });
    return () => setContextMenuFallback(null);
  }, [showMembers]);

  useEffect(
    () =>
      on("presence.update", (d: { user_id: string; online: boolean; presence_status?: PresenceStatus }) => {
        if (d.user_id === user.id && d.presence_status) {
          onUserUpdate({ presence_status: d.presence_status });
        }
        setFriends((prev) => ({
          ...prev,
          friends: prev.friends.map((f) =>
            f.id === d.user_id ? { ...f, online: d.online, presence_status: d.presence_status ?? (d.online ? "online" : "offline") } : f,
          ),
        }));
        setMembers((prev) =>
          prev.map((m) =>
            m.id === d.user_id ? { ...m, online: d.online, presence_status: d.presence_status ?? (d.online ? "online" : "offline") } : m,
          ),
        );
      }),
    [onUserUpdate, user.id],
  );

  useEffect(
    () =>
      on("guild.updated", (g: Guild) => {
        setGuilds((prev) => prev.map((x) => (x.id === g.id ? { ...x, ...g } : x)));
        loadInstancePolicy();
      }),
    [loadInstancePolicy],
  );
  useEffect(
    () =>
      on("guild.deleted", (d: { id: string }) => {
        setGuilds((prev) => {
          const rest = prev.filter((x) => x.id !== d.id);
          if (guildId === d.id) {
            setGuildId(rest[0]?.id ?? null);
            if (rest.length === 0) setSection("home");
          }
          return rest;
        });
        loadInstancePolicy();
        toast("A server was deleted");
      }),
    [guildId, loadInstancePolicy],
  );
  useEffect(
    () =>
      on("guild.channel_created", (ch: Channel) => {
        if (ch.guild_id === guildId) setChannels((prev) => (prev.some((x) => x.id === ch.id) ? prev : [...prev, ch]));
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.channel_updated", (ch: Channel) => {
        if (ch.guild_id === guildId) setChannels((prev) => prev.map((x) => (x.id === ch.id ? ch : x)));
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
      on("guild.channels_updated", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadChannels],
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
          loadChannels(guildId).catch(() => {});
        }
      }),
    [guildId, loadChannels],
  );
  useEffect(
    () =>
      on("guild.roles_updated", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
        loadInstancePolicy();
      }),
    [guildId, loadChannels, loadInstancePolicy],
  );
  useEffect(
    () =>
      on("guild.categories_updated", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadChannels],
  );
  useEffect(
    () =>
      on("guild.emojis_updated", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadChannels],
  );
  useEffect(
    () =>
      on("guild.stickers_updated", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadChannels],
  );
  useEffect(
    () =>
      on("guild.sounds_updated", (d: { guild_id: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
      }),
    [guildId, loadChannels],
  );
  useEffect(
    () =>
      on("guild.member_timeout", (d: { guild_id: string; user_id: string; timed_out_until: number | null }) => {
        if (d.guild_id !== guildId) return;
        setMembers((prev) =>
          prev.map((m) => (m.id === d.user_id ? { ...m, timed_out_until: d.timed_out_until } : m)),
        );
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.voice_mod", (d: { guild_id: string; user_id: string; server_muted: boolean; server_deafened: boolean }) => {
        if (d.guild_id !== guildId) return;
        setMembers((prev) =>
          prev.map((m) =>
            m.id === d.user_id ? { ...m, server_muted: d.server_muted, server_deafened: d.server_deafened } : m,
          ),
        );
      }),
    [guildId],
  );
  useEffect(
    () =>
      on("guild.member_left", (d: { guild_id: string; user_id: string; kicked?: boolean; banned?: boolean }) => {
        if (d.user_id === user.id) {
          setGuilds((prev) => {
            const rest = prev.filter((g) => g.id !== d.guild_id);
            if (guildId === d.guild_id) {
              setGuildId(rest[0]?.id ?? null);
              if (rest.length === 0) setSection("home");
            }
            return rest;
          });
          loadInstancePolicy();
          if (d.banned) toast("You were banned from a server", "error");
          else if (d.kicked) toast("You were kicked from a server", "error");
          return;
        }
        if (d.guild_id === guildId) setMembers((prev) => prev.filter((m) => m.id !== d.user_id));
      }),
    [guildId, loadInstancePolicy, user.id],
  );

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
        const mentioned = mentionsUser(m.content, user.username);
        const viewing = section === "guild" && guildView === "chat" && textChannel?.id === m.channel_id;
        if (!viewing) {
          setUnreadChannels((prev) => ({ ...prev, [m.channel_id]: (prev[m.channel_id] ?? 0) + 1 }));
        }
        if (mentioned) {
          if (!v.deafened) playMessageSound();
          notifyDesktop(`${m.author} mentioned you`, m.content || "Sent an attachment");
        } else if (!viewing && (document.hidden || !document.hasFocus())) {
          if (!v.deafened) playMessageSound();
        }
      }),
    [guildView, section, textChannel?.id, user.id, user.username, v.deafened],
  );

  useEffect(
    () =>
      on("dm.message", (m: DmMessage) => {
        if (m.sender_id === user.id) return;
        const viewing = section === "home" && homeTab === "dm" && dmPeer?.id === m.sender_id;
        if (!v.deafened && (!viewing || document.hidden || !document.hasFocus())) {
          playMessageSound();
        }
        notifyDesktop(`Message from ${m.sender}`, m.content || "Sent an attachment", () => {
          openDm({ id: m.sender_id, username: m.sender });
        });
        if (viewing) return;
        setUnreadDms((prev) => ({ ...prev, [m.sender_id]: (prev[m.sender_id] ?? 0) + 1 }));
        toast(`New message from ${m.sender}`);
      }),
    [dmPeer?.id, homeTab, section, user.id, v.deafened],
  );

  useEffect(() => {
    if (v.error) {
      toast(v.error, "error");
      voice.clearError();
    }
  }, [v.error]);

  useEffect(() => {
    if (v.notice) {
      toast(v.notice);
      voice.clearNotice();
    }
  }, [v.notice]);

  useEffect(() => {
    voice.setPriorityUsers(presence.filter((p) => p.priority).map((p) => p.user_id));
  }, [presence]);

  useEffect(() => {
    if (v.status === "idle" && guildView === "voice") setGuildView("chat");
  }, [v.status, guildView]);

  const moderateVoice = useCallback(
    (targetId: string, body: VoiceModPayload) => {
      if (!guildId) return;
      api<{ server_muted?: boolean; server_deafened?: boolean }>(`/guilds/${guildId}/voice/${targetId}`, "POST", body)
        .then((res) => {
          if (body.disconnect) toast("Disconnected user from voice");
          else if (body.move_channel_id) toast("Moved user to voice channel");
          else if (typeof body.server_deafened === "boolean") {
            toast(res.server_deafened ? "User server deafened" : "User server undeafened");
          } else if (typeof body.server_muted === "boolean") {
            toast(res.server_muted ? "User server muted" : "User server unmuted");
          }
        })
        .catch((e) => toast((e as Error).message, "error"));
    },
    [guildId],
  );

  const changePresence = useCallback(
    (st: PresenceStatus) => {
      api<{ presence_status: PresenceStatus }>("/me", "PATCH", { presence_status: st })
        .then((res) => {
          onUserUpdate({ presence_status: res.presence_status });
          toast(`Status set to ${st === "dnd" ? "Do Not Disturb" : st}`);
        })
        .catch((e) => toast((e as Error).message, "error"));
    },
    [onUserUpdate],
  );

  const updateCustomStatus = useCallback(
    (statusText: string) => {
      api<User>("/me", "PATCH", { status_text: statusText })
        .then((res) => {
          onUserUpdate({ status_text: res.status_text ?? null });
          toast(res.status_text ? "Status updated" : "Status cleared");
        })
        .catch((e) => toast((e as Error).message, "error"));
    },
    [onUserUpdate],
  );

  const timeoutMember = useCallback(
    (targetId: string, username: string, durationSecs: number) => {
      if (!guildId) return;
      api(`/guilds/${guildId}/members/${targetId}/timeout`, "PUT", { duration_secs: durationSecs })
        .then(() => {
          toast(durationSecs > 0 ? `Timed out ${username}` : `Removed timeout for ${username}`);
        })
        .catch((e) => toast((e as Error).message, "error"));
    },
    [guildId],
  );

  const byChannel = useMemo(() => {
    const m = new Map<string, VoiceMember[]>();
    for (const p of presence) m.set(p.channel_id, [...(m.get(p.channel_id) ?? []), p]);
    return m;
  }, [presence]);

  function selectGuild(id: string) {
    setGuildId(id);
    setSection("guild");
    setGuildView("chat");
    setSearchOpen(false);
    setPinsOpen(false);
    setActiveThread(null);
    setMobileNav(false);
  }

  function openText(c: Channel) {
    setTextId(c.id);
    setSection("guild");
    setGuildView("chat");
    setSearchOpen(false);
    setPinsOpen(false);
    setActiveThread(null);
    setMobileNav(false);
    setUnreadChannels((prev) => {
      if (!prev[c.id]) return prev;
      const next = { ...prev };
      delete next[c.id];
      return next;
    });
  }

  function openVoice(c: Channel, password?: string) {
    if (c.has_password && !password && !hasPerm(myPerms, PERM.ADMINISTRATOR)) {
      setPwChannel(c);
      return;
    }
    setSection("guild");
    setGuildView("voice");
    setSearchOpen(false);
    setMobileNav(false);
    void voice.join(c, password);
  }

  function openDm(peer: User) {
    setDmPeer(peer);
    setSection("home");
    setHomeTab("dm");
    setSearchOpen(false);
    setMobileNav(false);
    setUnreadDms((prev) => {
      if (!prev[peer.id]) return prev;
      const next = { ...prev };
      delete next[peer.id];
      return next;
    });
  }

  function openCreateChannel(kind: "text" | "voice", categoryId = "") {
    setChannelDefaultKind(kind);
    setChannelDefaultCat(categoryId);
    setDialog("channel");
  }

  const totalUnreadDms = Object.values(unreadDms).reduce((a, b) => a + b, 0);
  const homeBadge = totalUnreadDms + friends.incoming.length;

  const sortedFriends = useMemo(
    () => [...friends.friends].sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username)),
    [friends.friends],
  );

  const onlineMembers = members.filter((m) => m.online);
  const offlineMembers = members.filter((m) => !m.online);

  const { hoistedGroups, plainOnlineMembers } = useMemo(() => {
    const groups = new Map<string, { id: string; name: string; color: string; icon: string; position: number; members: Member[] }>();
    const plain: Member[] = [];
    for (const m of onlineMembers) {
      const hoistRole = (m.roles ?? []).find((r) => r.hoist);
      if (hoistRole) {
        let g = groups.get(hoistRole.id);
        if (!g) {
          g = {
            id: hoistRole.id,
            name: hoistRole.name,
            color: hoistRole.color,
            icon: hoistRole.icon ?? "",
            position: hoistRole.position,
            members: [],
          };
          groups.set(hoistRole.id, g);
        }
        g.members.push(m);
      } else {
        plain.push(m);
      }
    }
    const sortedGroups = [...groups.values()].sort((a, b) => b.position - a.position || a.name.localeCompare(b.name));
    return { hoistedGroups: sortedGroups, plainOnlineMembers: plain };
  }, [onlineMembers]);

  const serverMenuItems = useMemo<MenuItem[]>(() => {
    if (!guild) return [];
    const items: MenuItem[] = [];
    if (guild.invite_code) {
      items.push({
        label: `Copy invite (${guild.invite_code})`,
        icon: <Copy size={14} strokeWidth={1.8} />,
        onSelect: () => {
          void navigator.clipboard?.writeText(guild.invite_code);
          toast("Invite code copied");
        },
      });
    }
    if (canOpenServerSettings) {
      items.push({
        label: "Server Settings",
        icon: <Settings size={14} strokeWidth={1.8} />,
        onSelect: () =>
          setServerSettingsTab(
            canManageServer
              ? "overview"
              : canManageRoles
                ? "roles"
                : canOpenSecurity
                  ? "security"
                  : canCreateInvites
                    ? "invites"
                    : canManageExpressions
                      ? "emojis"
                      : canBanPerm
                        ? "bans"
                        : "audit",
          ),
      });
    }
    if (canManageRoles) {
      items.push({
        label: "Roles & Permissions",
        icon: <Shield size={14} strokeWidth={1.8} />,
        onSelect: () => setServerSettingsTab("roles"),
      });
    }
    if (canOpenSecurity) {
      items.push({
        label: "Security & Limits",
        icon: <Lock size={14} strokeWidth={1.8} />,
        onSelect: () => setServerSettingsTab("security"),
      });
    }
    if (canManageChannels) {
      items.push(
        {
          label: "Create channel",
          icon: <Plus size={14} strokeWidth={1.8} />,
          onSelect: () => openCreateChannel("text"),
        },
        {
          label: "Create category",
          icon: <FolderPlus size={14} strokeWidth={1.8} />,
          onSelect: () => setDialog("category"),
        },
      );
    }
    if (canManageServer) {
      items.push({
        label: "Regenerate invite",
        icon: <RefreshCw size={14} strokeWidth={1.8} />,
        onSelect: () => {
          api<Guild>(`/guilds/${guild.id}/invite`, "POST")
            .then((g) => {
              setGuilds((prev) => prev.map((x) => (x.id === g.id ? g : x)));
              toast(`New invite code: ${g.invite_code}`);
            })
            .catch((e) => toast((e as Error).message, "error"));
        },
      });
    }
    if (items.length > 0) items.push("separator");
    if (guild.owner_id === user.id) {
      items.push({
        label: "Delete server",
        icon: <Trash2 size={14} strokeWidth={1.8} />,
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
        icon: <LogOut size={14} strokeWidth={1.8} />,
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
  }, [canBanPerm, canCreateInvites, canManageChannels, canManageExpressions, canManageRoles, canManageServer, canOpenSecurity, canOpenServerSettings, guild, user.id]);

  const activeDmFriend = dmPeer ? friends.friends.find((f) => f.id === dmPeer.id) : null;

  const avatarVersions = useMemo<Record<string, number | null>>(() => {
    const map: Record<string, number | null> = { [user.id]: user.avatar_updated_at ?? null };
    for (const m of members) map[m.id] = m.avatar_updated_at ?? null;
    for (const f of friends.friends) map[f.id] = f.avatar_updated_at ?? null;
    return map;
  }, [friends.friends, members, user.avatar_updated_at, user.id]);

  const openProfileFor = useCallback(
    (targetId: string, fallbackName: string, anchor: { x: number; y: number }) => {
      const isSelf = targetId === user.id;
      const mem = members.find((m) => m.id === targetId);
      const fr = friends.friends.find((f) => f.id === targetId);
      const canTarget = Boolean(mem && !isSelf && canActOn(mem));
      setMiniProfile({
        id: targetId,
        username: isSelf ? user.username : (mem?.username ?? fr?.username ?? fallbackName),
        online: isSelf ? conn === "open" : (mem?.online ?? fr?.online ?? false),
        presenceStatus: isSelf
          ? (conn === "open" ? (user.presence_status ?? "online") : "offline")
          : (mem?.presence_status ?? fr?.presence_status),
        role: mem?.role,
        roles: mem?.roles,
        serverMuted: mem?.server_muted,
        serverDeafened: mem?.server_deafened,
        timedOutUntil: mem?.timed_out_until,
        canVoiceMute: canTarget && canVoiceMute,
        canVoiceDeafen: canTarget && canVoiceDeafen,
        canPoke: Boolean(!isSelf && (fr || (mem && canPokeGuild))),
        statusText: isSelf ? user.status_text : (mem?.status_text ?? fr?.status_text),
        avatarUpdatedAt: isSelf ? user.avatar_updated_at : (mem?.avatar_updated_at ?? fr?.avatar_updated_at),
        bio: isSelf ? user.bio : (mem?.bio ?? fr?.bio),
        bannerUpdatedAt: isSelf ? user.banner_updated_at : (mem?.banner_updated_at ?? fr?.banner_updated_at),
        activity: isSelf ? act.current : (mem?.activity ?? fr?.activity),
        isSelf,
        isFriend: Boolean(fr),
        isClose: Boolean(fr?.close),
        isMutualClose: Boolean(fr && fr.close && fr.close_back),
        anchor,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [act.current, canPokeGuild, canVoiceDeafen, canVoiceMute, conn, friends.friends, members, myRank, user.avatar_updated_at, user.banner_updated_at, user.bio, user.id, user.presence_status, user.status_text, user.username],
  );

  const resolvedMiniProfile = useMemo<MiniProfileData | null>(() => {
    if (!miniProfile) return null;
    const isSelf = miniProfile.id === user.id;
    const mem = members.find((m) => m.id === miniProfile.id);
    const fr = friends.friends.find((f) => f.id === miniProfile.id);
    const canTarget = Boolean(mem && !isSelf && canActOn(mem));
    return {
      ...miniProfile,
      online: isSelf ? conn === "open" : (mem?.online ?? fr?.online ?? miniProfile.online),
      presenceStatus: isSelf
        ? (conn === "open" ? (user.presence_status ?? "online") : "offline")
        : (mem?.presence_status ?? fr?.presence_status ?? miniProfile.presenceStatus),
      role: mem?.role ?? miniProfile.role,
      roles: mem?.roles ?? miniProfile.roles,
      serverMuted: mem?.server_muted ?? false,
      serverDeafened: mem?.server_deafened ?? false,
      timedOutUntil: mem?.timed_out_until ?? null,
      canVoiceMute: canTarget && canVoiceMute,
      canVoiceDeafen: canTarget && canVoiceDeafen,
      canPoke: Boolean(!isSelf && (fr || (mem && canPokeGuild))),
      statusText: isSelf ? user.status_text : (mem?.status_text ?? fr?.status_text),
      avatarUpdatedAt: isSelf ? user.avatar_updated_at : (mem?.avatar_updated_at ?? fr?.avatar_updated_at),
      bio: isSelf ? user.bio : (mem?.bio ?? fr?.bio),
      bannerUpdatedAt: isSelf ? user.banner_updated_at : (mem?.banner_updated_at ?? fr?.banner_updated_at),
      activity: isSelf ? act.current : (mem?.activity ?? fr?.activity),
      isFriend: Boolean(fr),
      isClose: Boolean(fr?.close),
      isMutualClose: Boolean(fr && fr.close && fr.close_back),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [act.current, canPokeGuild, canVoiceDeafen, canVoiceMute, conn, friends.friends, members, miniProfile, myRank, user.avatar_updated_at, user.banner_updated_at, user.bio, user.id, user.presence_status, user.status_text]);

  const renderMember = (m: Member) => {
    const canTarget = canActOn(m);
    const canPromote = guild && myRole === "owner" && m.id !== user.id && m.role !== "owner";
    const inVoice = presence.find((p) => p.user_id === m.id);
    const isTimedOut = Boolean(m.timed_out_until && m.timed_out_until > Date.now() / 1000);
    const items: MenuItem[] = [];
    if (guild && canManageRoles && canTarget) {
      items.push({
        label: "Assign Roles",
        icon: <Shield size={14} strokeWidth={1.8} />,
        onSelect: () => setAssignRolesFor(m),
      });
    }
    if (canPromote && guild) {
      const nextRole = m.role === "admin" ? "member" : "admin";
      items.push({
        label: nextRole === "admin" ? "Make Admin" : "Remove Admin",
        icon: <Shield size={14} strokeWidth={1.8} />,
        onSelect: () => {
          api(`/guilds/${guild.id}/members/${m.id}/role`, "PUT", { role: nextRole })
            .then(() => toast(`${m.username} is now ${nextRole}`))
            .catch((e) => toast((e as Error).message, "error"));
        },
      });
    }
    if (guild && m.id !== user.id && canTarget && (canVoiceMute || canVoiceDeafen || (canVoiceMove && inVoice))) {
      if (items.length) items.push("separator");
      if (canVoiceMute) {
        items.push({
          label: m.server_muted ? "Remove Server Mute" : "Server Mute",
          icon: <MicOff size={14} strokeWidth={1.8} />,
          onSelect: () => moderateVoice(m.id, { server_muted: !m.server_muted }),
        });
      }
      if (canVoiceDeafen) {
        items.push({
          label: m.server_deafened ? "Remove Server Deafen" : "Server Deafen",
          icon: <HeadphoneOff size={14} strokeWidth={1.8} />,
          onSelect: () => moderateVoice(m.id, { server_deafened: !m.server_deafened }),
        });
      }
      if (canVoiceMove && inVoice) {
        items.push({
          label: "Disconnect from Voice",
          icon: <PhoneOff size={14} strokeWidth={1.8} />,
          destructive: true,
          onSelect: () => moderateVoice(m.id, { disconnect: true }),
        });
      }
    }
    if (guild && m.id !== user.id && canTarget && (canKickPerm || canBanPerm)) {
      if (items.length) items.push("separator");
      if (canKickPerm) {
        if (isTimedOut) {
          items.push({
            label: "Remove Timeout",
            icon: <Clock size={14} strokeWidth={1.8} />,
            onSelect: () => timeoutMember(m.id, m.username, 0),
          });
        } else {
          items.push(
            {
              label: "Timeout (5 minutes)",
              icon: <Clock size={14} strokeWidth={1.8} />,
              onSelect: () => timeoutMember(m.id, m.username, 300),
            },
            {
              label: "Timeout (1 hour)",
              icon: <Clock size={14} strokeWidth={1.8} />,
              onSelect: () => timeoutMember(m.id, m.username, 3600),
            },
          );
        }
        items.push({
          label: "Kick member",
          icon: <UserMinus size={14} strokeWidth={1.8} />,
          destructive: true,
          onSelect: () =>
            setConfirm({
              title: `Kick ${m.username}?`,
              description: "They can rejoin later with an invite code.",
              confirmLabel: "Kick",
              destructive: true,
              run: async () => {
                await api(`/guilds/${guild.id}/members/${m.id}`, "DELETE");
                toast(`Kicked ${m.username}`);
              },
            }),
        });
      }
      if (canBanPerm) {
        items.push({
          label: "Ban member…",
          icon: <Ban size={14} strokeWidth={1.8} />,
          destructive: true,
          onSelect: () => setBanTarget(m),
        });
      }
    }

    const fr = friends.friends.find((f) => f.id === m.id);
    const mutualClose = Boolean(fr && fr.close && fr.close_back);
    const topRole = m.roles?.[0];
    const localMuted = m.id !== user.id && voice.isUserMuted(m.id);

    return (
      <div
        className={"mem-row" + (m.online ? "" : " off")}
        key={m.id}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest(".ui-menu-root")) return;
          const r = e.currentTarget.getBoundingClientRect();
          openProfileFor(m.id, m.username, { x: r.left - 300, y: r.top });
        }}
        onContextMenu={(e) => {
          const ctx: CtxItem[] = [
            { kind: "header", label: m.username },
            {
              label: "View Profile",
              icon: <UserIcon size={14} strokeWidth={1.8} />,
              onSelect: () => openProfileFor(m.id, m.username, { x: e.clientX, y: e.clientY }),
            },
            ...(m.id !== user.id && m.online && (fr || canPokeGuild)
              ? [
                  {
                    label: "Poke User",
                    icon: <BellRing size={14} strokeWidth={1.8} />,
                    onSelect: () => setPokeTarget({ id: m.id, username: m.username, guildId }),
                  },
                ]
              : []),
            ...(m.id !== user.id
              ? [
                  {
                    label: localMuted ? "Unmute for Me" : "Mute for Me (Local)",
                    icon: localMuted ? <Volume2 size={14} strokeWidth={1.8} /> : <VolumeX size={14} strokeWidth={1.8} />,
                    onSelect: () => voice.setUserMuted(m.id, !localMuted),
                  },
                ]
              : []),
            ...(fr
              ? [
                  {
                    label: "Send Message",
                    icon: <MessageSquare size={14} strokeWidth={1.8} />,
                    onSelect: () => openDm({ id: m.id, username: m.username, avatar_updated_at: m.avatar_updated_at }),
                  },
                  ...(m.online
                    ? [
                        {
                          label: "Voice Call",
                          icon: <Phone size={14} strokeWidth={1.8} />,
                          onSelect: () => void callEngine.start(m.id, m.username, m.avatar_updated_at, false),
                        },
                      ]
                    : []),
                  ...(mutualClose && m.online
                    ? [
                        {
                          label: "Ask to Remote Desktop",
                          icon: <MonitorUp size={14} strokeWidth={1.8} />,
                          onSelect: () => void remote.request(m.id, m.username),
                        },
                      ]
                    : []),
                ]
              : []),
            {
              label: "Copy Username",
              icon: <Copy size={14} strokeWidth={1.8} />,
              onSelect: () => { void navigator.clipboard?.writeText(m.username); toast("Username copied"); },
            },
            ...(items.length > 0 ? (["separator", ...items] as CtxItem[]) : []),
          ];
          openContextMenu(e, ctx);
        }}
      >
        <Avatar
          name={m.username}
          userId={m.id}
          avatarUpdatedAt={m.avatar_updated_at}
          size={32}
          online={m.online}
          presenceStatus={m.presence_status}
        />
        <div className="mem-stack">
          <div className="mem-info">
            <b style={topRole ? { color: topRole.color } : undefined}>
              {topRole?.icon && <span className="role-ico-inline">{topRole.icon}</span>}
              {m.username}
            </b>
            {m.role !== "member" && (
              <span className={"role-pill " + m.role}>{m.role === "owner" ? "Owner" : "Admin"}</span>
            )}
            {topRole && (
              <span className="role-pill custom" style={{ borderColor: topRole.color, color: topRole.color }}>
                {topRole.icon ? `${topRole.icon} ` : ""}{topRole.name}
              </span>
            )}
            {isTimedOut && <span className="v-flag danger" title="Timed out"><Clock size={12} strokeWidth={2} /></span>}
            {m.server_muted && <span className="v-flag danger" title="Server Muted"><MicOff size={12} strokeWidth={2} /></span>}
            {m.server_deafened && <span className="v-flag danger" title="Server Deafened"><HeadphoneOff size={12} strokeWidth={2} /></span>}
          </div>
          {m.activity ? (
            <small className="game-line">
              <img className="game-mini-ico" src={gameIconUrl(m.activity.game_id)} alt="" />
              <span>Playing <b>{m.activity.name}</b></span>
            </small>
          ) : m.status_text ? (
            <small className="mem-status" dir="auto">{m.status_text}</small>
          ) : null}
        </div>
        {items.length > 0 && (
          <DropdownMenu
            trigger={
              <button type="button" className="row-more" aria-label={`Manage ${m.username}`}>
                <MoreHorizontal size={15} strokeWidth={1.8} />
              </button>
            }
            items={items}
          />
        )}
      </div>
    );
  };

  const validCatIds = useMemo(() => new Set(categories.map((cat) => cat.id)), [categories]);

  const orderedGuilds = useMemo(() => {
    if (guildOrder.length === 0) return guilds;
    const rank = new Map(guildOrder.map((id, idx) => [id, idx]));
    return [...guilds].sort((a, b) => {
      const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }, [guildOrder, guilds]);

  const clearDrag = useCallback(() => {
    dragRef.current = null;
    setDragging(null);
    setDropHint(null);
  }, []);

  const startDrag = useCallback((e: React.DragEvent, payload: DragPayload) => {
    dragRef.current = payload;
    setDragging(payload);
    setDropHint(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", `${payload.kind}:${"id" in payload ? payload.id : payload.userId}`);
  }, []);

  const dropGuildOn = useCallback(
    (draggedId: string, targetId: string, pos: "before" | "after") => {
      if (draggedId === targetId) return;
      const ids = orderedGuilds.map((g) => g.id).filter((id) => id !== draggedId);
      const targetIdx = ids.indexOf(targetId);
      if (targetIdx < 0) return;
      ids.splice(pos === "after" ? targetIdx + 1 : targetIdx, 0, draggedId);
      setGuildOrder(ids);
      try {
        localStorage.setItem(`tiscord.guild_order.${user.id}`, JSON.stringify(ids));
      } catch {
        // ignore storage quota errors
      }
    },
    [orderedGuilds, user.id],
  );

  const dropCategoryOn = useCallback(
    (draggedId: string, targetId: string, pos: "before" | "after") => {
      if (!guild || draggedId === targetId) return;
      const list = categories.filter((c) => c.id !== draggedId);
      const draggedCat = categories.find((c) => c.id === draggedId);
      const targetIdx = list.findIndex((c) => c.id === targetId);
      if (!draggedCat || targetIdx < 0) return;
      list.splice(pos === "after" ? targetIdx + 1 : targetIdx, 0, draggedCat);
      const reindexed = list.map((c, idx) => ({ ...c, position: idx }));
      setCategories(reindexed);
      api(`/guilds/${guild.id}/categories/reorder`, "PUT", { ids: reindexed.map((c) => c.id) }).catch((e) => {
        toast((e as Error).message, "error");
        void loadChannels(guild.id);
      });
    },
    [categories, guild, loadChannels],
  );

  const moveChannelTo = useCallback(
    (
      draggedId: string,
      targetCategoryId: string | null,
      targetChannelId: string | null,
      pos: "before" | "after" | "inside",
    ) => {
      if (!guild || draggedId === targetChannelId) return;
      const dragged = channels.find((c) => c.id === draggedId);
      if (!dragged) return;
      const catIdsSet = new Set(categories.map((cat) => cat.id));
      const normCat = (cid?: string | null) => (cid && catIdsSet.has(cid) ? cid : null);
      const oldCat = normCat(dragged.category_id);
      const newCat = normCat(targetCategoryId);

      // Build ordered list for destination bucket
      const bucketKey = (c: Channel) => {
        const nc = normCat(c.category_id);
        return nc ? `cat:${nc}` : `uncat:${c.kind}`;
      };
      const destKey = newCat ? `cat:${newCat}` : `uncat:${dragged.kind}`;
      const srcKey = oldCat ? `cat:${oldCat}` : `uncat:${dragged.kind}`;

      const destList = channels
        .filter((c) => c.id !== draggedId && bucketKey(c) === destKey)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

      const movedChan: Channel = { ...dragged, category_id: newCat };
      if (targetChannelId && pos !== "inside") {
        const idx = destList.findIndex((c) => c.id === targetChannelId);
        if (idx >= 0) {
          destList.splice(pos === "after" ? idx + 1 : idx, 0, movedChan);
        } else {
          destList.push(movedChan);
        }
      } else {
        destList.push(movedChan);
      }

      const updates = new Map<string, { category_id: string | null; position: number }>();
      destList.forEach((c, idx) => updates.set(c.id, { category_id: newCat, position: idx }));

      if (srcKey !== destKey) {
        const srcList = channels
          .filter((c) => c.id !== draggedId && bucketKey(c) === srcKey)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        srcList.forEach((c, idx) => updates.set(c.id, { category_id: oldCat, position: idx }));
      }

      // Optimistically update local channel state sorted by position
      const nextChannels = channels
        .map((c) => {
          const u = updates.get(c.id);
          return u ? { ...c, category_id: u.category_id, position: u.position } : c;
        })
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      setChannels(nextChannels);
      if (newCat && collapsedCats[newCat]) {
        setCollapsedCats((prev) => ({ ...prev, [newCat]: false }));
      }

      const items = [...updates.entries()].map(([id, u]) => ({
        id,
        category_id: u.category_id,
        position: u.position,
      }));
      api(`/guilds/${guild.id}/channels/reorder`, "PUT", { items }).catch((e) => {
        toast((e as Error).message, "error");
        void loadChannels(guild.id);
      });
    },
    [categories, channels, collapsedCats, guild, loadChannels],
  );

  const renderTextChannel = (c: Channel) => {
    const unread = unreadChannels[c.id] ?? 0;
    const active = guildView === "chat" && textChannel?.id === c.id;
    const isDraggingThis = dragging?.kind === "channel" && dragging.id === c.id;
    const hint = dropHint?.targetType === "channel" && dropHint.targetId === c.id ? dropHint.position : null;
    return (
      <div
        key={c.id}
        draggable={canManageChannels}
        onDragStart={
          canManageChannels
            ? (e) =>
                startDrag(e, {
                  kind: "channel",
                  id: c.id,
                  chKind: "text",
                  categoryId: c.category_id ?? null,
                })
            : undefined
        }
        onDragOver={(e) => {
          const d = dragRef.current;
          if (!canManageChannels || !d || d.kind !== "channel" || d.id === c.id) return;
          const targetCat = c.category_id && validCatIds.has(c.category_id) ? c.category_id : null;
          if (!targetCat && d.chKind !== "text") return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
          setDropHint({ targetType: "channel", targetId: c.id, position: pos });
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDropHint((cur) => (cur?.targetType === "channel" && cur.targetId === c.id ? null : cur));
          }
        }}
        onDrop={(e) => {
          const d = dragRef.current;
          if (!canManageChannels || !d || d.kind !== "channel" || d.id === c.id) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
          const targetCat = c.category_id && validCatIds.has(c.category_id) ? c.category_id : null;
          moveChannelTo(d.id, targetCat, c.id, pos);
          clearDrag();
        }}
        onDragEnd={clearDrag}
        className={
          "chan-row" +
          (active ? " sel" : "") +
          (unread > 0 ? " unread" : "") +
          (canManageChannels ? " draggable" : "") +
          (isDraggingThis ? " dragging" : "") +
          (hint ? ` drop-${hint}` : "")
        }
        onContextMenu={(e) =>
          openContextMenu(e, [
            { kind: "header", label: `#${c.name}` },
            { label: "Open Channel", icon: <Hash size={14} strokeWidth={1.8} />, onSelect: () => openText(c) },
            {
              label: "Copy Channel Name",
              icon: <Copy size={14} strokeWidth={1.8} />,
              onSelect: () => { void navigator.clipboard?.writeText(`#${c.name}`); toast("Copied"); },
            },
            ...(canManageChannels && guild
              ? [
                  "separator" as const,
                  {
                    label: "Channel Settings & Permissions",
                    icon: <SlidersHorizontal size={14} strokeWidth={1.8} />,
                    onSelect: () => setEditingChannel(c),
                  },
                  {
                    label: "Rename Channel",
                    icon: <Pencil size={14} strokeWidth={1.8} />,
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
                  {
                    label: "Delete Channel",
                    icon: <Trash2 size={14} strokeWidth={1.8} />,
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
                ]
              : []),
          ])
        }
      >
        <button type="button" className="chan-btn" onClick={() => openText(c)}>
          <Hash size={16} strokeWidth={1.8} />
          <span className="nav-label">{c.name}</span>
          {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
        </button>
        {canManageChannels && guild && (
          <div className="chan-acts">
            <button
              type="button"
              title="Channel settings & permissions"
              aria-label={`Settings for #${c.name}`}
              onClick={() => setEditingChannel(c)}
            >
              <SlidersHorizontal size={13} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="danger"
              title="Delete channel"
              aria-label={`Delete #${c.name}`}
              onClick={() =>
                setConfirm({
                  title: `Delete #${c.name}?`,
                  description: "Messages in this channel will be permanently removed.",
                  confirmLabel: "Delete channel",
                  destructive: true,
                  run: async () => {
                    await api(`/guilds/${guild.id}/channels/${c.id}`, "DELETE");
                    toast("Channel deleted");
                  },
                })
              }
            >
              <Trash2 size={13} strokeWidth={1.8} />
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderVoiceChannel = (c: Channel) => {
    const inside = byChannel.get(c.id) ?? [];
    const here = v.channel?.id === c.id && v.status !== "idle";
    const isAfk = guild?.afk_channel_id === c.id;
    const isDraggingThis = dragging?.kind === "channel" && dragging.id === c.id;
    const hint = dropHint?.targetType === "channel" && dropHint.targetId === c.id ? dropHint.position : null;
    return (
      <div key={c.id}>
        <div
          draggable={canManageChannels}
          onDragStart={
            canManageChannels
              ? (e) =>
                  startDrag(e, {
                    kind: "channel",
                    id: c.id,
                    chKind: "voice",
                    categoryId: c.category_id ?? null,
                  })
              : undefined
          }
          onDragOver={(e) => {
            const d = dragRef.current;
            if (!d) return;
            if (d.kind === "vmember" && canVoiceMove && d.fromChannelId !== c.id) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setDropHint({ targetType: "channel", targetId: c.id, position: "inside" });
              return;
            }
            if (!canManageChannels || d.kind !== "channel" || d.id === c.id) return;
            const targetCat = c.category_id && validCatIds.has(c.category_id) ? c.category_id : null;
            if (!targetCat && d.chKind !== "voice") return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const rect = e.currentTarget.getBoundingClientRect();
            const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
            setDropHint({ targetType: "channel", targetId: c.id, position: pos });
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropHint((cur) => (cur?.targetType === "channel" && cur.targetId === c.id ? null : cur));
            }
          }}
          onDrop={(e) => {
            const d = dragRef.current;
            if (!d) return;
            if (d.kind === "vmember" && canVoiceMove && d.fromChannelId !== c.id) {
              e.preventDefault();
              moderateVoice(d.userId, { move_channel_id: c.id });
              clearDrag();
              return;
            }
            if (!canManageChannels || d.kind !== "channel" || d.id === c.id) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
            const targetCat = c.category_id && validCatIds.has(c.category_id) ? c.category_id : null;
            moveChannelTo(d.id, targetCat, c.id, pos);
            clearDrag();
          }}
          onDragEnd={clearDrag}
          className={
            "chan-row" +
            (here && guildView === "voice" ? " sel" : "") +
            (canManageChannels ? " draggable" : "") +
            (isDraggingThis ? " dragging" : "") +
            (hint ? ` drop-${hint}` : "")
          }
          onContextMenu={(e) =>
            openContextMenu(e, [
              { kind: "header", label: c.name },
              {
                label: here ? "View Voice Room" : "Join Voice Channel",
                icon: <Volume2 size={14} strokeWidth={1.8} />,
                onSelect: () => (here ? setGuildView("voice") : openVoice(c)),
              },
              ...(canManageChannels && guild
                ? [
                    "separator" as const,
                    {
                      label: "Voice Settings & Permissions",
                      icon: <SlidersHorizontal size={14} strokeWidth={1.8} />,
                      onSelect: () => setEditingChannel(c),
                    },
                    {
                      label: "Rename Voice Channel",
                      icon: <Pencil size={14} strokeWidth={1.8} />,
                      onSelect: () =>
                        setRename({
                          title: "Rename voice channel",
                          initial: c.name,
                          save: async (name) => {
                            await api(`/guilds/${guild.id}/channels/${c.id}`, "PATCH", { name });
                            toast("Channel renamed");
                          },
                        }),
                    },
                    {
                      label: "Delete Voice Channel",
                      icon: <Trash2 size={14} strokeWidth={1.8} />,
                      destructive: true,
                      onSelect: () =>
                        setConfirm({
                          title: `Delete ${c.name}?`,
                          description: "This voice channel will be permanently removed.",
                          confirmLabel: "Delete channel",
                          destructive: true,
                          run: async () => {
                            await api(`/guilds/${guild.id}/channels/${c.id}`, "DELETE");
                            toast("Channel deleted");
                          },
                        }),
                    },
                  ]
                : []),
            ])
          }
        >
          <button
            type="button"
            className="chan-btn"
            onClick={() => (here ? (setGuildView("voice"), setMobileNav(false)) : openVoice(c))}
          >
            {c.has_password ? <Lock size={14} strokeWidth={2} /> : <Volume2 size={16} strokeWidth={1.8} />}
            <span className="nav-label">{c.name}</span>
            {isAfk && <span className="chan-mini-tag">AFK</span>}
            {c.user_limit && c.user_limit > 0 ? (
              <span className="chan-limit-tag">{inside.length}/{c.user_limit}</span>
            ) : null}
          </button>
          {canManageChannels && guild && (
            <div className="chan-acts">
              <button
                type="button"
                title="Voice settings & permissions"
                aria-label={`Settings for ${c.name}`}
                onClick={() => setEditingChannel(c)}
              >
                <SlidersHorizontal size={13} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="danger"
                title="Delete channel"
                aria-label={`Delete ${c.name}`}
                onClick={() =>
                  setConfirm({
                    title: `Delete ${c.name}?`,
                    description: "This voice channel will be permanently removed.",
                    confirmLabel: "Delete channel",
                    destructive: true,
                    run: async () => {
                      await api(`/guilds/${guild.id}/channels/${c.id}`, "DELETE");
                      toast("Channel deleted");
                    },
                  })
                }
              >
                <Trash2 size={13} strokeWidth={1.8} />
              </button>
            </div>
          )}
        </div>
        {inside.map((p) => {
          const speaking = v.peers.find((x) => x.identity === p.user_id)?.speaking;
          const mem = members.find((x) => x.id === p.user_id);
          const isSelf = p.user_id === user.id;
          const localMuted = !isSelf && voice.isUserMuted(p.user_id);
          const vol = voice.getUserVolume(p.user_id);
          const srvMuted = Boolean(p.server_muted ?? mem?.server_muted);
          const srvDeaf = Boolean(p.server_deafened ?? mem?.server_deafened);
          const otherVoice = voiceChannels.filter((vc) => vc.id !== c.id);
          const canTarget = Boolean(mem && !isSelf && canActOn(mem));
          const canDragVoiceUser = canVoiceMove && canTarget;
          const isDraggingUser = dragging?.kind === "vmember" && dragging.userId === p.user_id;
          return (
            <div
              className={
                "vmember" +
                (speaking ? " speaking" : "") +
                (canDragVoiceUser ? " draggable" : "") +
                (isDraggingUser ? " dragging" : "")
              }
              key={p.user_id}
              draggable={canDragVoiceUser}
              onDragStart={
                canDragVoiceUser
                  ? (e) => startDrag(e, { kind: "vmember", userId: p.user_id, fromChannelId: c.id })
                  : undefined
              }
              onDragEnd={clearDrag}
              title={canDragVoiceUser ? "Drag onto another voice channel to move" : undefined}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                openProfileFor(p.user_id, p.username, { x: r.right + 8, y: r.top });
              }}
              onContextMenu={(e) => {
                const ctx: CtxItem[] = [
                  { kind: "header", label: p.username },
                  {
                    label: "View Profile",
                    icon: <UserIcon size={14} strokeWidth={1.8} />,
                    onSelect: () => openProfileFor(p.user_id, p.username, { x: e.clientX, y: e.clientY }),
                  },
                ];
                if (!isSelf) {
                  if (canPokeGuild) {
                    ctx.push({
                      label: "Poke User",
                      icon: <BellRing size={14} strokeWidth={1.8} />,
                      onSelect: () => setPokeTarget({ id: p.user_id, username: p.username, guildId }),
                    });
                  }
                  ctx.push(
                    "separator",
                    {
                      label: localMuted ? "Unmute for Me" : "Mute for Me (Local)",
                      icon: localMuted ? <Volume2 size={14} strokeWidth={1.8} /> : <VolumeX size={14} strokeWidth={1.8} />,
                      onSelect: () => voice.setUserMuted(p.user_id, !localMuted),
                    },
                    {
                      label: `Volume: 50%${!localMuted && vol === 50 ? " ✓" : ""}`,
                      icon: <Volume2 size={14} strokeWidth={1.8} />,
                      onSelect: () => { voice.setUserMuted(p.user_id, false); voice.setUserVolume(p.user_id, 50); },
                    },
                    {
                      label: `Volume: 100%${!localMuted && vol === 100 ? " ✓" : ""}`,
                      icon: <Volume2 size={14} strokeWidth={1.8} />,
                      onSelect: () => { voice.setUserMuted(p.user_id, false); voice.setUserVolume(p.user_id, 100); },
                    },
                    {
                      label: `Volume: 150% Boost${!localMuted && vol === 150 ? " ✓" : ""}`,
                      icon: <Volume2 size={14} strokeWidth={1.8} />,
                      onSelect: () => { voice.setUserMuted(p.user_id, false); voice.setUserVolume(p.user_id, 150); },
                    },
                    {
                      label: `Volume: 200% Max Boost${!localMuted && vol === 200 ? " ✓" : ""}`,
                      icon: <Volume2 size={14} strokeWidth={1.8} />,
                      onSelect: () => { voice.setUserMuted(p.user_id, false); voice.setUserVolume(p.user_id, 200); },
                    },
                  );
                }
                if (canTarget && (canVoiceMute || canVoiceDeafen || canVoiceMove)) {
                  ctx.push("separator", { kind: "header", label: "Voice Moderation" });
                  if (canVoiceMute) {
                    ctx.push({
                      label: srvMuted ? "Remove Server Mute" : "Server Mute",
                      icon: <MicOff size={14} strokeWidth={1.8} />,
                      onSelect: () => moderateVoice(p.user_id, { server_muted: !srvMuted }),
                    });
                  }
                  if (canVoiceDeafen) {
                    ctx.push({
                      label: srvDeaf ? "Remove Server Deafen" : "Server Deafen",
                      icon: <HeadphoneOff size={14} strokeWidth={1.8} />,
                      onSelect: () => moderateVoice(p.user_id, { server_deafened: !srvDeaf }),
                    });
                  }
                  if (canVoiceMove) {
                    for (const dest of otherVoice) {
                      ctx.push({
                        label: `Move to ${dest.name}`,
                        icon: <ArrowRightLeft size={14} strokeWidth={1.8} />,
                        onSelect: () => moderateVoice(p.user_id, { move_channel_id: dest.id }),
                      });
                    }
                    ctx.push({
                      label: "Disconnect from Voice",
                      icon: <PhoneOff size={14} strokeWidth={1.8} />,
                      destructive: true,
                      onSelect: () => moderateVoice(p.user_id, { disconnect: true }),
                    });
                  }
                }
                openContextMenu(e, ctx);
              }}
            >
              <Avatar name={p.username} userId={p.user_id} avatarUpdatedAt={avatarVersions[p.user_id]} size={22} speaking={speaking} />
              <span className="nav-label" style={mem?.roles?.[0] ? { color: mem.roles[0].color } : undefined}>
                {p.username}
              </span>
              <span className="vmember-flags">
                {p.priority && <Star size={11} className="v-badge-prio" fill="currentColor" />}
                {srvMuted ? (
                  <span className="v-flag danger" title="Server Muted"><MicOff size={12} strokeWidth={2} /></span>
                ) : p.self_muted ? (
                  <span className="v-flag" title="Muted"><MicOff size={12} strokeWidth={2} /></span>
                ) : null}
                {srvDeaf ? (
                  <span className="v-flag danger" title="Server Deafened"><HeadphoneOff size={12} strokeWidth={2} /></span>
                ) : p.self_deafened ? (
                  <span className="v-flag" title="Deafened"><HeadphoneOff size={12} strokeWidth={2} /></span>
                ) : null}
                {localMuted && (
                  <span className="v-flag danger" title="Muted for you"><VolumeX size={12} strokeWidth={2} /></span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    );
  };

  const uncatText = textChannels.filter((c) => !c.category_id || !validCatIds.has(c.category_id));
  const uncatVoice = voiceChannels.filter((c) => !c.category_id || !validCatIds.has(c.category_id));

  return (
    <div className="shell">
      {/* 1. Server Rail */}
      <nav className="rail" aria-label="Navigation">
        <div className={"rail-item" + (section === "home" ? " active" : "")}>
          <button
            type="button"
            className="rail-btn home"
            title="Home — Friends & Direct Messages"
            aria-label="Home"
            onClick={() => { setSection("home"); setHomeTab("friends"); setMobileNav(false); }}
          >
            <TiscordLogo size={24} />
            {homeBadge > 0 && <span className="rail-badge">{homeBadge > 99 ? "99+" : homeBadge}</span>}
          </button>
        </div>

        <div className="rail-sep" />

        <div className="rail-guilds">
          {orderedGuilds.map((g) => {
            const gIcon = guildIconUrl(g.id, g.icon_updated_at);
            const isDraggingGuild = dragging?.kind === "guild" && dragging.id === g.id;
            const gHint = dropHint?.targetType === "guild" && dropHint.targetId === g.id ? dropHint.position : null;
            return (
              <div
                key={g.id}
                draggable
                onDragStart={(e) => startDrag(e, { kind: "guild", id: g.id })}
                onDragOver={(e) => {
                  const d = dragRef.current;
                  if (!d || d.kind !== "guild" || d.id === g.id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
                  setDropHint({ targetType: "guild", targetId: g.id, position: pos });
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropHint((cur) => (cur?.targetType === "guild" && cur.targetId === g.id ? null : cur));
                  }
                }}
                onDrop={(e) => {
                  const d = dragRef.current;
                  if (!d || d.kind !== "guild" || d.id === g.id) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
                  dropGuildOn(d.id, g.id, pos);
                  clearDrag();
                }}
                onDragEnd={clearDrag}
                className={
                  "rail-item" +
                  (section === "guild" && guildId === g.id ? " active" : "") +
                  (isDraggingGuild ? " dragging" : "") +
                  (gHint ? ` drop-${gHint}` : "")
                }
              >
                <button
                  type="button"
                  className={"rail-btn" + (gIcon ? " has-icon" : "")}
                  title={g.name}
                  aria-label={g.name}
                  onClick={() => selectGuild(g.id)}
                  onContextMenu={(e) => {
                    const isOwner = g.owner_id === user.id;
                    openContextMenu(e, [
                      { kind: "header", label: g.is_primary ? `${g.name} (Main Hub)` : g.name },
                      ...(g.invite_code
                        ? [
                            {
                              label: `Copy Invite (${g.invite_code})`,
                              icon: <Copy size={14} strokeWidth={1.8} />,
                              onSelect: () => { void navigator.clipboard?.writeText(g.invite_code); toast("Invite code copied"); },
                            },
                          ]
                        : []),
                      ...(isOwner
                        ? [
                            {
                              label: "Server Settings",
                              icon: <Settings size={14} strokeWidth={1.8} />,
                              onSelect: () => {
                                selectGuild(g.id);
                                setServerSettingsTab("overview");
                              },
                            },
                            {
                              label: "Roles & Permissions",
                              icon: <Shield size={14} strokeWidth={1.8} />,
                              onSelect: () => {
                                selectGuild(g.id);
                                setServerSettingsTab("roles");
                              },
                            },
                            {
                              label: "Security & Limits",
                              icon: <Lock size={14} strokeWidth={1.8} />,
                              onSelect: () => {
                                selectGuild(g.id);
                                setServerSettingsTab("security");
                              },
                            },
                          ]
                        : []),
                      "separator",
                      isOwner
                        ? {
                            label: "Delete Server",
                            icon: <Trash2 size={14} strokeWidth={1.8} />,
                            destructive: true,
                            onSelect: () =>
                              setConfirm({
                                title: `Delete "${g.name}"?`,
                                description: "All channels and messages in this server will be permanently deleted.",
                                confirmLabel: "Delete server",
                                destructive: true,
                                run: async () => {
                                  await api(`/guilds/${g.id}`, "DELETE");
                                  toast("Server deleted");
                                },
                              }),
                          }
                        : {
                            label: "Leave Server",
                            icon: <LogOut size={14} strokeWidth={1.8} />,
                            destructive: true,
                            onSelect: () =>
                              setConfirm({
                                title: `Leave "${g.name}"?`,
                                description: "You'll need an invite code to rejoin later.",
                                confirmLabel: "Leave server",
                                destructive: true,
                                run: async () => {
                                  await api(`/guilds/${g.id}/leave`, "POST");
                                  toast(`Left ${g.name}`);
                                },
                              }),
                          },
                    ]);
                  }}
                >
                  {gIcon ? (
                    <img className="rail-icon" src={gIcon} alt={g.name} />
                  ) : (
                    g.name.slice(0, 2).toUpperCase()
                  )}
                </button>
              </div>
            );
          })}
          <div className="rail-item">
            <button
              type="button"
              className="rail-btn add"
              title="Create or join a server"
              aria-label="Create or join a server"
              onClick={() => {
                loadInstancePolicy();
                setDialog("guild");
              }}
            >
              <Plus size={20} strokeWidth={2} />
            </button>
          </div>
        </div>
      </nav>

      {/* 2. Context Sidebar (Home DMs or Server Channels) */}
      {mobileNav && <div className="scrim" onClick={() => setMobileNav(false)} aria-hidden="true" />}
      <aside className={"sidebar" + (mobileNav ? " open" : "")}>
        {section === "home" || !guild ? (
          <>
            <div className="side-head">
              <span className="side-title">Home</span>
            </div>
            <div className="side-scroll">
              <button
                type="button"
                className={"nav-row" + (section === "home" && homeTab === "friends" ? " sel" : "")}
                onClick={() => { setSection("home"); setHomeTab("friends"); setMobileNav(false); }}
              >
                <Users size={17} strokeWidth={1.8} />
                <span className="nav-label">Friends</span>
                {friends.incoming.length > 0 && <span className="badge">{friends.incoming.length}</span>}
              </button>

              <div className="sec-head">
                <span>Direct Messages</span>
              </div>

              {sortedFriends.length === 0 ? (
                <p className="side-empty">Add friends to start messaging or share screens.</p>
              ) : (
                sortedFriends.map((f) => {
                  const unread = unreadDms[f.id] ?? 0;
                  const active = section === "home" && homeTab === "dm" && dmPeer?.id === f.id;
                  return (
                    <button
                      type="button"
                      key={f.id}
                      className={"dm-row" + (active ? " sel" : "") + (unread > 0 ? " unread" : "")}
                      onClick={() => openDm({ id: f.id, username: f.username, avatar_updated_at: f.avatar_updated_at })}
                      onContextMenu={(e) => {
                        const mutual = f.close && f.close_back;
                        openContextMenu(e, [
                          { kind: "header", label: f.username },
                          {
                            label: "View Profile",
                            icon: <UserIcon size={14} strokeWidth={1.8} />,
                            onSelect: () => openProfileFor(f.id, f.username, { x: e.clientX, y: e.clientY }),
                          },
                          ...(f.online
                            ? [
                                {
                                  label: "Voice Call",
                                  icon: <Phone size={14} strokeWidth={1.8} />,
                                  onSelect: () => void callEngine.start(f.id, f.username, f.avatar_updated_at, false),
                                },
                                {
                                  label: "Video Call",
                                  icon: <Video size={14} strokeWidth={1.8} />,
                                  onSelect: () => void callEngine.start(f.id, f.username, f.avatar_updated_at, true),
                                },
                              ]
                            : []),
                          ...(mutual && f.online
                            ? [
                                {
                                  label: "Ask to Remote Desktop",
                                  icon: <MonitorUp size={14} strokeWidth={1.8} />,
                                  onSelect: () => void remote.request(f.id, f.username),
                                },
                              ]
                            : []),
                          "separator",
                          {
                            label: f.close ? "Remove Close Friend" : "Mark as Close Friend",
                            icon: <Star size={14} strokeWidth={1.8} />,
                            onSelect: () => {
                              void api(`/friends/${f.id}/close`, "PUT", { close: !f.close })
                                .then(loadFriends)
                                .catch((err) => toast((err as Error).message, "error"));
                            },
                          },
                          {
                            label: "Copy Username",
                            icon: <Copy size={14} strokeWidth={1.8} />,
                            onSelect: () => { void navigator.clipboard?.writeText(f.username); toast("Username copied"); },
                          },
                        ]);
                      }}
                    >
                      <Avatar
                        name={f.username}
                        userId={f.id}
                        avatarUpdatedAt={f.avatar_updated_at}
                        size={28}
                        online={f.online}
                        presenceStatus={f.presence_status}
                      />
                      <div className="dm-meta">
                        <span className="nav-label">{f.username}</span>
                        {f.activity && <small className="dm-sub">Playing {f.activity.name}</small>}
                      </div>
                      {f.close && f.close_back && <Star size={12} className="star-mini" fill="currentColor" />}
                      {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
                    </button>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <>
            {(() => {
              const gBanner = guildBannerUrl(guild.id, guild.banner_updated_at);
              return (
                <>
                  <div
                    className={"side-head" + (gBanner ? " has-banner" : "")}
                    style={gBanner ? { backgroundImage: `url(${gBanner})` } : undefined}
                  >
                    <DropdownMenu
                      align="start"
                      trigger={
                        <button type="button" className="guild-trigger">
                          <span className="side-title-wrap">
                            <span className="side-title">{guild.name}</span>
                            {guild.is_primary && (
                              <span className="hub-badge" title="Primary Hub Server — governs server creation quotas">
                                HUB
                              </span>
                            )}
                            {guild.invites_paused && (
                              <span className="paused-ico" title="Invites paused (lockdown active)">
                                <Lock size={12} strokeWidth={2.2} />
                              </span>
                            )}
                          </span>
                          <ChevronDown size={16} strokeWidth={2} />
                        </button>
                      }
                      items={serverMenuItems}
                    />
                  </div>
                  {guild.description && (
                    <div className="side-desc" title={guild.description} dir="auto">
                      {guild.description}
                    </div>
                  )}
                </>
              );
            })()}

            <div className="side-scroll">
              {(uncatText.length > 0 || categories.length === 0 || (dragging?.kind === "channel" && dragging.chKind === "text" && dragging.categoryId)) && (
                <>
                  <div
                    className={
                      "sec-head" +
                      (dropHint?.targetType === "uncat" && dropHint.targetId === "text" ? " drop-inside" : "")
                    }
                    onDragOver={(e) => {
                      const d = dragRef.current;
                      if (!canManageChannels || !d || d.kind !== "channel" || d.chKind !== "text") return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setDropHint({ targetType: "uncat", targetId: "text", position: "inside" });
                    }}
                    onDragLeave={() =>
                      setDropHint((cur) => (cur?.targetType === "uncat" && cur.targetId === "text" ? null : cur))
                    }
                    onDrop={(e) => {
                      const d = dragRef.current;
                      if (!canManageChannels || !d || d.kind !== "channel" || d.chKind !== "text") return;
                      e.preventDefault();
                      moveChannelTo(d.id, null, null, "inside");
                      clearDrag();
                    }}
                  >
                    <span>Text Channels</span>
                    {canManageChannels && (
                      <button type="button" className="sec-add" title="Create text channel" aria-label="Create text channel" onClick={() => openCreateChannel("text")}>
                        <Plus size={14} strokeWidth={2} />
                      </button>
                    )}
                  </div>
                  {uncatText.map(renderTextChannel)}
                </>
              )}

              {(uncatVoice.length > 0 || categories.length === 0 || (dragging?.kind === "channel" && dragging.chKind === "voice" && dragging.categoryId)) && (
                <>
                  <div
                    className={
                      "sec-head" +
                      (dropHint?.targetType === "uncat" && dropHint.targetId === "voice" ? " drop-inside" : "")
                    }
                    onDragOver={(e) => {
                      const d = dragRef.current;
                      if (!canManageChannels || !d || d.kind !== "channel" || d.chKind !== "voice") return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setDropHint({ targetType: "uncat", targetId: "voice", position: "inside" });
                    }}
                    onDragLeave={() =>
                      setDropHint((cur) => (cur?.targetType === "uncat" && cur.targetId === "voice" ? null : cur))
                    }
                    onDrop={(e) => {
                      const d = dragRef.current;
                      if (!canManageChannels || !d || d.kind !== "channel" || d.chKind !== "voice") return;
                      e.preventDefault();
                      moveChannelTo(d.id, null, null, "inside");
                      clearDrag();
                    }}
                  >
                    <span>Voice Channels</span>
                    {canManageChannels && (
                      <button type="button" className="sec-add" title="Create voice channel" aria-label="Create voice channel" onClick={() => openCreateChannel("voice")}>
                        <Plus size={14} strokeWidth={2} />
                      </button>
                    )}
                  </div>
                  {uncatVoice.map(renderVoiceChannel)}
                </>
              )}

              {categories.map((cat, catIdx) => {
                const collapsed = Boolean(collapsedCats[cat.id]);
                const catChans = channels.filter((c) => c.category_id === cat.id);
                const isDraggingCat = dragging?.kind === "category" && dragging.id === cat.id;
                const catHint = dropHint?.targetType === "category" && dropHint.targetId === cat.id ? dropHint.position : null;
                const resolveCatDropPos = (e: React.DragEvent, draggedId: string): "before" | "after" => {
                  const draggedIdx = categories.findIndex((x) => x.id === draggedId);
                  if (draggedIdx >= 0) {
                    if (draggedIdx > catIdx) return "before";
                    if (draggedIdx < catIdx) return "after";
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  return e.clientY - rect.top > rect.height / 2 ? "after" : "before";
                };
                return (
                  <div
                    key={cat.id}
                    onDragOver={(e) => {
                      const d = dragRef.current;
                      if (!canManageChannels || !d || d.kind !== "category" || d.id === cat.id) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setDropHint({ targetType: "category", targetId: cat.id, position: resolveCatDropPos(e, d.id) });
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDropHint((cur) => (cur?.targetType === "category" && cur.targetId === cat.id ? null : cur));
                      }
                    }}
                    onDrop={(e) => {
                      const d = dragRef.current;
                      if (!canManageChannels || !d || d.kind !== "category" || d.id === cat.id) return;
                      e.preventDefault();
                      dropCategoryOn(d.id, cat.id, resolveCatDropPos(e, d.id));
                      clearDrag();
                    }}
                    className={
                      "cat-group" +
                      (isDraggingCat ? " dragging" : "") +
                      (catHint === "before" || catHint === "after" ? ` drop-${catHint}` : "")
                    }
                  >
                    <div
                      draggable={canManageChannels}
                      onDragStart={
                        canManageChannels
                          ? (e) => startDrag(e, { kind: "category", id: cat.id })
                          : undefined
                      }
                      onDragOver={(e) => {
                        const d = dragRef.current;
                        if (!canManageChannels || !d) return;
                        if (d.kind === "category" && d.id !== cat.id) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          setDropHint({ targetType: "category", targetId: cat.id, position: resolveCatDropPos(e, d.id) });
                        } else if (d.kind === "channel") {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          setDropHint({ targetType: "category", targetId: cat.id, position: "inside" });
                        }
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setDropHint((cur) =>
                            cur?.targetType === "category" && cur.targetId === cat.id && cur.position === "inside"
                              ? null
                              : cur,
                          );
                        }
                      }}
                      onDrop={(e) => {
                        const d = dragRef.current;
                        if (!canManageChannels || !d) return;
                        if (d.kind === "category" && d.id !== cat.id) {
                          e.preventDefault();
                          e.stopPropagation();
                          dropCategoryOn(d.id, cat.id, resolveCatDropPos(e, d.id));
                          clearDrag();
                        } else if (d.kind === "channel") {
                          e.preventDefault();
                          e.stopPropagation();
                          moveChannelTo(d.id, cat.id, null, "inside");
                          clearDrag();
                        }
                      }}
                      onDragEnd={clearDrag}
                      className={
                        "sec-head cat-head" +
                        (canManageChannels ? " draggable" : "") +
                        (catHint === "inside" ? " drop-inside" : "")
                      }
                      onContextMenu={(e) => {
                        if (!canManageChannels) return;
                        openContextMenu(e, [
                          { kind: "header", label: cat.name },
                          {
                            label: "Create Channel in Category",
                            icon: <Plus size={14} strokeWidth={1.8} />,
                            onSelect: () => openCreateChannel("text", cat.id),
                          },
                          {
                            label: "Rename Category",
                            icon: <Pencil size={14} strokeWidth={1.8} />,
                            onSelect: () =>
                              setRename({
                                title: "Rename category",
                                initial: cat.name,
                                save: async (name) => {
                                  await api(`/guilds/${guild.id}/categories/${cat.id}`, "PATCH", { name });
                                  toast("Category renamed");
                                },
                              }),
                          },
                          "separator",
                          {
                            label: "Delete Category",
                            icon: <Trash2 size={14} strokeWidth={1.8} />,
                            destructive: true,
                            onSelect: () =>
                              setConfirm({
                                title: `Delete category "${cat.name}"?`,
                                description: "Channels inside will be kept and moved to uncategorized.",
                                confirmLabel: "Delete",
                                destructive: true,
                                run: async () => {
                                  await api(`/guilds/${guild.id}/categories/${cat.id}`, "DELETE");
                                  toast("Category deleted");
                                },
                              }),
                          },
                        ]);
                      }}
                    >
                      <button
                        type="button"
                        className="cat-toggle"
                        onClick={() => setCollapsedCats((prev) => ({ ...prev, [cat.id]: !prev[cat.id] }))}
                      >
                        {collapsed ? <ChevronRight size={12} strokeWidth={2.2} /> : <ChevronDown size={12} strokeWidth={2.2} />}
                        <span>{cat.name}</span>
                      </button>
                      {canManageChannels && (
                        <button
                          type="button"
                          className="sec-add"
                          title={`Add channel to ${cat.name}`}
                          aria-label={`Add channel to ${cat.name}`}
                          onClick={() => openCreateChannel("text", cat.id)}
                        >
                          <Plus size={14} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                    {!collapsed &&
                      catChans.map((c) => (c.kind === "voice" ? renderVoiceChannel(c) : renderTextChannel(c)))}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {v.status !== "idle" && v.channel && (
          <div className="voice-dock">
            <button type="button" className="dock-info" onClick={() => { setSection("guild"); setGuildView("voice"); }}>
              <span className={"status-dot" + (v.status === "connected" ? " ok" : "")} />
              <div className="dock-text">
                <b>
                  {v.serverDeafened
                    ? "Server Deafened"
                    : v.serverMuted
                      ? "Server Muted"
                      : v.status === "connected"
                        ? "Voice Connected"
                        : "Connecting…"}
                </b>
                <small>{v.channel.name}</small>
              </div>
            </button>
            <div className="dock-btns">
              <Button
                size="sm"
                variant={v.cameraOn ? "primary" : "ghost"}
                icon={v.cameraOn ? <VideoOff size={15} strokeWidth={1.8} /> : <Video size={15} strokeWidth={1.8} />}
                title={v.cameraOn ? "Turn off camera" : "Turn on camera"}
                aria-label={v.cameraOn ? "Turn off camera" : "Turn on camera"}
                onClick={() => void voice.toggleCamera()}
              />
              <Button
                size="sm"
                variant={v.sharing ? "primary" : "ghost"}
                icon={v.sharing ? <MonitorOff size={15} strokeWidth={1.8} /> : <Monitor size={15} strokeWidth={1.8} />}
                title={v.sharing ? "Stop screen share" : "Share screen (choose quality & audio)"}
                aria-label={v.sharing ? "Stop screen share" : "Share screen"}
                onClick={() => (v.sharing ? void voice.toggleShare() : setStreamPickerOpen(true))}
              />
              <Button
                size="sm"
                variant="ghost"
                icon={<Music size={15} strokeWidth={1.8} />}
                title="Soundboard"
                aria-label="Open soundboard"
                onClick={() => setSoundboardOpen(true)}
              />
              <Button
                size="sm"
                variant={v.whispering ? "danger" : "ghost"}
                icon={<Radio size={15} strokeWidth={1.8} />}
                title={v.whispering ? "Stop Whisper" : "Whisper Lists"}
                aria-label="Whisper lists"
                onClick={() => (v.whispering ? void voice.stopWhisper() : setWhisperOpen(true))}
              />
              <Button
                size="sm"
                variant="danger"
                icon={<PhoneOff size={15} strokeWidth={1.8} />}
                title="Disconnect"
                aria-label="Disconnect from voice"
                onClick={() => void voice.leave()}
              />
            </div>
          </div>
        )}

        <div
          className="user-bar"
          onContextMenu={(e) =>
            openContextMenu(e, [
              { kind: "header", label: user.username },
              {
                label: "View Profile",
                icon: <UserIcon size={14} strokeWidth={1.8} />,
                onSelect: () => openProfileFor(user.id, user.username, { x: e.clientX, y: e.clientY - 220 }),
              },
              {
                label: "Copy Username",
                icon: <Copy size={14} strokeWidth={1.8} />,
                onSelect: () => { void navigator.clipboard?.writeText(user.username); toast("Username copied"); },
              },
              { kind: "header", label: "Presence Status" },
              { label: `Online${(user.presence_status ?? "online") === "online" ? " ✓" : ""}`, onSelect: () => changePresence("online") },
              { label: `Idle (AFK)${user.presence_status === "idle" ? " ✓" : ""}`, onSelect: () => changePresence("idle") },
              { label: `Do Not Disturb${user.presence_status === "dnd" ? " ✓" : ""}`, onSelect: () => changePresence("dnd") },
              { label: `Invisible${user.presence_status === "invisible" ? " ✓" : ""}`, onSelect: () => changePresence("invisible") },
              "separator",
              {
                label: v.muted ? "Unmute Microphone" : "Mute Microphone",
                icon: v.muted ? <Mic size={14} strokeWidth={1.8} /> : <MicOff size={14} strokeWidth={1.8} />,
                onSelect: () => void voice.toggleMute(),
              },
              {
                label: v.deafened ? "Undeafen" : "Deafen",
                icon: v.deafened ? <Headphones size={14} strokeWidth={1.8} /> : <HeadphoneOff size={14} strokeWidth={1.8} />,
                onSelect: () => void voice.toggleDeafen(),
              },
              {
                label: "Settings",
                icon: <Settings size={14} strokeWidth={1.8} />,
                onSelect: () => setDialog("settings"),
              },
            ])
          }
        >
          <button
            type="button"
            className="user-self-btn"
            aria-label="Open your profile"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openProfileFor(user.id, user.username, { x: r.left, y: r.top - 290 });
            }}
          >
            <Avatar
              name={user.username}
              userId={user.id}
              avatarUpdatedAt={user.avatar_updated_at}
              size={32}
              online={conn === "open"}
              presenceStatus={conn === "open" ? (user.presence_status ?? "online") : "offline"}
            />
            <div className="user-meta">
              <b>{user.username}</b>
              {conn !== "open" ? (
                <small>Reconnecting…</small>
              ) : act.current ? (
                <small className="game-line">
                  <img className="game-mini-ico" src={gameIconUrl(act.current.game_id)} alt="" />
                  <span>Playing {act.current.name}</span>
                </small>
              ) : (
                <small dir="auto">
                  {user.status_text ||
                    (user.presence_status === "dnd"
                      ? "Do Not Disturb"
                      : user.presence_status === "idle"
                        ? "Idle"
                        : user.presence_status === "invisible"
                          ? "Invisible"
                          : "Online")}
                </small>
              )}
            </div>
          </button>
          <div className="user-btns">
            <button
              type="button"
              className={"ico-btn" + (v.muted || v.serverMuted || v.serverDeafened ? " danger" : "")}
              title={v.serverMuted || v.serverDeafened ? "Server Muted (by moderator)" : v.muted ? "Unmute" : "Mute"}
              aria-label={v.muted || v.serverMuted ? "Unmute" : "Mute"}
              onClick={() => void voice.toggleMute()}
            >
              {v.muted || v.serverMuted || v.serverDeafened ? <MicOff size={16} strokeWidth={1.8} /> : <Mic size={16} strokeWidth={1.8} />}
            </button>
            <button
              type="button"
              className={"ico-btn" + (v.deafened || v.serverDeafened ? " danger" : "")}
              title={v.serverDeafened ? "Server Deafened (by moderator)" : v.deafened ? "Undeafen" : "Deafen"}
              aria-label={v.deafened || v.serverDeafened ? "Undeafen" : "Deafen"}
              onClick={() => void voice.toggleDeafen()}
            >
              {v.deafened || v.serverDeafened ? <HeadphoneOff size={16} strokeWidth={1.8} /> : <Headphones size={16} strokeWidth={1.8} />}
            </button>
            <button
              type="button"
              className="ico-btn"
              title="Settings"
              aria-label="Settings"
              onClick={() => setDialog("settings")}
            >
              <Settings size={16} strokeWidth={1.8} />
            </button>
          </div>
        </div>
      </aside>

      {/* 3. Main Workspace */}
      <main className="main">
        {section === "home" ? (
          homeTab === "dm" && dmPeer ? (
            <>
              <header className="view-head">
                <div className="head-title">
                  <button type="button" className="ico-btn mobile-only" aria-label="Menu" onClick={() => setMobileNav(true)}>
                    <MenuIcon size={18} strokeWidth={1.8} />
                  </button>
                  <button
                    type="button"
                    className="head-profile-btn"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      openProfileFor(dmPeer.id, dmPeer.username, { x: r.left, y: r.bottom + 8 });
                    }}
                  >
                    <Avatar name={dmPeer.username} userId={dmPeer.id} avatarUpdatedAt={activeDmFriend?.avatar_updated_at ?? dmPeer.avatar_updated_at} size={26} online={activeDmFriend?.online} />
                    <h2>{dmPeer.username}</h2>
                  </button>
                  <span className="head-meta" dir="auto">
                    {activeDmFriend?.activity
                      ? `Playing ${activeDmFriend.activity.name}`
                      : activeDmFriend?.status_text || (activeDmFriend?.online ? "Online" : "Offline")}
                  </span>
                </div>
                <div className="head-actions">
                  {activeDmFriend?.online && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Phone size={15} strokeWidth={1.8} />}
                        title={`Voice call ${dmPeer.username}`}
                        aria-label={`Voice call ${dmPeer.username}`}
                        onClick={() => void callEngine.start(dmPeer.id, dmPeer.username, activeDmFriend.avatar_updated_at, false)}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Video size={15} strokeWidth={1.8} />}
                        title={`Video call ${dmPeer.username}`}
                        aria-label={`Video call ${dmPeer.username}`}
                        onClick={() => void callEngine.start(dmPeer.id, dmPeer.username, activeDmFriend.avatar_updated_at, true)}
                      />
                    </>
                  )}
                  <Button
                    size="sm"
                    variant={searchOpen ? "secondary" : "ghost"}
                    icon={<Search size={15} strokeWidth={1.8} />}
                    title="Search messages (Ctrl+F)"
                    aria-label="Search messages"
                    onClick={() => setSearchOpen((o) => !o)}
                  />
                  {activeDmFriend && activeDmFriend.close && activeDmFriend.close_back && activeDmFriend.online && (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<MonitorUp size={15} strokeWidth={1.8} />}
                      onClick={() => void remote.request(activeDmFriend.id, activeDmFriend.username)}
                    >
                      Ask to Remote Desktop
                    </Button>
                  )}
                </div>
              </header>
              <DmView
                peer={dmPeer}
                selfId={user.id}
                selfName={user.username}
                avatarVersions={avatarVersions}
                searchOpen={searchOpen}
                onSetSearchOpen={setSearchOpen}
                onOpenProfile={openProfileFor}
              />
            </>
          ) : (
            <FriendsPanel
              data={friends}
              reload={loadFriends}
              onOpenDm={openDm}
              onOpenProfile={(f, anchor) => openProfileFor(f.id, f.username, anchor)}
              unreadDms={unreadDms}
            />
          )
        ) : guildView === "voice" && v.channel ? (
          <VoiceView
            voiceChannels={voiceChannels}
            presence={presence}
            members={members}
            myPerms={myPerms}
            onModerate={moderateVoice}
            onOpenProfile={openProfileFor}
            onOpenSoundboard={() => setSoundboardOpen(true)}
            onOpenWhisper={() => setWhisperOpen(true)}
            onOpenStreamPicker={() => setStreamPickerOpen(true)}
          />
        ) : textChannel ? (
          <>
            <header className="view-head">
              <div className="head-title">
                <button type="button" className="ico-btn mobile-only" aria-label="Menu" onClick={() => setMobileNav(true)}>
                  <MenuIcon size={18} strokeWidth={1.8} />
                </button>
                <Hash size={18} strokeWidth={1.8} />
                <h2>{textChannel.name}</h2>
                {textChannel.slowmode_secs && textChannel.slowmode_secs > 0 ? (
                  <span className="slowmode-pill" title="Channel slowmode is active">
                    <Clock size={12} strokeWidth={2} />
                    <span>
                      Slowmode{" "}
                      {textChannel.slowmode_secs >= 3600
                        ? `${Math.round(textChannel.slowmode_secs / 3600)}h`
                        : textChannel.slowmode_secs >= 60
                          ? `${Math.round(textChannel.slowmode_secs / 60)}m`
                          : `${textChannel.slowmode_secs}s`}
                    </span>
                  </span>
                ) : null}
              </div>
              <div className="head-actions">
                <Button
                  size="sm"
                  variant={pinsOpen ? "secondary" : "ghost"}
                  icon={<Pin size={15} strokeWidth={1.8} />}
                  title="Pinned messages"
                  aria-label="Pinned messages"
                  onClick={() => setPinsOpen((o) => !o)}
                />
                <Button
                  size="sm"
                  variant={searchOpen ? "secondary" : "ghost"}
                  icon={<Search size={15} strokeWidth={1.8} />}
                  title="Search messages (Ctrl+F)"
                  aria-label="Search messages"
                  onClick={() => setSearchOpen((o) => !o)}
                />
                <Button
                  size="sm"
                  variant={showMembers ? "secondary" : "ghost"}
                  icon={<Users size={15} strokeWidth={1.8} />}
                  onClick={() => setShowMembers((s) => !s)}
                >
                  {members.length}
                </Button>
              </div>
            </header>
            <div className="guild-split">
              <ChatView
                channel={textChannel}
                selfId={user.id}
                selfName={user.username}
                canModerate={canManageMessages}
                mentionUsers={members}
                avatarVersions={avatarVersions}
                guildEmojis={emojis}
                guildStickers={stickers}
                pinsOpen={pinsOpen}
                onClosePins={() => setPinsOpen(false)}
                onOpenThread={setActiveThread}
                searchOpen={searchOpen}
                onSetSearchOpen={setSearchOpen}
                onOpenProfile={openProfileFor}
              />
              {activeThread ? (
                <ThreadPanel
                  thread={activeThread}
                  selfName={user.username}
                  avatarVersions={avatarVersions}
                  guildEmojis={emojis}
                  onClose={() => setActiveThread(null)}
                />
              ) : (
                showMembers && (
                  <aside className="members-pane" aria-label="Server members">
                    {hoistedGroups.map((grp) => (
                      <div key={grp.id}>
                        <div className="sec-head">
                          <span style={{ color: grp.color }}>
                            {grp.icon ? `${grp.icon} ` : ""}{grp.name} — {grp.members.length}
                          </span>
                        </div>
                        {grp.members.map(renderMember)}
                      </div>
                    ))}
                    {plainOnlineMembers.length > 0 && <div className="sec-head"><span>Online — {plainOnlineMembers.length}</span></div>}
                    {plainOnlineMembers.map(renderMember)}
                    {offlineMembers.length > 0 && <div className="sec-head"><span>Offline — {offlineMembers.length}</span></div>}
                    {offlineMembers.map(renderMember)}
                  </aside>
                )
              )}
            </div>
          </>
        ) : (
          <div className="empty-state">
            <TiscordLogo size={54} badge />
            <h3>Welcome to Tiscord</h3>
            <p>Create your own server, join a friend's server with an invite code, or chat with friends.</p>
            <div className="empty-actions">
              <Button variant="primary" icon={<Plus size={16} />} onClick={() => setDialog("guild")}>Create or Join Server</Button>
              <Button icon={<Users size={16} />} onClick={() => { setSection("home"); setHomeTab("friends"); }}>Open Friends</Button>
            </div>
          </div>
        )}
      </main>

      <GuildDialog
        open={dialog === "guild"}
        quota={instancePolicy?.quota ?? null}
        onClose={() => setDialog(null)}
        onDone={(g) => {
          setDialog(null);
          loadInstancePolicy();
          void loadGuilds().then(() => selectGuild(g.id));
        }}
      />
      <ChannelDialog
        open={dialog === "channel"}
        guild={guild}
        categories={categories}
        defaultKind={channelDefaultKind}
        defaultCategoryId={channelDefaultCat}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          if (guild) void loadChannels(guild.id);
        }}
      />
      <CategoryDialog
        open={dialog === "category"}
        guild={guild}
        onDone={() => {
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setDialog(null)}
      />
      <SettingsModal open={dialog === "settings"} onClose={() => setDialog(null)} user={user} onUserUpdate={onUserUpdate} onLogout={onLogout} onChangeServer={onChangeServer} />
      <ServerSettingsModal
        open={!!serverSettingsTab}
        initialTab={serverSettingsTab ?? "overview"}
        guild={guild}
        ownedGuilds={guilds.filter((g) => g.owner_id === user.id)}
        instancePolicy={instancePolicy}
        onPolicyUpdated={setInstancePolicy}
        selfId={user.id}
        voiceChannels={voiceChannels}
        members={members}
        roles={roles}
        emojis={emojis}
        stickers={stickers}
        sounds={sounds}
        myPerms={myPerms}
        canActOnMember={canActOn}
        onAssignRoles={(m) => setAssignRolesFor(m)}
        onTimeoutMember={(m, secs) => timeoutMember(m.id, m.username, secs)}
        onKickMember={(m) => {
          if (!guild) return;
          setConfirm({
            title: `Kick ${m.username}?`,
            description: "They can rejoin later with an invite code.",
            confirmLabel: "Kick",
            destructive: true,
            run: async () => {
              await api(`/guilds/${guild.id}/members/${m.id}`, "DELETE");
              toast(`Kicked ${m.username}`);
            },
          });
        }}
        onBanMember={(m) => setBanTarget(m)}
        onReloadAll={() => {
          void loadGuilds();
          loadInstancePolicy();
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setServerSettingsTab(null)}
      />
      <BanMemberModal
        target={banTarget}
        guild={guild}
        onDone={() => {
          setBanTarget(null);
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setBanTarget(null)}
      />
      <ChannelSettingsModal
        channel={editingChannel}
        guild={guild}
        categories={categories}
        roles={roles}
        onSaved={() => {
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setEditingChannel(null)}
      />
      <MemberRolesModal
        member={assignRolesFor}
        guild={guild}
        roles={roles}
        onDone={() => {
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setAssignRolesFor(null)}
      />
      <StreamPickerModal
        open={streamPickerOpen}
        onClose={() => setStreamPickerOpen(false)}
        onStart={(opts) => void voice.toggleShare(opts)}
      />
      <SoundboardModal
        open={soundboardOpen}
        guildId={guildId}
        sounds={sounds}
        canUse={canUseSoundboard}
        onClose={() => setSoundboardOpen(false)}
      />
      <WhisperModal
        open={whisperOpen}
        guildId={guildId}
        selfId={user.id}
        members={members}
        voiceChannels={voiceChannels}
        onClose={() => setWhisperOpen(false)}
      />
      <ChannelPasswordModal
        channel={pwChannel}
        onClose={() => setPwChannel(null)}
        onSubmit={(ch, pw) => openVoice(ch, pw)}
      />
      <PokeSendModal target={pokeTarget} onClose={() => setPokeTarget(null)} />
      <PokeLayer
        onPokeBack={(uid, uname, gid) => setPokeTarget({ id: uid, username: uname, guildId: gid })}
        onOpenDm={(uid, uname, av) => openDm({ id: uid, username: uname, avatar_updated_at: av })}
      />
      <RenameDialog state={rename} onClose={() => setRename(null)} />
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        actions={
          confirm && (
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
              <Button
                variant={confirm.destructive ? "danger" : "primary"}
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
      <MiniProfile
        profile={resolvedMiniProfile}
        onClose={() => setMiniProfile(null)}
        onMessage={() => {
          if (resolvedMiniProfile) openDm({ id: resolvedMiniProfile.id, username: resolvedMiniProfile.username, avatar_updated_at: resolvedMiniProfile.avatarUpdatedAt });
        }}
        onVoiceCall={() => {
          if (resolvedMiniProfile) void callEngine.start(resolvedMiniProfile.id, resolvedMiniProfile.username, resolvedMiniProfile.avatarUpdatedAt, false);
        }}
        onVideoCall={() => {
          if (resolvedMiniProfile) void callEngine.start(resolvedMiniProfile.id, resolvedMiniProfile.username, resolvedMiniProfile.avatarUpdatedAt, true);
        }}
        onRemote={() => {
          if (resolvedMiniProfile) void remote.request(resolvedMiniProfile.id, resolvedMiniProfile.username);
        }}
        onAddFriend={() => {
          if (!resolvedMiniProfile) return;
          void api<{ status: string }>("/friends", "POST", { username: resolvedMiniProfile.username })
            .then((r) => {
              toast(r.status === "accepted" ? `You and ${resolvedMiniProfile.username} are now friends` : `Friend request sent to ${resolvedMiniProfile.username}`);
              loadFriends();
            })
            .catch((e) => toast((e as Error).message, "error"));
        }}
        onToggleClose={() => {
          if (!resolvedMiniProfile) return;
          void api(`/friends/${resolvedMiniProfile.id}/close`, "PUT", { close: !resolvedMiniProfile.isClose })
            .then(loadFriends)
            .catch((e) => toast((e as Error).message, "error"));
        }}
        onToggleServerMute={() => {
          if (!resolvedMiniProfile) return;
          moderateVoice(resolvedMiniProfile.id, { server_muted: !resolvedMiniProfile.serverMuted });
        }}
        onToggleServerDeafen={() => {
          if (!resolvedMiniProfile) return;
          moderateVoice(resolvedMiniProfile.id, { server_deafened: !resolvedMiniProfile.serverDeafened });
        }}
        onPoke={() => {
          if (!resolvedMiniProfile) return;
          setPokeTarget({ id: resolvedMiniProfile.id, username: resolvedMiniProfile.username, guildId });
        }}
        onChangePresence={changePresence}
        onUpdateStatus={updateCustomStatus}
        onOpenSettings={() => setDialog("settings")}
      />
      <CallLayer />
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
    <Modal open={!!state} onClose={onClose} title={state?.title ?? "Rename"} size="sm">
      <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Input aria-label="New name" placeholder="Name" value={name} onValueChange={setName} autoFocus />
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!name.trim()}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

const BAN_DELETE_RANGES = [
  { value: "0", label: "Don't delete any messages" },
  { value: "3600", label: "Previous 1 hour" },
  { value: "86400", label: "Previous 24 hours" },
  { value: "604800", label: "Previous 7 days" },
];

function BanMemberModal({
  target,
  guild,
  onDone,
  onClose,
}: {
  target: Member | null;
  guild: Guild | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [delSecs, setDelSecs] = useState("0");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target) {
      setReason("");
      setDelSecs("0");
    }
  }, [target]);

  async function submit() {
    if (!target || !guild || busy) return;
    setBusy(true);
    try {
      const qs = new URLSearchParams({ ban: "true" });
      if (reason.trim()) qs.set("reason", reason.trim());
      if (delSecs !== "0") qs.set("delete_message_secs", delSecs);
      const res = await api<{ deleted_messages?: number }>(`/guilds/${guild.id}/members/${target.id}?${qs.toString()}`, "DELETE");
      const n = res.deleted_messages ?? 0;
      toast(n > 0 ? `Banned ${target.username} and removed ${n} message(s)` : `Banned ${target.username}`);
      onDone();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!target && !!guild} onClose={onClose} title={target ? `Ban ${target.username}` : "Ban Member"} size="sm">
      <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="set-hint">They will be removed and prevented from rejoining this server until unbanned.</p>
        <div className="field">
          <label htmlFor="ban-reason-in">Reason (optional)</label>
          <Input
            id="ban-reason-in"
            placeholder="e.g. Repeated spam or rule violation"
            maxLength={200}
            value={reason}
            onValueChange={setReason}
            autoFocus
          />
        </div>
        <div className="field">
          <label>Delete Message History</label>
          <Select aria-label="Delete message history" value={delSecs} onValueChange={setDelSecs} items={BAN_DELETE_RANGES} />
        </div>
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={busy} icon={<Ban size={14} />}>
            Ban Member
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function GuildDialog({
  open,
  quota,
  onClose,
  onDone,
}: {
  open: boolean;
  quota: UserServerQuota | null;
  onClose: () => void;
  onDone: (g: Guild) => void;
}) {
  const [tab, setTab] = useState("create");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [tplCode, setTplCode] = useState("");
  const [tplPreview, setTplPreview] = useState<ServerTemplate | null>(null);
  const [tplServerName, setTplServerName] = useState("");
  const [loadingTpl, setLoadingTpl] = useState(false);
  const [busy, setBusy] = useState(false);

  const canCreate = quota ? quota.can_create_servers : true;
  const hubName = quota?.primary_guild_name || "the main server";

  useEffect(() => {
    if (open) {
      setTab(quota && !quota.can_create_servers ? "join" : "create");
    }
  }, [open, quota]);

  async function run(p: Promise<Guild>) {
    setBusy(true);
    try {
      onDone(await p);
      setName("");
      setCode("");
      setTplCode("");
      setTplPreview(null);
      setTplServerName("");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function previewTemplate() {
    if (!tplCode.trim() || loadingTpl) return;
    setLoadingTpl(true);
    setTplPreview(null);
    try {
      const t = await api<ServerTemplate>(`/templates/${encodeURIComponent(tplCode.trim())}`);
      setTplPreview(t);
      if (!tplServerName.trim()) setTplServerName(t.name);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setLoadingTpl(false);
    }
  }

  const quotaBanner = quota ? (
    quota.max_owned_servers < 0 ? (
      <div className="quota-banner">
        <Crown size={14} strokeWidth={2} />
        <span>
          {quota.is_instance_admin ? "Main Server Admin" : `Role in ${hubName}`} · Unlimited servers ({quota.owned_servers_count} owned)
        </span>
      </div>
    ) : quota.can_create_servers ? (
      <div className="quota-banner">
        <Shield size={14} strokeWidth={2} />
        <span>
          Server Quota: <b>{quota.owned_servers_count} / {quota.max_owned_servers}</b> owned (via {hubName})
        </span>
      </div>
    ) : (
      <div className="quota-banner blocked">
        <Lock size={14} strokeWidth={2} />
        <span>
          {quota.max_owned_servers === 0
            ? `Creating servers is restricted by roles in ${hubName}. You can still join servers using an invite code.`
            : `Server creation limit reached (${quota.owned_servers_count}/${quota.max_owned_servers}). Ask an admin in ${hubName} for a higher role.`}
        </span>
      </div>
    )
  ) : null;

  return (
    <Modal open={open} onClose={onClose} title="Add a Server" size="sm">
      <div className="modal-stack">
        <Segmented
          block
          aria-label="Create, join, or use template"
          items={[
            { value: "create", label: "Create" },
            { value: "join", label: "Join Code" },
            { value: "template", label: "Use Template" },
          ]}
          value={tab}
          onValueChange={setTab}
        />
        {tab === "create" ? (
          <form
            className="modal-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (canCreate && name.trim()) void run(api<Guild>("/guilds", "POST", { name: name.trim() }));
            }}
          >
            {quotaBanner}
            <div className="field">
              <label htmlFor="gname">Server name</label>
              <Input id="gname" placeholder="e.g. Squad, Gaming, Study" value={name} onValueChange={setName} disabled={!canCreate} autoFocus />
            </div>
            <Button type="submit" variant="primary" loading={busy} disabled={!canCreate || !name.trim()} block>
              {canCreate ? "Create Server" : "Creation Restricted"}
            </Button>
          </form>
        ) : tab === "join" ? (
          <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void run(api<Guild>("/guilds/join", "POST", { code: code.trim() })); }}>
            <div className="field">
              <label htmlFor="gcode">Invite code</label>
              <Input id="gcode" placeholder="e.g. a1b2c3d4" value={code} onValueChange={setCode} autoFocus />
            </div>
            <Button type="submit" variant="primary" loading={busy} disabled={!code.trim()} block>Join Server</Button>
          </form>
        ) : (
          <form
            className="modal-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (tplPreview && tplServerName.trim()) {
                if (canCreate) {
                  void run(api<Guild>(`/templates/${encodeURIComponent(tplPreview.code)}/apply`, "POST", { name: tplServerName.trim() }));
                }
              } else {
                void previewTemplate();
              }
            }}
          >
            {quotaBanner}
            <div className="field">
              <label htmlFor="tpl-code-in">Template code</label>
              <div className="srv-upload-row">
                <Input id="tpl-code-in" placeholder="e.g. tpl_ab12cd34ef" value={tplCode} onValueChange={setTplCode} autoFocus />
                <Button type="button" size="md" variant="secondary" loading={loadingTpl} disabled={!tplCode.trim()} onClick={() => void previewTemplate()}>
                  Load
                </Button>
              </div>
            </div>
            {tplPreview && (
              <>
                <div className="tpl-preview-box">
                  <b>{tplPreview.name}</b>
                  {tplPreview.description && <small>{tplPreview.description}</small>}
                  <small>
                    {tplPreview.summary.categories} categories · {tplPreview.summary.channels} channels · {tplPreview.summary.roles} roles
                  </small>
                  {tplPreview.summary.channel_names.length > 0 && (
                    <div className="tpl-chips">
                      {tplPreview.summary.channel_names.map((cn, idx) => (
                        <span key={idx} className="tpl-chip">{cn}</span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="field">
                  <label htmlFor="tpl-srv-name">New Server Name</label>
                  <Input id="tpl-srv-name" placeholder="Name for your new server" maxLength={64} value={tplServerName} onValueChange={setTplServerName} disabled={!canCreate} />
                </div>
                <Button type="submit" variant="primary" loading={busy} disabled={!canCreate || !tplServerName.trim()} block>
                  {canCreate ? "Create Server from Template" : "Creation Restricted"}
                </Button>
              </>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}

function ChannelDialog({
  open,
  guild,
  categories,
  defaultKind,
  defaultCategoryId,
  onClose,
  onDone,
}: {
  open: boolean;
  guild: Guild | null;
  categories: ChannelCategory[];
  defaultKind: "text" | "voice";
  defaultCategoryId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<string>(defaultKind);
  const [catId, setCatId] = useState<string>(defaultCategoryId);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setKind(defaultKind);
      setCatId(defaultCategoryId);
    }
  }, [defaultCategoryId, defaultKind, open]);

  async function create() {
    if (!guild || !name.trim()) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/channels`, "POST", {
        name: name.trim(),
        kind,
        category_id: catId || undefined,
      });
      setName("");
      onDone();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Create Channel" size="sm">
      <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Segmented
          block
          aria-label="Channel type"
          items={[{ value: "text", label: "# Text" }, { value: "voice", label: "Voice" }]}
          value={kind}
          onValueChange={setKind}
        />
        <div className="field">
          <label htmlFor="cname">Channel name</label>
          <Input id="cname" placeholder={kind === "text" ? "general-chat" : "Voice Lounge"} value={name} onValueChange={setName} autoFocus />
        </div>
        {categories.length > 0 && (
          <div className="field">
            <label>Category</label>
            <Select
              aria-label="Channel category"
              value={catId || "__none__"}
              onValueChange={(v) => setCatId(v === "__none__" ? "" : v)}
              items={[
                { value: "__none__", label: "Uncategorized" },
                ...categories.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </div>
        )}
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()} block>Create Channel</Button>
      </form>
    </Modal>
  );
}

import {
  ArrowRightLeft,
  Ban,
  BellRing,
  Bookmark,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Crown,
  FolderPlus,
  Globe,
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
  UserPlus,
  Users,
  Video,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useSort } from "../lib/sort";
import { useActivity } from "../lib/activity";
import {
  ackChannel,
  ackDm,
  ackGroup,
  ackGuild,
  api,
  type Channel,
  type ChannelCategory,
  type DmGroup,
  type DmMessage,
  fetchUnreads,
  type FriendsResponse,
  type GameActivity,
  gameIconUrl,
  type GroupMessage,
  type Guild,
  guildBannerUrl,
  type GuildEmoji,
  guildIconUrl,
  type GuildRole,
  type GuildSticker,
  type InstancePolicyResponse,
  type Member,
  type Message,
  nodeApi,
  type PresenceStatus,
  type ServerTemplate,
  type SoundboardClip,
  type ThreadInfo,
  type User,
  type UserServerQuota,
  type VoiceMember,
  type VoicePolicy,
} from "../lib/api";
import { callEngine, useCall } from "../lib/call";
import { e2eeManager } from "../lib/crypto/e2eeManager";
import { connectionStatus, on, onAnyNode, onStatus } from "../lib/events";
import { DEEP_LINK_EVENT, openValidatedLink, parseDeepLinkInvite } from "../lib/links";
import { mentionsUser } from "../lib/markdown";
import { inviteLink, nodeManager, parseInviteInput, useNodes } from "../lib/nodes";
import { loadNotificationPreferences, notificationMode, updateNotificationPreference, type NotificationPreference } from "../lib/notificationPreferences";
import { parseNotificationLink, pushEnabled, type NotificationLink } from "../lib/pwa";
import { hasPerm, PERM, PERM_ALL } from "../lib/permissions";
import { remote } from "../lib/remote";
import { actionIds, chord, describe, type Action } from "../lib/keybinds";
import { getSettings, updateSettings, useHotkeys } from "../lib/settings";
import { isDesktop, tauri } from "../lib/session";
import { notifyDesktop, playMessageSound, setDndMode, syncUnreadTitleAndBadge } from "../lib/sound";
import { toast } from "../lib/toast";
import { useVoice, voice } from "../lib/voice";
import { Avatar, GuildAvatars } from "./Avatar";
import { CallLayer } from "./CallLayer";
import { AccessPicker, type Target } from "./ChannelAccess";
import { CategoryDialog, ChannelSettingsModal } from "./ChannelSettingsModal";
import { ThreadPanel } from "./ChatPanels";
import { ChatView, DmView, GroupDmView, type MessageDestination, NotificationMessage, UploadLimit } from "./ChatView";
import { ErrorBoundary } from "./ErrorBoundary";
import { type CtxItem, openContextMenu, setContextMenuFallback } from "./ContextMenu";
import { E2eeSecurityModal } from "./E2eeSecurityModal";
import { joinRegions } from "../lib/voicePolicy";
import { InviteDialog, copyInvite } from "./InviteDialog";
import { LinkDirectory, lookupProfile } from "./InternalLinkCard";
import { copyInternalLink, parseInternalLink, profileLink, serverLink, type InternalLink } from "../lib/internalLinks";
import { MessageReferences } from "./MessageReferences";
import { ServerPreview } from "./ServerPreview";
import { FriendsPanel } from "./FriendsPanel";
import { MiniProfile, type MiniProfileData } from "./MiniProfile";
import { NodeManagerModal } from "./NodeManagerModal";
import { NotificationMenu } from "./NotificationMenu";
import { RemoteLayer } from "./RemoteLayer";
import { MemberRolesModal } from "./RolesModal";
import { ServerSettingsModal, type ServerSettingsTab } from "./ServerSettingsModal";
import { BotAppsPanel, type BotAppsTab, MusicMiniDock } from "./BotAppsPanel";
import { musicClient, useMusicDuckingSync } from "../lib/music";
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
import { LiveBadge } from "./LiveBadge";
import { CameraControlsPopover, StreamControlsPopover } from "./MediaPopovers";
import { NetworkStatus } from "./NetworkStatus";
import { type VoiceModPayload, VoiceView } from "./VoiceView";
import { Button, ConfirmDialog, DropdownMenu, Input, type MenuItem, Modal, Segmented, Select, Switch } from "./ui";

const EMPTY_FRIENDS: FriendsResponse = { friends: [], incoming: [], outgoing: [], blocked: [] };

function mentionsAccount(message: Message, user: User) {
  if (message.encryption_version === 1) return false;
  return message.mentions_everyone || (message.mentioned_user_ids?.includes(user.id) ?? mentionsUser(message.content, user.username));
}

type ConfirmState = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  run: () => Promise<void>;
} | null;

type RenameState = {
  allowReset?: boolean;
  maxLength?: number;
  title: string;
  initial: string;
  save: (name: string) => Promise<void>;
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
  const [guildsReady, setGuildsReady] = useState(false);
  const [preview, setPreview] = useState<{ guild: Guild; anchor: HTMLElement } | null>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const hidePreview = useCallback(() => {
    window.clearTimeout(previewTimer.current);
    setPreview(null);
  }, []);
  const showPreview = (guild: Guild, anchor: HTMLElement) => {
    hidePreview();
    previewTimer.current = window.setTimeout(() => setPreview({ guild, anchor }), 260);
  };
  useEffect(() => {
    window.addEventListener("blur", hidePreview);
    return () => {
      window.clearTimeout(previewTimer.current);
      window.removeEventListener("blur", hidePreview);
    };
  }, [hidePreview]);
  const [guildOrder, setGuildOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`tiscord.guild_order.${user.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const [section, setSection] = useState<"home" | "guild">(localStorage.getItem("tiscord.guild") ? "guild" : "home");
  const [guildId, setGuildId] = useState<string | null>(localStorage.getItem("tiscord.guild"));
  const [channels, setChannels] = useState<Channel[]>([]);
  const [categories, setCategories] = useState<ChannelCategory[]>([]);
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});
  const [roster, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<GuildRole[]>([]);
  const [emojis, setEmojis] = useState<GuildEmoji[]>([]);
  const [stickers, setStickers] = useState<GuildSticker[]>([]);
  const [sounds, setSounds] = useState<SoundboardClip[]>([]);
  const [textId, setTextId] = useState<string | null>(null);
  const [dmPeer, setDmPeer] = useState<User | null>(null);
  const [dmGroups, setDmGroups] = useState<DmGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [homeTab, setHomeTab] = useState<"friends" | "dm" | "group">("friends");
  const [guildView, setGuildView] = useState<"chat" | "voice">("chat");
  const [voiceChatOpen, setVoiceChatOpen] = useState(false);
  const [showMembers, setShowMembers] = useState(() => !window.matchMedia("(max-width: 960px)").matches);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 960px)");
    const change = () => setShowMembers(!narrow.matches);
    narrow.addEventListener("change", change);
    return () => narrow.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (window.matchMedia("(max-width: 960px)").matches) setShowMembers(false);
  }, [textId, guildId]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [activeThread, setActiveThread] = useState<ThreadInfo | null>(null);
  const [mobileNav, setMobileNav] = useState(false);
  useEffect(() => {
    if (!mobileNav) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setMobileNav(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileNav]);

  const [presence, setPresence] = useState<VoiceMember[]>([]);
  const [friends, setFriends] = useState<FriendsResponse>(EMPTY_FRIENDS);
  const [scopedPolicy, setScopedPolicy] = useState<{ nodeId: string | null; policy: InstancePolicyResponse } | null>(null);
  const [unreadChannels, setUnreadChannels] = useState<Record<string, number>>({});
  const [mentionChannels, setMentionChannels] = useState<Record<string, number>>({});
  const [unreadDms, setUnreadDms] = useState<Record<string, number>>({});
  const [unreadGroups, setUnreadGroups] = useState<Record<string, number>>({});

  const [inviteTarget, setInviteTarget] = useState<{ channel?: Channel } | null>(null);
  const [inviteInput, setInviteInput] = useState("");
  const [destination, setDestination] = useState<{ guildId: string; channelId: string; asText?: boolean; message?: string } | null>(null);
  const [notification, setNotification] = useState<NotificationLink | null>(() => parseNotificationLink(new URL(location.href)));
  const [notificationMessage, setNotificationMessage] = useState<MessageDestination | null>(null);
  const [loadedGuild, setLoadedGuild] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "guild" | "channel" | "category" | "settings" | "editProfile" | "nodes" | "security" | "createGroup" | "addGroupMember">(null);
  const { nodes, activeNodeId } = useNodes();
  const instancePolicy = scopedPolicy?.nodeId === activeNodeId ? scopedPolicy.policy : null;

  useEffect(() => {
    for (const node of nodeManager.getSnapshot().nodes) {
      if (node.token) void loadNotificationPreferences(node.id).catch(() => {});
    }
    return onAnyNode("open", (_, nodeId) => { void loadNotificationPreferences(nodeId).catch(() => {}); });
  }, []);

  useEffect(() => onAnyNode("notifications.updated", (data: NotificationPreference, nodeId) => {
    updateNotificationPreference(nodeId, data);
  }), []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const receive = (event: MessageEvent) => {
      if (event.data?.type !== "notification-open" || typeof event.data.url !== "string") return;
      try { setNotification(parseNotificationLink(new URL(event.data.url))); } catch { /* Invalid URL */ }
    };
    navigator.serviceWorker.addEventListener("message", receive);
    return () => navigator.serviceWorker.removeEventListener("message", receive);
  }, []);
  const activeNode = nodes.find((n) => n.id === activeNodeId) ?? nodes[0] ?? null;

  // Ensure local PQ-E2EE identity exists and device X-Wing keys are registered on every authenticated node.
  useEffect(() => {
    void e2eeManager.ensureIdentity().then(() => {
      for (const n of nodeManager.getSnapshot().nodes) {
        if (n.token && n.user && n.status !== "offline" && n.status !== "idle")
          void e2eeManager.ensureDeviceRegistered(n.id, n.user.id).catch(err => {
            if (n.id === activeNodeId) toast(String(err), "error");
          });
      }
    }).catch((err) => toast(String(err), "error"));
  }, [nodes.length, activeNodeId]);
  useEffect(() => {
    const url = new URL(location.href);
    if (!url.searchParams.get("invite")) return;
    setInviteInput(url.href);
    setDialog("guild");
    url.searchParams.delete("invite");
    url.searchParams.delete("channel");
    url.hash = "";
    history.replaceState(history.state, "", url);
  }, []);

  // D02: Handle cold-start and warm tiscord://join?code=... deep links with deduplication.
  useEffect(() => {
    let lastHandled = "";
    let lastAt = 0;
    const handleDeepLink = (raw: string) => {
      const parsed = parseDeepLinkInvite(raw);
      if (!parsed) return;
      const nowMs = Date.now();
      if (parsed.raw === lastHandled && nowMs - lastAt < 2000) return;
      lastHandled = parsed.raw;
      lastAt = nowMs;
      setInviteInput(parsed.raw);
      setDialog("guild");
    };
    const onDom = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (typeof detail === "string") handleDeepLink(detail);
    };
    window.addEventListener(DEEP_LINK_EVENT, onDom);
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    const bridge = tauri();
    if (bridge) {
      void bridge.core.invoke<string | null>("take_pending_deep_link").then((link) => {
        if (!cancelled && link) handleDeepLink(link);
      }).catch(() => {});
      void bridge.event.listen("deep-link", (e) => {
        if (!cancelled && typeof e.payload === "string") handleDeepLink(e.payload);
      }).then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      }).catch(() => {});
    }
    return () => {
      cancelled = true;
      window.removeEventListener(DEEP_LINK_EVENT, onDom);
      unlisten?.();
    };
  }, []);

  const [serverSettingsTab, setServerSettingsTab] = useState<ServerSettingsTab | null>(null);
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null);
  const [assignRolesFor, setAssignRolesFor] = useState<Member | null>(null);
  const [banTarget, setBanTarget] = useState<Member | null>(null);
  const [channelDefaultKind, setChannelDefaultKind] = useState<"text" | "voice">("text");
  const [channelDefaultCat, setChannelDefaultCat] = useState<string>("");
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [rename, setRename] = useState<RenameState>(null);
  useEffect(() => setRename(null), [guildId]);
  const [miniProfile, setMiniProfile] = useState<MiniProfileData | null>(null);
  const [pokeTarget, setPokeTarget] = useState<{ id: string; username: string; guildId?: string | null } | null>(null);
  const regionRequest = useRef(0);
  const [regionPicker, setRegionPicker] = useState<{
    channel: Channel; password?: string; watch?: string; policy: VoicePolicy; node: string;
  } | null>(null);
  const [pwChannel, setPwChannel] = useState<{ channel: Channel; watch?: string } | null>(null);
  const [soundboardOpen, setSoundboardOpen] = useState(false);
  const [botAppsTab, setBotAppsTab] = useState<BotAppsTab | null>(null);
  const [whisperOpen, setWhisperOpen] = useState(false);
  const [streamPickerOpen, setStreamPickerOpen] = useState(false);
  const [camMenuAnchor, setCamMenuAnchor] = useState<HTMLElement | null>(null);
  const [streamMenuAnchor, setStreamMenuAnchor] = useState<HTMLElement | null>(null);
  useMusicDuckingSync();

  const v = useVoice();
  const callSnap = useCall();
  const hotkeys = useHotkeys();
  const globalSyncedActionsRef = useRef<Set<Action>>(new Set());
  const shortcutHint = (action: Action) => hotkeys[action] ? " (" + describe(hotkeys[action]) + ")" : "";
  // D07: Register configured global shortcuts at desktop startup and whenever hotkeys change.
  useEffect(() => {
    const bridge = tauri();
    if (!bridge) return;
    let cancelled = false;
    void bridge.core
      .invoke<string[]>("global_hotkeys_sync", { bindings: hotkeys })
      .then((failed) => {
        if (cancelled) return;
        const failedSet = new Set((failed ?? []).map((f) => f.split(":")[0]));
        const synced = new Set<Action>();
        for (const id of actionIds) {
          if (hotkeys[id] && !failedSet.has(id)) synced.add(id);
        }
        globalSyncedActionsRef.current = synced;
      })
      .catch(() => {
        if (!cancelled) globalSyncedActionsRef.current = new Set();
      });
    return () => { cancelled = true; };
  }, [hotkeys]);

  useEffect(() => {
    function hotkey(e: KeyboardEvent) {
      if (e.repeat || e.isComposing || e.defaultPrevented) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.target instanceof HTMLElement &&
        (e.target.closest("input,textarea,select,[contenteditable=true]") ||
          (e.target.closest("button") && ["Space", "Enter"].includes(e.code)))) return;
      const keys = getSettings().hotkeys;
      const pressed = chord(e, e.code);
      const action = actionIds.find(id => keys[id] && keys[id] === pressed);
      if (!action) return;
      // Avoid double-firing when Tauri's OS-level global shortcut already handles this action.
      if (tauri() && globalSyncedActionsRef.current.has(action)) return;
      const direct = callEngine.getSnapshot().active;
      if ((!direct && !voice.getSnapshot().channel) || document.querySelector('.ui-backdrop, .lightbox, .mini-profile, [role="menu"]')) return;
      switch (action) {
        case "mute": void voice.toggleMute(); break;
        case "deafen": void voice.toggleDeafen(); break;
        case "camera": void (direct ? callEngine.toggleCamera() : voice.toggleCamera()); break;
        case "leave": void (direct ? callEngine.end() : voice.leave()); break;
        default: return;
      }
      e.preventDefault();
    }
    window.addEventListener("keydown", hotkey);
    return () => window.removeEventListener("keydown", hotkey);
  }, []);
  const act = useActivity();
  const conn = useSyncExternalStore(onStatus, connectionStatus);

  const guild = guilds.find((g) => g.id === guildId) ?? null;
  useEffect(() => {
    musicClient.attachGuild(guild && !guild.is_encrypted ? guild.id : null);
  }, [guild?.id, guild?.is_encrypted]);
  useEffect(() => {
    regionRequest.current++;
    setRegionPicker(null);
  }, [guildId, guild?._nodeId]);
  const textChannels = channels.filter((c) => c.kind === "text");
  const voiceChannels = channels.filter((c) => c.kind === "voice");
  const textChannel = channels.find((c) => c.id === textId) ?? textChannels[0] ?? null;
  const myMember = roster.find((m) => m.id === user.id);
  const myRole = myMember?.role ?? (guild?.owner_id === user.id ? "owner" : "member");
  const myPerms = myMember?.permissions ?? (guild?.owner_id === user.id ? PERM_ALL : 0);
  const editableGuild = !!guild;
  const canManageServer = editableGuild && hasPerm(myPerms, PERM.MANAGE_SERVER);
  const canListMembers = !guild?.hide_members || hasPerm(myPerms, PERM.MANAGE_SERVER);
  // Drop cached names from mentions and search immediately, even during a slow refresh.
  const members = useMemo(() => canListMembers ? roster : myMember ? [myMember] : [],
    [canListMembers, roster, myMember]);
  const guildAvatars = useMemo(() => new Map(members.flatMap(member => member.guild_avatar_key
    ? [[member.id, member.guild_avatar_key] as const] : [])), [members]);
  function applyGuildAvatar(id: string, userId: string, key: string | null) {
    if (loadedGuild !== id) return;
    setMembers(prev => prev.map(member => member.id === userId ? { ...member, guild_avatar_key: key } : member));
  }
  const receiveGuildAvatar = useEffectEvent((event: { guild_id: string; user_id: string; guild_avatar_key: string | null }) => {
    applyGuildAvatar(event.guild_id, event.user_id, event.guild_avatar_key);
  });
  useEffect(() => on("guild.avatar", event => receiveGuildAvatar(event)), []);
  const canManageRoles = editableGuild && hasPerm(myPerms, PERM.MANAGE_ROLES);
  const canManageChannels = editableGuild && hasPerm(myPerms, PERM.MANAGE_CHANNELS);
  const canManageMessages = hasPerm(myPerms, PERM.MANAGE_MESSAGES);
  const canKickPerm = editableGuild && hasPerm(myPerms, PERM.KICK_MEMBERS);
  const canBanPerm = editableGuild && hasPerm(myPerms, PERM.BAN_MEMBERS);
  const canVoiceMute = editableGuild && hasPerm(myPerms, PERM.VOICE_MUTE_MEMBERS);
  const canVoiceDeafen = editableGuild && hasPerm(myPerms, PERM.VOICE_DEAFEN_MEMBERS);
  const canVoiceMove = editableGuild && hasPerm(myPerms, PERM.VOICE_MOVE_MEMBERS);
  const canUseSoundboard = hasPerm(myPerms, PERM.USE_SOUNDBOARD);
  const canPokeGuild = hasPerm(myPerms, PERM.POKE_MEMBERS);
  const canCreateInvites = editableGuild && hasPerm(myPerms, PERM.CREATE_INVITES);
  const canManageExpressions = editableGuild && hasPerm(myPerms, PERM.MANAGE_EXPRESSIONS);
  const canViewAudit = editableGuild && hasPerm(myPerms, PERM.VIEW_AUDIT_LOG);
  const canOpenSecurity = editableGuild && (canManageServer || guild.owner_id === user.id);
  const canNickname = editableGuild && hasPerm(myPerms, PERM.MANAGE_NICKNAMES);
  const canOpenServerSettings =
    (canListMembers && (canNickname || canBanPerm || canKickPerm)) ||
    canManageServer ||
    canManageRoles ||
    canCreateInvites ||
    canManageExpressions ||
    canViewAudit ||
    canOpenSecurity;

  const memberRank = (m: Member) =>
    m.role === "owner" ? Number.MAX_SAFE_INTEGER : m.role === "admin" ? 1_000_000 : Math.max(0, ...(m.roles ?? []).map((r) => r.position));
  const myRank = myMember ? memberRank(myMember) : guild?.owner_id === user.id ? Number.MAX_SAFE_INTEGER : 0;
  const canActOn = (m: Member) => !!guild && (m.id === user.id || myRank === Number.MAX_SAFE_INTEGER || memberRank(m) < myRank);

  const loadGuilds = useCallback(async () => {
    const allNodes = nodeManager.getSnapshot().nodes.filter((n) => Boolean(n.token));
    if (allNodes.length === 0) {
      const gs = await api<Guild[]>("/guilds");
      setGuilds(gs);
      setGuildsReady(true);
      if (gs.length === 0) {
        setGuildId(null);
        setSection("home");
      } else {
        setGuildId((cur) => (gs.some((g) => g.id === cur) ? cur : gs[0].id));
      }
      return;
    }

    const perNode = await Promise.all(
      allNodes.map(async (n) => {
        if (n.status === "offline" || n.status === "idle") return n.cachedGuilds.map(g => ({ ...g, _nodeId: n.id }));
        try {
          const gs = await nodeApi<Guild[]>(n.id, "/guilds");
          nodeManager.setCachedGuilds(n.id, gs);
          e2eeManager.observeGuilds(n.id, gs);
          return gs.map((g) => ({ ...g, _nodeId: n.id }));
        } catch {
          // Keep cached guilds visible (dimmed) when this node is offline during a blackout!
          return n.cachedGuilds.map((g) => ({ ...g, _nodeId: n.id }));
        }
      }),
    );

    const combined = perNode.flat();
    setGuilds(combined);
    setGuildsReady(true);
    if (combined.length === 0) {
      setGuildId(null);
      setSection("home");
    } else {
      const curNodeId = nodeManager.getActiveNodeId();
      setGuildId((cur) => {
        if (cur && combined.some((g) => g.id === cur)) {
          const found = combined.find((g) => g.id === cur)!;
          const foundNode = nodeManager.getNode(found._nodeId);
          if (foundNode && foundNode.status !== "offline") return cur;
        }
        const preferred =
          combined.find((g) => g._nodeId === curNodeId && nodeManager.getNode(g._nodeId)?.status !== "offline") ??
          combined.find((g) => nodeManager.getNode(g._nodeId)?.status !== "offline") ??
          combined[0];
        if (preferred?._nodeId && preferred._nodeId !== curNodeId) {
          nodeManager.setActiveNode(preferred._nodeId);
        }
        return preferred?.id ?? null;
      });
    }
  }, []);

  const friendsRequest = useRef(0);
  const loadFriends = useCallback(() => {
    const request = ++friendsRequest.current;
    const nodeId = nodeManager.getActiveNodeId();
    api<FriendsResponse>("/friends").then(data => {
      if (request === friendsRequest.current && nodeId === nodeManager.getActiveNodeId()) setFriends(data);
    }).catch(() => {});
  }, []);

  const getFriend = useEffectEvent((id: string) => friends.friends.find(f => f.id === id));
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      timer ??= window.setTimeout(() => { timer = undefined; loadFriends(); }, 180);
    };
    const off = [
      on("voice.state", (d: VoiceMember & { joined: boolean }) => {
        const f = getFriend(d.user_id);
        if (!f?.online) return;
        if (!d.joined || f.voice?.channel_id !== d.channel_id || f.voice?.sharing !== d.sharing) refresh();
      }),
      on("presence.update", d => {
        const f = getFriend(d.user_id);
        if (d.online && f && !f.online) refresh();
      }),
      ...["guild.updated", "guild.roles_updated", "guild.member_role", "guild.channel_updated",
        "guild.channel_deleted", "guild.member_left", "guild.deleted", "guild.channels_updated"].map(t => on(t, refresh)),
    ];
    return () => {
      window.clearTimeout(timer);
      off.forEach(unsubscribe => unsubscribe());
    };
  }, [activeNodeId, loadFriends]);

  const loadGroups = useCallback(() => {
    api<DmGroup[]>("/groups").then(setDmGroups).catch(() => {});
  }, []);

  const loadInstancePolicy = useCallback(() => {
    const nodeId = nodeManager.getActiveNodeId();
    api<InstancePolicyResponse>("/instance/policy").then(policy => {
      // An interrupted response must not replace the last usable policy.
      if (policy?.settings && policy.quota && nodeId === nodeManager.getActiveNodeId()) {
        setScopedPolicy({ nodeId, policy });
      }
    }).catch(() => {});
  }, []);

  const loadUnreads = useCallback(() => {
    fetchUnreads()
      .then((snap) => {
        const chU: Record<string, number> = {};
        const chM: Record<string, number> = {};
        for (const [cid, ent] of Object.entries(snap.channels ?? {})) {
          if (ent.unread > 0) chU[cid] = ent.unread;
          if (ent.mentions > 0) chM[cid] = ent.mentions;
        }
        const dmU: Record<string, number> = {};
        for (const [pid, ent] of Object.entries(snap.dms ?? {})) {
          if (ent.unread > 0) dmU[pid] = ent.unread;
        }
        const grpU: Record<string, number> = {};
        for (const [gid, ent] of Object.entries(snap.groups ?? {})) {
          if (ent.unread > 0) grpU[gid] = ent.unread;
        }
        setUnreadChannels(chU);
        setMentionChannels(chM);
        setUnreadDms(dmU);
        setUnreadGroups(grpU);
      })
      .catch(() => {});
  }, []);

  const channelRequest = useRef(0);
  const loadChannels = useCallback(async (id: string) => {
    const request = ++channelRequest.current;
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
    if (request !== channelRequest.current) return;
    setLoadedGuild(id);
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
    loadGroups();
    loadInstancePolicy();
    loadUnreads();
  }, [loadGuilds, loadFriends, loadGroups, loadInstancePolicy, loadUnreads]);

  useEffect(() => {
    setDndMode(user.presence_status === "dnd");
  }, [user.presence_status]);

  useEffect(() => {
    if (guild) {
      voice.configureAfk(guild.id, guild.afk_channel_id ?? null, guild.afk_timeout_secs ?? 300);
    }
  }, [guild?.id, guild?.afk_channel_id, guild?.afk_timeout_secs]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    ++channelRequest.current;
    setLoadedGuild(null);
    setInviteTarget(null);
    setChannels([]);
    setMembers([]);
    setCategories([]);
    setPresence([]);
    if (guildId && guild) {
      localStorage.setItem("tiscord.guild", guildId);
      setTextId(null);
      setPinsOpen(false);
      setActiveThread(null);
      loadChannels(guildId).catch((e) => toast(e.message, "error"));
    } else if (!guildId) {
      localStorage.removeItem("tiscord.guild");
      setRoles([]);
      setEmojis([]);
      setStickers([]);
      setSounds([]);
      setPinsOpen(false);
      setActiveThread(null);
    }
  }, [guildId, guild?.id, loadChannels]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reload node-scoped Home data (friends, group DMs & instance policy) when user switches active node.
  useEffect(() => {
    setFriends(EMPTY_FRIENDS);
    loadFriends();
    loadGroups();
    loadInstancePolicy();
    loadUnreads();
  }, [activeNodeId, loadFriends, loadGroups, loadInstancePolicy, loadUnreads]);

  useEffect(
    () =>
      onAnyNode("open", (_d, openedNodeId) => {
        void loadGuilds().catch(() => {});
        if (openedNodeId === nodeManager.getActiveNodeId()) {
          loadFriends();
          loadGroups();
          loadInstancePolicy();
          loadUnreads();
          if (guildId) loadChannels(guildId).catch(() => {});
        }
      }),
    [guildId, loadFriends, loadGroups, loadInstancePolicy, loadGuilds, loadChannels, loadUnreads],
  );

  // Inactive nodes stay connected, but their events never reach the active view's handlers.
  useEffect(() => {
    function notifyOtherNode(kind: "friend" | "group" | "dm" | "mention" | "channel", nodeId: string, from: string | null, title: string, body: string, scopeEnabled = false) {
      if (nodeId === nodeManager.getActiveNodeId()) return;
      const node = nodeManager.getNode(nodeId);
      if (!node?.user || node.user.id === from || node.user.presence_status === "dnd") return;
      if (!voice.getSnapshot().deafened) playMessageSound(kind);
      if (kind === "friend" || !pushEnabled(nodeId, node.user.id)) {
        notifyDesktop(nodeManager.nodeDisplayName(node) + " · " + title, body, undefined, kind, scopeEnabled);
      }
    }
    const off = [
      onAnyNode("friend.request", (_, id) => notifyOtherNode("friend", id, null, "Friend request", "You received a new friend request")),
      onAnyNode("dm.message", (m: DmMessage, id) => {
        if (notificationMode(id, "dm", m.sender_id) === "mute") return;
        notifyOtherNode("dm", id, m.sender_id, "Message from " + m.sender,
          m.encryption_version === 1 ? "Encrypted message" : m.content || "Sent an attachment");
      }),
      onAnyNode("group.message", (m: GroupMessage, id) => {
        const mode = notificationMode(id, "group", m.group_id);
        const me = nodeManager.getNode(id)?.user;
        if (mode === "mute" || (mode === "mentions" && (!me || m.encryption_version === 1 || !mentionsUser(m.content, me.username)))) return;
        notifyOtherNode("group", id, m.author_id, "Group message from " + m.author,
          m.encryption_version === 1 ? "Encrypted message" : m.content || "Sent an attachment", mode !== "inherit");
      }),
      onAnyNode("message", (m: Message, id) => {
        if (id === nodeManager.getActiveNodeId()) return;
        const me = nodeManager.getNode(id)?.user;
        if (!me) return;
        const mode = notificationMode(id, "channel", m.channel_id, m.guild_id);
        const mentioned = mentionsAccount(m, me);
        if (mode === "mute" || (!mentioned && mode !== "all")) return;
        notifyOtherNode(mentioned ? "mention" : "channel", id, m.author_id,
          mentioned ? m.author + " mentioned you" : "Channel message from " + m.author,
          m.encryption_version === 1 ? "Encrypted message" : m.content || "Sent an attachment", mode !== "inherit");
      }),
    ];
    return () => off.forEach(unsubscribe => unsubscribe());
  }, []);

  useEffect(
    () =>
      on("unread.ack", () => { void loadUnreads(); }),
    [loadUnreads],
  );

  useEffect(
    () =>
      on("group.created", (g: DmGroup) => {
        setDmGroups((prev) => (prev.some((x) => x.id === g.id) ? prev.map((x) => (x.id === g.id ? g : x)) : [g, ...prev]));
      }),
    [],
  );
  useEffect(
    () =>
      on("group.updated", (g: DmGroup) => {
        setDmGroups((prev) => prev.map((x) => (x.id === g.id ? g : x)));
      }),
    [],
  );
  useEffect(
    () =>
      on("group.deleted", (d: { id: string; kicked?: boolean }) => {
        setDmGroups((prev) => prev.filter((x) => x.id !== d.id));
        if (activeGroupId === d.id) {
          setActiveGroupId(null);
          if (homeTab === "group") setHomeTab("friends");
        }
        if (d.kicked) toast("You were removed from a group DM", "error");
      }),
    [activeGroupId, homeTab],
  );
  useEffect(
    () =>
      on("group.message", (m: GroupMessage) => {
        setDmGroups((prev) =>
          prev.map((g) => (g.id === m.group_id ? { ...g, last_message_at: Math.max(g.last_message_at, m.created_at) } : g)),
        );
        if (m.author_id === user.id) return;
        const viewing = !document.hidden && document.hasFocus() && section === "home" && homeTab === "group" && activeGroupId === m.group_id;
        if (viewing) {
          void ackGroup(m.group_id, m.id).catch(() => {});
          return;
        }
        setUnreadGroups((prev) => ({ ...prev, [m.group_id]: (prev[m.group_id] ?? 0) + 1 }));
        const mode = notificationMode(activeNodeId ?? "", "group", m.group_id);
        if (mode === "mute" || (mode === "mentions" && (m.encryption_version === 1 || !mentionsUser(m.content, user.username)))) return;
        if (!v.deafened) playMessageSound("group");
        const isEnc = (m.encryption_version ?? 0) === 1;
        if (!pushEnabled(activeNodeId, user.id)) notifyDesktop(
          `Group message from ${m.author}`,
          isEnc ? "🔒 Post-Quantum Encrypted Message" : m.content || "Sent an attachment", undefined, "group", mode !== "inherit",
        );
      }),
    [activeGroupId, activeNodeId, homeTab, section, user.id, user.username, v.deafened],
  );

  useEffect(
    () =>
      on("friend.request", () => {
        loadFriends();
        if (!v.deafened) playMessageSound("friend");
        notifyDesktop("Tiscord — Friend Request", "You received a new friend request", undefined, "friend");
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
        setMembers((prev) => prev.map((m) => (m.id === d.user_id && m.online ? { ...m, activity: d.activity } : m)));
        setFriends((prev) => ({
          ...prev,
          friends: prev.friends.map((f) => (f.id === d.user_id && f.online ? { ...f, activity: d.activity } : f)),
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
        ...(canListMembers && section === "guild" ? [{
          label: showMembers ? "Hide Members List" : "Show Members List",
          icon: <Users size={14} strokeWidth={1.8} />,
          onSelect: () => setShowMembers((m) => !m),
        }] : []),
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
  }, [showMembers, canListMembers, section]);

  useEffect(
    () =>
      on("presence.update", (d: { user_id: string; online: boolean; presence_status?: PresenceStatus }) => {
        if (d.user_id === user.id && d.presence_status) {
          onUserUpdate({ presence_status: d.presence_status });
        }
        setFriends((prev) => ({
          ...prev,
          friends: prev.friends.map((f) =>
            f.id === d.user_id ? { ...f, ...(!d.online && { voice: null, activity: null }), online: d.online, presence_status: d.presence_status ?? (d.online ? "online" : "offline") } : f,
          ),
        }));
        setMembers((prev) =>
          prev.map((m) =>
            m.id === d.user_id ? { ...m, ...(!d.online && { activity: null }), online: d.online, presence_status: d.presence_status ?? (d.online ? "online" : "offline") } : m,
          ),
        );
      }),
    [onUserUpdate, user.id],
  );

  useEffect(
    () =>
      on("guild.updated", (g: Guild) => {
        setGuilds((prev) => prev.map(x => x.id === g.id
          ? { ...x, ...g, invite_code: x.invite_code ? g.invite_code : "" }
          : x));
        if (g.id === guildId && g.hide_members !== guild?.hide_members) {
          loadChannels(g.id).catch(() => {});
        }
        loadInstancePolicy();
      }),
    [loadInstancePolicy, guildId, guild?.hide_members, loadChannels],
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
          setEditingChannel(prev => prev?.id === d.id ? null : prev);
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
      on("guild.nickname", (d: { guild_id: string; user_id: string; nickname: string | null }) => {
        if (d.guild_id === guildId) setMembers(prev => prev.map(m => m.id === d.user_id ? { ...m, nickname: d.nickname } : m));
      }),
    [guildId],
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
      on("guild.roles_updated", (d: { guild_id: string; user_id?: string }) => {
        if (d.guild_id === guildId) loadChannels(guildId).catch(() => {});
        if (!d.user_id || d.user_id === user.id) void loadGuilds().catch(() => {});
        loadInstancePolicy();
      }),
    [guildId, loadChannels, loadGuilds, loadInstancePolicy, user.id],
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
        const isEnc = (m.encryption_version ?? 0) === 1;
        const mentioned = mentionsAccount(m, user);
        const viewing =
          section === "guild" &&
          ((guildView === "chat" && textChannel?.id === m.channel_id) ||
            (guildView === "voice" && voiceChatOpen && v.channel?.id === m.channel_id));
        if (viewing) {
          void ackChannel(m.channel_id, m.id).catch(() => {});
        } else {
          setUnreadChannels((prev) => ({ ...prev, [m.channel_id]: (prev[m.channel_id] ?? 0) + 1 }));
          if (mentioned) {
            setMentionChannels((prev) => ({ ...prev, [m.channel_id]: (prev[m.channel_id] ?? 0) + 1 }));
          }
        }
        const mode = notificationMode(activeNodeId ?? "", "channel", m.channel_id, m.guild_id ?? guildId ?? undefined);
        if (mode === "mute" || (mode === "mentions" && !mentioned)) return;
        const viaPush = pushEnabled(activeNodeId, user.id);
        if (mentioned) {
          if (!v.deafened) playMessageSound("mention");
          if (!viaPush) notifyDesktop(`${m.author} mentioned you`, m.content || "Sent an attachment", undefined, "mention", mode !== "inherit");
        } else if ((mode === "all" && !viewing) || document.hidden || !document.hasFocus()) {
          if (!v.deafened) playMessageSound("channel");
          if (!viaPush) notifyDesktop(`Channel message from ${m.author}`, isEnc ? "Encrypted message" : m.content || "Sent an attachment", undefined, "channel", mode === "all");
        }
      }),
    [activeNodeId, guildId, guildView, section, textChannel?.id, user.id, user.username, v.channel?.id, v.deafened, voiceChatOpen],
  );

  useEffect(
    () =>
      on("dm.message", (m: DmMessage) => {
        if (m.sender_id === user.id) return;
        const isEnc = (m.encryption_version ?? 0) === 1;
        const viewing = section === "home" && homeTab === "dm" && dmPeer?.id === m.sender_id;
        const mode = notificationMode(activeNodeId ?? "", "dm", m.sender_id);
        const muted = mode === "mute";
        if (!muted && !v.deafened && (!viewing || document.hidden || !document.hasFocus())) {
          playMessageSound();
        }
        if (!muted && !pushEnabled(activeNodeId, user.id)) notifyDesktop(
          `Message from ${m.sender}`,
          isEnc ? "🔒 Post-Quantum Encrypted Message" : m.content || "Sent an attachment",
          () => {
            openDm({ id: m.sender_id, username: m.sender });
          },
          "dm", mode === "all",
        );
        if (viewing) {
          void ackDm(m.sender_id, m.id).catch(() => {});
          return;
        }
        setUnreadDms((prev) => ({ ...prev, [m.sender_id]: (prev[m.sender_id] ?? 0) + 1 }));
        if (!muted) toast(isEnc ? `New encrypted message from ${m.sender}` : `New message from ${m.sender}`);
      }),
    [activeNodeId, dmPeer?.id, homeTab, section, user.id, v.deafened],
  );

  useEffect(() => {
    const activeCid =
      section === "guild"
        ? guildView === "chat"
          ? textChannel?.id
          : voiceChatOpen
            ? v.channel?.id
            : null
        : null;
    if (!activeCid) return;
    if (unreadChannels[activeCid] || mentionChannels[activeCid]) {
      setUnreadChannels((prev) => {
        if (!prev[activeCid]) return prev;
        const next = { ...prev };
        delete next[activeCid];
        return next;
      });
      setMentionChannels((prev) => {
        if (!prev[activeCid]) return prev;
        const next = { ...prev };
        delete next[activeCid];
        return next;
      });
      void ackChannel(activeCid).catch(() => {});
    }
  }, [guildView, mentionChannels, section, textChannel?.id, unreadChannels, v.channel?.id, voiceChatOpen]);

  useEffect(
    () =>
      on("voice.track_rejected", (d: { reason?: string }) => {
        toast(d.reason || "Video stream exceeds maximum resolution", "error");
      }),
    [],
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
    async (statusText: string) => {
      try {
        const res = await api<User>("/me", "PATCH", { status_text: statusText });
        onUserUpdate({ status_text: res.status_text ?? null });
        toast(res.status_text ? "Status updated" : "Status cleared");
        return true;
      } catch (e) {
        toast((e as Error).message, "error");
        return false;
      }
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

  function selectGuild(id: string, explicitNodeId?: string) {
    const target = guilds.find((g) => g.id === id);
    const targetNodeId = explicitNodeId ?? target?._nodeId;
    if (targetNodeId) {
      const targetNode = nodeManager.getNode(targetNodeId);
      if (targetNode && targetNode.status === "offline") {
        toast(`Node "${nodeManager.nodeDisplayName(targetNode)}" is currently offline — your other nodes remain active`, "error");
        return;
      }
      if (targetNode && targetNode.id !== nodeManager.getActiveNodeId()) {
        nodeManager.setActiveNode(targetNode.id);
      }
    }
    setDestination(null);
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
    setMentionChannels((prev) => {
      if (!prev[c.id]) return prev;
      const next = { ...prev };
      delete next[c.id];
      return next;
    });
    void ackChannel(c.id).catch(() => {});
  }

  function openVoice(c: Channel, password?: string, watch?: string, backendId?: string) {
    const request = ++regionRequest.current;
    if (c.has_password && !password && !hasPerm(myPerms, PERM.ADMINISTRATOR)) {
      setPwChannel({ channel: c, watch });
      return;
    }
    const nodeId = guild?._nodeId ?? nodeManager.getActiveNodeId() ?? undefined;
    if (!backendId && nodeId && nodeManager.getNode(nodeId)?.capabilities.includes("room-policy-v1")) {
      void nodeApi<VoicePolicy>(nodeId, `/channels/${c.id}/voice-policy`).then(policy => {
        if (request !== regionRequest.current) return;
        const options = joinRegions(policy);
        if (options.length === 1 && options[0].id === "default" && !policy.allowed.length) {
          openVoice(c, password, watch, "default");
          return;
        }
        setRegionPicker({ channel: c, password, watch, policy: { ...policy, options }, node: nodeId });
      }).catch(e => {
        if (request === regionRequest.current) toast((e as Error).message, "error");
      });
      return;
    }
    const currentCall = callEngine.getSnapshot().active;
    if (currentCall) {
      setConfirm({
        title: "Switch to voice channel?",
        description: `End the call with ${currentCall.peerName} and join ${c.name}?`,
        confirmLabel: "End Call & Join",
        run: async () => {
          if (callEngine.getSnapshot().active?.id === currentCall.id) await callEngine.end();
          openVoice(c, password, watch, backendId);
        },
      });
      return;
    }
    setActiveThread(null);
    setSection("guild");
    setGuildView("voice");
    setSearchOpen(false);
    setMobileNav(false);
    void voice.join(c, password, nodeId, Boolean(guild?.is_encrypted), backendId).then(() => {
      const current = voice.getSnapshot();
      if (watch && current.status === "connected" && current.channel?.id === c.id && current.nodeId === nodeId) voice.watch(watch, true);
    });
  }

  useEffect(() => {
    if (!destination || destination.guildId !== guildId || loadedGuild !== guildId || !guild) return;
    setDestination(null);
    const c = channels.find(ch => ch.id === destination.channelId && ch.guild_id === guild.id);
    if (!c) {
      toast("Channel unavailable or you don't have access", "error");
    } else if (c.kind === "text" || destination.asText) {
      openText(c);
      if (destination.message) requestMessageJump(c.id, destination.message);
    } else if (v.channel?.id === c.id) {
      setGuildView("voice");
    } else {
      setConfirm({
        title: `Join ${c.name}?`,
        description: `Connect to voice in ${guild.name}${v.channel ? " and leave your current voice channel" : ""}?`,
        confirmLabel: "Join Voice",
        run: async () => openVoice(c),
      });
    }
  }, [destination, loadedGuild, guildId, channels, guild]);

  const profileRequest = useRef(0);
  function openInternalLink(link: InternalLink, href: string, rect?: DOMRect) {
    const request = ++profileRequest.current;
    if (link.invite) {
      setInviteInput(href);
      setDialog("guild");
      return;
    }
    const node = nodeManager.findNodeByUrl(link.nodeUrl);
    if (link.profile) {
      if (!node?.token) {
        toast("Sign in to this node to open the profile", "error");
        return;
      }
      const anchor = rect ? { x: rect.left, y: rect.bottom + 6 } :
        { x: window.innerWidth / 2 - 150, y: window.innerHeight / 2 - 180 };
      const person = node.id === activeNodeId ? profiles.get(link.profile) : undefined;
      if (person) {
        openProfileFor(person.id, person.username, anchor, person);
        return;
      }
      void lookupProfile(node.id, link.profile).then(p => {
        if (request !== profileRequest.current || nodeManager.getActiveNodeId() !== activeNodeId ||
            nodeManager.getNode(node.id)?.user?.id !== node.user?.id) return;
        if (node.id !== activeNodeId) {
          nodeManager.setActiveNode(node.id);
          setSection("home");
          setHomeTab("friends");
          setGuildId(null);
        }
        setMiniProfile({ id: p.id, username: p.username, avatarUpdatedAt: p.avatar_updated_at,
          isSelf: p.id === node.user?.id, anchor });
      }).catch(() => {
        if (request === profileRequest.current) toast("Profile unavailable on this node", "error");
      });
      return;
    }
    const target = node && guilds.find(g => g.id === link.guild && (g._nodeId ?? activeNodeId) === node.id);
    if (!node?.token || !target || node.status === "offline") {
      toast(node?.status === "offline" ? "Server is offline" : "Sign in and join this server to open the link", "error");
      return;
    }
    setNotificationMessage(null);
    selectGuild(target.id, node.id);
    if (link.channel) setDestination({
      guildId: target.id, channelId: link.channel, message: link.message, asText: !!link.message,
    });
  }

  const openInitialLink = useEffectEvent(openInternalLink);
  useEffect(() => {
    if (!guildsReady) return;
    const url = new URL(location.href);
    const link = parseInternalLink(url.href);
    if (!link?.guild && !link?.profile) return;
    openInitialLink(link, url.href);
    for (const key of ["tiscord", "tiscord-user", "channel", "message"]) url.searchParams.delete(key);
    history.replaceState(history.state, "", url);
  }, [guildsReady]);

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
    if (peer.id !== user.id) {
      void ackDm(peer.id).catch(() => {});
    }
  }

  function openGroup(grp: DmGroup) {
    setActiveGroupId(grp.id);
    setSection("home");
    setHomeTab("group");
    setSearchOpen(false);
    setMobileNav(false);
    setUnreadGroups((prev) => {
      if (!prev[grp.id]) return prev;
      const next = { ...prev };
      delete next[grp.id];
      return next;
    });
    void ackGroup(grp.id).catch(() => {});
  }

  function requestMessageJump(target: string, message: string) {
    const request: MessageDestination = {
      target, message,
      consume: () => setNotificationMessage(current => current === request ? null : current),
    };
    setNotificationMessage(request);
  }

  const openNotification = useEffectEvent((link: NotificationLink, nodeId: string) => {
    if (link.message) requestMessageJump(link.target, link.message);
    if (link.scope === "channel" && link.guild) {
      selectGuild(link.guild, nodeId);
      setDestination({ guildId: link.guild, channelId: link.target, asText: true });
    } else if (link.scope === "group") {
      void nodeApi<DmGroup>(nodeId, `/groups/${encodeURIComponent(link.target)}`).then(group => {
        if (nodeManager.getActiveNodeId() !== nodeId) return;
        setDmGroups(prev => prev.some(entry => entry.id === group.id) ? prev : [...prev, group]);
        openGroup(group);
      }).catch(() => toast("Group is no longer available", "error"));
    } else if (link.scope === "dm") {
      if (link.call) void callEngine.openIncoming(nodeId, link.call).then(opened => {
        if (!opened) toast("This call has ended");
      }).catch(() => {});
      void nodeApi<FriendsResponse>(nodeId, "/friends").then(data => {
        if (nodeManager.getActiveNodeId() !== nodeId) return;
        const friend = data.friends.find(entry => entry.id === link.target);
        if (friend) openDm(friend);
        else toast("Conversation is no longer available", "error");
      }).catch(() => toast("Could not open conversation", "error"));
    }
  });

  useEffect(() => {
    if (!notification) return;
    const node = nodes.find(entry => entry.serverNodeId === notification.node && entry.user?.id === notification.account);
    if (!node?.token || node.status === "offline") {
      if (!nodes.some(entry => entry.token && (entry.status === "connecting" || entry.status === "idle"))) {
        setNotification(null);
      }
      return;
    }
    if (node.id !== activeNodeId) {
      nodeManager.setActiveNode(node.id);
      return;
    }
    if (user.id !== node.user?.id) return;
    setNotification(null);
    const url = new URL(location.href);
    if (url.searchParams.has("notification")) history.replaceState(null, "", url.pathname + url.hash);
    openNotification(notification, node.id);
  }, [notification, nodes, activeNodeId, user.id]);

  function openCreateChannel(kind: "text" | "voice", categoryId = "") {
    setChannelDefaultKind(kind);
    setChannelDefaultCat(categoryId);
    setDialog("channel");
  }

  const totalUnreadDms = Object.values(unreadDms).reduce((a, b) => a + b, 0);
  const totalUnreadGroups = Object.values(unreadGroups).reduce((a, b) => a + b, 0);
  const homeBadge = totalUnreadDms + totalUnreadGroups + friends.incoming.length;
  useEffect(() => {
    syncUnreadTitleAndBadge(homeBadge);
  }, [homeBadge]);

  // D07 + D09: Sync global shortcuts & tray state (two-way presence, mute, deafen, unread).
  const activeCall = callSnap.active;
  useEffect(() => {
    const bridge = tauri();
    if (!bridge) return;
    const inCall = v.status !== "idle" || Boolean(activeCall);
    const muted = activeCall ? activeCall.muted : v.muted;
    const deafened = activeCall ? activeCall.deafened : v.deafened;
    void bridge.core
      .invoke("tray_sync_state", {
        inCall,
        muted,
        deafened,
        unread: homeBadge,
        presence: user.presence_status ?? "online",
      })
      .catch(() => {});
  }, [v.status, v.muted, v.deafened, activeCall?.id, activeCall?.muted, activeCall?.deafened, homeBadge, user.presence_status]);

  const onUserUpdateRef = useRef(onUserUpdate);
  onUserUpdateRef.current = onUserUpdate;
  const presenceRef = useRef<PresenceStatus>(user.presence_status ?? "online");
  presenceRef.current = user.presence_status ?? "online";
  const autoIdledRef = useRef(false);

  useEffect(() => {
    const bridge = tauri();
    if (!bridge) return;
    let cancelled = false;
    const unsubs: (() => void)[] = [];
    void bridge.event
      .listen("tray-set-presence", (ev) => {
        if (cancelled) return;
        const next = ev.payload;
        if (next === "online" || next === "idle" || next === "dnd" || next === "invisible") {
          autoIdledRef.current = false;
          void api<{ presence_status: PresenceStatus }>("/me", "PATCH", { presence_status: next })
            .then((res) => onUserUpdateRef.current({ presence_status: res.presence_status }))
            .catch(() => {});
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unsubs.push(fn);
      })
      .catch(() => {});
    void bridge.event
      .listen("global-action", (ev) => {
        if (cancelled) return;
        const act = ev.payload;
        if (act === "mute") {
          if (callEngine.getSnapshot().active) void callEngine.toggleMute();
          else if (voice.getSnapshot().status !== "idle") void voice.toggleMute();
        } else if (act === "deafen") {
          if (callEngine.getSnapshot().active) void callEngine.toggleDeafen();
          else if (voice.getSnapshot().status !== "idle") void voice.toggleDeafen();
        } else if (act === "camera") {
          if (callEngine.getSnapshot().active) void callEngine.toggleCamera();
          else if (voice.getSnapshot().status !== "idle") void voice.toggleCamera();
        } else if (act === "leave") {
          if (callEngine.getSnapshot().active) void callEngine.end();
          else if (voice.getSnapshot().status !== "idle") void voice.leave();
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unsubs.push(fn);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubs.forEach((fn) => fn());
    };
  }, []);

  // D08: Auto-idle presence based on OS idle time; preserves manual DND and Invisible and recovers to Online on activity.
  useEffect(() => {
    let lastDomInput = Date.now();
    const markActive = () => { lastDomInput = Date.now(); };
    window.addEventListener("pointerdown", markActive, { passive: true });
    window.addEventListener("keydown", markActive, { passive: true });
    const timer = window.setInterval(async () => {
      const current = presenceRef.current;
      if (current === "dnd" || current === "invisible") {
        autoIdledRef.current = false;
        return;
      }
      const bridge = tauri();
      const osIdle = bridge
        ? await bridge.core.invoke<number | null>("system_idle_ms").catch(() => null)
        : null;
      const idleMs = osIdle ?? (Date.now() - lastDomInput);
      if (!autoIdledRef.current && current === "online" && idleMs >= 5 * 60 * 1000) {
        autoIdledRef.current = true;
        void api<{ presence_status: PresenceStatus }>("/me", "PATCH", { presence_status: "idle" })
          .then((res) => onUserUpdateRef.current({ presence_status: res.presence_status }))
          .catch(() => { autoIdledRef.current = false; });
      } else if (autoIdledRef.current && current === "idle" && idleMs < 30 * 1000) {
        autoIdledRef.current = false;
        void api<{ presence_status: PresenceStatus }>("/me", "PATCH", { presence_status: "online" })
          .then((res) => onUserUpdateRef.current({ presence_status: res.presence_status }))
          .catch(() => { autoIdledRef.current = true; });
      }
    }, 30_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
    };
  }, []);

  // D11: MediaSession integration during active voice channels and direct calls.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const inVoice = v.status !== "idle" && v.channel;
    const inDirect = Boolean(activeCall);
    if (!inVoice && !inDirect) {
      ms.metadata = null;
      ms.playbackState = "none";
      try {
        ms.setActionHandler("play", null);
        ms.setActionHandler("pause", null);
        ms.setActionHandler("stop", null);
      } catch { /* ignore */ }
      return;
    }
    const title = inDirect
      ? `Call with ${activeCall?.peerName ?? "Friend"}`
      : `Voice · ${v.channel?.name ?? "Channel"}`;
    try {
      ms.metadata = new MediaMetadata({ title, artist: "Tiscord" });
      ms.playbackState = (inDirect ? activeCall?.muted : v.muted) ? "paused" : "playing";
      ms.setActionHandler("play", () => {
        const cur = callEngine.getSnapshot().active;
        if (cur && cur.muted) void callEngine.toggleMute();
        else if (voice.getSnapshot().status !== "idle" && voice.getSnapshot().muted) void voice.toggleMute();
      });
      ms.setActionHandler("pause", () => {
        const cur = callEngine.getSnapshot().active;
        if (cur && !cur.muted) void callEngine.toggleMute();
        else if (voice.getSnapshot().status !== "idle" && !voice.getSnapshot().muted) void voice.toggleMute();
      });
      ms.setActionHandler("stop", () => {
        if (callEngine.getSnapshot().active) void callEngine.end();
        else if (voice.getSnapshot().status !== "idle") void voice.leave();
      });
    } catch {
      /* browser may restrict optional MediaSession actions */
    }
  }, [v.status, v.channel?.name, v.muted, activeCall?.id, activeCall?.peerName, activeCall?.muted]);
  const activeGroup = dmGroups.find((g) => g.id === activeGroupId) ?? null;

  const profiles = useMemo(() => {
    const people = new Map<string, User>();
    if (homeTab === "group" && activeGroup) {
      for (const m of activeGroup.members) people.set(m.id, m);
    }
    if (homeTab === "dm" && dmPeer) people.set(dmPeer.id, dmPeer);
    for (const f of friends.friends) people.set(f.id, f);
    if (guild?._nodeId === activeNodeId && loadedGuild === guildId) {
      for (const m of members) people.set(m.id, m);
    }
    people.set(user.id, user);
    for (const blocked of friends.blocked) people.delete(blocked.id);
    return people;
  }, [homeTab, activeGroup?.members, dmPeer, friends.friends, friends.blocked, guild?._nodeId, activeNodeId, loadedGuild, guildId, members, user]);
  const linkDirectory = useMemo(() => ({ guilds, channels, profiles }), [guilds, channels, profiles]);
  const inGuildChat = section === "guild" && loadedGuild === guildId && !!guildId;
  const referencePeople = useMemo(() => {
    if (inGuildChat) return members;
    if (homeTab === "group" && activeGroup) return [user, ...activeGroup.members];
    return homeTab === "dm" && dmPeer ? [user, dmPeer] : [user];
  }, [inGuildChat, members, homeTab, activeGroup, user, dmPeer]);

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
    const items: MenuItem[] = [
      {
        label: "Copy Server Link",
        icon: <Copy size={14} />,
        onSelect: () => void copyInternalLink(serverLink(guild.id, guild._nodeId)),
      },
      {
        label: "Mark Server as Read",
        icon: <CheckCheck size={14} strokeWidth={1.8} />,
        onSelect: () => {
          void ackGuild(guild.id)
            .then(() => toast(`Marked "${guild.name}" as read`))
            .catch((e) => toast((e as Error).message, "error"));
        },
      },
    ];
    if (guild.invite_code && !guild.invites_paused && (canCreateInvites || canManageServer)) {
      items.push({
        label: "Invite Friends",
        icon: <UserPlus size={14} />,
        onSelect: () => setInviteTarget({}),
      }, {
        label: "Copy Invite Link",
        icon: <Copy size={14} />,
        onSelect: () => void copyInvite(inviteLink(guild.invite_code, guild._nodeId)),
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
                        : canListMembers && (canKickPerm || canNickname) ? "members" : "audit",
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
        label: "Security",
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
              setGuilds((prev) => prev.map((x) => (x.id === g.id ? { ...x, ...g } : x)));
              toast(`New invite code: ${g.invite_code}`);
            })
            .catch((e) => toast((e as Error).message, "error"));
        },
      });
    }
    if (guild.is_primary && guild.owner_id === user.id) return items;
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
  }, [canListMembers, canBanPerm, canKickPerm, canNickname, canCreateInvites, canManageChannels, canManageExpressions, canManageRoles, canManageServer, canOpenSecurity, canOpenServerSettings, guild, user.id]);

  const activeDmFriend = dmPeer ? friends.friends.find((f) => f.id === dmPeer.id) : null;

  const avatarVersions = useMemo<Record<string, number | null>>(() => {
    const map: Record<string, number | null> = { [user.id]: user.avatar_updated_at ?? null };
    for (const m of members) map[m.id] = m.avatar_updated_at ?? null;
    for (const f of friends.friends) map[f.id] = f.avatar_updated_at ?? null;
    return map;
  }, [friends.friends, members, user.avatar_updated_at, user.id]);

  const openProfileFor = useCallback(
    (targetId: string, fallbackName: string, anchor: { x: number; y: number }, fallback?: User) => {
      ++profileRequest.current;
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
        avatarUpdatedAt: isSelf ? user.avatar_updated_at : (mem?.avatar_updated_at ?? fr?.avatar_updated_at ?? fallback?.avatar_updated_at),
        bio: isSelf ? user.bio : (mem?.bio ?? fr?.bio),
        bannerUpdatedAt: isSelf ? user.banner_updated_at : (mem?.banner_updated_at ?? fr?.banner_updated_at),
        activity: isSelf ? act.current : (mem ? mem.online && mem.activity || null : fr?.online ? fr.activity : null),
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
    const isAdminActor = myRole === "owner" || hasPerm(myPerms, PERM.ADMINISTRATOR);
    const canEditRolesHere = Boolean(
      section === "guild" &&
      guild &&
      mem &&
      canManageRoles &&
      (isSelf || canActOn(mem)),
    );
    const myPermsBig = BigInt(myPerms);
    const assignableRoles = canEditRolesHere
      ? roles
          .filter((r) => {
            if (r.is_default) return false;
            if (isAdminActor) return true;
            return r.position < myRank && (BigInt(r.permissions) & ~myPermsBig) === 0n;
          })
          .sort((a, b) => b.position - a.position)
      : [];
    return {
      ...miniProfile,
      online: isSelf ? conn === "open" : (mem?.online ?? fr?.online ?? miniProfile.online),
      presenceStatus: isSelf
        ? (conn === "open" ? (user.presence_status ?? "online") : "offline")
        : (mem?.presence_status ?? fr?.presence_status ?? miniProfile.presenceStatus),
      role: mem?.role ?? miniProfile.role,
      roles: mem?.roles ?? miniProfile.roles,
      assignableRoles,
      canManageRoles: canEditRolesHere,
      serverMuted: mem?.server_muted ?? false,
      serverDeafened: mem?.server_deafened ?? false,
      timedOutUntil: mem?.timed_out_until ?? null,
      canVoiceMute: canTarget && canVoiceMute,
      canVoiceDeafen: canTarget && canVoiceDeafen,
      canPoke: Boolean(!isSelf && (fr || (mem && canPokeGuild))),
      statusText: isSelf ? user.status_text : (mem?.status_text ?? fr?.status_text),
      avatarUpdatedAt: isSelf ? user.avatar_updated_at : (mem?.avatar_updated_at ?? fr?.avatar_updated_at ?? miniProfile.avatarUpdatedAt),
      guildAvatarKey: section === "guild" ? mem?.guild_avatar_key : null,
      bio: isSelf ? user.bio : (mem?.bio ?? fr?.bio),
      bannerUpdatedAt: isSelf ? user.banner_updated_at : (mem?.banner_updated_at ?? fr?.banner_updated_at),
      activity: isSelf ? act.current : (mem ? mem.online && mem.activity || null : fr?.online ? fr.activity : null),
      isFriend: Boolean(fr),
      isClose: Boolean(fr?.close),
      isMutualClose: Boolean(fr && fr.close && fr.close_back),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [act.current, canPokeGuild, canVoiceDeafen, canVoiceMute, conn, friends.friends, members, miniProfile, myRank, section, user.avatar_updated_at, user.banner_updated_at, user.bio, user.id, user.presence_status, user.status_text]);

  function editNickname(m: Member) {
    if (!guild || !canNickname || !canActOn(m)) return;
    setRename({
      title: `Set Nickname · @${m.username}`,
      initial: m.nickname ?? "",
      maxLength: 32,
      allowReset: true,
      save: async nickname => {
        const result = await api<{ nickname: string | null }>(`/guilds/${guild.id}/members/${m.id}/nickname`, "PUT", { nickname });
        setMembers(prev => prev.map(member => member.id === m.id ? { ...member, nickname: result.nickname } : member));
      },
    });
  }

  const renderMember = (m: Member) => {
    const canTarget = canActOn(m);
    const canPromote = editableGuild && myRole === "owner" && m.id !== user.id && m.role !== "owner";
    const inVoice = presence.find((p) => p.user_id === m.id);
    const isTimedOut = Boolean(m.timed_out_until && m.timed_out_until > Date.now() / 1000);
    const items: MenuItem[] = [];
    if (guild && canTarget && canNickname) {
      items.push({
        label: "Set Nickname",
        onSelect: () => editNickname(m),
      });
    }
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
                  {
                    label: "Voice Call",
                    icon: <Phone size={14} strokeWidth={1.8} />,
                    onSelect: () => void callEngine.start(m.id, m.username, m.avatar_updated_at, false),
                  },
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
            profileLinkItem(m.id),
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
          guildAvatarKey={m.guild_avatar_key}
          size={32}
          online={m.online}
          presenceStatus={m.presence_status}
        />
        <div className="mem-stack">
          <div className="mem-info">
            <b style={topRole ? { color: topRole.color } : undefined}>
              {topRole?.icon && <span className="role-ico-inline">{topRole.icon}</span>}
              {m.nickname || m.username}
            </b>
            {m.is_bot && <span className="bot-tag">BOT</span>}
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
          {m.online && m.activity ? (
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
      if (list.every((c, idx) => categories[idx].id === c.id)) return;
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

      if (srcKey === destKey && destList.every((c, idx) => c.position === idx)) return;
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

  const { dragging, dropHint, startDrag } = useSort((d, hint) => {
    const { targetId, targetType, position } = hint;
    if (d.kind === "guild" && position !== "inside") dropGuildOn(d.id, targetId, position);
    if (d.kind === "category" && canManageChannels && position !== "inside") dropCategoryOn(d.id, targetId, position);
    if (d.kind === "vmember" && canVoiceMove) moderateVoice(d.userId, { move_channel_id: targetId });
    if (d.kind === "channel" && canManageChannels) {
      const target = targetType === "channel" ? channels.find(c => c.id === targetId) : null;
      const categoryId = targetType === "category" ? targetId : target?.category_id ?? null;
      moveChannelTo(d.id, categoryId, target?.id ?? null, position);
    }
  });

  function channelSortProps(c: Channel) {
    const categoryId = c.category_id && validCatIds.has(c.category_id) ? c.category_id : null;
    return {
      "data-sort": "channel",
      "data-sort-id": c.id,
      "data-channel-kind": c.kind,
      "data-category": categoryId,
      onPointerDown: canManageChannels ? (e: React.PointerEvent<HTMLElement>) =>
        startDrag(e, { kind: "channel", id: c.id, chKind: c.kind, categoryId }, c.name) : undefined,
    };
  }

  const allowInvite = guild?.invite_code && !guild.invites_paused && (canCreateInvites || canManageServer);
  const profileLinkItem = (id: string) => ({
    label: "Copy Profile Link",
    icon: <Copy size={14} />,
    onSelect: () => void copyInternalLink(profileLink(id)),
  });
  const channelLinkItem = (c: Channel) => ({
    label: "Copy Channel Link",
    icon: <Copy size={14} />,
    onSelect: () => void copyInternalLink(serverLink(c.guild_id, guild?._nodeId, c.id)),
  });
  const channelInvites = (c: Channel) => allowInvite ? [{
    label: "Invite Friends",
    icon: <UserPlus size={14} />,
    onSelect: () => setInviteTarget({ channel: c }),
  }, {
    label: "Copy Invite Link",
    icon: <Copy size={14} />,
    onSelect: () => void copyInvite(inviteLink(guild.invite_code, guild._nodeId, c.id)),
  }] : [];
  const inviteButton = (c: Channel) => allowInvite && (
    <button type="button" className="invite-friend-btn" title="Invite friends" aria-label={`Invite friends to ${c.name}`}
      onClick={() => setInviteTarget({ channel: c })}>
      <UserPlus size={14} />
    </button>
  );

  const renderTextChannel = (c: Channel) => {
    const unread = unreadChannels[c.id] ?? 0;
    const active = guildView === "chat" && textChannel?.id === c.id;
    const isDraggingThis = dragging?.kind === "channel" && dragging.id === c.id;
    const hint = dropHint?.targetType === "channel" && dropHint.targetId === c.id ? dropHint.position : null;
    return (
      <div
        key={c.id}
        {...channelSortProps(c)}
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
            channelLinkItem(c),
            ...channelInvites(c),
            { label: "Open Channel", icon: <Hash size={14} strokeWidth={1.8} />, onSelect: () => openText(c) },
            ...(unread > 0 || (mentionChannels[c.id] ?? 0) > 0
              ? [
                  {
                    label: "Mark as Read",
                    icon: <CheckCheck size={14} strokeWidth={1.8} />,
                    onSelect: () => {
                      void ackChannel(c.id).catch(() => {});
                    },
                  },
                ]
              : []),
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
          {c.is_private ? <Lock size={15} aria-label="Private channel"/> : <Hash size={16} strokeWidth={1.8} />}
          <span className="nav-label">{c.name}</span>
          {(mentionChannels[c.id] ?? 0) > 0 ? (
            <span className="badge" title={`${mentionChannels[c.id]} mention(s)`}>
              @{mentionChannels[c.id] > 99 ? "99+" : mentionChannels[c.id]}
            </span>
          ) : unread > 0 ? (
            <span className="badge">{unread > 99 ? "99+" : unread}</span>
          ) : null}
        </button>
        {allowInvite && <div className="chan-acts">{inviteButton(c)}</div>}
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
    const here = v.channel?.id === c.id && v.nodeId === (guild?._nodeId ?? activeNodeId) && v.status !== "idle";
    const isAfk = guild?.afk_channel_id === c.id;
    const unread = unreadChannels[c.id] ?? 0;
    const mentions = mentionChannels[c.id] ?? 0;
    const chatSel = guildView === "chat" && textChannel?.id === c.id;
    const isDraggingThis = dragging?.kind === "channel" && dragging.id === c.id;
    const hint = dropHint?.targetType === "channel" && dropHint.targetId === c.id ? dropHint.position : null;
    const openVoiceTextChat = () => {
      setActiveThread(null);
      setPinsOpen(false);
      setSearchOpen(false);
      if (here) {
        setGuildView("voice");
        setVoiceChatOpen(true);
      } else {
        setTextId(c.id);
        setGuildView("chat");
      }
      setMobileNav(false);
    };
    return (
      <div key={c.id}>
        <div
          {...channelSortProps(c)}
          className={
            "chan-row" +
            ((here && guildView === "voice") || chatSel ? " sel" : "") +
            (unread > 0 ? " unread" : "") +
            (canManageChannels ? " draggable" : "") +
            (isDraggingThis ? " dragging" : "") +
            (hint ? ` drop-${hint}` : "")
          }
          onContextMenu={(e) =>
            openContextMenu(e, [
              { kind: "header", label: c.name },
              channelLinkItem(c),
              ...channelInvites(c),
              {
                label: here ? "View Voice Room" : "Join Voice Channel",
                icon: <Volume2 size={14} strokeWidth={1.8} />,
                onSelect: () => (here ? setGuildView("voice") : openVoice(c)),
              },
              {
                label: "Open Voice Text Chat",
                icon: <MessageSquare size={14} strokeWidth={1.8} />,
                onSelect: openVoiceTextChat,
              },
              ...(unread > 0 || mentions > 0
                ? [
                    {
                      label: "Mark as Read",
                      icon: <CheckCheck size={14} strokeWidth={1.8} />,
                      onSelect: () => {
                        setUnreadChannels((prev) => {
                          const next = { ...prev };
                          delete next[c.id];
                          return next;
                        });
                        setMentionChannels((prev) => {
                          const next = { ...prev };
                          delete next[c.id];
                          return next;
                        });
                        void ackChannel(c.id).catch(() => {});
                      },
                    },
                  ]
                : []),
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
            {c.is_private || c.has_password ? <Lock size={14} aria-label={c.is_private ? "Private channel" : "Password required"} /> : <Volume2 size={16} strokeWidth={1.8} />}
            <span className="nav-label">{c.name}</span>
            {isAfk && <span className="chan-mini-tag">AFK</span>}
            {c.user_limit && c.user_limit > 0 ? (
              <span className="chan-limit-tag">{inside.length}/{c.user_limit}</span>
            ) : null}
            {mentions > 0 ? (
              <span className="badge">{mentions > 99 ? "99+" : mentions}</span>
            ) : unread > 0 ? (
              <span className="unread-dot" aria-label={`${unread} unread`} />
            ) : null}
          </button>
          {allowInvite && <div className="chan-acts">{inviteButton(c)}</div>}
          <div className="chan-acts">
            <button
              type="button"
              title="Open voice text chat"
              aria-label={`Open text chat for ${c.name}`}
              onClick={openVoiceTextChat}
            >
              <MessageSquare size={13} strokeWidth={1.8} />
            </button>
            {canManageChannels && guild && (
              <>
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
              </>
            )}
          </div>
        </div>
        {inside.map((p) => {
          const peer = here ? v.peers.find(x => x.identity === p.user_id) : undefined;
          const speaking = peer?.speaking;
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
              onPointerDown={canDragVoiceUser
                ? e => startDrag(e, { kind: "vmember", userId: p.user_id, fromChannelId: c.id }, p.username)
                : undefined}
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
                  profileLinkItem(p.user_id),
                ];
                if (mem && canNickname && canActOn(mem)) {
                  ctx.push({ label: "Set Nickname", onSelect: () => editNickname(mem) });
                }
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
              <Avatar name={p.username} userId={p.user_id} avatarUpdatedAt={avatarVersions[p.user_id]} guildAvatarKey={mem?.guild_avatar_key} size={22} speaking={speaking} />
              <span className="nav-label" style={mem?.roles?.[0] ? { color: mem.roles[0].color } : undefined}>
                {mem?.nickname || p.username}
              </span>
              <span className="vmember-flags">
                {(peer?.cameraOn ?? p.camera_on) && <span className="v-flag" title="Camera on"><Video size={14} aria-label="Camera on" /></span>}
                {(peer?.sharing ?? p.sharing) && <LiveBadge name={p.username} watching={peer?.watching} join={here ? undefined : c.name}
                  onWatch={isSelf ? undefined : enabled => {
                    if (!here) return openVoice(c, undefined, p.user_id);
                    voice.watch(enabled ? p.user_id : null);
                    if (enabled) { setSection("guild"); setGuildView("voice"); setMobileNav(false); }
                  }} />}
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
    <div className={"shell" + (mobileNav ? " mobile-nav-open" : "")} onClickCapture={e => {
      if (!(e.target instanceof Element)) return;
      if (!isDesktop && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
      const anchor = e.target.closest<HTMLAnchorElement>("a.msg-link, a.internal-card, a.link-card");
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? anchor.href;
      if (!href) return;
      if (parseDeepLinkInvite(href)) {
        e.preventDefault();
        setInviteInput(href);
        setDialog("guild");
        return;
      }
      const link = parseInternalLink(anchor.href);
      if (link) {
        e.preventDefault();
        openInternalLink(link, anchor.href, anchor.getBoundingClientRect());
        return;
      }
      e.preventDefault();
      if (!openValidatedLink(href, (invite) => { setInviteInput(invite); setDialog("guild"); })) {
        toast("Blocked unsupported link scheme", "error");
      }
    }}>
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

        {preview && !dragging && preview.anchor.isConnected &&
          <ServerPreview key={preview.guild.id} guild={preview.guild} anchor={preview.anchor}
            roster={preview.guild.id === guildId && loadedGuild === guildId &&
              (preview.guild._nodeId ?? activeNodeId) === activeNodeId ? presence : undefined}
            members={members} />}
        <div className="rail-guilds" onScroll={hidePreview}>
          {orderedGuilds.map((g) => {
            const gNode = g._nodeId ? nodes.find((n) => n.id === g._nodeId) : activeNode;
            const gOffline = gNode?.status === "offline";
            const gIcon = guildIconUrl(g.id, g.icon_updated_at, g._nodeId);
            const isDraggingGuild = dragging?.kind === "guild" && dragging.id === g.id;
            const gHint = dropHint?.targetType === "guild" && dropHint.targetId === g.id ? dropHint.position : null;
            const showNodeTag = nodes.length > 1 || Boolean(gNode?.countryCode);
            const nodeTag = gNode?.countryCode || (gNode ? nodeManager.nodeDisplayName(gNode).slice(0, 2).toUpperCase() : "");
            const copyableInvite = !!g.invite_code && !g.invites_paused;
            return (
              <div
                key={`${g._nodeId ?? "default"}:${g.id}`}
                data-sort="guild"
                data-sort-id={g.id}
                onPointerDown={e => startDrag(e, { kind: "guild", id: g.id }, g.name)}
                className={
                  "rail-item" +
                  (section === "guild" && guildId === g.id ? " active" : "") +
                  (isDraggingGuild ? " dragging" : "") +
                  (gOffline ? " node-offline" : "") +
                  (gHint ? ` drop-${gHint}` : "")
                }
              >
                <button
                  type="button"
                  className={"rail-btn" + (gIcon ? " has-icon" : "")}
                  onMouseEnter={e => { if (!e.buttons) showPreview(g, e.currentTarget); }}
                  onMouseLeave={hidePreview}
                  onFocus={e => { if (e.currentTarget.matches(":focus-visible")) showPreview(g, e.currentTarget); }}
                  onBlur={hidePreview}
                  onPointerDown={hidePreview}
                  onKeyDown={e => { if (e.key === "Escape") hidePreview(); }}
                  aria-describedby={preview?.guild.id === g.id ? "server-preview" : undefined}
                  aria-label={g.name}
                  onClick={() => { hidePreview(); selectGuild(g.id, g._nodeId); }}
                  onContextMenu={(e) => {
                    const nodeUserId = gNode?.user?.id ?? user.id;
                    const isOwner = g.owner_id === nodeUserId;
                    openContextMenu(e, [
                      {
                        kind: "header",
                        label:
                          (g.is_primary ? `${g.name} (Main Hub)` : g.name) +
                          (gNode && nodes.length > 1 ? ` · ${nodeManager.nodeDisplayName(gNode)}` : ""),
                      },
                      {
                        label: "Copy Server Link",
                        icon: <Copy size={14} />,
                        onSelect: () => void copyInternalLink(serverLink(g.id, g._nodeId)),
                      },
                      ...(copyableInvite
                        ? [
                            {
                              label: "Copy Invite Link",
                              icon: <Copy size={14} strokeWidth={1.8} />,
                              onSelect: () => void copyInvite(inviteLink(g.invite_code, g._nodeId)),
                            },
                          ]
                        : []),
                      ...(isOwner && !gOffline
                        ? [
                            {
                              label: "Server Settings",
                              icon: <Settings size={14} strokeWidth={1.8} />,
                              onSelect: () => {
                                selectGuild(g.id, g._nodeId);
                                setServerSettingsTab("overview");
                              },
                            },
                            {
                              label: "Roles & Permissions",
                              icon: <Shield size={14} strokeWidth={1.8} />,
                              onSelect: () => {
                                selectGuild(g.id, g._nodeId);
                                setServerSettingsTab("roles");
                              },
                            },
                            {
                              label: "Security",
                              icon: <Lock size={14} strokeWidth={1.8} />,
                              onSelect: () => {
                                selectGuild(g.id, g._nodeId);
                                setServerSettingsTab("security");
                              },
                            },
                          ]
                        : []),
                      "separator",
                      isOwner
                        ? {
                            label: g.is_primary ? "Primary hub protected" : "Delete Server",
                            disabled: g.is_primary,
                            icon: <Trash2 size={14} strokeWidth={1.8} />,
                            destructive: true,
                            onSelect: () =>
                              setConfirm({
                                title: `Delete "${g.name}"?`,
                                description: "All channels and messages in this server will be permanently deleted.",
                                confirmLabel: "Delete server",
                                destructive: true,
                                run: async () => {
                                  await (g._nodeId ? nodeApi(g._nodeId, `/guilds/${g.id}`, "DELETE") : api(`/guilds/${g.id}`, "DELETE"));
                                  toast("Server deleted");
                                  void loadGuilds();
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
                                  await (g._nodeId ? nodeApi(g._nodeId, `/guilds/${g.id}/leave`, "POST") : api(`/guilds/${g.id}/leave`, "POST"));
                                  toast(`Left ${g.name}`);
                                  void loadGuilds();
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
                  {g.is_encrypted && (
                    <span className="rail-e2ee-pill" title="Post-Quantum End-to-End Encrypted">
                      <Lock size={9} strokeWidth={2.5} />
                    </span>
                  )}
                  {showNodeTag && nodeTag && (
                    <span className={"rail-node-pill" + (gOffline ? " off" : "")}>{nodeTag}</span>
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

        <div className="rail-foot">
          {v.status === "idle" && <NetworkStatus />}
          <div className="rail-sep" />
          <div className="rail-item">
            <button
              type="button"
              className={"rail-btn nodes-btn" + (nodes.some((n) => n.status === "offline") ? " has-offline" : "")}
              title={`Accounts (${nodes.filter((n) => n.status === "online").length}/${nodes.length} online)`}
              aria-label="Connected accounts"
              onClick={() => setDialog("nodes")}
            >
              <Globe size={19} strokeWidth={1.9} />
              <span className={"rail-nodes-count" + (nodes.some((n) => n.status === "offline") ? " warn" : "")}>
                {nodes.length}
              </span>
            </button>
          </div>
        </div>
      </nav>

      {/* 2. Context Sidebar (Home DMs or Server Channels) */}
      {mobileNav && <button type="button" className="scrim" onClick={() => setMobileNav(false)} aria-label="Close navigation" />}
      <aside className={"sidebar" + (mobileNav ? " open" : "")}>
        {section === "home" || !guild ? (
          <>
            <div className="side-head">
              <span className="side-title">Home</span>
              {activeNode && (
                <button
                  type="button"
                  className="node-head-chip"
                  title="Switch account"
                  onClick={() => setDialog("nodes")}
                >
                  <span className={`node-dot ${activeNode.status}`} />
                  <span>{activeNode.countryCode || nodeManager.nodeDisplayName(activeNode)}</span>
                </button>
              )}
            </div>
            {nodes.filter((n) => Boolean(n.token)).length > 1 && (
              <div className="home-node-tabs" role="tablist" aria-label="Switch account">
                {nodes
                  .filter((n) => Boolean(n.token))
                  .map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className={"home-node-tab" + (n.id === activeNodeId ? " active" : "") + (n.status === "offline" ? " off" : "")}
                      onClick={() => {
                        if (n.status === "offline") {
                          toast(`Node "${nodeManager.nodeDisplayName(n)}" is offline`, "error");
                          return;
                        }
                        nodeManager.setActiveNode(n.id);
                        setDmPeer(null);
                      }}
                    >
                      <span className={`node-dot ${n.status}`} />
                      <span>{n.countryCode ? `${n.countryCode} · ` : ""}{nodeManager.nodeDisplayName(n)}</span>
                    </button>
                  ))}
              </div>
            )}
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

              <button
                type="button"
                className={"nav-row" + (section === "home" && homeTab === "dm" && dmPeer?.id === user.id ? " sel" : "")}
                onClick={() => openDm({ id: user.id, username: user.username, avatar_updated_at: user.avatar_updated_at })}
              >
                <Bookmark size={17} strokeWidth={1.8} />
                <span className="nav-label">Saved Messages</span>
              </button>

              <div className="sec-head">
                <span>Group DMs</span>
                <button
                  type="button"
                  className="sec-add"
                  title="New Group DM"
                  aria-label="New Group DM"
                  onClick={() => setDialog("createGroup")}
                >
                  <Plus size={14} strokeWidth={2} />
                </button>
              </div>
              {dmGroups.map((grp) => {
                const unread = unreadGroups[grp.id] ?? 0;
                const active = section === "home" && homeTab === "group" && activeGroupId === grp.id;
                return (
                  <button
                    type="button"
                    key={grp.id}
                    className={"dm-row" + (active ? " sel" : "") + (unread > 0 ? " unread" : "")}
                    onClick={() => openGroup(grp)}
                    onContextMenu={(e) =>
                      openContextMenu(e, [
                        { kind: "header", label: grp.name },
                        ...(unread > 0
                          ? [
                              {
                                label: "Mark as Read",
                                icon: <CheckCheck size={14} strokeWidth={1.8} />,
                                onSelect: () => {
                                  setUnreadGroups((prev) => {
                                    const next = { ...prev };
                                    delete next[grp.id];
                                    return next;
                                  });
                                  void ackGroup(grp.id).catch(() => {});
                                },
                              },
                            ]
                          : []),
                        {
                          label: "Rename Group",
                          icon: <Pencil size={14} strokeWidth={1.8} />,
                          onSelect: () =>
                            setRename({
                              title: "Rename Group DM",
                              initial: grp.name,
                              save: async (name) => {
                                const updated = await api<DmGroup>(`/groups/${grp.id}`, "PATCH", { name });
                                setDmGroups((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
                                toast("Group renamed");
                              },
                            }),
                        },
                        "separator",
                        {
                          label: "Leave Group",
                          icon: <LogOut size={14} strokeWidth={1.8} />,
                          destructive: true,
                          onSelect: () =>
                            setConfirm({
                              title: `Leave "${grp.name}"?`,
                              description: "You can be re-added later by a friend in the group.",
                              confirmLabel: "Leave group",
                              destructive: true,
                              run: async () => {
                                await api(`/groups/${grp.id}/members/${user.id}`, "DELETE");
                                setDmGroups((prev) => prev.filter((x) => x.id !== grp.id));
                                if (activeGroupId === grp.id) {
                                  setActiveGroupId(null);
                                  setHomeTab("friends");
                                }
                                toast(`Left ${grp.name}`);
                              },
                            }),
                        },
                      ])
                    }
                  >
                    <span className="gdm-avatar-chip">{grp.name.slice(0, 2).toUpperCase()}</span>
                    <div className="dm-meta">
                      <span className="nav-label">{grp.name}</span>
                      <small className="dm-sub">
                        {grp.members.length} members{grp.is_encrypted ? " · PQ-E2EE" : ""}
                      </small>
                    </div>
                    {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
                  </button>
                );
              })}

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
                          profileLinkItem(f.id),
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
                    {activeNodeId && <div className="side-notifications"><NotificationMenu nodeId={activeNodeId} scope="guild" target={guild.id} /></div>}
                  </div>
                  {guild.description && (
                    <div className="side-desc" title={guild.description} dir="auto">
                      {guild.description}
                    </div>
                  )}
                  <button
                    type="button"
                    className="side-botapps-btn"
                    onClick={() => setBotAppsTab(guild.is_encrypted ? "bots" : "player")}
                  >
                    <Bot size={15} strokeWidth={2} />
                    <span>{guild.is_encrypted ? "Bots & Apps" : "Music & Bot Apps"}</span>
                    <span className="m-app-pill">UI</span>
                  </button>
                </>
              );
            })()}

            <div className="side-scroll">
              {(uncatText.length > 0 || categories.length === 0) && (
                <>
                  <div
                    className={
                      "sec-head" +
                      (dropHint?.targetType === "uncat" && dropHint.targetId === "text" ? " drop-inside" : "")
                    }
                    data-sort="uncat"
                    data-sort-id="text"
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

              {(uncatVoice.length > 0 || categories.length === 0) && (
                <>
                  <div
                    className={
                      "sec-head" +
                      (dropHint?.targetType === "uncat" && dropHint.targetId === "voice" ? " drop-inside" : "")
                    }
                    data-sort="uncat"
                    data-sort-id="voice"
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

              {categories.map((cat) => {
                const collapsed = Boolean(collapsedCats[cat.id]);
                const catChans = channels.filter((c) => c.category_id === cat.id);
                const isDraggingCat = dragging?.kind === "category" && dragging.id === cat.id;
                const catHint = dropHint?.targetType === "category" && dropHint.targetId === cat.id ? dropHint.position : null;
                return (
                  <div
                    key={cat.id}
                    data-sort="category"
                    data-sort-id={cat.id}
                    className={
                      "cat-group" +
                      (isDraggingCat ? " dragging" : "") +
                      (catHint === "before" || catHint === "after" ? ` drop-${catHint}` : "")
                    }
                  >
                    <div
                      data-sort="category-head"
                      data-sort-id={cat.id}
                      onPointerDown={canManageChannels ? e => startDrag(e, { kind: "category", id: cat.id }, cat.name) : undefined}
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
              {dragging?.kind === "channel" && dragging.categoryId &&
                !(dragging.chKind === "text" ? uncatText : uncatVoice).length && (
                  <div data-sort="uncat" data-sort-id={dragging.chKind}
                    className={"sec-head ungroup-drop" + (dropHint?.targetType === "uncat" ? " drop-inside" : "")}>
                    Move out of category
                  </div>
                )}
            </div>
          </>
        )}

        {v.status !== "idle" && v.channel && (
          <div className="voice-dock">
            <div className="dock-connection">
              <NetworkStatus nodeId={v.nodeId} room={voice.getRoom()} />
              <button type="button" className="dock-info" onClick={() => {
                if (v.channel) selectGuild(v.channel.guild_id, v.nodeId ?? undefined);
                setGuildView("voice");
              }}>
                <div className="dock-text">
                  <b>
                    {v.serverDeafened
                      ? "Server Deafened"
                      : v.serverMuted
                        ? "Server Muted"
                        : v.status === "connected"
                          ? v.e2eeActive
                            ? "Voice Connected (PQ-E2EE)"
                            : "Voice Connected"
                          : "Connecting…"}
                  </b>
                  <small>
                    {v.channel.name}
                    {v.e2eeActive && v.e2eeEpoch ? ` · Epoch #${v.e2eeEpoch}` : ""}
                  </small>
                </div>
              </button>
            </div>
            <div className="dock-btns">
              <Button
                size="sm"
                variant={v.cameraOn ? "primary" : "ghost"}
                icon={<Video size={15} strokeWidth={1.8} />}
                title={(v.cameraOn ? "Camera settings" : "Turn on camera") + shortcutHint("camera")}
                aria-label={v.cameraOn ? "Camera settings" : "Turn on camera"}
                aria-expanded={v.cameraOn ? !!camMenuAnchor : undefined}
                disabled={v.audioOnly}
                onClick={(e) => {
                  if (v.cameraOn) setCamMenuAnchor((cur) => (cur ? null : e.currentTarget));
                  else void voice.toggleCamera();
                }}
              />
              {v.cameraOn && camMenuAnchor && (
                <CameraControlsPopover
                  anchor={camMenuAnchor}
                  onClose={() => setCamMenuAnchor(null)}
                  onChange={(patch) => voice.applyCameraSettings(patch)}
                  onStop={() => voice.toggleCamera()}
                />
              )}
              <Button
                size="sm"
                variant={v.sharing ? "primary" : "ghost"}
                icon={<Monitor size={15} strokeWidth={1.8} />}
                title={v.sharing ? "Stream settings" : "Share screen (choose quality & audio)"}
                aria-label={v.sharing ? "Stream settings" : "Share screen"}
                aria-expanded={v.sharing ? !!streamMenuAnchor : undefined}
                disabled={v.audioOnly || (!v.sharing && !v.canSpeak)}
                onClick={(e) => {
                  if (v.sharing) setStreamMenuAnchor((cur) => (cur ? null : e.currentTarget));
                  else setStreamPickerOpen(true);
                }}
              />
              {v.sharing && streamMenuAnchor && (
                <StreamControlsPopover
                  anchor={streamMenuAnchor}
                  options={voice.getShareOptions()}
                  viewerCount={v.peers.find((p) => p.isLocal)?.viewers.length ?? 0}
                  onClose={() => setStreamMenuAnchor(null)}
                  onChange={(patch) => voice.updateShareOptions(patch)}
                  onChangeSource={() => setStreamPickerOpen(true)}
                  onStop={() => voice.toggleShare()}
                />
              )}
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
                title={"Disconnect" + shortcutHint("leave")}
                aria-label="Disconnect from voice"
                onClick={() => void voice.leave()}
              />
            </div>
          </div>
        )}

        {guild && (
          <MusicMiniDock
            guildId={guild.id}
            onOpenPlayer={() => setBotAppsTab("player")}
          />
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
              profileLinkItem(user.id),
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
              title={v.serverMuted || v.serverDeafened ? "Server Muted (by moderator)" : (v.muted ? "Unmute" : "Mute") + shortcutHint("mute")}
              aria-label={v.muted || v.serverMuted ? "Unmute" : "Mute"}
              onClick={() => void voice.toggleMute()}
            >
              {v.muted || v.serverMuted || v.serverDeafened ? <MicOff size={16} strokeWidth={1.8} /> : <Mic size={16} strokeWidth={1.8} />}
            </button>
            <button
              type="button"
              className={"ico-btn" + (v.deafened || v.serverDeafened ? " danger" : "")}
              title={v.serverDeafened ? "Server Deafened (by moderator)" : (v.deafened ? "Undeafen" : "Deafen") + shortcutHint("deafen")}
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
      <main id="main-content" className="main">
        <NotificationMessage.Provider value={notificationMessage}>
        <UploadLimit.Provider value={instancePolicy?.settings.max_upload_mb ?? null}>
        <LinkDirectory.Provider value={linkDirectory}>
        <MessageReferences people={referencePeople} guildMembers={inGuildChat ? members : undefined}
          channels={inGuildChat ? channels : undefined} roles={inGuildChat ? roles : undefined}
          onProfile={openProfileFor} onChannel={setDestination}>
        <GuildAvatars.Provider value={section === "guild" && loadedGuild === guildId ? guildAvatars : null}>
        {section === "home" ? (
          homeTab === "group" && activeGroup ? (
            <>
              <header className="view-head">
                <div className="head-title">
                  <button type="button" className="ico-btn mobile-only" aria-label="Menu" onClick={() => setMobileNav(true)}>
                    <MenuIcon size={18} strokeWidth={1.8} />
                  </button>
                  <span className="gdm-avatar-chip" style={{ width: 24, height: 24, fontSize: 10.5 }}>
                    {activeGroup.name.slice(0, 2).toUpperCase()}
                  </span>
                  <h2>{activeGroup.name}</h2>
                  <span className="head-meta">
                    {activeGroup.members.length} members · {activeGroup.members.map((m) => m.username).join(", ")}
                  </span>
                </div>
                <div className="head-actions">
                  {activeNodeId && <NotificationMenu nodeId={activeNodeId} scope="group" target={activeGroup.id} />}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<UserPlus size={15} strokeWidth={1.8} />}
                    title="Add friend to group"
                    aria-label="Add friend to group"
                    onClick={() => setDialog("addGroupMember")}
                  >
                    Add
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Pencil size={15} strokeWidth={1.8} />}
                    title="Rename group"
                    aria-label="Rename group"
                    onClick={() =>
                      setRename({
                        title: "Rename Group DM",
                        initial: activeGroup.name,
                        save: async (name) => {
                          const updated = await api<DmGroup>(`/groups/${activeGroup.id}`, "PATCH", { name });
                          setDmGroups((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
                          toast("Group renamed");
                        },
                      })
                    }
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
                    variant="ghost"
                    icon={<LogOut size={15} strokeWidth={1.8} />}
                    title="Leave group"
                    aria-label="Leave group"
                    onClick={() =>
                      setConfirm({
                        title: `Leave "${activeGroup.name}"?`,
                        description: "You can be re-added later by a friend in the group.",
                        confirmLabel: "Leave group",
                        destructive: true,
                        run: async () => {
                          await api(`/groups/${activeGroup.id}/members/${user.id}`, "DELETE");
                          setDmGroups((prev) => prev.filter((x) => x.id !== activeGroup.id));
                          setActiveGroupId(null);
                          setHomeTab("friends");
                          toast(`Left ${activeGroup.name}`);
                        },
                      })
                    }
                  />
                </div>
              </header>
              <ErrorBoundary
                title="Unable to display group chat"
                description="An unexpected error occurred while rendering this group conversation."
                resetKey={`group:${activeGroup.id}`}
              >
                <GroupDmView
                  group={activeGroup}
                  selfId={user.id}
                  selfName={user.username}
                  avatarVersions={avatarVersions}
                  searchOpen={searchOpen}
                  onSetSearchOpen={setSearchOpen}
                  onOpenProfile={openProfileFor}
                  onOpenSecurity={() => setDialog("security")}
                />
              </ErrorBoundary>
            </>
          ) : homeTab === "dm" && dmPeer ? (
            <>
              <header className="view-head">
                <div className="head-title">
                  <button type="button" className="ico-btn mobile-only" aria-label="Menu" onClick={() => setMobileNav(true)}>
                    <MenuIcon size={18} strokeWidth={1.8} />
                  </button>
                  {dmPeer.id === user.id ? (
                    <>
                      <Bookmark size={18} strokeWidth={1.9} />
                      <h2>Saved Messages</h2>
                      <span className="head-meta">Personal notes, code, LaTeX math &amp; files</span>
                    </>
                  ) : (
                    <>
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
                    </>
                  )}
                </div>
                <div className="head-actions">
                  {activeNodeId && dmPeer.id !== user.id && activeDmFriend && <NotificationMenu nodeId={activeNodeId} scope="dm" target={dmPeer.id} />}
                  {dmPeer.id !== user.id && activeDmFriend && (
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
                  {dmPeer.id !== user.id && activeDmFriend && activeDmFriend.close && activeDmFriend.close_back && activeDmFriend.online && (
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
              <ErrorBoundary
                title="Unable to display direct messages"
                description="An unexpected error occurred while rendering this conversation."
                resetKey={`dm:${dmPeer.id}`}
              >
                <DmView
                  peer={dmPeer}
                  selfId={user.id}
                  selfName={user.username}
                  avatarVersions={avatarVersions}
                  searchOpen={searchOpen}
                  onSetSearchOpen={setSearchOpen}
                  onOpenProfile={openProfileFor}
                  onOpenSecurity={() => setDialog("security")}
                />
              </ErrorBoundary>
            </>
          ) : (
            <>
            <header className="mobile-only mobile-section-head">
              <button type="button" className="ico-btn" aria-label="Menu" onClick={() => setMobileNav(true)}><MenuIcon size={20} /></button>
              <b>Friends</b>
            </header>
            <FriendsPanel
              data={friends}
              onJoinVoice={room => {
                selectGuild(room.guild_id);
                setDestination({ guildId: room.guild_id, channelId: room.channel_id });
              }}
              reload={loadFriends}
              onOpenDm={openDm}
              onOpenProfile={(f, anchor) => openProfileFor(f.id, f.username, anchor)}
              unreadDms={unreadDms}
            />
            </>
          )
        ) : guildView === "voice" && v.channel ? (
          <div className="voice-split">
            <VoiceView
              onOpenMenu={() => setMobileNav(true)}
              voiceChannels={voiceChannels}
              presence={presence}
              members={members}
              myPerms={editableGuild ? myPerms : 0}
              chatOpen={voiceChatOpen}
              chatUnread={(mentionChannels[v.channel.id] ?? 0) || (unreadChannels[v.channel.id] ?? 0)}
              onToggleChat={() => { setVoiceChatOpen(o => !o); setSearchOpen(false); setActiveThread(null); }}
              onModerate={moderateVoice}
              onOpenProfile={openProfileFor}
              onOpenSoundboard={() => setSoundboardOpen(true)}
              onOpenMusic={() => setBotAppsTab("player")}
              onOpenWhisper={() => setWhisperOpen(true)}
              onOpenStreamPicker={() => setStreamPickerOpen(true)}
            />
            {voiceChatOpen && (
              <aside className="voice-chat-pane" aria-label="Voice channel text chat">
                <header className="voice-chat-head">
                  {activeNodeId && <NotificationMenu nodeId={activeNodeId} scope="channel" target={v.channel.id} />}
                  <div className="voice-chat-title">
                    <MessageSquare size={15} strokeWidth={1.9} />
                    <b>{v.channel.name}</b>
                    <span>Text-in-Voice</span>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Close Voice Chat"
                    aria-label="Close Voice Chat"
                    onClick={() => { setVoiceChatOpen(false); setSearchOpen(false); setActiveThread(null); }}
                  >
                    ✕
                  </Button>
                </header>
                {activeThread?.channel_id === v.channel.id ? (
                  <ThreadPanel key={activeThread.id} members={members} thread={activeThread} nodeId={v.nodeId ?? undefined}
                    isEncrypted={v.e2eeActive} selfName={user.username} avatarVersions={avatarVersions}
                    guildEmojis={emojis} onClose={() => setActiveThread(null)} />
                ) : <ErrorBoundary
                  title="Unable to display voice chat"
                  description="An unexpected error occurred while rendering this voice channel's chat."
                  resetKey={`voice-chat:${v.channel.id}`}
                >
                  <ChatView
                    channel={v.channel}
                    guildId={v.channel.guild_id}
                    nodeId={v.nodeId ?? activeNodeId ?? undefined}
                    isEncrypted={v.e2eeActive || Boolean(guild?.is_encrypted)}
                    onOpenSecurity={() => setDialog("security")}
                    selfId={user.id}
                    selfName={user.username}
                    canModerate={canManageMessages}
                    mentionUsers={members}
                    avatarVersions={avatarVersions}
                    guildEmojis={emojis}
                    guildStickers={stickers}
                    pinsOpen={false}
                    onClosePins={() => {}}
                    onOpenThread={setActiveThread}
                    searchOpen={searchOpen}
                    onSetSearchOpen={setSearchOpen}
                    onOpenProfile={openProfileFor}
                  />
                </ErrorBoundary>}
              </aside>
            )}
          </div>
        ) : textChannel ? (
          <>
            <header className="view-head">
              <div className="head-title">
                <button type="button" className="ico-btn mobile-only" aria-label="Menu" onClick={() => setMobileNav(true)}>
                  <MenuIcon size={18} strokeWidth={1.8} />
                </button>
                {textChannel.kind === "voice" ? <Volume2 size={18} strokeWidth={1.8} /> : <Hash size={18} strokeWidth={1.8} />}
                <h2>{textChannel.name}</h2>
                {textChannel.kind === "voice" && (
                  <span className="slowmode-pill" title="Text chat attached to this voice channel">
                    <MessageSquare size={12} strokeWidth={2} />
                    <span>Voice Chat</span>
                  </span>
                )}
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
                {activeNodeId && <NotificationMenu nodeId={activeNodeId} scope="channel" target={textChannel.id} />}
                {textChannel.kind === "voice" && (
                  <Button
                    size="sm"
                    variant={v.channel?.id === textChannel.id && v.status !== "idle" ? "secondary" : "primary"}
                    icon={<Volume2 size={14} strokeWidth={1.8} />}
                    onClick={() =>
                      v.channel?.id === textChannel.id && v.status !== "idle"
                        ? setGuildView("voice")
                        : openVoice(textChannel)
                    }
                  >
                    {v.channel?.id === textChannel.id && v.status !== "idle" ? "Open Voice Room" : "Join Voice"}
                  </Button>
                )}
                {guild?.is_encrypted && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Lock size={15} strokeWidth={2} style={{ color: "#23a55a" }} />}
                    title="Post-Quantum E2EE Security, Safety Numbers & Device Approvals"
                    aria-label="PQ-E2EE Security"
                    onClick={() => setDialog("security")}
                  >
                    PQ-E2EE
                  </Button>
                )}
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
                {canListMembers && <Button
                  size="sm"
                  variant={showMembers ? "secondary" : "ghost"}
                  icon={<Users size={15} strokeWidth={1.8} />}
                  aria-label="Server members"
                  aria-expanded={showMembers && !activeThread}
                  onClick={() => { setActiveThread(null); setShowMembers(activeThread ? true : !showMembers); }}
                >
                  {members.length}
                </Button>}
              </div>
            </header>
            <div className="guild-split">
              <ErrorBoundary
                title="Unable to display chat"
                description="An unexpected error occurred while rendering this channel."
                resetKey={`channel:${textChannel.id}`}
              >
                <ChatView
                  channel={textChannel}
                  guildId={guild?.id}
                  nodeId={guild?._nodeId ?? activeNodeId ?? undefined}
                  isEncrypted={Boolean(guild?.is_encrypted)}
                  onOpenSecurity={() => setDialog("security")}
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
              </ErrorBoundary>
              {activeThread?.channel_id === textChannel.id ? (
                <ThreadPanel
                  members={members}
                  key={activeThread.id}
                  thread={activeThread}
                  nodeId={guild?._nodeId ?? activeNodeId ?? undefined}
                  isEncrypted={Boolean(guild?.is_encrypted)}
                  selfName={user.username}
                  avatarVersions={avatarVersions}
                  guildEmojis={emojis}
                  onClose={() => setActiveThread(null)}
                />
              ) : (
                canListMembers && showMembers && (
                  <aside className="members-pane" aria-label="Server members">
                    <button type="button" className="ui-close members-dismiss" aria-label="Close members"
                      onClick={() => setShowMembers(false)}>✕</button>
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
          <>
          <header className="mobile-only mobile-section-head">
            <button type="button" className="ico-btn" aria-label="Menu" onClick={() => setMobileNav(true)}><MenuIcon size={20} /></button>
            <b>{guild?.name ?? "Tiscord"}</b>
          </header>
          <div className="empty-state">
            <TiscordLogo size={54} badge />
            <h3>Welcome to Tiscord</h3>
            <p>Create your own server, join a friend's server with an invite code, or chat with friends.</p>
            <div className="empty-actions">
              <Button variant="primary" icon={<Plus size={16} />} onClick={() => setDialog("guild")}>Create or Join Server</Button>
              <Button icon={<Users size={16} />} onClick={() => { setSection("home"); setHomeTab("friends"); }}>Open Friends</Button>
            </div>
          </div>
          </>
        )}
        </GuildAvatars.Provider>
        </MessageReferences>
        </LinkDirectory.Provider>
        </UploadLimit.Provider>
        </NotificationMessage.Provider>
      </main>

      {inviteTarget && guild && allowInvite && (
        <InviteDialog guild={guild} channel={inviteTarget.channel} friends={sortedFriends} onClose={() => setInviteTarget(null)} />
      )}
      <GuildDialog
        inviteInput={inviteInput}
        open={dialog === "guild"}
        quota={instancePolicy?.quota ?? null}
        onOpenNodes={code => {
          if (code) setInviteInput(code);
          setDialog("nodes");
        }}
        onClose={() => { setDialog(null); setInviteInput(""); }}
        onDone={(g, targetNodeId, channelId) => {
          setDialog(null);
          setInviteInput("");
          if (targetNodeId && targetNodeId !== nodeManager.getActiveNodeId()) {
            nodeManager.setActiveNode(targetNodeId);
          }
          loadInstancePolicy();
          loadFriends();
          void loadGuilds().then(() => {
            selectGuild(g.id, targetNodeId);
            if (channelId) setDestination({ guildId: g.id, channelId });
          }).catch(e => toast(e.message, "error"));
        }}
      />
      <NodeManagerModal
        open={dialog === "nodes"}
        onClose={() => setDialog(inviteInput ? "guild" : null)}
        hasKeyIdentity
        onKeyAuthNode={async (nid, preferredUsername) => {
          await e2eeManager.authenticateNodeWithKey(nid, preferredUsername);
        }}
        onNodesChanged={() => {
          void loadGuilds();
          loadFriends();
          loadInstancePolicy();
        }}
      />
      <E2eeSecurityModal
        open={dialog === "security"}
        onClose={() => setDialog(null)}
        nodeId={guild?._nodeId ?? activeNodeId ?? ""}
        guild={guild}
        channel={textChannel}
        allTextChannelIds={channels.flatMap((c) => c.kind === "voice" ? [c.id, "voice:" + c.id] : [c.id])}
        canManage={guild?.owner_id === user.id}
        selfUserId={user.id}
        voiceEpochCode={v.e2eeActive ? v.e2eeCode : null}
      />
      <ChannelDialog
        roles={roles}
        members={canListMembers ? members : []}
        selfId={user.id}
        supportsPrivate={!!activeNode?.capabilities.includes("channel-members-v1")}
        open={editableGuild && dialog === "channel"}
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
        open={editableGuild && dialog === "category"}
        guild={guild}
        onDone={() => {
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setDialog(null)}
      />
      <SettingsModal editProfile={dialog === "editProfile"} open={dialog === "settings" || dialog === "editProfile"}
        onClose={() => setDialog(null)} user={user} onUserUpdate={onUserUpdate} onLogout={onLogout}
        onChangeServer={onChangeServer} nodeId={activeNodeId} />
      <ServerSettingsModal
        open={editableGuild && !!serverSettingsTab}
        initialTab={serverSettingsTab ?? "overview"}
        guild={guild}
        selfId={user.id}
        voiceChannels={voiceChannels}
        members={members}
        roles={roles}
        emojis={emojis}
        stickers={stickers}
        sounds={sounds}
        myPerms={myPerms}
        canActOnMember={canActOn}
        onSetNickname={editNickname}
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
              if (guild.is_encrypted) {
                const nid = guild._nodeId ?? activeNodeId;
                if (nid) void e2eeManager.rotateGuildPcs(nid, guild.id, channels.map((c) => c.id)).catch(() => {});
              }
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
          if (guild) {
            if (guild.is_encrypted) {
              const nid = guild._nodeId ?? activeNodeId;
              if (nid) void e2eeManager.rotateGuildPcs(nid, guild.id, textChannels.map((c) => c.id)).catch(() => {});
            }
            void loadChannels(guild.id);
          }
        }}
        onClose={() => setBanTarget(null)}
      />
      <ChannelSettingsModal
        channel={editingChannel?.guild_id === guild?.id && canManageChannels ? editingChannel : null}
        members={canListMembers && activeNode?.capabilities.includes("channel-members-v1") ? members : []}
        guild={guild}
        categories={categories}
        roles={roles}
        onSaved={() => {
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setEditingChannel(null)}
      />
      <MemberRolesModal
        member={editableGuild ? assignRolesFor : null}
        guild={guild}
        roles={roles}
        onDone={() => {
          if (guild) void loadChannels(guild.id);
        }}
        onClose={() => setAssignRolesFor(null)}
      />
      <StreamPickerModal
        open={streamPickerOpen}
        allowNative={!v.e2eeActive && !v.audioOnly && v.canSpeak}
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
      {guild && (
        <BotAppsPanel
          open={botAppsTab !== null}
          initialTab={botAppsTab ?? "player"}
          guildId={guild.id}
          guildName={guild.name}
          isEncrypted={Boolean(guild.is_encrypted)}
          roles={roles}
          selfId={user.id}
          onClose={() => setBotAppsTab(null)}
        />
      )}
      <WhisperModal
        open={whisperOpen}
        guildId={guildId}
        selfId={user.id}
        members={members}
        voiceChannels={voiceChannels}
        onClose={() => setWhisperOpen(false)}
      />
      <Modal open={!!regionPicker} onClose={() => setRegionPicker(null)} title="Voice region" size="sm">
        {regionPicker && <div className="region-picker">
          <p>{regionPicker.channel.name} · {regionPicker.policy.current
            ? "Everyone joins the active region."
            : "Your choice applies to everyone until this call ends."}</p>
          {regionPicker.policy.options.map(o => (
            <button type="button" className="region-option" key={o.id}
              disabled={!o.available && !regionPicker.policy.current}
              onClick={() => {
                setRegionPicker(null);
                if (regionPicker.node === (guild?._nodeId ?? nodeManager.getActiveNodeId()))
                  openVoice(regionPicker.channel, regionPicker.password, regionPicker.watch, o.id);
              }}>
              <span><b>{o.region}</b> · {o.id === "default" ? "Primary" : o.id}
                <small>{o.audio_only ? "Microphone only · No camera or screen sharing · Extra traffic costs may apply" : "Standard traffic · Camera and screen sharing supported"}</small>
              </span>
              <strong>{regionPicker.policy.current ? "Join" : o.available ? "Select" : "Unavailable"}</strong>
            </button>
          ))}
        </div>}
      </Modal>
      <ChannelPasswordModal
        channel={pwChannel?.channel ?? null}
        onClose={() => setPwChannel(null)}
        onSubmit={(ch, pw) => openVoice(ch, pw, pwChannel?.watch)}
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
        onSetRoles={async (roleIds) => {
          if (!resolvedMiniProfile || !guild) return;
          try {
            await api(`/guilds/${guild.id}/members/${resolvedMiniProfile.id}/roles`, "PUT", { role_ids: roleIds });
            await loadChannels(guild.id);
          } catch (e) {
            toast((e as Error).message, "error");
          }
        }}
        onPoke={() => {
          if (!resolvedMiniProfile) return;
          setPokeTarget({ id: resolvedMiniProfile.id, username: resolvedMiniProfile.username, guildId });
        }}
        onChangePresence={changePresence}
        onUpdateStatus={updateCustomStatus}
        onOpenSettings={() => setDialog("editProfile")}
      />
      <CreateGroupDmModal
        open={dialog === "createGroup"}
        friends={sortedFriends}
        onClose={() => setDialog(null)}
        onCreated={(grp) => {
          setDialog(null);
          setDmGroups((prev) => (prev.some((x) => x.id === grp.id) ? prev : [grp, ...prev]));
          openGroup(grp);
        }}
      />
      <AddGroupMemberModal
        open={dialog === "addGroupMember"}
        group={activeGroup}
        friends={sortedFriends}
        onClose={() => setDialog(null)}
        onUpdated={(grp) => {
          setDialog(null);
          setDmGroups((prev) => prev.map((x) => (x.id === grp.id ? grp : x)));
        }}
      />
      <CallLayer />
      <RemoteLayer />
    </div>
  );
}

function CreateGroupDmModal({
  open,
  friends,
  onClose,
  onCreated,
}: {
  open: boolean;
  friends: FriendsResponse["friends"];
  onClose: () => void;
  onCreated: (g: DmGroup) => void;
}) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [encrypted, setEncrypted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setPicked(new Set());
      setEncrypted(false);
    }
  }, [open]);

  async function submit() {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    try {
      const grp = await api<DmGroup>("/groups", "POST", {
        name: name.trim() || undefined,
        member_ids: [...picked],
        is_encrypted: encrypted,
      });
      toast(`Created group "${grp.name}"`);
      onCreated(grp);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New Group DM" size="sm">
      <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="field">
          <label htmlFor="gdm-name-in">Group Name (optional)</label>
          <Input
            id="gdm-name-in"
            placeholder="Defaults to member names…"
            maxLength={64}
            value={name}
            onValueChange={setName}
            autoFocus
          />
        </div>
        <div className="field">
          <label>Select Friends ({picked.size} selected)</label>
          {friends.length === 0 ? (
            <p className="set-hint">Add friends first to create a group DM.</p>
          ) : (
            <div className="gdm-friend-pick">
              {friends.map((f) => {
                const on = picked.has(f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={"assign-role-row" + (on ? " active" : "")}
                    onClick={() =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (next.has(f.id)) next.delete(f.id);
                        else if (next.size < 24) next.add(f.id);
                        return next;
                      })
                    }
                  >
                    <Avatar name={f.username} userId={f.id} avatarUpdatedAt={f.avatar_updated_at} size={24} online={f.online} />
                    <span className="nav-label">{f.username}</span>
                    <span className={"role-check" + (on ? " on" : "")}>
                      {on && <Check size={12} strokeWidth={2.6} />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="set-toggle">
          <div>
            <div className="set-title">Post-Quantum End-to-End Encryption</div>
            <div className="set-hint">Encrypt group messages &amp; files with X-Wing (ML-KEM-768 + X25519).</div>
          </div>
          <Switch aria-label="Post-Quantum E2EE" checked={encrypted} onCheckedChange={setEncrypted} />
        </div>
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={picked.size === 0}>
            Create Group ({picked.size + 1})
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function AddGroupMemberModal({
  open,
  group,
  friends,
  onClose,
  onUpdated,
}: {
  open: boolean;
  group: DmGroup | null;
  friends: FriendsResponse["friends"];
  onClose: () => void;
  onUpdated: (g: DmGroup) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const existingIds = new Set((group?.members ?? []).map((m) => m.id));
  const candidates = friends.filter((f) => !existingIds.has(f.id));

  async function add(friendId: string) {
    if (!group || busyId) return;
    setBusyId(friendId);
    try {
      const updated = await api<DmGroup>(`/groups/${group.id}/members`, "POST", { user_id: friendId });
      toast("Friend added to group");
      onUpdated(updated);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal open={open && !!group} onClose={onClose} title={group ? `Add Friend to ${group.name}` : "Add Friend"} size="sm">
      <div className="modal-stack">
        {candidates.length === 0 ? (
          <p className="set-hint">All of your friends are already in this group.</p>
        ) : (
          <div className="gdm-friend-pick">
            {candidates.map((f) => (
              <div key={f.id} className="assign-role-row" style={{ justifyContent: "space-between" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Avatar name={f.username} userId={f.id} avatarUpdatedAt={f.avatar_updated_at} size={24} online={f.online} />
                  <span>{f.username}</span>
                </div>
                <Button size="sm" variant="primary" loading={busyId === f.id} onClick={() => void add(f.id)}>
                  Add
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
    </Modal>
  );
}

function RenameDialog({ state, onClose }: { state: RenameState; onClose: () => void }) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (state) setName(state.initial);
  }, [state]);
  async function submit() {
    if (!state || (!state.allowReset && !name.trim())) return;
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
        <Input aria-label="New name" placeholder={state?.allowReset ? "Use account name" : "Name"} maxLength={state?.maxLength} value={name} onValueChange={setName} autoFocus />
        <div className="ui-dialog-actions">
          {state?.allowReset && <Button variant="ghost" onClick={() => setName("")}>Reset</Button>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!state?.allowReset && !name.trim()}>Save</Button>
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
  inviteInput,
  open,
  quota,
  onOpenNodes,
  onClose,
  onDone,
}: {
  open: boolean;
  inviteInput: string;
  quota: UserServerQuota | null;
  onOpenNodes: (code?: string) => void;
  onClose: () => void;
  onDone: (g: Guild, nodeId?: string, channelId?: string) => void;
}) {
  const { nodes, activeNodeId } = useNodes();
  const authedNodes = useMemo(() => nodes.filter((n) => Boolean(n.token)), [nodes]);
  const [targetNodeId, setTargetNodeId] = useState<string>(activeNodeId ?? "");
  const [targetQuota, setTargetQuota] = useState<UserServerQuota | null>(quota);

  const [tab, setTab] = useState("create");
  const [name, setName] = useState("");
  const [encrypted, setEncrypted] = useState(false);
  const [admissionMode, setAdmissionMode] = useState<"admin_approve" | "signed_ticket">("admin_approve");
  const [code, setCode] = useState("");
  const [tplCode, setTplCode] = useState("");
  const [tplPreview, setTplPreview] = useState<ServerTemplate | null>(null);
  const [tplServerName, setTplServerName] = useState("");
  const [loadingTpl, setLoadingTpl] = useState(false);
  const [busy, setBusy] = useState(false);

  const effectiveNodeId =
    targetNodeId && authedNodes.some((n) => n.id === targetNodeId)
      ? targetNodeId
      : (activeNodeId && authedNodes.some((n) => n.id === activeNodeId) ? activeNodeId : authedNodes[0]?.id ?? "");
  const effectiveNode = authedNodes.find((n) => n.id === effectiveNodeId) ?? null;
  const activeQuota = effectiveNodeId === activeNodeId ? (targetQuota ?? quota) : targetQuota;
  const canCreate = activeQuota ? activeQuota.can_create_servers : true;
  const hubName = activeQuota?.primary_guild_name || "the main server";
  const supportsPqE2ee = effectiveNode ? effectiveNode.capabilities.includes("pq-e2ee-v1") : true;

  useEffect(() => {
    if (!open) return;
    const defId = activeNodeId || authedNodes[0]?.id || "";
    setTargetNodeId(defId);
    setCode(inviteInput);
    setTargetQuota(quota);
    setEncrypted(false);
    setAdmissionMode("admin_approve");
  }, [open]); // Initialize only when opened. effectiveNodeId handles a removed node.

  useEffect(() => {
    if (!open || !effectiveNodeId) return;
    let live = true;
    nodeApi<InstancePolicyResponse>(effectiveNodeId, "/instance/policy")
      .then((res) => {
        if (live) setTargetQuota(res.quota);
      })
      .catch(() => {
        if (live) setTargetQuota(null);
      });
    return () => { live = false; };
  }, [open, effectiveNodeId]);

  useEffect(() => {
    if (open) {
      setTab(inviteInput || (activeQuota && !activeQuota.can_create_servers) ? "join" : "create");
    }
  }, [open, inviteInput, activeQuota?.can_create_servers]);

  async function run(p: Promise<Guild>, nid?: string) {
    setBusy(true);
    try {
      const g = await p;
      onDone(g, nid ?? (effectiveNodeId || undefined));
      setName("");
      setCode("");
      setEncrypted(false);
      setTplCode("");
      setTplPreview(null);
      setTplServerName("");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function joinWithCode() {
    const parsed = parseInviteInput(code);
    if (!parsed.code) return;
    setBusy(true);
    try {
      let joinNodeId = effectiveNodeId;
      if (parsed.nodeUrl) {
        const existing = nodeManager.findNodeByUrl(parsed.nodeUrl);
        if (existing) {
          if (!existing.token) {
            toast(`Please sign in to "${nodeManager.nodeDisplayName(existing)}" first`, "error");
            onOpenNodes(code);
            return;
          }
          joinNodeId = existing.id;
        } else {
          const added = await nodeManager.addNode(parsed.nodeUrl, { activate: false });
          toast(`Sign in to "${nodeManager.nodeDisplayName(added)}" to complete joining "${parsed.code}"`);
          onOpenNodes(code);
          return;
        }
      }
      const g = await (joinNodeId
        ? nodeApi<Guild>(joinNodeId, "/guilds/join", "POST", { code: parsed.code })
        : api<Guild>("/guilds/join", "POST", { code: parsed.code }));
      // Preserve optional out-of-band E2EE invite ticket in sessionStorage so E2EE handshake can present proof.
      if (parsed.ticket) {
        try {
          sessionStorage.setItem(`tiscord.e2ee_ticket.${g.id}`, parsed.ticket);
        } catch { /* ignore */ }
      }
      onDone(g, joinNodeId || undefined, parsed.channelId);
      setCode("");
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
      const t = await (effectiveNodeId
        ? nodeApi<ServerTemplate>(effectiveNodeId, `/templates/${encodeURIComponent(tplCode.trim())}`)
        : api<ServerTemplate>(`/templates/${encodeURIComponent(tplCode.trim())}`));
      setTplPreview(t);
      if (!tplServerName.trim()) setTplServerName(t.name);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setLoadingTpl(false);
    }
  }

  const nodeSelector = authedNodes.length > 1 && (
    <div className="field">
      <label>Account</label>
      <Select
        aria-label="Account"
        value={effectiveNodeId}
        onValueChange={setTargetNodeId}
        items={authedNodes.map((n) => ({
          value: n.id,
          label: `${n.user?.username ?? "Account"} · ${nodeManager.nodeDisplayName(n)}`,
        }))}
      />
    </div>
  );

  const quotaBanner = activeQuota ? (
    activeQuota.max_owned_servers < 0 ? (
      <div className="quota-banner">
        <Crown size={14} strokeWidth={2} />
        <span>
          {activeQuota.is_instance_admin ? "Main Server Admin" : `Role in ${hubName}`} · Unlimited servers ({activeQuota.owned_servers_count} owned)
        </span>
      </div>
    ) : activeQuota.can_create_servers ? (
      <div className="quota-banner">
        <Shield size={14} strokeWidth={2} />
        <span>
          Server Quota: <b>{activeQuota.owned_servers_count} / {activeQuota.max_owned_servers}</b> owned (via {hubName})
        </span>
      </div>
    ) : (
      <div className="quota-banner blocked">
        <Lock size={14} strokeWidth={2} />
        <span>
          {activeQuota.max_owned_servers === 0
            ? `Creating servers is restricted by roles in ${hubName}. You can still join servers using an invite code.`
            : `Server creation limit reached (${activeQuota.owned_servers_count}/${activeQuota.max_owned_servers}). Ask an admin in ${hubName} for a higher role.`}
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
              if (canCreate && name.trim()) {
                const body = {
                  name: name.trim(),
                  is_encrypted: encrypted,
                  e2ee_admission_mode: encrypted ? admissionMode : undefined,
                };
                void run(
                  effectiveNodeId
                    ? nodeApi<Guild>(effectiveNodeId, "/guilds", "POST", body)
                    : api<Guild>("/guilds", "POST", body),
                  effectiveNodeId || undefined,
                );
              }
            }}
          >
            {nodeSelector}
            {quotaBanner}
            <div className="field">
              <label htmlFor="gname">Server name</label>
              <Input id="gname" placeholder="e.g. Squad IR, EU Gaming, Private" value={name} onValueChange={setName} disabled={!canCreate} autoFocus />
            </div>

            <label className={"e2ee-toggle-card" + (encrypted ? " on" : "") + (!supportsPqE2ee ? " disabled" : "")}>
              <input
                type="checkbox"
                checked={encrypted}
                disabled={!canCreate || !supportsPqE2ee}
                onChange={(e) => setEncrypted(e.target.checked)}
              />
              <div className="e2ee-toggle-body">
                <div className="e2ee-toggle-title">
                  <Lock size={14} strokeWidth={2.2} />
                  <strong>Post-Quantum End-to-End Encryption (PQ-E2EE)</strong>
                </div>
                <small>
                  Encrypts messages, files &amp; voice on members' devices using X-Wing (ML-KEM-768 + X25519) &amp;
                  AES-256-GCM. Unreadable even with root SSH access to the server. Permanent once enabled.
                </small>
              </div>
            </label>

            {encrypted && (
              <div className="field">
                <label>New Member Key Admission (SSH Attack Defense)</label>
                <Select
                  aria-label="Key admission policy"
                  value={admissionMode}
                  onValueChange={(v) => setAdmissionMode(v as "admin_approve" | "signed_ticket")}
                  items={[
                    { value: "admin_approve", label: "Signed owner approval" },
                    { value: "signed_ticket", label: "Owner approval or single-use device ticket" },
                  ]}
                />
              </div>
            )}

            <Button type="submit" variant="primary" loading={busy} disabled={!canCreate || !name.trim() || effectiveNode?.status === "offline"} block>
              {effectiveNode?.status === "offline"
                ? "Selected Node Offline"
                : canCreate
                  ? encrypted
                    ? "Create Encrypted Server"
                    : "Create Server"
                  : "Creation Restricted"}
            </Button>
          </form>
        ) : tab === "join" ? (
          <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void joinWithCode(); }}>
            {nodeSelector}
            <div className="field">
              <label htmlFor="gcode">Invite link or code</label>
              <Input
                id="gcode"
                placeholder="a1b2c3d4 or a1b2c3d4@de.example.com"
                value={code}
                onValueChange={setCode}
                autoFocus
              />
              <small className="set-hint">
                {parseInviteInput(code).nodeUrl
                  ? `Join on ${parseInviteInput(code).nodeUrl}. Voice connections require confirmation.`
                  : "Paste a server, text channel or voice invite link, or enter a code."}
              </small>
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
                  void run(
                    effectiveNodeId
                      ? nodeApi<Guild>(effectiveNodeId, `/templates/${encodeURIComponent(tplPreview.code)}/apply`, "POST", {
                          name: tplServerName.trim(),
                        })
                      : api<Guild>(`/templates/${encodeURIComponent(tplPreview.code)}/apply`, "POST", {
                          name: tplServerName.trim(),
                        }),
                    effectiveNodeId || undefined,
                  );
                }
              } else {
                void previewTemplate();
              }
            }}
          >
            {nodeSelector}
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
  open, roles, members, selfId, supportsPrivate,
  guild,
  categories,
  defaultKind,
  defaultCategoryId,
  onClose,
  onDone,
}: {
  open: boolean;
  roles: GuildRole[];
  members: Member[];
  selfId: string;
  supportsPrivate: boolean;
  guild: Guild | null;
  categories: ChannelCategory[];
  defaultKind: "text" | "voice";
  defaultCategoryId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [privateChannel, setPrivateChannel] = useState(false);
  const [access, setAccess] = useState<Target[]>([]);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<string>(defaultKind);
  const [catId, setCatId] = useState<string>(defaultCategoryId);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setPrivateChannel(false);
      setAccess([]);
      setKind(defaultKind);
      setCatId(defaultCategoryId);
    }
  }, [defaultCategoryId, defaultKind, open, guild?.id]);

  async function create() {
    if (!guild || !name.trim() || busy || (privateChannel && !supportsPrivate)) return;
    setBusy(true);
    try {
      const route = privateChannel ? "private-channels" : "channels";
      await api(`/guilds/${guild.id}/${route}`, "POST", {
        role_ids: privateChannel ? access.filter(t => t.type === "role").map(t => t.id) : undefined,
        user_ids: privateChannel ? access.filter(t => t.type === "member").map(t => t.id) : undefined,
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
    <Modal open={open} onClose={onClose} title="Create Channel" size="md">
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
        {supportsPrivate && <div className="set-toggle access-privacy">
          <div>
            <div className="set-title"><Lock size={15}/> Private Channel</div>
            <div className="set-hint">Only you, administrators and the roles or members you select can see this channel.</div>
          </div>
          <Switch aria-label="Private Channel" disabled={busy} checked={privateChannel} onCheckedChange={setPrivateChannel}/>
        </div>}
        {privateChannel && <AccessPicker roles={roles} members={members.filter(m => m.id !== selfId)}
          selected={access} disabled={busy} onPick={t => setAccess(prev => {
            const rest = prev.filter(item => item.id !== t.id || item.type !== t.type);
            return rest.length === prev.length ? [...prev, t] : rest;
          })}/>}
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()} block>Create Channel</Button>
      </form>
    </Modal>
  );
}

// Unified 11-tab Discord-grade Server Settings Hub:
// Overview (Icon/Banner/Description/AFK), Roles (Hoist/Icon/Reorder), Members Management,
// AutoMod, Managed Invites, Custom Emojis, Custom Stickers, Soundboard, Server Templates, Bans, Audit Log.
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Camera,
  Check,
  Clock,
  Copy,
  Crown,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Music,
  Play,
  Plus,
  ScrollText,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  Smile,
  Sticker,
  Trash2,
  Upload,
  UserMinus,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  api,
  type AuditLogEntry,
  type AutoModConfig,
  type BanEntry,
  type Channel,
  emojiUrl,
  type Guild,
  guildBannerUrl,
  type GuildEmoji,
  guildIconUrl,
  type GuildInvite,
  type GuildRole,
  type GuildSticker,
  type InstancePolicyResponse,
  type Member,
  type ServerTemplate,
  type SoundboardClip,
  stickerUrl,
  uploadGuildBanner,
  uploadGuildEmoji,
  uploadGuildIcon,
  uploadGuildSound,
  uploadGuildSticker,
} from "../lib/api";
import { type NodeInfo, nodeManager } from "../lib/nodes";
import { hasPermBit, setPermBit, clearPermBit, hasPerm, PERM, PERMISSION_LIST, ROLE_COLORS } from "../lib/permissions";
import { playSoundboardClip } from "../lib/sound";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";
import { AvatarCropModal } from "./AvatarCropModal";
import { Button, Input, Modal, Segmented, Select, Spinner, Switch } from "./ui";

export type ServerSettingsTab =
  | "overview"
  | "roles"
  | "members"
  | "security"
  | "automod"
  | "invites"
  | "emojis"
  | "stickers"
  | "soundboard"
  | "templates"
  | "bans"
  | "audit";

const SERVER_QUOTA_OPTS = [
  { value: "0", label: "Not allowed (0 servers)" },
  { value: "1", label: "Up to 1 server" },
  { value: "2", label: "Up to 2 servers" },
  { value: "3", label: "Up to 3 servers" },
  { value: "5", label: "Up to 5 servers" },
  { value: "10", label: "Up to 10 servers" },
  { value: "-1", label: "Unlimited servers" },
];

const VERIFICATION_OPTS = [
  { value: "0", label: "None — Unrestricted chat" },
  { value: "1", label: "Low — Account must be 5+ minutes old" },
  { value: "2", label: "Medium — Member of server for 10+ minutes" },
];

const PERM_GROUPS = ["General", "Text", "Voice & Moderation"] as const;
const ROLE_ICON_PRESETS = ["👑", "🛡️", "⚔️", "⭐", "🎮", "🔥", "💎", "🎵", "🚀", "⚡"];

const AFK_TIMEOUTS = [
  { value: "0", label: "Disabled (No auto-move)" },
  { value: "60", label: "1 minute" },
  { value: "300", label: "5 minutes" },
  { value: "900", label: "15 minutes" },
  { value: "1800", label: "30 minutes" },
];

const INVITE_EXPIRY = [
  { value: "0", label: "Never expires" },
  { value: "1800", label: "30 minutes" },
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "24 hours" },
  { value: "604800", label: "7 days" },
];

const INVITE_USES = [
  { value: "0", label: "Unlimited uses" },
  { value: "1", label: "1 use" },
  { value: "5", label: "5 uses" },
  { value: "10", label: "10 uses" },
  { value: "25", label: "25 uses" },
];

const AUTOMOD_TIMEOUTS = [
  { value: "60", label: "1 minute" },
  { value: "300", label: "5 minutes" },
  { value: "900", label: "15 minutes" },
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "24 hours" },
];

function fmtDate(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtShortDate(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function ServerSettingsModal({
  open,
  initialTab = "overview",
  guild,
  ownedGuilds,
  instancePolicy,
  onPolicyUpdated,
  selfId,
  voiceChannels,
  members,
  roles,
  emojis,
  stickers,
  sounds,
  myPerms,
  canActOnMember,
  onAssignRoles,
  onTimeoutMember,
  onKickMember,
  onBanMember,
  onReloadAll,
  onClose,
}: {
  open: boolean;
  initialTab?: ServerSettingsTab;
  guild: Guild | null;
  ownedGuilds: Guild[];
  instancePolicy: InstancePolicyResponse | null;
  onPolicyUpdated: (p: InstancePolicyResponse) => void;
  selfId: string;
  voiceChannels: Channel[];
  members: Member[];
  roles: GuildRole[];
  emojis: GuildEmoji[];
  stickers: GuildSticker[];
  sounds: SoundboardClip[];
  myPerms: number;
  canActOnMember: (m: Member) => boolean;
  onAssignRoles: (m: Member) => void;
  onTimeoutMember: (m: Member, secs: number) => void;
  onKickMember: (m: Member) => void;
  onBanMember: (m: Member) => void;
  onReloadAll: () => void;
  onClose: () => void;
}) {
  const canServer = hasPerm(myPerms, PERM.MANAGE_SERVER);
  const canRoles = hasPerm(myPerms, PERM.MANAGE_ROLES);
  const canInvites = canServer || hasPerm(myPerms, PERM.CREATE_INVITES);
  const canExpressions = canServer || hasPerm(myPerms, PERM.MANAGE_EXPRESSIONS);
  const canKick = hasPerm(myPerms, PERM.KICK_MEMBERS);
  const canBans = hasPerm(myPerms, PERM.BAN_MEMBERS);
  const canMembers = canServer || canRoles || canKick || canBans;
  const canAudit = canServer || hasPerm(myPerms, PERM.VIEW_AUDIT_LOG);
  const isOwner = guild?.owner_id === selfId;
  const isPrimaryAdmin = Boolean(guild?.is_primary && instancePolicy?.quota.is_instance_admin);
  const canSecurity = canServer || isOwner || isPrimaryAdmin;

  const [tab, setTab] = useState<ServerSettingsTab>(initialTab);

  // Overview state
  const [serverName, setServerName] = useState("");
  const [serverDesc, setServerDesc] = useState("");
  const [afkChanId, setAfkChanId] = useState("__none__");
  const [afkSecs, setAfkSecs] = useState("300");
  const [busy, setBusy] = useState(false);

  // Guild Icon & Banner cropper state
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropTarget, setCropTarget] = useState<"icon" | "banner">("icon");
  const iconFileRef = useRef<HTMLInputElement>(null);
  const bannerFileRef = useRef<HTMLInputElement>(null);

  // Roles editor state
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [roleName, setRoleName] = useState("");
  const [roleColor, setRoleColor] = useState("#5865f2");
  const [rolePerms, setRolePerms] = useState(0);
  const [roleHoist, setRoleHoist] = useState(false);
  const [roleIcon, setRoleIcon] = useState("");
  const [roleMaxServers, setRoleMaxServers] = useState("0");
  const [dragRoleId, setDragRoleId] = useState<string | null>(null);
  const [roleDropHint, setRoleDropHint] = useState<{ id: string; pos: "before" | "after" } | null>(null);

  // Security & Instance Policy state
  const [verLevel, setVerLevel] = useState("0");
  const [invitesPaused, setInvitesPaused] = useState(false);
  const [regMode, setRegMode] = useState<"open" | "closed">("open");
  const [autoJoinPrimary, setAutoJoinPrimary] = useState(false);
  const [primaryGuildPick, setPrimaryGuildPick] = useState("");
  const [maxChans, setMaxChans] = useState("50");
  const [maxCats, setMaxCats] = useState("20");
  const [maxRoles, setMaxRoles] = useState("30");
  const [maxMems, setMaxMems] = useState("500");
  const [maxUploadMb, setMaxUploadMb] = useState("10");
  const [transferTarget, setTransferTarget] = useState("");
  const [transferPw, setTransferPw] = useState("");

  // Members tab state
  const [memberSearch, setMemberSearch] = useState("");
  const [memberRoleFilter, setMemberRoleFilter] = useState("__all__");

  // AutoMod state
  const [automod, setAutomod] = useState<AutoModConfig>({
    enabled: false,
    blocked_words: [],
    block_links: false,
    max_mentions: 0,
    action: "block",
    timeout_secs: 300,
  });
  const [automodWordsText, setAutomodWordsText] = useState("");

  // Invites state
  const [invites, setInvites] = useState<GuildInvite[]>([]);
  const [invExp, setInvExp] = useState("86400");
  const [invUses, setInvUses] = useState("0");

  // Emojis upload state
  const [emojiName, setEmojiName] = useState("");
  const emojiFileRef = useRef<HTMLInputElement>(null);

  // Stickers upload state
  const [stickerName, setStickerName] = useState("");
  const [stickerDesc, setStickerDesc] = useState("");
  const stickerFileRef = useRef<HTMLInputElement>(null);

  // Soundboard upload state
  const [soundName, setSoundName] = useState("");
  const [soundEmoji, setSoundEmoji] = useState("🔊");
  const soundFileRef = useRef<HTMLInputElement>(null);

  // Templates state
  const [templates, setTemplates] = useState<ServerTemplate[]>([]);
  const [tplName, setTplName] = useState("");
  const [tplDesc, setTplDesc] = useState("");

  // Bans & Audit Log state
  const [bans, setBans] = useState<BanEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingSub, setLoadingSub] = useState(false);

  // Sovereign Node Region & Identity state (Instance Admin)
  const [nodeNameIn, setNodeNameIn] = useState("");
  const [nodeCountryIn, setNodeCountryIn] = useState("");
  const [nodeRegionIn, setNodeRegionIn] = useState("");

  useEffect(() => {
    if (!open) return;
    void api<NodeInfo>("/node/info")
      .then((info) => {
        setNodeNameIn(info.name || "");
        setNodeCountryIn(info.country_code || "");
        setNodeRegionIn(info.region || "");
      })
      .catch(() => {});
  }, [open]);

  async function saveNodeIdentity() {
    if (!nodeNameIn.trim() || busy) return;
    setBusy(true);
    try {
      await api<NodeInfo>("/node/info", "PATCH", {
        name: nodeNameIn.trim(),
        country_code: nodeCountryIn.trim().toUpperCase().slice(0, 2),
        region: nodeRegionIn.trim(),
      });
      const aid = nodeManager.getActiveNodeId();
      if (aid) await nodeManager.refreshNodeInfo(aid);
      toast("Node identity & region updated");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!open || !guild) return;
    setTab(initialTab);
    setServerName(guild.name);
    setServerDesc(guild.description ?? "");
    setAfkChanId(guild.afk_channel_id || "__none__");
    setAfkSecs(String(guild.afk_timeout_secs ?? 300));
    setVerLevel(String(guild.verification_level ?? 0));
    setInvitesPaused(Boolean(guild.invites_paused));
    setMemberSearch("");
    setMemberRoleFilter("__all__");
    setTransferTarget("");
    setTransferPw("");
  }, [open, guild?.id, initialTab]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || !instancePolicy) return;
    const st = instancePolicy.settings;
    setRegMode(st.registration_mode);
    setAutoJoinPrimary(st.auto_join_primary);
    setPrimaryGuildPick(st.primary_guild_id ?? "");
    setMaxChans(String(st.max_channels_per_guild));
    setMaxCats(String(st.max_categories_per_guild));
    setMaxRoles(String(st.max_roles_per_guild));
    setMaxMems(String(st.max_members_per_guild));
    setMaxUploadMb(String(st.max_upload_mb));
  }, [open, instancePolicy]);

  useEffect(() => {
    if (!open || !guild) return;
    setServerName(guild.name);
    setServerDesc(guild.description ?? "");
    setAfkChanId(guild.afk_channel_id || "__none__");
    setAfkSecs(String(guild.afk_timeout_secs ?? 300));
    setVerLevel(String(guild.verification_level ?? 0));
    setInvitesPaused(Boolean(guild.invites_paused));
  }, [guild?.name, guild?.description, guild?.afk_channel_id, guild?.afk_timeout_secs, guild?.verification_level, guild?.invites_paused]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedRole = roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null;

  useEffect(() => {
    if (!selectedRole) return;
    setSelectedRoleId(selectedRole.id);
    setRoleName(selectedRole.name);
    setRoleColor(selectedRole.color);
    setRolePerms(selectedRole.permissions);
    setRoleHoist(Boolean(selectedRole.hoist));
    setRoleIcon(selectedRole.icon ?? "");
    setRoleMaxServers(String(selectedRole.max_owned_servers ?? 0));
  }, [selectedRole?.id, selectedRole?.name, selectedRole?.color, selectedRole?.permissions, selectedRole?.hoist, selectedRole?.icon, selectedRole?.max_owned_servers]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTabData = useCallback(async () => {
    if (!open || !guild) return;
    if (tab === "invites" && canInvites) {
      setLoadingSub(true);
      api<GuildInvite[]>(`/guilds/${guild.id}/invites`).then(setInvites).catch(() => {}).finally(() => setLoadingSub(false));
    } else if (tab === "automod" && canServer) {
      setLoadingSub(true);
      api<AutoModConfig>(`/guilds/${guild.id}/automod`)
        .then((cfg) => {
          setAutomod(cfg);
          setAutomodWordsText(cfg.blocked_words.join(", "));
        })
        .catch(() => {})
        .finally(() => setLoadingSub(false));
    } else if (tab === "templates" && canServer) {
      setLoadingSub(true);
      api<ServerTemplate[]>(`/guilds/${guild.id}/templates`).then(setTemplates).catch(() => {}).finally(() => setLoadingSub(false));
    } else if (tab === "bans" && canBans) {
      setLoadingSub(true);
      api<BanEntry[]>(`/guilds/${guild.id}/bans`).then(setBans).catch(() => {}).finally(() => setLoadingSub(false));
    } else if (tab === "audit" && canAudit) {
      setLoadingSub(true);
      api<AuditLogEntry[]>(`/guilds/${guild.id}/audit-logs`).then(setAuditLogs).catch(() => {}).finally(() => setLoadingSub(false));
    }
  }, [canAudit, canBans, canInvites, canServer, guild, open, tab]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return members.filter((m) => {
      if (q && !m.username.toLowerCase().includes(q)) return false;
      if (memberRoleFilter === "__staff__") return m.role === "owner" || m.role === "admin";
      if (memberRoleFilter !== "__all__") return Boolean(m.roles?.some((r) => r.id === memberRoleFilter));
      return true;
    });
  }, [memberRoleFilter, memberSearch, members]);

  if (!guild) return null;

  const customRolesOrdered = roles.filter((r) => !r.is_default);
  const selectedCustomIdx = selectedRole && !selectedRole.is_default
    ? customRolesOrdered.findIndex((r) => r.id === selectedRole.id)
    : -1;

  // ---- Handlers ----
  async function saveOverview() {
    if (!guild || !serverName.trim() || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}`, "PATCH", {
        name: serverName.trim(),
        description: serverDesc.trim(),
        afk_channel_id: afkChanId === "__none__" ? "" : afkChanId,
        afk_timeout_secs: Number.parseInt(afkSecs, 10) || 0,
      });
      toast("Server settings saved");
      onReloadAll();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  function handleBrandPick(target: "icon" | "banner", file: File | undefined | null) {
    if (!file) return;
    if (iconFileRef.current) iconFileRef.current.value = "";
    if (bannerFileRef.current) bannerFileRef.current.value = "";
    if (!file.type.startsWith("image/")) {
      toast("Please choose an image file", "error");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast("Source image exceeds the 10 MB limit", "error");
      return;
    }
    setCropTarget(target);
    setCropFile(file);
  }

  async function uploadCroppedBrand(cropped: File) {
    if (!guild) return;
    setBusy(true);
    try {
      if (cropTarget === "icon") {
        await uploadGuildIcon(guild.id, cropped);
        toast("Server icon updated");
      } else {
        await uploadGuildBanner(guild.id, cropped);
        toast("Server banner updated");
      }
      setCropFile(null);
      onReloadAll();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function removeBrand(target: "icon" | "banner") {
    if (!guild || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/${target}`, "DELETE");
      toast(target === "icon" ? "Server icon removed" : "Server banner removed");
      onReloadAll();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function createRole() {
    if (!guild || busy) return;
    setBusy(true);
    try {
      const created = await api<GuildRole>(`/guilds/${guild.id}/roles`, "POST", {
        name: "New Role",
        color: ROLE_COLORS[roles.length % ROLE_COLORS.length],
        permissions: 0,
        hoist: false,
        icon: "",
      });
      setSelectedRoleId(created.id);
      onReloadAll();
      toast("Role created");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveRole() {
    if (!guild || !selectedRole || busy) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        name: selectedRole.is_default ? undefined : roleName.trim(),
        color: roleColor,
        permissions: rolePerms,
        hoist: selectedRole.is_default ? false : roleHoist,
        icon: selectedRole.is_default ? "" : roleIcon.trim(),
      };
      if (isPrimaryAdmin) {
        body.max_owned_servers = Number.parseInt(roleMaxServers, 10) || 0;
      }
      await api(`/guilds/${guild.id}/roles/${selectedRole.id}`, "PATCH", body);
      onReloadAll();
      toast("Role saved");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveServerSecurity() {
    if (!guild || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}`, "PATCH", {
        verification_level: Number.parseInt(verLevel, 10) || 0,
        invites_paused: invitesPaused,
      });
      onReloadAll();
      toast("Server security settings saved");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function savePlatformPolicy() {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await api<InstancePolicyResponse>("/instance/policy", "PUT", {
        primary_guild_id: primaryGuildPick || undefined,
        registration_mode: regMode,
        auto_join_primary: autoJoinPrimary,
        max_channels_per_guild: Number.parseInt(maxChans, 10) || 50,
        max_categories_per_guild: Number.parseInt(maxCats, 10) || 20,
        max_roles_per_guild: Number.parseInt(maxRoles, 10) || 30,
        max_members_per_guild: Number.parseInt(maxMems, 10) || 500,
        max_upload_mb: Number.parseInt(maxUploadMb, 10) || 10,
      });
      onPolicyUpdated(updated);
      onReloadAll();
      toast("Platform governance policy saved");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function transferServerOwnership() {
    if (!guild || !transferTarget || !transferPw || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/transfer`, "POST", {
        target_user_id: transferTarget,
        password: transferPw,
      });
      setTransferTarget("");
      setTransferPw("");
      onReloadAll();
      toast("Server ownership transferred");
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function reorderRolesByIds(nextIds: string[]) {
    if (!guild || busy || nextIds.length === 0) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/roles/reorder`, "PUT", { ids: nextIds });
      onReloadAll();
      toast("Role order updated");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function reorderSelectedRole(dir: -1 | 1) {
    if (!guild || !selectedRole || selectedCustomIdx < 0 || busy) return;
    const swapIdx = selectedCustomIdx + dir;
    if (swapIdx < 0 || swapIdx >= customRolesOrdered.length) return;
    const ids = customRolesOrdered.map((r) => r.id);
    const [moved] = ids.splice(selectedCustomIdx, 1);
    ids.splice(swapIdx, 0, moved);
    await reorderRolesByIds(ids);
  }

  function handleRoleDrop(draggedId: string, targetId: string, pos: "before" | "after") {
    if (draggedId === targetId) return;
    const ids = customRolesOrdered.map((r) => r.id).filter((id) => id !== draggedId);
    const idx = ids.indexOf(targetId);
    if (idx < 0) return;
    ids.splice(pos === "after" ? idx + 1 : idx, 0, draggedId);
    void reorderRolesByIds(ids);
  }

  async function deleteRole() {
    if (!guild || !selectedRole || selectedRole.is_default || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/roles/${selectedRole.id}`, "DELETE");
      setSelectedRoleId(null);
      onReloadAll();
      toast("Role deleted");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveAutoMod() {
    if (!guild || busy) return;
    setBusy(true);
    try {
      const words = automodWordsText
        .split(/[,\n]/)
        .map((w) => w.trim())
        .filter(Boolean);
      const updated = await api<AutoModConfig>(`/guilds/${guild.id}/automod`, "PUT", {
        ...automod,
        blocked_words: words,
      });
      setAutomod(updated);
      setAutomodWordsText(updated.blocked_words.join(", "));
      toast("AutoMod settings saved");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function createInvite() {
    if (!guild || busy) return;
    setBusy(true);
    try {
      const created = await api<GuildInvite>(`/guilds/${guild.id}/invites`, "POST", {
        max_uses: Number.parseInt(invUses, 10) || 0,
        expires_in_secs: Number.parseInt(invExp, 10) || 0,
      });
      setInvites((prev) => [created, ...prev]);
      void navigator.clipboard?.writeText(created.code);
      toast(`Invite ${created.code} created & copied`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function revokeInvite(code: string) {
    if (!guild) return;
    try {
      await api(`/guilds/${guild.id}/invites/${encodeURIComponent(code)}`, "DELETE");
      setInvites((prev) => prev.filter((x) => x.code !== code));
      toast("Invite revoked");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function handleEmojiFile(file: File | undefined) {
    if (!guild || !file) return;
    const base = (emojiName.trim() || file.name.replace(/\.[^.]+$/, "")).replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 32);
    if (base.length < 2) {
      toast("Enter an emoji name (2-32 letters/numbers/_)", "error");
      return;
    }
    setBusy(true);
    try {
      await uploadGuildEmoji(guild.id, base, file);
      setEmojiName("");
      onReloadAll();
      toast(`Uploaded :${base}:`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
      if (emojiFileRef.current) emojiFileRef.current.value = "";
    }
  }

  async function removeEmoji(id: string) {
    if (!guild) return;
    try {
      await api(`/guilds/${guild.id}/emojis/${id}`, "DELETE");
      onReloadAll();
      toast("Emoji removed");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function handleStickerFile(file: File | undefined) {
    if (!guild || !file) return;
    const cleanName = (stickerName.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 32);
    if (!cleanName) {
      toast("Enter a sticker name", "error");
      return;
    }
    setBusy(true);
    try {
      await uploadGuildSticker(guild.id, cleanName, stickerDesc.trim(), file);
      setStickerName("");
      setStickerDesc("");
      onReloadAll();
      toast(`Uploaded sticker "${cleanName}"`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
      if (stickerFileRef.current) stickerFileRef.current.value = "";
    }
  }

  async function removeSticker(id: string) {
    if (!guild) return;
    try {
      await api(`/guilds/${guild.id}/stickers/${id}`, "DELETE");
      onReloadAll();
      toast("Sticker removed");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function handleSoundFile(file: File | undefined) {
    if (!guild || !file) return;
    const cleanName = (soundName.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 32);
    if (!cleanName) {
      toast("Enter a name for the sound clip", "error");
      return;
    }
    setBusy(true);
    try {
      await uploadGuildSound(guild.id, cleanName, soundEmoji.trim() || "🔊", file);
      setSoundName("");
      onReloadAll();
      toast(`Added sound "${cleanName}"`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
      if (soundFileRef.current) soundFileRef.current.value = "";
    }
  }

  async function removeSound(id: string) {
    if (!guild) return;
    try {
      await api(`/guilds/${guild.id}/soundboard/${id}`, "DELETE");
      onReloadAll();
      toast("Sound deleted");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function createTemplate() {
    if (!guild || !tplName.trim() || busy) return;
    setBusy(true);
    try {
      const created = await api<ServerTemplate>(`/guilds/${guild.id}/templates`, "POST", {
        name: tplName.trim(),
        description: tplDesc.trim(),
      });
      setTemplates((prev) => [created, ...prev]);
      setTplName("");
      setTplDesc("");
      void navigator.clipboard?.writeText(created.code);
      toast(`Template ${created.code} created & copied`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function deleteTemplate(code: string) {
    if (!guild) return;
    try {
      await api(`/guilds/${guild.id}/templates/${encodeURIComponent(code)}`, "DELETE");
      setTemplates((prev) => prev.filter((t) => t.code !== code));
      toast("Template deleted");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function unban(uid: string, username: string) {
    if (!guild) return;
    try {
      await api(`/guilds/${guild.id}/bans/${uid}`, "DELETE");
      setBans((prev) => prev.filter((b) => b.user_id !== uid));
      toast(`Unbanned ${username}`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  const roleDirty =
    !!selectedRole &&
    (roleName.trim() !== selectedRole.name ||
      roleColor !== selectedRole.color ||
      rolePerms !== selectedRole.permissions ||
      roleHoist !== Boolean(selectedRole.hoist) ||
      roleIcon.trim() !== (selectedRole.icon ?? "") ||
      (isPrimaryAdmin && (Number.parseInt(roleMaxServers, 10) || 0) !== (selectedRole.max_owned_servers ?? 0)));
  const customSounds = sounds.filter((s) => !s.builtin);
  const otherMembers = members.filter((m) => m.id !== selfId);
  const iconSrc = guildIconUrl(guild.id, guild.icon_updated_at);
  const bannerSrc = guildBannerUrl(guild.id, guild.banner_updated_at);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${guild.name}${guild.is_primary ? " (Main Server)" : ""} — Server Settings`}
      size="lg"
    >
      <div className="set-layout srv-set-layout">
        <nav className="set-nav">
          {canServer && (
            <button type="button" className={"set-nav-item" + (tab === "overview" ? " active" : "")} onClick={() => setTab("overview")}>
              <Settings size={15} strokeWidth={1.8} />
              <span>Overview</span>
            </button>
          )}
          {canRoles && (
            <button type="button" className={"set-nav-item" + (tab === "roles" ? " active" : "")} onClick={() => setTab("roles")}>
              <Shield size={15} strokeWidth={1.8} />
              <span>Roles</span>
            </button>
          )}
          {canMembers && (
            <button type="button" className={"set-nav-item" + (tab === "members" ? " active" : "")} onClick={() => setTab("members")}>
              <Users size={15} strokeWidth={1.8} />
              <span>Members ({members.length})</span>
            </button>
          )}
          {canSecurity && (
            <button type="button" className={"set-nav-item" + (tab === "security" ? " active" : "")} onClick={() => setTab("security")}>
              <Lock size={15} strokeWidth={1.8} />
              <span>Security &amp; Limits</span>
            </button>
          )}
          {(canServer || canInvites || canExpressions) && <div className="set-nav-sep" />}
          {canServer && (
            <button type="button" className={"set-nav-item" + (tab === "automod" ? " active" : "")} onClick={() => setTab("automod")}>
              <ShieldAlert size={15} strokeWidth={1.8} />
              <span>AutoMod</span>
            </button>
          )}
          {canInvites && (
            <button type="button" className={"set-nav-item" + (tab === "invites" ? " active" : "")} onClick={() => setTab("invites")}>
              <Link2 size={15} strokeWidth={1.8} />
              <span>Invites</span>
            </button>
          )}
          {canExpressions && (
            <>
              <button type="button" className={"set-nav-item" + (tab === "emojis" ? " active" : "")} onClick={() => setTab("emojis")}>
                <Smile size={15} strokeWidth={1.8} />
                <span>Emojis</span>
              </button>
              <button type="button" className={"set-nav-item" + (tab === "stickers" ? " active" : "")} onClick={() => setTab("stickers")}>
                <Sticker size={15} strokeWidth={1.8} />
                <span>Stickers</span>
              </button>
              <button type="button" className={"set-nav-item" + (tab === "soundboard" ? " active" : "")} onClick={() => setTab("soundboard")}>
                <Music size={15} strokeWidth={1.8} />
                <span>Soundboard</span>
              </button>
            </>
          )}
          {canServer && (
            <button type="button" className={"set-nav-item" + (tab === "templates" ? " active" : "")} onClick={() => setTab("templates")}>
              <Layers size={15} strokeWidth={1.8} />
              <span>Templates</span>
            </button>
          )}
          {(canBans || canAudit) && <div className="set-nav-sep" />}
          {canBans && (
            <button type="button" className={"set-nav-item" + (tab === "bans" ? " active" : "")} onClick={() => setTab("bans")}>
              <Ban size={15} strokeWidth={1.8} />
              <span>Bans</span>
            </button>
          )}
          {canAudit && (
            <button type="button" className={"set-nav-item" + (tab === "audit" ? " active" : "")} onClick={() => setTab("audit")}>
              <ScrollText size={15} strokeWidth={1.8} />
              <span>Audit Log</span>
            </button>
          )}
        </nav>

        <div className="set-pane srv-set-pane">
          {tab === "overview" && canServer && (
            <div className="set-section">
              <div className="srv-brand-grid">
                <div className="srv-icon-box">
                  <div className="srv-icon-preview">
                    {iconSrc ? (
                      <img src={iconSrc} alt={guild.name} />
                    ) : (
                      <span>{guild.name.slice(0, 2).toUpperCase()}</span>
                    )}
                  </div>
                  <div className="srv-brand-acts">
                    <div className="set-title">Server Icon</div>
                    <div className="set-hint">Shown in the Server Rail (1:1 square).</div>
                    <input
                      ref={iconFileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      hidden
                      onChange={(e) => handleBrandPick("icon", e.target.files?.[0])}
                    />
                    <div className="srv-brand-btns">
                      <Button size="sm" variant="secondary" loading={busy} icon={<Camera size={13} />} onClick={() => iconFileRef.current?.click()}>
                        {iconSrc ? "Change Icon" : "Upload Icon"}
                      </Button>
                      {iconSrc && (
                        <Button size="sm" variant="ghost" disabled={busy} icon={<Trash2 size={13} />} aria-label="Remove server icon" onClick={() => void removeBrand("icon")} />
                      )}
                    </div>
                  </div>
                </div>

                <div className="srv-banner-box">
                  <div
                    className={"srv-banner-preview" + (bannerSrc ? " has-img" : "")}
                    style={bannerSrc ? { backgroundImage: `url(${bannerSrc})` } : undefined}
                  >
                    {!bannerSrc && <span>16:9 Server Banner</span>}
                  </div>
                  <input
                    ref={bannerFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    hidden
                    onChange={(e) => handleBrandPick("banner", e.target.files?.[0])}
                  />
                  <div className="srv-brand-btns">
                    <Button size="sm" variant="secondary" loading={busy} icon={<ImageIcon size={13} />} onClick={() => bannerFileRef.current?.click()}>
                      {bannerSrc ? "Change Banner" : "Upload Banner"}
                    </Button>
                    {bannerSrc && (
                      <Button size="sm" variant="ghost" disabled={busy} icon={<Trash2 size={13} />} aria-label="Remove server banner" onClick={() => void removeBrand("banner")} />
                    )}
                  </div>
                </div>
              </div>

              <div className="field">
                <label htmlFor="srv-name-in">Server Name</label>
                <Input id="srv-name-in" maxLength={64} value={serverName} onValueChange={setServerName} />
              </div>

              <div className="field">
                <label htmlFor="srv-desc-in">Server Description</label>
                <textarea
                  id="srv-desc-in"
                  className="ui-textarea"
                  placeholder="Describe your community, rules, or games you play…"
                  maxLength={300}
                  rows={2}
                  value={serverDesc}
                  onChange={(e) => setServerDesc(e.target.value)}
                />
                <div className="set-hint">{serverDesc.length}/300 characters</div>
              </div>

              <div className="perm-group">
                <div className="perm-group-title">AFK Voice Channel (TeamSpeak / Discord Style)</div>
                <div className="set-grid-2">
                  <div className="field">
                    <label>Inactive Channel</label>
                    <Select
                      aria-label="AFK voice channel"
                      value={afkChanId}
                      onValueChange={setAfkChanId}
                      items={[
                        { value: "__none__", label: "No AFK Channel" },
                        ...voiceChannels.map((c) => ({ value: c.id, label: c.name })),
                      ]}
                    />
                  </div>
                  <div className="field">
                    <label>Move After Silence</label>
                    <Select aria-label="AFK timeout" value={afkSecs} onValueChange={setAfkSecs} items={AFK_TIMEOUTS} />
                  </div>
                </div>
                <div className="set-hint">Silent voice participants are automatically moved to the AFK channel and muted.</div>
              </div>

              <div className="ui-dialog-actions">
                <Button variant="primary" loading={busy} disabled={!serverName.trim()} onClick={() => void saveOverview()}>
                  Save Overview
                </Button>
              </div>
            </div>
          )}

          {tab === "roles" && canRoles && (
            <div className="roles-layout roles-embedded">
              <div className="roles-sidebar">
                <Button size="sm" variant="primary" icon={<Plus size={14} strokeWidth={2} />} loading={busy} block onClick={() => void createRole()}>
                  Create Role
                </Button>
                <div className="roles-list">
                  {roles.map((r) => {
                    const draggable = !r.is_default && !busy;
                    const isDraggingThis = dragRoleId === r.id;
                    const rHint = roleDropHint?.id === r.id ? roleDropHint.pos : null;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        draggable={draggable}
                        onDragStart={
                          draggable
                            ? (e) => {
                                setDragRoleId(r.id);
                                setRoleDropHint(null);
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", r.id);
                              }
                            : undefined
                        }
                        onDragOver={
                          draggable
                            ? (e) => {
                                if (!dragRoleId || dragRoleId === r.id) return;
                                e.preventDefault();
                                e.dataTransfer.dropEffect = "move";
                                const rect = e.currentTarget.getBoundingClientRect();
                                const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
                                setRoleDropHint({ id: r.id, pos });
                              }
                            : undefined
                        }
                        onDragLeave={() =>
                          setRoleDropHint((cur) => (cur?.id === r.id ? null : cur))
                        }
                        onDrop={
                          draggable
                            ? (e) => {
                                e.preventDefault();
                                const fromId = dragRoleId || e.dataTransfer.getData("text/plain");
                                const rect = e.currentTarget.getBoundingClientRect();
                                const pos = e.clientY - rect.top > rect.height / 2 ? "after" : "before";
                                if (fromId && fromId !== r.id) handleRoleDrop(fromId, r.id, pos);
                                setDragRoleId(null);
                                setRoleDropHint(null);
                              }
                            : undefined
                        }
                        onDragEnd={() => {
                          setDragRoleId(null);
                          setRoleDropHint(null);
                        }}
                        className={
                          "role-nav-item" +
                          (selectedRole?.id === r.id ? " active" : "") +
                          (draggable ? " draggable" : "") +
                          (isDraggingThis ? " dragging" : "") +
                          (rHint ? ` drop-${rHint}` : "")
                        }
                        onClick={() => setSelectedRoleId(r.id)}
                      >
                        {!r.is_default && <GripVertical size={12} className="drag-grip" aria-hidden="true" />}
                        <span className="role-dot" style={{ background: r.color }} />
                        {r.icon && <span className="role-ico-inline">{r.icon}</span>}
                        <span className="nav-label">{r.name}</span>
                        {guild.is_primary && r.max_owned_servers && r.max_owned_servers !== 0 ? (
                          <span className="role-quota-tag" title="Server creation quota">
                            {r.max_owned_servers < 0 ? "∞" : r.max_owned_servers}
                          </span>
                        ) : null}
                        {r.hoist && <span className="role-hoist-tag" title="Displayed separately">↑</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="set-hint roles-drag-hint">Drag roles to reorder hierarchy</div>
              </div>
              <div className="roles-editor">
                {selectedRole ? (
                  <>
                    <div className="role-head-bar">
                      <div className="role-preview-chip" style={{ borderColor: roleColor, color: roleColor }}>
                        {roleIcon.trim() ? <span>{roleIcon.trim()}</span> : <Shield size={13} strokeWidth={2} />}
                        <span>{roleName.trim() || selectedRole.name}</span>
                      </div>
                      <div className="role-head-acts">
                        {!selectedRole.is_default && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || selectedCustomIdx <= 0}
                              icon={<ArrowUp size={13} />}
                              title="Move role higher"
                              aria-label="Move role higher"
                              onClick={() => void reorderSelectedRole(-1)}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || selectedCustomIdx < 0 || selectedCustomIdx >= customRolesOrdered.length - 1}
                              icon={<ArrowDown size={13} />}
                              title="Move role lower"
                              aria-label="Move role lower"
                              onClick={() => void reorderSelectedRole(1)}
                            />
                            <Button size="sm" variant="ghost" disabled={busy} icon={<Trash2 size={14} />} onClick={() => void deleteRole()}>
                              Delete
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="primary"
                          loading={busy}
                          disabled={!roleDirty || (!selectedRole.is_default && !roleName.trim())}
                          onClick={() => void saveRole()}
                        >
                          Save Role
                        </Button>
                      </div>
                    </div>
                    {!selectedRole.is_default && (
                      <>
                        <div className="set-grid-2">
                          <div className="field">
                            <label htmlFor="srv-role-name">Role Name</label>
                            <Input id="srv-role-name" maxLength={32} value={roleName} onValueChange={setRoleName} />
                          </div>
                          <div className="field">
                            <label htmlFor="srv-role-icon">Role Icon (Emoji / Badge)</label>
                            <Input id="srv-role-icon" placeholder="e.g. 👑 or 🛡️" maxLength={8} value={roleIcon} onValueChange={setRoleIcon} />
                          </div>
                        </div>

                        <div className="role-icon-presets">
                          {ROLE_ICON_PRESETS.map((ic) => (
                            <button
                              key={ic}
                              type="button"
                              className={"role-icon-btn" + (roleIcon === ic ? " active" : "")}
                              onClick={() => setRoleIcon(ic)}
                            >
                              {ic}
                            </button>
                          ))}
                          {roleIcon && (
                            <button type="button" className="role-icon-btn clear" onClick={() => setRoleIcon("")}>
                              Clear
                            </button>
                          )}
                        </div>

                        <div className="set-toggle">
                          <div>
                            <div className="set-title">Display role members separately (Hoist)</div>
                            <div className="set-hint">Groups online members with this role under their own section in the Members list.</div>
                          </div>
                          <Switch aria-label="Display role members separately" checked={roleHoist} onCheckedChange={setRoleHoist} />
                        </div>
                      </>
                    )}
                    {isPrimaryAdmin && (
                      <div className="gov-card">
                        <div className="gov-card-head">
                          <Crown size={14} strokeWidth={2} />
                          <span>Main Server Policy — Server Creation Quota</span>
                        </div>
                        <div className="field">
                          <label>Maximum Servers Members With This Role Can Own</label>
                          <Select
                            aria-label="Role server creation quota"
                            value={roleMaxServers}
                            onValueChange={setRoleMaxServers}
                            items={SERVER_QUOTA_OPTS}
                          />
                        </div>
                        <div className="set-hint">
                          Members take the highest quota among all their roles in <b>{guild.name}</b>. Set to 0 to prevent server creation.
                        </div>
                      </div>
                    )}
                    <div className="field">
                      <label>Role Color</label>
                      <div className="color-swatches">
                        {ROLE_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={"swatch" + (roleColor.toLowerCase() === c ? " active" : "")}
                            style={{ background: c }}
                            aria-label={`Color ${c}`}
                            onClick={() => setRoleColor(c)}
                          >
                            {roleColor.toLowerCase() === c && <Check size={13} strokeWidth={2.6} />}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="perm-groups">
                      {PERM_GROUPS.map((grp) => (
                        <div key={grp} className="perm-group">
                          <div className="perm-group-title">{grp}</div>
                          {PERMISSION_LIST.filter((p) => p.group === grp).map((p) => (
                            <div className="set-toggle" key={p.bit}>
                              <div>
                                <div className="set-title">{p.label}</div>
                                <div className="set-hint">{p.desc}</div>
                              </div>
                              <Switch
                                aria-label={p.label}
                                checked={hasPermBit(rolePerms, p.bit)}
                                onCheckedChange={(on) => setRolePerms((cur) => (on ? setPermBit(cur, p.bit) : clearPermBit(cur, p.bit)))}
                              />
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="side-empty">No roles yet.</p>
                )}
              </div>
            </div>
          )}

          {tab === "members" && canMembers && (
            <div className="set-section">
              <div className="members-toolbar">
                <div className="ep-search members-search-box">
                  <Search size={14} strokeWidth={2} />
                  <input
                    type="text"
                    aria-label="Search members"
                    placeholder="Search members by username…"
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                  />
                </div>
                <Select
                  aria-label="Filter members by role"
                  value={memberRoleFilter}
                  onValueChange={setMemberRoleFilter}
                  items={[
                    { value: "__all__", label: `All Members (${members.length})` },
                    { value: "__staff__", label: "Owner & Admins" },
                    ...customRolesOrdered.map((r) => ({ value: r.id, label: `${r.icon ? `${r.icon} ` : ""}${r.name}` })),
                  ]}
                />
              </div>

              <div className="set-hint">Showing {filteredMembers.length} of {members.length} members</div>

              <div className="srv-table">
                {filteredMembers.map((m) => {
                  const canAct = canActOnMember(m) && m.id !== selfId;
                  const topRole = m.roles?.[0];
                  const isTimedOut = Boolean(m.timed_out_until && m.timed_out_until > Date.now() / 1000);
                  return (
                    <div className="srv-list-row members-admin-row" key={m.id}>
                      <Avatar
                        name={m.username}
                        userId={m.id}
                        avatarUpdatedAt={m.avatar_updated_at}
                        size={32}
                        online={m.online}
                        presenceStatus={m.presence_status}
                      />
                      <div className="srv-list-meta">
                        <div className="audit-line">
                          <b style={topRole ? { color: topRole.color } : undefined}>
                            {topRole?.icon && <span className="role-ico-inline">{topRole.icon}</span>}
                            {m.username}
                          </b>
                          {m.role !== "member" && (
                            <span className={"role-pill " + m.role}>{m.role === "owner" ? "Owner" : "Admin"}</span>
                          )}
                          {(m.roles ?? []).map((r) => (
                            <span key={r.id} className="role-pill custom" style={{ borderColor: r.color, color: r.color }}>
                              {r.icon ? `${r.icon} ` : ""}{r.name}
                            </span>
                          ))}
                          {isTimedOut && <span className="audit-pill">Timed out</span>}
                        </div>
                        <small>Joined {fmtShortDate(m.joined_at)} · {m.online ? "Online" : "Offline"}</small>
                      </div>
                      <div className="members-admin-acts">
                        {canRoles && canActOnMember(m) && (
                          <Button size="sm" variant="secondary" icon={<Shield size={13} />} onClick={() => onAssignRoles(m)}>
                            Roles
                          </Button>
                        )}
                        {canKick && canAct && (
                          <>
                            <Button
                              size="sm"
                              variant={isTimedOut ? "primary" : "ghost"}
                              icon={<Clock size={13} />}
                              title={isTimedOut ? "Remove timeout" : "Timeout for 5 minutes"}
                              onClick={() => onTimeoutMember(m, isTimedOut ? 0 : 300)}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<UserMinus size={13} />}
                              title={`Kick ${m.username}`}
                              onClick={() => onKickMember(m)}
                            />
                          </>
                        )}
                        {canBans && canAct && (
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<Ban size={13} />}
                            title={`Ban ${m.username}`}
                            onClick={() => onBanMember(m)}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
                {filteredMembers.length === 0 && <p className="side-empty">No members match your filter.</p>}
              </div>
            </div>
          )}

          {tab === "security" && canSecurity && (
            <div className="set-section">
              {canServer && (
                <div className="perm-group">
                  <div className="perm-group-title">Server Safety &amp; Anti-Raid Protection</div>
                  <div className="field">
                    <label>Chat Verification Level</label>
                    <Select
                      aria-label="Chat verification level"
                      value={verLevel}
                      onValueChange={setVerLevel}
                      items={VERIFICATION_OPTS}
                    />
                    <div className="set-hint">Blocks brand-new raid accounts from posting in channels or threads. Moderators bypass.</div>
                  </div>
                  <div className="set-toggle">
                    <div>
                      <div className="set-title">Pause All Invites (Emergency Lockdown)</div>
                      <div className="set-hint">Temporarily prevents any new users from joining via permanent or managed invite codes.</div>
                    </div>
                    <Switch aria-label="Pause all invites" checked={invitesPaused} onCheckedChange={setInvitesPaused} />
                  </div>
                  <div>
                    <Button size="sm" variant="primary" loading={busy} onClick={() => void saveServerSecurity()}>
                      Save Server Security
                    </Button>
                  </div>
                </div>
              )}

              {instancePolicy?.quota.is_instance_admin && (
                <div className="gov-card">
                  <div className="gov-card-head">
                    <Crown size={15} strokeWidth={2} />
                    <span>Platform Governance &amp; Global Anti-Abuse Limits</span>
                  </div>
                  <div className="set-hint">
                    Controls platform-wide rules for this Tiscord instance. Server creation quotas are governed by roles in the Primary Hub Server.
                  </div>

                  {ownedGuilds.length > 0 && (
                    <div className="field">
                      <label>Primary Hub Server (Controls Role Server-Creation Quotas)</label>
                      <Select
                        aria-label="Primary hub server"
                        value={primaryGuildPick}
                        onValueChange={setPrimaryGuildPick}
                        items={ownedGuilds.map((g) => ({ value: g.id, label: g.name }))}
                      />
                    </div>
                  )}

                  <div className="field">
                    <label>New Account Registrations</label>
                    <Segmented
                      block
                      aria-label="New account registrations"
                      value={regMode}
                      onValueChange={(v) => setRegMode(v === "closed" ? "closed" : "open")}
                      items={[
                        { value: "open", label: "Open (Anyone can register)" },
                        { value: "closed", label: "Closed (Pause signups)" },
                      ]}
                    />
                  </div>

                  <div className="set-toggle">
                    <div>
                      <div className="set-title">Auto-Join New Users to Main Server</div>
                      <div className="set-hint">Automatically adds newly registered accounts to your Primary Hub Server so they land inside your community immediately.</div>
                    </div>
                    <Switch aria-label="Auto-join new users to main server" checked={autoJoinPrimary} onCheckedChange={setAutoJoinPrimary} />
                  </div>

                  <div className="set-grid-2">
                    <div className="field">
                      <label htmlFor="lim-ch">Max Channels / Server (5–200)</label>
                      <Input id="lim-ch" type="number" min={5} max={200} value={maxChans} onValueChange={setMaxChans} />
                    </div>
                    <div className="field">
                      <label htmlFor="lim-cat">Max Categories / Server (2–50)</label>
                      <Input id="lim-cat" type="number" min={2} max={50} value={maxCats} onValueChange={setMaxCats} />
                    </div>
                    <div className="field">
                      <label htmlFor="lim-role">Max Roles / Server (5–100)</label>
                      <Input id="lim-role" type="number" min={5} max={100} value={maxRoles} onValueChange={setMaxRoles} />
                    </div>
                    <div className="field">
                      <label htmlFor="lim-mem">Max Members / Server (10–10000)</label>
                      <Input id="lim-mem" type="number" min={10} max={10000} value={maxMems} onValueChange={setMaxMems} />
                    </div>
                    <div className="field">
                      <label htmlFor="lim-mb">Max File Upload Size (1–50 MB)</label>
                      <Input id="lim-mb" type="number" min={1} max={50} value={maxUploadMb} onValueChange={setMaxUploadMb} />
                    </div>
                  </div>

                  <div>
                    <Button size="sm" variant="primary" loading={busy} onClick={() => void savePlatformPolicy()}>
                      Save Platform Policy
                    </Button>
                  </div>

                  <div className="perm-group-title" style={{ marginTop: 14 }}>Sovereign Node Identity &amp; Region</div>
                  <div className="set-hint">
                    Label this Tiscord node so Multi-Node clients see its country badge and region (e.g. IR · Tehran or DE · Frankfurt).
                  </div>
                  <div className="set-grid-2">
                    <div className="field">
                      <label htmlFor="node-nm-in">Node Display Name</label>
                      <Input id="node-nm-in" placeholder="e.g. Iran Private Node" maxLength={64} value={nodeNameIn} onValueChange={setNodeNameIn} />
                    </div>
                    <div className="field">
                      <label htmlFor="node-cc-in">Country Code (ISO-2)</label>
                      <Input id="node-cc-in" placeholder="IR, DE, TR, NL…" maxLength={2} value={nodeCountryIn} onValueChange={setNodeCountryIn} />
                    </div>
                    <div className="field">
                      <label htmlFor="node-rg-in">Region / City</label>
                      <Input id="node-rg-in" placeholder="e.g. Tehran, Frankfurt" maxLength={64} value={nodeRegionIn} onValueChange={setNodeRegionIn} />
                    </div>
                  </div>
                  <div>
                    <Button size="sm" variant="secondary" loading={busy} disabled={!nodeNameIn.trim()} onClick={() => void saveNodeIdentity()}>
                      Save Node Info
                    </Button>
                  </div>
                </div>
              )}

              {isOwner && otherMembers.length > 0 && (
                <div className="danger-zone">
                  <div className="perm-group-title">Transfer Server Ownership</div>
                  <div className="set-hint">
                    Hand full ownership of <b>{guild.name}</b> to another member. You will remain an Admin. Password confirmation is required.
                  </div>
                  <div className="set-grid-2">
                    <div className="field">
                      <label>New Owner</label>
                      <Select
                        aria-label="New server owner"
                        value={transferTarget}
                        onValueChange={setTransferTarget}
                        placeholder="Choose a member…"
                        items={otherMembers.map((m) => ({ value: m.id, label: m.username }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="tr-pw">Your Password</label>
                      <Input
                        id="tr-pw"
                        type="password"
                        placeholder="Confirm your password"
                        value={transferPw}
                        onValueChange={setTransferPw}
                      />
                    </div>
                  </div>
                  <div>
                    <Button
                      size="sm"
                      variant="danger"
                      loading={busy}
                      disabled={!transferTarget || !transferPw}
                      onClick={() => void transferServerOwnership()}
                    >
                      Transfer Ownership
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "automod" && canServer && (
            <div className="set-section">
              {guild.is_encrypted && (
                <div className="e2ee-banner warn" style={{ borderRadius: 8, marginBottom: 8 }}>
                  <Lock size={15} strokeWidth={2} />
                  <span>
                    <strong>Server-side AutoMod is disabled for PQ-E2EE servers</strong> because the server never sees
                    plaintext message content.
                  </span>
                </div>
              )}
              {loadingSub ? (
                <div className="search-empty"><Spinner size={18} /></div>
              ) : (
                <>
                  <div className="set-toggle">
                    <div>
                      <div className="set-title">Enable AutoMod</div>
                      <div className="set-hint">Automatically screens channel &amp; thread messages before posting. Moderators bypass AutoMod.</div>
                    </div>
                    <Switch
                      aria-label="Enable AutoMod"
                      checked={automod.enabled}
                      onCheckedChange={(enabled) => setAutomod((a) => ({ ...a, enabled }))}
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="am-words">Blocked Words / Phrases</label>
                    <textarea
                      id="am-words"
                      className="ui-textarea"
                      placeholder="Separate words with commas or new lines (e.g. scam, spamlink, badword)"
                      rows={3}
                      value={automodWordsText}
                      onChange={(e) => setAutomodWordsText(e.target.value)}
                    />
                    <div className="set-hint">Case-insensitive substring matching (up to 200 entries).</div>
                  </div>

                  <div className="set-toggle">
                    <div>
                      <div className="set-title">Block External Links</div>
                      <div className="set-hint">Prevents regular members from posting URLs or bare domains (e.g. site.com).</div>
                    </div>
                    <Switch
                      aria-label="Block external links"
                      checked={automod.block_links}
                      onCheckedChange={(block_links) => setAutomod((a) => ({ ...a, block_links }))}
                    />
                  </div>

                  <div className="set-grid-2">
                    <div className="field">
                      <label htmlFor="am-mentions">Max @Mentions per Message (0 = off)</label>
                      <Input
                        id="am-mentions"
                        type="number"
                        min={0}
                        max={50}
                        value={String(automod.max_mentions)}
                        onValueChange={(v) => setAutomod((a) => ({ ...a, max_mentions: Math.max(0, Math.min(50, Number.parseInt(v, 10) || 0)) }))}
                      />
                    </div>
                    <div className="field">
                      <label>Action on Violation</label>
                      <Segmented
                        block
                        aria-label="AutoMod action"
                        value={automod.action}
                        onValueChange={(v) => setAutomod((a) => ({ ...a, action: v === "timeout" ? "timeout" : "block" }))}
                        items={[
                          { value: "block", label: "Block Only" },
                          { value: "timeout", label: "Block & Timeout" },
                        ]}
                      />
                    </div>
                  </div>

                  {automod.action === "timeout" && (
                    <div className="field">
                      <label>Auto-Timeout Duration</label>
                      <Select
                        aria-label="AutoMod timeout duration"
                        value={String(automod.timeout_secs)}
                        onValueChange={(v) => setAutomod((a) => ({ ...a, timeout_secs: Number.parseInt(v, 10) || 300 }))}
                        items={AUTOMOD_TIMEOUTS}
                      />
                    </div>
                  )}

                  <div className="ui-dialog-actions">
                    <Button variant="primary" loading={busy} onClick={() => void saveAutoMod()}>
                      Save AutoMod Policy
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "invites" && canInvites && (
            <div className="set-section">
              <div className="perm-group">
                <div className="perm-group-title">Create Managed Invite Code</div>
                <div className="set-grid-2">
                  <div className="field">
                    <label>Expiration</label>
                    <Select aria-label="Invite expiration" value={invExp} onValueChange={setInvExp} items={INVITE_EXPIRY} />
                  </div>
                  <div className="field">
                    <label>Max Uses</label>
                    <Select aria-label="Invite max uses" value={invUses} onValueChange={setInvUses} items={INVITE_USES} />
                  </div>
                </div>
                <Button size="sm" variant="primary" loading={busy} icon={<Plus size={14} />} onClick={() => void createInvite()}>
                  Generate Invite Code
                </Button>
              </div>

              {loadingSub ? (
                <div className="search-empty"><Spinner size={18} /></div>
              ) : invites.length === 0 ? (
                <p className="side-empty">No custom invites created yet. Your default permanent invite code is <code>{guild.invite_code}</code>.</p>
              ) : (
                <div className="srv-table">
                  {invites.map((inv) => {
                    const expired = !!inv.expires_at && inv.expires_at <= Date.now() / 1000;
                    const maxed = inv.max_uses > 0 && inv.uses >= inv.max_uses;
                    return (
                      <div className="srv-list-row" key={inv.code}>
                        <div className="srv-list-meta">
                          <code>{inv.code}</code>
                          <small>
                            By {inv.creator_name} · {inv.uses}/{inv.max_uses === 0 ? "∞" : inv.max_uses} uses ·{" "}
                            {expired ? "Expired" : maxed ? "Limit reached" : inv.expires_at ? `Expires ${fmtDate(inv.expires_at)}` : "Never expires"}
                          </small>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Copy size={13} />}
                          aria-label={`Copy ${inv.code}`}
                          onClick={() => { void navigator.clipboard?.writeText(inv.code); toast("Invite code copied"); }}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 size={13} />}
                          aria-label={`Revoke ${inv.code}`}
                          onClick={() => void revokeInvite(inv.code)}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "emojis" && canExpressions && (
            <div className="set-section">
              <div className="perm-group">
                <div className="perm-group-title">Upload Custom Emoji (PNG, JPEG, GIF, WebP — max 512 KB)</div>
                <div className="srv-upload-row">
                  <Input placeholder="emoji_name (e.g. pepe_gg)" maxLength={32} value={emojiName} onValueChange={setEmojiName} />
                  <input ref={emojiFileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => void handleEmojiFile(e.target.files?.[0])} />
                  <Button variant="primary" loading={busy} icon={<Upload size={14} />} onClick={() => emojiFileRef.current?.click()}>
                    Upload Image
                  </Button>
                </div>
                <div className="set-hint">Type <code>:emoji_name:</code> in chat or pick it from the Emoji Picker and reactions.</div>
              </div>

              {emojis.length === 0 ? (
                <p className="side-empty">No custom emojis uploaded yet.</p>
              ) : (
                <div className="emoji-admin-grid">
                  {emojis.map((e) => (
                    <div className="emoji-admin-card" key={e.id}>
                      <img src={emojiUrl(e.id)} alt={`:${e.name}:`} />
                      <span>:{e.name}:</span>
                      <button type="button" className="toast-x" title="Delete emoji" onClick={() => void removeEmoji(e.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "stickers" && canExpressions && (
            <div className="set-section">
              <div className="perm-group">
                <div className="perm-group-title">Upload Custom Sticker (PNG, JPEG, GIF, WebP — max 1 MB)</div>
                <div className="srv-upload-row">
                  <Input placeholder="Sticker name (e.g. GG Wave)" maxLength={32} value={stickerName} onValueChange={setStickerName} />
                  <Input placeholder="Optional tag / description" maxLength={120} value={stickerDesc} onValueChange={setStickerDesc} />
                  <input ref={stickerFileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => void handleStickerFile(e.target.files?.[0])} />
                  <Button variant="primary" loading={busy} icon={<Upload size={14} />} onClick={() => stickerFileRef.current?.click()}>
                    Upload Sticker
                  </Button>
                </div>
                <div className="set-hint">Members can send server stickers directly from the Stickers tab in the chat emoji picker.</div>
              </div>

              {stickers.length === 0 ? (
                <p className="side-empty">No server stickers uploaded yet.</p>
              ) : (
                <div className="sticker-admin-grid">
                  {stickers.map((st) => (
                    <div className="sticker-admin-card" key={st.id}>
                      <button type="button" className="sticker-del-btn" title="Delete sticker" onClick={() => void removeSticker(st.id)}>
                        <Trash2 size={13} />
                      </button>
                      <img src={stickerUrl(st.id)} alt={st.name} />
                      <b>{st.name}</b>
                      {st.description && <small>{st.description}</small>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "soundboard" && canExpressions && (
            <div className="set-section">
              <div className="perm-group">
                <div className="perm-group-title">Add Custom Soundboard Clip (MP3, WAV, OGG, WebM — max 2 MB)</div>
                <div className="srv-upload-row">
                  <Input placeholder="Emoji" maxLength={4} value={soundEmoji} onValueChange={setSoundEmoji} style={{ width: 64, flex: "none" }} />
                  <Input placeholder="Sound name (e.g. Bruh, GG)" maxLength={32} value={soundName} onValueChange={setSoundName} />
                  <input ref={soundFileRef} type="file" accept="audio/mpeg,audio/wav,audio/ogg,audio/webm,.mp3,.wav,.ogg,.webm" hidden onChange={(e) => void handleSoundFile(e.target.files?.[0])} />
                  <Button variant="primary" loading={busy} icon={<Upload size={14} />} onClick={() => soundFileRef.current?.click()}>
                    Upload Audio
                  </Button>
                </div>
              </div>

              <div className="srv-table">
                {customSounds.length === 0 ? (
                  <p className="side-empty">No custom sound clips yet. 6 built-in TeamSpeak/Discord sounds are always available in voice rooms!</p>
                ) : (
                  customSounds.map((s) => (
                    <div className="srv-list-row" key={s.id}>
                      <div className="srv-list-meta">
                        <b>{s.emoji} {s.name}</b>
                        <small>Custom server sound</small>
                      </div>
                      <Button size="sm" variant="ghost" icon={<Play size={13} />} onClick={() => playSoundboardClip(s.id, false)} />
                      <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => void removeSound(s.id)} />
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "templates" && canServer && (
            <div className="set-section">
              <div className="perm-group">
                <div className="perm-group-title">Create Reusable Server Template</div>
                <div className="set-grid-2">
                  <div className="field">
                    <label htmlFor="tpl-name">Template Name</label>
                    <Input id="tpl-name" placeholder="e.g. Gaming Clan Layout" maxLength={64} value={tplName} onValueChange={setTplName} />
                  </div>
                  <div className="field">
                    <label htmlFor="tpl-desc">Short Description</label>
                    <Input id="tpl-desc" placeholder="Categories, channels, slowmode & roles" maxLength={200} value={tplDesc} onValueChange={setTplDesc} />
                  </div>
                </div>
                <div>
                  <Button size="sm" variant="primary" loading={busy} disabled={!tplName.trim()} icon={<Layers size={14} />} onClick={() => void createTemplate()}>
                    Snapshot &amp; Generate Template Code
                  </Button>
                </div>
                <div className="set-hint">Anyone with a template code can clone this server's categories, channels, and roles from "+ Add a Server → Use Template".</div>
              </div>

              {loadingSub ? (
                <div className="search-empty"><Spinner size={18} /></div>
              ) : templates.length === 0 ? (
                <p className="side-empty">No server templates created yet.</p>
              ) : (
                <div className="srv-table">
                  {templates.map((t) => (
                    <div className="tpl-card" key={t.code}>
                      <div className="tpl-card-head">
                        <div className="srv-list-meta">
                          <div className="audit-line">
                            <b>{t.name}</b>
                            <code>{t.code}</code>
                          </div>
                          <small>
                            {t.description ? `${t.description} · ` : ""}
                            {t.summary.categories} categories · {t.summary.channels} channels · {t.summary.roles} roles · Used {t.uses}×
                          </small>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Copy size={13} />}
                          onClick={() => { void navigator.clipboard?.writeText(t.code); toast("Template code copied"); }}
                        >
                          Copy Code
                        </Button>
                        <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} aria-label={`Delete template ${t.name}`} onClick={() => void deleteTemplate(t.code)} />
                      </div>
                      {t.summary.channel_names.length > 0 && (
                        <div className="tpl-chips">
                          {t.summary.channel_names.map((cn, idx) => (
                            <span key={`${t.code}-${idx}`} className="tpl-chip">{cn}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "bans" && canBans && (
            <div className="set-section">
              {loadingSub ? (
                <div className="search-empty"><Spinner size={18} /></div>
              ) : bans.length === 0 ? (
                <p className="side-empty">No banned users in this server.</p>
              ) : (
                <div className="srv-table">
                  {bans.map((b) => (
                    <div className="srv-list-row" key={b.user_id}>
                      <Avatar name={b.username} userId={b.user_id} avatarUpdatedAt={b.avatar_updated_at} size={30} />
                      <div className="srv-list-meta">
                        <b>{b.username}</b>
                        <small>
                          {b.reason ? `Reason: ${b.reason} · ` : "No reason provided · "}
                          {b.banned_by_name ? `By ${b.banned_by_name} · ` : ""}
                          {fmtDate(b.created_at)}
                        </small>
                      </div>
                      <Button size="sm" variant="secondary" onClick={() => void unban(b.user_id, b.username)}>
                        Unban
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "audit" && canAudit && (
            <div className="set-section">
              {loadingSub ? (
                <div className="search-empty"><Spinner size={18} /></div>
              ) : auditLogs.length === 0 ? (
                <p className="side-empty">No server audit events recorded yet.</p>
              ) : (
                <div className="srv-table">
                  {auditLogs.map((l) => (
                    <div className="srv-list-row audit-row" key={l.id}>
                      <div className="srv-list-meta">
                        <div className="audit-line">
                          <b>{l.actor_name}</b>
                          <span className="audit-pill">{l.action}</span>
                          {l.target_name && <span>→ <b>{l.target_name}</b></span>}
                        </div>
                        <small>
                          {l.details ? `${l.details} · ` : ""}
                          {fmtDate(l.created_at)}
                        </small>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <AvatarCropModal
        file={cropFile}
        busy={busy}
        aspect={cropTarget === "banner" ? 16 / 9 : 1}
        shape={cropTarget === "banner" ? "rect" : "rounded"}
        title={cropTarget === "banner" ? "Adjust & Crop Server Banner" : "Adjust & Crop Server Icon"}
        saveLabel={cropTarget === "banner" ? "Save Banner" : "Save Icon"}
        onClose={() => setCropFile(null)}
        onApply={uploadCroppedBrand}
      />
    </Modal>
  );
}

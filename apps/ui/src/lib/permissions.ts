// 52-Bit Permission bitflags — kept in lockstep with crates/server/src/roles.rs.
// Note: Standard JS bitwise operators (`|`, `&`, `~`, `<<`) truncate to signed 32-bit integers!
// All bit helpers below use `BigInt` internally so bits 0..51 (`Number.MAX_SAFE_INTEGER`) are 100% lossless.

const bit = (n: number): number => Number(1n << BigInt(n));

export const PERM = {
  ADMINISTRATOR: bit(0),
  MANAGE_SERVER: bit(1),
  MANAGE_ROLES: bit(2),
  MANAGE_CHANNELS: bit(3),
  KICK_MEMBERS: bit(4),
  BAN_MEMBERS: bit(5),
  SEND_MESSAGES: bit(6),
  MANAGE_MESSAGES: bit(7),
  VOICE_CONNECT: bit(8),
  VOICE_SPEAK: bit(9),
  VOICE_MUTE_MEMBERS: bit(10),
  VOICE_DEAFEN_MEMBERS: bit(11),
  VOICE_MOVE_MEMBERS: bit(12),
  PRIORITY_SPEAKER: bit(13),
  VIEW_CHANNEL: bit(14),
  USE_SOUNDBOARD: bit(15),
  POKE_MEMBERS: bit(16),
  CREATE_INVITES: bit(17),
  ATTACH_FILES: bit(18),
  ADD_REACTIONS: bit(19),
  CREATE_THREADS: bit(20),
  MENTION_EVERYONE: bit(21),
  VIEW_AUDIT_LOG: bit(22),
  MANAGE_EXPRESSIONS: bit(23),
  MANAGE_WEBHOOKS: bit(24),
  MASQUERADE: bit(25),
  MANAGE_NICKNAMES: bit(26),
  MANAGE_MUSIC: bit(27),
} as const;

export const PERM_ALL = Number(0x000f_ffff_ffff_ffffn);

const toBig = (n: number | undefined): bigint => {
  if (!n || !Number.isFinite(n) || n <= 0) return 0n;
  return BigInt(Math.trunc(n));
};

export function hasPermBit(perms: number | undefined, flag: number): boolean {
  const f = toBig(flag);
  return (toBig(perms) & f) === f;
}

export function setPermBit(perms: number | undefined, flag: number): number {
  return Number((toBig(perms) | toBig(flag)) & 0x000f_ffff_ffff_ffffn);
}

export function clearPermBit(perms: number | undefined, flag: number): number {
  return Number(toBig(perms) & ~toBig(flag) & 0x000f_ffff_ffff_ffffn);
}

export function hasPerm(perms: number | undefined, required: number): boolean {
  const p = toBig(perms);
  const admin = BigInt(PERM.ADMINISTRATOR);
  const req = toBig(required);
  return (p & admin) !== 0n || (p & req) === req;
}

export interface PermSpec {
  bit: number;
  label: string;
  desc: string;
  group: "General" | "Text" | "Voice & Moderation";
}

export const PERMISSION_LIST: PermSpec[] = [
  { bit: PERM.ADMINISTRATOR, label: "Administrator", desc: "Full access to every permission and bypasses restrictions.", group: "General" },
  { bit: PERM.MANAGE_SERVER, label: "Manage Server", desc: "Edit server profile, security, AutoMod, bots, templates, and AFK settings.", group: "General" },
  { bit: PERM.MANAGE_ROLES, label: "Manage Roles", desc: "Create, edit, and assign roles ranked below your highest role.", group: "General" },
  { bit: PERM.MANAGE_CHANNELS, label: "Manage Channels", desc: "Create, rename, organize categories, slowmode, and channel overrides.", group: "General" },
  { bit: PERM.MANAGE_NICKNAMES, label: "Manage Nicknames", desc: "Set server nicknames for yourself and lower-ranked members.", group: "General" },
  { bit: PERM.MANAGE_WEBHOOKS, label: "Manage Webhooks", desc: "Create, edit, and delete incoming channel webhooks (Discord & GitHub compatible).", group: "General" },
  { bit: PERM.MANAGE_EXPRESSIONS, label: "Manage Emojis, Stickers & Sounds", desc: "Upload and delete custom emojis, stickers, and soundboard clips.", group: "General" },
  { bit: PERM.CREATE_INVITES, label: "Create & Share Invites", desc: "View permanent invite code and create/revoke managed invite links.", group: "General" },
  { bit: PERM.VIEW_AUDIT_LOG, label: "View Audit Log", desc: "Inspect moderation, role, webhook, bot, and configuration history.", group: "General" },
  { bit: PERM.KICK_MEMBERS, label: "Kick & Timeout Members", desc: "Kick or temporarily time out lower-ranked members.", group: "General" },
  { bit: PERM.BAN_MEMBERS, label: "Ban & Unban Members", desc: "Permanently ban or unban lower-ranked members.", group: "General" },
  { bit: PERM.VIEW_CHANNEL, label: "View Channels", desc: "See channels, read messages, and download channel attachments.", group: "Text" },
  { bit: PERM.SEND_MESSAGES, label: "Send Messages", desc: "Post text messages and reply in threads.", group: "Text" },
  { bit: PERM.ATTACH_FILES, label: "Attach Files & Media", desc: "Upload images, videos, audio, and files in text & voice channels.", group: "Text" },
  { bit: PERM.ADD_REACTIONS, label: "Add Reactions", desc: "React to messages with Unicode or custom server emojis.", group: "Text" },
  { bit: PERM.CREATE_THREADS, label: "Create Threads", desc: "Start new discussion threads on channel messages.", group: "Text" },
  { bit: PERM.MENTION_EVERYONE, label: "Mention @everyone / @here", desc: "Send mass notifications using @everyone or @here.", group: "Text" },
  { bit: PERM.MASQUERADE, label: "Masquerade (Custom Name & Avatar)", desc: "Allow bots & bridges to override display name, color, and avatar per message.", group: "Text" },
  { bit: PERM.MANAGE_MESSAGES, label: "Manage & Pin Messages", desc: "Delete others' messages, pin messages, and bypass Slowmode & AutoMod.", group: "Text" },
  { bit: PERM.VOICE_CONNECT, label: "Connect to Voice", desc: "Join voice channels and listen to audio.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_SPEAK, label: "Speak & Whisper in Voice", desc: "Transmit microphone audio and whisper in voice channels.", group: "Voice & Moderation" },
  { bit: PERM.USE_SOUNDBOARD, label: "Use Soundboard", desc: "Play soundboard clips inside voice channels.", group: "Voice & Moderation" },
  { bit: PERM.POKE_MEMBERS, label: "Poke Members", desc: "Send instant TeamSpeak-style Poke alerts to server members.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_MUTE_MEMBERS, label: "Server Mute Members", desc: "Force-mute other users' microphones across the server.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_DEAFEN_MEMBERS, label: "Server Deafen Members", desc: "Force-deafen other users so they cannot hear or speak.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_MOVE_MEMBERS, label: "Move & Disconnect Members", desc: "Move users between voice channels, bypass limits, or disconnect them.", group: "Voice & Moderation" },
  { bit: PERM.PRIORITY_SPEAKER, label: "Priority Speaker", desc: "Automatically lowers other speakers' volume while talking (TeamSpeak/Discord style).", group: "Voice & Moderation" },
  { bit: PERM.MANAGE_MUSIC, label: "Manage Music (DJ)", desc: "Force-skip, reorder, clear queue, seek, adjust server volume, and configure the Music Player bot.", group: "Voice & Moderation" },
];

export const CHANNEL_OVERRIDE_PERMS: { bit: number; label: string; desc: string; kind?: "text" | "voice" }[] = [
  { bit: PERM.VIEW_CHANNEL, label: "View Channel", desc: "Control who can see this channel." },
  { bit: PERM.SEND_MESSAGES, label: "Send Messages", desc: "Allow or block posting messages here." },
  { bit: PERM.ATTACH_FILES, label: "Attach Files", desc: "Allow or block uploading files & images here." },
  { bit: PERM.ADD_REACTIONS, label: "Add Reactions", desc: "Allow or block emoji reactions here." },
  { bit: PERM.CREATE_THREADS, label: "Create Threads", desc: "Allow or block starting threads here." },
  { bit: PERM.MENTION_EVERYONE, label: "Mention @everyone / @here", desc: "Allow or block mass pings here." },
  { bit: PERM.MANAGE_WEBHOOKS, label: "Manage Webhooks", desc: "Allow creating and managing webhooks in this channel." },
  { bit: PERM.MASQUERADE, label: "Masquerade", desc: "Allow custom per-message display name & avatar here." },
  { bit: PERM.MANAGE_MESSAGES, label: "Manage & Pin Messages", desc: "Allow deleting and pinning messages in this channel." },
  { bit: PERM.VOICE_CONNECT, label: "Connect to Voice", desc: "Allow or block joining this voice channel.", kind: "voice" },
  { bit: PERM.VOICE_SPEAK, label: "Speak in Voice", desc: "Allow or block talking in this voice channel.", kind: "voice" },
  { bit: PERM.USE_SOUNDBOARD, label: "Use Soundboard", desc: "Allow or block playing soundboard clips here.", kind: "voice" },
  { bit: PERM.PRIORITY_SPEAKER, label: "Priority Speaker", desc: "Grant priority speaker ducking in this channel.", kind: "voice" },
];

export const ROLE_COLORS = [
  "#5865f2",
  "#23a55a",
  "#1abc9c",
  "#3498db",
  "#9b59b6",
  "#e91e63",
  "#f0b232",
  "#e67e22",
  "#da373c",
  "#ec4899",
  "#06b6d4",
  "#99aab5",
];

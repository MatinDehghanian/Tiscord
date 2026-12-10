// Permission bitflags — kept in lockstep with crates/server/src/roles.rs.
export const PERM = {
  ADMINISTRATOR: 1 << 0,
  MANAGE_SERVER: 1 << 1,
  MANAGE_ROLES: 1 << 2,
  MANAGE_CHANNELS: 1 << 3,
  KICK_MEMBERS: 1 << 4,
  BAN_MEMBERS: 1 << 5,
  SEND_MESSAGES: 1 << 6,
  MANAGE_MESSAGES: 1 << 7,
  VOICE_CONNECT: 1 << 8,
  VOICE_SPEAK: 1 << 9,
  VOICE_MUTE_MEMBERS: 1 << 10,
  VOICE_DEAFEN_MEMBERS: 1 << 11,
  VOICE_MOVE_MEMBERS: 1 << 12,
  PRIORITY_SPEAKER: 1 << 13,
  VIEW_CHANNEL: 1 << 14,
  USE_SOUNDBOARD: 1 << 15,
  POKE_MEMBERS: 1 << 16,
  CREATE_INVITES: 1 << 17,
  ATTACH_FILES: 1 << 18,
  ADD_REACTIONS: 1 << 19,
  CREATE_THREADS: 1 << 20,
  MENTION_EVERYONE: 1 << 21,
  VIEW_AUDIT_LOG: 1 << 22,
  MANAGE_EXPRESSIONS: 1 << 23,
} as const;

export const PERM_ALL = (1 << 24) - 1;

export function hasPerm(perms: number | undefined, required: number): boolean {
  const p = perms ?? 0;
  return (p & PERM.ADMINISTRATOR) !== 0 || (p & required) === required;
}

export interface PermSpec {
  bit: number;
  label: string;
  desc: string;
  group: "General" | "Text" | "Voice & Moderation";
}

export const PERMISSION_LIST: PermSpec[] = [
  { bit: PERM.ADMINISTRATOR, label: "Administrator", desc: "Full access to every permission and bypasses restrictions.", group: "General" },
  { bit: PERM.MANAGE_SERVER, label: "Manage Server", desc: "Edit server profile, security, AutoMod, templates, and AFK settings.", group: "General" },
  { bit: PERM.MANAGE_ROLES, label: "Manage Roles", desc: "Create, edit, and assign roles ranked below your highest role.", group: "General" },
  { bit: PERM.MANAGE_CHANNELS, label: "Manage Channels", desc: "Create, rename, organize categories, slowmode, and channel overrides.", group: "General" },
  { bit: PERM.MANAGE_EXPRESSIONS, label: "Manage Emojis, Stickers & Sounds", desc: "Upload and delete custom emojis, stickers, and soundboard clips.", group: "General" },
  { bit: PERM.CREATE_INVITES, label: "Create & Share Invites", desc: "View permanent invite code and create/revoke managed invite links.", group: "General" },
  { bit: PERM.VIEW_AUDIT_LOG, label: "View Audit Log", desc: "Inspect moderation, role, and configuration history.", group: "General" },
  { bit: PERM.KICK_MEMBERS, label: "Kick & Timeout Members", desc: "Kick or temporarily time out lower-ranked members.", group: "General" },
  { bit: PERM.BAN_MEMBERS, label: "Ban & Unban Members", desc: "Permanently ban or unban lower-ranked members.", group: "General" },
  { bit: PERM.VIEW_CHANNEL, label: "View Channels", desc: "See channels, read messages, and download channel attachments.", group: "Text" },
  { bit: PERM.SEND_MESSAGES, label: "Send Messages", desc: "Post text messages and reply in threads.", group: "Text" },
  { bit: PERM.ATTACH_FILES, label: "Attach Files & Media", desc: "Upload images, videos, audio, and files in text channels.", group: "Text" },
  { bit: PERM.ADD_REACTIONS, label: "Add Reactions", desc: "React to messages with Unicode or custom server emojis.", group: "Text" },
  { bit: PERM.CREATE_THREADS, label: "Create Threads", desc: "Start new discussion threads on channel messages.", group: "Text" },
  { bit: PERM.MENTION_EVERYONE, label: "Mention @everyone / @here", desc: "Send mass notifications using @everyone or @here.", group: "Text" },
  { bit: PERM.MANAGE_MESSAGES, label: "Manage & Pin Messages", desc: "Delete others' messages, pin messages, and bypass Slowmode & AutoMod.", group: "Text" },
  { bit: PERM.VOICE_CONNECT, label: "Connect to Voice", desc: "Join voice channels and listen to audio.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_SPEAK, label: "Speak & Whisper in Voice", desc: "Transmit microphone audio and whisper in voice channels.", group: "Voice & Moderation" },
  { bit: PERM.USE_SOUNDBOARD, label: "Use Soundboard", desc: "Play soundboard clips inside voice channels.", group: "Voice & Moderation" },
  { bit: PERM.POKE_MEMBERS, label: "Poke Members", desc: "Send instant TeamSpeak-style Poke alerts to server members.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_MUTE_MEMBERS, label: "Server Mute Members", desc: "Force-mute other users' microphones across the server.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_DEAFEN_MEMBERS, label: "Server Deafen Members", desc: "Force-deafen other users so they cannot hear or speak.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_MOVE_MEMBERS, label: "Move & Disconnect Members", desc: "Move users between voice channels, bypass limits, or disconnect them.", group: "Voice & Moderation" },
  { bit: PERM.PRIORITY_SPEAKER, label: "Priority Speaker", desc: "Automatically lowers other speakers' volume while talking (TeamSpeak/Discord style).", group: "Voice & Moderation" },
];

export const CHANNEL_OVERRIDE_PERMS: { bit: number; label: string; desc: string; kind?: "text" | "voice" }[] = [
  { bit: PERM.VIEW_CHANNEL, label: "View Channel", desc: "Allow or hide this channel from this role." },
  { bit: PERM.SEND_MESSAGES, label: "Send Messages", desc: "Allow or block posting messages here.", kind: "text" },
  { bit: PERM.ATTACH_FILES, label: "Attach Files", desc: "Allow or block uploading files & images here.", kind: "text" },
  { bit: PERM.ADD_REACTIONS, label: "Add Reactions", desc: "Allow or block emoji reactions here.", kind: "text" },
  { bit: PERM.CREATE_THREADS, label: "Create Threads", desc: "Allow or block starting threads here.", kind: "text" },
  { bit: PERM.MENTION_EVERYONE, label: "Mention @everyone / @here", desc: "Allow or block mass pings here.", kind: "text" },
  { bit: PERM.MANAGE_MESSAGES, label: "Manage & Pin Messages", desc: "Allow deleting and pinning messages in this channel.", kind: "text" },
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

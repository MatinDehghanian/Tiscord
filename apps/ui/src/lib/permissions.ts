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
} as const;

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
  { bit: PERM.MANAGE_SERVER, label: "Manage Server", desc: "Rename the server and regenerate invite codes.", group: "General" },
  { bit: PERM.MANAGE_ROLES, label: "Manage Roles", desc: "Create, edit, delete custom roles and assign them to members.", group: "General" },
  { bit: PERM.MANAGE_CHANNELS, label: "Manage Channels", desc: "Create, rename, and delete text and voice channels.", group: "General" },
  { bit: PERM.KICK_MEMBERS, label: "Kick Members", desc: "Remove lower-ranked members from the server.", group: "General" },
  { bit: PERM.BAN_MEMBERS, label: "Ban Members", desc: "Permanently ban lower-ranked members from rejoining.", group: "General" },
  { bit: PERM.SEND_MESSAGES, label: "Send Messages", desc: "Post text messages and upload attachments in text channels.", group: "Text" },
  { bit: PERM.MANAGE_MESSAGES, label: "Manage Messages", desc: "Delete messages sent by other members.", group: "Text" },
  { bit: PERM.VOICE_CONNECT, label: "Connect to Voice", desc: "Join voice channels and listen to audio.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_SPEAK, label: "Speak in Voice", desc: "Transmit microphone audio in voice channels.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_MUTE_MEMBERS, label: "Server Mute Members", desc: "Force-mute other users' microphones across the server.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_DEAFEN_MEMBERS, label: "Server Deafen Members", desc: "Force-deafen other users so they cannot hear or speak.", group: "Voice & Moderation" },
  { bit: PERM.VOICE_MOVE_MEMBERS, label: "Move & Disconnect Members", desc: "Move users between voice channels or disconnect them from voice.", group: "Voice & Moderation" },
  { bit: PERM.PRIORITY_SPEAKER, label: "Priority Speaker", desc: "Automatically lowers other speakers' volume while talking (TeamSpeak/Discord style).", group: "Voice & Moderation" },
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

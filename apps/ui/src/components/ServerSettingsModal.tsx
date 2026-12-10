// Unified 7-tab Server Settings Hub:
// Overview & AFK, Roles & Permissions, Managed Invites, Custom Emojis, Soundboard, Bans/Unban, Audit Log.
import {
  Ban,
  Check,
  Copy,
  Link2,
  Music,
  Play,
  Plus,
  ScrollText,
  Settings,
  Shield,
  Smile,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  api,
  type AuditLogEntry,
  type BanEntry,
  type Channel,
  emojiUrl,
  type Guild,
  type GuildEmoji,
  type GuildInvite,
  type GuildRole,
  type SoundboardClip,
  uploadGuildEmoji,
  uploadGuildSound,
} from "../lib/api";
import { hasPerm, PERM, PERMISSION_LIST, ROLE_COLORS } from "../lib/permissions";
import { playSoundboardClip } from "../lib/sound";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";
import { Button, Input, Modal, Select, Spinner, Switch } from "./ui";

export type ServerSettingsTab = "overview" | "roles" | "invites" | "emojis" | "soundboard" | "bans" | "audit";

const PERM_GROUPS = ["General", "Text", "Voice & Moderation"] as const;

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

function fmtDate(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ServerSettingsModal({
  open,
  initialTab = "overview",
  guild,
  voiceChannels,
  roles,
  emojis,
  sounds,
  myPerms,
  onReloadAll,
  onClose,
}: {
  open: boolean;
  initialTab?: ServerSettingsTab;
  guild: Guild | null;
  voiceChannels: Channel[];
  roles: GuildRole[];
  emojis: GuildEmoji[];
  sounds: SoundboardClip[];
  myPerms: number;
  onReloadAll: () => void;
  onClose: () => void;
}) {
  const canServer = hasPerm(myPerms, PERM.MANAGE_SERVER);
  const canRoles = hasPerm(myPerms, PERM.MANAGE_ROLES);
  const canBans = hasPerm(myPerms, PERM.BAN_MEMBERS);
  const canAudit = canServer || canBans || hasPerm(myPerms, PERM.KICK_MEMBERS);

  const [tab, setTab] = useState<ServerSettingsTab>(initialTab);

  // Overview state
  const [serverName, setServerName] = useState("");
  const [afkChanId, setAfkChanId] = useState("__none__");
  const [afkSecs, setAfkSecs] = useState("300");
  const [busy, setBusy] = useState(false);

  // Roles editor state
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [roleName, setRoleName] = useState("");
  const [roleColor, setRoleColor] = useState("#5865f2");
  const [rolePerms, setRolePerms] = useState(0);

  // Invites state
  const [invites, setInvites] = useState<GuildInvite[]>([]);
  const [invExp, setInvExp] = useState("86400");
  const [invUses, setInvUses] = useState("0");

  // Emojis upload state
  const [emojiName, setEmojiName] = useState("");
  const emojiFileRef = useRef<HTMLInputElement>(null);

  // Soundboard upload state
  const [soundName, setSoundName] = useState("");
  const [soundEmoji, setSoundEmoji] = useState("🔊");
  const soundFileRef = useRef<HTMLInputElement>(null);

  // Bans & Audit Log state
  const [bans, setBans] = useState<BanEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingSub, setLoadingSub] = useState(false);

  useEffect(() => {
    if (!open || !guild) return;
    setTab(initialTab);
    setServerName(guild.name);
    setAfkChanId(guild.afk_channel_id || "__none__");
    setAfkSecs(String(guild.afk_timeout_secs ?? 300));
  }, [open, guild, initialTab]);

  const selectedRole = roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null;

  useEffect(() => {
    if (!selectedRole) return;
    setSelectedRoleId(selectedRole.id);
    setRoleName(selectedRole.name);
    setRoleColor(selectedRole.color);
    setRolePerms(selectedRole.permissions);
  }, [selectedRole?.id, selectedRole?.name, selectedRole?.color, selectedRole?.permissions]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTabData = useCallback(async () => {
    if (!open || !guild) return;
    if (tab === "invites" && canServer) {
      setLoadingSub(true);
      api<GuildInvite[]>(`/guilds/${guild.id}/invites`).then(setInvites).catch(() => {}).finally(() => setLoadingSub(false));
    } else if (tab === "bans" && canBans) {
      setLoadingSub(true);
      api<BanEntry[]>(`/guilds/${guild.id}/bans`).then(setBans).catch(() => {}).finally(() => setLoadingSub(false));
    } else if (tab === "audit" && canAudit) {
      setLoadingSub(true);
      api<AuditLogEntry[]>(`/guilds/${guild.id}/audit-logs`).then(setAuditLogs).catch(() => {}).finally(() => setLoadingSub(false));
    }
  }, [canAudit, canBans, canServer, guild, open, tab]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  if (!guild) return null;

  // ---- Handlers ----
  async function saveOverview() {
    if (!guild || !serverName.trim() || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}`, "PATCH", {
        name: serverName.trim(),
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

  async function createRole() {
    if (!guild || busy) return;
    setBusy(true);
    try {
      const created = await api<GuildRole>(`/guilds/${guild.id}/roles`, "POST", {
        name: "New Role",
        color: ROLE_COLORS[roles.length % ROLE_COLORS.length],
        permissions: 0,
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
      await api(`/guilds/${guild.id}/roles/${selectedRole.id}`, "PATCH", {
        name: selectedRole.is_default ? undefined : roleName.trim(),
        color: roleColor,
        permissions: rolePerms,
      });
      onReloadAll();
      toast("Role saved");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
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
    (roleName.trim() !== selectedRole.name || roleColor !== selectedRole.color || rolePerms !== selectedRole.permissions);
  const customSounds = sounds.filter((s) => !s.builtin);

  return (
    <Modal open={open} onClose={onClose} title={`${guild.name} — Server Settings`} size="lg">
      <div className="set-layout srv-set-layout">
        <nav className="set-nav">
          {canServer && (
            <button type="button" className={"set-nav-item" + (tab === "overview" ? " active" : "")} onClick={() => setTab("overview")}>
              <Settings size={15} strokeWidth={1.8} />
              <span>Overview &amp; AFK</span>
            </button>
          )}
          {canRoles && (
            <button type="button" className={"set-nav-item" + (tab === "roles" ? " active" : "")} onClick={() => setTab("roles")}>
              <Shield size={15} strokeWidth={1.8} />
              <span>Roles</span>
            </button>
          )}
          {canServer && (
            <>
              <button type="button" className={"set-nav-item" + (tab === "invites" ? " active" : "")} onClick={() => setTab("invites")}>
                <Link2 size={15} strokeWidth={1.8} />
                <span>Invites</span>
              </button>
              <button type="button" className={"set-nav-item" + (tab === "emojis" ? " active" : "")} onClick={() => setTab("emojis")}>
                <Smile size={15} strokeWidth={1.8} />
                <span>Custom Emojis</span>
              </button>
              <button type="button" className={"set-nav-item" + (tab === "soundboard" ? " active" : "")} onClick={() => setTab("soundboard")}>
                <Music size={15} strokeWidth={1.8} />
                <span>Soundboard</span>
              </button>
            </>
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
              <div className="field">
                <label htmlFor="srv-name-in">Server Name</label>
                <Input id="srv-name-in" maxLength={64} value={serverName} onValueChange={setServerName} />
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
                  {roles.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={"role-nav-item" + (selectedRole?.id === r.id ? " active" : "")}
                      onClick={() => setSelectedRoleId(r.id)}
                    >
                      <span className="role-dot" style={{ background: r.color }} />
                      <span className="nav-label">{r.name}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="roles-editor">
                {selectedRole ? (
                  <>
                    <div className="role-head-bar">
                      <div className="role-preview-chip" style={{ borderColor: roleColor, color: roleColor }}>
                        <Shield size={13} strokeWidth={2} />
                        <span>{roleName.trim() || selectedRole.name}</span>
                      </div>
                      <div className="role-head-acts">
                        {!selectedRole.is_default && (
                          <Button size="sm" variant="ghost" disabled={busy} icon={<Trash2 size={14} />} onClick={() => void deleteRole()}>
                            Delete
                          </Button>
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
                      <div className="field">
                        <label htmlFor="srv-role-name">Role Name</label>
                        <Input id="srv-role-name" maxLength={32} value={roleName} onValueChange={setRoleName} />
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
                                checked={(rolePerms & p.bit) !== 0}
                                onCheckedChange={(on) => setRolePerms((cur) => (on ? cur | p.bit : cur & ~p.bit))}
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

          {tab === "invites" && canServer && (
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

          {tab === "emojis" && canServer && (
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

          {tab === "soundboard" && canServer && (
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
                        <small>Banned {fmtDate(b.created_at)}</small>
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
    </Modal>
  );
}

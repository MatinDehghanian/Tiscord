// Channel Settings (name, category, voice user_limit/bitrate/password, per-role permission overrides)
// + Channel Category create/rename dialog.
import { Check, Copy, Eye, EyeOff, Link2, Lock, Minus, Plus, Shield, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";

import {
  api,
  type Channel,
  type VoicePolicy,
  type ChannelCategory,
  type ChannelOverride,
  type ChannelWebhook,
  type Guild,
  type GuildRole,
} from "../lib/api";
import { CHANNEL_OVERRIDE_PERMS, clearPermBit, hasPermBit, setPermBit } from "../lib/permissions";
import { getServer } from "../lib/session";
import { toast } from "../lib/toast";
import { Button, Input, LimitSlider, Modal, Select } from "./ui";

const BITRATE_OPTIONS = [
  { value: "32000", label: "32 kbps (Low / Data Saver)" },
  { value: "64000", label: "64 kbps (Standard)" },
  { value: "96000", label: "96 kbps (Clear Voice)" },
  { value: "128000", label: "128 kbps (High Quality)" },
  { value: "256000", label: "256 kbps (Studio)" },
  { value: "384000", label: "384 kbps (Maximum / Music)" },
];

const SLOWMODE_OPTIONS = [
  { value: "0", label: "Off" },
  { value: "5", label: "5 seconds" },
  { value: "10", label: "10 seconds" },
  { value: "30", label: "30 seconds" },
  { value: "60", label: "1 minute" },
  { value: "300", label: "5 minutes" },
  { value: "900", label: "15 minutes" },
  { value: "3600", label: "1 hour" },
  { value: "21600", label: "6 hours" },
];

export function ChannelSettingsModal({
  channel,
  guild,
  categories,
  roles,
  onSaved,
  onClose,
}: {
  channel: Channel | null;
  guild: Guild | null;
  categories: ChannelCategory[];
  roles: GuildRole[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"general" | "overrides" | "webhooks">("general");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [userLimit, setUserLimit] = useState("0");
  const [policy, setPolicy] = useState<VoicePolicy | null>(null);
  const [allowed, setAllowed] = useState<string[] | null>(null);
  const [bitrate, setBitrate] = useState("64000");
  const [slowmodeSecs, setSlowmodeSecs] = useState("0");
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [busy, setBusy] = useState(false);

  // Per-role permission overrides
  const [overrides, setOverrides] = useState<ChannelOverride[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [allowMask, setAllowMask] = useState(0);
  const [denyMask, setDenyMask] = useState(0);

  // Channel Webhooks
  const [webhooks, setWebhooks] = useState<ChannelWebhook[]>([]);
  const [whName, setWhName] = useState("");
  const [whAvatar, setWhAvatar] = useState("");
  const [whBusy, setWhBusy] = useState(false);

  useEffect(() => {
    if (!channel || !guild) return;
    setTab("general");
    setName(channel.name);
    setCategoryId(channel.category_id ?? "");
    setUserLimit(String(channel.user_limit ?? 0));
    setBitrate(String(channel.bitrate ?? 64000));
    setSlowmodeSecs(String(channel.slowmode_secs ?? 0));
    setShowPassword(false);
    setPassword("");
    setClearPassword(false);
    setWhName("");
    setWhAvatar("");
    setSelectedRoleId(roles[0]?.id ?? "");
    api<ChannelOverride[]>(`/guilds/${guild.id}/channels/${channel.id}/overrides`)
      .then(setOverrides)
      .catch(() => setOverrides([]));
    if (!guild.is_encrypted) {
      api<ChannelWebhook[]>(`/channels/${channel.id}/webhooks`)
        .then(setWebhooks)
        .catch(() => setWebhooks([]));
    } else {
      setWebhooks([]);
    }
  }, [channel, guild, roles]);

  useEffect(() => {
    const ov = overrides.find((o) => o.role_id === selectedRoleId);
    setAllowMask(ov?.allow_perms ?? 0);
    setDenyMask(ov?.deny_perms ?? 0);
  }, [overrides, selectedRoleId]);

  useEffect(() => {
    let stale = false;
    setPolicy(null);
    setAllowed(null);
    if (channel?.kind === "voice") {
      api<VoicePolicy>(`/channels/${channel.id}/voice-policy`).then(p => {
        if (!stale && p.admin) setPolicy(p);
      }).catch(() => {}); // Older servers have no policy endpoint.
    }
    return () => { stale = true; };
  }, [channel?.id, channel?.kind, guild?._nodeId]);

  async function saveGeneral() {
    if (!channel || !guild || !name.trim() || busy) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        category_id: categoryId,
      };
      if (channel.kind === "text") {
        body.slowmode_secs = Number.parseInt(slowmodeSecs, 10) || 0;
      }
      if (channel.kind === "voice") {
        body.user_limit = Math.max(0, Math.min(99, Number.parseInt(userLimit, 10) || 0));
        if (allowed && policy?.admin) body.voice_backends = allowed;
        body.bitrate = Number.parseInt(bitrate, 10) || 64000;
        if (clearPassword) body.password = "";
        else if (password.trim()) body.password = password.trim();
      }
      await api(`/guilds/${guild.id}/channels/${channel.id}`, "PATCH", body);
      toast("Channel settings saved");
      onSaved();
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveOverride() {
    if (!channel || !guild || !selectedRoleId || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/channels/${channel.id}/overrides/${selectedRoleId}`, "PUT", {
        allow_perms: allowMask,
        deny_perms: denyMask,
      });
      const fresh = await api<ChannelOverride[]>(`/guilds/${guild.id}/channels/${channel.id}/overrides`);
      setOverrides(fresh);
      onSaved();
      toast("Channel permissions updated");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  function setTri(bit: number, mode: "deny" | "inherit" | "allow") {
    if (mode === "allow") {
      setAllowMask((a) => setPermBit(a, bit));
      setDenyMask((d) => clearPermBit(d, bit));
    } else if (mode === "deny") {
      setDenyMask((d) => setPermBit(d, bit));
      setAllowMask((a) => clearPermBit(a, bit));
    } else {
      setAllowMask((a) => clearPermBit(a, bit));
      setDenyMask((d) => clearPermBit(d, bit));
    }
  }

  async function createWebhook() {
    if (!channel || !whName.trim() || whBusy) return;
    setWhBusy(true);
    try {
      const created = await api<ChannelWebhook>(`/channels/${channel.id}/webhooks`, "POST", {
        name: whName.trim(),
        avatar_url: whAvatar.trim() || undefined,
      });
      setWebhooks((prev) => [created, ...prev]);
      setWhName("");
      setWhAvatar("");
      toast(`Created webhook "${created.name}"`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setWhBusy(false);
    }
  }

  async function removeWebhook(wh: ChannelWebhook) {
    if (whBusy) return;
    setWhBusy(true);
    try {
      await api(`/webhooks/${wh.id}`, "DELETE");
      setWebhooks((prev) => prev.filter((x) => x.id !== wh.id));
      toast("Webhook deleted");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setWhBusy(false);
    }
  }

  const relevantPerms = CHANNEL_OVERRIDE_PERMS.filter((p) => !p.kind || p.kind === channel?.kind);

  return (
    <Modal open={!!channel && !!guild} onClose={onClose} title={channel ? `Channel Settings — ${channel.name}` : "Channel Settings"} size="lg">
      {channel && (
        <div className="set-layout">
          <nav className="set-nav">
            <button type="button" className={"set-nav-item" + (tab === "general" ? " active" : "")} onClick={() => setTab("general")}>
              <SlidersHorizontal size={15} strokeWidth={1.8} />
              <span>Overview</span>
            </button>
            <button type="button" className={"set-nav-item" + (tab === "overrides" ? " active" : "")} onClick={() => setTab("overrides")}>
              <Shield size={15} strokeWidth={1.8} />
              <span>Permissions</span>
            </button>
            <button type="button" className={"set-nav-item" + (tab === "webhooks" ? " active" : "")} onClick={() => setTab("webhooks")}>
              <Link2 size={15} strokeWidth={1.8} />
              <span>Webhooks</span>
            </button>
          </nav>

          <div className="set-pane">
            {tab === "general" ? (
              <div className="set-section">
                <div className="field">
                  <label htmlFor="ch-edit-name">Channel Name</label>
                  <Input id="ch-edit-name" maxLength={64} value={name} onValueChange={setName} />
                </div>

                <div className="field">
                  <label>Category</label>
                  <Select
                    aria-label="Channel category"
                    value={categoryId || "__none__"}
                    onValueChange={(v) => setCategoryId(v === "__none__" ? "" : v)}
                    items={[
                      { value: "__none__", label: "No Category (Uncategorized)" },
                      ...categories.map((c) => ({ value: c.id, label: c.name })),
                    ]}
                  />
                </div>

                {channel.kind === "text" && (
                  <div className="field">
                    <label>Slowmode</label>
                    <Select aria-label="Slowmode interval" value={slowmodeSecs} onValueChange={setSlowmodeSecs} items={SLOWMODE_OPTIONS} />
                    <div className="set-hint">Limits how often regular members can send messages in this channel. Moderators bypass slowmode.</div>
                  </div>
                )}

                {channel.kind === "voice" && (
                  <>
                    <div className="set-grid-2">
                      <div className="field">
                        <label htmlFor="ch-user-limit">User Limit</label>
                        <LimitSlider
                          id="ch-user-limit"
                          zeroLabel="Unlimited"
                          min={0}
                          max={99}
                          value={userLimit}
                          onValueChange={setUserLimit}
                        />
                      </div>
                      <div className="field">
                        <label>Audio Bitrate</label>
                        <Select aria-label="Voice bitrate" value={bitrate} onValueChange={setBitrate} items={BITRATE_OPTIONS} />
                      </div>
                    </div>

                    {policy && policy.options.length > 1 && (
                      <div className="field">
                        <label>Allowed voice regions</label>
                        <small>Primary is always available. Changes apply to the next call. Regional traffic may cost extra.</small>
                        {policy.options.filter(o => o.id !== "default").map(o => {
                          const ids = allowed ?? policy.allowed;
                          return <label className="region-option" key={o.id}>
                            <input type="checkbox" checked={ids.includes(o.id)}
                              onChange={e => setAllowed(e.target.checked ? [...ids, o.id] : ids.filter(id => id !== o.id))} />
                            <span>{o.region} · {o.id}<small>Microphone only{o.available ? "" : " · Unavailable"}</small></span>
                          </label>;
                        })}
                      </div>
                    )}
                    <div className="field channel-password">
                      <label htmlFor="ch-pw">
                        <Lock size={15} /> Channel Password
                        <small>{clearPassword ? "Removing" : password || channel.has_password ? "Protected" : "Open"}</small>
                      </label>
                      <div className="password-entry">
                        <Input id="ch-pw" type={showPassword ? "text" : "password"}
                          placeholder={channel.has_password ? "Leave blank to keep current password" : "Set a password to restrict access"}
                          value={password}
                          onValueChange={v => { setPassword(v); if (v) setClearPassword(false); }}
                        />
                        <Button size="sm" variant="ghost" aria-label={showPassword ? "Hide password" : "Show password"}
                          icon={showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                          onClick={() => setShowPassword(!showPassword)} />
                      </div>
                      {channel.has_password && (
                        <Button
                          size="sm"
                          variant={clearPassword ? "danger" : "ghost"}
                          onClick={() => {
                            setClearPassword((c) => !c);
                            setPassword("");
                          }}
                        >
                          {clearPassword ? "Password will be removed on Save" : "Remove existing password"}
                        </Button>
                      )}
                    </div>
                  </>
                )}

                <div className="ui-dialog-actions">
                  <Button variant="ghost" onClick={onClose}>Cancel</Button>
                  <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void saveGeneral()}>
                    Save Changes
                  </Button>
                </div>
              </div>
            ) : tab === "overrides" ? (
              <div className="set-section">
                <div className="ov-role-strip">
                  {roles.map((r) => {
                    const hasOv = overrides.some((o) => o.role_id === r.id && (o.allow_perms !== 0 || o.deny_perms !== 0));
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className={"ov-role-chip" + (selectedRoleId === r.id ? " active" : "")}
                        onClick={() => setSelectedRoleId(r.id)}
                      >
                        <span className="role-dot" style={{ background: r.color }} />
                        <span>{r.name}</span>
                        {hasOv && <i className="ov-dot" title="Has overrides" />}
                      </button>
                    );
                  })}
                </div>

                <div className="perm-group">
                  {relevantPerms.map((p) => {
                    const state: "deny" | "inherit" | "allow" =
                      hasPermBit(allowMask, p.bit) ? "allow" : hasPermBit(denyMask, p.bit) ? "deny" : "inherit";
                    return (
                      <div className="set-toggle" key={p.bit}>
                        <div>
                          <div className="set-title">{p.label}</div>
                          <div className="set-hint">{p.desc}</div>
                        </div>
                        <div className="tri-toggle" role="group" aria-label={p.label}>
                          <button
                            type="button"
                            className={"tri-btn deny" + (state === "deny" ? " active" : "")}
                            title="Deny"
                            aria-label={`Deny ${p.label}`}
                            onClick={() => setTri(p.bit, "deny")}
                          >
                            <X size={13} strokeWidth={2.4} />
                          </button>
                          <button
                            type="button"
                            className={"tri-btn inherit" + (state === "inherit" ? " active" : "")}
                            title="Inherit from Role"
                            aria-label={`Inherit ${p.label}`}
                            onClick={() => setTri(p.bit, "inherit")}
                          >
                            <Minus size={13} strokeWidth={2.4} />
                          </button>
                          <button
                            type="button"
                            className={"tri-btn allow" + (state === "allow" ? " active" : "")}
                            title="Allow"
                            aria-label={`Allow ${p.label}`}
                            onClick={() => setTri(p.bit, "allow")}
                          >
                            <Check size={13} strokeWidth={2.4} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="ui-dialog-actions">
                  <Button variant="ghost" onClick={onClose}>Close</Button>
                  <Button variant="primary" loading={busy} disabled={!selectedRoleId} onClick={() => void saveOverride()}>
                    Save Overrides
                  </Button>
                </div>
              </div>
            ) : (
              <div className="set-section">
                {guild?.is_encrypted ? (
                  <div className="info-banner">
                    <Lock size={18} strokeWidth={2} />
                    <div>
                      <b>Zero-Knowledge PQ-E2EE Server</b>
                      <p>Unauthenticated external HTTP webhooks are disabled on encrypted servers so zero plaintext ever enters this server.</p>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="set-hint">
                      Incoming webhooks accept native Tiscord/Stoat JSON, Discord webhook payloads (<code>embeds</code>, <code>username</code>, <code>avatar_url</code>), and direct GitHub repository webhooks!
                    </p>
                    <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void createWebhook(); }}>
                      <div className="set-grid-2">
                        <div className="field">
                          <label htmlFor="wh-name-in">Webhook Name</label>
                          <Input id="wh-name-in" placeholder="e.g. GitHub CI, Grafana Alerts" maxLength={32} value={whName} onValueChange={setWhName} />
                        </div>
                        <div className="field">
                          <label htmlFor="wh-av-in">Avatar URL (optional)</label>
                          <Input id="wh-av-in" placeholder="https://..." maxLength={512} value={whAvatar} onValueChange={setWhAvatar} />
                        </div>
                      </div>
                      <div>
                        <Button type="submit" size="sm" variant="primary" loading={whBusy} disabled={!whName.trim()} icon={<Plus size={14} />}>
                          Create Webhook
                        </Button>
                      </div>
                    </form>

                    <div className="modal-stack" style={{ marginTop: 10 }}>
                      {webhooks.length === 0 ? (
                        <p className="side-empty">No webhooks configured for this channel yet.</p>
                      ) : (
                        webhooks.map((wh) => {
                          const base = getServer(guild?._nodeId) || window.location.origin;
                          const url = `${base}/api/webhooks/${wh.id}/${wh.token}`;
                          return (
                            <div key={wh.id} className="assign-role-row" style={{ justifyContent: "space-between", cursor: "default" }}>
                              <div style={{ minWidth: 0 }}>
                                <div className="set-title">{wh.name}</div>
                                <div className="set-hint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  /api/webhooks/{wh.id}/••••••
                                </div>
                              </div>
                              <div style={{ display: "flex", gap: 6, flex: "none" }}>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  icon={<Copy size={13} />}
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(url);
                                    toast("Webhook URL copied");
                                  }}
                                >
                                  Copy URL
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={whBusy}
                                  icon={<Trash2 size={13} />}
                                  onClick={() => void removeWebhook(wh)}
                                />
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function CategoryDialog({
  open,
  guild,
  onDone,
  onClose,
}: {
  open: boolean;
  guild: Guild | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!guild || !name.trim() || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/categories`, "POST", { name: name.trim() });
      setName("");
      toast("Category created");
      onDone();
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open && !!guild} onClose={onClose} title="Create Channel Category" size="sm">
      <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="field">
          <label htmlFor="cat-name-input">Category Name</label>
          <Input id="cat-name-input" placeholder="e.g. Gaming, Staff Only, Voice Rooms" maxLength={64} value={name} onValueChange={setName} autoFocus />
        </div>
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Create</Button>
        </div>
      </form>
    </Modal>
  );
}

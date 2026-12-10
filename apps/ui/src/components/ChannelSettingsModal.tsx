// Channel Settings (name, category, voice user_limit/bitrate/password, per-role permission overrides)
// + Channel Category create/rename dialog.
import { Check, Lock, Minus, Shield, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useState } from "react";

import {
  api,
  type Channel,
  type ChannelCategory,
  type ChannelOverride,
  type Guild,
  type GuildRole,
} from "../lib/api";
import { CHANNEL_OVERRIDE_PERMS } from "../lib/permissions";
import { toast } from "../lib/toast";
import { Button, Input, Modal, Select } from "./ui";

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
  const [tab, setTab] = useState<"general" | "overrides">("general");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [userLimit, setUserLimit] = useState("0");
  const [bitrate, setBitrate] = useState("64000");
  const [slowmodeSecs, setSlowmodeSecs] = useState("0");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [busy, setBusy] = useState(false);

  // Per-role permission overrides
  const [overrides, setOverrides] = useState<ChannelOverride[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [allowMask, setAllowMask] = useState(0);
  const [denyMask, setDenyMask] = useState(0);

  useEffect(() => {
    if (!channel || !guild) return;
    setTab("general");
    setName(channel.name);
    setCategoryId(channel.category_id ?? "");
    setUserLimit(String(channel.user_limit ?? 0));
    setBitrate(String(channel.bitrate ?? 64000));
    setSlowmodeSecs(String(channel.slowmode_secs ?? 0));
    setPassword("");
    setClearPassword(false);
    setSelectedRoleId(roles[0]?.id ?? "");
    api<ChannelOverride[]>(`/guilds/${guild.id}/channels/${channel.id}/overrides`)
      .then(setOverrides)
      .catch(() => setOverrides([]));
  }, [channel, guild, roles]);

  useEffect(() => {
    const ov = overrides.find((o) => o.role_id === selectedRoleId);
    setAllowMask(ov?.allow_perms ?? 0);
    setDenyMask(ov?.deny_perms ?? 0);
  }, [overrides, selectedRoleId]);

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
      setAllowMask((a) => a | bit);
      setDenyMask((d) => d & ~bit);
    } else if (mode === "deny") {
      setDenyMask((d) => d | bit);
      setAllowMask((a) => a & ~bit);
    } else {
      setAllowMask((a) => a & ~bit);
      setDenyMask((d) => d & ~bit);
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
                        <label htmlFor="ch-user-limit">User Limit (0 = Unlimited)</label>
                        <Input
                          id="ch-user-limit"
                          type="number"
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

                    <div className="field">
                      <label htmlFor="ch-pw">
                        <Lock size={12} style={{ marginRight: 5, verticalAlign: -1 }} />
                        Channel Password {channel.has_password ? "(Currently Protected)" : "(Optional — TeamSpeak Style)"}
                      </label>
                      <Input
                        id="ch-pw"
                        type="password"
                        placeholder={channel.has_password ? "Enter new password to replace…" : "Leave blank for open access"}
                        value={password}
                        onValueChange={(v) => {
                          setPassword(v);
                          if (v) setClearPassword(false);
                        }}
                      />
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
            ) : (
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
                      (allowMask & p.bit) !== 0 ? "allow" : (denyMask & p.bit) !== 0 ? "deny" : "inherit";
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

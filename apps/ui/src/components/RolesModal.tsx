import { Check, Plus, Shield, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { api, type Guild, type GuildRole, type Member } from "../lib/api";
import { clearPermBit, hasPermBit, PERMISSION_LIST, ROLE_COLORS, setPermBit } from "../lib/permissions";
import { toast } from "../lib/toast";
import { Button, Input, Modal, Switch } from "./ui";

const GROUPS = ["General", "Text", "Voice & Moderation"] as const;

export function RolesModal({
  open,
  guild,
  roles,
  onReload,
  onClose,
}: {
  open: boolean;
  guild: Guild | null;
  roles: GuildRole[];
  onReload: () => void;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState("#5865f2");
  const [perms, setPerms] = useState(0);
  const [busy, setBusy] = useState(false);

  const selected = roles.find((r) => r.id === selectedId) ?? roles[0] ?? null;

  useEffect(() => {
    if (!open) return;
    if (!selected && roles.length > 0) setSelectedId(roles[0].id);
  }, [open, roles, selected]);

  useEffect(() => {
    if (!selected) return;
    setSelectedId(selected.id);
    setName(selected.name);
    setColor(selected.color);
    setPerms(selected.permissions);
  }, [selected?.id, selected?.name, selected?.color, selected?.permissions]); // eslint-disable-line react-hooks/exhaustive-deps

  async function createRole() {
    if (!guild || busy) return;
    setBusy(true);
    try {
      const created = await api<GuildRole>(`/guilds/${guild.id}/roles`, "POST", {
        name: "New Role",
        color: ROLE_COLORS[roles.length % ROLE_COLORS.length],
        permissions: 0,
      });
      setSelectedId(created.id);
      onReload();
      toast("Role created");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveRole() {
    if (!guild || !selected || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/roles/${selected.id}`, "PATCH", {
        name: selected.is_default ? undefined : name.trim(),
        color,
        permissions: perms,
      });
      onReload();
      toast("Role saved");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function deleteRole() {
    if (!guild || !selected || selected.is_default || busy) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/roles/${selected.id}`, "DELETE");
      setSelectedId(null);
      onReload();
      toast("Role deleted");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  function togglePerm(bit: number, checked: boolean) {
    setPerms((p) => (checked ? setPermBit(p, bit) : clearPermBit(p, bit)));
  }

  const dirty =
    !!selected && (name.trim() !== selected.name || color !== selected.color || perms !== selected.permissions);

  return (
    <Modal open={open && !!guild} onClose={onClose} title={guild ? `${guild.name} — Roles & Permissions` : "Roles"} size="lg">
      <div className="roles-layout">
        <div className="roles-sidebar">
          <Button size="sm" variant="primary" icon={<Plus size={14} strokeWidth={2} />} loading={busy} block onClick={() => void createRole()}>
            Create Role
          </Button>
          <div className="roles-list">
            {roles.map((r) => (
              <button
                key={r.id}
                type="button"
                className={"role-nav-item" + (selected?.id === r.id ? " active" : "")}
                onClick={() => setSelectedId(r.id)}
              >
                <span className="role-dot" style={{ background: r.color }} />
                <span className="nav-label">{r.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="roles-editor">
          {selected ? (
            <>
              <div className="role-head-bar">
                <div className="role-preview-chip" style={{ borderColor: color, color }}>
                  <Shield size={13} strokeWidth={2} />
                  <span>{name.trim() || selected.name}</span>
                </div>
                <div className="role-head-acts">
                  {!selected.is_default && (
                    <Button size="sm" variant="ghost" disabled={busy} icon={<Trash2 size={14} strokeWidth={1.8} />} onClick={() => void deleteRole()}>
                      Delete
                    </Button>
                  )}
                  <Button size="sm" variant="primary" loading={busy} disabled={!dirty || (!selected.is_default && !name.trim())} onClick={() => void saveRole()}>
                    Save Role
                  </Button>
                </div>
              </div>

              {!selected.is_default && (
                <div className="field">
                  <label htmlFor="role-name-input">Role name</label>
                  <Input id="role-name-input" maxLength={32} value={name} onValueChange={setName} />
                </div>
              )}

              <div className="field">
                <label>Role color</label>
                <div className="color-swatches">
                  {ROLE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={"swatch" + (color.toLowerCase() === c ? " active" : "")}
                      style={{ background: c }}
                      aria-label={`Color ${c}`}
                      onClick={() => setColor(c)}
                    >
                      {color.toLowerCase() === c && <Check size={13} strokeWidth={2.6} />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="perm-groups">
                {GROUPS.map((grp) => (
                  <div key={grp} className="perm-group">
                    <div className="perm-group-title">{grp}</div>
                    {PERMISSION_LIST.filter((p) => p.group === grp).map((p) => {
                      const on = hasPermBit(perms, p.bit);
                      return (
                        <div className="set-toggle" key={p.bit}>
                          <div>
                            <div className="set-title">{p.label}</div>
                            <div className="set-hint">{p.desc}</div>
                          </div>
                          <Switch aria-label={p.label} checked={on} onCheckedChange={(v) => togglePerm(p.bit, v)} />
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="side-empty">No roles yet.</p>
          )}
        </div>
      </div>
    </Modal>
  );
}

export function MemberRolesModal({
  member,
  guild,
  roles,
  onDone,
  onClose,
}: {
  member: Member | null;
  guild: Guild | null;
  roles: GuildRole[];
  onDone: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (member) {
      setPicked(new Set((member.roles ?? []).map((r) => r.id)));
    }
  }, [member]);

  const assignable = roles.filter((r) => !r.is_default);

  async function save() {
    if (!guild || !member) return;
    setBusy(true);
    try {
      await api(`/guilds/${guild.id}/members/${member.id}/roles`, "PUT", { role_ids: [...picked] });
      toast(`Updated roles for ${member.username}`);
      onDone();
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!member && !!guild} onClose={onClose} title={member ? `Roles — ${member.username}` : "Assign Roles"} size="sm">
      <div className="modal-stack">
        {assignable.length === 0 ? (
          <p className="ui-dialog-desc">No custom roles created yet. Create a role in Server Roles &amp; Permissions first.</p>
        ) : (
          <div className="assign-role-list">
            {assignable.map((r) => {
              const checked = picked.has(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  className={"assign-role-row" + (checked ? " active" : "")}
                  onClick={() =>
                    setPicked((prev) => {
                      const next = new Set(prev);
                      if (next.has(r.id)) next.delete(r.id);
                      else next.add(r.id);
                      return next;
                    })
                  }
                >
                  <span className="role-dot" style={{ background: r.color }} />
                  <span className="nav-label">{r.name}</span>
                  <span className={"role-check" + (checked ? " on" : "")}>
                    {checked && <Check size={12} strokeWidth={2.6} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}

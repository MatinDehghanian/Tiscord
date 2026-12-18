import { Check, Lock, Minus, Shield, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, type Channel, type ChannelOverride, type GuildRole, type Member } from "../lib/api";
import { CHANNEL_OVERRIDE_PERMS, PERM, clearPermBit, hasPerm, hasPermBit, setPermBit } from "../lib/permissions";
import { toast } from "../lib/toast";
import { Avatar } from "./Avatar";
import { Button, Input, Switch } from "./ui";

export type Audience = { roles: GuildRole[]; members: Member[] };
export type Target = { type: "role" | "member"; id: string; label: string };
const key = (t: Target) => t.type + ":" + t.id;
const matches = (o: ChannelOverride, t: Target) => (t.type === "role" ? o.role_id : o.user_id) === t.id;

export function AccessPicker({ roles, members, selected, onPick, overrides, disabled }: Audience & {
  selected: Target[];
  onPick: (target: Target) => void;
  overrides?: ChannelOverride[];
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const picked = new Set(selected.map(key));
  const results = useMemo(() => {
    const term = query.trim().toLowerCase().replace(/^@/, "");
    const list: (Target & { member?: Member; color?: string; rank: number })[] = [];
    const edited = new Set(overrides?.map(o => o.user_id ? "member:" + o.user_id : "role:" + o.role_id));
    for (const role of roles) {
      if (!overrides && role.is_default) continue;
      const label = role.is_default ? "@everyone" : role.name;
      if (label.toLowerCase().includes(term)) list.push({ type: "role", id: role.id, label, color: role.color,
        rank: role.is_default ? 0 : edited.has("role:" + role.id) ? 1 : 2 });
    }
    for (const member of members) {
      if (member.role === "owner" || member.role === "admin" || hasPerm(member.permissions, PERM.ADMINISTRATOR)) continue;
      const label = member.nickname ? member.nickname + " (@" + member.username + ")" : "@" + member.username;
      if (label.toLowerCase().includes(term)) list.push({ type: "member", id: member.id, label, member,
        rank: edited.has("member:" + member.id) ? 1 : 3 });
    }
    return list.sort((a,b) => a.rank - b.rank);
  }, [roles, members, overrides, query]);
  return <div className="access-picker">
    <Input aria-label="Search roles and members" placeholder="Search roles and members"
      value={query} onValueChange={v => { setQuery(v); setLimit(30); }}
      onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
    {!overrides && selected.length > 0 && <div className="ov-role-strip">
      {selected.map(t => <button key={key(t)} type="button" className="ov-role-chip active"
        disabled={disabled} onClick={() => onPick(t)} aria-label={"Remove " + t.label}>{t.label} <X size={12}/></button>)}
    </div>}
    <div className="access-results">
      {results.slice(0,limit).map(t => <button type="button" className="access-row" disabled={disabled}
        key={key(t)} aria-pressed={picked.has(key(t))} onClick={() => onPick({type:t.type,id:t.id,label:t.label})}>
        {t.member ? <Avatar size={22} name={t.member.username} userId={t.id} avatarUpdatedAt={t.member.avatar_updated_at}/>
          : <Shield size={17} color={t.color}/>}
        <span>{t.label}</span>
        <small>{t.type === "role" ? "Role" : "Member"}</small>
        {t.rank === 1 && <i className="ov-dot" title="Has overrides"/>}
        {picked.has(key(t)) && <Check size={16}/>}
      </button>)}
      {!results.length && <div className="set-hint">No matching roles or members.</div>}
      {results.length > limit && <Button size="sm" variant="ghost" type="button" onClick={() => setLimit(n => n + 30)}>Show more</Button>}
    </div>
  </div>;
}

export function ChannelAccess({channel, roles, members, onSaved}: Audience & {channel: Channel; onSaved: () => void}) {
  const base = `/guilds/${channel.guild_id}/channels/${channel.id}`;
  const [rows,setRows] = useState<ChannelOverride[]>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [target,setTarget] = useState<Target>();
  const [draft,setDraft] = useState<{allow_perms:number; deny_perms:number}>();
  const everyone = roles.find(r => r.is_default);
  const current = target ?? (everyone && {type:"role" as const, id:everyone.id, label:"@everyone"});
  const stored = current && rows?.find(o => matches(o,current));
  const allow = draft?.allow_perms ?? stored?.allow_perms ?? 0;
  const deny = draft?.deny_perms ?? stored?.deny_perms ?? 0;
  const dirty = allow !== (stored?.allow_perms ?? 0) || deny !== (stored?.deny_perms ?? 0);
  useEffect(() => {
    let live = true;
    api<ChannelOverride[]>(base + "/overrides")
      .then(data => { if (live) setRows(data); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  },[base]);
  function change(bit: number, mode: string) {
    setDraft({
      allow_perms: (mode === "allow" ? setPermBit : clearPermBit)(allow,bit),
      deny_perms: (mode === "deny" ? setPermBit : clearPermBit)(deny,bit),
    });
  }
  async function save() {
    if (!current || !rows || busy || !dirty) return;
    setBusy(true);
    try {
      const path = current.type === "role" ? "/overrides/" : "/member-overrides/";
      const saved = await api<ChannelOverride>(base + path + current.id,"PUT",{allow_perms:allow, deny_perms:deny});
      const next = rows.filter(o => !matches(o,current));
      if (allow || deny) next.push(saved);
      setRows(next);
      setDraft(undefined);
      toast("Channel permissions updated");
      onSaved();
    } catch (e) { toast((e as Error).message,"error"); }
    finally { setBusy(false); }
  }
  if (error || !rows || !current) return <p className="set-hint">{error || "Loading permissions…"}</p>;
  const isDefault = current.type === "role" && current.id === everyone?.id;
  return <div className="set-section">
    <div className="set-title">Roles &amp; members</div>
    <div className="set-hint">Member settings take priority over roles. Administrators always have access.</div>
    <AccessPicker roles={roles} members={members} selected={[current]} overrides={rows} disabled={busy || dirty}
      onPick={t => { setTarget(t); setDraft(undefined); }}/>
    {dirty && <div className="set-hint">Save or discard changes before switching roles or members.</div>}
    <div className="access-bar">
      <strong>{current.label}</strong>
      {dirty && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>Discard</Button>}
      <Button size="sm" variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()}>Save Changes</Button>
    </div>
    {isDefault && <div className="set-toggle perm-group access-privacy">
      <div><div className="set-title"><Lock size={14}/> Private Channel</div>
        <div className="set-hint">Hide this channel from @everyone. Roles and members with View Channel allowed keep access.</div></div>
      <Switch aria-label="Private Channel" disabled={busy} checked={hasPermBit(deny, PERM.VIEW_CHANNEL)}
        onCheckedChange={v => change(PERM.VIEW_CHANNEL, v ? "deny" : "inherit")}/>
    </div>}
    <div className="perm-group">
      <div className="perm-group-title">Channel permissions</div>
      <div className="set-hint">× Deny · − Inherit · ✓ Allow</div>
      {CHANNEL_OVERRIDE_PERMS.filter(p => !p.kind || p.kind === channel.kind).map(p => (
        <div className="set-toggle" key={p.bit}>
          <div><div className="set-title">{p.label}</div><div className="set-hint">{p.desc}</div></div>
          <div className="tri-toggle" role="group" aria-label={p.label}>
            {(["deny","inherit","allow"] as const).map(mode => {
              const state = hasPermBit(allow,p.bit) ? "allow" : hasPermBit(deny,p.bit) ? "deny" : "inherit";
              const label = mode[0].toUpperCase()+mode.slice(1)+" "+p.label;
              const Icon = mode === "deny" ? X : mode === "allow" ? Check : Minus;
              return <button type="button" key={mode} disabled={busy} className={"tri-btn "+mode+(state===mode?" active":"")}
                title={label} aria-label={label} aria-pressed={state===mode} onClick={() => change(p.bit,mode)}>
                <Icon size={14} strokeWidth={2.4}/>
              </button>;
            })}
          </div>
        </div>
      ))}
    </div>
    <Button variant="secondary" disabled={busy || !(allow || deny)}
      onClick={() => setDraft({allow_perms:0,deny_perms:0})}>Reset to inherited permissions</Button>
  </div>;
}

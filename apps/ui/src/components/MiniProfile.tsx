import {
  BellRing,
  Check,
  ChevronDown,
  Clock,
  Gamepad2,
  HeadphoneOff,
  Link2,
  MessageSquare,
  MicOff,
  MonitorUp,
  Pencil,
  Phone,
  Plus,
  Settings,
  Star,
  UserPlus,
  Video,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatElapsed } from "../lib/activity";
import {
  type GameActivity,
  gameIconUrl,
  type GuildRole,
  type MemberRoleTag,
  type PresenceStatus,
  userBannerUrl,
} from "../lib/api";
import { copyInternalLink, profileLink } from "../lib/internalLinks";
import { hueFor } from "../lib/util";
import { useUserVolume, useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { PeerVolume } from "./PeerVolume";
import { Button } from "./ui";

export interface MiniProfileData {
  id: string;
  username: string;
  online?: boolean;
  presenceStatus?: PresenceStatus;
  role?: "owner" | "admin" | "member";
  roles?: MemberRoleTag[];
  assignableRoles?: GuildRole[];
  canManageRoles?: boolean;
  serverMuted?: boolean;
  serverDeafened?: boolean;
  timedOutUntil?: number | null;
  canVoiceMute?: boolean;
  canVoiceDeafen?: boolean;
  canPoke?: boolean;
  statusText?: string | null;
  avatarUpdatedAt?: number | null;
  guildAvatarKey?: string | null;
  bio?: string | null;
  bannerUpdatedAt?: number | null;
  activity?: GameActivity | null;
  isSelf?: boolean;
  isFriend?: boolean;
  isClose?: boolean;
  isMutualClose?: boolean;
  anchor: { x: number; y: number };
}

const PRESENCE_OPTS: { value: PresenceStatus; label: string; hint: string; dot: string }[] = [
  { value: "online", label: "Online", hint: "Available for chat & voice", dot: "st-online" },
  { value: "idle", label: "Idle", hint: "Stepping away", dot: "st-idle" },
  { value: "dnd", label: "Do Not Disturb", hint: "Mutes notification sounds", dot: "st-dnd" },
  { value: "invisible", label: "Invisible", hint: "Appear offline to others", dot: "st-invisible" },
];

function presenceDotClass(st?: PresenceStatus, online?: boolean): string {
  switch (st) {
    case "online":
      return "st-online";
    case "idle":
      return "st-idle";
    case "dnd":
      return "st-dnd";
    case "invisible":
    case "offline":
      return "st-invisible";
    default:
      return online ? "st-online" : "st-invisible";
  }
}

function presenceLabel(st?: PresenceStatus, online?: boolean): string {
  switch (st) {
    case "online":
      return "Online";
    case "idle":
      return "Idle (AFK)";
    case "dnd":
      return "Do Not Disturb";
    case "invisible":
      return "Invisible";
    case "offline":
      return "Offline";
    default:
      return online ? "Online" : "Offline";
  }
}

export function MiniProfile({
  profile,
  onClose,
  onMessage,
  onVoiceCall,
  onVideoCall,
  onRemote,
  onAddFriend,
  onToggleClose,
  onToggleServerMute,
  onToggleServerDeafen,
  onSetRoles,
  onPoke,
  onChangePresence,
  onUpdateStatus,
  onOpenSettings,
}: {
  profile: MiniProfileData | null;
  onClose: () => void;
  onMessage: () => void;
  onVoiceCall: () => void;
  onVideoCall: () => void;
  onRemote: () => void;
  onAddFriend: () => void;
  onToggleClose: () => void;
  onToggleServerMute?: () => void;
  onToggleServerDeafen?: () => void;
  onSetRoles?: (roleIds: string[]) => Promise<void>;
  onPoke?: () => void;
  onChangePresence?: (status: PresenceStatus) => void;
  onUpdateStatus?: (statusText: string) => Promise<boolean>;
  onOpenSettings: () => void;
}) {
  useVoice();
  const userVol = useUserVolume(profile?.id ?? "");
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const rolePickerRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [tick, setTick] = useState(0);
  const [presMenuOpen, setPresMenuOpen] = useState(false);
  const [rolePickerOpen, setRolePickerOpen] = useState(false);
  const [roleQuery, setRoleQuery] = useState("");
  const [savingRoleId, setSavingRoleId] = useState<string | null>(null);
  const [editingStatus, setEditingStatus] = useState(false);
  const [statusDraft, setStatusDraft] = useState("");
  const [saving, setSaving] = useState(false);
  async function saveStatus(value: string) {
    if (!onUpdateStatus || saving) return;
    setSaving(true);
    try {
      if (await onUpdateStatus(value)) setEditingStatus(false);
    } finally { setSaving(false); }
  }

  useEffect(() => {
    setPresMenuOpen(false);
    setRolePickerOpen(false);
    setRoleQuery("");
    setSavingRoleId(null);
    setEditingStatus(false);
    setStatusDraft(profile?.statusText ?? "");
  }, [profile?.id, profile?.statusText]);

  useEffect(() => {
    if (!rolePickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rolePickerRef.current && !rolePickerRef.current.contains(e.target as Node)) {
        setRolePickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [rolePickerOpen]);

  useEffect(() => {
    if (!profile) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".ctx-menu")) {
        e.preventDefault();
        if (rolePickerOpen) {
          setRolePickerOpen(false);
        } else if (editingStatus) {
          setEditingStatus(false);
        } else if (presMenuOpen) {
          setPresMenuOpen(false);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [editingStatus, onClose, presMenuOpen, profile, rolePickerOpen]);

  useEffect(() => {
    if (!profile?.activity) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [profile?.activity]);

  useLayoutEffect(() => {
    if (!profile || !ref.current) return;
    const card = ref.current;
    const { anchor } = profile;
    if (editingStatus) card.querySelector(".status-editor")?.scrollIntoView({ block: "nearest" });
    function place() {
      const pad = 12;
      const left = Math.max(pad, Math.min(anchor.x, innerWidth - card.offsetWidth - pad));
      const top = Math.max(pad, Math.min(anchor.y, innerHeight - card.offsetHeight - pad));
      setPos(old => old.left === left && old.top === top ? old : { left, top });
      const el = menu.current;
      if (!el || !trigger.current) return;
      const rect = trigger.current.getBoundingClientRect();
      const above = rect.top - pad - 6;
      const below = innerHeight - rect.bottom - pad - 6;
      const up = below < el.scrollHeight + 2 && above > below;
      el.style.maxHeight = Math.max(0, up ? above : below) + "px";
      el.style.top = (up ? rect.top - el.offsetHeight - 6 : rect.bottom + 6) + "px";
      el.style.left = Math.max(pad, Math.min(rect.left, innerWidth - pad - el.offsetWidth)) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    window.addEventListener("resize", place);
    card.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      card.removeEventListener("scroll", place);
    };
  }, [profile, presMenuOpen, editingStatus, pos]);

  if (!profile) return null;

  const hue = hueFor(profile.username);
  const topColor = profile.roles?.[0]?.color;
  const topIcon = profile.roles?.find((r) => r.icon)?.icon;
  const bannerSrc = userBannerUrl(profile.id, profile.bannerUpdatedAt);
  const elapsed = profile.activity ? formatElapsed(profile.activity.started_at) : "";
  void tick;
  const localMuted = !profile.isSelf && voice.isUserMuted(profile.id);
  const timedOutMins =
    profile.timedOutUntil && profile.timedOutUntil > Date.now() / 1000
      ? Math.max(1, Math.ceil((profile.timedOutUntil - Date.now() / 1000) / 60))
      : 0;

  return (
    <div
      ref={ref}
      className="mini-profile"
      style={{ left: pos.left, top: pos.top }}
      role="dialog"
      aria-label={`${profile.username} profile`}
    >
      <div
        className={"mp-banner" + (bannerSrc ? " has-img" : "")}
        style={
          bannerSrc
            ? { backgroundImage: `url(${bannerSrc})` }
            : {
                background: topColor
                  ? `linear-gradient(135deg, ${topColor}, oklch(0.32 0.08 ${hue}))`
                  : `linear-gradient(135deg, oklch(0.55 0.16 ${hue}), oklch(0.38 0.18 ${hue + 45}))`,
              }
        }
      />
      <div className="mp-head">
        <div className="mp-avatar-ring">
          <Avatar
            name={profile.username}
            userId={profile.id}
            avatarUpdatedAt={profile.avatarUpdatedAt}
            guildAvatarKey={profile.guildAvatarKey ?? null}
            size={64}
            online={profile.online}
            presenceStatus={profile.presenceStatus}
          />
        </div>
        <button type="button" className="ico-btn" style={{ marginInlineStart: "auto" }}
          aria-label="Copy Profile Link" title="Copy Profile Link"
          onClick={() => void copyInternalLink(profileLink(profile.id))}>
          <Link2 size={18} />
        </button>
      </div>

      <div className="mp-body">
        <div className="mp-identity-row">
          <div className="mp-identity">
            <h3 style={topColor ? { color: topColor } : undefined}>
              {topIcon && <span className="role-ico-inline">{topIcon}</span>}
              {profile.username}
            </h3>
            {profile.isSelf && onChangePresence ? (
              <div className="mp-pres-wrap">
                <button
                  type="button"
                  className={"mp-pres-trigger" + (presMenuOpen ? " open" : "")}
                  ref={trigger}
                  aria-haspopup="menu"
                  aria-expanded={presMenuOpen}
                  onClick={() => setPresMenuOpen((o) => !o)}
                >
                  <i className={`pres-mini-dot ${presenceDotClass(profile.presenceStatus, profile.online)}`} />
                  <span>{presenceLabel(profile.presenceStatus, profile.online)}</span>
                  <ChevronDown size={12} strokeWidth={2.2} className="mp-pres-chev" />
                </button>
                {presMenuOpen && (
                  <div ref={menu} className="mp-pres-menu" role="menu" aria-label="Change online status">
                    {PRESENCE_OPTS.map((opt) => {
                      const active = (profile.presenceStatus ?? "online") === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          className={"mp-pres-opt" + (active ? " active" : "")}
                          onClick={() => {
                            onChangePresence(opt.value);
                            setPresMenuOpen(false);
                          }}
                        >
                          <i className={`pres-mini-dot ${opt.dot}`} />
                          <span className="mp-pres-opt-meta">
                            <b>{opt.label}</b>
                            <small>{opt.hint}</small>
                          </span>
                          {active && <Check size={13} strokeWidth={2.4} className="mp-pres-check" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (profile.online !== undefined || profile.presenceStatus) && (
              <div className="mp-pres-static">
                <i className={`pres-mini-dot ${presenceDotClass(profile.presenceStatus, profile.online)}`} />
                <small>{presenceLabel(profile.presenceStatus, profile.online)}</small>
              </div>
            )}
          </div>
          <div className="mp-badges">
            {profile.role && profile.role !== "member" && (
              <span className={"role-pill " + profile.role}>
                {profile.role === "owner" ? "Owner" : "Admin"}
              </span>
            )}
            {profile.isMutualClose && (
              <span className="pill pill-accent" title="Mutual Close Friend">
                <Star size={11} fill="currentColor" />
              </span>
            )}
          </div>
        </div>

        {editingStatus ? (
          <form className="status-editor" onSubmit={e => {
            e.preventDefault();
            void saveStatus(statusDraft.trim());
          }}>
            <label htmlFor="custom-status">Custom status <small>{statusDraft.length}/100</small></label>
            <textarea autoFocus disabled={saving} id="custom-status" dir="auto" rows={2} maxLength={100}
              placeholder="What are you up to?" value={statusDraft}
              onChange={e => setStatusDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }} />
            <div>
              {profile.statusText && <Button size="sm" disabled={saving} variant="ghost" onClick={() => void saveStatus("")}>Clear</Button>}
              <Button size="sm" variant="secondary" onClick={() => setEditingStatus(false)}>Cancel</Button>
              <Button size="sm" loading={saving} type="submit" variant="primary">Save</Button>
            </div>
          </form>
        ) : profile.isSelf && onUpdateStatus ? (
          <button type="button" className="profile-status" onClick={() => {
            setStatusDraft(profile.statusText ?? "");
            setEditingStatus(true);
            setPresMenuOpen(false);
          }}>
            <span dir="auto">{profile.statusText || "Set a custom status"}</span><Pencil size={14} />
          </button>
        ) : profile.statusText ? <div className="profile-status" dir="auto">{profile.statusText}</div> : null}
        {timedOutMins > 0 && (
          <div className="mp-timeout-badge">
            <Clock size={12} strokeWidth={2} />
            <span>Timed out ({timedOutMins}m left)</span>
          </div>
        )}

        {profile.bio && (
          <div className="mp-bio">
            <div className="mp-bio-head">About Me</div>
            <p dir="auto">{profile.bio}</p>
          </div>
        )}

        {((profile.roles && profile.roles.length > 0) || (profile.canManageRoles && onSetRoles)) && (() => {
          const currentRoles = profile.roles ?? [];
          const currentIds = new Set(currentRoles.map((r) => r.id));
          const assignable = profile.assignableRoles ?? [];
          const assignableIds = new Set(assignable.map((r) => r.id));
          const canEdit = Boolean(profile.canManageRoles && onSetRoles);
          const q = roleQuery.trim().toLowerCase();
          const filteredRoles = q ? assignable.filter((r) => r.name.toLowerCase().includes(q)) : assignable;

          async function toggleRole(roleId: string) {
            if (!onSetRoles || savingRoleId) return;
            const next = new Set(currentIds);
            if (next.has(roleId)) next.delete(roleId);
            else next.add(roleId);
            setSavingRoleId(roleId);
            try {
              await onSetRoles([...next]);
            } finally {
              setSavingRoleId(null);
            }
          }

          return (
            <div className="mp-roles-wrap" ref={rolePickerRef}>
              <div className="mp-roles">
                {currentRoles.map((r) => {
                  const removable = canEdit && assignableIds.has(r.id);
                  return (
                    <span
                      key={r.id}
                      className={"mp-role-tag" + (removable ? " editable" : "")}
                      style={{ borderColor: r.color, color: r.color }}
                    >
                      {removable ? (
                        <button
                          type="button"
                          className="mp-role-remove"
                          title={`Remove ${r.name}`}
                          aria-label={`Remove ${r.name}`}
                          disabled={savingRoleId === r.id}
                          onClick={() => void toggleRole(r.id)}
                        >
                          <span className="mp-role-glyph">
                            {r.icon ? <span className="role-ico-tag">{r.icon}</span> : <i className="role-dot" style={{ background: r.color }} />}
                          </span>
                          <X className="mp-role-x" size={11} strokeWidth={2.5} />
                        </button>
                      ) : r.icon ? (
                        <span className="role-ico-tag">{r.icon}</span>
                      ) : (
                        <i className="role-dot" style={{ background: r.color }} />
                      )}
                      {r.name}
                    </span>
                  );
                })}
                {canEdit && assignable.length > 0 && (
                  <button
                    type="button"
                    className={"mp-role-add" + (rolePickerOpen ? " open" : "")}
                    title="Add or remove roles"
                    aria-label="Add or remove roles"
                    aria-expanded={rolePickerOpen}
                    onClick={() => {
                      setRolePickerOpen((v) => !v);
                      setRoleQuery("");
                    }}
                  >
                    <Plus size={12} strokeWidth={2.4} />
                  </button>
                )}
              </div>
              {canEdit && rolePickerOpen && (
                <div className="mp-role-picker" role="listbox" aria-label="Manage member roles">
                  {assignable.length > 5 && (
                    <input
                      type="text"
                      className="mp-role-search"
                      placeholder="Filter roles…"
                      value={roleQuery}
                      autoFocus
                      onChange={(e) => setRoleQuery(e.target.value)}
                    />
                  )}
                  <div className="mp-role-list">
                    {filteredRoles.length === 0 ? (
                      <div className="mp-role-empty">No matching roles</div>
                    ) : (
                      filteredRoles.map((r) => {
                        const assigned = currentIds.has(r.id);
                        return (
                          <button
                            key={r.id}
                            type="button"
                            role="option"
                            aria-selected={assigned}
                            className={"mp-role-opt" + (assigned ? " active" : "")}
                            disabled={savingRoleId !== null}
                            onClick={() => void toggleRole(r.id)}
                          >
                            {r.icon ? (
                              <span className="role-ico-tag">{r.icon}</span>
                            ) : (
                              <i className="role-dot" style={{ background: r.color }} />
                            )}
                            <span className="mp-role-opt-name" style={{ color: assigned ? r.color : undefined }}>
                              {r.name}
                            </span>
                            {assigned && <Check size={13} strokeWidth={2.4} className="mp-role-check" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {profile.activity && (
          <div className="mp-activity">
            <div className="mp-act-head">
              <Gamepad2 size={12} strokeWidth={2} />
              <span>Playing a Game</span>
            </div>
            <div className="mp-act-row">
              <img className="mp-game-ico" src={gameIconUrl(profile.activity.game_id)} alt="" />
              <div className="mp-act-meta">
                <b>{profile.activity.name}</b>
                <small>{elapsed} elapsed</small>
              </div>
            </div>
          </div>
        )}

        {!profile.isSelf && (
          <div className="mp-audio">
            <div className="mp-audio-head">
              <span>User Volume</span>
              <b>{localMuted ? "Muted for me" : `${Math.round(userVol / 5) * 5}%`}</b>
            </div>
            <div className="mp-audio-ctl">
              <button
                type="button"
                className={"ico-btn" + (localMuted ? " danger" : "")}
                title={localMuted ? "Unmute for me" : "Mute for me (local)"}
                aria-label={localMuted ? `Unmute ${profile.username} for me` : `Mute ${profile.username} for me`}
                onClick={() => voice.setUserMuted(profile.id, !localMuted)}
              >
                {localMuted ? <VolumeX size={15} strokeWidth={1.8} /> : <Volume2 size={15} strokeWidth={1.8} />}
              </button>
              <PeerVolume id={profile.id} name={profile.username} value={localMuted ? 0 : userVol} />
            </div>
            {(profile.canVoiceMute || profile.canVoiceDeafen) && (
              <div className="mp-mod-row">
                {profile.canVoiceMute && onToggleServerMute && (
                  <Button
                    size="sm"
                    variant={profile.serverMuted ? "danger" : "secondary"}
                    icon={<MicOff size={13} strokeWidth={1.8} />}
                    onClick={onToggleServerMute}
                  >
                    {profile.serverMuted ? "Un-Server Mute" : "Server Mute"}
                  </Button>
                )}
                {profile.canVoiceDeafen && onToggleServerDeafen && (
                  <Button
                    size="sm"
                    variant={profile.serverDeafened ? "danger" : "secondary"}
                    icon={<HeadphoneOff size={13} strokeWidth={1.8} />}
                    onClick={onToggleServerDeafen}
                  >
                    {profile.serverDeafened ? "Un-Deafen" : "Server Deafen"}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        <div className="mp-actions">
          {profile.isSelf ? (
            <Button size="sm" variant="secondary" icon={<Settings size={14} strokeWidth={1.8} />} block onClick={() => { onClose(); onOpenSettings(); }}>
              Edit Profile &amp; Activity
            </Button>
          ) : profile.isFriend ? (
            <>
              <Button size="sm" variant="primary" icon={<MessageSquare size={14} strokeWidth={1.8} />} onClick={() => { onClose(); onMessage(); }}>
                Message
              </Button>
              {profile.online && (
                <>
                  <Button size="sm" variant="secondary" icon={<Phone size={14} strokeWidth={1.8} />} title="Voice call" aria-label="Voice call" onClick={() => { onClose(); onVoiceCall(); }} />
                  <Button size="sm" variant="secondary" icon={<Video size={14} strokeWidth={1.8} />} title="Video call" aria-label="Video call" onClick={() => { onClose(); onVideoCall(); }} />
                  {onPoke && (
                    <Button size="sm" variant="secondary" icon={<BellRing size={14} strokeWidth={1.8} />} title="Poke user" aria-label="Poke user" onClick={() => { onClose(); onPoke(); }} />
                  )}
                </>
              )}
              {profile.isMutualClose && profile.online && (
                <Button size="sm" variant="secondary" icon={<MonitorUp size={14} strokeWidth={1.8} />} title="Ask to Remote Desktop" aria-label="Ask to Remote Desktop" onClick={() => { onClose(); onRemote(); }} />
              )}
              <Button
                size="sm"
                variant={profile.isClose ? "primary" : "ghost"}
                icon={<Star size={14} strokeWidth={1.8} fill={profile.isClose ? "currentColor" : "none"} />}
                title={profile.isClose ? "Remove Close Friend" : "Mark as Close Friend"}
                aria-label="Toggle Close Friend"
                onClick={() => { onToggleClose(); onClose(); }}
              />
            </>
          ) : (
            <>
              <Button size="sm" variant="primary" icon={<UserPlus size={14} strokeWidth={1.8} />} onClick={() => { onAddFriend(); onClose(); }}>
                Add Friend
              </Button>
              {profile.canPoke && profile.online && onPoke && (
                <Button size="sm" variant="secondary" icon={<BellRing size={14} strokeWidth={1.8} />} title="Poke user" aria-label="Poke user" onClick={() => { onClose(); onPoke(); }}>
                  Poke
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

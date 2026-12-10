import {
  BellRing,
  Check,
  ChevronDown,
  Clock,
  Gamepad2,
  HeadphoneOff,
  MessageSquare,
  MicOff,
  MonitorUp,
  Pencil,
  Phone,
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
import { type GameActivity, gameIconUrl, type MemberRoleTag, type PresenceStatus, userBannerUrl } from "../lib/api";
import { hueFor } from "../lib/util";
import { useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { Button, Slider } from "./ui";

export interface MiniProfileData {
  id: string;
  username: string;
  online?: boolean;
  presenceStatus?: PresenceStatus;
  role?: "owner" | "admin" | "member";
  roles?: MemberRoleTag[];
  serverMuted?: boolean;
  serverDeafened?: boolean;
  timedOutUntil?: number | null;
  canVoiceMute?: boolean;
  canVoiceDeafen?: boolean;
  canPoke?: boolean;
  statusText?: string | null;
  avatarUpdatedAt?: number | null;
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
  onPoke?: () => void;
  onChangePresence?: (status: PresenceStatus) => void;
  onUpdateStatus?: (statusText: string) => void;
  onOpenSettings: () => void;
}) {
  useVoice();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [tick, setTick] = useState(0);
  const [presMenuOpen, setPresMenuOpen] = useState(false);
  const [editingStatus, setEditingStatus] = useState(false);
  const [statusDraft, setStatusDraft] = useState("");

  useEffect(() => {
    setPresMenuOpen(false);
    setEditingStatus(false);
    setStatusDraft(profile?.statusText ?? "");
  }, [profile?.id, profile?.statusText]);

  useEffect(() => {
    if (!profile) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingStatus) {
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
  }, [editingStatus, onClose, presMenuOpen, profile]);

  useEffect(() => {
    if (!profile?.activity) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [profile?.activity]);

  useLayoutEffect(() => {
    if (!profile || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const pad = 12;
    let left = profile.anchor.x;
    let top = profile.anchor.y;
    if (left + rect.width > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (top + rect.height > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    if (left < pad) left = pad;
    if (top < pad) top = pad;
    setPos({ left, top });
  }, [profile]);

  if (!profile) return null;

  const hue = hueFor(profile.username);
  const topColor = profile.roles?.[0]?.color;
  const topIcon = profile.roles?.find((r) => r.icon)?.icon;
  const bannerSrc = userBannerUrl(profile.id, profile.bannerUpdatedAt);
  const elapsed = profile.activity ? formatElapsed(profile.activity.started_at) : "";
  void tick;
  const localMuted = !profile.isSelf && voice.isUserMuted(profile.id);
  const userVol = voice.getUserVolume(profile.id);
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
            size={64}
            online={profile.online}
            presenceStatus={profile.presenceStatus}
          />
        </div>

        {(profile.statusText || (profile.isSelf && onUpdateStatus)) && (
          <div className="mp-thought-anchor">
            {editingStatus ? (
              <form
                className="mp-thought-bubble editing"
                onSubmit={(e) => {
                  e.preventDefault();
                  onUpdateStatus?.(statusDraft.trim());
                  setEditingStatus(false);
                }}
              >
                <input
                  type="text"
                  maxLength={100}
                  placeholder="Set a custom status…"
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="mp-thought-act ok" title="Save status" aria-label="Save status">
                  <Check size={12} strokeWidth={2.4} />
                </button>
                <button
                  type="button"
                  className="mp-thought-act"
                  title="Clear status"
                  aria-label="Clear status"
                  onClick={() => {
                    setStatusDraft("");
                    onUpdateStatus?.("");
                    setEditingStatus(false);
                  }}
                >
                  <X size={12} strokeWidth={2.2} />
                </button>
              </form>
            ) : profile.isSelf && onUpdateStatus ? (
              <button
                type="button"
                className={"mp-thought-bubble clickable" + (!profile.statusText ? " empty" : "")}
                title="Click to edit custom status"
                onClick={() => {
                  setStatusDraft(profile.statusText ?? "");
                  setEditingStatus(true);
                }}
              >
                <span dir="auto">{profile.statusText || "+ Add a status…"}</span>
                {profile.statusText && <Pencil size={11} strokeWidth={2} className="mp-thought-edit-ico" />}
              </button>
            ) : (
              <div className="mp-thought-bubble" dir="auto">
                <span>{profile.statusText}</span>
              </div>
            )}
          </div>
        )}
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
                  aria-haspopup="menu"
                  aria-expanded={presMenuOpen}
                  onClick={() => setPresMenuOpen((o) => !o)}
                >
                  <i className={`pres-mini-dot ${presenceDotClass(profile.presenceStatus, profile.online)}`} />
                  <span>{presenceLabel(profile.presenceStatus, profile.online)}</span>
                  <ChevronDown size={12} strokeWidth={2.2} className="mp-pres-chev" />
                </button>
                {presMenuOpen && (
                  <div className="mp-pres-menu" role="menu" aria-label="Change online status">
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
            ) : (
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

        {profile.roles && profile.roles.length > 0 && (
          <div className="mp-roles">
            {profile.roles.map((r) => (
              <span key={r.id} className="mp-role-tag" style={{ borderColor: r.color, color: r.color }}>
                {r.icon ? <span className="role-ico-tag">{r.icon}</span> : <i className="role-dot" style={{ background: r.color }} />}
                {r.name}
              </span>
            ))}
          </div>
        )}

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
              <b>{localMuted ? "Muted for me" : `${userVol}%`}</b>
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
              <Slider
                aria-label={`Volume for ${profile.username}`}
                min={0}
                max={200}
                value={localMuted ? 0 : userVol}
                onValueChange={(n) => {
                  if (localMuted && n > 0) voice.setUserMuted(profile.id, false);
                  voice.setUserVolume(profile.id, n);
                }}
              />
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

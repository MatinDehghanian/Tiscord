import {
  Gamepad2,
  HeadphoneOff,
  MessageSquare,
  MicOff,
  MonitorUp,
  Phone,
  Settings,
  Star,
  UserPlus,
  Video,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatElapsed } from "../lib/activity";
import { type GameActivity, gameIconUrl, type MemberRoleTag } from "../lib/api";
import { hueFor } from "../lib/util";
import { useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { Button, Slider } from "./ui";

export interface MiniProfileData {
  id: string;
  username: string;
  online?: boolean;
  role?: "owner" | "admin" | "member";
  roles?: MemberRoleTag[];
  serverMuted?: boolean;
  serverDeafened?: boolean;
  canVoiceMute?: boolean;
  canVoiceDeafen?: boolean;
  statusText?: string | null;
  avatarUpdatedAt?: number | null;
  activity?: GameActivity | null;
  isSelf?: boolean;
  isFriend?: boolean;
  isClose?: boolean;
  isMutualClose?: boolean;
  anchor: { x: number; y: number };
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
  onOpenSettings: () => void;
}) {
  useVoice();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!profile) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose, profile]);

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
    if (left + rect.width + pad > window.innerWidth) {
      left = Math.max(pad, profile.anchor.x - rect.width - 12);
    }
    if (top + rect.height + pad > window.innerHeight) {
      top = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    setPos({ left: Math.max(pad, left), top: Math.max(pad, top) });
  }, [profile]);

  if (!profile) return null;

  const hue = hueFor(profile.username);
  const elapsed = profile.activity ? formatElapsed(profile.activity.started_at, Date.now() + tick * 0) : "";
  const localMuted = !profile.isSelf && voice.isUserMuted(profile.id);
  const userVol = !profile.isSelf ? voice.getUserVolume(profile.id) : 100;
  const topColor = profile.roles?.[0]?.color;

  return (
    <div
      ref={ref}
      className="mini-profile"
      role="dialog"
      aria-label={`${profile.username} profile`}
      style={{ left: pos.left, top: pos.top }}
    >
      <div
        className="mp-banner"
        style={{
          background: topColor
            ? `linear-gradient(135deg, ${topColor}, #1b1d26)`
            : `linear-gradient(135deg, oklch(0.58 0.16 ${hue}), oklch(0.36 0.14 ${hue + 38}))`,
        }}
      />
      <div className="mp-head">
        <div className="mp-avatar-ring">
          <Avatar
            name={profile.username}
            userId={profile.id}
            avatarUpdatedAt={profile.avatarUpdatedAt}
            size={64}
            online={profile.online}
          />
        </div>
        <div className="mp-badges">
          {profile.role && profile.role !== "member" && (
            <span className={"role-pill " + profile.role}>{profile.role === "owner" ? "Owner" : "Admin"}</span>
          )}
          {profile.isMutualClose && <span className="pill pill-accent">★ Close Friend</span>}
        </div>
      </div>

      <div className="mp-body">
        <div className="mp-identity">
          <h3 style={topColor ? { color: topColor } : undefined}>{profile.username}</h3>
          <small>{profile.online ? "Online" : "Offline"}</small>
        </div>

        {profile.statusText && (
          <div className="mp-status" dir="auto">
            {profile.statusText}
          </div>
        )}

        {profile.roles && profile.roles.length > 0 && (
          <div className="mp-roles">
            {profile.roles.map((r) => (
              <span key={r.id} className="mp-role-tag" style={{ borderColor: r.color, color: r.color }}>
                <i className="role-dot" style={{ background: r.color }} />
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
            <Button size="sm" variant="primary" icon={<UserPlus size={14} strokeWidth={1.8} />} block onClick={() => { onAddFriend(); onClose(); }}>
              Add Friend
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

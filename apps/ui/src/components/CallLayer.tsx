import {
  HeadphoneOff,
  Headphones,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Video,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { formatElapsed } from "../lib/activity";
import { callEngine, useCall } from "../lib/call";
import { toast } from "../lib/toast";
import { LiveBadge } from "./LiveBadge";
import { NetworkStatus } from "./NetworkStatus";
import { StreamPickerModal } from "./VoiceExtras";
import { CameraControlsPopover, StreamControlsPopover } from "./MediaPopovers";
import { Avatar } from "./Avatar";
import { TrackView } from "./TrackView";
import { ScreenShareView } from "./ScreenShareView";
import { PeerVolume } from "./PeerVolume";
import { useUserVolume, voice } from "../lib/voice";
import { Button } from "./ui";

export function CallLayer() {
  const c = useCall();
  const [picker, setPicker] = useState(false);
  const [camMenuAnchor, setCamMenuAnchor] = useState<HTMLElement | null>(null);
  const [streamMenuAnchor, setStreamMenuAnchor] = useState<HTMLElement | null>(null);
  useEffect(() => { setPicker(false); setCamMenuAnchor(null); setStreamMenuAnchor(null); }, [c.active?.id]);
  const [, setTick] = useState(0);
  const volume = useUserVolume(c.active?.peerId ?? "");
  const localMuted = useSyncExternalStore(voice.subscribe, () => voice.isUserMuted(c.active?.peerId ?? ""));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [c.active?.id, c.active?.minimized]);

  useEffect(() => {
    if (c.notice) {
      toast(c.notice);
      callEngine.dismissNotice();
    }
  }, [c.notice]);

  useEffect(() => {
    if (!c.active) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [c.active?.id]);

  const elapsed = c.active ? formatElapsed(c.active.startedAt) : "";

  return (
    <>
      {/* Incoming Call Banner */}
      {c.incoming && (
        <div className="call-ring-card" role="alertdialog" aria-label={`Incoming call from ${c.incoming.from}`}>
          <div className="call-ring-head">
            <Avatar
              name={c.incoming.from}
              userId={c.incoming.from_id}
              avatarUpdatedAt={c.incoming.from_avatar_updated_at}
              size={48}
              online
            />
            <div className="call-ring-meta">
              <b>{c.incoming.from}</b>
              <small>
                <PhoneIncoming size={12} strokeWidth={2} />
                <span>{c.incoming.video ? "Incoming video call…" : "Incoming voice call…"}</span>
              </small>
            </div>
          </div>
          <div className="call-ring-actions">
            <Button size="sm" variant="danger" icon={<PhoneOff size={15} strokeWidth={2} />} onClick={() => void callEngine.respond(false)}>
              Decline
            </Button>
            <Button size="sm" variant="primary" icon={<Phone size={15} strokeWidth={2} />} onClick={() => void callEngine.respond(true)}>
              Accept
            </Button>
          </div>
        </div>
      )}

      {/* Outgoing Ringing Pill */}
      {c.outgoing && (
        <div className="remote-pill" role="status">
          <Avatar
            name={c.outgoing.peerName}
            userId={c.outgoing.peerId}
            avatarUpdatedAt={c.outgoing.peerAvatarUpdatedAt}
            size={24}
          />
          <span>
            Calling <b>{c.outgoing.peerName}</b>…
          </span>
          <Button size="sm" variant="danger" icon={<PhoneOff size={14} strokeWidth={2} />} onClick={() => void callEngine.cancelOutgoing()}>
            Cancel
          </Button>
        </div>
      )}

      {/* Active Call — Compact Floating Bar (Minimized) */}
      {c.active && c.active.minimized && (
        <div className="call-mini-bar" role="region" aria-label={`Active call with ${c.active.peerName}`}>
          <Avatar
            name={c.active.peerName}
            userId={c.active.peerId}
            avatarUpdatedAt={c.active.peerAvatarUpdatedAt}
            size={28}
            speaking={c.active.remoteSpeaking}
          />
          <div className="call-mini-meta">
            <b>{c.active.peerName}</b>
            <small>{elapsed}</small>
          </div>
          <button
            type="button"
            className={"ico-btn" + (c.active.muted ? " danger" : "")}
            title={c.active.muted ? "Unmute" : "Mute"}
            aria-label={c.active.muted ? "Unmute" : "Mute"}
            onClick={() => void callEngine.toggleMute()}
          >
            {c.active.muted ? <MicOff size={15} strokeWidth={1.8} /> : <Mic size={15} strokeWidth={1.8} />}
          </button>
          <button
            type="button"
            className="ico-btn"
            title="Expand call"
            aria-label="Expand call"
            onClick={() => callEngine.setMinimized(false)}
          >
            <Maximize2 size={15} strokeWidth={1.8} />
          </button>
          <Button
            size="sm"
            variant="danger"
            icon={<PhoneOff size={14} strokeWidth={2} />}
            aria-label="End call"
            onClick={() => void callEngine.end()}
          />
        </div>
      )}

      {/* Active Call — Full Overlay */}
      {c.active && !c.active.minimized && (
        <div className="call-overlay" role="dialog" aria-label={`Call with ${c.active.peerName}`}>
          <StreamPickerModal open={picker} onClose={() => setPicker(false)} onStart={opts => void callEngine.toggleShare(opts)} />
          <div className={"call-card" + (expanded ? " expanded" : "")}>
            <div className="call-top">
              <div className="call-top-title">
                <NetworkStatus nodeId={c.active.nodeId} room={callEngine.getRoom()} />
                <b>{c.active.peerName}</b>
                {c.active.remoteVideo && <Video size={14} aria-label="Camera on" />}
                {c.active.remoteSharing && <LiveBadge name={c.active.peerName} watching={c.active.watching} onWatch={enabled => callEngine.watch(enabled)} />}
                {c.active.sharing && c.active.myViewers.length > 0 && (
                  <span className="stream-viewers-chip" title={`Watching: ${c.active.myViewers.join(", ")}`}>
                    {c.active.myViewers.length} watching
                  </span>
                )}
                <span className="head-meta">{elapsed}</span>
              </div>
              <button type="button" className="ui-close" aria-label={expanded ? "Restore call size" : "Enlarge call"}
                title={expanded ? "Restore call size" : "Enlarge call"} onClick={() => setExpanded(!expanded)}>
                {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
              <button
                type="button"
                className="ui-close"
                title="Minimize call"
                aria-label="Minimize call"
                onClick={() => callEngine.setMinimized(true)}
              >
                <Minimize2 size={16} strokeWidth={1.8} />
              </button>
            </div>

            <div className="call-stage">
              {c.active.remoteScreen ? (
                <ScreenShareView key={c.active.id} track={c.active.remoteScreen} />
              ) : c.active.remoteVideo ? (
                <TrackView track={c.active.remoteVideo} className="call-video" />
              ) : (
                <div className="call-avatar-center">
                  <Avatar
                    name={c.active.peerName}
                    userId={c.active.peerId}
                    avatarUpdatedAt={c.active.peerAvatarUpdatedAt}
                    size={96}
                    speaking={c.active.remoteSpeaking}
                  />
                  <h3>{c.active.peerName}</h3>
                  <small>
                    {c.active.watching && !c.active.remoteScreen
                      ? "Connecting to stream…"
                      : c.active.remoteSpeaking
                        ? "Speaking…"
                        : "Connected"}
                  </small>
                </div>
              )}

              {c.active.localVideo && (
                <div className="call-pip">
                  <TrackView track={c.active.localVideo} className="call-video" />
                </div>
              )}
            </div>

            <div className="call-controls">
              <PeerVolume id={c.active.peerId} name={c.active.peerName}
                value={localMuted ? 0 : volume} />
              <Button
                variant={c.active.muted ? "danger" : "secondary"}
                icon={c.active.muted ? <MicOff size={17} strokeWidth={1.8} /> : <Mic size={17} strokeWidth={1.8} />}
                aria-label={c.active.muted ? "Unmute" : "Mute"}
                title={c.active.muted ? "Unmute" : "Mute"}
                onClick={() => void callEngine.toggleMute()}
              />
              <Button
                variant={c.active.deafened ? "danger" : "secondary"}
                icon={c.active.deafened ? <HeadphoneOff size={17} strokeWidth={1.8} /> : <Headphones size={17} strokeWidth={1.8} />}
                aria-label={c.active.deafened ? "Undeafen" : "Deafen"}
                title={c.active.deafened ? "Undeafen" : "Deafen"}
                onClick={() => void callEngine.toggleDeafen()}
              />
              <Button
                variant={c.active.cameraOn ? "primary" : "secondary"}
                icon={<Video size={17} strokeWidth={1.8} />}
                aria-label={c.active.cameraOn ? "Camera settings" : "Turn on camera"}
                title={c.active.cameraOn ? "Camera settings" : "Turn on camera"}
                aria-expanded={c.active.cameraOn ? !!camMenuAnchor : undefined}
                onClick={(e) => {
                  if (c.active?.cameraOn) setCamMenuAnchor((cur) => (cur ? null : e.currentTarget));
                  else void callEngine.toggleCamera();
                }}
              />
              {c.active.cameraOn && camMenuAnchor && (
                <CameraControlsPopover
                  anchor={camMenuAnchor}
                  onClose={() => setCamMenuAnchor(null)}
                  onChange={(patch) => callEngine.applyCameraSettings(patch)}
                  onStop={() => callEngine.toggleCamera()}
                />
              )}
              <Button
                variant={c.active.sharing ? "primary" : "secondary"}
                icon={<Monitor size={17} strokeWidth={1.8} />}
                aria-label={c.active.sharing ? "Stream settings" : "Share screen"}
                title={c.active.sharing ? "Stream settings" : "Share screen"}
                aria-expanded={c.active.sharing ? !!streamMenuAnchor : undefined}
                onClick={(e) => {
                  if (c.active?.sharing) setStreamMenuAnchor((cur) => (cur ? null : e.currentTarget));
                  else setPicker(true);
                }}
              />
              {c.active.sharing && streamMenuAnchor && (
                <StreamControlsPopover
                  anchor={streamMenuAnchor}
                  options={callEngine.getShareOptions()}
                  viewerCount={c.active.myViewers.length}
                  onClose={() => setStreamMenuAnchor(null)}
                  onChange={(patch) => callEngine.updateShareOptions(patch)}
                  onChangeSource={() => setPicker(true)}
                  onStop={() => callEngine.toggleShare()}
                />
              )}
              <Button
                variant="danger"
                icon={<PhoneOff size={17} strokeWidth={2} />}
                aria-label="Hang up"
                title="Hang up"
                onClick={() => void callEngine.end()}
              >
                End Call
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

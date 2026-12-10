import { MicOff, Monitor, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Track } from "livekit-client";

import { type Peer, useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { Button, Slider } from "./ui";

export function TrackView({
  track,
  className,
  onReady,
}: {
  track: Track;
  className?: string;
  onReady?: (el: HTMLVideoElement) => (() => void) | void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    track.attach(el);
    el.muted = true; // screen-share audio plays through voice engine audioHost
    const cleanup = onReady?.(el);
    return () => {
      track.detach(el);
      cleanup?.();
    };
  }, [track]); // eslint-disable-line react-hooks/exhaustive-deps
  return <video ref={ref} className={className} autoPlay playsInline />;
}

function PeerTile({ peer }: { peer: Peer }) {
  useVoice();
  const muted = voice.isUserMuted(peer.identity);
  const vol = voice.getUserVolume(peer.identity);

  return (
    <div className={"v-tile" + (peer.speaking ? " speaking" : "") + (peer.camera ? " has-cam" : "")}>
      {peer.camera ? (
        <TrackView track={peer.camera} className="v-tile-video" />
      ) : (
        <Avatar name={peer.name} size={76} speaking={peer.speaking} />
      )}
      <div className="v-tile-footer">
        <span className="v-tile-name">
          {(peer.micMuted || muted) && <MicOff size={13} strokeWidth={2} aria-label="Muted" />}
          {peer.name}
          {peer.isLocal && <span className="you-tag">You</span>}
        </span>
        {!peer.isLocal && (
          <div className="v-tile-vol">
            <button
              type="button"
              className={"v-mute-btn" + (muted ? " on" : "")}
              title={muted ? "Unmute for me" : "Mute for me"}
              aria-label={muted ? `Unmute ${peer.name}` : `Mute ${peer.name}`}
              onClick={() => voice.setUserMuted(peer.identity, !muted)}
            >
              {muted ? <VolumeX size={14} strokeWidth={1.8} /> : <Volume2 size={14} strokeWidth={1.8} />}
            </button>
            <Slider
              aria-label={`${peer.name} volume`}
              min={0}
              max={100}
              value={muted ? 0 : vol}
              onValueChange={(n) => {
                if (muted && n > 0) voice.setUserMuted(peer.identity, false);
                voice.setUserVolume(peer.identity, n);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function VoiceView() {
  const v = useVoice();
  const [focus, setFocus] = useState<string | null>(null);
  const screens = v.peers.filter((p) => p.screen);
  const focused = screens.find((p) => p.identity === focus) ?? screens[0];

  if (!v.channel) return null;
  return (
    <section className="voice-view">
      <header className="view-head">
        <div className="head-title">
          <Volume2 size={18} strokeWidth={1.8} />
          <h2>{v.channel.name}</h2>
          <span className="head-meta">
            {v.status === "connecting" ? "Connecting…" : `${v.peers.length} connected`}
          </span>
        </div>
      </header>

      <div className="voice-body">
        {focused?.screen && (
          <div className="stage">
            <TrackView track={focused.screen} className="stage-video" />
            <div className="stage-label">
              <Monitor size={14} strokeWidth={1.8} />
              <span>{focused.name}'s screen</span>
            </div>
          </div>
        )}
        {screens.length > 1 && (
          <div className="strip">
            {screens.map((p) => (
              <Button key={p.identity} size="sm" variant={p === focused ? "primary" : "secondary"} onClick={() => setFocus(p.identity)}>
                {p.name}'s screen
              </Button>
            ))}
          </div>
        )}
        <div className={"v-grid" + (focused ? " compact" : "")}>
          {v.peers.map((p) => (
            <PeerTile key={p.identity} peer={p} />
          ))}
        </div>
      </div>
    </section>
  );
}

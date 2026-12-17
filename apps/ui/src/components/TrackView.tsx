import { useEffect, useRef } from "react";
import type { Track } from "livekit-client";

export function TrackView({
  track,
  className,
  onReady,
}: {
  track: Track | MediaStreamTrack;
  className?: string;
  onReady?: (el: HTMLVideoElement) => (() => void) | void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    if ("attach" in track) track.attach(el);
    else el.srcObject = new MediaStream([track]);
    el.muted = true; // screen-share audio plays through voice engine audioHost
    const cleanup = onReady?.(el);
    return () => {
      if ("detach" in track) track.detach(el);
      else el.srcObject = null;
      cleanup?.();
    };
  }, [track]); // eslint-disable-line react-hooks/exhaustive-deps
  return <video ref={ref} className={className} autoPlay playsInline />;
}

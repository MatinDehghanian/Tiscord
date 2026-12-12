import { useEffect, useRef } from "react";
import { voice } from "../lib/voice";

export function PeerVolume({ id, name, value }: { id: string; name: string; value: number }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current!;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const next = input.valueAsNumber - Math.sign(event.deltaY) * 5;
      if (next > 0 && voice.isUserMuted(id)) voice.setUserMuted(id, false);
      voice.setUserVolume(id, next);
    }
    input.addEventListener("wheel", wheel, { passive: false });
    return () => input.removeEventListener("wheel", wheel);
  }, [id]);
  function change(n: number) {
    if (n > 0 && voice.isUserMuted(id)) voice.setUserMuted(id, false);
    voice.setUserVolume(id, n);
  }
  return (
    <input ref={ref} type="range" className="peer-volume" aria-label={name + " volume"}
      min={0} max={200} step={5} value={Math.round(value / 5) * 5}
      aria-valuetext={Math.round(value / 5) * 5 + "%"}
      style={{ "--level": value / 2 + "%" } as React.CSSProperties}
      onChange={e => change(e.currentTarget.valueAsNumber)}
      onDoubleClick={() => change(100)}
    />
  );
}

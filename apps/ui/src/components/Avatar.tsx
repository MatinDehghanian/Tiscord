import { hueFor } from "../lib/util";

export function Avatar({ name, size = 36, online, speaking }: { name: string; size?: number; online?: boolean; speaking?: boolean }) {
  const hue = hueFor(name);
  return (
    <span
      className={"avatar" + (speaking ? " speaking" : "")}
      style={{ width: size, height: size, fontSize: size * 0.42, background: `linear-gradient(145deg, oklch(0.72 0.17 ${hue}), oklch(0.5 0.2 ${hue + 40}))` }}
      aria-hidden="true"
    >
      {name.slice(0, 1).toUpperCase()}
      {online !== undefined && <i className={"presence" + (online ? " on" : "")} />}
    </span>
  );
}

const HUES = [262, 200, 330, 160, 28, 290, 220, 350];
export function hueFor(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}
export const timeOf = (unix: number) =>
  new Date(unix * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const dayOf = (unix: number) => new Date(unix * 1000).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
export function keyLabel(code: string): string {
  return code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Arrow/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
}

import { keyLabel } from "./util";

export const actions = { mute: "Mute / unmute", deafen: "Deafen / undeafen", camera: "Toggle camera", leave: "Disconnect" };
export type Action = keyof typeof actions;
export type Bindings = Record<Action, string>;
export const defaults: Bindings = {
  mute: "Ctrl+Shift+KeyM", deafen: "Ctrl+Shift+KeyD", camera: "Ctrl+Shift+KeyE", leave: "Ctrl+Shift+KeyH",
};
export const actionIds = Object.keys(actions) as Action[];
export const modifier = (code: string) => /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code);
export function chord(e: KeyboardEvent | MouseEvent, code: string) {
  if (modifier(code)) return code;
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta", code].filter(Boolean).join("+");
}
export function mouseCode(button: number) {
  return ["", "MouseMiddle", "", "Mouse3", "Mouse4"][button] || "";
}
const labels: Record<string, string> = { Mouse3: "Mouse Back", Mouse4: "Mouse Forward", MouseMiddle: "Middle Mouse" };
export function describe(binding: string) {
  return binding.split("+").map(code => labels[code] || keyLabel(code)).join(" + ");
}
export function matchesPtt(binding: string, pressed: string) {
  const keys = pressed.split("+");
  const base = binding.split("+").at(-1)!;
  return base === keys.at(-1) && binding.split("+").every(key => keys.includes(key));
}
export function bindingError(target: Action | "ptt", next: string, keys: Bindings, ptt: string) {
  if (!next || /(^|\+)(Unidentified|Process|Escape|Tab)$/.test(next)) return "Choose another key.";
  if (["Ctrl+KeyF", "Meta+KeyF", "Alt+F4", "Ctrl+Alt+Shift+KeyQ", "Alt+Shift+Meta+KeyQ"].includes(next))
    return "This shortcut is reserved.";
  if (target !== "ptt" && modifier(next)) return "Choose a key with the modifier.";
  if (target !== "ptt" && matchesPtt(ptt, next)) return "This also activates Push to talk.";
  const conflict = actionIds.find(id => id !== target && keys[id] && (target === "ptt" ? matchesPtt(next, keys[id]) : keys[id] === next));
  return conflict ? "Already used by " + actions[conflict] + "." : "";
}

import { useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { actionIds, actions, bindingError, chord, defaults, describe, modifier, mouseCode, type Action } from "../lib/keybinds";
import { isDesktop, tauri } from "../lib/session";
import { getSettings, updateSettings, useSettings } from "../lib/settings";
import { voice } from "../lib/voice";
import { Button, Switch } from "./ui";

type Target = Action | "ptt";

export function KeybindSettings({ pttOnly = false }: { pttOnly?: boolean }) {
  const s = useSettings();
  const [target, setTarget] = useState<Target | null>(null);
  const [error, setError] = useState("");
  const [capNote, setCapNote] = useState<string | null>(null);

  useEffect(() => {
    const bridge = tauri();
    if (!bridge) return;
    void bridge.core
      .invoke<{ note?: string | null }>("hotkey_capabilities")
      .then((cap) => setCapNote(cap?.note ?? null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const bridge = tauri();
    if (!bridge) return;
    void bridge.core
      .invoke<string[]>("global_hotkeys_sync", { bindings: s.hotkeys })
      .then((failed) => {
        if (failed && failed.length > 0) {
          setError(`Could not register global shortcut(s): ${failed.join(", ")}`);
        }
      })
      .catch(() => {});
  }, [s.hotkeys]);

  useEffect(() => {
    if (!target) return;
    const action = target;
    let pending: { code: string; value: string } | null = null;
    let cancelled = false;
    let saving = false;
    voice.setRecordingBinding(true);
    function cancel() {
      cancelled = true;
      setTarget(null);
    }
    async function save(value: string) {
      saving = true;
      const { hotkeys, pttKey } = getSettings();
      let problem = bindingError(action, value, hotkeys, pttKey);
      const bridge = tauri();
      if (!problem && action === "ptt" && bridge) {
        try {
          if (!await bridge.core.invoke<boolean>("ptt_supported", {code: value}))
            problem = "This device does not support that key. Choose another.";
        } catch { problem = "Could not check the push-to-talk key."; }
      }
      if (cancelled) return;
      if (problem) setError(problem);
      else if (action === "ptt") updateSettings({pttKey: value});
      else updateSettings({hotkeys: {...hotkeys, [action]: value}});
      setTarget(null);
    }
    function capture(e: KeyboardEvent | MouseEvent) {
      const code = "code" in e ? e.code : mouseCode(e.button);
      if (!code) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (code === "Escape") return cancel();
      if (saving || ("repeat" in e && e.repeat)) return;
      if (e.type.endsWith("down")) {
        if (!pending || modifier(pending.code)) pending = { code, value: chord(e, code) };
      } else if (pending?.code === code) {
        void save(pending.value);
      }
    }
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keyup", capture, true);
    window.addEventListener("blur", cancel);
    if (action === "ptt") {
      window.addEventListener("mousedown", capture, true);
      window.addEventListener("mouseup", capture, true);
    }
    return () => {
      cancelled = true;
      voice.setRecordingBinding(false);
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keyup", capture, true);
      window.removeEventListener("mousedown", capture, true);
      window.removeEventListener("mouseup", capture, true);
      window.removeEventListener("blur", cancel);
    };
  }, [target]);

  function row(id: Target) {
    const ptt = id === "ptt";
    const name = ptt ? "Push to talk" : actions[id];
    const value = ptt ? s.pttKey : s.hotkeys[id];
    const active = target === id;
    return <div key={id} className="keybind-row">
      <span>{ptt ? "Hold to talk" : name}</span>
      <Button size="sm" variant={active ? "primary" : "secondary"}
        aria-label={active ? "Cancel recording" : "Set " + name + " shortcut: " + (describe(value) || "Not set")}
        onClick={() => {setError(""); setTarget(active ? null : id);}}>
        {active ? "Press keys..." : describe(value) || "Not set"}
      </Button>
      {!ptt && <Button size="sm" variant="ghost" icon={<X size={14}/>} disabled={!value || !!target}
        title="Clear shortcut" aria-label={"Clear " + name} onClick={() => {
          setError("");
          updateSettings({hotkeys: {...s.hotkeys, [id]: ""}});
        }} />}
    </div>;
  }

  return <div className="set-section">
    <div className="set-toggle">
      <div>
        <div className="set-title">Push to talk</div>
        <div className="set-hint">{isDesktop ? "Hold the shortcut in a call or voice channel, even while gaming." : "Hold the shortcut while Tiscord is focused."}</div>
      </div>
      <Switch aria-label="Push to talk" checked={s.pttEnabled} disabled={!!target}
        onCheckedChange={pttEnabled => updateSettings({pttEnabled})} />
    </div>
    <div>
      <div className="keybind-list">{row("ptt")}</div>
      <p className="set-hint">Click the binding and press a key or combination. Middle and side mouse buttons work on Windows and the web.</p>
      {modifier(s.pttKey) && <p className="set-hint">Holding this modifier also transmits while using other shortcuts.</p>}
    </div>
    {!pttOnly && <div className="set-row">
      <div className="set-title">In-app voice shortcuts</div>
      <div className="set-hint">Available during calls and voice sessions when Tiscord has focus.</div>
      <div className="keybind-list">{actionIds.map(row)}</div>
    </div>}
    {capNote && <div role="status" className="info-banner">{capNote}</div>}
    {target && <div role="status" className="set-hint">Release to save. Press Escape to cancel.</div>}
    {error && <div role="alert" className="err-msg">{error}</div>}
    <div><Button size="sm" variant="ghost" icon={<RotateCcw size={14}/>} disabled={!!target} onClick={() => {
      setError("");
      if (pttOnly) {
        const conflict = bindingError("ptt", "KeyV", s.hotkeys, s.pttKey);
        if (conflict) return setError(conflict);
        updateSettings({pttKey: "KeyV"});
      } else updateSettings({pttKey: "KeyV", hotkeys: defaults});
    }}>{pttOnly ? "Reset push-to-talk key" : "Reset all shortcuts"}</Button></div>
  </div>;
}

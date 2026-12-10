import { Button, Input, Modal, Progress, SegmentedControl, Select, Slider, Switch } from "glisse";
import { useEffect, useRef, useState } from "react";

import { api, type User } from "../lib/api";
import { getServer, isDesktop } from "../lib/session";
import { type NoiseMode, type ThemeMode, updateSettings, useSettings } from "../lib/settings";
import { toast } from "../lib/toast";
import { keyLabel } from "../lib/util";
import { Avatar } from "./Avatar";

function useDevices(open: boolean) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    if (!open) return;
    const load = () => navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => {});
    load();
    navigator.mediaDevices?.addEventListener("devicechange", load);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", load);
  }, [open]);
  const items = (kind: MediaDeviceKind, fallback: string) => {
    const list = devices.filter((d) => d.kind === kind && d.deviceId !== "default" && d.deviceId !== "communications");
    return [{ value: "default", label: "System default" }, ...list.map((d, i) => ({ value: d.deviceId, label: d.label || `${fallback} ${i + 1}` }))];
  };
  return { inputs: items("audioinput", "Microphone"), outputs: items("audiooutput", "Speakers") };
}

/** Live input level, like Discord's "Let's check" mic test. Runs only when explicitly toggled on. */
function MicMeter({ deviceId }: { deviceId: string }) {
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [err, setErr] = useState("");
  const raf = useRef(0);
  useEffect(() => {
    if (!testing) { setLevel(0); setErr(""); return; }
    let stream: MediaStream | undefined; let ctx: AudioContext | undefined; let dead = false;
    navigator.mediaDevices?.getUserMedia({ audio: { deviceId: deviceId === "default" ? undefined : { exact: deviceId } } }).then((s) => {
      if (dead) return s.getTracks().forEach((t) => t.stop());
      stream = s; ctx = new AudioContext();
      const an = ctx.createAnalyser(); an.fftSize = 512;
      ctx.createMediaStreamSource(s).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let peak = 0; for (const b of buf) peak = Math.max(peak, Math.abs(b - 128));
        setLevel((l) => Math.max(peak / 128, l * 0.85));
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    }).catch(() => { if (!dead) { setErr("Microphone unavailable"); setTesting(false); } });
    return () => { dead = true; cancelAnimationFrame(raf.current); stream?.getTracks().forEach((t) => t.stop()); void ctx?.close(); };
  }, [deviceId, testing]);
  return (
    <div className="mic-test">
      <Button size="sm" variant={testing ? "filled" : "glass"} onClick={() => setTesting((t) => !t)}>{testing ? "Stop test" : "Test mic"}</Button>
      <Progress aria-label="Microphone level" value={Math.min(100, Math.round(level * 140))} max={100} />
      {err && <small className="error">{err}</small>}
    </div>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-text"><b>{title}</b>{hint && <small>{hint}</small>}</div>
      <div className="set-ctl">{children}</div>
    </div>
  );
}

export function SettingsModal({ open, onClose, user, onLogout, onChangeServer }: { open: boolean; onClose: () => void; user: User; onLogout: () => void; onChangeServer: () => void }) {
  const s = useSettings();
  const [tab, setTab] = useState("voice");
  const [binding, setBinding] = useState(false);
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [savingPw, setSavingPw] = useState(false);
  const { inputs, outputs } = useDevices(open && tab === "voice");

  async function changePassword() {
    setSavingPw(true);
    try {
      await api("/me/password", "POST", { current_password: curPw, new_password: newPw });
      setCurPw("");
      setNewPw("");
      toast("Password updated");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSavingPw(false);
    }
  }

  useEffect(() => {
    if (!binding) return;
    const h = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== "Escape") updateSettings({ pttKey: e.code });
      setBinding(false);
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [binding]);

  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Settings" size="lg">
      <div className="settings">
        <SegmentedControl aria-label="Settings section" items={[{ value: "account", label: "My account" }, { value: "voice", label: "Voice & audio" }, { value: "remote", label: "Remote desktop" }]} value={tab} onValueChange={setTab} />

        {tab === "account" && (
          <div className="set-body">
            <div className="profile"><Avatar name={user.username} size={72} /><div><h3>{user.username}</h3><small>Your account is stored on {getServer().replace(/^https?:\/\//, "")}</small></div></div>
            <Row title="Appearance" hint="Switch between dark and light Liquid Glass themes.">
              <SegmentedControl
                aria-label="Theme"
                items={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }]}
                value={s.theme}
                onValueChange={(v) => updateSettings({ theme: v as ThemeMode })}
              />
            </Row>
            <Row title="Change password" hint="Passwords must be at least 8 characters.">
              <form className="pw-form" onSubmit={(e) => { e.preventDefault(); void changePassword(); }}>
                <Input type="password" aria-label="Current password" placeholder="Current password" value={curPw} onValueChange={setCurPw} autoComplete="current-password" />
                <Input type="password" aria-label="New password" placeholder="New password (8+ chars)" value={newPw} onValueChange={setNewPw} autoComplete="new-password" />
                <Button type="submit" variant="filled" loading={savingPw} disabled={!curPw || newPw.length < 8}>Update password</Button>
              </form>
            </Row>
            {isDesktop && <Row title="Server" hint={getServer()}><Button onClick={onChangeServer}>Change server</Button></Row>}
            <Button destructive variant="filled" onClick={onLogout}>Log out</Button>
          </div>
        )}

        {tab === "voice" && (
          <div className="set-body">
            <Row title="Input device"><Select aria-label="Input device" items={inputs} value={s.inputDeviceId} onValueChange={(v) => updateSettings({ inputDeviceId: v })} /></Row>
            <Row title="Output device"><Select aria-label="Output device" items={outputs} value={s.outputDeviceId} onValueChange={(v) => updateSettings({ outputDeviceId: v })} /></Row>
            <Row title="Input volume" hint={`${s.inputVolume}%`}><Slider aria-label="Input volume" min={0} max={200} value={s.inputVolume} onValueChange={(v) => updateSettings({ inputVolume: v })} /></Row>
            <Row title="Output volume" hint={`${s.outputVolume}%`}><Slider aria-label="Output volume" min={0} max={100} value={s.outputVolume} onValueChange={(v) => updateSettings({ outputVolume: v })} /></Row>
            <Row title="Mic test"><MicMeter deviceId={s.inputDeviceId} /></Row>
            <Row title="Noise suppression" hint="Strong uses RNNoise, a neural denoiser that runs on your device. It removes keyboards, fans and background voices.">
              <SegmentedControl aria-label="Noise suppression" items={[{ value: "off", label: "Off" }, { value: "standard", label: "Standard" }, { value: "strong", label: "Strong" }]} value={s.noiseSuppression} onValueChange={(v) => updateSettings({ noiseSuppression: v as NoiseMode })} />
            </Row>
            <Row title="Echo cancellation" hint="Stops your speakers from feeding back into your mic."><Switch aria-label="Echo cancellation" checked={s.echoCancellation} onCheckedChange={(v) => updateSettings({ echoCancellation: v })} /></Row>
            <Row title="Automatic gain control" hint="Evens out your volume as you move closer or further from the mic."><Switch aria-label="Automatic gain control" checked={s.autoGainControl} onCheckedChange={(v) => updateSettings({ autoGainControl: v })} /></Row>
            <Row title="Input sensitivity" hint={s.sensitivity === 0 ? "Off — your mic is always open" : "Your mic only opens when you speak louder than this"}>
              <Slider aria-label="Input sensitivity" min={0} max={100} value={s.sensitivity} onValueChange={(v) => updateSettings({ sensitivity: v })} />
            </Row>
            <Row title="Push to talk" hint={isDesktop ? "Works everywhere on your computer, even while you're in a game." : "In the browser this works while Tiscord is focused. Use the desktop app for a global key."}>
              <Switch aria-label="Push to talk" checked={s.pttEnabled} onCheckedChange={(v) => updateSettings({ pttEnabled: v })} />
            </Row>
            {s.pttEnabled && (
              <Row title="Push-to-talk key">
                <Button onClick={() => setBinding(true)}>{binding ? "Press a key…" : keyLabel(s.pttKey)}</Button>
              </Row>
            )}
          </div>
        )}

        {tab === "remote" && (
          <div className="set-body">
            <p className="hint">Ask to Remote Desktop lets a Close Friend see — and, if you allow it, control — your screen. It's built to be safe by default:</p>
            <ul className="rules">
              <li>Both of you must mark each other as <b>Close Friend</b> (★). One-sided isn't enough.</li>
              <li>Every session needs your <b>explicit approval</b>. You choose view-only or control each time.</li>
              <li>{isDesktop ? "Control needs a second confirmation in a system dialog, and you can stop it instantly with Ctrl/Cmd + Alt + Shift + Q." : "Controlling someone's computer needs the desktop app on their side. In the browser you can view, or control a friend who runs the desktop app."}</li>
              <li>Un-starring a friend ends any open session right away.</li>
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

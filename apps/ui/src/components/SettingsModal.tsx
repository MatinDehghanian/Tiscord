import { LogOut, Mic, Monitor, Palette, ShieldCheck, User as UserIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { api, type User } from "../lib/api";
import { getServer, isDesktop } from "../lib/session";
import { type NoiseMode, type ThemeMode, updateSettings, useSettings } from "../lib/settings";
import { toast } from "../lib/toast";
import { keyLabel } from "../lib/util";
import { Avatar } from "./Avatar";
import { Button, Input, Modal, Progress, Segmented, Select, Slider, Switch } from "./ui";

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

function MicMeter({ deviceId }: { deviceId: string }) {
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [err, setErr] = useState("");
  const raf = useRef(0);

  useEffect(() => {
    if (!testing) {
      setLevel(0);
      setErr("");
      return;
    }
    let stream: MediaStream | undefined;
    let ctx: AudioContext | undefined;
    let dead = false;
    navigator.mediaDevices
      ?.getUserMedia({ audio: { deviceId: deviceId === "default" ? undefined : { exact: deviceId } } })
      .then((s) => {
        if (dead) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        ctx = new AudioContext();
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        ctx.createMediaStreamSource(s).connect(an);
        const buf = new Uint8Array(an.fftSize);
        const tick = () => {
          an.getByteTimeDomainData(buf);
          let peak = 0;
          for (const b of buf) peak = Math.max(peak, Math.abs(b - 128));
          setLevel((l) => Math.max(peak / 128, l * 0.85));
          raf.current = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(() => {
        if (!dead) {
          setErr("Microphone unavailable");
          setTesting(false);
        }
      });
    return () => {
      dead = true;
      cancelAnimationFrame(raf.current);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    };
  }, [deviceId, testing]);

  return (
    <div className="mic-test">
      <Button size="sm" variant={testing ? "primary" : "secondary"} onClick={() => setTesting((t) => !t)}>
        {testing ? "Stop test" : "Test mic"}
      </Button>
      <Progress aria-label="Microphone level" value={Math.min(100, Math.round(level * 140))} max={100} />
      {err && <small className="err-msg">{err}</small>}
    </div>
  );
}

function SettingRow({ title, hint, value, children }: { title: string; hint?: string; value?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-head">
        <div>
          <div className="set-title">{title}</div>
          {hint && <div className="set-hint">{hint}</div>}
        </div>
        {value && <span className="set-val">{value}</span>}
      </div>
      <div className="set-ctl">{children}</div>
    </div>
  );
}

function ToggleRow({ title, hint, checked, onChange }: { title: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="set-toggle">
      <div>
        <div className="set-title">{title}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <Switch aria-label={title} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export function SettingsModal({
  open,
  onClose,
  user,
  onLogout,
  onChangeServer,
}: {
  open: boolean;
  onClose: () => void;
  user: User;
  onLogout: () => void;
  onChangeServer: () => void;
}) {
  const s = useSettings();
  const [tab, setTab] = useState<"account" | "appearance" | "voice" | "remote">("voice");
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
    <Modal open={open} onClose={onClose} title="Settings" size="lg">
      <div className="set-layout">
        <nav className="set-nav" aria-label="Settings categories">
          <button type="button" className={"set-nav-item" + (tab === "account" ? " active" : "")} onClick={() => setTab("account")}>
            <UserIcon size={16} strokeWidth={1.8} /> My Account
          </button>
          <button type="button" className={"set-nav-item" + (tab === "appearance" ? " active" : "")} onClick={() => setTab("appearance")}>
            <Palette size={16} strokeWidth={1.8} /> Appearance
          </button>
          <button type="button" className={"set-nav-item" + (tab === "voice" ? " active" : "")} onClick={() => setTab("voice")}>
            <Mic size={16} strokeWidth={1.8} /> Voice &amp; Audio
          </button>
          <button type="button" className={"set-nav-item" + (tab === "remote" ? " active" : "")} onClick={() => setTab("remote")}>
            <Monitor size={16} strokeWidth={1.8} /> Remote Desktop
          </button>
          <div className="set-nav-sep" />
          <button type="button" className="set-nav-item danger" onClick={onLogout}>
            <LogOut size={16} strokeWidth={1.8} /> Log out
          </button>
        </nav>

        <div className="set-pane">
          {tab === "account" && (
            <div className="set-section">
              <div className="profile-card">
                <Avatar name={user.username} size={56} />
                <div>
                  <h4>{user.username}</h4>
                  <small>Connected to {getServer().replace(/^https?:\/\//, "")}</small>
                </div>
                {isDesktop && (
                  <Button size="sm" onClick={onChangeServer}>Change server</Button>
                )}
              </div>

              <SettingRow title="Change password" hint="Passwords must be at least 8 characters.">
                <form className="pw-form" onSubmit={(e) => { e.preventDefault(); void changePassword(); }}>
                  <Input type="password" aria-label="Current password" placeholder="Current password" value={curPw} onValueChange={setCurPw} autoComplete="current-password" />
                  <Input type="password" aria-label="New password" placeholder="New password (8+ chars)" value={newPw} onValueChange={setNewPw} autoComplete="new-password" />
                  <div>
                    <Button type="submit" variant="primary" loading={savingPw} disabled={!curPw || newPw.length < 8}>
                      Update password
                    </Button>
                  </div>
                </form>
              </SettingRow>
            </div>
          )}

          {tab === "appearance" && (
            <div className="set-section">
              <SettingRow title="Theme" hint="Choose a crisp dark or light interface.">
                <Segmented
                  aria-label="Theme"
                  items={[
                    { value: "dark", label: "Dark" },
                    { value: "light", label: "Light" },
                  ]}
                  value={s.theme}
                  onValueChange={(v) => updateSettings({ theme: v as ThemeMode })}
                />
              </SettingRow>
            </div>
          )}

          {tab === "voice" && (
            <div className="set-section">
              <div className="set-grid-2">
                <SettingRow title="Input device">
                  <Select aria-label="Input device" items={inputs} value={s.inputDeviceId} onValueChange={(v) => updateSettings({ inputDeviceId: v })} />
                </SettingRow>
                <SettingRow title="Output device">
                  <Select aria-label="Output device" items={outputs} value={s.outputDeviceId} onValueChange={(v) => updateSettings({ outputDeviceId: v })} />
                </SettingRow>
              </div>
              <SettingRow title="Input volume" value={`${s.inputVolume}%`}>
                <Slider aria-label="Input volume" min={0} max={200} value={s.inputVolume} onValueChange={(v) => updateSettings({ inputVolume: v })} />
              </SettingRow>
              <SettingRow title="Output volume" value={`${s.outputVolume}%`}>
                <Slider aria-label="Output volume" min={0} max={100} value={s.outputVolume} onValueChange={(v) => updateSettings({ outputVolume: v })} />
              </SettingRow>
              <SettingRow title="Microphone test">
                <MicMeter deviceId={s.inputDeviceId} />
              </SettingRow>
              <SettingRow title="Noise suppression" hint="Strong runs RNNoise on your device to block keyboards, fans, and background noise.">
                <Segmented
                  aria-label="Noise suppression"
                  items={[
                    { value: "off", label: "Off" },
                    { value: "standard", label: "Standard" },
                    { value: "strong", label: "Strong (RNNoise)" },
                  ]}
                  value={s.noiseSuppression}
                  onValueChange={(v) => updateSettings({ noiseSuppression: v as NoiseMode })}
                />
              </SettingRow>
              <ToggleRow title="Echo cancellation" hint="Prevents speaker audio from looping back into your mic." checked={s.echoCancellation} onChange={(v) => updateSettings({ echoCancellation: v })} />
              <ToggleRow title="Automatic gain control" hint="Balances your speaking volume automatically." checked={s.autoGainControl} onChange={(v) => updateSettings({ autoGainControl: v })} />
              <SettingRow title="Voice gate sensitivity" hint={s.sensitivity === 0 ? "Off — mic stays open" : "Mic opens only above this threshold"} value={s.sensitivity === 0 ? "Off" : `${s.sensitivity}%`}>
                <Slider aria-label="Input sensitivity" min={0} max={100} value={s.sensitivity} onValueChange={(v) => updateSettings({ sensitivity: v })} />
              </SettingRow>
              <ToggleRow
                title="Push to talk"
                hint={isDesktop ? "Works globally while in a voice channel without blocking your keys in games or chat." : "Works while Tiscord is focused in the browser."}
                checked={s.pttEnabled}
                onChange={(v) => updateSettings({ pttEnabled: v })}
              />
              {s.pttEnabled && (
                <SettingRow title="Push-to-talk key">
                  <Button variant={binding ? "primary" : "secondary"} onClick={() => setBinding(true)}>
                    {binding ? "Press any key… (Esc cancels)" : keyLabel(s.pttKey)}
                  </Button>
                </SettingRow>
              )}
            </div>
          )}

          {tab === "remote" && (
            <div className="set-section">
              <div className="info-banner">
                <ShieldCheck size={20} strokeWidth={1.8} />
                <div>
                  <b>Safe by default</b>
                  <p>Ask to Remote Desktop only works between mutual Close Friends with explicit per-session approval.</p>
                </div>
              </div>
              <ul className="rules-list">
                <li>Both friends must enable <b>Close Friend (★)</b>. One-sided is not enough.</li>
                <li>Every session requires explicit approval: choose <b>View only</b> or <b>Allow control</b> each time.</li>
                <li>{isDesktop ? "Control requires a second native OS dialog and can be revoked instantly with Ctrl/Cmd + Alt + Shift + Q." : "Hosting remote control requires the Tiscord desktop app."}</li>
                <li>Removing Close Friend or disconnecting ends the session and evicts the LiveKit room immediately.</li>
              </ul>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

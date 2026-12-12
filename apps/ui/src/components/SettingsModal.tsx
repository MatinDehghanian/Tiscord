import { Bell, Bot, Camera, Copy, Download, Gamepad2, Image as ImageIcon, KeyRound, LogOut, Mic, Power, Monitor, Palette, Plus, RefreshCw, ShieldCheck, Trash2, User as UserIcon, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatElapsed, useActivity } from "../lib/activity";
import { api, type BotAccount, gameIconUrl, type Guild, uploadAvatar, uploadUserBanner, type User, userBannerUrl } from "../lib/api";
import { getServer, isDesktop, tauri } from "../lib/session";
import { type NoiseMode, type ThemeMode, updateSettings, useSettings } from "../lib/settings";
import { playMessageSound, requestNotificationPermission, showNotification } from "../lib/sound";
import { toast } from "../lib/toast";
import { desktopUpdater, useUpdater } from "../lib/updater";
import { keyLabel } from "../lib/util";
import { Avatar } from "./Avatar";
import { AvatarCropModal } from "./AvatarCropModal";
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
  editProfile,
  open,
  onClose,
  user,
  onUserUpdate,
  onLogout,
  onChangeServer,
}: {
  editProfile: boolean;
  open: boolean;
  onClose: () => void;
  user: User;
  onUserUpdate: (patch: Partial<User>) => void;
  onLogout: () => void;
  onChangeServer: () => void;
}) {
  const s = useSettings();
  const act = useActivity();
  const upd = useUpdater();
  const [settingsTab, setTab] = useState<"account" | "password" | "startup" | "appearance" | "notifications" | "activity" | "voice" | "remote" | "bots" | "updates">("account");

  const tab = editProfile ? "account" : settingsTab;
  const [binding, setBinding] = useState(false);

  // Developer Bots state
  const [bots, setBots] = useState<BotAccount[]>([]);
  const [myGuilds, setMyGuilds] = useState<Guild[]>([]);
  const [newBotName, setNewBotName] = useState("");
  const [newBotBio, setNewBotBio] = useState("");
  const [latestBotToken, setLatestBotToken] = useState<{ botName: string; token: string } | null>(null);
  const [inviteGuildByBot, setInviteGuildByBot] = useState<Record<string, string>>({});
  const [botBusy, setBotBusy] = useState(false);
  const [statusDraft, setStatusDraft] = useState(user.status_text ?? "");
  const [savingStatus, setSavingStatus] = useState(false);
  const [bioDraft, setBioDraft] = useState(user.bio ?? "");
  const [savingBio, setSavingBio] = useState(false);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropTarget, setCropTarget] = useState<"avatar" | "banner">("avatar");
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const avatarFileRef = useRef<HTMLInputElement>(null);
  const bannerFileRef = useRef<HTMLInputElement>(null);
  const { inputs, outputs } = useDevices(open && tab === "voice");

  useEffect(() => {
    if (open) setStatusDraft(user.status_text ?? "");
  }, [open, user.status_text]);
  useEffect(() => {
    if (open) setBioDraft(user.bio ?? "");
  }, [open, user.bio]);

  useEffect(() => {
    if (!open || tab !== "bots") return;
    api<BotAccount[]>("/bots").then(setBots).catch(() => setBots([]));
    api<Guild[]>("/guilds")
      .then((gs) => setMyGuilds(gs.filter((g) => !g.is_encrypted)))
      .catch(() => setMyGuilds([]));
  }, [open, tab]);

  async function createBotAccount() {
    if (!newBotName.trim() || botBusy) return;
    setBotBusy(true);
    try {
      const res = await api<{ bot: BotAccount; token: string }>("/bots", "POST", {
        username: newBotName.trim(),
        bio: newBotBio.trim() || undefined,
      });
      setBots((prev) => [res.bot, ...prev]);
      setLatestBotToken({ botName: res.bot.username, token: res.token });
      setNewBotName("");
      setNewBotBio("");
      toast(`Created bot @${res.bot.username}`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBotBusy(false);
    }
  }

  async function rotateBotToken(bot: BotAccount) {
    if (botBusy) return;
    setBotBusy(true);
    try {
      const res = await api<{ token: string }>(`/bots/${bot.id}/regenerate-token`, "POST", {});
      setLatestBotToken({ botName: bot.username, token: res.token });
      toast(`Regenerated token for @${bot.username}`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBotBusy(false);
    }
  }

  async function removeBot(bot: BotAccount) {
    if (botBusy) return;
    setBotBusy(true);
    try {
      await api(`/bots/${bot.id}`, "DELETE");
      setBots((prev) => prev.filter((b) => b.id !== bot.id));
      toast(`Deleted bot @${bot.username}`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBotBusy(false);
    }
  }

  async function addBotToGuild(bot: BotAccount) {
    const gid = inviteGuildByBot[bot.id] ?? myGuilds[0]?.id;
    if (!gid || botBusy) return;
    setBotBusy(true);
    try {
      await api(`/bots/${bot.id}/invite`, "POST", { guild_id: gid });
      toast(`Added @${bot.username} to server`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBotBusy(false);
    }
  }

  async function saveStatus(nextText: string) {
    setSavingStatus(true);
    try {
      const res = await api<User>("/me", "PATCH", { status_text: nextText.trim() });
      setStatusDraft(res.status_text ?? "");
      onUserUpdate({ status_text: res.status_text ?? null });
      toast(res.status_text ? "Status updated" : "Status cleared");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSavingStatus(false);
    }
  }

  async function saveBio(nextBio: string) {
    setSavingBio(true);
    try {
      const res = await api<User>("/me", "PATCH", { bio: nextBio.trim() });
      setBioDraft(res.bio ?? "");
      onUserUpdate({ bio: res.bio ?? null });
      toast(res.bio ? "About Me updated" : "About Me cleared");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSavingBio(false);
    }
  }

  function handleMediaPick(target: "avatar" | "banner", file: File | undefined | null) {
    if (!file) return;
    if (avatarFileRef.current) avatarFileRef.current.value = "";
    if (bannerFileRef.current) bannerFileRef.current.value = "";
    if (!file.type.startsWith("image/")) {
      toast("Please select an image file", "error");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast("Source image exceeds the 10 MB limit", "error");
      return;
    }
    setCropTarget(target);
    setCropFile(file);
  }

  async function uploadCroppedMedia(cropped: File) {
    setUploadingMedia(true);
    try {
      if (cropTarget === "banner") {
        const res = await uploadUserBanner(cropped);
        onUserUpdate({ banner_updated_at: res.banner_updated_at });
        setCropFile(null);
        toast("Profile banner updated");
      } else {
        const res = await uploadAvatar(cropped);
        onUserUpdate({ avatar_updated_at: res.avatar_updated_at });
        setCropFile(null);
        toast("Avatar updated");
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setUploadingMedia(false);
    }
  }

  async function removeAvatar() {
    setUploadingMedia(true);
    try {
      await api("/me/avatar", "DELETE");
      onUserUpdate({ avatar_updated_at: null });
      toast("Avatar removed");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setUploadingMedia(false);
    }
  }

  async function removeBanner() {
    setUploadingMedia(true);
    try {
      await api("/me/banner", "DELETE");
      onUserUpdate({ banner_updated_at: null });
      toast("Profile banner removed");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setUploadingMedia(false);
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
    <Modal open={open} onClose={onClose} title={editProfile ? "Edit Profile & Activity" : "Settings"} size={editProfile ? "md" : "lg"}>
      <div className={editProfile ? "profile-layout" : "set-layout"}>
        {!editProfile && <nav className="set-nav" aria-label="Settings categories">
          <button type="button" className={"set-nav-item" + (tab === "account" ? " active" : "")} onClick={() => setTab("account")}>
            <UserIcon size={16} strokeWidth={1.8} /> Edit Profile
          </button>
          <button type="button" className={"set-nav-item" + (tab === "password" ? " active" : "")} onClick={() => setTab("password")}>
            <KeyRound size={16} strokeWidth={1.8} /> Password
          </button>
          {isDesktop && <button type="button" className={"set-nav-item" + (tab === "startup" ? " active" : "")} onClick={() => setTab("startup")}>
            <Power size={16} strokeWidth={1.8} /> Startup
          </button>}
          <button type="button" className={"set-nav-item" + (tab === "appearance" ? " active" : "")} onClick={() => setTab("appearance")}>
            <Palette size={16} strokeWidth={1.8} /> Appearance
          </button>
          <button type="button" className={"set-nav-item" + (tab === "notifications" ? " active" : "")} onClick={() => setTab("notifications")}>
            <Bell size={16} strokeWidth={1.8} /> Notifications
          </button>
          <button type="button" className={"set-nav-item" + (tab === "activity" ? " active" : "")} onClick={() => setTab("activity")}>
            <Gamepad2 size={16} strokeWidth={1.8} /> Game Activity
          </button>
          <button type="button" className={"set-nav-item" + (tab === "voice" ? " active" : "")} onClick={() => setTab("voice")}>
            <Mic size={16} strokeWidth={1.8} /> Voice &amp; Audio
          </button>
          <button type="button" className={"set-nav-item" + (tab === "remote" ? " active" : "")} onClick={() => setTab("remote")}>
            <Monitor size={16} strokeWidth={1.8} /> Remote Desktop
          </button>
          <button type="button" className={"set-nav-item" + (tab === "bots" ? " active" : "")} onClick={() => setTab("bots")}>
            <Bot size={16} strokeWidth={1.8} /> Developer Bots
          </button>
          {isDesktop && (
            <button type="button" className={"set-nav-item" + (tab === "updates" ? " active" : "")} onClick={() => setTab("updates")}>
              <Download size={16} strokeWidth={1.8} /> Updates
            </button>
          )}
          <div className="set-nav-sep" />
          <button type="button" className="set-nav-item danger" onClick={onLogout}>
            <LogOut size={16} strokeWidth={1.8} /> Log out
          </button>
        </nav>}

        <div className="set-pane" key={editProfile ? "profile" : tab}>
          {tab === "account" && (
            <div className="set-section">
              <div className="profile-banner-card">
                <div
                  className={"profile-banner-preview" + (user.banner_updated_at ? " has-img" : "")}
                  style={
                    user.banner_updated_at
                      ? { backgroundImage: `url(${userBannerUrl(user.id, user.banner_updated_at)})` }
                      : undefined
                  }
                >
                  <input
                    ref={bannerFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    hidden
                    onChange={(e) => handleMediaPick("banner", e.target.files?.[0])}
                  />
                  <div className="profile-banner-btns">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={uploadingMedia}
                      icon={<ImageIcon size={13} strokeWidth={1.8} />}
                      onClick={() => bannerFileRef.current?.click()}
                    >
                      {user.banner_updated_at ? "Change Banner" : "Upload Banner"}
                    </Button>
                    {user.banner_updated_at && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={uploadingMedia}
                        icon={<Trash2 size={13} strokeWidth={1.8} />}
                        aria-label="Remove profile banner"
                        title="Remove profile banner"
                        onClick={() => void removeBanner()}
                      />
                    )}
                  </div>
                </div>
                <div className="profile-card">
                  <Avatar name={user.username} userId={user.id} avatarUpdatedAt={user.avatar_updated_at} size={56} />
                  <div>
                    <h4>{user.username}</h4>
                    <small>{user.status_text || `Connected to ${getServer().replace(/^https?:\/\//, "")}`}</small>
                  </div>
                  <div className="profile-avatar-actions">
                    <input
                      ref={avatarFileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      hidden
                      onChange={(e) => handleMediaPick("avatar", e.target.files?.[0])}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={uploadingMedia}
                      icon={<Camera size={14} strokeWidth={1.8} />}
                      onClick={() => avatarFileRef.current?.click()}
                    >
                      Avatar
                    </Button>
                    {user.avatar_updated_at && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={uploadingMedia}
                        icon={<Trash2 size={14} strokeWidth={1.8} />}
                        aria-label="Remove avatar"
                        title="Remove avatar"
                        onClick={() => void removeAvatar()}
                      />
                    )}
                    {!editProfile && isDesktop && (
                      <Button size="sm" onClick={onChangeServer}>Change server</Button>
                    )}
                  </div>
                </div>
              </div>

              <SettingRow title="Custom status" hint="Shown to your friends and server members (up to 100 characters).">
                <form className="status-form" onSubmit={(e) => { e.preventDefault(); void saveStatus(statusDraft); }}>
                  <Input
                    aria-label="Custom status"
                    placeholder="What are you up to?"
                    maxLength={100}
                    disabled={savingStatus}
                    value={statusDraft}
                    onValueChange={setStatusDraft}
                  />
                  <Button type="submit" size="md" variant="primary" loading={savingStatus}>
                    Save
                  </Button>
                  {user.status_text && (
                    <Button type="button" size="md" variant="ghost" disabled={savingStatus} onClick={() => { void saveStatus(""); }}>
                      Clear
                    </Button>
                  )}
                </form>
              </SettingRow>

              <SettingRow title="About Me (Bio)" hint="Displayed on your Mini Profile card (up to 300 characters).">
                <form className="bio-form" onSubmit={(e) => { e.preventDefault(); void saveBio(bioDraft); }}>
                  <textarea
                    className="ui-textarea"
                    aria-label="About Me"
                    placeholder="Tell people about yourself, favorite games, links…"
                    maxLength={300}
                    rows={3}
                    disabled={savingBio}
                    value={bioDraft}
                    onChange={(e) => setBioDraft(e.target.value)}
                  />
                  <div className="bio-form-actions">
                    <small className="set-hint">{bioDraft.length}/300</small>
                    <div>
                      {user.bio && (
                        <Button type="button" size="sm" variant="ghost" disabled={savingBio} onClick={() => { void saveBio(""); }}>
                          Clear
                        </Button>
                      )}
                      <Button type="submit" size="sm" variant="primary" loading={savingBio}>
                        Save Bio
                      </Button>
                    </div>
                  </div>
                </form>
              </SettingRow>
              {!editProfile && <Button variant="secondary" onClick={() => setTab("password")}>Password &amp; recovery</Button>}
            </div>
          )}

          {open && tab === "password" && <PasswordSettings key={user.id} />}
          {open && isDesktop && tab === "startup" && <StartupSettings />}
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

          {tab === "notifications" && (
            <div className="set-section">
              <ToggleRow
                title="UI & message sounds"
                hint="Play chimes for messages, mentions, voice connections and new screen shares."
                checked={s.soundsEnabled}
                onChange={(v) => updateSettings({ soundsEnabled: v })}
              />
              <div>
                <Button size="sm" variant="secondary" icon={<Volume2 size={14} strokeWidth={1.8} />} onClick={() => playMessageSound()}>
                  Test notification sound
                </Button>
              </div>
              <ToggleRow
                title="Desktop notifications"
                hint="Show OS notifications for DMs, group messages, @mentions, calls and friend requests when Tiscord is in the background."
                checked={s.desktopNotifications}
                onChange={async (v) => {
                  if (!v) {
                    updateSettings({ desktopNotifications: false });
                    return;
                  }
                  const ok = await requestNotificationPermission();
                  if (ok) {
                    updateSettings({ desktopNotifications: true });
                    toast("Desktop notifications enabled");
                  } else {
                    toast("Notification permission was blocked by the browser/OS", "error");
                  }
                }}
              />
              {s.desktopNotifications && <div>
                <Button size="sm" variant="secondary" onClick={() => {
                  void showNotification("Tiscord", "Desktop notifications are working.").catch(() =>
                    toast("Could not send notification. Check system permissions.", "error"));
                }}>Send test notification</Button>
              </div>}
            </div>
          )}

          {(editProfile || tab === "activity") && (
            <div className="set-section">
              {editProfile && <h3>Game Activity</h3>}
              <ToggleRow
                title="Share running game activity"
                hint={
                  isDesktop
                    ? "Automatically detects popular PC games using the server's game catalog and displays what you're playing."
                    : "Automatic process detection runs in the Tiscord desktop app; on the web you can select a game manually below."
                }
                checked={s.gameDetectionEnabled}
                onChange={(v) => updateSettings({ gameDetectionEnabled: v })}
              />

              <div className="act-preview-box">
                {act.current ? (
                  <div className="mp-act-row">
                    <img className="mp-game-ico" src={gameIconUrl(act.current.game_id)} alt="" />
                    <div className="mp-act-meta">
                      <b>Playing {act.current.name}</b>
                      <small>{act.detected ? "Detected automatically" : "Selected manually"} · {formatElapsed(act.current.started_at)} elapsed</small>
                    </div>
                  </div>
                ) : (
                  <div className="act-none">
                    <Gamepad2 size={18} strokeWidth={1.7} />
                    <span>No game currently active</span>
                  </div>
                )}
              </div>

              <SettingRow
                title="Manual game override"
                hint={s.gameDetectionEnabled ? "Used when no game is auto-detected." : "Activity sharing is off. Your selection stays private."}
              >
                <Select
                  aria-label="Manual game activity"
                  value={s.manualGameId ?? ""}
                  items={[
                    { value: "", label: "None (auto-detect only)" },
                    ...act.catalog.map((g) => ({ value: g.id, label: `${g.name} (${g.category})` })),
                  ]}
                  onValueChange={(v) => updateSettings({ manualGameId: v || null })}
                />
              </SettingRow>
            </div>
          )}

          {tab === "voice" && <p className="voice-keys">
            In-app voice shortcuts · Ctrl + Shift + <kbd>M</kbd> mute · <kbd>D</kbd> deafen · <kbd>E</kbd> camera · <kbd>H</kbd> leave
          </p>}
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

          {tab === "bots" && (
            <div className="set-section">
              <div className="info-banner">
                <Bot size={20} strokeWidth={1.8} />
                <div>
                  <b>Developer Bot Accounts</b>
                  <p>
                    Authenticate REST requests with <code>Authorization: Bot &lt;token&gt;</code> and connect to <code>/ws?format=json|msgpack</code>. Grant the <b>Masquerade</b> role permission to let bridges override display names &amp; avatars.
                  </p>
                </div>
              </div>

              {latestBotToken && (
                <div className="info-banner" style={{ borderColor: "var(--accent)" }}>
                  <ShieldCheck size={18} strokeWidth={2} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b>One-time Bot Token for @{latestBotToken.botName}</b>
                    <p style={{ wordBreak: "break-all", fontFamily: "monospace", fontSize: 12 }}>
                      {latestBotToken.token}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Copy size={13} />}
                    onClick={() => {
                      void navigator.clipboard?.writeText(latestBotToken.token);
                      toast("Bot token copied");
                    }}
                  >
                    Copy
                  </Button>
                </div>
              )}

              <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void createBotAccount(); }}>
                <div className="set-grid-2">
                  <div className="field">
                    <label htmlFor="bot-uname-in">Bot Username</label>
                    <Input id="bot-uname-in" placeholder="e.g. bridge_bot" maxLength={32} value={newBotName} onValueChange={setNewBotName} />
                  </div>
                  <div className="field">
                    <label htmlFor="bot-bio-in">Description (optional)</label>
                    <Input id="bot-bio-in" placeholder="Matrix/Telegram bridge or moderation bot" maxLength={160} value={newBotBio} onValueChange={setNewBotBio} />
                  </div>
                </div>
                <div>
                  <Button type="submit" size="sm" variant="primary" loading={botBusy} disabled={newBotName.trim().length < 2} icon={<Plus size={14} />}>
                    Create Bot Account
                  </Button>
                </div>
              </form>

              <div className="modal-stack" style={{ marginTop: 8 }}>
                {bots.length === 0 ? (
                  <p className="side-empty">You haven't created any bots yet.</p>
                ) : (
                  bots.map((b) => (
                    <div key={b.id} className="assign-role-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8, cursor: "default" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <Avatar name={b.username} userId={b.id} avatarUpdatedAt={b.avatar_updated_at} size={28} />
                          <div>
                            <div className="set-title">
                              @{b.username} <span className="bot-tag">BOT</span>
                            </div>
                            {b.bio && <div className="set-hint">{b.bio}</div>}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <Button size="sm" variant="secondary" disabled={botBusy} icon={<RefreshCw size={13} />} onClick={() => void rotateBotToken(b)}>
                            Reset Token
                          </Button>
                          <Button size="sm" variant="ghost" disabled={botBusy} icon={<Trash2 size={13} />} onClick={() => void removeBot(b)} />
                        </div>
                      </div>
                      {myGuilds.length > 0 && (
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <div style={{ flex: 1 }}>
                            <Select
                              aria-label={`Select server for ${b.username}`}
                              value={inviteGuildByBot[b.id] ?? myGuilds[0].id}
                              onValueChange={(v) => setInviteGuildByBot((prev) => ({ ...prev, [b.id]: v }))}
                              items={myGuilds.map((g) => ({ value: g.id, label: g.name }))}
                            />
                          </div>
                          <Button size="sm" variant="primary" disabled={botBusy} onClick={() => void addBotToGuild(b)}>
                            Add to Server
                          </Button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "updates" && isDesktop && (
            <div className="set-section">
              <SettingRow
                title="Tiscord Desktop"
                hint={
                  upd.status === "available" && upd.available
                    ? `Version v${upd.available.version} is ready to install.`
                    : upd.status === "up-to-date"
                      ? "You are running the latest version."
                      : upd.status === "checking"
                        ? "Checking GitHub Releases…"
                        : upd.status === "downloading"
                          ? "Downloading and verifying signature…"
                          : "Signed updates are downloaded directly from GitHub Releases."
                }
                value={upd.currentVersion ? `v${upd.currentVersion}` : undefined}
              >
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={upd.status === "checking" || upd.status === "downloading"}
                    icon={<RefreshCw size={14} />}
                    onClick={() => void desktopUpdater.check(true)}
                  >
                    {upd.status === "checking" ? "Checking…" : "Check for Updates"}
                  </Button>
                  {upd.status === "available" && upd.available && (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Download size={14} />}
                      onClick={() => void desktopUpdater.install()}
                    >
                      Install v{upd.available.version} &amp; Restart
                    </Button>
                  )}
                </div>
              </SettingRow>

              {upd.status === "downloading" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <Progress
                    aria-label="Update download progress"
                    value={upd.total && upd.total > 0 ? Math.min(100, Math.round((upd.downloaded / upd.total) * 100)) : 0}
                    max={100}
                  />
                  <small className="set-hint">
                    {upd.total && upd.total > 0
                      ? `${Math.min(100, Math.round((upd.downloaded / upd.total) * 100))}% downloaded`
                      : "Downloading…"}
                  </small>
                </div>
              )}

              {upd.error && <small className="err-msg">{upd.error}</small>}

              <ToggleRow
                title="Check for updates automatically"
                hint="Checks in the background shortly after Tiscord starts."
                checked={s.autoCheckUpdates}
                onChange={(v) => updateSettings({ autoCheckUpdates: v })}
              />
              <ToggleRow
                title="Include dev pre-releases"
                hint="Receive preview builds (e.g. v0.2.0-dev.x) in addition to stable releases."
                checked={s.updateIncludePrerelease}
                onChange={(v) => updateSettings({ updateIncludePrerelease: v })}
              />
            </div>
          )}
        </div>
      </div>
      <AvatarCropModal
        file={cropFile}
        busy={uploadingMedia}
        aspect={cropTarget === "banner" ? 16 / 9 : 1}
        shape={cropTarget === "banner" ? "rect" : "circle"}
        title={cropTarget === "banner" ? "Adjust & Crop Profile Banner" : "Adjust & Crop Avatar"}
        saveLabel={cropTarget === "banner" ? "Save Banner" : "Save Avatar"}
        onClose={() => setCropFile(null)}
        onApply={uploadCroppedMedia}
      />
    </Modal>
  );
}

function StartupSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function sync(value?: boolean) {
    const bridge = tauri();
    if (!bridge) return;
    setBusy(true);
    setError(false);
    try {
      if (value !== undefined) await bridge.core.invoke(value ? "plugin:autostart|enable" : "plugin:autostart|disable");
      setEnabled(await bridge.core.invoke<boolean>("plugin:autostart|is_enabled"));
    } catch {
      setError(true);
    } finally { setBusy(false); }
  }

  useEffect(() => { void sync(); }, []);
  return <div className="set-section">
    <div className="set-toggle">
      <div>
        <div className="set-title">Launch Tiscord at startup</div>
        <div className="set-hint">Open Tiscord when you sign in to this computer.</div>
      </div>
      <Switch aria-label="Launch Tiscord at startup" checked={enabled ?? false} disabled={busy || enabled === null}
        onCheckedChange={v => void sync(v)} />
    </div>
    {error && <p role="alert" className="err-msg">Could not access startup settings. <button className="link-btn" onClick={() => void sync()}>Retry</button></p>}
  </div>;
}

function PasswordSettings() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [verify, setVerify] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(generate: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (generate) {
        const r = await api<{ code: string }>("/me/recovery-code", "POST", { current_password: verify });
        setVerify("");
        setCode(r.code);
      } else {
        await api("/me/password", "POST", { current_password: current, new_password: next });
        setCurrent("");
        setNext("");
        setConfirm("");
        toast("Password updated");
      }
    } catch (e) {
      toast((e as Error).message, "error");
    } finally { setBusy(false); }
  }

  return <div className="set-section">
    <SettingRow title="Change password" hint="Use at least 8 characters. This changes your password on this server.">
      <form className="pw-form" onSubmit={e => { e.preventDefault(); void save(false); }}>
        <Input type="password" aria-label="Current password" placeholder="Current password" value={current} onValueChange={setCurrent} autoComplete="current-password" />
        <Input type="password" aria-label="New password" placeholder="New password" value={next} onValueChange={setNext} autoComplete="new-password" />
        <Input type="password" aria-label="Confirm new password" placeholder="Confirm new password" value={confirm} onValueChange={setConfirm} autoComplete="new-password" />
        {confirm && next !== confirm && <small className="err-msg">Passwords do not match</small>}
        <Button type="submit" variant="primary" disabled={busy || !current || next.length < 8 || next !== confirm}>Update password</Button>
      </form>
    </SettingRow>
    <SettingRow title="Password recovery" hint="Create a single-use code for Forgot password. It lasts one year and replaces your previous code. Key-only accounts use their encrypted backup instead.">
      {code ? <div className="pw-form">
        <p role="status">Save this code in a password manager. It is shown only once.</p>
        <code style={{ userSelect: "all", overflowWrap: "anywhere" }}>{code}</code>
        <Button variant="secondary" onClick={() => setCode("")}>I saved my code</Button>
      </div> : <form className="pw-form" onSubmit={e => { e.preventDefault(); void save(true); }}>
        <Input type="password" aria-label="Verify password for recovery" placeholder="Current password" value={verify} onValueChange={setVerify} autoComplete="current-password" />
        <Button type="submit" variant="secondary" disabled={busy || !verify}>Generate recovery code</Button>
      </form>}
    </SettingRow>
  </div>;
}

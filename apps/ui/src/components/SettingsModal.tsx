import { Bell, Bot, Camera, Copy, Download, ExternalLink, Gamepad2, Heart, HelpCircle, Image as ImageIcon, Keyboard, KeyRound, Laptop, LogOut, Mic, Power, Monitor, Palette, Plus, RefreshCw, Server, ShieldCheck, Star, Trash2, User as UserIcon, Volume2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { formatElapsed, useActivity } from "../lib/activity";
import { api, type BotAccount, gameIconUrl, type Guild, uploadAvatar, uploadUserBanner, type User, userBannerUrl } from "../lib/api";
import { readTheme, type ThemeFont } from "../lib/appearance";
import { nodeManager, useNodes } from "../lib/nodes";
import { disablePush, enablePush, installWebApp, isInstalled, pushEnabled, supportsPush } from "../lib/pwa";
import { getServer, isDesktop, tauri } from "../lib/session";
import { openValidatedLink } from "../lib/links";
import { alertLabels, defaultDesktopAlerts, type AlertKind, type AudioEffectMode, type CameraBackgroundMode, type CameraQuality, type NoiseMode, type ThemeMode, updateSettings, useSettings } from "../lib/settings";
import { CAMERA_PRESETS, CameraPipeline, cameraConfigFromSettings, classifyCameraError } from "../lib/camera";
import { previewAlert, requestNotificationPermission, showNotification } from "../lib/sound";
import { startMicTest } from "../lib/micTest";
import { toast } from "../lib/toast";
import { desktopUpdater, useUpdater } from "../lib/updater";
import { HybridSetup } from "./Hybrid";
import { KeybindSettings } from "./KeybindSettings";
import { Avatar } from "./Avatar";
import { AvatarCropModal } from "./AvatarCropModal";
import { Button, ConfirmDialog, Input, Modal, Progress, Segmented, Select, Slider, Switch } from "./ui";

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
  return {
    inputs: items("audioinput", "Microphone"),
    outputs: items("audiooutput", "Speakers"),
    cameras: items("videoinput", "Camera"),
  };
}

function openHelpUrl(kind: "donate" | "github" | "issues", url: string) {
  const bridge = isDesktop ? tauri() : null;
  if (bridge) {
    void bridge.core.invoke("open_help_link", { kind }).catch(() => {
      openValidatedLink(url);
    });
  } else {
    openValidatedLink(url);
  }
}

function MicMeter() {
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [err, setErr] = useState("");
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  function toggle() {
    setErr("");
    setLevel(0);
    if (stop.current) {
      stop.current();
      stop.current = null;
      setTesting(false);
      return;
    }
    setTesting(true);
    stop.current = startMicTest(setLevel, message => {
      stop.current = null;
      setTesting(false);
      setLevel(0);
      setErr(message);
    });
  }

  return (
    <div className="mic-test">
      <Button size="sm" variant={testing ? "primary" : "secondary"} onClick={toggle}>
        {testing ? "Stop test" : "Test mic"}
      </Button>
      <Progress aria-label="Processed microphone level" value={Math.round(level * 100)} max={100} />
      {err && <small role="alert" className="err-msg">{err}</small>}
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

function ToggleRow({ title, hint, checked, onChange, disabled }: { title: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="set-toggle">
      <div>
        <div className="set-title">{title}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <Switch aria-label={title} checked={checked} onCheckedChange={onChange} disabled={disabled} />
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
  nodeId,
}: {
  editProfile: boolean;
  open: boolean;
  onClose: () => void;
  user: User;
  onUserUpdate: (patch: Partial<User>) => void;
  onLogout: () => void;
  onChangeServer: () => void;
  nodeId: string | null;
}) {
  const s = useSettings();
  const act = useActivity();
  const upd = useUpdater();
  const { nodes, activeNodeId } = useNodes();
  const activeNode = nodes.find(n => n.id === activeNodeId) ?? null;
  const [devWarning, setDevWarning] = useState(false);
  useEffect(() => { if (!open) setDevWarning(false); }, [open]);
  function setDevUpdates(enabled: boolean) {
    updateSettings({ updateIncludePrerelease: enabled });
    desktopUpdater.resetChannel();
    setDevWarning(false);
  }
  const [settingsTab, setTab] = useState<"account" | "devices" | "server" | "password" | "startup" | "appearance" | "notifications" | "activity" | "voice" | "keybinds" | "remote" | "bots" | "updates" | "help">("account");

  const tab = editProfile ? "account" : settingsTab;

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
  const { inputs, outputs, cameras } = useDevices(open && tab === "voice");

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
      .then((gs) => setMyGuilds(gs.filter((g) => !g.is_primary && !g.is_encrypted)))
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


  return (
    <Modal open={open} onClose={onClose} title={editProfile ? "Edit Profile & Activity" : "Settings"} size={editProfile ? "md" : "lg"}>
      <div className={editProfile ? "profile-layout" : "set-layout"}>
        {!editProfile && <nav className="set-nav" aria-label="Settings categories">
          <button type="button" className={"set-nav-item" + (tab === "account" ? " active" : "")} onClick={() => setTab("account")}>
            <UserIcon size={16} strokeWidth={1.8} /> Edit Profile
          </button>
          <button type="button" className={"set-nav-item" + (tab === "devices" ? " active" : "")} onClick={() => setTab("devices")}>
            <Laptop size={16} strokeWidth={1.8} /> Devices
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
          <button type="button" className={"set-nav-item" + (tab === "keybinds" ? " active" : "")} onClick={() => setTab("keybinds")}>
            <Keyboard size={16} strokeWidth={1.8} /> Keybinds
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
          <button type="button" className={"set-nav-item" + (tab === "help" ? " active" : "")} onClick={() => setTab("help")}>
            <HelpCircle size={16} strokeWidth={1.8} /> Help
          </button>
          <div className="set-nav-sep" />
          {isDesktop && <button type="button" className={"set-nav-item" + (tab === "server" ? " active" : "")} onClick={() => setTab("server")}>
            <Server size={16} strokeWidth={1.8} /> Change server
          </button>}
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
                  <Avatar name={user.username} userId={user.id} avatarUpdatedAt={user.avatar_updated_at} guildAvatarKey={null} size={56} />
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
              {!editProfile && <div className="settings-inline">
                <Button variant="secondary" onClick={() => setTab("password")}>Password &amp; recovery</Button>
                <Button variant="secondary" onClick={() => setTab("devices")}>Devices</Button>
              </div>}
            </div>
          )}

          {open && tab === "devices" && (
            <div className="set-section">
              <SettingRow
                title="This device"
                hint="Your private device key stays on this device. Regional outage grants and revocations are managed in the installation admin panel."
              >
                {activeNode && activeNode.token && activeNode.user && activeNode.serverNodeId &&
                activeNode.capabilities.includes("hybrid-discovery-v1") ? (
                  <HybridSetup node={activeNode} />
                ) : (
                  <p className="set-hint">
                    Automatic regional outage switching is not enabled on this installation.
                  </p>
                )}
              </SettingRow>
            </div>
          )}

          {open && tab === "password" && <PasswordSettings key={user.id} onLogout={onLogout} />}
          {isDesktop && tab === "server" && <div className="set-section">
            <SettingRow title="Connected server" hint="Changing servers signs you out and opens the server address screen.">
              <strong style={{overflowWrap: "anywhere"}}>{getServer()}</strong>
              <div><Button variant="primary" icon={<Server size={15} />} onClick={onChangeServer}>Sign out and change server</Button></div>
            </SettingRow>
          </div>}
          {open && isDesktop && tab === "startup" && <StartupSettings />}
          {tab === "appearance" && (
            <AppearanceSettings />
          )}

          {tab === "notifications" && (
            <div className="set-section">
              {!isDesktop && <WebAppSettings key={`${nodeId}:${user.id}`} nodeId={nodeId} userId={user.id} />}
              <p className="set-hint">Use the bell in a server, channel, or conversation to save its notification settings to your account.</p>
              <ToggleRow
                title="Notification sounds"
                hint="Do Not Disturb silences automatic sounds and desktop alerts."
                checked={s.soundsEnabled}
                onChange={(v) => updateSettings({ soundsEnabled: v })}
              />
              {s.soundsEnabled && <SettingRow title="Alert volume" value={s.alertVolume + "%"}>
                <Slider aria-label="Alert volume" min={0} max={100} value={s.alertVolume} onValueChange={alertVolume => updateSettings({ alertVolume })} />
                <div className="alert-previews">
                  {(["dm", "join", "leave", "mute", "deafen", "stream"] as const).map(kind =>
                    <Button key={kind} size="sm" variant="secondary" disabled={!s.alertVolume}
                      icon={<Volume2 size={14} />} onClick={() => previewAlert(kind)}>
                      {{dm: "Message", join: "Join", leave: "Leave", mute: "Mute", deafen: "Deafen", stream: "Stream"}[kind]}
                    </Button>)}
                </div>
              </SettingRow>}
              <ToggleRow
                title="Desktop notifications"
                hint="Show system alerts when Tiscord is in the background."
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
              {s.desktopNotifications && <ToggleRow title="Hide notification previews"
                hint="Keep names and message contents out of system alerts."
                checked={s.hidePreviews} onChange={hidePreviews => updateSettings({ hidePreviews })} />}
              {s.desktopNotifications && <div>
                <Button size="sm" variant="secondary" onClick={() => {
                  void showNotification("Tiscord", "Desktop notifications are working.").catch(() =>
                    toast("Could not send notification. Check system permissions.", "error"));
                }}>Send test notification</Button>
              </div>}
              <div className="alert-list">
                <div className="alert-row alert-header"><span>Event</span><span>Sound</span><span>Desktop</span></div>
                {(Object.keys(alertLabels) as AlertKind[]).map(kind => (
                  <div className="alert-row" key={kind}>
                    <span>{alertLabels[kind]}</span>
                    <Switch aria-label={alertLabels[kind] + " sound"} disabled={!s.soundsEnabled}
                      checked={s.soundAlerts[kind] !== false}
                      onCheckedChange={v => updateSettings({soundAlerts: {...s.soundAlerts, [kind]: v}})} />
                    {kind === "connection" || kind === "mute" ? <span aria-label="Unavailable">—</span> :
                      <Switch aria-label={alertLabels[kind] + " desktop notification"} disabled={!s.desktopNotifications}
                        checked={s.desktopAlerts[kind] ?? defaultDesktopAlerts[kind] ?? true}
                        onCheckedChange={v => updateSettings({desktopAlerts: {...s.desktopAlerts, [kind]: v}})} />}
                  </div>
                ))}
              </div>
              <div><Button variant="ghost" size="sm" onClick={() => updateSettings({
                soundAlerts: {}, desktopAlerts: defaultDesktopAlerts, alertVolume: 100,
              })}>Reset events and volume</Button></div>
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

          {tab === "keybinds" && <KeybindSettings />}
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
              <SettingRow title="Microphone test" hint="Hear your processed voice locally. Calls are muted and deafened during the test. Use headphones to avoid feedback.">
                <MicMeter />
              </SettingRow>
              <div className="mic-effects">
                <SettingRow title="Noise suppression" hint="Reduces keyboard clicks and fan noise. Recommended: RNNoise.">
                  <Segmented
                    block
                    aria-label="Noise suppression"
                    items={[
                      { value: "off", label: "Off" },
                      { value: "standard", label: "Built-in" },
                      { value: "strong", label: "RNNoise" },
                      { value: "sonora", label: "Sonora" },
                    ]}
                    value={s.noiseSuppression}
                    onValueChange={(v) => updateSettings({ noiseSuppression: v as NoiseMode })}
                  />
                </SettingRow>
                <SettingRow title="Echo cancellation" hint="Reduces echo when you use speakers. Recommended: Built-in.">
                  <Segmented
                    block
                    aria-label="Echo cancellation"
                    items={[
                      { value: "off", label: "Off" },
                      { value: "built-in", label: "Built-in" },
                      { value: "sonora", label: "Sonora (AEC3)" },
                    ]}
                    value={s.echoCancellation}
                    onValueChange={(v) => updateSettings({ echoCancellation: v as AudioEffectMode })}
                  />
                </SettingRow>
                <SettingRow title="Automatic gain control" hint="Keeps your voice at a steady volume. Recommended: Sonora (AGC2).">
                  <Segmented
                    block
                    aria-label="Automatic gain control"
                    items={[
                      { value: "off", label: "Off" },
                      { value: "built-in", label: "Built-in" },
                      { value: "sonora", label: "Sonora (AGC2)" },
                    ]}
                    value={s.autoGainControl}
                    onValueChange={(v) => updateSettings({ autoGainControl: v as AudioEffectMode })}
                  />
                </SettingRow>
              </div>
              <SettingRow title="Voice gate sensitivity" hint={s.sensitivity === 0 ? "Off — mic stays open" : "Mic opens only above this threshold"} value={s.sensitivity === 0 ? "Off" : `${s.sensitivity}%`}>
                <Slider aria-label="Input sensitivity" min={0} max={100} value={s.sensitivity} onValueChange={(v) => updateSettings({ sensitivity: v })} />
              </SettingRow>
              <KeybindSettings pttOnly />
              <div><Button size="sm" variant="secondary" icon={<Keyboard size={15}/>} onClick={() => setTab("keybinds")}>Manage all shortcuts</Button></div>
              <CameraSettingsPanel cameras={cameras} />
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
                hint="Receive preview builds (e.g. v0.4.0-dev.x) in addition to stable releases."
                checked={s.updateIncludePrerelease}
                disabled={upd.status === "checking" || upd.status === "downloading"}
                onChange={(v) => v ? setDevWarning(true) : setDevUpdates(false)}
              />
            </div>
          )}

          {tab === "help" && (
            <div className="set-section">
              <div className="info-banner">
                <Star size={20} strokeWidth={1.8} />
                <div>
                  <b>Love Tiscord? Star us on GitHub!</b>
                  <p>
                    Tiscord is 100% free, open-source (AGPL-3.0), and self-hosted with zero ads or tracking. Leaving a star on GitHub helps more communities discover private voice &amp; chat and directly motivates new releases.
                  </p>
                </div>
              </div>
              <SettingRow
                title="GitHub repository"
                hint="Star the project, explore releases, report bugs, or request new features."
              >
                <div className="settings-inline">
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Star size={14} />}
                    onClick={() => openHelpUrl("github", "https://github.com/MatinDehghanian/Tiscord")}
                  >
                    Star on GitHub
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<ExternalLink size={14} />}
                    onClick={() => openHelpUrl("issues", "https://github.com/MatinDehghanian/Tiscord/issues")}
                  >
                    Report a Bug / Issues
                  </Button>
                </div>
              </SettingRow>

              <div className="info-banner">
                <Heart size={20} strokeWidth={1.8} />
                <div>
                  <b>Support Tiscord Development</b>
                  <p>
                    Your donation helps cover testing servers, build infrastructure, and ongoing work on Post-Quantum E2EE, regional nodes, and desktop apps.
                  </p>
                </div>
              </div>
              <SettingRow
                title="Donate (NOWPayments)"
                hint="https://nowpayments.io/donation/MattDev"
              >
                <div className="settings-inline">
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Heart size={14} />}
                    onClick={() => openHelpUrl("donate", "https://nowpayments.io/donation/MattDev")}
                  >
                    Donate Now
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Copy size={14} />}
                    onClick={() => {
                      const clip = navigator.clipboard?.writeText("https://nowpayments.io/donation/MattDev");
                      if (!clip) {
                        toast("Could not copy link", "error");
                        return;
                      }
                      void clip
                        .then(() => toast("Donation link copied"))
                        .catch(() => toast("Could not copy link", "error"));
                    }}
                  >
                    Copy link
                  </Button>
                </div>
              </SettingRow>

              <SettingRow
                title="Quick tips"
                hint={upd.currentVersion ? `Tiscord Desktop v${upd.currentVersion}` : "Tiscord Client"}
              >
                <ul className="rules-list">
                  <li>Press <b>Ctrl/Cmd + Alt + Shift + Q</b> anytime to immediately stop Remote Desktop control or native screen capture.</li>
                  <li>Installation owners and delegated admins can manage the instance, Primary Hub, voice routing, and hosts at <code>/admin/</code>.</li>
                </ul>
              </SettingRow>

              <SettingRow
                title="Local diagnostics report"
                hint="Exports redacted desktop logs and runtime metadata for troubleshooting. Tokens, keys, and message text are stripped automatically."
              >
                <Button
                  variant="secondary"
                  icon={<Download size={15} />}
                  onClick={async () => {
                    try {
                      const bridge = tauri();
                      const content = bridge
                        ? await bridge.core.invoke<string>("diagnostics_export")
                        : `Tiscord Web Diagnostics\nTimestamp: ${new Date().toISOString()}\nUserAgent: ${navigator.userAgent}\nPlatform: ${navigator.platform}\n`;
                      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "tiscord-diagnostics.txt";
                      a.click();
                      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
                      toast("Diagnostics report exported (redacted)");
                    } catch (e) {
                      toast((e as Error).message || "Failed to export diagnostics", "error");
                    }
                  }}
                >
                  Export diagnostics report
                </Button>
              </SettingRow>

              <SystemPermissionsPanel />
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={open && devWarning}
        onClose={() => setDevWarning(false)}
        title="Enable dev pre-releases?"
        description="Development builds are unstable. They may crash or break features you rely on. Keep stable updates for everyday use."
        actions={<>
          <Button variant="secondary" onClick={() => setDevWarning(false)}>Keep stable</Button>
          <Button variant="danger" onClick={() => setDevUpdates(true)}>Enable dev builds</Button>
        </>}
      />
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

function AppearanceSettings() {
  const { theme, palette, font, avatarRadius } = useSettings();
  const [share, setShare] = useState("");
  function exportTheme() {
    const activePalette = theme === "custom" ? palette : theme === "light"
      ? { base: "light", accent: "#4f5be5", background: "#ffffff", text: "#181a24" }
      : { base: "dark", accent: "#5865f2", background: "#1e2028", text: "#eef0f6" };
    const code = JSON.stringify({ version: 1, palette: activePalette, font, avatarRadius });
    setShare(code);
    void navigator.clipboard?.writeText(code).then(() => toast("Theme code copied")).catch(() => {});
  }
  const colorFields = [["background", "Background"], ["accent", "Accent"], ["text", "Text"]] as const;
  return <div className="set-section">
    <SettingRow title="Theme">
      <Segmented aria-label="Theme" items={[
        { value: "dark", label: "Dark" }, { value: "light", label: "Light" }, { value: "custom", label: "Custom" },
      ]} value={theme} onValueChange={v => updateSettings({ theme: v as ThemeMode })} />
    </SettingRow>
    {theme === "custom" && <SettingRow title="Custom colors">
      <div className="settings-inline">
        <Select aria-label="Color scheme" value={palette.base} onValueChange={base => updateSettings({
          palette: { ...palette, base: base as "dark" | "light" },
        })} items={[{ value: "dark", label: "Dark controls" }, { value: "light", label: "Light controls" }]} />
        {colorFields.map(([key, label]) => <label className="theme-color" key={key}>
          <input type="color" value={palette[key]} onChange={e => updateSettings({ palette: { ...palette, [key]: e.target.value } })} />
          {label}
        </label>)}
      </div>
    </SettingRow>}
    <SettingRow title="Interface font">
      <Select aria-label="Interface font" value={font} onValueChange={value => updateSettings({ font: value as ThemeFont })}
        items={[{ value: "default", label: "Inter" }, { value: "vazirmatn", label: "Vazirmatn" },
          { value: "system", label: "System" }, { value: "serif", label: "Serif" }, { value: "mono", label: "Monospace" }]} />
    </SettingRow>
    <SettingRow title="Avatar roundness" value={`${avatarRadius}%`}>
      <div className="settings-inline">
        <Avatar name="Tiscord" size={40} />
        <Slider min={0} max={50} aria-label="Avatar roundness" value={avatarRadius} onValueChange={value => updateSettings({ avatarRadius: value })} />
      </div>
    </SettingRow>
    <SettingRow title="Share or import a theme" hint="Copy your theme code, or paste a Tiscord theme code to apply it.">
      <textarea className="ui-textarea theme-code" aria-label="Theme code" value={share} maxLength={2000}
        rows={3} onChange={e => setShare(e.target.value)} />
      <div className="settings-inline">
        <Button size="sm" variant="secondary" onClick={exportTheme}>Copy theme code</Button>
        <Button size="sm" variant="secondary" disabled={!share.trim()} onClick={() => {
          try { updateSettings(readTheme(share)); toast("Theme applied"); }
          catch { toast("Paste a valid Tiscord theme code", "error"); }
        }}>Apply theme code</Button>
      </div>
    </SettingRow>
  </div>;
}

function WebAppSettings({ nodeId, userId }: { nodeId: string | null; userId: string }) {
  const [enabled, setEnabled] = useState(() => pushEnabled(nodeId, userId));
  const [busy, setBusy] = useState(false);
  const [installHelp, setInstallHelp] = useState(false);
  const canPush = supportsPush(nodeId);
  return <>
    {!isInstalled() && <SettingRow title="Install Tiscord">
      <Button size="sm" variant="secondary" onClick={() => void installWebApp().then(shown => setInstallHelp(!shown))}>Install web app</Button>
      {installHelp && <p className="set-hint">Open your browser menu and choose Install or Add to Home Screen. On iPhone and iPad, use Safari’s Share menu.</p>}
    </SettingRow>}
    <ToggleRow title="Background push"
      hint={canPush ? "Receive new-message and call alerts on this device when the app is closed."
        : "Open this server over HTTPS in a supported browser. On iPhone and iPad, open Tiscord from the Home Screen first."}
      checked={enabled} disabled={!nodeId || !canPush || busy}
      onChange={value => {
        if (!nodeId) return;
        setBusy(true);
        const change = value ? enablePush(nodeId, userId, true) : disablePush(nodeId, userId);
        void change.then(() => setEnabled(value)).catch(error => toast(error.message, "error")).finally(() => setBusy(false));
      }} />
  </>;
}

function StartupSettings() {
  const [tray, setTray] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function sync(value?: boolean, minimize?: boolean) {
    const bridge = tauri();
    if (!bridge) return;
    setBusy(true);
    setError(false);
    try {
      // Re-register existing startup entries so upgrades also receive --autostart.
      if (minimize === true) await bridge.core.invoke("plugin:autostart|enable");
      setTray(await bridge.core.invoke<boolean>("startup_tray", { enabled: minimize ?? null }));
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
    <div className="set-toggle">
      <div>
        <div className="set-title">Minimize to tray on startup</div>
        <div className="set-hint">{enabled ? "Start in the background at sign-in. Opening Tiscord manually still shows the window." : "Enable launch at startup to use this option."}</div>
      </div>
      <Switch aria-label="Minimize to tray on startup" checked={!!enabled && tray} disabled={busy || !enabled}
        onCheckedChange={v => void sync(undefined, v)} />
    </div>
    {error && <p role="alert" className="err-msg">Could not access startup settings. <button className="link-btn" onClick={() => void sync()}>Retry</button></p>}
  </div>;
}

function CameraSettingsPanel({ cameras }: { cameras: { value: string; label: string }[] }) {
  const s = useSettings();
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pipelineRef = useRef<CameraPipeline | null>(null);

  const stopPreview = useCallback(() => {
    pipelineRef.current?.stop();
    pipelineRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setPreviewing(false);
  }, []);

  const startPreview = useCallback(async () => {
    stopPreview();
    setError(null);
    const cfg = cameraConfigFromSettings(s);
    const pipe = new CameraPipeline(cfg, (info) => {
      pipelineRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      setPreviewing(false);
      setError(info.message);
    });
    pipelineRef.current = pipe;
    try {
      const track = await pipe.start();
      if (pipelineRef.current !== pipe) {
        pipe.stop();
        return;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = new MediaStream([track]);
        await videoRef.current.play().catch(() => {});
      }
      setPreviewing(true);
    } catch (e) {
      pipe.stop();
      pipelineRef.current = null;
      setError(classifyCameraError(e).message);
    }
  }, [s, stopPreview]);

  useEffect(() => {
    if (!previewing) return;
    void startPreview();
  }, [s.cameraDeviceId, s.cameraQuality, s.cameraFps, s.cameraBackground]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!previewing || !pipelineRef.current) return;
    pipelineRef.current.updateBackground(s.cameraBackground, s.cameraBackgroundColor);
  }, [previewing, s.cameraBackground, s.cameraBackgroundColor]);

  useEffect(() => stopPreview, [stopPreview]);

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
      <div className="set-grid-2">
        <SettingRow title="Camera device">
          <Select
            aria-label="Camera device"
            items={cameras}
            value={s.cameraDeviceId}
            onValueChange={(v) => updateSettings({ cameraDeviceId: v })}
          />
        </SettingRow>
        <SettingRow title="Camera quality">
          <Select
            aria-label="Camera quality"
            items={Object.entries(CAMERA_PRESETS).map(([value, p]) => ({ value, label: p.label }))}
            value={s.cameraQuality}
            onValueChange={(v) => updateSettings({ cameraQuality: v as CameraQuality })}
          />
        </SettingRow>
      </div>
      <div className="set-grid-2" style={{ marginTop: 8 }}>
        <SettingRow title="Background effect" hint="Applies identically in preview and live calls.">
          <Segmented
            aria-label="Camera background effect"
            items={[
              { value: "none", label: "Off" },
              { value: "blur", label: "Blur" },
              { value: "virtual", label: "Virtual" },
            ]}
            value={s.cameraBackground}
            onValueChange={(v) => updateSettings({ cameraBackground: v as CameraBackgroundMode })}
          />
        </SettingRow>
        {s.cameraBackground === "virtual" && (
          <SettingRow title="Virtual backdrop color">
            <div style={{ display: "flex", gap: 6 }}>
              {["#1e293b", "#1e3a8a", "#312e81", "#064e3b", "#4c1d95"].map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`Backdrop ${color}`}
                  onClick={() => updateSettings({ cameraBackgroundColor: color })}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 6,
                    background: color,
                    border: s.cameraBackgroundColor === color ? "2px solid var(--acc)" : "1px solid var(--border)",
                    cursor: "pointer",
                  }}
                />
              ))}
            </div>
          </SettingRow>
        )}
      </div>
      <SettingRow title="Camera preview" hint="Tests your selected camera, quality, and background effect.">
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <Button
              size="sm"
              variant={previewing ? "secondary" : "primary"}
              icon={<Camera size={14} />}
              onClick={() => (previewing ? stopPreview() : void startPreview())}
            >
              {previewing ? "Stop preview" : "Test camera"}
            </Button>
          </div>
          {error && (
            <p role="alert" className="err-msg">
              {error}{" "}
              <button type="button" className="link-btn" onClick={() => void startPreview()}>
                Retry
              </button>
            </p>
          )}
          <video
            ref={videoRef}
            muted
            playsInline
            style={{
              display: previewing ? "block" : "none",
              width: "100%",
              maxWidth: 320,
              aspectRatio: "16 / 9",
              borderRadius: 8,
              background: "#0b0f17",
              objectFit: "cover",
            }}
          />
        </div>
      </SettingRow>
    </div>
  );
}

interface ActiveSession {
  id: string;
  user_agent: string | null;
  created_at: number;
  last_seen_at: number;
  is_current: boolean;
}

function SystemPermissionsPanel() {
  const [mic, setMic] = useState<string>("unknown");
  const [cam, setCam] = useState<string>("unknown");

  useEffect(() => {
    const perms = navigator.permissions;
    if (!perms?.query) return;
    let cancelled = false;
    const cleanups: (() => void)[] = [];
    const watch = async (name: "microphone" | "camera", set: (v: string) => void) => {
      try {
        const status = await perms.query({ name: name as PermissionName });
        if (cancelled) return;
        set(status.state);
        const onChange = () => {
          if (!cancelled) set(status.state);
        };
        status.addEventListener("change", onChange);
        cleanups.push(() => status.removeEventListener("change", onChange));
      } catch {
        if (!cancelled) set("prompt");
      }
    };
    void watch("microphone", setMic);
    void watch("camera", setCam);
    return () => {
      cancelled = true;
      cleanups.forEach((fn) => fn());
    };
  }, []);

  const openOs = (kind: "microphone" | "camera" | "screen" | "accessibility") => {
    const bridge = tauri();
    if (!bridge) {
      toast("Open your browser site settings to manage permissions.");
      return;
    }
    void bridge.core.invoke("open_system_permission_settings", { kind }).catch((e) => {
      toast((e as Error).message || "Could not open system settings", "error");
    });
  };

  const rows: { kind: "microphone" | "camera" | "screen" | "accessibility"; label: string; state: string }[] = [
    { kind: "microphone", label: "Microphone", state: mic },
    { kind: "camera", label: "Camera", state: cam },
    { kind: "screen", label: "Screen Recording", state: isDesktop ? "OS managed" : "prompt on share" },
    { kind: "accessibility", label: "Accessibility (Global PTT / Remote)", state: isDesktop ? "OS managed" : "desktop only" },
  ];

  return (
    <SettingRow
      title="System permissions"
      hint="Check media and accessibility permissions. Changes made in OS settings reflect automatically."
    >
      <div className="pw-form" style={{ gap: "8px" }}>
        {rows.map((r) => (
          <div
            key={r.kind}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "8px 10px",
              borderRadius: "8px",
              background: "var(--bg-elev)",
              border: "1px solid var(--border)",
            }}
          >
            <div>
              <div style={{ fontSize: "13px", fontWeight: 500 }}>{r.label}</div>
              <small style={{ color: r.state === "denied" ? "var(--bad, #f87171)" : "var(--mut)" }}>
                Status: {r.state}
              </small>
            </div>
            <Button size="sm" variant="secondary" onClick={() => openOs(r.kind)}>
              Open settings
            </Button>
          </div>
        ))}
      </div>
    </SettingRow>
  );
}

function PasswordSettings({ onLogout }: { onLogout: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [verify, setVerify] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const list = await api<ActiveSession[]>("/auth/sessions");
      setSessions(Array.isArray(list) ? list : []);
    } catch {
      setSessions([]);
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function revokeSession(s: ActiveSession) {
    if (revokingId) return;
    setRevokingId(s.id);
    try {
      await api(`/auth/sessions/${encodeURIComponent(s.id)}`, "DELETE");
      if (s.is_current) {
        onLogout();
        return;
      }
      setSessions((prev) => prev.filter((item) => item.id !== s.id));
      toast("Session revoked");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setRevokingId(null);
    }
  }

  async function save(generate: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (generate) {
        const r = await api<{ code: string }>("/me/recovery-code", "POST", { current_password: verify });
        setVerify("");
        setCode(r.code);
      } else {
        const res = await api<{ ok: boolean; token?: string }>("/me/password", "POST", { current_password: current, new_password: next });
        if (res.token) {
          const active = nodeManager.getActiveNode();
          if (active) nodeManager.setNodeAuth(active.id, res.token, active.user);
        }
        setCurrent("");
        setNext("");
        setConfirm("");
        toast("Password updated. Other sessions signed out.");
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
    <SettingRow title="Active sessions" hint="Signed-in devices on this server. Revoking a session immediately invalidates its token.">
      <div className="pw-form" style={{ gap: "8px" }}>
        {sessionsLoading && sessions.length === 0 ? (
          <small style={{ color: "var(--mut)" }}>Loading sessions…</small>
        ) : sessions.length === 0 ? (
          <small style={{ color: "var(--mut)" }}>No tracked sessions found.</small>
        ) : (
          sessions.map((s) => (
            <div
              key={s.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                padding: "8px 10px",
                borderRadius: "8px",
                background: "var(--bg-elev)",
                border: "1px solid var(--border)",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "13px", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {s.user_agent || "Unknown device"} {s.is_current ? "(This device)" : ""}
                </div>
                <small style={{ color: "var(--mut)" }}>
                  ID: {s.id.slice(0, 8)} · Active {new Date(s.last_seen_at * 1000).toLocaleDateString()}
                </small>
              </div>
              <Button
                size="sm"
                variant="danger"
                disabled={revokingId === s.id}
                onClick={() => void revokeSession(s)}
              >
                {s.is_current ? "Log out" : "Revoke"}
              </Button>
            </div>
          ))
        )}
      </div>
    </SettingRow>
  </div>;
}

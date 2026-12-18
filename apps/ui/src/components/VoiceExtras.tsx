// TeamSpeak/Discord voice & alert modals:
// Stream Quality Picker, Soundboard Popover, Whisper Lists Manager, Poke Alert & Sender, Channel Password Prompt.
import {
  BellRing,
  Check,
  Lock,
  MessageSquare,
  Monitor,
  Music,
  Plus,
  Radio,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  api,
  type Channel,
  type Member,
  type PokeEvent,
  type SoundboardClip,
} from "../lib/api";
import { on } from "../lib/events";
import { shareDisplays, type ShareDisplay } from "../lib/nativeScreen";
import { notifyDesktop, playPokeSound, playSoundboardClip } from "../lib/sound";
import { toast } from "../lib/toast";
import { type StreamShareOptions, useVoice, voice } from "../lib/voice";
import { Avatar } from "./Avatar";
import { Button, Input, Modal, Segmented, Select, Switch } from "./ui";

// ---------- 1. Stream Quality Picker (720p/1080p/Source, 5/15/30/60 FPS, System Audio) ----------

const STREAM_PREF_KEY = "tiscord.stream.prefs";

function loadStreamPref(): StreamShareOptions {
  try {
    const raw = localStorage.getItem(STREAM_PREF_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<StreamShareOptions>;
      return {
        resolution: p.resolution === "720p" || p.resolution === "source" ? p.resolution : "1080p",
        fps: p.fps === 5 || p.fps === 15 || p.fps === 60 ? p.fps : 30,
        audio: p.audio !== false,
        suppressLocalAudioPlayback: true,
      };
    }
  } catch {
    /* ignore */
  }
  return { resolution: "1080p", fps: 30, audio: true, suppressLocalAudioPlayback: true };
}

export function StreamPickerModal({
  open,
  onClose,
  onStart,
  allowNative = true,
}: {
  open: boolean;
  onClose: () => void;
  onStart: (opts: StreamShareOptions) => void;
  allowNative?: boolean;
}) {
  const [opts, setOpts] = useState<StreamShareOptions>(loadStreamPref);
  const [displays, setDisplays] = useState<ShareDisplay[]>([]);
  const [display, setDisplay] = useState("");
  const [nativeAudio, setNativeAudio] = useState(false);
  const supportsAudio = displays.find(d => d.id === display)?.audio;

  useEffect(() => {
    setDisplay("");
    setNativeAudio(false);
    setDisplays([]);
    if (!open) return;
    setOpts(loadStreamPref());
    if (!allowNative) return;
    let active = true;
    void shareDisplays().then(list => { if (active) setDisplays(list); });
    return () => { active = false; };
  }, [open, allowNative]);

  function go() {
    try {
      localStorage.setItem(STREAM_PREF_KEY, JSON.stringify(opts));
    } catch {
      /* ignore */
    }
    onClose();
    onStart(display ? { ...opts, display, audio: !!supportsAudio && nativeAudio } : opts);
  }

  return (
    <Modal open={open} onClose={onClose} title="Screen Share Quality" size="sm">
      <div className="modal-stack">
        <div className="set-hint">Screen video uses RustDesk. Each viewer uses a separate connection.</div>
        {displays.length > 0 && (
          <div className="field">
            <label>Capture source</label>
            <Select
              aria-label="Capture source"
              value={display}
              onValueChange={id => { setDisplay(id); setNativeAudio(false); }}
              items={[
                { value: "", label: "Standard screen picker" },
                ...displays.map(d => ({ value: d.id, label: `RustDesk · ${d.label} (${d.width} × ${d.height})` })),
              ]}
            />
          </div>
        )}
        <div className="field">
          <label>Resolution</label>
          <Segmented
            block
            aria-label="Stream resolution"
            value={opts.resolution}
            onValueChange={(v) => setOpts((o) => ({ ...o, resolution: v as StreamShareOptions["resolution"] }))}
            items={[
              { value: "720p", label: "720p HD" },
              { value: "1080p", label: "1080p FHD" },
              { value: "source", label: "Source (1440p)" },
            ]}
          />
        </div>
        <div className="field">
          <label>Frame Rate</label>
          <Segmented
            block
            aria-label="Stream frame rate"
            value={String(opts.fps)}
            onValueChange={(v) => setOpts((o) => ({ ...o, fps: Number(v) as StreamShareOptions["fps"] }))}
            items={[
              { value: "5", label: "5 FPS" },
              { value: "15", label: "15 FPS" },
              { value: "30", label: "30 FPS" },
              { value: "60", label: "60 FPS" },
            ]}
          />
        </div>
        {display && (
          <div className="set-hint" role="note">
            This shares the entire display, including notifications. Confirm on your desktop to start.
            {!supportsAudio && " System audio is unavailable for this source."}
          </div>
        )}
        {(!display || supportsAudio) && <div className="set-toggle">
          <div>
            <div className="set-title">Share System / App Audio</div>
            <div className="set-hint">{display ? "Include sound from other apps (excludes Tiscord's own audio)." : "Include game or app audio (excludes Tiscord's own audio when supported)."}</div>
          </div>
          <Switch
            aria-label="Share system audio"
            checked={display ? nativeAudio : opts.audio}
            onCheckedChange={display ? setNativeAudio : (audio) => setOpts((o) => ({ ...o, audio }))}
          />
        </div>}
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<Monitor size={15} strokeWidth={1.8} />} onClick={go}>
            Start Stream
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- 2. Soundboard Modal / Pad Grid ----------

export function SoundboardModal({
  open,
  guildId,
  sounds,
  canUse,
  onClose,
}: {
  open: boolean;
  guildId: string | null;
  sounds: SoundboardClip[];
  canUse: boolean;
  onClose: () => void;
}) {
  const v = useVoice();
  const [playingId, setPlayingId] = useState<string | null>(null);

  async function trigger(clip: SoundboardClip) {
    if (!guildId) return;
    setPlayingId(clip.id);
    window.setTimeout(() => setPlayingId((cur) => (cur === clip.id ? null : cur)), 700);
    if (v.status === "connected" && v.channel?.guild_id === guildId && canUse) {
      try {
        await api(`/guilds/${guildId}/soundboard/play`, "POST", { sound_id: clip.id });
      } catch (e) {
        toast((e as Error).message, "error");
      }
    } else {
      // Local preview if not currently in voice
      playSoundboardClip(clip.id, clip.builtin);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Server Soundboard" size="md">
      <div className="modal-stack">
        <p className="ui-dialog-desc">
          {v.status === "connected" && v.channel?.guild_id === guildId
            ? "Click any pad to play it live to everyone in your voice channel."
            : "Join a voice channel to broadcast clips to others. Clicking now plays a local preview."}
        </p>
        <div className="soundboard-grid">
          {sounds.map((s) => (
            <button
              key={s.id}
              type="button"
              className={"sound-pad" + (playingId === s.id ? " active" : "")}
              onClick={() => void trigger(s)}
            >
              <span className="sound-pad-ico">{s.emoji}</span>
              <span className="sound-pad-name">{s.name}</span>
              {!s.builtin && <small className="sound-pad-tag">Custom</small>}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

// ---------- 3. TeamSpeak-style Whisper Lists Modal ----------

export interface WhisperPreset {
  id: string;
  name: string;
  userIds: string[];
  channelIds: string[];
}

function whisperKey(guildId: string) {
  return `tiscord.whispers.${guildId}`;
}

function loadWhispers(guildId: string): WhisperPreset[] {
  try {
    const raw = localStorage.getItem(whisperKey(guildId));
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function WhisperModal({
  open,
  guildId,
  selfId,
  members,
  voiceChannels,
  onClose,
}: {
  open: boolean;
  guildId: string | null;
  selfId: string;
  members: Member[];
  voiceChannels: Channel[];
  onClose: () => void;
}) {
  const v = useVoice();
  const [presets, setPresets] = useState<WhisperPreset[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [pickedUsers, setPickedUsers] = useState<Set<string>>(new Set());
  const [pickedChans, setPickedChans] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open && guildId) {
      setPresets(loadWhispers(guildId));
      setCreating(false);
    }
  }, [open, guildId]);

  function persist(next: WhisperPreset[]) {
    setPresets(next);
    if (guildId) {
      try {
        localStorage.setItem(whisperKey(guildId), JSON.stringify(next));
      } catch {
        /* ignore */
      }
    }
  }

  function savePreset() {
    if (!name.trim() || (pickedUsers.size === 0 && pickedChans.size === 0)) return;
    const next: WhisperPreset[] = [
      ...presets,
      {
        id: crypto.randomUUID?.() ?? String(Date.now()),
        name: name.trim(),
        userIds: [...pickedUsers],
        channelIds: [...pickedChans],
      },
    ];
    persist(next);
    setName("");
    setPickedUsers(new Set());
    setPickedChans(new Set());
    setCreating(false);
    toast("Whisper list saved");
  }

  function removePreset(id: string) {
    persist(presets.filter((p) => p.id !== id));
  }

  const otherMembers = members.filter((m) => m.id !== selfId);

  return (
    <Modal open={open && !!guildId} onClose={onClose} title="Whisper Lists (TeamSpeak)" size="md">
      <div className="modal-stack">
        <p className="ui-dialog-desc">
          Talk directly to specific members or other voice channels without leaving your current room. While whispering, your main channel mic pauses automatically.
        </p>

        {v.whispering && (
          <div className="whisper-active-bar">
            <Radio size={15} strokeWidth={2} />
            <span>Whispering to <b>{v.whisperLabel}</b></span>
            <Button size="sm" variant="danger" onClick={() => void voice.stopWhisper()}>
              Stop Whisper
            </Button>
          </div>
        )}

        {!creating ? (
          <>
            <div className="whisper-list">
              {presets.length === 0 ? (
                <p className="side-empty">No whisper lists yet. Create one to target specific users or channels.</p>
              ) : (
                presets.map((p) => (
                  <div className="whisper-row" key={p.id}>
                    <div className="whisper-meta">
                      <b>{p.name}</b>
                      <small>
                        {p.channelIds.length > 0 ? `${p.channelIds.length} channel(s)` : ""}
                        {p.channelIds.length > 0 && p.userIds.length > 0 ? " · " : ""}
                        {p.userIds.length > 0 ? `${p.userIds.length} member(s)` : ""}
                      </small>
                    </div>
                    <Button
                      size="sm"
                      variant={v.whispering ? "secondary" : "primary"}
                      icon={<Radio size={13} strokeWidth={2} />}
                      onClick={() => {
                        if (!guildId) return;
                        if (v.whispering) void voice.stopWhisper();
                        else void voice.startWhisper(guildId, p.name, p.userIds, p.channelIds);
                      }}
                    >
                      {v.whispering ? "Stop" : "Whisper"}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} aria-label={`Delete ${p.name}`} onClick={() => removePreset(p.id)} />
                  </div>
                ))
              )}
            </div>
            <div className="ui-dialog-actions">
              <Button variant="ghost" onClick={onClose}>Close</Button>
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
                New Whisper List
              </Button>
            </div>
          </>
        ) : (
          <div className="modal-stack">
            <div className="field">
              <label htmlFor="whisper-name">List name</label>
              <Input id="whisper-name" placeholder="e.g. Squad Leaders, Raid Team" value={name} onValueChange={setName} autoFocus />
            </div>

            {voiceChannels.length > 0 && (
              <div className="field">
                <label>Target Voice Channels</label>
                <div className="whisper-pick-grid">
                  {voiceChannels.map((c) => {
                    const on = pickedChans.has(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={"assign-role-row" + (on ? " active" : "")}
                        onClick={() =>
                          setPickedChans((prev) => {
                            const next = new Set(prev);
                            if (next.has(c.id)) next.delete(c.id);
                            else next.add(c.id);
                            return next;
                          })
                        }
                      >
                        <Volume2 size={14} strokeWidth={1.8} />
                        <span className="nav-label">{c.name}</span>
                        <span className={"role-check" + (on ? " on" : "")}>{on && <Check size={12} strokeWidth={2.5} />}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {otherMembers.length > 0 && (
              <div className="field">
                <label>Target Members</label>
                <div className="whisper-pick-grid">
                  {otherMembers.map((m) => {
                    const on = pickedUsers.has(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={"assign-role-row" + (on ? " active" : "")}
                        onClick={() =>
                          setPickedUsers((prev) => {
                            const next = new Set(prev);
                            if (next.has(m.id)) next.delete(m.id);
                            else next.add(m.id);
                            return next;
                          })
                        }
                      >
                        <Avatar name={m.username} userId={m.id} avatarUpdatedAt={m.avatar_updated_at} size={20} online={m.online} />
                        <span className="nav-label">{m.username}</span>
                        <span className={"role-check" + (on ? " on" : "")}>{on && <Check size={12} strokeWidth={2.5} />}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="ui-dialog-actions">
              <Button variant="ghost" onClick={() => setCreating(false)}>Back</Button>
              <Button
                variant="primary"
                disabled={!name.trim() || (pickedUsers.size === 0 && pickedChans.size === 0)}
                onClick={savePreset}
              >
                Save Whisper List
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------- 4. TeamSpeak-style Poke Alert Layer & Send Modal ----------

export function PokeLayer({
  onPokeBack,
  onOpenDm,
}: {
  onPokeBack: (targetId: string, username: string, guildId?: string | null) => void;
  onOpenDm: (targetId: string, username: string, avatarUpdatedAt?: number | null) => void;
}) {
  const [pokes, setPokes] = useState<PokeEvent[]>([]);

  useEffect(() => {
    return on("user.poke", (d: PokeEvent) => {
      playPokeSound();
      notifyDesktop(`Poke from ${d.from_username}`, d.message, undefined, "poke");
      setPokes((prev) => [...prev.slice(-4), d]);
    });
  }, []);

  if (pokes.length === 0) return null;
  const active = pokes[0];

  const dismiss = () => setPokes((prev) => prev.slice(1));

  return (
    <div className="poke-toast-stack" role="alertdialog" aria-label={`Poke from ${active.from_username}`}>
      <div className="poke-card">
        <div className="poke-head">
          <div className="poke-badge">
            <BellRing size={14} strokeWidth={2} />
            <span>You were poked!</span>
          </div>
          <button type="button" className="toast-x" aria-label="Dismiss poke" onClick={dismiss}>
            <X size={14} strokeWidth={2} />
          </button>
        </div>
        <div className="poke-body">
          <Avatar name={active.from_username} userId={active.from_id} avatarUpdatedAt={active.from_avatar_updated_at} size={40} online />
          <div className="poke-meta">
            <b>{active.from_username}</b>
            <p dir="auto">{active.message}</p>
          </div>
        </div>
        <div className="poke-actions">
          <Button
            size="sm"
            variant="primary"
            icon={<BellRing size={13} strokeWidth={1.8} />}
            onClick={() => {
              dismiss();
              onPokeBack(active.from_id, active.from_username, active.guild_id);
            }}
          >
            Poke Back
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<MessageSquare size={13} strokeWidth={1.8} />}
            onClick={() => {
              dismiss();
              onOpenDm(active.from_id, active.from_username, active.from_avatar_updated_at);
            }}
          >
            Message
          </Button>
          <Button size="sm" variant="ghost" onClick={dismiss}>OK</Button>
        </div>
      </div>
    </div>
  );
}

export function PokeSendModal({
  target,
  onClose,
}: {
  target: { id: string; username: string; guildId?: string | null } | null;
  onClose: () => void;
}) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target) setMsg("");
  }, [target]);

  async function sendPoke() {
    if (!target || busy) return;
    setBusy(true);
    try {
      await api(`/poke/${target.id}`, "POST", {
        message: msg.trim() || "Hey! Check Tiscord.",
        guild_id: target.guildId ?? undefined,
      });
      toast(`Poked ${target.username}`);
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!target} onClose={onClose} title={target ? `Poke ${target.username}` : "Poke"} size="sm">
      <form className="modal-stack" onSubmit={(e) => { e.preventDefault(); void sendPoke(); }}>
        <p className="ui-dialog-desc">Send an instant attention alert and chime to {target?.username}.</p>
        <Input
          aria-label="Poke message"
          placeholder="Hey! Jump into voice?"
          maxLength={140}
          value={msg}
          onValueChange={setMsg}
          autoFocus
        />
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} icon={<BellRing size={14} strokeWidth={1.8} />}>
            Send Poke
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- 5. Voice Channel Password Prompt ----------

export function ChannelPasswordModal({
  channel,
  onClose,
  onSubmit,
}: {
  channel: Channel | null;
  onClose: () => void;
  onSubmit: (channel: Channel, password: string) => void;
}) {
  const [pw, setPw] = useState("");
  useEffect(() => {
    if (channel) setPw("");
  }, [channel]);

  return (
    <Modal open={!!channel} onClose={onClose} title={channel ? `Join ${channel.name}` : "Channel Password"} size="sm">
      <form
        className="modal-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!channel || !pw.trim()) return;
          onSubmit(channel, pw.trim());
          onClose();
        }}
      >
        <p className="ui-dialog-desc">This voice channel is protected by a password.</p>
        <Input
          type="password"
          aria-label="Channel password"
          placeholder="Enter channel password"
          value={pw}
          onValueChange={setPw}
          autoFocus
        />
        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!pw.trim()} icon={<Lock size={14} />}>
            Join Voice
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export { Music };

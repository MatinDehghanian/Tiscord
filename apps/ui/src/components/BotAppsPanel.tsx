// Interactive Bot Apps & First-Class Music Player UI.
// Unlike command-only bots in other chat apps, Tiscord Bots ship with rich embedded UI panels:
// - Music Player (YouTube, YouTube Music, SoundCloud, Spotify playlist→YouTube auto-matching via yt-dlp)
// - Collaborative Queue (JMusicBot FairQueue interleaving, Move, Remove, Shuffle, Repeat, Vote-Skip)
// - Persistent Playlists & Auto-Playlist Fallback (Just-Some-Bots/MusicBot)
// - Dedicated DJ Role & Server Engine Diagnostics (Muse local cache & speaking auto-ducking)
// - My Bots & Installed Server Bots Hub (wired directly to /api/bots & /api/guilds/:id/apps)

import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  Copy,
  Disc3,
  Headphones,
  KeyRound,
  ListMusic,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  Save,
  Search,
  Shield,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, type GuildRole } from "../lib/api";
import {
  type ArtistProfile,
  type BotAccount,
  DUCK_THRESHOLD_MAX_DB,
  DUCK_THRESHOLD_MIN_DB,
  formatDuration,
  type GuildAppsPayload,
  isLikelyUrl,
  musicClient,
  type MusicState,
  type MusicTrackDraft,
  sourceLabel,
  useMusic,
} from "../lib/music";
import { toast } from "../lib/toast";
import { useVoice, voice } from "../lib/voice";
import { Button, Input, Modal, Segmented, Select, Spinner, Switch } from "./ui";

export type BotAppsTab = "player" | "artists" | "playlists" | "dj" | "bots";

function DuckThresholdButton({ thresholdDb, ducking }: { thresholdDb: number; ducking: boolean }) {
  const [open, setOpen] = useState(false);
  const [liveDb, setLiveDb] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const tick = () => setLiveDb(voice.getRemoteSpeechDb());
    tick();
    const id = window.setInterval(tick, 80);
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const span = DUCK_THRESHOLD_MAX_DB - DUCK_THRESHOLD_MIN_DB;
  const toPct = (db: number) => Math.max(0, Math.min(100, ((db - DUCK_THRESHOLD_MIN_DB) / span) * 100));
  const meterPct = liveDb === null ? 0 : toPct(liveDb);
  const markerPct = toPct(thresholdDb);
  const hot = liveDb !== null && liveDb >= thresholdDb;

  return (
    <div className="m-duck-pop-wrap" ref={wrapRef}>
      <button
        type="button"
        className={"m-icon-btn m-duck-tune" + (open ? " active" : "")}
        title={`Ducking sensitivity threshold (${thresholdDb} dB)`}
        aria-label="Ducking sensitivity threshold"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <SlidersHorizontal size={13} />
      </button>
      {open && (
        <div className="m-duck-pop" role="dialog" aria-label="Ducking threshold">
          <div className="m-duck-pop-head">
            <span>Duck threshold</span>
            <strong>{thresholdDb} dB</strong>
          </div>
          <div className="m-duck-meter" aria-hidden="true">
            <div className={"m-duck-meter-fill" + (hot ? " hot" : "")} style={{ width: `${meterPct}%` }} />
            <div className="m-duck-meter-mark" style={{ left: `${markerPct}%` }} />
          </div>
          <input
            type="range"
            min={DUCK_THRESHOLD_MIN_DB}
            max={DUCK_THRESHOLD_MAX_DB}
            step={1}
            value={thresholdDb}
            aria-label="Ducking threshold in dB"
            className="m-duck-slider"
            onChange={(e) => musicClient.setDuckThresholdDb(Number(e.target.value))}
          />
          <div className="m-duck-scale">
            <span>Sensitive</span>
            <span>{ducking ? "Ducking" : liveDb === null ? "No meter" : `${Math.round(liveDb)} dB`}</span>
            <span>Loud only</span>
          </div>
          <p className="m-duck-hint">Ignores sounds shorter than ~0.3s or quieter than {thresholdDb} dB (0.5s fade, 3s hold).</p>
        </div>
      )}
    </div>
  );
}

function sourceBadgeClass(src: string): string {
  switch (src) {
    case "spotify":
      return "m-src spotify";
    case "soundcloud":
      return "m-src soundcloud";
    case "ytmusic":
      return "m-src ytmusic";
    default:
      return "m-src youtube";
  }
}

function roleLabel(role: string): { text: string; cls: string } {
  if (role === "admin") return { text: "Server Admin", cls: "m-role admin" };
  if (role === "dj") return { text: "DJ", cls: "m-role dj" };
  return { text: "Listener", cls: "m-role member" };
}

/** Resilient artwork image with `no-referrer` (fixes Google/YT CDN 403s) and clean icon fallback. */
function TrackArt({
  src,
  fallback,
}: {
  src?: string | null;
  fallback: React.ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (!src || failed) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

/** Compact live Now-Playing dock displayed in the guild sidebar whenever a track is active. */
export function MusicMiniDock({
  guildId,
  onOpenPlayer,
}: {
  guildId: string;
  onOpenPlayer: () => void;
}) {
  const m = useMusic();
  const track = m.state?.guild_id === guildId ? m.state.playback.current_track : null;
  if (!track || !m.state) return null;

  const isDj = m.myRole === "admin" || m.myRole === "dj";
  const isError = track.status === "error";
  const isPlaying = m.state.playback.is_playing && !isError;
  const dur = track.duration_ms > 0 ? track.duration_ms : m.audioDurationMs;
  const pct = !isError && dur > 0 ? Math.min(100, (m.currentPosMs / dur) * 100) : 0;

  async function ctrl(action: string) {
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/control`, "POST", { action });
      musicClient.applyState(next);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Music control failed", "error");
    }
  }

  return (
    <div className="music-mini-dock" role="region" aria-label="Now playing">
      <button type="button" className="m-mini-open" onClick={onOpenPlayer}>
        <div className="m-mini-art">
          <TrackArt src={track.thumbnail_url} fallback={<Disc3 size={18} className={isPlaying ? "spin-slow" : ""} />} />
        </div>
        <div className="m-mini-meta">
          <b dir="auto" title={track.title}>{track.title}</b>
          <small dir="auto">
            {isError ? "Unavailable · Click to fix" : `${m.ducking && m.autoDuck ? "Ducking · " : ""}${track.artist || sourceLabel(track.source)}`}
          </small>
        </div>
      </button>
      <div className="m-mini-actions">
        <button
          type="button"
          className="m-icon-btn"
          title={m.localMuted ? "Unmute for me" : "Mute for me"}
          aria-label={m.localMuted ? "Unmute music for me" : "Mute music for me"}
          onClick={() => musicClient.toggleLocalMute()}
        >
          {m.localMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
        </button>
        {isDj ? (
          <>
            <button
              type="button"
              className="m-icon-btn"
              title={isPlaying ? "Pause" : "Play"}
              aria-label={isPlaying ? "Pause music" : "Play music"}
              onClick={() => void ctrl(isPlaying ? "pause" : "resume")}
            >
              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button
              type="button"
              className="m-icon-btn"
              title="Skip track"
              aria-label="Skip track"
              onClick={() => void ctrl("skip")}
            >
              <SkipForward size={14} />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="m-icon-btn"
            title="Vote skip"
            aria-label="Vote skip"
            onClick={() => void ctrl("vote_skip")}
          >
            <SkipForward size={14} />
          </button>
        )}
      </div>
      <div className="m-mini-bar">
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function BotAppsPanel({
  open,
  initialTab = "player",
  guildId,
  guildName,
  isEncrypted,
  roles,
  selfId,
  onClose,
}: {
  open: boolean;
  initialTab?: BotAppsTab;
  guildId: string;
  guildName: string;
  isEncrypted: boolean;
  roles: GuildRole[];
  selfId: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<BotAppsTab>(initialTab);
  const m = useMusic();
  const v = useVoice();

  // Search & add state
  const [query, setQuery] = useState("");
  const [searchSource, setSearchSource] = useState<"auto" | "soundcloud" | "ytmusic" | "youtube">(() => {
    try {
      const saved = localStorage.getItem("tiscord.music.search_source");
      if (saved === "soundcloud" || saved === "ytmusic" || saved === "youtube" || saved === "auto") return saved;
    } catch { /* ignore */ }
    return "auto";
  });
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [results, setResults] = useState<MusicTrackDraft[]>([]);
  const [resultPlaylistName, setResultPlaylistName] = useState<string | null>(null);

  // Artist Radio state
  const [artistQuery, setArtistQuery] = useState("");
  const [artistResults, setArtistResults] = useState<ArtistProfile[]>([]);
  const [artistSearching, setArtistSearching] = useState(false);
  const [selectedArtists, setSelectedArtists] = useState<ArtistProfile[]>([]);
  const [radioCount, setRadioCount] = useState("20");
  const [radioShuffle, setRadioShuffle] = useState(true);
  const [radioStarting, setRadioStarting] = useState(false);

  // Playlists state
  const [plName, setPlName] = useState("");
  const [plUrl, setPlUrl] = useState("");
  const [savingPl, setSavingPl] = useState(false);

  // DJ settings draft
  const [djSaving, setDjSaving] = useState(false);

  // Bots & Apps Hub state
  const [appsData, setAppsData] = useState<GuildAppsPayload | null>(null);
  const [myBots, setMyBots] = useState<BotAccount[]>([]);
  const [newBotName, setNewBotName] = useState("");
  const [newBotBio, setNewBotBio] = useState("");
  const [creatingBot, setCreatingBot] = useState(false);
  const [revealedToken, setRevealedToken] = useState<{ name: string; token: string } | null>(null);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || !guildId || isEncrypted) return;
    musicClient.attachGuild(guildId);
    void musicClient.refresh();
  }, [open, guildId, isEncrypted]);

  const loadAppsAndBots = useCallback(async () => {
    try {
      const [apps, bots] = await Promise.all([
        api<GuildAppsPayload>(`/guilds/${guildId}/apps`),
        api<BotAccount[]>("/bots").catch(() => [] as BotAccount[]),
      ]);
      setAppsData(apps);
      setMyBots(bots);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load Bot Apps", "error");
    }
  }, [guildId]);

  useEffect(() => {
    if (open && tab === "bots") {
      void loadAppsAndBots();
    }
  }, [open, tab, loadAppsAndBots]);

  const st = m.state?.guild_id === guildId ? m.state : null;
  const isAdmin = m.myRole === "admin";
  const isDj = m.myRole === "admin" || m.myRole === "dj";
  const current = st?.playback.current_track ?? null;
  const currentError = current?.status === "error";
  const isPlaying = Boolean(st?.playback.is_playing) && !currentError;
  const durMs = current?.duration_ms && current.duration_ms > 0 ? current.duration_ms : m.audioDurationMs;
  const pct = !currentError && durMs > 0 ? Math.min(100, (m.currentPosMs / durMs) * 100) : 0;
  const myVoteCast = Boolean(st?.playback.vote_skips.includes(selfId));
  const roleBadge = roleLabel(m.myRole);

  async function runSearch(e?: React.FormEvent) {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setResultPlaylistName(null);
    try {
      const res = await api<{ results: MusicTrackDraft[]; playlist_name?: string | null }>(
        `/guilds/${guildId}/music/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(searchSource)}`,
      );
      setResults(res.results ?? []);
      setResultPlaylistName(res.playlist_name ?? null);
      if ((res.results ?? []).length === 0) toast("No tracks found", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Search failed", "error");
    } finally {
      setSearching(false);
    }
  }

  async function enqueueInput(payload: { query?: string; track?: MusicTrackDraft; play_next?: boolean }) {
    setAdding(true);
    try {
      const res = await api<{ added_count: number; playlist_name?: string | null; skipped_long?: number; state: MusicState }>(
        `/guilds/${guildId}/music/queue`,
        "POST",
        {
          ...payload,
          source: searchSource,
          channel_id: v.channel?.guild_id === guildId ? v.channel.id : undefined,
        },
      );
      musicClient.applyState(res.state);
      const label = res.playlist_name
        ? `Added ${res.added_count} tracks from "${res.playlist_name}"`
        : res.added_count === 1
          ? "Added track to queue"
          : `Added ${res.added_count} tracks to queue`;
      toast(
        res.skipped_long ? `${label} (${res.skipped_long} skipped: too long)` : label,
        "info",
      );
      if (payload.query) {
        setQuery("");
        setResults([]);
        setResultPlaylistName(null);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add to queue", "error");
    } finally {
      setAdding(false);
    }
  }

  async function control(action: string, extra?: Record<string, unknown>) {
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/control`, "POST", {
        action,
        ...extra,
      });
      musicClient.applyState(next);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Action failed", "error");
    }
  }

  async function moveTrack(trackId: string, direction: "up" | "down" | "top") {
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/queue/${trackId}/move`, "POST", {
        direction,
      });
      musicClient.applyState(next);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not move track", "error");
    }
  }

  async function removeTrack(trackId: string) {
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/queue/${trackId}`, "DELETE");
      musicClient.applyState(next);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not remove track", "error");
    }
  }

  async function clearQueue() {
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/queue`, "DELETE");
      musicClient.applyState(next);
      toast("Queue cleared");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not clear queue", "error");
    }
  }

  async function updateSettings(patch: Record<string, unknown>) {
    setDjSaving(true);
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/settings`, "PATCH", patch);
      musicClient.applyState(next);
      toast("Music settings updated", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save settings", "error");
    } finally {
      setDjSaving(false);
    }
  }

  async function runArtistSearch(e?: React.FormEvent) {
    e?.preventDefault();
    const q = artistQuery.trim();
    if (!q) return;
    setArtistSearching(true);
    try {
      const res = await api<{ artists: ArtistProfile[] }>(
        `/guilds/${guildId}/music/artists?q=${encodeURIComponent(q)}`,
      );
      setArtistResults(res.artists ?? []);
      if ((res.artists ?? []).length === 0) toast("No matching artists found", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Artist search failed", "error");
    } finally {
      setArtistSearching(false);
    }
  }

  function toggleArtistSelection(artist: ArtistProfile) {
    setSelectedArtists((prev) => {
      if (prev.some((a) => a.id === artist.id && a.source === artist.source)) {
        return prev.filter((a) => !(a.id === artist.id && a.source === artist.source));
      }
      if (prev.length >= 10) {
        toast("You can mix up to 10 artists at once", "error");
        return prev;
      }
      return [...prev, artist];
    });
  }

  async function launchArtistRadio() {
    if (selectedArtists.length === 0) return;
    setRadioStarting(true);
    try {
      const res = await api<{ added_count: number; artists_used: number; state: MusicState }>(
        `/guilds/${guildId}/music/artist-radio`,
        "POST",
        {
          artists: selectedArtists,
          count: Number(radioCount) || 20,
          shuffle: radioShuffle,
          channel_id: v.channel?.guild_id === guildId ? v.channel.id : undefined,
        },
      );
      musicClient.applyState(res.state);
      toast(
        res.artists_used === 1
          ? `Queued ${res.added_count} songs from ${selectedArtists[0].name}`
          : `Shuffled ${res.added_count} songs from ${res.artists_used} artists`,
        "info",
      );
      setTab("player");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not start Artist Radio", "error");
    } finally {
      setRadioStarting(false);
    }
  }

  async function createPlaylist(saveCurrentQueue: boolean) {
    const name = plName.trim();
    if (!name) {
      toast("Enter a playlist name", "error");
      return;
    }
    setSavingPl(true);
    try {
      const res = await api<{ id: string; item_count: number }>(`/guilds/${guildId}/music/playlists`, "POST", {
        name,
        source_url: saveCurrentQueue ? undefined : plUrl.trim() || undefined,
        save_current_queue: saveCurrentQueue,
      });
      setPlName("");
      setPlUrl("");
      toast(`Saved playlist "${name}" (${res.item_count} tracks)`, "info");
      await musicClient.refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create playlist", "error");
    } finally {
      setSavingPl(false);
    }
  }

  async function queuePlaylist(pid: string) {
    try {
      const next = await api<MusicState>(`/guilds/${guildId}/music/playlists/${pid}/queue`, "POST");
      musicClient.applyState(next);
      toast("Playlist queued", "info");
      setTab("player");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not queue playlist", "error");
    }
  }

  async function deletePlaylist(pid: string) {
    try {
      await api(`/guilds/${guildId}/music/playlists/${pid}`, "DELETE");
      toast("Playlist deleted");
      await musicClient.refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete playlist", "error");
    }
  }

  async function createBotAccount(e: React.FormEvent) {
    e.preventDefault();
    const u = newBotName.trim();
    if (!u) return;
    setCreatingBot(true);
    try {
      const res = await api<{ bot: BotAccount; token: string }>("/bots", "POST", {
        username: u,
        bio: newBotBio.trim() || undefined,
      });
      setRevealedToken({ name: res.bot.username, token: res.token });
      setNewBotName("");
      setNewBotBio("");
      toast(`Created bot "${res.bot.username}"`, "info");
      await loadAppsAndBots();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create bot", "error");
    } finally {
      setCreatingBot(false);
    }
  }

  async function inviteBot(botId: string) {
    try {
      await api(`/bots/${botId}/invite`, "POST", { guild_id: guildId });
      toast("Bot added to server", "info");
      await loadAppsAndBots();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not invite bot", "error");
    }
  }

  async function regenBotToken(bot: BotAccount) {
    try {
      const res = await api<{ token: string }>(`/bots/${bot.id}/regenerate-token`, "POST");
      setRevealedToken({ name: bot.username, token: res.token });
      toast("Token regenerated", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not regenerate token", "error");
    }
  }

  async function removeBot(bot: BotAccount) {
    try {
      await api(`/bots/${bot.id}`, "DELETE");
      toast(`Deleted bot "${bot.username}"`);
      await loadAppsAndBots();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete bot", "error");
    }
  }

  function cycleRepeat() {
    const cur = st?.settings.repeat_mode ?? "off";
    const next = cur === "off" ? "queue" : cur === "queue" ? "track" : "off";
    void control("set_repeat", { repeat_mode: next });
  }

  const selectableRoles = roles.filter((r) => !r.is_default);

  return (
    <Modal open={open} onClose={onClose} title={`Bot Apps · ${guildName}`} size="lg">
      <div className="botapps-shell">
        <div className="botapps-nav">
          <Segmented
            aria-label="Bot Apps navigation"
            value={tab}
            onValueChange={(v) => setTab(v as BotAppsTab)}
            items={[
              { value: "player", label: "Music Player" },
              { value: "artists", label: `Artists${selectedArtists.length ? ` (${selectedArtists.length})` : ""}` },
              { value: "playlists", label: `Playlists${st?.playlists.length ? ` (${st.playlists.length})` : ""}` },
              { value: "dj", label: "DJ & Roles" },
              { value: "bots", label: "Bots & Apps" },
            ]}
          />
          {!isEncrypted && (
            <span className={roleBadge.cls} title="Your effective Music Bot role in this server">
              <Shield size={12} />
              {roleBadge.text}
            </span>
          )}
        </div>

        {isEncrypted && tab !== "bots" ? (
          <div className="m-empty-box">
            <AlertTriangle size={24} />
            <b>Disabled in E2EE Servers</b>
            <p>
              Server-side Bot Apps and the Music Player are disabled in Post-Quantum E2EE servers to
              preserve zero-knowledge privacy. You can still manage your personal bots in the Bots &amp; Apps tab.
            </p>
            <Button size="sm" variant="secondary" onClick={() => setTab("bots")}>
              Open Bots &amp; Apps
            </Button>
          </div>
        ) : tab === "player" ? (
          <div className="m-panel">
            {m.autoplayBlocked && isPlaying && (
              <div className="m-autoplay-banner">
                <Headphones size={16} />
                <span>Your browser paused automatic playback.</span>
                <Button size="sm" variant="primary" onClick={() => musicClient.retryAutoplay()}>
                  Click to Listen
                </Button>
              </div>
            )}

            {/* Now Playing Hero Card */}
            <div className="m-hero">
              <div className="m-hero-art">
                <TrackArt src={current?.thumbnail_url} fallback={<Disc3 size={34} className={isPlaying ? "spin-slow" : ""} />} />
              </div>
              <div className="m-hero-body">
                <div className="m-hero-top">
                  <div className="m-hero-titles">
                    <b dir="auto">{current ? current.title : "Nothing playing right now"}</b>
                    <small dir="auto">
                      {current
                        ? `${current.artist || "Unknown artist"} · Requested by ${current.requested_by_name}`
                        : "Search below or paste a YouTube Music, SoundCloud, or Spotify link / playlist"}
                    </small>
                  </div>
                  {current && (
                    <div className="m-hero-badges">
                      <span className={sourceBadgeClass(current.source)}>{sourceLabel(current.source)}</span>
                      {currentError && <span className="m-status error">Unavailable</span>}
                      {current.status === "resolving" && <span className="m-status resolving">Loading…</span>}
                      {current.is_auto !== 0 && <span className="m-src auto">Auto</span>}
                    </div>
                  )}
                </div>

                {currentError && current?.error_message && (
                  <small className="m-err-note" style={{ fontSize: 12 }}>{current.error_message}</small>
                )}

                {/* Progress & Seek */}
                <div className="m-progress-row">
                  <span>{currentError ? "0:00" : formatDuration(m.currentPosMs)}</span>
                  <input
                    type="range"
                    className="ui-slider m-seek"
                    min={0}
                    max={durMs > 0 ? durMs : 1}
                    value={!currentError && durMs > 0 ? Math.min(m.currentPosMs, durMs) : 0}
                    disabled={!current || currentError || !isDj || durMs <= 0}
                    aria-label="Seek track"
                    style={{ "--pct": `${pct}%` } as React.CSSProperties}
                    onChange={(e) => void control("seek", { position_ms: Number(e.target.value) })}
                  />
                  <span>{!currentError && durMs > 0 ? formatDuration(durMs) : "–:––"}</span>
                </div>

                {/* Transport Controls */}
                <div className="m-controls-row">
                  <div className="m-transport">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Shuffle size={14} />}
                      title="Shuffle queue (DJ)"
                      aria-label="Shuffle queue"
                      disabled={!isDj || (st?.queue.length ?? 0) < 2}
                      onClick={() => void control("shuffle")}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<SkipBack size={14} />}
                      title="Previous track (DJ)"
                      aria-label="Previous track"
                      disabled={!isDj || !current}
                      onClick={() => void control("prev")}
                    />
                    {currentError && current ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<RefreshCw size={14} />}
                        onClick={() => void control("retry", { track_id: current.id })}
                      >
                        Retry
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={isPlaying ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
                        aria-label={isPlaying ? "Pause" : "Play"}
                        disabled={!isDj && Boolean(current)}
                        onClick={() => void control(isPlaying ? "pause" : "resume")}
                      >
                        {isPlaying ? "Pause" : "Play"}
                      </Button>
                    )}
                    {isDj ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<SkipForward size={14} />}
                        disabled={!current}
                        onClick={() => void control("skip")}
                      >
                        Skip
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant={myVoteCast ? "primary" : "secondary"}
                        icon={<SkipForward size={14} />}
                        disabled={!current}
                        onClick={() => void control("vote_skip")}
                      >
                        Vote Skip ({st?.playback.vote_skips.length ?? 0}/{st?.playback.vote_skip_needed ?? 1})
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={st?.settings.repeat_mode !== "off" ? "secondary" : "ghost"}
                      icon={st?.settings.repeat_mode === "track" ? <Repeat1 size={14} /> : <Repeat size={14} />}
                      title={`Repeat: ${st?.settings.repeat_mode ?? "off"}`}
                      aria-label="Cycle repeat mode"
                      disabled={!isDj}
                      onClick={cycleRepeat}
                    >
                      {st?.settings.repeat_mode === "track" ? "1" : st?.settings.repeat_mode === "queue" ? "All" : ""}
                    </Button>
                  </div>

                  {/* Personal volume + auto-ducking */}
                  <div className="m-local-vol">
                    <button
                      type="button"
                      className="m-icon-btn"
                      title={m.localMuted ? "Unmute for me" : "Mute for me"}
                      aria-label="Toggle local music mute"
                      onClick={() => musicClient.toggleLocalMute()}
                    >
                      {m.localMuted || m.localVolume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={m.localMuted ? 0 : m.localVolume}
                      aria-label="My music volume"
                      title={`My volume: ${m.localVolume}%`}
                      className="m-vol-slider"
                      onChange={(e) => musicClient.setLocalVolume(Number(e.target.value))}
                    />
                    <button
                      type="button"
                      className={"m-duck-chip" + (m.autoDuck ? " on" : "")}
                      title="Smart auto-ducking: ignores short/quiet sounds, 0.5s fade, 3s hold"
                      onClick={() => musicClient.toggleAutoDuck()}
                    >
                      Duck
                    </button>
                    {m.autoDuck && <DuckThresholdButton thresholdDb={m.duckThresholdDb} ducking={m.ducking} />}
                  </div>
                </div>
              </div>
            </div>

            {/* Universal Search & Smart URL Paste */}
            <form className="m-search-bar" onSubmit={(e) => void runSearch(e)}>
              <div className="m-search-sources">
                <Segmented
                  aria-label="Music search source"
                  value={searchSource}
                  onValueChange={(val) => {
                    const next = val as "auto" | "soundcloud" | "ytmusic" | "youtube";
                    setSearchSource(next);
                    try { localStorage.setItem("tiscord.music.search_source", next); } catch { /* ignore */ }
                  }}
                  items={[
                    { value: "auto", label: "Auto" },
                    { value: "soundcloud", label: "SoundCloud" },
                    { value: "ytmusic", label: "YT Music" },
                    { value: "youtube", label: "YouTube" },
                  ]}
                />
                <span className="m-mode-pill">
                  {isLikelyUrl(query)
                    ? "Link auto-detected"
                    : searchSource === "soundcloud"
                      ? "Direct SoundCloud search"
                      : searchSource === "ytmusic"
                        ? "YouTube Music search"
                        : searchSource === "youtube"
                          ? "YouTube search"
                          : "YT Music → SoundCloud"}
                </span>
              </div>
              <div className="m-search-row">
                <Input
                  placeholder="Search songs or paste YouTube / YT Music / SoundCloud / Spotify link…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  dir="auto"
                />
                <Button
                  type="submit"
                  variant="secondary"
                  icon={<Search size={14} />}
                  loading={searching}
                  disabled={!query.trim()}
                >
                  {isLikelyUrl(query) ? "Preview" : "Search"}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  icon={<Plus size={14} />}
                  loading={adding}
                  disabled={!query.trim()}
                  onClick={() => void enqueueInput({ query: query.trim() })}
                >
                  {isLikelyUrl(query) ? "Add Link" : "Quick Play"}
                </Button>
              </div>
            </form>

            {/* Search / URL Preview Results */}
            {results.length > 0 && (
              <div className="m-results-box">
                <div className="m-section-head">
                  <b>{resultPlaylistName ? `Spotify Playlist: ${resultPlaylistName}` : `Search Results (${results.length})`}</b>
                  <div style={{ display: "flex", gap: 6 }}>
                    {resultPlaylistName && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={adding}
                        onClick={() => void enqueueInput({ query: query.trim() })}
                      >
                        Queue All ({results.length})
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => { setResults([]); setResultPlaylistName(null); }}>
                      Close
                    </Button>
                  </div>
                </div>
                <div className="m-track-list compact">
                  {results.map((r, i) => (
                    <div key={`${r.source_url}-${i}`} className="m-track-row">
                      <div className="m-track-thumb">
                        <TrackArt src={r.thumbnail_url} fallback={<Music size={15} />} />
                      </div>
                      <div className="m-track-meta">
                        <b dir="auto">{r.title}</b>
                        <small dir="auto">
                          {r.artist || sourceLabel(r.source)}
                          {r.duration_ms > 0 ? ` · ${formatDuration(r.duration_ms)}` : ""}
                        </small>
                      </div>
                      <span className={sourceBadgeClass(r.source)}>{sourceLabel(r.source)}</span>
                      <div className="m-track-actions">
                        {isDj && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={adding}
                            onClick={() => void enqueueInput({ track: r, play_next: true })}
                          >
                            Next
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Plus size={13} />}
                          disabled={adding}
                          onClick={() => void enqueueInput({ track: r })}
                        >
                          Add
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Collaborative Queue */}
            <div className="m-queue-box">
              <div className="m-section-head">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <ListMusic size={16} />
                  <b>Queue ({st?.queue.length ?? 0})</b>
                  <span className="m-mode-pill" title="Queue fairness mode (JMusicBot FairQueue)">
                    {st?.settings.queue_mode === "fair" ? "FairQueue" : "Linear Queue"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {(st?.queue.length ?? 0) > 0 && (
                    <Button size="sm" variant="ghost" icon={<Save size={13} />} onClick={() => setTab("playlists")}>
                      Save List
                    </Button>
                  )}
                  {isDj && (st?.queue.length ?? 0) > 0 && (
                    <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => void clearQueue()}>
                      Clear
                    </Button>
                  )}
                </div>
              </div>

              {m.loading && !st ? (
                <div className="m-empty-box"><Spinner /></div>
              ) : !st || st.queue.length === 0 ? (
                <div className="m-empty-box small">
                  <Music size={22} />
                  <span>Queue is empty. Search a song or paste a Spotify / YouTube Music / SoundCloud link!</span>
                </div>
              ) : (
                <div className="m-track-list">
                  {st.queue.map((t, idx) => {
                    const isCur = t.id === st.playback.current_track_id;
                    const canRemove = isDj || t.requested_by === selfId;
                    return (
                      <div key={t.id} className={"m-track-row" + (isCur ? " active" : "")}>
                        <span className="m-idx">{isCur ? "▶" : idx + 1}</span>
                        <div className="m-track-thumb">
                          <TrackArt src={t.thumbnail_url} fallback={<Music size={15} />} />
                        </div>
                        <div className="m-track-meta">
                          <b dir="auto">{t.title}</b>
                          <small dir="auto">
                            {t.artist || "—"} · {t.requested_by_name}
                            {t.duration_ms > 0 ? ` · ${formatDuration(t.duration_ms)}` : ""}
                          </small>
                          {t.status === "error" && t.error_message && (
                            <small className="m-err-note" title={t.error_message}>{t.error_message}</small>
                          )}
                        </div>
                        <span className={sourceBadgeClass(t.source)}>{sourceLabel(t.source)}</span>
                        {t.status === "resolving" && <span className="m-status resolving">Loading…</span>}
                        {t.status === "ready" && <span className="m-status ready">Cached</span>}
                        {t.status === "error" && <span className="m-status error">Failed</span>}
                        <div className="m-track-actions">
                          {t.status === "error" ? (
                            <>
                              {(isDj || t.requested_by === selfId) && (
                                <button
                                  type="button"
                                  className="m-icon-btn"
                                  title="Retry loading this track"
                                  aria-label="Retry track"
                                  onClick={() => void control("retry", { track_id: t.id })}
                                >
                                  <RefreshCw size={13} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="m-icon-btn"
                                title="Search an alternative version"
                                aria-label="Search alternative"
                                onClick={() => {
                                  const q = [t.artist, t.title].filter(Boolean).join(" ");
                                  setQuery(q);
                                }}
                              >
                                <Search size={13} />
                              </button>
                            </>
                          ) : isDj && !isCur ? (
                            <>
                              <button type="button" className="m-icon-btn" title="Play now" onClick={() => void control("play_track", { track_id: t.id })}>
                                <Play size={13} />
                              </button>
                              <button type="button" className="m-icon-btn" title="Move up" disabled={idx === 0} onClick={() => void moveTrack(t.id, "up")}>
                                <ArrowUp size={13} />
                              </button>
                              <button type="button" className="m-icon-btn" title="Move down" disabled={idx === st.queue.length - 1} onClick={() => void moveTrack(t.id, "down")}>
                                <ArrowDown size={13} />
                              </button>
                            </>
                          ) : null}
                          {canRemove && (
                            <button type="button" className="m-icon-btn danger" title="Remove track" onClick={() => void removeTrack(t.id)}>
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : tab === "artists" ? (
          <div className="m-panel">
            <div className="m-card">
              <b>Artist Radio &amp; Multi-Artist Shuffle</b>
              <p className="set-hint">
                Search and verify the exact artist or singer first — pick one to play their top songs, or
                select multiple artists to shuffle fairly between them.
              </p>
              <form className="m-search-row" onSubmit={(e) => void runArtistSearch(e)}>
                <Input
                  placeholder="Search artist or singer (e.g. Daft Punk, Hayedeh, Shadmehr)…"
                  value={artistQuery}
                  onChange={(e) => setArtistQuery(e.target.value)}
                  dir="auto"
                />
                <Button
                  type="submit"
                  variant="primary"
                  icon={<Search size={14} />}
                  loading={artistSearching}
                  disabled={!artistQuery.trim()}
                >
                  Find Artist
                </Button>
              </form>
            </div>

            {selectedArtists.length > 0 && (
              <div className="m-card m-radio-tray">
                <div className="m-section-head">
                  <b>Selected Artists ({selectedArtists.length}/10)</b>
                  <Button size="sm" variant="ghost" onClick={() => setSelectedArtists([])}>
                    Clear
                  </Button>
                </div>
                <div className="m-artist-chips">
                  {selectedArtists.map((a) => (
                    <span key={`${a.source}:${a.id}`} className="m-artist-chip">
                      <TrackArt src={a.thumbnail_url} fallback={<UserCheck size={12} />} />
                      <span dir="auto">{a.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${a.name}`}
                        onClick={() => toggleArtistSelection(a)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="m-radio-actions">
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <Select
                      aria-label="Number of tracks"
                      value={radioCount}
                      onValueChange={setRadioCount}
                      items={[
                        { value: "10", label: "10 tracks" },
                        { value: "20", label: "20 tracks" },
                        { value: "30", label: "30 tracks" },
                        { value: "50", label: "50 tracks" },
                      ]}
                    />
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                      <Switch
                        checked={radioShuffle}
                        onCheckedChange={setRadioShuffle}
                        aria-label="Shuffle between artists"
                      />
                      <span>Shuffle mix</span>
                    </div>
                  </div>
                  <Button
                    variant="primary"
                    icon={<Shuffle size={14} />}
                    loading={radioStarting}
                    onClick={() => void launchArtistRadio()}
                  >
                    {selectedArtists.length === 1
                      ? `Play ${selectedArtists[0].name}`
                      : `Shuffle ${selectedArtists.length} Artists`}
                  </Button>
                </div>
              </div>
            )}

            <div className="m-queue-box">
              <div className="m-section-head">
                <b>{artistResults.length > 0 ? `Verify Artist (${artistResults.length})` : "Verified Artist Results"}</b>
              </div>
              {artistSearching ? (
                <div className="m-empty-box"><Spinner /></div>
              ) : artistResults.length === 0 ? (
                <div className="m-empty-box small">
                  <UserCheck size={22} />
                  <span>Search an artist above to verify their official profile before queuing songs.</span>
                </div>
              ) : (
                <div className="m-track-list">
                  {artistResults.map((a) => {
                    const selected = selectedArtists.some((x) => x.id === a.id && x.source === a.source);
                    return (
                      <div key={`${a.source}:${a.id}`} className={"m-track-row" + (selected ? " active" : "")}>
                        <div className="m-artist-avatar">
                          <TrackArt src={a.thumbnail_url} fallback={<UserCheck size={16} />} />
                        </div>
                        <div className="m-track-meta">
                          <b dir="auto" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                            {a.name}
                            <UserCheck size={13} style={{ color: "var(--ok)", flexShrink: 0 }} />
                          </b>
                          <small dir="auto">{a.subtitle || (a.source === "ytmusic" ? "YouTube Music Artist" : "SoundCloud Artist")}</small>
                        </div>
                        <span className={sourceBadgeClass(a.source)}>{sourceLabel(a.source)}</span>
                        <Button
                          size="sm"
                          variant={selected ? "primary" : "secondary"}
                          icon={selected ? <Check size={13} /> : <Plus size={13} />}
                          onClick={() => toggleArtistSelection(a)}
                        >
                          {selected ? "Selected" : "Select"}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : tab === "playlists" ? (
          <div className="m-panel">
            <div className="m-card">
              <b>Save Queue or Import Playlist</b>
              <p className="set-hint">
                Create reusable server playlists from the current queue or import directly from Spotify, YouTube Music, YouTube, or SoundCloud.
              </p>
              <div className="m-pl-form">
                <Input placeholder="Playlist name (e.g. Late Night Chill)" value={plName} onChange={(e) => setPlName(e.target.value)} dir="auto" />
                <Input placeholder="Optional Spotify / YT / SoundCloud playlist URL" value={plUrl} onChange={(e) => setPlUrl(e.target.value)} dir="auto" />
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button size="sm" variant="primary" loading={savingPl} disabled={!plName.trim() || !plUrl.trim()} onClick={() => void createPlaylist(false)}>
                    Import from URL
                  </Button>
                  <Button size="sm" variant="secondary" icon={<Save size={14} />} loading={savingPl} disabled={!plName.trim() || (st?.queue.length ?? 0) === 0} onClick={() => void createPlaylist(true)}>
                    Save Current Queue ({st?.queue.length ?? 0})
                  </Button>
                </div>
              </div>
            </div>

            <div className="m-queue-box">
              <div className="m-section-head"><b>Server Playlists ({st?.playlists.length ?? 0})</b></div>
              {!st || st.playlists.length === 0 ? (
                <div className="m-empty-box small">
                  <ListMusic size={22} />
                  <span>No saved playlists yet. Save the queue or import a Spotify playlist link above.</span>
                </div>
              ) : (
                <div className="m-track-list">
                  {st.playlists.map((pl) => {
                    const isAuto = st.settings.auto_playlist_id === pl.id;
                    return (
                      <div key={pl.id} className="m-track-row">
                        <div className="m-track-thumb">
                          <TrackArt src={pl.cover_url} fallback={<ListMusic size={15} />} />
                        </div>
                        <div className="m-track-meta">
                          <b dir="auto">{pl.name} {isAuto && <span className="m-src auto">Auto-Playlist</span>}</b>
                          <small>{pl.item_count} tracks{pl.source_url ? " · Imported" : " · Saved queue"}</small>
                        </div>
                        <div className="m-track-actions">
                          <Button size="sm" variant="primary" icon={<Play size={13} />} onClick={() => void queuePlaylist(pl.id)}>
                            Queue
                          </Button>
                          {isAdmin && (
                            <Button
                              size="sm"
                              variant={isAuto ? "secondary" : "ghost"}
                              onClick={() => void updateSettings({ auto_playlist_id: isAuto ? null : pl.id })}
                            >
                              {isAuto ? "Unset Auto" : "Set Auto"}
                            </Button>
                          )}
                          {(isDj || pl.created_by === selfId) && (
                            <button type="button" className="m-icon-btn danger" title="Delete playlist" onClick={() => void deletePlaylist(pl.id)}>
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : tab === "dj" ? (
          <div className="m-panel">
            <div className="m-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <b>Your Music Role: <span className={roleBadge.cls}>{roleBadge.text}</span></b>
                  <p className="set-hint">
                    <b>Listeners</b> can search, queue tracks, import playlists, remove their own tracks, and vote-skip.{" "}
                    <b>DJs</b> can force-skip, pause, seek, reorder, play next, clear queue, shuffle, and adjust server volume.
                  </p>
                </div>
              </div>
            </div>

            <div className="m-card">
              <b>Server DJ Configuration {!isAdmin && <small style={{ color: "var(--mut)" }}>(Server Admin only)</small>}</b>
              <div className="m-dj-grid">
                <div className="field">
                  <label>Dedicated DJ Role (JMusicBot-style)</label>
                  <Select
                    aria-label="DJ Role"
                    value={st?.settings.dj_role_id ?? ""}
                    disabled={!isAdmin || djSaving}
                    onValueChange={(val) => void updateSettings({ dj_role_id: val || null })}
                    items={[
                      { value: "", label: "Admins & Manage Music perm only" },
                      ...selectableRoles.map((r) => ({ value: r.id, label: `${r.icon ? r.icon + " " : ""}${r.name}` })),
                    ]}
                  />
                </div>
                <div className="field">
                  <label>Queue Algorithm</label>
                  <Select
                    aria-label="Queue algorithm"
                    value={st?.settings.queue_mode ?? "fair"}
                    disabled={!isAdmin || djSaving}
                    onValueChange={(val) => void updateSettings({ queue_mode: val })}
                    items={[
                      { value: "fair", label: "FairQueue — Interleave by requester (JMusicBot)" },
                      { value: "linear", label: "Linear — First-In, First-Out" },
                    ]}
                  />
                </div>
                <div className="field">
                  <label>Server Master Volume ({st?.settings.volume ?? 80}%)</label>
                  <input
                    type="range"
                    className="ui-slider"
                    min={0}
                    max={200}
                    disabled={!isDj}
                    value={st?.settings.volume ?? 80}
                    style={{ "--pct": `${((st?.settings.volume ?? 80) / 200) * 100}%` } as React.CSSProperties}
                    onChange={(e) => void control("set_volume", { volume: Number(e.target.value) })}
                  />
                </div>
                <div className="field">
                  <label>Vote-Skip Threshold ({st?.settings.vote_skip_ratio ?? 50}%)</label>
                  <input
                    type="range"
                    className="ui-slider"
                    min={10}
                    max={100}
                    step={5}
                    disabled={!isAdmin || djSaving}
                    value={st?.settings.vote_skip_ratio ?? 50}
                    style={{ "--pct": `${st?.settings.vote_skip_ratio ?? 50}%` } as React.CSSProperties}
                    onChange={(e) => void updateSettings({ vote_skip_ratio: Number(e.target.value) })}
                  />
                </div>
                <div className="field">
                  <label>Auto-Playlist Shuffle (MusicBot)</label>
                  <Switch
                    checked={Boolean(st?.settings.auto_playlist_shuffle)}
                    disabled={!isAdmin || djSaving}
                    onCheckedChange={(val) => void updateSettings({ auto_playlist_shuffle: val })}
                    aria-label="Shuffle fallback tracks"
                  />
                </div>
                <div className="field">
                  <label>Auto-Yield on Request</label>
                  <Switch
                    checked={Boolean(st?.settings.auto_playlist_auto_skip)}
                    disabled={!isAdmin || djSaving}
                    onCheckedChange={(val) => void updateSettings({ auto_playlist_auto_skip: val })}
                    aria-label="Skip auto-playlist when user queues"
                  />
                </div>
              </div>
            </div>

            {st && (
              <div className="m-card">
                <b>Media Engine Diagnostics</b>
                <div className="m-diag-grid">
                  <div className="m-diag-item">
                    <span>Resolver Engine</span>
                    <b className="ok">Native Rust (Zero external deps)</b>
                  </div>
                  <div className="m-diag-item">
                    <span>YouTube / YT Music</span>
                    <b className="ok">
                      InnerTube{st.engine.youtube_cookie_configured ? " + Cookie" : " (No Cookie)"}
                    </b>
                  </div>
                  <div className="m-diag-item">
                    <span>SoundCloud</span>
                    <b className="ok">API v2 (Auto client_id)</b>
                  </div>
                  <div className="m-diag-item">
                    <span>Spotify Mode</span>
                    <b className="ok">
                      {st.engine.spotify_api_configured ? "Official API" : "Key-free Embed"}
                    </b>
                  </div>
                  <div className="m-diag-item">
                    <span>Audio Cache</span>
                    <b>{st.engine.cache_limit_mb} MB LRU</b>
                  </div>
                  <div className="m-diag-item">
                    <span>Fallback Instances</span>
                    <b>{st.engine.invidious_fallbacks} Invidious · {st.engine.piped_fallbacks} Piped</b>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="m-panel">
            {/* Built-in Interactive Apps Showcase */}
            <div className="m-card">
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                <Sparkles size={16} />
                <b>Interactive Bot Apps</b>
              </div>
              <p className="set-hint">
                Unlike traditional chat-only bots, Tiscord Bots ship with rich embedded UI panels directly inside your server.
              </p>
              <div className="m-app-grid">
                {(appsData?.built_in_apps ?? [
                  {
                    id: "music-player",
                    name: "Music Player",
                    tagline: "Collaborative native Rust player with YouTube Music, SoundCloud & Spotify playlist import.",
                    category: "Audio & Media",
                    ui_mode: "embedded_panel",
                    available: !isEncrypted,
                    enabled: !isEncrypted,
                    capabilities: [
                      "Live search & smart URL paste",
                      "Spotify playlist → YouTube auto-matching",
                      "JMusicBot FairQueue & DJ Role",
                      "Persistent queue & Auto-Playlist",
                    ],
                  },
                ]).map((app) => (
                  <div key={app.id} className="m-app-card">
                    <div className="m-app-icon"><Music size={22} /></div>
                    <div className="m-app-body">
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <b>{app.name}</b>
                        <span className="m-src auto">{app.category}</span>
                      </div>
                      <p>{app.tagline}</p>
                      <div className="m-cap-list">
                        {app.capabilities.map((c) => (
                          <span key={c}><Check size={12} /> {c}</span>
                        ))}
                      </div>
                    </div>
                    <Button size="sm" variant="primary" disabled={!app.available} onClick={() => setTab("player")}>
                      {app.available ? "Launch UI" : "E2EE Blocked"}
                    </Button>
                  </div>
                ))}
              </div>
            </div>

            {/* Bots installed in this server */}
            {appsData && appsData.guild_bots.length > 0 && (
              <div className="m-card">
                <b>Installed Server Bots ({appsData.guild_bots.length})</b>
                <div className="m-track-list compact">
                  {appsData.guild_bots.map((b) => (
                    <div key={b.id} className="m-track-row">
                      <div className="m-track-thumb"><Bot size={16} /></div>
                      <div className="m-track-meta">
                        <b>{b.username} <span className="bot-tag">BOT</span></b>
                        <small>{b.bio || `${b.commands.length} slash commands registered`}</small>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Personal Bot Accounts Manager (/api/bots) */}
            <div className="m-card">
              <b>Developer · My Bot Accounts</b>
              <p className="set-hint">Create bot accounts, copy tokens, and invite them to non-encrypted servers you manage.</p>

              {revealedToken && (
                <div className="m-token-box">
                  <KeyRound size={15} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b>One-time token for {revealedToken.name}</b>
                    <code>{revealedToken.token}</code>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Copy size={13} />}
                    onClick={() => {
                      void navigator.clipboard.writeText(revealedToken.token);
                      toast("Bot token copied", "info");
                    }}
                  >
                    Copy
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRevealedToken(null)}>Hide</Button>
                </div>
              )}

              <form className="m-bot-create" onSubmit={(e) => void createBotAccount(e)}>
                <Input placeholder="Bot username (dj-helper)" value={newBotName} onChange={(e) => setNewBotName(e.target.value)} />
                <Input placeholder="Short description (optional)" value={newBotBio} onChange={(e) => setNewBotBio(e.target.value)} />
                <Button type="submit" size="sm" variant="primary" loading={creatingBot} disabled={!newBotName.trim()} icon={<Plus size={14} />}>
                  Create Bot
                </Button>
              </form>

              {myBots.length > 0 && (
                <div className="m-track-list compact" style={{ marginTop: 10 }}>
                  {myBots.map((bot) => (
                    <div key={bot.id} className="m-track-row">
                      <div className="m-track-thumb"><Bot size={16} /></div>
                      <div className="m-track-meta">
                        <b>{bot.username}</b>
                        <small>{bot.bio || "Bot account"}</small>
                      </div>
                      <div className="m-track-actions">
                        {appsData?.can_manage_server && !isEncrypted && (
                          <Button size="sm" variant="secondary" onClick={() => void inviteBot(bot.id)}>
                            Add to Server
                          </Button>
                        )}
                        <button type="button" className="m-icon-btn" title="Regenerate token" onClick={() => void regenBotToken(bot)}>
                          <RefreshCw size={13} />
                        </button>
                        <button type="button" className="m-icon-btn danger" title="Delete bot" onClick={() => void removeBot(bot)}>
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

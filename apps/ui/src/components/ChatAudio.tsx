import { Download, Mic, Music, Pause, Play, Square, Trash2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { mp3Cover } from "../lib/mp3Cover";
import { getSettings } from "../lib/settings";
import { toast } from "../lib/toast";

function time(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

export function ChatAudio({ url, name, size, download }: {
  url: string; name: string; size: string; download: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [cover, setCover] = useState("");
  const message = /^voice-\d+\.(webm|ogg|mp4)$/i.test(name);
  useEffect(() => {
    if (!/\.mp3$/i.test(name)) return;
    let art = "";
    const abort = new AbortController();
    fetch(url, { signal: abort.signal, headers: { Range: "bytes=0-5242879" } })
      .then(r => r.arrayBuffer()).then(buffer => {
        if (abort.signal.aborted) return;
        const picture = mp3Cover(new Uint8Array(buffer));
        if (picture) {
          art = URL.createObjectURL(picture);
          setCover(art);
        }
      }).catch(() => {});
    return () => { abort.abort(); if (art) URL.revokeObjectURL(art); };
  }, [name, url]);

  return <div className="att-audio-card">
    <audio ref={audio} src={url} preload="metadata"
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onDurationChange={e => {
        const d = e.currentTarget.duration;
        if (Number.isFinite(d)) setDuration(d);
      }}
      onTimeUpdate={e => setPosition(e.currentTarget.currentTime)}
      onEnded={e => { if (!duration) setDuration(e.currentTarget.currentTime); }}
    />
    <div className="audio-art">{cover ? <img src={cover} alt="" /> : message ? <Mic /> : <Music />}</div>
    <div className="audio-details">
      <b dir="auto" title={name}>{message ? "Voice message" : name.replace(/\.[^.]+$/, "")}</b>
      <small>{time(position)} / {duration ? time(duration) : "–:––"} · {size}</small>
    </div>
    <button type="button" aria-label="Download audio" onClick={download}><Download size={16} /></button>
    <button type="button" className="audio-play" aria-label={playing ? "Pause" : "Play"}
      onClick={() => playing ? audio.current?.pause() : void audio.current?.play().catch(() => toast("Cannot play this audio", "error"))}>
      {playing ? <Pause size={17} /> : <Play size={17} fill="currentColor" />}
    </button>
    <input type="range" min={0} max={duration || position || 1} step="any" value={position}
      aria-label="Seek" className="ui-slider" disabled={!duration}
      style={{ "--pct": (duration ? position / duration * 100 : 0) + "%" } as React.CSSProperties}
      onChange={e => { audio.current!.currentTime = e.currentTarget.valueAsNumber; }} />
    <div className="audio-volume">
      <button type="button" aria-label={muted || !volume ? "Unmute audio" : "Mute audio"}
        onClick={() => {
          if (!volume) { setVolume(1); audio.current!.volume = 1; }
          const next = !muted && volume > 0;
          audio.current!.muted = next;
          setMuted(next);
        }}>
        {muted || !volume ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
      <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume}
        aria-label="Audio volume" onChange={e => {
          audio.current!.muted = false;
          setMuted(false);
          audio.current!.volume = e.currentTarget.valueAsNumber;
          setVolume(e.currentTarget.valueAsNumber);
        }} />
    </div>
  </div>;
}

export function VoiceRecorder({ onFile, disabled }: { onFile: (file: File) => void; disabled: boolean }) {
  const current = useRef<MediaRecorder | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "recording">("idle");
  const [elapsed, setElapsed] = useState(0);
  const live = useRef(false);
  function release() {
    const recorder = current.current;
    current.current = null;
    if (recorder?.state === "recording") recorder.stop();
    recorder?.stream.getTracks().forEach(t => t.stop());
  }
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; release(); };
  }, []);
  useEffect(() => {
    if (state !== "recording") return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - start) / 1000), 250);
    return () => clearInterval(timer);
  }, [state]);

  async function record() {
    setState("starting");
    let stream: MediaStream | undefined;
    try {
      const mime = ["audio/webm", "audio/ogg", "audio/mp4"].find(m => MediaRecorder.isTypeSupported(m));
      if (!mime) throw new Error("Audio recording is unavailable");
      const deviceId = getSettings().inputDeviceId;
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId } : true });
      if (!live.current) { stream.getTracks().forEach(t => t.stop()); return; }
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      current.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        if (current.current !== recorder) return;
        release();
        setState("idle");
        if (chunks.length) onFile(new File(chunks, "voice-" + Date.now() + "." + mime.split("/")[1], { type: mime }));
        else toast("No audio recorded", "error");
      };
      recorder.onerror = () => {
        release(); setState("idle"); toast("Recording failed", "error");
      };
      recorder.start();
      setElapsed(0);
      setState("recording");
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      if (live.current) {
        setState("idle");
        toast(e instanceof Error ? e.message : "Cannot access microphone", "error");
      }
    }
  }

  return state === "recording" ? <div className="voice-recording">
    <button type="button" aria-label="Discard recording" onClick={() => { release(); setState("idle"); }}><Trash2 size={16} /></button>
    <span>{time(elapsed)}</span>
    <button type="button" aria-label="Stop and preview" title="Stop and preview" onClick={() => current.current?.stop()}><Square size={15} fill="currentColor" /></button>
  </div> : <button type="button" className="ico-btn" title="Record voice message" aria-label="Record voice message"
    disabled={disabled || state === "starting"} onClick={() => void record()}><Mic size={17} /></button>;
}

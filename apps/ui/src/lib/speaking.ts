import { type Participant, type Room, Track } from "livekit-client";

// Only the display uses this detector. It never gates, amplifies or plays audio.
const SAMPLE_MS = 20;
const HOLD_MS = 150;

export class SpeechActivity {
  speaking = false;
  private hits = 0;
  private lastLoud = -Infinity;
  private floor = -70;
  private quietest = Infinity;
  private frames = 0;

  sample(db: number, now: number) {
    // Estimate background from the quietest part of each half-second, not peaks.
    // Cap the threshold so sustained speech doesn't train the detector to ignore it.
    this.quietest = Math.min(this.quietest, db);
    if (++this.frames === 25) {
      this.floor = Math.max(-80, Math.min(-46, this.quietest));
      this.frames = 0;
      this.quietest = Infinity;
    }
    const threshold = Math.max(-55, this.floor + 8) - (this.speaking ? 4 : 0);
    if (db >= threshold) {
      this.hits = now - this.lastLoud <= 60 ? this.hits + 1 : 1;
      this.lastLoud = now;
      // A single click can straddle two adjacent analysis windows.
      if (this.hits >= 3) this.speaking = true;
    } else {
      this.hits = 0;
      if (now - this.lastLoud >= HOLD_MS) this.speaking = false;
    }
    return this.speaking;
  }
}

class MicMeter {
  private source: MediaStreamAudioSourceNode;
  private filter: BiquadFilterNode;
  private analyser: AnalyserNode;
  private samples = new Float32Array(1024);
  private activity?: SpeechActivity;
  lastDb = -100;
  get speaking() { return this.activity?.speaking ?? false; }

  constructor(readonly ctx: AudioContext, readonly track: MediaStreamTrack) {
    // Use the processed local track or the decoded remote mic, never a mixed stream.
    this.source = ctx.createMediaStreamSource(new MediaStream([track]));
    this.filter = ctx.createBiquadFilter();
    this.filter.type = "highpass";
    this.filter.frequency.value = 100;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = this.samples.length;
    this.source.connect(this.filter);
    this.filter.connect(this.analyser);
  }

  update(now: number) {
    const previous = this.speaking;
    if (!this.track.enabled || this.track.muted || this.track.readyState !== "live") {
      this.activity = undefined;
      this.lastDb = -100;
    } else {
      this.analyser.getFloatTimeDomainData(this.samples);
      let energy = 0;
      for (let i = 0; i < this.samples.length; i++) energy += this.samples[i] ** 2;
      const rawDb = 10 * Math.log10(energy / this.samples.length);
      this.lastDb = Number.isFinite(rawDb) ? Math.max(-100, Math.min(0, rawDb)) : -100;
      this.activity ??= new SpeechActivity();
      this.activity.sample(rawDb, now);
    }
    return previous !== this.speaking;
  }

  disconnect() {
    this.source.disconnect();
    this.filter.disconnect();
    this.analyser.disconnect();
  }
}

export class SpeakingMonitor {
  private meters = new Map<Participant, MicMeter>();
  private timer?: number;

  constructor(private changed: () => void) {}

  // Reconcile on room events. All microphones share LiveKit's context and one timer.
  sync(room: Room, localEnabled: boolean) {
    const local = room.localParticipant;
    const ctx = local.audioContext;
    const active = new Set<Participant>();
    const retained = new Set<Participant>();
    for (const p of [local, ...room.remoteParticipants.values()]) {
      if (!p.isMicrophoneEnabled || (p === local && !localEnabled)) continue;
      const track = p.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack;
      if (!track || track.readyState !== "live") continue;
      let meter = this.meters.get(p);
      if (meter && (meter.ctx !== ctx || meter.track !== track || ctx?.state !== "running")) {
        meter.disconnect();
        this.meters.delete(p);
        meter = undefined;
      }
      if (!meter && ctx?.state === "running") {
        try {
          meter = new MicMeter(ctx, track);
          this.meters.set(p, meter);
        } catch { /* Web Audio may not support this track. Use LiveKit below. */ }
      }
      if (meter) retained.add(p);
      const speaking = meter ? meter.speaking : p.isSpeaking && !p.getTrackPublication(Track.Source.ScreenShareAudio);
      if (track.enabled && !track.muted && speaking) active.add(p);
    }
    for (const [p, meter] of this.meters) {
      if (!retained.has(p)) {
        meter.disconnect();
        this.meters.delete(p);
      }
    }
    if (!this.meters.size) this.clear();
    else this.timer ??= window.setInterval(() => {
      const now = performance.now();
      let dirty = false;
      for (const meter of this.meters.values()) {
        if (meter.ctx.state !== "running" || meter.track.readyState === "ended" || meter.update(now)) dirty = true;
      }
      if (dirty) this.changed();
    }, SAMPLE_MS);
    return active;
  }

  /** Returns the loudest remote microphone level in dB (-100..0), or null if no remote meter is active. */
  maxRemoteDb(room: Room): number | null {
    let max: number | null = null;
    for (const [p, meter] of this.meters) {
      if (p === room.localParticipant) continue;
      if (meter.track.readyState !== "live" || meter.track.muted || !meter.track.enabled) continue;
      max = max === null ? meter.lastDb : Math.max(max, meter.lastDb);
    }
    return max;
  }

  clear() {
    window.clearInterval(this.timer);
    this.timer = undefined;
    for (const meter of this.meters.values()) meter.disconnect();
    this.meters.clear();
  }
}

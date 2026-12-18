// Microphone processing chain, attached to the LiveKit mic track:
//   mic -> [echo cancellation] -> [denoise] -> [AGC] -> [voice gate] -> input volume
// RNNoise (xiph, BSD-3) runs in an AudioWorklet via @sapphi-red/web-noise-suppressor (MIT).
import {
  NoiseGateWorkletNode,
  RnnoiseWorkletNode,
  loadRnnoise,
} from "@sapphi-red/web-noise-suppressor";
import noiseGateWorklet from "@sapphi-red/web-noise-suppressor/noiseGateWorklet.js?url&no-inline";
import rnnoiseWorklet from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import rnnoiseWasm from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasm from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import {
  LocalAudioTrack,
  Track,
  type AudioProcessorOptions,
  type LocalParticipant,
  type TrackProcessor,
} from "livekit-client";

import sonoraWasm from "../../sonora-wasm/sonora.wasm?url";
import sonoraWorklet from "./sonora.worklet.js?url&no-inline";
import type { Settings } from "./settings";

interface MicChain {
  denoise: "rnnoise" | "sonora" | null;
  sonoraEcho: boolean;
  sonoraGain: boolean;
  gain: number; // 1.0 = unity
  gateDb: number | null; // null = no gate
}

export interface MicPlayback {
  context: AudioContext;
  mix: GainNode;
}

const loadedWorklets = new WeakMap<AudioContext, Map<string, Promise<void>>>();

let rnnoisePromise: Promise<ArrayBuffer> | undefined;
const loadRnnoiseWasm = () => (rnnoisePromise ??= loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm }).catch(error => {
  rnnoisePromise = undefined;
  throw error;
}));

let sonoraPromise: Promise<WebAssembly.Module> | undefined;
const loadSonoraWasm = () => (sonoraPromise ??= fetch(sonoraWasm).then(async response => {
  if (!response.ok) throw new Error("Could not load Sonora audio processing");
  return WebAssembly.compile(await response.arrayBuffer());
}).catch(error => {
  sonoraPromise = undefined;
  throw error;
}));

export function preloadMicProcessing(settings: Settings) {
  if (settings.noiseSuppression === "strong") void loadRnnoiseWasm().catch(() => {});
  if (settings.noiseSuppression === "sonora" || settings.autoGainControl === "sonora" ||
      settings.echoCancellation === "sonora") {
    void loadSonoraWasm().catch(() => {});
  }
}

const chainFor = ({ noiseSuppression, echoCancellation, autoGainControl, inputVolume, sensitivity }: Settings): MicChain => ({
  denoise: noiseSuppression === "strong" ? "rnnoise" : noiseSuppression === "sonora" ? "sonora" : null,
  sonoraEcho: echoCancellation === "sonora",
  sonoraGain: autoGainControl === "sonora",
  gain: inputVolume / 100,
  gateDb: sensitivity > 0 ? -80 + sensitivity * 0.7 : null,
});

export const micCaptureOptions = (settings: Settings) => ({
  deviceId: settings.inputDeviceId,
  echoCancellation: settings.echoCancellation === "built-in",
  autoGainControl: settings.autoGainControl === "built-in",
  noiseSuppression: settings.noiseSuppression === "standard",
  channelCount: 1,
});

export function micSettingsChanged(s: Settings, previous: Settings) {
  return s.inputDeviceId !== previous.inputDeviceId || s.echoCancellation !== previous.echoCancellation ||
    s.autoGainControl !== previous.autoGainControl || s.noiseSuppression !== previous.noiseSuppression ||
    s.inputVolume !== previous.inputVolume || s.sensitivity !== previous.sensitivity;
}

export async function publishProcessedMicrophone(
  participant: LocalParticipant,
  settings: Settings,
  shouldPublish: () => boolean,
  playback: MicPlayback | null,
) {
  // LiveKit assigns the room's audio context only after creating the track.
  const [track] = await participant.createTracks({ audio: micCaptureOptions(settings) });
  let published = false;
  try {
    if (!(track instanceof LocalAudioTrack)) throw new Error("Could not create microphone track");
    if (!shouldPublish()) return;
    await track.setProcessor(new MicProcessor(settings, playback));
    if (!shouldPublish()) return;
    await participant.publishTrack(track);
    published = true;
  } finally {
    if (!published) track?.stop();
  }
}

export async function applyMicSettings(participant: LocalParticipant, settings: Settings) {
  const track = participant.getTrackPublication(Track.Source.Microphone)?.track;
  if (!(track instanceof LocalAudioTrack)) return;
  const processor = track.getProcessor();
  if (processor instanceof MicProcessor) await processor.applySettings(track, settings);
}

interface MicGraph extends Pick<MicChain, "denoise" | "sonoraEcho" | "sonoraGain" | "gateDb"> {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  head: AudioNode;
  worklets: AudioWorkletNode[];
  echoWorklet?: AudioWorkletNode;
}

function disconnectWorklets(worklets: AudioWorkletNode[]) {
  for (const worklet of worklets) {
    worklet.disconnect();
    if (worklet instanceof RnnoiseWorkletNode) worklet.destroy();
    else {
      if (!(worklet instanceof NoiseGateWorkletNode)) worklet.port.postMessage("destroy");
      worklet.port.close();
    }
  }
}

export class MicProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  name = "tiscord-mic";
  processedTrack?: MediaStreamTrack;

  private ctx?: AudioContext;
  private graph?: MicGraph;
  private gainNode?: GainNode;
  private input?: MediaStreamTrack;
  private chain: MicChain;
  private capture: ReturnType<typeof micCaptureOptions>;
  private settingsQueue = Promise.resolve();
  private building: Promise<void> = Promise.resolve();
  private rebuildTimer?: number;

  constructor(settings: Settings, private playback: MicPlayback | null = null) {
    this.chain = chainFor(settings);
    this.capture = micCaptureOptions(settings);
  }

  async init(opts: AudioProcessorOptions) {
    this.input = opts.track;
    // Sharing the playback clock keeps the AEC reference aligned with capture.
    const ctx = this.ctx = this.playback?.context ?? new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    try {
      // Keep the published track and its gain node stable across graph changes.
      const dest = ctx.createMediaStreamDestination();
      this.processedTrack = dest.stream.getAudioTracks()[0];
      const gain = this.gainNode = ctx.createGain();
      gain.gain.value = this.chain.gain;
      gain.connect(dest);
      await ctx.resume();
      await this.build();
    } catch (error) {
      await this.destroy();
      throw error;
    }
  }

  // Only for the unpublished test track. Tap after the gate and input gain.
  connectMonitor(analyser: AnalyserNode) {
    if (!this.gainNode) throw new Error("Microphone processor unavailable");
    this.gainNode.connect(analyser);
  }

  async restart(opts: AudioProcessorOptions) {
    // LiveKit restores the mute state only after the new input has been connected.
    if (opts.localTrack?.isMuted) opts.track.enabled = false;
    this.input = opts.track;
    await this.build();
  }

  async destroy() {
    window.clearTimeout(this.rebuildTimer);
    const ctx = this.ctx;
    this.ctx = undefined;
    this.input = undefined;
    this.disconnectGraph();
    this.gainNode?.disconnect();
    this.gainNode = undefined;
    this.processedTrack?.stop();
    this.processedTrack = undefined;
    if (ctx && ctx !== this.playback?.context) await ctx.close().catch(() => {});
  }

  applySettings(track: LocalAudioTrack, settings: Settings) {
    // Serialize device changes on this processor without blocking mute or PTT on asset loads.
    const applying = this.settingsQueue.then(() => this.updateSettings(track, settings));
    this.settingsQueue = applying.catch(() => {});
    return applying;
  }

  private async updateSettings(track: LocalAudioTrack, settings: Settings) {
    const next = chainFor(settings);
    const capture = micCaptureOptions(settings);
    if (this.capture.deviceId === capture.deviceId && this.capture.echoCancellation === capture.echoCancellation &&
        this.capture.autoGainControl === capture.autoGainControl && this.capture.noiseSuppression === capture.noiseSuppression) {
      await this.configure(next);
      return;
    }

    // Load the new worklets before reopening the mic. The rebuilt graph then
    // starts with the new capture constraints and avoids applying either effect twice.
    const ctx = this.ctx;
    if (!ctx) return;
    await this.loadChain(ctx, next);
    if (this.ctx !== ctx) return;
    window.clearTimeout(this.rebuildTimer);
    await this.building;
    if (this.ctx !== ctx) return;
    const previous = this.chain;
    this.setChain(next);
    try {
      await track.restartTrack(capture);
      this.capture = capture;
    } catch (error) {
      this.setChain(previous);
      // LiveKit stops the original capture before acquiring its replacement.
      if (this.ctx === ctx) await track.restartTrack(this.capture).catch(() => {});
      throw error;
    }
  }

  private setChain(next: MicChain) {
    this.chain = next;
    if (this.gainNode) this.gainNode.gain.value = next.gain;
  }

  // Volume is instant. Debounce gate changes during slider drags.
  private async configure(next: MicChain) {
    const previous = this.chain;
    this.setChain(next);
    if (!this.input) return;
    if (next.denoise !== this.graph?.denoise || next.sonoraEcho !== this.graph?.sonoraEcho ||
        next.sonoraGain !== this.graph?.sonoraGain) {
      window.clearTimeout(this.rebuildTimer);
      try {
        await this.build();
      } catch (error) {
        // A later device restart must use the working effects, even if the new module is still unavailable.
        this.chain = { ...previous, gain: next.gain };
        throw error;
      }
      return;
    }
    if (next.gateDb !== this.graph?.gateDb) {
      window.clearTimeout(this.rebuildTimer);
      this.rebuildTimer = window.setTimeout(() => void this.build().catch(error => console.warn("mic chain", error)), 120);
    }
  }

  private ensureWorklet(ctx: AudioContext, url: string) {
    let modules = loadedWorklets.get(ctx);
    if (!modules) {
      modules = new Map();
      loadedWorklets.set(ctx, modules);
    }
    const existing = modules.get(url);
    if (existing) return existing;
    const loading = ctx.audioWorklet.addModule(url).catch(error => {
      modules.delete(url);
      throw error;
    });
    modules.set(url, loading);
    return loading;
  }

  private loadChain(ctx: AudioContext, { denoise, sonoraEcho, sonoraGain, gateDb }: MicChain) {
    if (sonoraEcho && !this.playback) throw new Error("Sonora echo cancellation requires a voice playback context");
    const rnnoise = denoise === "rnnoise";
    const sonora = denoise === "sonora" || sonoraEcho || sonoraGain;
    return Promise.all([
      rnnoise ? loadRnnoiseWasm() : undefined,
      sonora ? loadSonoraWasm() : undefined,
      rnnoise ? this.ensureWorklet(ctx, rnnoiseWorklet) : undefined,
      sonora ? this.ensureWorklet(ctx, sonoraWorklet) : undefined,
      gateDb !== null ? this.ensureWorklet(ctx, noiseGateWorklet) : undefined,
    ]);
  }

  private disconnectGraph() {
    const graph = this.graph;
    if (!graph) return;
    graph.source.disconnect(graph.head);
    if (graph.echoWorklet) this.playback?.mix.disconnect(graph.echoWorklet, 0, 1);
    disconnectWorklets(graph.worklets);
    this.graph = undefined;
  }

  private build() {
    const build = this.building.then(() => this.buildNow());
    this.building = build.catch(() => {});
    return build;
  }

  private async buildNow(): Promise<void> {
    const { ctx, input, gainNode: gain } = this;
    if (!ctx || !input || !gain) return;
    const chain = this.chain;
    const { denoise, sonoraEcho, sonoraGain, gateDb } = chain;
    const previous = this.graph;
    if (previous?.track === input && previous.denoise === denoise &&
        previous.sonoraEcho === sonoraEcho && previous.sonoraGain === sonoraGain && previous.gateDb === gateDb) return;

    // Keep audio flowing through the old graph while the next graph's assets load.
    const [wasmBinary, sonoraModule] = await this.loadChain(ctx, chain);
    if (this.ctx !== ctx || this.input !== input) return;
    if (denoise !== this.chain.denoise || sonoraEcho !== this.chain.sonoraEcho || sonoraGain !== this.chain.sonoraGain ||
        gateDb !== this.chain.gateDb) return this.buildNow();

    const source = previous?.track === input ? previous.source : ctx.createMediaStreamSource(new MediaStream([input]));
    const worklets: AudioWorkletNode[] = [];
    let echoWorklet: AudioWorkletNode | undefined;
    const addSonora = (module: WebAssembly.Module, echo: boolean, gain: boolean, denoise: boolean) => {
      const captureLatency = echo ? (input.getSettings() as MediaTrackSettings & { latency?: number }).latency : 0;
      const delayMs = echo ? Math.round(1000 * ((ctx.baseLatency ?? 0) + (ctx.outputLatency ?? 0) +
        (captureLatency ?? 0))) : 0;
      const node = new AudioWorkletNode(ctx, "tiscord-sonora", {
        numberOfInputs: echo ? 2 : 1,
        channelCount: 1,
        channelCountMode: "explicit",
        outputChannelCount: [1],
        processorOptions: { module, echo, delayMs, gain, denoise },
      });
      worklets.push(node);
      if (echo) {
        this.playback?.mix.connect(node, 0, 1);
        echoWorklet = node;
      }
    };
    let head: AudioNode;
    try {
      // When RNNoise is selected, cancel echo before it and apply AGC after it.
      if (sonoraModule && sonoraEcho && wasmBinary) addSonora(sonoraModule, true, false, false);
      if (wasmBinary) worklets.push(new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary }));
      if (sonoraModule) {
        const echo = sonoraEcho && !wasmBinary;
        if (echo || sonoraGain || denoise === "sonora") addSonora(sonoraModule, echo, sonoraGain, denoise === "sonora");
      }
      if (gateDb !== null) {
        worklets.push(new NoiseGateWorkletNode(ctx, {
          openThreshold: gateDb,
          closeThreshold: gateDb - 4,
          holdMs: 250,
          maxChannels: 1,
        }));
      }
      worklets.forEach((worklet, i) => worklet.connect(worklets[i + 1] ?? gain));
      head = worklets[0] ?? gain;
      source.connect(head);
    } catch (error) {
      if (echoWorklet) this.playback?.mix.disconnect(echoWorklet, 0, 1);
      disconnectWorklets(worklets);
      throw error;
    }
    this.disconnectGraph();
    this.graph = { track: input, source, head, worklets, echoWorklet, denoise, sonoraEcho, sonoraGain, gateDb };
  }
}

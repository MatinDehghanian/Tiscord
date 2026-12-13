// Microphone processing chain, attached to the LiveKit mic track:
//   mic -> [RNNoise denoise] -> [voice gate] -> input volume -> published track
// RNNoise (xiph, BSD-3) runs in an AudioWorklet via @sapphi-red/web-noise-suppressor (MIT).
import {
  NoiseGateWorkletNode,
  RnnoiseWorkletNode,
  loadRnnoise,
} from "@sapphi-red/web-noise-suppressor";
import noiseGateWorklet from "@sapphi-red/web-noise-suppressor/noiseGateWorklet.js?url";
import rnnoiseWorklet from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import rnnoiseWasm from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasm from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import {
  LocalAudioTrack,
  type AudioCaptureOptions,
  type AudioProcessorOptions,
  type LocalParticipant,
  type Track,
  type TrackProcessor,
} from "livekit-client";

import type { NoiseMode } from "./settings";

export interface MicChain {
  denoise: boolean;
  gain: number; // 1.0 = unity
  gateDb: number | null; // null = no gate
}

let wasmPromise: Promise<ArrayBuffer> | null = null;
const loadWasm = () => (wasmPromise ??= loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm }).catch(error => {
  wasmPromise = null;
  throw error;
}));

export function preloadNoiseSuppression() {
  void loadWasm().catch(() => {});
}

export const chainFor = (mode: NoiseMode, volumePct: number, sensitivity: number): MicChain => ({
  denoise: mode === "strong",
  gain: volumePct / 100,
  gateDb: sensitivity > 0 ? -80 + sensitivity * 0.7 : null,
});

export async function publishProcessedMicrophone(
  participant: LocalParticipant,
  capture: Omit<AudioCaptureOptions, "processor">,
  processor: MicProcessor,
  shouldPublish: () => boolean,
) {
  // LiveKit assigns the room's audio context only after creating the track.
  const [track] = await participant.createTracks({ audio: capture });
  let published = false;
  try {
    if (!(track instanceof LocalAudioTrack)) throw new Error("Could not create microphone track");
    if (!shouldPublish()) return;
    await track.setProcessor(processor);
    if (!shouldPublish()) return;
    await participant.publishTrack(track);
    published = true;
  } finally {
    if (!published) track?.stop();
  }
}

type MicWorklet = RnnoiseWorkletNode | NoiseGateWorkletNode;

interface MicGraph {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  head: AudioNode;
  worklets: MicWorklet[];
  denoise: boolean;
  gateDb: number | null;
}

export class MicProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  name = "tiscord-mic";
  processedTrack?: MediaStreamTrack;

  private ctx?: AudioContext;
  private graph?: MicGraph;
  private gainNode?: GainNode;
  private input?: MediaStreamTrack;
  private chain: MicChain;
  private building: Promise<void> = Promise.resolve();
  private loadedWorklets = new Set<string>();
  private rebuildTimer?: number;

  constructor(chain: MicChain) {
    this.chain = chain;
  }

  async init(opts: AudioProcessorOptions) {
    this.input = opts.track;
    // RNNoise needs a 48 kHz context regardless of what the page is using.
    const ctx = this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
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

  async restart(opts: AudioProcessorOptions) {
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
    this.loadedWorklets.clear();
    this.processedTrack?.stop();
    this.processedTrack = undefined;
    await ctx?.close().catch(() => {});
  }

  /** Apply new settings. Volume is instant; sensitivity debounces rebuilds so slider drags don't thrash. */
  async configure(next: MicChain) {
    const denoiseChanged = next.denoise !== this.chain.denoise;
    const gateChanged = next.gateDb !== this.chain.gateDb;
    this.chain = next;
    if (this.gainNode) this.gainNode.gain.value = next.gain;
    if (!this.input) return;
    if (denoiseChanged) {
      window.clearTimeout(this.rebuildTimer);
      await this.build();
      return;
    }
    if (gateChanged) {
      window.clearTimeout(this.rebuildTimer);
      this.rebuildTimer = window.setTimeout(() => void this.build().catch(error => console.warn("mic chain", error)), 120);
    }
  }

  private async ensureWorklet(ctx: AudioContext, url: string) {
    if (this.loadedWorklets.has(url)) return;
    await ctx.audioWorklet.addModule(url);
    if (this.ctx === ctx) this.loadedWorklets.add(url);
  }

  private disconnectGraph() {
    const graph = this.graph;
    if (!graph) return;
    graph.source.disconnect(graph.head);
    for (const worklet of graph.worklets) {
      worklet.disconnect();
      if (worklet instanceof RnnoiseWorkletNode) worklet.destroy();
    }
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
    const { denoise, gateDb } = this.chain;
    const previous = this.graph;
    if (previous?.track === input && previous.denoise === denoise && previous.gateDb === gateDb) return;

    // Keep audio flowing through the old graph while the next graph's assets load.
    const [wasmBinary] = await Promise.all([
      denoise ? loadWasm() : undefined,
      denoise ? this.ensureWorklet(ctx, rnnoiseWorklet) : undefined,
      gateDb !== null ? this.ensureWorklet(ctx, noiseGateWorklet) : undefined,
    ]);
    if (this.ctx !== ctx || this.input !== input) return;
    if (denoise !== this.chain.denoise || gateDb !== this.chain.gateDb) return this.buildNow();

    const source = previous?.track === input ? previous.source : ctx.createMediaStreamSource(new MediaStream([input]));
    const worklets: MicWorklet[] = [];
    let head: AudioNode;
    try {
      if (wasmBinary) worklets.push(new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary }));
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
      for (const worklet of worklets) {
        worklet.disconnect();
        if (worklet instanceof RnnoiseWorkletNode) worklet.destroy();
      }
      throw error;
    }
    this.disconnectGraph();
    this.graph = { track: input, source, head, worklets, denoise, gateDb };
  }
}

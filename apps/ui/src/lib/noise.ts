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
const loadWasm = () => (wasmPromise ??= loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm }));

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

export class MicProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  name = "tiscord-mic";
  processedTrack?: MediaStreamTrack;

  private ctx?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private dest?: MediaStreamAudioDestinationNode;
  private nodes: AudioNode[] = [];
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
    this.ctx ??= new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    // One destination for the processor's whole life: LiveKit publishes `processedTrack`
    // once, so a rebuild must rewire into the same node, never swap the track underneath it.
    this.dest ??= this.ctx.createMediaStreamDestination();
    this.processedTrack = this.dest.stream.getAudioTracks()[0];
    await this.ctx.resume().catch(() => {});
    await this.build();
  }

  async restart(opts: AudioProcessorOptions) {
    this.input = opts.track;
    await this.build();
  }

  async destroy() {
    window.clearTimeout(this.rebuildTimer);
    this.teardown();
    this.loadedWorklets.clear();
    await this.ctx?.close().catch(() => {});
    this.ctx = undefined;
    this.dest = undefined;
    this.processedTrack = undefined;
  }

  /** Apply new settings. Volume is instant; sensitivity debounces rebuilds so slider drags don't thrash. */
  async configure(next: MicChain) {
    const denoiseChanged = next.denoise !== this.chain.denoise;
    const gateChanged = next.gateDb !== this.chain.gateDb;
    this.chain = next;
    if (this.gainNode && !denoiseChanged && !gateChanged) {
      this.gainNode.gain.value = next.gain;
      return;
    }
    if (!this.input) return;
    if (denoiseChanged) {
      window.clearTimeout(this.rebuildTimer);
      await this.build();
      return;
    }
    if (gateChanged) {
      window.clearTimeout(this.rebuildTimer);
      this.rebuildTimer = window.setTimeout(() => void this.build(), 120);
    }
  }

  private async ensureWorklet(ctx: AudioContext, url: string) {
    if (this.loadedWorklets.has(url)) return;
    await ctx.audioWorklet.addModule(url);
    this.loadedWorklets.add(url);
  }

  private teardown() {
    this.source?.disconnect();
    for (const n of this.nodes) {
      n.disconnect();
      (n as unknown as { destroy?: () => void }).destroy?.();
    }
    this.nodes = [];
    this.gainNode?.disconnect();
  }

  private build() {
    // serialize rebuilds so rapid slider/toggle changes cannot interleave
    this.building = this.building.then(() => this.buildNow()).catch((e) => console.warn("mic chain", e));
    return this.building;
  }

  private async buildNow() {
    const ctx = this.ctx;
    const dest = this.dest;
    if (!ctx || !dest || !this.input) return;
    this.teardown();
    this.source = ctx.createMediaStreamSource(new MediaStream([this.input]));
    let tail: AudioNode = this.source;

    if (this.chain.denoise) {
      await this.ensureWorklet(ctx, rnnoiseWorklet);
      const node = new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: await loadWasm() });
      tail.connect(node);
      tail = node;
      this.nodes.push(node);
    }
    if (this.chain.gateDb !== null) {
      await this.ensureWorklet(ctx, noiseGateWorklet);
      const gate = new NoiseGateWorkletNode(ctx, {
        openThreshold: this.chain.gateDb,
        closeThreshold: this.chain.gateDb - 4,
        holdMs: 250,
        maxChannels: 1,
      });
      tail.connect(gate);
      tail = gate;
      this.nodes.push(gate);
    }
    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = this.chain.gain;
    tail.connect(this.gainNode);
    this.gainNode.connect(dest);
  }
}

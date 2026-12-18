/**
 * Person (selfie) segmentation for camera background effects.
 *
 * Uses Google MediaPipe Tasks Vision `ImageSegmenter` with the Selfie Segmenter model to find the
 * user in every frame, so Blur / Virtual backgrounds affect everything EXCEPT the person.
 *
 * All assets (WASM runtime + .tflite model) are bundled and served from our own origin, so this
 * works offline and under the desktop CSP (`script-src 'self' 'wasm-unsafe-eval'`).
 */
import type { ImageSegmenter, ImageSegmenterResult } from "@mediapipe/tasks-vision";
import visionWasmLoader from "@mediapipe/tasks-vision/vision_wasm_internal.js?url&no-inline";
import visionWasmBinary from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";
import selfieSegmenterModel from "./selfie_segmenter.tflite?url";

let segmenterPromise: Promise<ImageSegmenter | null> | null = null;
let lastTimestamp = 0;

/** Lazily loads (once, shared app-wide) the MediaPipe person segmenter. Resolves null if unsupported. */
export function loadPersonSegmenter(): Promise<ImageSegmenter | null> {
  if (typeof window === "undefined" || typeof document === "undefined") return Promise.resolve(null);
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { ImageSegmenter } = await import("@mediapipe/tasks-vision");
      const fileset = { wasmLoaderPath: visionWasmLoader, wasmBinaryPath: visionWasmBinary };
      const create = (delegate: "GPU" | "CPU") =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: selfieSegmenterModel, delegate },
          runningMode: "VIDEO",
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        });
      try {
        return await create("GPU");
      } catch (gpuErr) {
        console.warn("[camera] GPU person segmentation unavailable, falling back to CPU", gpuErr);
        return await create("CPU");
      }
    })().catch((err) => {
      console.warn("[camera] Person segmentation failed to load; using fallback background effect", err);
      segmenterPromise = null; // allow a later retry (e.g. next preview / call)
      return null;
    });
  }
  return segmenterPromise;
}

/** MediaPipe VIDEO mode requires strictly increasing timestamps, even across pipelines sharing it. */
function nextTimestamp(): number {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  lastTimestamp = Math.max(now, lastTimestamp + 1);
  return lastTimestamp;
}

const SEG_INPUT_WIDTH = 256;
/** Confidence below LOW is background, above HIGH is person; smoothstep in between for soft edges. */
const EDGE_LOW = 0.25;
const EDGE_HIGH = 0.75;
/** Weight of the newest mask vs. the previous one (temporal smoothing to reduce flicker). */
const TEMPORAL_NEW_WEIGHT = 0.7;

/**
 * Produces a per-frame alpha mask (opaque = person) aligned with whatever the caller draws.
 * The segmentation runs on a small downscaled copy for speed; callers scale the mask up.
 */
export class PersonMasker {
  private segCanvas: HTMLCanvasElement;
  private segCtx: CanvasRenderingContext2D;
  private maskCanvas: HTMLCanvasElement;
  private maskCtx: CanvasRenderingContext2D;
  private maskImage: ImageData | null = null;
  private smoothed: Float32Array | null = null;
  private failed = false;

  private constructor(segCanvas: HTMLCanvasElement, segCtx: CanvasRenderingContext2D, maskCanvas: HTMLCanvasElement, maskCtx: CanvasRenderingContext2D) {
    this.segCanvas = segCanvas;
    this.segCtx = segCtx;
    this.maskCanvas = maskCanvas;
    this.maskCtx = maskCtx;
  }

  static create(aspect: number): PersonMasker | null {
    const segCanvas = document.createElement("canvas");
    segCanvas.width = SEG_INPUT_WIDTH;
    segCanvas.height = Math.max(1, Math.round(SEG_INPUT_WIDTH / (aspect || 16 / 9)));
    const segCtx = segCanvas.getContext("2d", { willReadFrequently: false });
    const maskCanvas = document.createElement("canvas");
    const maskCtx = maskCanvas.getContext("2d");
    if (!segCtx || !maskCtx) return null;
    return new PersonMasker(segCanvas, segCtx, maskCanvas, maskCtx);
  }

  get isFailed() {
    return this.failed;
  }

  /**
   * Segments the current frame. `drawFrame` must draw the frame into the given context exactly as it
   * will appear in the output (same crop), so the mask lines up. Returns the mask canvas or null.
   */
  update(
    segmenter: ImageSegmenter,
    drawFrame: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  ): HTMLCanvasElement | null {
    if (this.failed) return null;
    const { segCanvas, segCtx } = this;
    segCtx.clearRect(0, 0, segCanvas.width, segCanvas.height);
    drawFrame(segCtx, segCanvas.width, segCanvas.height);

    let ok = false;
    try {
      segmenter.segmentForVideo(segCanvas, nextTimestamp(), (result: ImageSegmenterResult) => {
        const mask = result.confidenceMasks?.[0];
        if (!mask) return;
        this.writeMask(mask.getAsFloat32Array(), mask.width, mask.height);
        ok = true;
      });
    } catch (err) {
      console.warn("[camera] Person segmentation error; using fallback background effect", err);
      this.failed = true;
      return null;
    }
    return ok || this.maskImage ? this.maskCanvas : null;
  }

  private writeMask(conf: Float32Array, w: number, h: number) {
    if (!this.maskImage || this.maskImage.width !== w || this.maskImage.height !== h) {
      this.maskCanvas.width = w;
      this.maskCanvas.height = h;
      this.maskImage = this.maskCtx.createImageData(w, h);
      this.smoothed = null;
    }
    const n = w * h;
    if (!this.smoothed || this.smoothed.length !== n) this.smoothed = Float32Array.from(conf.subarray(0, n));
    const sm = this.smoothed;
    const data = this.maskImage.data;
    const keep = 1 - TEMPORAL_NEW_WEIGHT;
    const span = EDGE_HIGH - EDGE_LOW;
    for (let i = 0; i < n; i++) {
      const v = sm[i] * keep + conf[i] * TEMPORAL_NEW_WEIGHT;
      sm[i] = v;
      let t = (v - EDGE_LOW) / span;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const a = t * t * (3 - 2 * t);
      const o = i * 4;
      data[o] = 255;
      data[o + 1] = 255;
      data[o + 2] = 255;
      data[o + 3] = (a * 255) | 0;
    }
    this.maskCtx.putImageData(this.maskImage, 0, 0);
  }
}

import { describe, expect, it, vi } from "vitest";
import type { LocalParticipant } from "livekit-client";
import {
  buildCameraConstraints,
  CAMERA_PRESETS,
  CameraPipeline,
  classifyCameraError,
  disableCallCamera,
  enableCallCamera,
} from "../src/lib/camera";
import { StreamWatchController, type PopoutWindowLike } from "../src/lib/streamWatch";

describe("V06 camera pipeline, quality presets & recoverable disconnect", () => {
  it("builds identical constraints for preview and call from selected device and quality", () => {
    const c = buildCameraConstraints({
      deviceId: "cam-usb-1",
      quality: "1080p",
      fps: 30,
      background: "blur",
      backgroundColor: "#1e293b",
    });
    expect(c.deviceId).toEqual({ exact: "cam-usb-1" });
    expect(c.width).toEqual({ ideal: CAMERA_PRESETS["1080p"].width });
    expect(c.height).toEqual({ ideal: CAMERA_PRESETS["1080p"].height });
    expect(c.frameRate).toEqual({ ideal: 30, max: 30 });

    const def = buildCameraConstraints({
      deviceId: "default",
      quality: "480p",
      fps: 15,
      background: "none",
      backgroundColor: "#1e293b",
    });
    expect(def.deviceId).toBeUndefined();
    expect(def.width).toEqual({ ideal: 854 });
    expect(def.height).toEqual({ ideal: 480 });
  });

  it("classifies unplugged, busy, and permission errors as recoverable", () => {
    const notFound = classifyCameraError(Object.assign(new Error("Requested device not found"), { name: "NotFoundError" }));
    expect(notFound.code).toBe("not-found");
    expect(notFound.recoverable).toBe(true);

    const perm = classifyCameraError(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }));
    expect(perm.code).toBe("permission");
    expect(perm.recoverable).toBe(true);

    const busy = classifyCameraError(Object.assign(new Error("Could not start video source"), { name: "NotReadableError" }));
    expect(busy.code).toBe("busy");
    expect(busy.recoverable).toBe(true);
  });

  it("notifies recoverable disconnect when active camera track ends in preview or call", async () => {
    const listeners = new Map<string, () => void>();
    let stopped = 0;
    const fakeTrack = {
      kind: "video",
      getSettings: () => ({ deviceId: "cam-1" }),
      addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
      removeEventListener: (ev: string) => listeners.delete(ev),
      stop: () => { stopped += 1; },
    } as unknown as MediaStreamTrack;

    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          async getUserMedia() {
            return {
              getVideoTracks: () => [fakeTrack],
              getTracks: () => [fakeTrack],
            };
          },
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
      },
    });

    try {
      // 1. Preview pipeline disconnect triggers recoverable callback and stops track.
      const onDisconnect = vi.fn();
      const pipe = new CameraPipeline(
        { deviceId: "cam-1", quality: "720p", fps: 30, background: "none", backgroundColor: "#1e293b" },
        onDisconnect,
      );
      const track = await pipe.start();
      expect(track).toBe(fakeTrack);
      listeners.get("ended")?.();
      expect(onDisconnect).toHaveBeenCalledTimes(1);
      expect(onDisconnect.mock.calls[0][0].code).toBe("disconnected");
      expect(onDisconnect.mock.calls[0][0].recoverable).toBe(true);
      expect(stopped).toBe(1);

      // 2. Call camera enable/disable uses identical resolution/device and handles unplug cleanly.
      let receivedOpts: Record<string, unknown> | undefined;
      let cameraEnabled = false;
      const callListeners = new Map<string, () => void>();
      const lp = {
        async setCameraEnabled(enabled: boolean, opts?: Record<string, unknown>) {
          cameraEnabled = enabled;
          if (enabled) receivedOpts = opts;
          return enabled
            ? {
                track: {
                  mediaStreamTrack: {
                    addEventListener: (ev: string, fn: () => void) => callListeners.set(ev, fn),
                    removeEventListener: (ev: string) => callListeners.delete(ev),
                  },
                },
              }
            : undefined;
        },
      } as unknown as LocalParticipant;

      const onCallDisconnect = vi.fn();
      const active = await enableCallCamera(
        lp,
        { deviceId: "cam-1", quality: "720p", fps: 30, background: "none", backgroundColor: "#1e293b" },
        onCallDisconnect,
      );
      expect(cameraEnabled).toBe(true);
      expect(receivedOpts).toEqual({
        deviceId: "cam-1",
        resolution: { width: 1280, height: 720, frameRate: 30 },
      });
      callListeners.get("ended")?.();
      expect(onCallDisconnect).toHaveBeenCalledTimes(1);
      await disableCallCamera(lp, active);
      expect(cameraEnabled).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    }
  });
});

describe("V07 stream watch Popout & Picture-in-Picture lifecycle", () => {
  it("closes Popout window and exits PiP automatically when the call or stream ends", async () => {
    let pipEl: Element | null = null;
    const exitPiP = vi.fn(async () => {
      pipEl = null;
    });
    const fakeDoc = {
      pictureInPictureEnabled: true,
      get pictureInPictureElement() {
        return pipEl;
      },
      exitPictureInPicture: exitPiP,
    };

    const ctrl = new StreamWatchController(fakeDoc);

    // Open Popout
    const popWin: PopoutWindowLike = {
      closed: false,
      close() {
        this.closed = true;
      },
    };
    expect(ctrl.openPopout("Alice's stream", null, () => popWin)).toBe(true);
    expect(ctrl.hasPopout()).toBe(true);

    // Enter PiP
    const fakeVideo = {
      async requestPictureInPicture() {
        pipEl = {} as Element;
      },
    };
    expect(await ctrl.togglePiP(fakeVideo)).toBe(true);
    expect(ctrl.isPiPActive()).toBe(true);

    // End call / stop stream -> BOTH Popout and PiP must close cleanly.
    await ctrl.closeAll();
    expect(popWin.closed).toBe(true);
    expect(ctrl.hasPopout()).toBe(false);
    expect(exitPiP).toHaveBeenCalledTimes(1);
    expect(ctrl.isPiPActive()).toBe(false);
  });
});

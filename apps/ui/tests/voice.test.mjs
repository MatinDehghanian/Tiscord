import { after, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { RoomEvent, Track } from "livekit-client";
import { createServer } from "vite";

const saved = new Map();
globalThis.localStorage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: key => saved.delete(key),
};
globalThis.location = { origin: "http://localhost" };
globalThis.AudioWorkletNode = class {};
const commands = [];
globalThis.window = {
  addEventListener() {}, clearInterval, setInterval,
  __TAURI__: {
    event: { listen: async () => () => {} },
    core: { invoke: async (name, args) => {
      commands.push({ name, args });
      return name === "plugin:notification|is_permission_granted";
    } },
  },
};
globalThis.document = {
  hidden: true, hasFocus: () => false,
  body: { append() {} },
  createElement: () => ({ style: {}, replaceChildren() {}, querySelectorAll: () => [] }),
};
const vite = await createServer({
  configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());

const { Streams, startScreenShare } = await vite.ssrLoadModule("/src/lib/streams.ts");

test("screen and system audio require Watch, including when a share restarts", () => {
  const room = new EventEmitter();
  function peer(id) {
    const trackPublications = new Map();
    for (const source of [Track.Source.Camera, Track.Source.Microphone, Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
      trackPublications.set(source, {
        source, trackSid: id + source, isDesired: false,
        setSubscribed(value) { this.isDesired = value; },
      });
    }
    return { trackPublications, getTrackPublication: source => trackPublications.get(source) };
  }
  const a = peer("a"), b = peer("b");
  room.remoteParticipants = new Map([["a", a], ["b", b]]);
  const streams = new Streams(room, () => {}, () => false);
  streams.connected();
  const state = p => Array.from(p.trackPublications.values(), pub => pub.isDesired);
  assert.deepEqual(state(a), [true, true, false, false]);
  streams.watch("a");
  assert.deepEqual(state(a), [true, true, true, true]);
  streams.watch("b");
  assert.deepEqual(state(a), [true, true, false, false]);
  assert.deepEqual(state(b), [true, true, true, true]);
  b.getTrackPublication(Track.Source.ScreenShare).trackSid = "replacement";
  room.emit(RoomEvent.TrackPublished);
  assert.deepEqual(state(b), [true, true, false, false]);
  streams.watch("b");
  streams.watch(null);
  assert.deepEqual(state(b), [true, true, false, false]);
});

test("5 FPS reaches the capture options at every resolution", () => {
  for (const resolution of ["720p", "1080p", "source"]) {
    const participant = { setScreenShareEnabled: (...args) => args };
    const [enabled, capture, publish] = startScreenShare(participant, { resolution, audio: false, fps: 5 });
    assert.equal(enabled, true);
    assert.equal(capture.resolution.frameRate, 5);
    assert.equal(publish.screenShareEncoding.maxFramerate, 5);
    assert.equal(capture.audio, false);
  }
});

test("personal mute survives deafen, disconnect and a new engine", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  await voice.toggleMute();
  await voice.toggleDeafen();
  await voice.leave();
  assert.equal(voice.getSnapshot().deafened, true);
  const restarted = new voice.constructor();
  assert.equal(restarted.getSnapshot().muted, true);
  assert.equal(restarted.getSnapshot().deafened, true);
  await restarted.toggleDeafen();
  assert.equal(restarted.getSnapshot().muted, true);
  await restarted.toggleMute();
  await restarted.toggleDeafen();
  await restarted.toggleDeafen();
  assert.equal(restarted.getSnapshot().muted, false);
});

test("desktop alerts use native delivery and respect DND, focus and opt-out", async () => {
  const { requestNotificationPermission, notifyDesktop, setDndMode } = await vite.ssrLoadModule("/src/lib/sound.ts");
  const { updateSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  assert.equal(await requestNotificationPermission(), true);
  updateSettings({ desktopNotifications: true });
  notifyDesktop("One", "Background");
  setDndMode(true);
  notifyDesktop("Two", "DND");
  setDndMode(false);
  document.hidden = false;
  document.hasFocus = () => true;
  notifyDesktop("Three", "Focused");
  document.hidden = true;
  updateSettings({ desktopNotifications: false });
  notifyDesktop("Four", "Disabled");
  const notices = commands.filter(cmd => cmd.name === "plugin:notification|notify");
  assert.deepEqual(notices.map(cmd => cmd.args.options.title), ["One"]);
});

test("tray and direct call controls share mute and restore it after deafen", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const { callEngine } = await vite.ssrLoadModule("/src/lib/call.ts");
  if (voice.getSnapshot().muted) await voice.toggleMute();
  callEngine.set({ active: { muted: false, deafened: false } });
  await callEngine.toggleMute();
  assert.equal(voice.getSnapshot().muted, true);
  await callEngine.toggleDeafen();
  assert.equal(callEngine.getSnapshot().active.deafened, true);
  await voice.toggleDeafen();
  assert.equal(callEngine.getSnapshot().active.muted, true);
  assert.equal(callEngine.getSnapshot().active.deafened, false);
  callEngine.set({ active: null });
  assert.equal(voice.getSnapshot().muted, true);
  assert.equal(voice.getSnapshot().deafened, false);
});

test("a new stream chimes once, existing streams and deafened listeners stay quiet", () => {
  let sounds = 0;
  let deafened = false;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  window.AudioContext = class {
    currentTime = 0;
    createOscillator() {
      return { frequency: param, connect() {}, start() { sounds++; }, stop() {} };
    }
    createGain() { return { gain: param, connect() {} }; }
  };
  const room = new EventEmitter();
  let trackSid = "existing";
  room.remoteParticipants = new Map([["a", { trackPublications: new Map(), getTrackPublication: () => ({ trackSid }) }]]);
  const streams = new Streams(room, () => {}, () => deafened);
  streams.connected();
  assert.equal(sounds, 0);
  trackSid = "new";
  room.emit(RoomEvent.TrackPublished);
  const once = sounds;
  assert.ok(once > 0);
  room.emit(RoomEvent.TrackPublished);
  assert.equal(sounds, once);
  deafened = true;
  trackSid = "muted";
  room.emit(RoomEvent.TrackPublished);
  assert.equal(sounds, once);
});

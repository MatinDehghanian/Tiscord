import { after, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { LocalAudioTrack, Room, RoomEvent, Track } from "livekit-client";
import { createServer } from "vite";

const saved = new Map();
globalThis.localStorage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: key => saved.delete(key),
};
globalThis.location = { origin: "http://localhost" };
class TestAudioNode {
  connections = new Set();
  connect(node) { this.connections.add(node); }
  disconnect(node) {
    if (node) this.connections.delete(node);
    else this.connections.clear();
  }
}
globalThis.AudioWorkletNode = class extends TestAudioNode {
  port = { postMessage() {}, close() {} };
};
const commands = [];
globalThis.window = {
  addEventListener() {}, clearInterval, clearTimeout, setInterval, setTimeout,
  RTCPeerConnection: class {},
  RTCSessionDescription: class {},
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
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());

const { Streams, captureBrowser } = await vite.ssrLoadModule("/src/lib/streams.ts");
const { SpeechActivity, SpeakingMonitor } = await vite.ssrLoadModule("/src/lib/speaking.ts");

test("enabling RNNoise keeps the published mic audible while the worklet loads", async t => {
  const moduleStarted = Promise.withResolvers();
  const moduleReady = Promise.withResolvers();
  const input = {};
  const output = { stop() {} };
  const source = new TestAudioNode();
  const gain = Object.assign(new TestAudioNode(), { gain: { value: 1 } });
  const context = {
    audioWorklet: { addModule: () => { moduleStarted.resolve(); return moduleReady.promise; } },
    createMediaStreamDestination: () => ({ stream: { getAudioTracks: () => [output] } }),
    createMediaStreamSource: () => source,
    createGain: () => gain,
    resume: async () => {},
    close: async () => {},
  };
  const previous = { AudioContext: globalThis.AudioContext, MediaStream: globalThis.MediaStream };
  globalThis.AudioContext = class { constructor() { return context; } };
  globalThis.MediaStream = class {};
  t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array([0])));
  const { MicProcessor } = await vite.ssrLoadModule("/src/lib/noise.ts");
  const { getSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const settings = { ...getSettings(), noiseSuppression: "off", autoGainControl: "off", inputVolume: 100, sensitivity: 0 };
  const processor = new MicProcessor(settings);
  try {
    await processor.init({ track: input });
    const monitor = new TestAudioNode();
    processor.connectMonitor(monitor);
    assert.ok(gain.connections.has(monitor));
    assert.ok(!source.connections.has(monitor));
    const switching = processor.applySettings(null, { ...settings, noiseSuppression: "strong" });
    await moduleStarted.promise;
    assert.deepEqual([...source.connections], [gain]);
    assert.equal(processor.processedTrack, output);

    moduleReady.resolve();
    await switching;
    const [worklet] = source.connections;
    assert.ok(worklet instanceof AudioWorkletNode);
    assert.ok(worklet.connections.has(gain));
    assert.equal(processor.processedTrack, output);

    await processor.applySettings(null, { ...settings, inputVolume: 70 });
    assert.deepEqual([...source.connections], [gain]);
    assert.equal(gain.gain.value, 0.7);
    assert.ok(gain.connections.has(monitor));
  } finally {
    await processor.destroy();
    Object.assign(globalThis, previous);
  }
});

test("a failed effect load preserves the previous chain when a muted mic restarts", async t => {
  const { MicProcessor } = await vite.ssrLoadModule("/src/lib/noise.ts");
  const { getSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const settings = { ...getSettings(), noiseSuppression: "off", echoCancellation: "off", autoGainControl: "off" };
  const inputs = [];
  const context = {
    audioWorklet: { async addModule() { throw new Error("module unavailable"); } },
    createMediaStreamDestination: () => ({ stream: { getAudioTracks: () => [{ stop() {} }] } }),
    createMediaStreamSource(stream) { inputs.push(stream.input.enabled); return new TestAudioNode(); },
    createGain: () => Object.assign(new TestAudioNode(), { gain: {} }),
    resume: async () => {},
  };
  const processor = new MicProcessor(settings, { context, mix: new TestAudioNode() });
  const mediaStream = globalThis.MediaStream;
  globalThis.MediaStream = class { constructor([input]) { this.input = input; } };
  t.mock.method(globalThis, "fetch", async () => new Response(await readFile(new URL("../sonora-wasm/sonora.wasm", import.meta.url))));
  try {
    await processor.init({ track: { enabled: true } });
    await assert.rejects(processor.applySettings(null, { ...settings, noiseSuppression: "sonora" }), /module unavailable/);
    await processor.restart({ track: { enabled: true }, localTrack: { isMuted: true } });
    assert.deepEqual(inputs, [true, false]);
    const restartTrack = t.mock.fn(async () => {});
    await processor.applySettings({ restartTrack }, { ...settings, inputDeviceId: "replacement" });
    assert.equal(restartTrack.mock.callCount(), 1);
  } finally {
    globalThis.MediaStream = mediaStream;
    await processor.destroy();
  }
});

test("Sonora processes gain, noise, and echo independently of browser DSP", async () => {
  const { micCaptureOptions } = await vite.ssrLoadModule("/src/lib/noise.ts");
  const { getSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  assert.equal(getSettings().noiseSuppression, "strong");
  assert.equal(getSettings().echoCancellation, "built-in");
  assert.equal(getSettings().autoGainControl, "sonora");
  const constraints = (autoGainControl, noiseSuppression, echoCancellation = "built-in") =>
    micCaptureOptions({ ...getSettings(), autoGainControl, noiseSuppression, echoCancellation });
  assert.equal(constraints("sonora", "standard").autoGainControl, false);
  assert.equal(constraints("sonora", "standard").noiseSuppression, true);
  assert.equal(constraints("built-in", "sonora").autoGainControl, true);
  assert.equal(constraints("built-in", "sonora").noiseSuppression, false);
  assert.equal(constraints("sonora", "strong").echoCancellation, true);
  assert.equal(constraints("built-in", "strong", "sonora").echoCancellation, false);

  const [wasm, worklet] = await Promise.all([
    readFile(new URL("../sonora-wasm/sonora.wasm", import.meta.url)),
    readFile(new URL("../src/lib/sonora.worklet.js", import.meta.url), "utf8"),
  ]);
  const module = await WebAssembly.compile(wasm);
  let Processor;
  runInNewContext(worklet, {
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor: (name, ctor) => {
      assert.equal(name, "tiscord-sonora");
      Processor = ctor;
    },
  });

  const retired = new Processor({ processorOptions: { module, echo: true } });
  retired.port.onmessage({ data: "destroy" });
  assert.equal(retired.process([[], []], [[new Float32Array(128)]]), false);

  function rms(options, sample, reference, frames = 300) {
    const processor = new Processor({ processorOptions: { module, ...options } });
    const input = new Float32Array(128);
    const render = new Float32Array(128);
    const output = new Float32Array(128);
    let squares = 0;
    for (let frame = 0; frame < frames; frame++) {
      input.forEach((_, i) => { input[i] = sample(frame * input.length + i); });
      if (reference) render.forEach((_, i) => { render[i] = reference(frame * render.length + i); });
      processor.process([[input], reference ? [render] : []], [[output]]);
      if (frame >= frames - 50) for (const value of output) squares += value * value;
    }
    return Math.sqrt(squares / (50 * output.length));
  }

  const quietTone = i => 0.006 * Math.sin(i * 2 * Math.PI * 200 / 48000);
  assert.ok(rms({ denoise: false, gain: true }, quietTone) > rms({ denoise: false, gain: false }, quietTone) * 2);

  const noise = () => {
    let seed = 1;
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 2 ** 32 - 0.5) * 0.03;
    };
  };
  assert.ok(rms({ denoise: true, gain: false }, noise()) < rms({ denoise: false, gain: false }, noise()) * 0.7);

  const noiseSample = noise();
  let filtered = 0;
  const playback = Float32Array.from({ length: 2400 * 128 }, (_, i) => {
    filtered = filtered * 0.7 + noiseSample() * 10;
    return filtered * (0.25 + 0.75 * Math.abs(Math.sin(i / 14011)));
  });
  const reference = i => playback[i];
  const echo = i => 0.7 * (playback[i - 2400] ?? 0) + 0.18 * (playback[i - 2530] ?? 0);
  const echoOn = rms({ echo: true, delayMs: 50 }, echo, reference, 2400);
  const echoOff = rms({ echo: false }, echo, reference, 2400);
  assert.ok(echoOn < echoOff * 0.25);
});

test("custom keybinds preserve physical keys, flag conflicts and support side mouse buttons", async () => {
  const { defaults, bindingError, describe, chord, matchesPtt, mouseCode } = await vite.ssrLoadModule("/src/lib/keybinds.ts");
  const ctrlShift = { ctrlKey: true, shiftKey: true };
  assert.equal(chord(ctrlShift, "KeyM"), defaults.mute);
  assert.match(bindingError("leave", defaults.mute, defaults, "KeyV"), /Mute/);
  assert.match(bindingError("ptt", "KeyM", defaults, "KeyV"), /Mute/);
  assert.match(bindingError("camera", "Ctrl+KeyV", defaults, "KeyV"), /Push/);
  assert.equal(bindingError("ptt", "ControlLeft", defaults, "KeyV"), "");
  assert.equal(bindingError("leave", "F8", defaults, "KeyV"), "");
  assert.equal(chord(ctrlShift, "ShiftLeft"), "ShiftLeft");
  assert.equal(describe(chord(ctrlShift, mouseCode(3))), "Ctrl + Shift + Mouse Back");
  assert.equal(mouseCode(0), "");
  assert.equal(matchesPtt("Ctrl+Mouse4", "Mouse4"), false);
  assert.equal(matchesPtt("Ctrl+Mouse4", "Ctrl+Shift+Mouse4"), true);
});

test("recording a shortcut releases PTT and prevents transmission until capture ends", async t => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const { getSettings, updateSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const before = getSettings();
  const engine = new voice.constructor();
  t.after(() => {engine.setDirectCall(false); updateSettings(before);});
  updateSettings({pttEnabled:true, pttKey:"KeyV"});
  engine.setDirectCall(true);
  engine.setPtt(true);
  engine.setRecordingBinding(true);
  engine.setPtt(true);
  assert.equal(engine.getSnapshot().pttDown, false);
  updateSettings({pttKey:"Ctrl+KeyG"});
  const last = () => commands.filter(c => c.name === "ptt_set").at(-1).args.code;
  assert.equal(last(), null);
  engine.setRecordingBinding(false);
  assert.equal(last(), "Ctrl+KeyG");
  assert.equal(engine.getSnapshot().pttDown, false);
});

test("leaving during voice token fetch ignores a late failure", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  const request = Promise.withResolvers();
  const started = Promise.withResolvers();
  engine.voiceApi = () => { started.resolve(); return request.promise; };
  const join = engine.join({ guild_id: "g", id: "room" }, undefined, "test-node");
  await started.promise;
  await engine.leave();
  request.reject(new Error("stale request"));
  await join;
  assert.equal(engine.getSnapshot().status, "idle");
  assert.equal(engine.getSnapshot().error, null);
});

test("sharing off hides manual activity and audio sliders do not restart game detection", async t => {
  const { activityTracker } = await vite.ssrLoadModule("/src/lib/activity.ts");
  const { getSettings, updateSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const before = getSettings();
  const tracker = new activityTracker.constructor();
  tracker.snap.catalog = [{ id: "game", name: "Game" }];
  tracker.running = true;
  const sync = t.mock.method(tracker, "syncNow");
  try {
    updateSettings({ manualGameId: "game" });
    assert.equal(tracker.getSnapshot().current.name, "Game");
    updateSettings({ gameDetectionEnabled: false });
    assert.equal(tracker.getSnapshot().current, null);
    updateSettings({ outputVolume: 40 });
    updateSettings({ inputVolume: 75 });
    assert.equal(sync.mock.callCount(), 2);
  } finally {
    tracker.stop();
    updateSettings(before);
  }
});

test("direct calls apply peer mute, live volume and push-to-talk", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const { callEngine } = await vite.ssrLoadModule("/src/lib/call.ts");
  const { getSettings, updateSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const before = getSettings();
  const el = { dataset: { identity: "peer" } };
  const gain = { gain: { value: 0 } };
  callEngine.outputs.set("track", { el, gain });
  callEngine.set({ active: { muted: false, deafened: false } });
  try {
    voice.setUserVolume("peer", 150);
    assert.equal(gain.gain.value, 1.5);
    voice.setUserMuted("peer", true);
    assert.equal(gain.gain.value, 0);
    voice.setUserMuted("peer", false);
    updateSettings({ pttEnabled: true });
    assert.equal(callEngine.micEnabled(), false);
    voice.setPtt(true);
    assert.equal(callEngine.micEnabled(), true);
  } finally {
    voice.setPtt(false);
    updateSettings(before);
    voice.setUserVolume("peer", 100);
    voice.setUserMuted("peer", false);
    callEngine.outputs.clear();
    callEngine.set({ active: null });
  }
});

test("muting a channel or call does not wait for a pending microphone effect", async t => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const { callEngine } = await vite.ssrLoadModule("/src/lib/call.ts");
  const { getSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const { MicProcessor } = await vite.ssrLoadModule("/src/lib/noise.ts");
  for (const [engine, state, mute] of [
    [voice, { status: "connected", muted: false, deafened: false }, { muted: true }],
    [callEngine, { active: { muted: false, deafened: false } }, { active: { muted: true, deafened: false } }],
  ]) {
    const previous = engine.getSnapshot();
    const loading = Promise.withResolvers();
    const started = Promise.withResolvers();
    const processor = new MicProcessor(getSettings());
    processor.applySettings = () => { started.resolve(); return loading.promise; };
    const track = Object.create(LocalAudioTrack.prototype);
    track.getProcessor = () => processor;
    const participant = {
      isMicrophoneEnabled: true,
      getTrackPublication: () => ({ track }),
      async setMicrophoneEnabled(on) { this.isMicrophoneEnabled = on; },
    };
    t.mock.method(engine, "refresh", () => {});
    engine.room = { localParticipant: participant };
    if (engine === callEngine) engine.connected = true;
    engine.set(state);
    const applying = engine.applySettings({ ...getSettings(), inputVolume: 0 });
    await started.promise;
    engine.set(mute);
    const muting = engine.syncMic();
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(participant.isMicrophoneEnabled, false);
    } finally {
      loading.resolve();
      await Promise.all([applying, muting]);
      engine.room = null;
      if (engine === callEngine) engine.connected = false;
      engine.set(previous);
    }
  }
});

test("disabled camera discards the retained LiveKit publication", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  const track = {};
  const localParticipant = {
    identity: "me", isLocal: true, isCameraEnabled: true,
    getTrackPublication: source => source === Track.Source.Camera ? { track } : undefined,
  };
  engine.room = { localParticipant, remoteParticipants: new Map() };
  engine.speaking.sync = () => new Set();
  engine.refresh();
  assert.equal(engine.getSnapshot().peers[0].camera, track);
  localParticipant.isCameraEnabled = false;
  engine.refresh();
  assert.equal(engine.getSnapshot().peers[0].camera, undefined);
  engine.room = null;
});

test("personal volume updates one peer immediately and coalesces preference writes", async t => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  const calls = [];
  engine.remoteNodes = new Map([["a", [{}]], ["b", [{}]]]);
  engine.applyNodeOutput = id => calls.push(id);
  const save = t.mock.method(engine, "savePrefs", () => {});
  engine.setUserVolume("a", 105);
  engine.setUserVolume("a", 110);
  assert.deepEqual(calls, ["a", "a"]);
  assert.equal(engine.getUserVolume("a"), 110);
  assert.equal(save.mock.callCount(), 0);
  await new Promise(resolve => setTimeout(resolve, 210));
  assert.equal(save.mock.callCount(), 1);
});

test("AFK respects recent system activity outside the app", async t => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  engine.set({ status: "connected", channel: { guild_id: "g", id: "voice" } });
  let tick;
  t.mock.method(window, "setInterval", fn => { tick = fn; return 123; });
  let idle = 800;
  t.mock.method(window.__TAURI__.core, "invoke", async name => {
    assert.equal(name, "system_idle_ms");
    return idle;
  });
  const move = t.mock.method(engine, "voiceApi", async () => {});
  engine.configureAfk("g", "afk", 60);
  engine.lastActivityAt = Date.now() - 70000;
  await tick();
  assert.equal(move.mock.callCount(), 0);
  idle = 70000;
  await tick();
  assert.equal(move.mock.callCount(), 1);
});

test("embedded MP3 art respects frame boundaries and rejects malformed tags", async () => {
  const { mp3Cover } = await vite.ssrLoadModule("/src/lib/mp3Cover.ts");
  const tag = Uint8Array.from([
    73, 68, 51, 3, 0, 0, 0, 0, 0, 18,
    65, 80, 73, 67, 0, 0, 0, 8, 0, 0,
    0, 0, 3, 0, 255, 216, 255, 217,
  ]);
  assert.equal(mp3Cover(tag).type, "image/jpeg");
  assert.equal(mp3Cover(tag).size, 4);
  assert.equal(mp3Cover(tag.subarray(0, 27)), undefined);
  tag[24] = 0;
  assert.equal(mp3Cover(tag), undefined);
});

test("speaking indicator rejects clicks, adapts to background and bridges short pauses", () => {
  const activity = new SpeechActivity();
  let now = 0;
  const frame = level => activity.sample(level, now += 20);
  for (let i = 0; i < 30; i++) assert.equal(frame(-70), false);
  assert.equal(frame(-18), false);
  assert.equal(frame(-18), false);
  assert.equal(frame(-70), false);
  for (let i = 0; i < 60; i++) frame(-50);
  assert.equal(activity.speaking, false);
  for (let i = 0; i < 3; i++) frame(-31);
  assert.equal(activity.speaking, true);
  for (let i = 0; i < 5; i++) assert.equal(frame(-70), true);
  assert.equal(frame(-32), true);
  for (let i = 0; i < 8; i++) frame(-70);
  assert.equal(activity.speaking, false);
});

test("room meter isolates published mics, clears mute immediately and releases replaced tracks", t => {
  let tick;
  let changes = 0;
  let detached = 0;
  const sources = [];
  t.mock.method(window, "setInterval", fn => { tick = fn; return 123; });
  t.mock.method(window, "clearInterval", id => { if (id === 123) tick = undefined; });
  globalThis.MediaStream = class { constructor([track]) { this.track = track; } };
  t.after(() => { delete globalThis.MediaStream; });
  const ctx = {
    state: "running",
    createMediaStreamSource(stream) {
      sources.push(stream.track);
      return { connect() {}, disconnect() { detached++; } };
    },
    createBiquadFilter: () => ({ frequency: {}, connect() {}, disconnect() {} }),
    createAnalyser() {
      const track = sources.at(-1);
      return { getFloatTimeDomainData: data => data.fill(track.level), disconnect() {} };
    },
  };
  const track = level => ({ readyState: "live", enabled: true, muted: false, level });
  const peer = level => ({
    audioContext: ctx, isSpeaking: true, isMicrophoneEnabled: true,
    mic: track(level), share: track(1),
    getTrackPublication(source) {
      return { track: { mediaStreamTrack: source === Track.Source.Microphone ? this.mic : this.share } };
    },
  });
  const local = peer(0), remote = peer(.1);
  const room = { localParticipant: local, remoteParticipants: new Map([["remote", remote]]) };
  const monitor = new SpeakingMonitor(() => changes++);
  assert.equal(monitor.sync(room, true).size, 0);
  assert.deepEqual(sources, [local.mic, remote.mic]);
  for (let i = 0; i < 8; i++) tick();
  assert.equal(changes, 1);
  assert.deepEqual([...monitor.sync(room, true)], [remote]);
  local.mic.level = .1;
  for (let i = 0; i < 3; i++) tick();
  assert.equal(monitor.sync(room, true).size, 2);
  assert.equal(monitor.sync(room, false).has(local), false);
  remote.mic = track(0);
  assert.equal(monitor.sync(room, false).size, 0);
  assert.equal(detached, 2);
  remote.isMicrophoneEnabled = false;
  assert.equal(monitor.sync(room, false).size, 0);
  assert.equal(detached, 3);
  assert.equal(tick, undefined);
  monitor.sync(room, true);
  monitor.clear();
  assert.equal(detached, 4);
  assert.equal(tick, undefined);
});

const route = { ticket: async () => "ticket", url: "ws://localhost/ws/screen", report: assert.fail };
const announce = (room, who, id, existing = false) => room.emit(RoomEvent.DataReceived,
  new TextEncoder().encode(JSON.stringify({ type: "live", codec: "vp8", id, existing })),
  room.remoteParticipants.get(who), undefined, "tiscord.rustdesk.v1");

test("Watch gates audio, rejects legacy video and expires on restart", () => {
  const room = new EventEmitter();
  function peer(id) {
    const trackPublications = new Map();
    for (const source of [Track.Source.Camera, Track.Source.Microphone, Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
      trackPublications.set(source, {
        source, trackSid: id + source, isDesired: false,
        setSubscribed(value) { this.isDesired = value; },
      });
    }
    return { identity: id, trackPublications, getTrackPublication: source => trackPublications.get(source) };
  }
  const a = peer("a"), b = peer("b");
  room.remoteParticipants = new Map([["a", a], ["b", b]]);
  room.localParticipant = { async publishData() {} };
  const streams = new Streams(room, () => {}, () => true, route);
  streams.connected();
  for (const p of [a, b]) {
    const id = crypto.randomUUID();
    p.getTrackPublication(Track.Source.ScreenShareAudio).trackName = id;
    announce(room, p.identity, id);
  }
  const state = p => Array.from(p.trackPublications.values(), pub => pub.isDesired);
  assert.deepEqual(state(a), [true, true, false, false]);
  streams.watch("a");
  assert.deepEqual(state(a), [true, true, false, true]);
  streams.watch("b");
  assert.deepEqual(state(a), [true, true, false, false]);
  assert.deepEqual(state(b), [true, true, false, true]);
  announce(room, "b", crypto.randomUUID());
  assert.deepEqual(state(b), [true, true, false, false]);
  streams.watch("b");
  streams.watch(null);
  assert.deepEqual(state(b), [true, true, false, false]);
});

const nativeOptions = { display: "display-1", resolution: "720p", fps: 5, audio: false };

function nativeRoom(t, overrides = {}) {
  const events = [];
  const room = new EventEmitter();
  const next = Promise.withResolvers();
  let first = true;
  const track = { readyState: "live", getSettings: () => ({width:1280, height:720}), addEventListener() {}, stop() { this.readyState = "ended"; } };
  const lp = room.localParticipant = {
    identity: "local",
    permissions: { canPublish: true, canPublishData: true, canPublishSources: [] },
    async publishData(data) {
      const msg = JSON.parse(new TextDecoder().decode(data));
      if (msg.type !== "hello") events.push([msg.type, msg.id]);
    },
    async publishTrack(video, options) {
      events.push(["publish", video, options]);

      return { trackSid: "share-1" };
    },
    async unpublishTrack(video) { events.push(["unpublish", video]); },

  };
  const oldInvoke = window.__TAURI__.core.invoke;
  const oldCreate = document.createElement;
  const oldRemove = window.removeEventListener;
  const oldBitmap = globalThis.createImageBitmap;
  const encoder = globalThis.VideoEncoder, stream = globalThis.MediaStream;
  globalThis.VideoEncoder = class {
    static async isConfigSupported() { return { supported: true }; }
    configure(opts) { events.push(["encoder", opts.framerate]); }
    close() {}
  };
  globalThis.MediaStream = class {};
  t.after(() => { globalThis.VideoEncoder = encoder; globalThis.MediaStream = stream; });
  t.after(() => {
    window.__TAURI__.core.invoke = oldInvoke;
    document.createElement = oldCreate;
    window.removeEventListener = oldRemove;
    globalThis.createImageBitmap = oldBitmap;
  });
  window.removeEventListener = () => {};
  window.__TAURI__.core.invoke = async (name, args) => {
    events.push([name, args]);
    if (overrides[name]) return overrides[name](args);
    if (name === "screen_frame") {
      if (!first) return next.promise;
      first = false;
      return new ArrayBuffer(16);
    }
  };
  document.createElement = name => name === "video" ? { async play() {} } : name !== "canvas" ? oldCreate(name) : {
    getContext: () => ({ drawImage() { events.push(["draw"]); } }),
    captureStream: fps => {
      events.push(["capture", fps]);
      return { getVideoTracks: () => [track] };
    },
  };
  globalThis.createImageBitmap = async () => ({ width: 1280, height: 720, close() { events.push(["close"]); } });
  room.remoteParticipants = new Map();
  const streams = new Streams(room, () => {}, () => true, { ...route });
  t.after(() => streams.dispose());
  streams.connected();
  const toggle = () => streams.toggleShare(nativeOptions, message => events.push(["error", message]));
  return { room, streams, events, track, toggle, next, lp };
}

test("native capture announces only after a frame, skips LiveKit video and stops once", async t => {
  const { room, events, toggle, track, next } = nativeRoom(t);
  await toggle();
  assert.deepEqual(events.map(([name]) => name), ["screen_start", "screen_frame", "draw", "close", "capture", "screen_frame", "encoder", "live"]);
  const { session, ...args } = events[0][1];
  assert.deepEqual(args, nativeOptions);
  assert.equal(events[4][1], 5);
  assert.deepEqual(events[6], ["encoder", 5]);
  await toggle();
  room.emit(RoomEvent.Disconnected);
  next.resolve(new ArrayBuffer(16));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(track.readyState, "ended");
  assert.deepEqual(events.slice(8), [["screen_stop", { session }], ["end", events[7][1]]]);
});

test("cancelled native consent never falls back to browser capture", async t => {
  const { events, toggle } = nativeRoom(t, { screen_start: () => Promise.reject("Cancelled") });
  await assert.rejects(toggle(), /Cancelled/);
  assert.deepEqual(events.map(([name]) => name), ["screen_start", "screen_stop"]);
});

test("disconnect during consent invalidates late approval and ignores double start", async t => {
  const pending = Promise.withResolvers();
  const { events, toggle, room } = nativeRoom(t, { screen_start: () => pending.promise });
  const start = toggle();
  await toggle();
  room.emit(RoomEvent.Disconnected);
  pending.resolve();
  await start;
  assert.deepEqual(events.map(([name]) => name), ["screen_start", "screen_stop"]);
});

test("encrypted room rejects native capture before asking the shell", async t => {
  const { events, toggle, room } = nativeRoom(t);
  room.isE2EEEnabled = true;
  await assert.rejects(toggle(), /encrypted screen key/);
  assert.deepEqual(events, []);
});

test("microphone-only grants block capture and lost publish permission cancels it", async t => {
  const { events, toggle, room, lp, track } = nativeRoom(t);
  lp.permissions.canPublishSources = [2];
  await assert.rejects(toggle(), /unavailable in this room/);
  assert.deepEqual(events, []);
  lp.permissions.canPublishSources = [];
  await toggle();
  lp.permissions.canPublish = false;
  room.emit(RoomEvent.ParticipantPermissionsChanged, undefined, lp);
  assert.equal(track.readyState, "ended");
  assert.equal(events.at(-1)[0], "end");
});

test("failed publication releases the captured display and canvas", async t => {
  const { events, toggle, track, lp } = nativeRoom(t);
  lp.publishData = async () => { throw new Error("Permission denied"); };
  await assert.rejects(toggle(), /Permission denied/);
  assert.equal(events.at(-1)[0], "screen_stop");
  assert.equal(track.readyState, "ended");
});

test("capture failure unpublishes only the affected screen", async t => {
  const { events, toggle, track, next } = nativeRoom(t);
  await toggle();
  next.reject("Display removed");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(track.readyState, "ended");
  assert.deepEqual(events.at(-1), ["error", "Display removed"]);
  assert.equal(events.at(-2)[0], "end");
});

test("legacy unpublish cannot stop a RustDesk share and rotating epoch closes it", async t => {
  const { room, toggle, track, streams } = nativeRoom(t);
  await toggle();
  room.emit(RoomEvent.LocalTrackUnpublished, { source: Track.Source.ScreenShare, trackSid: "old" });
  assert.equal(track.readyState, "live");
  streams.rotateKeys(new Map());
  assert.equal(track.readyState, "ended");
});

test("native system audio shares the screen lifecycle, including a static desktop", async t => {
  const saved = globalThis.AudioContext;
  const sound = { stopped: false, stop() { this.stopped = true; } };
  const scheduled = [];
  globalThis.AudioContext = class {
    currentTime = 0;
    createMediaStreamDestination() { return { stream: { getAudioTracks: () => [sound] } }; }
    createBuffer(channels, count, rate) {
      assert.deepEqual([channels, count, rate], [1, 2, 48000]);
      return { duration: count / rate, copyToChannel: data => scheduled.push([...data]) };
    }
    createBufferSource() { return { connect() {}, start() {} }; }
    async resume() {}
    async close() {}
  };
  t.after(() => { globalThis.AudioContext = saved; });
  const pcm = new ArrayBuffer(12);
  new DataView(pcm).setUint32(0, 8, true);
  new Float32Array(pcm, 4).set([0.25, -0.5]);
  const packets = [[0, 0, 0, 0, 255, 216, 255, 217], pcm];
  const pending = Promise.withResolvers();
  const { streams, events, track, toggle } = nativeRoom(t, {
    screen_frame: () => packets.shift() ?? pending.promise,
  });
  await streams.toggleShare({ ...nativeOptions, audio: true }, assert.fail);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events.filter(([name]) => name === "publish").map(([, , opts]) => opts.source),
    [Track.Source.ScreenShareAudio]);
  assert.deepEqual(scheduled, [[0.25, -0.5]]);
  await toggle();
  pending.resolve(new ArrayBuffer(0));
  assert.equal(sound.stopped, true);
  assert.equal(track.readyState, "ended");
});

test("5 FPS reaches the capture options at every resolution", async t => {
  const saved = navigator.mediaDevices;
  t.after(() => { navigator.mediaDevices = saved; });
  navigator.mediaDevices = { async getDisplayMedia(capture) {
    assert.equal(capture.video.frameRate.max, 5);
    assert.equal(capture.audio, false);
    return { getVideoTracks: () => [{}] };
  }};
  for (const resolution of ["720p", "1080p", "source"]) {
    await captureBrowser({ resolution, audio: false, fps: 5 });
  }
});

test("RustDesk wire fields, key agreement, frame authentication and replay", async () => {
  const { ephemeral, frameCipher, pack, unpack } = await vite.ssrLoadModule("/src/lib/rustdesk.ts");
  const a = ephemeral(), b = ephemeral();
  const sender = frameCipher(a.secret, b.pub, "stream", "pair");
  const viewer = frameCipher(b.secret, a.pub, "stream", "pair");
  const wrong = frameCipher(b.secret, a.pub, "stream", "other");
  const bytes = pack("vp8", { byteLength: 2, copyTo: buf => buf.set([7, 9]), type: "key", timestamp: 3000 });
  assert.deepEqual([...bytes], [50, 12, 98, 10, 10, 8, 10, 2, 7, 9, 16, 1, 24, 3]);
  const box = sender.seal(bytes);
  assert.equal(wrong.open(box), null);
  assert.deepEqual(unpack("vp8", viewer.open(box)), { type: "key", data: Uint8Array.of(7, 9), timestamp: 3000 });
  assert.equal(viewer.open(box), null);
  assert.throws(() => unpack("vp8", Uint8Array.of(42, 0)));
});

test("concurrent Watch requests renew one screen ticket after a long call", async t => {
  const { screenTicket } = await vite.ssrLoadModule("/src/lib/rustdesk.ts");
  let time = 0, calls = 0;
  t.mock.method(Date, "now", () => time);
  const ticket = screenTicket("first", async body => {
    assert.deepEqual(body, { sid: "PA_a", ticket: "first" });
    calls++;
    return "renewed";
  });
  assert.equal(await ticket("PA_a"), "first");
  time = 61 * 60_000;
  assert.deepEqual(await Promise.all([ticket("PA_a"), ticket("PA_a")]), ["renewed", "renewed"]);
  assert.equal(await ticket("PA_a"), "renewed");
  assert.equal(calls, 1);
});

test("Watch while joining waits for the selected peer, and cancellation prevents a late start", () => {
  const room = new EventEmitter();
  room.localParticipant = { async publishData() {} };
  const host = { identity: "host", trackPublications: new Map() };
  room.remoteParticipants = new Map([["host", host]]);
  const streams = new Streams(room, () => {}, () => true, route);
  streams.connected();
  assert(streams.watch("host", true));
  streams.watch(null);
  announce(room, "host", crypto.randomUUID(), true);
  assert(!streams.watching(host));
  room.emit(RoomEvent.ParticipantDisconnected, host);
  assert(streams.watch("host", true));
  announce(room, "host", crypto.randomUUID(), true);
  assert(streams.watching(host));
  streams.dispose();
});

test("an encrypted screen frame cannot be opened with a different epoch", async () => {
  const { ephemeral, frameCipher } = await vite.ssrLoadModule("/src/lib/rustdesk.ts");
  const a = ephemeral(), b = ephemeral();
  const key = new Uint8Array(32).fill(1);
  const box = frameCipher(a.secret, b.pub, "stream", "pair", key).seal(Uint8Array.of(42));
  assert.deepEqual(frameCipher(b.secret, a.pub, "stream", "pair", key).open(box), Uint8Array.of(42));
  assert.equal(frameCipher(b.secret, a.pub, "stream", "pair", new Uint8Array(32).fill(2)).open(box), null);
  assert.equal(frameCipher(b.secret, a.pub, "stream", "pair").open(box), null);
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

test("voice channels and direct calls attach the mic processor before publishing", async (t) => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const { callEngine } = await vite.ssrLoadModule("/src/lib/call.ts");
  const { MicProcessor } = await vite.ssrLoadModule("/src/lib/noise.ts");
  const audioContext = {};
  const processedTrack = Object.assign(new EventTarget(), { stop() {} });
  let captures = 0;
  globalThis.MediaStream = class {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
  };
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      async getUserMedia() {
        captures++;
        const track = Object.assign(new EventTarget(), {
          kind: "audio",
          getSettings: () => ({ deviceId: "default" }),
          getConstraints: () => ({}),
          stop() {},
        });
        return new MediaStream([track]);
      },
    },
  });
  t.after(() => {
    delete globalThis.MediaStream;
    delete navigator.mediaDevices;
  });
  t.mock.method(MicProcessor.prototype, "init", async function (opts) {
    assert.equal(opts.audioContext, audioContext);
    this.processedTrack = processedTrack;
  });

  for (const [engine, state] of [
    [voice, { status: "connected", muted: false, deafened: false }],
    [callEngine, { active: { muted: false, deafened: false } }],
  ]) {
    const previous = engine.getSnapshot();
    const room = new Room();
    const participant = room.localParticipant;
    await participant.setAudioContext(audioContext);
    let published;
    t.mock.method(participant, "publishTrack", async (track) => {
      assert.equal(track.source, Track.Source.Microphone);
      assert.equal(track.mediaStreamTrack, processedTrack);
      published = track;
    });

    engine.room = room;
    if (engine === callEngine) engine.connected = true;
    engine.set(state);
    try {
      await engine.syncMic();
      assert.ok(published, engine.getSnapshot().error ?? engine.getSnapshot().notice ?? "microphone was not published");
    } finally {
      published?.stop();
      engine.room = null;
      if (engine === callEngine) engine.connected = false;
      engine.set(previous);
    }
  }
  assert.equal(captures, 2);
});

let sounds = 0;
let playedUrls = [];
function installAudioMock() {
  playedUrls = [];
  const MockAudio = class {
    constructor(src = "") {
      this.src = src;
      this.volume = 1;
      this.preload = "auto";
    }
    canPlayType(type) {
      return type.includes("ogg") ? "probably" : "";
    }
    cloneNode() {
      return new MockAudio(this.src);
    }
    play() {
      sounds++;
      playedUrls.push(this.src);
      return Promise.resolve();
    }
    pause() {}
  };
  globalThis.Audio = MockAudio;
  window.Audio = MockAudio;
}

test("a new stream chimes once, existing streams and deafened listeners stay quiet", () => {
  installAudioMock();
  let deafened = false;
  const room = new EventEmitter();
  room.localParticipant = { async publishData() {} };
  room.remoteParticipants = new Map([["a", { identity: "a", trackPublications: new Map() }]]);
  const streams = new Streams(room, () => {}, () => deafened, route);
  streams.connected();
  announce(room, "a", crypto.randomUUID(), true);
  assert.equal(sounds, 0);
  const id = crypto.randomUUID();
  announce(room, "a", id);
  const once = sounds;
  assert.ok(once > 0);
  announce(room, "a", id);
  assert.equal(sounds, once);
  deafened = true;
  announce(room, "a", crypto.randomUUID());
  assert.equal(sounds, once);
});

test("voice membership chimes only for live peers and respects separate join and leave preferences", async t => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const { getSettings, updateSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const { setDndMode } = await vite.ssrLoadModule("/src/lib/sound.ts");
  const prev = getSettings();
  const engine = new voice.constructor();
  const room = new EventEmitter();
  engine.room = room;
  engine.wire(room);
  t.after(() => { engine.room = null; updateSettings(prev); setDndMode(false); });
  const peer = {identity: "guest", name: "Guest"};
  const join = () => room.emit(RoomEvent.ParticipantConnected, peer);
  const leave = () => room.emit(RoomEvent.ParticipantDisconnected, peer);
  installAudioMock();
  const baseline = sounds;
  room.state = "connected";
  engine.set({ status: "connecting", deafened: false });
  join();
  engine.set({ status: "connected" });
  room.state = "reconnecting";
  leave();
  room.state = "connected";
  engine.set({ serverDeafened: true });
  join();
  engine.set({ serverDeafened: false, deafened: true });
  leave();
  engine.set({ deafened: false });
  setDndMode(true);
  join();
  setDndMode(false);
  assert.equal(sounds, baseline);
  join();
  assert.equal(sounds, baseline + 1);
  assert.equal(playedUrls.at(-1), "/sounds/user_join_voice.ogg");
  updateSettings({ soundAlerts: {join: false} });
  join();
  leave();
  assert.equal(sounds, baseline + 2);
  assert.equal(playedUrls.at(-1), "/sounds/user_leave_voice.ogg");
  updateSettings({ alertVolume: 0 });
  leave();
  assert.equal(sounds, baseline + 2);
});

test("stream viewer list updates, broadcasts, and plays Stoat join/leave sounds without retry spam", async () => {
  installAudioMock();
  const sent = [];
  const room = new EventEmitter();
  const viewerPeer = { identity: "viewer1", name: "Viewer 1", trackPublications: new Map() };
  room.localParticipant = {
    identity: "host",
    sid: "host-sid",
    permissions: { canPublish: true, canPublishData: true, canPublishSources: [] },
    async publishData(bytes) {
      sent.push(JSON.parse(new TextDecoder().decode(bytes)));
    },
  };
  room.remoteParticipants = new Map([["viewer1", viewerPeer]]);
  const hostRoute = { ...route, keys: undefined };
  const streams = new Streams(room, () => {}, () => false, hostRoute);
  streams.connected();

  // Remote viewer list message is tracked cleanly for viewers too.
  const sid = crypto.randomUUID();
  room.emit(RoomEvent.DataReceived, new TextEncoder().encode(JSON.stringify({ type: "live", id: sid, codec: "vp8", existing: true })), viewerPeer, undefined, "tiscord.rustdesk.v1");
  room.emit(RoomEvent.DataReceived, new TextEncoder().encode(JSON.stringify({ type: "viewers", id: sid, peers: ["alice", "bob"] })), viewerPeer, undefined, "tiscord.rustdesk.v1");
  assert.deepEqual(streams.viewers("viewer1"), ["alice", "bob"]);

  // Simulate host sharing and receiving watch + retry + leave.
  const viewersMap = new Map();
  const hid = crypto.randomUUID();
  streams.host = {
    id: hid,
    codec: "vp8",
    encoder: {
      viewers: viewersMap,
      remove(id) { viewersMap.delete(id); },
      stop() { viewersMap.clear(); },
    },
    capture: { stop() {} },
  };
  const baseSounds = sounds;
  const pair = crypto.randomUUID();
  const { ephemeral } = await vite.ssrLoadModule("/src/lib/rustdesk.ts");
  const { pub: pubKey } = ephemeral();
  const watchMsg = new TextEncoder().encode(JSON.stringify({ type: "watch", id: hid, pair, pub: pubKey }));
  room.emit(RoomEvent.DataReceived, watchMsg, viewerPeer, undefined, "tiscord.rustdesk.v1");
  assert.deepEqual(streams.viewers("host"), ["viewer1"]);
  assert.equal(sounds, baseSounds + 1);
  assert.equal(playedUrls.at(-1), "/sounds/user_join_voice.ogg");
  assert.deepEqual(sent.find(m => m.type === "viewers" && m.id === hid)?.peers, ["viewer1"]);

  // Duplicate watch retry with the same pair does not replay sound.
  room.emit(RoomEvent.DataReceived, watchMsg, viewerPeer, undefined, "tiscord.rustdesk.v1");
  assert.equal(sounds, baseSounds + 1);

  // Leave removes viewer, broadcasts empty list, and plays leave cue.
  const leaveMsg = new TextEncoder().encode(JSON.stringify({ type: "leave", id: hid, pair }));
  room.emit(RoomEvent.DataReceived, leaveMsg, viewerPeer, undefined, "tiscord.rustdesk.v1");
  assert.deepEqual(streams.viewers("host"), []);
  assert.equal(sounds, baseSounds + 2);
  assert.equal(playedUrls.at(-1), "/sounds/user_leave_voice.ogg");
  assert.deepEqual(sent.filter(m => m.type === "viewers" && m.id === hid).at(-1)?.peers, []);
});

test("desktop alerts filter events independently of sounds and hide names and bodies", async t => {
  const { notifyDesktop } = await vite.ssrLoadModule("/src/lib/sound.ts");
  const { getSettings, updateSettings } = await vite.ssrLoadModule("/src/lib/settings.ts");
  const prev = getSettings();
  t.after(() => updateSettings(prev));
  updateSettings({ desktopNotifications: true, soundsEnabled: false, hidePreviews: true,
    desktopAlerts: { dm: false, join: true } });
  const start = commands.length;
  for (const kind of ["dm", "leave", "join"]) notifyDesktop("Alice", "Secret", undefined, kind);
  const notices = commands.slice(start).filter(cmd => cmd.name === "plugin:notification|notify");
  assert.deepEqual(notices.map(cmd => cmd.args.options), [
    { title: "Tiscord", body: "New notification", silent: true },
  ]);
});

const { groupVoicePreview } = await vite.ssrLoadModule("/src/lib/voicePreview.ts");

test("server preview groups interleaved voice participants and hides empty rooms", () => {
  assert.deepEqual(groupVoicePreview([]), { visible: [], hidden: 0 });
  const roster = ["a", "b", "b", "a", "a"].map((channel_id, user_id) => ({ channel_id, user_id }));
  const { visible, hidden } = groupVoicePreview(roster);
  assert.equal(hidden, 0);
  assert.deepEqual(visible.map(room => room.people.map(p => p.user_id)), [[0, 3, 4], [1, 2]]);
});

test("server preview caps avatars and counts overflow even in large rooms", () => {
  const roster = Array.from({ length: 10000 }, (_, user_id) => ({
    channel_id: user_id < 100 ? String(user_id % 10) : "large", user_id,
  }));
  const { visible, hidden } = groupVoicePreview(roster);
  assert.equal(hidden, 8);
  assert.deepEqual(visible.map(room => room.count), [9900, 10, 10]);
  assert.deepEqual(visible.map(room => room.people.length), [5, 5, 5]);
});

test("join choices hide unapproved candidates and follow the pinned room even after edits", async () => {
  const { joinRegions } = await vite.ssrLoadModule("/src/lib/voicePolicy.ts");
  const primary = { id: "default" };
  const edge = { id: "edge", audio_only: true };
  const policy = { options: [primary, edge], allowed: [], admin: true };
  assert.deepEqual(joinRegions(policy), [primary]);
  assert.deepEqual(joinRegions({ ...policy, allowed: ["edge"] }), [primary, edge]);
  assert.deepEqual(joinRegions({ ...policy, current: edge }), [edge]);
  assert.deepEqual(joinRegions({ ...policy, allowed: ["edge"], current: primary }), [primary]);
});

test("voice requests carry the selected backend and audio-only shortcuts cannot start capture", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  let body;
  engine.voiceApi = async (_node, _path, _method, data) => {
    body = data;
    throw new Error("stop before connecting");
  };
  await engine.join({ guild_id: "g", id: "room" }, undefined, "test-node", false, "edge");
  assert.equal(body.backend_id, "edge");
  assert.equal(body.media_registry, 1);
  engine.set({ audioOnly: true });
  engine.room = { get localParticipant() { throw new Error("unexpected capture"); } };
  await engine.toggleShare();
  await engine.toggleCamera();
});

test("microphone preview temporarily deafens without changing personal preferences", async () => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  if (engine.getSnapshot().muted) await engine.toggleMute();
  for (const [muted, deafened] of [[false,false], [true,false], [true,true]]) {
    if (muted !== engine.getSnapshot().muted) await engine.toggleMute();
    if (deafened !== engine.getSnapshot().deafened) await engine.toggleDeafen();
    const test = engine.beginMicTest();
    await test.ready;
    await engine.toggleMute();
    await engine.toggleDeafen();
    assert.equal(engine.getSnapshot().muted, true);
    assert.equal(engine.getSnapshot().deafened, true);
    assert.equal(engine.effectiveMicOn(), false);
    engine.savePrefs();
    assert.equal(new voice.constructor().getSnapshot().deafened, deafened);
    test.stop();
    test.stop();
    assert.equal(engine.getSnapshot().muted, muted);
    assert.equal(engine.getSnapshot().deafened, deafened);
  }
  await engine.toggleMute();
});

test("mic test waits for live channel mute, silences remote audio and respects moderation on return", async t => {
  const { voice } = await vite.ssrLoadModule("/src/lib/voice.ts");
  const engine = new voice.constructor();
  const remote = { el: { muted: false, volume: 1 } };
  const lp = {
    isMicrophoneEnabled: true,
    getTrackPublication: () => ({}),
    async setMicrophoneEnabled(on) { this.isMicrophoneEnabled = on; },
  };
  engine.room = { localParticipant: lp };
  engine.remoteNodes.set("peer", [remote]);
  engine.set({ status: "connected", canSpeak: true, serverMuted: false });
  t.mock.method(engine, "refresh", () => {});
  const preview = engine.beginMicTest();
  await preview.ready;
  assert.equal(lp.isMicrophoneEnabled, false);
  assert.equal(remote.el.muted, true);
  preview.stop();
  await engine.micQueue;
  assert.equal(lp.isMicrophoneEnabled, true);
  assert.equal(remote.el.muted, false);
  const second = engine.beginMicTest();
  await second.ready;
  engine.set({ serverMuted: true });
  second.stop();
  await engine.micQueue;
  assert.equal(lp.isMicrophoneEnabled, false);
  assert.equal(engine.getSnapshot().serverMuted, true);
});

test("desktop preview builds require explicit consent even with old default settings", async () => {
  const previous = saved.get("tiscord.settings");
  try {
    saved.delete("tiscord.settings");
    const fresh = await vite.ssrLoadModule("/src/lib/settings.ts?fresh");
    assert.equal(fresh.getSettings().updateIncludePrerelease, false);
    saved.set("tiscord.settings", JSON.stringify({updateIncludePrerelease:true,autoCheckUpdates:false}));
    const migrated = await vite.ssrLoadModule("/src/lib/settings.ts?migrate");
    assert.equal(migrated.getSettings().updateIncludePrerelease, false);
    assert.equal(migrated.getSettings().autoCheckUpdates, false);
    migrated.updateSettings({updateIncludePrerelease:true});
    const optedIn = await vite.ssrLoadModule("/src/lib/settings.ts?optedIn");
    assert.equal(optedIn.getSettings().updateIncludePrerelease, true);
  } finally {
    if (previous === undefined) saved.delete("tiscord.settings");
    else saved.set("tiscord.settings",previous);
  }
});

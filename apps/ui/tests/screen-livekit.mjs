// Optional local smoke test. Both senders use synthetic pixels and a 440 Hz tone.
// Only the capture boundary is stubbed. Uses real hbbr for video, LiveKit for audio and control.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as tcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "vite";

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const key = randomBytes(32).toString("hex");
const port = 18780;
const livekit = spawn(process.env.LIVEKIT_BIN || "livekit-server", [
  "--bind", "127.0.0.1", "--node-ip", "127.0.0.1", "--config-body",
  `port: ${port}
rtc:
  tcp_port: 18781
  udp_port: 18782
  use_external_ip: false
  enable_loopback_candidate: true
keys:
  localtest: ${key}
`,
], { stdio: "ignore" });
await once(livekit, "spawn");
const exited = once(livekit, "exit");

const root = fileURLToPath(new URL("..", import.meta.url));
const listener = tcpServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const bind = "127.0.0.1:" + listener.address().port;
listener.close();
await once(listener, "close");
const origin = "http://" + bind;
const directory = await mkdtemp(join(tmpdir(), "tiscord-screen-"));
const binary = process.env.TISCORD_BIN || resolve(root, "../../target/debug/tiscord-server");
const primary = spawn(binary, [], {
  cwd: directory, stdio: "ignore",
  env: {
    ...process.env, TISCORD_BIND: bind, TISCORD_PUBLIC_URL: origin,
    TISCORD_SEED_DEFAULT_GUILD: "false", DATABASE_URL: "sqlite://screen.db?mode=rwc",
    TISCORD_JWT_SECRET: randomBytes(32).toString("hex"), TISCORD_UPLOAD_DIR: "uploads",
    LIVEKIT_API_KEY: "localtest", LIVEKIT_API_SECRET: key,
    LIVEKIT_URL: "ws://127.0.0.1:" + port, LIVEKIT_HTTP_URL: "http://127.0.0.1:" + port,
  },
});

async function api(path, account, body, status = 200) {
  const response = await fetch(origin + "/api" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(account && { Authorization: "Bearer " + account.token }),
    },
    body: body && JSON.stringify(body),
  });
  assert.equal(response.status, status, path + " returned " + response.status);
  return response.json();
}

async function accounts() {
  for (let i = 0; i < 100; i++) {
    if (primary.exitCode !== null) throw new Error("Local Tiscord exited");
    if (await fetch(origin + "/api/node/info").then(r => r.ok, () => false)) break;
    await sleep(50);
  }
  const users = [];
  for (const username of ["host", "watch_a", "watch_b", "watch_c"]) {
    users.push(await api("/auth/register", null, { username, password: randomBytes(16).toString("hex") }));
  }
  const [host, ...others] = users;
  const guild = await api("/guilds", host, { name: "Test" });
  const channels = await api("/guilds/" + guild.id + "/channels", host);
  const channel = channels.find(ch => ch.kind === "voice");
  const path = "/channels/" + channel.id + "/voice-token";
  const request = { media_registry: 1, backend_id: "default" };
  await api(path, others[0], request, 403);
  for (const user of others) await api("/guilds/join", user, { code: guild.invite_code });
  const grants = await Promise.all(users.map(user => api(path, user, request)));
  assert(grants.every(g => g.room === grants[0].room && !g.audio_only && g.can_speak));
  return { users, grants };
}

async function directCall([host, peer, outsider], socket) {
  const signal = AbortSignal.timeout(5000);
  await once(socket, "open", { signal });
  socket.send(JSON.stringify({ t: "auth", d: { token: peer.token } }));
  await once(socket, "message", { signal });
  await api("/friends", host, { username: peer.user.username });
  await api("/friends/" + host.user.id + "/accept", peer, {});
  const offer = await api("/calls", host, { peer_id: peer.user.id });
  const path = "/calls/" + offer.id;
  await api(path + "/respond", peer, { accept: true });
  await api(path + "/token", outsider, {}, 403);
  return Promise.all([host, peer].map(user => api(path + "/token", user, {})));
}

async function connect({ jwt, port, host, native, hostId, ticket, relay }) {
  window.hostId = hostId;
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const c = canvas.getContext("2d");
  let count = 0;
  window.stops = 0;
  function paint() {
    c.fillStyle = "#07c959";
    c.fillRect(0, 0, 1280, 720);
    c.fillStyle = "#31313b";
    c.fillRect((count++ * 43) % 950, 250, 300, 120);
  }
  if (host && native) {
    let withAudio;
    window.__TAURI__ = { core: { invoke: async (cmd, args) => {
      if (cmd === "screen_start") withAudio = args.audio;
      if (cmd === "screen_stop") window.stops++;
      if (cmd !== "screen_frame") return;
      await new Promise(resolve => setTimeout(resolve, 200));
      paint();
      const jpeg = await (await new Promise(r => canvas.toBlob(r, "image/jpeg", .85))).arrayBuffer();
      if (!withAudio) return jpeg;
      const pcm = Float32Array.from({ length: 9600 }, (_, i) => .35 * Math.sin(2 * Math.PI * 440 * i / 48000));
      const data = new Uint8Array(4 + pcm.byteLength + jpeg.byteLength);
      new DataView(data.buffer).setUint32(0, pcm.byteLength, true);
      data.set(new Uint8Array(pcm.buffer), 4);
      data.set(new Uint8Array(jpeg), 4 + pcm.byteLength);
      return data.buffer;
    } } };
  }
  navigator.mediaDevices.getDisplayMedia = async () => {
    if (native || !host) throw new Error("Unexpected browser capture");
    paint();
    const media = canvas.captureStream(5);
    const audio = new AudioContext();
    const destination = audio.createMediaStreamDestination();
    const tone = audio.createOscillator();
    tone.connect(destination);
    tone.start();
    media.addTrack(destination.stream.getAudioTracks()[0]);
    const timer = setInterval(() => {
      if (media.active) return paint();
      clearInterval(timer);
      void audio.close();
    }, 200);
    return media;
  };
  const { Streams } = await import("/src/lib/streams.ts");
  const { Room, RoomEvent, Track } = await import("/screen-sdk.js");
  const room = window.room = new Room({ adaptiveStream: false, dynacast: false });
  window.errors = [];
  window.source = Track.Source.ScreenShare;
  window.transport = { bytes: 0, frames: {}, legacy: false };
  const send = WebSocket.prototype.send;
  if (location.search.includes("debug")) {
    const Original = WebSocket;
    window.WebSocket = class extends Original {
      constructor(...args) {
        super(...args);
        if (this.url !== relay) return;
        let first = true;
        this.addEventListener("message", ev => {
          if (typeof ev.data === "string") console.log("relay ready");
          else if (first) { console.log("received first", ev.data.byteLength); first = false; }
        });
        this.addEventListener("close", ev => console.log("relay closed", ev.code));
      }
    };
  }
  const counts = new WeakMap();
  let next = 0;
  WebSocket.prototype.send = function(data) {
    if (this.url === relay && typeof data !== "string") {
      if (!counts.has(this)) { console.log("sent first", data.byteLength); counts.set(this, ++next); }
      const n = counts.get(this);
      transport.frames[n] = (transport.frames[n] ?? 0) + 1;
      transport.bytes += data.byteLength;
    }
    return send.call(this, data);
  };
  const check = pub => { if (pub.source === source) transport.legacy = true; };
  room.on(RoomEvent.LocalTrackPublished, check).on(RoomEvent.TrackPublished, check);
  window.streams = new Streams(room, () => {
    const peer = room.remoteParticipants.get(hostId);
    const track = peer && streams.screen(peer);
    const video = document.querySelector("video");
    if (track !== video.srcObject?.getVideoTracks()[0]) video.srcObject = track ? new MediaStream([track]) : null;
  }, () => true, { ticket: async () => ticket, url: relay, report: message => { console.error(message); errors.push(message); } });
  room.on(RoomEvent.TrackSubscribed, track => {
    if (track.kind === "video") track.attach(document.querySelector("video"));
  });
  room.on(RoomEvent.TrackUnsubscribed, track => track.detach());
  if (location.search.includes("debug")) {
    room.on(RoomEvent.DataReceived, (data, peer, _, topic) => {
      if (topic === "tiscord.rustdesk.v1") console.log("relay signal", JSON.parse(new TextDecoder().decode(data)).type,
        !!peer, !!streams.host, streams.host?.encoder?.viewers.size);
    });
  }
  await room.connect("ws://127.0.0.1:" + port, jwt, { autoSubscribe: false });
  streams.connected();
  // Independent synthetic mic. Screen cleanup must leave this publication live.
  if (host) {
    const mic = window.mic = new AudioContext();
    await mic.resume();
    const output = mic.createMediaStreamDestination();
    const oscillator = mic.createOscillator();
    oscillator.frequency.value = 240;
    oscillator.connect(output);
    oscillator.start();
    await room.localParticipant.publishTrack(output.stream.getAudioTracks()[0], {
      source: Track.Source.Microphone,
    });
  }
  window.micEnergy = async () => {
    const track = room.remoteParticipants.get(hostId)?.getTrackPublication(Track.Source.Microphone)?.track;
    if (!track?.mediaStreamTrack.enabled) return 0;
    const stats = await track.receiver.getStats();
    return [...stats.values()].find(s => s.type === "inbound-rtp")?.totalAudioEnergy ?? 0;
  };
  window.toggle = (audio = true) => streams.toggleShare({
    display: native ? "test" : undefined, fps: 5, audio, resolution: "720p",
  }, message => { console.error(message); errors.push(message); });
  window.videoPub = () => {
    const peer = room.remoteParticipants.get(hostId);
    return peer && streams.sharing(peer) ? { track: streams.screen(peer) } : undefined;
  };
  window.sound = () => room.remoteParticipants.get(hostId)?.getTrackPublication(Track.Source.ScreenShareAudio);
}

async function measure(page) {
  return page.evaluate(() => ({ ...transport, at: performance.now() }));
}

async function watch(page, audio = true) {
  const before = Date.now();
  assert(await page.evaluate(() => streams.watch(hostId)));
  await page.waitForFunction(() => {
    const v = document.querySelector("video");
    if (v.readyState < 2) return false;
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(v, 0, 0);
    const [r, g, b] = ctx.getImageData(20, 20, 1, 1).data;
    return g > 140 && r < 60 && b < 140;
  });
  console.log("Watch to decoded frame (ms)", Date.now() - before);
  if (!audio) return;
  await page.waitForFunction(async () => {
    const track = sound()?.track;
    if (!track?.mediaStreamTrack.enabled) return false;
    const stats = await track.receiver.getStats();
    return [...stats.values()].some(s => s.type === "inbound-rtp" && s.totalAudioEnergy > .001);
  });
}

async function probe(browser, url, native, grants, users) {
  const hostId = users[0].user.id;
  const name = grants.length === 2 ? "direct" : native ? "native" : "standard";
  const pages = await Promise.all(grants.map(async ({ token, screen_ticket: ticket }, index) => {
    const page = await (native && index === 0 && webkitHost ? webkitHost : browser).newPage();
    page.setDefaultTimeout(30000);
    assert(ticket);
    page.on("pageerror", e => console.error("page", index, e.message));
    page.on("console", msg => { if (msg.type() === "error" || (process.env.DEBUG_SCREEN && /^(relay|received first|sent first)/.test(msg.text()))) console.error(Date.now(), index, msg.text().slice(0, 100)); });
    await page.goto(url + "probe" + (process.env.DEBUG_SCREEN ? "?debug" : ""));
    await page.evaluate(connect, { jwt: token, ticket, relay: "ws://" + bind + "/ws/screen", port, host: index === 0, native, hostId });
    return page;
  }));
  const [host, ...others] = pages;
  const sid = await host.evaluate(() => room.localParticipant.sid);
  const peer = await others[0].evaluate(() => room.localParticipant.identity);
  const renewal = { ticket: grants[0].screen_ticket, sid };
  await api("/screen/renew", users[1], renewal, 403);
  await api("/screen/renew", users[0], { ...renewal, sid: "PA_stale" }, 403);
  const ticket = await api("/screen/renew", users[0], renewal);
  assert.equal(typeof ticket, "string");
  await host.evaluate(ticket => { streams.route.ticket = async () => ticket; }, ticket);
  const join = { ticket, pair: randomUUID(), sid, peer, sender: true };
  for (const invalid of [{ ...join, sid: "PA_stale" }, { ...join, ticket: grants[0].token }, { ...join, peer: hostId }]) {
    const ws = new WebSocket("ws://" + bind + "/ws/screen");
    await once(ws, "open");
    let accepted = false;
    ws.addEventListener("message", () => { accepted = true; });
    const closed = once(ws, "close", { signal: AbortSignal.timeout(6000) });
    ws.send(JSON.stringify(invalid));
    await closed;
    assert.equal(accepted, false, "invalid screen ticket, identity or membership accepted");
  }
  await Promise.all(others.map(p => p.waitForFunction(async () => await micEnergy() > 0)));
  const start = Date.now();
  await host.evaluate(() => toggle());
  for (const p of others) {
    await p.waitForFunction(() => !!videoPub() && !!sound());
    assert.equal(await p.evaluate(() => !!videoPub().track || !!sound().track), false);
  }
  assert.equal((await measure(host)).bytes, 0);
  console.log(name, "LIVE without auto subscription (ms)", Date.now() - start);
  for (const viewers of [[others[0]], others.slice(1)]) {
    if (!viewers.length) break;
    await Promise.all(viewers.map(watch));
    const a = await measure(host);
    await sleep(7000);
    const b = await measure(host);
    const seconds = (b.at - a.at) / 1000;
    const fps = Object.entries(b.frames).map(([id, n]) => (n - (a.frames[id] ?? 0)) / seconds);
    console.log(name, viewers.length === 1 ? "1 viewer" : "3 viewers", "video kbps",
      Math.round((b.bytes - a.bytes) * 8 / seconds / 1000), "fps per relay leg", fps.map(f => f.toFixed(2)));
    assert(fps.length === (viewers.length === 1 ? 1 : 3) && fps.every(f => f > 0 && f <= 5.5));
  }
  await others[0].evaluate(() => streams.watch(null));
  await others[0].waitForFunction(() => !videoPub().track && !sound()?.track);
  if (others[1]) assert(await others[1].evaluate(() => !!videoPub().track && !!sound().track));
  await host.evaluate(() => toggle());
  for (const p of others) await p.waitForFunction(() => !videoPub() && !sound());
  for (const p of others) {
    const before = await p.evaluate(() => micEnergy());
    await p.waitForFunction(async value => await micEnergy() > value, before);
  }
  if (native) assert.equal(await host.evaluate(() => stops), 1);
  await host.evaluate(() => toggle(false));
  for (const p of others) {
    await p.waitForFunction(() => !!videoPub());
    assert.equal(await p.evaluate(() => !!videoPub().track || !!sound() ||
      streams.watching(room.remoteParticipants.get(hostId))), false);
  }
  await watch(others[0], false);
  await host.evaluate(async () => { await room.disconnect(); await mic.close(); });
  await others[0].waitForFunction(() => !videoPub() && !sound());
  if (native) await host.waitForFunction(() => stops === 2);
  for (const p of pages) {
    assert.equal((await measure(p)).legacy, false, "unexpected LiveKit screen video");
    assert.deepEqual(await p.evaluate(() => errors), []);
  }
  await Promise.all(others.map(p => p.evaluate(() => room.disconnect())));
  await Promise.all(pages.map(p => p.close()));
  console.log(name, "passed mic continuity, audio, independent stop, fresh Watch on restart and disconnect");
}

let browser, webkitHost, server, socket;
try {
  await once(primary, "spawn");
  const { users, grants } = await accounts();
  server = await createServer({
    root, configFile: false,
    server: { host: "127.0.0.1", port: 0, hmr: false },
    plugins: [{
      name: "test-screen",
      resolveId: id => id === "/screen-sdk.js" ? id : null,
      load: id => id === "/screen-sdk.js" ? 'export {Room, RoomEvent, Track} from "livekit-client"' : null,
      configureServer(s) {
        s.middlewares.use("/probe", (_, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end("<body><video autoplay muted playsinline></video></body>");
        });
      },
    }],
  });
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows", "--autoplay-policy=no-user-gesture-required"],
  });
  if (process.env.WEBKIT_BIN) webkitHost = await webkit.launch({ executablePath: process.env.WEBKIT_BIN });
  assert.equal(livekit.exitCode, null, "Local LiveKit exited. Check ports 18780–18782.");
  const url = server.resolvedUrls.local[0];
  for (const native of [true, false]) await probe(browser, url, native, grants, users);
  socket = new WebSocket("ws://" + bind + "/ws");
  await probe(browser, url, true, await directCall(users, socket), users);
} finally {
  socket?.close();
  if (primary.pid && primary.exitCode === null) {
    const stopped = once(primary, "exit");
    primary.kill();
    await stopped;
  }
  await rm(directory, { recursive: true, force: true });
  await webkitHost?.close();
  await browser?.close();
  await server?.close();
  livekit.kill("SIGTERM");
  await exited;
}

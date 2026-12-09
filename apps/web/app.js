// Tiscord web client. LiveKit's JS SDK (Apache-2.0) handles all media; this file is UI + API glue.
import { Room, RoomEvent, Track } from "./vendor/livekit-client.js";

const $ = (id) => document.getElementById(id);
const state = { token: localStorage.token, user: null, guild: null, channel: null, room: null, remote: null, ws: null };

// Desktop (Tauri) build: the UI is bundled, so the server address is user-configured.
const tauri = window.__TAURI__;
const BASE = () => (localStorage.server || "").replace(/\/$/, "");
if (tauri) { $("serverrow").hidden = false; $("server").value = localStorage.server || ""; }

async function api(path, method = "GET", body) {
  const res = await fetch(BASE() + "/api" + path, {
    method,
    headers: { "content-type": "application/json", ...(state.token ? { authorization: "Bearer " + state.token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ---------- auth ----------
async function authenticate(kind) {
  try {
    if (tauri) localStorage.server = $("server").value.trim();
    const r = await api("/auth/" + kind, "POST", { username: $("u").value, password: $("p").value });
    state.token = localStorage.token = r.token;
    await boot();
  } catch (e) { $("autherr").textContent = e.message; }
}
$("login").onclick = () => authenticate("login");
$("register").onclick = () => authenticate("register");

async function boot() {
  try { state.user = await api("/me"); } catch { delete localStorage.token; state.token = null; return; }
  $("auth").hidden = true; $("app").hidden = false;
  $("me").innerHTML = `${esc(state.user.username)} <button class="small ghost" id="logout">Log out</button>`;
  $("logout").onclick = () => { delete localStorage.token; location.reload(); };
  connectWs();
  await loadGuilds();
  await loadFriends();
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- realtime events ----------
function connectWs() {
  const base = new URL(BASE() || location.origin);
  const ws = new WebSocket(`${base.protocol === "https:" ? "wss" : "ws"}://${base.host}/ws?token=${state.token}`);
  state.ws = ws;
  ws.onmessage = (e) => {
    const { t, d } = JSON.parse(e.data);
    if (t === "message" && d.channel_id === state.channel?.id) addMessage(d);
    else if (t.startsWith("friend.")) loadFriends();
    else if (t === "remote.request") promptRemote(d);
    else if (t === "remote.accepted") startRemote(d.id, "controller", d.mode);
    else if (t === "remote.denied") { banner("Remote request was declined"); }
    else if (t === "remote.ended") endRemote(true);
  };
  ws.onclose = () => setTimeout(() => state.token && connectWs(), 2000);
}

// ---------- guilds / channels ----------
async function loadGuilds() {
  const gs = await api("/guilds");
  $("guilds").innerHTML = "";
  for (const g of gs) {
    const b = document.createElement("button");
    b.textContent = g.name.slice(0, 2).toUpperCase(); b.title = g.name;
    b.onclick = () => openGuild(g);
    $("guilds").append(b);
  }
  const add = document.createElement("button"); add.textContent = "+"; add.className = "ghost"; add.title = "Create or join";
  add.onclick = guildModal; $("guilds").append(add);
  if (!state.guild && gs[0]) openGuild(gs[0]);
}
function guildModal() {
  modal(`<h3>Create or join a server</h3><input id="gname" placeholder="new server name"><button id="gcreate">Create</button>
         <input id="gcode" placeholder="invite code"><button id="gjoin" class="ghost">Join</button><button id="gx" class="ghost">Close</button>`);
  $("gcreate").onclick = async () => { await api("/guilds", "POST", { name: $("gname").value }); closeModal(); loadGuilds(); };
  $("gjoin").onclick = async () => { await api("/guilds/join", "POST", { code: $("gcode").value }); closeModal(); loadGuilds(); };
  $("gx").onclick = closeModal;
}
async function openGuild(g) {
  state.guild = g;
  $("guildname").innerHTML = `<b>${esc(g.name)}</b><br><small title="share to invite">invite: ${esc(g.invite_code)}</small>`;
  const chans = await api(`/guilds/${g.id}/channels`);
  $("channels").innerHTML = "";
  for (const c of chans) {
    const d = document.createElement("div");
    d.className = "chan"; d.textContent = (c.kind === "text" ? "# " : "🔊 ") + c.name;
    d.onclick = () => (c.kind === "text" ? openText(c, d) : joinVoice(c));
    $("channels").append(d);
  }
  const first = $("channels").querySelector(".chan"); if (first) first.click();
}

// ---------- text ----------
async function openText(c, el) {
  state.channel = c;
  document.querySelectorAll(".chan").forEach((x) => x.classList.remove("sel")); el.classList.add("sel");
  $("messages").innerHTML = "";
  (await api(`/channels/${c.id}/messages`)).forEach(addMessage);
}
function addMessage(m) {
  const d = document.createElement("div"); d.className = "m";
  d.innerHTML = `<b>${esc(m.author)}</b>${esc(m.content)}<time>${new Date(m.created_at * 1000).toLocaleTimeString()}</time>`;
  $("messages").append(d); $("messages").scrollTop = 1e9;
}
$("composer").onsubmit = async (e) => {
  e.preventDefault();
  if (!state.channel || !$("msg").value.trim()) return;
  const content = $("msg").value; $("msg").value = "";
  try { await api(`/channels/${state.channel.id}/messages`, "POST", { content }); } catch (err) { banner(err.message); }
};

// ---------- voice ----------
async function joinVoice(c) {
  await leaveVoice();
  const { url, token } = await api(`/channels/${c.id}/voice-token`, "POST");
  const room = new Room({ adaptiveStream: true, dynacast: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  wireMedia(room, $("stage"));
  await room.connect(url, token);
  await room.localParticipant.setMicrophoneEnabled(true);
  state.room = room;
  $("voicebar").hidden = false; $("voiceinfo").textContent = "Connected: " + c.name;
}
async function leaveVoice() {
  if (state.room) { await state.room.disconnect(); state.room = null; }
  $("voicebar").hidden = true; $("stage").innerHTML = "";
}
function wireMedia(room, stage) {
  // Track the elements we create ourselves: LiveKit may already have detached a track by the
  // time TrackUnsubscribed fires, so detach() can return nothing and leave a dead <video>
  // (for a remote session, a frozen screen that still captured input) on the page.
  const els = new Map(); // track sid -> element
  const drop = (sid) => { els.get(sid)?.remove(); els.delete(sid); };
  room.on(RoomEvent.TrackSubscribed, (track) => {
    const el = track.attach();
    els.set(track.sid, el);
    if (track.kind === Track.Kind.Video) { el.dataset.sid = track.sid; stage.append(el); } else document.body.append(el);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach((el) => el.remove()); drop(track.sid); });
  room.on(RoomEvent.Disconnected, () => { for (const sid of [...els.keys()]) drop(sid); });
}
$("mute").onclick = async () => {
  const lp = state.room.localParticipant, on = lp.isMicrophoneEnabled;
  await lp.setMicrophoneEnabled(!on); $("mute").textContent = on ? "Unmute" : "Mute";
};
$("share").onclick = async () => {
  const lp = state.room.localParticipant, on = lp.isScreenShareEnabled;
  await lp.setScreenShareEnabled(!on, { audio: true }); $("share").textContent = on ? "Share screen" : "Stop sharing";
};
$("leave").onclick = leaveVoice;

// ---------- friends ----------
async function loadFriends() {
  const { friends, incoming, outgoing } = await api("/friends");
  const list = $("friendlist"); list.innerHTML = "";
  for (const r of incoming) {
    const d = document.createElement("div"); d.className = "fr";
    d.innerHTML = `<span class="n">${esc(r.username)} wants to be friends</span><button class="small">Accept</button>`;
    d.querySelector("button").onclick = async () => { await api(`/friends/${r.id}/accept`, "POST"); loadFriends(); };
    list.append(d);
  }
  for (const r of outgoing) { const d = document.createElement("div"); d.className = "fr"; d.innerHTML = `<span class="n">${esc(r.username)}</span><small>pending</small>`; list.append(d); }
  for (const f of friends) {
    const d = document.createElement("div"); d.className = "fr";
    const mutual = f.close && f.close_back;
    d.innerHTML = `<span class="dot ${f.online ? "on" : ""}"></span><span class="n">${esc(f.username)}</span>
      <button class="small ghost" data-a="close" title="Close Friends can ask to remote into each other (both must enable)">${f.close ? "★" : "☆"}</button>
      ${mutual && f.online ? '<button class="small" data-a="remote">Remote</button>' : ""}`;
    d.querySelector('[data-a="close"]').onclick = async () => { await api(`/friends/${f.id}/close`, "PUT", { close: !f.close }); loadFriends(); };
    d.querySelector('[data-a="remote"]')?.addEventListener("click", async () => {
      try { await api("/remote/request", "POST", { host_id: f.id }); banner(`Asked ${f.username} for remote access…`); } catch (e) { banner(e.message); }
    });
    list.append(d);
  }
}
$("addfriend").onsubmit = async (e) => {
  e.preventDefault();
  try { await api("/friends", "POST", { username: $("fname").value }); $("fname").value = ""; loadFriends(); } catch (err) { banner(err.message); }
};

// ---------- ask to remote desktop ----------
// Host side: explicit per-session consent. The browser can share the screen (view only);
// injecting mouse/keyboard needs the desktop app (planned), so the web host only offers "view".
function promptRemote(d) {
  const control = tauri ? '<button id="rctl">Allow control</button>' : "";
  modal(`<h3>${esc(d.from)} wants to see ${tauri ? "and control " : ""}your screen</h3>
    <p>Nothing starts unless you accept. You can stop at any time${tauri ? " (or press Ctrl/Cmd+Alt+Shift+Q)" : ""}.</p>
    <button id="rview">Allow view only</button>${control}<button id="rdeny" class="danger">Decline</button>`);
  const accept = async (mode) => {
    closeModal();
    if (mode === "control") {
      // The desktop shell asks again in a native dialog the web page cannot spoof or auto-click.
      const ok = await tauri.core.invoke("remote_grant", { sessionId: d.id, controller: d.from, mode });
      if (!ok) { await api(`/remote/${d.id}/respond`, "POST", { accept: false }); return; }
    }
    await api(`/remote/${d.id}/respond`, "POST", { accept: true, mode });
    startRemote(d.id, "host", mode, d.from_id);
  };
  $("rview").onclick = () => accept("view");
  $("rctl")?.addEventListener("click", () => accept("control"));
  $("rdeny").onclick = async () => { closeModal(); await api(`/remote/${d.id}/respond`, "POST", { accept: false }); };
}
async function startRemote(id, role, mode, peerId) {
  const t = await api(`/remote/${id}/token`, "POST");
  const room = new Room();
  if (role === "controller") wireMedia(room, $("stage"));
  state.remote = { id, room, role, mode: t.mode, peerId };
  if (role === "host" && t.mode === "control") {
    // Only input from the authenticated peer, on the input topic, is ever forwarded to the OS.
    room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
      if (topic !== "input" || participant?.identity !== state.remote?.peerId) return;
      try { tauri.core.invoke("remote_input", { event: JSON.parse(new TextDecoder().decode(payload)) }); } catch {}
    });
  }
  if (role === "controller" && t.mode === "control") room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind === Track.Kind.Video) setTimeout(() => captureInput(room, $("stage").querySelector("video")), 0);
  });
  await room.connect(t.url, t.token);
  if (role === "host") {
    await room.localParticipant.setScreenShareEnabled(true);
    const bar = document.createElement("div"); bar.id = "sharebar";
    bar.innerHTML = `🔴 Your screen is being shared${t.mode === "control" ? " and CONTROLLED" : ""} <button class="small" id="rstop">Stop</button>`;
    document.body.prepend(bar);
    $("rstop").onclick = () => api(`/remote/${id}/end`, "POST").then(() => endRemote(false));
  } else banner(t.mode === "control" ? "Remote control started" : "Remote session started (view only)");
}
async function endRemote(byPeer) {
  if (!state.remote) return;
  const { room } = state.remote; state.remote = null;
  if (tauri) tauri.core.invoke("remote_revoke");
  await room.disconnect();
  $("sharebar")?.remove(); if (byPeer) banner("Remote session ended");
}
if (tauri) tauri.event.listen("remote-revoked", () => {
  const r = state.remote; if (r) api(`/remote/${r.id}/end`, "POST").catch(() => {}).then(() => endRemote(false));
});

// Controller: turn local mouse/keyboard on the shared video into input events (data channel).
function captureInput(room, video) {
  if (!video) return;
  video.tabIndex = 0; video.focus(); video.style.outline = "2px solid #e5484d";
  const send = (ev, lossy) => state.remote?.room === room && room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(ev)), { reliable: !lossy, topic: "input" });
  const norm = (e) => { // map pointer to the video content box (object-fit: contain letterboxing)
    const r = video.getBoundingClientRect(), ar = video.videoWidth / video.videoHeight || r.width / r.height;
    let w = r.width, h = r.height;
    if (w / h > ar) w = h * ar; else h = w / ar;
    const ox = r.left + (r.width - w) / 2, oy = r.top + (r.height - h) / 2;
    return { x: Math.min(1, Math.max(0, (e.clientX - ox) / w)), y: Math.min(1, Math.max(0, (e.clientY - oy) / h)) };
  };
  let last = 0;
  const btn = (b) => ["left", "middle", "right"][b] || "left";
  video.addEventListener("mousemove", (e) => { const n = performance.now(); if (n - last < 16) return; last = n; send({ type: "mouse_move", ...norm(e) }, true); });
  video.addEventListener("mousedown", (e) => { video.focus(); send({ type: "mouse_move", ...norm(e) }, false); send({ type: "mouse_button", button: btn(e.button), down: true }, false); e.preventDefault(); });
  video.addEventListener("mouseup", (e) => { send({ type: "mouse_button", button: btn(e.button), down: false }, false); e.preventDefault(); });
  video.addEventListener("contextmenu", (e) => e.preventDefault());
  video.addEventListener("wheel", (e) => { send({ type: "scroll", dx: Math.sign(e.deltaX), dy: -Math.sign(e.deltaY) }, false); e.preventDefault(); }, { passive: false });
  video.addEventListener("keydown", (e) => { send({ type: "key", key: e.key, down: true }, false); e.preventDefault(); });
  video.addEventListener("keyup", (e) => { send({ type: "key", key: e.key, down: false }, false); e.preventDefault(); });
}

// ---------- helpers ----------
function modal(html) { $("modal").innerHTML = `<div class="card">${html}</div>`; $("modal").hidden = false; }
function closeModal() { $("modal").hidden = true; }
function banner(text) {
  const b = document.createElement("div"); b.id = "banner"; b.textContent = text; b.style.background = "#5865f2";
  document.body.prepend(b); setTimeout(() => b.remove(), 4000);
}

if (state.token) boot();

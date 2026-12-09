// Tiscord web client. LiveKit's JS SDK (Apache-2.0) handles all media; this file is UI + API glue.
import { Room, RoomEvent, Track } from "https://esm.sh/livekit-client@2";

const $ = (id) => document.getElementById(id);
const state = { token: localStorage.token, user: null, guild: null, channel: null, room: null, remote: null, ws: null };

async function api(path, method = "GET", body) {
  const res = await fetch("/api" + path, {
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
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?token=${state.token}`);
  state.ws = ws;
  ws.onmessage = (e) => {
    const { t, d } = JSON.parse(e.data);
    if (t === "message" && d.channel_id === state.channel?.id) addMessage(d);
    else if (t.startsWith("friend.")) loadFriends();
    else if (t === "remote.request") promptRemote(d);
    else if (t === "remote.accepted") startRemote(d.id, "controller");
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
  room.on(RoomEvent.TrackSubscribed, (track) => {
    const el = track.attach();
    if (track.kind === Track.Kind.Video) { el.dataset.sid = track.sid; stage.append(el); } else document.body.append(el);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((el) => el.remove()));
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
  modal(`<h3>${esc(d.from)} wants to see your screen</h3>
    <p>Nothing starts unless you accept. You can stop at any time.</p>
    <button id="rview">Allow view only</button><button id="rdeny" class="danger">Decline</button>`);
  $("rview").onclick = async () => { closeModal(); await api(`/remote/${d.id}/respond`, "POST", { accept: true, mode: "view" }); startRemote(d.id, "host"); };
  $("rdeny").onclick = async () => { closeModal(); await api(`/remote/${d.id}/respond`, "POST", { accept: false }); };
}
async function startRemote(id, role) {
  const t = await api(`/remote/${id}/token`, "POST");
  const room = new Room();
  if (role === "controller") wireMedia(room, $("stage"));
  await room.connect(t.url, t.token);
  state.remote = { id, room, role };
  if (role === "host") {
    await room.localParticipant.setScreenShareEnabled(true);
    const bar = document.createElement("div"); bar.id = "banner";
    bar.innerHTML = `🔴 Your screen is being shared <button class="small" id="rstop">Stop</button>`;
    document.body.prepend(bar);
    $("rstop").onclick = () => api(`/remote/${id}/end`, "POST").then(() => endRemote(false));
  } else banner("Remote session started (view only)");
}
async function endRemote(byPeer) {
  if (!state.remote) return;
  await state.remote.room.disconnect(); state.remote = null;
  $("banner")?.remove(); if (byPeer) banner("Remote session ended");
}

// ---------- helpers ----------
function modal(html) { $("modal").innerHTML = `<div class="card">${html}</div>`; $("modal").hidden = false; }
function closeModal() { $("modal").hidden = true; }
function banner(text) {
  const b = document.createElement("div"); b.id = "banner"; b.textContent = text; b.style.background = "#5865f2";
  document.body.prepend(b); setTimeout(() => b.remove(), 4000);
}

if (state.token) boot();

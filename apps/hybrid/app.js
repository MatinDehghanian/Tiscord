"use strict";
const $ = id => document.getElementById(id);
const encoder = new TextEncoder();
const encode = data => btoa(String.fromCharCode(...new Uint8Array(data)))
  .replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
let keys, pub, token, state, version, room, pending;
const alerts = {
  connected: "Primary available. Continue your conversation there.",
  checking: "Checking the connection to the primary…",
  suspected: "Connection unstable. Local writes are paused while we check the primary.",
  isolated: "Regional outage · Messages stay on this server until verified by the primary. Permissions may be up to 24 hours old.",
  recovering: "Restoring service · Checking access and delivering queued messages. Local writes are paused.",
  locked: "No active regional authorization. Use the primary when available."
};
const sign = async text => encode(await crypto.subtle.sign("Ed25519", keys.privateKey, encoder.encode(text)));
const report = error => { $("error").textContent = error.message; };
async function identity() {
  const request = indexedDB.open("tiscord-hybrid", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("keys");
  const result = req => new Promise((resolve,reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const db = await result(request);
  keys = await result(db.transaction("keys").objectStore("keys").get("device"));
  if (!keys) {
    keys = await crypto.subtle.generateKey("Ed25519",false,["sign","verify"]);
    await result(db.transaction("keys","readwrite").objectStore("keys").add(keys,"device"));
  }
  pub = encode(await crypto.subtle.exportKey("raw",keys.publicKey));
  $("key").textContent = pub;
  $("copy").onclick = () => navigator.clipboard.writeText(pub).then(() => $("copy").textContent="Copied").catch(report);
}
async function request(path, options={}) {
  const headers = {...options.headers};
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(path,{...options,headers,cache:"no-store"});
  if (!response.ok) {
    if (response.status === 403) token = null;
    throw new Error("Request rejected. Check approval, attachment size and regional storage.");
  }
  return response;
}
async function login() {
  const auth = async body => (await request("auth",{method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify({key:pub,...body})})).json();
  const {challenge} = await auth({});
  token = (await auth({challenge,signature:await sign(challenge)})).token;
}
function action(parent, label, run) {
  const btn = document.createElement("button");
  btn.textContent = label;
  btn.onclick = () => run().catch(report);
  parent.append(btn);
}
function display(messages) {
  const list = $("messages");
  const bottom = list.scrollHeight-list.clientHeight-list.scrollTop < 50;
  const fragment = document.createDocumentFragment();
  for (const m of messages) {
    const row = document.createElement("article");
    const author = document.createElement("b");
    author.textContent = m.name;
    const meta = document.createElement("small");
    meta.textContent = " · " + new Date(m.at*1000).toLocaleString() + " · " +
      (m.status ? m.kind + " / " + m.status : "Delivered");
    if (m.status && m.status !== "queued") meta.className = "failed";
    const text = document.createElement("p");
    text.dir = "auto";
    text.textContent = m.text;
    row.append(author,meta,text);
    if (m.file && m.status) action(row,"Download · " + m.file, async () => {
      const file = await (await request("files/"+encodeURIComponent(m.id))).blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file);
      a.download = m.file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href),30000);
    });
    if (m.file && !m.status) row.append(document.createTextNode(m.file+" · Available on primary"));
    if (!m.status && m.user===state.grant.user && state.status.mode==="isolated") {
      action(row,"Edit",async () => {
        const value = prompt("Edit this message",m.text);
        if (value?.trim()) await enqueue("edit",value,m);
      });
      action(row,"Delete",async () => {
        if (confirm("Queue deletion of this message?")) await enqueue("delete","",m);
      });
    }
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  if (bottom) list.scrollTop=list.scrollHeight;
}
async function enqueue(kind, content, original, file) {
  const bytes = file && await file.arrayBuffer();
  const attachment = file && {name:file.name,size:file.size,hash:encode(await crypto.subtle.digest("SHA-256",bytes))};
  const item = {kind,content,target:original?.id,base:original?.base,file:attachment,
    stream:state.stream,device:state.grant.device};
  const body = JSON.stringify(item);
  if (pending?.body !== body) pending = {body,id:crypto.randomUUID()};
  const payload = encode(encoder.encode(JSON.stringify({...item,id:pending.id})));
  const signature = await sign("tiscord-hybrid-op-v1\n" + payload);
  await request("messages",{method:"POST",body:bytes,headers:{"X-Payload":payload,"X-Signature":signature}});
  pending = null;
  version = undefined;
  $("error").textContent = "";
}
document.querySelector("form").onsubmit = async ev => {
  ev.preventDefault();
  const form = ev.currentTarget;
  const [text,upload,button] = form.elements;
  button.disabled = true;
  try {
    const file = upload.files[0];
    if (file && file.size>8388608) throw new Error("Attachments must be 8 MiB or smaller.");
    await enqueue("create",text.value,undefined,file);
    form.reset();
  } catch(e) { report(e); } finally { button.disabled=false; }
};
function leave() {
  const active = room;
  room = null;
  active?.disconnect();
  document.querySelectorAll("audio").forEach(a=>a.remove());
  $("call").textContent = "Join local audio";
}
$("call").onclick = async () => {
  if (room) return leave();
  try {
    const result = await (await request("voice",{method:"POST"})).json();
    const rtc = window.LivekitClient;
    room = new rtc.Room();
    room.on(rtc.RoomEvent.TrackSubscribed,t=>document.body.append(t.attach()));
    room.on(rtc.RoomEvent.TrackUnsubscribed,t=>t.detach().forEach(a=>a.remove()));
    room.on(rtc.RoomEvent.Disconnected,()=>{ if (room?.state==="disconnected") leave(); });
    await room.connect(result.url,result.token);
    await room.localParticipant.setMicrophoneEnabled(true);
    $("call").textContent = "Leave audio";
  } catch(e) { leave(); report(e); }
};
async function poll() {
  try {
    const status = await (await request("status")).json();
    document.body.className=status.mode;
    $("banner").textContent=alerts[status.mode];
    $("primary").href=status.primary;
    $("info").textContent=status.last ? "Last sync · "+new Date(status.last*1000).toLocaleString() : "";
    if (status.mode!=="isolated") leave();
    if (!token) {
      try { await login(); } catch { $("access").hidden=false; }
    }
    $("access").hidden=!!token;
    if (token && ["isolated","recovering"].includes(status.mode)) {
      if (state?.status.mode !== status.mode) version=undefined;
      state=await (await request("messages?version="+version)).json();
      $("access").hidden=true;
      $("room").hidden=false;
      $("title").textContent="# "+state.title;
      $("call").hidden=!state.grant.voice || status.mode!=="isolated";
      document.querySelector("form").hidden=status.mode!=="isolated";
      document.querySelector("input").disabled=!state.grant.files;
      if (state.messages) display(state.messages);
      version=state.version;
      $("info").textContent+=" · "+state.status.queued+" queued · "+state.status.failed+" need review";
    } else {
      $("room").hidden=true;
      $("messages").replaceChildren();
      version=undefined;
    }
  } catch(e) {
    leave();
    $("room").hidden=true;
    version=undefined;
    report(e);
  } finally { setTimeout(poll,document.hidden ? 10000 : 3000); }
}
identity().then(poll).catch(report);

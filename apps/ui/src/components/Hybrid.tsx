import { useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import { CloudOff, Paperclip, Phone, PhoneOff, Send } from "lucide-react";
import { cached, discover, identity, Regional, saveRoute, scope,
  type HybridMessage, type Timeline, validRoute } from "../lib/hybrid";
import { nodeManager, type NodeState } from "../lib/nodes";
import { callEngine, useCall } from "../lib/call";
import { voice, useVoice } from "../lib/voice";
import { Button } from "./ui";

export function HybridSetup({ node }: { node: NodeState }) {
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");
  const [region, setRegion] = useState("");
  useEffect(() => {
    let closed = false;
    const update = () => {
      void identity(node).then(({publicKey}) => {
        if (closed) return;
        setKey(publicKey);
        setRegion(cached(node, publicKey)?.region || "");
      }).catch(() => setMessage("This client needs Ed25519 and local device storage."));
    };
    update();
    window.addEventListener("tiscord-route", update);
    return () => { closed = true; window.removeEventListener("tiscord-route", update); };
  }, [node.id, node.user?.id, node.url, node.serverNodeId]);
  return <div className="hy-setup">
    <strong>Automatic regional access</strong>
    <p>{region ? "Ready · " + region : "Share this public device key with your server operator to enable automatic switching during outages."}</p>
    {key && <><code>{key}</code>
      <div className="node-card-actions">
        <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(key)
          .then(() => setMessage("Public key copied."), () => setMessage("Select the key above to copy it."))}>Copy device key</Button>
        <Button size="sm" variant="secondary" onClick={() => {
          window.dispatchEvent(new Event("tiscord-check-region"));
          setMessage("Checking this device. Ready will appear here once the server confirms access.");
        }}>Check approval</Button>
      </div></>}
    {!region && message && <p role="status">{message}</p>}
  </div>;
}

type Active = { client: Regional; page: Timeline; messages: HybridMessage[]; stale?: boolean };

// Never change NodeManager's API URL or hand a primary session to a media peer.
export function HybridSwitch({node, onReturn}: {node: NodeState; onReturn: () => void}) {
  const [active, setActive] = useState<Active | null>(null);
  const returned = useRef(onReturn);
  returned.current = onReturn;
  const refresh = useRef(() => {});
  useEffect(() => {
    setActive(null);
    const controller = new AbortController();
    const {signal} = controller;
    let timer: number | undefined;
    let client: Regional | null = null;
    let version: number | undefined;
    let shown = false;
    let running = false;
    let again = false;
    let primaryAt = 0;
    let failures = 0;
    let lastVerified = 0;
    let lastPage = 0;
    let healthy = false;
    let prepared = false;
    const current = () => {
      const n = nodeManager.getActiveNode();
      return !signal.aborted && n?.id === node.id && n.token === node.token && scope(n) === scope(node);
    };
    function close() {
      if (!current()) return;
      setActive(null);
      version = undefined;
      shown = false;
      client = null;
    }
    function resume() {
      close();
      nodeManager.connectSocket(node.id);
      returned.current();
    }
    async function tick() {
      if (!current()) return;
      if (running) { again = true; return; }
      running = true;
      window.clearTimeout(timer);
      let delay = 10000;
      try {
        const device = await identity(node);
        let route = cached(node, device.publicKey);
        if (!current()) return;
        const t = Date.now();
        if (t >= primaryAt) {
          primaryAt = t + (route ? 10000 : 60000);
          try {
            const found = await discover(node, device.publicKey, signal);
            if (!current()) return;
            // A cold start can recover before the gateway ever enters isolation.
            const recovered = failures > 0;
            healthy = true;
            failures = 0;
            saveRoute(node, device.publicKey, found);
            if (recovered && !shown && found) returned.current();
            if (!found) {
              if (shown) resume();
              else close();
              return;
            }
            route = found;
            if (!prepared && location.origin === node.url && "serviceWorker" in navigator) {
              prepared = true;
              void navigator.serviceWorker.ready.then(r => r.active?.postMessage({type:"prepare-regional-shell"})).catch(() => {});
            }
            if (client && (client.route.peerKey !== found.peerKey || client.route.device !== found.device ||
                client.route.stream !== found.stream || client.route.endpoint !== found.endpoint)) close();
            if (client) client.route.expires = found.expires;
          } catch {
            if (!current()) return;
            healthy = false;
            failures++;
          }
        }
        if (!validRoute(route, node)) { close(); return; }
        // The gateway independently requires 5 failed peer probes. Never switch on a client-only outage.
        if (!shown && (healthy || failures < 2)) return;
        client ??= new Regional(route, device, signal);
        const mode = await client.status();
        if (!current()) return;
        lastVerified = Date.now();
        if (mode === "connected" && healthy && shown) { resume(); return; }
        if (mode !== "isolated" && !(shown && mode === "recovering")) { close(); return; }
        const session = client;
        const page = await session.read(version);
        if (!current()) return;
        if (!shown && page.status.mode !== "isolated") return;
        version = page.version;
        lastPage = Date.now();
        shown = true;
        setActive(old => ({client:session, page, messages:page.messages ?? old?.messages ?? []}));
        delay = 3000;
      } catch {
        if (!current()) return;
        if (shown && Date.now() - lastVerified < 15000 && Date.now() - lastPage < 15000) {
          setActive(old => old && {...old, stale:true});
          delay = 2000;
        } else close();
      } finally {
        running = false;
        if (current()) timer = window.setTimeout(tick, again ? 0 : delay);
        again = false;
      }
    }
    const check = () => { primaryAt = 0; void tick(); };
    const wake = () => {
      // WebKit can suspend timers while the desktop window is in the tray.
      if (!document.hidden && Date.now() >= primaryAt) void tick();
    };
    refresh.current = () => { version = undefined; void tick(); };
    window.addEventListener("tiscord-check-region", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", wake);
    void tick();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("tiscord-check-region", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [node.id, node.token, node.url, node.serverNodeId, node.user?.id]);
  return active && <RegionalRoom {...active} refresh={() => refresh.current()} />;
}

function AudioControl({ calling, join }: { calling: boolean; join: () => Promise<void> }) {
  const { active } = useCall();
  const { status } = useVoice();
  // The modal covers the main call controls. Leave explicitly before enabling a new mic.
  if (!calling && (active || status !== "idle")) {
    return <Button variant="secondary" icon={<PhoneOff size={16}/>}
      onClick={() => void (active ? callEngine.end() : voice.leave())}>Leave current call</Button>;
  }
  return <Button variant="secondary" onClick={() => void join()}
    icon={calling ? <PhoneOff size={16}/> : <Phone size={16}/>}>{calling ? "Leave audio" : "Join local audio"}</Button>;
}

function RegionalRoom({client, page, messages, stale, refresh}: Active & {refresh: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const audio = useRef<Room | null>(null);
  const [calling,setCalling] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [file,setFile] = useState<File>();
  const [limit,setLimit] = useState(100);
  const draftKey = "tiscord.regional.draft." + client.route.device;
  const [draft,setDraft] = useState(() => sessionStorage.getItem(draftKey) || "");
  const pending = useRef<{key:string; id:string; file?:File} | null>(null);
  const writable = !stale && page.status.mode === "isolated";
  const leave = () => {
    const session = audio.current;
    audio.current = null;
    setCalling(false);
    setBlocked(false);
    void session?.disconnect();
    dialog.current?.querySelectorAll("audio").forEach(a => a.remove());
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { el.close(); leave(); };
  }, []);
  useEffect(() => { if (!writable || !page.grant.voice) leave(); }, [writable, page.grant.voice]);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.at(-1)?.id]);
  async function join() {
    if (audio.current) return leave();
    if (voice.getSnapshot().status !== "idle" || callEngine.getSnapshot().active) {
      setError("Leave the current call before joining local audio.");
      return;
    }
    const room = new Room();
    audio.current = room;
    setError("");
    setCalling(true);
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (room === audio.current) setBlocked(!room.canPlaybackAudio);
    });
    room.on(RoomEvent.TrackSubscribed, track => {
      if (track.kind === Track.Kind.Audio && room === audio.current) dialog.current?.append(track.attach());
    });
    room.on(RoomEvent.TrackUnsubscribed, track => track.detach().forEach(el => el.remove()));
    room.on(RoomEvent.Disconnected, () => { if (room === audio.current) leave(); });
    try {
      const {url,token} = await client.audio();
      if (room !== audio.current) return;
      await room.connect(url,token);
      if (room !== audio.current) { void room.disconnect(); return; }
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch { if (room === audio.current) { leave(); setError("Couldn't join local audio."); } }
  }
  async function send(kind: string, text: string, target?: HybridMessage) {
    if (!writable || busy) return;
    const attachment = target ? undefined : file;
    const key = JSON.stringify([kind,text,target?.id,target?.base]);
    if (pending.current?.key !== key || pending.current.file !== attachment)
      pending.current = {key,id:crypto.randomUUID(),file:attachment};
    setBusy(true);
    setError("");
    try {
      await client.send(pending.current.id,kind,text,target,attachment);
      pending.current = null;
      if (!target) {
        setDraft("");
        sessionStorage.removeItem(draftKey);
        setFile(undefined);
        if (upload.current) upload.current.value = "";
      }
      refresh();
    } catch { setError("Delivery unconfirmed. Check access, message size and storage before retrying."); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="hy-room" aria-label="Regional chat" onCancel={e => e.preventDefault()}>
    <header><CloudOff size={20}/><strong>#{page.title}</strong><span>{client.route.region}</span>
      {page.grant.voice && writable && <AudioControl calling={calling} join={join}/>}
      {blocked && calling && <Button variant="secondary" onClick={() =>
        void audio.current?.startAudio().catch(() => setError("Audio playback is blocked."))}>Enable sound</Button>}
    </header>
    <p role="status">{stale ? "Rechecking regional access…" : writable
      ? "Regional mode · Changes stay here until the primary verifies them."
      : "Reconnecting · Delivering changes and waiting for a stable connection."}</p>
    <div className="hy-feed" ref={list} role="log">
      {messages.length > limit && <button onClick={() => setLimit(limit+100)}>Show earlier messages</button>}
      {messages.slice(-limit).map(m => <article key={m.id}>
        <strong>{m.name}</strong> <small>{new Date(m.at*1000).toLocaleTimeString()} · {m.status ? m.kind + " / " + m.status : "Delivered"}</small>
        <div dir="auto">{m.text}</div>
        {m.file && (m.status ? <button onClick={() => void client.download(m).catch(() => setError("File unavailable."))}>{m.file}</button>
          : <small>{m.file} · Available on primary</small>)}
        {writable && !m.status && m.user === page.grant.user && <>
          <button disabled={busy} onClick={() => {const value=prompt("Edit regional message",m.text); if(value?.trim()) void send("edit",value,m);}}>Edit</button>
          <button disabled={busy} onClick={() => {if(confirm("Queue deletion of this message?")) void send("delete","",m);}}>Delete</button>
        </>}
      </article>)}
    </div>
    {error && <div role="alert">{error}</div>}
    <footer>{page.status.queued} queued · {page.status.failed} need review · Access until {new Date(page.status.until*1000).toLocaleString()}</footer>
    {file && <button onClick={() => {setFile(undefined); if(upload.current) upload.current.value="";}}>{file.name} ×</button>}
    {writable && <form onSubmit={e=>{ e.preventDefault(); void send("create",draft); }}>
      {page.grant.files && <><input type="file" hidden ref={upload} onChange={e=>setFile(e.target.files?.[0])}/>
        <button type="button" aria-label="Attach file" disabled={busy} onClick={()=>upload.current?.click()}><Paperclip size={18}/></button></>}
      <textarea aria-label="Regional message" placeholder="Message locally…" rows={2} dir="auto" disabled={busy}
        value={draft} onChange={e=>{setDraft(e.target.value);sessionStorage.setItem(draftKey,e.target.value);}}
        onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/>
      <Button type="submit" disabled={busy || (!draft.trim() && !file)} icon={<Send size={16}/>}>Queue</Button>
    </form>}
  </dialog>;
}

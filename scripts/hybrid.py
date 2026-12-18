"""One delegated outage room. Only the sync loop contacts the primary."""
import argparse
import asyncio
import collections
import fcntl
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import time
import uuid

from aiohttp import web
import peer

LIMIT = 2 * 1024**3
MAX_FILE = 8 * 1024**2
CHUNK = 131072
ROOT = Path("/var/lib/tiscord/hybrid")
IDENTITY = Path("/etc/tiscord/peer/identity.json")
FAILURES = 5
STABLE = 120
SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox(
 seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, device TEXT NOT NULL, stream TEXT NOT NULL,
 payload TEXT NOT NULL, signature TEXT NOT NULL, bytes BLOB NOT NULL,
 cost INTEGER NOT NULL, offset INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'queued',
 created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pending ON outbox(status,seq);
"""


def now():
    return int(time.time())


def require(valid, reason):
    if not valid:
        raise ValueError(reason)


def unpack(payload):
    item = json.loads(peer.decode(payload))
    require(isinstance(item, dict), "Invalid object")
    return item


def verify(key, signature, message):
    peer.Ed25519PublicKey.from_public_bytes(peer.decode(key)).verify(peer.decode(signature), message.encode())


def signed_token(claims):
    header = peer.encode(b'{"alg":"HS256","typ":"JWT"}')
    claims.update(iss=os.environ["LIVEKIT_API_KEY"], nbf=now()-2)
    raw = header + "." + peer.encode(json.dumps(claims).encode())
    return raw + "." + peer.encode(hmac.digest(os.environ["LIVEKIT_API_SECRET"].encode(), raw.encode(), "sha256"))


def close_room(name):
    token = signed_token(dict(exp=now()+30, video=dict(room=name, roomCreate=True, roomAdmin=True)))
    conn = http.client.HTTPConnection("127.0.0.1", int(os.getenv("HYBRID_RTC_PORT", "7880")), timeout=4)
    try:
        conn.request("POST", "/twirp/livekit.RoomService/DeleteRoom", json.dumps(dict(room=name)),
                     {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        return conn.getresponse().status in (200, 404)
    finally:
        conn.close()


class Store:
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        self.failures = 0
        self.since = None
        self.last = self.get("last", 0)
        self.page = self.get("page", {})
        self.mode = "checking"
        self.last_seen = now()
        self.version = 0
        self.deadline = time.monotonic() + max(0, min(86400, self.page.get("until", 0)-now()))
        self.sessions = {}
        self.challenges = {}
        self._rejected = 0

    def get(self, k, default=None):
        row = self.db.execute("SELECT value FROM meta WHERE k=?", (k,)).fetchone()
        return json.loads(row[0]) if row else default

    def put(self, k, value):
        self.db.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (k, json.dumps(value)))

    def count(self, k, n=1):
        self.put(k, self.get(k, 0) + n)

    def usage(self):
        return self.db.execute("SELECT coalesce(sum(cost),0) FROM outbox WHERE status!='delivered'").fetchone()[0]

    def status(self):
        return dict(mode=self.mode, last=self.last, failures=self.failures, until=self.page.get("until", 0),
                    queued=self.db.execute("SELECT count(*) FROM outbox WHERE status='queued'").fetchone()[0],
                    failed=self.db.execute("SELECT count(*) FROM outbox WHERE status IN ('conflict','denied')").fetchone()[0],
                    bytes=self.usage(), quota=LIMIT, rejected=self.get("rejected", 0) + self._rejected,
                    sent=self.get("sent", 0), received=self.get("received", 0),
                    drain_seconds=self.get("drain_seconds"), control=self.get("control", "auto"))

    def valid(self):
        t = now()
        if t < max(self.last, self.last_seen) - 60:
            self.block()
        self.last_seen = max(t, self.last_seen)
        return time.monotonic() < self.deadline and t < self.page.get("until", 0) and self.get("control") != "pause"

    def block(self):
        self.mode = "locked"
        self.page = {}
        self.sessions.clear()
        self.since = None
        self.failures = 0
        with self.db:
            self.put("page", {})
            self.put("history", [])
        self.version += 1

    def offline(self):
        self.failures += 1
        self.since = None
        if not self.valid() or not self.page.get("grants"):
            self.mode = "locked"
        elif self.failures >= FAILURES or self.get("control") == "isolate":
            self.mode = "isolated"
        else:
            self.mode = "suspected"

    def refresh(self, page, issued):
        require(abs(now()-issued) <= 60 and issued >= self.last-60, "Clock mismatch")
        if page.get("disabled"):
            self.block()
            return
        require(issued < page["until"] <= issued+86500, "Invalid lease")
        changed = "messages" in page
        if not changed:
            require(self.page.get("cursor") and self.page["cursor"] == page["cursor"], "Cursor mismatch")
        history = page.pop("messages", [])
        require(len(history) <= 1000 and len(page["grants"]) <= 32, "Oversized cache")
        grants = {d["device"] for d in page["grants"]}
        with self.db:
            if changed:
                self.put("history", history)
            self.put("last", issued)
            self.put("page", page)
            self.db.execute("""UPDATE outbox SET status='denied' WHERE status='queued'
                AND (stream<>? OR device NOT IN (SELECT value FROM json_each(?)))""",
                (page["stream"], json.dumps(list(grants))))
            self.db.execute("DELETE FROM outbox WHERE status='delivered' AND created<?", (now()-86400,))
        self.last = issued
        self.last_seen = now()
        self.failures = 0
        self.page = page
        self.deadline = time.monotonic() + min(86400, page["until"]-now())
        if changed:
            self.version += 1
        if not grants:
            self.mode = "locked"
            self.sessions.clear()
            self.since = None
        elif self.mode == "checking" and not self.next() and self.get("mode") in (None, "connected"):
            self.mode = "connected"
        elif self.mode != "connected" or self.next():
            self.mode = "recovering"
            if self.since is None:
                self.since = time.monotonic()

    def settle(self):
        if self.mode == "recovering" and not self.next() and time.monotonic()-self.since >= STABLE:
            self.mode = "connected"
            with self.db:
                self.put("drain_seconds", round(time.monotonic()-self.since, 2))

    def grant(self, key):
        require(self.valid(), "No active lease")
        grant = next((g for g in self.page["grants"] if g["key"] == key), None)
        require(grant, "Device not approved")
        return grant

    def queue(self, key, payload, signature, data):
        grant = self.grant(key)
        require(self.mode == "isolated" and self.get("control") != "pause", "Local writes are closed")
        require(len(payload) <= 7800, "Message too long")
        verify(key, signature, "tiscord-hybrid-op-v1\n" + payload)
        e = unpack(payload)
        require(e["device"] == grant["device"] and e["stream"] == self.page["stream"], "Wrong grant")
        require(str(uuid.UUID(e["id"])) == e["id"], "Invalid ID")
        prior = self.db.execute("SELECT payload,status FROM outbox WHERE id=?", (e["id"],)).fetchone()
        if prior:
            require(prior["payload"] == payload, "ID reused")
            return prior["status"]
        require(not any(m.get("id") == e["id"] for m in self.get("history", [])), "ID reused")
        text = e["content"]
        require(isinstance(text, str) and len(text.encode()) <= 4000, "Maximum 4000 bytes")
        require(grant["everyone"] or not any(m in text.lower() for m in ("@everyone", "@here")), "Mention denied")
        kind = e["kind"]
        require(kind in ("create", "edit", "delete"), "Invalid operation")
        if kind != "create":
            original = next((m for m in self.get("history") if m["id"] == e["target"]), None)
            require(original and original["user"] == grant["user"] and original["base"] == e["base"],
                    "Message changed or unavailable")
        else:
            require(not e.get("target"), "Invalid target")
        require(kind == "delete" or text.strip() or data, "Empty message")
        f = e.get("file")
        if data or f:
            require(kind == "create" and grant["files"] and isinstance(f, dict) and
                    0 < len(data) == f["size"] <= MAX_FILE and f["hash"] == peer.encode(hashlib.sha256(data).digest()),
                    "Attachment denied or corrupted")
            require(isinstance(f["name"], str) and 0 < len(f["name"].encode()) <= 128 and
                    not any(ord(c)<32 or c in '/\\"' for c in f["name"]), "Invalid filename")
        cost = len(payload) + len(data) + 512
        require(self.db.execute("SELECT count(*) FROM outbox WHERE status!='delivered'").fetchone()[0] < 50000,
                "Too many pending messages")
        require(self.usage()+cost <= LIMIT and shutil.disk_usage(ROOT if ROOT.exists() else ".").free > 64*1024**2 + 3*cost, "Queue full")
        with self.db:
            self.db.execute("""INSERT INTO outbox(id,device,stream,payload,signature,bytes,cost,created)
                VALUES(?,?,?,?,?,?,?,?)""", (e["id"], e["device"], e["stream"], payload, signature, data, cost, now()))
        self.version += 1
        return "queued"

    def next(self):
        return self.db.execute("""SELECT id,payload,signature,offset,substr(bytes,offset+1,?) AS chunk
            FROM outbox WHERE status='queued' ORDER BY seq LIMIT 1""", (CHUNK,)).fetchone()

    def acknowledge(self, row, reply):
        status = reply["status"]
        if status == "retry":
            return False
        with self.db:
            if status == "partial":
                require(0 <= reply["offset"] <= MAX_FILE, "Invalid offset")
                self.db.execute("UPDATE outbox SET offset=? WHERE id=?", (reply["offset"], row["id"]))
                return True
            require(status in ("delivered", "denied", "conflict"), "Unexpected receipt")
            if status == "delivered":
                require(reply["id"] == row["id"] and
                        reply["digest"] == peer.encode(hashlib.sha256(peer.decode(row["payload"])).digest()),
                        "Wrong receipt")
                self.db.execute("UPDATE outbox SET bytes=x'' WHERE id=?", (row["id"],))
            self.db.execute("UPDATE outbox SET status=? WHERE id=?", (status, row["id"]))
        self.version += 1
        return True

    def timeline(self, grant):
        history = self.get("history", [])
        known = {m["id"] for m in history}
        replaced = set()
        messages = collections.deque(maxlen=1000)
        for row in self.db.execute("SELECT id,device,payload,status,created FROM outbox WHERE stream=? AND status!='delivered' ORDER BY seq",
                                   (self.page["stream"],)):
            if row["status"] == "delivered" or (row["status"] != "queued" and row["device"] != grant["device"]):
                continue
            author = next((g for g in self.page["grants"] if g["device"] == row["device"]), None)
            if not author or row["id"] in known:
                continue
            e = unpack(row["payload"])
            if e["kind"] != "create" and row["status"] == "queued":
                replaced.add(e["target"])
            messages.append(dict(id=e["id"], name=author["name"], user=author["user"],
                                 text=e["content"], status=row["status"], kind=e["kind"],
                                 at=row["created"], file=(e.get("file") or {}).get("name")))
        return ([m for m in history if m["id"] not in replaced] + list(messages))[-1000:]


def exchange(request):
    identity = json.loads(IDENTITY.read_text())
    binding = identity["binding"]
    require(binding["endpoint"] == os.environ["LIVEKIT_URL"], "Media endpoint changed")
    return peer.exchange(os.environ["TISCORD_PRIMARY_URL"], binding, identity["seed"], "hybrid", hybrid=request)


async def sync(store):
    async def call(body):
        reply = await asyncio.to_thread(exchange, body)
        with store.db:
            store.count("sent", len(json.dumps(body)))
            store.count("received", len(json.dumps(reply)))
        return reply

    async def refresh():
        reply = await call(dict(known=store.page.get("cursor")))
        if reply["hybrid"].get("need_index"):
            cached = {m["hash"]: m for m in store.get("history", []) if "hash" in m}
            reply = await call(dict(have=list(cached)))
            page = reply["hybrid"]
            if "messages" in page:
                page["messages"] = [cached[m] if isinstance(m, str) else m for m in page["messages"]]
        store.refresh(reply["hybrid"], reply["issued"])

    await refresh()
    transferred = False
    for _ in range(32):
        row = store.next()
        if not row or store.mode != "recovering" or not store.valid() or store.get("control", "auto") != "auto":
            break
        event = dict(payload=row["payload"], signature=row["signature"],
                     data=peer.encode(row["chunk"] or b""), offset=row["offset"])
        reply = (await call(dict(event=event)))["hybrid"]
        if reply.get("disabled"):
            store.block()
            return
        transferred = True
        if not store.acknowledge(row, reply):
            return
    if store.mode == "recovering" and not store.next():
        if transferred:
            await refresh()
        store.settle()


async def worker(store):
    while True:
        try:
            control = store.get("control", "auto")
            if not IDENTITY.is_file():
                store.block()
            elif control == "pause":
                store.mode = "locked"
            elif control == "isolate":
                store.offline()
            else:
                await sync(store)
        except (PermissionError, peer.InvalidSignature, peer.Rejected, ValueError, KeyError, TypeError):
            store.block()
        except (OSError, http.client.HTTPException):
            store.offline()
        except sqlite3.Error:
            store.mode = "locked"
        try:
            with store.db:
                store.put("mode", store.mode)
                store.put("failures", store.failures)
                if store._rejected:
                    store.count("rejected", store._rejected)
                    store._rejected = 0
        except sqlite3.Error:
            store.mode = "locked"
        await asyncio.sleep(min(60, 10 * 2**min(3, max(0, store.failures-FAILURES))))


async def drain(store):
    while True:
        room = store.get("room")
        if room and (not store.valid() or store.mode != "isolated"):
            try:
                if await asyncio.to_thread(close_room, room) and now() >= store.get("token_until", 0):
                    with store.db:
                        store.put("room", None)
            except (OSError, http.client.HTTPException):
                pass
        await asyncio.sleep(5)


def application(store):
    livekit_url = os.environ["LIVEKIT_URL"].rstrip("/")
    origin = livekit_url.replace("wss://", "https://", 1)
    primary = os.environ["TISCORD_PRIMARY_URL"].rstrip("/")
    require(origin.startswith("https://") and primary.startswith("https://"), "HTTPS required")

    clients = {primary, "tauri://localhost", "https://tauri.localhost", "http://tauri.localhost"}

    @web.middleware
    async def guard(request, handler):
        try:
            require(request.host.lower() == origin[8:].lower(), "Wrong host")
            caller = request.headers.get("Origin")
            if request.method in ("POST", "OPTIONS") or caller:
                require(caller == origin or caller in clients, "Wrong origin")
            if request.method == "OPTIONS":
                response = web.Response(status=204, headers={
                    "Access-Control-Allow-Methods": "GET, POST",
                    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Payload, X-Signature",
                    "Access-Control-Max-Age": "600",
                })
            else:
                response = await handler(request)
        except (ValueError, KeyError, TypeError, peer.InvalidSignature, AttributeError):
            store._rejected += 1
            response = web.json_response({"error": "Access denied or invalid request"}, status=403)
        except (sqlite3.Error, OSError):
            response = web.json_response({"error": "Storage unavailable"}, status=503)
        if request.headers.get("Origin") in clients:
            response.headers["Access-Control-Allow-Origin"] = request.headers["Origin"]
            response.headers["Vary"] = "Origin"
        response.headers.update({"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'self'; connect-src 'self' " + livekit_url +
            "; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; media-src 'self' blob:"})
        return response

    app = web.Application(middlewares=[guard], client_max_size=MAX_FILE+1)

    async def asset(request):
        return web.FileResponse(Path("web") / (request.match_info.get("file") or "index.html"))

    async def status(request):
        nonce = request.query.get("nonce")
        if nonce is not None:
            require(len(nonce) == 32 and nonce.isascii() and nonce.isalnum(), "Bad nonce")
            identity = json.loads(IDENTITY.read_text())
            binding = identity["binding"]
            require(binding["endpoint"].rstrip("/") == livekit_url, "Media endpoint changed")
            proof = dict(nonce=nonce, primary=binding["primary"], community=binding["community"],
                         peer=binding["node"], endpoint=binding["endpoint"], issued=now(),
                         stream=store.page.get("stream"), channel=store.page.get("channel"),
                         mode=store.mode if store.valid() else "locked", until=store.page.get("until", 0))
            payload = peer.encode(json.dumps(proof, separators=(",", ":")).encode())
            return web.json_response(dict(payload=payload, signature=peer.sign(
                identity["seed"], "tiscord-hybrid-status-v1\n" + payload)))
        return web.json_response(dict(mode=store.mode, last=store.last, primary=primary, failures=store.failures))

    async def auth(request):
        require(0 < (request.content_length or 0) <= 1024, "Size")
        body = await request.json()
        key = body["key"]
        require(isinstance(key, str) and len(key) == 43, "Key")
        store.grant(key)
        t = now()
        for cache in [store.sessions, store.challenges]:
            for token, (_, until) in list(cache.items()):
                if until <= t:
                    del cache[token]
        if "signature" not in body:
            # Cap per-device challenges so one approved key cannot exhaust the global pool.
            per_key = [tok for tok, (k, _) in store.challenges.items() if k == key]
            for stale in per_key[:-7]:
                store.challenges.pop(stale, None)
            require(len(store.challenges) < 1024, "Too many challenges")
            challenge = "tiscord-hybrid-login-v1\n" + origin + "\n" + secrets.token_hex(32)
            store.challenges[challenge] = (key, t+60)
            return web.json_response(dict(challenge=challenge))
        challenge = body["challenge"]
        expected, expiry = store.challenges.pop(challenge)
        require(key == expected and expiry > t, "Expired")
        verify(key, body["signature"], challenge)
        require(len(store.sessions)<1024, "Too many sessions")
        token = secrets.token_urlsafe(32)
        store.sessions[token] = (key, t+900)
        return web.json_response(dict(token=token))

    def session(request):
        header = request.headers["Authorization"]
        require(header.startswith("Bearer "), "Missing bearer token")
        key, expires = store.sessions[header[7:]]
        require(now()<expires, "Session expired")
        return key, store.grant(key)

    async def timeline(request):
        _, grant = session(request)
        require(store.mode in ("isolated", "recovering"), "Use primary")
        return web.json_response(dict(grant=grant, stream=store.page["stream"], title=store.page["name"],
            status=store.status(), version=store.version,
            messages=None if request.query.get("version")==str(store.version) else store.timeline(grant)))

    reads = asyncio.Semaphore(4)

    async def queue(request):
        key, _ = session(request)
        async with reads:
            data = await asyncio.wait_for(request.read(), 60)
        result = store.queue(key, request.headers["X-Payload"], request.headers["X-Signature"], data)
        return web.json_response(dict(status=result))

    async def download(request):
        _, grant = session(request)
        require(store.mode in ("isolated", "recovering"), "Use primary")
        row = store.db.execute("SELECT device,status,bytes FROM outbox WHERE stream=? AND id=?",
                               (store.page["stream"], request.match_info["id"])).fetchone()
        require(row and row["bytes"] and (row["status"]=="queued" or row["device"]==grant["device"]), "File")
        return web.Response(body=row["bytes"], content_type="application/octet-stream",
                            headers={"Content-Disposition":"attachment"})

    async def voice(request):
        _, grant = session(request)
        require(store.mode=="isolated" and grant["voice"], "Audio denied")
        room = "hybrid-" + store.page["stream"]
        until = min(now()+60, store.page["until"])
        token = signed_token(dict(sub=grant["user"], name=grant["name"], exp=until,
            video=dict(roomJoin=True, room=room, canSubscribe=True, canPublish=True,
                       canPublishData=False, canPublishSources=["microphone"])))
        with store.db:
            store.put("room", room)
            store.put("token_until", until)
        return web.json_response(dict(token=token, url=livekit_url))

    app.router.add_route("OPTIONS", "/hybrid/{path:.*}", status)
    app.router.add_get("/hybrid/", asset)
    app.router.add_get(r"/hybrid/{file:app\.js|style\.css|livekit\.js}", asset)
    app.router.add_get("/hybrid/status", status)
    app.router.add_post("/hybrid/auth", auth)
    app.router.add_get("/hybrid/messages", timeline)
    app.router.add_post("/hybrid/messages", queue)
    app.router.add_get("/hybrid/files/{id}", download)
    app.router.add_post("/hybrid/voice", voice)
    return app


async def background(app):
    tasks = [asyncio.create_task(fn(app["store"])) for fn in (worker, drain)]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["serve", "status", "auto", "isolate", "pause", "review"])
    args = parser.parse_args()
    os.umask(0o077)
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    store = Store(ROOT / "regional.db")
    if args.command == "serve":
        with (ROOT / "lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            app = application(store)
            app["store"] = store
            app.cleanup_ctx.append(background)
            web.run_app(app, host="127.0.0.1", port=int(os.getenv("HYBRID_PORT", "8791")), access_log=None)
    elif args.command == "review":
        for row in store.db.execute("SELECT id,device,status,created,cost FROM outbox WHERE status IN ('denied','conflict')"):
            print(json.dumps(dict(row)))
    else:
        if args.command != "status":
            with store.db:
                store.put("control", args.command)
        print(json.dumps(dict(store.status(), mode=store.get("mode", "checking"), failures=store.get("failures", 0))))


if __name__ == "__main__":
    main()

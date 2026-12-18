#!/usr/bin/env python3
"""Operator-mediated two-host replication. Each agent runs as root over pinned SSH."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
import urllib.request

DB = "tiscord.db"
STATE = ".replica.json"
BLOCK = 1024 * 1024


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def flush(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(root, **state):
    tmp = root / ".replica.tmp"
    tmp.write_text(json.dumps(state))
    flush(tmp)
    tmp.replace(root / STATE)
    flush(root)
    return state


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while data := f.read(BLOCK):
            h.update(data)
    return [path.stat().st_size, h.hexdigest()]


def inspect_db(path, files):
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?immutable=1", uri=True)) as db:
        check(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Database corruption")
        check(not db.execute("PRAGMA foreign_key_check").fetchone(), "Broken references")
        identity = db.execute("SELECT community_id,node_id FROM app_settings WHERE id=1").fetchone()
        check(identity and all(identity), "Missing identity")
        for sha, name, size, preview in db.execute("SELECT sha256,disk_path,size,preview_path FROM file_hashes"):
            check(files.get("uploads/" + name) == [size, sha], "Missing or corrupt CAS file")
            check(not preview or "uploads/" + preview in files, "Missing preview")
        for name, size in db.execute("SELECT id,size FROM attachments WHERE sha256 IS NULL"):
            check(files.get("uploads/" + name, [None])[0] == size, "Missing legacy attachment")
        return list(identity)


def inventory(root):
    uploads = root / "uploads"
    check(not uploads.is_symlink(), "Unsupported uploads symlink")
    result = {}
    for path in sorted(uploads.rglob("*")):
        check(not path.is_symlink(), "Symlinks are unsupported")
        if path.is_file():
            stat = path.stat()
            result[str(path.relative_to(root))] = (stat.st_ino, stat.st_size, stat.st_ctime_ns)
    return result


def snapshot(root, db_file):
    before = inventory(root)
    with contextlib.closing(sqlite3.connect((root / DB).as_uri() + "?mode=ro", uri=True)) as db:
        with contextlib.closing(sqlite3.connect(db_file)) as copy:
            db.backup(copy, pages=512)
            copy.execute("PRAGMA journal_mode=DELETE")
    files = {DB: digest(db_file)}
    for name in before:
        files[name] = digest(root / name)
    check(before == inventory(root), "Uploads changed during snapshot, retry")
    return dict(identity=inspect_db(db_file, files), files=files)


def validate(source, target, promote):
    check(source["mode"] == "active" or (
        promote and source["mode"] == "fenced" and source["successor"] == target["host"]
    ), "Source cannot issue this transfer")
    check(target["mode"] in ("standby", "fenced"), "Destination is a writer")
    check(source["host"] != target["host"], "Duplicate host")
    check(target.get("partner", source["host"]) == source["host"], "Unexpected source")
    check(source.get("partner", target["host"]) == target["host"], "Unexpected destination")
    check(source["epoch"] >= target["epoch"] + int(target["mode"] == "fenced"), "Stale epoch")
    if "identity" in target:
        check(target["identity"] == source.get("identity"), "Server identity changed")
    check(source["image"] == target["image"], "Use identical server images")
    check(source["authority"] == target["authority"], "Provision matching peer authority separately")


def receive(root, state, source, manifest, reader, request, promote):
    files = manifest["files"]
    identity = manifest["identity"]
    check(identity == state.get("identity", identity), "Server identity changed")
    check(identity == source["identity"], "Unexpected source identity")
    old = root / state["snapshot"] if "snapshot" in state else root
    with tempfile.TemporaryDirectory(dir=root, prefix=".incoming-") as work:
        stage = Path(work)
        (stage / "uploads").mkdir()
        needed = []
        for name, entry in files.items():
            path = Path(name)
            check(name == DB or (path.parts[:1] == ("uploads",) and ".." not in path.parts
                  and str(path) == name and len(path.parts) > 1), "Invalid path")
            out = stage / path
            out.parent.mkdir(parents=True, exist_ok=True)
            prior = old / path
            if name != DB and prior.is_file() and not prior.is_symlink() and digest(prior) == entry:
                os.link(prior, out)
            else:
                needed.append(name)
        request(needed)
        total = 0
        for name in needed:
            size, sha = files[name]
            h = hashlib.sha256()
            with (stage / name).open("xb") as f:
                while size:
                    chunk = reader.read(min(size, BLOCK))
                    check(chunk, "Transfer interrupted")
                    f.write(chunk)
                    h.update(chunk)
                    total += len(chunk)
                    size -= len(chunk)
                f.flush()
                os.fsync(f.fileno())
            check(h.hexdigest() == sha, "Digest mismatch")
        check(not reader.read(1), "Trailing data")
        check(inspect_db(stage / DB, files) == identity, "Identity mismatch")
        for directory, _, _ in os.walk(stage, topdown=False):
            flush(directory)
        # Keep the last complete generation until the new pointer is durable.
        name = ".snapshot-" + str(uuid.uuid4())
        stage.rename(root / name)
        flush(root)
        state = save(root, mode="standby", host=state["host"], partner=source["host"],
                     epoch=source["epoch"], identity=identity, snapshot=name,
                     watermark=source["watermark"], database_at=manifest["database_at"],
                     media_at=int(time.time()), database_bytes=files[DB][0],
                     media_bytes=sum(e[0] for e in files.values()) - files[DB][0])
        if old != root and old.exists():
            shutil.rmtree(old)
    if promote:
        activate(root, state)
    return total


def activate(root, state):
    # All operations before the final atomic state change leave startup fenced.
    stage = root / state["snapshot"]
    for suffix in ("-wal", "-shm", "-journal"):
        (root / (DB + suffix)).unlink(missing_ok=True)
    (stage / DB).replace(root / DB)
    uploads = root / "uploads"
    old_uploads = None
    if uploads.exists():
        old_uploads = root / f".uploads-old-{uuid.uuid4()}"
        uploads.rename(old_uploads)
    (stage / "uploads").rename(uploads)
    flush(root)
    save(root, mode="active", epoch=state["epoch"] + 1, identity=state["identity"],
         partner=state["partner"], host=state["host"], watermark=state["watermark"])
    if old_uploads and old_uploads.exists():
        shutil.rmtree(old_uploads)
    if stage.exists():
        shutil.rmtree(stage)


def docker(*args):
    return subprocess.check_output(["docker", *args], timeout=60, text=True).strip()


def container_info(container):
    info, = json.loads(docker("inspect", container))
    mount, = [m for m in info["Mounts"] if m["Destination"] == "/data"]
    env = dict(item.split("=", 1) for item in info["Config"]["Env"])
    check(env.get("DATABASE_URL") == "sqlite:///data/tiscord.db?mode=rwc"
          and env.get("TISCORD_UPLOAD_DIR") == "/data/uploads", "Nonstandard storage")
    check(env.get("TISCORD_PEER_KEY_FILE") in (None, "/data/peer-authority.key"), "Unknown authority path")
    root = Path(mount["Source"])
    authority = digest(root / "peer-authority.key") if env.get("TISCORD_PEER_KEY_FILE") else None
    return root, info["Image"], authority, info["State"]["Running"]


def send(data, stream=None):
    stream = stream or sys.stdout.buffer
    stream.write(json.dumps(data).encode() + b"\n")
    stream.flush()


def read(stream=None):
    data = (stream or sys.stdin.buffer).readline()
    check(data, "Remote agent disconnected")
    return json.loads(data)


def exclusive(lock):
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)


def wait_ready(container, expected):
    bind = docker("inspect", "-f", "{{json .Config.Env}}", container)
    env = dict(item.split("=", 1) for item in json.loads(bind))
    port = int(env.get("TISCORD_BIND", "0.0.0.0:8080").rsplit(":", 1)[1])
    local = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(60):
        try:
            with local.open(f"http://127.0.0.1:{port}/api/node/info", timeout=2) as response:
                info = json.load(response)
            check([info["community_id"], info["node_id"]] == expected, "Unexpected API identity")
            check(container_info(container)[3], "Container exited")
            return
        except OSError:
            time.sleep(0.5)
    raise ValueError("Epoch granted but API unavailable. Repair this writer before reversing.")


def agent(container, action, promote):
    check(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", container), "Invalid container")
    root, image, authority, running = container_info(container)
    with (root / ".operation.lock").open("a") as op, (root / ".writer.lock").open("a") as lease:
        exclusive(op)
        marker = root / STATE
        if action == "init":
            exclusive(lease)
            check(not running and not (root / DB).exists() and not marker.exists()
                  and not (root / "uploads").exists(), "Expected an unused replica volume")
            save(root, mode="standby", epoch=0, host=str(uuid.uuid4()))
            return
        if action == "status":
            state = json.loads(marker.read_text()) if marker.exists() else {"mode": "unmanaged"}
            if "snapshot" in state:
                now = int(time.time())
                state["database_age_seconds"] = now - state["database_at"]
                state["media_age_seconds"] = now - state["media_at"]
            send(dict(state, running=running))
            return
        check(docker("run", "--rm", "--network", "none", "--entrypoint", "tiscord-server",
                     image, "replica-version") == "tiscord-replica-v1", "Missing writer guard")
        if action == "send" and not marker.exists():
            check(running and (root / DB).is_file(), "Source not initialized")
            save(root, mode="active", host=str(uuid.uuid4()), epoch=1, watermark=0)
        state = json.loads(marker.read_text())
        if action == "receive":
            exclusive(lease)
            check(not running, "Stop destination first")
            send(dict(state, image=image, authority=authority))
            source = read()
            validate(source, dict(state, image=image, authority=authority), promote)
            if promote:
                check(source["mode"] == "fenced", "No handoff")
            total = receive(root, state, source, read(), sys.stdin.buffer, send, promote)
            if promote:
                lease.close()
                docker("start", container)
                wait_ready(container, source["identity"])
            send(dict(json.loads(marker.read_text()), transferred=total))
            return
        target = read()
        validate(dict(state, image=image, authority=authority), target, promote)
        check(running or state["mode"] == "fenced", "Source stopped outside handoff")
        if promote:
            state = save(root, **dict(state, mode="fenced", successor=target["host"]))
            if running:
                docker("stop", "-t", "20", container)
            exclusive(lease)
            check(not container_info(container)[3], "Source still running")
        with tempfile.TemporaryDirectory(dir=root) as work:
            db_file = Path(work) / DB
            stamp = int(time.time())
            manifest = snapshot(root, db_file)
            check(manifest["identity"] == state.get("identity", manifest["identity"]), "Source identity changed")
            state = save(root, **dict(state, identity=manifest["identity"], partner=target["host"],
                                      watermark=state["watermark"] + 1))
            send(dict(state, image=image, authority=authority))
            send(dict(manifest, database_at=stamp))
            for name in read():
                size, _ = manifest["files"][name]
                with (db_file if name == DB else root / name).open("rb") as f:
                    while size:
                        data = f.read(min(BLOCK, size))
                        check(data, "Source file changed")
                        sys.stdout.buffer.write(data)
                        size -= len(data)


def transfer(args):
    start = time.monotonic()
    with contextlib.ExitStack() as stack:
        def remote(host, container, action):
            check(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", host)
                  and re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", container), "Invalid endpoint")
            cmd = ["ssh", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oServerAliveInterval=15",
                   host, "sudo", "-n", "python3", args.script, "agent", container, action]
            if args.command == "handoff":
                cmd.append("--promote")
            return stack.enter_context(subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE))

        dst = remote(args.target, args.target_container, "receive")
        ticket = read(dst.stdout)
        check("snapshot" in ticket or args.command != "handoff", "Run sync before handoff")
        src = remote(args.source, args.source_container, "send")
        send(ticket, src.stdin)
        send(read(src.stdout), dst.stdin)
        send(read(src.stdout), dst.stdin)
        send(read(dst.stdout), src.stdin)
        shutil.copyfileobj(src.stdout, dst.stdin, BLOCK)
        check(src.wait() == 0, "Snapshot failed")
        dst.stdin.close()
        result = read(dst.stdout)
        check(dst.wait() == 0, "Restore failed")
        send(dict(result, seconds=round(time.monotonic() - start, 2)))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    local = sub.add_parser("agent")
    local.add_argument("container")
    local.add_argument("action", choices=["init", "status", "send", "receive"])
    local.add_argument("--promote", action="store_true")
    for command in ["sync", "handoff"]:
        p = sub.add_parser(command)
        p.add_argument("source")
        p.add_argument("target")
        p.add_argument("--source-container", default="deploy-tiscord-1")
        p.add_argument("--target-container", default="deploy-tiscord-1")
        p.add_argument("--script", default="/opt/tiscord/scripts/replica.py")
        if command == "sync":
            p.add_argument("--watch", type=int, default=0, metavar="SECONDS")
    args = parser.parse_args()
    if args.command == "agent":
        return agent(args.container, args.action, args.promote)
    check(re.fullmatch(r"/[a-zA-Z0-9_./-]+", args.script), "Invalid agent path")
    interval = getattr(args, "watch", 0)
    check(interval == 0 or interval >= 10, "Minimum interval is 10 seconds")
    while True:
        try:
            transfer(args)
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            if not interval:
                raise
            print(f"Sync failed: {error}", file=sys.stderr)
        if not interval:
            return
        time.sleep(interval)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as exc:
        sys.exit(f"Replica operation failed: {exc}")

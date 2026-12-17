#!/usr/bin/env python3
"""Run outside Docker. Only a locally staged Git revision can be selected by the panel."""
import fcntl
import getpass
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
from urllib.parse import urlsplit
from uuid import UUID

STATE = Path("/var/lib/tiscord-agent")
ROOT = Path("/opt/tiscord")
DEPLOY = ROOT / "deploy"
GUARD = Path("/etc/tiscord/maintenance-check")
HEX = re.compile("[a-f0-9]{40}")


def store(path, data):
    tmp = path.with_suffix(".tmp")
    with tmp.open("w") as out:
        json.dump(data, out)
        out.flush()
        os.fsync(out.fileno())
    tmp.replace(path)


def run(*args, **kw):
    return subprocess.run(args, cwd=DEPLOY, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          check=True, **kw).stdout.decode().strip()


def git(*args):
    return run("git", "-C", ROOT, *args, timeout=60)


def settings():
    return dict(line.split("=", 1) for line in (DEPLOY / ".env").read_text().splitlines()
                if "=" in line and not line.startswith("#"))


def role():
    return settings().get("TISCORD_ROLE", "standalone")


def approved():
    file = STATE / "release"
    value = file.read_text().strip() if file.exists() else ""
    if not HEX.fullmatch(value):
        return ""
    return value if git("rev-parse", value + "^{commit}") == value else ""


def allowed(source, target, part):
    if source != target:
        return (source, target, part) == ("standalone", "primary", "all")
    return part in {"standalone": ("web", "server", "both", "all"), "primary": ("web",),
                    "edge": ("all",), "hybrid": ("all",)}.get(source, ())


def check(phase, job):
    # A site-specific check must verify room occupancy, compatibility, writer
    # fencing, hybrid queues, and after the install, identity and media health.
    run(GUARD, phase, job["source_role"], job["target_role"], job["component"],
        job["target_rev"], timeout=600)


def backup(folder, source, component):
    shutil.copytree(DEPLOY, folder / "deploy", symlinks=True)
    if component == "web" or source == "edge":
        return
    service, path = ("regional", "/var/lib/tiscord/hybrid") if source == "hybrid" else ("tiscord", "/data")
    compose = ("docker", "compose")
    try:
        run(*compose, "stop", service, timeout=120)
        run(*compose, "cp", service + ":" + path + "/.", folder / "data", timeout=1800)
        if service == "tiscord":
            import sqlite3
            db = sqlite3.connect((folder / "data/tiscord.db").as_uri() + "?mode=ro", uri=True)
            try:
                if db.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                    raise ValueError("invalid backup")
            finally:
                db.close()
    except Exception:
        run(*compose, "start", service, timeout=120)
        raise


def execute(job):
    stage = "preflight"
    try:
        source, target, part = job["source_role"], job["target_role"], job["component"]
        commit = approved()
        if (not allowed(source, target, part) or not commit or commit != job["target_rev"]
                or source != role() or git("rev-parse", "HEAD") != job["source_rev"]
                or git("status", "--porcelain", "--untracked-files=no")):
            return stage
        git("merge-base", "--is-ancestor", "HEAD", commit)
        branch = git("symbolic-ref", "--short", "HEAD")
        script = git("show", commit + ":install.sh")
        if "TISCORD_APPROVED_COMMIT" not in script or not settings().get("LIVEKIT_API_KEY"):
            return stage
        folder = STATE / str(UUID(job["id"]))
        folder.mkdir(mode=0o700)  # Persistent replay guard.
        if min(shutil.disk_usage(d).free for d in (STATE, ROOT)) < 4 * 1024**3:
            return "disk"
        check("before", job)
        installer = folder / "install.sh"
        installer.write_text(script + "\n")
        stage = "backup"
        backup(folder, source, part)
        stage = "install"
        env = dict(PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOME="/root",
                   TISCORD_APPROVED_COMMIT=commit, TISCORD_BRANCH=branch, TISCORD_BUILD_LOCAL="1",
                   TISCORD_ROLE=target, TISCORD_UPDATE=part, TISCORD_DIR=str(ROOT), TISCORD_YES="1")
        # No shell interpolation, API connection or dependency on the web process.
        # Keep installer output private; it may contain deployment credentials.
        with (folder / "install.log").open("wb") as out:
            subprocess.run(["/bin/bash", installer], cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                           stdout=out, stderr=out, check=True)
        stage = "health"
        if role() != target or git("rev-parse", "HEAD") != commit:
            return stage
        check("after", job)
        return "verified"
    except Exception:
        return stage


def poll(cfg, body, secret):
    origin = urlsplit(cfg["origin"])
    if origin.scheme != "https" or origin.username or origin.path not in ("", "/") or origin.query or origin.fragment:
        raise ValueError("expected HTTPS origin")
    conn = http.client.HTTPSConnection(origin.hostname, origin.port or 443, timeout=20)
    try:
        conn.request("POST", "/api/agent/" + str(UUID(cfg["id"])), json.dumps(body),
                     {"Content-Type": "application/json", "Authorization": "Bearer " + secret})
        response = conn.getresponse()
        if response.status != 200:
            raise ConnectionError(response.status)
        return json.loads(response.read(16384))["job"]
    finally:
        conn.close()


def collect_telemetry(current_role):
    """Best-effort sanitized host telemetry; never returns secrets or raw logs."""
    info = {}
    try:
        usage = shutil.disk_usage(ROOT)
        info["disk_free_bytes"] = int(usage.free)
        info["disk_total_bytes"] = int(usage.total)
    except Exception:
        pass
    try:
        info["load_1m"] = round(float(os.getloadavg()[0]), 2)
    except Exception:
        pass
    try:
        mem = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith(("MemTotal:", "MemAvailable:")):
                k, v = line.split(":", 1)
                mem[k] = int(v.strip().split()[0]) * 1024
        if "MemTotal" in mem:
            info["mem_total_bytes"] = mem["MemTotal"]
            info["mem_avail_bytes"] = mem.get("MemAvailable", 0)
    except Exception:
        pass
    try:
        total = 0
        for line in Path("/proc/net/dev").read_text().splitlines()[2:]:
            if ":" not in line:
                continue
            iface, stats = line.split(":", 1)
            if iface.strip() == "lo":
                continue
            cols = stats.split()
            if len(cols) >= 10:
                total += int(cols[0]) + int(cols[8])
        if total > 0:
            info["traffic_bytes"] = total
    except Exception:
        pass
    try:
        raw = run("docker", "compose", "ps", "--format", "json", timeout=10)
        services = []
        for line in raw.splitlines():
            line = line.strip()
            if not line:
                continue
            parsed = json.loads(line)
            items = parsed if isinstance(parsed, list) else [parsed]
            for item in items:
                name = str(item.get("Service") or item.get("Name") or "")[:32]
                state = str(item.get("State") or item.get("Status") or "")[:32]
                if name:
                    services.append({"name": name, "state": state})
        if services:
            info["services"] = services[:16]
    except Exception:
        pass
    if current_role == "hybrid":
        try:
            st = json.loads(run("docker", "compose", "exec", "-T", "regional",
                                "python3", "-B", "hybrid.py", "status", timeout=10))
            info["hybrid"] = {
                "mode": str(st.get("mode", ""))[:32],
                "control": str(st.get("control", ""))[:32],
                "queued": int(st.get("queued", 0)),
                "failed": int(st.get("failed", 0)),
                "bytes": int(st.get("bytes", 0)),
                "failures": int(st.get("failures", 0)),
            }
        except Exception:
            pass
    elif current_role == "replica":
        try:
            for candidate in (Path("/var/lib/tiscord/replica-status.json"), STATE / "replica.json"):
                if candidate.exists():
                    st = json.loads(candidate.read_text())
                    info["replica"] = {
                        "mode": str(st.get("mode", "standby"))[:32],
                        "epoch": int(st.get("epoch", 0)),
                        "db_age_secs": int(st["db_age_secs"]) if st.get("db_age_secs") is not None else None,
                        "files_checked_at": int(st["files_checked_at"]) if st.get("files_checked_at") is not None else None,
                    }
                    break
        except Exception:
            pass
    return info


def tick():
    path = STATE / "agent.json"
    cfg = json.loads(path.read_text())
    current_role = role()
    body = dict(role=current_role, revision=git("rev-parse", "HEAD"), approved=approved(),
                report=cfg.get("report"), telemetry=collect_telemetry(current_role))
    if "code" in cfg:
        body["key"] = cfg["key"]
        try:
            job = poll(cfg, body, cfg["code"])
        except ConnectionError as exc:
            if exc.args != (401,):
                raise
            # Enrollment may have committed just before losing its response.
            job = poll(cfg, body, cfg["key"])
        del cfg["code"]
    else:
        job = poll(cfg, body, cfg["key"])
    cfg.pop("report", None)
    if job:
        cfg["report"] = {"id": job["id"], "status": "interrupted"}
        store(path, cfg)
        cfg["report"]["status"] = execute(job)
    store(path, cfg)
    return bool(job)


def main():
    os.umask(0o077)
    STATE.mkdir(mode=0o700, exist_ok=True)
    with (STATE / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if len(sys.argv) == 4 and sys.argv[1] == "enroll":
            path = STATE / "agent.json"
            if path.exists():
                raise SystemExit("Agent already configured")
            store(path, dict(origin=sys.argv[2], id=str(UUID(sys.argv[3])),
                             code=getpass.getpass("Enrollment code: ").strip(), key=secrets.token_hex(32)))
            tick()
            return
        if len(sys.argv) != 1:
            raise SystemExit("Usage: node_agent.py [enroll HTTPS_ORIGIN HOST_UUID]")
        while True:
            try:
                if tick():
                    continue
            except Exception as exc:
                print("Agent retry:", type(exc).__name__, flush=True)
            time.sleep(15)


if __name__ == "__main__":
    main()

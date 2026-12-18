#!/usr/bin/python3 -I
"""Local checks for installer-managed hosts. No configuration is sourced as shell code."""
import json
from pathlib import Path
import runpy
import subprocess
import sys
import time
from urllib.parse import urlsplit


def require(condition):
    if not condition:
        raise RuntimeError("maintenance check failed")


def main(phase, source, target, component, revision):
    helpers = runpy.run_path("/usr/local/lib/tiscord/check_edge.py")
    request, token = helpers["request"], helpers["token"]
    values = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines()
                  if "=" in line and not line.startswith("#"))
    role = values.get("TISCORD_ROLE", "standalone")
    require(role == (source if phase == "before" else target))
    local = role in ("standalone", "primary")
    api = urlsplit(values["TISCORD_PUBLIC_URL" if local else "TISCORD_PRIMARY_URL"])
    require(api.scheme == "https" and api.hostname and not api.username)
    info = request(api.netloc, "/api/node/info")
    identity = [info["community_id"], info["node_id"]]
    require(all(identity))
    path = Path("/var/lib/tiscord-agent/identity.json")
    if phase == "before":
        path.write_text(json.dumps(identity))
    else:
        require(json.loads(path.read_text()) == identity)
    if local:
        # Confirm the target API itself, even behind a reverse proxy.
        port = int(values.get("TISCORD_PORT", "8080"))
        import http.client
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            conn.request("GET", "/api/node/info")
            resp = conn.getresponse()
            require(resp.status == 200)
            meta = json.loads(resp.read(65536))
            require(identity == [meta["community_id"], meta["node_id"]])
        finally:
            conn.close()
    if component == "web":
        request(api.netloc, "/")
        return
    if role == "hybrid":
        for _ in range(12):
            output = subprocess.check_output(["docker", "compose", "exec", "-T", "regional",
                                              "python3", "-B", "hybrid.py", "status"], timeout=15)
            status = json.loads(output)
            require(status["control"] == "auto" and not any(status[k] for k in ("queued", "failed", "bytes")))
            if status["mode"] == "connected" and not status["failures"]:
                break
            time.sleep(5)
        else:
            raise RuntimeError("hybrid disconnected")
    access = token(values["LIVEKIT_API_KEY"], values["LIVEKIT_API_SECRET"], video={"roomList": True})
    for host in (None, values["LIVEKIT_DOMAIN"]):
        result = request(host, "/twirp/livekit.RoomService/ListRooms", b"{}", "Bearer " + access)
        require(result.get("rooms") == [])


if __name__ == "__main__":
    main(*sys.argv[1:])

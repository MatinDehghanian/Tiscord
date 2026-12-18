#!/usr/bin/env python3
"""Check an installer-managed test pair from either host, without editing it."""
import argparse
import base64
import hashlib
import hmac
import http.client
import json
from pathlib import Path
import re
import socket
import subprocess
import sys
import time
import uuid


class CheckFailed(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise CheckFailed(reason)


def settings(directory, primary, media, phase):
    for endpoint in (primary, media):
        host, sep, port = endpoint.partition(":")
        require(not sep or (port.isdigit() and 0 < int(port) <= 65535), "invalid HTTPS port")
        require(len(host) <= 253 and re.fullmatch(
            r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host
        ), "use lowercase DNS names with optional TLS port")
    require(primary.split(":")[0] != media.split(":")[0], "expected two distinct DNS names")
    # Read only literal installer fields. Never source the deployment environment.
    path = directory / ".env"
    require(path.stat().st_mode & 0o077 == 0, "protect deploy/.env with mode 600")
    env = {}
    for line in path.read_text().splitlines():
        key, sep, value = line.partition("=")
        if sep and key.startswith(("LIVEKIT_", "TISCORD_", "COMPOSE_")):
            require(key not in env, "duplicate deployment setting")
            env[key] = value
    role = env.get("TISCORD_ROLE")
    require(role in ("edge", "hybrid", "primary", "standalone"), "unknown deployment role")
    edge = role in ("edge", "hybrid")
    require(not edge or phase == "paired", "baseline and rollback apply to the API host only")
    origin = env.get("TISCORD_PRIMARY_URL" if edge else "TISCORD_PUBLIC_URL")
    require(origin == "https://" + primary, "primary origin mismatch")
    require(env.get("LIVEKIT_URL") == "wss://" + media, "public media endpoint mismatch")
    control = "https://" + media if phase == "paired" else "http://127.0.0.1:7880"
    require(env.get("LIVEKIT_HTTP_URL") == control, "RoomService endpoint mismatch")
    key, secret = env.get("LIVEKIT_API_KEY"), env.get("LIVEKIT_API_SECRET")
    require(key and secret and len(secret) >= 32, "missing or short LiveKit credentials")
    if edge:
        require(env.get("LIVEKIT_DOMAIN") == media and
                env.get("COMPOSE_FILE") == f"docker-compose.{role}.yml", "edge configuration mismatch")
        lines = (directory / "livekit.generated.yaml").read_text().splitlines()
        require(f"    - {origin}/api/livekit/webhook" in lines and
                f"  api_key: {key}" in lines and f"  {key}: {secret}" in lines,
                "generated webhook configuration does not match deploy/.env")
    elif phase != "paired":
        require(env.get("LIVEKIT_DOMAIN") == media, "expected original local media domain")
    return role, key, secret


def images(directory, role):
    def docker(*args):
        return subprocess.run(["docker", *args], cwd=directory, text=True, capture_output=True,
                              check=True, timeout=20).stdout.strip()

    services = set(docker("compose", "ps", "--status", "running", "--services").splitlines())
    required = {"livekit"} if role == "edge" else ({"livekit", "regional"} if role == "hybrid" else {"livekit", "tiscord"})
    require(required <= services <= required | {"caddy"}, "unexpected running Compose services")
    for service in sorted(services):
        container = docker("compose", "ps", "-q", service)
        image = docker("inspect", "--format", "{{.Image}}", container)
        require(re.fullmatch(r"sha256:[a-f0-9]{64}", image), "missing running image ID")
        print(service, image)


def token(key, secret, **claims):
    def encode(data):
        return base64.urlsafe_b64encode(data).rstrip(b"=")
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {"iss": key, "sub": "", "nbf": now - 5, "exp": now + 60, "video": {}, **claims}
    body = b".".join(encode(json.dumps(part).encode()) for part in (header, payload))
    return (body + b"." + encode(hmac.digest(secret.encode(), body, "sha256"))).decode()


def request(host, path, body=None, auth=None, expected=200):
    # Direct connections only. Never forward a signed request through redirects.
    conn = (http.client.HTTPConnection("127.0.0.1", 7880, timeout=10) if host is None
            else http.client.HTTPSConnection(host, timeout=10))
    headers = {}
    if auth:
        headers["Authorization"] = auth
        headers["Content-Type"] = "application/webhook+json" if path.endswith("/webhook") else "application/json"
    try:
        conn.request("GET" if body is None else "POST", path, body, headers)
        response = conn.getresponse()
        require(response.status == expected, f"{path} returned {response.status}, expected {expected}")
        if expected == 200 and path != "/":
            data = json.loads(response.read(1024 * 1024))
            require(isinstance(data, dict), f"{path} returned unexpected JSON")
            return data
    finally:
        conn.close()


def probe(primary, media, phase, key, secret, registry_edge=False):
    for host in (primary, media):
        socket.getaddrinfo(host.split(":")[0], 443, type=socket.SOCK_STREAM)
    info = request(primary, "/api/node/info")
    require("voice-ingress-v1" in info.get("capabilities", []), "primary lacks voice ingress")
    request(media, "/")
    print("PASS DNS and HTTPS on both origins")
    # Ask for one unique nonexistent room. Never enumerate or modify real rooms.
    name = "tiscord-probe-" + uuid.uuid4().hex
    auth = token(key, secret, video={"roomList": True})
    result = request(media if phase == "paired" else None, "/twirp/livekit.RoomService/ListRooms",
                     json.dumps({"names": [name]}).encode(), "Bearer " + auth)
    require(result.get("rooms") == [], "unexpected ListRooms result")
    print("PASS authenticated RoomService ListRooms")
    body = json.dumps({"event": "room_started", "id": name, "room": {"name": name}}).encode()
    digest = base64.b64encode(hashlib.sha256(body).digest()).decode()
    jwt = token(key, secret, sha256=digest)
    path = "/api/livekit/webhook"
    request(primary, path, body + b" ", jwt, expected=401)
    if registry_edge:
        require("media-registry-v1" in info.get("capabilities", []), "primary lacks registry")
        request(primary, path, body, jwt, expected=403)
        print("PASS unassigned Edge event and body-integrity rejection")
        return
    result = request(primary, path, body, jwt)
    require(result.get("ok") is True and result.get("event") == "room_started", "unexpected webhook result")
    print("PASS synthetic signed webhook and body-integrity rejection")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deploy", type=Path, default=Path("/opt/tiscord/deploy"))
    parser.add_argument("--primary", required=True, help="test API hostname")
    parser.add_argument("--media", required=True, help="expected active media hostname")
    parser.add_argument("--phase", choices=["baseline", "paired", "rollback"], required=True)
    parser.add_argument("--registry-edge", action="store_true", help="expect rejection of unassigned Edge events")
    args = parser.parse_args()
    try:
        role, key, secret = settings(args.deploy, args.primary, args.media, args.phase)
        print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), role, args.phase)
        images(args.deploy, role)
        probe(args.primary, args.media, args.phase, key, secret, args.registry_edge)
        print("Pending manual checks: actual SFU events, selected ICE transport and two-way audio.")
    except CheckFailed as exc:
        sys.exit(f"FAIL {exc}")
    except (OSError, ValueError, TypeError, subprocess.SubprocessError, http.client.HTTPException) as exc:
        # Never echo an HTTP body, Docker output, credential or configuration line.
        sys.exit(f"FAIL {type(exc).__name__} during validation")


if __name__ == "__main__":
    main()

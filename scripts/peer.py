#!/usr/bin/env python3
"""Edge enrollment. Run via tiscord peer from the deployment directory."""
import argparse
import base64
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time
from urllib.parse import urlsplit
import uuid

try:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
except ImportError:
    sys.exit("Install Python 3 and python3-cryptography to manage Edge credentials.")


class Rejected(Exception):
    pass


class Missing(Rejected):
    pass


def require(ok, message):
    if not ok:
        raise Rejected(message)


def encode(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def decode(text):
    return base64.b64decode(text + "=" * (-len(text) % 4), altchars=b"-_", validate=True)


def public(seed):
    key = Ed25519PrivateKey.from_private_bytes(decode(seed)).public_key()
    return encode(key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))


def sign(seed, message):
    return encode(Ed25519PrivateKey.from_private_bytes(decode(seed)).sign(message.encode()))


def save(path, state):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as file:
        json.dump(state, file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(file.name, path)
    directory = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def envelope(binding, seed, op, token=None, candidate=None, sync=None, hybrid=None):
    fields = {k: binding[k] for k in ("primary", "community", "node", "backend", "endpoint")}
    fields.update(op=op, key=public(seed), nonce=secrets.token_hex(16),
                  issued=int(time.time()), versions=[1], capabilities=["guild_voice"])
    if sync is not None:
        fields.update(capabilities=["channel_sync_v1"], stream=sync[0], pull=sync[1])
    if hybrid is not None:
        fields.update(capabilities=["hybrid_v1"], hybrid=hybrid)
    if token:
        fields["token"] = token
    if candidate:
        fields["next"] = public(candidate)
    payload = encode(json.dumps(fields, separators=(",", ":")).encode())
    body = {"payload": payload, "signature": sign(seed, "tiscord-peer-request-v1\n" + payload)}
    if candidate:
        body["proof"] = sign(candidate, "tiscord-peer-rotation-v1\n" + payload)
    return body


def post(origin, body, *, limit=8 * 1024 * 1024):
    target = urlsplit(origin)
    require(target.scheme == "https" and target.hostname and not target.username and not target.password
            and target.path in ("", "/") and not target.query and not target.fragment, "Invalid Primary origin")
    conn = http.client.HTTPSConnection(target.hostname, target.port or 443, timeout=12)
    try:
        conn.request("POST", "/api/peers/exchange", json.dumps(body), {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status == 429 or 500 <= response.status <= 599:
            raise ConnectionError(f"Temporary peer failure (HTTP {response.status})")
        if response.status == 404:
            raise Missing("Peer resource unavailable (HTTP 404)")
        if response.status == 401:
            raise PermissionError("Unrecognized credential")
        require(response.status == 200, f"Peer request rejected (HTTP {response.status})")
        data = response.read(limit + 1)
        require(len(data) <= limit, "Oversized peer response")
        try:
            return json.loads(data)
        except json.JSONDecodeError as exc:
            raise ConnectionError("Malformed peer response") from exc
    finally:
        conn.close()


def exchange(origin, binding, seed, op, token=None, candidate=None, sync=None, hybrid=None):
    request = envelope(binding, seed, op, token, candidate, sync, hybrid)
    reply = post(origin, request, limit=40 * 1024 * 1024) if hybrid is not None else post(origin, request)
    signed = ("tiscord-peer-response-v1\n" + reply["payload"]).encode()
    Ed25519PublicKey.from_public_bytes(decode(binding["authority"])).verify(decode(reply["signature"]), signed)
    receipt = json.loads(decode(reply["payload"]))
    expected = {k: binding[k] for k in ("community", "primary", "node", "backend", "endpoint")}
    expected.update(request=encode(hashlib.sha256(request["payload"].encode()).digest()),
                    key=public(candidate or seed), protocol=1, capabilities=["guild_voice"])
    if sync is not None:
        expected.update(capabilities=["channel_sync_v1"], stream=sync[0])
    if hybrid is not None:
        expected.update(capabilities=["hybrid_v1"])
    require(all(receipt[k] == v for k, v in expected.items()), "Mismatched signed receipt")
    now = int(time.time())
    require(abs(now - receipt["issued"]) <= 60 and now <= receipt["expires"] == receipt["issued"] + 60,
            "Receipt expired. Check clock synchronization.")
    return receipt


def run(op, path, origin, endpoint):
    state = json.loads(path.read_text()) if path.exists() else {}
    if op == "init":
        if not state:
            state = {"node": str(uuid.uuid4()), "seed": encode(secrets.token_bytes(32))}
            save(path, state)
        print(state["node"], public(state["seed"]))
        return
    require(state, "Run tiscord peer init first.")
    if op == "prepare":
        # Generate a replacement for a revoked enrollment without losing the previous key.
        state.setdefault("candidate", encode(secrets.token_bytes(32)))
        save(path, state)
        print(state["node"], public(state["candidate"]))
        return

    candidate = state.get("candidate")
    if op == "enroll":
        require(not sys.stdin.isatty(), "Supply the invitation on stdin through a protected pipe.")
        invite = json.loads(sys.stdin.buffer.readline(8192))
        seed = candidate or state["seed"]
        require(invite["key"] == public(seed) and invite["node"] == state["node"]
                and invite["endpoint"] == endpoint and invite["expires"] > time.time(),
                "Expired invitation or wrong Edge identity")
        binding = {k: invite[k] for k in ("community", "primary", "authority", "backend", "endpoint", "node")}
        if "binding" in state:
            require(binding == state["binding"], "Pinned identity changed. Verify the Primary out of band.")
        receipt = exchange(origin, binding, seed, op, token=invite["token"])
        state["binding"] = binding
    else:
        require("binding" in state, "Enroll this Edge first.")
        binding = state["binding"]
        require(binding["endpoint"] == endpoint, "Edge origin changed")
        seed = state["seed"]
        if op == "rotate":
            require(not candidate, "Run check first to reconcile the pending key.")
            candidate = encode(secrets.token_bytes(32))
            state["candidate"] = candidate
            save(path, state)
            receipt = exchange(origin, binding, seed, op, candidate=candidate)
            seed = candidate
        else:
            # Recover when a response was lost after Primary committed the new key.
            try:
                receipt = exchange(origin, binding, candidate or seed, op)
                seed = candidate or seed
            except PermissionError:
                if not candidate:
                    raise
                receipt = exchange(origin, binding, seed, op)
    state["seed"] = seed
    state.pop("candidate", None)
    save(path, state)
    print(json.dumps({k: receipt[k] for k in ("community", "node", "backend", "protocol", "capabilities", "key")}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("op", choices=("init", "enroll", "rotate", "check", "prepare"))
    args = parser.parse_args()
    os.umask(0o077)
    env = config()
    directory = Path("/etc/tiscord/peer")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(directory.stat().st_mode & 0o077 == 0, "Protect the peer directory with mode 0700")
    with (directory / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run(args.op, directory / "identity.json", env["TISCORD_PRIMARY_URL"], env["LIVEKIT_URL"])


def config():
    env = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines()
               if line.startswith(("TISCORD_PRIMARY_URL=", "LIVEKIT_URL=", "TISCORD_ROLE=")))
    require(env["TISCORD_ROLE"] in ("edge", "hybrid"), "Edge deployment required")
    return env


if __name__ == "__main__":
    try:
        main()
    except PermissionError:
        sys.exit("Credential rejected or file permission denied. Check enrollment, revocation and clock sync.")
    except Rejected as error:
        sys.exit(str(error))
    except (OSError, ValueError, TypeError, KeyError, InvalidSignature, http.client.HTTPException) as error:
        sys.exit(f"Peer verification failed ({type(error).__name__}). Run check before retrying rotation.")

"""Offline Edge protocol checks. Run with python3 -B scripts/test_peer.py."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import peer


class EdgeTest(unittest.TestCase):
    def setUp(self):
        self.seed = peer.encode(bytes(range(32)))
        self.authority = peer.encode(bytes(reversed(range(32))))
        self.binding = dict(community="community", primary="primary", node="edge",
                            endpoint="wss://edge.example.org", backend="edge1",
                            authority=peer.public(self.authority))
        self.origin = "https://primary.example.org"

    def response(self, envelope, **changes):
        now = int(time.time())
        fields = dict(self.binding, key=peer.public(self.seed), issued=now, expires=now + 60,
                      protocol=1, capabilities=["guild_voice"],
                      request=peer.encode(hashlib.sha256(envelope["payload"].encode()).digest()))
        fields.update(changes)
        payload = peer.encode(json.dumps(fields).encode())
        return dict(payload=payload, signature=peer.sign(self.authority, "tiscord-peer-response-v1\n" + payload))

    def test_receipt_requires_authority_and_exact_request(self):
        with patch.object(peer, "post", side_effect=lambda _, req: self.response(req)):
            peer.exchange(self.origin, self.binding, self.seed, "check")
        with patch.object(peer, "post", side_effect=lambda _, req: self.response(req, request="other")):
            with self.assertRaises(peer.Rejected):
                peer.exchange(self.origin, self.binding, self.seed, "check")
        with patch.object(peer, "post", side_effect=lambda _, req: self.response(req)):
            with self.assertRaises(peer.InvalidSignature):
                peer.exchange(self.origin, dict(self.binding, authority=peer.public(self.seed)), self.seed, "check")

    def test_recover_rotation_after_lost_reply(self):
        for committed in (True, False):
            with self.subTest(committed=committed), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "state"
                peer.save(path, dict(seed=self.seed, node="edge", binding=self.binding))
                with patch.object(peer, "exchange", side_effect=TimeoutError):
                    with self.assertRaises(TimeoutError):
                        peer.run("rotate", path, self.origin, self.binding["endpoint"])
                saved = json.loads(path.read_text())
                expected = saved["candidate"] if committed else saved["seed"]

                def verify(_, binding, key, op):
                    self.assertEqual(op, "check")
                    if key != expected:
                        raise PermissionError
                    return dict(binding, key=peer.public(key), protocol=1, capabilities=["guild_voice"])

                with patch.object(peer, "exchange", side_effect=verify), contextlib.redirect_stdout(io.StringIO()):
                    peer.run("check", path, self.origin, self.binding["endpoint"])
                state = json.loads(path.read_text())
                self.assertEqual(state["seed"], expected)
                self.assertNotIn("candidate", state)
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()

"""Run in the regional image or with aiohttp and cryptography installed."""
import asyncio
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

import hybrid as h
import peer


class RegionalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "region.db"
        self.store = h.Store(self.path)
        self.addCleanup(self.store.db.close)
        self.seed = peer.encode(bytes(range(32)))
        self.key = peer.public(self.seed)
        self.grant = dict(device="a", user="u", key=self.key, voice=False, files=True, everyone=False, name="Test")
        self.page = dict(stream="room", grants=[self.grant], messages=[], until=h.now()+86400, cursor="room:1")
        self.store.refresh(dict(self.page), h.now())
        for _ in range(4):
            self.store.offline()
            self.assertEqual(self.store.mode, "suspected")
        self.store.offline()
        self.assertEqual(self.store.mode, "isolated")

    def op(self, blob=b""):
        item = dict(kind="create", id=str(uuid.uuid4()), stream="room", device="a", content="draft")
        if blob:
            item["file"] = dict(size=len(blob), hash=peer.encode(hashlib.sha256(blob).digest()), name="proof")
        payload = peer.encode(json.dumps(item).encode())
        return self.key, payload, peer.sign(self.seed, "tiscord-hybrid-op-v1\n" + payload), blob

    def test_quota_and_disk_pressure(self):
        with patch.object(h, "LIMIT", 1), self.assertRaises(ValueError):
            self.store.queue(*self.op())
        with patch("shutil.disk_usage") as disk, self.assertRaises(ValueError):
            disk.return_value.free = 0
            self.store.queue(*self.op())
        self.assertIsNone(self.store.next())

    def test_expiry_clock_and_missing_encryption_state(self):
        with patch.object(h, "now", return_value=self.page["until"]), self.assertRaises(ValueError):
            self.store.queue(*self.op())
        with patch.object(h, "now", return_value=self.store.last-300), self.assertRaises(ValueError):
            self.store.grant(self.key)
        self.store.refresh({"disabled": True}, h.now())
        self.assertFalse(self.store.valid())
        self.assertEqual(self.store.get("history"), [])

    def test_lease_and_revocation(self):
        self.store.queue(*self.op())
        self.store.refresh(dict(self.page, grants=[]), h.now())
        self.assertIsNone(self.store.next())
        self.assertEqual(self.store.status()["failed"], 1)
        with self.assertRaises(ValueError):
            self.store.grant(self.key)

    def test_resume_replay_and_second_outage(self):
        op = self.op(b'x'*(h.CHUNK+2))
        self.store.queue(*op)
        self.store.queue(*op)
        self.assertEqual(self.store.status()["queued"], 1)
        self.store.acknowledge(self.store.next(), dict(status="partial", offset=h.CHUNK))
        reopened = h.Store(self.path)
        self.addCleanup(reopened.db.close)
        self.assertEqual(reopened.next()["chunk"], b"xx")
        reopened.refresh(dict(self.page), h.now())
        with self.assertRaises(ValueError):
            reopened.acknowledge(reopened.next(), dict(status="delivered", id="wrong", digest=""))
        self.assertEqual(reopened.status()["queued"], 1)
        reopened.offline()
        self.assertIsNone(reopened.since)

    def test_stability_and_tamper(self):
        key, payload, sig, _ = self.op()
        with self.assertRaises(peer.InvalidSignature):
            self.store.queue(key, payload+"x", sig, b"")
        with patch("time.monotonic", return_value=1000.0):
            self.store.refresh(dict(self.page), h.now())
        for elapsed, mode in [(119,"recovering"), (120,"connected")]:
            with patch("time.monotonic", return_value=self.store.since+elapsed):
                self.store.settle()
                self.assertEqual(self.store.mode, mode)

    def test_indexed_refresh_and_deletion(self):
        kept = {"id":"1","hash":"one"}
        added = {"id":"3","hash":"three"}
        self.store.refresh(dict(self.page, messages=[kept, {"id":"2","hash":"two"}]), h.now())
        def reply(request):
            if "known" in request:
                return dict(issued=h.now(), hybrid={"need_index":True})
            self.assertEqual(request["have"], ["one","two"])
            return dict(issued=h.now(), hybrid=dict(self.page, messages=["one", added]))
        with patch.object(h, "exchange", reply):
            asyncio.run(h.sync(self.store))
        self.assertEqual(self.store.get("history"), [kept, added])

    def test_message_without_attachment(self):
        self.store.queue(*self.op())
        def reply(request):
            if "event" in request:
                event = request["event"]
                self.assertEqual(event["data"], "")
                return dict(hybrid=dict(status="conflict"))
            return dict(issued=h.now(), hybrid=dict(self.page))
        with patch.object(h, "exchange", reply):
            asyncio.run(h.sync(self.store))
        self.assertEqual(self.store.status()["failed"], 1)


if __name__ == "__main__":
    unittest.main()

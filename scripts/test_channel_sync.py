"""Offline receiver tests with independent on-disk checkpoints."""
import hashlib
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import channel_sync as sync
import peer


def doc(mid, content="opaque ciphertext", blobs=None):
    return {"id": mid, "content": content, "attachments": blobs or []}


def page(head, **data):
    return dict(channel="c", head=head, **data)


def event(seq, mid, item=None):
    return dict(seq=seq, id=mid, item=item)


class MirrorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = tmp.name + "/mirror.sqlite3"
        self.restart()

    def restart(self):
        if hasattr(self, "db"):
            self.db.close()
        self.db = sqlite3.connect(self.path)
        self.db.executescript(sync.SCHEMA)
        self.addCleanup(self.db.close)

    def test_paged_snapshot_edit_delete_and_duplicate(self):
        sync.apply(self.db, page(9, items=[doc("a")], last=False))
        self.restart()
        self.assertEqual(sync.status(self.db)["messages"], 0)
        sync.apply(self.db, page(11, items=[doc("b")], last=True))
        self.assertEqual(sync.progress(self.db)[1], 9)
        delta = page(11, events=[event(10, "a", doc("a", "new")), event(11, "b")])
        sync.apply(self.db, delta)
        sync.apply(self.db, delta)
        self.assertEqual(self.db.execute("SELECT id, revision FROM messages").fetchall(), [("a", 10)])
        self.assertEqual(self.db.execute("SELECT * FROM tombstones").fetchall(), [("b", 11)])
        self.assertEqual(self.db.execute("SELECT count(*) FROM inbox").fetchone(), (2,))
        with self.assertRaises(peer.Rejected):
            sync.apply(self.db, page(14, events=[event(12, "a"), event(14, "x")]))
        self.restart()
        self.assertEqual(sync.progress(self.db)[1], 11)
        self.assertEqual(sync.status(self.db)["messages"], 1)

    def test_resnapshot_publishes_only_after_catchup(self):
        sync.apply(self.db, page(0, items=[doc("a")], last=True))
        sync.apply(self.db, page(0, events=[]))
        sync.apply(self.db, dict(head=2050, reset=True))
        sync.apply(self.db, page(2051, items=[doc("b")], last=True))
        self.assertEqual(self.db.execute("SELECT id FROM messages").fetchone(), ("a",))
        self.restart()
        sync.apply(self.db, page(2051, events=[]))
        self.assertEqual(self.db.execute("SELECT id FROM messages").fetchone(), ("b",))
        sync.apply(self.db, dict(head=2052, closed=True))
        self.assertEqual(sync.status(self.db)["messages"], 0)

    def test_blob_resume_checksum_and_deletion(self):
        first = b"a" * 131072
        sha = hashlib.sha256(first + b"x").hexdigest()
        manifest = dict(id="x", size=len(first)+1, sha256=sha)
        pages = iter([page(0, items=[doc("a", blobs=[manifest])], last=True), page(0, events=[])])
        sync.pull(self.db, lambda _: next(pages), 3)
        self.assertEqual(sync.status(self.db)["received"], 0)
        def block(offset, data):
            return dict(manifest, offset=offset, bytes=peer.encode(data))
        sync.chunk(self.db, block(0, first))
        self.restart()
        with self.assertRaises(peer.Rejected):
            sync.chunk(self.db, block(len(first), b"y"))
        self.assertEqual(sync.status(self.db)["received"], 0)
        sync.chunk(self.db, block(0, first))
        self.restart()
        def fetch(req):
            if req["kind"] == "changes":
                return page(0, events=[])
            self.assertEqual(req["offset"], len(first))
            return block(len(first), b"x")
        sync.pull(self.db, fetch, 3, blobs=True)
        self.assertEqual(sync.status(self.db)["pending"], 0)
        sync.apply(self.db, page(1, events=[event(1, "a")]))
        self.assertEqual(self.db.execute("SELECT count(*) FROM chunks").fetchone(), (0,))

    def test_transient_retries_only(self):
        with patch("time.sleep"), patch("peer.post", side_effect=[TimeoutError(), ConnectionError(), "ok"]) as fetch:
            self.assertEqual(sync.retry(fetch, {}), "ok")
            self.assertEqual(fetch.call_count, 3)
        with patch("peer.post", side_effect=PermissionError()) as fetch, self.assertRaises(PermissionError):
            sync.retry(fetch, {})


if __name__ == "__main__":
    unittest.main()

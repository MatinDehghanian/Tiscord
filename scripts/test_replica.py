import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

import replica as r


class ReplicaTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name) / "primary"
        self.dst = Path(temp.name) / "standby"
        self.dst.mkdir()
        (self.src / "uploads").mkdir(parents=True)
        self.file = self.src / "uploads/example"
        self.file.write_bytes(b"media")
        db = sqlite3.connect(self.src / r.DB)
        self.addCleanup(db.close)
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE app_settings(id,community_id,node_id);
            INSERT INTO app_settings VALUES (1,'community','node');
            CREATE TABLE file_hashes(sha256,disk_path,size,preview_path);
            CREATE TABLE attachments(id,size,sha256);
            INSERT INTO attachments VALUES ('example',5,NULL);
        """)
        self.db = db
        self.source = dict(host="a", epoch=1, mode="active", image="image", authority=None,
                           watermark=1, identity=["community", "node"])
        self.target = dict(host="b", epoch=0, mode="standby", image="image", authority=None)

    def transfer(self, corrupt=False, promote=False):
        db = self.src.parent / "copy.db"
        manifest = dict(r.snapshot(self.src, db), database_at=1)
        stream = io.BytesIO()

        def request(names):
            for name in names:
                stream.write((db if name == r.DB else self.src / name).read_bytes())
            if corrupt:
                stream.seek(0)
                stream.write(b"BAD")
            stream.seek(0)

        size = r.receive(self.dst, self.target, self.source, manifest, stream, request, promote)
        self.target = json.loads((self.dst / r.STATE).read_text())
        return size

    def test_checkpoint_reuse_corruption_and_deletion(self):
        first = self.transfer()
        self.assertEqual(self.transfer(), first - 5)
        checkpoint = (self.dst / r.STATE).read_bytes()
        with self.assertRaisesRegex(ValueError, "Digest"):
            self.transfer(corrupt=True)
        self.assertEqual((self.dst / r.STATE).read_bytes(), checkpoint)
        self.file.unlink()
        with self.assertRaisesRegex(ValueError, "Missing"):
            self.transfer()
        self.db.execute("DELETE FROM attachments")
        self.db.commit()
        self.transfer()
        self.assertFalse(list(self.dst.rglob("example")))

    def test_promotion_after_final_wal_write(self):
        self.transfer()
        self.source.update(mode="fenced", successor="b")
        self.db.execute("CREATE TABLE final_write(x)")
        self.transfer(promote=True)
        self.assertEqual((self.target["mode"], self.target["epoch"]), ("active", 2))
        db = sqlite3.connect(self.dst / r.DB)
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT * FROM final_write").fetchall(), [])
        self.assertEqual((self.dst / "uploads/example").read_bytes(), b"media")

    def test_no_split_brain_or_stale_handoff(self):
        r.validate(self.source, self.target, False)
        for override in [dict(mode="active"), dict(host="a"), dict(epoch=2), dict(image="old"),
                         dict(authority="other"), dict(partner="other"), dict(identity=["x", "y"])]:
            with self.assertRaises(ValueError):
                r.validate(self.source, dict(self.target, **override), True)
        fenced = dict(self.source, mode="fenced", successor="b")
        r.validate(fenced, self.target, True)
        with self.assertRaises(ValueError):
            r.validate(fenced, dict(self.target, host="c"), True)
        with self.assertRaises(ValueError):
            r.validate(fenced, self.target, False)

    def test_reject_unsafe_manifest(self):
        manifest = dict(identity=self.source["identity"], files={"uploads/../../bad": [1, "x"]})
        with self.assertRaisesRegex(ValueError, "Invalid path"):
            r.receive(self.dst, self.target, self.source, manifest, None, None, False)


if __name__ == "__main__":
    unittest.main()

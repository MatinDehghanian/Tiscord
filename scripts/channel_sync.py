#!/usr/bin/env python3
"""Pull a single authorized channel into a private, read-only Edge mirror."""
import argparse
import contextlib
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import random
import sqlite3
import sys
import time
import uuid

import peer
from peer import require

SCHEMA = """
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
CREATE TABLE IF NOT EXISTS progress(
    id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, cursor INTEGER NOT NULL,
    after_id TEXT NOT NULL, active INTEGER NOT NULL, channel TEXT, head INTEGER NOT NULL
);
INSERT OR IGNORE INTO progress VALUES(1,'snapshot',0,'',0,NULL,0);
CREATE TABLE IF NOT EXISTS records(
    slot INTEGER, id TEXT, revision INTEGER NOT NULL, document TEXT, PRIMARY KEY(slot,id)
);
CREATE VIEW IF NOT EXISTS messages AS SELECT id,revision,document FROM records
    WHERE slot=(SELECT active FROM progress) AND document IS NOT NULL;
CREATE VIEW IF NOT EXISTS tombstones AS SELECT id,revision FROM records
    WHERE slot=(SELECT active FROM progress) AND document IS NULL;
CREATE TABLE IF NOT EXISTS inbox(seq INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS blobs(
    id TEXT PRIMARY KEY, size INTEGER NOT NULL, digest TEXT, received INTEGER NOT NULL DEFAULT 0,
    complete INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS incomplete ON blobs(id) WHERE complete=0;
CREATE TABLE IF NOT EXISTS refs(
    slot INTEGER, message TEXT, blob TEXT REFERENCES blobs(id),
    FOREIGN KEY(slot,message) REFERENCES records(slot,id) ON DELETE CASCADE,
    PRIMARY KEY(slot,message,blob)
);
CREATE INDEX IF NOT EXISTS by_blob ON refs(blob);
CREATE TABLE IF NOT EXISTS unlinked(id TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS track_unlinked AFTER DELETE ON refs BEGIN
    INSERT OR IGNORE INTO unlinked VALUES(OLD.blob);
END;
CREATE TABLE IF NOT EXISTS chunks(
    blob TEXT REFERENCES blobs(id) ON DELETE CASCADE, offset INTEGER, data BLOB NOT NULL,
    PRIMARY KEY(blob,offset)
);
"""


def store(db, slot, seq, mid, doc):
    raw = json.dumps(doc, separators=(",", ":"), ensure_ascii=False) if doc is not None else None
    db.execute("INSERT OR REPLACE INTO records VALUES (?,?,?,?)", (slot, mid, seq, raw))
    if doc is None:
        return
    require(doc["id"] == mid, "Wrong message identity")
    for a in doc["attachments"]:
        db.execute("INSERT OR IGNORE INTO blobs(id,size,digest) VALUES (?,?,?)",
                   (a["id"], a["size"], a["sha256"]))
        size, digest = db.execute("SELECT size,digest FROM blobs WHERE id=?", (a["id"],)).fetchone()
        require(size == a["size"] and (not a["sha256"] or digest == a["sha256"]), "Blob identity changed")
        db.execute("INSERT INTO refs VALUES (?,?,?)", (slot, mid, a["id"]))


def progress(db):
    return db.execute("SELECT phase,cursor,after_id,active,channel,head FROM progress").fetchone()


def apply(db, page):
    """Apply one signed page and checkpoint in one transaction. One process owns the stream lock."""
    phase, cursor, after, active, channel, previous = progress(db)
    head = page["head"]
    require(head >= previous, "Primary watermark regressed")
    with db:
        if page.get("closed"):
            db.execute("DELETE FROM records")
            db.execute("DELETE FROM blobs")
            db.execute("DELETE FROM unlinked")
            db.execute("DELETE FROM inbox")
            db.execute("UPDATE progress SET phase='closed', cursor=?,head=?", (head, head))
            return
        if page.get("reset"):
            db.execute("DELETE FROM records WHERE slot<>?", (active,))
            db.execute("DELETE FROM inbox")
            db.execute("UPDATE progress SET phase='snapshot',cursor=0,after_id='',head=?", (head,))
        else:
            require(channel in (None, page["channel"]), "Stream channel changed")
            slot = active if phase == "live" else 1 - active
            if phase == "snapshot":
                if not after:
                    cursor = head
                for doc in page["items"]:
                    require(doc["id"] > after, "Invalid snapshot ordering")
                    after = doc["id"]
                    store(db, slot, cursor, after, doc)
                require(page["last"] or page["items"], "Snapshot stalled")
                if page["last"]:
                    phase = "catchup"
            else:
                for event in page["events"]:
                    seq = event["seq"]
                    if seq <= cursor:
                        continue
                    require(seq == cursor + 1 and seq <= head, "Gap in stream")
                    db.execute("INSERT INTO inbox VALUES (?)", (seq,))
                    store(db, slot, seq, event["id"], event["item"])
                    cursor = seq
                require(cursor == head or page["events"], "Outbox stalled")
                db.execute("DELETE FROM inbox WHERE seq<=?", (cursor - 2048,))
                if phase == "catchup" and cursor == head:
                    active = slot
                    phase = "live"
                    db.execute("DELETE FROM records WHERE slot<>?", (active,))
            db.execute("UPDATE progress SET phase=?,cursor=?,after_id=?,active=?,channel=?,head=?",
                       (phase, cursor, after, active, page["channel"], head))
        db.execute("DELETE FROM blobs WHERE id IN (SELECT id FROM unlinked) "
                   "AND NOT EXISTS(SELECT 1 FROM refs WHERE refs.blob=blobs.id)")
        db.execute("DELETE FROM unlinked")


def chunk(db, page):
    aid = page["id"]
    size, digest, offset = db.execute("SELECT size,digest,received FROM blobs WHERE id=?", (aid,)).fetchone()
    data = peer.decode(page["bytes"])
    require(offset == page["offset"] and size == page["size"] and
            len(data) == min(131072, size - offset), "Unexpected chunk boundaries")
    digest = digest or page["sha256"]
    require(digest and page["sha256"] in (None, digest), "Inconsistent SHA-256")
    end = offset + len(data)
    valid = True
    with db:
        db.execute("INSERT INTO chunks VALUES (?,?,?)", (aid, offset, data))
        if end == size:
            hashed = hashlib.sha256()
            for row in db.execute("SELECT data FROM chunks WHERE blob=? ORDER BY offset", (aid,)):
                hashed.update(row[0])
            valid = hashed.hexdigest() == digest
        if valid:
            db.execute("UPDATE blobs SET digest=?,received=?,complete=? WHERE id=?", (digest, end, end == size, aid))
        else:
            db.execute("DELETE FROM chunks WHERE blob=?", (aid,))
            db.execute("UPDATE blobs SET received=0,complete=0 WHERE id=?", (aid,))
    require(valid, "Blob checksum mismatch, partial data discarded")


def pull(db, fetch, budget, blobs=False):
    # Recheck deltas at the beginning of each run, even after a partial blob.
    for used in range(1, budget + 1):
        phase, cursor, after, _, _, _ = progress(db)
        if phase == "closed":
            return
        request = ({"kind": "snapshot", "after": after} if phase == "snapshot"
                   else {"kind": "changes", "cursor": cursor})
        apply(db, fetch(request))
        phase, cursor, _, _, _, head = progress(db)
        if phase != "live" or cursor != head:
            continue
        break
    else:
        return
    if not blobs:
        return
    skipped = ""
    for _ in range(budget - used):
        row = db.execute("SELECT id,received FROM blobs WHERE complete=0 AND id>? ORDER BY id LIMIT 1", (skipped,)).fetchone()
        if not row:
            return
        try:
            page = fetch({"kind": "blob", "id": row[0], "offset": row[1]})
        except peer.Missing:
            # A concurrent deletion can invalidate an attachment after the last page.
            skipped = row[0]
            print("Blob unavailable, rechecking after next delta", file=sys.stderr)
            continue
        if page.get("closed"):
            apply(db, page)
            return
        require(page["id"] == row[0], "Wrong blob")
        chunk(db, page)


def status(db):
    phase, cursor, _, _, _, head = progress(db)
    total, pending, received = db.execute(
        "SELECT count(*),coalesce(sum(1-complete),0),coalesce(sum(received),0) FROM blobs").fetchone()
    return dict(phase=phase, cursor=cursor, head=head,
                messages=db.execute("SELECT count(*) FROM messages").fetchone()[0],
                tombstones=db.execute("SELECT count(*) FROM tombstones").fetchone()[0],
                blobs=total, pending=pending, received=received)


def retry(fetch, request):
    for attempt in range(4):
        try:
            return fetch(request)
        except PermissionError:
            raise
        except (OSError, http.client.HTTPException):
            if attempt == 3:
                raise
            time.sleep(2**attempt + random.random())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stream", type=uuid.UUID)
    parser.add_argument("--blobs", action="store_true", help="also transfer attachment bytes")
    parser.add_argument("--watch", action="store_true", help="poll every 15 seconds until stopped")
    parser.add_argument("--budget", type=int, default=256, help="maximum pages or chunks per cycle")
    args = parser.parse_args()
    require(0 < args.budget <= 4096, "Invalid cycle budget")
    os.umask(0o077)
    directory = Path("/etc/tiscord/peer")
    root = Path("/var/lib/tiscord/sync")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(root.stat().st_mode & 0o077 == 0, "Protect the mirror directory with mode 0700")
    stream = str(args.stream)
    env = peer.config()

    def fetch(request):
        identity = json.loads((directory / "identity.json").read_text())
        binding = identity["binding"]
        require(binding["endpoint"] == env["LIVEKIT_URL"], "Media endpoint changed")
        return peer.exchange(env["TISCORD_PRIMARY_URL"], binding, identity["seed"],
                             "sync", sync=(stream, request))["page"]

    with (root / (stream + ".lock")).open("a") as lock, contextlib.closing(
            sqlite3.connect(root / (stream + ".sqlite3"))) as db:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        db.executescript(SCHEMA)
        while True:
            try:
                pull(db, lambda request: retry(fetch, request), args.budget, args.blobs)
                print(json.dumps(status(db)), flush=True)
            except PermissionError:
                raise
            except (OSError, http.client.HTTPException):
                if not args.watch:
                    raise
                print("Primary unavailable, keeping durable checkpoint", file=sys.stderr)
            if not args.watch or progress(db)[0] == "closed":
                return
            time.sleep(15)


if __name__ == "__main__":
    try:
        main()
    except peer.Rejected as error:
        sys.exit(str(error))
    except (OSError, ValueError, TypeError, KeyError, peer.InvalidSignature, http.client.HTTPException,
            sqlite3.Error) as error:
        sys.exit(f"Sync stopped ({type(error).__name__}). Check grant, storage and connectivity.")

#!/usr/bin/env python3
"""Directly test private archive staging, re-entry and corruption detection."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "scripts/knowledge-engine/migration"
SCRIPT = MODULE / "archive.py"


def file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def command(*args, check=True):
    return subprocess.run([sys.executable, "-B", str(SCRIPT), *map(str, args)],
                          text=True, capture_output=True, check=check)


with tempfile.TemporaryDirectory(prefix="mesa-migration-archive-fixture-") as tmp:
    root = Path(tmp)
    source, executor, out = root / "workspace", root / "executor", root / "ordered-archive"
    knowledge = source / "_shared/knowledge/series.sqlite"
    tasks = executor / "tasks.sqlite"
    for item in (knowledge, tasks):
        item.parent.mkdir(parents=True)
    kb = sqlite3.connect(knowledge)
    queue = sqlite3.connect(tasks)
    for db, table in ((kb, "books"), (queue, "tasks")):
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA wal_autocheckpoint=0")
        db.execute(f"CREATE TABLE {table}(id INTEGER PRIMARY KEY, payload BLOB)")
        db.execute(f"INSERT INTO {table} VALUES(1, ?)", (b"fixture\x00\xff",))
        db.commit()
    media = source / "project-a/assets/videos/clip.mp4"
    duplicate = executor / "blobs/clip.mp4"
    credential = executor / "credentials.key"
    file(media, b"same content in two independently owned objects")
    file(duplicate, media.read_bytes())
    file(credential, b"fixture credentials for controlled recovery only")
    (source / "project-a/local-link").symlink_to(media)
    (source / "project-a/outside-link").symlink_to(duplicate)
    launch = [sys.executable, "-B", "-c", '''
import os,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import archive
capture=archive.capture
def interrupted(*args):
    capture(*args)
    os._exit(87)
archive.capture=interrupted
archive.build_archive(*map(Path,sys.argv[2:]))
''', str(MODULE), str(source), str(executor), str(out)]
    assert subprocess.run(launch, check=False).returncode == 87
    assert (out / "run.json").is_file() and not (out / "manifest.json").exists()
    first = set((out / "objects").iterdir())
    assert len(first) == 1
    report = json.loads(command("snapshot", source, "--executor", executor, "--out", out).stdout)
    assert report["databaseCount"] == 2 and report["objects"] == 3
    assert report["fileAndLinkRecords"] == 4
    before = (out / "manifest.json").read_bytes()
    objects = set((out / "objects").iterdir())
    assert first <= objects
    assert json.loads(command("snapshot", source, "--executor", executor, "--out", out).stdout) == report
    assert (out / "manifest.json").read_bytes() == before
    assert objects == set((out / "objects").iterdir())
    manifest = json.loads(before)
    assert manifest["executionPolicy"] == "archive-only"
    assert manifest["crossStoreAtomic"] is False
    assert "credentials.key" not in manifest["files"]["executor"]
    assert manifest["files"]["workspace"]["project-a/outside-link"]["kind"] == "externalLink"
    assert manifest["files"]["workspace"]["project-a/local-link"]["to"] == "project-a/assets/videos/clip.mp4"
    for label, table in (("workspace", "books"), ("executor", "tasks")):
        object_file = out / "objects" / manifest["databases"][label]["sha256"]
        with sqlite3.connect(object_file.as_uri() + "?mode=ro&immutable=1", uri=True) as copied:
            assert copied.execute(f"SELECT payload FROM {table}").fetchone() == (b"fixture\x00\xff",)
    assert command("snapshot", source, "--executor", executor, "--out", source / "forbidden", check=False).returncode != 0
    damaged = out / "objects" / hashlib.sha256(media.read_bytes()).hexdigest()
    damaged.write_bytes(b"changed")
    assert command("verify", out, check=False).returncode != 0
    assert media.read_bytes() == duplicate.read_bytes()
    kb.close()
    queue.close()
print("PASS private archive, committed SQLite data, content-addressed deduplication, interrupted staging and two replays, secret exclusion and corruption refusal.")

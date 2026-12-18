#!/usr/bin/env python3
"""Real SQLite WAL fixture for the migration inventory."""
import csv
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/knowledge-engine/migration/inventory.py"
sys.path.insert(0, str(SCRIPT.parent))
from inventory import SCHEMAS, consistent_snapshot  # noqa: E402


def make_database(file, schema):
    file.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(file)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    for table, fields in schema.items():
        if table not in {"sqlite_sequence", "words"}:
            db.execute(f"CREATE TABLE {table}({','.join(fields.split())})")
    return db


def write_json(root, name, value):
    file = root / name
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def fingerprint(*roots):
    return {item: (item.stat().st_mode, hashlib.sha256(item.read_bytes()).hexdigest())
            for root in roots for item in root.rglob("*") if item.is_file() and not item.is_symlink()}


with tempfile.TemporaryDirectory(prefix="mesa-migration-fixture-") as tmp:
    root = Path(tmp)
    workspace = root / "workspace"
    executor = root / "executor"
    catalog = workspace / "_shared/knowledge/series.sqlite"
    db = make_database(catalog, SCHEMAS["knowledge"])
    tasks = make_database(executor / "tasks.sqlite", SCHEMAS["executor"])
    write_json(workspace, "_meta/storage.json", {"id": "workspace-private-fixture", "version": 1})
    write_json(workspace, "project-a/project.json", {"id": "unpublished-project"})
    write_json(workspace, "project-a/assets/manifest.json", [
        {"id": "live", "fileRelPath": "assets/images/live.png"},
        {"id": "missing", "fileRelPath": "assets/images/missing.png"},
    ])
    write_json(workspace, "project-a/.agent/memory.json", {"text": "private-fixture-memory"})
    (workspace / "symlink-private").symlink_to(workspace / "project-a", target_is_directory=True)
    (workspace / "project-a/assets/images").mkdir()
    (workspace / "project-a/assets/images/live.png").write_bytes(b"fixture media")
    (workspace / "project-a/assets/images/unregistered.png").write_bytes(b"fixture unregistered")
    (executor / "credentials.key").write_bytes(b"z" * 32)
    write_json(executor, "releases/release1/manifest.json", {"protocol": 1, "id": "release1"})
    write_json(executor, "service-environment.json", {"TOKEN": "private-fixture-secret"})
    for index, work_id in enumerate(["unpublished-a", "unpublished-b", "mesa-personal-lab-v1"]):
        body = {"id": work_id, "revision": 7, "analysis": {"chapters": [1, 2, 3]},
                "entities": [{"id": "hero"}],
                "grants": [{"kind": "offer"}, {"kind": "revoke"}] if index == 0 else [],
                "projectIds": ["unpublished-project"] if index == 0 else []}
        db.execute("INSERT INTO works VALUES(?,?,?,?,?,?)",
                   (work_id, "私人作品" if index < 2 else "个人夹", 7, 20, "[]", json.dumps(body)))
    db.execute("INSERT INTO projects VALUES('unpublished-project','unpublished-a')")
    db.execute("INSERT INTO workTrash VALUES('removed',?, '{}', 'preserve-this-guard')",
               (json.dumps({"workId": "unpublished-b", "kind": "source", "version": 3}),))
    db.execute("INSERT INTO removedSources VALUES('unpublished-b',3)")
    db.execute("INSERT INTO factHistory VALUES('unpublished-a','entity','hero',3,20,1,'baseline','{}')")
    db.execute("INSERT INTO factHistory VALUES('unpublished-a','entity','hero',4,21,1,'delete',NULL)")
    db.execute("INSERT INTO factHistory VALUES('unpublished-a','entity','hero',5,22,2,'restore','{}')")
    db.execute("CREATE TABLE mystery(private_column TEXT)")
    for index, (namespace, version) in enumerate([("unpublished-a", 1), ("unpublished-a", 2), ("trash:removed", 3)], 1):
        text = "PRIVATE ORIGINAL " + str(index)
        info = {"version": version, "total": 1, "hash": hashlib.sha256(text.encode()).hexdigest()}
        db.execute("INSERT INTO books VALUES(?,?,?,?)", (namespace, version, json.dumps(info), text))
        db.execute("INSERT INTO docs VALUES(?,?,?,?)", (index, namespace, "unused", text))
        db.execute("INSERT INTO refs VALUES(?,?,1,?,'shared-chunk',1,1,1)", (namespace, version, index))
    db.commit()
    db.execute("BEGIN")
    db.execute("INSERT INTO works VALUES('uncommitted', 'Ignore me', 1, 20, '[]', '{}')")
    tasks.execute("INSERT INTO releases VALUES(?,?,1)", ("release1", str(executor / "releases/release1")))
    tasks.execute("INSERT INTO tasks VALUES('id','private-req','unpublished-project','knowledge.analyze','release1',"
                  "'uncertain',1,2,'encrypted','encrypted',NULL,NULL,0)")
    tasks.execute("INSERT INTO steps VALUES('id','private-step','uncertain','encrypted')")
    tasks.execute("INSERT INTO events VALUES(9,'id',2,'state','encrypted')")
    tasks.commit()
    before = fingerprint(workspace, executor)
    protected = sorted((*workspace.rglob("*"), *executor.rglob("*"), workspace, executor))
    original_modes = {item: item.stat().st_mode & 0o777 for item in protected if not item.is_symlink()}
    for item in original_modes:
        item.chmod(0o500 if item.is_dir() else 0o400)
    try:
        protected_before = fingerprint(workspace, executor)
        assert catalog.with_name("series.sqlite-wal").stat().st_size > 0
        report_path = root / "output"
        command = [sys.executable, str(SCRIPT), str(workspace), "--executor", str(executor)]
        subprocess.run([*command, "--out", str(report_path)], check=True)
        assert fingerprint(workspace, executor) == protected_before
        rejected = subprocess.run([*command, "--out", str(workspace / "forbidden")],
                                  capture_output=True, check=False)
        assert rejected.returncode != 0 and not (workspace / "forbidden").exists()
        snapshot = root / "standalone.sqlite"
        consistent_snapshot(catalog, snapshot)
        with sqlite3.connect(snapshot.as_uri() + "?mode=ro&immutable=1", uri=True) as copy:
            assert copy.execute("SELECT count(*) FROM works").fetchone() == (3,)
            assert copy.execute("SELECT guard FROM workTrash").fetchone() == ("preserve-this-guard",)
            assert copy.execute("SELECT action FROM factHistory ORDER BY revision").fetchall() == [
                ("baseline",), ("delete",), ("restore",)]
            assert copy.execute("SELECT version, original FROM books ORDER BY version").fetchall() == [
                (1, "PRIVATE ORIGINAL 1"), (2, "PRIVATE ORIGINAL 2"), (3, "PRIVATE ORIGINAL 3")]
        assert fingerprint(workspace, executor) == protected_before
    finally:
        for item, mode in original_modes.items():
            item.chmod(mode)
        assert fingerprint(workspace, executor) == before
        db.close()
        tasks.close()
    report = json.loads((report_path / "inventory.json").read_bytes())
    catalog_report = report["databases"]["knowledge"]
    assert catalog_report["sameNameWorks"] == 1
    assert catalog_report["retainedEditions"] == 3
    assert catalog_report["recycleEditions"] == 1
    assert catalog_report["recycleGuards"] == 1
    assert catalog_report["grantAndReceiptStates"] == {"offer": 1, "revoke": 1}
    assert len(catalog_report["heads"]) == 3
    assert report["databases"]["executor"]["analysisTaskStatuses"] == {"uncertain": 1}
    with (report_path / "gaps.csv").open() as handle:
        codes = {row["code"] for row in csv.DictReader(handle)}
    assert {"legacy_facts_without_history", "personal_owner_unmapped", "unknown_step_receipt",
            "unknown_task_receipt", "unknown_table", "unregistered_media_file", "missing_media_file"} <= codes
    evidence = "".join(file.read_text() for file in report_path.iterdir())
    for private in ["PRIVATE ORIGINAL", "private-fixture-memory", "private-fixture-secret",
                    "preserve-this-guard", "unpublished-project", "private-req"]:
        assert private not in evidence
    if len(sys.argv) == 2:
        destination = Path(sys.argv[1])
        destination.mkdir()
        for file in report_path.iterdir():
            (destination / file.name).write_bytes(file.read_bytes())
print("PASS: WAL commits, open transaction excluded, source bytes and modes unchanged, protected source readable, gaps diagnosed, report redacted.")

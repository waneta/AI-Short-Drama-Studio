#!/usr/bin/env python3
"""Read a Mesa workspace and report migration coverage without opening its live SQLite files."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import tempfile
import time
from contextlib import closing

SCHEMAS = {
    "knowledge": {
        "works": "id title revision updatedAt projectIds data",
        "projects": "projectId work",
        "books": "work version info original",
        "docs": "doc work hash text",
        "refs": "work version seq doc chunkId chapter paragraph endParagraph",
        "factHistory": "work kind fact revision observedAt edition action payload",
        "workTrash": "id summary data guard",
        "removedSources": "work version",
        "words": "tokens",
        "vectors": "doc model vector",
        "recordVectors": "work model hash vector",
        "graphVersions": "work slot signature",
        "graphNodes": "work slot k kind data words ord",
        "graphLinks": "work slot src dst label follow",
    },
    "executor": {
        "meta": "key value",
        "releases": "id folder created",
        "tasks": "id request_key project_id operation release status created updated payload public shadow result cancel",
        "events": "sequence task_id at kind data",
        "steps": "task_id key state data",
        "requests": "key result",
        "questions": "id task_id path args answer",
        "sqlite_sequence": "name seq",
    },
}
DERIVED_TABLES = {"words", "vectors", "recordVectors", "graphVersions", "graphNodes", "graphLinks"}
WORK_FIELDS = set("id title revision updatedAt projectIds style episodes entities relations events bindings assets analysis screenReleases lab storyMarks feedback grants receipts beliefs memoryBranches memories planning stages delivery designs decisions".split())
SECRET_FILES = {"credentials.key", "connection.json", "service.json", "service-environment.json", "server.json"}


def record_link(root, item, label, files, gaps):
    relative = item.relative_to(root).as_posix()
    link = Path(os.readlink(item))
    resolved = (item.parent / link).resolve()
    status = "internal" if resolved.is_relative_to(root) else "external"
    files[relative] = {"kind": "symlink", "bytes": 0, "scope": status,
                       "targetFingerprint": private_id(label, resolved.relative_to(root) if status == "internal" else link)}
    gaps("symlink_requires_relink" if status == "internal" else "external_symlink_not_read", label, relative)
MEDIA_DIRS = {"images", "videos", "audio", "thumbs"}


def private_id(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False, default=os.fspath).encode()).hexdigest()[:24]


def stat_token(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def file_stat(file):
    try:
        info = file.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Expected a regular file")
    return stat_token(info)


def read_regular(file, expected=None):
    handle = os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb")
    actual = os.fstat(handle.fileno())
    if not stat.S_ISREG(actual.st_mode) or (expected and stat_token(actual) != expected):
        handle.close()
        raise ValueError("File changed while opening")
    return handle


def sqlite_members(file):
    return {suffix: file_stat(file.with_name(file.name + suffix)) for suffix in ("", "-wal", "-journal")}


def consistent_snapshot(source, destination, retries=4):
    """Verify unchanged source main/WAL/journal over the copy interval.

    SQLite only opens the staged copy. This avoids creating/updating sidecars
    next to the source. Its online backup API produces a standalone database
    with committed WAL frames and without uncommitted frames.
    """
    if source.resolve() == destination.resolve():
        raise ValueError("Snapshot must be separate from the source")
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        for attempt in range(retries):
            stage = Path(tmp, str(attempt))
            stage.mkdir()
            before = sqlite_members(source)
            if not before[""]:
                raise FileNotFoundError("SQLite database is absent")
            try:
                for suffix, token in before.items():
                    if token:
                        file = source.with_name(source.name + suffix)
                        with read_regular(file, token) as reader, (stage / ("copy.sqlite" + suffix)).open("xb") as target:
                            shutil.copyfileobj(reader, target, length=1024 * 1024)
                if before == sqlite_members(source):
                    break
            except (FileNotFoundError, ValueError):
                pass
            time.sleep(0.05 * (attempt + 1))
        else:
            raise RuntimeError("SQLite files changed during every copy attempt")
        stage_file = stage / "copy.sqlite"
        with closing(sqlite3.connect(stage_file)) as src, destination.open("xb"):
            with closing(sqlite3.connect(destination)) as dst:
                src.backup(dst)
                dst.execute("PRAGMA journal_mode=DELETE")
                check = dst.execute("PRAGMA integrity_check").fetchall()
                if check != [("ok",)]:
                    raise ValueError("Snapshot integrity check failed")
                foreign_keys = sum(1 for _ in dst.execute("PRAGMA foreign_key_check"))
    return {
        "sourceBytes": sum(token[2] for token in before.values() if token),
        "walBytes": before["-wal"][2] if before["-wal"] else 0,
        "snapshotBytes": destination.stat().st_size,
        "foreignKeyViolations": foreign_keys,
        "copyAttempts": attempt + 1,
        "sha256": digest_file(destination),
    }


def digest_file(file):
    token = file_stat(file)
    with read_regular(file, token) as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if token != file_stat(file):
        raise ValueError("File changed while hashing")
    return digest.hexdigest()


def ident(name):
    return '"' + name.replace('"', '""') + '"'


def table_rows(db, table, required):
    if table not in required:
        return ()
    return db.execute("SELECT " + ", ".join(required[table].split()) + " FROM " + ident(table))


def know_files(root, label, gaps):
    files = {}
    for parent, dirs, names in os.walk(root, followlinks=False, onerror=lambda err: gaps("unreadable_directory", label)):
        folder = Path(parent)
        dirs.sort()
        names.sort()
        for name in dirs[:]:
            item = folder / name
            if item.is_symlink():
                record_link(root, item, label, files, gaps)
                dirs.remove(name)
        for name in names:
            file = folder / name
            relative = file.relative_to(root)
            if name in SECRET_FILES or name in {"series.sqlite", "tasks.sqlite"} or name.endswith(("-wal", "-shm", "-journal")):
                continue
            try:
                if file.is_symlink():
                    record_link(root, file, label, files, gaps)
                    continue
                size = file_stat(file)[2]
                files[relative.as_posix()] = {"bytes": size, "sha256": digest_file(file)}
            except (OSError, ValueError, TypeError):
                gaps("unreadable_or_changed_file", label, relative)
    return files


def unpack(raw, gaps, table, key):
    try:
        result = json.loads(raw)
        if isinstance(result, dict):
            return result
    except (ValueError, TypeError):
        pass
    gaps("invalid_json_object", table, key)
    return {}


def same_name(titles):
    return len(titles) - len(set(titles))


def analyze_knowledge(db, tables, projects, gaps):
    works = {}
    titles = []
    history = {}
    trash = {}
    editions = {}
    edition_details = []
    max_editions = {}
    observed_status = {}
    for row in table_rows(db, "works", tables):
        work_id, title, revision, _, _, data = row
        work = unpack(data, gaps, "works", work_id)
        works[work_id] = work
        titles.append(title)
        for key in sorted(work.keys() - WORK_FIELDS):
            gaps("unknown_work_field", "works", (work_id, key))
        if work.get("id") != work_id or work.get("revision") != revision:
            gaps("work_head_mismatch", "works", work_id)
        for field in ("grants", "receipts"):
            for item in work.get(field) or []:
                if isinstance(item, dict):
                    status = item.get("kind" if field == "grants" else "decision", "unknown")
                    key = status if status in {"active", "revoked", "accepted", "pending", "declined", "expired", "offered", "disabled", "rejected", "unknown", "offer", "revoke", "accept", "decline", "reject", "stop"} else "other"
                    observed_status[key] = observed_status.get(key, 0) + 1
        if work_id == "mesa-personal-lab-v1":
            gaps("personal_owner_unmapped", "works", work_id)
    for row in table_rows(db, "workTrash", tables):
        trash_id, summary, _, guard = row
        record = unpack(summary, gaps, "workTrash", trash_id)
        trash["trash:" + trash_id] = record
        if record.get("kind") in ("clear", "source") and not guard:
            gaps("missing_recovery_guard", "workTrash", trash_id)
        if record.get("kind") == "work" and record.get("workId") in works:
            gaps("trash_work_has_current_head", "workTrash", trash_id)
    for work, kind, fact, _, _, _, action, _ in table_rows(db, "factHistory", tables):
        if work not in works and work not in trash:
            gaps("history_without_work", "factHistory", (work, kind, fact))
        counts = history.setdefault(work, {"baseline": 0, "recorded": 0})
        counts["baseline" if action == "baseline" else "recorded"] += 1
    for work, book_version, info, original in table_rows(db, "books", tables):
        metadata = unpack(info, gaps, "books", (work, book_version))
        editions[(work, book_version)] = metadata.get("total")
        max_editions[work] = max(max_editions.get(work, 0), book_version)
        if work not in works and work not in trash:
            gaps("edition_without_work", "books", (work, book_version))
        digest = hashlib.sha256(original.encode("utf-8")).hexdigest()
        retained = works.get(work, {})
        progress = (retained.get("analysis") or {}).get("progress") or {}
        summaries = progress.get("summaries") or {}
        chapter_hashes = progress.get("chapterHash") or {}
        completion = progress.get("complete") or {}
        chapters = metadata.get("chapters") or []
        observed = [str(c["number"]) for c in chapters if isinstance(c, dict)
                    and isinstance(c.get("number"), int) and c.get("hash")
                    and chapter_hashes.get(str(c["number"])) == c["hash"] and summaries.get(str(c["number"]))]
        edition_details.append({
            "location": private_id("books", work, book_version),
            "work": private_id("workTrash", work.removeprefix("trash:")) if work in trash else private_id("works", work),
            "version": book_version, "recycled": work in trash,
            "originalBytes": len(original.encode("utf-8")), "originalSha256": digest,
            "chapters": len(chapters), "referencedChunks": metadata.get("total"),
            "matchingCompletedChapters": sum(completion.get(n) is not False for n in observed),
            "matchingPartialChapters": sum(completion.get(n) is False for n in observed),
        })
        if metadata.get("version") != book_version:
            gaps("edition_head_mismatch", "books", (work, book_version))
        if metadata.get("hash") and metadata["hash"] != digest:
            gaps("edition_hash_mismatch", "books", (work, book_version))
    for work, version in table_rows(db, "removedSources", tables):
        max_editions[work] = max(max_editions.get(work, 0), version)
    if {"refs", "docs", "books"} <= tables.keys():
        for book, version, seq in db.execute("""
            SELECT r.work,r.version,r.seq FROM refs r
              LEFT JOIN docs d ON d.doc=r.doc AND d.work=r.work
              LEFT JOIN books b ON b.work=r.work AND b.version=r.version
             WHERE d.doc IS NULL OR b.work IS NULL
        """):
            gaps("broken_original_reference", "refs", (book, version, seq))
        for book, doc in db.execute("SELECT work,doc FROM docs d WHERE NOT EXISTS(SELECT 1 FROM refs r WHERE r.doc=d.doc AND r.work=d.work)"):
            gaps("unreferenced_source_chunk", "docs", (book, doc))
    ref_counts = dict(((w, v), n) for w, v, n in db.execute("SELECT work,version,count(*) FROM refs GROUP BY work,version")) if "refs" in tables else {}
    for edition, count in editions.items():
        if count != ref_counts.get(edition, 0):
            gaps("edition_chunk_count_mismatch", "books", edition)
    bindings = {}
    for project, work in table_rows(db, "projects", tables):
        bindings[project] = work
        if work not in works or project not in projects:
            gaps("orphan_project_binding", "projects", (project, work))
    for work, record in works.items():
        for project in record.get("projectIds") or []:
            if bindings.get(project) != work:
                gaps("project_binding_mismatch", "works", (work, project))
        if work not in history and any(record.get(kind) for kind in ("entities", "relations", "events")):
            gaps("legacy_facts_without_history", "works", work)
    for namespace, entry in trash.items():
        if entry.get("version") and entry.get("kind") in ("source", "work"):
            if (namespace, entry["version"]) not in editions:
                gaps("missing_trash_original", "workTrash", namespace)
            owner = entry.get("workId")
            max_editions[owner] = max(max_editions.get(owner, 0), max_editions.get(namespace, 0))
    facts = ("entities", "relations", "events", "episodes")
    return {
        "sameNameWorks": same_name(titles),
        "retainedEditions": len(editions),
        "editions": sorted(edition_details, key=lambda detail: (detail["work"], detail["version"])),
        "recycleEditions": sum(w in trash for w, _ in editions),
        "recycleGuards": db.execute("SELECT count(guard) FROM workTrash").fetchone()[0] if "workTrash" in tables else 0,
        "grantAndReceiptStates": observed_status,
        "heads": [
            {"location": private_id("works", work), "revision": record.get("revision"),
             "maxRetainedOrRemovedEdition": max_editions.get(work, 0),
             "analysisEntries": len(record["analysis"]) if isinstance(record.get("analysis"), dict) else 0,
             "counts": {key: len(record.get(key) or []) for key in facts},
             "history": history.get(work, {"baseline": 0, "recorded": 0})}
            for work, record in sorted(works.items())
        ],
    }


def analyze_executor(db, tables, projects, files, key, gaps):
    releases = {}
    release_sizes = {}
    for name in files:
        for parent in Path(name).parents:
            if parent.parent == Path("releases"):
                release_sizes[parent.as_posix()] = release_sizes.get(parent.as_posix(), 0) + 1
                break
    statuses = {}
    analysis_statuses = {}
    valid = {"queued", "starting", "running", "waiting", "cancelling", "succeeded", "completed", "failed",
             "interrupted", "uncertain", "cancelled"}
    for release, folder, _ in table_rows(db, "releases", tables):
        # Existing releases use the stored absolute path. Match only if the
        # release id directory is actually present in this executor archive.
        if isinstance(folder, str) and ".." not in Path(folder).parts and Path(folder).name == release:
            releases[release] = release_sizes.get("releases/" + release, 0)
        else:
            releases[release] = 0
        if not releases[release] or "releases/" + release + "/manifest.json" not in files:
            gaps("missing_execution_package", "releases", release)
    for row in table_rows(db, "tasks", tables):
        task, _, project, operation, release, status, *_ = row
        label = status if status in valid else "other"
        statuses[label] = statuses.get(label, 0) + 1
        if operation == "knowledge.analyze":
            analysis_statuses[label] = analysis_statuses.get(label, 0) + 1
        if not releases.get(release):
            gaps("task_without_execution_package", "tasks", task)
        if project not in projects:
            gaps("task_without_workspace_project", "tasks", task)
        if status == "uncertain":
            gaps("unknown_task_receipt", "tasks", task)
    for task, step, state, _ in table_rows(db, "steps", tables):
        if state == "uncertain":
            gaps("unknown_step_receipt", "steps", (task, step))
    if "tasks" in tables:
        for name in ("events", "steps", "questions"):
            if name in tables:
                for (task,) in db.execute(f"SELECT DISTINCT task_id FROM {name} r WHERE NOT EXISTS(SELECT 1 FROM tasks WHERE id=r.task_id)"):
                    gaps("task_child_without_parent", name, task)
    if not key:
        gaps("executor_key_missing_or_invalid", "executor")
    return {"taskStatuses": statuses, "analysisTaskStatuses": analysis_statuses,
            "keyAvailable": key, "releaseFiles": sum(release_sizes.values())}


def inspect_db(snapshot, label, gaps, scan):
    rules = SCHEMAS[label]
    with closing(sqlite3.connect(snapshot.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        tables = {}
        report = {}
        for _, name, kind, *_ in db.execute("PRAGMA table_list"):
            if kind in {"shadow", "view"} or name in {"sqlite_schema", "sqlite_temp_schema"}:
                continue
            columns = [r[1] for r in db.execute(f"PRAGMA table_info({ident(name)})")]
            known = name in rules
            report[private_id(label, name) if not known else name] = {
                "kind": "derived" if name in DERIVED_TABLES else "records" if known else "unknown",
                "rows": db.execute(f"SELECT count(*) FROM {ident(name)}").fetchone()[0],
                "columns": columns if known and set(columns) <= set(rules[name].split()) else len(columns),
            }
            if not known:
                gaps("unknown_table", label, name)
            else:
                expected = set(rules[name].split())
                for column in sorted(set(columns) ^ expected):
                    gaps("unexpected_table_column", name, column)
                if expected <= set(columns):
                    tables[name] = rules[name]
        for name in ({"works", "projects", "books", "docs", "refs"} if label == "knowledge" else {"tasks", "releases", "events", "steps", "requests", "questions"}) - tables.keys():
            gaps("required_table_unavailable", label, name)
        return {"tables": report, **scan(db, tables)}


def checked_json_bytes(root, relative, inventory):
    with read_regular(root / relative) as handle:
        raw = handle.read()
    if hashlib.sha256(raw).hexdigest() != inventory[relative]["sha256"]:
        raise ValueError("Metadata changed during inventory")
    return raw


def scan_workspace_files(root, files, gaps):
    projects = {}
    registered = set()
    referenced_media = set()
    for relative in files:
        parts = Path(relative).parts
        if files[relative].get("kind") == "symlink":
            continue
        if len(parts) == 2 and parts[1] == "project.json":
            data = unpack(checked_json_bytes(root, relative, files), gaps, "project.json", relative)
            project = data.get("id")
            if not isinstance(project, str):
                gaps("missing_project_id", "project.json", relative)
            elif project in projects:
                gaps("duplicate_project_id", "project.json", relative)
            else:
                projects[project] = parts[0]
        if tuple(parts[-2:]) == ("assets", "manifest.json"):
            registered.add(Path(*parts[:-2]))
            try:
                assets = json.loads(checked_json_bytes(root, relative, files))
                if not isinstance(assets, list):
                    raise ValueError()
            except (ValueError, OSError):
                gaps("invalid_asset_manifest", "assets", relative)
                continue
            for idx, asset in enumerate(assets):
                rel = asset.get("fileRelPath") if isinstance(asset, dict) else None
                if not isinstance(rel, str) or Path(rel).is_absolute() or ".." in Path(rel).parts or "\\" in rel:
                    gaps("external_or_unknown_media", "assets", (relative, idx))
                    continue
                local_path = (Path(*parts[:-2]) / rel).as_posix()
                referenced_media.add(local_path)
                if local_path not in files or files[local_path].get("kind") == "symlink":
                    gaps("missing_media_file", "assets", (relative, idx))
    for name in files:
        path = Path(name)
        if (path.parent.name in MEDIA_DIRS and path.parent.parent.name == "assets" and
                path.parent.parent.parent in registered and name not in referenced_media):
            gaps("unregistered_media_file", "assets", name)
    return projects


def publish(out, files):
    out.mkdir(mode=0o700)
    with (out / "inventory.json").open("x", encoding="utf-8") as stream:
        json.dump(files[0], stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    with (out / "gaps.csv").open("x", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["code", "source", "location"])
        writer.writerows(sorted(files[1]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    parser.add_argument("--executor", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    workspace = args.workspace.resolve(strict=True)
    executor = args.executor.resolve(strict=True)
    out = args.out.resolve()
    if not workspace.is_dir() or not executor.is_dir():
        parser.error("Both source roots must be directories")
    if workspace.is_relative_to(executor) or executor.is_relative_to(workspace):
        parser.error("Workspace and executor roots must be separate")
    if out.exists() or any(out.is_relative_to(root) for root in (workspace, executor)):
        parser.error("Output must be a new directory outside both source roots")
    gaps_list = []

    def gaps(code, label, location=None):
        gaps_list.append((code, label, private_id(label, location) if location is not None else ""))

    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        inventories = {}
        workspace_files = know_files(workspace, "workspace", gaps)
        executor_files = know_files(executor, "executor", gaps)
        projects = scan_workspace_files(workspace, workspace_files, gaps)
        metadata = workspace / "_meta/storage.json"
        identity = {}
        if metadata.is_file() and "sha256" in workspace_files.get("_meta/storage.json", {}):
            identity = unpack(checked_json_bytes(workspace, "_meta/storage.json", workspace_files), gaps, "storage.json", "workspace")
        if not isinstance(identity.get("id"), str):
            gaps("workspace_identity_missing", "workspace")
        try:
            key_stat = file_stat(executor / "credentials.key")
            key = key_stat is not None and key_stat[2] == 32 and os.access(executor / "credentials.key", os.R_OK)
        except (OSError, ValueError):
            key = False
        for label, source, analysis in (
            ("knowledge", workspace / "_shared/knowledge/series.sqlite", lambda db, t: analyze_knowledge(db, t, projects, gaps)),
            ("executor", executor / "tasks.sqlite", lambda db, t: analyze_executor(db, t, projects, executor_files, key, gaps)),
        ):
            if not source.resolve().is_relative_to(workspace if label == "knowledge" else executor):
                raise ValueError("Database path escapes source root")
            try:
                snapshot = Path(tmp, label + ".sqlite")
                backup = consistent_snapshot(source, snapshot)
                inventories[label] = {"snapshot": backup, **inspect_db(snapshot, label, gaps, analysis)}
            except FileNotFoundError:
                gaps("missing_sqlite_database", label)
        sqlite_bytes = sum(r["snapshot"]["snapshotBytes"] for r in inventories.values())
        payload_bytes = sum(item["bytes"] for files in (workspace_files, executor_files) for item in files.values())
        # Conservative plan without deduplication or compression. Validate
        # these provisional multipliers against the measured target.
        budget = {"sourceBackup": sqlite_bytes + payload_bytes, "target": sqlite_bytes * 2,
                  "objectVersions": payload_bytes, "indexes": sqlite_bytes,
                  "wal": sqlite_bytes, "restoreCopy": sqlite_bytes * 2 + payload_bytes}
        report = {
            "format": 1,
            "snapshotScope": "individual SQLite databases only; workspace files and separate databases were sampled at different times",
            "workspace": {"idFingerprint": private_id(identity["id"]) if isinstance(identity.get("id"), str) else None,
                          "storageVersion": identity.get("version") if isinstance(identity.get("version"), int) else None,
                          "projectFolders": len(projects)},
            "databases": inventories,
            "files": {label: {private_id(label, name): info for name, info in files.items()} for label, files in
                      (("workspace", workspace_files), ("executor", executor_files))},
            "capacityBytes": {**budget, "estimatedPeak": sum(budget.values()), "free": shutil.disk_usage(out.parent).free},
            "gaps": len(gaps_list),
        }
        publish(out, (report, gaps_list))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as error:
        raise SystemExit(f"Inventory aborted: {type(error).__name__}. Inspect source availability, permissions and integrity.") from None

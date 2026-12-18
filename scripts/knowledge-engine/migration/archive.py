#!/usr/bin/env python3
"""Capture and verify a private migration archive of a Mesa workspace."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import time

from inventory import SECRET_FILES, consistent_snapshot, digest_file, file_stat, read_regular

DATABASES = {
    "workspace": "_shared/knowledge/series.sqlite",
    "executor": "tasks.sqlite",
}


def json_bytes(data):
    return (json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def atomic_json(file, data):
    if file.exists():
        raise FileExistsError("Manifest already exists")
    with tempfile.NamedTemporaryFile(dir=file.parent, prefix=".manifest-", delete=False) as stream:
        staging = Path(stream.name)
        stream.write(json_bytes(data))
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.link(staging, file)
    finally:
        staging.unlink()
    sync_dir(file.parent)


def sync_dir(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def safe_archive(directory, *, create=False):
    if create:
        directory.mkdir(mode=0o700, exist_ok=True)
    mode = directory.lstat().st_mode
    if not stat.S_ISDIR(mode) or mode & 0o077:
        raise ValueError("Use a private archive directory with mode 0700")
    return directory


def capture(file, objects):
    before = file_stat(file)
    if before is None:
        raise FileNotFoundError("File disappeared during capture")
    with tempfile.NamedTemporaryFile(dir=objects, prefix=".pending-", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            digest = hashlib.sha256()
            size = 0
            with read_regular(file, before) as source:
                for data in iter(lambda: source.read(1024 * 1024), b""):
                    stream.write(data)
                    digest.update(data)
                    size += len(data)
            stream.flush()
            os.fsync(stream.fileno())
            if size != before[2] or before != file_stat(file):
                raise ValueError("A source file changed during capture")
            key = digest.hexdigest()
            target = objects / key
            try:
                os.link(temporary, target)
                sync_dir(objects)
            except FileExistsError:
                if digest_file(target) != key:
                    raise ValueError("The archive already contains a corrupt object")
        finally:
            temporary.unlink()
    return {"sha256": key, "bytes": size}


def entries(root, scope):
    def fail(error):
        raise error
    for parent, folders, files in os.walk(root, followlinks=False, onerror=fail):
        directory = Path(parent)
        folders.sort()
        files.sort()
        for folder in folders[:]:
            path = directory / folder
            if path.is_symlink():
                folders.remove(folder)
                yield path
        for file in files:
            path = directory / file
            key = path.relative_to(root).as_posix()
            if file in SECRET_FILES or key == DATABASES[scope] or any(
                key == DATABASES[scope] + suffix for suffix in ("-wal", "-shm", "-journal")
            ):
                continue
            yield path


def record_tree(root, scope, objects):
    records = {}
    for file in entries(root, scope):
        relative = file.relative_to(root).as_posix()
        kind = file.lstat().st_mode
        if stat.S_ISLNK(kind):
            link = os.readlink(file)
            resolved = (file.parent / link).resolve()
            if resolved.is_relative_to(root):
                records[relative] = {"kind": "internalLink", "to": resolved.relative_to(root).as_posix()}
            else:
                records[relative] = {"kind": "externalLink", "disposition": "manual review before restoring"}
        elif stat.S_ISREG(kind):
            records[relative] = {"kind": "file", **capture(file, objects)}
        else:
            records[relative] = {"kind": "special", "disposition": "manual review before restoring"}
    return records


def build_archive(workspace, executor, out):
    if out.is_symlink():
        raise ValueError("Archive destination cannot be a symlink")
    out = out.resolve()
    roots = {"workspace": workspace.resolve(strict=True), "executor": executor.resolve(strict=True)}
    if any(out.is_relative_to(root) or root.is_relative_to(out) for root in roots.values()):
        raise ValueError("Archive and source roots must be disjoint")
    if not all(root.is_dir() for root in roots.values()) or any(
        roots[a].is_relative_to(roots[b]) for a, b in (("workspace", "executor"), ("executor", "workspace"))
    ):
        raise ValueError("Source roots must be separate directories")
    begin = time.time_ns()
    safe_archive(out, create=True)
    manifest = out / "manifest.json"
    if manifest.exists():
        verify_archive(out)
        with manifest.open() as stream:
            previous = json.load(stream)
        if previous.get("sources") != {name:str(root) for name, root in roots.items()}:
            raise ValueError("Use a new archive for a different source")
        return
    objects = safe_archive(out / "objects", create=True)
    state = out / "run.json"
    sources = {name: str(root) for name, root in roots.items()}
    if state.exists():
        with state.open() as stream:
            if json.load(stream) != {"format": 1, "sources": sources}:
                raise ValueError("Cannot combine a pending run with a different source")
    else:
        atomic_json(state, {"format": 1, "sources": sources})
    all_files, databases = {}, {}
    with tempfile.TemporaryDirectory(dir=out, prefix=".sqlite-") as temporary:
        for label, root in roots.items():
            db = root / DATABASES[label]
            if not db.resolve().is_relative_to(root):
                raise ValueError("Database path escapes source root")
            copy = Path(temporary, label + ".sqlite")
            stats = consistent_snapshot(db, copy)
            if stats["foreignKeyViolations"]:
                raise ValueError("SQLite snapshot has foreign key violations")
            databases[label] = {**capture(copy, objects), "path": DATABASES[label], "statistics": stats}
            all_files[label] = record_tree(root, label, objects)
    manifest_data = {
        "format": 1,
        "sources": sources,
        "captureStartedNs": begin,
        "captureEndedNs": time.time_ns(),
        "crossStoreAtomic": False,
        "executionPolicy": "archive-only",
        "credentialKey": "requires separate controlled custody",
        "databases": databases,
        "files": all_files,
    }
    verify_data(manifest_data, objects)
    atomic_json(manifest, manifest_data)


def verify_data(data, objects):
    if data.get("format") != 1 or data.get("executionPolicy") != "archive-only":
        raise ValueError("Archive protocol is invalid")
    if set(data["databases"]) != DATABASES.keys() or set(data["files"]) != DATABASES.keys():
        raise ValueError("Archive domain set is invalid")
    wanted = {}
    for label, database_record in data["databases"].items():
        if database_record["path"] != DATABASES[label]:
            raise ValueError("Database archive path is invalid")
        wanted[database_record["sha256"]] = database_record["bytes"]
    for files in data["files"].values():
        for relative, record in files.items():
            path = Path(relative)
            if path.is_absolute() or relative in {"", "."} or ".." in path.parts:
                raise ValueError("Archived path is invalid")
            if record["kind"] == "file":
                key, length = record["sha256"], record["bytes"]
                if key in wanted and wanted[key] != length:
                    raise ValueError("Object length claims disagree")
                wanted[key] = length
    for key, size in wanted.items():
        if len(key) != 64 or any(c not in "0123456789abcdef" for c in key) or type(size) is not int or size < 0:
            raise ValueError("Invalid archive object descriptor")
        obj = objects / key
        if (info := file_stat(obj)) is None or info[2] != size or digest_file(obj) != key:
            raise ValueError("Missing or corrupt archive object")
    return {"objects": len(wanted), "objectBytes": sum(wanted.values()), "databaseCount": len(data["databases"]),
            "fileAndLinkRecords": sum(len(files) for files in data["files"].values())}


def verify_archive(out):
    out = safe_archive(out)
    objects = safe_archive(out / "objects")
    with read_regular(out / "manifest.json") as stream:
        manifest = json.load(stream)
    return verify_data(manifest, objects)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(required=True, dest="mode")
    snapshot = modes.add_parser("snapshot")
    snapshot.add_argument("workspace", type=Path)
    snapshot.add_argument("--executor", type=Path, required=True)
    snapshot.add_argument("--out", type=Path, required=True)
    verify = modes.add_parser("verify")
    verify.add_argument("archive", type=Path)
    args = parser.parse_args()
    if args.mode == "snapshot":
        build_archive(args.workspace, args.executor, args.out)
        archive = args.out
    else:
        archive = args.archive
    result = verify_archive(archive)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, RuntimeError) as error:
        raise SystemExit(f"Archive aborted: {type(error).__name__}. Verify sources, permissions and archive integrity.") from None

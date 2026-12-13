"""Update an already-restored application's code from the adjacent release manifest."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import tempfile


SOURCE = Path(__file__).resolve().parents[1]
MANIFEST = Path(__file__).with_name("application-files.json")


def digest(data):
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()


def project_file(root, name):
    path = root / name
    if path.resolve() != path or not path.resolve().is_relative_to(root):
        raise ValueError(f"Unexpected path or junction: {name}")
    return path


def read_hash(path):
    return digest(path.read_bytes()) if path.exists() else None


def atomic_copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as handle:
        temp = Path(handle.name)
    try:
        shutil.copy2(source, temp)
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def update_lock(root):
    # The OS releases the advisory lock if the updater exits unexpectedly.
    with (root.parent / ('.' + root.name + '-application-update.lock')).open('a+b') as lock:
        lock.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', required=True, type=Path)
    parser.add_argument('--apply', action='store_true', help='apply after stopping the target service')
    parser.add_argument('--port', type=int, default=8789)
    args = parser.parse_args()
    root = args.project.resolve()
    if root == SOURCE or not (root / 'job_collector_ui/backend/run.py').is_file():
        parser.error('Select the restored project directory, separate from this release checkout')
    if args.apply:
        with update_lock(root):
            update(root, args, parser)
    else:
        update(root, args, parser)


def update(root, args, parser):
    rows = json.loads(MANIFEST.read_text(encoding='utf-8'))
    changes, conflicts = [], []
    for row in rows:
        name = row['file']
        source = project_file(SOURCE, name)
        target = project_file(root, name)
        actual = read_hash(target)
        if read_hash(source) != row['sha256']:
            parser.error(f'Release checkout differs from manifest: {name}')
        if actual == row['sha256']:
            continue
        if actual not in row['previous']:
            conflicts.append(name)
        else:
            changes.append((name, actual, row['sha256']))
    if conflicts:
        parser.error('Unexpected target files; review before updating: ' + ', '.join(conflicts))
    print(f'{len(rows)} application files checked; {len(changes)} to update.')
    if not args.apply or not changes:
        return
    with socket.socket() as check:
        if check.connect_ex(('127.0.0.1', args.port)) == 0:
            parser.error(f'Stop the target service on port {args.port} first')
    backup = Path(tempfile.mkdtemp(prefix='app-before-update-', dir=root.parent))
    changed = []
    print(f'Backup: {backup}')
    try:
        for name, previous, _ in changes:
            target = project_file(root, name)
            if read_hash(target) != previous:
                raise RuntimeError(f'Target changed during preflight: {name}')
            if previous is not None:
                atomic_copy(target, backup / name)
        (backup / 'changes.json').write_text(json.dumps(changes, indent=2), encoding='utf-8')
        for name, previous, expected in changes:
            target = project_file(root, name)
            if read_hash(target) != previous:
                raise RuntimeError(f'Target changed during update: {name}')
            atomic_copy(project_file(SOURCE, name), target)
            changed.append((name, previous))
            if read_hash(target) != expected:
                raise RuntimeError(f'Written file failed verification: {name}')
    except BaseException:
        for name, previous in reversed(changed):
            target = project_file(root, name)
            if previous is None:
                target.unlink(missing_ok=True)
            else:
                atomic_copy(backup / name, target)
        raise
    print(f'{len(changed)} files installed and verified.')


if __name__ == '__main__':
    main()

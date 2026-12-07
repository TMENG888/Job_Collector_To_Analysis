"""Read-only SQLite export and verified Hadoop ADS publication. No third-party deps."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import uuid
from datetime import datetime, timezone
from jd_dedup import enabled as dedup_enabled, group_key as jd_group, flush as flush_dedup

VERSION = 'sqlite-hadoop-bridge-v1'
RESERVE = 512 * 1024 ** 2


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def stamp():
    return datetime.now(timezone.utc).isoformat()


def digest(file):
    h = hashlib.sha256()
    with Path(file).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def readonly(file):
    db = sqlite3.connect(Path(file).resolve().as_uri() + '?mode=ro', uri=True, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA temp_store=MEMORY')
    return db


def room(path, required=RESERVE):
    if shutil.disk_usage(path).free < required:
        raise RuntimeError('配置的数据盘空间不足，未改存C盘，未切换应用数据批次：' + str(Path(path).anchor))


def rows(file):
    opener = gzip.open if str(file).endswith('.gz') else open
    with opener(file, 'rt', encoding='utf-8') as stream:
        for line in stream:
            if line.strip():
                yield json.loads(line)


def write_rows(directory, name, records):
    target = directory / (name + '.jsonl.gz')
    count = 0
    with gzip.open(target, 'wt', encoding='utf-8', newline='\n', compresslevel=5) as stream:
        for record in records:
            stream.write(dumps(dict(record)) + '\n')
            count += 1
            if count % 10000 == 0:
                room(directory)
    return {'file': target.name, 'rows': count, 'bytes': target.stat().st_size, 'sha256': digest(target)}


def check_job(row):
    raw = row['raw']
    if hashlib.sha256(raw.encode('utf-8')).hexdigest() != row['content_hash']:
        raise ValueError('岗位正文哈希不一致：' + row['job_key'])
    obj = json.loads(raw)
    identity = 'K' + hashlib.sha256(dumps([row['platform'], row['job_id']]).encode('utf-8')).hexdigest()[:24]
    if identity != row['job_key'] or obj.get('platform') != row['platform'] or str(obj.get('job_id')) != row['job_id']:
        raise ValueError('岗位身份不一致：' + row['job_key'])


def export_sqlite(source, directory):
    directory = Path(directory).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    db = readonly(source)
    try:
        db.execute('BEGIN')  # One WAL-aware consistent read transaction across all tables.
        revision = db.execute("SELECT value FROM metadata WHERE key='revision'").fetchone()[0]
        size = db.execute('SELECT COALESCE(SUM(length(CAST(raw AS BLOB))),0) FROM jobs').fetchone()[0]
        room(directory, RESERVE + size // 2)
        batch_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ-') + uuid.uuid4().hex[:12]
        batch = directory / batch_id
        batch.mkdir()
        files = {}
        def checked_jobs():
            for row in db.execute('SELECT * FROM jobs ORDER BY job_key'):
                check_job(row)
                yield row
        files['jobs'] = write_rows(batch, 'jobs', checked_jobs())
        for table, order in [('tasks', 'task_id'), ('memberships', 'task_id,job_key'), ('labels', 'label_id')]:
            files[table] = write_rows(batch, table, db.execute('SELECT * FROM ' + table + ' ORDER BY ' + order))
        platform_counts = dict(db.execute('SELECT platform,COUNT(*) FROM jobs GROUP BY platform'))
        active = db.execute('SELECT COUNT(*) FROM jobs WHERE job_key IN (SELECT m.job_key FROM memberships m JOIN tasks t ON m.task_id=t.task_id WHERE t.archived=0)').fetchone()[0]
        manifest = {'version': VERSION, 'batch_id': batch_id, 'created_at': stamp(), 'source': str(Path(source).resolve()),
                    'source_revision': revision, 'source_bytes': Path(source).stat().st_size, 'source_logical_job_bytes': size,
                    'active_jobs': active, 'platform_counts': platform_counts, 'files': files,
                    'exclusions': ['historical report/snapshot blobs', 'credentials', 'browser profiles', 'private resumes'],
                    'history_policy': 'current job versions only; historical source database remains unchanged'}
        (batch / 'manifest.json').write_text(dumps(manifest), encoding='utf-8')
        verify_batch(batch)
        return {'batch': str(batch), 'manifest': manifest}
    finally:
        db.close()


def verify_batch(batch):
    batch = Path(batch)
    manifest = json.loads((batch / 'manifest.json').read_text(encoding='utf-8'))
    if manifest['version'] != VERSION:
        raise ValueError('不支持的迁移清单版本')
    for name, info in manifest['files'].items():
        file = batch / info['file']
        if file.parent.resolve() != batch.resolve() or digest(file) != info['sha256']:
            raise ValueError('批次文件摘要不一致：' + name)
        count = 0
        for row in rows(file):
            if name == 'jobs':
                check_job(row)
            count += 1
        if count != info['rows']:
            raise ValueError('批次行数不一致：' + name)
    return manifest


def publish_ads(batch, ads_directory, target):
    """Import only verified Spark output; update data + active batch in one transaction."""
    batch, ads_directory, target = Path(batch), Path(ads_directory), Path(target)
    manifest = verify_batch(batch)
    success = ads_directory / '_SUCCESS'
    if not success.exists():
        raise ValueError('Spark ADS尚未成功，不能发布')
    parts = sorted(ads_directory.glob('part-*.json*'))
    if not parts:
        raise ValueError('ADS没有岗位文件')
    metrics = json.loads((ads_directory.parent / 'metrics.json').read_text(encoding='utf-8'))
    if metrics.get('batch_id') != manifest['batch_id'] or metrics.get('jobs') != manifest['files']['jobs']['rows'] or metrics.get('rejected') != 0:
        raise ValueError('Spark结果与来源清单不一致')
    room(target.parent, RESERVE + manifest['source_logical_job_bytes'] * 2 + 128 * 1024 ** 2)
    db = sqlite3.connect(target, timeout=60)
    db.row_factory = sqlite3.Row
    try:
        db.execute('PRAGMA busy_timeout=60000')
        db.execute('PRAGMA temp_store=MEMORY')
        db.execute('CREATE TABLE IF NOT EXISTS hadoop_batches(batch_id TEXT PRIMARY KEY,source_revision TEXT NOT NULL,manifest_hash TEXT NOT NULL,published_at TEXT NOT NULL,data TEXT NOT NULL)')
        old = db.execute('SELECT data,manifest_hash FROM hadoop_batches WHERE batch_id=?', (manifest['batch_id'],)).fetchone()
        manifest_hash = digest(batch / 'manifest.json')
        if old:
            if old['manifest_hash'] != manifest_hash:
                raise ValueError('已发布批次清单发生变化')
            return {**json.loads(old['data']), 'reused': True}
        db.execute('CREATE TEMP TABLE incoming_keys(job_key TEXT PRIMARY KEY,content_hash TEXT NOT NULL)')
        db.execute('BEGIN IMMEDIATE')
        dedup = dedup_enabled(db)
        job_table = 'jd_source_jobs' if dedup else 'jobs'
        member_table = 'jd_source_memberships' if dedup else 'memberships'
        result = {'batch_id': manifest['batch_id'], 'source_revision': manifest['source_revision'], 'published_at': stamp(),
                  'inserted': 0, 'updated': 0, 'unchanged': 0, 'kept_newer': 0, 'jobs': 0, 'reused': False}
        for part in parts:
            for item in rows(part):
                check_job(item)
                db.execute('INSERT INTO incoming_keys VALUES(?,?)', (item['job_key'], item['content_hash']))
                old = db.execute('SELECT content_hash,updated_at FROM ' + job_table + ' WHERE job_key=?', (item['job_key'],)).fetchone()
                if old and old['content_hash'] == item['content_hash']:
                    result['unchanged'] += 1
                elif old and old['updated_at'] > item['updated_at']:
                    result['kept_newer'] += 1
                else:
                    values = tuple(item[k] for k in ['job_key','platform','job_id','content_hash','raw','observation','updated_at'])
                    if dedup:
                        values += (jd_group(item['job_key'], item['raw']),)
                    db.execute('INSERT INTO ' + job_table + ' VALUES(' + ','.join('?' for _ in values) + ') ON CONFLICT(job_key) DO UPDATE SET content_hash=excluded.content_hash,raw=excluded.raw,observation=excluded.observation,updated_at=excluded.updated_at' + (',group_key=excluded.group_key' if dedup else ''), values)
                    db.execute('INSERT OR IGNORE INTO job_versions VALUES(?,?,?,?)', (item['job_key'],item['content_hash'],item['raw'],item['updated_at']))
                    result['updated' if old else 'inserted'] += 1
                result['jobs'] += 1
                if result['jobs'] % 5000 == 0:
                    room(target.parent)
        if result['jobs'] != manifest['files']['jobs']['rows']:
            raise ValueError('ADS岗位总数与清单不同')
        # A keyed digest comparison detects missing or substituted rows even when counts match.
        for row in rows(batch / manifest['files']['jobs']['file']):
            incoming = db.execute('SELECT content_hash FROM incoming_keys WHERE job_key=?', (row['job_key'],)).fetchone()
            if not incoming or incoming[0] != row['content_hash']:
                raise ValueError('ADS改变了来源身份或正文版本')
        for row in rows(batch / manifest['files']['tasks']['file']):
            old = db.execute('SELECT label,output_dir FROM tasks WHERE task_id=?', (row['task_id'],)).fetchone()
            if old and old['label'] != row['label']:
                raise ValueError('任务ID与现有应用任务冲突')
            db.execute('INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET label=excluded.label,archived=excluded.archived', tuple(row[k] for k in ['task_id','label','archived','output_dir']))
        for row in rows(batch / manifest['files']['memberships']['file']):
            if not db.execute('SELECT 1 FROM ' + job_table + ' WHERE job_key=?', (row['job_key'],)).fetchone():
                raise ValueError('来源关系引用不存在的岗位')
            db.execute('INSERT INTO ' + member_table + ' VALUES(?,?,?) ON CONFLICT(task_id,job_key) DO UPDATE SET source=excluded.source WHERE source<>excluded.source', tuple(row[k] for k in ['task_id','job_key','source']))
        for row in rows(batch / manifest['files']['labels']['file']):
            db.execute('INSERT INTO labels VALUES(?,?,?,?,?) ON CONFLICT(label_id) DO NOTHING', tuple(row[k] for k in ['label_id','job_key','content_hash','state','data']))
        flush_dedup(db)
        db.execute("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")
        db.execute('INSERT INTO hadoop_batches VALUES(?,?,?,?,?)', (manifest['batch_id'],manifest['source_revision'],manifest_hash,result['published_at'],dumps(result)))
        db.execute("INSERT OR REPLACE INTO metadata VALUES('hadoop_active_batch',?)", (manifest['batch_id'],))
        db.commit()
        db.execute('PRAGMA wal_checkpoint(PASSIVE)')
        return result
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='command', required=True)
    exp = commands.add_parser('export'); exp.add_argument('--source', required=True); exp.add_argument('--directory', required=True)
    ver = commands.add_parser('verify'); ver.add_argument('--batch', required=True)
    pub = commands.add_parser('publish'); pub.add_argument('--batch', required=True); pub.add_argument('--ads', required=True); pub.add_argument('--target', required=True)
    args = parser.parse_args()
    if args.command == 'export': result = export_sqlite(args.source, args.directory)
    elif args.command == 'verify': result = verify_batch(args.batch)
    else: result = publish_ads(args.batch, args.ads, args.target)
    print(dumps(result), flush=True)


if __name__ == '__main__':
    main()

import hashlib
import json
import sqlite3
from pathlib import Path

def enabled(db):
    row = db.execute("SELECT value FROM metadata WHERE key='jd_exact_dedup'").fetchone()
    return bool(row and row[0] == 'v1')

def group_key(key, raw):
    body = str(json.loads(raw).get('job_description') or '')
    return 'JD:' + hashlib.sha256(body.encode('utf-8')).hexdigest() if body.strip() else 'KEY:' + key

def flush(db):
    if not enabled(db) or not db.execute('SELECT 1 FROM jd_dirty LIMIT 1').fetchone():
        return
    # executescript commits an active transaction in Python; execute complete
    # statements separately so publication and canonical projection are atomic.
    statement = ''
    for line in Path(__file__).with_name('jd_dedup_flush.sql').read_text(encoding='utf-8').splitlines(True):
        statement += line
        if sqlite3.complete_statement(statement):
            db.execute(statement)
            statement = ''
    if statement.strip():
        raise ValueError('Incomplete dedup SQL')

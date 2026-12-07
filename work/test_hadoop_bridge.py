import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('hadoop_bridge', Path(__file__).with_name('hadoop_bridge.py'))
bridge = importlib.util.module_from_spec(spec); spec.loader.exec_module(bridge)
SCHEMA = '''CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT); INSERT INTO metadata VALUES('revision','7');
CREATE TABLE jobs(job_key TEXT PRIMARY KEY,platform TEXT,job_id TEXT,content_hash TEXT,raw TEXT,observation TEXT,updated_at TEXT,UNIQUE(platform,job_id));
CREATE TABLE job_versions(job_key TEXT,content_hash TEXT,raw TEXT,created_at TEXT,PRIMARY KEY(job_key,content_hash));
CREATE TABLE tasks(task_id TEXT PRIMARY KEY,label TEXT,archived INTEGER,output_dir TEXT);
CREATE TABLE memberships(task_id TEXT,job_key TEXT,source TEXT,PRIMARY KEY(task_id,job_key));
CREATE TABLE labels(label_id TEXT PRIMARY KEY,job_key TEXT,content_hash TEXT,state TEXT,data TEXT);'''


class BridgeTests(unittest.TestCase):
    def setUp(self):
        base = Path('E:/Codex/temp/20261122-hadoop-bridge'); base.mkdir(parents=True,exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base); self.root=Path(self.temp.name)
        self.source=self.root/'source.sqlite'; self.target=self.root/'target.sqlite'
        self.row={'platform':'测试平台','job_id':'001','job_name':'智能体开发','salary':'150-200元/天','job_description':'负责智能体应用的开发、测试和上线部署，熟悉Python和RAG。'}
        raw=bridge.dumps(self.row); key='K'+hashlib.sha256(bridge.dumps(['测试平台','001']).encode()).hexdigest()[:24]
        self.job={'job_key':key,'platform':'测试平台','job_id':'001','content_hash':hashlib.sha256(raw.encode()).hexdigest(),'raw':raw,'observation':'{}','updated_at':'2026-11-22T00:00:00Z'}
        for file in [self.source,self.target]:
            db=sqlite3.connect(file);db.executescript(SCHEMA);db.close()
        db=sqlite3.connect(self.source);db.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',tuple(self.job.values()));db.execute('INSERT INTO tasks VALUES(?,?,?,?)',('t','目标岗位',0,'old-source'))
        db.execute('INSERT INTO memberships VALUES(?,?,?)',('t',key,'sqlite-source'));db.execute('INSERT INTO labels VALUES(?,?,?,?,?)',('l',key,self.job['content_hash'],'approved','{}'));db.commit();db.close()
        self.export=bridge.export_sqlite(self.source,self.root/'batches');self.batch=Path(self.export['batch'])
        self.ads=self.root/'ads';self.ads.mkdir();(self.ads/'_SUCCESS').touch()
        (self.ads/'part-0000.json').write_text(bridge.dumps(self.job)+'\n',encoding='utf8')
        (self.root/'metrics.json').write_text(bridge.dumps({'batch_id':self.export['manifest']['batch_id'],'jobs':1,'rejected':0}),encoding='utf8')

    def tearDown(self): self.temp.cleanup()

    def test_readonly_export_and_idempotent_publish(self):
        before=bridge.digest(self.source);result=bridge.publish_ads(self.batch,self.ads,self.target)
        self.assertEqual(result['inserted'],1);self.assertEqual(bridge.digest(self.source),before)
        self.assertTrue(bridge.publish_ads(self.batch,self.ads,self.target)['reused'])
        db=sqlite3.connect(self.target);self.assertEqual(db.execute('SELECT count(*) FROM labels').fetchone()[0],1);self.assertEqual(db.execute("SELECT value FROM metadata WHERE key='revision'").fetchone()[0],'8');db.close()

    def test_missing_success_and_corrupt_files_cannot_publish(self):
        (self.ads/'_SUCCESS').unlink()
        with self.assertRaisesRegex(ValueError,'尚未成功'):bridge.publish_ads(self.batch,self.ads,self.target)
        (self.batch/'jobs.jsonl.gz').write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError,'摘要'):bridge.verify_batch(self.batch)

    def test_wrong_ads_content_rolls_back_all_rows_and_pointer(self):
        changed={**self.job,'raw':self.job['raw']+' '}
        (self.ads/'part-0000.json').write_text(bridge.dumps(changed)+'\n',encoding='utf8')
        with self.assertRaisesRegex(ValueError,'哈希'):bridge.publish_ads(self.batch,self.ads,self.target)
        db=sqlite3.connect(self.target);self.assertEqual(db.execute('SELECT count(*) FROM jobs').fetchone()[0],0);self.assertIsNone(db.execute("SELECT value FROM metadata WHERE key='hadoop_active_batch'").fetchone());db.close()

    def test_newer_local_job_is_not_replaced_by_old_export(self):
        db=sqlite3.connect(self.target);row={**self.job,'updated_at':'2026-11-23T00:00:00Z','content_hash':'newer'};db.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',tuple(row.values()));db.commit();db.close()
        result=bridge.publish_ads(self.batch,self.ads,self.target);self.assertEqual(result['kept_newer'],1)

    def enable_dedup_target(self):
        db=sqlite3.connect(self.target)
        db.executescript(Path(__file__).with_name('jd_dedup_schema.sql').read_text(encoding='utf-8'))
        db.execute("INSERT INTO metadata VALUES('jd_exact_dedup','v1')")
        db.commit();db.close()

    def test_dedup_publication_preserves_existing_source_and_merges_same_body(self):
        self.enable_dedup_target()
        obj={**self.row,'job_id':'002','city':'深圳'};raw=bridge.dumps(obj)
        key='K'+hashlib.sha256(bridge.dumps(['测试平台','002']).encode()).hexdigest()[:24]
        db=sqlite3.connect(self.target)
        db.execute('INSERT INTO jd_source_jobs VALUES(?,?,?,?,?,?,?,?)',(key,'测试平台','002',hashlib.sha256(raw.encode()).hexdigest(),raw,'{}',bridge.stamp(),bridge.jd_group(key,raw)))
        bridge.flush_dedup(db);db.commit();db.close()
        bridge.publish_ads(self.batch,self.ads,self.target)
        db=sqlite3.connect(self.target)
        self.assertEqual(db.execute('SELECT count(*) FROM jobs').fetchone()[0],1)
        self.assertEqual(db.execute('SELECT count(*) FROM jd_source_jobs').fetchone()[0],2)
        self.assertEqual(db.execute('SELECT job_key FROM memberships').fetchone()[0],key)
        self.assertEqual(db.execute('SELECT job_key FROM labels').fetchone()[0],self.job['job_key'])
        db.close()

    def test_dedup_projection_and_sources_roll_back_with_failed_publication(self):
        self.enable_dedup_target()
        db=sqlite3.connect(self.target)
        db.executescript("CREATE TRIGGER fail_revision BEFORE UPDATE ON metadata BEGIN SELECT RAISE(ABORT,'test rollback'); END;")
        db.close()
        with self.assertRaisesRegex(sqlite3.IntegrityError,'test rollback'):
            bridge.publish_ads(self.batch,self.ads,self.target)
        db=sqlite3.connect(self.target)
        for table in ['jobs','jd_source_jobs','jd_aliases','memberships','jd_source_memberships']:
            self.assertEqual(db.execute('SELECT count(*) FROM '+table).fetchone()[0],0)
        db.close()


if __name__=='__main__': unittest.main()

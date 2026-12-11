import unittest,sys,tempfile,json,os
from pathlib import Path
from datetime import datetime
from background_process_owner import worker_owner_alive,worker_lock_record

class WorkerOwnerTests(unittest.TestCase):
 def test_recycled_legacy_pid(self):
  owner={'pid':42,'created_at':'2026-12-10T10:13:25Z'}
  start=datetime.fromisoformat(owner['created_at'].replace('Z','+00:00')).timestamp()*1000
  self.assertFalse(worker_owner_alive(owner,lambda _:dict(state='alive',startedAtMs=start+60000)))
  self.assertTrue(worker_owner_alive(owner,lambda _:dict(state='alive',startedAtMs=start-60000)))
 def test_incarnation_and_conservative_unknown(self):
  owner={'pid':42,'process_start_ms':100000}
  self.assertTrue(worker_owner_alive(owner,lambda _:dict(state='alive',startedAtMs=100000)))
  for start in [90000,110000]:self.assertFalse(worker_owner_alive(owner,lambda _:dict(state='alive',startedAtMs=start)))
  self.assertTrue(worker_owner_alive(owner,lambda _:dict(state='unknown')))
  self.assertTrue(worker_owner_alive({'pid':42,'created_at':'bad'},lambda _:dict(state='alive',startedAtMs=1)))
  self.assertFalse(worker_owner_alive(owner,lambda _:dict(state='dead')))
 @unittest.skipUnless(os.name=='nt','Windows process-incarnation integration')
 def test_recovery_retains_checkpoint_and_never_kills_reused_pid(self):
  from job_textcnn_background import acquire
  root=Path('E:/Codex/temp/2026-12-11-vector-worker-recovery');root.mkdir(parents=True,exist_ok=True)
  with tempfile.TemporaryDirectory(dir=root) as name:
   d=Path(name);checkpoint=d/'checkpoint';checkpoint.write_bytes(b'completed-data')
   record=worker_lock_record();self.assertTrue(worker_owner_alive(record))
   (d/'worker.lock').write_text(json.dumps({'pid':os.getpid(),'created_at':'2000-01-01T00:00:00Z'}))
   lock=acquire(d);self.assertIsNotNone(lock);self.assertIsNone(acquire(d))
   self.assertTrue(worker_owner_alive(json.loads(lock.read_text('utf-8'))))
   self.assertEqual(checkpoint.read_bytes(),b'completed-data')
   lock.unlink()
if __name__=='__main__':unittest.main()

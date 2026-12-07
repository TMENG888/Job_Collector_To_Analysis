"""Resumable single-writer compressed TextCNN store. Source DB is always read-only."""
import json,sqlite3,time,zlib,hashlib,os,sys,argparse,signal,shutil
from pathlib import Path
from job_textcnn_worker import Extractor,identity,VERSION
from concurrent.futures import ProcessPoolExecutor
_pool_model=None
def initialize_model(directory,threads,batch_size):
 global _pool_model
 _pool_model=Extractor(directory,threads,batch_size)
def extract_batch(docs):return _pool_model.extract(docs)
class ParallelExtractor:
 def __init__(self,directory,threads,batch_size,workers):
  self.workers=workers;self.pool=ProcessPoolExecutor(max_workers=workers,initializer=initialize_model,initargs=(directory,threads,batch_size))
 def extract(self,docs):
  size=max(1,(len(docs)+self.workers-1)//self.workers)
  return [r for result in self.pool.map(extract_batch,[docs[i:i+size] for i in range(0,len(docs),size)]) for r in result]
 def close(self):self.pool.shutdown(wait=True)

def now():return time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
def sha(s):return hashlib.sha256(s.encode('utf-8')).hexdigest()
def pack(v):return zlib.compress(json.dumps(v,ensure_ascii=False,separators=(',',':')).encode('utf-8'),3)
def unpack(v):return json.loads(zlib.decompress(v))
def atomic(path,value):
 tmp=path.with_suffix(path.suffix+'.tmp');tmp.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(tmp,path)
class Store:
 def __init__(self,file,signature):
  self.db=sqlite3.connect(file,timeout=15);self.db.execute('PRAGMA journal_mode=WAL');self.db.execute('PRAGMA synchronous=NORMAL');self.db.execute('PRAGMA busy_timeout=15000')
  self.db.executescript('''CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents(source_hash TEXT PRIMARY KEY,body_hash TEXT NOT NULL,input BLOB NOT NULL,status TEXT NOT NULL,profile BLOB,error TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at TEXT);
CREATE INDEX IF NOT EXISTS document_queue ON documents(status);
CREATE TABLE IF NOT EXISTS jobs(job_key TEXT PRIMARY KEY,content_hash TEXT NOT NULL,source_hash TEXT NOT NULL,body_hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_source ON jobs(source_hash);''')
  old=self.get('identity')
  if old and old!=signature:raise ValueError('Model changed: use a separate extraction directory')
  self.set('identity',signature);self.set('version',VERSION);self.db.execute("UPDATE documents SET status='pending' WHERE status='processing'");self.db.commit()
 def get(self,key):
  r=self.db.execute('SELECT value FROM metadata WHERE key=?',(key,)).fetchone();return r[0] if r else None
 def set(self,key,value):self.db.execute('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',(key,str(value)))
 def ingest(self,rows):
  with self.db:
   for key,ch,raw in rows:
    old=self.db.execute('SELECT content_hash FROM jobs WHERE job_key=?',(key,)).fetchone()
    if old and old[0]==ch:continue
    try:
     r=json.loads(raw);text=str(r.get('job_description') or r.get('岗位描述') or '');title=str(r.get('job_name') or r.get('岗位名称') or '');body_hash=sha(text);source_hash=sha(title+'\0'+text)
     status='pending' if text.strip() else 'empty_source';error=None
    except Exception as e:title='';text='';body_hash=sha('');source_hash=sha('invalid:'+key+ch);status='failed';error=str(e)
    self.db.execute('INSERT OR IGNORE INTO documents(source_hash,body_hash,input,status,error,updated_at) VALUES(?,?,?,?,?,?)',(source_hash,body_hash,pack({'title':title,'text':text}),status,error,now()))
    self.db.execute('INSERT INTO jobs VALUES(?,?,?,?) ON CONFLICT(job_key) DO UPDATE SET content_hash=excluded.content_hash,source_hash=excluded.source_hash,body_hash=excluded.body_hash',(key,ch,source_hash,body_hash))
 def scan(self,source_file):
  source=sqlite3.connect(Path(source_file).as_uri()+'?mode=ro',uri=True,timeout=15);source.execute('PRAGMA busy_timeout=15000')
  existing=dict(self.db.execute('SELECT job_key,content_hash FROM jobs'));seen=set();batch=[]
  try:
   for key,ch in source.execute('SELECT job_key,content_hash FROM jobs ORDER BY job_key'):
    seen.add(key)
    if existing.get(key)==ch:continue
    r=source.execute('SELECT raw FROM jobs WHERE job_key=? AND content_hash=?',(key,ch)).fetchone()
    if r:batch.append((key,ch,r[0]))
    if len(batch)>=1000:self.ingest(batch);batch=[]
   self.ingest(batch)
   with self.db:
    for key in existing.keys()-seen:self.db.execute('DELETE FROM jobs WHERE job_key=?',(key,))
    self.set('last_scan_at',now());self.set('source_total',len(seen));self.set('scan_count',int(self.get('scan_count') or 0)+1)
    if not self.get('initial_total'):self.set('initial_total',len(seen));self.set('initial_documents',self.db.execute('SELECT count(*) FROM documents').fetchone()[0])
  finally:source.close()
 def claim(self,limit):
  rows=self.db.execute("SELECT source_hash,input FROM documents WHERE status='pending' OR (status='failed' AND attempts<3) ORDER BY rowid LIMIT ?",(limit,)).fetchall()
  with self.db:self.db.executemany("UPDATE documents SET status='processing',attempts=attempts+1 WHERE source_hash=?",[(r[0],) for r in rows])
  return [{'key':key,**unpack(value)} for key,value in rows]
 def save(self,rows):
  with self.db:
   for r in rows:
    if r.get('error'):self.db.execute("UPDATE documents SET status='failed',error=?,updated_at=? WHERE source_hash=?",(r['error'],now(),r['key']));continue
    p=r['profile'];ready=any(p[k] for k in ['skills','tasks','education'])
    self.db.execute('UPDATE documents SET status=?,profile=?,error=NULL,updated_at=? WHERE source_hash=?',('ready' if ready else 'empty',pack(p),now(),r['key']))
 def status(self):
  docs=dict(self.db.execute('SELECT status,count(*) FROM documents GROUP BY status'));jobs=dict(self.db.execute('SELECT d.status,count(*) FROM jobs j JOIN documents d USING(source_hash) GROUP BY d.status'))
  return {'version':VERSION,'engine':VERSION,'identity':self.get('identity'),'total':sum(jobs.values()),'source_total':int(self.get('source_total') or 0),'initial_total':int(self.get('initial_total') or 0),'initial_documents':int(self.get('initial_documents') or 0),'jobs':jobs,'unique_documents':docs,'last_scan_at':self.get('last_scan_at'),'scan_count':int(self.get('scan_count') or 0),'errors':[dict(zip(['source_hash','error','attempts'],r)) for r in self.db.execute("SELECT source_hash,error,attempts FROM documents WHERE status='failed' LIMIT 10")],'completed_at':self.get('completed_at')}

def acquire(directory):
 lock=directory/'worker.lock'
 for _ in range(2):
  try:
   with lock.open('x',encoding='utf-8') as f:json.dump({'pid':os.getpid(),'created_at':now()},f)
   return lock
  except FileExistsError:
   owner=json.loads(lock.read_text('utf-8'))
   # Windows os.kill(pid,0) can terminate processes: use a non-mutating kernel query.
   if os.name=='nt':
    import ctypes
    k=ctypes.WinDLL('kernel32',use_last_error=True);k.OpenProcess.restype=ctypes.c_void_p;k.CloseHandle.argtypes=[ctypes.c_void_p]
    handle=k.OpenProcess(0x1000,False,int(owner['pid']))
    if handle:k.CloseHandle(handle);return None
    if ctypes.get_last_error()!=87:return None
   else:
    try:os.kill(owner['pid'],0);return None
    except ProcessLookupError:pass
   if json.loads(lock.read_text('utf-8'))==owner:lock.unlink()
 return None

def main():
 p=argparse.ArgumentParser();p.add_argument('--data-dir',required=True);p.add_argument('--once',action='store_true');a=p.parse_args();data=Path(a.data_dir)
 config_file=data/'job-uie-background.json';c=json.loads(config_file.read_text('utf-8-sig'))
 if not c.get('enabled',True) or c.get('engine')!=VERSION:return
 directory=Path(c['directory']);directory.mkdir(parents=True,exist_ok=True);lock=acquire(directory)
 if not lock:return
 source=json.loads((data/'knowledge-storage.json').read_text('utf-8-sig'))['database'];store=None;worker=None;started=time.time();count=0;stopping=False
 def stop(*_):
  nonlocal stopping
  stopping=True
 signal.signal(signal.SIGINT,stop);signal.signal(signal.SIGTERM,stop)
 def publish(state,error=None):
  s=store.status();elapsed=time.time()-started;pending=s['unique_documents'].get('pending',0)+s['unique_documents'].get('processing',0);rate=count/max(1,elapsed)
  atomic(directory/'status.json',{**s,'status':state,'error':error,'pid':os.getpid(),'threads':c.get('threads',4),'workers':c.get('workers',1),'inference_batch_size':c.get('inferenceBatchSize',256),'modelDir':c['modelDir'],'source_database':source,'heartbeat_at':now(),'run_started_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(started)),'elapsed_seconds':round(elapsed,2),'processed_this_run':count,'documents_per_second':round(rate,3),'estimated_remaining_seconds':round(pending/rate) if rate else None})
 try:
  signature=identity(c['modelDir']);store=Store(directory/'profiles.sqlite',signature);publish('scanning');store.scan(source);publish('loading_model');worker=ParallelExtractor(c['modelDir'],c.get('threads',4),c.get('inferenceBatchSize',256),c['workers']) if c.get('workers',1)>1 else Extractor(c['modelDir'],c.get('threads',4),c.get('inferenceBatchSize',256));last_scan=time.time();last_publish=0
  while not stopping:
   fresh=json.loads(config_file.read_text('utf-8-sig'))
   if not fresh.get('enabled',True) or any(fresh.get(k)!=c.get(k) for k in ['engine','modelDir','directory','threads','workers','inferenceBatchSize','batchSize']):break
   if (directory/'stop.request').exists():break
   if shutil.disk_usage(directory).free<256*1024**2:publish('blocked','提取盘可用空间不足256MiB，已保留断点');time.sleep(15);continue
   if time.time()-last_scan>=120:store.scan(source);last_scan=time.time()
   docs=store.claim(c.get('batchSize',128))
   if docs:
    try:rows=worker.extract(docs)
    except Exception:
     rows=[]
     for doc in docs:
      try:rows.extend(worker.extract([doc]))
      except Exception as e:rows.append({'key':doc['key'],'error':str(e)[:500]})
    store.save(rows);count+=len(rows)
    if time.time()-last_publish>=15:publish('extracting');last_publish=time.time()
   else:
    s=store.status();failed=s['unique_documents'].get('failed',0)
    if not failed and not store.get('completed_at'):
     with store.db:store.set('completed_at',now());store.set('initial_elapsed_seconds',round(time.time()-started,2))
    publish('partial' if failed else 'watching');store.db.execute('PRAGMA wal_checkpoint(PASSIVE)')
    if a.once:break
    time.sleep(5)
  publish('stopped')
 except Exception as e:
  if store:publish('error',str(e))
  raise
 finally:
  if isinstance(worker,ParallelExtractor):worker.close()
  if store:store.db.close()
  if lock.exists() and json.loads(lock.read_text('utf-8')).get('pid')==os.getpid():lock.unlink()
if __name__=='__main__':main()

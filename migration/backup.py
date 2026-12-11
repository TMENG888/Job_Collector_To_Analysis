"""Quiescent project migration to PRIVATE GitHub Release, bounded local spool."""
import argparse,base64,gzip,zlib,hashlib,io,json,os,sqlite3,subprocess,tarfile,time,urllib.request,urllib.error
from pathlib import Path
from protect import Filter

OUT=Path('E:/Codex/outputs/2026-12-07-完整项目迁移')
# Mutable upload state must not live inside ROOTS['project']; otherwise the
# inventory changes while this very script writes its progress and spool.
BASE=OUT/'upload-state'
REPO='TMENG888/Job_Collector_To_Analysis_whole'
TAG='migration-2026-12-07'
STATE=BASE/'backup-state.json'
CREDS=[
 'E:/Codex/work/20261120-hadoop-preview/data/assistant_private/model.json',
 'E:/Codex/work/20261120-hadoop-preview/data/assistant_private/langsmith.json',
 'E:/Codex/work/20261120-hadoop-preview/data/insight_classification/private/credentials.json']
ROOTS={
 'project':'E:/Codex/work/20261120-job-hadoop',
 'runtime/preview':'E:/Codex/work/20261120-hadoop-preview',
 'runtime/textcnn':'E:/Codex/work/20261203-textcnn-production',
 'runtime/semantic':'E:/Codex/work/20261204-textcnn-incremental',
 'runtime/hadoop':'E:/Codex/work/20261122-hadoop-bridge',
 'runtime/service':'D:/岗位采集数据/Hadoop应用',
 'runtime/matching-index':'E:/Codex/work/2026-11-27-full-uie-index/index',
 'dependencies/backend-venv':'E:/Codex/work/job-fastapi/venv',
 'dependencies/textcnn-venv':'C:/Users/YS-Insight/Desktop/陈晓锋/爬虫系统/work/wordcloud_uie_env',
 'dependencies/classifier-venv':'C:/Users/YS-Insight/Desktop/陈晓锋/爬虫系统/work/role_screening_env',
 'project/node_modules':'E:/Codex/work/20261125-langsmith/node-dependencies/node_modules',
 'project/work/node_modules/playwright':'C:/Users/YS-Insight/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright',
 'project/work/node_modules/playwright-core':'C:/Users/YS-Insight/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core',
 'dependencies/electron':'E:/Codex/work/20261019-job-desktop/node_modules/electron/dist',
 'dependencies/node':'D:/nvm/v22.19.0'
}
TEXT={'.json','.jsonl','.ndjson','.md','.txt','.mjs','.cjs','.js','.py','.ps1','.sh','.yaml','.yml','.html','.css','.log','.csv','.tsv','.xml','.ini','.cfg','.conf','.bat','.cmd','.toml','.env'}

def verified_electron(entry):
    prefix='dependencies/electron/'
    if not entry['path'].startswith(prefix):return False
    integrity=json.loads(Path(__file__).with_name('electron-integrity.json').read_text('utf-8'))
    expected=integrity['files'].get(entry['path'][len(prefix):])
    h=hashlib.sha256()
    with Path(entry['source']).open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024**2),b''):h.update(chunk)
    if not expected or h.hexdigest()!=expected:
        raise RuntimeError('Electron differs from verified official distribution; refresh runtime integrity before backup: '+entry['path'])
    return True

def open_binary_probe(filename):
    """Read gzip or legacy joblib zlib fixtures; never unpickle content."""
    path=Path(filename)
    if path.suffix.lower()!='.gz':return path.open('rb')
    with path.open('rb') as source:magic=source.read(2)
    if magic==b'\x1f\x8b':return gzip.open(filename,'rb')
    if path.stat().st_size>16*1024**2:
        raise ValueError('Unsupported non-gzip probe: '+path.name)
    raw=path.read_bytes();expected=None
    if magic==b'ZF':
        header=2+len(hex(2**64));expected=int(raw[2:header],16)
        raw=raw[header:]
        if raw[:1]==b' ':raw=raw[1:]
    decoder=zlib.decompressobj()
    decoded=decoder.decompress(raw,64*1024**2)
    if not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
        raise ValueError('Invalid or oversized legacy compressed fixture: '+path.name)
    if expected is not None and len(decoded)!=expected:raise ValueError('Legacy fixture length mismatch')
    return io.BytesIO(decoded)

def fingerprint(files):
    rows=sorted((e['path'],e['bytes'],e['mtime_ns']) for e in files)
    return hashlib.sha256(json.dumps(rows,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()

def verify_entry(entry):
    if 'mtime_ns' not in entry:return
    st=Path(entry['source']).stat()
    if st.st_size!=entry['bytes'] or st.st_mtime_ns!=entry['mtime_ns']:
        raise RuntimeError('Source changed during snapshot: '+entry['path'])

def database_sql(db):
    virtual=db.execute("SELECT name,sql FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%'").fetchall()
    definitions={sql.rstrip(';'):(name,sql) for name,sql in virtual}
    virtual_inserts=tuple('INSERT INTO "'+name.replace('"','""')+'" VALUES' for name,_ in virtual)
    for line in db.iterdump():
        definition=definitions.get(line.rstrip(';'))
        if definition:
            name,sql=definition
            quote=lambda text:"'"+text.replace("'","''")+"'"
            # Restore shadow tables byte-for-byte. Creating the virtual table
            # normally would create its shadow tables twice.
            yield 'PRAGMA writable_schema=ON;'
            yield 'INSERT INTO sqlite_master(type,name,tbl_name,rootpage,sql) VALUES(\'table\','+quote(name)+','+quote(name)+',0,'+quote(sql)+');'
            yield 'PRAGMA writable_schema=OFF;'
        elif virtual_inserts and line.startswith(virtual_inserts):
            continue
        else:yield line

def atomic(path,value):
    temp=path.with_suffix(path.suffix+'.tmp');temp.write_text(json.dumps(value,ensure_ascii=False,indent=2),'utf-8');os.replace(temp,path)
def credential():
    p=subprocess.run(['git','credential','fill'],input='protocol=https\nhost=github.com\n\n',text=True,capture_output=True)
    if p.returncode:raise RuntimeError('GitHub credential unavailable')
    c=dict(line.split('=',1) for line in p.stdout.splitlines() if '=' in line)
    return 'Basic '+base64.b64encode((c.get('username','')+':'+c.get('password','')).encode()).decode()
AUTH=None
def request(url,method='GET',body=None,headers=None,timeout=180):
    if not url.startswith(('https://api.github.com/','https://uploads.github.com/')):raise RuntimeError('Unexpected API host')
    h={'Authorization':AUTH,'Accept':'application/vnd.github+json','User-Agent':'Codex-project-migration'}
    h.update(headers or {})
    if isinstance(body,dict):body=json.dumps(body).encode();h['Content-Type']='application/json'
    req=urllib.request.Request(url,method=method,data=body,headers=h)
    with urllib.request.urlopen(req,timeout=timeout) as r:return json.load(r)
def api(route,**kwargs):return request('https://api.github.com/repos/'+REPO+route,**kwargs)
def uploaded_assets(release):
    results=[]
    for page in range(1,100):
        batch=api('/releases/'+str(release)+'/assets?per_page=100&page='+str(page));results+=batch
        if len(batch)<100:break
    return {a['name']:a for a in results}

def snapshot_release():
    try:release=api('/releases/tags/'+TAG)
    except urllib.error.HTTPError as error:
        if error.code!=404:raise
        return api('/releases',method='POST',body={'tag_name':TAG,'target_commitish':'main','name':'完整迁移快照 2026-12-07','draft':True,'body':'源码、模型、岗位数据及运行资料的迁移快照。排除 API 密钥。上传验证完成后发布；请使用 migration/ 下的校验与恢复脚本。'})
    assets=uploaded_assets(release['id'])
    if not release['draft'] or any(name=='migration-manifest.json' or name.startswith(('database-','files.tar.gz.part')) for name in assets):
        raise RuntimeError('Release already contains a snapshot; recover its matching backup-state.json before resuming')
    return release

class SplitUpload:
    """gzip/tar stream sink: at most one 128 MiB part retained locally."""
    def __init__(self,name,state,group):
        self.name=name;self.state=state;self.group=group;self.part=0;self.handle=None;self.size=0;self.hash=None;self.closed=False
    def writable(self):return True
    def flush(self):
        if self.handle:self.handle.flush()
    def tell(self):return self.part*128*1024**2+self.size
    def write(self,data):
        view=memoryview(data);total=len(view)
        while view:
            if self.handle is None:
                self.path=BASE/'spool'/(self.name+'.part%04d'%self.part);self.handle=self.path.open('wb');self.hash=hashlib.sha256();self.size=0
            count=min(len(view),128*1024**2-self.size);piece=view[:count];self.handle.write(piece);self.hash.update(piece);self.size+=count;view=view[count:]
            if self.size==128*1024**2:self.finish_part()
        return total
    def finish_part(self):
        if self.handle is None:return
        self.handle.close();self.handle=None
        name=self.path.name;digest='sha256:'+self.hash.hexdigest()
        expected={'name':name,'size':self.size,'sha256':digest[7:]}
        for attempt in range(4):
            try:
                old=uploaded_assets(self.state['releaseId']).get(name)
                if old:
                    if old.get('digest')!=digest or old['size']!=self.size:raise RuntimeError('Remote asset name already exists with different content: '+name)
                    result=old
                else:
                    with self.path.open('rb') as file:
                        result=request(self.state['uploadUrl'].split('{')[0]+'?name='+name,method='POST',body=file,headers={'Content-Type':'application/octet-stream','Content-Length':str(self.size)},timeout=300)
                if result.get('digest')!=digest:raise RuntimeError('GitHub digest mismatch or unavailable: '+name)
                expected.update(id=result['id'],url=result['url']);break
            except Exception:
                if attempt==3:raise
                time.sleep(3*(attempt+1))
        existing=next((x for x in self.group['parts'] if x['name']==name),None)
        if existing and existing!=expected:raise RuntimeError('Manifest part mismatch')
        if not existing:self.group['parts'].append(expected)
        self.state['updatedAt']=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime());atomic(STATE,self.state)
        print(json.dumps({'uploaded':name,'MiB':round(self.size/1024**2,1),'sha256Verified':True}),flush=True)
        self.path.unlink();self.part+=1;self.size=0
    def close(self):
        if not self.closed:self.finish_part();self.closed=True

def inventory():
    files=[];skipped=[]
    service=Path('D:/岗位采集数据/Hadoop应用/服务库/岗位服务库.sqlite')
    db=sqlite3.connect(service.as_uri()+'?mode=ro',uri=True)
    try:
        for task_id,directory in db.execute('SELECT task_id,output_dir FROM tasks ORDER BY task_id'):
            if not directory:continue
            normalized=str(Path(directory).resolve()).lower()
            if any(normalized==str(Path(root).resolve()).lower() or normalized.startswith(str(Path(root).resolve()).lower()+os.sep) for root in ROOTS.values()):continue
            if Path(directory).is_dir():ROOTS['runtime/historical-tasks/'+str(task_id)]=directory
            else:skipped.append({'path':directory,'reason':'historical source directory already absent on source PC; published job records remain in service database'})
    finally:db.close()
    for target,root in ROOTS.items():
        if not Path(root).is_dir():raise RuntimeError('Missing required root: '+root)
        def scan(directory):
            for e in sorted(os.scandir(directory),key=lambda e:e.name):
                dest=target+'/'+Path(e.path).relative_to(root).as_posix()
                if e.name=='.git':skipped.append({'path':dest,'reason':'Git internals are not application data'});continue
                st=e.stat(follow_symlinks=False)
                if getattr(st,'st_file_attributes',0)&1024:
                    skipped.append({'path':dest,'reason':'junction mapped separately or development-tool dependency','target':os.path.realpath(e.path)});continue
                if e.is_dir(follow_symlinks=False):scan(e.path)
                elif e.is_file(follow_symlinks=False):
                    locked=False
                    try:
                        with open(e.path,'rb') as f:header=f.read(16)
                    except PermissionError:header=b'';locked=True
                    files.append({'source':e.path,'path':dest,'bytes':st.st_size,'mtime_ns':st.st_mtime_ns,'sqlite':header==b'SQLite format 3\0','locked':locked})
        scan(root)
    # Logical SQLite dumps contain committed WAL data. Read-only SQLite opens
    # can still create/update shared-memory sidecars, so these are neither
    # payload files nor members of the frozen source fingerprint.
    databases={e['source'] for e in files if e['sqlite']}
    sidecars={source+suffix for source in databases for suffix in ['-wal','-shm','-journal']}
    skipped.extend({'path':e['path'],'reason':'SQLite sidecar included in logical snapshot'} for e in files if e['source'] in sidecars)
    return [e for e in files if e['source'] not in sidecars],skipped

def export_database(entry,index,state,filter):
    verify_entry(entry)
    group=state['databases'].setdefault(entry['path'],{'name':'database-%04d.sql.gz'%index,'parts':[],'complete':False,'originalBytes':entry['bytes']})
    if group['complete']:return
    # Stable mtime makes retries deterministic. Source services must remain paused.
    stream=SplitUpload(group['name'],state,group)
    db=sqlite3.connect(Path(entry['source']).as_uri()+'?mode=ro',uri=True,timeout=30)
    try:
        db.execute('BEGIN');tables=[r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        group['userVersion']=db.execute('PRAGMA user_version').fetchone()[0]
        group['applicationId']=db.execute('PRAGMA application_id').fetchone()[0]
        group['tableCounts']={t:db.execute('SELECT count(*) FROM "'+t.replace('"','""')+'"').fetchone()[0] for t in tables}
        start=time.time();lines=0;logical=hashlib.sha256()
        with gzip.GzipFile(filename='',mode='wb',fileobj=stream,compresslevel=1,mtime=0) as gz:
            for line in database_sql(db):
                b=filter.clean_sql(line.encode('utf-8'))+b'\n';logical.update(b);gz.write(b);lines+=1
                if time.time()-start>25:
                    print(json.dumps({'database':entry['path'],'sqlStatements':lines,'partsUploaded':stream.part}),flush=True);start=time.time()
        stream.close();group.update(complete=True,sqlSha256=logical.hexdigest(),statements=lines)
        verify_entry(entry)
        atomic(STATE,state)
    finally:db.close()

def export_files(files,state,filter):
    group=state['archive'];
    if group.get('complete'):return
    stream=SplitUpload('files.tar.gz',state,group)
    db_sources={e['source'] for e in files if e['sqlite']};index=[]
    with gzip.GzipFile(filename='',fileobj=stream,mode='wb',compresslevel=1,mtime=0) as gz, tarfile.open(fileobj=gz,mode='w|') as tar:
        for n,e in enumerate(files):
            if e['sqlite']:continue
            verify_entry(e)
            p=Path(e['source'])
            # SQLite WAL is represented by the consistent logical dump, never
            # replay an old WAL over a restored database. Locks are not portable.
            if any(e['source']==s+suffix for s in db_sources for suffix in ['-wal','-shm','-journal']):
                state['exclusions'].append({'path':e['path'],'reason':'SQLite sidecar included in logical snapshot'});continue
            if p.name.endswith(('.lock','.lock-journal')) or p.name.lower() in ['lock','lockfile','singletonlock','singletoncookie','singletonsocket','devtoolsactiveport','stop.request','resume.request']:
                state['exclusions'].append({'path':e['path'],'reason':'process coordination; recreated on destination'});continue
            data=None;handle=None
            official=verified_electron(e)
            if p.suffix.lower() in TEXT or p.name in ['Local State','Preferences','Secure Preferences']:
                original=state.get('configOverrides',{}).get(e['path'])
                payload=original.encode('utf-8') if original is not None else p.read_bytes()
                data=filter.file(p,payload);size=len(data);handle=io.BytesIO(data)
            else:
                # Inspect binary payloads before uploading. Files containing API
                # credentials cannot safely be patched (LevelDB checksums etc.).
                sensitive=False;tail=b''
                # Hadoop compressed JSON exports must also be checked inside
                # their compression envelope; keep clean originals unchanged.
                with open_binary_probe(p) as probe:
                    while True:
                        b=probe.read(1024**2)
                        if not b:break
                        if (filter.contains_known(tail+b) if official else filter.contains(tail+b)):sensitive=True;break
                        tail=b[-4096:]
                if sensitive:
                    state['exclusions'].append({'path':e['path'],'reason':'binary file matched API credential detector; requires review'});continue
                size=p.stat().st_size;handle=p.open('rb')
            try:
                info=tarfile.TarInfo(e['path']);info.size=size;info.mtime=0;info.mode=0o644
                tar.addfile(info,handle);index.append({'path':e['path'],'bytes':size})
            finally:handle.close()
            verify_entry(e)
            if n%1000==0:print(json.dumps({'filesArchived':len(index),'totalInventoryFiles':len(files)}),flush=True)
    stream.close();group.update(complete=True,files=len(index));state['fileIndex']=index;atomic(STATE,state)

def main():
    global AUTH
    a=argparse.ArgumentParser();a.add_argument('--inventory',action='store_true');args=a.parse_args()
    OUT.mkdir(parents=True,exist_ok=True);(BASE/'spool').mkdir(parents=True,exist_ok=True)
    files,skipped=inventory();atomic(BASE/'inventory.json',{'roots':ROOTS,'files':files,'skipped':skipped})
    print(json.dumps({'files':len(files),'GiB':round(sum(e['bytes'] for e in files)/1024**3,2),'sqliteDatabases':sum(e['sqlite'] for e in files)}),flush=True)
    if args.inventory:return
    if not (BASE/'quiesced.json').exists():raise RuntimeError('Quiescent snapshot marker missing')
    marker=json.loads((BASE/'quiesced.json').read_text('utf-8'))
    if not marker.get('snapshotId') or marker.get('writersStopped') is not True:
        raise RuntimeError('Invalid quiescent snapshot marker')
    locked=[e['path'] for e in files if e['locked'] and Path(e['source']).name.lower() not in ['lock','lockfile','singletonlock','singletoncookie','singletonsocket']]
    if locked:raise RuntimeError('Source files are still locked; stop their writers before backup: '+', '.join(locked[:10]))
    AUTH=credential();repo=api('')
    if repo.get('private') is not True:raise RuntimeError('Target repository is not private')
    state=json.loads(STATE.read_text('utf-8')) if STATE.exists() else None
    if state is None:
        release=snapshot_release()
        state={'version':1,'repository':REPO,'tag':TAG,'releaseId':release['id'],'uploadUrl':release['upload_url'],'roots':ROOTS,'databases':{},'archive':{'parts':[],'complete':False},'exclusions':skipped,'complete':False}
        atomic(STATE,state)
    signature=fingerprint(files)
    if state.get('inventorySha256') and (state['inventorySha256']!=signature or state['snapshotId']!=marker['snapshotId']):
        raise RuntimeError('Snapshot changed; refusing to mix source generations in one release')
    state.update(roots=dict(ROOTS),inventorySha256=signature,snapshotId=marker['snapshotId'],
                 configOverrides=marker.get('configOverrides',{}))
    state['exclusions']=list({json.dumps(x,sort_keys=True):x for x in state.get('exclusions',[])+skipped}.values())
    atomic(STATE,state)
    filter=Filter(CREDS)
    databases=[e for e in files if e['sqlite']]
    for i,e in enumerate(databases):export_database(e,i,state,filter)
    export_files(files,state,filter)
    final_files,_=inventory()
    if fingerprint(final_files)!=signature:raise RuntimeError('Source changed; release remains a draft')
    state['apiKeyRedactions']=state.get('apiKeyRedactions',0)+filter.count
    state['snapshotComplete']=True;atomic(STATE,state)
    assets=uploaded_assets(state['releaseId'])
    for group in list(state['databases'].values())+[state['archive']]:
        for part in group['parts']:
            asset=assets.get(part['name'],{})
            if asset.get('digest')!='sha256:'+part['sha256'] or asset.get('size')!=part['size']:
                raise RuntimeError('Final remote verification failed: '+part['name'])
    # Keep inventory source paths private; this repository itself is private.
    manifest_state=dict(state);manifest_state.update(complete=True)
    manifest_state.pop('configOverrides',None)
    manifest_state.pop('published',None)
    manifest=OUT/'migration-manifest.json';atomic(manifest,manifest_state)
    # Manifest is uploaded as a normal readable JSON asset, not an archive part.
    raw=manifest.read_bytes();expected='sha256:'+hashlib.sha256(raw).hexdigest()
    result=assets.get('migration-manifest.json')
    if result and result.get('digest')!=expected:raise RuntimeError('Published manifest differs; refusing replacement')
    if not result:result=request(state['uploadUrl'].split('{')[0]+'?name=migration-manifest.json',method='POST',body=raw,headers={'Content-Type':'application/json'})
    if result.get('digest')!='sha256:'+hashlib.sha256(raw).hexdigest():raise RuntimeError('Manifest digest not verified')
    api('/releases/'+str(state['releaseId']),method='PATCH',body={'draft':False,'name':'完整迁移快照 2026-12-07'})
    state.update(complete=True,published=True);atomic(STATE,state)
    print(json.dumps({'complete':True,'release':'https://github.com/'+REPO+'/releases/tag/'+TAG,'databases':len(databases),'fileArchiveParts':len(state['archive']['parts'])}),flush=True)

if __name__=='__main__':main()

"""Apply a verified, additive migration repair. No application databases are replaced."""
import argparse,concurrent.futures,datetime,getpass,hashlib,http.client,json,os,shutil,socket,sqlite3,subprocess,urllib.error,urllib.parse,urllib.request,zipfile
from pathlib import Path
import restore

TAG='migration-repair-2026-12-11'
RULE_FILES=['work/job_processing_rules.mjs','work/job_knowledge_schema.mjs','work/job_salary_parser.mjs','job_collector_ui/public/insight-groups.js','job_collector_ui/public/insight-cohorts.js','job_collector_ui/public/job-dimensions.js']
def read(path):return json.loads(Path(path).read_text('utf-8-sig'))
def save(path,value):
    Path(path).parent.mkdir(parents=True,exist_ok=True)
    Path(path).write_text(json.dumps(value,ensure_ascii=False,indent=2),'utf-8')
def sha(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1024**2),b''):h.update(block)
    return h.hexdigest()
def safe(root,name):return restore.safe_path(Path(root),name)
def download_large(asset,auth,target,digest):
    """Bounded range requests avoid stalled large private-asset transfers."""
    chunk=256*1024;size=asset['size'];parts=target.with_name(target.name+'.parts');parts.mkdir(exist_ok=True)
    starts=list(range(0,size,chunk))
    def fetch(start):
        end=min(start+chunk,size)-1;file=parts/('%08d.part'%(start//chunk))
        if file.exists() and file.stat().st_size==end-start+1:return file
        def read_range(first,last,depth=0):
            try:
                nonce=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d%H%M%S%f')
                url=asset['url']+'?repair='+nonce+'-'+str(first)+'-'+str(last)
                if not url.startswith('https://api.github.com/'):raise RuntimeError('Unexpected API asset URL')
                request=urllib.request.Request(url,headers={'Authorization':auth,'Accept':'application/octet-stream','User-Agent':'Job-Collector-Migration','Range':f'bytes={first}-{last}'})
                with urllib.request.build_opener(restore.SafeRedirect()).open(request,timeout=15) as response:
                    if response.status!=206 or not response.headers.get('Content-Range','').startswith(f'bytes {first}-{last}/'):raise ValueError('Range response differs')
                    raw=response.read(last-first+2)
                if len(raw)!=last-first+1:raise OSError('Range length differs')
                return raw
            except urllib.error.HTTPError:
                raise
            except (OSError,http.client.IncompleteRead):
                if depth>=2:raise
                step=max(1,(last-first+1)//4)
                return b''.join(read_range(pos,min(pos+step-1,last),depth+1) for pos in range(first,last+1,step))
        for attempt in range(3):
            try:
                raw=read_range(start,end)
                temporary=file.with_suffix('.download');temporary.write_bytes(raw);os.replace(temporary,file);return file
            except Exception:
                if attempt==2:raise RuntimeError('Asset range download failed; rerun to reuse completed chunks') from None
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:files=list(pool.map(fetch,starts))
    temporary=target.with_suffix(target.suffix+'.download')
    with temporary.open('wb') as out:
        for file in files:
            with file.open('rb') as stream:shutil.copyfileobj(stream,out,chunk)
    if sha(temporary)!=digest:
        for file in files:file.unlink()
        temporary.unlink();raise RuntimeError('Asset checksum failed; cached chunks cleared for retry')
    os.replace(temporary,target)
    for file in files:file.unlink()
    if not any(parts.iterdir()):parts.rmdir()
def download(package,tag):
    auth=restore.authorization()
    with restore.open_url('https://api.github.com/repos/'+restore.REPO+'/releases/tags/'+urllib.parse.quote(tag,safe=''),auth) as response:release=json.load(response)
    if release['draft']:raise RuntimeError('Repair release is not published')
    assets={}
    for page in range(1,10):
        with restore.open_url(release['assets_url']+'?per_page=100&page='+str(page),auth) as response:batch=json.load(response)
        assets.update({a['name']:a for a in batch})
        if len(batch)<100:break
    def fetch(name,expected=None):
        asset=assets[name];target=safe(package,name)
        digest=expected or asset.get('digest','').removeprefix('sha256:')
        if len(digest)!=64:raise RuntimeError('GitHub checksum unavailable: '+name)
        if not target.exists() or sha(target)!=digest:
            if asset['size']>8*1024**2:download_large(asset,auth,target,digest)
            else:
                partial=target.with_suffix(target.suffix+'.download')
                fresh_url=asset['url']+'?repair='+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d%H%M%S')
                with restore.open_url(fresh_url,auth,'application/octet-stream') as response,partial.open('wb') as out:shutil.copyfileobj(response,out,1024**2)
                if sha(partial)!=digest:raise RuntimeError('Download checksum failed: '+name)
                os.replace(partial,target)
        if target.stat().st_size!=asset['size']:raise RuntimeError('Download size failed: '+name)
    package.mkdir(parents=True,exist_ok=True);fetch('repair-manifest.json')
    manifest=read(package/'repair-manifest.json')
    if manifest.get('complete') is not True:raise RuntimeError('Repair package incomplete')
    for row in manifest['assets']:fetch(row['name'],row['sha256'])
    return manifest
def verify_package(package):
    manifest=read(package/'repair-manifest.json')
    if manifest.get('complete') is not True:raise RuntimeError('Repair package incomplete')
    for row in manifest['assets']:
        file=safe(package,row['name'])
        if file.stat().st_size!=row['size'] or sha(file)!=row['sha256']:raise RuntimeError('Package checksum failed: '+row['name'])
    return manifest
def stopped(destination):
    with socket.socket() as probe:
        probe.settimeout(.4)
        if probe.connect_ex(('127.0.0.1',8789))==0:raise RuntimeError('Stop the 8789 service and its background tasks before repair')
    if os.name=='nt':
        code="$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne "+str(os.getpid())+" -and $_.Name -match '^(node|python|pythonw|electron)(\\.exe)?$' } | Select-Object ProcessId,ExecutablePath,CommandLine) | ConvertTo-Json -Compress"
        result=subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',code],capture_output=True,text=True,timeout=30)
        if result.returncode:raise RuntimeError('Cannot verify application processes are stopped')
        rows=json.loads(result.stdout or '[]');rows=rows if isinstance(rows,list) else [rows]
        prefix=str(destination.resolve()).replace('\\','/').lower()
        for row in rows:
            text=((row.get('ExecutablePath') or '')+' '+(row.get('CommandLine') or '')).replace('\\','/').lower()
            if prefix in text and not any(s in text for s in ['migration/repair.py','migration/session-transfer.mjs']):raise RuntimeError('Application process still running (PID '+str(row['ProcessId'])+'); stop it before repair')
def database_report(file,tables):
    if not file.is_file():return {'exists':False}
    db=sqlite3.connect(file.resolve().as_uri()+'?mode=ro',uri=True,timeout=3)
    try:
        known={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        result={'exists':True,'counts':{t:db.execute('SELECT count(*) FROM "'+t+'"').fetchone()[0] for t in tables if t in known}}
        if 'processed' in known:result['rules']=dict(db.execute('SELECT rules_hash,count(*) FROM processed GROUP BY rules_hash'))
        if 'publications' in known and 'generations' in known:result['publications']=[{'role':r[0],'version':r[1],'rulesHash':r[2],'included':r[3]} for r in db.execute('SELECT p.role,g.version,g.rules_hash,g.included FROM publications p JOIN generations g ON p.generation=g.id')]
        return result
    finally:db.close()
def rules_hash(project):return hashlib.sha256('\n'.join((project/name).read_bytes().decode('utf-8') for name in RULE_FILES).encode('utf-8')).hexdigest()
def plan_rule_line_endings(destination,reference):
    project=destination/'project';plans=[];proposed=[]
    for name in RULE_FILES:
        file=project/name;raw=file.read_bytes();spec=reference.get('ruleFormats',{}).get(name)
        if not spec or spec.get('newline') not in ['lf','crlf']:return []
        normalized=raw.replace(b'\r\n',b'\n')
        if hashlib.sha256(normalized).hexdigest()!=spec['normalizedSha256']:return []
        expected=normalized.replace(b'\n',b'\r\n') if spec['newline']=='crlf' else normalized
        if hashlib.sha256(expected).hexdigest()!=reference['ruleFiles'][name]:return []
        proposed.append(expected.decode('utf-8'))
        if raw!=expected:
            if project.resolve() not in file.resolve().parents:raise RuntimeError('Rule file leaves the project directory')
            plans.append((file,expected))
    if hashlib.sha256('\n'.join(proposed).encode('utf-8')).hexdigest()!=reference['rulesHash']:return []
    return plans
def audit(destination,reference):
    project=destination/'project';data=destination/'runtime/preview/data'
    configs={}
    for name,key in [('processing-storage.json','directory'),('knowledge-storage.json','database')]:
        file=data/name;value=read(file).get(key) if file.exists() else None
        configs[name]={'configured':value,'exists':bool(value and Path(value).is_absolute() and (Path(value).is_dir() if key=='directory' else Path(value).is_file()))}
    current=rules_hash(project)
    cache=Path(configs['processing-storage.json']['configured']) if configs['processing-storage.json']['exists'] else destination/'runtime/service/处理缓存'
    service=Path(configs['knowledge-storage.json']['configured']) if configs['knowledge-storage.json']['exists'] else destination/'runtime/service/服务库/岗位服务库.sqlite'
    processing=cache/'processing.sqlite';role=cache/'role-query.sqlite'
    result={'checkedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'target':str(destination),'sourceSnapshotId':reference['snapshotId'],'paths':configs,'queriedCacheDirectory':str(cache),'queriedServiceDatabase':str(service),'sourceRulesHash':reference['rulesHash'],'targetRulesHash':current,'sameRules':current==reference['rulesHash'],'service':database_report(service,['jobs','jd_source_jobs','jd_source_memberships','tasks','ingestion_batches']),'processing':database_report(processing,['processed','runs']),'roleQuery':database_report(role,['facts','decisions','members','publications']),'sourceCounts':reference['snapshotCounts']}
    result['cachedRowsForTargetRules']=result['processing'].get('rules',{}).get(current,0)
    result['notes']=['Source job records and deduplicated jobs have different count scopes.','Cache eligibility does not prove every content/model identity matches. No cache or classifier is rebuilt by this tool.']
    return result
def plan_configs(destination):
    data=destination/'runtime/preview/data';plans=[]
    for name,key,expected in [('processing-storage.json','directory',destination/'runtime/service/处理缓存'),('knowledge-storage.json','database',destination/'runtime/service/服务库/岗位服务库.sqlite')]:
        file=data/name;obj=read(file) if file.exists() else {'version':1};value=obj.get(key)
        valid=bool(value and Path(value).is_absolute() and (Path(value).is_dir() if key=='directory' else Path(value).is_file()))
        if not valid:
            if not expected.exists():raise RuntimeError('Restored database/cache missing: '+str(expected))
            plans.append((file,{**obj,key:expected.as_posix()}))
    return plans
def verify_runtime_zip(file,integrity):
    if sha(file)!=integrity['zipSha256']:raise RuntimeError('Electron official archive checksum failed')
    with zipfile.ZipFile(file) as archive:
        rows={i.filename:i for i in archive.infolist() if not i.is_dir()}
        if set(rows)!=set(integrity['files']):raise RuntimeError('Electron file inventory differs')
        for name,expected in integrity['files'].items():
            safe(Path('validation-root').resolve(),name)
            with archive.open(name) as stream:
                h=hashlib.sha256()
                for block in iter(lambda:stream.read(1024**2),b''):h.update(block)
            if h.hexdigest()!=expected:raise RuntimeError('Electron file checksum failed: '+name)
def install_runtime(destination,file,integrity,stamp):
    target=destination/'dependencies/electron';stage=target.with_name('electron.repair-stage-'+stamp);backup=target.with_name('electron.pre-repair-'+stamp)
    if stage.exists() or backup.exists():raise RuntimeError('Runtime repair paths already exist')
    stage.mkdir(parents=True)
    with zipfile.ZipFile(file) as archive:
        for name in integrity['files']:
            output=safe(stage,name);output.parent.mkdir(parents=True,exist_ok=True)
            with archive.open(name) as stream,output.open('wb') as out:shutil.copyfileobj(stream,out,1024**2)
            if sha(output)!=integrity['files'][name]:raise RuntimeError('Extracted runtime mismatch')
    env=dict(os.environ,ELECTRON_RUN_AS_NODE='1')
    check=subprocess.run([str(stage/'electron.exe'),'-p','process.versions.electron'],env=env,capture_output=True,text=True,timeout=30)
    if check.returncode or check.stdout.strip()!=integrity['version']:raise RuntimeError('Electron runtime smoke check failed')
    if target.exists():target.rename(backup)
    try:stage.rename(target)
    except Exception:
        if backup.exists():backup.rename(target)
        raise
    return {'version':check.stdout.strip(),'verifiedFiles':len(integrity['files']),'backup':str(backup),'startupChecked':True}
def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--destination',required=True);parser.add_argument('--package-dir');parser.add_argument('--download',action='store_true');parser.add_argument('--tag',default=TAG);parser.add_argument('--password-file');parser.add_argument('--apply',action='store_true');args=parser.parse_args()
    destination=Path(args.destination).resolve()
    if not (destination/'project').is_dir():raise RuntimeError('Destination must be the restore root containing project/runtime/dependencies')
    package=Path(args.package_dir).resolve() if args.package_dir else destination/'.migration-repair-downloads'/args.tag
    manifest=download(package,args.tag) if args.download else verify_package(package)
    reference=read(package/'source-reference.json');integrity=read(package/'electron-integrity.json')
    original=read(destination/'migration-manifest.json')
    if original.get('snapshotId')!=reference['snapshotId']:raise RuntimeError('Repair snapshot does not match this deployment')
    if manifest.get('sourceSnapshotId')!=reference['snapshotId']:raise RuntimeError('Repair reference identity differs from manifest')
    stopped(destination);verify_runtime_zip(package/integrity['archive'],integrity)
    report=audit(destination,reference);plans=plan_configs(destination);rule_plans=plan_rule_line_endings(destination,reference)
    node=destination/'dependencies/node/node.exe'
    pairs=restore.replacements(original,destination)
    stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')+'-'+os.urandom(3).hex();work=destination/'.migration-repair'/stamp;work.mkdir(parents=True)
    save(work/'paths.json',pairs);save(work/'before.json',report)
    password=Path(args.password_file).read_text('utf-8-sig').strip() if args.password_file else getpass.getpass('Transfer password (from the development machine; hidden): ').strip()
    password_path=work/'password.temporary';password_path.write_text(password,encoding='utf-8');os.chmod(password_path,0o600)
    command=[str(node),str(package/'session-transfer.mjs'),'import','--directory',str(destination/'runtime/preview/assistant-sessions'),'--bundle',str(package/'sessions.enc.json'),'--password-file',str(password_path),'--pairs',str(work/'paths.json')]
    def run(check):
        result=subprocess.run(command+(['--check'] if check else []),capture_output=True,text=True,encoding='utf-8',timeout=300)
        if result.returncode:raise RuntimeError('Session import failed: '+result.stderr.strip()[:500])
        return json.loads(result.stdout)
    try:
        report['sessions']=run(True);report['configChanges']=[str(p) for p,_ in plans];report['ruleLineEndingChanges']=[str(p) for p,_ in rule_plans]
        save(work/'check.json',report)
        if args.apply:
            stopped(destination)
            report['electron']=install_runtime(destination,package/integrity['archive'],integrity,stamp)
            report['sessions']=run(False)
            for file,obj in plans:
                if file.exists():shutil.copy2(file,work/(file.name+'.before'))
                save(file,obj)
            for file,raw in rule_plans:
                backup=work/'rules'/file.relative_to(destination/'project');backup.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(file,backup)
                file.write_bytes(raw)
            report['after']=audit(destination,reference);report['applied']=True
        save(work/'report.json',report)
    finally:password_path.unlink(missing_ok=True)
    final=report.get('after',report)
    print(json.dumps({'applied':bool(args.apply),'sessions':report['sessions'],'sameRules':final['sameRules'],'cachedRowsForTargetRules':final['cachedRowsForTargetRules'],'lineEndingFilesRestored':len(rule_plans) if args.apply else 0,'report':str(work/'report.json')},ensure_ascii=True))
    print('Repair applied. Start the application and verify history, profiles and queries.' if args.apply else 'Check only. Repeat with --apply to import. No runtime/session files were changed.')
if __name__=='__main__':
    try:main()
    except Exception as error:raise SystemExit(str(error))

"""Download, verify and restore a private migration release. Python stdlib only."""
import argparse,base64,gzip,hashlib,io,json,os,sqlite3,subprocess,tarfile,urllib.request,urllib.parse
from pathlib import Path
REPO='TMENG888/Job_Collector_To_Analysis_whole'
class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        result=super().redirect_request(req,fp,code,msg,headers,newurl)
        if result and urllib.parse.urlparse(req.full_url).netloc!=urllib.parse.urlparse(newurl).netloc:result.remove_header('Authorization')
        return result
def authorization():
    token=os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
    if token:return 'Bearer '+token
    p=subprocess.run(['git','credential','fill'],input='protocol=https\nhost=github.com\n\n',text=True,capture_output=True)
    if p.returncode:raise RuntimeError('请先登录 GitHub Git 凭据，或通过 GH_TOKEN 环境变量提供只读仓库凭据。')
    c=dict(line.split('=',1) for line in p.stdout.splitlines() if '=' in line)
    return 'Basic '+base64.b64encode((c.get('username','')+':'+c.get('password','')).encode()).decode()
def open_url(url,auth,accept='application/vnd.github+json'):
    if not url.startswith('https://api.github.com/'):raise ValueError('Unexpected API URL')
    return urllib.request.build_opener(SafeRedirect()).open(urllib.request.Request(url,headers={'Authorization':auth,'Accept':accept,'User-Agent':'Job-Collector-Migration'}),timeout=300)
def safe_path(root,name):
    if '\\' in name or name.startswith('/') or '..' in Path(name).parts or ':' in name:raise ValueError('Unsafe archive member')
    p=(root/name).resolve()
    if root.resolve() not in p.parents:raise ValueError('Path escapes destination')
    return p
class Parts(io.RawIOBase):
    def __init__(self,parts,cache,auth,offline=False):self.parts=iter(parts);self.cache=cache;self.auth=auth;self.handle=None;self.path=None;self.offline=offline
    def readable(self):return True
    def readinto(self,b):
        while True:
            if self.handle:
                n=self.handle.readinto(b)
                if n:return n
                self.handle.close();self.handle=None
                if not self.offline:self.path.unlink()
            part=next(self.parts,None)
            if part is None:return 0
            self.path=safe_path(self.cache,part['name']);h=hashlib.sha256()
            if not self.path.exists():
                if self.offline:raise FileNotFoundError(self.path)
                tmp=self.path.with_suffix(self.path.suffix+'.download')
                with open_url(part['url'],self.auth,'application/octet-stream') as response,tmp.open('wb') as out:
                    while True:
                        chunk=response.read(1024**2)
                        if not chunk:break
                        out.write(chunk)
                os.replace(tmp,self.path)
            with self.path.open('rb') as f:
                for chunk in iter(lambda:f.read(1024**2),b''):h.update(chunk)
            if self.path.stat().st_size!=part['size'] or h.hexdigest()!=part['sha256']:raise RuntimeError('SHA256 mismatch: '+part['name'])
            self.handle=self.path.open('rb')
    def close(self):
        if self.handle:self.handle.close()
        super().close()
def replacements(manifest,destination):
    result=[]
    for target,source in manifest['roots'].items():
        new=(destination/target).as_posix()
        for old in {source,source.replace('/','\\'),source.replace('\\','/')}:
            result.extend([(old,new),(json.dumps(old,ensure_ascii=False)[1:-1],new),(json.dumps(old,ensure_ascii=True)[1:-1],new)])
    # Explicit environment junctions deliberately live outside the source root.
    result.extend([
      ('E:/Codex/work/20261120-job-hadoop/work/wordcloud_uie_env',(destination/'dependencies/textcnn-venv').as_posix()),
      ('E:/Codex/work/20261120-job-hadoop/work/role_screening_env',(destination/'dependencies/classifier-venv').as_posix())])
    return sorted(set(result),key=lambda pair:len(pair[0]),reverse=True)
def rebase(text,pairs):
    for old,new in pairs:text=text.replace(old,new)
    return text
def database_identity(path):
    stat=path.stat()
    return [stat.st_dev,stat.st_ino,stat.st_size,stat.st_mtime_ns]

def check_database(db,group):
    for table,count in group['tableCounts'].items():
        actual=db.execute('SELECT count(*) FROM "'+table.replace('"','""')+'"').fetchone()[0]
        if actual!=count:raise RuntimeError('Restored table row count differs: '+table)
    if db.execute('PRAGMA quick_check').fetchone()[0]!='ok':raise RuntimeError('Restored database integrity failed')

def restore_database(destination,name,group,cache,auth,pairs,offline):
    target=safe_path(destination,name);target.parent.mkdir(parents=True,exist_ok=True)
    temp=target.with_name(target.name+'.restore-partial')
    receipt=target.with_name(target.name+'.restore-receipt.json')
    if target.exists():
        saved=json.loads(receipt.read_text('utf-8')) if receipt.exists() else {}
        if saved.get('sqlSha256')!=group['sqlSha256'] or saved.get('identity')!=database_identity(target):
            raise RuntimeError('Refusing to overwrite existing DB: '+str(target))
        db=sqlite3.connect(target.as_uri()+'?mode=ro',uri=True)
        try:check_database(db,group)
        finally:db.close()
        return
    if temp.exists():temp.unlink()
    db=sqlite3.connect(temp);db.execute('PRAGMA foreign_keys=OFF');db.execute('PRAGMA journal_mode=OFF')
    digest=hashlib.sha256();pending=''
    try:
        with io.BufferedReader(Parts(group['parts'],cache,auth,offline)) as raw,gzip.GzipFile(fileobj=raw) as gz:
            for line in io.TextIOWrapper(gz,encoding='utf-8',newline=''):
                digest.update(line.encode('utf-8'));pending+=line
                if sqlite3.complete_statement(pending):db.execute(rebase(pending,pairs));pending=''
        if pending.strip():raise RuntimeError('Incomplete SQL dump')
        if digest.hexdigest()!=group['sqlSha256']:raise RuntimeError('SQL stream digest mismatch')
        db.execute('PRAGMA user_version='+str(int(group.get('userVersion',0))))
        db.execute('PRAGMA application_id='+str(int(group.get('applicationId',0))))
        db.commit();db.close()
        # Reload schemas inserted via writable_schema (e.g. FTS virtual tables).
        db=sqlite3.connect(temp);check_database(db,group);db.close()
        receipt.write_text(json.dumps({'sqlSha256':group['sqlSha256'],'identity':database_identity(temp)}),'utf-8')
        os.replace(temp,target)
    finally:
        try:db.close()
        except Exception:pass
def main():
    a=argparse.ArgumentParser();a.add_argument('--destination',required=True);a.add_argument('--tag',default='migration-2026-12-07');a.add_argument('--manifest');a.add_argument('--parts-dir');args=a.parse_args()
    destination=Path(args.destination).resolve()
    if "'" in str(destination) or '\n' in str(destination):raise ValueError('Destination cannot contain quotes/newlines')
    destination.mkdir(parents=True,exist_ok=True);statefile=destination/'.migration-restore-state.json'
    if any(destination.iterdir()) and not statefile.exists():raise RuntimeError('请选择空目录，避免覆盖已有资料。')
    auth=None if args.parts_dir else authorization()
    if args.manifest:manifest=json.loads(Path(args.manifest).read_text('utf-8'))
    else:
        with open_url('https://api.github.com/repos/'+REPO+'/releases/tags/'+args.tag,auth) as r:release=json.load(r)
        asset=None
        for page in range(1,100):
            with open_url('https://api.github.com/repos/'+REPO+'/releases/'+str(release['id'])+'/assets?per_page=100&page='+str(page),auth) as r:batch=json.load(r)
            asset=next((x for x in batch if x['name']=='migration-manifest.json'),None)
            if asset or len(batch)<100:break
        if asset is None:raise RuntimeError('该 Release 尚无完整迁移清单。')
        with open_url(asset['url'],auth,'application/octet-stream') as r:manifest=json.load(r)
    if manifest.get('complete') is not True or manifest.get('repository')!=REPO:raise RuntimeError('Incomplete or foreign manifest')
    manifest_hash=hashlib.sha256(json.dumps(manifest,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    state=json.loads(statefile.read_text('utf-8')) if statefile.exists() else {'tag':manifest['tag'],'manifestSha256':manifest_hash,'files':False,'databases':[]}
    if state['tag']!=manifest['tag'] or state.get('manifestSha256')!=manifest_hash:raise RuntimeError('Destination belongs to another snapshot')
    def save():
        tmp=statefile.with_suffix('.tmp');tmp.write_text(json.dumps(state,ensure_ascii=False,indent=2),'utf-8');os.replace(tmp,statefile)
    save();cache=Path(args.parts_dir).resolve() if args.parts_dir else destination/'.download-cache';cache.mkdir(exist_ok=True)
    pairs=replacements(manifest,destination)
    if not state['files']:
        with io.BufferedReader(Parts(manifest['archive']['parts'],cache,auth,bool(args.parts_dir))) as raw,tarfile.open(fileobj=raw,mode='r|gz') as tar:
            for member in tar:
                if not member.isfile():raise ValueError('Unexpected link/non-file in archive')
                p=safe_path(destination,member.name);p.parent.mkdir(parents=True,exist_ok=True)
                with tar.extractfile(member) as src,p.open('wb') as out:
                    for chunk in iter(lambda:src.read(1024**2),b''):out.write(chunk)
        for folder in ['runtime/preview','runtime/textcnn','runtime/semantic','runtime/matching-index']:
            for p in (destination/folder).rglob('*.json'):
                text=p.read_text('utf-8-sig');new=rebase(text,pairs)
                if new!=text:p.write_text(new,'utf-8')
        state['files']=True;save()
    for name,group in manifest['databases'].items():
        if name in state['databases']:continue
        print('Restoring '+name,flush=True);restore_database(destination,name,group,cache,auth,pairs,bool(args.parts_dir))
        state['databases'].append(name);save()
    state['complete']=True;save()
    (destination/'migration-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),'utf-8')
    print('恢复和校验完成。接着运行仓库 migration/Setup-Windows.ps1 -Destination "'+str(destination)+'"。')
if __name__=='__main__':main()

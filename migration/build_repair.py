"""Build the private repair assets; the password file is deliberately outside them."""
import argparse,datetime,hashlib,json,os,secrets,shutil,subprocess
from pathlib import Path
from repair import RULE_FILES,read,save,sha,rules_hash,verify_runtime_zip

def main():
    p=argparse.ArgumentParser();p.add_argument('--project',required=True);p.add_argument('--manifest',required=True);p.add_argument('--sessions',required=True);p.add_argument('--previous-sessions');p.add_argument('--electron-zip',required=True);p.add_argument('--output',required=True);p.add_argument('--password-file',required=True);p.add_argument('--credentials-file');p.add_argument('--node',default='node');a=p.parse_args()
    project=Path(a.project).resolve();output=Path(a.output).resolve();password_file=Path(a.password_file).resolve();tools=Path(__file__).resolve().parent
    if password_file==output or output in password_file.parents:raise RuntimeError('Password must be outside the upload folder')
    output.mkdir(parents=True,exist_ok=True)
    if any(output.iterdir()):raise RuntimeError('Use an empty output directory')
    integrity=read(tools/'electron-integrity.json');verify_runtime_zip(Path(a.electron_zip),integrity)
    if not password_file.exists():
        password_file.parent.mkdir(parents=True,exist_ok=True)
        with password_file.open('x',encoding='utf-8') as handle:handle.write(secrets.token_urlsafe(36)+'\n')
        if os.name=='nt':
            identity=subprocess.run(['whoami'],capture_output=True,text=True,check=True).stdout.strip()
            subprocess.run(['icacls',str(password_file),'/inheritance:r','/grant:r',identity+':F','*S-1-5-18:F'],capture_output=True,check=True)
    args=[a.node,str(tools/'session-transfer.mjs'),'export','--directory',a.sessions,'--output',str(output/'sessions.enc.json'),'--password-file',str(password_file)]
    if a.credentials_file:args+=['--credentials',a.credentials_file]
    if a.previous_sessions:args+=['--previous-directory',a.previous_sessions]
    result=subprocess.run(args,capture_output=True,text=True,encoding='utf-8',timeout=300)
    if result.returncode:raise RuntimeError('Session export failed: '+result.stderr.strip()[:500])
    sessions=json.loads(result.stdout);original=read(a.manifest)
    formats={}
    for name in RULE_FILES:
        raw=(project/name).read_bytes();normalized=raw.replace(b'\r\n',b'\n')
        newline='lf' if b'\r\n' not in raw else 'crlf' if raw.count(b'\r\n')==raw.count(b'\n') else 'mixed'
        formats[name]={'normalizedSha256':hashlib.sha256(normalized).hexdigest(),'newline':newline}
    reference={'snapshotId':original['snapshotId'],'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'rulesHash':rules_hash(project),'ruleFiles':{name:sha(project/name) for name in RULE_FILES},'ruleFormats':formats,'snapshotCounts':original['databases']['runtime/service/服务库/岗位服务库.sqlite']['tableCounts'],'sessions':sessions}
    save(output/'source-reference.json',reference)
    for name in ['repair.py','restore.py','session-transfer.mjs','electron-integrity.json','REPAIR.md']:shutil.copy2(tools/name,output/name)
    shutil.copy2(a.electron_zip,output/integrity['archive'])
    assets=[{'name':file.name,'size':file.stat().st_size,'sha256':sha(file)} for file in sorted(output.iterdir()) if file.is_file()]
    save(output/'repair-manifest.json',{'format':'job-migration-repair-v1','complete':True,'sourceSnapshotId':original['snapshotId'],'createdAt':reference['createdAt'],'assets':assets})
    print(json.dumps({'complete':True,'output':str(output),'sessions':sessions,'assets':len(assets),'bytes':sum(row['size'] for row in assets),'passwordFile':str(password_file),'passwordUploaded':False},ensure_ascii=True))
if __name__=='__main__':main()

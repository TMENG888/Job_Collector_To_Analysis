// Standalone migration utility: plaintext and unwrapped keys stay in memory.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes,createCipheriv,createDecipheriv,scryptSync} from 'node:crypto';
import {brotliCompressSync,brotliDecompressSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';

const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const rootPattern=new RegExp(`^(${uuid})(?:\\.deleted)?\\.json$`,'i');
const archivePattern=new RegExp(`^(${uuid})\\.archive/[^/\\\\:]+\\.json$`,'i');
const digest=b=>createHash('sha256').update(b).digest('hex');
const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const canonical=v=>JSON.stringify(v&&typeof v==='object'?(Array.isArray(v)?v.map(v=>JSON.parse(canonical(v))):Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))]))):v);
const group=name=>(rootPattern.exec(name)||archivePattern.exec(name))?.[1].toLowerCase();
function safeName(name){if(typeof name!=='string'||!group(name)||name.split('/').some(p=>p==='.'||p==='..'))throw Error('Invalid session record path');return name;}

export function dpapi(operation,value){
  if(process.platform!=='win32')throw Error('Windows DPAPI required');
  const code=operation==='encrypt'
    ? "$b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))"
    : "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($r))";
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "+code],{input:value,encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:1024*1024});
  if(result.status!==0||!result.stdout.trim())throw Error('Windows account cannot unwrap this key');
  return result.stdout.trim();
}
function keyAt(directory,protect){const bytes=Buffer.from(protect('decrypt',json(path.join(directory,'key.json')).encrypted),'base64');if(bytes.length!==32)throw Error('Invalid session key');return bytes;}
function seal(bytes,key){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const data=Buffer.concat([cipher.update(bytes),cipher.final()]);return {iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')};}
function unseal(value,key){const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(value.iv,'base64'));cipher.setAuthTag(Buffer.from(value.tag,'base64'));return Buffer.concat([cipher.update(Buffer.from(value.data,'base64')),cipher.final()]);}
function decodeRecord(raw,key,name){const value=JSON.parse(raw.toString('utf8')),plain=unseal(value,key);const record=JSON.parse((value.compression==='brotli'?brotliDecompressSync(plain,{maxOutputLength:20*1024*1024}):plain).toString('utf8'));if(record.id?.toLowerCase()!==group(name)||!Array.isArray(record.turns))throw Error('Invalid session payload');return record;}
function encodeRecord(record,key){return Buffer.from(JSON.stringify({version:2,compression:'brotli',...seal(brotliCompressSync(Buffer.from(JSON.stringify(record))),key)}));}
function inventory(directory){
  if(!fs.existsSync(directory))return [];
  const rows=[];
  for(const e of fs.readdirSync(directory,{withFileTypes:true})){
    if(e.isSymbolicLink())throw Error('Session links require manual review');
    if(e.name.endsWith('.lock'))throw Error('Session writer lock exists; stop writers first');
    if(e.isFile()&&rootPattern.test(e.name))rows.push(e.name);
    if(e.isDirectory()&&new RegExp(`^${uuid}\\.archive$`,'i').test(e.name))for(const a of fs.readdirSync(path.join(directory,e.name),{withFileTypes:true})){if(!a.isFile()||a.isSymbolicLink())throw Error('Unexpected archive entry');rows.push(safeName(e.name+'/'+a.name));}
  }
  return rows.sort();
}
function snapshot(directory){return new Map(inventory(directory).map(name=>[name,digest(fs.readFileSync(path.join(directory,name)))]));}
function assertStable(directory,before,keyRaw){const after=snapshot(directory);if(canonical([...before])!==canonical([...after])||(fs.existsSync(path.join(directory,'key.json'))?fs.readFileSync(path.join(directory,'key.json'),'utf8'):null)!==keyRaw)throw Error('Session files changed during migration; no swap performed');}
function passwordKey(password,salt){if(typeof password!=='string'||password.trim().length<24)throw Error('Transfer password must contain at least 24 characters');return scryptSync(password.trim(),salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
function replacePaths(value,pairs){if(typeof value==='string'){for(const [old,next] of pairs)value=value.split(old).join(next);return value;}if(Array.isArray(value))return value.map(v=>replacePaths(v,pairs));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replacePaths(v,pairs)]));return value;}
function redact(value,secrets){if(typeof value==='string'){for(const secret of secrets)if(secret.length>=12)value=value.split(secret).join('[REDACTED_API_KEY]');return value.replace(/\b(?:sk-[A-Za-z0-9_-]{20,}|lsv2_(?:pt|sk)_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{40,}|ghp_[A-Za-z0-9]{30,})\b/g,'[REDACTED_API_KEY]');}if(Array.isArray(value))return value.map(v=>redact(v,secrets));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,typeof v==='string'&&/(?:api[_-]?key|encrypted[_-]?key)$/i.test(k)?'':redact(v,secrets)]));return value;}

export function exportSessions({directory,output,password,protect=dpapi,credentials=[],previousDirectory}){
  const before=snapshot(directory),keyRaw=fs.readFileSync(path.join(directory,'key.json'),'utf8'),key=keyAt(directory,protect),secrets=[];
  for(const file of credentials)if(fs.existsSync(file)){const config=json(file);if(config.encrypted_key)secrets.push(protect('decrypt',config.encrypted_key),config.encrypted_key);}
  const records=[...before].map(([name,sourceSha256])=>({name,sourceSha256,record:redact(decodeRecord(fs.readFileSync(path.join(directory,name)),key,name),secrets)}));
  let previousRecords=0;
  if(previousDirectory){
    const current=new Map(records.map(r=>[r.name,r]));
    for(const name of inventory(previousDirectory)){
      const raw=fs.readFileSync(path.join(previousDirectory,name));decodeRecord(raw,key,name);
      const row=current.get(name);if(!row)throw Error('Previous snapshot record has no current replacement');
      row.previousSha256=[digest(raw)];previousRecords++;
    }
  }
  assertStable(directory,before,keyRaw);
  const salt=randomBytes(16),derived=passwordKey(password,salt),payload={version:1,createdAt:new Date().toISOString(),records};
  const bundle={format:'job-session-transfer-v1',kdf:'scrypt-N32768-r8-p1',salt:salt.toString('base64'),...seal(brotliCompressSync(Buffer.from(JSON.stringify(payload))),derived)};
  fs.writeFileSync(output,JSON.stringify(bundle),{flag:'wx',mode:0o600});key.fill(0);derived.fill(0);
  return {active:records.filter(r=>rootPattern.test(r.name)&&!r.name.endsWith('.deleted.json')).length,deleted:records.filter(r=>r.name.endsWith('.deleted.json')).length,records:records.length,previousSnapshotRecords:previousRecords,sha256:digest(fs.readFileSync(output))};
}
export function openBundle(bundle,password){
  if(bundle.format!=='job-session-transfer-v1'||bundle.kdf!=='scrypt-N32768-r8-p1')throw Error('Unsupported transfer format');
  const key=passwordKey(password,Buffer.from(bundle.salt,'base64'));
  let payload;try{payload=JSON.parse(brotliDecompressSync(unseal(bundle,key),{maxOutputLength:512*1024*1024}).toString('utf8'));}catch{throw Error('Transfer password or authentication check failed');}finally{key.fill(0);}
  if(payload.version!==1||!Array.isArray(payload.records)||new Set(payload.records.map(r=>r.name)).size!==payload.records.length)throw Error('Invalid transfer inventory');
  for(const r of payload.records){safeName(r.name);if(r.record.id?.toLowerCase()!==group(r.name)||!Array.isArray(r.record.turns)||!/^\w{64}$/.test(r.sourceSha256)||r.previousSha256&&(!Array.isArray(r.previousSha256)||r.previousSha256.some(h=>!/^[a-f0-9]{64}$/.test(h))))throw Error('Invalid transfer record');}
  return payload;
}
export function importSessions({directory,bundle,password,pairs=[],protect=dpapi,check=false}){
  const payload=openBundle(json(bundle),password),before=snapshot(directory),keyFile=path.join(directory,'key.json'),keyRaw=fs.existsSync(keyFile)?fs.readFileSync(keyFile,'utf8'):null;
  let key,rotated=false;try{key=keyAt(directory,protect);}catch{key=randomBytes(32);rotated=true;}
  const incoming=new Map(payload.records.map(r=>[r.name,r]));
  const known=(row,hash)=>!!row&&(row.sourceSha256===hash||row.previousSha256?.includes(hash));
  if(rotated)for(const [name,hash] of before)if(!known(incoming.get(name),hash))throw Error('Unrecoverable destination key with unmatched existing records; originals retained');
  const conflicts=new Set();
  if(!rotated)for(const r of payload.records){
    const alternate=rootPattern.test(r.name)?r.name.endsWith('.deleted.json')?r.name.replace('.deleted.json','.json'):r.name.replace('.json','.deleted.json'):null;
    if(alternate&&before.has(alternate))conflicts.add(group(r.name));
    if(before.has(r.name)&&!known(r,before.get(r.name))){
      const existing=decodeRecord(fs.readFileSync(path.join(directory,r.name)),key,r.name);
      if(canonical(existing)!==canonical(replacePaths(r.record,pairs)))conflicts.add(group(r.name));
    }
  }
  const selected=payload.records.filter(r=>!conflicts.has(group(r.name))),report={checked:true,keyRotated:rotated,active:payload.records.filter(r=>rootPattern.test(r.name)&&!r.name.endsWith('.deleted.json')).length,records:payload.records.length,conflictSessions:conflicts.size,importedSessions:new Set(selected.map(r=>group(r.name))).size};
  if(check){key.fill(0);return report;}
  fs.mkdirSync(path.dirname(directory),{recursive:true});
  const suffix=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(3).toString('hex'),stage=directory+'.repair-stage-'+suffix,backup=directory+'.pre-repair-'+suffix,conflictDir=backup+'.conflicts';
  if(fs.existsSync(directory))fs.cpSync(directory,stage,{recursive:true,errorOnExist:true,force:false});else fs.mkdirSync(stage);
  const wrapped=rotated?{version:1,encrypted:protect('encrypt',key.toString('base64'))}:JSON.parse(keyRaw);
  fs.writeFileSync(path.join(stage,'key.json'),JSON.stringify(wrapped),{mode:0o600});
  for(const r of payload.records){const target=path.join(conflicts.has(group(r.name))?conflictDir:stage,r.name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,encodeRecord(replacePaths(r.record,pairs),key));}
  if(conflicts.size)fs.writeFileSync(path.join(conflictDir,'key.json'),JSON.stringify(wrapped),{mode:0o600});
  const stageKey=keyAt(stage,protect);for(const name of inventory(stage))decodeRecord(fs.readFileSync(path.join(stage,name)),stageKey,name);stageKey.fill(0);
  assertStable(directory,before,keyRaw);
  if(fs.existsSync(directory))fs.renameSync(directory,backup);
  try{fs.renameSync(stage,directory);}catch(error){if(fs.existsSync(backup))fs.renameSync(backup,directory);throw error;}
  key.fill(0);return {...report,applied:true,backup,conflictDirectory:conflicts.size?conflictDir:null,verifiedRecords:inventory(directory).length};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{
    const mode=process.argv[2],options={};for(let i=3;i<process.argv.length;i++){const arg=process.argv[i];if(arg==='--check')options.check=true;else if(arg.startsWith('--')&&process.argv[i+1]&&!process.argv[i+1].startsWith('--'))options[arg.slice(2)]=process.argv[++i];else throw Error('Invalid arguments');}
    const password=fs.readFileSync(options['password-file'],'utf8').trim();
    const result=mode==='export'?exportSessions({directory:options.directory,output:options.output,password,credentials:options.credentials?json(options.credentials):[],previousDirectory:options['previous-directory']}):mode==='import'?importSessions({directory:options.directory,bundle:options.bundle,password,pairs:options.pairs?json(options.pairs):[],check:!!options.check}):(()=>{throw Error('Expected export or import');})();
    process.stdout.write(JSON.stringify(result)+'\n');
  }catch(error){process.stderr.write(String(error.message)+'\n');process.exitCode=1;}
}

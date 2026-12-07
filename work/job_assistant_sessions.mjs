import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {brotliCompressSync,brotliDecompressSync,constants} from 'node:zlib';
import {windowsProtect} from './job_assistant_credentials.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {commitContext,entryId,evidenceReferences} from './assistant_context.mjs';
import {scrubDeletedPosting,scrubDeletedJobs,deletedJobKeys} from './job_deletion.mjs';

export const validSessionId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
export function createAssistantSessionStore(directory,{protect=windowsProtect,now=Date.now,database}={}){
  let keyPromise;
  const withoutDeleted=value=>database?scrubDeletedJobs(value,deletedJobKeys(database)):value;
  async function key(){
    keyPromise??=(async()=>{
      await fs.mkdir(directory,{recursive:true});const file=path.join(directory,'key.json');
      let encrypted;
      try{encrypted=JSON.parse(await fs.readFile(file,'utf8')).encrypted;}
      catch(error){if(error.code!=='ENOENT')throw error;const generated=randomBytes(32).toString('base64');const wrapped=await protect('encrypt',generated);
        try{await fs.writeFile(file,JSON.stringify({version:1,encrypted:wrapped}),{flag:'wx',mode:0o600});encrypted=wrapped;}
        catch(error){if(error.code!=='EEXIST')throw error;encrypted=JSON.parse(await fs.readFile(file,'utf8')).encrypted;}
      }
      const bytes=Buffer.from(await protect('decrypt',encrypted),'base64');if(bytes.length!==32)throw new Error('会话加密密钥无效');return bytes;
    })();
    try{return await keyPromise;}catch{keyPromise=undefined;throw new Error('本机会话加密不可用，请检查当前 Windows 账户权限');}
  }
  function fileFor(id){if(!validSessionId(id))throw new Error('会话编号无效');return path.join(directory,id+'.json');}
  async function read(id){
    const file=fileFor(id);let value;try{value=JSON.parse(await fs.readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw new Error('会话文件无法读取，原文件已保留');}
    let record;
    try{const decipher=createDecipheriv('aes-256-gcm',await key(),Buffer.from(value.iv,'base64'));decipher.setAuthTag(Buffer.from(value.tag,'base64'));
      const plain=Buffer.concat([decipher.update(Buffer.from(value.data,'base64')),decipher.final()]);
      record=JSON.parse((value.compression==='brotli'?brotliDecompressSync(plain,{maxOutputLength:20*1024*1024}):plain).toString('utf8'));
      if(record.id!==id||!Array.isArray(record.turns))throw new Error('Invalid record');
    }catch{throw new Error('会话无法解密或校验失败，原文件已保留');}
    if(!record.state?.contextMemory)commitContext(record,null);
    return withoutDeleted(record);
  }
  async function encryptedWrite(file,record){
    record=withoutDeleted(record);
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',await key(),iv);
    const plain=brotliCompressSync(Buffer.from(JSON.stringify(record)),{params:{[constants.BROTLI_PARAM_QUALITY]:4}});
    const data=Buffer.concat([cipher.update(plain),cipher.final()]);
    await writeJsonAtomic(file,{version:2,compression:'brotli',iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')});
  }
  async function write(record){
    const previous=await read(record.id);
    commitContext(record,previous);
    const keep=record.turns.slice(-80),kept=new Set(keep.map(entryId));
    // Archive before committing the hot window. Orphan files after a crash are
    // harmless: only IDs in the committed manifest can be read.
    const archiveIds=new Set(record.archiveIds||previous?.archiveIds||[]);
    const auditIds=new Set(record.auditIds||previous?.auditIds||[]);
    const revised=new Set((record.revisions||[]).flatMap(r=>(r.turns||[]).map(entryId)));
    async function archiveRow(row){
      const dir=path.join(directory,record.id+'.archive'),file=path.join(dir,encodeURIComponent(entryId(row))+'.json');
      await fs.mkdir(dir,{recursive:true});
      if(!await fs.stat(file).catch(error=>{if(error.code!=='ENOENT')throw error;return null;}))await encryptedWrite(file,{id:record.id,turns:[row]});
    }
    // Removed branches remain encrypted audit material, never active context.
    for(const revision of record.revisions||[])for(const row of revision.turns||[])if(!auditIds.has(entryId(row))){await archiveRow(row);auditIds.add(entryId(row));}
    for(const row of [...(previous?.turns||[]),...record.turns])if(!kept.has(entryId(row))&&!revised.has(entryId(row))){
      const id=entryId(row);if(!archiveIds.has(id)){
        await archiveRow(row);archiveIds.add(id);record.archiveContext=row.context;
      }
    }
    record.archiveIds=[...archiveIds];record.auditIds=[...auditIds];record.turns=keep;
    await encryptedWrite(fileFor(record.id),record);
  }
  async function readTurn(id,turnId){
    const record=await read(id);if(!record)throw Error('会话不存在');
    const hot=record.turns.find(r=>entryId(r)===turnId);if(hot)return hot;
    if(!record.archiveIds?.includes(turnId))throw Error('记录不存在或已不在当前会话分支');
    const value=JSON.parse(await fs.readFile(path.join(directory,id+'.archive',encodeURIComponent(turnId)+'.json'),'utf8'));
    const decipher=createDecipheriv('aes-256-gcm',await key(),Buffer.from(value.iv,'base64'));decipher.setAuthTag(Buffer.from(value.tag,'base64'));
    const plain=Buffer.concat([decipher.update(Buffer.from(value.data,'base64')),decipher.final()]);
    const payload=JSON.parse(brotliDecompressSync(plain,{maxOutputLength:20*1024*1024}).toString('utf8'));
    if(payload.id!==id||entryId(payload.turns?.[0]||{})!==turnId)throw Error('归档校验失败');return withoutDeleted(payload.turns[0]);
  }
  async function history(id,{offset=0,limit=20}={}){
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>40)throw Error('历史分页参数无效');
    const record=await read(id);if(!record)throw Error('会话不存在');
    const ids=[...(record.archiveIds||[]),...record.turns.map(entryId)];
    const rows=await Promise.all(ids.slice(offset,offset+limit).map(t=>readTurn(id,t)));
    return {total:ids.length,offset,next:offset+rows.length<ids.length?offset+rows.length:null,turns:rows.map(({context,...r})=>({...r,turn:{...r.turn,turnId:entryId(r)}}))};
  }
  async function readEvidence(id,{ref,position,offset=0,limit=10}={}){
    if(typeof ref!=='string'||ref.length>160||!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>40||position!==undefined&&(!Number.isInteger(position)||position<1))throw Error('结果引用参数无效');
    const separator=ref.indexOf(':');if(separator<1)throw Error('结果引用无效');
    const row=await readTurn(id,ref.slice(0,separator)),known=evidenceReferences(row).find(e=>e.ref===ref);if(!known)throw Error('结果引用不存在');
    const r=row.turn.result;
    if(known.kind==='statistics')return {...known,evidence:r.evidence.find(e=>ref.endsWith(':evidence:'+e.id))};
    const start=position===undefined?offset:position-1;if(start>=r.sources.length)throw Error('结果序号超出范围');
    return {...known,total:r.sources.length,offset:start,items:r.sources.slice(start,start+(position===undefined?limit:1)),notice:'原回答所保存的有序证据，不代表最新招聘状态。'};
  }
  // A filesystem lease also isolates the main server from the compatibility service.
  async function withLock(id,fn){
    fileFor(id);await fs.mkdir(directory,{recursive:true});const lock=path.join(directory,id+'.lock');let handle;
    try{handle=await fs.open(lock,'wx');}catch(error){
      if(error.code!=='EEXIST')throw error;
      const stat=await fs.stat(lock).catch(()=>null);
      if(stat&&now()-stat.mtimeMs>5*60*1000){await fs.unlink(lock).catch(()=>{});try{handle=await fs.open(lock,'wx');}catch{}}
      if(!handle)throw new Error('该会话正在处理，请等待回答完成后再操作');
    }
    try{return await fn();}finally{await handle.close();await fs.unlink(lock).catch(()=>{});}
  }
  const metadata=record=>({id:record.id,title:record.title,created:record.created,updated:record.updated,turn_count:record.turns.length+(record.archiveIds?.length||0),archived_turn_count:record.archiveIds?.length||0});
  return {read,write,readTurn,history,readEvidence,withLock,metadata,
    async purgeJob(plan){
      const files=await fs.readdir(directory).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
      for(const file of files){const id=file.replace(/\.json$/,'');if(!validSessionId(id))continue;
        await withLock(id,async()=>{
          const record=await read(id),clean=scrubDeletedPosting(record,plan);
          if(JSON.stringify(record)!==JSON.stringify(clean))await encryptedWrite(fileFor(id),clean);
          for(const turnId of new Set([...(record.archiveIds||[]),...(record.auditIds||[])])){
            const archive=path.join(directory,id+'.archive',encodeURIComponent(turnId)+'.json');
            let wrapped;try{wrapped=JSON.parse(await fs.readFile(archive,'utf8'));}catch(e){if(e.code==='ENOENT')continue;throw e;}
            const decipher=createDecipheriv('aes-256-gcm',await key(),Buffer.from(wrapped.iv,'base64'));decipher.setAuthTag(Buffer.from(wrapped.tag,'base64'));
            const plain=Buffer.concat([decipher.update(Buffer.from(wrapped.data,'base64')),decipher.final()]);
            const payload=JSON.parse(brotliDecompressSync(plain).toString('utf8')),scrubbed=scrubDeletedPosting(payload,plan);
            if(JSON.stringify(payload)!==JSON.stringify(scrubbed))await encryptedWrite(archive,scrubbed);
          }
        });
      }
    },
    async list(){
      let files;try{files=await fs.readdir(directory);}catch(error){if(error.code==='ENOENT')return [];throw error;}
      const rows=[];for(const file of files){const id=file.replace(/\.json$/,'');if(!validSessionId(id))continue;const record=await read(id);if(record)rows.push(metadata(record));}
      return rows.sort((a,b)=>b.updated-a.updated);
    },
    async rename(id,title){
      const name=String(title||'').trim();if(!name||name.length>80)throw new Error('会话名称需为1–80字');
      return withLock(id,async()=>{const record=await read(id);if(!record)throw new Error('会话不存在');record.title=name;await write(record);return metadata(record);});
    },
    async remove(id){return withLock(id,async()=>{await fs.rename(fileFor(id),path.join(directory,id+'.deleted.json')).catch(error=>{if(error.code!=='ENOENT')throw error;});return {deleted:true};});},
    async restore(id){return withLock(id,async()=>{const target=fileFor(id);if(await fs.stat(target).catch(()=>null))throw new Error('会话已恢复');await fs.rename(path.join(directory,id+'.deleted.json'),target);return metadata(await read(id));});},
  };
}

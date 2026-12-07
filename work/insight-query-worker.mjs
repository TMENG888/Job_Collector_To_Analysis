import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openQueryDatabase,classifierIdentity} from './insight-query-store.mjs';
import {roleClassifier} from './role-classifier-registry.mjs';
import {createRoleClassifierMatcher} from './data-analysis-classifier.mjs';
import {PROCESSING_HASH} from './job_processing_rules.mjs';
import {prepareHadoopFacts,queryFacts} from './insight-query-hadoop.mjs';
import {queryRefreshPolicy} from './insight-query-policy.mjs';

export function materializeRole({target,source,model,match,requirePrepared=false,ownTransaction=true,now=()=>new Date().toISOString(),onProgress=()=>{}}){
  const version=classifierIdentity(model),generation=randomUUID();
  const old=target.prepare('SELECT g.* FROM publications p JOIN generations g ON g.id=p.generation WHERE p.role=?').get(model.role);
  if(ownTransaction)source.exec('BEGIN');
  let classified=0,included=0,review=0,total=0;
  try{
    const revision=String(source.prepare("SELECT value FROM metadata WHERE key='revision'").get()?.value||'0');
    if(old?.version===version&&old.rules_hash===PROCESSING_HASH&&old.revision===revision)return {reused:true,role:model.role,classified:0};
    const fact=target.prepare('SELECT 1 FROM facts WHERE job_key=? AND content_hash=? AND rules_hash=?'),decision=target.prepare('SELECT decision FROM decisions WHERE role=? AND version=? AND job_key=? AND content_hash=?');
    const saveFact=target.prepare('INSERT OR IGNORE INTO facts VALUES(?,?,?,?)'),saveDecision=target.prepare('INSERT OR IGNORE INTO decisions VALUES(?,?,?,?,?)'),member=target.prepare('INSERT INTO members VALUES(?,?,?,?)');
    let key='';
    while(true){
      const rows=source.prepare('SELECT j.job_key,j.content_hash,j.raw FROM jobs j WHERE j.job_key>? AND EXISTS (SELECT 1 FROM memberships m JOIN tasks t ON t.task_id=m.task_id WHERE m.job_key=j.job_key AND t.archived=0) ORDER BY j.job_key LIMIT 200').all(key);if(!rows.length)break;
      target.exec('BEGIN IMMEDIATE');
      try{for(const row of rows){
        key=row.job_key;
        if(target.prepare("SELECT 1 FROM sqlite_master WHERE name='deleted_job_keys'").get()&&target.prepare('SELECT 1 FROM deleted_job_keys WHERE job_key=?').get(key))continue;
        total++;
        let raw;
        if(!fact.get(key,row.content_hash,PROCESSING_HASH)){
          if(requirePrepared)throw Error('岗位内容发生变化，等待下一轮Hadoop增量准备后再发布');
          raw=JSON.parse(row.raw);
          saveFact.run(key,row.content_hash,PROCESSING_HASH,JSON.stringify(queryFacts(raw)));
        }
        let d=decision.get(model.role,version,key,row.content_hash)?.decision;
        if(!d){raw??=JSON.parse(row.raw);d=match(raw).decision;if(!['include','review','exclude'].includes(d))throw Error('分类结果无效');saveDecision.run(model.role,version,key,row.content_hash,d);classified++;}
        if(d!=='exclude'){member.run(generation,key,row.content_hash,d);included+=Number(d==='include');review+=Number(d==='review');}
      }target.exec('COMMIT');}catch(error){target.exec('ROLLBACK');throw error;}
      onProgress({done:total,classified,included,review});
    }
    // The old generation remains readable throughout background processing.
    target.exec('BEGIN IMMEDIATE');
    try{target.prepare('INSERT INTO generations VALUES(?,?,?,?,?,?,?,?,?)').run(generation,model.role,version,PROCESSING_HASH,revision,now(),total,included,review);target.prepare('INSERT OR REPLACE INTO publications VALUES(?,?)').run(model.role,generation);
      const expired=target.prepare("SELECT id FROM generations WHERE role=? AND created<? AND id NOT IN (SELECT id FROM generations WHERE role=? ORDER BY created DESC LIMIT 3)").all(model.role,new Date(Date.now()-10*60*1000).toISOString(),model.role);
      for(const row of expired){target.prepare('DELETE FROM members WHERE generation=?').run(row.id);target.prepare('DELETE FROM generations WHERE id=?').run(row.id);}target.exec('COMMIT');
    }catch(error){target.exec('ROLLBACK');throw error;}
    return {role:model.role,generation,total,included,review,classified};
  }finally{if(ownTransaction)source.exec('ROLLBACK');}
}

// A shared source transaction pins all roles and Hadoop preparation to one revision.
export async function prepareRoleQueries({source,target,models,hadoop=false,prepareFacts=prepareHadoopFacts,resolveMatcher=spec=>spec.file?createRoleClassifierMatcher(spec.file,spec):roleClassifier(spec.role)}){
  const results=[];
  source.exec('BEGIN');
  try{
    const revision=String(source.prepare("SELECT value FROM metadata WHERE key='revision'").get()?.value||'0');
    const total=source.prepare('SELECT COUNT(*) n FROM jobs j WHERE EXISTS (SELECT 1 FROM memberships m JOIN tasks t ON t.task_id=m.task_id WHERE m.job_key=j.job_key AND t.archived=0)').get().n;
    const save=(spec,data)=>target.prepare('INSERT OR REPLACE INTO role_preparation VALUES(?,?)').run(spec.role,JSON.stringify({...data,role:spec.role,revision,updatedAt:new Date().toISOString()}));
    const needed=[];
    for(const spec of models){
      let version=classifierIdentity(spec);
      try{
        const matcher=resolveMatcher(spec);if(!matcher)throw Error('分类器文件不可读取');
        version=classifierIdentity(matcher.metadata);
        const old=target.prepare('SELECT g.* FROM publications p JOIN generations g ON g.id=p.generation WHERE p.role=?').get(spec.role);
        const deletionRevision=Number(source.prepare("SELECT value FROM metadata WHERE key='last_job_deletion_revision'").get()?.value||0);
        const policy=deletionRevision>Number(old?.revision||0)?{refresh:true,reason:'posting_deleted'}:queryRefreshPolicy(old,{version,rulesHash:PROCESSING_HASH,revision,total});
        if(!policy.refresh){save(spec,{status:'ready',version,policy,publication:old.id,progress:{done:old.total,total:old.total},message:policy.reason==='below_threshold'?'增长未达20%，沿用已发布岗位数据':'岗位数据可查询'});results.push({role:spec.role,reused:true,classified:0,policy});continue;}
        needed.push({spec,matcher,version,policy});
        save(spec,{status:'preparing_data',version,policy,message:'分类器已可用，正在准备查询数据'});
      }catch(error){save(spec,{status:'failed',version,error:String(error.message).slice(0,500),message:'岗位数据准备失败，可用旧版保留'});results.push({role:spec.role,error:String(error.message)});}
    }
    if(needed.length&&hadoop)try{await prepareFacts({source,target,ownTransaction:false});}catch(error){
      for(const {spec,version,policy} of needed)save(spec,{status:'failed',version,policy,error:String(error.message).slice(0,500),message:'Hadoop数据准备失败，尚未发布新结果'});
      throw error;
    }
    for(const {spec,matcher,version,policy} of needed){
      try{
        const progress=p=>save(spec,{status:'classifying',version,policy,progress:{done:p.done,total},classified:p.classified,message:`岗位分类 ${p.done}/${total}`});progress({done:0,classified:0});
        const result=materializeRole({target,source,model:{...matcher.metadata,role:spec.role},match:matcher.match,requirePrepared:hadoop,ownTransaction:false,onProgress:progress});
        save(spec,{status:'ready',version,policy,publication:result.generation,progress:{done:total,total},classified:result.classified,message:`岗位数据可查询，已纳入 ${result.included} 条`});results.push({...result,policy});
      }catch(error){save(spec,{status:'failed',version,policy,error:String(error.message).slice(0,500),message:'岗位分类失败，尚未发布新结果'});results.push({role:spec.role,error:String(error.message)});}
    }
    target.exec('DELETE FROM members WHERE generation NOT IN (SELECT id FROM generations)');
    return results;
  }finally{source.exec('ROLLBACK');}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const chunks=[];for await(const c of process.stdin)chunks.push(c);const args=JSON.parse(Buffer.concat(chunks));
    const lockFile=args.filename+'.lock';let lock;
    try{lock=await fs.open(lockFile,'wx');}catch(error){
      if(error.code!=='EEXIST')throw error;let running=false;
      const saved=JSON.parse(await fs.readFile(lockFile,'utf8'));try{process.kill(saved.pid,0);running=true;}catch{}
      if(running)process.exit(0);await fs.unlink(lockFile);lock=await fs.open(lockFile,'wx');
    }
    await lock.writeFile(JSON.stringify({pid:process.pid}));
    const target=openQueryDatabase(args.filename),source=new DatabaseSync(args.database,{readOnly:true});source.exec('PRAGMA busy_timeout=5000');
    try{
      const results=await prepareRoleQueries({source,target,models:args.models,hadoop:args.hadoop});
      target.prepare('INSERT OR REPLACE INTO worker_state VALUES(1,?)').run(JSON.stringify({results,at:new Date().toISOString()}));
      if(results.some(r=>r.error))throw Error(results.filter(r=>r.error).map(r=>`${r.role}: ${r.error}`).join('; '));
    }finally{source.close();target.close();await lock.close();await fs.unlink(lockFile);}
  }catch(error){console.error(error.stack);process.exitCode=1;}
}

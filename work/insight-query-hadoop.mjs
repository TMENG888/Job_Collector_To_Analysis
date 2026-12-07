import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {normalizeJobFields,PROCESSING_HASH} from './job_processing_rules.mjs';
import {skillRules} from './job_knowledge_schema.mjs';

export function queryFacts(raw){
  const norm=normalizeJobFields(raw),body=String(raw.job_description||'');
  return {...norm.fields,company:raw.company_name||raw.company||'',platform:raw.platform||'',salary:norm.fields.salary_midpoint_k,salaryUsable:norm.usability.salary,converted:!!norm.salary?.converted,skills:skillRules.filter(([,pattern])=>pattern.test(body)).map(([name])=>name)};
}
function docker(args,env){return new Promise((resolve,reject)=>{const child=spawn('docker',args,{windowsHide:true,env,stdio:['ignore','ignore','pipe']});let error='';child.stderr.on('data',d=>{error=(error+d).slice(-4000);});const timer=setTimeout(()=>child.kill(),20*60*1000);child.on('error',reject);child.on('close',code=>{clearTimeout(timer);code===0?resolve():reject(Error(`Hadoop增量准备失败（${code}）：${error.slice(-700)}`));});});}
export async function prepareHadoopFacts({source,target,runtime=process.env.CAREER_HADOOP_RUNTIME||'E:/Codex/work/20261122-hadoop-bridge',runDocker=docker,ownTransaction=true}){
  const disk=await fs.statfs(runtime);if(Number(disk.bavail)*Number(disk.bsize)<768*1024**2)throw Error('E盘剩余不足768MB，暂停Hadoop增量准备');
  const batch='query-'+randomUUID(),directory=path.join(runtime,'transfer/query-increments',batch);let handle,count=0,key='';
  const known=target.prepare('SELECT 1 FROM facts WHERE job_key=? AND content_hash=? AND rules_hash=?');
  if(ownTransaction)source.exec('BEGIN');
  try{
    while(true){const rows=source.prepare('SELECT job_key,content_hash,raw FROM jobs WHERE job_key>? ORDER BY job_key LIMIT 200').all(key);if(!rows.length)break;
      for(const row of rows){key=row.job_key;if(known.get(key,row.content_hash,PROCESSING_HASH))continue;
        if(!handle){await fs.mkdir(directory,{recursive:true});handle=await fs.open(path.join(directory,'input.jsonl'),'wx');}
        await handle.write(JSON.stringify({job_key:key,content_hash:row.content_hash,rules_hash:PROCESSING_HASH,data:JSON.stringify(queryFacts(JSON.parse(row.raw)))})+'\n');count++;
      }
    }
  }finally{if(ownTransaction)source.exec('ROLLBACK');await handle?.close();}
  if(!count)return {reused:true,rows:0};
  const compose=fileURLToPath(new URL('../scripts/hadoop/compose.yaml',import.meta.url)),env={...process.env,CAREER_HADOOP_RUNTIME:runtime};
  await runDocker(['compose','-f',compose,'--profile','batch','run','--rm','spark','--master','local[2]','--driver-memory','2g','--conf','spark.local.dir=/spark-work','/opt/bridge/query_increment.py','--batch',batch],env);
  const ads=path.join(directory,'ads');await fs.access(path.join(ads,'_SUCCESS'));
  const metrics=JSON.parse(await fs.readFile(path.join(directory,'metrics.json'),'utf8'));if(metrics.output!==count)throw Error('Hadoop增量数量核对失败');
  const files=(await fs.readdir(ads)).filter(f=>/^part-.*\.json$/.test(f));const save=target.prepare('INSERT OR IGNORE INTO facts VALUES(?,?,?,?)');let written=0;
  target.exec('BEGIN IMMEDIATE');try{
    for(const filename of files)for(const line of (await fs.readFile(path.join(ads,filename),'utf8')).split('\n').filter(Boolean)){const r=JSON.parse(line);if(r.rules_hash!==PROCESSING_HASH)throw Error('Hadoop规则版本不一致');save.run(r.job_key,r.content_hash,r.rules_hash,r.data);written++;}
    if(written!==count)throw Error('Hadoop发布行数不一致');target.exec('COMMIT');
  }catch(error){target.exec('ROLLBACK');throw error;}
  return {batch,rows:written,engine:'hdfs-spark'};
}

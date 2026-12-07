import fs from 'node:fs/promises';import path from 'node:path';import {parseArgs} from 'node:util';
import {createFullJobIndex,fullJobIndexConfig} from './matching_job_index.mjs';
import {createMatchingEmbeddings} from './matching_embeddings.mjs';
import {createInsightSupervised} from './insight-supervised.mjs';
import {createInsightQueryStore} from './insight-query-store.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
const {values}=parseArgs({options:{'data-dir':{type:'string'},directory:{type:'string'},model:{type:'string'},role:{type:'string',multiple:true},output:{type:'string'}}});
if(!values['data-dir']||!values.directory||!values.model||!values.output)throw Error('需要 --data-dir --directory --model --output；--role 可重复，不填则处理所有已就绪方向');
const dataDir=path.resolve(values['data-dir']),directory=path.resolve(values.directory);process.env.JOB_UI_DATA_DIR=dataDir;process.env.TEMP=path.join(directory,'temp');process.env.TMP=process.env.TEMP;await fs.mkdir(process.env.TEMP,{recursive:true});
const supervised=createInsightSupervised(dataDir),catalog=await supervised.catalog(),query=createInsightQueryStore({dataDir,database:knowledgeDatabasePath(dataDir),catalog:()=>supervised.catalog(),models:()=>supervised.assistantModels(),readOnly:true});
const roles=values.role||catalog.roles.filter(r=>r.status==='ready').map(r=>r.role),controller=new AbortController();process.once('SIGINT',()=>controller.abort(Error('用户停止')));
const configured=await fullJobIndexConfig(dataDir);const embeddings=createMatchingEmbeddings({dataDir,directory:path.join(directory,'vector-cache')});const builder=createFullJobIndex({directory,workers:3,modelDir:path.resolve(values.model),backend:configured&&path.resolve(configured.modelDir)===path.resolve(values.model)?configured.backend:undefined,profileDatabase:configured?.profileDatabase,embeddings});const results=[];
try{for(const role of roles){
 const ready=await query.matchingCandidates({role,filters:{}});if(ready.status!=='ready')throw Error(role+'数据尚未就绪：'+ready.status);
 console.log(JSON.stringify({role,phase:'start',jobs:ready.jobs.length,publication:ready.publication.id}));
 const start=Date.now();const result=await builder.build({role,jobs:ready.jobs,publication:ready.publication,signal:controller.signal,onProgress:p=>{if(p.done%50===0||p.done===p.total)console.log(JSON.stringify({role,seconds:Math.round((Date.now()-start)/1000),...p}));}});
 results.push({...result,seconds:(Date.now()-start)/1000});await fs.writeFile(values.output,JSON.stringify(results,null,2));console.log(JSON.stringify(results.at(-1)));
}}finally{query.close();}

import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields=['version','inputFile','role','count','schema','source','index','extractor','embedding','policy','threshold'];
export function samplingCheckpointIdentity({inputFile,role,count,schema,source,semantic}){
 if(source==null||!schema||!semantic||!Number.isFinite(semantic.index)||['extractor','embedding','policy'].some(k=>!semantic[k])||!Number.isFinite(semantic.threshold))return null;
 return {version:'fixed-semantic-samples-v1',inputFile,role,count,schema,source,index:semantic.index,extractor:semantic.extractor,embedding:semantic.embedding,policy:semantic.policy,threshold:semantic.threshold};
}
export function createSamplingCheckpoints(directory){
 const file=key=>path.join(directory,digest(key)+'.json');
 return {
  async read(key,identity){
   if(!identity)return {reason:'identity_unavailable'};
   let data;try{data=JSON.parse(await fs.readFile(file(key),'utf8'));}catch(e){if(e.code==='ENOENT')return {reason:'missing'};if(e instanceof SyntaxError)return {reason:'corrupt'};throw e;}
   if(!data?.identity||!data.payload||digest({identity:data.identity,payload:data.payload})!==data.checksum)return {reason:'corrupt'};
   const changed=fields.find(k=>JSON.stringify(identity[k])!==JSON.stringify(data.identity[k]));
   if(changed)return {reason:changed+'_changed'};
   const samples=data.payload.selected?.samples;
   if(!Array.isArray(samples)||samples.length!==identity.count||new Set(samples.map(s=>s.id)).size!==samples.length||samples.some(s=>!s.id||!s.body||!s.model_body))return {reason:'corrupt'};
   const payload=structuredClone(data.payload),recall=payload.selected.semanticRecall;
   if(!recall?.ready)return {reason:'not_ready'};
   payload.selected.semanticRecall={...recall,reused:true,incurredUsage:recall.incurredUsage||recall.usage,usage:{input:0,output:0,estimate:0,requests:0,unknown:0}};
   payload.selected.samplingCheckpoint={status:'reused',savedAt:data.savedAt};
   payload.source.rows=[];
   return {payload};
  },
  async save(key,identity,{source,selected}){
   if(!identity)return false;
   const payload={source:{total:source.total,scannedRows:source.scannedRows??source.rows.length,poolRows:source.rows.length,candidateRevision:source.candidateRevision},selected};
   await fs.mkdir(directory,{recursive:true});
   await writeJsonAtomic(file(key),{identity,payload,savedAt:new Date().toISOString(),checksum:digest({identity,payload})});return true;
  }
 };
}

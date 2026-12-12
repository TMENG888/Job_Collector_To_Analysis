import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';
import {createTargetTrainingReadiness} from './target-training-readiness.mjs';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
import {assessmentPatch} from './training-assessment-sync.mjs';
import {renderTrainingProgress} from '../job_collector_ui/public/insight-training-queue.js';

const versions={scope:'s',schema:'c',index:239,extractor:'x',embedding:'e',policy:'p'};
const role='AI全栈';
const job={id:'original',role,inputFile:'kb://all',trainingScope:'all',sampleCount:500,schemaId:'schema',status:'needs_validation',message:'仍有15391条待处理',updatedAt:'2026-12-11T02:45:23Z',schemaUsage:{input:946,output:1013,estimate:.01},semanticRecall:{coverage:{pending:15391},indexRevision:212}};
const saved={role,status:'ready',sufficient:true,versions,candidates:13071,usable:178657,coverage:{pending:0},annotationReadiness:{ready:true,status:'ready'},checkedAt:'2026-12-11T09:50:42Z'};
const assessment={...saved,compatible:true,identity:{role,scope:'kb://all',sampleCount:500,schemaId:'schema'}};
async function fixture(){
 const root='E:/Codex/temp/20261212-readiness-sync';await fs.mkdir(root,{recursive:true});
 const directory=await fs.mkdtemp(root+'/test-'),queueDir=path.join(directory,'queue'),savedDir=path.join(directory,'saved');
 const file=path.join(savedDir,createHash('sha256').update(JSON.stringify(role)).digest('hex'),'latest.json');
 await fs.mkdir(path.dirname(file),{recursive:true});await fs.mkdir(queueDir);
 await fs.writeFile(file,JSON.stringify(saved));await fs.writeFile(path.join(queueDir,'state.json'),JSON.stringify({version:1,jobs:[job]}));
 const current={...versions};let paid=0;
 const forbidden=async()=>{paid++;throw Error('polling must not execute preparation or training');};
 const service={schemas:{status:async()=>({approved:{id:'schema',sha256:'c'}}),draft:forbidden},samplingIdentity:async()=>({versions:current,threshold:.36}),prepareSampling:forbidden,start:forbidden,resume:forbidden};
 const reader=createTargetTrainingReadiness({directory:savedDir,service,modelFactory:forbidden,history:forbidden});
 const make=()=>createInsightTrainingQueue({directory:queueDir,service,readAssessment:r=>reader.readSaved(r)});
 return {directory,queue:make(),make,current,reader,paid:()=>paid,file};
}
test('latest validated assessment updates persisted original job without costs or paid work',async()=>{
 const f=await fixture();const results=await Promise.all([f.queue.list(),f.queue.list(),f.queue.list()]);
 const updated=results[0].jobs[0];assert.equal(updated.id,job.id);assert.equal(updated.status,'awaiting_confirmation');
 assert.equal(updated.semanticRecall.coverage.pending,0);assert.equal(updated.semanticRecall.indexRevision,239);
 assert.equal(updated.preparationHistory.semanticRecall.coverage.pending,15391);assert.deepEqual(updated.schemaUsage,job.schemaUsage);
 assert.match(updated.message,/13,071.*已达标.*待确认/);assert.doesNotMatch(updated.message,/15391/);
 assert.equal(results[2].jobs[0].updatedAt,updated.updatedAt);assert.deepEqual((await f.make().list()).jobs[0],updated);
 await assert.rejects(()=>f.queue.resume(job.id,{}),/确认/);assert.equal(f.paid(),0);
 assert.match(renderTrainingProgress(updated),/待确认继续训练/);assert.match(renderTrainingProgress(updated),/>继续训练<\/button>/);
});
test('all assessment version changes revoke readiness and old pending counts never return',async()=>{
 for(const key of Object.keys(versions)){
  const f=await fixture();await f.queue.list();f.current[key]='new';
  const stale=(await f.queue.list()).jobs[0];assert.equal(stale.status,'needs_validation',key);
  assert.equal(stale.savedAssessment.valid,false);assert.equal(stale.semanticRecall,null);assert.doesNotMatch(stale.message,/15391|已达标/);
  f.current[key]=versions[key];assert.equal((await f.queue.list()).jobs[0].status,'awaiting_confirmation');assert.equal(f.paid(),0);
 }
});
test('different identity, active runs, completed tasks and older snapshots cannot be adopted',()=>{
 for(const patch of [{role:'other'},{inputFile:'kb://task/other'},{trainingScope:'dataset'},{schemaId:'other'},{sampleCount:600},{runId:'run'},{status:'labeling'},{status:'completed'},{status:'cancelled'},{updatedAt:'2026-12-12T00:00:00Z'}])assert.equal(assessmentPatch({...job,...patch},assessment),null,JSON.stringify(patch));
 assert.equal(assessmentPatch(job,{...assessment,compatible:false}),null);
});
test('new insufficient assessment replaces readiness, while read failure fails closed',async()=>{
 const f=await fixture();await f.queue.list();await fs.writeFile(f.file,JSON.stringify({...saved,checkedAt:'2026-12-12T10:00:00Z',status:'needs_samples',sufficient:false,candidates:50,annotationReadiness:{ready:false,status:'needs_samples'}}));
 const insufficient=(await f.queue.list()).jobs[0];assert.equal(insufficient.status,'needs_samples');assert.match(insufficient.message,/50.*未达标/);
 await fs.writeFile(f.file,'{invalid');const unavailable=(await f.queue.list()).jobs[0];assert.equal(unavailable.status,'needs_validation');assert.equal(unavailable.savedAssessment.valid,false);assert.equal(f.paid(),0);
});
test('consultation and sidebar share original queue status without auto-start or repeated revisions',async()=>{
 const f=await fixture(),records=new Map();
 const repository={read:async id=>structuredClone(records.get(id)),write:async r=>records.set(r.id,structuredClone(r)),withLock:async(id,fn)=>fn()};
 const queries=[{id:'q',role,metric:'skills',question:'需求',filters:{city:['广州']}}];
 await repository.write({id:'chat',turns:[],state:{preparationConsultations:{task:{pending:{taskId:'task',plan:{queries}}}}}});
 const manager=createConsultationPreparation({directory:path.join(f.directory,'cards'),repository,training:f.queue,savedProbe:r=>f.reader.readSaved(r),store:{readiness:async()=>({status:'classifier_missing'})},collection:{},semantic:{}});
 const card=await manager.propose({conversationId:'chat',taskId:'task',role,queries,readiness:{status:'classifier_missing'}});
 assert.equal(card.trainingJobId,job.id);assert.equal(card.link.trainingStatus,'awaiting_confirmation');assert.match(card.message,/已达标/);
 const again=(await manager.status('chat')).preparations[0];const third=(await manager.status('chat')).preparations[0];assert.equal(again.revision,third.revision);
 const workspace=createCareerWorkspace({repository,training:f.queue});const sidebar=await workspace.status('chat');
 assert.equal(sidebar.artifacts[0].status,'awaiting_confirmation');assert.equal(sidebar.artifacts[0].message,card.message);assert.equal(sidebar.running,0);assert.equal(f.paid(),0);
});

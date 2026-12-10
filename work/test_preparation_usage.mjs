import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {sumPreparationUsage,preparationUsage} from './preparation-usage.mjs';
import {preparationCardHtml} from '../job_collector_ui/public/consultation-preparation.js';

test('missing prices stay unknown and reused evaluation is not billed again',()=>{
  assert.equal(sumPreparationUsage(),null);
  assert.deepEqual(sumPreparationUsage({input:80,output:20,estimate:.01},{input:20,estimate:null,unknown:1}),{input:100,output:20,estimate:null,unknown:1,unpriced:0});
  assert.equal(preparationUsage({pool:{reusedFrom:{role:'旧方向'},usage:{estimate:10}}}).evaluation,null);
  assert.equal(preparationUsage({pool:{status:'sources_possible',usage:{input:100,estimate:.01}}}).evaluation,null);
});
test('evaluation and training consent retain actions without a budget input',()=>{
  for(const confirmationStage of ['candidates','training']){
    const html=preparationCardHtml({id:'a',role:'测试方向',status:confirmationStage==='training'?'awaiting_training':'pending',confirmationStage,steps:[],usage:{evaluation:{input:1200,output:30,estimate:.0042},training:{input:5000,output:100,estimate:null,unknown:1}}});
    assert.doesNotMatch(html,/name="maxCost"|准备费用上限|调整范围和费用/);
    assert.match(html,/输入 1,200 \/ 输出 30 Token/);assert.match(html,/估算 ¥0.0042（非账单）/);
    assert.match(html,/费用待核对/);assert.match(html,/部分请求用量待核对/);
    assert.match(html,/data-preparation-action="confirm/);
  }
});
test('persisted evaluation usage survives pool refresh and training snapshots are not accumulated twice',async()=>{
  const root='E:/Codex/work/20261210-classifier-scope/usage-tests';await fs.mkdir(root,{recursive:true});
  const directory=await fs.mkdtemp(path.join(root,'run-'));
  const record={id:'session',state:{insightPending:{taskId:'task'}},turns:[]};
  const repository={read:async()=>structuredClone(record)};
  const available={sufficient:true,requiresSemanticRecall:false,usable:800,candidates:200,annotationReadiness:{ready:true},usage:{input:1234,output:56,estimate:.007}};
  let phase='classifier_missing',trainingCalls=0;
  const job={id:'job',schemaUsage:{input:100,output:20,estimate:.001},labelUsage:{input:2000,output:300,estimate:.008}};
  const opts={directory,repository,sourceProbe:async()=>({status:'sources_possible',needsCollection:false}),candidateProbe:async()=>available,pool:async()=>({...available,usage:null}),store:{readiness:async()=>({status:phase}),query:async()=>[],refresh:async()=>{}},training:{list:async()=>({busy:false,jobs:[]}),usageRecords:async()=>[job],enqueue:async()=>{trainingCalls++;return {id:'job',status:'queued'};},start:async()=>({id:'job'})},semantic:{},collection:{}};
  let manager=createConsultationPreparation(opts);
  const card=await manager.propose({conversationId:'session',taskId:'task',role:'测试方向',queries:[],readiness:{status:'classifier_missing'}});
  assert.equal(card.maxCost,null);
  await manager.decide({conversationId:'session',actionId:card.id,revision:card.revision,decision:'confirm'});await manager.tick();
  let current=(await manager.status('session')).preparations[0];assert.equal(current.status,'awaiting_training');assert.equal(trainingCalls,0);assert.equal(current.usage.evaluation.input,1234);
  manager=createConsultationPreparation(opts);current=(await manager.status('session')).preparations[0];assert.equal(current.usage.evaluation.input,1234);
  await manager.decide({conversationId:'session',actionId:card.id,revision:current.revision,decision:'confirm_training'});await manager.tick();
  const first=(await manager.status('session')).preparations[0],second=(await manager.status('session')).preparations[0];
  assert.equal(trainingCalls,1);assert.equal(second.usage.training.input,2100);assert.deepEqual(first.usage,second.usage);assert.equal(second.usage.evaluation.input,1234);
});

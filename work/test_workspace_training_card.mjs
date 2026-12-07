import test from 'node:test';
import assert from 'node:assert/strict';
import {trainingArtifactForAction,trainingReceiptAction,trainingProgressText,trainingOnlyTurn,trainingJobId} from '../job_collector_ui/public/workspace-training-card.js';
test('links training progress by job identity, never by shared role names',()=>{
 const artifacts=[{id:'wrong',jobId:'other',kind:'training',role:'智能体'},{id:'right',jobId:'job1',kind:'training',role:'智能体'}];
 assert.equal(trainingArtifactForAction({operation:'training',receipt:{id:'job1'}},artifacts).id,'right');
 assert.equal(trainingArtifactForAction({operation:'training',role:'智能体'},artifacts),null);
 assert.equal(trainingArtifactForAction({operation:'matching',receipt:{id:'job1'}},artifacts),null);
 assert.equal(trainingArtifactForAction({operation:'training',receipt:{id:'gone'}},artifacts),null);
});
test('only completed training decisions are inline receipts; pending and other operation cards remain',()=>{
 const turn=a=>({result:{action:a}});
 for(const status of ['submitted','failed','cancelled'])assert(trainingReceiptAction(turn({operation:'training',status,receipt:{message:'结果'}})));
 assert.equal(trainingReceiptAction(turn({operation:'training',status:'pending'})),null);
 assert.equal(trainingReceiptAction(turn({operation:'cancel_training',status:'pending'})),null);
 assert.equal(trainingReceiptAction(turn({operation:'matching',status:'submitted',receipt:{}})),null);
});
test('counts and percentages describe the current phase; fitting without a count is indeterminate',()=>{
 assert.deepEqual(trainingProgressText({status:'labeling',run:{progress:{done:48,total:500}}}),{percent:9.6,text:'标注 48 / 500 条（9.6%）'});
 assert.equal(trainingProgressText({status:'training',run:{progress:null}}),null);
 assert.equal(trainingProgressText({run:{progress:{done:0,total:0}}}),null);
 assert.equal(trainingProgressText({run:{progress:{done:NaN,total:500}}}),null);
 assert.equal(trainingProgressText({status:'classifying',run:{progress:{done:30,total:60,phase:'岗位分类'}}}).text,'岗位分类 30 / 60 条（50%）');
});
test('training controls carry task identity and only task-only replies may be folded',()=>{
 const action={id:'stop1',operation:'cancel_training',jobId:'job1',status:'pending',message:'停止训练？'};
 assert.equal(trainingJobId(action),'job1');
 assert.equal(trainingArtifactForAction(action,[{id:'a',kind:'training',jobId:'job1'}]).id,'a');
 const turn={answer:'停止训练？',result:{mode:'workspace',action}};
 assert.equal(trainingOnlyTurn(turn),true);
 assert.equal(trainingOnlyTurn({...turn,answer:'停止训练？另外这批样本不足，需要补充更多正例。'}),false);
 assert.equal(trainingOnlyTurn({...turn,warning:'失败详情'}),false);
 assert.equal(trainingOnlyTurn({...turn,result:{...turn.result,sources:[{key:'evidence'}]}}),false);
});

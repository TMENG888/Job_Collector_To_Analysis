import test from 'node:test';
import assert from 'node:assert/strict';
import {selectConsultationRoles,roleSelectionContext} from './consultation-role-selector.mjs';
import {consultationRoleOptions,registeredRoleNames} from './consultation-role-options.mjs';
const options=consultationRoleOptions({roles:[{role:'数据分析',status:'ready'},{role:'爬虫/数据采集',status:'ready'}]});
const plan={queries:[{role:'分析方向',question:'分析方向的技能',metric:'skills'},{role:'采集方向',question:'采集方向的技能',metric:'skills'}]};
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'};
const decision=(target_id,status,role_id=null)=>({target_id,status,role_id,reason:'目录语义判断'});
async function run(replies){
 const calls=[],requests=[];
 const result=await selectConsultationRoles({plan,options,env,requests,fetcher:async(url,args)=>{
  calls.push(JSON.parse(args.body));const reply=replies.shift();if(reply instanceof Error)throw reply;
  assert(reply,'unexpected extra request');
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({selections:reply})}}],usage:{prompt_tokens:10,completion_tokens:10}});
 }});return {result,calls,requests};
}
const first=()=>[decision('t1','matched',options[0].role_id),decision('t2','unmatched')];
test('matched catalog requires only one request and keeps thinking disabled',async()=>{
 const {result,calls}=await run([[decision('t1','matched',options[0].role_id),decision('t2','matched',options[1].role_id)]]);
 assert.equal(calls.length,1);assert.equal(result.length,2);assert.equal(calls[0].thinking.type,'disabled');
});
test('unmatched needs independent repeat; review receives only unresolved targets, no prior answer',async()=>{
 const {result,calls,requests}=await run([first(),[decision('t1','unmatched')]]);
 assert.equal(result[0].status,'matched');assert.equal(result[1].verification,'independent_unmatched');
 assert.deepEqual(JSON.parse(calls[1].messages[1].content).targets,[{target_id:'t1',role:'采集方向',questions:['采集方向的技能']}]);
 assert.equal(calls[1].messages.length,2);assert(!calls[1].messages.some(m=>m.role==='assistant'));
 assert.deepEqual(requests.map(r=>r.stage),['select_consultation_roles','review_consultation_roles']);
});
test('two agreeing reviews recover match and restore original target ID',async()=>{
 const {result,requests}=await run([first(),[decision('t1','matched',options[1].role_id)],[decision('t1','matched',options[1].role_id)]]);
 assert.equal(result[1].status,'matched');assert.equal(result[1].target_id,'t2');assert.equal(result[1].verification,'two_matching_reviews');
 assert.equal(requests[2].stage,'confirm_consultation_roles');assert(requests.every(r=>r.prompt_tokens===10));
});
for(const [label,reviews]of [
 ['disagreement',[[decision('t1','matched',options[1].role_id)],[decision('t1','unmatched')]]],
 ['review failure',[Error('service unavailable')]],
 ['confirmation failure',[[decision('t1','matched',options[1].role_id)],Error('service unavailable')]],
 ['uncertain review',[[decision('t1','uncertain')]]]
])test(label+' cannot mark classifier missing or contaminate matched direction',async()=>{
 const {result}=await run([first(),...reviews]);assert.equal(result[0].status,'matched');assert.equal(result[1].status,'uncertain');assert.equal(result[1].role_id,null);
});
test('registry metadata is catalog-owned, unknown names do not acquire aliases',()=>{
 assert.deepEqual(registeredRoleNames('不存在的方向'),[]);
 const context=roleSelectionContext(plan,options);
 assert.deepEqual(context.classifiers[0].registered_names,registeredRoleNames('数据分析'));
 assert.equal(context.classifiers[0].names_source,'existing_role_family_registry');
 assert.equal(context.targets[0].role,'分析方向');
});

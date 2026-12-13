import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {resolveProfileReference} from './profile_reference.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {validateCareerPlan} from './career_plan_contract.mjs';
import {profileCareerRequest} from './profile_request.mjs';

const message='我之前上传的那份数据挖掘岗位方向的简历适合哪些岗位呢';
const profile={summary:'服务开发',skills:[{name:'接口开发',evidence:'实现接口'}]};
const graph=async(plan,handlers)=>{for(const task of plan.tasks)await handlers[task.operation]({task,dependencies:{}});};
function fixture(result){
 const service=createProfilePreparation({directory:'E:/Codex/work/2026-12-08-profile-reference/'+randomUUID(),legacy:{list:async()=>[]},modelFactory:()=>({request:async(_prompt,data)=>typeof result==='function'?result(data):result,status:async()=>({usage:{input:1,output:1,requests:1,estimate:0}})})});
 return service;
}
test('missing named reference cannot fall back to an explicit ID, current profile or sole profile',async()=>{
 const service=fixture({kind:'missing',reference:'数据挖掘岗位方向的简历',profile_ids:[]});
 const saved=await service.library.create({name:'服务开发版',role:'后端',profile});
 for(const selection of [{},{profile_id:saved.profile_id},{reference:'数据挖掘岗位方向的简历',profile_id:saved.profile_id}]){
  const state={workspace:{profileId:saved.profile_id}},before=structuredClone(state);
  const r=await service.prepare({state,selection,body:{message}});
  assert.equal(r.status,'clarification');assert.match(r.message,/没有找到.*简历/);assert.equal(r.current,undefined);assert.deepEqual(state,before);
 }
});
test('source resolution fails closed and validates IDs and reference evidence',async()=>{
 const profiles=[{profile_id:'known',name:'实际资料'}];
 for(const result of [{kind:'matched',reference:'之前',profile_ids:['fake']},{kind:'missing',reference:'并未提及',profile_ids:[]},{kind:'matched',reference:'之前',profile_ids:[]}])await assert.rejects(resolveProfileReference({request:async()=>result},{message,profiles}));
 const service=fixture({broken:true}),saved=await service.library.create({name:'服务开发版',role:'后端',profile});
 assert.equal((await service.prepare({state:{workspace:{profileId:saved.profile_id}},body:{message}})).status,'clarification');
});
test('an unqualified new target can reuse the actual profile without requiring matching role labels',async()=>{
 const service=fixture(data=>data.reference?{kind:'matched',reference:data.reference,profile_ids:[data.profiles[0].profile_id]}:{kind:'unspecified',reference:'',profile_ids:[]});
 const saved=await service.library.create({name:'服务开发版',role:'后端',profile,sources:[{kind:'document',name:'原始个人资料.pdf'}]});
 const r=await service.prepare({state:{workspace:{profileId:saved.profile_id}},body:{message:'我想转做自动化运维，帮我看看机会'},role:'运维'});
 assert.equal(r.status,'ready');assert.equal(r.current.profile_id,saved.profile_id);assert.deepEqual((await service.catalog())[0].source_names,['原始个人资料.pdf']);
 const named=await service.prepare({state:{},selection:{reference:'原始个人资料.pdf'},body:{message:'用原始个人资料.pdf'}});assert.equal(named.current.profile_id,saved.profile_id);
});
test('unresolved identity blocks candidate reads and training preparation even if the intent omitted the reference',async()=>{
 const service=fixture({kind:'missing',reference:'数据挖掘岗位方向的简历',profile_ids:[]}),saved=await service.library.create({name:'服务开发版',role:'后端',profile});
 let reads=0,probes=0,composes=0;
 const record={id:randomUUID(),state:{workspace:{profileId:saved.profile_id}},turns:[],updated:1};
 const repository={read:async()=>record,withLock:(_id,fn)=>fn(),write:async()=>{},metadata:()=>({id:record.id})};
 const agent=createMixedCareerAgent({repository,graph,matching:{profileCatalog:service.catalog,prepareProfile:service.prepare},store:{matchingCandidates:async()=>{reads++;return {status:'classifier_missing'};}},workspace:{prepareMatchingGap:async()=>{probes++;return {};}},modelFactory:()=>({request:async()=>{composes++;return {};},status:async()=>({usage:{}})})});
 const plan=validateCareerPlan({type:'career_plan',targets:[{id:'t1',role:'数据挖掘',filters:{},count:3,market_metrics:[],market_when:'if_needed'}],preferences:{student:'',avoid_full_ownership:'',salary:''}},{message});
 const r=await agent.run({conversationId:record.id,message},{career_plan:plan});
 assert.equal(reads,0);assert.equal(probes,0);assert.equal(composes,0);assert.match(r.answer,/没有找到/);assert(!r.result.action);assert.equal(r.result.sources.length,0);
});
test('missing legacy profile also stops before candidate probing; no explanatory synthesis',async()=>{
 let reads=0;
 const record={id:randomUUID(),state:{},turns:[]};
 const agent=createMixedCareerAgent({repository:{read:async()=>record,withLock:(_id,f)=>f(),write:async()=>{},metadata:()=>({})},graph,matching:{},store:{matchingCandidates:async()=>{reads++;return {status:'classifier_missing'};}},modelFactory:()=>({request:async()=>{throw Error('no synthesis needed');},status:async()=>({usage:{}})})});
 const plan=validateCareerPlan({type:'career_plan',targets:[{id:'t1',role:'测试方向',filters:{},count:3,market_metrics:[],market_when:'if_needed'}],preferences:{student:'',avoid_full_ownership:'',salary:''}},{message:'推荐'});
 const r=await agent.run({conversationId:record.id,message:'推荐'},{career_plan:plan});assert.equal(reads,0);assert.match(r.answer,/请先上传简历/);assert(!r.answer.includes('###'));
});

test('trace regression: a semantic reference selects the real saved ID and reaches recommendation retrieval',async()=>{
 const text='如果使用运维简历，有哪些岗位比较适合我投递呢';let calls=0,queries=0,retrievals=0;
 const service=fixture(data=>{calls++;assert.equal(data.reference,'运维简历');assert.equal(data.proposed_profile_id,target.profile_id);return {kind:'matched',reference:'运维简历',profile_ids:[target.profile_id]};});
 const old=await service.library.create({name:'开发画像',role:'开发',profile});
 const target=await service.library.create({name:'运维实习生画像',role:'运维实习生',profile:{summary:'Linux',skills:[{name:'Linux',evidence:'Linux'}]},sources:[{kind:'document',name:'image.png'}]});
 const record={id:randomUUID(),state:{workspace:{profileId:old.profile_id}},turns:[],updated:1};
 const repository={read:async()=>record,withLock:(_id,fn)=>fn(),write:async()=>{},metadata:()=>({id:record.id})};
 const agent=createMixedCareerAgent({repository,matching:{prepareProfile:service.prepare,profileCatalog:service.catalog,retrieveCandidates:async({profile:p})=>{retrievals++;assert.equal(p.skills[0].name,'Linux');return {ranked:[],performance:{}};}},store:{matchingCandidates:async()=>{queries++;return {status:'ready',jobs:[],publication:{id:'fixture',version:'v:h'}};}},modelFactory:()=>({request:async()=>({opening:'暂无样本',advice:''}),status:async()=>({usage:{}})})});
 const plan=validateCareerPlan({type:'career_plan',profile_selection:{action:'select',profile_id:target.profile_id,reference:'运维简历',version:'current'},targets:[{id:'t1',role:'运维实习生',filters:{},count:3,market_metrics:[],market_when:'if_needed'}],preferences:{student:'',avoid_full_ownership:'',salary:''}},{message:text});
 const result=await agent.run({conversationId:record.id,message:text},{career_plan:plan});
 assert.equal(calls,1);assert.equal(queries,1);assert.equal(retrievals,1);assert.equal(record.state.workspace.profileId,target.profile_id);
 assert.equal(result.result.profile_id,target.profile_id);assert.equal(result.result.profile_version,target.version);assert.equal(result.result.profile_preparation.status,'ready');
 assert(!result.answer.includes('没有找到你指定的简历'));assert.equal((await service.library.get(old.profile_id)).version,old.version);
});

test('attachment update and ambiguous references cannot bypass identity verification',async()=>{
 const service=fixture(data=>({kind:'missing',reference:data.reference,profile_ids:[]}));
 const saved=await service.library.create({name:'既有资料',role:'开发',profile});
 const state={workspace:{profileId:saved.profile_id}},before=structuredClone(state);
 const result=await service.prepare({state,selection:{action:'update',reference:'另一份经历'},body:{message:'把附件补充到另一份经历',resume:'补充的技能内容'}});
 assert.equal(result.status,'clarification');assert.deepEqual(state,before);assert.equal((await service.library.get(saved.profile_id)).version,saved.version);
 const profiles=[{profile_id:'one',name:'第一份'},{profile_id:'two',name:'第二份'}];
 await assert.rejects(resolveProfileReference({request:async()=>({kind:'matched',reference:'第二份',profile_ids:['two']})},{message:'用第二份',reference:'第二份',selectedId:'one',profiles}),/不一致/);
 await assert.rejects(resolveProfileReference({request:async()=>({kind:'unspecified',reference:'',profile_ids:[]})},{message:'用第二份',reference:'第二份',profiles}),/尚未核实/);
});

test('resuming a pending request resolves the followup reference while preserving the original recommendation question',async()=>{
 const service=fixture(data=>{assert.equal(data.message,'用实习版');return {kind:'matched',reference:'实习版',profile_ids:[saved.profile_id]};});
 const saved=await service.library.create({name:'设计实习版',role:'设计',profile});
 const state={workspace:{profilePending:{selection:{action:'select',reference:'设计资料'},candidateIds:[saved.profile_id],roles:['设计'],filters:{},requests:[],rematch:true,body:{message:'用设计资料找岗位'}}}};
 const request=await profileCareerRequest({message:'用实习版'},{profile_library:{selection:{action:'select',profile_id:saved.profile_id,reference:'实习版'},target_roles:[],filters:{}}},state,{matching:{prepareProfile:service.prepare,profileCatalog:service.catalog},store:{}});
 assert.equal(request.body.message,'用设计资料找岗位');assert.equal(request.referenceMessage,'用实习版');
 const result=await service.prepare({state,selection:request.selection,body:request.body,referenceMessage:request.referenceMessage});
 assert.equal(result.status,'ready');assert.equal(result.current.profile_id,saved.profile_id);
});

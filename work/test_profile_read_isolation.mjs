import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {profileCareerRequest} from './profile_request.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
const id=randomUUID(),target={id:'t1',role:'爬虫',filters:{city:['广州']},count:3,market_metrics:[],market_when:'if_needed'};
const pending=()=>({selection:{action:'auto'},candidateIds:[id],body:{message:'你觉得我适合做爬虫吗？有没有推荐的岗位给我呢'},roles:['爬虫'],filters:{},requests:[],rematch:true,plan:{version:2,type:'career_plan',targets:[target],preferences:{}}});
const semantic=()=>({profile_library:{selection:{action:'read',profile_id:id,reference:'爬虫'},rematch:false,target_roles:[],filters:{}}});
test('trace regression: read stays read while explicit selection still resumes the pending target',async()=>{
 const state={workspace:{profilePending:pending()}},services={matching:{prepareProfile:()=>{},profileCatalog:async()=>[{profile_id:id,target_role:'爬虫'}]},store:{}};
 const request=await profileCareerRequest({message:'我想查看下我爬虫的求职画像'},semantic(),state,services);
 assert.equal(request.prepareOnly,true);assert.equal(request.resumePending,false);assert.equal(request.plan.targets.length,0);assert.equal(request.body.message,'我想查看下我爬虫的求职画像');assert.deepEqual(state.workspace.profilePending,pending());
 const selected=semantic();selected.profile_library.selection.action='select';
 const continuation=await profileCareerRequest({message:'就用爬虫画像继续推荐'},selected,state,services);
 assert.equal(continuation.resumePending,true);assert.equal(continuation.prepareOnly,false);assert.equal(continuation.plan.targets[0].role,'爬虫');assert.deepEqual(continuation.plan.targets[0].filters,{city:['广州']});
});
test('real graph read emits only profile stages, displays content, and makes no candidate/probe/model calls',async()=>{
 const record={id:randomUUID(),updated:1,turns:[],state:{workspace:{profilePending:pending()},careerPlan:{previous:true},careerResult:{previous:true},insightPlan:{previous:true}}},before=structuredClone(record.state),events=[];
 const current={profile_id:id,name:'爬虫版',version:'v1',current_version:'v1',profile:{summary:'负责网页采集',skills:[{name:'Python',evidence:'用Python开发采集服务'}],projects:[],business_experience:[]}};
 let reads=0,probes=0,models=0;
 const agent=createMixedCareerAgent({repository:{read:async()=>record,write:async()=>{},withLock:(_id,f)=>f(),metadata:()=>({id:record.id})},matching:{profileCatalog:async()=>[{profile_id:id,target_role:'爬虫'}],prepareProfile:async()=>({status:'ready',current,steps:[],usage:{},message:'已读取爬虫画像。'})},store:{matchingCandidates:async()=>{reads++;throw Error('must not query');}},workspace:{prepareMatchingGap:async()=>{probes++;throw Error('must not probe');}},modelFactory:()=>({request:async()=>{models++;throw Error('must not synthesize');},status:async()=>({usage:{}})})});
 const r=await agent.run({conversationId:record.id,message:'我想查看下我爬虫的求职画像'},semantic(),{emit:e=>events.push(e)});
 assert.equal(reads,0);assert.equal(probes,0);assert.equal(models,0);assert.equal(r.result.action,undefined);assert.match(r.answer,/右侧画像面板/);assert.doesNotMatch(r.answer,/Python|AI漫剧|训练/);
 assert.deepEqual(r.result.profile_view,{profile_id:id,version:'v1',name:'爬虫版'});assert.equal(r.result.open,'profile');
 assert.deepEqual(record.state.workspace.profilePending,before.workspace.profilePending);
 for(const field of ['careerPlan','careerResult','insightPlan'])assert.deepEqual(record.state[field],before[field]);
 assert.deepEqual(events.filter(e=>e.type==='tool_start').map(e=>e.tool),['prepare_profile','compose_answer']);
});
test('reading a different profile does not switch the active matching identity',async()=>{
 const service=createProfilePreparation({directory:'E:/Codex/work/2026-12-08-profile-read-trace/'+randomUUID(),legacy:{list:async()=>[]},modelFactory:()=>({request:async(_prompt,data)=>({kind:'matched',reference:data.reference,profile_ids:[data.proposed_profile_id]}),status:async()=>({usage:{}})})});
 const current=await service.library.create({name:'产品版',role:'产品',profile:{skills:[]}}),other=await service.library.create({name:'设计版',role:'设计',profile:{skills:[]}});
 const state={workspace:{profileId:current.profile_id,profileVersion:current.version}};
 const before=structuredClone(state);
 const result=await service.prepare({state,body:{message:'查看设计版'},selection:{action:'read',reference:'设计版',profile_id:other.profile_id}});
 assert.equal(result.current.profile_id,other.profile_id);assert.deepEqual(state,before);assert.match(result.message,/读取/);
});

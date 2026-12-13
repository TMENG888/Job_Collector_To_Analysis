import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {profileEntities,applyProfileDelta} from './profile_delta.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {publicProfileAction} from './profile_confirmation.mjs';
import {profileConfirmationHtml} from '../job_collector_ui/public/profile-confirmation.js';
const raw={summary:'Python',skills:[{name:'Python',evidence:'Python'}],projects:[{name:'采集服务',responsibility:'采集接口',evidence:'负责采集接口'}],business_experience:[],query_facets:['Python','Python','Python','Python'],matching_query:'Python',unknowns:['学历未明确']};
const message='采集服务是我自己部署上线的，后面也一直是我维护';
const change=p=>({op:'add',entity:'responsibility',id:'',parent_id:p.projects[0].id,field:'',value:'部署上线并持续维护采集服务',evidence:message});
test('stable IDs and field edits preserve unrelated data, no full object replacement or fabricated evidence',()=>{
 const p=profileEntities(raw,'seed'),c=change(p),a=applyProfileDelta(p,{changes:[c]},{seed:'seed',sourceText:message,draftId:'d'});
 assert.deepEqual(a.profile.skills,p.skills);assert.deepEqual(a.profile.unknowns,p.unknowns);assert.deepEqual(a.profile.projects[0].responsibilities[0],p.projects[0].responsibilities[0]);assert.equal(a.profile.projects[0].responsibilities.length,2);
 const id=a.profile.projects[0].responsibilities[1].id;
 const edit=applyProfileDelta(a.profile,{changes:[{...c,op:'replace',id,field:'text',value:'仅维护'}]},{seed:'seed',sourceText:message,draftId:'e'});
 assert.equal(edit.profile.projects[0].responsibilities[1].id,id);
 const removed=applyProfileDelta(edit.profile,{changes:[{...c,op:'remove',id,field:'',value:null}]},{seed:'seed',sourceText:message,draftId:'r'});assert.equal(removed.profile.projects[0].responsibilities.length,1);
 for(const bad of [{...c,evidence:'虚构原话'},{...c,parent_id:'missing'},{...c,op:'replace',entity:'project',id:p.projects[0].id,parent_id:'',field:'responsibilities',value:[]},{...c,op:'remove',id:'missing',value:null}])assert.throws(()=>applyProfileDelta(p,{changes:[bad]},{seed:'seed',sourceText:message,draftId:'x'}));
 assert.throws(()=>applyProfileDelta(a.profile,{changes:[c]},{seed:'seed',sourceText:message,draftId:'d2'}),/已存在/);
});
async function fixture(rematch=true){
 const dir='E:/Codex/temp/20261126-profile-confirmation/'+randomUUID();let reads=0,calls=0;
 const preparation=createProfilePreparation({directory:dir,legacy:{list:async()=>[]},modelFactory:()=>({request:async(prompt,input)=>{if(input.profiles)return {kind:'unspecified',reference:'',profile_ids:[]};calls++;return prompt.includes('只看事实')?{complete:true,consistent:true,preserved:true,issues:[]}:{changes:[change(input.current_profile)]};},status:async()=>({usage:{input:1,output:1,requests:1,estimate:0}})})});
 const initial=await preparation.library.create({name:'爬虫版',role:'爬虫',profile:profileEntities(raw,'seed')});
 const repository=createAssistantSessionStore(dir+'/sessions',{protect:async(_op,value)=>value});const id=randomUUID();await repository.write({id,created:Date.now(),updated:Date.now(),state:{workspace:{profileId:initial.profile_id,profileVersion:initial.version}},turns:[]});
 const matching={prepareProfile:preparation.prepare,profileCatalog:preparation.catalog,profileLibrary:preparation.library,commitProfileDraft:preparation.commitDraft};
 const agent=createMixedCareerAgent({repository,matching,store:{matchingCandidates:async()=>{reads++;return {status:'classifier_missing'};}},modelFactory:()=>({request:async()=>({opening:'已完成查询',advice:'缺分类器'}),status:async()=>({usage:{}})})});
 const semantic={profile_library:{selection:{action:'update',profile_id:initial.profile_id},requests:[],rematch,target_roles:['爬虫'],filters:{}}};
 const turn=await agent.run({conversationId:id,message},semantic);const body={conversationId:id,actionId:turn.result.action.id,decision:'confirm'};
 return {preparation,initial,agent,body,turn,repository,matching,semantic,reads:()=>reads,calls:()=>calls};
}
test('real graph waits for confirmation; simultaneous repeats commit and query only once',async()=>{
 const f=await fixture();assert.equal(f.turn.result.status,'pending_confirmation');assert.equal(f.reads(),0);assert.equal((await f.preparation.library.get(f.initial.profile_id)).version,f.initial.version);
 assert.equal(f.turn.result.action.rematch,true);assert(!('draft' in f.turn.result.action));
 const [a,b]=await Promise.all([f.agent.decide(f.body),f.agent.decide(f.body)]);
 assert.equal(f.reads(),1);assert.equal(b.replayed,true);assert.equal(a.result.profile_version,b.result.profile_version);assert.equal((await f.preparation.catalog())[0].versions.length,2);
 assert.equal(a.result.targets[0].target.role,'爬虫');assert(a.trace.some(s=>s.tool==='commit_profile_delta'));
 assert.equal(a.user_task.id,f.turn.user_task.id);assert.equal(Object.keys((await f.repository.read(f.body.conversationId)).state.userTasks.tasks).length,1);
});
test('cancel makes no change and blocks later confirmation',async()=>{
 const f=await fixture();await f.agent.decide({...f.body,decision:'cancel'});await f.agent.decide(f.body);assert.equal(f.reads(),0);assert.equal((await f.preparation.catalog())[0].versions.length,1);
});
test('save-only confirms without matching and public card omits private draft',async()=>{
 const f=await fixture(false);assert.equal(f.turn.result.action.rematch,false);const t=await f.agent.decide(f.body);assert.equal(t.result.status,'completed');assert.equal(f.reads(),0);
 assert(!JSON.stringify(publicProfileAction({...f.turn.result.action,draft:{candidate:'secret'},continuation:{resume:'secret'}})).includes('secret'));
 const html=profileConfirmationHtml({...f.turn.result.action,title:'<img onerror=bad>',changes:[{operation:'replace',label:'职责',before:'旧',after:'新',evidence:'<script>'}]});assert(html.includes('确认更新画像'));assert(html.includes('调整内容'));assert(!html.includes('<script>'));assert(html.includes('<del>旧</del> → <ins>新</ins>'));
});
test('adjust invalidates old card and creates a new confirmation',async()=>{
 const f=await fixture();await f.agent.decide({...f.body,decision:'adjust'});await f.agent.decide(f.body);assert.equal(f.reads(),0);
 const t=await f.agent.run({conversationId:f.body.conversationId,message:'调整内容，保留本轮部署维护职责'},f.semantic);assert.equal(t.result.status,'pending_confirmation');assert.notEqual(t.result.action.id,f.body.actionId);assert.equal((await f.preparation.catalog())[0].versions.length,1);
});
test('changed base regenerates draft and never overwrites latest profile',async()=>{
 const f=await fixture();const latest=await f.preparation.library.commit({id:f.initial.profile_id,baseVersion:f.initial.version,profile:{...f.initial.profile,unknowns:['外部更新']}});
 const t=await f.agent.decide(f.body);assert.equal(t.result.status,'pending_confirmation');assert.equal(t.result.action.base_version,latest.version);assert.equal(f.reads(),0);assert.equal((await f.preparation.catalog())[0].versions.length,2);
});
test('save failure retains old profile; browser cannot supply a candidate',async()=>{
 const f=await fixture();await assert.rejects(f.agent.decide({...f.body,candidate:{}}),/只能包含/);f.matching.commitProfileDraft=async()=>{throw Error('模拟磁盘失败');};
 const t=await f.agent.decide(f.body);assert.equal(t.result.status,'failed');assert.equal(f.reads(),0);assert.equal((await f.preparation.library.get(f.initial.profile_id)).version,f.initial.version);
});
test('expired cards and tampered drafts cannot save or match',async()=>{
 const f=await fixture();let rec=await f.repository.read(f.body.conversationId);rec.state.workspace.actions[0].expiresAt=1;await f.repository.write(rec);
 assert.equal((await f.agent.decide(f.body)).result.status,'expired');assert.equal(f.reads(),0);
 const g=await fixture();rec=await g.repository.read(g.body.conversationId);rec.state.workspace.actions[0].draft.candidate.skills=[];await g.repository.write(rec);
 assert.equal((await g.agent.decide(g.body)).result.status,'failed');assert.equal((await g.preparation.catalog())[0].versions.length,1);assert.equal(g.reads(),0);
});

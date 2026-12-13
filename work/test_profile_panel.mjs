import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createProfilePreparation} from './profile_preparation.mjs';
import {profileEntities} from './profile_delta.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createProfilePanel} from './profile_panel.mjs';
import {profileDetailHtml} from '../job_collector_ui/public/profile-panel.js';
const raw={summary:'Python',skills:[{name:'Python',evidence:'使用Python'}],projects:[],business_experience:[],query_facets:['Python','Python','Python','Python'],matching_query:'Python',unknowns:[]};
async function fixture(){
  const dir=`E:/Codex/temp/20261208-profile-panel/${randomUUID()}`;let reads=0,calls=0;
  const preparation=createProfilePreparation({directory:dir,legacy:{list:async()=>[]},modelFactory:()=>({request:async(prompt,input)=>{
    calls++;
    if(prompt.includes('只看事实'))return {complete:true,consistent:true,preserved:true,issues:[]};
    const p=input.current_profile,m=input.message;
    return {changes:[m.includes('删除')?{op:'remove',entity:'skill',id:p.skills.find(s=>s.name==='SQL').id,parent_id:'',field:'',value:null,evidence:m}:m.includes('修改')?{op:'replace',entity:'skill',id:p.skills.find(s=>s.name==='SQL').id,parent_id:'',field:'qualification',value:'基础使用',evidence:m}:{op:'add',entity:'skill',id:'',parent_id:'',field:'',value:{name:'SQL'},evidence:m}]};
  },status:async()=>({usage:{input:1,output:1,requests:1,estimate:0}})})});
  const a=await preparation.library.create({name:'数据工程版',role:'数据工程',profile:profileEntities(raw,'a'),sources:[{kind:'document',name:'sample.pdf',text:'使用Python',material_ids:['real-file']}]});
  const b=await preparation.library.create({name:'后端版',role:'后端开发',profile:profileEntities({...raw,skills:[{name:'Java',evidence:'使用Java'}]},'b')});
  const repository=createAssistantSessionStore(dir+'/sessions',{protect:async(_op,v)=>v}),id=randomUUID();
  await repository.write({id,created:Date.now(),updated:Date.now(),state:{workspace:{profileId:a.profile_id,profileVersion:a.version,profileVersionMode:'current',profileResults:{[a.profile_id]:[{profile_version:a.version}]},matchingFilters:{city:['上海']}}},turns:[]});
  const matching={prepareProfile:preparation.prepare,profileCatalog:preparation.catalog,profileLibrary:preparation.library,commitProfileDraft:preparation.commitDraft};
  const agent=createMixedCareerAgent({repository,matching,store:{matchingCandidates:async()=>{reads++;throw Error('must not match');}},modelFactory:()=>({request:async()=>{throw Error('must not compose');},status:async()=>({usage:{}})})});
  const panel=createProfilePanel({repository,matching});return {a,b,id,panel,agent,preparation,repository,reads:()=>reads,calls:()=>calls};
}
test('panel reads current saved profile without matchingId or paid extraction; view does not select',async()=>{
  const f=await fixture(),view=await f.panel.view({conversationId:f.id});
  assert.equal(view.current.profile_id,f.a.profile_id);assert.equal(view.current.sources[0].material_ids[0],'real-file');
  await f.panel.view({conversationId:f.id,profileId:f.b.profile_id});assert.equal((await f.repository.read(f.id)).state.workspace.profileId,f.a.profile_id);
  assert.equal(f.calls(),0);assert.equal(f.reads(),0);
  const selected=await f.panel.select({conversationId:f.id,profileId:f.b.profile_id});assert(selected.session.updated);
  const state=(await f.repository.read(f.id)).state.workspace;assert.equal(state.profileId,f.b.profile_id);assert.equal(state.matchingFilters,undefined);
  await assert.rejects(f.panel.view({conversationId:f.id,profileId:randomUUID()}),/不在可用目录/);
});
test('panel add/edit/delete use real draft confirmation, preserve other profiles and reject stale bases',async()=>{
  const f=await fixture();let base=f.a.version;
  for(const message of ['新增技能：我使用SQL做查询','修改技能SQL，掌握程度为基础使用','删除技能SQL']){
    const turn=await f.panel.edit({conversationId:f.id,profileId:f.a.profile_id,baseVersion:base,message},(...args)=>f.agent.run(...args));
    assert.equal(turn.result.status,'pending_confirmation');assert.equal(turn.result.action.rematch,false);
    const waiting=await f.panel.view({conversationId:f.id});assert.equal(waiting.current.version,base);assert.equal(waiting.actions.length,1);
    assert(!JSON.stringify(waiting.actions).includes('candidate_hash'));
    await f.agent.decide({conversationId:f.id,actionId:turn.result.action.id,decision:'confirm'});
    const saved=await f.panel.view({conversationId:f.id});assert.notEqual(saved.current.version,base);assert(saved.matching_stale);base=saved.current.version;
    if(message.startsWith('新增'))assert(saved.current.profile.skills.some(s=>s.name==='SQL'));
    if(message.startsWith('修改'))assert.equal(saved.current.profile.skills.find(s=>s.name==='SQL').qualification,'基础使用');
    if(message.startsWith('删除'))assert(!saved.current.profile.skills.some(s=>s.name==='SQL'));
  }
  assert.equal((await f.preparation.library.get(f.b.profile_id)).version,f.b.version);assert.equal(f.reads(),0);
  await assert.rejects(f.panel.edit({conversationId:f.id,profileId:f.a.profile_id,baseVersion:f.a.version,message:'新增SQL'},()=>{throw Error('must not run');}),/已更新/);
});
test('explicit historical version is read exactly without changing active identity or falling back',async()=>{
  const f=await fixture(),before=(await f.repository.read(f.id)).state;
  await f.preparation.library.commit({id:f.b.profile_id,baseVersion:f.b.version,profile:{...f.b.profile,summary:'新版能力概述'}});
  const old=await f.panel.view({conversationId:f.id,profileId:f.b.profile_id,version:f.b.version});
  assert.equal(old.current.version,f.b.version);assert.notEqual(old.current.version,old.current.current_version);
  assert.notEqual(old.current.profile.summary,'新版能力概述');
  assert.deepEqual((await f.repository.read(f.id)).state,before);
  await assert.rejects(f.panel.view({conversationId:f.id,profileId:f.b.profile_id,version:f.a.version}),/版本不存在/);
  await assert.rejects(f.panel.view({conversationId:f.id,version:f.b.version}),/必须提供画像身份/);
  assert.equal(f.calls(),0);assert.equal(f.reads(),0);
});

test('panel safely renders evidence and does not present inferred scores or imaginary files',()=>{
  const html=profileDetailHtml({active_id:'a',current:{profile_id:'a',name:'<img src=x onerror=bad>',revision:2,version:'v',current_version:'v',profile:raw,sources:[{kind:'legacy',name:'',material_ids:[]}],policy:{summary:'不限',facts:[{label:'本科',evidence:[{text:'本科在读'}]}]}},evidence_note:'分类证据'});
  assert(!html.includes('<img'));assert(html.includes('本科在读'));assert(!html.includes('[object Object]'));assert(!html.includes('data-material-id='));assert(html.includes('历史画像来源记录'));
});

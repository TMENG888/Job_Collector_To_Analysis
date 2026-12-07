import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createCollectionControl,collectionOnlyIndex} from './job_assistant_collection.mjs';
import {validateCollectionDraftEdit,collectionDraftView} from './collection_draft_edit.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {routingContext} from './assistant_context.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {mentionedCollectionPlatforms} from './collection_platforms.mjs';

const root='E:/Codex/temp/m21-draft-edit';await fs.mkdir(root,{recursive:true});
const cities=['北京','上海','广州','深圳','杭州','成都'];
async function fixture(){
 let now=Date.now(),creates=0,starts=0,lastCreated;
 const state={history:[],filters:{},recent:[],compared:[],collectionFocused:'old-project-manager',insightPending:{message:'爬虫岗位在深圳，经验越高，薪资增长如何呢',plan:{queries:[]}},consultationTask:{id:'salary-task'}};
 const control=createCollectionControl({baseUrl:'http://127.0.0.1:8789',storageDir:root,getCities:()=>cities,now:()=>now,diskProbe:async()=>({bavail:10e9,bsize:1}),resourceGuard:async()=>{},fetcher:async(url,options={})=>{
   if(options.method==='POST'&&url.pathname==='/api/tasks'){creates++;lastCreated={id:'fixture-task',status:'ready',...JSON.parse(options.body)};return Response.json({task:lastCreated});}
   if(options.method==='POST'&&url.pathname.endsWith('/run')){starts++;lastCreated.status='running';return Response.json({ok:true});}
   if(url.pathname==='/api/tasks/fixture-task')return Response.json({task:lastCreated});
   throw Error('Unexpected collector access: '+url.pathname);
 }});
 const first=await control.prepare({action:'create_start',label:'测试工程师岗位采集',keywords:['测试工程师'],cities,platforms:['zhaopin','job51'],pace:'safe'},state,'帮我爬取下测试工程师的数据');
 const edit=(message,operation='replace',values=['深圳'])=>({action_id:state.collectionDraftFocus,base_version:state.actions.at(-1).version,subject:'测试工程师',changes:{cities:{operation,values,evidence:message}}});
 return {state,control,first,edit,now:()=>now,advance:ms=>{now+=ms;},counts:()=>({creates,starts,lastCreated})};
}
test('模型edit在旧薪资与旧任务上下文中通过，保留未修改字段',async()=>{
 for(const message of ['只需要深圳的','「测试工程师」采集范围限定为深圳','只要深圳','限定深圳','城市改为深圳','深圳就够了，其他城市不要']){
  const f=await fixture(),before=structuredClone(f.state),edit=f.edit(message);
  const v=validateRecognizedIntent({type:'collection',operation:'edit',...edit},{state:f.state,message,now:f.now()});
  assert.equal(v.route,'collection');assert.deepEqual(v.collection_edit,edit);
  const result=await f.control.edit(v.collection_edit,f.state,message),p=result.action;
  assert.deepEqual(p.config,{...f.first.action.config,cities:['深圳']});assert.equal(p.version,2);assert.equal(p.replaces_action_id,f.first.action.id);
  assert.equal(f.state.actions[0].status,'cancelled');assert.equal(f.state.collectionDraftFocus,p.id);
  assert.equal(f.state.collectionFocused,before.collectionFocused);assert.deepEqual(f.state.insightPending,before.insightPending);
  assert.deepEqual(f.counts(),{creates:0,starts:0,lastCreated:undefined});
 }
});
test('增加、删除和放开城市逐步合并，模型不重写旧字段',async()=>{
 const f=await fixture();await f.control.edit(f.edit('只需要深圳的'),f.state,'只需要深圳的');
 await f.control.edit(f.edit('再加广州','add',['广州']),f.state,'再加广州');assert.deepEqual(f.state.actions.at(-1).config.cities,['深圳','广州']);
 await f.control.edit(f.edit('广州不要了','remove',['广州']),f.state,'广州不要了');assert.deepEqual(f.state.actions.at(-1).config.cities,['深圳']);
 const all=f.edit('地点放开','all',[]);await f.control.edit(all,f.state,'地点放开');assert.deepEqual(f.state.actions.at(-1).config.cities,cities);
});
test('错误目标、版本、证据、空范围和越界字段不改变草稿',async()=>{
 const f=await fixture(),before=structuredClone(f.state),message='只需要深圳的';
 const bads=[{...f.edit(message),action_id:'foreign'},{...f.edit(message),base_version:2},{...f.edit(message),subject:'项目经理'}, {...f.edit(message),changes:{cities:{operation:'replace',values:['广州'],evidence:message}}}, {...f.edit(message),changes:{cities:{operation:'replace',values:['火星'],evidence:'只需要火星的'}}}, {...f.edit(message),changes:{execute:true}}, {...f.edit(message),changes:{cities:{operation:'replace',values:[],evidence:message}}}];
 for(const b of bads){await assert.rejects(f.control.edit(b,f.state,message));assert.deepEqual(f.state,before);}
 await assert.rejects(f.control.edit(f.edit('广州不要了','replace',['广州']),f.state,'广州不要了'));
 await assert.rejects(f.control.edit(f.edit('对'),f.state,'对'));
 await assert.rejects(f.control.edit(f.edit('不要修改，保留深圳'),f.state,'不要修改，保留深圳'));
 assert.deepEqual(f.state,before);
});
test('仅创建草稿不升级启动，字段修改保持原授权',async()=>{
 const f=await fixture();f.state.actions.at(-1).action='create';
 const edited=await f.control.edit(f.edit('限定深圳'),f.state,'限定深圳');assert.equal(edited.action.action,'create');
});
test('过期重新生成，取消或已执行不能恢复；多目标消歧',async()=>{
 const f=await fixture();f.advance(11*60*1000);const next=await f.control.edit(f.edit('限定深圳'),f.state,'限定深圳');assert.ok(next.action.expires_at>f.now());
 for(const status of ['cancelled','submitted','executing']){f.state.actions.at(-1).status=status;await assert.rejects(f.control.edit(f.edit('限定深圳'),f.state,'限定深圳'));}
 const g=await fixture();g.state.actions.push({...structuredClone(g.state.actions[0]),id:'another',subject:'数据分析',config:{...g.first.action.config,keywords:['数据分析']}});delete g.state.collectionDraftFocus;
 assert.equal(collectionDraftView(g.state,g.now()).current,null);
 await assert.rejects(g.control.edit({...g.edit('只需要深圳的'),action_id:g.first.action.id},g.state,'只需要深圳的'));
 const explicit={...g.edit('测试工程师只需要深圳的'),action_id:g.first.action.id};await g.control.edit(explicit,g.state,'测试工程师只需要深圳的');assert.equal(g.state.actions.find(p=>p.id==='another').status,'pending');
});
test('渠道、关键词、节奏、条数局部变更与证据核对',async()=>{
 const f=await fixture(),message='渠道只用智联招聘，关键词增加自动化测试，节奏改为快速，目标200条';
 const edit={...f.edit(message),changes:{platforms:{operation:'replace',values:['zhaopin'],evidence:'渠道只用智联招聘'},keywords:{operation:'add',values:['自动化测试'],evidence:'关键词增加自动化测试'},pace:{operation:'replace',value:'fast',evidence:'节奏改为快速'},target_rows:{operation:'replace',value:200,evidence:'目标200条'}}};
 const result=await f.control.edit(edit,f.state,message);assert.deepEqual(result.action.config.cities,cities);assert.deepEqual(result.action.config.platforms,['zhaopin']);assert.equal(result.action.config.target_rows,200);assert.equal(result.action.config.pace,'fast');
 const cancelLimit={...f.edit('取消目标条数'),changes:{target_rows:{operation:'replace',value:null,evidence:'取消目标条数'}}};await f.control.edit(cancelLimit,f.state,'取消目标条数');assert.equal(f.state.actions.at(-1).config.target_rows,null);
});

test('渠道简称与代码通过两层校验；只改渠道保留北京和其他配置',async()=>{
 for(const message of ['还有爬智联的就行','只爬智联','渠道只用智联招聘','仅用ZHAOPIN']){
  const f=await fixture();await f.control.edit(f.edit('需要北京的就行','replace',['北京']),f.state,'需要北京的就行');
  const previous=structuredClone(f.state.actions.at(-1));
  const edit={...f.edit(message),changes:{platforms:{operation:'replace',values:['zhaopin'],evidence:message}}};
  const recognized=validateRecognizedIntent({type:'collection',operation:'edit',...edit},{state:f.state,message,now:f.now()});
  assert.equal(recognized.route,'collection');
  const result=await f.control.edit(recognized.collection_edit,f.state,message);
  assert.deepEqual(result.action.config,{...previous.config,platforms:['zhaopin']});
  assert.equal(f.state.actions.find(a=>a.id===previous.id).status,'cancelled');assert.equal(result.action.version,3);
  assert.equal(f.counts().creates,0);assert.equal(f.counts().starts,0);
 }
 const f=await fixture();
 for(const [message,operation,values,expected] of [['只爬智联','replace',['zhaopin'],['zhaopin']],['再加51job','add',['job51'],['zhaopin','job51']],['智联不要了','remove',['zhaopin'],['job51']]]){
  const result=await f.control.edit({...f.edit(message),changes:{platforms:{operation,values,evidence:message}}},f.state,message);assert.deepEqual(result.action.config.platforms,expected);
 }
 assert.deepEqual(mentionedCollectionPlatforms('只用51JOB和智联'),['job51','zhaopin']);
 assert.deepEqual(mentionedCollectionPlatforms('notzhaopin / zhaopin_fake'),[]);
 const before=structuredClone(f.state);
 for(const [message,values] of [['只用BOSS',['boss']],['渠道换一下',['made_up_platform']],['选那一个',['liepin']]]){
  const edit={...f.edit(message),changes:{platforms:{operation:'replace',values,evidence:message}}};
  assert.equal(validateRecognizedIntent({type:'collection',operation:'edit',...edit},{state:f.state,message,now:f.now()}).route,'clarify');
  await assert.rejects(f.control.edit(edit,f.state,message));assert.deepEqual(f.state,before);
 }
});

test('渠道以模型可选项为准，不要求原话名称、证据或操作关键词',async()=>{
 const f=await fixture();
 for(const [message,change,expected] of [
  ['那个就够了',{operation:'replace',values:['zhaopin']},['zhaopin']],
  ['另一个也行',{operation:'add',values:['job51'],evidence:'模型归纳的渠道变更'},['zhaopin','job51']],
  ['留第一个',{operation:'remove',values:['job51']},['zhaopin']],
 ]){
  const edit={...f.edit(message),changes:{platforms:change}};
  const recognized=validateRecognizedIntent({type:'collection',operation:'edit',...edit},{state:f.state,message,now:f.now()});assert.equal(recognized.route,'collection');
  const result=await f.control.edit(recognized.collection_edit,f.state,message);assert.deepEqual(result.action.config.platforms,expected);
 }
 const all=await f.control.edit({...f.edit('这些都用上'),changes:{platforms:{operation:'all'}}},f.state,'这些都用上');assert.ok(all.action.config.platforms.includes('zhaopin'));assert.ok(!all.action.config.platforms.includes('liepin'));
 const before=structuredClone(f.state);
 for(const change of [{operation:'replace',values:[]},{operation:'replace',values:['fake']},{operation:'execute',values:['zhaopin']},{operation:'all',values:['fake']}]){
  await assert.rejects(f.control.edit({...f.edit('换成那个'),changes:{platforms:change}},f.state,'换成那个'));assert.deepEqual(f.state,before);
 }
 assert.equal(f.counts().creates,0);assert.equal(f.counts().starts,0);
});
test('保存会话并执行新版：旧卡无效，并发重复确认只创建一次',async()=>{
 const f=await fixture(),dir=await fs.mkdtemp(root+'/session-'),repository=createAssistantSessionStore(dir,{protect:async(op,v)=>op==='encrypt'?Buffer.from(v).toString('base64'):Buffer.from(v,'base64').toString(),now:f.now});
 const id=randomUUID();await repository.write({id,title:'M21',created:f.now(),updated:f.now(),state:f.state,turns:[]});
 const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'};
 const agent=createChatAgent({repository,collectionControl:f.control,getModel:async()=>env,intentRecognition:true,now:f.now,fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({type:'collection',operation:'edit',...f.edit('只需要深圳的')})},finish_reason:'stop'}]})});
 try{
  const turn=await agent.run(collectionOnlyIndex,{conversationId:id,message:'只需要深圳的'});assert.deepEqual(turn.result.action.config.cities,['深圳']);assert.equal(turn.trace[0].tool,'collection_edit_draft');
  assert.equal(turn.task.version,1);assert.deepEqual(turn.task.pending_questions,[]);
  const saved=await repository.read(id);assert.deepEqual(saved.turns[0].turn.task.pending_questions,[]);assert.equal(saved.state.collectionDraftFocus,turn.result.action.id);assert.equal(routingContext(saved.state).active_user_task.id,turn.result.action.id);
  await agent.action({conversationId:id,actionId:f.first.action.id,decision:'confirm'});assert.equal(f.counts().creates,0);
  const concurrent=await Promise.allSettled([1,2].map(()=>agent.action({conversationId:id,actionId:turn.result.action.id,decision:'confirm'})));
  assert.ok(concurrent.some(r=>r.status==='fulfilled'));
  for(const r of concurrent)if(r.status==='rejected')assert.match(r.reason.message,/正在处理/);
  await agent.action({conversationId:id,actionId:turn.result.action.id,decision:'confirm'});
  assert.equal(f.counts().creates,1);assert.equal(f.counts().starts,1);assert.deepEqual(f.counts().lastCreated.cities,['深圳']);
  const final=await repository.read(id);assert.equal(final.state.collectionDraftFocus,undefined);assert.equal(final.state.collectionFocused,'fixture-task');
  const view=await agent.view(id);assert.equal(view.turns[0].turn.result.action.status,'submitted');
 }finally{agent.close();}
});

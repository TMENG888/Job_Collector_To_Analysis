import test from 'node:test';
import assert from 'node:assert/strict';
import {renderConsultationAnswer,composeConsultationAnswer} from './consultation-answer.mjs';
import {answerFailureBlock} from './answer-number-guard.mjs';
import {createInsightQueryAgent} from './fixture-consultation-selector.mjs';
const plan={version:2,role:'通用职业咨询',followup:false,queries:[],background:['技术说明']};
const render=(text,evidence=[])=>renderConsultationAnswer({blocks:[{type:'text',text,refs:evidence.map(e=>e.id)}]},{plan,evidence})[0].text;
test('technical identifiers and versions retain their exact display',()=>{
  for(const text of ['Docker、K8s、CI/CD','K8s岗位需要部署经验，HTML5岗位需要前端基础。','HTML5、CSS3、Vue3、IPv6、OAuth2','Python 3.11、Node.js 22.1、HTTP/2、TLS1.3','GPT-4o、S3、BGE-M3、Qwen3.7'])assert.equal(render(text),text);
});
test('verified values resolve beside technical identifiers; invalid refs remain rejected',()=>{
  const e={id:'q1',role:'开发',metric:'salary',statistics:{count:80,median:20},items:[]};
  assert.equal(render('K8s相关样本{{q1.count}}条，中位数{{q1.median}}K/月。',[e]),'K8s相关样本80条，中位数20K/月。');
  assert.throws(()=>render('K8s中位数{{q1.missing}}K',[e]),/数字引用不存在/);
});
test('experience wording beside a verified salary does not trigger a paid retry',async()=>{
  const requests=[];let calls=0;
  const text='5 年以上可以再按经验档比较。整体中位数是{{q1.median}}K/月。';
  const evidence=[{id:'q1',role:'开发',metric:'salary',statistics:{count:80,salary_count:80,median:20},items:[]}];
  const blocks=await composeConsultationAnswer({message:'比较薪资',plan:{...plan,queries:[evidence[0]],background:[]},evidence,requests,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},fetcher:async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify({blocks:[{type:'text',text,refs:['q1']}]})},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:30}});}});
  assert.equal(calls,1);assert.equal(requests.length,1);assert.equal(blocks[0].text,'5 年以上可以再按经验档比较。整体中位数是20K/月。');assert.equal(blocks[0].incomplete,undefined);
});
test('failure feedback claims saved query results only when evidence exists',()=>{
  const empty=answerFailureBlock(Error('validation'),[]);assert.doesNotMatch(empty.text,/已保留.*查询结果/);assert.match(empty.text,/未查询岗位数据/);assert.equal(empty.incomplete,true);
  assert.match(answerFailureBlock(Error('validation'),[{id:'q1'}]).text,/已保留本轮查询结果/);
});
test('general consultation failure remains pending and does not claim saved evidence',async()=>{
  const rows=new Map(),repository={read:async id=>rows.get(id)?structuredClone(rows.get(id)):null,write:async r=>rows.set(r.id,structuredClone(r)),withLock:async(_id,fn)=>fn(),metadata:r=>({id:r.id,updated:r.updated})};
  const agent=createInsightQueryAgent({repository,store:{roleOptions:async()=>[],query:async()=>{throw Error('must not query');}},workspace:{},collection:{},getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({blocks:[{type:'text',text:'没有依据的薪资{{q1.median}}K。',refs:[]}]})},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:10}})});
  const turn=await agent.run({message:'通用技术说明'},{route:'career',plan});
  assert.equal(turn.result.status,'partial');assert.equal(turn.result.evidence.length,0);assert.doesNotMatch(turn.answer,/已保留.*查询结果/);assert.ok(turn.blocks.some(b=>b.incomplete));
});

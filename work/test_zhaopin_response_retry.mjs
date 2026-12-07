import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchZhaopinSessionPage,collectZhaopinSession} from './direct_zhaopin_session.mjs';
const city={name:'成都',code:'801'},session={cookie:'fixture-not-a-credential'};
const ok={code:200,data:{count:1,isEndPage:1,list:[{number:'job-1',name:'数据标注'}]}};
const reply=(body,status=200)=>({status,text:async()=>JSON.stringify(body)});
const pageOf=options=>JSON.parse(new TextDecoder().decode(options.body)).pageIndex;

test('invalid page retries after 15/30 seconds without advancing or committing invalid rows',async()=>{
 const pages=[],delays=[],events=[],commits=[];
 const request=async(_url,options)=>{pages.push(pageOf(options));return reply(pages.length<3?{code:200,data:{count:422}}:ok);};
 const result=await collectZhaopinSession('数据标注',city,{request,session,startPage:7,wait:async ms=>{delays.push(ms);assert.equal(commits.length,0);},onRetry:event=>events.push(event),onProgress:async p=>commits.push(p)});
 assert.deepEqual(pages,[7,7,7]);assert.deepEqual(delays,[15000,30000]);assert.equal(commits.length,1);assert.equal(result.rows.length,1);assert.equal(result.endReached,true);assert.equal(events[0].diagnostic.listIsArray,false);
});

test('permanent malformed response stops at three requests and preserves prior page checkpoint',async()=>{
 const pages=[],commits=[],delays=[];
 const request=async(_url,options)=>{const page=pageOf(options);pages.push(page);return reply(page===6?{code:200,data:{count:422,isEndPage:0,list:ok.data.list}}:{code:200,data:{list:[],count:422,isEndPage:0}});};
 await assert.rejects(()=>collectZhaopinSession('数据标注',city,{request,session,startPage:6,wait:async ms=>delays.push(ms),onRetry:()=>{},onProgress:async p=>commits.push(p)}),error=>error.code==='invalid_response'&&error.retryAttempts===2&&/断点/.test(error.message));
 assert.deepEqual(pages,[6,7,7,7]);assert.equal(commits.length,1);assert.equal(commits[0].nextPage,7);assert.deepEqual(delays,[15000,30000]);
});

test('login, challenge, rate limits, cooldowns and non-JSON responses never enter structural retry',async()=>{
 const cases=[()=>reply({},401),()=>reply({},403),()=>reply({},429),()=>reply({code:401}),()=>reply({code:101}),()=>reply({code:200,data:{isVerification:1}}),()=>reply({code:200,data:{statusCode:429}}),()=>reply({code:500,message:'请重新登录'}),()=>({status:200,text:async()=>'<html>安全验证</html>'}),()=>{throw Object.assign(Error('cooldown'),{code:'origin_cooldown'});}];
 for(const response of cases){let calls=0,waits=0;const request=async()=>{calls++;return response();};request.penalize=async()=>{};
  await assert.rejects(()=>fetchZhaopinSessionPage(request,'数据标注',city,7,session,20,{wait:async()=>{waits++;},onRetry:()=>{}}));assert.equal(calls,1);assert.equal(waits,0);
 }
});

test('challenge appearing during a delayed retry stops immediately',async()=>{
 let calls=0,penalties=0;const delays=[];const request=async()=>reply(++calls===1?{code:500}:{code:200,data:{isVerification:1}});request.penalize=async()=>{penalties++;};
 await assert.rejects(()=>fetchZhaopinSessionPage(request,'数据标注',city,7,session,20,{wait:async ms=>delays.push(ms),onRetry:()=>{}}),{code:'verification_required'});
 assert.equal(calls,2);assert.equal(penalties,1);assert.deepEqual(delays,[15000]);
});

test('valid page and explicit empty last page need no retry',async()=>{
 for(const body of [ok,{code:200,data:{count:0,isEndPage:1,list:[]}}]){
  let calls=0;const result=await fetchZhaopinSessionPage(async()=>{calls++;return reply(body);},'数据标注',city,7,session,20,{wait:async()=>assert.fail('unexpected wait')});
  assert.equal(calls,1);assert.equal(result.endPage,true);
 }
});

test('retry diagnostics retain structural facts without response secrets or content',async()=>{
 const events=[];let calls=0;const request=async()=>reply(++calls===1?{code:500,message:'private-text',access_token:'private-token',data:{count:20,list:null}}:ok);
 await fetchZhaopinSessionPage(request,'数据标注',city,7,session,20,{wait:async()=>{},onRetry:e=>events.push(e)});
 assert.equal(events[0].diagnostic.code,500);assert.doesNotMatch(JSON.stringify(events),/private-text|private-token|fixture-not-a-credential/);
});

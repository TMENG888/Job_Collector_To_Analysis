import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {recoverSchemaJson} from './schema_json_fallback.mjs';
import {createAnnotationSchemas,recoverAnnotationSchemaContent,validateAnnotationSchema} from './insight-annotation-schema.mjs';
import {createRecruiterModel} from './job-recruiter-model.mjs';
const role='物流运营',inputFile='kb://all';
function fixture(){
 const item={title:'物流运营专员',duties:'处理运输计划与订单异常',reason:'主要交付运输计划'};
 return {schema_version:'job-annotation-schema-v2',role,definition:'负责物流运输计划与运营',retrieval:{title_keywords:['物流运营','运输计划'],duty_keywords:['运输调度','订单异常处理'],adjacent_keywords:[],skill_keywords:['运力调度'],business_keywords:[]},classification:{include:['物流运输运营'],exclude:['纯软件开发'],review:['未说明主要职责'],positive_examples:[item,{...item}],negative_examples:[{...item},{...item,reason:'反例末项'}]},semantics:Object.fromEntries(['skills','tasks'].map(f=>[f,{definition:f,include:['具体能力'],exclude:['通用素质'],normalization:[]}]))};
}
const broken=()=>JSON.stringify(fixture()).replace('"反例末项"}', '"反例末项"');
test('missing nested brace is recovered without changing any field values',()=>{
 const recovered=recoverAnnotationSchemaContent(broken(),role);
 assert.deepEqual(recovered.value,fixture());assert.equal(recovered.recovery.edits.length,1);assert.equal(recovered.recovery.edits[0].value,'}');
});
test('generic punctuation defects: root braces, missing commas, closing arrays, trailing commas',()=>{
 for(const [raw,expected] of [['"x":1,"y":["a"]',{x:1,y:['a']}],['{"x":1 "y":2}',{x:1,y:2}],['{"x":[1,2}',{x:[1,2]}],['{"x":1,}',{x:1}],['{"x":[1,2,]}',{x:[1,2]}]])assert.deepEqual(recoverSchemaJson(raw).value,expected);
 const text=JSON.stringify(fixture());assert.deepEqual(recoverAnnotationSchemaContent(text.slice(1,-1),role).value,fixture());
});
test('punctuation inside quoted content is never edited',()=>{
 const value=fixture();value.definition='路径 \\data\\job 与 "引号"、{},[]:';
 const text=JSON.stringify(value).slice(0,-1);assert.deepEqual(recoverAnnotationSchemaContent(text,role).value,value);
});
test('incomplete fields, wrong types or role cannot be rescued by syntax recovery',()=>{
 for(const mutate of [s=>delete s.classification,s=>delete s.semantics.tasks,s=>delete s.retrieval.skill_keywords,s=>s.classification.positive_examples=[],s=>s.role='其他方向',s=>s.definition=123,s=>s.retrieval.skill_keywords='运力调度']){
  const v=fixture();mutate(v);assert.throws(()=>recoverAnnotationSchemaContent(JSON.stringify(v).slice(0,-1),role));
 }
});
test('blank, prose, truncated strings, duplicates, multi-result and excessive damage are rejected',()=>{
 for(const raw of ['  ','包含 role、classification、semantics、retrieval 即可','{"x":"missing','{"x":1,"x":2','{"x":1}{"y":2}','{"x":','{"x":[','{"x":{','{"x":[1,','{'+Array.from({length:10},(_,i)=>'"a'+i+'":1').join(' ')+'}'])assert.throws(()=>recoverSchemaJson(raw),undefined,raw);
});
const root='E:/Codex/temp/2026-12-03-schema-fallback';await fs.mkdir(root,{recursive:true});
test('schema workflow recovers once, saves raw audit, and preserves approved version on later invalid data',async()=>{
 const directory=await fs.mkdtemp(root+'/service-');let response=broken(),calls=0;
 const model=createRecruiterModel({dataDir:directory,runtimeDir:directory+'/model',credentials:{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_API_KEY:'fixture-secret',JOB_ASSISTANT_MODEL:'deepseek-flash'}),status:async()=>({configured:true,provider_id:'deepseek',model:'deepseek-flash'})},fetcher:async()=>{calls++;return {ok:true,json:async()=>({model:'deepseek-flash',usage:{prompt_tokens:10,completion_tokens:20},choices:[{finish_reason:'stop',message:{content:response}}]})};}});
 const service=createAnnotationSchemas(directory,{directory,model}),draft=await service.draft({inputFile,role,shareConfirmed:true});
 assert.equal(calls,1);assert.deepEqual(draft.schema,validateAnnotationSchema(fixture(),role));assert.equal(draft.jsonRecovery.edits.length,1);
 const attempt=JSON.parse(await fs.readFile(directory+'/attempts/'+draft.sourceAttemptId+'.json','utf8'));assert.equal(attempt.rawContent,broken());assert.equal(attempt.jsonRecovery.edits.length,1);
 const approved=await service.approve({inputFile,role,id:draft.id,confirmed:true});
 response='{"role":"物流运营"';await assert.rejects(service.draft({inputFile,role,shareConfirmed:true}));assert.equal(calls,2);assert.equal((await service.status(inputFile,role)).approved.id,approved.id);
});
test('valid JSON uses strict path first and truncated API responses cannot enter fallback',async()=>{
 const runtimeDir=await fs.mkdtemp(root+'/strict-');let fallback=0,finish='stop';
 const model=createRecruiterModel({dataDir:runtimeDir,runtimeDir,credentials:{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_API_KEY:'fixture-secret',JOB_ASSISTANT_MODEL:'deepseek-flash'})},fetcher:async()=>({ok:true,json:async()=>({usage:{prompt_tokens:1,completion_tokens:2},choices:[{finish_reason:finish,message:{content:'{"ok":true}'}}]})})});
 const opts={jsonFallback:()=>{fallback++;throw Error('unexpected fallback');}};
 assert.equal((await model.request('JSON',{},opts)).ok,true);assert.equal(fallback,0);
 finish='length';await assert.rejects(model.request('JSON',{},opts),/截断/);assert.equal(fallback,0);
});

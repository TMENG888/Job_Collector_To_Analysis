import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createRecruiterModel} from './job-recruiter-model.mjs';
const root='E:/Codex/temp/2026-12-03-json-output';await fs.mkdir(root,{recursive:true});
for(const content of ['{"ok":true}','   ','{"ok":true'])test('actual JSON request and sanitized audit; response '+JSON.stringify(content),async()=>{
 const runtimeDir=await fs.mkdtemp(root+'/test-');let calls=0,body;
 const model=createRecruiterModel({dataDir:runtimeDir,runtimeDir,credentials:{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_API_KEY:'test-secret',JOB_ASSISTANT_MODEL:'deepseek-flash'})},fetcher:async(_,init)=>{calls++;body=JSON.parse(init.body);return {ok:true,json:async()=>({id:'fixture',model:'deepseek-flash',usage:{prompt_tokens:10,completion_tokens:5},choices:[{finish_reason:'stop',message:{content}}]})};}});
 const run=()=>model.request('Return JSON. Example: {"ok":true}',{task:'fixture'},{responseFormat:{type:'json_object'},maxTokens:3200});
 if(content==='{"ok":true}')assert.equal((await run()).ok,true);else await assert.rejects(run,/非JSON/);
 assert.equal(calls,1);assert.deepEqual(body.response_format,{type:'json_object'});assert.equal(body.max_tokens,3200);
 const [file]=await fs.readdir(runtimeDir+'/requests'),raw=await fs.readFile(runtimeDir+'/requests/'+file,'utf8'),audit=JSON.parse(raw);
 assert(!raw.includes('test-secret'));assert(!raw.includes('messages'));assert.equal(audit.promptHasJson,true);assert.deepEqual(audit.response_format,body.response_format);
 const response=JSON.parse(await fs.readFile(runtimeDir+'/responses/'+file,'utf8'));assert.equal(response.requestId,audit.requestId);assert.equal(response.content,content);
 assert.equal(JSON.parse(await fs.readFile(runtimeDir+'/deepseek-usage.json','utf8')).requests,1);
 await assert.rejects(()=>model.request('JSON',{}, {responseFormat:{type:'text'}}),/json_object/);assert.equal(calls,1);
});

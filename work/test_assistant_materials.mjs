import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {createMaterialStore,validateMaterialIntent} from './assistant_materials.mjs';
import {createMaterialAgent} from './assistant_material_agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
const base='E:/Codex/work/20261204-material-memory/tests';await fs.mkdir(base,{recursive:true});
async function setup(){const dir=await fs.mkdtemp(path.join(base,'case-'));return {dir,store:createMaterialStore(path.join(dir,'materials')),repository:createAssistantSessionStore(path.join(dir,'sessions'),{protect:async(_,v)=>v})};}
const upload=text=>({filename:'我的简历.txt',base64:Buffer.from(text).toString('base64')});
test('archives exact bytes, deduplicates reuploads, restores after restart and searches full text',async()=>{
 const {dir,store}=await setup(),u=upload('熟悉 Python 与 SQL\n教育背景：本科');const d=await store.save(u,{text:'熟悉 Python 与 SQL\n教育背景：本科'});
 assert.equal((await store.file(d.id)).bytes.toString(),'熟悉 Python 与 SQL\n教育背景：本科');
 await store.save({...u,filename:'另一名称.txt'},{text:'ignored duplicate'});
 const fresh=createMaterialStore(path.join(dir,'materials')),found=await fresh.search({query:'Python'});
 assert.equal(found.total,1);assert.equal(found.items[0].upload_count,2);assert(found.items[0].aliases.includes('另一名称.txt'));assert.equal((await fresh.get(d.id)).text,'熟悉 Python 与 SQL\n教育背景：本科');
 assert.equal((await fresh.search({query:'不存在'})).total,0);
 await assert.rejects(store.file('../metadata'),/编号/);await assert.rejects(store.file('f'.repeat(64)),/不存在/);
});
test('material intents accept only known operations and bounded IDs, never paths',()=>{
 assert.equal(validateMaterialIntent({type:'materials',operation:'search'}).operation,'search');
 for(const v of [{operation:'delete'},{operation:'read',ids:['E:/secret.txt']},{operation:'search',path:'C:/'},{operation:'search',offset:-1}])assert.throws(()=>validateMaterialIntent({type:'materials',...v}));
});
test('agent can search then read selected evidence and persists citations without creating a profile',async()=>{
 const {store,repository}=await setup(),d=await store.save(upload('Python'),{text:'Python'});let calls=0;
 const model={request:async(p,data)=>{calls++;if(calls===1){assert.equal(data.result.items[0].text,undefined);return {read_ids:[d.id],answer:''};}assert.equal(data.result.items[0].text,'Python');return {answer:`保存了这份资料，正文提及 Python。[[资料:${d.id}]]`,read_ids:[]};},status:async()=>({usage:{requests:2,input:10,output:10,estimate:0,unknown:0}})};
 const agent=createMaterialAgent({store,repository,modelFactory:()=>model});const r=await agent.run({message:'查看我的资料内容'},{materials:{operation:'search',query:'',offset:0},diagnostic:{}});
 assert.equal(r.result.status,'ready');assert.match(r.answer,/#material-/);assert.equal(r.trace.filter(t=>t.tool==='read_material').length,1);
 const saved=await repository.read(r.conversationId);assert.deepEqual(saved.state.materialContext.ids,[d.id]);assert.equal(saved.state.workspace,undefined);assert(!JSON.stringify(r).includes('storage_path":null'));
 assert.equal(r.session.title,'查看我的资料内容');assert(Number.isFinite(r.session.created));
});
test('unknown model citations never become file links or a completed task',async()=>{
 const {store,repository}=await setup();await store.save(upload('SQL'),{text:'SQL'});
 const model={request:async()=>({answer:'[[资料:'+ 'f'.repeat(64)+']]'}),status:async()=>({usage:{}})};
 const r=await createMaterialAgent({store,repository,modelFactory:()=>model}).run({message:'资料'},{materials:{operation:'search'},diagnostic:{}});
 assert.equal(r.result.status,'partial');assert(!r.answer.includes('#material-'));assert(r.result.documents.length);
});
test('HTTP upload returns durable reference, reads and downloads; cross-site and invalid paths denied',async()=>{
 const {store,repository}=await setup();const handler=createAssistantHandler({metadata:async()=>({})},null,{materialStore:store,repository});
 const server=http.createServer((req,res)=>handler(req,res,new URL(req.url,'http://localhost').pathname));await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
 try{
  const r=await fetch(url+'/api/assistant/attachment',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(upload('真实上传正文'))});assert.equal(r.status,200);const d=await r.json();assert(d.material.id);
  const file=await fetch(url+'/api/assistant/material/file?id='+d.material.id);assert.equal(await file.text(),'真实上传正文');assert.match(file.headers.get('content-disposition'),/attachment/);
  assert.equal((await fetch(url+'/api/assistant/material?id=..%2Fsecret')).status,400);
  assert.equal((await fetch(url+'/api/assistant/material?id='+d.material.id,{headers:{origin:'https://evil.example'}})).status,403);
  assert.equal((await fetch(url+'/api/assistant/materials',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await (await fetch(url+'/api/assistant/materials')).json()).total,1);
 }finally{await new Promise(r=>server.close(r));}
});

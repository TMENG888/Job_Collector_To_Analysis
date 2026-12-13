import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createProfileLibrary} from './profile_library.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createProfilePanel} from './profile_panel.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
const profile={summary:'Python 数据处理实践',skills:[{name:'Python',evidence:'用 Python 清洗数据'}],projects:[],business_experience:[],unknowns:[]};
async function fixture(){
 const dir=`E:/Codex/temp/20261210-profile-delete/${randomUUID()}`;
 const library=createProfileLibrary({directory:dir});
 const a=await library.create({name:'数据工程实习画像',role:'数据工程',profile,legacySession:'legacy-fixture',requestId:'fixture-create',sources:[{kind:'document',name:'fixture.txt',material_ids:['fixture-file']}]});
 const b=await library.create({name:'后端开发画像',role:'后端开发',profile});
 await fs.writeFile(path.join(dir,'fixture.txt'),'原始简历，删除画像后保留');
 const repository=createAssistantSessionStore(dir+'/sessions',{protect:async(_op,v)=>v});
 const ids=[randomUUID(),randomUUID()];
 for(const id of ids)await repository.write({id,title:'删除验收',created:Date.now(),updated:Date.now(),turns:[],state:{workspace:{profileId:a.profile_id,profileVersion:a.version,profileVersionMode:'current',matchingId:'old-run',profileResults:{[a.profile_id]:[{profile_version:a.version}],[b.profile_id]:[]},profileRoles:{[a.profile_id]:['数据工程']},actions:[{id:'draft',operation:'profile_update',profile_id:a.profile_id,status:'pending'}],profileDraftEdit:'draft'}}});
 const panel=createProfilePanel({repository,matching:{profileLibrary:library,profileCatalog:()=>library.list()}});
 return {dir,library,a,b,repository,ids,panel};
}
test('deletion removes all versions, preserves other identities and raw material, blocks old draft commits',async()=>{
 const f=await fixture(),next=await f.library.commit({id:f.a.profile_id,baseVersion:f.a.version,profile:{...profile,summary:'第二版'}});
 await assert.rejects(f.library.remove({id:f.a.profile_id,baseVersion:f.a.version}),/已更新/);
 await f.library.remove({id:f.a.profile_id,baseVersion:next.version});
 for(const version of ['current',f.a.version,next.version])await assert.rejects(f.library.get(f.a.profile_id,version),/已删除/);
 await assert.rejects(f.library.commit({id:f.a.profile_id,baseVersion:next.version,profile}),/已删除/);
 assert.deepEqual((await f.library.list()).map(p=>p.profile_id),[f.b.profile_id]);
 assert.equal((await f.library.get(f.b.profile_id)).version,f.b.version);
 assert.equal(await fs.readFile(path.join(f.dir,'fixture.txt'),'utf8'),'原始简历，删除画像后保留');
 const tombstone=JSON.parse(await fs.readFile(path.join(f.dir,'profiles',f.a.profile_id+'.json'),'utf8'));
 assert.equal(tombstone.versions,undefined);assert.equal(tombstone.sources,undefined);assert.equal(tombstone.name,undefined);
 await assert.rejects(f.library.remove({id:'../../outside',baseVersion:'v'}),/ID无效/);
});
test('legacy migration after restart does not resurrect a deleted profile',async()=>{
 const f=await fixture();await f.library.remove({id:f.a.profile_id,baseVersion:f.a.version});
 const preparation=createProfilePreparation({directory:f.dir,legacy:{list:async()=>[{sessionId:'legacy-fixture',id:'old',role:'数据工程'}],current:async()=>({profile,version:'old'})},modelFactory:()=>{throw Error('no paid model');}});
 assert.deepEqual((await preparation.catalog()).map(p=>p.profile_id),[f.b.profile_id]);
 await assert.rejects(f.library.create({requestId:'fixture-create',profile}),/已删除/);
});
test('panel deletion clears all live session references and cancels drafts without selecting another profile',async()=>{
 const f=await fixture();await f.panel.remove({conversationId:f.ids[0],profileId:f.a.profile_id,baseVersion:f.a.version});
 for(const id of f.ids){const w=(await f.repository.read(id)).state.workspace;
  assert.equal(w.profileId,undefined);assert.equal(w.matchingId,undefined);assert.equal(w.profileResults[f.a.profile_id],undefined);assert.deepEqual(w.profileResults[f.b.profile_id],[]);assert.equal(w.actions[0].status,'cancelled');assert.equal(w.profileDraftEdit,undefined);
 }
 const view=await f.panel.view({conversationId:f.ids[0]});assert.equal(view.current.profile_id,f.b.profile_id);assert.equal(view.active_id,null);
 await assert.rejects(f.panel.select({conversationId:f.ids[0],profileId:f.a.profile_id}),/不在可用目录/);
 await f.panel.remove({conversationId:f.ids[0],profileId:f.b.profile_id,baseVersion:f.b.version});
 assert.equal((await f.panel.view({conversationId:f.ids[0]})).current,null);
});
test('an active session blocks deletion before any data changes',async()=>{
 const f=await fixture();await f.repository.withLock(f.ids[1],async()=>{
  await assert.rejects(f.panel.remove({conversationId:f.ids[0],profileId:f.a.profile_id,baseVersion:f.a.version}),/正在处理/);
  assert.equal((await f.library.get(f.a.profile_id)).version,f.a.version);
 });
});
test('browser and HTTP: explicit confirmation, failure recovery, stale version, empty state and mobile layout',async()=>{
 const f=await fixture(),root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url)),output='E:/Codex/outputs/20261210-profile-delete';await fs.mkdir(output,{recursive:true});
 const handler=createAssistantHandler({},null,{repository:f.repository,workspace:{profilePanel:f.panel}});let fail=false,posts=0;
 const server=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname.startsWith('/api/')){if(req.method==='POST'){posts++;if(fail){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:'模拟保存失败'}));return;}}await handler(req,res,url.pathname);return;}
  if(url.pathname==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/career-workspace.css"><main id="panel" style="max-width:760px;margin:auto;padding:16px"></main><script type="module">import {mountProfilePanel} from '/profile-panel.js';window.panel=mountProfilePanel(document.querySelector('#panel'),{conversationId:${JSON.stringify(f.ids[0])},request:async(url,body)=>{const r=await fetch(url,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const data=await r.json();if(!r.ok)throw Error(data.error);return data;},onReceipt:()=>{}});</script>`);return;}
  const file=path.resolve(root,'.'+url.pathname);if(path.relative(root,file).startsWith('..'))throw Error('invalid path');res.setHeader('content-type',file.endsWith('.js')?'text/javascript':'text/css');res.end(await fs.readFile(file));
 }catch(e){res.writeHead(500);res.end(e.message);}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);await page.locator('[data-pp-delete]').waitFor();
  await page.locator('[data-pp-delete]').click();assert.equal(posts,0);assert.equal(await page.locator('[data-pp-delete-cancel]').evaluate(el=>el===document.activeElement),true);
  await page.screenshot({path:path.join(output,'删除画像-确认.png')});await page.locator('[data-pp-delete-cancel]').click();assert.equal(posts,0);
  await page.locator('[data-pp-delete]').click();fail=true;await page.locator('[data-pp-delete-confirmed]').click();await page.locator('[data-pp-status]').filter({hasText:'模拟保存失败'}).waitFor();assert.equal((await f.library.list()).length,2);fail=false;
  const next=await f.library.commit({id:f.a.profile_id,baseVersion:f.a.version,profile:{...profile,summary:'更新后的画像'}});
  await page.locator('[data-pp-delete-confirmed]').click();await page.locator('[data-pp-status]').filter({hasText:'画像已更新'}).waitFor();assert.equal((await f.library.list()).length,2);
  await page.locator('[data-pp-refresh]').click();await page.locator('.pp-identity p').filter({hasText:'v2'}).waitFor();
  await page.setViewportSize({width:375,height:812});await page.locator('[data-pp-delete]').click();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(output,'删除画像-窄屏.png')});
  await page.locator('[data-pp-delete-confirmed]').click();await page.locator('.pp-identity h3').filter({hasText:'后端开发画像'}).waitFor();assert.equal((await f.library.list()).length,1);assert.equal((await f.repository.read(f.ids[0])).state.workspace.profileId,undefined);
  await page.locator('[data-pp-delete]').click();await page.locator('[data-pp-delete-confirmed]').click();await page.getByText('尚无已保存画像').waitFor();assert.equal(await page.locator('[data-pp-delete]').count(),0);
  await page.reload();await page.getByText('尚无已保存画像').waitFor();assert.deepEqual(errors,[]);assert.equal(next.revision,2);
 }finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
});

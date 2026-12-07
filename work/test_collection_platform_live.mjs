import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createCollectionControl} from './job_assistant_collection.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createAssistantCredentialStore} from './job_assistant_credentials.mjs';
import {flushTracing} from './assistant_observability.mjs';
const out='E:/Codex/outputs/2026-11-27-M21渠道简称修复',work='E:/Codex/work/20261127-m21-platform';
await fs.mkdir(out,{recursive:true});await fs.mkdir(work,{recursive:true});
process.env.JOB_UI_DATA_DIR='E:/Codex/work/20261120-hadoop-preview/data';
const env=await createAssistantCredentialStore(process.env.JOB_UI_DATA_DIR+'/assistant_private/model.json').load();
const credentials={load:async()=>env,status:async()=>({configured:true,provider:'DeepSeek',model:env.JOB_ASSISTANT_MODEL})};
const repository=createAssistantSessionStore(await fs.mkdtemp(work+'/sessions-'));
const collectorCalls=[],turns=[],errors=[];
const control=createCollectionControl({baseUrl:'http://127.0.0.1:8789',storageDir:work,diskProbe:async()=>({bavail:10e9,bsize:1}),resourceGuard:async()=>{},fetcher:async(url,options)=>{collectorCalls.push({url:String(url),method:options?.method});throw Error('Test must not access collector');}});
const handler=createAssistantHandler({metadata:async()=>({revision:'isolated-platform-test',rows:0}),load:async()=>{throw Error('No job query expected');}},credentials,{repository,collectionControl:control,intentRecognition:true,intentTimeoutMs:60000});
const root=path.resolve(import.meta.dirname,'../job_collector_ui/public');
const json=(res,data)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(data));};
const server=http.createServer(async(req,res)=>{try{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/api/assistant/workspace')return json(res,{actions:[],artifacts:[],running:false,capabilities:{}});
 if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,pending:false,automaticTurns:[]});
 if(await handler(req,res,u.pathname))return;
 const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));
 if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
 let data=await fs.readFile(file);
 if(file.endsWith('index.html'))data=Buffer.from(data.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
 res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(data);
 }catch(e){res.writeHead(500);res.end(JSON.stringify({error:e.message}));}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce'});
page.on('pageerror',e=>errors.push(e.stack));
page.on('response',async r=>{if(r.url().endsWith('/api/assistant/chat')){const body=await r.text();for(const line of body.split('\n'))if(line.startsWith('data: ')){const e=JSON.parse(line.slice(6));if(e.type==='done')turns.push(e.turn);}}});
try{
 await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);
 for(const message of ['帮我爬虫下hr这个岗位的数据','需要北京的就行','还有爬智联的就行']){
  await page.locator('#assistantMessage').fill(message);await page.locator('#assistantSubmit').click();
  await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden&&document.querySelectorAll('.assistant-message-assistant').length>0,null,{timeout:120000});
  const text=await page.locator('.assistant-message-assistant').last().innerText();assert.doesNotMatch(text,/本轮未完成|未要求修改渠道|原方案保持不变|reading 'map'/);console.log(JSON.stringify({message,answer:turns.at(-1)?.answer}));
 }
 assert.equal(turns.length,3);const [first,city,platform]=turns;
 assert.deepEqual(city.result.action.config,{...first.result.action.config,cities:['北京'],city_scope:'selected'});
 assert.deepEqual(platform.result.action.config,{...city.result.action.config,platforms:['zhaopin']});
 assert.equal(platform.result.action.version,3);assert.deepEqual(platform.task.pending_questions,[]);
 const last=page.locator('.assistant-message-assistant').last();assert.equal(await last.locator('[data-decision="confirm"]:enabled').count(),1);
 assert.equal(await page.locator('#assistantMessages [data-decision="confirm"]:enabled').count(),1);
 assert.match(await last.locator('.assistant-collection-action').innerText(),/北京[\s\S]*智联招聘/);
 await last.screenshot({path:out+'/真实模型三轮-仅北京仅智联.png'});
 await page.reload();await page.waitForFunction(()=>document.querySelector('#assistantNotice').textContent.includes('已恢复历史'),null,{timeout:30000});
 assert.match(await page.locator('.assistant-message-assistant').last().innerText(),/智联招聘/);
 await page.screenshot({path:out+'/刷新后-卡片恢复.png'});
 const saved=await repository.read(platform.conversationId);assert.deepEqual(saved.state.actions.map(a=>a.status),['cancelled','cancelled','pending']);
 assert.deepEqual(collectorCalls,[]);assert.deepEqual(errors,[]);
 await fs.writeFile(out+'/真实模型与浏览器结果.json',JSON.stringify({passed:true,scope:'新代码独立测试服务＋真实DeepSeek＋真实前端；采集适配器隔离，未调用8789采集接口',turns,collectorCalls,errors},null,2));
 console.log('PASS HR -> Beijing -> zhaopin; live model + browser + persisted cards + reload');
}catch(e){await page.screenshot({path:out+'/失败现场.png'});await fs.writeFile(out+'/失败.json',JSON.stringify({error:e.stack,turns,errors},null,2));throw e;}
finally{await browser.close();await flushTracing();server.closeAllConnections();await new Promise(r=>server.close(r));}

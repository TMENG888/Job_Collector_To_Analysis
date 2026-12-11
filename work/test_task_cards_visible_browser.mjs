import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output=path.resolve(process.argv[2]||'E:/Codex/outputs/2026-12-11-visible-task-cards');
await fs.mkdir(output,{recursive:true});
const id='visible-task-cards-fixture',errors=[],checks=[];
const preparation=(key,status,stage)=>({id:key,operation:'consultation_preparation',role:'测试方向',status,stage,confirmationStage:'evaluation',revision:1,message:'本地测试任务状态',steps:['评估疑似数据','确认训练'],pool:{suspected:160,available:500}});
const evaluated=preparation('evaluated','completed','evaluation'),training=preparation('awaiting','awaiting_training','training');
const action={id:'collection-action',status:'submitted',title:'岗位采集',expires_at:Date.now()+3600000,receipt:{message:'采集任务已提交'}};
const trainAction={id:'train-action',operation:'training',role:'测试方向',status:'submitted',jobId:'train-job',title:'分类器训练',message:'训练已提交',receipt:{id:'train-job',message:'训练已提交'}};
const artifact={id:'artifact',jobId:'train-job',kind:'training',role:'测试方向',title:'测试方向 · 分类器训练',status:'completed',message:'分类发布完成',run:{eligible:true,progress:{done:1000,total:1000,phase:'岗位分类'}}};
const records=[
  {mode:'collection',tasks:[{id:'collection-task',label:'岗位采集任务',status:'running',stored_rows:120,message:'逐页保存中'}],action},
  {mode:'workspace',action:evaluated},
  {mode:'workspace',action:training},
  {mode:'workspace',action:trainAction},
];
const turns=records.map((result,index)=>({message:`测试需求 ${index+1}`,turn:{turnId:`turn-${index}`,conversationId:id,answer:index===3?'训练已提交':'任务已准备',result,trace:[{tool:'collection_task_status',origin:'local',status:'completed',rows:1}]}}));
const metadata={id,title:'任务卡片独立展示',updated:1,turn_count:turns.length};
let stream=null;
const json=(res,v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};
const server=http.createServer(async(req,res)=>{try{
  const u=new URL(req.url,'http://localhost').pathname;
  if(u==='/api/assistant/context')return json(res,{knowledge:true,message_editing:true,assistant_flow_version:12,model:{configured:false}});
  if(u==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[metadata]});
  if(u==='/api/assistant/session')return json(res,{...metadata,turns});
  if(u==='/api/assistant/workspace')return json(res,{conversationId:id,actions:[trainAction],artifacts:[artifact],capabilities:{taskControls:true}});
  if(u==='/api/assistant/continuation')return json(res,{managed:true,preparations:[evaluated,training],automaticTurns:[]});
  if(u==='/api/assistant/chat'){
    for await(const _ of req){}stream=res;res.writeHead(200,{'content-type':'text/event-stream'});
    res.write(`event: preparation_card\ndata: ${JSON.stringify({action:preparation('live-card','pending','evaluation')})}\n\n`);return;
  }
  if(u.startsWith('/api/'))return json(res,{});
  const file=path.resolve(root,'.'+(u==='/'?'/index.html':decodeURIComponent(u)));
  if(path.relative(root,file).startsWith('..'))throw Error('Invalid path');
  let content=await fs.readFile(file);
  if(file.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,
    '<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
  res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
}catch(e){json(res,{error:e.message},500);}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(value=>localStorage.setItem('job-assistant-active-session-v1',value),id);
const selectors=['.assistant-collection-task','[data-action-card="collection-action"]','[data-preparation-card="evaluated"]','[data-preparation-card="awaiting"]','[data-training-owner="train-action"]'];
async function outside(selector){
  const card=page.locator('#assistantMessages '+selector);assert.equal(await card.count(),1,selector+' single card');
  assert(await card.isVisible(),selector+' visible with execution collapsed');
  assert(await card.evaluate(el=>!el.closest('.assistant-live-run,.assistant-run-summary,.assistant-tool-trace')),selector+' outside execution disclosures');
}
try{
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:1000});
    await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);
    await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
    for(const selector of selectors)await outside(selector);
    assert(await page.locator('[data-preparation-card="awaiting"] [data-preparation-action="confirm_training"]').isVisible());
    assert.equal(await page.locator('.assistant-live-run[open]').count(),0);
    checks.push(`${width}: history collection, completed evaluation, training confirmation and completed training stay outside traces`);

    // Simulate historic nesting and later DOM/status changes without re-rendering the answer.
    await page.evaluate(()=>{
      const card=document.querySelector('[data-preparation-card="evaluated"]'),item=card.closest('.assistant-message');
      item.querySelector('.assistant-live-run').append(card);
    });
    await page.waitForFunction(()=>document.querySelector('[data-preparation-card="evaluated"]').parentElement.matches('.assistant-message'));
    for(const status of ['evaluating','awaiting_training','training','paused','completed','cancelled']){
      await page.locator('[data-preparation-card="evaluated"]').evaluate((el,value)=>{el.dataset.status=value;},status);
      await outside('[data-preparation-card="evaluated"]');
    }
    await page.locator('[data-action-card="collection-action"]').evaluate(el=>{el.dataset.actionState='completed';});
    await outside('[data-action-card="collection-action"]');
    checks.push(`${width}: nested historic card repaired; lifecycle updates never fold cards`);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.locator('[data-preparation-card="awaiting"]').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,`history-${width}.png`)});

    await page.locator('#assistantMessage').fill('准备本地测试岗位资料');await page.locator('#assistantSubmit').click();
    await page.locator('[data-preparation-card="live-card"]').waitFor();
    await page.locator('.assistant-pending .assistant-live-run').evaluate(el=>{el.open=false;});
    await outside('[data-preparation-card="live-card"]');
    const pending=page.locator('.assistant-pending');
    const result={turnId:'live-turn',conversationId:id,answer:'疑似数据已准备，请确认下一步。',trace:[{tool:'collection_suspected_candidates',status:'completed',rows:160}],result:{mode:'workspace',action:preparation('live-card','awaiting_training','training')},assistant_flow_version:12,session:{...metadata,updated:2}};
    stream.end(`event: done\ndata: ${JSON.stringify({turn:result})}\n\n`);
    await page.locator('#assistantNotice').filter({hasText:'回答完成'}).waitFor();
    assert.equal(await pending.count(),0);await outside('[data-preparation-card="live-card"]');
    assert(await page.locator('[data-preparation-card="live-card"] [data-preparation-action="confirm_training"]').isVisible());
    checks.push(`${width}: live SSE card visible with collapsed process; final card replaces it once`);

    await page.reload();await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
    for(const selector of selectors)await outside(selector);
    // Execution steps remain available inside the closed process instead of leaking into cards.
    assert(await page.locator('.assistant-live-run .assistant-tool-trace').count()>0);
    checks.push(`${width}: reload keeps cards visible and execution evidence folded`);
  }
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:true,checks,pageErrors:errors,modelCalls:0,productionWrites:0},null,2));
  console.log(`PASS ${checks.length} browser scenarios; no model calls or production writes`);
}catch(error){await page.screenshot({path:path.join(output,'failure.png')});await fs.writeFile(path.join(output,'failure.txt'),await page.locator('body').innerText());throw error;}
finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}

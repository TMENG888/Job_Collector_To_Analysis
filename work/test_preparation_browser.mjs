import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output=process.env.JOB_PREPARATION_TEST_OUTPUT||'E:/Codex/outputs/2026-11-27-E06准备工作流';await fs.mkdir(output,{recursive:true});
const id='00000000-0000-4000-8000-000000000006',role='浏览器自动化智能体';
let action={id:'preparation-fixture',operation:'consultation_preparation',role,status:'pending',revision:1,message:'准备完成后自动继续原问题；确认前不执行。',maxCost:null,steps:['检查现有数据','按确认范围采集','按需标注 500 条并训练验收','分类、提取职责并发布','继续回答原问题'],config:{cities:['广州','深圳'],platforms:['zhaopin'],keywords:[role]}};
const first={turnId:'initial',conversationId:id,assistant_flow_version:12,answer:'这个方向需要准备数据。核对范围与费用后，我会继续回答招聘情况、职责和薪资。',result:{mode:'workspace',action,additionalActions:[],sources:[],gaps:[]},trace:[]};
const automatic={turnId:'automatic-e06',automatic:true,preparation_event_id:'fixture:prepared',conversationId:id,answer:'【隔离测试数据】当前快照有 12 条招聘样本，主要职责是开发浏览器任务执行流程，月薪中位数为 18K。',result:{mode:'inline_insight',status:'ready',sources:[]},trace:[]};
const rows=[{message:'让 AI 操作浏览器这个方向有人招吗？做什么，工资多少？',turn:first}];
const metadata=()=>({id,title:'E06 数据准备 · 隔离测试',created:1,updated:Date.now(),turn_count:rows.length});
let confirmations=0,chatPosts=0,autoReady=false;
const json=(res,value,code=200)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  try{
    if(u.pathname==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[metadata()]});
    if(u.pathname==='/api/assistant/context')return json(res,{assistant_flow_version:12,knowledge:true,candidate_rows:0,indexed_jobs:0,model:{configured:false}});
    if(u.pathname==='/api/assistant/workspace')return json(res,{conversationId:id,actions:[],artifacts:[],running:false,capabilities:{}});
    if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,pending:!autoReady,ready:false,preparations:[action],automaticTurns:autoReady?[automatic]:[]});
    if(req.method==='POST'){
      const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));
      if(u.pathname==='/api/assistant/session')return json(res,{...metadata(),turns:rows,has_resume:false});
      if(u.pathname==='/api/assistant/chat'){chatPosts++;return json(res,{error:'No real model in isolated test'},403);}
      if(u.pathname==='/api/assistant/preparation'){
        assert.equal(body.conversationId,id);assert.equal(body.revision,action.revision);
        if(body.decision==='edit'){action={...action,revision:action.revision+1,maxCost:body.changes.maxCost,config:{...action.config,cities:body.changes.cities,platforms:body.changes.platforms}};}
        else if(body.decision==='confirm'){confirmations++;await new Promise(r=>setTimeout(r,120));action={...action,revision:action.revision+1,status:'collecting',message:'正在采集已确认范围',collectionTaskId:'fixture-task'};}
        else if(body.decision==='cancel')action={...action,revision:action.revision+1,status:'cancelled',message:'已取消后续步骤'};
        return json(res,{action});
      }
      return json(res,{error:'isolated fixture disallows writes'},403);
    }
    const target=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));if(!target.startsWith(root))return json(res,{error:'Forbidden'},403);
    let content=await fs.readFile(target);if(target.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
    res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(target)]||'application/octet-stream')+'; charset=utf-8','cache-control':'no-store'});res.end(content);
  }catch(e){json(res,{error:e.message},500);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);await page.locator(`[data-session="${id}"]`).click();
  const card=page.locator('[data-preparation-card]');await card.waitFor();assert.equal(await card.count(),1);assert.equal(await page.locator('[data-workspace-action-card]').count(),0);
  assert((await card.textContent()).includes('费用不限'));assert.equal(await card.locator('[name="maxCost"]').inputValue(),'');
  await card.locator('[data-preparation-editor] summary').click();await card.locator('[name="cities"]').fill('深圳');await card.locator('[name="maxCost"]').fill('5');await card.getByRole('button',{name:'保存调整'}).click();await page.waitForFunction(()=>document.querySelector('[data-preparation-parameters]').textContent.includes('¥5'));
  await card.locator('[data-preparation-editor] summary').click();await card.locator('[name="maxCost"]').fill('');await card.getByRole('button',{name:'保存调整'}).click();await page.waitForFunction(()=>document.querySelector('[data-preparation-parameters]').textContent.includes('费用不限'));assert.equal(action.maxCost,null);assert.deepEqual(action.config.cities,['深圳']);
  await card.locator('details').first().locator('summary').click();await page.screenshot({path:path.join(output,'准备卡-确认前.png'),fullPage:true});
  const confirm=card.getByRole('button',{name:'确认采集并准备分析'});await confirm.focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('[data-preparation-card]').dataset.status==='collecting');assert.equal(confirmations,1);
  await card.evaluate(e=>{window.originalCard=e;window.originalStatus=e.querySelector('[data-preparation-message]');});
  action={...action,status:'training',revision:action.revision+1,message:'正在标注与训练',progress:{done:40,total:500,phase:'联合标注'}};
  await page.waitForFunction(()=>document.querySelector('[data-preparation-card]').dataset.status==='training',{},{timeout:15000});
  assert(await card.evaluate(e=>e===window.originalCard&&e.querySelector('[data-preparation-message]')===window.originalStatus));
  await page.screenshot({path:path.join(output,'准备卡-进度更新.png'),fullPage:true});
  action={...action,status:'completed',revision:action.revision+1,message:'已继续回答原问题',progress:null};autoReady=true;rows.push({automatic:true,message:'',turn:automatic});
  await page.locator('[data-answer-turn-id="automatic-e06"]').waitFor({timeout:15000});assert.equal(chatPosts,0);assert.equal(await page.locator('.assistant-message-user').count(),1);
  await page.waitForTimeout(7500);assert.equal(await page.locator('[data-answer-turn-id="automatic-e06"]').count(),1);
  await page.screenshot({path:path.join(output,'准备完成-自动续答.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(output,'准备卡-手机宽度.png'),fullPage:true});
  await page.reload();await page.locator('[data-answer-turn-id="automatic-e06"]').waitFor();assert.equal(await page.locator('.assistant-message-user').count(),1);assert.equal(await page.locator('[data-answer-turn-id="automatic-e06"]').count(),1);
  assert.deepEqual(errors,[]);await fs.writeFile(path.join(output,'browser-verification.json'),JSON.stringify({scope:'isolated frontend fixture, no production tasks or model calls',checks:['single preparation card','edit cities and fee cap','default unlimited and clear cap without clearing cities','keyboard confirmation','same DOM during progress','automatic answer without fake user message','idempotent poll','mobile no overflow','reload preserves automatic answer'],confirmations,chatPosts,pageErrors:errors},null,2));console.log('9 browser checks passed; no production tasks or paid model calls');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}

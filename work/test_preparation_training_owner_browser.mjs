import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output='E:/Codex/outputs/2026-12-08-咨询训练消息去重';await fs.mkdir(output,{recursive:true});
const id='00000000-0000-4000-8000-000000000008';
let action={id:'prep',operation:'consultation_preparation',parentTaskId:'task',role:'测试方向',status:'paused',stage:'training',confirmationStage:'training',revision:1,message:'模型网络请求中断（ECONNRESET）',trainingJobId:'job',trainingArtifactId:'artifact',steps:['标注训练','统计续答']};
let artifact={id:'artifact',jobId:'job',kind:'training',role:'测试方向',title:'测试方向 · 分类器训练',status:'failed',message:'模型网络请求中断',run:{progress:{done:48,total:500,phase:'标注'}}};
const first={turnId:'initial',conversationId:id,answer:'正在准备岗位数据',result:{mode:'workspace',action},trace:[]};
let actions=[],rows=[{message:'查询这个方向的薪资',turn:first}],posts=0;
const metadata=()=>({id,title:'咨询训练消息归属测试',created:1,updated:1,turn_count:rows.length});
const makeTurn=(a,turnId)=>({turnId,conversationId:id,answer:a.receipt?.message||a.message,result:{mode:'workspace',message:a.receipt?.message||a.message,action:a},trace:[]});
const json=(res,value,code=200)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  try{
    if(u.pathname==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[metadata()]});
    if(u.pathname==='/api/assistant/context')return json(res,{assistant_flow_version:12,knowledge:true,model:{configured:false}});
    if(u.pathname==='/api/assistant/workspace')return json(res,{conversationId:id,actions,artifacts:[artifact],capabilities:{taskControls:true}});
    if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,preparations:[action],automaticTurns:[]});
    if(req.method==='POST'){
      const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));
      if(u.pathname==='/api/assistant/session')return json(res,{...metadata(),turns:rows,has_resume:false});
      if(u.pathname==='/api/assistant/workspace/artifact')return json(res,{item:artifact});
      if(u.pathname==='/api/assistant/workspace/prepare'){
        assert.equal(body.artifactId,artifact.id);assert.equal(body.operation,'resume_training');posts++;
        const a={id:'resume',operation:'resume_training',jobId:artifact.jobId,status:'pending',title:'继续训练',message:'继续关联训练？'};
        actions=[a];const turn=makeTurn(a,'resume-proposal');rows.push({message:'继续训练：测试方向',turn});return json(res,turn);
      }
      if(u.pathname==='/api/assistant/workspace/action'){
        assert.equal(body.decision,'confirm');posts++;
        const a={...actions[0],status:'submitted',receipt:{id:artifact.jobId,message:'恢复原轮次及固定样本'}};actions=[a];
        const turn=makeTurn(a,'resume-receipt');rows.push({message:'确认执行任务',turn});
        artifact={...artifact,status:'labeling',message:'正在标注48/500条'};action={...action,status:'training',message:'训练已恢复',revision:2};first.result.action=action;
        return json(res,turn);
      }
      throw Error('Fixture disallows '+u.pathname);
    }
    const target=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));
    if(path.relative(root,target).startsWith('..'))return json(res,{error:'Forbidden'},403);
    let content=await fs.readFile(target);
    if(target.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
    res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(target)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
  }catch(e){json(res,{error:e.message},500);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);await page.locator(`[data-session="${id}"]`).click();
  const card=page.locator('[data-preparation-card]'),bubbles=page.locator('#assistantMessages .assistant-message-assistant');
  await card.locator('[data-workspace-task]').waitFor();
  assert.equal(await bubbles.count(),1);
  await card.locator('[data-preparation-training]').click();await page.locator('#careerResultPanel [data-cw-task-control="resume_training"]').click();
  assert.equal(await bubbles.count(),1);
  await page.locator('#careerResultPanel [data-workspace-action="resume"][data-decision="confirm"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-preparation-card] .cw-task-message')?.textContent.includes('48/500'));
  assert.equal(await bubbles.count(),1);assert.equal(posts,2);
  artifact={...artifact,status:'completed',message:'岗位数据可查询，已纳入120条',run:{eligible:true,progress:{done:1000,total:1000,phase:'岗位分类'}}};
  await page.waitForFunction(()=>document.querySelector('[data-preparation-card] [data-task-status]')?.dataset.taskStatus==='completed');
  assert.equal(await bubbles.count(),1);await page.reload();await card.locator('[data-task-status="completed"]').waitFor();
  assert.equal(await bubbles.count(),1);assert.equal(await page.locator('#assistantMessages .assistant-message-user').count(),1);
  assert.equal(await card.locator('[data-workspace-task]').count(),1);
  await page.screenshot({path:path.join(output,'原回复内更新训练结果.png'),fullPage:true});
  // Same role with a different job stays separate; substantive answers stay separate too.
  const unrelated={id:'other',operation:'training',jobId:'other-job',status:'submitted',message:'另一任务已提交'};
  rows.push({message:'另开一次训练',turn:makeTurn(unrelated,'other-turn')});
  rows.push({message:'薪资现在可以看吗',turn:{turnId:'answer',conversationId:id,answer:'基于已发布样本的薪资分析。',result:{mode:'inline_insight'},trace:[]}});
  await page.reload();await page.locator('[data-answer-turn-id="answer"]').waitFor();assert.equal(await bubbles.count(),3);
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(output,'browser-verification.json'),JSON.stringify({checks:['live resume proposal and receipt reuse original bubble','linked progress and completion in original card','reload folds historic control messages','no repeated task card','different job stays separate','substantive answer retained'],posts,pageErrors:errors},null,2));
  console.log('6 browser checks passed; no production writes or model calls');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}

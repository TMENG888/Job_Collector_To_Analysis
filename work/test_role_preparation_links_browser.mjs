import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
const publicRoot=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output=process.argv[2]||'E:/Codex/outputs/2026-12-11-跨咨询岗位准备';await fs.mkdir(output,{recursive:true});
const shared={operation:'consultation_preparation',role:'对话系统工程',status:'paused',stage:'training',confirmationStage:null,revision:1,message:'原训练任务等待索引或样本校验后继续，请查看原训练任务。',pauseReason:'linked_training',link:{shared:true,trainingStatus:'needs_validation'},trainingJobId:'original-training',trainingArtifactId:'training-artifact',pool:{usable:10000,candidates:300},steps:['关联原岗位任务','查看真实进度']};
const cards=[{...shared,id:'a'},{...shared,id:'b'}];let posts=0;
const server=http.createServer(async(req,res)=>{
 try{
  if(req.method==='POST'){
    const chunks=[];for await(const c of req)chunks.push(c);const args=JSON.parse(Buffer.concat(chunks));posts++;const card=cards.find(a=>a.id===args.actionId);
    if(args.decision==='cancel'){card.status='cancelled';card.message='已取消本咨询关联；原任务仍保留。';}
    else {card.status='training';card.progress={phase:'标注',done:88,total:500};card.message='原训练任务正在标注：88 / 500';}
    card.revision++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({action:card}));return;
  }
  if(req.url==='/'){
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<html lang="zh"><head><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/assistant-insight-blocks.css"></head><body><main style="max-width:900px;margin:24px auto" id="root"></main><script type="module">import {preparationCardHtml,updatePreparationCard,installPreparationCards} from '/consultation-preparation.js';const root=document.querySelector('#root');root.innerHTML=${JSON.stringify(cards)}.map(preparationCardHtml).join('');installPreparationCards({root,request:async(url,body)=>(await fetch(url,{method:'POST',body:JSON.stringify(body)})).json(),getSession:()=> 'test-session',isBusy:()=>false,notify:()=>{},onUpdate:a=>updatePreparationCard(root.querySelector('[data-preparation-card="'+a.id+'"]'),a)});</script></body></html>`);return;
  }
  const name=new URL(req.url,'http://localhost').pathname.slice(1);if(!/^[\w.-]+\.(?:css|js)$/.test(name)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':'text/css');res.end(await fs.readFile(path.join(publicRoot,name)));
 }catch(e){res.writeHead(500);res.end(String(e));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(`http://127.0.0.1:${server.address().port}`);
 const a=page.locator('[data-preparation-card="a"]'),b=page.locator('[data-preparation-card="b"]');
 await a.getByRole('heading',{name:'「对话系统工程」原任务进度'}).waitFor();assert.equal(await a.getByRole('button',{name:'评估疑似数据量',exact:true}).count(),0);
 await page.screenshot({path:path.join(output,'关联原训练任务.png')});
 await a.getByRole('button',{name:'取消本咨询关联'}).click();await a.locator('[data-preparation-status]').getByText('已取消',{exact:true}).waitFor();assert.equal(await b.getByRole('button',{name:'查看训练任务'}).count(),1);
 await b.getByRole('button',{name:'刷新原任务状态'}).click();await b.locator('[data-preparation-progress]').getByText('标注：88 / 500',{exact:true}).waitFor();assert.equal(posts,2);assert.deepEqual(errors,[]);
 await page.screenshot({path:path.join(output,'取消隔离与原任务进度.png')});console.log('PASS: original-task status, no duplicate evaluate action, isolated cancellation, live progress, no page errors');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}

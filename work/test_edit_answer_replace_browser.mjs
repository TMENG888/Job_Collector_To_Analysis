import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

// Real UI + delayed local HTTP responses; no production sessions or model calls.
const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output=path.resolve(process.argv[2]||'E:/Codex/outputs/2026-12-11-edit-answer-replace');
await fs.mkdir(output,{recursive:true});
const id='edit-replacement-fixture',requests=[],errors=[],checks=[];
const attachment={name:'fixture-resume.png',kind:'image',materialId:'a'.repeat(64)};
const meta={id,title:'编辑回答原位替换验证',updated:1,turn_count:3};
const turns=['前置问题','原始问题','后续问题'].map((message,i)=>({at:i+1,message,
  ...(i===1?{attachments:[attachment]}:{}),
  turn:{turnId:`turn-${i}`,conversationId:id,answer:['前置回答','原始回答','后续回答'][i],trace:[],result:{status:'completed'}}}));
let waiting=null;
const json=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{try{
  const u=new URL(req.url,'http://localhost').pathname;
  if(u==='/api/assistant/context')return json(res,{knowledge:true,assistant_flow_version:12,message_editing:true,model:{configured:false}});
  if(u==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[meta]});
  if(u==='/api/assistant/session')return json(res,{...meta,turns});
  if(u==='/api/assistant/workspace')return json(res,{conversationId:id,actions:[],artifacts:[],capabilities:{taskControls:true}});
  if(u==='/api/assistant/continuation')return json(res,{managed:true,preparations:[],automaticTurns:[]});
  if(u==='/api/assistant/chat'){
    let body='';for await(const chunk of req)body+=chunk;
    requests.push(JSON.parse(body));waiting=res;return;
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
const page=await browser.newPage({viewport:{width:1440,height:1000}});
await page.addInitScript(value=>localStorage.setItem('job-assistant-active-session-v1',value),id);
page.on('pageerror',e=>errors.push(e.message));
const users=page.locator('.assistant-message-user'),answers=page.locator('.assistant-message-assistant');
const editor=page.locator('.assistant-message-editor');
async function restore(){
  await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);
  await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
  await page.evaluate(()=>{
    const node=document.createElement('div');node.id='previously-hidden';node.className='hidden';node.inert=true;
    document.querySelector('#assistantMessages').append(node);
  });
}
async function begin(text){
  await users.nth(1).hover();await users.nth(1).getByRole('button',{name:'编辑',exact:true}).click();
  assert(await answers.nth(1).isVisible(),'Before submit, preserve original answer');
  await page.getByRole('textbox',{name:'修改提问内容'}).fill(text);
}
async function send(){
  waiting=null;await editor.getByRole('button',{name:'发送',exact:true}).click();
  for(let i=0;!waiting&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert(waiting,'Chat request reached local HTTP server');
  assert.equal(requests.at(-1).editTurnId,'turn-1');
}
async function pendingCheck(){
  assert.equal(await page.locator('.assistant-pending:visible').count(),1);
  assert.equal(await page.locator('.assistant-message-assistant:visible').count(),2,'Prior answer and new pending only');
  assert(await answers.filter({hasText:'前置回答'}).isVisible());
  assert(!await answers.filter({hasText:'原始回答'}).isVisible());
  assert(!await answers.filter({hasText:'后续回答'}).isVisible());
  assert(!await users.filter({hasText:'后续问题'}).isVisible());
  assert(await users.nth(1).evaluate(el=>el.nextElementSibling.classList.contains('assistant-pending')));
  assert(await answers.filter({hasText:'原始回答'}).evaluate(el=>el.inert));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow');
}
async function rollbackCheck(draft){
  await page.locator('.assistant-message-edit-error').waitFor();
  assert.equal(await page.locator('.assistant-pending').count(),0);
  assert.equal(await answers.count(),3);
  assert(await answers.filter({hasText:'原始回答'}).isVisible());
  assert(await answers.filter({hasText:'后续回答'}).isVisible());
  assert(await users.filter({hasText:'后续问题'}).isVisible());
  assert(!await answers.filter({hasText:'原始回答'}).evaluate(el=>el.inert));
  assert(await page.locator('#previously-hidden').evaluate(el=>el.inert&&el.classList.contains('hidden')));
  assert.equal(await page.getByRole('textbox',{name:'修改提问内容'}).inputValue(),draft);
  assert.equal(await users.nth(1).locator('.assistant-message-text').textContent(),'原始问题');
  assert.equal(await users.nth(1).locator('[data-material-id]').count(),1);
}
function complete(stream=false){
  const turn={turnId:'replacement',conversationId:id,answer:'替换后的回答',trace:[],result:{status:'completed'},session:{...meta,updated:2,turn_count:2},assistant_flow_version:12};
  if(stream)waiting.end(`event: done\ndata: ${JSON.stringify({turn})}\n\n`);else json(waiting,turn);
}
try{
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:1000});await restore();
    await begin('取消前的草稿');const before=requests.length;
    await editor.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(requests.length,before);assert(await answers.filter({hasText:'原始回答'}).isVisible());
    checks.push(`${width}: cancel editor preserves history without POST`);

    await begin('失败后保留的草稿');await send();await pendingCheck();
    await page.screenshot({path:path.join(output,`pending-${width}.png`)});
    json(waiting,{error:'模拟请求失败'},500);await rollbackCheck('失败后保留的草稿');
    checks.push(`${width}: waiting hides old branch; HTTP failure restores history and draft`);

    await send();await pendingCheck();
    waiting.writeHead(200,{'content-type':'text/event-stream'});
    waiting.write('event: answer_delta\ndata: {"text":"替换后的回答"}\n\n');
    await page.locator('.assistant-pending .assistant-message-text').filter({hasText:'替换后的回答'}).waitFor();
    await pendingCheck();await page.locator('#assistantStop').click();
    await rollbackCheck('失败后保留的草稿');waiting.end();
    checks.push(`${width}: streaming stop restores history, hidden state, attachments and draft`);

    await send();await pendingCheck();
    const stream=width===1440;
    if(stream){waiting.writeHead(200,{'content-type':'text/event-stream'});waiting.write('event: answer_delta\ndata: {"text":"替换后的回答"}\n\n');}
    complete(stream);await page.locator('#assistantNotice').filter({hasText:'回答完成'}).waitFor();
    assert.equal(await answers.count(),2);assert.equal(await users.count(),2);
    assert.equal(await answers.filter({hasText:'原始回答'}).count(),0);
    assert.equal(await answers.filter({hasText:'后续回答'}).count(),0);
    assert.equal(await page.locator('#previously-hidden').count(),0);
    assert.equal(await answers.filter({hasText:'替换后的回答'}).count(),1);
    assert(await users.nth(1).evaluate(el=>el.nextElementSibling.classList.contains('assistant-message-assistant')));
    assert.equal(await editor.count(),0);
    await page.screenshot({path:path.join(output,`completed-${width}.png`)});
    checks.push(`${width}: successful ${stream?'SSE':'JSON'} retry replaces branch once in place`);
  }
  // Ordinary new questions still append without hiding existing answers.
  await page.locator('#assistantMessage').fill('新的问题');waiting=null;await page.locator('#assistantSubmit').click();
  for(let i=0;!waiting&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert(waiting);assert.equal(requests.at(-1).editTurnId,undefined);
  assert.equal(await page.locator('.assistant-message-assistant:visible').count(),3);
  complete();await page.locator('#assistantNotice').filter({hasText:'回答完成'}).waitFor();
  checks.push('Ordinary submit appends and preserves existing answers');
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:true,checks,requests:requests.length,errors},null,2));
  console.log(`PASS ${checks.length} browser scenarios; ${requests.length} local mock requests; no model calls`);
}catch(error){await page.screenshot({path:path.join(output,'failure.png')});await fs.writeFile(path.join(output,'failure.txt'),await page.locator('body').innerText());throw error;}
finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}

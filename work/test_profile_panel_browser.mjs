import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createProfilePreparation} from './profile_preparation.mjs';
import {profileEntities} from './profile_delta.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createProfilePanel} from './profile_panel.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';

const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output='E:/Codex/outputs/2026-12-09-profile-remove',dir=`E:/Codex/temp/20261209-profile-chat-sidebar/${randomUUID()}`;
await fs.mkdir(output,{recursive:true});
const raw={summary:'具备 Python 开发、数据管道和接口集成实践，希望寻找数据工程相关实习机会。',skills:[{name:'Python',evidence:'使用 Python 编写数据处理脚本'},{name:'Pandas',evidence:'通过 Pandas 清洗和校验数据'}],projects:[{name:'业务数据管道',responsibility:'实现接口取数、数据清洗和质量校验',evidence:'实现接口取数、数据清洗和质量校验'}],business_experience:[{name:'电商数据处理',evidence:'参与电商数据处理'}],query_facets:['Python','数据处理','接口','Pandas'],matching_query:'Python 数据处理',unknowns:['到岗时间待补充']};
let failEdit=false,failRead=false,delayRead=0;
const preparation=createProfilePreparation({directory:dir,legacy:{list:async()=>[]},modelFactory:()=>({request:async(prompt,input)=>{
  if(input.profiles)return {kind:'matched',reference:input.reference,profile_ids:[input.proposed_profile_id]};
  if(prompt.includes('只看事实'))return {complete:true,consistent:true,preserved:true,issues:[]};
  const m=input.message,p=input.current_profile;
  return {changes:[m.includes('删除')?{op:'remove',entity:'skill',id:p.skills.find(s=>s.name==='SQL').id,parent_id:'',field:'',value:null,evidence:m}:m.includes('修改')?{op:'replace',entity:'skill',id:p.skills.find(s=>s.name==='SQL').id,parent_id:'',field:'qualification',value:'基础使用',evidence:m}:{op:'add',entity:'skill',id:'',parent_id:'',field:'',value:{name:'SQL'},evidence:m}]};
},status:async()=>({usage:{input:1,output:1,requests:1,estimate:0}})})});
const a=await preparation.library.create({name:'数据工程实习版',role:'数据工程',profile:profileEntities(raw,'a'),sources:[{kind:'document',name:'示例简历.pdf',text:'使用 Python 编写数据处理脚本'}]});
const b=await preparation.library.create({name:'后端开发版',role:'后端开发',profile:profileEntities({...raw,summary:'Java 后端开发实践',skills:[{name:'Java',evidence:'使用 Java 开发服务'}]},'b')});
const repository=createAssistantSessionStore(dir+'/sessions',{protect:async(_op,v)=>v}),id=randomUUID();
await repository.write({id,title:'画像侧栏交互验收',created:Date.now(),updated:Date.now(),state:{workspace:{profileId:a.profile_id,profileVersion:a.version,profileVersionMode:'current'}},turns:[]});
const matching={prepareProfile:preparation.prepare,profileCatalog:preparation.catalog,profileLibrary:preparation.library,commitProfileDraft:preparation.commitDraft};
const agent=createMixedCareerAgent({repository,matching,store:{},modelFactory:()=>({request:async()=>{throw Error('unexpected model');},status:async()=>({usage:{}})})});
const profilePanel=createProfilePanel({repository,matching});
const handler=createAssistantHandler({},null,{repository,mixedAgent:agent,workspace:{profilePanel}});
const json=(res,v,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(v));};
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  try{
    if(u.pathname==='/api/assistant/chat'){
      let text='';for await(const chunk of req)text+=chunk;
      const body=JSON.parse(text);
      const turn=await agent.run(body,{profile_library:{selection:{action:'read',profile_id:b.profile_id,reference:'后端开发版'},rematch:false,target_roles:[],filters:{}}});
      await fs.writeFile(path.join(output,'聊天读取响应.json'),JSON.stringify(turn,null,2));
      return json(res,turn);
    }
    if(u.pathname==='/api/assistant/workspace/profiles'||u.pathname==='/api/assistant/workspace/action'){
      if(failRead&&req.method==='GET')return json(res,{error:'模拟读取故障'},500);
      if(failEdit&&req.method==='POST')return json(res,{error:'模拟提交故障'},500);
      if(delayRead&&req.method==='GET')await new Promise(r=>setTimeout(r,delayRead));
      return await handler(req,res,u.pathname);
    }
    const record=await repository.read(id),meta=repository.metadata(record);
    if(u.pathname==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[meta]});
    if(u.pathname==='/api/assistant/context')return json(res,{assistant_flow_version:12,knowledge:true,model:{configured:false}});
    if(u.pathname==='/api/assistant/workspace')return json(res,{conversationId:id,actions:record.state.workspace.actions||[],artifacts:[],capabilities:{taskControls:true}});
    if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,preparations:[],automaticTurns:[]});
    if(u.pathname==='/api/assistant/session')return json(res,{...meta,turns:record.turns,has_resume:false});
    if(u.pathname.startsWith('/api/'))return json(res,{error:'fixture has no '+u.pathname},404);
    const target=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));
    if(path.relative(root,target).startsWith('..'))return json(res,{error:'Forbidden'},403);
    let content=await fs.readFile(target);
    if(target.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
    res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(target)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
  }catch(e){json(res,{error:e.message},500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1536,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);await page.locator(`[data-session="${id}"]`).click();
  await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
  const panel=page.locator('#careerResultPanel');
  await page.locator('#assistantMessage').fill('查看后端开发版画像');await page.locator('#assistantSubmit').click();
  await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  assert((await panel.innerText()).includes('Java'));assert((await panel.innerText()).includes('学历、资历与求职条件'));
  assert.equal((await repository.read(id)).state.workspace.profileId,a.profile_id);
  const turn=(await repository.read(id)).turns.at(-1).turn;assert.doesNotMatch(turn.answer,/Java/);assert.equal(turn.result.profile_view.version,b.version);
  await page.screenshot({path:path.join(output,'聊天查看画像-自动展开.png')});
  await page.locator('#careerPanelClose').click();await page.locator('[data-profile-view]').click();
  await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  await page.locator('#careerPanelClose').click();await page.reload();await page.locator('[data-profile-view]').waitFor();assert(await panel.isHidden());
  await page.locator('[data-profile-view]').click();await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  await page.locator('[data-workspace-profiles]').click();
  await panel.locator('.pp-identity h3').filter({hasText:'数据工程实习版'}).waitFor();
  await panel.locator('[data-pp-word="skills:0"]').click();assert((await panel.innerText()).includes('使用 Python 编写数据处理脚本'));
  await page.screenshot({path:path.join(output,'画像侧栏-桌面.png')});
  await panel.locator('[data-pp-picker]').selectOption(b.profile_id);
  await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  assert.equal((await repository.read(id)).state.workspace.profileId,a.profile_id);
  await panel.locator('[data-pp-select]').click();await panel.locator('.pp-eyebrow').filter({hasText:'当前咨询画像'}).waitFor();assert.equal((await repository.read(id)).state.workspace.profileId,b.profile_id);
  await panel.locator('[data-pp-picker]').selectOption(a.profile_id);await panel.locator('[data-pp-select]').click();await panel.locator('.pp-eyebrow').filter({hasText:'当前咨询画像'}).waitFor();
  async function draft(message){
    if(message.startsWith('新增'))await panel.locator('[data-pp-edit]').first().click();
    else if(message.startsWith('删除')){await panel.locator('.pp-word-removable').filter({hasText:'SQL'}).hover();await panel.getByRole('button',{name:'删除技能：SQL',exact:true}).click();assert.equal(await page.locator('#assistantMessage').inputValue(),'删除技能「SQL」。');}
    else{const word=panel.locator('.pp-word').filter({hasText:'SQL'});if(await word.getAttribute('aria-pressed')!=='true')await word.click();await panel.locator('[data-pp-word-detail="skills"] button').filter({hasText:message.startsWith('删除')?'在对话中删除':'在对话中编辑'}).click();}
    assert(await page.locator('[data-profile-edit-context]').isVisible());
    await page.locator('#assistantMessage').fill(message);await page.locator('#assistantSubmit').click();await panel.locator('[data-pp-drafts] [data-decision=confirm]').waitFor();
  }
  await draft('新增技能：我会SQL查询');assert.equal((await preparation.library.get(a.profile_id)).revision,1);
  await panel.locator('[data-pp-drafts] [data-decision=cancel]').click();await page.waitForFunction(()=>!document.querySelector('[data-pp-drafts] [data-decision=confirm]'));
  assert.equal((await preparation.library.get(a.profile_id)).revision,1);
  await draft('新增技能：我会SQL查询');await page.screenshot({path:path.join(output,'画像侧栏-修改确认.png')});
  await panel.locator('[data-pp-drafts] [data-decision=confirm]').click();await page.waitForFunction(()=>document.querySelector('.pp-identity p')?.textContent.includes('v2'));
  assert((await preparation.library.get(a.profile_id)).profile.skills.some(s=>s.name==='SQL'));
  await draft('修改技能SQL，程度是基础使用');await panel.locator('[data-pp-drafts] [data-decision=confirm]').click();await page.waitForFunction(()=>document.querySelector('.pp-identity p')?.textContent.includes('v3'));
  await draft('删除技能SQL');await panel.locator('[data-pp-drafts] [data-decision=confirm]').click();await page.waitForFunction(()=>document.querySelector('.pp-identity p')?.textContent.includes('v4'));
  assert(!(await preparation.library.get(a.profile_id)).profile.skills.some(s=>s.name==='SQL'));
  assert.equal((await preparation.library.get(b.profile_id)).revision,1);
  await panel.locator('[data-pp-edit]').first().click();await page.locator('#assistantMessage').fill('输入保留测试');
  failEdit=true;await page.locator('#assistantSubmit').click();await page.locator('#assistantNotice').filter({hasText:'模拟提交故障'}).waitFor();assert.equal(await page.locator('#assistantMessage').inputValue(),'输入保留测试');failEdit=false;
  await page.locator('[data-profile-edit-exit]').click();await page.locator('#assistantMessage').fill('');failRead=true;await panel.locator('[data-pp-refresh]').click();await panel.locator('[data-pp-status]').filter({hasText:'读取失败'}).waitFor();failRead=false;await panel.locator('[data-pp-refresh]').click();await panel.locator('[data-pp-status]').filter({hasText:'已读取最新'}).waitFor();
  await page.locator('#assistantMessage').fill('普通咨询草稿');await panel.locator('[data-pp-edit]').first().click();
  assert.equal(await page.locator('#assistantMessage').inputValue(),'普通咨询草稿');assert.equal(await page.locator('[data-profile-edit-context]').count(),0);
  await page.locator('#assistantMessage').fill('');
  // Editing a browsed profile must bind that identity even when the panel is switched again.
  await panel.locator('[data-pp-picker]').selectOption(b.profile_id);await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  await panel.locator('[data-pp-edit]').first().click();await page.locator('#assistantMessage').fill('新增技能：我会SQL查询');
  await panel.locator('[data-pp-picker]').selectOption(a.profile_id);await panel.locator('.pp-identity h3').filter({hasText:'数据工程实习版'}).waitFor();
  assert((await page.locator('[data-profile-edit-context]').innerText()).includes('后端开发版'));
  await page.locator('#assistantSubmit').click();await panel.locator('[data-pp-drafts] [data-decision=confirm]').waitFor();
  assert((await panel.locator('[data-pp-drafts]').innerText()).includes('后端开发版'));
  await panel.locator('[data-pp-drafts] [data-decision=confirm]').click();
  await page.waitForFunction(()=>document.querySelector('.pp-identity h3')?.textContent==='后端开发版'&&document.querySelector('.pp-identity p')?.textContent.includes('v2'));
  assert.equal((await preparation.library.get(a.profile_id)).revision,4);assert.equal((await preparation.library.get(b.profile_id)).revision,2);
  await page.setViewportSize({width:375,height:812});await page.emulateMedia({reducedMotion:'reduce',colorScheme:'dark'});await page.screenshot({path:path.join(output,'画像侧栏-手机.png')});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await panel.locator('[data-pp-edit]').first().click();assert(await panel.isHidden());assert(await page.locator('[data-profile-edit-context]').isVisible());assert.equal(await page.locator('#assistantMessage').evaluate(el=>el===document.activeElement),true);
  await page.locator('[data-profile-edit-exit]').click();await page.locator('[data-workspace-profiles]').click();await panel.locator('.pp-identity h3').waitFor();
  await page.setViewportSize({width:844,height:390});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.addStyleTag({content:'.pp-panel{font-size:20px}.pp-panel p,.pp-panel button{font-size:20px}'});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1536,height:1000});
  delayRead=250;await panel.locator('[data-pp-refresh]').click();await page.locator('#careerPanelClose').click();await page.waitForTimeout(350);assert(await panel.isHidden());
  assert.deepEqual(errors,[]);await fs.writeFile(path.join(output,'浏览器验收.json'),JSON.stringify({passed:true,checks:['新版画像无需matchingId','浏览与选用分开','跨画像隔离','新增修改删除确认与刷新','取消不保存','提交失败保留输入','读取失败恢复','关闭后丢弃迟到响应','375px及横屏无横向溢出','减少动态效果及系统深色偏好下沿用应用主题','放大文本不横向溢出'],errors},null,2));
  console.log('PASS: profile panel HTTP + real graph with stub model + desktop/mobile browser');
}catch(error){const page=browser.contexts()[0]?.pages()[0];if(page){await fs.writeFile(path.join(output,'失败页面.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(output,'失败页面.png')});}throw error;}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}

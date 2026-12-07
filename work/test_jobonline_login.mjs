import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {createJobonlineLoginManager,readJobonlineWebsiteWindow,jobonlineLoginStatus,saveJobonlineLoginState,assertJobonlineCredential,jobonlineSessionDiagnostic} from './jobonline_login_session.mjs';
import {channelErrorDiagnostic} from './channel_collection_diagnostics.mjs';
import {collectJobonlineLoggedWindow} from './jobonline_logged_collection.mjs';
import {launchOrdinaryChromeContext} from './ordinary_chrome_session.mjs';
import {renderCollectionDashboard} from '../job_collector_ui/public/collection-dashboard.js';
import {writeNativeChannelRows,readNativeTaskRows} from './collector_native_sink.mjs';
const base='E:/Codex/work/20261127-jobonline-login-evidence/tests';
await fs.mkdir(base,{recursive:true});
const city={name:'北京',code:'110100'};
const raw=id=>({id:String(id),positionName:'数据标注',cityCode:110100});
function pageFixture({loggedIn=true,loginRequired=false,verificationRequired=false,body={code:200,object:{searchList:[raw(1)],moreList:[raw(1),raw(2)]}},responseError}={}){
  let calls=0;
  const page={url:()=> 'https://www.jobonline.cn/findPosition',waitForFunction:async()=>{},bringToFront:async()=>{},evaluate:async(fn,arg)=>{
    if(!arg)return {origin:'https://www.jobonline.cn',loggedIn,loginRequired,verificationRequired};
    calls++;return responseError?{ok:false,code:responseError}:{ok:true,body};
  }};
  return {page,calls:()=>calls};
}
const requestFactory=options=>async(url,init)=>options.fetchImpl(url,init);
test('visible login gate prevents requests even if a token remains',async()=>{
  const f=pageFixture({loggedIn:true,loginRequired:true});await assert.rejects(readJobonlineWebsiteWindow(f.page,'数据标注',city,{requestFactory}),{code:'login_required'});assert.equal(f.calls(),0);
});
test('logged website response keeps both lists, deduplicates and avoids Node credentials',async()=>{
  const f=pageFixture();let init;
  const result=await readJobonlineWebsiteWindow(f.page,'数据标注',city,{requestFactory:options=>async(url,value)=>{init=value;return options.fetchImpl(url,value);}});
  assert.equal(result.returnedCount,3);assert.equal(result.list.length,2);assert.equal(result.moreCount,2);assert.equal(result.list[1].website_list,'moreList');assert.doesNotMatch(JSON.stringify(init),/cookie|token|authorization/i);
});
test('expired and verification responses stop without retry',async()=>{
  for(const [code,expected]of [['10002','login_required'],['403','verification_required']]){
    const f=pageFixture({responseError:code});await assert.rejects(readJobonlineWebsiteWindow(f.page,'数据标注',city,{requestFactory}),{code:expected});assert.equal(f.calls(),1);
  }
});
test('existing-only attachment cannot start a browser',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'unconnected-'));let launches=0;
  await assert.rejects(launchOrdinaryChromeContext(profile,{executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',existingOnly:true,launch:()=>{launches++;throw Error('must not launch');}}),{code:'session_required'});
  assert.equal(launches,0);
});
test('manual confirmation requires real search success, not button acknowledgement',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'manager-')),f=pageFixture();let options,closed=0;
  const manager=createJobonlineLoginManager({profile,launchContext:async(p,o)=>{options=o;return {ordinaryPage:async()=>f.page,close:async()=>{closed++;}};},readWindow:async()=>{throw Object.assign(Error('expired'),{code:'login_required',loginEvidence:{source:'api_auth',code:'login_required'}});}});
  await manager.open('数据标注');assert.match(options.executablePath,/Edge/);
  await assert.rejects(manager.verify('数据标注',city),{code:'login_required'});assert.equal(options.existingOnly,true);assert.equal(closed,2);
  const state=JSON.parse(await fs.readFile(path.join(profile,'jobonline-login-state.json'),'utf8'));assert.equal(state.state,'login_required');assert.doesNotMatch(JSON.stringify(state),/cookie|token|secret/i);
});
test('disconnected browser cannot prove expired login',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'state-'));await saveJobonlineLoginState('verified',{profile});assert.equal((await jobonlineLoginStatus({profile})).state,'unverified');assert.equal((await jobonlineLoginStatus({profile})).requiresAction,false);
});
test('larger logged window enters native-ingestion callback with dedup and retained history',async()=>{
  const retained=[{platform:'就业在线',job_id:'old',job_description:'历史完整职责'}];let checkpoint,ingested=[];
  const rows=await collectJobonlineLoggedWindow({keyword:'数据标注',city,retained,collectWindow:async()=>({list:Array.from({length:200},(_,i)=>raw(i)),searchCount:20,moreCount:180,returnedCount:200}),onCheckpoint:async value=>{checkpoint=value;},onRows:async values=>{ingested.push(...values);}});
  assert.equal(rows.length,201);assert.equal(ingested.length,200);assert.equal(checkpoint.more_count,180);assert.equal(checkpoint.completed,true);assert.equal(checkpoint.completion_scope,'logged_website_window');
  await assert.rejects(collectJobonlineLoggedWindow({keyword:'数据标注',city,retained,collectWindow:async()=>{throw Object.assign(Error('expired'),{code:'session_required'});}}),e=>e.code==='session_required'&&e.partialRows.length===1);
});
test('credentials check executes only boolean probes in the page',async()=>{
  let credentialProbe;
  const f=pageFixture();const original=f.page.evaluate;f.page.evaluate=async(fn,arg)=>{if(!arg)credentialProbe=fn.toString();return original(fn,arg);};
  await readJobonlineWebsiteWindow(f.page,'数据标注',city,{requestFactory});
  const result=vm.runInNewContext('('+credentialProbe+')()',{location:{origin:'https://www.jobonline.cn',pathname:'/findPosition',hash:''},localStorage:{getItem:()=>{throw Error('must not inspect token');}},document:{body:{innerText:'岗位列表'},querySelectorAll:()=>[]}});
  assert.equal(result.loginRequired,false);assert.doesNotMatch(JSON.stringify(result),/secret/);
});
test('logged collection writes real isolated SQLite with 200 website rows and preserved other channels',async()=>{
  const directory=await fs.mkdtemp(path.join(base,'native-')),id=path.basename(directory);
  await fs.writeFile(path.join(directory,'任务归属.json'),JSON.stringify({task_id:id}));
  await writeNativeChannelRows(directory,id,[{platform:'就业在线',job_id:'historical',job_name:'历史岗位'},{platform:'国聘',job_id:'keep',job_name:'保留其他渠道'}]);
  const retained=await readNativeTaskRows(directory,id,'jobonline');
  await collectJobonlineLoggedWindow({keyword:'数据标注',city,retained,collectWindow:async()=>({list:Array.from({length:200},(_,i)=>raw(i)),searchCount:20,moreCount:180,returnedCount:200}),onRows:rows=>writeNativeChannelRows(directory,id,rows)});
  assert.equal((await readNativeTaskRows(directory,id,'jobonline')).length,201);
  assert.equal((await readNativeTaskRows(directory,id,'iguopin')).length,1);
});
test('login recovery is visible outside collapsed channel details only when needed',()=>{
  const format={number:String,escapeHtml:String},task={id:'owned',status:'ready',platforms:['jobonline'],collectUntilExhausted:true,metrics:{knowledgeRows:258,liveCollection:{platformCounts:{jobonline:258}},jobonlineSession:{state:'login_required',label:'请先登录',connected:false,requiresAction:true}}};
  let html=renderCollectionDashboard(task,format);assert.ok(html.indexOf('jobonline-login-prompt')<html.indexOf('<details'));assert.match(html,/session-open-jobonline/);assert.doesNotMatch(html,/session-process-jobonline/);
  task.metrics.jobonlineSession={state:'pending',connected:true,actionRequested:true};html=renderCollectionDashboard(task,format);assert.match(html,/验证并继续采集/);
  for(const status of ['running','ready','completed']){
    task.status=status;task.metrics.jobonlineSession={state:'verified',connected:true};
    html=renderCollectionDashboard(task,format);
    assert.doesNotMatch(html,/class="jobonline-login-prompt"|session-(open|process)-jobonline/);
  }
  task.status='running';
  for(const state of ['expired','verification_required']){
    task.metrics.jobonlineSession={state,connected:true,requiresAction:true};html=renderCollectionDashboard(task,format);
    assert.match(html,/class="jobonline-login-prompt"/);assert.match(html,/session-process-jobonline/);
  }
  task.metrics.jobonlineSession={state:'checking',connected:true,actionRequested:true};html=renderCollectionDashboard(task,format);
  assert.match(html,/aria-busy="true"/);assert.match(html,/data-action="session-open-jobonline" disabled/);
  assert.match(html,/data-action="session-process-jobonline" disabled>验证中…/);
  task.metrics.jobonlineSession={state:'verified',connected:true};
  task.metrics.channelHeartbeats={jobonline:{state:'blocked',requiresManual:false,code:'network_timeout'}};
  html=renderCollectionDashboard(task,format);assert.doesNotMatch(html,/session-(open|process)-jobonline/);
});


test('unknown, closed, and legacy pending states never override active collection',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'unknown-'));
  for(const state of ['pending','expired','login_required','verification_required','verified']){
    await saveJobonlineLoginState(state,{profile});
    const session=await jobonlineLoginStatus({profile});assert.equal(session.requiresAction,false);assert.equal(jobonlineSessionDiagnostic(session),null);
    const html=renderCollectionDashboard({id:'test',status:'running',platforms:['jobonline'],metrics:{knowledgeRows:0,jobonlineSession:session,channelHeartbeats:{jobonline:{state:'healthy',label:'入库活跃'}}}},{number:String,escapeHtml:String});
    assert.doesNotMatch(html,/jobonline-login-prompt|session-open-jobonline/);assert.match(html,/入库活跃/);
  }
});
test('token absence alone does not block an accessible website API',async()=>{
  const f=pageFixture({loggedIn:false});const result=await readJobonlineWebsiteWindow(f.page,'数据标注',city,{requestFactory});assert.equal(result.list.length,2);assert.equal(f.calls(),1);
});
test('collection automatically opens/reuses its saved profile without manual pre-opening',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'auto-'));let launchOptions,launchedProfile;const f=pageFixture();
  await saveJobonlineLoginState('login_required',{profile,evidence:{source:'api_auth'}});
  const manager=createJobonlineLoginManager({profile,launchContext:async(p,o)=>{launchedProfile=p;launchOptions=o;assert.equal((await jobonlineLoginStatus({profile})).requiresAction,false);return {ordinaryPage:async()=>f.page,close:async()=>{}};}});
  const result=await manager.withCollection('数据标注',city,({collectWindow})=>collectWindow(),{requestFactory});
  assert.equal(launchedProfile,profile);assert.equal(launchOptions.existingOnly,false);assert.equal(result.list.length,2);assert.equal(f.calls(),1);
  const saved=JSON.parse(await fs.readFile(path.join(profile,'jobonline-login-state.json'),'utf8'));assert.equal(saved.state,'verified');
});
test('browser connection and network failures do not become login requests',async()=>{
  for(const kind of ['connection','network']){
    const profile=await fs.mkdtemp(path.join(base,kind+'-')),f=pageFixture();
    const manager=createJobonlineLoginManager({profile,launchContext:async()=>{if(kind==='connection')throw Object.assign(Error('not attached'),{code:'session_required'});return {ordinaryPage:async()=>f.page,close:async()=>{}};},readWindow:async()=>{throw Object.assign(Error('network timeout'),{code:'network_timeout'});}});
    await assert.rejects(manager.collect('数据标注',city),{code:kind==='connection'?'browser_connection_failed':'network_timeout'});
    assert.equal((await manager.status()).requiresAction,false);
  }
});
test('observed website gate becomes an actionable panel state, no data request is sent',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'gate-')),f=pageFixture({loginRequired:true});
  const manager=createJobonlineLoginManager({profile,launchContext:async()=>({ordinaryPage:async()=>f.page,close:async()=>{}})});
  await assert.rejects(manager.collect('数据标注',city,{requestFactory}),{code:'login_required'});assert.equal(f.calls(),0);
  const state=await manager.status();assert.equal(state.requiresAction,true);assert.equal(state.evidence.source,'page_login');assert.equal(jobonlineSessionDiagnostic(state).code,'login_required');
});
test('actual DOM probe distinguishes optional login link, login gate, and captcha',async()=>{
  const shown={innerText:'请先登录',getClientRects:()=>[{}],querySelector:()=>({})};
  for(const [text,pathname,challenge,expected]of [
    ['岗位列表 登录 / 注册','/findPosition',false,null],
    ['岗位列表\n登录后查看更多推荐内容 >>','/findPosition',false,null],
    ['请先登录后搜索','/findPosition',false,'login_required'],
    ['登录','/login',false,'login_required'],
    ['安全验证','/findPosition',true,'verification_required']
  ]){
    const page={evaluate:async fn=>vm.runInNewContext('('+fn.toString()+')()',{location:{origin:'https://www.jobonline.cn',pathname,hash:''},getComputedStyle:()=>({visibility:'visible'}),document:{body:{innerText:text},querySelectorAll:selector=>selector.includes('#WAF')&&challenge?[shown]:[]}})};
    if(expected)await assert.rejects(assertJobonlineCredential(page),{code:expected});else await assertJobonlineCredential(page);
  }
});


test('HTTP-success auth errors remain login gates, not empty successful searches',async()=>{
  const f=pageFixture({body:{code:'10004',object:null}});
  await assert.rejects(readJobonlineWebsiteWindow(f.page,'数据标注',city,{requestFactory}),error=>error.code==='login_required'&&error.loginEvidence.source==='api_auth');assert.equal(f.calls(),1);
});
test('technical failures have distinct non-login channel diagnostics',()=>{
  for(const code of ['browser_connection_failed','jobonline_client_unavailable','network_timeout']){
    const diagnostic=channelErrorDiagnostic([{code}]);assert.equal(diagnostic.status,'failed');assert.equal(diagnostic.code,code);assert.doesNotMatch(diagnostic.label,/登录/);
  }
});
test('cached completion without website reads does not assert verified login',async()=>{
  const profile=await fs.mkdtemp(path.join(base,'cached-')),f=pageFixture();
  const manager=createJobonlineLoginManager({profile,launchContext:async()=>({ordinaryPage:async()=>f.page,close:async()=>{}})});
  await manager.withCollection('数据标注',city,async()=>[]);assert.equal(f.calls(),0);
  const saved=JSON.parse(await fs.readFile(path.join(profile,'jobonline-login-state.json'),'utf8'));assert.equal(saved.state,'unverified');
});


test('real local browser DOM: hidden login is ignored, blocking modal and captcha stop',async()=>{
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const page=await browser.newPage();await page.route('https://www.jobonline.cn/**',route=>route.fulfill({contentType:'text/html',body:'<html><body>岗位列表</body></html>'}));await page.goto('https://www.jobonline.cn/findPosition');
    await page.setContent('<body>岗位列表 <a>登录 / 注册</a><div role="dialog" style="display:none">请先登录<input type="tel"></div></body>');await assertJobonlineCredential(page);
    await page.setContent('<body>岗位列表<div role="dialog">短信登录<input type="tel"></div></body>');await assert.rejects(assertJobonlineCredential(page),{code:'login_required'});
    await page.setContent('<body>岗位列表<div class="captcha-dialog">请完成验证</div></body>');await assert.rejects(assertJobonlineCredential(page),{code:'verification_required'});
    await page.setContent('<body>岗位列表<p>登录后查看更多推荐内容 &gt;&gt;</p></body>');await assertJobonlineCredential(page);
  }finally{await browser.close();}
});


test('legacy blocked session exposes recovery controls without asserting logged-out state',()=>{
  const task={id:'legacy',status:'running',platforms:['jobonline','job51'],metrics:{knowledgeRows:0,jobonlineSession:{state:'unverified',connected:false,requiresAction:false},channelHeartbeats:{jobonline:{state:'blocked',code:'session_required',label:'待更新会话',requiresManual:true}},channelDiagnostics:{job51:{status:'manual'}}}};
  const render=()=>renderCollectionDashboard(task,{number:String,escapeHtml:String});
  let html=render();assert.match(html,/session-open-jobonline/);assert.doesNotMatch(html,/session-process-jobonline|class="jobonline-login-prompt"|verify-open-job51/);assert.match(html,/manual-open-job51/);
  task.metrics.jobonlineSession={state:'pending',connected:true};html=render();assert.match(html,/session-process-jobonline/);assert.match(html,/验证并继续采集/);
  delete task.metrics.jobonlineSession;html=render();assert.match(html,/session-open-jobonline/);
  task.metrics.channelHeartbeats.jobonline={state:'healthy',label:'入库活跃'};task.metrics.channelDiagnostics.jobonline={status:'manual',code:'session_required'};html=render();assert.doesNotMatch(html,/session-open-jobonline/);
});

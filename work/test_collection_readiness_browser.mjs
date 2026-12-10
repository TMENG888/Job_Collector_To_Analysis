import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

// Browser regression tests use synthetic data and never contact a business API.
const publicRoot=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output=process.argv[2]||'E:/Codex/outputs/20261210-readiness-flicker';
await fs.mkdir(output,{recursive:true});
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/collection-readiness.css">
<style>:root{--cw-ink:#172b36;--cw-muted:#627582;--cw-line:#dce4e8;--cw-paper:#fff;--cw-rail:#f4f7f8;--cw-accent:#17685c}*{box-sizing:border-box}body{margin:0;background:#eef2f4;font:14px system-ui}#panel{max-width:500px;height:100vh;overflow:auto;margin-left:auto;padding:16px;background:white}button{border:1px solid #d3dcdf;border-radius:6px;padding:6px 10px;background:white}button:disabled{opacity:.5}</style>
<main id="panel"><div id="root"></div></main>
<script type="module">import {mountCollectionReadiness} from '/collection-readiness.js';window.dispose=mountCollectionReadiness(document.querySelector('#root'),{request:window.fixtureRequest,openCollection:id=>window.opened=id});window.mounted=true;</script>`;
const server=http.createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(pathname==='/'){res.setHeader('content-type','text/html;charset=utf-8');return res.end(html);}
  if(!['/collection-readiness.js','/collection-readiness.css','/confirmation-dialog.js'].includes(pathname)){res.writeHead(404);return res.end();}
  try{res.setHeader('content-type',pathname.endsWith('.css')?'text/css':'text/javascript');res.end(await fs.readFile(path.join(publicRoot,pathname)));}
  catch{res.writeHead(500);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'msedge',headless:true});
const page=await browser.newPage({viewport:{width:1100,height:800}}),errors=[],checks=[];
page.on('pageerror',error=>errors.push(error.message));
const check=(name,value)=>{assert.ok(value,name);checks.push({name,passed:true});};
const idle=()=>page.waitForFunction(()=>window.mounted&&window.activeRequests===0&&!document.querySelector('[data-readiness-inspect]:disabled'));
const poll=async()=>{await page.evaluate(()=>window.tick());await idle();};
try{
  await page.addInitScript(()=>{
    window.setInterval=(fn,ms)=>{window.tick=fn;window.pollMs=ms;return 41;};
    window.clearInterval=id=>{window.cleared=id;};
    window.makeItem=id=>({taskId:id,role:'测试岗位 '+id,label:'测试采集任务 '+id,keywords:['合成检索词'],rows:900,collectionStatus:'completed',result:{canStart:true,stale:false,coverage:true,usableRows:800,scored:750,suspected:180,pending:50,empty:0,evidenceUnavailable:0,excludedByUpperBound:0,selectedSuspected:160,message:'内部详细统计说明不应展示。',checkedAt:'2026-12-10T01:00:00.000Z',fingerprint:'fixture-v1'}});
    window.data=Array.from({length:10},(_,i)=>window.makeItem('task-'+i));
    window.calls=[];window.activeRequests=0;window.maxActive=0;window.inspectCount=0;
    window.hold=kind=>{window.holdKind=kind;window.release=null;};
    window.fixtureRequest=async url=>{
      const kind=url.includes('/inspect?')?'inspect':'list';
      if(kind==='list'&&url!=='/api/insights/collection-readiness')throw Error('Unexpected paid/mutation API: '+url);
      window.calls.push(url);window.activeRequests++;window.maxActive=Math.max(window.maxActive,window.activeRequests);
      const snapshot=structuredClone(window.data);
      const id=new URL(url,'http://fixture').searchParams.get('taskId');
      try{
        if(window.holdKind===kind){window.holdKind=null;await new Promise(resolve=>window.release=resolve);}
        if(window.failKind===kind){window.failKind=null;throw Error('模拟网络故障');}
        if(kind==='list')return {items:snapshot};
        window.inspectCount++;
        const result={...snapshot.find(item=>item.taskId===id).result,stale:false,checkedAt:new Date(Date.UTC(2026,11,10,1,0,window.inspectCount)).toISOString(),fingerprint:'fixture-'+window.inspectCount};
        if(window.nextSuspected!=null){result.suspected=window.nextSuspected;window.nextSuspected=null;}
        // Simulate a backend that repeatedly marks a saved result stale.
        window.data.find(item=>item.taskId===id).result={...result,stale:true};
        return result;
      }finally{window.activeRequests--;}
    };
    if(location.search.includes('initialSlow')){window.data.forEach(item=>item.result.stale=true);window.hold('inspect');}
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);await idle();
  check('initial pagination and 5-second polling',await page.evaluate(()=>document.querySelectorAll('article').length===8&&window.pollMs===5000&&document.querySelector('[data-readiness-page]').textContent==='1 / 2'));
  check('no annotation prose, statistical rules or timestamp captions in the panel',await page.evaluate(()=>!/(TextCNN|调和平均|仅本任务|固定标注样本|内部详细统计说明|统计时间|标注后正例)/.test(document.querySelector('#root').textContent)&&!document.querySelector('[data-readiness-part="coverage"]')&&document.querySelector('article').textContent.includes('已达标')));
  await page.evaluate(()=>{
    window.card=document.querySelector('article');window.header=card.querySelector('header');window.button=card.querySelector('[data-readiness-inspect]');window.counter=card.querySelector('dd');
    button.focus({preventScroll:true});document.querySelector('#panel').scrollTop=350;
    window.scrollBefore=document.querySelector('#panel').scrollTop;window.heightBefore=card.offsetHeight;
    window.badMutations=[];
    window.observer=new MutationObserver(records=>{for(const record of records)for(const node of [...record.addedNodes,...record.removedNodes])if(node.nodeType===1&&(node.matches('article,[data-readiness-part="stale"]')||node.querySelector('article,[data-readiness-part="stale"]')))window.badMutations.push(node.outerHTML);});
    observer.observe(document.querySelector('[data-readiness-list]'),{childList:true,subtree:true});
    window.data.forEach(item=>item.result.stale=true);
    window.hold('inspect');window.tick();
  });
  await page.waitForFunction(()=>!!window.release);
  check('pending verification keeps layout and disables training',await page.evaluate(()=>card===document.querySelector('article')&&card.offsetHeight===heightBefore&&!document.querySelector('[data-readiness-part="stale"]')&&card.querySelector('[data-readiness-start]').disabled&&document.activeElement===button));
  await page.evaluate(()=>window.release());await idle();
  for(let i=0;i<4;i++)await poll();
  check('repeated stale/time refreshes preserve nodes, focus and scroll without transient warning',await page.evaluate(()=>card===document.querySelector('article')&&header===card.querySelector('header')&&button===card.querySelector('[data-readiness-inspect]')&&counter===card.querySelector('dd')&&document.activeElement===button&&document.querySelector('#panel').scrollTop===scrollBefore&&card.offsetHeight===heightBefore&&window.badMutations.length===0&&!card.querySelector('[data-readiness-start]').disabled));
  await page.evaluate(()=>{
    observer.disconnect();window.data[0].result.suspected=222;window.data[0].result.coverage=false;
    window.data[0].job={id:'job-fixture',status:'labeling',message:'内部训练流程解释不应展示。',progress:{done:46,total:500}};
  });await poll();
  check('changed counts and optional training stage render without replacing existing controls',await page.evaluate(()=>card===document.querySelector('article')&&button===card.querySelector('[data-readiness-inspect]')&&card.querySelectorAll('dd')[3].textContent==='222'&&card.querySelector('[data-readiness-part="progress"]').textContent.includes('46 / 500')&&!card.querySelector('[data-readiness-start]')&&!!card.querySelector('[data-readiness-stop]')));
  await page.evaluate(()=>{window.stage=card.querySelector('section');window.data[0].job.status='training';window.data[0].job.progress.done=500;});await poll();
  check('training progress updates in place',await page.evaluate(()=>stage===card.querySelector('section')&&stage.textContent.includes('训练验收中')&&stage.textContent.includes('500 / 500')));
  check('training stage keeps status and progress without explanatory prose',await page.evaluate(()=>!stage.textContent.includes('内部训练流程解释')));
  await page.evaluate(()=>{window.data[0].job=null;window.data[0].result.coverage=true;});await poll();
  await page.evaluate(()=>{window.failKind='inspect';window.tick();});await idle();
  check('inspection failure exposes stale state and blocks training',await page.evaluate(()=>!!card.querySelector('[data-readiness-part="stale"]')&&card.querySelector('[data-readiness-start]').disabled&&document.querySelector('[data-readiness-notice]').textContent.includes('模拟网络故障')));
  await poll();
  check('successful retry clears stale state and restores training eligibility',await page.evaluate(()=>!card.querySelector('[data-readiness-part="stale"]')&&!card.querySelector('[data-readiness-start]').disabled&&!document.querySelector('[data-readiness-notice]').textContent));
  await page.evaluate(()=>{window.failKind='list';window.tick();});await idle();
  check('list failure also blocks use of old training authorization',await page.evaluate(()=>card.querySelector('[data-readiness-start]').disabled&&!!card.querySelector('[data-readiness-part="stale"]')));await poll();
  await page.evaluate(()=>{window.hold('list');window.tick();});await page.waitForFunction(()=>!!window.release);
  await page.evaluate(()=>{window.nextSuspected=333;window.inspectBefore=window.inspectCount;button.click();});
  check('manual refresh waits for in-flight polling',await page.evaluate(()=>window.inspectCount===window.inspectBefore&&window.activeRequests===1));
  await page.evaluate(()=>window.release());await idle();
  // First inspection belongs to the poll; last inspection is the manual request.
  check('manual refresh cannot be overwritten by an older poll',await page.evaluate(()=>card.querySelectorAll('dd')[3].textContent==='333'&&window.maxActive===1&&document.querySelector('[data-readiness-notice]').textContent==='已更新'));
  await page.evaluate(()=>{window.data[0].result.stale=false;window.failKind='inspect';button.click();});await idle();
  check('failed manual refresh disables previously fresh training',await page.evaluate(()=>card.querySelector('[data-readiness-start]').disabled));await poll();
  check('recovery clears a previous manual error',await page.evaluate(()=>!document.querySelector('[data-readiness-notice]').textContent));
  await page.evaluate(()=>{window.data=[window.data[1],window.data[0],window.makeItem('new-task'),...window.data.slice(3)];button.focus({preventScroll:true});});await poll();
  check('reorder/add/remove retains surviving card and focused button',await page.evaluate(()=>document.querySelectorAll('article')[1]===card&&document.activeElement===button&&!!document.querySelector('[data-readiness-id="new-task"]')&&!document.querySelector('[data-readiness-id="task-2"]')));
  await page.locator('[data-readiness-next]').click();await idle();
  check('next page shows correct cards',await page.evaluate(()=>document.querySelectorAll('article').length===2&&document.querySelector('[data-readiness-page]').textContent==='2 / 2'));
  await page.evaluate(()=>{window.data=window.data.slice(0,2);});await poll();
  check('shrinking dataset clamps pagination',await page.evaluate(()=>document.querySelectorAll('article').length===2&&document.querySelector('[data-readiness-page]').textContent==='1 / 1'&&document.querySelector('[data-readiness-next]').disabled));
  await page.setViewportSize({width:375,height:812});
  check('narrow sidebar has no horizontal overflow',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#panel').scrollWidth<=document.querySelector('#panel').clientWidth));
  await page.evaluate(()=>document.querySelector('#panel').scrollTop=0);
  await page.screenshot({path:path.join(output,'readiness-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1100,height:800});await page.screenshot({path:path.join(output,'readiness-desktop.png'),fullPage:true});
  await page.evaluate(()=>{window.hold('inspect');window.tick();});await page.waitForFunction(()=>!!window.release);
  await page.evaluate(()=>{window.beforeDispose=window.calls.length;window.dispose();document.querySelector('#root').innerHTML='<p>已切换至其他面板</p>';window.release();});
  await page.waitForFunction(()=>window.activeRequests===0);
  check('late responses after disposal cannot alter next view or issue more requests',await page.evaluate(()=>document.querySelector('#root').textContent==='已切换至其他面板'&&window.calls.length===window.beforeDispose&&window.cleared===41));
  check('polling never prepares, trains or mutates data',await page.evaluate(()=>window.calls.every(url=>url==='/api/insights/collection-readiness'||url.startsWith('/api/insights/collection-readiness/inspect?'))));
  await page.goto(`http://127.0.0.1:${server.address().port}/?initialSlow=1`);await page.waitForFunction(()=>!!window.release);
  check('first visit renders cards before slow inspection finishes with training disabled',await page.evaluate(()=>document.querySelectorAll('article').length===8&&[...document.querySelectorAll('[data-readiness-start]')].every(button=>button.disabled)&&!document.querySelector('[data-readiness-part="stale"]')));
  await page.evaluate(()=>{window.firstCard=document.querySelector('article');window.release();});await idle();
  check('first verification finishes without replacing initial cards',await page.evaluate(()=>window.firstCard===document.querySelector('article')&&!firstCard.querySelector('[data-readiness-start]').disabled));
  check('no browser errors',errors.length===0);
  await fs.writeFile(path.join(output,'browser-results.json'),JSON.stringify({type:'UI regression and state/interaction checks; no model generalization claim',checks,errors},null,2));
  console.log(JSON.stringify({passed:checks.length,output},null,2));
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}

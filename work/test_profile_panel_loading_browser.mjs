import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {chromium} from 'playwright-core';

const root=new URL('../job_collector_ui/public/',import.meta.url);
const server=http.createServer(async(req,res)=>{
  try{
    const name=new URL(req.url,'http://localhost').pathname.slice(1);
    if(!['profile-panel.js','profile-confirmation.js'].includes(name)){res.setHeader('content-type','text/html');res.end('<main id="panel"></main>');return;}
    res.setHeader('content-type','text/javascript');res.end(await fs.readFile(new URL(name,root)));
  }catch(e){res.statusCode=500;res.end(e.message);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(async()=>{
    const {mountProfilePanel}=await import('/profile-panel.js');
    window.makeData=id=>({profiles:['a','b'].map(profile_id=>({profile_id,name:profile_id,target_role:'方向'+profile_id})),selected_id:id,active_id:'a',current:{profile_id:id,name:'画像'+id,version:'v1',current_version:'v1',revision:1,profile:{skills:[{name:'技能'+id,evidence:'原文'}]},sources:[]},actions:[]});
    window.mount=()=>{window.pending=[];window.panel=mountProfilePanel(document.querySelector('#panel'),{conversationId:'session',request:url=>new Promise((resolve,reject)=>pending.push({url,resolve,reject}))});};
    mount();
    // Polls arriving before the first response must not invalidate it.
    void panel.refresh();void panel.refresh();void panel.refresh();
  });
  assert.equal(await page.evaluate(()=>pending.length),1,'同一画像读取应合并，不能被轮询反复作废');
  assert.match(await page.locator('[data-pp-status]').innerText(),/正在读取/);
  await page.evaluate(()=>pending[0].resolve(makeData('a')));
  await page.locator('.pp-identity h3').filter({hasText:'画像a'}).waitFor();
  await page.evaluate(()=>{void panel.refresh();void panel.refresh({profileId:'b'});});
  await page.evaluate(()=>pending[2].resolve(makeData('b')));
  await page.locator('.pp-identity h3').filter({hasText:'画像b'}).waitFor();
  await page.evaluate(()=>pending[1].resolve(makeData('a')));
  assert.equal(await page.locator('.pp-identity h3').innerText(),'画像b','旧响应不得覆盖新的浏览身份');
  await page.evaluate(()=>{void panel.refresh();pending[3].reject(Error('请求超时'));});
  await page.locator('[data-pp-status]').filter({hasText:'读取失败'}).waitFor();
  assert.equal(await page.locator('.pp-identity h3').innerText(),'画像b','读取失败保留已显示内容');
  await page.locator('[data-pp-refresh]').click();
  await page.evaluate(()=>pending[4].resolve(makeData('b')));
  await page.locator('[data-pp-status]').filter({hasText:'已读取最新'}).waitFor();
  await page.evaluate(()=>{void panel.refresh();panel.dispose();document.querySelector('#panel').innerHTML='已关闭';pending[5].resolve(makeData('a'));});
  assert.equal(await page.locator('#panel').innerText(),'已关闭');
  await page.evaluate(()=>{mount();pending[0].reject(Error('连接失败'));});
  await page.locator('[data-pp-status]').filter({hasText:'读取失败'}).waitFor();
  assert.match(await page.locator('[data-pp-picker]').innerText(),/读取失败/);
  await page.locator('[data-pp-refresh]').click();
  await page.evaluate(()=>pending[1].resolve({profiles:[],current:null,actions:[]}));
  await page.locator('.cw-empty').filter({hasText:'尚无已保存画像'}).waitFor();
  await page.evaluate(()=>panel.dispose());
  assert.deepEqual(errors,[]);
  console.log('PASS: polling coalescing, initial loading, stale selection, failed read/retry, late response after close, empty catalog');
}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}

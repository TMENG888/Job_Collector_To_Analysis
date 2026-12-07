import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createChannelScheduler,connectChannelScheduler,exposeChannelScheduler,relayChannelScheduler} from './collection_channel_scheduler.mjs';
import {channelRequest,channelCheckpoint} from './collection_channel_pause.mjs';
import {renderCollectionDashboard} from '../job_collector_ui/public/collection-dashboard.js';
const latch=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const tick=()=>new Promise(r=>setImmediate(r));

test('pause drains parallel requests; other channel finishes; resume never reruns or loses position',async()=>{
  const started=latch(),release=latch(),other=latch(),aCalls=[],bCalls=[];let active=0,runs=0;
  const scheduler=createChannelScheduler({platforms:['a','b'],run:async p=>{
    if(p==='b'){await other.promise;for(let i=0;i<3;i++)await channelRequest(()=>bCalls.push(i));return;}
    runs++;
    await Promise.all([1,2].map(i=>channelRequest(async()=>{aCalls.push(i);if(++active===2)started.resolve();await release.promise;})));
    await channelRequest(()=>aCalls.push(3));
  }});
  let finished=false;const done=scheduler.start().then(r=>{finished=true;return r;});
  await started.promise;
  assert.equal(scheduler.pause('a').state,'pausing');assert.equal(scheduler.pause('a').alreadyPaused,true);
  release.resolve();other.resolve();
  for(let i=0;i<8;i++)await tick();
  assert.equal(scheduler.snapshot().a.state,'paused');assert.equal(scheduler.snapshot().b.state,'completed');
  assert.deepEqual(aCalls,[1,2]);assert.deepEqual(bCalls,[0,1,2]);assert.equal(finished,false);
  // A stale release cannot resume a user-paused channel.
  scheduler.release('a','old-token');await tick();assert.deepEqual(aCalls,[1,2]);
  assert.throws(()=>scheduler.hold('a'),/会话仍在使用/);
  scheduler.resume('a');assert.throws(()=>scheduler.resume('a'),/未重复启动/);
  assert.equal((await done).length,2);assert.deepEqual(aCalls,[1,2,3]);assert.equal(runs,1);
});

test('queued platform stays paused when the other channel completes; invalid platform rejected',async()=>{
  const release=latch(),started=latch(),calls=[];
  const scheduler=createChannelScheduler({platforms:['a','b'],limit:1,run:async(p,{restart})=>{calls.push([p,restart]);if(p==='a'){started.resolve();await release.promise;}}});
  const done=scheduler.start();await started.promise;
  scheduler.pause('b');assert.throws(()=>scheduler.pause('foreign'),/未启用/);
  release.resolve();await tick();assert.deepEqual(calls,[['a',false]]);
  scheduler.resume('b');await done;assert.deepEqual(calls,[['a',false],['b',false]]);
});

test('resource stop wakes paused channel and does not start its next request',async()=>{
  const a=latch(),b=latch(),release=latch();let stop=false,next=false;
  const scheduler=createChannelScheduler({platforms:['a','b'],shouldStop:()=>stop,run:async p=>{
    if(p==='a'){await channelRequest(async()=>{a.resolve();await release.promise;});await channelRequest(()=>{next=true;});}
    else{await b.promise;stop=true;}
  }});
  const done=scheduler.start();await a.promise;scheduler.pause('a');release.resolve();await tick();b.resolve();
  await done;assert.equal(next,false);
});

test('IPC exposes capability and platform-specific pause/resume; old workers reject pause',async()=>{
  const child=new EventEmitter(),endpoint=new EventEmitter();child.connected=endpoint.connected=true;
  child.send=(message,cb)=>{queueMicrotask(()=>endpoint.emit('message',message));cb?.();};
  endpoint.send=(message,cb)=>{queueMicrotask(()=>child.emit('message',message));cb?.();};
  const control=connectChannelScheduler(child),started=latch(),release=latch();let next=false;
  const scheduler=createChannelScheduler({platforms:['a'],onState:(platform,entry)=>endpoint.send({type:'channel-state',platform,entry}),run:async()=>{await channelRequest(async()=>{started.resolve();await release.promise;});await channelCheckpoint();next=true;}});
  const detach=exposeChannelScheduler(scheduler,endpoint),done=scheduler.start();await started.promise;
  assert.equal(control.pauseSupported,true);assert.equal((await control.request('pause','a')).state,'pausing');release.resolve();await tick();
  assert.equal(control.state('a'),'paused');assert.equal(next,false);
  await control.request('resume','a');await done;detach();await tick();assert.equal(control.pauseSupported,false);
  const old=new EventEmitter();old.connected=true;old.send=()=>assert.fail('must not send');const oldControl=connectChannelScheduler(old);
  old.emit('message',{type:'channel-ready',states:{a:{state:'running'}}});
  await assert.rejects(oldControl.request('pause','a'),/未加载独立暂停/);
});

test('six platform controls reflect live state in cards and table without duplicate resume',()=>{
  const platforms=['shixiseng','iguopin','mohrss','job51','zhaopin','jobonline'];
  const task={id:'test',platforms,status:'running',metrics:{knowledgeRows:0},channelControls:Object.fromEntries(platforms.map(key=>[key,{state:'running',supported:true,canPause:true}]))};
  const format={number:String,escapeHtml:v=>String(v??'')};
  for(const modern of [true,false]){
    task.metrics=modern?{knowledgeRows:0}:{};
    let html=renderCollectionDashboard(task,format);assert.equal((html.match(/data-action="session-pause-/g)||[]).length,6);
    task.channelControls.job51={state:'pausing',supported:true};html=renderCollectionDashboard(task,format);
    assert.match(html,/aria-busy="true">正在暂停…/);
    task.channelControls.job51={state:'paused',supported:true,canResume:true};html=renderCollectionDashboard(task,format);
    assert.equal((html.match(/data-action="session-resume-job51"/g)||[]).length,1);assert.match(html,/已独立暂停/);
    task.channelControls.job51={state:'running',supported:true,canPause:true};
  }
});

test('recovery subprocess preserves control messages and detaches without leaking listeners',()=>{
  const child=new EventEmitter(),parent=new EventEmitter(),commands=[],events=[];
  child.connected=parent.connected=true;child.send=m=>commands.push(m);parent.send=m=>events.push(m);
  const detach=relayChannelScheduler(child,parent);
  parent.emit('message',{type:'channel-command',action:'pause',platform:'zhaopin'});
  child.emit('message',{type:'channel-state',platform:'zhaopin',entry:{state:'paused'}});
  child.emit('message',{type:'unrelated'});
  assert.equal(commands.length,1);assert.equal(events.length,1);assert.equal(events[0].entry.state,'paused');
  detach();assert.equal(parent.listenerCount('message'),0);assert.equal(child.listenerCount('message'),0);assert.equal(events.at(-1).type,'channel-closed');
});

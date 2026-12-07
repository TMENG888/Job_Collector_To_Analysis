import test from 'node:test';
import assert from 'node:assert/strict';
import {renderCollectionDashboard} from '../job_collector_ui/public/collection-dashboard.js';
const format={number:String,escapeHtml:v=>String(v??'').replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')};
const healthy={state:'healthy',label:'入库活跃',reason:'来自成功提交的新增或内容更新；相同数据重复保存不刷新心跳',detail:'16秒前入库',requiresManual:false};
function fixture(){return {id:'health',status:'running',platforms:['zhaopin'],metrics:{knowledgeRows:8146,channelHeartbeats:{zhaopin:{...healthy}},channelDiagnostics:{zhaopin:{status:'paused',reason:'旧备份失败',code:'output_locked'}}},channelControls:{zhaopin:{supported:true,state:'running',canPause:true}}};}
test('healthy current run overrides historical error; explanation stays in tooltip',()=>{
  const task=fixture(),html=renderCollectionDashboard(task,format);
  assert.match(html,/collection-channel-card is-healthy/);assert.doesNotMatch(html,/needs-attention|collection-channel-reason|旧备份失败|session-resume-zhaopin/);
  assert.match(html,/title="来自成功提交/);assert.match(html,/session-pause-zhaopin/);
});
test('stale verification does not turn a healthy run yellow',()=>{
  const task=fixture();task.metrics.channelVerification={zhaopin:{state:'manual_checked',reason:'旧验证'}};
  const html=renderCollectionDashboard(task,format);assert.match(html,/is-healthy/);assert.doesNotMatch(html,/needs-attention|旧验证|session-open-zhaopin/);
});
test('current backup failure stays yellow even with recent ingestion',()=>{
  const task=fixture();task.metrics.channelHeartbeats.zhaopin={...healthy,state:'paused',reason:'当前备份遇锁',label:'数据写入受阻'};
  const html=renderCollectionDashboard(task,format);assert.match(html,/needs-attention/);assert.match(html,/collection-channel-reason">当前备份遇锁/);assert.doesNotMatch(html,/is-healthy/);
});
test('waiting and completed runs ignore stale warning but are not marked active green',()=>{
  for(const state of ['waiting','delayed','completed']){
    const task=fixture();task.metrics.channelHeartbeats.zhaopin={state,label:state};
    const html=renderCollectionDashboard(task,format);assert.doesNotMatch(html,/needs-attention|is-healthy|旧备份失败|session-resume-zhaopin/);
  }
});
test('manual pause overrides healthy heartbeat; missing heartbeat retains diagnostics',()=>{
  const task=fixture();task.channelControls.zhaopin={supported:true,state:'paused',canResume:true};
  let html=renderCollectionDashboard(task,format);assert.match(html,/已独立暂停/);assert.match(html,/needs-attention/);assert.doesNotMatch(html,/is-healthy|旧备份失败/);
  delete task.metrics.channelHeartbeats;delete task.channelControls;
  html=renderCollectionDashboard(task,format);assert.match(html,/needs-attention/);assert.match(html,/旧备份失败/);
});

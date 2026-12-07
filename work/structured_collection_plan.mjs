import fs from 'node:fs/promises';
import {writeJsonAtomic} from './collector_storage.mjs';
import {channelAcquisition,collectionPolicyFor,collectionMode,HYBRID_MODE} from './channel_acquisition.mjs';
import {jobonlineCityConfig} from './collection_cities.mjs';
import {taskInterviewSettings} from './nowcoder_interviews.mjs';
import {collectionChannelAvailable,retiredCollectionChannels} from './channel_availability.mjs';

// Task scope, quotas and checkpoints stay intact; each channel gets executable cities.
export async function prepareStructuredCollection(task){
  const policy=collectionPolicyFor(task);
  const config=JSON.parse(await fs.readFile(task.publicConfigPath,'utf8'));
  if(config.task_id!==task.id)throw Error('接口执行配置任务 ID 不匹配');
  const before=JSON.stringify(config),request=config.request||{},changes=[],warnings=[];
  for(const key of retiredCollectionChannels)if(config.platforms?.[key])config.platforms[key].enabled=false;
  if(task.label||task.primaryKeyword||task.keywords?.length||config.keywords?.length||config.interviews?.roleKey){
    config.interviews=taskInterviewSettings({...task,keywords:task.keywords?.length?task.keywords:config.keywords,interviews:{...task.interviews,...config.interviews}});
    task.interviews=config.interviews;
  }
  // Repair the legacy all-cities Jobonline expansion at explicit launch only.
  // The task's confirmed city scope is authoritative; keep limits/checkpoints.
  const jobonline=config.platforms?.jobonline;
  if((jobonline?.enabled||jobonline?.cityScopeDisabled&&task.platforms?.includes('jobonline'))&&Array.isArray(task.cities)&&task.cities.length){
    config.platforms.jobonline=jobonlineCityConfig(jobonline,task.cities);
    const {supported,skipped}=config.platforms.jobonline.cityCoverage;
    if(skipped.length)warnings.push(`就业在线跳过缺少代码映射的城市：${skipped.join('、')}；${supported.length?`本渠道仅执行${supported.length}个已配置城市`:'本渠道没有可执行城市，跳过本渠道'}；其他渠道范围和原任务城市不变，不回退全国`);
  }
  config.request={...request,concurrency:1,platformConcurrency:Object.entries(config.platforms||{}).filter(([key,value])=>value.enabled&&collectionChannelAvailable(key,task)).length||1,minimumIntervalMs:Math.max(policy.minimumIntervalMs,Number(request.minimumIntervalMs)||0),attempts:Math.min(2,Math.max(1,Number(request.attempts)||2))};
  config.acquisitionMode=policy.mode;config.transportMode=collectionMode(task);config.collectionTransportPolicy=policy;
  if(policy.mode===HYBRID_MODE&&JSON.stringify(config.browser)!==JSON.stringify({limitMode:'source_or_target'})){config.browser={limitMode:'source_or_target'};changes.push('浏览器改为按任务目标或平台可访问分页边界采集，移除旧单轮页数与条数限制');}
  config.taskTargetRows=task.collectUntilExhausted?0:task.targetRows;config.collectUntilExhausted=!!task.collectUntilExhausted;config.apiExecutionVersion=3;
  if(before!==JSON.stringify(config)){await writeJsonAtomic(task.publicConfigPath,config);changes.push(policy.mode===HYBRID_MODE?'接口优先；已适配渠道可回退可见页面 RPA；验证/拒绝访问不自动回退，浏览器串行':'HTTP 核验数据为主；就业在线使用官网登录会话，共享限速、验证即停');}
  return {changes,warnings,cityCoverage:config.platforms?.jobonline?.cityCoverage?{jobonline:config.platforms.jobonline.cityCoverage}:{},policy,channels:(task.platforms||[]).filter(key=>channelAcquisition[key]&&collectionChannelAvailable(key,task)&&config.platforms?.[key]?.enabled!==false).map(key=>({key,...channelAcquisition[key],maxPages:config.platforms?.[key]?.maxPages??null,maxRows:config.platforms?.[key]?.maxRows??null}))};
}

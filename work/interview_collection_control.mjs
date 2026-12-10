import fs from 'node:fs/promises';
import path from 'node:path';
import {collectNowcoderInterviews,interviewPaths,taskInterviewSettings,readInterviewSnapshot} from './nowcoder_interviews.mjs';
import {withAccountLock} from './collection_concurrency.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';

const fail=message=>Object.assign(Error(message),{status:409});
export function createInterviewCollectionControl({collect=collectNowcoderInterviews,rateDir,onEvent=()=>{}}={}){
  const runs=new Map();
  return {
    running:id=>runs.has(id),
    async command(task,action){
      if(!['pause','resume'].includes(action))throw Object.assign(Error('面经操作必须是 pause 或 resume'),{status:400});
      if(task.archived)throw fail('归档任务不能采集');
      const dir=interviewPaths(task.outputDir).directory;
      return withAccountLock(path.join(dir,'control.lock'),task.id,async()=>{
        const checkpoint=await fs.readFile(interviewPaths(task.outputDir).checkpoint,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
        if(checkpoint&&checkpoint.task_id!==task.id)throw fail('面经断点归属不一致');
        const snapshot=await readInterviewSnapshot(task);
        if(action==='resume'&&(runs.has(task.id)||['running','stopping'].includes(snapshot.status)))throw fail('面经仍在运行或保存断点，请稍后继续');
        const settings=taskInterviewSettings(task);
        if(action==='resume'&&!settings.enabled)throw fail('请先启用面经采集');
        await writeJsonAtomic(path.join(dir,'control.json'),{task_id:task.id,paused:action==='pause',updated_at:new Date().toISOString()});
        if(action==='pause')return {ok:true,message:'正在暂停牛客面经，当前请求保存后停止；其他渠道继续运行'};
        const pending=Promise.resolve().then(()=>collect({taskId:task.id,outputDir:task.outputDir,settings,retryBlocked:true,rateDir,onEvent:message=>onEvent(task.id,message)}))
          .catch(error=>onEvent(task.id,`[面经独立续采] 未完成：${error.message}`)).finally(()=>runs.delete(task.id));
        runs.set(task.id,pending);
        return {ok:true,message:'牛客面经已从断点继续采集'};
      });
    },
    async settled(id){await runs.get(id);},
  };
}

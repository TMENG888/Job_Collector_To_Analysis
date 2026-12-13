import fs from 'node:fs/promises';

export function collectionFailurePatch(task, error) {
  return {status:'failed',pipeline:false,currentStage:'',lastStage:task.currentStage||task.lastStage||'collection',
    message:`本轮未完成：${error?.message||String(error)}；已保存的数据和断点保留，请处理原因后再继续。`};
}

export async function lastCollectionFailure(logFile) {
  let file;
  try {
    file=await fs.open(logFile,'r');const {size}=await file.stat(),buffer=Buffer.alloc(Math.min(size,16384));
    await file.read(buffer,0,buffer.length,Math.max(0,size-buffer.length));
    let failure=null;
    for(const line of buffer.toString('utf8').split(/\r?\n/)){
      if(line.includes('▶')||line.startsWith('[目标执行结束]'))failure=null;
      const match=line.match(/^(?:流水线停止：|\[异常收尾失败\] )(.*)$/);
      if(match)failure=match[1];
    }
    return failure;
  }catch{return null;}finally{await file?.close();}
}

import {execFileSync} from 'node:child_process';
import path from 'node:path';

// A PID can be recycled after a worker exits. Never kill a process or reclaim a
// lock solely because its heartbeat is old; verify the process incarnation.
export function inspectProcess(pid){
 if(!Number.isSafeInteger(pid)||pid<=0)return {state:'unknown'};
 try{process.kill(pid,0);}catch(e){return {state:e.code==='ESRCH'?'dead':'unknown'};}
 if(process.platform!=='win32')return {state:'alive'};
 try{
  const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const out=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop'; $p=Get-Process -Id ${pid}; ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()`],{encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','pipe']});
  const startedAtMs=Number(out.trim());return Number.isFinite(startedAtMs)&&startedAtMs>0?{state:'alive',startedAtMs}:{state:'unknown'};
 }catch{return {state:'unknown'};}
}
export function workerOwnerAlive(owner,inspect=inspectProcess){
 const p=inspect(owner?.pid);
 if(p.state==='dead')return false;
 if(p.state!=='alive'||!Number.isFinite(p.startedAtMs))return true;
 if(Number.isFinite(owner?.process_start_ms))return Math.abs(p.startedAtMs-owner.process_start_ms)<=2000;
 const created=Date.parse(owner?.created_at||owner?.createdAt);
 // Legacy locks contain only their creation date. A process born later than
 // that date cannot be the owner. Allow for second-resolution timestamps.
 return !Number.isFinite(created)||p.startedAtMs<=created+2000;
}
export function workerLockRecord(){
 const p=inspectProcess(process.pid);
 return {pid:process.pid,created_at:new Date().toISOString(),...(Number.isFinite(p.startedAtMs)?{process_start_ms:p.startedAtMs}:{})};
}

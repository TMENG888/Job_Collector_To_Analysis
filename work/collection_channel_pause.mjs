import {AsyncLocalStorage} from 'node:async_hooks';

// The scope follows asynchronous work, including parallel detail requests.
// Never use a process-wide stop flag for a user-requested channel pause.
const scope=new AsyncLocalStorage();
let taskPaused=false;
export function requestTaskPause(){taskPaused=true;}
export function isTaskPauseRequested(){return taskPaused;}
export function assertTaskNotPaused(){if(taskPaused)throw Object.assign(Error('已停止派发新请求，保留断点待续采'),{code:'TASK_PAUSED',stopChannel:true});}
export function withChannelPause(gate,action){return scope.run(gate,action);}
export async function channelCheckpoint(){assertTaskNotPaused();await scope.getStore()?.wait();}
export function channelRequest(action){assertTaskNotPaused();const gate=scope.getStore();return gate?gate.request(action):action();}

export function createChannelPause(onState){
  let paused=false,active=0,stopped=false,stopCode='CHANNEL_STOPPED';
  const waiters=new Set();
  const wake=()=>{for(const resolve of waiters)resolve();waiters.clear();};
  const state=()=>paused?(active?'pausing':'paused'):'running';
  async function wait(){
    while(paused&&!stopped)await new Promise(resolve=>waiters.add(resolve));
    if(stopped)throw Object.assign(Error('本轮采集已停止'),{code:stopCode,stopChannel:true});
  }
  return {
    wait,
    pause(){paused=true;onState(state());return {state:state()};},
    resume(){paused=false;onState('running');wake();return {state:'running',resumed:true};},
    stop(code='CHANNEL_STOPPED'){stopped=true;stopCode=code;wake();},
    async request(action){
      // Recheck after awaiting: pause can arrive before this continuation runs.
      do{await wait();}while(paused);
      active++;
      try{return await action();}
      finally{active--;if(paused&&!active)onState('paused');}
    },
  };
}

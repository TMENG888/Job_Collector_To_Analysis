import {randomUUID} from 'node:crypto';
import {bindProfileInput} from './assistant_request_input.mjs';
import {assistantUsage} from './model_usage.mjs';
import {redactPersonalInfo} from './job_decision_assistant.mjs';
import {attachmentMetadata} from '../job_collector_ui/public/assistant-attachments.js';
import {conversationSnapshot,reviseConversation} from './assistant_message_revision.mjs';
import {applyContextUpdate} from './assistant_context.mjs';

function statusOf(turn){
  const r=turn.result||{};
  if([r.action,...(r.additionalActions||[])].some(a=>a?.status==='pending'))return 'waiting_for_confirmation';
  if(turn.task?.status==='waiting_for_user'||r.status==='clarification')return 'waiting_for_user';
  if(['failed','partial','unavailable'].includes(r.status)||['failed','partial','pending'].includes(turn.task?.status)||turn.requirement_check?.remaining?.length||turn.trace?.some(t=>t.status==='failed')||r.coverage?.some(c=>!['answered','completed'].includes(c.status)))return 'partial';
  return r.status==='ready'||turn.task?.status==='completed'?'completed':'partial';
}
function fallback(body,semantic,reason,status='clarification'){
  return {turnId:randomUUID(),conversationId:body.conversationId,answer:reason,execution:'semantic-routing',trace:[],intent_recognition:semantic.diagnostic,result:{mode:'workspace',status,sources:[]},task:{status:status==='failed'?'partial':'waiting_for_user'}};
}
export function createRequestPipeline({repository,dispatch,now=Date.now}){
  return async function run(body,semantic,{signal,emit=()=>{}}={}){
    if(!repository)throw Error('统一需求入口需要会话存储');
    const id=body.conversationId||randomUUID();
    return repository.withLock(id,async()=>{
      let record=await repository.read(id);
      if(body.conversationId&&!record)throw Error('会话不存在');
      if(semantic.snapshotUpdated!==undefined&&record?.updated!==semantic.snapshotUpdated)throw Error('会话已更新，请重新提问');
      record??={id,title:redactPersonalInfo(body.message).slice(0,48),created:now(),updated:now(),state:{},turns:[]};
      if(body.editTurnId)record=reviseConversation(record,body,now);
      applyContextUpdate(record.state,semantic);
      const history=structuredClone(record.state.history||[]),turnId=randomUUID(),steps=semantic.request_steps||[{id:'s1',request:body.message,depends_on:[],intent:semantic}],results=[],outcomes=[];
      await repository.write(record);
      for(const step of steps){
        signal?.throwIfAborted();
        const blocked=step.depends_on.some(dep=>outcomes.find(o=>o.id===dep)?.status!=='completed');
        emit({type:'phase',phase:'subtask',message:`正在处理 ${results.length+1}/${steps.length} 项需求：${step.request.slice(0,100)}`});
        const childSemantic={...step.intent,snapshotUpdated:record.updated,diagnostic:steps.length>1?{}:semantic.diagnostic};
        const childBody={...body,conversationId:id,editTurnId:undefined,expectedSessionUpdated:undefined};
        let turn;
        if(blocked)turn=fallback(childBody,childSemantic,'该项依赖的前置需求尚未完成，已保留待办。');
        else if(childSemantic.route==='clarify')turn=fallback(childBody,childSemantic,childSemantic.question,childSemantic.diagnostic?.error_code?'failed':'clarification');
        else try{
          turn=await dispatch(bindProfileInput(childBody,childSemantic),childSemantic,{signal,emit,lockedRecord:record});
          if(!turn)turn=fallback(childBody,childSemantic,'本轮所需能力尚未接通，未改用关键词规则推断操作。','failed');
        }catch(error){
          if(signal?.aborted)throw error;
          turn=fallback(childBody,childSemantic,`该项处理未完成：${String(error.message).slice(0,300)}`,'failed');
        }
        record=await repository.read(id)||record;
        const outcome={id:step.id,request:step.request,status:blocked?'blocked':statusOf(turn)};
        outcomes.push(outcome);results.push({...outcome,turn});
        if(steps.length>1){
          const saved=record.turns.find(r=>r.turn.turnId===turn.turnId);
          if(saved){saved.turn.internal_subtask=true;saved.turn.automatic=true;}
          record.state.requestProgress={id:turnId,outcomes,remaining:steps.slice(results.length).map(s=>({id:s.id,request:s.request}))};
          await repository.write(record);
        }
      }
      const intentRequests=[...(semantic.diagnostic?.additional_requests||[]),...(semantic.diagnostic?.http_status||semantic.diagnostic?.error_code?[semantic.diagnostic]:[])];
      const usage=steps.length>1?assistantUsage({requests:intentRequests}):results[0].turn.usage||assistantUsage({requests:intentRequests});
      if(steps.length>1)for(const {turn} of results){for(const k of ['input','output','requests','unknown'])usage[k]=(usage[k]||0)+(turn.usage?.[k]||0);usage.estimate=usage.estimate===null||turn.usage?.estimate===null?null:(usage.estimate||0)+(turn.usage?.estimate||0);}
      const completed=outcomes.every(o=>o.status==='completed');
      const turn=steps.length===1?results[0].turn:{turnId,conversationId:id,execution:'semantic-plan',answer:results.map(r=>r.turn.answer).join('\n\n'),subturns:results.map(r=>({request:r.request,turn:r.turn})),trace:results.flatMap(r=>(r.turn.trace||[]).map(t=>({...t,subtask:r.id}))),result:{mode:'multi_request',status:completed?'ready':'partial',sources:[]},task:{status:completed?'completed':'partial'},intent_recognition:semantic.diagnostic};
      turn.usage=usage;turn.requirement_outcomes=outcomes;
      const saved=record.turns.find(r=>r.turn.turnId===turn.turnId);
      if(saved)saved.turn=turn;
      else record.turns.push({message:redactPersonalInfo(body.message),attachments:attachmentMetadata(body.attachments),turn,at:now(),context:conversationSnapshot(record.state)});
      if(steps.length>1)record.state.history=[...history,{role:'user',text:redactPersonalInfo(body.message)},{role:'assistant',text:turn.answer}].slice(-20);
      record.state.requestProgress={id:turn.turnId,outcomes,remaining:outcomes.filter(o=>o.status!=='completed')};
      record.updated=Math.max(now(),record.updated+1);await repository.write(record);turn.session=repository.metadata(record);
      return turn;
    });
  };
}

// Collection decisions belong to the originating answer, not a synthetic chat turn.
export function collectionActions(turn){
  if(turn?.result?.mode==='workspace')return [];
  return [turn?.result?.action,...(turn?.result?.additionalActions||[])].filter(a=>a?.id&&!a.operation);
}
export function isCollectionCancelReceipt(row){
  const t=row?.turn;
  return row?.message==='取消采集方案'&&t?.execution==='local'&&!t.task&&!t.trace?.length&&t.result?.mode==='collection'&&t.result?.action?.status==='cancelled';
}
export function updateCollectionTurn(turn,action){
  if(!collectionActions(turn).some(a=>a.id===action.id))return turn;
  const result={...turn.result};
  if(result.action?.id===action.id)result.action=action;
  if(result.additionalActions)result.additionalActions=result.additionalActions.map(a=>a.id===action.id?action:a);
  const next={...turn,result};
  const actions=collectionActions(next);
  if(result.mode==='collection'&&actions.length&&actions.every(a=>a.status==='cancelled')){
    next.collection_cancelled=true;
    next.task={...turn.task,status:'cancelled',pending_questions:[]};
    // Retain the generated answer for audit while removing the obsolete CTA.
    next.answer_before_collection_cancel=turn.answer_before_collection_cancel??turn.answer;
    next.answer=actions.length===1?action.receipt?.message||'采集方案已取消，未执行。':'本轮采集方案已全部取消，未执行。';
  }
  return next;
}
export function foldCollectionCancelReceipts(rows){
  const owners=new Map(),result=[];
  for(const row of rows){
    if(isCollectionCancelReceipt(row)){
      const action=row.turn.result.action,owner=owners.get(action.id);
      if(owner){
        owner.turn=updateCollectionTurn(owner.turn,action);
        owner.turn.collection_action_events=[...(owner.turn.collection_action_events||[])];
        if(!owner.turn.collection_action_events.some(e=>e.actionId===action.id&&e.decision==='cancel'))owner.turn.collection_action_events.push({actionId:action.id,decision:'cancel',at:row.at,legacyTurnId:row.turn.turnId});
        continue;
      }
    }
    const copy={...row,turn:{...row.turn}};result.push(copy);
    for(const action of collectionActions(copy.turn))if(!owners.has(action.id))owners.set(action.id,copy);
  }
  return result;
}

export function applyCollectionTurnUpdate(root,turn,{renderCard,renderAnswer,taskStatus}){
  const update=turn.turn_update;if(!update)return false;
  const actions=new Map(collectionActions(turn).map(a=>[a.id,a]));
  const affected=new Set();
  for(const card of root.querySelectorAll('[data-action-card]')){
    const action=actions.get(card.dataset.actionCard);if(!action)continue;
    const item=card.closest('[data-answer-turn-id]');if(item)affected.add(item);
    card.outerHTML=renderCard(action);
  }
  for(const item of affected){
    if(item.dataset.answerTurnId!==update.turnId)continue;
    if(turn.collection_cancelled){
      renderAnswer(item,turn);
      const summary=item.querySelector('[data-assistant-task-summary]');
      if(summary)summary.textContent='任务：'+taskStatus(turn);
    }
  }
  return affected.size>0;
}

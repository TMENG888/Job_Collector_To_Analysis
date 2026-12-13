// Historical messages remain history; only live profile selections and dependent state are cleared.
export function clearProfileReferences(state,id){
 const w=state?.workspace;if(!w)return;
 if(w.profileId===id){
  for(const key of ['profileId','profileVersion','profileVersionMode','profileBinding','matchingFilters','matchingExcludeFilters','profileDraftEdit','matchingId','matchingSessionId'])delete w[key];
 }
 if(w.profileBinding?.profile_id===id)delete w.profileBinding;
 const memory=state.contextMemory,domain=memory?.domains?.matching;
 if(domain?.profileId===id||domain?.profileBinding?.profile_id===id){domain.profileId=null;domain.profileVersion=null;delete domain.profileBinding;domain.targetRoles=[];domain.filters={};domain.exclude_filters={};memory.revision=(memory.revision||0)+1;}
 for(const key of ['profileResults','profileRoles'])if(w[key])delete w[key][id];
 if(w.profilePending?.selection?.profile_id===id)delete w.profilePending;
 else if(w.profilePending?.candidateIds)w.profilePending.candidateIds=w.profilePending.candidateIds.filter(value=>value!==id);
 for(const action of w.actions||[])if(action.profile_id===id&&['pending','editing','failed'].includes(action.status)){
  action.status='cancelled';action.message='画像已删除';
  if(w.profileDraftEdit===action.id)delete w.profileDraftEdit;
 }
}

export async function deleteSavedProfile({repository,library,conversationId,profileId,baseVersion,now=Date.now}){
 if(!profileId||!baseVersion)throw Error('缺少画像或版本，请刷新后重试');
 // Acquire existing session leases before changing anything. An active consultation blocks deletion.
 const ids=[...new Set([conversationId,...(await repository.list()).map(r=>r.id)])].sort();
 const locked=async index=>{
  if(index<ids.length)return repository.withLock(ids[index],()=>locked(index+1));
  const records=(await Promise.all(ids.map(id=>repository.read(id)))).filter(Boolean);
  const current=records.find(r=>r.id===conversationId);if(!current)throw Error('会话不存在，请先打开会话');
  const result=await library.remove({id:profileId,baseVersion});
  for(const record of records){
   const before=JSON.stringify(record.state);clearProfileReferences(record.state,profileId);
   if(before!==JSON.stringify(record.state)){record.updated=now();await repository.write(record);}
  }
  return {...result,session:repository.metadata(current),message:'已删除画像，原始简历仍保留在资料库。'};
 };
 return locked(0);
}

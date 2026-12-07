export const recallChannelPolicyVersion='per-candidate-normalized-rrf-v2';
export function selectRecallChannels({query={},documents=[],enabled=true}={}){
 const present=v=>Array.isArray(v)&&v.some(t=>typeof t==='string'&&t.trim());
 const missing=documents.filter(d=>!present(d.qualifications)).map(d=>d.key);
 const rows=Object.fromEntries(documents.map(d=>{
  const reason=!enabled?'disabled':!present(query.qualifications)?'query_qualification_missing':!present(d.qualifications)?'candidate_qualification_missing':'qualification_available';
  const triple=reason==='qualification_available';
  return [d.key,{mode:triple?'triple':'dual',channels:triple?['skills','tasks','qualifications']:['skills','tasks'],reason}];
 }));
 const triple=Object.values(rows).filter(r=>r.mode==='triple').length,dual=documents.length-triple;
 const mode=triple?(dual?'mixed':'triple'):'dual';
 const reason=!enabled?'disabled':!present(query.qualifications)?'query_qualification_missing':!documents.length?'no_candidates':'per_candidate_qualification';
 return {version:recallChannelPolicyVersion,mode,channels:triple?['skills','tasks','qualifications']:['skills','tasks'],reason,candidates:documents.length,dual_candidates:dual,triple_candidates:triple,qualification_missing:missing.length,missing_keys:missing,rows};
}

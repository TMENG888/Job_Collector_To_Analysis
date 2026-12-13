// A binding is a saved user selection, not an inference from a viewed document.
export function bindConsultationProfile(state,current,{source='conversation',versionMode='current',now=Date.now}={}){
  const w=state.workspace??={};
  if(w.profileId!==current.profile_id){delete w.matchingFilters;delete w.matchingExcludeFilters;delete w.profileDraftEdit;}
  w.profileId=current.profile_id;w.profileVersion=current.version;w.profileVersionMode=versionMode;
  w.profileBinding={profile_id:current.profile_id,version:current.version,name:current.name,role:current.target_role||'',source,revision:(w.profileBinding?.revision||0)+1,boundAt:now()};
  const pending=w.profilePending;
  if(pending?.candidateIds?.includes(current.profile_id)){
    pending.selectedProfileId=current.profile_id;pending.selectedVersion=current.version;
    pending.selection={...pending.selection,action:'select',profile_id:current.profile_id,version:versionMode==='pinned'?current.version:'current',reference:''};
    pending.bindingRevision=w.profileBinding.revision;
  }
  const memory=state.contextMemory,domain=memory?.domains?.matching;
  if(domain){domain.profileId=current.profile_id;domain.profileVersion=current.version;domain.profileBinding=structuredClone(w.profileBinding);domain.targetRoles=w.profileRoles?.[current.profile_id]||[current.target_role].filter(Boolean);domain.filters=structuredClone(w.matchingFilters||{});domain.exclude_filters=structuredClone(w.matchingExcludeFilters||{});memory.revision=(memory.revision||0)+1;}
  return w.profileBinding;
}
export function currentProfileBinding(state,catalog=[]){
  const w=state.workspace||{},profile=catalog.find(p=>p.profile_id===w.profileId);
  if(!profile)return null;
  const binding=w.profileBinding?.profile_id===w.profileId?w.profileBinding:null;
  return {profile_id:profile.profile_id,version:w.profileVersionMode==='pinned'?w.profileVersion:profile.current_version,name:profile.name,target_role:profile.target_role,source_names:profile.source_names||[],source:binding?.source||'saved_selection',revision:binding?.revision||0,bound_at:binding?.boundAt||null,authority:'saved_user_selection'};
}

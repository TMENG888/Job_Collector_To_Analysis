import {bindConsultationProfile} from './profile_binding.mjs';
import {latestProfileChoices} from './profile_choices.mjs';
import {publicProfileAction} from './profile_confirmation.mjs';
import {policySummary} from './profile_matching_policy.mjs';
import {deleteSavedProfile} from './profile_deletion.mjs';

// Read the saved identity/version, never reconstruct a profile from a matching run.
export function createProfilePanel({repository,matching,now=Date.now}){
  async function readRecord(conversationId){
    const record=await repository.read(conversationId);
    if(!record)throw Error('会话不存在，请先打开会话');
    return record;
  }
  async function resolve(record,profileId){
    const catalog=await matching.profileCatalog();
    const id=profileId||(catalog.some(p=>p.profile_id===record.state.workspace?.profileId)?record.state.workspace.profileId:undefined);
    if(id&&!catalog.some(p=>p.profile_id===id))throw Error('所选画像不在可用目录中，请重新选择');
    return {catalog,id};
  }
  async function view({conversationId,profileId,version:requestedVersion}){
    const record=await readRecord(conversationId),w=record.state.workspace||{};
    const {catalog,id}=await resolve(record,profileId);
    const choices=latestProfileChoices(catalog),selectedId=id||choices[0]?.profile_id;
    if(selectedId&&!choices.some(p=>p.profile_id===selectedId))choices.unshift(...latestProfileChoices(catalog.filter(p=>p.profile_id===selectedId)));
    if(requestedVersion&&!profileId)throw Error('指定画像版本时必须提供画像身份');
    const version=requestedVersion||(selectedId===w.profileId&&w.profileVersionMode==='pinned'?w.profileVersion:'current');
    const current=selectedId?await matching.profileLibrary.get(selectedId,version):null;
    let policy=null;
    if(current?.profile.matching_policy){
      const p=current.profile.matching_policy;
      policy={summary:policySummary(p),facts:Object.entries(p.facts||{}).map(([key,value])=>({key,...value}))};
    }
    const actions=(w.actions||[]).filter(a=>a.operation==='profile_update'&&a.profile_id===selectedId&&['pending','editing','failed'].includes(a.status)).map(a=>publicProfileAction({...a,status:a.status==='pending'&&now()>a.expiresAt?'expired':a.status}));
    return {profiles:choices,selected_id:selectedId||null,active_id:w.profileId||null,can_delete:true,
      current:current?{profile_id:current.profile_id,name:choices.find(p=>p.profile_id===selectedId)?.name||current.name,target_role:choices.find(p=>p.profile_id===selectedId)?.target_role||current.target_role,version:current.version,current_version:current.current_version,revision:current.revision,updated_at:current.updatedAt,profile:current.profile,policy,
        sources:current.sources.map(s=>({kind:s.kind,name:s.name||'',material_ids:s.material_ids||[]}))}:null,
      actions,matching_stale:!!current&&(w.profileResults?.[current.profile_id]||[]).some(r=>r.profile_version!==current.version),
      evidence_note:'匹配时读取当前有效材料或编辑后的事实，再分类提取证据；不是另一份需要维护的画像。'};
  }
  async function select(body){
    return repository.withLock(body.conversationId,async()=>{
      const record=await readRecord(body.conversationId);await resolve(record,body.profileId);
      if(!body.profileId)throw Error('请选择画像');
      const current=await matching.profileLibrary.get(body.profileId);
      bindConsultationProfile(record.state,current,{source:'manual',now});
      record.updated=Math.max(now(),record.updated+1);await repository.write(record);
      return {profile_id:current.profile_id,version:current.version,session:repository.metadata(record),message:`已选用「${current.name}」v${current.revision}，后续咨询使用此画像。`};
    });
  }
  async function edit(body,run){
    if(typeof body.message!=='string'||!body.message.trim()||body.message.length>8000)throw Error('请填写1至8000字的真实修改内容');
    return repository.withLock(body.conversationId,async()=>{
      const record=await readRecord(body.conversationId);await resolve(record,body.profileId);
      if(!body.profileId||!body.baseVersion)throw Error('缺少画像或基础版本，请刷新');
      const current=await matching.profileLibrary.get(body.profileId);
      if(current.version!==body.baseVersion)throw Error('画像已更新，请刷新核对后再提交；本次修改未保存');
      // A panel edit is an explicit new request, not a continuation of an old adjustment.
      if(record.state.workspace)delete record.state.workspace.profileDraftEdit;
      return run({conversationId:body.conversationId,message:body.message},{profile_library:{selection:{action:'update',profile_id:body.profileId,version:body.baseVersion},requests:[],rematch:false,target_roles:[],filters:{},exclude_filters:{}}},{lockedRecord:record});
    });
  }
  const remove=body=>deleteSavedProfile({repository,library:matching.profileLibrary,...body,now});
  return {view,select,edit,remove};
}

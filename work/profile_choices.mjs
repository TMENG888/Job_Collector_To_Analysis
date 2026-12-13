const internal=value=>/^role_[a-f0-9]+(?:版)?$/i.test(String(value||''));
export const isUserProfile=p=>!['test','fixture','acceptance'].includes(p.purpose)&&![p.name,...(p.source_names||[])].some(s=>/验收专用|验收副本|测试副本/.test(s||''));
export function profileDirection(p){
 return [p.target_role,p.profile_role].find(s=>s&&!internal(s))||'未标注方向';
}
export function latestProfileChoices(profiles){
 const groups=new Map();
 for(const p of profiles.filter(isUserProfile).toSorted((a,b)=>String(b.updated_at||'').localeCompare(String(a.updated_at||''))||a.profile_id.localeCompare(b.profile_id))){
  const direction=profileDirection(p);
  // Unknown direction is not evidence that unrelated identities are the same.
  const key=direction==='未标注方向'?(p.source_material_ids?.join('|')||p.source_names?.join('|')||p.profile_id):direction;
  if(!groups.has(key))groups.set(key,p);
 }
 return [...groups.values()].map(p=>({...p,target_role:profileDirection(p),name:internal(p.name)?profileDirection(p)+'画像':p.name}));
}
const cell=value=>String(value||'').replace(/[|\r\n]/g,' ').replace(/role_[a-f0-9]+(?:版)?/gi,'未命名画像');
export function profileChoiceMessage(profiles,{list=false}={}){
 if(!profiles.length)return '请先上传简历，或补充技能、经历和学历等个人信息。';
 const header=list?'以下是各方向最新保存的画像：':'请选择本次使用的画像：';
 return header+'\n\n| 岗位方向 | 画像 / 来源资料 | 当前版本 | 更新时间（北京时间） |\n| --- | --- | --- | --- |\n'+profiles.map(p=>{
  const revision=p.versions?.find(v=>v.version===p.current_version)?.revision;
  const time=Date.parse(p.updated_at);
  return `| ${cell(profileDirection(p))} | ${cell(p.source_names?.join('、')||(!internal(p.name)?p.name:'历史画像（未记录文件名）'))} | ${revision?'v'+revision:'当前版'} | ${Number.isFinite(time)?new Date(time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'未记录'} |`;
 }).join('\n');
}

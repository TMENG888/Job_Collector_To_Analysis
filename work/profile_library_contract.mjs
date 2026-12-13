import {normalizeMatchingFilters} from './matching_diagnosis.mjs';
import {validateProfilePlan} from './profile_edit_contract.mjs';
export const profileLibraryContract=`画像身份与匹配结果是不同对象。available_profiles是当前本机用户按方向展示的最新画像选择目录，默认不展示重复历史记录或验收副本，profile_selection是后台已保存并核验的当前选用身份/版本，含名称、来源及绑定来源，手动选用和对话选用同等有效；它优先于历史回复中‘尚未选择’的描述。profile_pending保留未完成推荐的目标与条件，selected_profile_id非空表示选择已完成，不能重复要求用户选择。画像待办不等于user_tasks中的任务身份；task_link只能关联目录中实际存在的任务及版本，没有对应任务记录时省略task_link，由画像待办恢复原请求，不得构造空ID的resume。当前绑定仍有效且本轮未要求其他资料时，沿用该ID并按语义继续原目标；仅浏览画像不产生绑定。用户明确另选资料或给出相冲突身份时再核对，不能以当前绑定覆盖。按目录选择profile_id，不能把岗位ID、匹配ID当画像ID。同岗位可有多份画像。
增量修改只准备局部差异确认卡，不立即保存，也不提前重新匹配；用户必须点击卡片确认，聊天中的“确认”不代表已保存。profile_draft_edit是用户点击调整后的草稿摘要；本轮调整此草稿时用profile_library/action=update、该profile_id、requests=[]，后台结合原材料重新准备草稿，再等待确认。它不是旧的采集任务。
普通职责补充不是条件式技能添加，不输出if_missing_skill。该字段只用于用户明确“没有某技能才添加”的单项技能，不能把部署与维护等职责合成为用户没说过的技能名称。附件合并的证据不得跨文件拼接；引用仍须是原文连续子串。
只管理画像用profile_library：{"type":"profile_library","action":"list|create|read|update|replace|select","profile_id":null,"reference":"用户所指画像原词或空串","name":"仅新建画像的名称","role":"新建的目标岗位标签或空串","version":"current|previous|目录中的版本ID","requests":[],"rematch":false,"target_roles":[],"filters":{}}。不需要的字段可省略。本段优先于旧profile规则：has_profile_material=true时，附件增补必须profile_library/action=update、requests=[]，无需在意图层提取附件里的具体字段；附件解析与合并由画像准备完成。不能虚构“项目经历”作为原话target。首次上传并推荐可以career_plan或matching，准备节点必先建画像。
list=列出各方向最新保存的画像，展示来源或名称、版本与更新时间，不是分类器或数据集，不要求岗位/任务ID。create=新建另一份独立画像，原画像保留。replace=以本轮完整简历替换指定画像当前内容，保留身份及历史，绝不能合并旧内容。update=对指定画像增量补充/纠正/删除；本轮有附件则合并附件，没有附件时requests沿用profile合同的target/instruction/evidence，逐项覆盖用户修改。read=查看画像。select=选用已有画像，不修改内容。
引用既有资料时必须保留用户指认资料身份的连续原话到reference，不能将该限定当成目标岗位而丢弃。目录无对应资料时仍保留reference，不能回退当前画像或唯一画像。画像须绑定本轮目标岗位方向，用户指定的资料身份必须核实；跨方向使用先新建对应画像，不修改原画像。引用既有画像时从available_profiles选择唯一ID；用户明确指认另一份资料但同岗位多份且不能唯一确定时profile_id=null、reference保留称呼，后台会澄清，不能擅自选当前画像。用户回答名称后继承profile_pending的目标、城市和任务。version=previous表示最近修改前的版本，仅本次使用，不改变当前版本指针；未明确版本且多义时澄清，不猜。
明确要求重新推荐时rematch=true，并给target_roles、filters；只新建/更新/替换不自动匹配。一份画像绑定一个目标岗位方向，匹配该方向下不同公司的具体JD；其他方向另建画像。基于新经历的匹配必须先保存修改；更新失败停止匹配，不能用旧版冒充更新成功。
career_plan也支持profile_selection:{action:"auto|create|select|merge|replace",profile_id:null,reference:"",name:"",role:"",version:"current|previous|版本ID"}。本轮有新简历时auto自动建立首个画像；已有画像且提供补充材料时merge；明确另一份用create，明确整份替换用replace；无新材料复用当前有效版。新上传且方向明确可career_plan，准备节点先解析保存附件；方向不明确先提出最多3个证据充分的方向供选择，不能自动建立多个目标。只读结果仍matching_read。`;
const keys=['action','profile_id','reference','name','role','version'];
export function validateProfileSelection(value={}){
 if(!value||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw Error('invalid_profile_selection');
 const s={action:'auto',version:'current',...value};
 if(!['auto','create','select','merge','replace','read','list','update'].includes(s.action))throw Error('invalid_profile_action');
 for(const k of keys.filter(k=>k!=='action'))if(s[k]!=null&&(typeof s[k]!=='string'||s[k].length>160))throw Error('invalid_profile_selector');
 return s;
}
export function validateProfileLibrary(value,message){
 if(!value||value.type!=='profile_library'||Object.keys(value).some(k=>!['type',...keys,'requests','rematch','target_roles','filters','exclude_filters'].includes(k)))throw Error('invalid_profile_library');
 const selection=validateProfileSelection(Object.fromEntries(keys.filter(k=>value[k]!==undefined).map(k=>[k,value[k]])));
 if(value.rematch!==undefined&&typeof value.rematch!=='boolean'||value.target_roles!==undefined&&(!Array.isArray(value.target_roles)||value.target_roles.length>4||value.target_roles.some(r=>typeof r!=='string'||!r.trim()||r.length>80)))throw Error('invalid_profile_library');
 normalizeMatchingFilters({},value.filters||{});normalizeMatchingFilters({},value.exclude_filters||{});
 const requests=value.requests?.length?validateProfilePlan({type:'profile',steps:[{operation:'update_profile',requests:value.requests}]},message).steps[0].requests:[];
 if(requests.length&&!['update','merge'].includes(selection.action))throw Error('invalid_profile_changes');
 return {selection,requests,rematch:value.rematch===true,target_roles:value.target_roles||[],filters:value.filters||{},exclude_filters:value.exclude_filters||{}};
}
// The model occasionally expresses the same bounded plan in the old steps envelope.
// Normalise only known fields; never turn an unknown operation into an action.
export function profileStepsToLibrary(value){
 if(value?.type!=='profile'||!Array.isArray(value.steps)||!value.steps.some(s=>s.operation==='select'||s.profile_id||s.version||s.filters||s.target_roles))return null;
 if(Object.keys(value).some(k=>!['type','steps'].includes(k))||value.steps.length>4)throw Error('invalid_profile_plan');
 const allowed={select:['operation','profile_id','reference','version'],read_profile:['operation','profile_id','version'],update_profile:['operation','profile_id','requests'],rematch:['operation','target_roles','filters','exclude_filters']};
 for(const s of value.steps)if(!allowed[s.operation]||Object.keys(s).some(k=>!allowed[s.operation].includes(k)))throw Error('invalid_profile_step');
 const ids=[...new Set(value.steps.map(s=>s.profile_id).filter(Boolean))];if(ids.length>1)throw Error('invalid_profile_conflicting_id');
 const select=value.steps.find(s=>s.operation==='select'||s.operation==='read_profile'),edit=value.steps.find(s=>s.operation==='update_profile'),match=value.steps.find(s=>s.operation==='rematch');
 if(edit&&match&&value.steps.indexOf(edit)>value.steps.indexOf(match))throw Error('invalid_profile_order');
 return {type:'profile_library',action:edit?'update':select?.operation==='read_profile'&&!match?'read':'select',profile_id:ids[0]||null,version:select?.version||'current',reference:select?.reference||'',requests:edit?.requests||[],rematch:!!match,target_roles:match?.target_roles||[],filters:match?.filters||{}};
}

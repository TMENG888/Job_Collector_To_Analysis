export const jobDimensionsVersion='job-dimensions-v2-20261126';
export const experienceGroups=['1年以内','1-3年','3-5年','5-10年','10年以上','经验不限','未明确'];
export const employmentGroups=['全职','兼职/临时','实习','应届','未明确'];
const text=v=>String(v??'').normalize('NFKC').trim();
export function experienceGroup(value){
 const raw=text(value);
 if(/^(不限|经验不限|不限经验|无需经验|无经验要求|无工作经验|无经验)$/.test(raw))return '经验不限';
 if(!/年|个月/.test(raw))return '未明确';
 const range=raw.match(/(\d+(?:\.\d+)?)\s*[-—–~～至到]\s*(\d+(?:\.\d+)?)\s*(年|个月)/);
 if(range){let lo=Number(range[1]),hi=Number(range[2]);if(range[3]==='个月'){lo/=12;hi/=12;}if(lo>hi||hi>60)return '未明确';if(hi<=1)return '1年以内';return lo<1?'未明确':lo<3?'1-3年':lo<5?'3-5年':lo<10?'5-10年':'10年以上';}
 const match=raw.match(/(\d+(?:\.\d+)?)\s*(年|个月)/);if(!match)return '未明确';const n=Number(match[1])/(match[2]==='个月'?12:1);if(n>60)return '未明确';
 if(/以下|以内|之内|不足|少于/.test(raw))return n<=1?'1年以内':'未明确';
 return n<=1&&!/以上|起|至少/.test(raw)?'1年以内':n<1?'未明确':n<3?'1-3年':n<5?'3-5年':n<10?'5-10年':'10年以上';
}
const terms={全职:/全职/g,'兼职/临时':/兼职|临时(?:工|用工|岗位)?/g,实习:/实习(?:生)?/g,应届:/应届(?:生|毕业生)?|校园招聘|校招/g};
// Only current recruitment statements can supply tags; historical experience is not job type.
export function normalizeEmployment(raw={}){
 if(typeof raw!=='object'||raw===null||Array.isArray(raw))raw={employment_type:raw};
 const source=(...keys)=>{const key=keys.find(k=>raw[k]!=null)||keys[0];return [key,raw[key]];};
 const sources=[source('employment_type_raw','source_employment_type','employment_type'),source('recruitment_type'),source('recruitment_tags'),source('tags','tags_text'),source('experience_raw','experience'),source('job_name'),source('job_description','description')];
 const evidence=[],excluded=new Set(),issues=[];
 for(const [field,value] of sources){const source=Array.isArray(value)?value.join('、'):text(value);if(!source)continue;
  for(const [tag,pattern] of Object.entries(terms))for(const m of source.matchAll(pattern)){
   if(['experience','experience_raw'].includes(field)&&tag!=='应届')continue;
   const begin=Math.max(source.lastIndexOf('。',m.index-1),source.lastIndexOf('；',m.index-1),source.lastIndexOf('\n',m.index-1),source.lastIndexOf('，',m.index-1))+1;
   const before=source.slice(begin,m.index),after=source.slice(m.index+m[0].length,m.index+m[0].length+20);
   const negated=/(?:不接受|不招(?:收)?|不考虑|不支持|不适合|不要|非|谢绝|排除|无需)(?:任何|仅|纯|相关|有)?\s*$/.test(before)||/^(?:生)?\s*(?:勿投|不招|不接受|不考虑)/.test(after);
   if(negated){excluded.add(tag);continue;}
   if(['job_description','description'].includes(field)&&(/(?:经验|经历|证明|期间|过)/.test(after.slice(0,5))||/过去|曾经|曾在|(?:指导|管理|带领|培训|辅导).{0,8}$/.test(before)))continue;
   if(['job_description','description'].includes(field)&&!/(?:招聘|招收|接受|面向|欢迎|岗位|性质|类型|用工|要求|毕业|可投)/.test(before+after)&&!/(?:实习生|应届生)/.test(m[0]))continue;
   evidence.push({tag,source_field:field,quote:source.slice(begin,Math.min(source.length,m.index+m[0].length+30)).split(/[。；\n]/)[0]});
  }
 }
 const accepted=evidence.filter(e=>{if(excluded.has(e.tag)){issues.push(e.tag+'正反要求冲突');return false;}return true;});
 const tags=employmentGroups.filter(t=>accepted.some(e=>e.tag===t));
 return {employment_tags:tags.length?tags:['未明确'],employment_evidence:accepted,employment_issues:[...new Set(issues)]};
}
export function employmentTags(row){
 const values=Array.isArray(row?.employment_tags)?row.employment_tags:normalizeEmployment(row).employment_tags;
 const known=employmentGroups.filter(t=>t!=='未明确'&&values.includes(t));return known.length?known:['未明确'];
}
export function dimensionValues(row,field){
 if(field==='employment_type')return employmentTags(row);
 if(field==='experience')return [row.experience_group||experienceGroup(row.experience_raw??row.experience)];
 return [text(row[field])||'未明确'];
}
export function matchesDimension(row,field,wanted){const values=Array.isArray(wanted)?wanted:[wanted];return !values.length||dimensionValues(row,field).some(v=>values.includes(v));}
export function canonicalExperienceFilter(value){
 if(/在校|应届|学生|毕业生/.test(value))throw Error('经验筛选不再接受在校/应届，请使用用工类型标签');
 const normalized=experienceGroup(value);if(normalized==='未明确'&&value!=='未明确')throw Error('无法识别经验筛选值');return normalized;
}
export function canonicalEmploymentFilter(value){const v=text(value);if(v==='兼职'||v==='临时')return '兼职/临时';if(v==='校园招聘'||v==='校招')return '应届';if(!employmentGroups.includes(v))throw Error('无效用工类型筛选值');return v;}

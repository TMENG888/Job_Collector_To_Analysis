// Conservative source-preserving projection of TextCNN's merged skills/experience
// field. Ambiguous history clauses are left for full-JD eligibility verification.
export const skillScopeVersion='skill-only-source-clauses-v1';
export function skillRecallFragments(texts){
 const out=[];
 for(const text of texts||[])for(let part of String(text).split(/[，,；;。\n\r]+/)){
  part=part.trim();if(!part)continue;
  // Do not let a mixed clause's tenure/history suffix enter the skill vector.
  const boundary=part.search(/(?:并且?|且|同时)?(?:具备|具有|拥有|有)\s*(?:[一二三四五六七八九十百\d]+[\d一二三四五六七八九十+\-—~～至到\s]*(?:年|个月)|[^，。；]{0,80}(?:工作|行业|项目|从业|任职|管理|交付)(?:经验|经历))/);
  if(boundary>0)part=part.slice(0,boundary).trim();
  const normalized=part.replace(/^\s*(?:\d+[.、)）]|[（(]\d+[)）])\s*/,'');
  if(!normalized||/(?:[一二三四五六七八九十百\d]+[\d一二三四五六七八九十+\-—~～至到\s]*(?:年|个月)|学历|学位|本科|硕士|博士|大专|毕业|在读|在校|应届|出勤|到岗|实习期|工作年限|工作经验|从业|任职经历)/.test(part))continue;
  if(/(?:经验|经历)/.test(part)&&! /^(?:熟练|熟悉|精通|掌握|了解|擅长|能够|能使用|会使用)/.test(normalized))continue;
  if(/^(?:负责|参与|协助|主导|承担|带领|管理团队|曾经|曾在|曾任|计划学习|准备学习|未使用|没有|不具备|不会)/.test(normalized))continue;
  out.push(part);
 }
 return [...new Set(out)];
}

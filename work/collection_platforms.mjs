export const collectionPlatforms=Object.freeze({shixiseng:'实习僧',iguopin:'国聘',mohrss:'公共招聘网',jobonline:'就业在线',job51:'前程无忧',zhaopin:'智联招聘',liepin:'猎聘'});
const aliases=Object.freeze({zhaopin:['智联'],job51:['51job'],iguopin:['国聘网']});
function mentions(text,name){
  if(!name)return false;
  if(!/^[a-z0-9_-]+$/i.test(name))return text.includes(name);
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`,'i').test(text);
}
export function mentionedCollectionPlatforms(value,platforms=collectionPlatforms){
  const text=String(value||'').normalize('NFKC');
  return Object.entries(platforms).filter(([key,name])=>[key,name,...(aliases[key]||[])].some(term=>mentions(text,term))).map(([key])=>key);
}

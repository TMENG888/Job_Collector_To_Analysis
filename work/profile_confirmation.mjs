export function publicProfileAction(a){
 return Object.fromEntries(['id','operation','title','status','message','createdAt','expiresAt','profile_id','profile_name','base_version','base_revision','changes','rematch','receipt'].filter(k=>a[k]!==undefined).map(k=>[k,a[k]]));
}
export function createProfileAction(preparation,request,body,plan,now){
 const d=preparation.draft;
 return {id:d.id,operation:'profile_update',title:`确认更新「${d.profile_name}」`,status:'pending',createdAt:now,expiresAt:now+30*60*1000,profile_id:d.profile_id,profile_name:d.profile_name,base_version:d.base_version,base_revision:d.base_revision,changes:d.preview,rematch:!request.prepareOnly,message:`基于 v${d.base_revision}，共 ${d.preview.length} 项局部修改。确认前不会保存或重新匹配。`,draft:d,continuation:{body:{message:body.message,...(body.resume?{resume:body.resume}:{})},plan,rematch:!request.prepareOnly,roles:request.roles,filters:request.filters,excludeFilters:request.excludeFilters}};
}

export function preparationBudget(limit=null,share=1){
  if(limit===null)return {enforce:false,limit:null,spent:0};
  if(!Number.isFinite(limit)||limit<=0||!Number.isFinite(share)||share<=0||share>1)throw Error('准备费用上限须为正数，或留空表示不限');
  return {enforce:true,limit:limit*share,spent:0};
}
export function checkPreparationBudget(budget,spent,reserve){
  if(budget?.enforce!==true)return;
  if(!Number.isFinite(budget.limit)||budget.limit<=0||!Number.isFinite(spent)||spent<0||!Number.isFinite(reserve)||reserve<0)throw Error('准备流程费用限额无效，未发送请求');
  if(spent+reserve>budget.limit)throw Object.assign(Error('准备流程费用上限不足以覆盖下一请求，已保留进度并暂停'),{code:'PREPARATION_BUDGET_EXCEEDED',requestSent:false});
}

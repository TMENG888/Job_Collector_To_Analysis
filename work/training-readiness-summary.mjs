// Keep total semantic candidates separate from admission of the fixed label sample.
export function trainingReadinessSummary(role,pool){
  const count=Number.isSafeInteger(pool?.candidates)&&pool.candidates>=0&&!pool.requiresSemanticRecall?pool.candidates.toLocaleString('zh-CN'):null;
  if(count===null)return `${role}：疑似数据量尚未评估完成，暂不能判断是否达标。`;
  const ready=pool.sufficient===true&&pool.candidates>=143&&pool.usable>=500&&pool.annotationReadiness?.ready!==false;
  return `${role}：疑似数据 ${count} 条，${ready?'已达标':pool.sufficient===false?'未达标':'暂未核实是否达标'}。`;
}

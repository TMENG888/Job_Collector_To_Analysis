// Keep evaluation charges separate from the cumulative, linked training job.
// Missing prices/usage must not turn into a claim that the request was free.
export function sumPreparationUsage(...parts){
  parts=parts.filter(Boolean);if(!parts.length)return null;
  const total={input:0,output:0,estimate:0,unknown:0,unpriced:0};
  for(const u of parts){
    for(const k of ['input','output','unknown','unpriced'])total[k]+=Number(u[k]||0);
    if(u.estimate==null||u.unpriced)total.estimate=null;
    else if(total.estimate!==null)total.estimate+=Number(u.estimate);
  }
  return total;
}
export const trainingPreparationUsage=job=>sumPreparationUsage(job?.schemaUsage,job?.semanticUsage,job?.labelUsage);
export const preparationUsage=w=>({evaluation:w.candidateUsage||(!w.pool?.reusedFrom&&w.pool?.versions?w.pool?.usage:null)||null,training:w.trainingUsage||null});

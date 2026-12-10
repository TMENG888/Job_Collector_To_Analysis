// Ignore digits that belong to an identifier, not quantities merely wrapped in
// Markdown or attached to a currency/unit. The original answer is never edited.
export function withoutTechnicalIdentifiers(text){
  return text.replace(/(?<![A-Za-z0-9_.])(?:[A-Za-z][A-Za-z0-9]*(?:[._/+\-][A-Za-z0-9]+)*)(?:[ \t]+v?\d+\.\d+(?:\.\d+)*)?(?![A-Za-z0-9_])/g,(token,offset,whole)=>{
    if(!/\d/.test(token))return token;
    if(/^[kKmMwW]\d/.test(token)&&!/[A-Za-z]$/.test(token))return token;
    if(/^(?:USD|CNY|RMB|EUR|GBP|JPY|HKD|salary|count|total|rate|top)[\d\s._/+\-]/i.test(token))return token;
    const after=whole.slice(offset+token.length);
    if(/^\s*(?:[%％万千百元条个家份名倍]|人民币|美元|[kKwW](?:\b|\/)|[mM](?:\b|\/))/.test(after))return token;
    if(/[¥￥$€£]\s*$/.test(whole.slice(0,offset)))return token;
    return token.replace(/\d/g,'');
  });
}

export function answerFailureBlock(error,evidence=[]){
  return {type:'text',incomplete:true,composition_error:String(error.message||error).slice(0,160),
    text:evidence.length?'回答暂未通过校验，已保留本轮查询结果，可重试生成解释。':'本轮回答生成或校验未完成，请重试原问题；本轮未查询岗位数据。'};
}

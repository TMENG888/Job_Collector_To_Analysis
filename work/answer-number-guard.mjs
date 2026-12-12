export function answerFailureBlock(error,evidence=[]){
  return {type:'text',incomplete:true,composition_error:String(error.message||error).slice(0,160),
    text:evidence.length?'回答暂未通过校验，已保留本轮查询结果，可重试生成解释。':'本轮回答生成或校验未完成，请重试原问题；本轮未查询岗位数据。'};
}

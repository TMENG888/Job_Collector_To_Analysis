// Retain a clear response for stale clients without loading model credentials.
export async function handleRetiredInterviewClassifier(req,res,pathname){
  if(pathname!=='/api/interviews/classifier'&&!pathname.startsWith('/api/interviews/classifier/'))return false;
  res.writeHead(410,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
  res.end(JSON.stringify({code:'INTERVIEW_CLASSIFIER_RETIRED',error:'面经已取消Qwen标注与分类器训练，采集后的正文直接用于检索。',enabled:false}));
  return true;
}

import {buildFieldKeywordCloud} from './insight-field-keywords.js';
self.onmessage=({data})=>{
 try {self.postMessage({skills:buildFieldKeywordCloud(data,'skills'),tasks:buildFieldKeywordCloud(data,'tasks')});}
 catch {self.postMessage({error:'关键词统计暂未完成，请重新筛选或刷新。'});}
};

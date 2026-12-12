import {goalAllowsCloud} from './consultation-answer-goals.mjs';
export const isKeywordMetric=q=>['skills','tasks'].includes(q?.metric);
export const keywordView=q=>q?.keyword_view==='wordcloud'&&(!(q.keyword_search?.focus||q.keyword_search?.terms?.length||q.keyword_search?.categories?.length)||q.keyword_chart_requested===true)?'wordcloud':'text';
export const wantsKeywordCloud=q=>isKeywordMetric(q)&&keywordView(q)==='wordcloud';
export const hasKeywordItems=e=>e.items?.some(i=>typeof i.name==='string'&&Number.isFinite(i.count)&&i.count>0);
export const allowsInsightChart=e=>!!e&&(['distribution','companies'].includes(e.metric)||wantsKeywordCloud(e))&&!!e.items?.length;
// Presentation is selected afresh for each request, even when statistics are reused.
export function applyKeywordView(e,q=e){return isKeywordMetric(e)?{...e,keyword_view:keywordView(q),keyword_chart_requested:q.keyword_chart_requested===true}:e;}
export function presentationEvidence(evidence,plan){return evidence.map(e=>{const q=plan?.queries?.find(q=>q.id===e.id)||e;return applyKeywordView(e,goalAllowsCloud(q,plan)?q:{...q,keyword_view:'text'});});}

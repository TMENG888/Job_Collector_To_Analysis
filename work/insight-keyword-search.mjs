// Search extracted terms only. Fuzzy neighbours never become aliases or get
// summed together: each returned count belongs to its original canonical term.
import {technologyCategories,keywordCategory,normalizeKeyword as norm} from './insight-keyword-categories.mjs';
export const KEYWORD_SEARCH_VERSION='scoped-keyword-search-v2';
function distance(a,b){
 let prev=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){const row=[i];for(let j=1;j<=b.length;j++)row[j]=Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));prev=row;}return prev[b.length];
}
export function validateKeywordSearch(value){
 if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).some(k=>!['focus','terms','categories','offset','limit'].includes(k)))throw Error('invalid_keyword_search');
 const {focus='',terms=[],categories=[],offset=0,limit=60}=value;
 if(typeof focus!=='string'||focus.length>160||!Array.isArray(terms)||terms.length>32||terms.some(t=>typeof t!=='string'||!t.trim()||t.length>64)||!Number.isInteger(offset)||offset<0||offset>100000||!Number.isInteger(limit)||limit<1||limit>100)throw Error('invalid_keyword_search');
 if(focus.trim()&&!terms.length&&!categories.length)throw Error('invalid_keyword_search_focus_requires_terms');
 if(!Array.isArray(categories)||categories.length>6||categories.some(c=>!Object.hasOwn(technologyCategories,c)))throw Error('invalid_keyword_categories');
 return {focus:focus.trim(),terms:[...new Set(terms.map(t=>t.trim()))],categories:[...new Set(categories)],offset,limit};
}
export function searchFieldKeywords(catalog,request){
 const search=validateKeywordSearch(request),matches=[],unmatched=[],matchInfo=new Map();
 const all=catalog;catalog=catalog.filter(item=>!search.categories.length||search.categories.includes(keywordCategory(item)));
 for(const term of search.terms){const needle=norm(term);let exact=[],near=[];
  for(const item of catalog){let best=null;
   for(const alias of [item.name,...(item.aliases||[])]){const candidate=norm(alias);let kind;
    if(candidate===needle)kind='exact_or_alias';
    else if(needle.length>=3&&candidate.includes(needle))kind='substring';
    else if(needle.length>=4&&Math.abs(candidate.length-needle.length)<=1&&distance(needle,candidate)<=1)kind='spelling_candidate';
    if(kind&&(!best||kind==='exact_or_alias'))best=kind;
   }
   if(best)(best==='exact_or_alias'?exact:near).push({item,kind:best});
  }
  const selected=exact.length?exact:near;
  if(!selected.length)unmatched.push(term);
  for(const {item,kind} of selected){if(!matchInfo.has(item.name)){matches.push(item);matchInfo.set(item.name,[]);}matchInfo.get(item.name).push({term,kind});}
 }
 const ranked=search.terms.length?matches.sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name)):catalog;
 return {version:KEYWORD_SEARCH_VERSION,...search,catalog_size:all.length,category_catalog_size:catalog.length,unclassified_catalog_size:search.categories.length?all.filter(item=>keywordCategory(item)==='unclassified').length:undefined,matched_count:ranked.length,returned_count:Math.min(search.limit,Math.max(0,ranked.length-search.offset)),has_more:search.offset+search.limit<ranked.length,unmatched_terms:unmatched,coverage:search.categories.length?'registered_categories_of_extracted_terms':'extracted_terms_only',ordering:search.terms.length?'matched_term_count':'keyword_relevance_not_frequency',items:ranked.slice(search.offset,search.offset+search.limit).map(item=>({...item,category:keywordCategory(item),matches:matchInfo.get(item.name)||[]}))};
}

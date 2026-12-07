import fs from 'node:fs/promises';
import path from 'node:path';
import {launchOrdinaryChromeContext} from './ordinary_chrome_session.mjs';
import {isolatedBrowserExecutable} from './browser_executables.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {createPoliteHttpClient} from './polite_http_client.mjs';
import {parseJobonlineResponse} from './direct_jobonline_adapter.mjs';
import {JOBONLINE_DETAIL_ENDPOINT} from './jobonline_details.mjs';

export const jobonlineLoginProfile=()=>process.env.JOBONLINE_SESSION_PROFILE||'E:/Codex/work/job-collector-browser-sessions/jobonline-edge';
const endpoint='https://api.jobonline.cn/jobtbao-es-api/elastic/api/position/common/v1/showlist?bodytarget=SEARCH_RESULT_PAGE';
const fail=(message,code='session_required')=>Object.assign(Error(message),{code,stopChannel:true,status:409});
const read=async file=>fs.readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
const alive=pid=>{try{process.kill(Number(pid),0);return Number(pid)>0;}catch{return false;}};
const labels={unverified:'待检查会话',login_required:'请先登录',expired:'登录已失效',pending:'待验证登录',verified:'登录已验证',verification_required:'请完成人工验证'};
export async function saveJobonlineLoginState(state,{profile=jobonlineLoginProfile(),now=()=>new Date().toISOString(),evidence=null,actionRequested=false}={}){
  const entry={state,checkedAt:now(),label:labels[state]||'待核验登录',browser:'edge',evidence,actionRequested};
  await fs.mkdir(profile,{recursive:true});await writeJsonAtomic(path.join(profile,'jobonline-login-state.json'),entry);return entry;
}
export async function jobonlineLoginStatus({profile=jobonlineLoginProfile()}={}){
  const [saved,browser]=await Promise.all([read(path.join(profile,'jobonline-login-state.json')),read(path.join(profile,'.job-collector-normal-chrome.json'))]);
  const connected=browser?.kind==='job-collector-normal-chrome-v1'&&alive(browser.pid);
  const requiresAction=['login_required','expired','verification_required'].includes(saved?.state)&&['page_login','api_auth','page_verification','api_verification'].includes(saved?.evidence?.source);
  const state=requiresAction?saved.state:connected&&['verified','pending'].includes(saved?.state)?saved.state:'unverified';
  return {...saved,state,label:labels[state],connected,browser:'edge',requiresAction,actionRequested:connected&&saved?.actionRequested===true};
}
export function jobonlineSessionDiagnostic(session){
  if(!session?.requiresAction)return null;
  const verification=session.state==='verification_required';
  return {status:'manual',label:session.label,reason:verification?'官网已触发人工验证，请在原会话处理后续采':'官网已要求登录，请在原会话登录后续采',code:verification?'verification_required':'login_required'};
}
const accessFailure=(message,code,source)=>Object.assign(fail(message,code),{loginEvidence:{source,code}});

export function jobonlineSearchParam(keyword,city){
  if(typeof keyword!=='string'||!keyword.trim()||keyword.length>200||!city?.name||city.code&&!/^\d{6}$/.test(String(city.code)))throw fail('就业在线查询条件无效','invalid_config');
  return {jobFairId:null,licenseNumber:null,industryCode:null,jobAge:null,eduDegree:null,salaryRange:null,nature:null,size:null,introCategory:null,channelNumber:null,cityCode:city.code?Number(city.code):null,areaCode:null,areaCodes:null,positionCode:null,positionCode1:null,positionCode1s:null,positionCode2:null,positionCode3:null,name:null,id:null,positionName3:keyword.trim(),companyId:null,sortType:1,provinceCode:null,provinceCodes:null,areaId:null,zc:null,zcAreaId:null,cityCodes:null,category:'',pageorder:'DESC'};
}
export async function assertJobonlineCredential(page){
  let value;
  try{value=await page.evaluate(()=>{
    const visible=element=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden';
    const text=(document.body?.innerText||'').replace(/^[ \t]*登录后查看更多推荐内容\s*>>[ \t]*$/gm,'');
    const verificationRequired=[...document.querySelectorAll('#WAF_NC_WRAPPER,.aliyunCaptcha-sliding-body,.nc-container,.geetest_panel,.verify-wrap,.captcha-dialog')].some(visible);
    const loginRequired=/\/(?:login|signin)(?:\/|$|[?#])/i.test(location.pathname+location.hash)||/请先登录|请登录后|登录后.{0,8}(?:查看|搜索)|登录已失效/.test(text)||[...document.querySelectorAll('[role="dialog"],.el-dialog,.ant-modal')].some(element=>visible(element)&&/登录|登入/.test(element.innerText||'')&&element.querySelector('input[type="password"],input[autocomplete="one-time-code"],input[type="tel"]'));
    return {origin:location.origin,verificationRequired,loginRequired:Boolean(loginRequired)};
  });}
  catch(cause){throw Object.assign(fail('就业在线页面连接不可用，已保留断点','jobonline_client_unavailable'),{cause});}
  if(value.verificationRequired)throw accessFailure('就业在线要求人工验证，请在原窗口处理','verification_required','page_verification');
  if(value.loginRequired)throw accessFailure('就业在线页面要求登录，请在原窗口完成人工登录','login_required','page_login');
  if(value.origin!=='https://www.jobonline.cn')throw fail('就业在线页面尚未就绪，无法读取官网数据','jobonline_client_unavailable');
}

async function readJobonlineWebsiteApi(page,url,data,{requestOptions={},requestFactory=createPoliteHttpClient}={}){
  await assertJobonlineCredential(page);
  const request=requestFactory({stateDir:process.env.JOB_HTTP_RATE_DIR||path.resolve(import.meta.dirname,'../ui_data/http_rate_limits'),minimumIntervalMs:requestOptions.minimumIntervalMs||4000,jitterMs:requestOptions.jitterMs??1000,attempts:1,fetchImpl:async()=>{
    await assertJobonlineCredential(page);
    let result;
    try{result=await page.evaluate(async({url,data})=>{
      const vm=[...document.querySelectorAll('*')].map(element=>element.__vue__).find(value=>typeof value?.$post==='function');
      if(!vm)return {ok:false,code:'client_unavailable'};
      let timer;
      try{
        const payload={...data};
        if(payload.businessEnum==='POSITION_DETAIL')payload.activityCode=sessionStorage.getItem('activityCode')||'';
        return await Promise.race([vm.$post(url,payload).then(body=>({ok:true,body})),new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:false,code:'network_timeout'}),15000);})]);
      }
      catch(error){return {ok:false,code:String(error?.response?.status||error?.code||'request_failed')};}
      finally{clearTimeout(timer);}
    },{url,data});}
    catch(cause){throw Object.assign(fail('就业在线页面会话调用中断，已停止并保留断点','jobonline_client_unavailable'),{cause});}
    const code=String(result.ok?result.body?.code:result.code);
    if(['10002','10004','401'].includes(code))throw accessFailure('就业在线接口要求重新登录，已停止采集','login_required','api_auth');
    if(['403','429'].includes(code))throw accessFailure('就业在线接口要求人工核对访问状态，已停止采集','verification_required','api_verification');
    if(!result.ok)throw fail('就业在线接口调用失败，已保留断点',code==='client_unavailable'?'jobonline_client_unavailable':code);
    await assertJobonlineCredential(page);
    const body=result.body;
    return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  }});
  const response=await request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  return response.json();
}
export async function readJobonlineWebsiteDetail(page,jobId,options={}){
  if(typeof jobId!=='string'||!/^\d{1,30}$/.test(jobId))throw fail('详情岗位 ID 无效','invalid_config');
  return readJobonlineWebsiteApi(page,JOBONLINE_DETAIL_ENDPOINT,{positionId:jobId,businessEnum:'POSITION_DETAIL'},options);
}
export async function readJobonlineWebsiteWindow(page,keyword,city,options={}){
  const param=jobonlineSearchParam(keyword,city);
  const body=await readJobonlineWebsiteApi(page,endpoint,{target:'SEARCH_RESULT_PAGE',param},options),parsed=parseJobonlineResponse(body);
  if(parsed.paginated)throw fail('官网登录搜索窗口契约发生变化，已保留数据','api_schema_changed');
  const search=body.object.searchList,more=body.object.moreList||[];
  const unique=new Map();
  for(const [source,rows]of [['searchList',search],['moreList',more]])for(const row of rows)if(!unique.has(String(row.id)))unique.set(String(row.id),{...row,website_list:source});
  return {...parsed,searchCount:search.length,moreCount:more.length,returnedCount:search.length+more.length,list:[...unique.values()]};
}
export function createJobonlineLoginManager({profile=jobonlineLoginProfile(),launchContext=launchOrdinaryChromeContext,readWindow=readJobonlineWebsiteWindow,readDetail=readJobonlineWebsiteDetail}={}){
  let opening=false,checking=false;
  const attach=async(existingOnly=false)=>{
    try{return await launchContext(profile,{executablePath:isolatedBrowserExecutable,existingOnly});}
    catch(cause){throw Object.assign(fail('就业在线浏览器连接失败，未判定登录失效；请检查原窗口','browser_connection_failed'),{cause});}
  };
  const recordFailure=error=>saveJobonlineLoginState(error.loginEvidence?(error.code==='verification_required'?'verification_required':'login_required'):'unverified',{profile,evidence:error.loginEvidence||null});
  const ready=async page=>{
    await assertJobonlineCredential(page);
    try{await page.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>typeof e.__vue__?.$post==='function'),null,{timeout:15000});}
    catch(error){await assertJobonlineCredential(page);throw error;}
    await assertJobonlineCredential(page);
  };
  const pick=async context=>context.ordinaryPage?context.ordinaryPage({hosts:['www.jobonline.cn']}):context.pages().find(page=>page.url().startsWith('https://www.jobonline.cn/'));
  const prepare=async(context,keyword)=>{
    let page;try{page=await pick(context);}catch(cause){throw Object.assign(fail('就业在线页面连接不可用，请检查原窗口','jobonline_client_unavailable'),{cause});}
    if(!page)throw fail('未找到就业在线可用页面','jobonline_client_unavailable');
    if(!page.url().startsWith('https://www.jobonline.cn/'))await page.goto('https://www.jobonline.cn/findPosition?q='+encodeURIComponent(keyword),{waitUntil:'domcontentloaded',timeout:30000});
    return page;
  };
  return {
    async status(){const state=await jobonlineLoginStatus({profile});return {...state,...(checking?{state:'checking',label:'正在验证登录',actionRequested:true}:{})};},
    async open(keyword){
      if(opening||checking)throw fail('登录操作正在进行，请稍候');opening=true;let context;
      try{context=await launchContext(profile,{executablePath:isolatedBrowserExecutable});const page=await prepare(context,keyword);await page.bringToFront();await saveJobonlineLoginState('pending',{profile,actionRequested:true});return {state:'pending',message:'Edge 登录窗口已打开；人工登录后点击“验证并继续采集”'};}
      finally{await context?.close().catch(()=>{});opening=false;}
    },
    async verify(keyword,city,options={}){
      if(opening||checking)throw fail('登录操作正在进行，请稍候');checking=true;let context;
      try{context=await attach(true);const page=await prepare(context,keyword);await ready(page);const result=await readWindow(page,keyword,city,options);await saveJobonlineLoginState('verified',{profile});return {state:'verified',searchCount:result.searchCount,moreCount:result.moreCount,message:'登录和官网搜索已验证，将继续原任务的就业在线采集'};}
      catch(error){await recordFailure(error);throw error;}
      finally{await context?.close().catch(()=>{});checking=false;}
    },
    async withCollection(keyword,city,callback,options={}){
      let context;
      try{
        await saveJobonlineLoginState('unverified',{profile});
        const {channelRequest}=await import('./collection_channel_pause.mjs');
        const page=await channelRequest(async()=>{context=await attach();const current=await prepare(context,keyword);await ready(current);return current;});
        const observed=async operation=>{const result=await operation();await saveJobonlineLoginState('verified',{profile});return result;};
        return await callback({collectWindow:()=>observed(()=>readWindow(page,keyword,city,options)),collectDetail:row=>observed(()=>readDetail(page,String(row.job_id),options))});
      }catch(error){await recordFailure(error);throw error;}
      finally{await context?.close().catch(()=>{});}
    },
    async collect(keyword,city,options={}){
      let context;
      try{await saveJobonlineLoginState('unverified',{profile});context=await attach();const page=await prepare(context,keyword);await ready(page);const result=await readWindow(page,keyword,city,options);await saveJobonlineLoginState('verified',{profile});return result;}
      catch(error){await recordFailure(error);throw error;}
      finally{await context?.close().catch(()=>{});}
    }
  };
}

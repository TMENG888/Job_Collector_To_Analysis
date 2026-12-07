import {WebContentsView,session,ipcMain} from 'electron';
import {isWorkspaceURL,allowRecruitingResource} from './policy.mjs';
import {publicResourceURL,browserSites} from '../work/job-browser-contracts.mjs';

const domains=[...browserSites.map(s=>s.domain),'jobonline.cn','mohrss.gov.cn','nowcoder.com'];
export function checkedSourceURL(value){
  let u;try{u=new URL(value);}catch{throw Error('岗位链接无效');}
  if(!publicResourceURL(u.href)||u.protocol!=='https:'||!domains.some(d=>u.hostname===d||u.hostname.endsWith('.'+d)))throw Error('该链接不是已接入招聘平台的 HTTPS 网页');
  return u.href;
}
export function sourceViewBounds(rect,workspaceBounds,zoom=1){
  if(!rect||!['x','y','width','height'].every(k=>Number.isFinite(rect[k])&&Math.abs(rect[k])<100000)||!Number.isFinite(zoom)||zoom<=0)throw Error('网页面板位置无效');
  const left=Math.max(0,Math.round(rect.x*zoom)),top=Math.max(0,Math.round(rect.y*zoom));
  const right=Math.min(workspaceBounds.width,Math.round((rect.x+rect.width)*zoom)),bottom=Math.min(workspaceBounds.height,Math.round((rect.y+rect.height)*zoom));
  return {x:workspaceBounds.x+left,y:workspaceBounds.y+top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
}
export function installSourceBrowser({window,workspace,base}){
  let view=null,rect=null,visible=false,disposed=false,error='';
  const channel='job-desktop:source-browser';
  const trusted=event=>event.sender===workspace.webContents&&event.senderFrame===workspace.webContents.mainFrame&&isWorkspaceURL(event.senderFrame.url,base);
  function state(){const wc=view?.webContents;return {url:wc&&!wc.isDestroyed()?wc.getURL():'',title:wc&&!wc.isDestroyed()?wc.getTitle():'',loading:!!wc&&!wc.isDestroyed()&&wc.isLoading(),canGoBack:!!wc&&!wc.isDestroyed()&&wc.navigationHistory.canGoBack(),canGoForward:!!wc&&!wc.isDestroyed()&&wc.navigationHistory.canGoForward(),error};}
  function emit(){if(!disposed&&!workspace.webContents.isDestroyed())workspace.webContents.send(channel+':state',state());}
  function layout(){if(!view||view.webContents.isDestroyed())return;const b=rect?sourceViewBounds(rect,workspace.getBounds(),workspace.webContents.getZoomFactor()):null;view.setVisible(visible&&!!b&&b.width>=40&&b.height>=40&&workspace.getVisible());if(b)view.setBounds(b);}
  function hide(){visible=false;view?.setVisible(false);}
  function ensure(){
    if(view&&!view.webContents.isDestroyed())return;
    const browsing=session.fromPartition('persist:job-desktop-source-browser-v1');
    browsing.setPermissionRequestHandler((_wc,_permission,done)=>done(false));browsing.setPermissionCheckHandler(()=>false);
    browsing.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!allowRecruitingResource(details.url)}));
    view=new WebContentsView({webPreferences:{session:browsing,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,navigateOnDragDrop:false}});
    window.contentView.addChildView(view);view.setVisible(false);const wc=view.webContents;
    const protect=(event,url)=>{try{checkedSourceURL(event.url||url);}catch(e){event.preventDefault();error=e.message;emit();}};
    wc.on('will-navigate',protect);wc.on('will-redirect',protect);
    wc.setWindowOpenHandler(({url})=>{try{void navigate(checkedSourceURL(url));}catch(e){error=e.message;emit();}return {action:'deny'};});
    wc.on('did-start-loading',()=>{error='';emit();});wc.on('did-stop-loading',emit);wc.on('page-title-updated',emit);wc.on('did-navigate',emit);wc.on('did-navigate-in-page',emit);
    wc.on('did-fail-load',(_event,code,_description,_url,main)=>{if(main&&code!==-3){error=`网页未能加载（${code}），可点击重新加载。`;emit();}});
    wc.on('render-process-gone',()=>{error='网页进程已退出，请重新打开岗位。';hide();emit();});
  }
  async function navigate(url){ensure();error='';const wc=view.webContents;if(wc.getURL()!==url){void wc.loadURL(url).catch(e=>{if(e.code!=='ERR_ABORTED'){error=`网页未能加载（${e.code||'网络异常'}）`;emit();}});}emit();}
  async function command(name,value={}){
    if(disposed||!value||typeof value!=='object'||Array.isArray(value)||JSON.stringify(value).length>8192)throw Error('网页面板请求无效');
    if(name==='hide'){hide();return state();}
    if(name==='open'){const url=checkedSourceURL(value.url);sourceViewBounds(value.bounds,workspace.getBounds(),workspace.webContents.getZoomFactor());rect=value.bounds;visible=true;await navigate(url);layout();return state();}
    if(name==='bounds'){sourceViewBounds(value.bounds,workspace.getBounds(),workspace.webContents.getZoomFactor());rect=value.bounds;visible=true;layout();return state();}
    if(!view||view.webContents.isDestroyed())throw Error('请先打开岗位网页');
    if(name==='back'&&view.webContents.navigationHistory.canGoBack())view.webContents.navigationHistory.goBack();
    else if(name==='forward'&&view.webContents.navigationHistory.canGoForward())view.webContents.navigationHistory.goForward();
    else if(name==='reload'){error='';view.webContents.reload();}
    else if(name!=='state'&&name!=='back'&&name!=='forward')throw Error('不支持的网页操作');
    return state();
  }
  ipcMain.handle(channel,async(event,name,value)=>{if(!trusted(event))return {ok:false,error:'该页面无权打开岗位网页'};try{return {ok:true,value:await command(name,value)};}catch(e){return {ok:false,error:e.message};}});
  workspace.webContents.on('did-start-navigation',hide);window.on('resize',layout);
  return {layout,hide,get view(){return view;},dispose(){disposed=true;ipcMain.removeHandler(channel);workspace.webContents.removeListener('did-start-navigation',hide);window.removeListener('resize',layout);if(view&&!view.webContents.isDestroyed())view.webContents.close();}};
}

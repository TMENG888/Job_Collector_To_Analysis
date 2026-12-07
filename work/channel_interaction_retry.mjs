import {updateChannelManifest} from './channel_manifest_store.mjs';
import {channelErrorDiagnostic} from './channel_collection_diagnostics.mjs';

// Explicit user resume only; this is permission for one new attempt, never
// proof of successful collection or acknowledgement of a login challenge.
export async function requestInteractionRetry(task,platform){
 if(platform!=='job51'||!task.platforms?.includes(platform))return {resolved:0};
 let resolved=0;
 await updateChannelManifest(task,manifest=>{
  const channel=manifest.platforms?.[platform];if(!channel)return false;
  const active=(channel.errors||[]).filter(e=>!e.resolved_at&&e.stopChannel);
  if(!active.length||active.some(e=>channelErrorDiagnostic([e]).code!=='page_interaction_blocked'))return false;
  const at=new Date().toISOString();
  channel.errors=channel.errors.map(e=>{
   if(!active.includes(e))return e;resolved++;
   return {...e,resolved_at:at,resolution:'manual_retry_requested',retry_reason:'显式续采页面操作受阻；实际成功仍以官网响应和新增断点为准'};
  });
 });return {resolved};
}

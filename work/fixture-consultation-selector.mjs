// Test-only injection: legacy workflow tests isolate publication, preparation
// and task identity from model semantics. Selector behavior has separate tests.
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {consultationRoleId} from './consultation-role-options.mjs';
export function createInsightQueryAgent(options){
  const store=new Proxy(options.store,{get:(target,key)=>key==='roleOptions'?async()=>[]:Reflect.get(target,key)});
  return createTaskQueryAgent({...options,store,reviewGoals:async({plan})=>plan,selectRoles:async({plan})=>[...new Set(plan.queries.filter(q=>q.metric!=='interviews').map(q=>q.requested_role||q.role))].map(target=>({target,role:target,role_id:consultationRoleId(target),status:'matched',reason:'Injected selector for workflow-only test'}))});
}

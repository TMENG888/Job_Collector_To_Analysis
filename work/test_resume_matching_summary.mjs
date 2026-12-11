import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createResumeMatchingHandler} from './resume_matching.mjs';

test('summary reports live busy flag without loading history or model configuration',async()=>{
  let busy=false,statusCalls=0;
  const handler=createResumeMatchingHandler({get busy(){return busy;},status:async()=>{statusCalls++;return {busy,runs:['fixture'],model:{configured:false}};}});
  const server=http.createServer((req,res)=>handler(req,res,new URL(req.url,'http://localhost').pathname));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  try{
    for(const value of [false,true,false]){
      busy=value;const response=await fetch(base+'/api/resume-matching?summary=1');
      assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual(await response.json(),{busy:value});assert.equal(statusCalls,0);
    }
    assert.deepEqual(await (await fetch(base+'/api/resume-matching')).json(),{busy:false,runs:['fixture'],model:{configured:false}});
    assert.equal(statusCalls,1);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

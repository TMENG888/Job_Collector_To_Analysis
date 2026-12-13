import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareRequestInput,intentAttachments,bindProfileInput} from './assistant_request_input.mjs';
const id='a'.repeat(64),other='b'.repeat(64),text='求职方向：系统维护\n使用 Linux 配置服务, 编写监控脚本';
function fixture(){
 const record={id:'session',updated:5,state:{},turns:[{at:1,message:'分析本份资料',attachments:[{name:'resume.png',kind:'image',materialId:id}],turn:{turnId:'original',answer:'旧回答'}},{at:2,message:'另外这份资料',attachments:[{name:'other.pdf',kind:'document',materialId:other}],turn:{turnId:'later',answer:'后续'}}]},reads=[];
 return {record,reads,repository:{read:async s=>s===record.id?record:null},store:{get:async key=>{reads.push(key);if(key!==id)throw Error('unexpected material');return {id,name:'resume.png',text,format:'png'};}},body:{conversationId:'session',editTurnId:'original',expectedSessionUpdated:5,message:'修改后的要求'}};
}
test('omitted edit attachments inherit exactly the original turn and preserve original record',async()=>{
 const f=fixture(),before=structuredClone(f.record),body=await prepareRequestInput(f.body,f.store,{repository:f.repository});
 assert.deepEqual(f.reads,[id]);assert.equal(intentAttachments(body)[0].text,text);assert.deepEqual(f.record,before);
 assert.equal(bindProfileInput(body,{profile_input:{material_ids:[id],use_message:false}}).resume,text);
 assert.equal(body.message,f.body.message);assert.equal(body.resume,undefined);
});
test('explicit attachment removal and ordinary text do not reuse old files',async()=>{
 const f=fixture();for(const b of [{...f.body,attachments:[]},{conversationId:'session',message:'普通问题'}]){
  const result=await prepareRequestInput(b,f.store,{repository:f.repository});assert.deepEqual(result.documents,[]);
 }assert.deepEqual(f.reads,[]);
});
test('supplied IDs load saved text, ignoring client-provided OCR text',async()=>{
 const f=fixture(),result=await prepareRequestInput({...f.body,attachments:[{materialId:id,name:'wrong',text:'fabrication'}]},f.store,{repository:f.repository});
 assert.equal(result.documents[0].text,text);assert.equal(result.attachments[0].name,'resume.png');
});
test('stale, unknown or wrong-session edits fail before reading any material',async()=>{
 const f=fixture();for(const patch of [{expectedSessionUpdated:4},{editTurnId:'absent'},{conversationId:'unknown'}])await assert.rejects(prepareRequestInput({...f.body,...patch},f.store,{repository:f.repository}));
 assert.deepEqual(f.reads,[]);
});
test('missing archived material and unlinked legacy attachments never silently drop evidence',async()=>{
 const f=fixture();await assert.rejects(prepareRequestInput(f.body,{get:async()=>{throw Error('资料不存在');}},{repository:f.repository}),/资料不存在/);
 delete f.record.turns[0].attachments[0].materialId;
 await assert.rejects(prepareRequestInput(f.body,f.store,{repository:f.repository}),/缺少归档关联/);
 await assert.rejects(prepareRequestInput({...f.body,attachments:{}},f.store,{repository:f.repository}),/格式无效/);
 assert.deepEqual(f.reads,[]);
});

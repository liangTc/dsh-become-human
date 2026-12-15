import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {ToolExecutor} from '../plugins/become-human/tool-executor.mjs';
import {HumanPlugins,pluginResourceId} from '../plugins/become-human/plugin-lifecycle.mjs';
import {probeDevelopment} from '../plugins/become-human/development-probe.mjs';
import {developmentSample} from '../plugins/become-human/development-sample.mjs';
import {developmentProof,verifiedDevelopmentProof,verifiedOwnerChannel} from '../plugins/become-human/owner-ingress.mjs';
import {developmentUsage} from '../plugins/become-human-web/host-capabilities.mjs';
import {PluginDevelopment} from '../plugins/become-human-web/plugin-development.mjs';
import {RuntimeExtensions} from '../plugins/become-human-web/extensions.mjs';
const cases=[];
const check=async(name,run)=>{await run();cases.push(name);};
const id=randomUUID(),owner='human-sample-example';
const sample={capability:'count',inputJson:'{"text":"abc"}',expectedJson:'{"size":3}'};
const input={stage:'business',sample,owner,taskId:randomUUID(),approvalDigest:'a'.repeat(64)};
const journal=new ControlJournal(':memory:');journal.ensure(id);
const factory={journal,controllerSessionId:id,tools:new ToolExecutor(journal)};
factory.plugins=new HumanPlugins(factory);
const run=(data=input)=>probeDevelopment(factory,id,data,()=>{});
let calls=0;
const descriptor={version:1,description:'Count a string',effect:'read',scope:'provided-input-only',backend:'local',
  inputSchema:{type:'object',additionalProperties:false,properties:{text:{type:'string',maxLength:200}},required:['text']},
  execute:({text})=>{calls++;return {size:[...text].length};}};
function register(change={}){
 return factory.plugins.register(owner,{version:1,title:'Example',capabilities:[{id:'count',descriptor:{...descriptor,...change}}]});
}
for(const [name,change] of Object.entries({nested:{inputJson:'{"meta":{"password":"test"}}'},path:{inputJson:'{"text":"../private"}'},url:{expectedJson:'"https://invalid.test"'},
  tooLarge:{inputJson:JSON.stringify({text:'字'.repeat(1500)})},proto:{inputJson:'{"__proto__":{}}'},number:{expectedJson:'1e999'},extra:{action:'write'},
  token:{expectedJson:'"Bearer abc123"'},invalid:{expectedJson:'{'},wrongTool:{capability:'system:read'},list:{inputJson:'[]'}})){
  await check('reject '+name,()=>assert.throws(()=>developmentSample({...sample,...change}),/SAMPLE_INVALID/));
}
await check('worker proof binds body, boot identity and channel',()=>{
 const key=randomUUID(),body=JSON.stringify(input),proof=developmentProof(key,body);
 assert(verifiedDevelopmentProof(key,proof,body));assert(!verifiedDevelopmentProof(key,proof,body+' '));assert(!verifiedDevelopmentProof('other',proof,body));
 assert(!verifiedDevelopmentProof(null,proof,body));assert(!verifiedOwnerChannel(key,proof,body));
});
await check('ordinary installation cannot reserve a development request',async()=>{
 await assert.rejects(RuntimeExtensions.prototype.submitOne.call({},{action:'install',trustedCode:true,requestId:'development-'+input.taskId}),/APPROVAL_REQUIRED/);
});
await check('no fallback to any capability with a similar name',()=>assert.rejects(run(),/NOT_REGISTERED/));
for(const [name,change] of Object.entries({write:{effect:'write'},remote:{backend:'remote'},path:{scope:'file'},unsafe:{retrySafe:false},
 external:{externalModel:true},preview:{prepare:()=>null},disabled:{available:()=>false}})){
 await check('do not call '+name,async()=>{
   const p=register(change);try{await assert.rejects(run(),/SAMPLE_UNSAFE/);assert.equal(calls,0);}finally{p.dispose();}
 });
}
await check('normal executor validates inputs and keeps test jobs out of owner history',async()=>{
 const p=register();try{
   const proof=await run();assert(proof.matched);assert.equal(calls,1);assert.equal(factory.tools.list(id).total,0);
   await assert.rejects(run({...input,sample:{...sample,inputJson:'{"missing":7}'}}),/SAMPLE_FAILED/);assert.equal(calls,1);
   await assert.rejects(run({...input,sample:{...sample,expectedJson:'{"size":4}'}}),/SAMPLE_MISMATCH/);assert.equal(calls,2);
   assert.equal(journal.db.prepare('SELECT count(*) n FROM human_tool_job').get().n,0);
 }finally{p.dispose();}
});
await check('unrelated registrations cannot take over a plugin capability',async()=>{
 const p=register(),key=pluginResourceId(owner,'count'),adapter=factory.tools.registry.get(key);
 factory.tools.registry.delete(key);const remove=factory.tools.register(key,descriptor);
 try{await assert.rejects(run(),/NOT_REGISTERED/);assert.equal(calls,2);}
 finally{remove();factory.tools.registry.set(key,adapter);p.dispose();}
});
await check('host usage follows assistant attempts and keeps absent counters unknown',()=>{
 const m={type:'assistant/message',data:{usage:{inputTokens:120,outputTokens:31,cacheReadTokens:80}}};
 const t=developmentUsage([m,{type:'tool/result',data:{usage:{inputTokens:600}}},m],3);
 assert.deepEqual([t.requests,t.coveredRequests,t.inputTokens,t.outputTokens,t.cacheReadTokens,t.cacheWriteTokens,t.corrections],[2,2,240,62,160,null,2]);
 const partial=developmentUsage([m,{type:'assistant/attempt',data:{}}]);
 assert.deepEqual([partial.requests,partial.coveredRequests,partial.inputTokens,partial.outputTokens],[2,1,null,null]);
 assert.equal(developmentUsage([]).inputTokens,null);
});
journal.close();
const tmp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(tmp,'development-sample-'));
const extensions={async list(){return {items:[{name:'already-installed'}]};},async similarCapabilities(_agent,cap){return cap?['existing-count']:[];}};
const options={root,extensions,getHumanSessionId:async()=>id};
let service=await new PluginDevelopment(options).init();
const spec={requestId:'sample-1',sessionId:id,need:'统计文本',expectedOutcome:'给出字数',scope:'合成输入',packageName:'human-new',sample};
try{
 await check('look up installed package before making an approval',()=>assert.rejects(service.propose({...spec,packageName:'already-installed'}),/EXISTING_PACKAGE/));
 await check('show reusable capability and bind exact reviewed result',async()=>{
   const p=await service.propose(spec),review=await service.review({id:p.id,sessionId:id});
   assert.deepEqual(p.similar,['existing-count']);assert.deepEqual(review.proposal.sample,sample);
   const changed=service.get(p.id,id);changed.sample.expectedJson='{"size":4}';service.save(changed);
   await assert.rejects(service.approve({id:p.id,sessionId:id,reviewDigest:review.reviewDigest,approved:true,installApproved:true}),/APPROVAL_REQUIRED/);
   await service.reject({sessionId:id,id:p.id});
 });
 await check('refusal survives restart, request id and package rename',async()=>{
   await service.close();service=await new PluginDevelopment(options).init();
   const replay=await service.propose({...spec,need:' 统计 文本。',requestId:'sample-2',packageName:'human-new-b'});
   assert.equal(replay.status,'rejected');assert.equal((await service.list(id)).items.length,1);
 });
 await check('old installation with no business receipt is never presented as verified',()=>{
   const empty=service.public({...spec,status:'completed',id:randomUUID()});assert.equal(empty.status,'installed-pending-verification');
 });
}finally{await service.close();assert.equal(path.dirname(root),tmp);await fs.rm(root,{recursive:true,force:true,maxRetries:3});}
console.log(JSON.stringify({passed:cases.length,failed:0,cases}));

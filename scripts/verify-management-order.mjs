import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const anchor=process.env.BH_TEST_DEPENDENCY_ANCHOR;
const hook=anchor?registerHooks({resolve(name,context,next){try{return next(name,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||name.startsWith('.')||name.startsWith('/')||name.includes(':'))throw error;return next(name,{...context,parentURL:pathToFileURL(anchor).href});}}}):null;
const {ControlJournal}=await import('../plugins/become-human/driver.mjs');
const {DomainMemory}=await import('../plugins/become-human/domain.mjs');
const {HumanManagement}=await import('../plugins/become-human/management.mjs');
const {GoalEngine}=await import('../plugins/become-human/goals.mjs');
hook?.deregister();
const {ToolExecutor}=await import('../plugins/become-human/tool-executor.mjs');
const {ReadOnlyMcpProvider}=await import('../plugins/become-human/capability-mcp.mjs');
const {WorkObservation}=await import('../plugins/become-human/work-observation.mjs');
const {registerBridgeCapabilities,validateBridgeInput}=await import('../plugins/become-human/capability-bridge.mjs');
const {capabilityDefaults,validateCapabilitySettings}=await import('../plugins/become-human/capability-policy.mjs');
const {createHostCapabilities,activeSessionTurn}=await import('../plugins/become-human-web/host-capabilities.mjs');
const {prepareGoalSubmission}=await import('../plugins/become-human-web/goal-submission.mjs');
const root=await fs.mkdtemp(path.join(process.env.BH_TEST_TMP??os.tmpdir(),'bh-management-order-')),cases=[];
async function test(name,body){try{await body();cases.push({name,passed:true});}catch(error){cases.push({name,passed:false,error:error.stack});}}
function fixture(){
  const file=path.join(root,randomUUID()+'.sqlite'),id=randomUUID();let journal,domain,goals,management;
  const build=()=>{journal=new ControlJournal(file);journal.ensure(id);journal.db.exec("CREATE TABLE IF NOT EXISTS learning_note(id TEXT PRIMARY KEY,agent TEXT,memory_id TEXT,source_id TEXT,data TEXT,status TEXT,created INTEGER,feedback TEXT)");domain=new DomainMemory(journal);const autonomy={settings:()=>({enabled:true,researchEnabled:true,learningEnabled:true,sources:[]})};goals=new GoalEngine(journal,domain,autonomy);management=new HumanManagement({journal,domain,goals,autonomy});};build();
  const request=(patch={})=>({op:'goal-propose',requestId:randomUUID(),description:'Synthetic management retry test',expires:Date.now()+86400000,milestones:[{kind:'research',question:'Can a retry preserve this synthetic goal identity?'}],...patch});
  return {id,request,get journal(){return journal;},get goals(){return goals;},get management(){return management;},get domain(){return domain;},count:table=>journal.db.prepare('SELECT count(*) n FROM '+table).get().n,reopen(){journal.close();build();},close(){journal.close();}};
}
async function withFixture(body){const f=fixture();try{return await body(f);}finally{f.close();}}
function hostFixture({nextAfterCancel=false,replaceOnInspect=false,noAgent=false,observationApi=false}={}){
  let events=[{seq:0,type:'turn/start',data:{turn:1}}],inspections=0,cancels=0,legacyCancels=0,policy;
  const session={id:'external-test',header:{id:'external-test'},snapshotEvents:()=>events};
  const agent={session,status:'running',cancel(cause,options){assert.deepEqual(cause,{kind:'user'});assert.equal(options.keepInbox,true);cancels++;events.push({seq:events.length,type:'turn/end',data:{turn:1,reason:{kind:'aborted',reason:{kind:'user'}}}});if(nextAfterCancel)events.push({seq:events.length,type:'turn/start',data:{turn:2}});else this.status='idle';}};
  const controller={page:async()=>({records:[]}),list:async()=>({items:[{sessionId:'external-test',running:agent.status==='running'}]}),inspect:async()=>{inspections++;if(replaceOnInspect&&inspections===1)events=[...events,{seq:1,type:'turn/end',data:{turn:1}},{seq:2,type:'turn/start',data:{turn:2}}];return {meta:{id:'external-test'},events:[...events]};},cancel(){legacyCancels++;throw Error('UNSAFE_SESSION_ONLY_CANCEL');}};
  let observations=0,disposals=0;
  const ctx={sessionController:controller,agents:{get:()=>noAgent?undefined:agent}};
  if(observationApi){
    delete controller.inspect;
    ctx.sessionQuery={async observeSession(id,{signal,projectionMode}){
      assert.equal(id,session.id);assert.equal(projectionMode,'none');signal.throwIfAborted();observations++;
      return {header:session.header,events:[...events],[Symbol.dispose](){disposals++;}};
    }};
  }
  const host=createHostCapabilities(ctx,{getHumanSessionId:()=> 'human-main'});
  policy={sessionReadEnabled:true,sessionWriteEnabled:true,allowedSessionIds:['external-test']};host.configure(policy);
  const input={sessionId:'external-test',expectedTurn:1,expectedTurnStartSeq:0};
  return {host,agent,input,get observations(){return observations;},get disposals(){return disposals;},get events(){return events;},get cancels(){return cancels;},get legacyCancels(){return legacyCancels;},switchTurn(){events.push({seq:events.length,type:'turn/end',data:{turn:1}},{seq:events.length+1,type:'turn/start',data:{turn:2}});},cancel:()=>host.handle({operation:'dsh-session-cancel',input,context:{agent:'human-main',jobId:'synthetic-job'}},new AbortController().signal)};
}
await test('Desktop host reads immutable session snapshots and releases every observation',async()=>{
 const h=hostFixture({observationApi:true});
 try{
  const signal=new AbortController().signal,context={agent:'human-main',jobId:'synthetic-job'};
  const read=await h.host.handle({operation:'dsh-session-read',input:{sessionId:'external-test'},context},signal);
  assert.deepEqual(read.activeTurn,{turn:1,turnStartSeq:0});assert.equal(read.activatedAgent,false);
  await assert.rejects(()=>h.host.handle({operation:'dsh-session-read',input:{sessionId:'not-allowed'},context},signal),/CAPABILITY_SCOPE_DENIED/);
  const result=await h.cancel();assert.equal(result.observedTurnEndSeq,1);
  assert(h.observations>=3);assert.equal(h.disposals,h.observations);
 }finally{await h.host.close();}
});
await test('Concurrent same-key owner creates produce one durable goal and one source',()=>withFixture(async f=>{const r=f.request(),rows=await Promise.all(Array.from({length:6},()=>f.management.mutate(f.id,r)));assert.equal(new Set(rows.map(r=>r.id)).size,1);for(const table of ['goal_record','source_record','human_goal_request'])assert.equal(f.count(table),1);}));
await test('Same key with changed content is rejected without another source',()=>withFixture(async f=>{const r=f.request();await f.management.mutate(f.id,r);await assert.rejects(f.management.mutate(f.id,{...r,description:'Changed content'}),/REQUEST_ID_CONFLICT/);assert.equal(f.count('source_record'),1);assert.equal(f.count('goal_record'),1);}));
await test('Canonical object key ordering preserves request identity',()=>withFixture(async f=>{const r=f.request({acceptance:{ownerReview:true,minNotes:1}}),g=await f.management.mutate(f.id,r),again=await f.management.mutate(f.id,{...r,acceptance:{minNotes:1,ownerReview:true},milestones:r.milestones.map(({question,kind})=>({question,kind}))});assert.equal(again.id,g.id);}));
await test('Real SQLite close/reopen preserves request idempotency',()=>withFixture(async f=>{const r=f.request(),g=await f.management.mutate(f.id,r);f.reopen();assert.equal((await f.management.mutate(f.id,r)).id,g.id);assert.equal(f.count('human_goal_request'),1);}));
await test('Replaying a cancelled goal returns it without reactivating',()=>withFixture(async f=>{const r=f.request(),g=await f.management.mutate(f.id,r);f.goals.transition(f.id,g.id,'cancel',{expectedVersion:g.version});const old=await f.management.mutate(f.id,r);assert.equal(old.id,g.id);assert.equal(old.status,'cancelled');assert.equal(f.count('goal_record'),1);}));
await test('Invalid creation rolls back source and request key, allowing corrected submission',()=>withFixture(async f=>{const r=f.request({milestones:[]});await assert.rejects(f.management.mutate(f.id,r),/INVALID_GOAL/);assert.equal(f.count('source_record'),0);assert.equal(f.count('human_goal_request'),0);await f.management.mutate(f.id,{...r,milestones:[{kind:'research',question:'Corrected synthetic question'}]});assert.equal(f.count('goal_record'),1);}));
await test('Missing or invalid owner request ids fail without creating a goal',()=>withFixture(async f=>{for(const requestId of [undefined,'short','a b c d',3])await assert.rejects(f.management.mutate(f.id,f.request({requestId})),/INVALID_GOAL_REQUEST_ID/);assert.equal(f.count('goal_record'),0);}));
await test('Different request keys remain separate explicit owner proposals',()=>withFixture(async f=>{const r=f.request(),a=await f.management.mutate(f.id,r),b=await f.management.mutate(f.id,{...r,requestId:randomUUID()});assert.notEqual(a.id,b.id);}));
await test('Request keys are scoped per Human and purged with its data',()=>withFixture(async f=>{const r=f.request(),other=randomUUID();f.journal.ensure(other);await f.management.mutate(f.id,r);await f.management.mutate(other,r);assert.equal(f.count('human_goal_request'),2);f.domain.purgeAgent(f.id);assert.equal(f.count('human_goal_request'),1);assert.equal(f.journal.db.prepare('SELECT agent FROM human_goal_request').get().agent,other);}));
await test('An unchanged frontend retry retains key and absolute expiry',()=>{let keys=0;const draft={description:'Synthetic draft',days:7,milestones:[]},a=prepareGoalSubmission(null,draft,{now:100,newId:()=>String(++keys)}),b=prepareGoalSubmission(a,draft,{now:9000,newId:()=>String(++keys)});assert.equal(a,b);assert.equal(keys,1);assert.equal(b.payload.expires,100+7*86400000);});
await test('A changed frontend draft receives a new key and expiry',()=>{let keys=0;const a=prepareGoalSubmission(null,{description:'A',days:7},{now:1,newId:()=>String(++keys)}),b=prepareGoalSubmission(a,{description:'B',days:7},{now:2,newId:()=>String(++keys)});assert.notEqual(a.payload.requestId,b.payload.requestId);assert.equal(b.payload.expires-a.payload.expires,1);});
await test('Legacy signed session grants expand into independent identical lists without rewriting the ledger',()=>withFixture(async f=>{
  const legacy=structuredClone(capabilityDefaults);
  legacy.bridge={sessionReadEnabled:true,sessionWriteEnabled:false,allowedSessionIds:['external-test'],browser:{enabled:true}};
  const signed={kind:'human-capability-policy',data:JSON.stringify({agent:f.id,revision:9,settings:legacy})};
  f.journal.safety={rows:[signed],assert(){}};
  const projected=new ToolExecutor(f.journal).configuration(f.id);
  assert.equal(projected.revision,9);
  assert.deepEqual(projected.bridge,{sessionReadEnabled:true,sessionReadScope:'selected',sessionWriteEnabled:false,sessionWriteScope:'selected',sessionCreateEnabled:false,sessionCreateOnOwnerRequest:false,readSessionIds:['external-test'],writeSessionIds:['external-test']});
  assert.equal(projected.mcp.bundledEnabled,true);
  assert.deepEqual(JSON.parse(signed.data).settings,legacy);
  const partial=validateCapabilitySettings({...legacy,bridge:{...legacy.bridge,readSessionIds:['new-read']}});
  assert.deepEqual(partial.bridge.writeSessionIds,[],'mixed old and split fields never widen the missing grant');
}));
await test('Host list, read, observation, prompt and cancel each check their own session grant',async()=>{
  let writes=0;
  const controller={list:async()=>({items:['read-only','both','write-only'].map(sessionId=>({sessionId}))}),
    inspect:async id=>({meta:{id},events:[]}),page:async()=>({records:[]}),prompt:async()=>{writes++;return {accepted:true}}};
  const host=createHostCapabilities({sessionController:controller},{getHumanSessionId:()=> 'human-main'});
  const bridge={sessionReadEnabled:true,readSessionIds:['read-only','both'],sessionWriteEnabled:true,writeSessionIds:['write-only','both']};
  const call=(operation,input)=>host.handle({operation,input,context:{agent:'human-main',jobId:'test-job'}});
  try{
    host.configure(bridge);
    assert.deepEqual((await call('dsh-session-list',{})).items.map(row=>row.sessionId),['both','read-only']);
    assert.equal((await call('dsh-session-read',{sessionId:'read-only'})).sessionId,'read-only');
    await assert.rejects(call('dsh-session-read',{sessionId:'write-only'}),/CAPABILITY_SCOPE_DENIED/);
    await assert.rejects(call('dsh-session-observe',{sessionId:'write-only',afterSeq:-1}),/CAPABILITY_SCOPE_DENIED/);
    await assert.rejects(call('dsh-session-prompt',{sessionId:'read-only',text:'test'}),/CAPABILITY_SCOPE_DENIED/);
    await assert.rejects(call('dsh-session-cancel',{sessionId:'read-only',expectedTurn:1,expectedTurnStartSeq:0}),/CAPABILITY_SCOPE_DENIED/);
    assert.equal(writes,0);
    assert.equal((await call('dsh-session-prompt',{sessionId:'write-only',text:'test'})).accepted,true);
    host.configure({...bridge,sessionReadScope:'all',writeSessionIds:[]});
    await assert.rejects(call('dsh-session-prompt',{sessionId:'write-only',text:'test'}),/CAPABILITY_SCOPE_DENIED/);
    assert.equal(writes,1);
  }finally{await host.close();}
});
await test('Observation grant hashes survive legacy migration and ignore write-only changes',()=>withFixture(async f=>{
  let bridge={sessionReadEnabled:true,sessionReadScope:'selected',sessionWriteEnabled:true,allowedSessionIds:['A']};
  f.journal.safety={assert(){},rows:[{kind:'human-work-observation-policy',data:JSON.stringify({agent:f.id,revision:1,settings:{enabled:true}})}]};
  const observer=new WorkObservation(f.journal,{bridgeSettings:()=>bridge});
  const before=observer.grantHash(f.id);
  bridge={...bridge,readSessionIds:['A'],writeSessionIds:['B']};
  assert.equal(observer.grantHash(f.id),before);
  assert.equal(observer.allowed(f.id,'B'),false);
  assert.equal(observer.allowed(f.id,'A'),true);
  bridge={...bridge,readSessionIds:[]};
  assert.equal(observer.allowed(f.id,'A'),false);
  assert.notEqual(observer.grantHash(f.id),before);
}));
await test('Worker rejects read-only targets before creating a write preview and rechecks revocation before dispatch',()=>withFixture(async f=>{
  f.journal.safety={rows:[],assert(){},async prepare(id,kind,data){this.rows.push({id,kind,data:JSON.stringify(data)});},async anchor(){}};
  const tools=new ToolExecutor(f.journal);let calls=0;
  registerBridgeCapabilities(tools,{request:async()=>{calls++;return {accepted:true};}});
  const settings=structuredClone(capabilityDefaults);
  settings.bridge={...settings.bridge,sessionReadEnabled:true,sessionWriteEnabled:true,readSessionIds:['A','B'],writeSessionIds:['A']};
  await tools.configure(f.id,settings,0);
  const submit=sessionId=>tools.submit(f.id,{tool:'dsh-session-prompt',input:{sessionId,text:'测试'},requestId:randomUUID()});
  assert.throws(()=>submit('B'),/CAPABILITY_SCOPE_DENIED/);
  assert.equal(f.count('human_tool_job'),0);
  let job=submit('A');
  job=await tools.approve(f.id,job.id,{expectedVersion:job.version,digest:job.digest});
  await tools.configure(f.id,{...settings,bridge:{...settings.bridge,writeSessionIds:[]}},1);
  const done=await tools.execute(f.id,job.id,{signal:new AbortController().signal,valid(){}});
  assert.equal(done.status,'failed');assert.equal(done.error,'CAPABILITY_APPROVAL_INVALID');assert.equal(calls,0);
}));
await test('A selected scope with no other session offers no DSH tool to either caller',()=>withFixture(async f=>{
  f.journal.safety={rows:[],assert(){},async prepare(id,kind,data){this.rows.push({id,kind,data:JSON.stringify(data)});}};
  const tools=new ToolExecutor(f.journal);
  registerBridgeCapabilities(tools,{request:()=>assert.fail('No host request expected')});
  const settings=structuredClone(capabilityDefaults);
  settings.bridge={...settings.bridge,sessionReadEnabled:true,sessionWriteEnabled:true,writeSessionIds:[f.id]};
  settings.autonomy.toolIds=['dsh-session-read','dsh-session-list'];
  await tools.configure(f.id,settings,0);
  for(const origin of ['owner','autonomous']){
    assert.deepEqual(tools.contextCatalog(f.id,origin).filter(row=>row.id.startsWith('dsh-session-')),[]);
  }
  await tools.configure(f.id,{...settings,bridge:{...settings.bridge,sessionReadScope:'all'}},1);
  assert.deepEqual(tools.contextCatalog(f.id,'autonomous').filter(row=>row.id.startsWith('dsh-session-')).map(row=>row.id).sort(),['dsh-session-list','dsh-session-read']);
}));
await test('Disabling the bundled MCP waits for its process to exit and supports re-enabling',async()=>{
  const provider=new ReadOnlyMcpProvider();
  try{
    await provider.start();assert.equal(provider.status().connected,true);
    await provider.setEnabled(false);
    assert.equal(provider.status().running,false);assert.equal(provider.status().terminating,0);
    await assert.rejects(provider.start(),/CAPABILITY_DISABLED/);
    await provider.setEnabled(true);await provider.start();assert.equal(provider.status().connected,true);
  }finally{await provider.close();}
});
await test('Browser operations are absent from registration and input validation',()=>{const registered=[],registry={register:(id,descriptor)=>{registered.push({id,descriptor});return ()=>{};}};registerBridgeCapabilities(registry,{request:async()=>{}});assert.deepEqual(registered.map(r=>r.id).sort(),['dsh-session-cancel','dsh-session-create','dsh-session-list','dsh-session-prompt','dsh-session-read']);assert.equal(registered.find(r=>r.id==='dsh-session-cancel').descriptor.version,2);assert.throws(()=>validateBridgeInput('browser-tab-list',{}),/CAPABILITY_NOT_FOUND/);});
await test('Create accepts a host-assigned session only, with a single optional title and first task',()=>{
  assert.deepEqual(validateBridgeInput('dsh-session-create',{}),{});
  assert.deepEqual(validateBridgeInput('dsh-session-create',{title:' 工作会话 ',text:'第一步\n第二步'}),{title:'工作会话',text:'第一步\n第二步'});
  for(const input of [{sessionId:'existing'},{agentId:'new-human'},{model:'other'},{cwd:'/'},{title:'   '},{title:'a\nb'},{title:'a'.repeat(121)},{text:' '},{text:'a'.repeat(12001)}])
    assert.throws(()=>validateBridgeInput('dsh-session-create',input),/INVALID_CAPABILITY_INPUT/);
});
await test('Create is a separate opt-in, binds exact input to approval, and never increases read or use scope',()=>withFixture(async f=>{
  f.journal.safety={rows:[],assert(){},async prepare(id,kind,data){this.rows.push({id,kind,data:JSON.stringify(data)});}};
  const tools=new ToolExecutor(f.journal),calls=[];
  registerBridgeCapabilities(tools,{request:async(op,input,{context})=>{
    calls.push({op,input,job:context.jobId});return {created:true,sessionId:'new-ordinary',taskAccepted:true};
  }});
  const settings=structuredClone(capabilityDefaults),tool='dsh-session-create',input={title:'Example',text:'Find three sources'},requestId=randomUUID();
  const list=()=>tools.contextCatalog(f.id).filter(row=>row.id.startsWith('dsh-session-')).map(row=>row.id);
  const submit=()=>tools.submit(f.id,{tool,input,requestId});
  await tools.configure(f.id,{...settings,bridge:{sessionReadEnabled:true,sessionReadScope:'all',sessionWriteEnabled:true,sessionWriteScope:'all'}},0);
  assert(!list().includes(tool));assert.throws(submit,/CAPABILITY_DISABLED/);
  assert.throws(()=>validateCapabilitySettings({...settings,bridge:{...settings.bridge,sessionCreateEnabled:1}}),/INVALID_CAPABILITY_SETTINGS/);
  const ownerCreatePolicy=bridge=>validateCapabilitySettings({...settings,bridge:{...settings.bridge,...bridge}}).bridge;
  assert.throws(()=>ownerCreatePolicy({sessionCreateOnOwnerRequest:'true'}),/INVALID_CAPABILITY_SETTINGS/);
  assert.equal(ownerCreatePolicy({sessionCreateEnabled:true}).sessionCreateOnOwnerRequest,false);
  assert.equal(ownerCreatePolicy({sessionCreateEnabled:false,sessionCreateOnOwnerRequest:true}).sessionCreateOnOwnerRequest,false);
  assert.equal(ownerCreatePolicy({sessionCreateEnabled:true,sessionCreateOnOwnerRequest:true}).sessionCreateOnOwnerRequest,true);
  await tools.configure(f.id,{...settings,bridge:{...settings.bridge,sessionCreateEnabled:true}},1);
  assert.deepEqual(list(),[tool]);
  assert.throws(()=>tools.submit(f.id,{tool,input,requestId},{origin:'autonomous'}),/CAPABILITY_DISABLED/);
  const preview=submit(),execute=()=>tools.execute(f.id,preview.id,{signal:new AbortController().signal,valid(){}});
  assert.equal(preview.status,'awaiting-approval');assert.equal(submit().id,preview.id);
  assert.deepEqual(preview.input,input);assert.equal(preview.capabilitySnapshot.scope.externalModel,true);
  await assert.rejects(execute(),/TOOL_JOB_NOT_EXECUTABLE/);
  await assert.rejects(tools.approve(f.id,preview.id,{expectedVersion:preview.version,digest:'incorrect'}),/CAPABILITY_PREVIEW_MISMATCH/);
  assert.equal(calls.length,0);
  await tools.approve(f.id,preview.id,{expectedVersion:preview.version,digest:preview.digest});
  const done=await execute();assert.equal(done.status,'completed');assert.equal(done.result.sessionId,'new-ordinary');
  assert.deepEqual(calls,[{op:tool,input,job:preview.id}]);assert.deepEqual(list(),[tool]);
  assert.equal(submit().status,'completed');await assert.rejects(execute(),/TOOL_JOB_NOT_EXECUTABLE/);
  const blank=tools.submit(f.id,{tool,input:{},requestId:randomUUID()});
  assert.equal(blank.capabilitySnapshot.scope.externalModel,false);
  await tools.configure(f.id,settings,2);
  await assert.rejects(tools.approve(f.id,blank.id,{expectedVersion:blank.version,digest:blank.digest}),/CAPABILITY_POLICY_CHANGED/);
  assert.equal(calls.length,1);
}));
await test('Unsupported host create fails before effects; an ambiguous create stays unknown without retry',()=>withFixture(async f=>{
  f.journal.safety={rows:[],assert(){},async prepare(id,kind,data){this.rows.push({id,kind,data:JSON.stringify(data)});}};
  const tools=new ToolExecutor(f.journal),tool='dsh-session-create',errors=['DSH_SESSION_CREATE_UNAVAILABLE','CAPABILITY_OUTCOME_UNKNOWN'];
  registerBridgeCapabilities(tools,{request:async()=>{throw new Error(errors.shift());}});
  const settings=structuredClone(capabilityDefaults);settings.bridge.sessionCreateEnabled=true;
  await tools.configure(f.id,settings,0);
  for(const status of ['failed','unknown']){
    const request={tool,input:{},requestId:randomUUID()},job=tools.submit(f.id,request);
    await tools.approve(f.id,job.id,{expectedVersion:job.version,digest:job.digest});
    const done=await tools.execute(f.id,job.id,{signal:new AbortController().signal,valid(){}});
    assert.equal(done.status,status);
    assert.equal(tools.submit(f.id,request).status,status);
    assert.equal(tools.next(f.id),null);
  }
  assert.deepEqual(errors,[]);
}));
await test('Host rejects removed browser operation even when legacy setting was enabled',async()=>{const h=hostFixture();try{h.host.configure({browser:{enabled:true}});await assert.rejects(h.host.handle({operation:'browser-tab-list',input:{}}),/CAPABILITY_NOT_FOUND/);assert.equal(h.host.status().browser,undefined);}finally{await h.host.close();}});
await test('Cancellation requires both the turn and start-sequence identity',()=>{for(const input of [{sessionId:'external-test'},{sessionId:'external-test',expectedTurn:1},{sessionId:'external-test',expectedTurn:1,expectedTurnStartSeq:-1}])assert.throws(()=>validateBridgeInput('dsh-session-cancel',input),/INVALID_CAPABILITY_INPUT/);});
await test('Active turn parsing excludes ended, missing and invalid boundaries',()=>{assert.equal(activeSessionTurn([]),null);assert.equal(activeSessionTurn([{seq:1,type:'turn/start',data:{turn:1}},{seq:2,type:'turn/end',data:{turn:1}}]),null);assert.equal(activeSessionTurn([{type:'turn/start',data:{turn:1}}]),null);assert.deepEqual(activeSessionTurn([{seq:3,type:'turn/start',data:{turn:2}}]),{turn:2,turnStartSeq:3});});
await test('External read exposes an active turn without starting work',async()=>{const h=hostFixture();try{const result=await h.host.handle({operation:'dsh-session-read',input:{sessionId:'external-test'}});assert.deepEqual(result.activeTurn,{turn:1,turnStartSeq:0});assert.equal(h.cancels,0);assert.equal(result.activatedAgent,false);}finally{await h.host.close();}});
await test('Matching cancellation uses synchronous public Agent API and preserves inbox',async()=>{const h=hostFixture();try{const r=await h.cancel();assert.equal(h.cancels,1);assert.equal(h.legacyCancels,0);assert.equal(r.status,'cancellation-requested-and-observed-turn-end');assert.deepEqual(r.receipt.targetTurn,{turn:1,turnStartSeq:0});assert.equal(r.pendingInboxRetained,true);}finally{await h.host.close();}});
await test('Turn switch before execution rejects cancellation of the new task',async()=>{const h=hostFixture();try{h.switchTurn();await assert.rejects(h.cancel(),/DSH_SESSION_TASK_CHANGED/);assert.equal(h.cancels,0);assert.equal(h.legacyCancels,0);}finally{await h.host.close();}});
await test('Task switch during awaited visibility inspection is rechecked before cancellation',async()=>{const h=hostFixture({replaceOnInspect:true});try{await assert.rejects(h.cancel(),/DSH_SESSION_TASK_CHANGED/);assert.equal(h.cancels,0);}finally{await h.host.close();}});
await test('A next task starting after cancellation does not hide the targeted turn end',async()=>{const h=hostFixture({nextAfterCancel:true});try{const r=await h.cancel();assert.equal(r.observedTurnEndSeq,1);assert.equal(h.agent.status,'running');assert.deepEqual(activeSessionTurn(h.events),{turn:2,turnStartSeq:2});assert.equal(h.cancels,1);}finally{await h.host.close();}});
await test('Host without identity-safe cancellation refuses instead of using session-only cancel',async()=>{const h=hostFixture({noAgent:true});try{await assert.rejects(h.cancel(),/DSH_SESSION_CANCEL_UNAVAILABLE/);assert.equal(h.legacyCancels,0);}finally{await h.host.close();}});
await test('An idle agent cannot arm cancellation of future work',async()=>{const h=hostFixture();try{h.agent.status='idle';await assert.rejects(h.cancel(),/DSH_SESSION_TASK_CHANGED/);assert.equal(h.cancels,0);}finally{await h.host.close();}});
await test('Approved stale cancellation is failed-without-effect rather than unknown',()=>withFixture(async f=>{const h=hostFixture();try{f.journal.safety={rows:[],assert(){},async prepare(id,kind,data){this.rows.push({id,kind,data:JSON.stringify(data)});},async anchor(){}};const tools=new ToolExecutor(f.journal);registerBridgeCapabilities(tools,{request:(operation,input,{context,signal})=>h.host.handle({operation,input,context},signal)});await tools.configure(f.id,{...structuredClone(capabilityDefaults),bridge:{sessionReadEnabled:true,sessionWriteEnabled:true,allowedSessionIds:['external-test']}},0);let job=tools.submit(f.id,{tool:'dsh-session-cancel',input:h.input,requestId:randomUUID()});job=await tools.approve(f.id,job.id,{expectedVersion:job.version,digest:job.digest});h.switchTurn();const done=await tools.execute(f.id,job.id,{signal:new AbortController().signal,valid(){}});assert.equal(done.status,'failed');assert.equal(done.error,'DSH_SESSION_TASK_CHANGED');assert.equal(h.cancels,0);assert(f.journal.db.prepare("SELECT 1 FROM audit WHERE kind='tool-execution-not-started'").get());}finally{await h.host.close();}}));
await test('Retained model response survives later outcome and real SQLite reopen',()=>withFixture(async f=>{
 f.journal.beginAttempt(f.id,'captured-call',1,0,{taskId:'synthetic-task',messages:[{role:'user',content:'Synthetic request'}]});
 f.journal.dispatchAttempt('captured-call',{provider:'test',model:'test'});
 f.journal.endAttempt('captured-call',{state:'executed',responseText:'Synthetic response',textChars:18});
 f.journal.endAttempt('captured-call',{state:'completed'});f.reopen();
 const r=f.management.read(f.id,{kind:'model-record',attemptId:'captured-call',taskId:'synthetic-task'});assert.equal(r.response,'Synthetic response');assert.equal(r.messages[0].content,'Synthetic request');
}));
await test('Long task previews retain its latest failure and exports retain the entire event history',()=>withFixture(f=>{
 const taskId='long-task',events=f.journal.events;
 f.management.factory.autonomy.getTask=()=>null;
 f.journal.transaction(()=>{
   for(let i=1;i<=10000;i++)events.append(f.id,String(i),'context-assembled',{taskId,time:i});
   events.append(f.id,'failure','attempt-failed',{taskId,time:10001,error:'EMPTY_MODEL_OUTPUT'});
 });
 const preview=f.management.read(f.id,{kind:'task',taskId}).trace;
 assert.equal(preview.length,10000);assert.equal(preview[0].time,2);assert.equal(preview.at(-1).kind,'attempt-failed');
 const exported=f.management.read(f.id,{kind:'task-export',taskId}).trace;
 assert.equal(exported.length,10001);assert.equal(exported[0].time,1);assert.equal(exported.at(-1).data.error,'EMPTY_MODEL_OUTPUT');
}));
const result={at:new Date().toISOString(),passed:cases.filter(r=>r.passed).length,failed:cases.filter(r=>!r.passed).length,cases,scope:'Maintained source with actual SQLite persistence; external session, model and race timing are synthetic. No production or model requests.'};
if(process.env.BH_TEST_RESULT)await fs.writeFile(process.env.BH_TEST_RESULT,JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;

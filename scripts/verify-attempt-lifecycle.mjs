import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
// Optional pinned installed dependency anchor for an offline source checkout.
// Only bare imports fall back; maintained relative source imports stay intact.
const anchor=process.env.BH_TEST_DEPENDENCY_ANCHOR;
const hook=anchor?registerHooks({resolve(specifier,context,next){try{return next(specifier,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||specifier.startsWith('.')||specifier.startsWith('/')||specifier.includes(':'))throw error;return next(specifier,{...context,parentURL:pathToFileURL(anchor).href});}}}):null;
const {ControlJournal,HumanAgent}=await import('../plugins/become-human/driver.mjs');
hook?.deregister();
const {DomainMemory}=await import('../plugins/become-human/domain.mjs');
const {ToolExecutor}=await import('../plugins/become-human/tool-executor.mjs');
const {capabilityDialogue}=await import('../plugins/become-human/capability-dialogue.mjs');
const {usageStatistics}=await import('../plugins/become-human/usage-statistics.mjs');
const {choiceDialogueRequest}=await import('../plugins/become-human/choice-dialogue.mjs');
const {modelRequest}=await import('../plugins/become-human/model-gateway.mjs');
const {RemoteGateway}=await import('../plugins/become-human-web/remote.mjs');
const {SingleImIngress}=await import('../plugins/become-human-web/im-ingress.mjs');
const {conversationRecords}=await import('../plugins/become-human/conversation-records.mjs');
const {replyPresentation}=await import('../plugins/become-human/presentation.mjs');
const root=await fs.mkdtemp(path.join(process.env.BH_TEST_TMP??os.tmpdir(),'bh-attempts-')),tests=[];
async function test(name,fn){let f;try{f=fixture();await fn(f);tests.push({name,passed:true});}catch(e){tests.push({name,passed:false,error:e.stack});}finally{f?.journal.close();}}
function fixture(){
 const id=randomUUID(),file=path.join(root,id+'.sqlite');let journal=new ControlJournal(file);journal.ensure(id);journal.set(id,'running');
 journal.db.exec('CREATE TABLE learning_note(id TEXT PRIMARY KEY,agent TEXT,memory_id TEXT,source_id TEXT,data TEXT,status TEXT,created INTEGER,feedback TEXT);CREATE TABLE autonomy_task(id TEXT,agent TEXT,kind TEXT,status TEXT,updated INTEGER,created INTEGER);CREATE TABLE reminder(id TEXT,agent TEXT,status TEXT,due_at INTEGER)');
 const domain=new DomainMemory(journal),tools=new ToolExecutor(journal),owner=randomUUID();domain.source(id,{id:owner,kind:'user',body:'Synthetic lifecycle test, not a real owner fact.'});
 let executions=0;for(const [name,effect] of [['fixture-read','read'],['fixture-write','write'],['fixture-fail','read']])tools.register(name,{description:'Synthetic lifecycle adapter',effect,inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>{executions++;if(name==='fixture-fail')throw Error('SYNTHETIC_TOOL_FAILURE');return {items:[]};}});
 const agent={id,desired:()=>journal.get(id),session:{snapshotEvents:()=>[{type:'user/message',data:{id:owner,role:'user',content:[{type:'text',text:'Synthetic lifecycle test'}]}}]},factory:{journal,domain,tools,config:{},autonomy:{settings:()=>({quotaEnabled:false,budgetWindow:'utc-day',timeZoneOffsetMinutes:0,contactCooldownMs:0}),quiet:()=>false}}};
 const messages=[{role:'system',content:[{type:'text',text:'Synthetic routing contract.'}]},{role:'user',content:[{type:'text',text:JSON.stringify({persona:domain.persona(id),input:[{id:owner,role:'user',content:[{type:'text',text:'Synthetic lifecycle test'}]}]})}]}];
 const usage={inputTokens:11,outputTokens:2,totalTokens:13},ids=[];
 const generated=(text,withUsage=true)=>{const rid=journal.reserve(id,100,Infinity,{turn:1,epoch:1,request:{lane:'foreground',budgetClass:'foreground',admittedIds:[owner]}});ids.push(rid);journal.dispatchAttempt(rid,{provider:'synthetic',model:'synthetic'});journal.settle(rid,withUsage?13:undefined);journal.endAttempt(rid,{state:'generated',usage:withUsage?usage:undefined,usageConfidence:withUsage?'reported':'unknown',textChars:text.length});return {rid,text,usage:withUsage?usage:undefined,reasoningChars:0};};
 const dialogue=(sequence,{signal=new AbortController().signal,withUsage=true,afterRequest}={})=>capabilityDialogue(agent,signal,{turn:1,epoch:1,admittedIds:[owner],messages,request:async()=>{const response=generated(sequence.shift(),withUsage);afterRequest?.();return response;}});
 const reopen=()=>{journal.close();journal=new ControlJournal(file);return journal;},row=rid=>({...journal.db.prepare('SELECT * FROM attempt WHERE id=?').get(rid)});
 return {id,owner,usage,ids,agent,tools,dialogue,generated,reopen,row,get journal(){return journal;},get executions(){return executions;}};
}
const call=tool=>JSON.stringify({capability:{tool,input:{}}});
await test('Created-session receipt survives a restart and its complete text reaches the paired IM adapter once',async f=>{
 const externalId='session-bh-'+'4'.repeat(64);
 const body='DSH 工作会话「调研」已创建。首条任务已被 DSH 接收。\n会话 ID：'+externalId;
 const message={id:randomUUID(),role:'assistant',content:[{type:'text',text:body}]},r=f.generated(body);
 const events=[{seq:1,type:'turn/start',data:{turn:1}}];
 const session={id:f.id,snapshotEvents:()=>events,append:(type,data)=>events.push({seq:events.length+1,type,data,time:Date.now()})};
 f.journal.stageResponse(f.id,r.rid,1,1,'MESSAGE',{data:{turn:1,message},createdWorkSessionId:externalId});
 f.reopen();
 for(const rid of f.journal.recoverResponses(session))f.journal.commitResponse(rid);
 f.journal.reconcile(session);
 const records=conversationRecords({journal:f.journal},f.id);
 const published=records.items.find(row=>row.messageId===message.id);
 assert.equal(published.createdWorkSessionId,externalId);
 assert.equal(published.text,body);
 f.journal.publish(f.id,body,'assistant','assistant:'+randomUUID());
 assert.equal(conversationRecords({journal:f.journal},f.id).items.at(-1).createdWorkSessionId,undefined);
 const presentation=replyPresentation(f.journal,f.id,{data:{turn:1}},published.text);
 assert.deepEqual(presentation.parts,[body]);
 const runtime={state:async()=>({sessionId:f.id,desired:'running',inbox:0}),events:async after=>({sessionId:f.id,events:after<published.seq?[{...published,presentation}]:[]})};
 const remote=new RemoteGateway(':memory:',runtime,{seal:x=>x,unseal:x=>x}),im=new SingleImIngress(remote,runtime);
 const sent=[],binding={botId:'test-bot',targetId:'test-target',ownerId:'test-owner',fingerprint:'a'.repeat(64),targetDigest:'test'};
 im.bindService({describeBot:async()=>({account:{fingerprint:binding.fingerprint}}),sendChecked:async(bot,target,text)=>{sent.push({bot,target,text});return {sent:true};}});
 try{
   await remote.save({id:'fixture',kind:'im-unified',config:binding});await remote.enable('fixture',true);
   await remote.tick();await remote.tick();
   assert.deepEqual(sent,[{bot:binding.botId,target:binding.targetId,text:'[助手] '+body}]);
 }finally{await remote.close();}
});
await test('Foreground preemption preserves the aborted turn without a spurious chat notice; manual stop remains visible',async f=>{
 const {foregroundPriorityCause}=await import('../plugins/become-human/owner-turns.mjs');
 const events=[],session={id:f.id,snapshotEvents:()=>events};
 const append=(type,data)=>events.push({seq:events.length,time:Date.now(),type,data});
 const abort=(turn,cause)=>append('turn/end',{turn,reason:{kind:'aborted',reason:cause}});
 append('user/message',{id:f.owner,content:[{type:'text',text:'请告诉我结果'}]});
 abort(1,foregroundPriorityCause);f.journal.reconcile(session);
 const visible=()=>f.journal.db.prepare('SELECT kind,text FROM outbox WHERE agent=? ORDER BY seq').all(f.id);
 assert.deepEqual(visible().map(r=>r.kind),['user']);
 assert.equal(events.at(-1).data.reason.kind,'aborted');
 append('assistant/message',{message:{id:randomUUID(),content:[{type:'text',text:'这是结果'}]}});
 abort(3,{kind:'user'});f.journal.reconcile(session);f.reopen().reconcile(session);
 assert.deepEqual(visible().map(r=>r.kind),['user','assistant','status']);
 assert.match(visible().at(-1).text,/本轮已停止/);
});
await test('IM falls back to the durable body when proposed bubbles change spaces inside a command',async f=>{
 const body='执行。\n  tool -o file';
 const event={seq:1,kind:'assistant',text:body,presentation:{kind:'chat-bubbles',parts:['执行。','tool -ofile'],gapMs:900,ownerInputRevision:0,pauseRevision:0}};
 const sent=[],remote=new RemoteGateway(':memory:',{state:async()=>({sessionId:f.id,desired:'running',inbox:0}),events:async after=>({sessionId:f.id,events:after===0?[event]:[]})},{seal:text=>text,unseal:text=>text});
 try{
   remote.register('fixture',{validate:async()=>{},verify:async()=>({privateOwner:true}),send:async(_config,text)=>{sent.push(text);return {accepted:true};}});
   await remote.save({id:'fixture',kind:'fixture',config:{}});await remote.enable('fixture',true);
   await remote.tick();await remote.tick();assert.deepEqual(sent,['[助手] '+body]);
 }finally{await remote.close();}
});
for(const revokeAt of ['prepare','ticket'])await test('Revoked review material cannot reach a provider after awaiting '+revokeAt,async f=>{
 const {agent,journal}=f;let allowed=true,streams=0;
 const config={provider:'fixture',model:'fixture'};
 Object.assign(agent.factory,{config,tickets:new Map(),allowCall:async()=>{if(revokeAt==='ticket')allowed=false;}});
 agent.factory.autonomy.budget=()=>({tokenLimit:null,now:Date.now()});
 agent.ctx={llm:{prepareCall:async()=>{
   if(revokeAt==='prepare')allowed=false;
   return {config,async *stream(){streams++;yield {type:'finish',reason:{kind:'stop'}};}};
 }}};
 const assertMaterialsCurrent=()=>{if(!allowed)throw Object.assign(new Error('LEARNING_PACK_UNAVAILABLE'),{foregroundMaterialsChanged:true});};
 await assert.rejects(modelRequest(agent,new AbortController().signal,{turn:1,epoch:1,lane:'foreground',purpose:'conversation-review',messages:[{role:'user',content:[{type:'text',text:'synthetic draft'}]}],assertMaterialsCurrent}),/LEARNING_PACK_UNAVAILABLE/);
 assert.equal(streams,0);assert.equal(journal.get(f.id).used,0);assert.equal(journal.value(f.id,'modelFailures',{}).foreground,undefined);
});
await test('legacy foreground repairs a stopped or adapter-signaled empty response in the originating owner turn',async f=>{
 const {agent,journal,id}=f,events=[],queue=[];
 const message=()=>({id:randomUUID(),role:'user',content:[{type:'text',text:'本轮测试输入'}]});
 journal.put(id,'remaining',null);
 journal.put(id,'humanExecution',{conversation:{enabled:false}});
 Object.assign(agent.factory,{config:{provider:'fixture',model:'fixture'},management:{assertReasoningEffort(){}},allowCall:async()=>{}});
 agent.factory.autonomy.persona=()=>agent.factory.domain.persona(id);
 agent.session={id,snapshotEvents:()=>events,append:(type,data)=>events.push({seq:events.length+1,type,data,time:Date.now()})};
 agent.inbox={nextTurn:queue,nextStep:[],splice:(_target,start,count,inserted)=>queue.splice(start,count,...inserted)};
 agent.events={emit(){}};
 agent.flush=async()=>{};
 let requests=0;
 const messages=[],reply={type:'block-end',index:0,block:{type:'text',text:'只回复这一次。'}};
 const stop={type:'finish',reason:{kind:'stop'}},adapterEmpty={type:'finish',reason:{kind:'error',failure:{code:'EMPTY_RESPONSE'}}};
 const attempts=[[{type:'reasoning-delta',text:'private thinking'},stop],[reply,stop],[adapterEmpty],[reply,stop],new Error('native empty'),[reply,stop],[stop],[stop]];
 attempts[4].code='EMPTY_RESPONSE';
 agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:requests})},llm:{prepareCall:async()=>({
   config:agent.factory.config,
   async *stream(options){messages.push(options.messages);const frames=attempts[requests++];if(frames instanceof Error)throw frames;yield* frames;}
 })}};
 const first=message();
 queue.push(first);
 await HumanAgent.prototype.drive.call(agent,new AbortController().signal);
 assert.equal(journal.get(id).desired,'running');
 assert.equal(queue.length,0);
 assert.equal(requests,2);
 assert.equal(events.filter(e=>e.type==='user/message').length,1);
 assert.equal(events.filter(e=>e.type==='step/start').length,1);
 assert.equal(events.filter(e=>e.type==='assistant/message').length,1);
 assert.deepEqual(messages[0][1],messages[1][1]);
 assert.notDeepEqual(messages[0][0],messages[1][0]);
 assert(!JSON.stringify(messages[1]).includes('private thinking'));
 const failed=journal.db.prepare("SELECT id,request,error FROM attempt WHERE state='failed'").get();
 assert.equal(failed.error,'EMPTY_MODEL_OUTPUT');
 assert.deepEqual(JSON.parse(failed.request).admittedIds,[first.id]);
 const repaired=journal.db.prepare("SELECT request FROM attempt WHERE state='completed'").get();
 assert.equal(JSON.parse(repaired.request).emptyRecoveryOf,failed.id);
 assert.deepEqual(JSON.parse(repaired.request).admittedIds,[first.id]);
 for(let n=0;n<3;n++){
   queue.push(message());
   await HumanAgent.prototype.drive.call(agent,new AbortController().signal);
 }
 assert.equal(requests,8);
 assert.equal(journal.get(id).desired,'running');
 assert.deepEqual(events.filter(e=>e.type==='assistant/message').map(e=>e.data.message.content[0].text),Array(3).fill('只回复这一次。'));
 assert.equal(journal.db.prepare("SELECT count(*) n FROM attempt WHERE state='failed'").get().n,5);
 const lost=[{type:'reasoning-delta',text:'undelivered thought'},{type:'finish',reason:{kind:'error',failure:{code:'PI_AI_ERROR',message:'generation failed'}}}];
 attempts.push(lost,[reply,stop],lost,lost);
 for(let n=0;n<2;n++){
   queue.push(message());await HumanAgent.prototype.drive.call(agent,new AbortController().signal);
   assert.equal(journal.get(id).desired,'running');
   assert.equal(requests,10+2*n);
   const [retry,original]=journal.db.prepare('SELECT id,request,error,failure_facts FROM attempt ORDER BY rowid DESC LIMIT 2').all();
   assert.equal(JSON.parse(retry.request).streamRecoveryOf,original.id);
   assert.equal(JSON.parse(retry.request).streamRecoveryReason,'interrupted');
   assert.equal(JSON.parse(original.failure_facts).diagnostic.category,'incomplete-stream');
   assert.equal(original.error,'MODEL_EXECUTION_FAILED');
   assert(!JSON.stringify([retry,original]).includes('undelivered thought'));
 }
 assert.equal(events.filter(e=>e.type==='assistant/message').length,4);
 const preempted=new AbortController();
 agent.factory.allowCall=async()=>preempted.abort();
 queue.push(message());
 const used=journal.get(id).used;
 await HumanAgent.prototype.drive.call(agent,preempted.signal);
 assert.equal(requests,12);
 assert.equal(journal.get(id).used,used);
 assert.equal(journal.db.prepare("SELECT usage_confidence FROM attempt WHERE state='cancelled'").get().usage_confidence,'not-dispatched');
});
await test('Reconciliation consumes the suffix across restart and commits the cursor with the outbox',async f=>{
 const events=[],reads=[],session={id:f.id,get seq(){return events.length;},snapshotEvents(from,to){reads.push([from,to]);return events.slice(from,to);}};
 const user=id=>({id,role:'user',content:[{type:'text',text:id}]});
 const append=(type,data)=>events.push({type,data,time:1000+events.length,seq:events.length});
 const splice=(start,removedCount,inserted)=>append('agent/inbox/spliced',{target:'next-turn',start,removedCount,inserted});
 for(let n=0;n<2000;n++)append('assistant/message',{message:{id:'reply-'+n,content:[{type:'text',text:'reply '+n}]}});
 splice(0,0,[user('pending')]);f.journal.reconcile(session);assert.deepEqual(reads,[[0,2001]]);
 f.reopen();reads.length=0;splice(1,0,[user('removed')]);splice(0,2,[user('new')]);
 append('assistant/message',{message:{id:'one-more',content:[{type:'text',text:'one more'}]}});
 f.journal.db.exec("CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'fixture'); END");
 assert.throws(()=>f.journal.reconcile(session),/fixture/);
 assert.equal(f.journal.value(f.id,'outboxProjection').offset,2001);
 f.journal.db.exec('DROP TRIGGER fail_insert');reads.length=0;f.journal.reconcile(session);
 assert.deepEqual(reads,[[2000,2001],[2001,2004]]);
 assert.equal(f.journal.value(f.id,'successes'),2001);assert.equal(f.journal.value(f.id,'memory'),'one more');
 assert.deepEqual(f.journal.db.prepare("SELECT text FROM outbox WHERE kind='user' ORDER BY seq").all().map(r=>r.text),['pending','new']);
 reads.length=0;f.journal.reconcile(session);assert.deepEqual(reads,[[2003,2004]]);
 assert.equal(f.journal.db.prepare('SELECT count(*) n FROM outbox').get().n,2003);
 events.splice(1999);reads.length=0;f.journal.reconcile(session);
 assert.deepEqual(reads,[[0,1999]]);assert.equal(f.journal.value(f.id,'successes'),1999);
});
await test('Only durable owner responses settle retry eligibility including local replies and upgraded receipts',async f=>{
 const add=(rid,ids,purpose,state)=>{
  f.journal.beginAttempt(f.id,rid,1,1,{lane:'foreground',admittedIds:ids,...(purpose?{purpose}:{})});
  f.journal.endAttempt(rid,{state});
 };
 const ids=()=>f.journal.retryInputIds(f.id,()=>true);
 add('retry-original',['batch-a','batch-b'],null,'failed');
 add('review-only',['batch-a','batch-b','review-only'],'conversation-review','failed');
 add('tool-complete',['batch-a','batch-b'],null,'completed');
 assert.deepEqual(ids(),['batch-a','batch-b']);
 f.journal.stageResponse(f.id,'final-local',1,1,'MESSAGE',{data:{message:{id:'assistant-local'}},ownerBatch:{id:'batch',inputIds:['batch-a']}});
 f.journal.commitResponse('final-local');assert.deepEqual(ids(),['batch-b']);
 add('final-wait',['batch-b'],null,'generated');f.journal.stageResponse(f.id,'final-wait',1,1,'WAIT',{});
 f.journal.commitResponse('final-wait');f.reopen();assert.deepEqual(ids(),[]);
 // Force an upgrade from just the old durable rows, with no new receipt keys.
 f.journal.db.exec("DELETE FROM metadata WHERE key GLOB 'owner-replied:*' OR key='ownerReplyReceiptBackfill'");
 f.journal.put(f.id,'local-admitted:pre-origin',['legacy-command']);
 f.journal.publish(f.id,'Legacy command response','assistant','assistant:pre-origin');
 add('old-failed',['legacy-command'],null,'failed');f.reopen();assert.deepEqual(ids(),[]);
 assert.equal(f.journal.value(f.id,'owner-replied:legacy-command'),true);
});
await test('Background review failure is not presented as a missing owner reply',async f=>{
 const events=[{seq:1,time:Date.now(),type:'turn/end',data:{turn:1,reason:{kind:'error',error:{code:'HUMAN_REVIEW_ERROR',message:'INVALID_MEMORY_SUMMARY'}}}}];
 const session={id:f.id,snapshotEvents:()=>events};f.journal.reconcile(session);f.journal.reconcile(session);
 const rows=f.journal.db.prepare("SELECT text FROM outbox WHERE agent=? AND kind='status'").all(f.id);
 assert.equal(rows.length,1);assert.match(rows[0].text,/后台记忆与人格回顾/);assert.doesNotMatch(rows[0].text,/未投递回复/);
 events.push({seq:2,time:Date.now(),type:'turn/end',data:{turn:2,reason:{kind:'error',error:{code:'HUMAN_DRIVER_ERROR',message:'MODEL_EXECUTION_FAILED'}}}});
 f.journal.reconcile(session);assert.match(f.journal.db.prepare("SELECT text FROM outbox WHERE agent=? ORDER BY seq DESC LIMIT 1").get(f.id).text,/未投递回复/);
});
await test('Legacy material and source review receipts prevent false interruption without claiming a public reply',async f=>{
 const ids=Array.from({length:10},(_,i)=>{
  const r=f.generated('Synthetic '+i,i!==1);
  if(i!==7)f.journal.db.prepare("UPDATE attempt SET request=json_set(request,'$.purpose','conversation-review') WHERE id=?").run(r.rid);
  return r.rid;
 });
 for(const [i,decision] of ['prepare','REPORT_NOT_REQUESTED','REPORT_MATERIAL_TOPIC_MISMATCH'].entries())f.journal.audit(f.id,'report-materials-reviewed',{attemptId:ids[i],decision});
 for(const [i,decision] of ['publish','quote','insufficient'].entries())f.journal.audit(f.id,'foreground-source-rendered',{attemptId:ids[6],review:{attemptId:ids[i+3],decision}});
 f.journal.audit(f.id,'report-materials-reviewed',{attemptId:ids[7],decision:'prepare'});
 f.journal.audit(randomUUID(),'report-materials-reviewed',{attemptId:ids[8],decision:'prepare'});
 f.journal.audit(f.id,'foreground-source-rendered',{review:{attemptId:ids[9],decision:'unavailable'}});
 const before=ids.map(id=>f.row(id));
 for(let i=0;i<2;i++){
  const j=f.reopen();j.recoverAttempts(f.id);
  for(const [index,id] of ids.entries()){
   const row=f.row(id);
   if(index>=6){assert.equal(row.state,'interrupted');assert.equal(row.error,'PROCESS_INTERRUPTED');continue;}
   assert.equal(row.state,'completed');assert.equal(row.error,null);
   for(const key of ['started','ended','usage','usage_confidence','text_chars'])assert.equal(row[key],before[index][key],key);
  }
  assert.equal(j.db.prepare("SELECT count(*) n FROM outbox WHERE agent=?").get(f.id).n,0);
  assert.equal(j.db.prepare("SELECT count(*) n FROM audit WHERE agent=? AND kind='review-receipt-recovered'").get(f.id).n,6);
 }
});
await test('Consumed read survives real SQLite close/reopen; uncommitted natural reply remains interruptible',async f=>{const r=await f.dialogue([call('fixture-read'),'Natural result.']),before=f.row(f.ids[0]),used=f.journal.get(f.id).used;assert.equal(before.state,'completed');assert.equal(f.row(r.rid).state,'generated');f.reopen().recoverAttempts(f.id);assert.deepEqual(f.row(f.ids[0]),before);assert.equal(f.row(r.rid).state,'interrupted');assert.equal(f.journal.get(f.id).used,used);assert.equal(f.executions,1);});
await test('Rejected protocol remains rejected after cold reopen and is not executed',async f=>{await f.dialogue(['```json\n'+call('fixture-read')+'\n```',call('fixture-read'),'Done.']);const a=f.row(f.ids[0]);assert.equal(a.state,'validation-rejected');assert.equal(a.error,'INVALID_CAPABILITY_REQUEST');f.reopen().recoverAttempts(f.id);assert.deepEqual(f.row(f.ids[0]),a);assert.equal(f.executions,1);});
await test('Completed model routing does not disguise a failed tool job',async f=>{await f.dialogue([call('fixture-fail'),'No result.']);assert.equal(f.row(f.ids[0]).state,'completed');assert.equal(f.tools.list(f.id).items[0].status,'failed');f.reopen().recoverAttempts(f.id);assert.equal(f.row(f.ids[0]).state,'completed');assert.equal(f.journal.db.prepare('SELECT status FROM human_tool_job').get().status,'failed');});
await test('Write approval remains pending across reopen without executing the action',async f=>{await f.dialogue([call('fixture-write')]);assert.equal(f.row(f.ids[0]).state,'completed');assert.equal(f.executions,0);f.reopen().recoverAttempts(f.id);assert.equal(f.journal.db.prepare('SELECT status FROM human_tool_job').get().status,'awaiting-approval');assert.equal(f.journal.db.prepare('SELECT count(*) n FROM response_stage').get().n,0);assert.equal(f.executions,0);});
await test('A staged final reply recovers once, separately from consumed routing output',async f=>{const r=await f.dialogue([call('fixture-read'),'Natural result.']),message={id:randomUUID(),role:'assistant',content:[{type:'text',text:r.text}]},events=[{seq:1,type:'turn/start',data:{turn:1}}],session={id:f.id,snapshotEvents:()=>events,append:(type,data)=>events.push({seq:events.length+1,type,data,time:Date.now()})};f.journal.stageResponse(f.id,r.rid,1,1,'MESSAGE',{data:{message},usage:f.usage,textChars:r.text.length});f.reopen();const recovered=f.journal.recoverResponses(session);for(const id of recovered)f.journal.commitResponse(id);f.journal.recoverAttempts(f.id);assert.equal(f.row(r.rid).state,'completed');assert.equal(f.row(f.ids[0]).state,'completed');assert.equal(events.filter(e=>e.type==='assistant/message').length,1);assert.deepEqual(f.journal.recoverResponses(session),[]);assert.equal(events.filter(e=>e.type==='assistant/message').length,1);});
await test('Review outage preserves one canonical reply and one notification through restart and remote delivery',async f=>{
 f.agent.factory.conversationReview=true;f.agent.factory.relationship={settings:()=>({enabled:false})};f.agent.factory.dialogueState={context:()=>null};
 const r=await choiceDialogueRequest(async(_a,_s,o)=>{
  if(o.purpose==='conversation-review'){
   f.journal.beginAttempt(f.id,'review-fixture',o.turn,o.epoch,o);
   f.journal.endAttempt('review-fixture',{state:'failed',error:'MODEL_EXECUTION_FAILED'});
   throw Object.assign(Error('MODEL_EXECUTION_FAILED'),{attemptId:'review-fixture'});
  }
  return f.generated('原回复仍然连贯。');
 })(f.agent,new AbortController().signal,{epoch:1,turn:1,lane:'foreground',admittedIds:[f.owner],messages:[{role:'system',content:[{type:'text',text:'Synthetic'}]},{role:'user',content:[{type:'text',text:JSON.stringify({persona:f.agent.factory.domain.persona(f.id),input:[]})}]}]});
 assert.equal(r.dialogueQuality.status,'review-unavailable');const message={id:randomUUID(),role:'assistant',content:[{type:'text',text:r.text}]},events=[{seq:1,type:'turn/start',data:{turn:1}}],session={id:f.id,snapshotEvents:()=>events,append:(type,data)=>events.push({seq:events.length+1,type,data,time:Date.now()})};
 f.journal.stageResponse(f.id,r.rid,1,1,'MESSAGE',{data:{message},usage:f.usage,textChars:r.text.length});f.reopen();
 assert(f.journal.value(f.id,'conversationReviewCooldown').until>Date.now());
 for(const rid of f.journal.recoverResponses(session))f.journal.commitResponse(rid);f.journal.reconcile(session);f.journal.reconcile(session);
 assert.deepEqual(f.journal.retryInputIds(f.id,()=>true),[]);
 const feed=()=>f.journal.db.prepare('SELECT * FROM outbox WHERE agent=? ORDER BY seq').all(f.id);assert.equal(feed().filter(r=>r.kind==='assistant').length,1);assert.equal(feed().filter(r=>r.kind==='model-error').length,1);assert.equal(feed().filter(r=>r.kind==='status').length,0);assert.equal(f.row(r.rid).state,'completed');assert.equal(f.journal.value(f.id,'lastError',null),null);
 const received=[],remote=new RemoteGateway(':memory:',{state:async()=>({sessionId:f.id,desired:'running',inbox:0,messages:[]}),events:async after=>({sessionId:f.id,events:feed().filter(row=>row.seq>after)})},{seal:x=>x,unseal:x=>x});
 try{remote.register('fixture',{verify:async()=>({privateOwner:true}),send:async(_c,text)=>{received.push(text);return {accepted:true};}});remote.db.prepare('INSERT INTO channel VALUES(?,?,?,1,?,0,NULL)').run('fixture','fixture',JSON.stringify({ownerId:'owner'}),f.id);await remote.tick();await remote.tick();assert.equal(received.length,2);assert(received.some(t=>t.includes('原回复仍然连贯。')));assert(received.some(t=>t.includes('基础校验')));}finally{await remote.close();}
});
await test('A stale staged final reply is discarded rather than silently published',async f=>{const r=await f.dialogue([call('fixture-read'),'Natural result.']);f.journal.stageResponse(f.id,r.rid,1,1,'MESSAGE',{data:{message:{id:randomUUID(),content:[{type:'text',text:r.text}]}},usage:f.usage});f.journal.set(f.id,'paused');f.reopen();let published=0;f.journal.recoverResponses({id:f.id,snapshotEvents:()=>[{type:'turn/start',data:{turn:1}}],append:()=>published++});assert.equal(published,0);assert.equal(f.row(r.rid).error,'STALE_STAGED_RESULT');assert.equal(f.row(f.ids[0]).state,'completed');});
await test('Unknown consumed usage remains unknown and conservatively reserved after recovery',async f=>{await f.dialogue([call('fixture-read'),'Done.'],{withUsage:false});const before=f.row(f.ids[0]),used=f.journal.get(f.id).used;assert.equal(before.usage_confidence,'unknown');assert.equal(used,200);f.reopen().recoverAttempts(f.id);assert.deepEqual(f.row(f.ids[0]),before);assert.equal(f.journal.get(f.id).used,used);});
await test('Real unfinished dispatch is still recovered as interrupted with unknown usage',async f=>{const rid=f.journal.reserve(f.id,100,Infinity,{turn:1,epoch:1,request:{lane:'foreground'}});f.journal.dispatchAttempt(rid,{provider:'synthetic',model:'synthetic'});f.reopen().recoverAttempts(f.id);assert.equal(f.row(rid).state,'interrupted');assert.equal(f.row(rid).error,'PROCESS_INTERRUPTED');assert.equal(f.row(rid).usage_confidence,'unknown');});
await test('Undispatched preparation is released and not counted as model consumption',async f=>{const rid=f.journal.reserve(f.id,100,Infinity,{turn:1,epoch:1,request:{lane:'foreground'}});f.reopen().recoverAttempts(f.id);assert.equal(f.row(rid).state,'interrupted');assert.equal(f.row(rid).usage_confidence,'not-dispatched');assert.equal(f.journal.get(f.id).used,0);});
await test('Cancellation before consumption does not dispatch a tool or falsely complete its routing',async f=>{const controller=new AbortController();await assert.rejects(f.dialogue([call('fixture-read')],{signal:controller.signal,afterRequest:()=>controller.abort()}));assert.equal(f.executions,0);assert.equal(f.row(f.ids[0]).state,'generated');f.reopen().recoverAttempts(f.id);assert.equal(f.row(f.ids[0]).state,'interrupted');});
const statistics=f=>{f.journal.db.prepare('UPDATE attempt SET started=? WHERE agent=?').run(Date.now()-100,f.id);return usageStatistics({...f.agent.factory,journal:f.journal},f.id);};
await test('Consumed routing remains one foreground request with identical usage and no false failure after restart',async f=>{await f.dialogue([call('fixture-write')]);const before=statistics(f);assert.equal(before.overall.requests,1);assert.equal(before.overall.reportedTokens,13);assert.equal(before.overall.failedRequests,0);f.reopen().recoverAttempts(f.id);const after=statistics(f);assert.equal(after.overall.requests,1);assert.equal(after.overall.reportedTokens,13);assert.equal(after.overall.failedRequests,0);assert.equal(after.overall.foregroundRequests,1);assert.equal(after.currentQuota.available,false);});
await test('Unknown consumed usage stays unknown in actual statistics, never zero-cost success',async f=>{await f.dialogue([call('fixture-write')],{withUsage:false});f.reopen().recoverAttempts(f.id);const s=statistics(f);assert.equal(s.overall.requests,1);assert.equal(s.overall.unknownUsageRequests,1);assert.equal(s.overall.actualTokens,null);assert.equal(s.overall.conservativeTokens,100);});
await test('Protocol rejection remains visible in failed classification without counting it as a tool dispatch',async f=>{await f.dialogue(['```json\n'+call('fixture-write')+'\n```',call('fixture-write')]);f.reopen().recoverAttempts(f.id);const s=statistics(f);assert.equal(s.overall.requests,2);assert.equal(s.overall.reportedTokens,26);assert.equal(s.overall.failedRequests,1);assert.equal(f.executions,0);});
const result={at:new Date().toISOString(),passed:tests.filter(x=>x.passed).length,failed:tests.filter(x=>!x.passed).length,tests,scope:'Maintained source with real ControlJournal SQLite close/reopen, synthetic model responses and tools; no production access or model calls.'};if(process.env.BH_TEST_RESULT)await fs.writeFile(process.env.BH_TEST_RESULT,JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;

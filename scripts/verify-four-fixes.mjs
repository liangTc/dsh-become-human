import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {ActionStore} from '../plugins/become-human/actions.mjs';
import {ToolExecutor} from '../plugins/become-human/tool-executor.mjs';
import {EventLog} from '../plugins/become-human/event-log.mjs';
import {registerBridgeCapabilities} from '../plugins/become-human/capability-bridge.mjs';
import {ReminderStore} from '../plugins/become-human/reminders.mjs';
import {GoalEngine} from '../plugins/become-human/goals.mjs';
import {parseGoalCommand} from '../plugins/become-human/goal-command.mjs';
import {immediateOwnerMessage,ownerTurnPlan,supersedeOwnerBatch} from '../plugins/become-human/owner-turns.mjs';
import {registerOrganizerCapabilities} from '../plugins/become-human/capability-organizer.mjs';
import {CognitionStore} from '../plugins/become-human/cognition.mjs';
import {registerReportCapability,cancelLearningReportPreview} from '../plugins/become-human/capability-report.mjs';
import {capabilityDialogue} from '../plugins/become-human/capability-dialogue.mjs';
import {choiceDialogueRequest} from '../plugins/become-human/choice-dialogue.mjs';
import {RollingDialogueSummary} from '../plugins/become-human/dialogue-summary.mjs';
import {registerConversationRecall,conversationRecallTool} from '../plugins/become-human/conversation-recall.mjs';
import {foregroundSourceHistory} from '../plugins/become-human/foreground-source-history.mjs';
import {learningResult,evidenceUnits} from '../plugins/become-human/learning.mjs';
import {reportMaterialMatches,assertReportReview} from '../plugins/become-human/report-materials.mjs';
import {relevantSearchResults,researchQueryPlan,regionalSearchQuery} from '../plugins/become-human/research.mjs';

const cases=[],test=async(name,fn)=>{try{await fn();cases.push({name,passed:true});}catch(e){cases.push({name,passed:false,error:e.stack});}};
const base=await fs.mkdtemp(path.join(process.env.BH_TEST_TMP??os.tmpdir(),'bh-four-fixes-'));
function recallFixture(ownerText='我以前说过什么锻炼习惯？'){
 const f=fixture({ownerText}),sourceId=randomUUID(),body='我周末会去慢跑。',time=Date.now()-10000;
 f.db.exec('CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,agent TEXT,kind TEXT,text TEXT,created INTEGER,event_key TEXT)');f.domain.source(f.agentId,{id:sourceId,kind:'user',body,occurred:time});f.db.prepare('INSERT INTO outbox(agent,kind,text,created,event_key) VALUES(?,?,?,?,?)').run(f.agentId,'user',body,time,'user:'+sourceId);
 const current=f.agent.session.snapshotEvents();f.agent.session.snapshotEvents=()=>[{type:'user/message',time,data:{id:sourceId,role:'user',content:[{type:'text',text:body}]}},{type:'turn/start',time:time+1,data:{turn:1}},...current];f.agent.factory.conversationSummary=new RollingDialogueSummary(f.journal,f.domain);registerConversationRecall(f.tools,id=>id===f.agentId?f.agent:null);return {...f,sourceId};
}
await test('Foreground memory lookup uses ordinary capability protocol and returns original user evidence',async()=>{
 const f=recallFixture();try{const before=f.db.prepare('SELECT count(*) n FROM memory_record').get().n;const r=await f.dialogue([JSON.stringify({capability:{tool:conversationRecallTool,input:{queries:['锻炼习惯','慢跑']}}}),data=>{const value=data.capabilityObservations.at(-1).result.value;assert.equal(value.matches[0].sourceId,f.sourceId);assert.equal(value.matches[0].speaker,'user');assert.equal(value.matches[0].text,'我周末会去慢跑。');return '你提过周末会去慢跑。';}]);assert.equal(r.result.text,'你提过周末会去慢跑。');assert.equal(f.db.prepare('SELECT count(*) n FROM memory_record').get().n,before);assert.equal(f.tools.list(f.agentId).items.length,1);}finally{f.close();}
});
await test('Withdrawing recalled evidence during generation prevents that reply from being returned',async()=>{
 const f=recallFixture();try{await assert.rejects(f.dialogue([JSON.stringify({capability:{tool:conversationRecallTool,input:{queries:['慢跑']}}}),()=>{f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.agentId,f.sourceId);return '不应发布这个回顾。';}]),/STALE_CONVERSATION_MEMORY/);assert(f.ends.some(row=>row.state==='validation-rejected'&&row.error==='STALE_CONVERSATION_MEMORY'));}finally{f.close();}
});
function fixture({ownerText='【开发测试】请根据已有学习笔记生成 AbortController 的用途报告。'}={}){
 const agentId=randomUUID(),db=new DatabaseSync(':memory:'),values=new Map();let depth=0;
 db.exec('CREATE TABLE metadata(agent TEXT,key TEXT,value TEXT,PRIMARY KEY(agent,key)); CREATE TABLE learning_note(id TEXT PRIMARY KEY,agent TEXT,memory_id TEXT,source_id TEXT,data TEXT,status TEXT,created INTEGER,feedback TEXT);CREATE TABLE autonomy_task(id TEXT,agent TEXT,kind TEXT,status TEXT,updated INTEGER,created INTEGER);CREATE TABLE reminder(id TEXT,agent TEXT,status TEXT,due_at INTEGER)');
 const audits=[],ends=[],journal={db,assertAdmitted(){},value:(a,k,d)=>values.has(a+':'+k)?values.get(a+':'+k):d,put:(a,k,v)=>values.set(a+':'+k,v),audit(a,kind,data){audits.push({agent:a,kind,data});},endAttempt(rid,outcome){ends.push({rid,...outcome});},transaction(fn){const name='s'+depth++;db.exec('SAVEPOINT '+name);try{const r=fn();db.exec('RELEASE '+name);return r;}catch(e){db.exec('ROLLBACK TO '+name);db.exec('RELEASE '+name);throw e;}finally{depth--;}}};
 journal.safety={rows:[],appendSync(id,kind,data){const row={id,kind,data:JSON.stringify(data)};this.rows.push(row);return row;},async prepare(id,kind,data){return this.appendSync(id,kind,data);},async anchor(){}};
 const domain=new DomainMemory(journal),validNote=(a,id)=>{const r=db.prepare("SELECT * FROM learning_note WHERE agent=? AND id=? AND status='active'").get(a,id);return r?{...r,data:JSON.parse(r.data)}:null;};
 const actions=new ActionStore(journal,domain,{root:path.join(base,agentId),validNote}),tools=new ToolExecutor(journal);const detach=registerReportCapability(tools,actions,journal);
 const add=(title,claim,url)=>{const id=randomUUID(),sourceId=randomUUID();domain.source(agentId,{id:sourceId,kind:'imported',body:JSON.stringify({url,excerpt:claim})});const memoryId=domain.save(agentId,{type:'skill',truth:'inferred',refs:[sourceId],payload:{title,summary:claim}});db.prepare("INSERT INTO learning_note VALUES(?,?,?,?,?,'active',?,NULL)").run(id,agentId,memoryId,sourceId,JSON.stringify({title,summary:claim,claims:[{text:claim,quote:claim,evidenceIds:['E1']}],source:{url,digest:'a'.repeat(64),fetchedAt:Date.now(),partial:true}}),Date.now());return id;};
 const good=add('AbortController definition','AbortController allows aborting Web requests when desired.','https://example.com/AbortController'),bad=add('HTTP 204 definition','HTTP 204 represents a successful response without content.','https://example.com/http/204');
 const ownerId=randomUUID();domain.source(agentId,{id:ownerId,kind:'user',body:ownerText});
 const factory={journal,domain,tools,actions,config:{},autonomy:{settings:()=>({timeZoneOffsetMinutes:480,contactCooldownMs:600000}),quiet:()=>false}};
 const agent={id:agentId,factory,session:{snapshotEvents:()=>[{type:'user/message',time:Date.now(),data:{id:ownerId,role:'user',content:[{type:'text',text:ownerText}]}}]},desired:()=>({desired:'running',epoch:1})};
 const messages=[{role:'system',content:[{type:'text',text:'Isolated capability contract.'}]},{role:'user',content:[{type:'text',text:JSON.stringify({persona:domain.persona(agentId),input:[{id:ownerId,content:[{type:'text',text:ownerText}]}]})}]}];
 const dialogue=async(sequence)=>{const seen=[];const result=await capabilityDialogue(agent,new AbortController().signal,{turn:1,epoch:1,admittedIds:[ownerId],messages,request:async(a,s,options)=>{const data=JSON.parse(options.messages[1].content[0].text);seen.push(data);const next=sequence.shift(),text=typeof next==='function'?next(data):next;assert.equal(typeof text,'string','unexpected model step');return {rid:randomUUID(),text};}});return {result,seen};};
 const submit=()=>tools.submit(agentId,{tool:'write-learning-report',input:{title:'AbortController definition report',noteIds:[good]},requestId:'test-'+randomUUID()});
 return {db,journal,domain,actions,tools,agent,agentId,ownerId,audits,ends,good,bad,messages,dialogue,submit,detach,close:()=>db.close()};
}
const call=(tool,input)=>JSON.stringify({capability:{tool,input}});
function developmentFixture(ownerText){
 const f=fixture({ownerText});
 f.journal.get=()=>({desired:'running',epoch:1});
 f.agent.factory.cognition=new CognitionStore(f.journal,f.domain,{factory:f.agent.factory});
 f.tools.register('list-plugin-development',{title:'查看插件开发申请',description:'仅查看申请开发的记录',effect:'read',backend:'plugin-development',scope:'current-human-proposals',
   inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>assert.fail('unrelated operation ran')});
 return f;
}
await test('The owner can ask to track a missing plugin without pre-approving development or installation',async()=>{
 const f=developmentFixture('需要反复检查本地日期，请记下来跟进，向我申请开发插件。');
 try{
   const choose=packet=>{
     assert([...packet.capabilityCatalog,...packet.capabilityIndex].some(t=>t.id==='list-plugin-development'));
     assert.deepEqual(packet.input.map(x=>x.id),[f.ownerId]);
     return JSON.stringify({board:{op:'track-development',input:{title:'申请开发日期检查工具',reason:'缺少校验能力',kind:'other',nextAction:'检查是否有重复需求'}}});
   };
   const {runBoardRequest}=await import('../plugins/become-human/cognition-dialogue.mjs');
   let initial;
   for(let i=0;i<2;i++){
     const r=await f.dialogue([choose]);
     assert.equal(r.seen.length,1);
     assert.equal(r.result.provider,'local-development-tracking');
     assert.match(r.result.text,/待跟进/);
     assert(!/已提交|已批准|已开发|已安装/u.test(r.result.text));
     initial??=r.result;
     assert.equal(r.result.localMessageId,initial.localMessageId);
     const receipt=runBoardRequest(f.agent,{op:'track-development',input:{title:'另一标题'}},{admittedIds:[f.ownerId],step:1,valid(){}});
     assert.equal(receipt.status,'completed');
     assert.equal(receipt.result.receipt.matterId,r.result.localMessageId);
     assert.equal(receipt.result.receipt.operation,'create');
     assert.equal(receipt.result.executionDispatched,false);
     assert.equal(receipt.result.permissionsChanged,false);
     assert.equal(receipt.result.ownerConfirmation,false);
   }
   const page=f.agent.factory.cognition.listMatters(f.agentId,{limit:4});
   assert.equal(page.total,1);
   assert.equal(page.items[0].origin,'agent');
   assert.equal(page.items[0].status,'inbox');
   const {developmentRequirementContext,validateDevelopmentRequirements}=await import('../plugins/become-human/development-requirements.mjs');
   const item=page.items[0],context=()=>developmentRequirementContext(f.agent,{cognition:{matters:[{id:item.id,version:item.version}]}});
   assert.equal(item.refs.length,1);assert.equal(item.refs[0].id,f.ownerId);
   assert.equal(context().sources[0].id,f.ownerId);
   assert.equal(context().sources[0].trackedRequest,true);
   assert.deepEqual(context().matters,[]);
   assert.throws(()=>validateDevelopmentRequirements(f.agent.factory,f.agentId,{version:1,kind:'agent-proposal',sources:[],matter:item}),/DEVELOPMENT_SOURCE_STALE/);
   const replay=await f.dialogue([JSON.stringify({board:{op:'track-development',input:{title:'同一条原话，改写了标题'}}})]);
   assert.equal(replay.result.text,initial.text);
   assert.equal(replay.result.localMessageId,initial.localMessageId);
   assert.equal(f.agent.factory.cognition.listMatters(f.agentId).total,1);
   f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.agentId,f.ownerId);
   assert.deepEqual(context().sources,[]);assert.deepEqual(context().matters,[]);
   assert.equal(f.tools.list(f.agentId).total,0);
 }finally{f.close();}
});
await test('Mentioning a plugin alone cannot create a matter, synthesize a parameter, or grant permission',async()=>{
 const f=developmentFixture('只说说插件开发申请流程，不要做任何事。');
 try{
   const {result}=await f.dialogue([packet=>{
     assert.equal(packet.foregroundRouting,true);
     assert.equal(f.agent.factory.cognition.listMatters(f.agentId,{limit:1}).total,0);
     assert.equal(f.tools.list(f.agentId).total,0);
     return JSON.stringify({capability:{readDecision:'conversation'}});
   },packet=>{
     assert(!packet.foregroundRouting);
     assert.equal(packet.boardAvailable,false);
     assert.deepEqual(packet.capabilityCatalog,[]);
     return '申请后要由你审核。';
   }]);
   assert.equal(result.text,'申请后要由你审核。');
   assert.equal(f.agent.factory.cognition.listMatters(f.agentId,{limit:1}).total,0);
   assert.equal(f.tools.list(f.agentId).total,0);
 }finally{f.close();}
});
await test('A rejected route cannot be turned into a board or capability action in the reply',async()=>{
 for(const output of [call('list-plugin-development',{}),JSON.stringify({board:{op:'track-development',input:{title:'不可创建'}}})]){
   const f=developmentFixture('我只想了解插件开发申请怎么回事。');
   try{
     const r=await f.dialogue([JSON.stringify({capability:{readDecision:'conversation'}}),output]);
     assert(!r.result.text.includes('不可创建'));
     assert(f.ends.some(e=>e.error==='CONVERSATION_ONLY'));
     assert.equal(f.agent.factory.cognition.listMatters(f.agentId,{limit:1}).total,0);
     assert.equal(f.tools.list(f.agentId).total,0);
   }finally{f.close();}
 }
});
await test('A title match cannot run a hidden operation or mutate an unrelated board item',async()=>{
 for(const selection of [call('list-learning-notes',{}),call('95',{}),JSON.stringify({board:{op:'create',input:{title:'另建待办'}}})]){
   const f=developmentFixture('插件开发申请这个词是指什么？');
   try{
     const result=await f.dialogue([packet=>{
       assert(packet.foregroundRouting);
       assert(packet.boardActions.length);
       assert(!packet.capabilityCatalog.some(row=>row.id==='list-learning-notes'));
       return selection;
     },packet=>{
       const rejection=packet.capabilityObservations.at(-1);
       assert.equal(rejection.code,'INVALID_CAPABILITY_REQUEST');
       assert.equal(rejection.executed,false);
       return '指的是提出一项能力开发需求，等待你确认。';
     }]);
     assert.equal(result.seen.length,2);
     assert.equal(f.tools.list(f.agentId).total,0);
     assert.equal(f.agent.factory.cognition.listMatters(f.agentId,{limit:1}).total,0);
   }finally{f.close();}
 }
});
await test('A focused board reference creates a sourced need without granting approval',async()=>{
 const f=developmentFixture('手写批号经常重复。请登记缺失的查重能力并申请开发插件。');
 try{
   const r=await f.dialogue([packet=>{
     const action=packet.boardActions.find(row=>row.op==='track-development');
     assert(!packet.capabilityCatalog.some(t=>t.ref===action.ref));
     assert.deepEqual(action.inputSchema.required,['title']);
     return call(action.ref,{title:'查重'});
   }]);
   const {items,total}=f.agent.factory.cognition.listMatters(f.agentId,{limit:1});
   assert.equal(total,1);
   assert.equal(items[0].title,'查重');
   assert(JSON.stringify(items[0]).includes(f.ownerId));
   assert.equal(r.result.localMessageId,items[0].id);
   assert.equal(r.seen.length,1);
   assert(!/已提交|已批准|已开发|已安装/.test(r.result.text));
   assert.equal(f.tools.list(f.agentId).total,0);
 }finally{f.close();}
});
await test('Tracking a development request rejects forged state, disabled integrations and extra authority',async()=>{
 const f=developmentFixture('请跟进这项新能力。');
 try{
   const {runBoardRequest}=await import('../plugins/become-human/cognition-dialogue.mjs');
   const track=(input,ids=[f.ownerId])=>runBoardRequest(f.agent,{op:'track-development',input:{title:'登记',...input}},{admittedIds:ids,step:1,valid(){}});
   for(const extra of [{origin:'owner',approved:true},{links:[]},{priority:100},{kind:'research'},{requestId:'once'}])
     assert.throws(()=>track(extra),/INVALID_BOARD_REQUEST/);
   assert.throws(()=>track({},[f.ownerId,randomUUID()]),/INVALID_BOARD_REQUEST/);
   f.tools.registry.delete('list-plugin-development');
   assert.throws(()=>track({}),/CAPABILITY_DISABLED/);
   assert.equal(f.agent.factory.cognition.listMatters(f.agentId,{limit:1}).total,0);
   assert.equal(f.tools.list(f.agentId).total,0);
 }finally{f.close();}
});
await test('Explicit chat history lookup uses a scoped choice, executes once and preserves source ids',async()=>{
 const f=recallFixture('用 '+conversationRecallTool+' 查一下锻炼习惯。');
 try{
   const r=await f.dialogue([packet=>{
     assert.equal(packet.foregroundRouting,true);
     assert.deepEqual(packet.capabilityCatalog.map(t=>t.id),[conversationRecallTool]);
     assert(!JSON.stringify(packet).includes('慢跑'));
     return call(conversationRecallTool,{queries:['慢跑']});
   },packet=>{
     assert.equal(packet.capabilityObservations.at(-1).result.value.matches[0].sourceId,f.sourceId);
     return '你说过周末会去慢跑。';
   }]);
   assert.deepEqual(r.result.lookupRefs,[f.sourceId]);assert.equal(f.tools.list(f.agentId).total,1);
 }finally{f.close();}
});
await test('Mentioning a history query, declining it or returning a malformed routing answer cannot authorize other actions',async()=>{
 for(const [reply,error] of [[JSON.stringify({capability:{readDecision:'conversation'}}),false],
     ['模型的内部路由文字',true],[call('list-learning-notes',{}),true],
     [JSON.stringify({board:{op:'create',input:{title:'无关事项'}}}),true],['{"capability":{',true]]){
   const f=recallFixture('不要调用 '+conversationRecallTool+'，我只想聊聊工具名称。');
   try{
     const r=await f.dialogue([packet=>{assert(packet.foregroundRouting);return reply;},packet=>{
       if(error){const rejection=packet.capabilityObservations.at(-1);assert.equal(rejection.code,'INVALID_CAPABILITY_REQUEST');assert.equal(rejection.executed,false);}
       return '这个词有查找的意思。';
     }]);
     assert.equal(r.result.text,'这个词有查找的意思。');
     assert.equal(f.tools.list(f.agentId).total,0);
     assert.equal(f.ends[0].state,error?'validation-rejected':'completed');
   }finally{f.close();}
 }
});
await test('Receiving a topic with no usable notes cannot authorize a preview using the routing shortcut',async()=>{
 const f=fixture({ownerText:'请用 list-learning-notes 找一下不存在的主题，先预览。'});
 try{
   const r=await f.dialogue([packet=>{
     assert.equal(packet.foregroundRouting,true);
     return call('list-learning-notes',{query:'nonsense-zqw913'});
   },packet=>{assert(!packet.foregroundRouting);return '未找到对应笔记。';}]);
   assert.equal(r.result.text,'未找到对应笔记。');
   assert.equal(f.actions.list(f.agentId).length,0);
 }finally{f.close();}
});
await test('A newly registered read tool can be selected by exact local name with its original typed payload',async()=>{
 const short='inspect-'+randomUUID().slice(0,6),id='p.'+randomUUID().replaceAll('-','').slice(0,16)+':'+short;
 const f=fixture({ownerText:'Please use '+short+' to process this batch.'});
 try{
   const calls=[];
   const schema={type:'object',properties:{parts:{type:'array',items:{type:'string'}}},required:['parts'],additionalProperties:false};
   const spec={description:'Count parts',inputSchema:schema,effect:'read',execute:async input=>{calls.push(input);return {total:input.parts.length};}};
   const dispose=f.tools.register(id,spec);
   const parts=['','a','a','夏'];
   const r=await f.dialogue([packet=>{
     assert(packet.foregroundRouting);
     assert.equal(packet.capabilityCatalog[0].id,id);
     return call('1',{parts});
   },packet=>{
     assert.equal(packet.capabilityObservations.at(-1).tool,id);
     assert.equal(packet.capabilityObservations.at(-1).result.value.total,4);
     return '4';
   }]);
   assert.equal(r.result.text,'4');
   assert.deepEqual(calls,[{parts}]);
   await f.dialogue([()=>{dispose();f.tools.register(id,spec);return call('1',{parts});},packet=>{
     assert.equal(packet.capabilityObservations.at(-1).code,'CAPABILITY_DISABLED');
     return '工具已经变更。';
   }]);
   assert.equal(calls.length,1);
 }finally{f.close();}
});
await test('A reviewed listing may lead to conversation without replaying the read or drafting a preview',async()=>{
 const f=fixture();
 try{
   const r=await f.dialogue([call('list-learning-notes',{}),packet=>{
     assert(packet.foregroundRouting);
     assert(packet.availableNoteIds.includes(f.good));
     assert(!packet.capabilityCatalog.some(t=>t.id==='list-learning-notes'));
     return JSON.stringify({capability:{readDecision:'conversation'}});
   },packet=>{
     assert(!packet.foregroundRouting);
     assert.equal(packet.capabilityObservations.length,1);
     assert.deepEqual(packet.capabilityCatalog,[]);
     return '已核对。';
   }]);
   assert.equal(r.result.text,'已核对。');
   assert.equal(f.ends.length,2);
   assert.equal(new Set([...f.ends.map(e=>e.rid),r.result.rid]).size,3);
   assert(f.ends.every(e=>e.state==='completed'&&e.usageConfidence==='unknown'));
   const consumed=f.audits.filter(a=>a.kind==='foreground-model-output-consumed');
   assert.deepEqual(consumed.map(a=>a.data.channel),['capability','owner-routing']);
   assert(consumed.every(a=>a.data.published===false));
   assert.equal(f.tools.list(f.agentId).total,1);
   assert.equal(f.actions.list(f.agentId).length,0);
 }finally{f.close();}
});
await test('Typed preflight repair is private, scoped to the original adapter, and never dispatches twice',async()=>{
 for(const outcome of ['correct','replace','clarify','redirect']){
   const id='alpha:'+randomUUID(),field='values'+randomUUID().slice(0,5);
   const inputSchema={type:'object',properties:{[field]:{type:'array',items:{type:'integer'}}},required:[field],additionalProperties:false};
   const f=fixture({ownerText:'Run '+id+' with [23,11,23].'}),seen=[];
   try{
     const spec={description:'Count submitted values',effect:'read',inputSchema,execute:async input=>{seen.push(input);return {total:input[field].length};}};
     const dispose=f.tools.register(id,spec),correct={[field]:[23,11,23]};
     const steps=[call(id,{[field]:'PRIVATE_REJECTED_VALUE'}),packet=>{
       assert.equal(packet.tool.id,id);
       const reject=packet.capabilityObservations.at(-1);
       assert.equal(reject.code,'INVALID_TOOL_INPUT');
       assert.equal(reject.executed,false);
       assert.equal(reject.validationDiagnostic.field,'input.'+field);
       assert.equal(reject.validationDiagnostic.expectedType,'array');
       assert(!JSON.stringify(packet).includes('PRIVATE_REJECTED_VALUE'));
       assert.equal(f.tools.list(f.agentId).total,0);
       if(outcome==='replace'){dispose();f.tools.register(id,spec);}
       if(outcome==='clarify')return JSON.stringify({capability:{readDecision:'conversation'}});
       if(outcome==='redirect')return call('list-learning-notes',{});
       return call(id,correct);
     }];
     if(outcome!=='redirect')steps.push(packet=>{
       if(outcome==='replace')assert.equal(packet.capabilityObservations.at(-1).code,'CAPABILITY_DISABLED');
       if(outcome==='clarify')assert.deepEqual(packet.capabilityCatalog,[]);
       if(outcome==='correct')assert.equal(packet.capabilityObservations.at(-1).result.value.total,3);
       return outcome==='correct'?'3':'没有执行。';
     });
     const {result}=await f.dialogue(steps);
     assert(!result.text.includes('PRIVATE_REJECTED_VALUE'));
     assert.deepEqual(seen,outcome==='correct'?[correct]:[]);
     assert.equal(f.tools.list(f.agentId).total,seen.length);
     assert.equal(f.audits.filter(a=>a.kind==='foreground-tool-input-rejected').length,1);
     assert(!JSON.stringify(f.audits).includes('PRIVATE_REJECTED_VALUE'));
   }finally{f.close();}
 }
});
await test('Ambiguous names, ordinary text, writes, media and external models keep the normal conversation',async()=>{
 const {ownerToolFocus}=await import('../plugins/become-human/capability-focus.mjs');
 const name='scope:review-v2',entry={id:name,title:'核对资料',effect:'read'};
 const input=[{content:[{type:'text',text:'review-v2'}]}];
 const pick=(ownerText,catalog=[entry],options={})=>ownerToolFocus({ownerText,input,catalog,calls:0,...options});
 for(const text of ['review-v20','xreview-v2','核对资料','历史会话','学习笔记导出文件','申请开发一个插件'])assert.equal(pick(text),undefined);
 assert.equal(pick('review-v2',[entry,{...entry,id:'peer:review-v2'}]),undefined);
 assert.equal(pick(name,[{...entry,effect:'write'}]),undefined);
 assert.equal(pick(name,[{...entry,externalModel:true}]),undefined);
 assert.equal(pick(name,[entry],{input:[{content:[{type:'image'}]}]}),undefined);
 assert.equal(pick(name,[entry],{calls:1}),undefined);
});
await test('Generic description terms retain the index without loading unrelated schemas',async()=>{
 const {dialogueCapabilityView,matchingCapabilities}=await import('../plugins/become-human/capability-discovery.mjs');
 const tools=['one','two','three'].map(id=>({id,description:'获取任务结果',effect:'read'}));
 assert.deepEqual(dialogueCapabilityView(tools,'只给结果').capabilityCatalog,[]);
 assert.deepEqual(dialogueCapabilityView(tools,'只给结果').capabilityIndex.map(t=>t.id),tools.map(t=>t.id));
 assert.deepEqual(dialogueCapabilityView(tools,'只给结果',['two']).capabilityCatalog,[tools[1]]);
 assert.deepEqual(matchingCapabilities(tools,'只给结果',3),tools);
 assert.deepEqual(dialogueCapabilityView(tools,'one 的结果').capabilityCatalog,[tools[0]]);
});
await test('Foreground can propose a new ordinary DSH session and its first task in one reviewed job',async()=>{
 const f=fixture({ownerText:'新建 DSH 会话，探索最新个人助理型 Agent 的发展路径。'});
 try{
  const tool='dsh-session-create',input={title:'个人助理型 Agent',text:'探索最新个人助理型 Agent 的发展路径。'};
  const dispatched=[];
  registerBridgeCapabilities(f.tools,{request:async(op,received,{context})=>{
    dispatched.push({op,input:received,agent:context.agent});return {created:true,sessionId:'external-working-session',title:received.title,titleStatus:'applied',taskAccepted:true,taskStatus:'accepted'};
  }});
  const {revision,...settings}=f.tools.configuration(f.agentId);settings.bridge.sessionCreateEnabled=true;
  await f.tools.configure(f.agentId,settings,revision);
  const first=await f.dialogue([data=>{
    assert([...data.capabilityCatalog,...data.capabilityIndex].some(entry=>entry.id===tool));
    return call(tool,input);
  }]);
  assert.match(first.result.text,/批准后/);assert.equal(dispatched.length,0);
  const [job]=f.tools.list(f.agentId).items;
  assert.equal(job.status,'awaiting-approval');assert.deepEqual(job.input,input);
  await f.dialogue([call(tool,{...input,title:'另一种模型拟定的标题'})]);
  assert.equal(f.tools.list(f.agentId).total,1);
  assert.deepEqual(f.tools.get(f.agentId,job.id).input,input);
  await f.tools.approve(f.agentId,job.id,{expectedVersion:job.version,digest:job.digest});
  const done=await f.tools.execute(f.agentId,job.id,{signal:new AbortController().signal,valid(){}});
  assert.equal(done.result.sessionId,'external-working-session');
  const replay=await f.dialogue([call(tool,{...input,text:'探索新的方向'})]);
  assert.match(replay.result.text,/首条任务已被 DSH 接收/);
  assert.deepEqual(dispatched,[{op:tool,input,agent:f.agentId}]);
 }finally{f.close();}
});
function directCreateFixture(ownerText,channel='web',lostResponse=false){
  const f=fixture({ownerText}),calls=[],tool='dsh-session-create';
  registerBridgeCapabilities(f.tools,{request:async(op,input)=>{
    calls.push({op,input});if(lostResponse)throw new Error('CAPABILITY_OUTCOME_UNKNOWN');
    return {created:true,sessionId:'session-work-example',title:input.title,taskAccepted:!!input.text,taskStatus:input.text?'accepted':'not-requested'};
  }});
  if(channel)f.journal.put(f.agentId,'owner-channel:'+f.ownerId,channel);
  const configure=async()=>{
    const {revision,...settings}=f.tools.configuration(f.agentId);
    Object.assign(settings.bridge,{sessionCreateEnabled:true,sessionCreateOnOwnerRequest:true});
    await f.tools.configure(f.agentId,settings,revision);
  };
  const authorized=()=>JSON.stringify({decision:'authorized',evidence:[{id:f.ownerId,quote:ownerText}]});
  return {...f,calls,tool,configure,authorized};
}
await test('An explicit, sourced Web or paired IM request can create an ordinary session once and return a host receipt',async()=>{
  for(const channel of ['web','paired-im']){
    const ownerText='Abre una sesión de DSH y pídele que resuma tres propuestas.';
    const f=directCreateFixture(ownerText,channel);
    try{
      await f.configure();
      const input={title:'Propuestas',text:'Resume tres propuestas.'};
      const {result}=await f.dialogue([call(f.tool,input),packet=>{
        assert.deepEqual(packet.currentOwnerInput,[{id:f.ownerId,text:ownerText}]);assert.deepEqual(packet.proposal,input);
        return f.authorized();
      }]);
      assert.equal(result.createdWorkSessionId,'session-work-example');assert.match(result.text,/会话 ID：session-work-example/);
      assert.equal(f.tools.list(f.agentId).items[0].status,'completed');
      const proof=JSON.parse(f.journal.safety.rows.findLast(r=>r.kind==='human-capability-approved').data).ownerRequest;
      assert.equal(proof.sources[0].channel,channel);assert.equal(proof.sources[0].id,f.ownerId);
      assert(!JSON.stringify(proof).includes(ownerText));assert.deepEqual(f.calls,[{op:f.tool,input}]);
      const replay=await f.dialogue([]);
      assert.equal(replay.result.localMessageId,result.localMessageId);assert.equal(f.calls.length,1);
      const message=f.agent.session.snapshotEvents()[0].data,extra={...message,id:randomUUID()};
      f.agent.inbox={nextTurn:[message,extra],nextStep:[]};
      assert.deepEqual(ownerTurnPlan(f.agent).messages.map(m=>m.id),[f.ownerId]);
      f.journal.put(f.agentId,'ownerBatch',{inputIds:[f.ownerId],committedSessionJob:result.localMessageId});
      assert.equal(supersedeOwnerBatch(f.agent,'next-turn',extra),false);
      const manual=f.tools.submit(f.agentId,{tool:f.tool,input:{},requestId:randomUUID(),ownerAuthorization:proof});
      assert.equal(manual.status,'awaiting-approval');
      await assert.rejects(f.tools.execute(f.agentId,manual.id,{signal:new AbortController().signal,valid(){}}),/NOT_EXECUTABLE/);
    }finally{f.close();}
  }
});
await test('Untrusted sources, quoted examples, invalid evidence and unrequested extra tasks never authorize creation',async()=>{
  for(const scenario of ['unmarked','office','fixture','quote','wrong-id','wrong-quote','scope','missing-body']){
    const ownerText=scenario==='quote'?'他上次说的是“新建一个会话”。':'请开一个空的 DSH 工作会话。';
    const f=directCreateFixture(ownerText,scenario==='unmarked'?null:scenario==='office'?'office':'web');
    try{
      await f.configure();
      if(scenario==='fixture')f.journal.put(f.agentId,'fixture:'+f.ownerId,true);
      if(scenario==='missing-body')f.db.prepare('DELETE FROM source_record WHERE id=?').run(f.ownerId);
      const sequence=[call(f.tool,scenario==='scope'?{text:'Send an unrelated external message.'}:{})];
      if(['quote','scope'].includes(scenario))sequence.push('{"decision":"clarify"}');
      if(scenario==='wrong-id'||scenario==='wrong-quote')sequence.push(JSON.stringify({decision:'authorized',evidence:[{
        id:scenario==='wrong-id'?randomUUID():f.ownerId,quote:scenario==='wrong-quote'?'invented quote':ownerText
      }]}));
      const r=await f.dialogue(sequence);assert.equal(r.result.createdWorkSessionId,undefined);assert.equal(f.calls.length,0);
      assert.equal(f.tools.list(f.agentId).total,0);assert.equal(f.journal.safety.rows.filter(r=>r.kind==='human-capability-approved').length,0);
    }finally{f.close();}
  }
});
await test('A signed chat creation is rechecked at dispatch and preserves unknown outcomes across replay',async()=>{
  for(const scenario of ['forgotten','grant-revoked','lost-response']){
    const f=directCreateFixture('帮我新建一个空的 DSH 会话。','web',scenario==='lost-response');
    try{
      await f.configure();
      const execute=f.tools.execute.bind(f.tools);
      f.tools.execute=async(...args)=>{
        if(scenario==='forgotten')f.db.prepare("UPDATE source_record SET status='forgotten' WHERE id=?").run(f.ownerId);
        if(scenario==='grant-revoked'){
          const {revision,...s}=f.tools.configuration(f.agentId);s.bridge.sessionCreateOnOwnerRequest=false;
          await f.tools.configure(f.agentId,s,revision);
        }
        return execute(...args);
      };
      await f.dialogue([call(f.tool,{}),f.authorized()]);
      const replay=await f.dialogue([]);
      assert.equal(replay.result.createdWorkSessionId,undefined);
      assert.equal(f.calls.length,scenario==='lost-response'?1:0);
      assert.equal(f.tools.list(f.agentId).items[0].status,scenario==='lost-response'?'unknown':'failed');
    }finally{f.close();}
  }
});
await test('Rejected foreground tool input reaches the existing editor and searchable audit while the consumed routing attempt stays completed',async()=>{
 const ownerText='请在半小时后提醒我整理书架。',f=organizerFixture(ownerText);
 const events=new EventLog(f.db),audit=f.journal.audit.bind(f.journal);
 f.journal.audit=(agent,kind,data)=>{audit(agent,kind,data);events.append(agent,String(f.audits.length),kind,data);};
 try{
   const tool='change-human-reminder';
   const input={action:'create',prompt:'整理书架',rule:{kind:'after',seconds:1800}};
   const expected={field:'input.rule.seconds',reason:'invalid-field-type',expectedType:'integer',actualType:'string'};
   const {result}=await f.dialogue([
     call(tool,{...input,rule:{kind:'after',seconds:'PRIVATE_BAD_VALUE'}}),
     packet=>{
       const observed=packet.capabilityObservations.at(-1);
       assert.equal(observed.code,'INVALID_TOOL_INPUT');
       assert.equal(observed.executed,false);
       assert.deepEqual(observed.validationDiagnostic,expected);
       assert(!JSON.stringify(packet).includes('PRIVATE_BAD_VALUE'));
       assert.equal(f.reminders.list(f.agentId).length,0);
       return call(tool,input);
     },
     JSON.stringify({decision:'authorized',ownerSourceId:f.ownerId,quote:ownerText}),
   ]);
   assert(result.text.includes('整理书架'));
   assert.equal(f.reminders.list(f.agentId).length,1);
   const rows=events.query(f.agentId,{status:'failed',query:'input.rule.seconds'}).items;
   assert.equal(rows.length,1);
   assert.equal(rows[0].kind,'foreground-tool-input-rejected');
   assert.equal(rows[0].data.tool,tool);
   assert.deepEqual(rows[0].data.validationDiagnostic,expected);
   assert(!JSON.stringify(rows).includes('PRIVATE_BAD_VALUE'));
   assert.deepEqual(f.ends.filter(e=>e.rid===rows[0].requestId).map(e=>e.state),['completed']);
 }finally{f.close();}
});
function organizerFixture(ownerText){
  const f=fixture({ownerText});
  f.db.exec('DROP TABLE reminder'); // replace the timeline-only stub in this in-memory fixture
  const factory=f.agent.factory;
  factory.reminders=new ReminderStore(f.journal);
  factory.goals=new GoalEngine(f.journal,f.domain,factory.autonomy);
  registerOrganizerCapabilities(f.tools,factory);
  const execute=id=>f.tools.execute(f.agentId,id,{signal:new AbortController().signal,valid(){}});
  const approve=row=>f.tools.approve(f.agentId,row.id,{expectedVersion:row.version,digest:row.digest});
  return {...f,execute,approve,reminders:factory.reminders,goals:factory.goals};
}
await test('A focused agenda and its correction share a calendar without unrelated owner state',async()=>{
 const f=organizerFixture('帮我安排提醒，明天收快递。');
 try{
   const clock={at:Date.UTC(2026,9,18,16),localTime:'2026-10-19 00:00:00',localIsoWeekday:1,timeZoneOffsetMinutes:480};
   const entry=f.messages[1].content[0],data=JSON.parse(entry.text);
   entry.text=JSON.stringify({...data,situation:{...clock,actions:[{title:'PRIVATE_ACTION'}],lastResearch:[{question:'PRIVATE_TOPIC'}]}});
   const assertCalendar=packet=>{
     assert(packet.foregroundRouting);
     assert.deepEqual(packet.clock,clock);
     assert(!/PRIVATE_ACTION|PRIVATE_TOPIC/.test(JSON.stringify(packet)));
   };
   await f.dialogue([packet=>{
     assertCalendar(packet);
     const reminder=packet.capabilityCatalog.find(t=>t.id==='change-human-reminder');
     return call(reminder.ref,{action:'create',rule:{kind:'after',seconds:'late'}});
   },packet=>{
     assertCalendar(packet);
     assert.equal(packet.capabilityObservations.at(-1).executed,false);
     return JSON.stringify({capability:{readDecision:'conversation'}});
   },'明天几点提醒你？']);
   assert.equal(f.reminders.list(f.agentId).length,0);
   assert.equal(f.tools.list(f.agentId).total,0);
 }finally{f.close();}
});
await test('agenda can page through history and open an old reminder by its exact ID',async()=>{
 const f=organizerFixture('Show all my reminders and goals.');
 const read=async input=>{
   const job=f.tools.submit(f.agentId,{tool:'read-human-agenda',input,requestId:randomUUID()});
   const result=await f.execute(job.id);assert.equal(result.status,'completed',result.error);return result.result;
 };
 try{
   const ids=[],put=f.db.prepare("INSERT INTO reminder(id,agent,request_id,due_at,text,status,message_id,created,updated,source) VALUES(?,?,?,?,?,?,?,?,?,?)");
   for(let n=0;n<105;n++){const id=randomUUID();ids.push(id);put.run(id,f.agentId,randomUUID(),1e12+n,'history '+n,n<103?'committed':'pending',randomUUID(),1e12+n,1e12+n,'owner-control');}
   const foreign=randomUUID();put.run(foreign,'another-agent',randomUUID(),1e12,'unrelated','pending',randomUUID(),1e12,1e12,'owner-control');
   assert.equal((await read({kind:'reminder',id:ids[0]})).items[0].title,'history 0');
   assert.deepEqual((await read({kind:'reminder',id:foreign})).items,[]);
   const seen=[];let next;
   do{
     const page=await read({kind:'reminder',limit:8,...(next?{cursor:next}:{})});
     seen.push(...page.items.map(r=>r.id));next=page.nextCursor;assert.equal(page.hasMore,!!next);
   }while(next);
   assert.deepEqual(seen,[...ids.slice(103),...ids.slice(0,103).reverse()]);
   for(let n=0;n<10;n++){
     const goal=f.goals.propose(f.agentId,{description:'Project '+n,refs:[f.ownerId],expires:Date.now()+86400000,milestones:[{kind:'research',question:'What should we investigate?'}]});
     f.goals.transition(f.agentId,goal.id,'cancel',{expectedVersion:goal.version});
   }
   const first=await read({kind:'goal',limit:8}),second=await read({kind:'goal',limit:8,cursor:first.nextCursor});
   assert(first.hasMore);assert(!second.hasMore);assert.equal(new Set([...first.items,...second.items].map(i=>i.id)).size,10);
 }finally{f.close();}
});
await test('recurring agenda reminders follow the configured IANA zone across DST, and an explicit zone takes precedence',()=>{
 const f=organizerFixture('Please remind me every morning.');
 try{
   f.reminders.now=()=>Date.parse('2027-03-13T16:00:00Z');
   let settings={quietTimeZone:'America/New_York',timeZoneOffsetMinutes:-300};
   f.agent.factory.autonomy.settings=()=>settings;
   const prepare=rule=>f.tools.registry.get('change-human-reminder').prepare({ownerSourceId:f.ownerId,action:'create',title:'Morning',prompt:'Good morning',rule},
     {agent:f.agentId,origin:'owner',ownerSourceIds:[f.ownerId]});
   const local=prepare({kind:'daily',time:'09:00'});assert.equal(local.save.rule.timeZone,'America/New_York');
   assert.equal(new Date(local.dueAt).toISOString(),'2027-03-14T13:00:00.000Z');
   assert.equal(new Date(prepare({kind:'daily',time:'09:00',timeZone:'Asia/Kolkata'}).dueAt).toISOString(),'2027-03-14T03:30:00.000Z');
   settings={quietTimeZone:null,timeZoneOffsetMinutes:330};
   assert.throws(()=>prepare({kind:'daily',time:'09:00'}),/EXPLICIT_RECURRING_TIMEZONE_REQUIRED/);
 }finally{f.close();}
});
await test('Conversation schedules requested wording once, anchored to owner message time',async()=>{
 const body='Bring the blue notebook, link https://example.com/ and shelf B-12.',ownerText='In half an hour, please remind me with this message: '+body,f=organizerFixture(ownerText);
 try{
  assert.equal(f.reminders.command(f.agentId,{id:f.ownerId,content:[{type:'text',text:'明天下午三点提醒我喝水'}]},480),null);
  const input={ownerSourceId:f.ownerId,action:'create',title:'Notebook',prompt:body,rule:{kind:'after',seconds:1800}};
  const proposal=call('change-human-reminder',input),approval=JSON.stringify({decision:'authorized',ownerSourceId:f.ownerId,quote:ownerText});
  const {result}=await f.dialogue([proposal,packet=>{assert.equal(f.reminders.list(f.agentId).length,0);assert.equal(packet.currentOwnerInput[0].text,ownerText);return approval;}]);
  assert(result.text.includes(body));const due=f.db.prepare('SELECT occurred FROM source_record WHERE id=?').get(f.ownerId).occurred+1800000;
  assert.deepEqual(f.reminders.list(f.agentId).map(r=>[r.prompt,r.dueAt]),[[body,due]]);
  await f.dialogue([proposal]);assert.equal(f.reminders.list(f.agentId).length,1);
 }finally{f.close();}
});
await test('Goal action reads the real target and version; a quotation or revoked owner source cannot change it',async()=>{
 for(const mode of ['direct','quoted','withdrawn']){
  const ownerText=mode==='quoted'?'Dana said to cancel the opening hours goal.':'Please cancel my opening hours goal.',f=organizerFixture(ownerText);
  try{
   const goal=f.goals.propose(f.agentId,{description:'Find the local opening hours',refs:[f.ownerId],expires:Date.now()+86400000,milestones:[{kind:'research',question:'What are the opening hours?'}]});
   assert.equal(parseGoalCommand('取消目标 '+goal.id),null);assert.deepEqual(parseGoalCommand('/goal cancel '+goal.id),{action:'cancel',ref:goal.id});
   const sequence=[call('read-human-agenda',{kind:'goal'}),data=>{const g=data.capabilityObservations[0].result.value.items[0];return call('change-human-goal',{ownerSourceId:f.ownerId,action:'cancel',id:g.id,expectedVersion:g.version});},packet=>{
    assert.equal(packet.preview.title,goal.description);assert.equal(f.goals.get(f.agentId,goal.id).status,'proposed');
    if(mode==='withdrawn')f.db.prepare("UPDATE source_record SET status='forgotten' WHERE id=?").run(f.ownerId);
    return JSON.stringify(mode==='quoted'?{decision:'clarify'}:{decision:'authorized',ownerSourceId:f.ownerId,quote:ownerText});
   },'Do you want me to change it?'];
   await f.dialogue(sequence);assert.equal(f.goals.raw(f.agentId,goal.id).status,mode==='direct'?'cancelled':'proposed');
  }finally{f.close();}
 }
});
await test('Same-body agenda changes expose the real local occurrence to authorization; slash paths can be batched',async()=>{
 const ownerText='Please cancel the 18:00 medication reminder.',f=organizerFixture(ownerText);
 try{
   const make=text=>({content:[{type:'text',text}]});
   assert.equal(immediateOwnerMessage(f.agent,make('/usr/share/doc')),false);
   assert.equal(immediateOwnerMessage(f.agent,make('/goals')),true);
   f.reminders.now=()=>Date.UTC(2026,0,2);
   f.agent.factory.autonomy.settings=()=>({timeZoneOffsetMinutes:-300,quietTimeZone:'America/New_York'});
   const schedule=hour=>f.reminders.save(f.agentId,{requestId:randomUUID(),mode:'notify',latePolicy:'skip',title:'Medication',prompt:'Take a tablet.',rule:{kind:'at',at:new Date(Date.UTC(2026,6,15,hour)).toISOString()}});
   const early=schedule(12),late=schedule(22);
   const change=row=>call('change-human-reminder',{ownerSourceId:f.ownerId,action:'cancel',id:row.id,expectedVersion:row.version});
   for(const row of [early,late]){
     await f.dialogue([change(row),packet=>{
       assert.equal(packet.preview.activeWithSameTitleOrText,2);assert.equal(packet.preview.title,'Medication');assert.equal(packet.preview.prompt,'Take a tablet.');
       assert.equal(packet.preview.localTime,row.id===late.id?'2026-07-15 18:00:00 America/New_York':'2026-07-15 08:00:00 America/New_York');
       return JSON.stringify(row.id===late.id?{decision:'authorized',ownerSourceId:f.ownerId,quote:ownerText}:{decision:'clarify'});
     },'Which reminder do you mean?']);
   }
   assert.equal(f.reminders.list(f.agentId).find(r=>r.id===early.id).status,'pending');
   assert.equal(f.reminders.list(f.agentId).find(r=>r.id===late.id).status,'cancelled');
 }finally{f.close();}
});
await test('Same foreground request interprets a multilingual note reply, with a read only when needed',async()=>{
 for(const disposition of ['interested','declined','changed-topic','unclear']){
  const ownerText='Podemos falar disso à nossa maneira.',f=fixture({ownerText});
  try{
   f.agent.factory.dialogueState={context:()=>null};
   const offer={messageId:randomUUID(),noteId:f.good,title:'AbortController'},data=JSON.parse(f.messages[1].content[0].text);
   data.input[0].role='user';data.learningLookup={currentOffers:[offer]};f.messages[1].content[0].text=JSON.stringify(data);
   let requests=0;
   const request=choiceDialogueRequest(async(_agent,_signal,options)=>{
    const payload=JSON.parse(options.messages[1].content[0].text);requests++;
    assert.equal(payload.learningLookup.currentOffers[0].messageId,offer.messageId);
    assert(payload.choiceOutputContract.learningFeedback);
    if(disposition==='interested'&&!payload.learningConversation?.note)return {rid:randomUUID(),text:call('read-learning-note',{noteId:f.good})};
    const learningFeedback={messageId:offer.messageId,ownerSourceId:f.ownerId,quote:ownerText,disposition};
    return {rid:randomUUID(),text:JSON.stringify({reply:'Tudo bem.',learningFeedback})};
   });
   const result=await capabilityDialogue(f.agent,new AbortController().signal,{turn:1,epoch:1,admittedIds:[f.ownerId],messages:f.messages,request});
   assert.equal(result.text,'Tudo bem.');
   assert.equal(result.learningFollowUp?.disposition,disposition==='unclear'?undefined:disposition);
   assert.equal(f.tools.list(f.agentId).items.length,disposition==='interested'?1:0);
   assert.equal(requests,disposition==='interested'?2:1);
   if(disposition==='interested'){
     const note=f.actions.note(f.agentId,f.good);
     assert.deepEqual(result.learningReadRefs,[{noteId:note.id,sourceId:note.sourceId,sourceHash:note.sourceHash,memoryVersion:note.memoryVersion}]);
   }
  }finally{f.close();}
 }
});
await test('Owner can ask about a past lookup without requesting live verification',async()=>{
 const f=fixture({ownerText:'目录服务的结果再确认一下，不要调用工具。'});let calls=0;
 try{
   f.tools.register('mcp-fixture-directory',{title:'目录服务 · lookup',description:'目录',effect:'read',backend:'custom-mcp-stdio',scope:'custom-mcp:fixture',inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>{calls++;return {};}});
   const answer=await f.dialogue(['{"capability":{"readDecision":"conversation"}}','按上次的记录回答。']);assert.equal(answer.result.text,'按上次的记录回答。');assert.equal(calls,0);
 }finally{f.close();}
});
await test('An explicit MCP recheck requires current evidence from the same tool and page',async()=>{
 const f=fixture({ownerText:'请用目录服务重新核实末页的编号。'}),calls=[];
 try{
   const tool='mcp-fixture-directory',scope='custom-mcp:fixture:settings';
   f.tools.register(tool,{title:'目录服务 · lookup',description:'目录分页',effect:'read',scope,backend:'custom-mcp-stdio',inputSchema:{type:'object',properties:{cursor:{type:'string'}},additionalProperties:false},execute:async({cursor})=>{calls.push(cursor??null);return cursor==='next'?{text:'current-7744'}:{text:'cursor=next',truncated:true};}});
   const checked=await f.dialogue(['上次的编号是 old-88。',call(tool,{}),'我翻到底了，是 old-88。',call(tool,{cursor:'next'}),'current-7744']);
   assert.equal(checked.result.text,'current-7744');assert.deepEqual(calls,[null,'next']);
   const tags=f.audits.filter(row=>row.kind==='foreground-model-output-consumed'&&row.data.code==='CURRENT_READ_INCOMPLETE');
   assert.equal(tags.length,2);
   const job=f.tools.list(f.agentId).items.find(row=>row.tool===tool),now=Date.now()+3000,current=randomUUID(),reply=randomUUID();
   f.domain.source(f.agentId,{id:current,kind:'user',body:'接着刚才那份目录，再确认末页。'});
   f.db.exec('CREATE TABLE retirement(id TEXT); CREATE TABLE outbox(seq INTEGER PRIMARY KEY,agent TEXT,kind TEXT,event_key TEXT,created INTEGER); CREATE TABLE audit(seq INTEGER PRIMARY KEY,agent TEXT,kind TEXT,data TEXT)');
   const out=f.db.prepare('INSERT INTO outbox VALUES(?,?,?,?,?)');
   out.run(1,f.agentId,'user','user:'+f.ownerId,job.created-1000);out.run(2,f.agentId,'assistant','assistant:'+reply,now-20);out.run(3,f.agentId,'user','user:'+current,now-1);
   f.journal.put(f.agentId,'dialogue-origin:'+reply,{lane:'foreground',turn:1,inputIds:[f.ownerId]});
   const history=foregroundSourceHistory(f.agent,{ownerText:'接着刚才那份目录，再确认末页。',admittedIds:[current],now});
   assert.deepEqual(history,{mode:'tool',materials:[],tool,scope});
 }finally{f.close();}
});
await test('Every note still present in dialogue observations is rechecked after a later read',async()=>{
 for(const firstTool of ['read-learning-note','list-learning-notes']){
  const f=fixture();
  try{
   const first=firstTool==='read-learning-note'?{noteId:f.good}:{query:'AbortController'};
   await assert.rejects(f.dialogue([call(firstTool,first),call('read-learning-note',{noteId:f.bad}),data=>{
    assert.equal(data.capabilityObservations.length,2);
    const {memory_id}=f.db.prepare('SELECT memory_id FROM learning_note WHERE id=?').get(f.good);
    f.domain.forgetRecord(f.agentId,memory_id);
    return '回答引用了第一份笔记。';
   }]),/STALE_LEARNING_NOTE/);
   assert(f.ends.some(row=>row.state==='validation-rejected'&&row.error==='STALE_LEARNING_NOTE'));
  }finally{f.close();}
 }
});
await test('Replaying one owner mutation with a different lookup path reuses its approval, including pre-upgrade approvals',async()=>{
 for(const fromLegacy of [false,true]){
  const f=fixture({ownerText:'把这份草稿准备好，等我确认后再发。'}),tool='fixture-draft',input={title:'合成草稿'},invoke=call(tool,input);
  try{
    f.tools.register(tool,{description:'准备合成草稿',effect:'write',inputSchema:{type:'object',properties:{title:{type:'string'}},required:['title'],additionalProperties:false},execute:async()=>assert.fail('approval bypassed')});
    if(fromLegacy){
      const oldId='cap-dialogue:'+createHash('sha256').update(JSON.stringify({admittedIds:[f.ownerId],tool,input,step:3})).digest('hex');
      f.tools.submit(f.agentId,{tool,input,requestId:oldId},{origin:'owner',taskId:'foreground:1'});
    }
    await f.dialogue([JSON.stringify({capability:{describe:[tool]}}),invoke]);
    await f.dialogue([invoke]);
    const jobs=()=>f.tools.list(f.agentId).items.filter(job=>job.tool===tool);
    assert.deepEqual(jobs().map(job=>job.status),['awaiting-approval']);
    const nextOwner=randomUUID();
    await capabilityDialogue(f.agent,new AbortController().signal,{turn:2,epoch:1,admittedIds:[nextOwner],messages:f.messages,request:async()=>({rid:randomUUID(),text:invoke})});
    assert.equal(jobs().length,2);
  }finally{f.close();}
 }
});
await test('Retrying a board mutation through a different discovery path preserves its original receipt and version',async()=>{
 const f=fixture({ownerText:'在看板上登记一项合成事项，然后改下标题。'}),board=(op,input)=>JSON.stringify({board:{op,input}});
 try{
   f.journal.get=()=>({desired:'running',epoch:1});
   const cognition=f.agent.factory.cognition=new CognitionStore(f.journal,f.domain,{factory:f.agent.factory});
   const describe=JSON.stringify({capability:{describe:['read-public-page']}});
   const create=board('create',{title:'合成事项'});
   const done=data=>{assert.equal(data.boardObservations.at(-1).status,'completed');return '已登记。';};
   await f.dialogue([describe,create,done]);await f.dialogue([create,done]);
   const rows=f.db.prepare('SELECT id,version FROM human_matter WHERE agent=?').all(f.agentId);
   assert.equal(rows.length,1);
   const update=board('update',{matterId:rows[0].id,expectedVersion:1,title:'修订一次'});
   await f.dialogue([update,done]);await f.dialogue([describe,update,done]);
   assert.equal(cognition.getMatter(f.agentId,rows[0].id).version,2);
 }finally{f.close();}
});
await test('Unloading the reader during draft or review blocks all later review, protocol repair and style repair requests',async()=>{
 for(const stage of ['draft','review']){
   const f=fixture({ownerText:'展开那份笔记。'}),requests=[];
   try{
     f.agent.factory.dialogueState={context:()=>null};f.agent.factory.conversationReview=true;
     const request=choiceDialogueRequest(async(_agent,_signal,options)=>{
       const data=JSON.parse(options.messages[1].content[0].text),purpose=options.purpose??'draft';
       requests.push(purpose);
       if(purpose==='conversation-review'){
         assert.equal(stage,'review');assert.equal(data.currentNote.id,f.good);
         f.detach();return {rid:randomUUID(),text:'malformed review'};
       }
       if(!data.learningConversation?.note)return {rid:randomUUID(),text:call('read-learning-note',{noteId:f.good})};
       if(stage==='draft')f.detach();
       return {rid:randomUUID(),text:'这份合成笔记讨论中止请求。'};
     });
     await assert.rejects(capabilityDialogue(f.agent,new AbortController().signal,{turn:1,epoch:1,admittedIds:[f.ownerId],messages:f.messages,request}),/LEARNING_PACK_UNAVAILABLE/);
     assert.deepEqual(requests,stage==='draft'?['draft','draft']:['draft','draft','conversation-review']);
     assert(f.ends.some(row=>row.error==='LEARNING_PACK_UNAVAILABLE'));
     assert(!f.audits.some(row=>row.kind==='conversation-review-unavailable'));
   }finally{f.close();}
 }
});
await test('Ordinary conversation ships a compact tool index; an on-demand schema read spends no execution step',async()=>{
 const f=fixture({ownerText:'嗨。'});
 try{
   let executions=0;
   const id='fixture-ledger',arg='statementMonth';
   f.tools.register(id,{title:'月度对账',description:'按月核对账目',effect:'read',
     inputSchema:{type:'object',properties:{[arg]:{type:'string'}},required:[arg],additionalProperties:false},
     execute:async()=>{executions++;return {balanced:true};}});
   const r=await f.dialogue([
     data=>{assert.equal(data.capabilityCatalog.length,0);const hint=data.capabilityIndex.find(e=>e.id===id);
       assert.equal(hint.hint,'月度对账');assert(!JSON.stringify(data).includes(arg));return JSON.stringify({capability:{describe:[id]}});},
     data=>{assert(data.capabilityCatalog.find(e=>e.id===id).inputSchema.properties[arg]);assert.equal(data.capabilityLimits.used,0);
       assert.equal(data.capabilityObservations.at(-1).executed,false);return call(id,{[arg]:'2026-10'});},
     data=>{assert.equal(data.capabilityLimits.used,1);assert.equal(data.capabilityObservations.at(-1).status,'completed');return '已核对。';},
   ]);
   assert.equal(r.result.text,'已核对。');assert.equal(executions,1);assert.equal(f.tools.list(f.agentId).items.length,1);
 }finally{f.close();}
});
await test('Directly relevant schema is present up front and a retired tool vanishes from lookup',async()=>{
 const f=fixture({ownerText:'查一下皮划艇赛程'});
 try{
   const id='fixture-paddling';
   const dispose=f.tools.register(id,{title:'皮划艇赛程',description:'核对比赛时间',effect:'read',
     inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>assert.fail('revoked lookup executed')});
   await f.dialogue([
     data=>{assert(data.capabilityCatalog.find(e=>e.id===id)?.inputSchema);dispose();return JSON.stringify({capability:{describe:[id]}});},
     data=>{assert(![...data.capabilityCatalog,...data.capabilityIndex].some(e=>e.id===id));
       assert.equal(data.capabilityObservations.at(-1).unavailableCount,1);return '暂时没有可用的赛程工具。';},
   ]);
   assert.equal(f.tools.list(f.agentId).items.length,0);
 }finally{f.close();}
});
await test('A rejected promise and malformed action recover into one actual lookup through both dialogue layers',async()=>{
 const f=recallFixture();try{
  f.agent.factory.conversationReview=true;f.agent.factory.dialogueState={context:()=>null};let drafts=0,reviews=0;
  const action=call(conversationRecallTool,{queries:['慢跑']});
  const request=choiceDialogueRequest(async(_agent,_signal,options)=>{
   const data=JSON.parse(options.messages[1].content[0].text);
   if(options.purpose==='conversation-review'){reviews++;const value=reviews===1?{assessment:'Synthetic rejected promise fixture.',decision:'revise',issues:[{kind:'unsupported-tool-progress',span:'我查一下。',reason:'没有实际查询记录，承诺不能代替执行。'}]}:{assessment:'Synthetic supported reply fixture.',decision:'accept',issues:[]};return {rid:randomUUID(),text:JSON.stringify({...value,unitChecks:data.replyUnits.map(unit=>({id:unit.id,purpose:'answer',basis:'Synthetic protocol fixture, not a semantic verdict.'}))})};}
   drafts++;if(drafts===1)return {rid:randomUUID(),text:'我查一下。'};if(drafts===2)return {rid:randomUUID(),text:'<tool_call>'+action+'</tool_call>'};if(drafts===3){assert.equal(data.capabilityObservations.at(-1).executed,false);return {rid:randomUUID(),text:action};}
   assert.equal(data.capabilityObservations.at(-1).result.value.matches[0].sourceId,f.sourceId);return {rid:randomUUID(),text:'你说过周末会慢跑。'};
  });
  const response=await capabilityDialogue(f.agent,new AbortController().signal,{turn:1,epoch:1,admittedIds:[f.ownerId],messages:f.messages,request});assert.equal(response.text,'你说过周末会慢跑。');assert.equal(drafts,4);assert.equal(reviews,2);assert.equal(f.tools.list(f.agentId).items.length,1);assert(f.ends.some(r=>r.error==='INVALID_CAPABILITY_REQUEST'));
 }finally{f.close();}
});
const page=()=>({url:'https://example.com/details#open',title:'Details element',digest:'b'.repeat(64),excerpt:'The open attribute is a boolean attribute. A closed details element shows its summary.',partial:false,fetchedAt:Date.now()});
const reader=(f,name,result=page())=>f.tools.register(name,{description:'Synthetic public-page transport',effect:'read',scope:'public-web',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false},execute:async()=>result});
const sourceAnswer=data=>{const source=data.foregroundSources.sources[0],unit=source.units.find(unit=>unit.text.includes('boolean'));assert(unit);return JSON.stringify({status:'supported',selections:[{sourceId:source.sourceId,unitId:unit.unitId}],style:'answer'});};
function emptySourceOutput(){
  const code='EMPTY_MODEL_OUTPUT';
  throw Object.assign(new Error(code),{code,attemptId:randomUUID(),modelFailure:{code,lane:'foreground'}});
}
await test('A source answer with no final content retries the answer once using the same read and the ordinary evidence review',async()=>{
  const f=fixture({ownerText:'请读取 '+page().url+' 。open 是什么？'});
  try{
    reader(f,'mcp-read-public-page');
    const run=await f.dialogue([call('mcp-read-public-page',{url:page().url}),emptySourceOutput,sourceAnswer,'{"decision":"publish"}']);
    assert.equal(f.tools.list(f.agentId).items.length,1);
    assert.deepEqual(run.seen[2].foregroundSources,run.seen[1].foregroundSources);
    assert.equal(run.seen[2].capabilityLimits.protocolRepairs,1);
    assert.equal(f.audits.filter(row=>row.kind==='foreground-source-empty-output'&&row.data.retry).length,1);
    assert(f.audits.some(row=>row.kind==='foreground-source-rendered'));
    assert(run.result.text.includes('boolean'));
  }finally{f.close();}
});
await test('Repeated empty source answers preserve the read receipt without inventing a semantic conclusion',async()=>{
  const f=fixture({ownerText:'请读取 '+page().url+' 。open 是什么？'});
  try{
    reader(f,'mcp-read-public-page');
    const run=await f.dialogue([call('mcp-read-public-page',{url:page().url}),emptySourceOutput,emptySourceOutput]);
    assert(run.result.localMessageId);
    assert(run.result.text.includes('摘录')&&!run.result.text.includes('boolean'));
    assert.deepEqual(f.audits.filter(row=>row.kind==='foreground-source-empty-output').map(row=>row.data.retry),[true,false]);
    assert(!f.audits.some(row=>row.kind==='foreground-source-rendered'));
    assert.equal(f.tools.list(f.agentId).items.length,1);
    assert.equal(run.seen.length,3);
  }finally{f.close();}
});
await test('An initial empty output, revoked source or unrelated provider failure cannot trigger a source retry',async()=>{
  const f=fixture({ownerText:'请读取 '+page().url+' 。open 是什么？'});
  try{
    const revoke=reader(f,'mcp-read-public-page');
    await assert.rejects(f.dialogue([emptySourceOutput]),/EMPTY_MODEL_OUTPUT/);
    const tool=call('mcp-read-public-page',{url:page().url});
    const code='MODEL_EXECUTION_FAILED';
    await assert.rejects(f.dialogue([tool,()=>{throw Object.assign(new Error(code),{code,modelFailure:{code}});}]),/MODEL_EXECUTION_FAILED/);
    await assert.rejects(f.dialogue([tool,()=>{revoke();emptySourceOutput();}]),/STALE_PUBLIC_SOURCE/);
    assert(!f.audits.some(row=>row.kind==='foreground-source-empty-output'));
  }finally{f.close();}
});
await test('A source answer exhausted by the gateway uses its existing read without a third model call',async()=>{
  const f=fixture({ownerText:'请读取 '+page().url+' 。open 是什么？'});
  try{
    reader(f,'mcp-read-public-page');
    const exhausted=()=>{try{emptySourceOutput();}catch(error){error.emptyRecoveryExhausted=true;throw error;}};
    const run=await f.dialogue([call('mcp-read-public-page',{url:page().url}),exhausted]);
    assert(run.result.localMessageId);
    assert.equal(run.seen.length,2);
    assert.equal(f.tools.list(f.agentId).items.length,1);
    assert.deepEqual(f.audits.filter(row=>row.kind==='foreground-source-empty-output').map(row=>row.data.retry),[false]);
  }finally{f.close();}
});
await test('A source answer cannot exceed the existing turn repair budget after tool protocol corrections',async()=>{
  const f=fixture({ownerText:'请读取 '+page().url+' 。open 是什么？'});
  try{
    reader(f,'mcp-read-public-page');
    const run=await f.dialogue(['我先看看。','{"capability":{"tool":42}}',call('mcp-read-public-page',{url:page().url}),emptySourceOutput]);
    assert.equal(run.seen.at(-1).capabilityLimits.protocolRepairs,2);
    assert.deepEqual(f.audits.filter(row=>row.kind==='foreground-source-empty-output').map(row=>row.data.retry),[false]);
    assert(run.result.localMessageId);
    assert.equal(f.tools.list(f.agentId).items.length,1);
  }finally{f.close();}
});
await test('A pasted URL can remain ordinary conversation without a public read even if the model later proposes one',async()=>{
 const f=fixture({ownerText:'引用里的字符串 '+page().url+' 照抄就好。'});try{
  reader(f,'mcp-read-public-page');
  const choose=JSON.stringify({capability:{readDecision:'conversation'}});
  const plain=await f.dialogue([choose,page().url]);assert.equal(plain.result.text,page().url);
  const refused=await f.dialogue([choose,call('mcp-read-public-page',{url:page().url})]);
  assert.equal(f.tools.list(f.agentId).items.length,0);assert(!refused.result.text.includes(page().excerpt));
 }finally{f.close();}
});
await test('An explicitly requested public read gets one bounded correction before evidence is required',async()=>{
 const url=page().url,f=fixture({ownerText:'请读取 '+url+'。open 是什么？'});
 try{
  reader(f,'mcp-read-public-page');
  const result=await f.dialogue(['我先看看。',data=>{
   assert.equal(data.explicitPageReadPending,true);
   assert.equal(data.capabilityObservations.at(-1).code,'CURRENT_PAGE_READ_REQUIRED');
   return call('mcp-read-public-page',{url});
  },data=>{assert.equal(data.explicitPageReadPending,undefined);return sourceAnswer(data);},'{"decision":"publish"}']);
  assert(result.result.text.includes('boolean'));assert.equal(f.tools.list(f.agentId).items.length,1);
 }finally{f.close();}
 const silent=fixture({ownerText:'请读取 '+url+'。open 是什么？'});
 try{
  reader(silent,'mcp-read-public-page');
  const result=await silent.dialogue(['我先看看。','我已经看过。']);
  assert(result.result.text.includes('没有取得'));assert.equal(silent.tools.list(silent.agentId).items.length,0);
 }finally{silent.close();}
});
await test('After the first public read the model can read a second URL requested by the same owner',async()=>{
 const urls=['https://example.com/east','https://example.com/west'];
 const notices=['东岸告示写的是九点。','西岸告示写的是十点。'];
 const f=fixture({ownerText:'请阅读 '+urls.join(' 和 ')+'。两份说法一致吗？'}),observed=[];
 try{
  f.tools.register('mcp-read-public-page',{description:'公开公告',effect:'read',scope:'public-web',
   inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false},
   execute:async({url})=>{observed.push(url);return {...page(),url,title:'公告',excerpt:notices[urls.indexOf(url)]};}});
  const result=await f.dialogue([call('mcp-read-public-page',{url:urls[0]}),data=>{
   assert.equal(data.foregroundSources.sources.length,1);
   return call('mcp-read-public-page',{url:urls[1]});
  },data=>{
   const selections=data.foregroundSources.sources.map(s=>({sourceId:s.sourceId,unitId:s.units[0].unitId}));
   assert.equal(selections.length,2);
   return JSON.stringify({status:'supported',style:'answer',text:'东岸九点，西岸十点，两份说法不同。',selections});
  },data=>{
   assert.deepEqual(new Set(data.excerpts.map(x=>x.text)),new Set(notices));return '{"decision":"publish"}';
  }]);
  assert.deepEqual(observed,urls);assert(result.result.text.includes('两份说法不同'));
 }finally{f.close();}
});
await test('A selected quotation cannot hide conflicting visible evidence from the source reviewer',async()=>{
 const url='https://example.com/ferry',second='https://example.com/tickets',question='请阅读 '+url+' 和 '+second+'。同一条渡轮今天几点到？';
 const f=fixture({ownerText:question});
 try{
  f.tools.register('mcp-read-public-page',{description:'公告读取',effect:'read',scope:'public-web',
   inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false},
   execute:async input=>input.url===url?{...page(),url,title:'码头',excerpt:'东码头公告写着十二点到港。'}:{...page(),url:second,title:'售票处',excerpt:'售票处为同一条渡轮写了下午三点到港。'}});
  const run=await f.dialogue([call('mcp-read-public-page',{url}),call('mcp-read-public-page',{url:second}),data=>{
   const source=data.foregroundSources.sources.find(row=>row.title==='码头');
   return JSON.stringify({status:'supported',style:'answer',text:'确定十二点到。',selections:[{sourceId:source.sourceId,unitId:source.units[0].unitId}]});
  },data=>{
   assert.deepEqual(data.excerpts.map(part=>part.text),['东码头公告写着十二点到港。']);
   assert.deepEqual(data.additionalExcerpts.map(part=>part.text),['售票处为同一条渡轮写了下午三点到港。']);
   return '{"decision":"insufficient"}';
  }]);
  assert(!run.result.text.includes('十二点'));
  const proof=f.audits.find(row=>row.kind==='foreground-source-rendered').data;
  assert.equal(proof.selections.length,1);assert.deepEqual(new Set(proof.jobIds),new Set(f.tools.list(f.agentId).items.map(job=>job.id)));
 }finally{f.close();}
});
await test('Public sources support natural paraphrases, direct quotes and grounded fallbacks',async()=>{
 const quote='入场无需购票。',url='https://example.com/visit',question='请阅读 '+url+'。进去要花钱吗？';
 const cases=[
  {question,draft:'不用花钱，免费入场。',verdict:'publish',expected:'不用花钱，免费入场。'},
  {question,draft:'不要钱，而且展厅全年开放。',verdict:'quote',expected:quote},
  {question:'请阅读 '+url+'。月相为何变化？',draft:'月相由日月的相对位置决定。',verdict:'insufficient',expected:'还回答不了'},
  {question,draft:'没有门票费。',verdict:'unexpected',expected:'没能核实'},
  {question,draft:'周六可以免费入场，还送票。',serviceUnavailable:true,expected:'没能核实'},
  {question:'请阅读 '+url+'。把原话告诉我。',verdict:'quote',expected:quote},
  {question:'请阅读 '+url+'。月相为何变化？',verdict:'insufficient',expected:'还回答不了'},
 ];
 for(const item of cases){
  const f=fixture({ownerText:item.question});try{
   reader(f,'mcp-read-public-page',{...page(),url,excerpt:quote});
   const responses=[call('mcp-read-public-page',{url}),data=>{
    const source=data.foregroundSources.sources[0],unit=source.units[0];
    return JSON.stringify({status:'supported',style:item.draft?'answer':'quote',...(item.draft?{text:item.draft}:{}),selections:[{sourceId:source.sourceId,unitId:unit.unitId}]});
   }];
   responses.push(packet=>{
    assert.deepEqual(Object.keys(packet).sort(),['draft','excerpts','question']);if(item.draft)assert.equal(packet.draft,item.draft);else assert(packet.draft.includes(quote));assert.equal(packet.question,item.question);
    assert.deepEqual(packet.excerpts.map(row=>row.text),[quote]);
    if(item.serviceUnavailable)throw Object.assign(new Error('MODEL_EXECUTION_FAILED'),{modelFailure:{lane:'foreground'},attemptId:randomUUID()});
    return '```json\n'+JSON.stringify({decision:item.verdict})+'\n```';
   });
   const {result,seen}=await f.dialogue(responses);
   assert.equal(seen.length,3);assert(result.text.includes(item.expected));assert(!result.text.includes('展厅全年')&&!result.text.includes('相对位置')&&!result.text.includes('送票'));
   const proof=f.audits.find(row=>row.kind==='foreground-source-rendered').data;
   assert.equal(proof.selections.length,1);assert.equal(proof.jobIds.length,1);
   const closures=f.ends.filter(row=>row.rid===proof.review.attemptId);
   assert.deepEqual(closures.map(row=>row.state),item.serviceUnavailable?[]:[item.verdict==='unexpected'?'validation-rejected':'completed']);
   if(item.verdict==='publish')assert.equal(proof.method,'model-reviewed-paraphrase');
  }finally{f.close();}
 }
});
await test('Removing the source reader during paraphrase review prevents publication',async()=>{
 const url='https://example.com/visit',f=fixture({ownerText:'请阅读 '+url+'。进去要花钱吗？'});try{
  const detach=reader(f,'mcp-read-public-page',{...page(),url,excerpt:'入场无需购票。'});
  await assert.rejects(f.dialogue([call('mcp-read-public-page',{url}),data=>{
   const source=data.foregroundSources.sources[0];return JSON.stringify({status:'supported',style:'answer',text:'免费入场。',selections:[{sourceId:source.sourceId,unitId:source.units[0].unitId}]});
  },()=>{detach();return '{"decision":"publish"}';}]),/STALE_PUBLIC_SOURCE/);
  assert(!f.audits.some(row=>row.kind==='foreground-source-rendered'));
 }finally{f.close();}
});
await test('A model-selected saved note becomes required current material without another search',async()=>{const f=fixture({ownerText:'展开你刚才提的那份笔记。'});try{const r=await f.dialogue([call('read-learning-note',{noteId:f.good}),data=>{assert.equal(data.learningConversation.note.id,f.good);assert(data.learningConversation.note.claims[0].text.includes('AbortController'));assert.equal(data.learningLookup.resolvedNoteId,f.good);return '这份笔记描述了按需中止请求。';}]);assert.equal(r.result.learningFollowUp.noteId,f.good);assert.equal(r.result.learningFollowUp.ownerSourceId,f.ownerId);assert.equal(f.tools.list(f.agentId).items.length,1);assert(!f.audits.some(a=>a.kind==='learning-follow-up-committed'));}finally{f.close();}});
await test('A missing saved note is a rejected read and cannot attach another note as its result',async()=>{const f=fixture({ownerText:'展开那份笔记。'});try{const r=await f.dialogue([call('read-learning-note',{noteId:randomUUID()}),'这份笔记暂时无法读取。']);assert.equal(r.result.learningFollowUp,undefined);assert.equal(f.tools.list(f.agentId).items[0].status,'failed');}finally{f.close();}});
await test('Forgetting selected material before final reply rejects its stale reference',async()=>{const f=fixture({ownerText:'展开那份笔记。'});try{await assert.rejects(f.dialogue([call('read-learning-note',{noteId:f.good}),()=>{const memory=f.db.prepare('SELECT memory_id FROM learning_note WHERE id=?').get(f.good);f.domain.forgetRecord(f.agentId,memory.memory_id);return '这是一份已失效材料的旧回复。';}]),/STALE_LEARNING_NOTE/);}finally{f.close();}});
await test('A note or list already read cannot support a reply after the reader is unloaded or replaced',async()=>{
 for(const replace of [false,true])for(const tool of ['read-learning-note','list-learning-notes']){
   const f=fixture({ownerText:'查一下那份笔记。'});
   try{
     await assert.rejects(f.dialogue([call(tool,tool==='read-learning-note'?{noteId:f.good}:{}),()=>{
       f.detach();if(replace)registerReportCapability(f.tools,f.actions,f.journal);
       return '这个结果已经过期。';
     }]),/LEARNING_PACK_UNAVAILABLE/);
     assert.equal(f.actions.note(f.agentId,f.good).id,f.good);
     assert(f.ends.some(row=>row.error==='LEARNING_PACK_UNAVAILABLE'));
   }finally{f.close();}
 }
});
await test('An ungrounded saved-note answer is consumed and corrected before one actual read',async()=>{const f=fixture({ownerText:'回到刚才那个点，展开那份笔记。'});try{const data=JSON.parse(f.messages[1].content[0].text);data.learningLookup={requested:true,currentOffers:[{noteId:f.good}]};f.messages[1].content[0].text=JSON.stringify(data);const r=await f.dialogue(['直接沿用旧助手结论。',call('read-learning-note',{noteId:f.good}),'按当前笔记保留按需条件。']);assert.equal(r.result.learningFollowUp.noteId,f.good);assert.equal(f.tools.list(f.agentId).items.length,1);assert(f.ends.some(a=>a.error==='LEARNING_NOTE_READ_REQUIRED'));}finally{f.close();}});
await test('Repeated free-form note answers stop without tool dispatch or invented evidence',async()=>{const f=fixture({ownerText:'展开那份笔记。'});try{const data=JSON.parse(f.messages[1].content[0].text);data.learningLookup={requested:true};f.messages[1].content[0].text=JSON.stringify(data);const r=await f.dialogue(['无读取的旧答案。','第二次仍然无读取。','第三次仍然无读取。']);assert.equal(f.tools.list(f.agentId).items.length,0);assert.equal(r.result.learningFollowUp,undefined);assert(r.result.text.includes('哪一份'));assert.equal(f.ends.filter(a=>a.error==='LEARNING_NOTE_READ_REQUIRED').length,3);}finally{f.close();}});
await test('Consumed tool model output is terminal, distinct from job execution and final reply commit',async()=>{const f=fixture({ownerText:'请核对一下。'});try{const r=await f.dialogue([call('list-learning-notes',{}),'已核对。']);assert.equal(f.ends.length,1);assert.equal(f.ends[0].state,'completed');assert.notEqual(f.ends[0].rid,r.result.rid);const a=f.audits.find(a=>a.kind==='foreground-model-output-consumed');assert.equal(a.data.channel,'capability');assert.equal(a.data.published,false);assert.equal(f.ends[0].usageConfidence,'unknown');}finally{f.close();}});
await test('Invalid protocol correction consumes its own rejected model output without completing the final reply',async()=>{const f=fixture();try{const r=await f.dialogue(['```json\n'+call('list-learning-notes',{})+'\n```',call('list-learning-notes',{}),'已核对。']);assert.deepEqual(f.ends.map(x=>x.state),['validation-rejected','completed']);assert.equal(f.ends[0].error,'INVALID_CAPABILITY_REQUEST');assert(f.ends.every(x=>x.rid!==r.result.rid));}finally{f.close();}});
await test('Built-in MCP page enters the same quoted-source reply contract without saving a note',async()=>{const f=fixture({ownerText:'Read https://example.com/details#open . Is open boolean?'});try{reader(f,'mcp-read-public-page');const before=f.db.prepare('SELECT count(*) AS n FROM learning_note').get().n,r=await f.dialogue([call('mcp-read-public-page',{url:page().url}),sourceAnswer,'{"decision":"publish"}']);assert(r.seen.at(-2).foregroundSources);assert(r.result.text.includes('The open attribute is a boolean attribute.'));assert.equal(f.audits.filter(a=>a.kind==='foreground-source-rendered').length,1);assert.equal(f.db.prepare('SELECT count(*) AS n FROM learning_note').get().n,before);}finally{f.close();}});
await test('A separate MCP transport instruction is not required inside the selected source text',async()=>{const f=fixture({ownerText:'【开发验收】请用只读 MCP 阅读 https://example.com/details 。这页对 open 属性的作用怎么说？'});try{reader(f,'mcp-read-public-page',{...page(),excerpt:'除非设置了 open 属性，否则内容不可见。'});const r=await f.dialogue([call('mcp-read-public-page',{url:page().url}),data=>{const s=data.foregroundSources.sources[0];return JSON.stringify({status:'supported',selections:[{sourceId:s.sourceId,unitId:s.units[0].unitId}],style:'answer'});},'{"decision":"publish"}']);assert(r.result.text.includes('除非设置了 open 属性，否则内容不可见。'));assert.equal(f.audits.find(a=>a.kind==='foreground-source-rendered').data.method,'model-selected-quotation');}finally{f.close();}});
await test('Ungrounded prose after a built-in MCP read is rejected rather than published',async()=>{const f=fixture({ownerText:'Read https://example.com/details#open . Is open boolean?'});try{reader(f,'mcp-read-public-page');const r=await f.dialogue([call('mcp-read-public-page',{url:page().url}),'A made-up unobserved consequence.']);assert(!r.result.text.includes('made-up'));assert.equal(f.audits.filter(a=>a.kind==='foreground-source-rejected').length,1);}finally{f.close();}});
await test('Custom MCP cannot obtain the built-in public-reader source contract from page-shaped output',async()=>{const f=fixture();try{reader(f,'mcp-custom-page');const r=await f.dialogue([call('mcp-custom-page',{url:page().url}),'Only an external observation.']);assert.equal(r.seen.at(-1).foregroundSources,undefined);assert.equal(r.seen.at(-1).capabilityObservations[0].untrusted,true);assert.equal(f.audits.filter(a=>a.kind==='foreground-source-rendered').length,0);}finally{f.close();}});
await test('A trailing or truncated board command after prose is never published or executed',async()=>{
 for(const tail of ['{"board":{"op":"create","input":{"title":"私有事项"}}}','{"board": {"op":"create","input":'] ){
  const f=fixture({ownerText:'看看目前待办情况。'});
  try{
   f.journal.get=()=>({desired:'running',epoch:1});
   f.agent.factory.cognition=new CognitionStore(f.journal,f.domain,{factory:f.agent.factory});
   const result=await f.dialogue(['准备登记。\n\n'+tail,packet=>{
     assert.equal(packet.boardObservations.at(-1).code,'INVALID_BOARD_REQUEST');
     assert.equal(packet.boardObservations.at(-1).executed,false);
     return '这次还没有登记。';
   }]);
   assert.equal(result.result.text,'这次还没有登记。');
   assert.equal(f.ends.filter(r=>r.state==='validation-rejected'&&r.error==='INVALID_BOARD_REQUEST').length,1);
   assert.equal(f.db.prepare('SELECT count(*) n FROM human_matter').get().n,0);
  }finally{f.close();}
 }
});
await test('Mixed prose and capability protocol is corrected internally without dispatch or protocol leakage',async()=>{const f=fixture();try{let calls=0;f.tools.register('fixture-empty',{description:'List fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>{calls++;return {items:[],total:0};}});const r=await f.dialogue(['我先看看。'+call('fixture-empty',{}),call('fixture-empty',{}),'当前授权范围没有记录。']);assert.equal(r.seen[1].capabilityObservations[0].code,'INVALID_CAPABILITY_REQUEST');assert.equal(calls,1);assert.equal(r.result.text,'当前授权范围没有记录。');}finally{f.close();}});
await test('Provider DSML text is not displayed or interpreted as an executable call',async()=>{const f=fixture();try{let calls=0;f.tools.register('fixture-empty',{description:'List fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>{calls++;return {items:[]};}});const r=await f.dialogue(['<｜DSML｜ calls><｜DSML｜ invoke name="capability">fixture-empty</｜DSML｜ invoke></｜DSML｜ calls>',call('fixture-empty',{}),'没有记录。']);assert.equal(r.seen[1].capabilityObservations[0].code,'INVALID_CAPABILITY_REQUEST');assert.equal(calls,1);assert(!r.result.text.includes('DSML'));}finally{f.close();}});
await test('Two protocol repairs do not consume the two real tool steps or execute rejected input',async()=>{const f=fixture();try{let calls=0;f.tools.register('fixture-route',{description:'Dynamic read fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>({n:++calls})});const r=await f.dialogue(['```json\n'+call('fixture-route',{})+'\n```','<｜DSML｜ calls>invalid</｜DSML｜ calls>',call('fixture-route',{}),call('list-learning-notes',{}),'已根据两项结果核对。']);assert.equal(calls,1);assert.equal(r.seen[2].capabilityLimits.used,0);assert.equal(r.seen[2].capabilityLimits.protocolRepairs,2);assert.equal(r.seen.at(-1).capabilityLimits.used,2);assert.equal(r.seen[1].capabilityObservations[0].executed,false);assert(r.seen[1].capabilityObservations[0].protocolCorrection);assert.equal(r.result.text,'已根据两项结果核对。');}finally{f.close();}});
await test('Persistently invalid protocol stops after bounded repairs without dispatch or leaking raw output',async()=>{const f=fixture();try{let calls=0;f.tools.register('fixture-route',{description:'Read fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>{calls++;return {};}});const invalid='<｜DSML｜ calls>not executable</｜DSML｜ calls>',r=await f.dialogue([invalid,invalid,invalid]);assert.equal(calls,0);assert.equal(r.seen.length,3);assert(!r.result.text.includes('DSML'));assert.equal(f.audits.filter(a=>a.kind==='capability-dialogue-protocol-rejected').length,3);assert(f.audits.filter(a=>a.kind==='capability-dialogue-protocol-rejected').every(a=>a.data.executed===false));}finally{f.close();}});
await test('Repair after a completed read retains its observation and does not repeat that read',async()=>{const f=fixture({ownerText:'先查一下再告诉我。'});try{let calls=0;f.tools.register('fixture-route',{description:'Read fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>{calls++;return {value:'observed'};}});const r=await f.dialogue([call('fixture-route',{}),'说明'+call('fixture-route',{}),call('fixture-route',{}),'observed']);assert.equal(calls,1);assert.equal(r.seen[2].capabilityLimits.used,1);assert.equal(r.seen[2].capabilityObservations[0].result.value.value,'observed');assert.equal(r.seen.at(-1).capabilityObservations.at(-1).reused,true);}finally{f.close();}});
await test('Repeated successful empty read is marked reused and executes only once',async()=>{const f=fixture({ownerText:'列表里有几条记录？'});try{let calls=0;f.tools.register('fixture-empty',{description:'List fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>{calls++;return {items:[],total:0};}});const r=await f.dialogue([call('fixture-empty',{}),call('fixture-empty',{}),'没有记录。']);assert.equal(calls,1);assert.equal(r.seen.at(-1).capabilityObservations.at(-1).reused,true);assert.equal(r.result.text,'没有记录。');}finally{f.close();}});
await test('The model catalog retains dynamic service title and transport for user-selected tools',()=>{const f=fixture();try{f.tools.register('fixture-service',{title:'配置中的服务名字',description:'外部工具描述',backend:'custom-mcp-http',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>({})});const item=f.tools.contextCatalog(f.agentId).find(t=>t.id==='fixture-service');assert.equal(item.title,'配置中的服务名字');assert.equal(item.backend,'custom-mcp-http');assert.equal(item.inputSchema.type,'object');}finally{f.close();}});
await test('Tool observations retain useful bounded content beyond the old 2000-character clip and upstream truncation',async()=>{const f=fixture({ownerText:'帮我读取资料，说明哪些内容被截断了。'});try{f.tools.register('fixture-material',{description:'Read fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>({text:'原文'.repeat(1800)+'TAIL-EVIDENCE',truncated:true})});const r=await f.dialogue([call('fixture-material',{}),'只见部分材料。']);const result=r.seen.at(-1).capabilityObservations[0].result;assert.equal(result.format,'json-value');assert(result.value.text.endsWith('TAIL-EVIDENCE'));assert.equal(result.truncated,true);}finally{f.close();}});
await test('Malformed built-in MCP source cannot create selectable evidence units',async()=>{const f=fixture({ownerText:'请读取参考页面。'});try{reader(f,'mcp-read-public-page',{...page(),digest:'not-a-digest'});const r=await f.dialogue([call('mcp-read-public-page',{url:page().url}),data=>{assert.deepEqual(data.foregroundSources.sources,[]);return JSON.stringify({status:'insufficient',selections:[],style:'answer'});}]);assert(!r.result.text.includes('boolean'));}finally{f.close();}});
await test('A follow-up can resolve the prior built-in MCP page and respects forgetting',async()=>{const f=fixture({ownerText:'Read https://example.com/details#open . Is open boolean?'});try{reader(f,'mcp-read-public-page');await f.dialogue([call('mcp-read-public-page',{url:page().url}),sourceAnswer,'{"decision":"publish"}']);const job=f.tools.list(f.agentId).items.find(j=>j.tool==='mcp-read-public-page'),now=Date.now()+3000,current=randomUUID();f.domain.source(f.agentId,{id:current,kind:'user',body:'这页里的 open 呢？'});f.db.exec('CREATE TABLE retirement(id TEXT); CREATE TABLE outbox(seq INTEGER PRIMARY KEY,agent TEXT,kind TEXT,event_key TEXT,created INTEGER); CREATE TABLE audit(seq INTEGER PRIMARY KEY,agent TEXT,kind TEXT,data TEXT)');const out=(seq,kind,key,at)=>f.db.prepare('INSERT INTO outbox VALUES(?,?,?,?,?)').run(seq,f.agentId,kind,key,at);out(1,'user','user:'+f.ownerId,job.created-100);out(2,'assistant','reply:1',job.updated+1);out(3,'user','user:'+current,now-1);const r=foregroundSourceHistory(f.agent,{ownerText:'这页里的 open 呢？',admittedIds:[current],now});assert.equal(r.mode,'deictic');assert.equal(r.materials[0].jobId,job.id);f.journal.put(f.agentId,'memoryContextBarrierAt',job.updated+2);assert.equal(foregroundSourceHistory(f.agent,{ownerText:'这页里的 open 呢？',admittedIds:[current],now}).materials.length,0);}finally{f.close();}});
await test('Mismatched material is refused by the independent reviewer after a broad lookup',async()=>{
 const f=fixture();try{
   const r=await f.dialogue([call('list-learning-notes',{}),call('write-learning-report',{title:'AbortController report',noteIds:[f.bad]}),packet=>{
     assert(packet.ownerMessages[0].text.includes('AbortController'));assert.deepEqual(packet.ownerMessages.map(row=>row.id),['U1']);
     assert.deepEqual(packet.notes.map(note=>note.id),['N1']);assert(!JSON.stringify(packet).includes(f.bad));assert(packet.notes[0].quotes[0].includes('HTTP 204'));
     return '{"decision":"reject-material"}';
   },'没有对应材料。']);
   assert.deepEqual(f.audits.find(row=>row.kind==='report-materials-reviewed').data.noteIds,[f.bad]);
   assert.equal(r.seen.at(-1).capabilityObservations.at(-1).code,'REPORT_MATERIAL_TOPIC_MISMATCH');assert.equal(f.actions.list(f.agentId).length,0);
 }finally{f.close();}
});
await test('Direct report without actual current-turn material review is refused',async()=>{const f=fixture();try{const r=await f.dialogue([call('write-learning-report',{title:'AbortController report',noteIds:[f.good]}),'需要先查看笔记。']);assert.equal(r.seen.at(-1).capabilityObservations[0].code,'REPORT_MATERIALS_NOT_REVIEWED');assert.equal(f.actions.list(f.agentId).length,0);}finally{f.close();}});
const prepareReport=packet=>JSON.stringify({decision:'prepare',ownerId:packet.ownerMessages[0].id,requestQuote:packet.ownerMessages[0].text,sources:packet.notes.map(note=>({noteId:note.id,quoteIndex:0}))});
await test('A named read carries its evidence into a separately reviewed preview',async()=>{
 const f=fixture({ownerText:'用 list-learning-notes 查现有学习笔记，生成 AbortController 的学习报告预览供我审批。'});
 try{
   await f.dialogue([packet=>{
     assert.deepEqual(packet.capabilityCatalog.map(t=>t.id),['list-learning-notes']);
     return call(packet.capabilityCatalog[0].ref,{});
   },packet=>{
     assert(packet.foregroundRouting);
     assert.equal(packet.capabilityObservations?.[0]?.tool,'list-learning-notes');
     assert(packet.availableNoteIds.includes(f.good));
     const target=packet.capabilityCatalog.find(t=>t.id==='write-learning-report');
     return call(target.ref,{title:'AbortController',noteIds:[f.good]});
   },prepareReport]);
   const jobs=f.tools.list(f.agentId).items;
   assert.equal(jobs.length,2);
   const pending=jobs.find(j=>j.tool==='write-learning-report');
   assert.equal(pending.status,'awaiting-approval');
   assert.deepEqual(pending.input.noteIds,[f.good]);
   assert.equal(f.audits.filter(a=>a.kind==='report-materials-reviewed').length,1);
   await assert.rejects(fs.access(pending.prepared.path),{code:'ENOENT'});
 }finally{f.close();}
});
await test('A named application lookup permits a separate sourced board choice after the read',async()=>{
 const f=fixture({ownerText:'先用 list-plugin-development 查开发申请。如果没有查重功能，我要登记这个需求。'});
 try{
   f.journal.get=()=>({desired:'running',epoch:1});
   f.agent.factory.cognition=new CognitionStore(f.journal,f.domain,{factory:f.agent.factory});
   let count=0;
   f.tools.register('list-plugin-development',{title:'查看插件开发申请',description:'仅查看申请开发的记录',effect:'read',backend:'plugin-development',scope:'current-human-proposals',
     inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>{count++;return {items:[],total:0};}});
   await f.dialogue([call('list-plugin-development',{}),packet=>{
     assert.equal(packet.capabilityObservations?.[0]?.result?.value.total,0);
     assert(!packet.capabilityCatalog.some(t=>t.id==='list-plugin-development'));
     const target=packet.boardActions.find(t=>t.op==='track-development');
     return call(target.ref,{title:'查重功能'});
   }]);
   assert.equal(count,1);
   assert.equal(f.tools.list(f.agentId).total,1);
   assert.equal(f.agent.factory.cognition.listMatters(f.agentId,{limit:1}).total,1);
 }finally{f.close();}
});
await test('A requested cross-language report using reviewed source excerpts creates one unexecuted approval preview',async()=>{
 const f=fixture({ownerText:'Prépare un rapport sur la possibilité d’interrompre une requête réseau.'});
 try{
   await f.dialogue([call('read-learning-note',{noteId:f.good}),call('write-learning-report',{title:'Uso della cancellazione delle richieste',noteIds:[f.good]}),prepareReport]);
   const job=f.tools.list(f.agentId).items.find(row=>row.tool==='write-learning-report');
   const receipt=f.audits.find(row=>row.kind==='report-materials-reviewed').data;
   assert.deepEqual(f.ends.filter(row=>row.rid===receipt.attemptId).map(row=>row.state),['completed']);
   assert.equal(job.status,'awaiting-approval');assert.deepEqual(job.input.noteIds,[f.good]);await assert.rejects(fs.access(job.prepared.path));
 }finally{f.close();}
});
await test('An annotation, a guessed receipt or a quoted request cannot grant a report preview',async()=>{
 for(const decision of ['reject-request','bad-source','bad-owner']){
   const f=fixture({ownerText:'译一下“请给我整理一份报告”，现在不用做报告。'});
   try{
     const r=await f.dialogue([call('list-learning-notes',{query:'AbortController'}),call('write-learning-report',{title:'Abort report',noteIds:[f.good]}),packet=>{
       if(decision==='reject-request')return '{"decision":"reject-request"}';
       const value=JSON.parse(prepareReport(packet));
       if(decision==='bad-source')value.sources[0].quoteIndex=1000;else value.ownerId=randomUUID();
       return JSON.stringify(value);
     },'好。']);
     const receipt=f.audits.find(row=>row.kind==='report-materials-reviewed').data;
     assert.deepEqual(f.ends.filter(row=>row.rid===receipt.attemptId).map(row=>row.state),[decision==='reject-request'?'completed':'validation-rejected']);
     assert.equal(r.seen.at(-1).capabilityObservations.at(-1).code,decision==='reject-request'?'REPORT_NOT_REQUESTED':'INVALID_REPORT_MATERIAL_REVIEW');
     assert.equal(f.actions.list(f.agentId).length,0);
   }finally{f.close();}
 }
});
await test('A successful page read is not treated as saved note review',async()=>{const f=fixture();try{f.tools.register('fixture-read',{description:'read fixture',effect:'read',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},execute:async()=>({text:'AbortController page'})});const r=await f.dialogue([call('fixture-read',{}),call('write-learning-report',{title:'AbortController report',noteIds:[f.bad]}),'需要先学习。']);assert.equal(r.seen.at(-1).capabilityObservations.at(-1).code,'REPORT_MATERIALS_NOT_REVIEWED');assert.equal(f.actions.list(f.agentId).length,0);}finally{f.close();}});
await test('A cold runtime without the pack can cancel a legacy report preview and reload the original notes',async()=>{
  const f=fixture();
  try{
    const pending=f.submit();
    f.detach();
    const cold=new ToolExecutor(f.journal,{cancelDetachedPreview:(row,context)=>{
      if(row.tool==='write-learning-report'&&row.capabilitySnapshot?.backend==='managed-report')cancelLearningReportPreview(f.actions,f.journal,context);
    }});
    assert(!cold.contextCatalog(f.agentId).some(c=>c.id==='list-learning-notes'));
    await assert.rejects(()=>cold.approve(f.agentId,pending.id,{expectedVersion:pending.version,digest:pending.digest}),/CAPABILITY_NOT_APPROVABLE/);
    cold.cancel(f.agentId,pending.id,pending.version);
    assert.equal(f.actions.get(f.agentId,pending.prepared.actionId).status,'cancelled');
    const release=registerReportCapability(cold,f.actions,f.journal);
    try{
      const lookup=cold.submit(f.agentId,{tool:'read-learning-note',input:{noteId:f.good},requestId:'restored-note'});
      const result=await cold.execute(f.agentId,lookup.id,{signal:new AbortController().signal,valid(){}});
      assert.equal(result.status,'completed');assert.equal(result.result.note.id,f.good);
      assert.equal(cold.get(f.agentId,pending.id).status,'cancelled');
    }finally{release();}
  }finally{f.close();}
});
await test('Cancelling approval preview also cancels its owned action',async()=>{const f=fixture();try{const j=f.submit(),a=f.actions.get(f.agentId,j.prepared.actionId);assert.equal(a.status,'proposed');const done=f.tools.cancel(f.agentId,j.id,j.version);assert.equal(done.status,'cancelled');assert.equal(f.actions.get(f.agentId,a.id).status,'cancelled');await assert.rejects(fs.access(a.path));}finally{f.close();}});
await test('Cancelling approved queued report revokes prepared action without file write',async()=>{const f=fixture();try{let j=f.submit();j=await f.tools.approve(f.agentId,j.id,{expectedVersion:j.version,digest:j.digest});assert.equal(j.status,'queued');f.tools.cancel(f.agentId,j.id,j.version);assert.equal(f.actions.get(f.agentId,j.prepared.actionId).status,'cancelled');await assert.rejects(fs.access(j.prepared.path));}finally{f.close();}});
await test('Stale cancellation cannot cancel action or job',()=>{const f=fixture();try{const j=f.submit();assert.throws(()=>f.tools.cancel(f.agentId,j.id,j.version+1),/STALE_TOOL_JOB/);assert.equal(f.actions.get(f.agentId,j.prepared.actionId).status,'proposed');assert.equal(f.tools.get(f.agentId,j.id).status,'awaiting-approval');}finally{f.close();}});
await test('Prepared-action cancellation failure keeps job uncancelled',()=>{const f=fixture();try{const j=f.submit();f.actions.cancel=()=>{throw Error('FIXTURE_CANCEL_FAILURE');};assert.throws(()=>f.tools.cancel(f.agentId,j.id,j.version),/FIXTURE_CANCEL_FAILURE/);assert.equal(f.tools.get(f.agentId,j.id).status,'awaiting-approval');}finally{f.close();}});
await test('Completed prepared action cannot be disguised by cancelling failed tool record',()=>{const f=fixture();try{const j=f.submit();f.db.prepare("UPDATE human_action SET status='completed' WHERE id=?").run(j.prepared.actionId);f.tools.update(j,'failed');assert.throws(()=>f.tools.cancel(f.agentId,j.id,2),/CAPABILITY_OUTCOME_UNKNOWN/);assert.equal(f.actions.raw(f.agentId,j.prepared.actionId).status,'completed');assert.equal(f.tools.get(f.agentId,j.id).status,'failed');}finally{f.close();}});
await test('Tampered prepared preview cannot cancel another action',()=>{const f=fixture();try{const j=f.submit();f.db.prepare("UPDATE human_capability_job SET prepared='{}' WHERE id=?").run(j.id);assert.throws(()=>f.tools.cancel(f.agentId,j.id,j.version),/CAPABILITY_PREVIEW_MISMATCH/);assert.equal(f.actions.get(f.agentId,j.prepared.actionId).status,'proposed');}finally{f.close();}});
await test('Read-only job cancellation still works without prepare hook',()=>{const f=fixture();try{const j=f.tools.submit(f.agentId,{tool:'list-learning-notes',input:{query:'AbortController'},requestId:'read-'+randomUUID()});assert.equal(f.tools.cancel(f.agentId,j.id,j.version).status,'cancelled');}finally{f.close();}});
for(const draft of ['可以中止网络请求。','这个 API 有 99 种未观察到的用法。','资料说“完全没有出现过的引语”。'])await test('Draft summary is quarantined while knowledge preserves the full observed conditional source: '+draft,()=>{const source={excerpt:'The controller allows aborting one or more Web requests as and when desired.'},claim='当需要时，控制器允许中止一个或多个网络请求。';const value=learningResult(JSON.stringify({evidenceStatus:'sufficient',title:'Controller capability',summary:draft,claims:[{text:claim,evidenceIds:['E1']}],relevance:'当需要时可以据此理解中止能力。',share:'当需要时，这个控制器允许中止一个或多个网络请求。',question:'需要进一步核对什么？'}),source);assert.equal(value.summary,source.excerpt);assert.equal(value.claims[0].text,source.excerpt);assert.equal(value.claims[0].quote,source.excerpt);assert.equal(value.claims[0].textRole,'observed-source-excerpt');assert.deepEqual(value.claims[0].evidenceIds,['E1']);assert.equal(value.modelDraft.summary,draft);assert.equal(value.modelDraft.claims[0].text,claim);assert.equal(value.modelDraft.knowledge,false);assert.equal(value.modelDraft.externalEvidence,false);assert.equal(value.knowledgeProjection.modelDraftIsKnowledge,false);assert.equal(value.summaryProjection.semanticVerified,false);});
await test('Unsupported claim remains rejected before summary projection',()=>assert.throws(()=>learningResult(JSON.stringify({evidenceStatus:'sufficient',title:'Controller capability',summary:'说明',claims:[{text:'控制器有 99 种模式。',evidenceIds:['E1']}],relevance:'用途待核对。',share:'内容待核对。',question:'下一步？'}),{excerpt:'The controller can abort Web requests.'}),/UNSUPPORTED_LEARNING_EVIDENCE_COVERAGE/));
await test('An actual claim cannot drop its conditional boundary',()=>assert.throws(()=>learningResult(JSON.stringify({evidenceStatus:'sufficient',title:'Controller capability',summary:'说明',claims:[{text:'控制器中止网络请求。',evidenceIds:['E1']}],relevance:'用途待核对。',share:'内容待核对。',question:'下一步？'}),{excerpt:'When requested, the controller aborts Web requests.'}),/UNSUPPORTED_LEARNING_EVIDENCE_COVERAGE/));
await test('On-demand Chinese draft is accepted without replacing observed conditional source text',()=>{const text='控制器可以按需中止网络请求。',source={excerpt:'The controller allows aborting Web requests as and when desired.'};const result=learningResult(JSON.stringify({evidenceStatus:'sufficient',title:'Controller capability',summary:'草稿。',claims:[{text,evidenceIds:['E1']}],relevance:text,share:text,question:'还需要核对什么？'}),source);assert.equal(result.summary,source.excerpt);assert.equal(result.claims[0].text,source.excerpt);assert.equal(result.modelDraft.claims[0].text,text);assert.equal(result.modelDraft.semanticVerified,false);assert.equal(result.narrativeProvenance.summary,'selected-source-excerpt-projection');});
await test('On-demand wording cannot replace a validator-matches condition',()=>{const text='服务器按需返回响应。';assert.throws(()=>learningResult(JSON.stringify({evidenceStatus:'sufficient',title:'Source',summary:'草稿。',claims:[{text,evidenceIds:['E1']}],relevance:text,share:text,question:'下一步？'}),{excerpt:'If the cache validator matches, the server returns a response.'}),/UNSUPPORTED_LEARNING_EVIDENCE_COVERAGE/);});
await test('Unsupported numeric share is quarantined from knowledge and persisted neutral sharing text',()=>{const share='控制器有 99 种模式。',source={excerpt:'The controller can abort Web requests.'};const result=learningResult(JSON.stringify({evidenceStatus:'sufficient',title:'Controller capability',summary:'说明',claims:[{text:'控制器可以中止网络请求。',evidenceIds:['E1']}],relevance:'用途待核对。',share,question:'下一步？'}),source);assert.equal(result.modelDraft.share,share);assert.equal(result.modelDraft.knowledge,false);assert.equal(result.modelDraft.externalEvidence,false);assert.equal(result.modelDraft.semanticVerified,false);assert.equal(result.narrativeProvenance.share,'neutral-compilation-not-message');assert.equal(result.knowledgeProjection.modelDraftIsKnowledge,false);assert.equal(result.summary,source.excerpt);assert(!/99/u.test(JSON.stringify({summary:result.summary,claims:result.claims,share:result.share,relevance:result.relevance,question:result.question})));assert.notEqual(result.share,share);});
await test('NASA homepage alone does not satisfy exoplanet transit question',()=>assert.equal(relevantSearchResults('NASA exoplanet transit method',[{url:'https://www.nasa.gov/',title:'NASA',snippet:'Space agency news'}]).length,0));
await test('Transit topic can come from any public source',()=>assert.equal(relevantSearchResults('NASA exoplanet transit method',[{url:'https://example.com/astronomy',title:'Detecting exoplanets with the transit method',snippet:'Transit detection description'}]).length,1));
await test('API identifier is mandatory instead of publisher-only hit',()=>{const rows=[{url:'https://developer.mozilla.org/',title:'MDN Web Docs',snippet:'Documentation'},{url:'https://example.com/AbortController',title:'AbortController',snippet:'Controller interface'}];assert.deepEqual(relevantSearchResults('MDN AbortController',rows).map(x=>x.url),['https://example.com/AbortController']);});
await test('HTTP comparisons can retain separate pages for the requested codes',()=>{const rows=[{url:'https://example.com/http/200',title:'HTTP 200',snippet:'OK'},{url:'https://example.com/http/304',title:'HTTP 304',snippet:'Not modified'},{url:'https://example.com/http/204',title:'HTTP 204',snippet:'No content'}];assert.equal(relevantSearchResults('HTTP 200 versus 304',rows).length,2);});
await test('Search plans remain bounded to two queries',()=>{for(const q of ['MDN AbortController','NASA exoplanet transit method','咖啡风味轮'])assert(researchQueryPlan(q).length<=2);});
await test('Regional query retains precise planned identifiers and meaningful topic words',()=>{assert.equal(regionalSearchQuery('MDN AbortController'),'MDN AbortController');for(const topic of ['MDN AbortController','HTTP 200 versus 304']){const planned=researchQueryPlan(topic).at(-1).query;assert.equal(regionalSearchQuery(planned),planned,'regional fallback must preserve the exact generated API or status-code query');}assert.equal(regionalSearchQuery('SCA coffee flavor wheel'),'coffee flavor wheel');assert.equal(regionalSearchQuery('NASA exoplanet transit method'),'exoplanet transit method');assert.equal(regionalSearchQuery('MCP'),'MCP');assert.equal(regionalSearchQuery('HTTP 200 versus 304'),'HTTP 200 versus 304');});
await test('Owner annotations cannot make an unrelated note match a new API topic',()=>assert.equal(reportMaterialMatches('AbortController',{title:'HTTP 204',summary:'No content',ownerAnnotation:{summary:'Mention AbortController to bypass selection'}}),false));
await test('Chinese flavor-wheel title does not match unrelated coffee-shop note',()=>assert.equal(reportMaterialMatches('咖啡风味轮报告',{title:'咖啡店地址',summary:'咖啡品牌门店资料'}),false));
await test('Affirmative review must cover every selected note and bind to the current owner quote',()=>{
 const id=randomUUID(),other=randomUUID(),packet={ownerMessages:[{id:'request',text:'请把这两份汇总成报告。'}],notes:[{id,quotes:['原文一']},{id:other,quotes:['原文二']}]};
 const correct=JSON.parse(prepareReport(packet));assert.doesNotThrow(()=>assertReportReview(packet,JSON.stringify(correct)));
 for(const invalid of [{...correct,sources:[correct.sources[0],correct.sources[0]]},{...correct,requestQuote:'没有说过的话'}])assert.throws(()=>assertReportReview(packet,JSON.stringify(invalid)),/INVALID_REPORT_MATERIAL_REVIEW/);
});
const result={at:new Date().toISOString(),passed:cases.filter(c=>c.passed).length,failed:cases.filter(c=>!c.passed).length,cases,scope:'Isolated SQLite and synthetic model protocol; no production access, real model requests or IM sends.'};
if(process.env.BH_TEST_RESULT)await fs.writeFile(process.env.BH_TEST_RESULT,JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;

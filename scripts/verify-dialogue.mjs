import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {DialogueState,dialogueFrame,nativeDialogueMessages,leakedDialogueHeader} from '../plugins/become-human/dialogue-frame.mjs';
import {choiceDialogueRequest as rawChoiceDialogueRequest} from '../plugins/become-human/choice-dialogue.mjs';
import {contextMessages,baseContextSystem,personaPolicy,contextPolicy} from '../plugins/become-human/context.mjs';
import {workProgressPolicy} from '../plugins/become-human/work-observation.mjs';
import {attachCurrentImages,imageContentCount} from '../plugins/become-human/multimodal.mjs';
import {RollingDialogueSummary} from '../plugins/become-human/dialogue-summary.mjs';
import {ownerCommand} from '../plugins/become-human/owner-commands.mjs';
import {ownerTurnPlan} from '../plugins/become-human/owner-turns.mjs';
import {adjacentDialogue} from '../plugins/become-human/dialogue-history.mjs';
import {expressionSkills,expressionStatus} from '../plugins/become-human/expression.mjs';
import {SkillStore} from '../plugins/become-human/skill-store.mjs';
import {Context} from '@deepseek-ai/cordis';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import {reviewMessages,validateReview,reviewReplyUnits,onlyRedundantAside} from '../plugins/become-human/conversation-review.mjs';

// Synthetic reviewer receipts test control flow; their assessment is not a semantic quality verdict.
const serialize=value=>JSON.stringify(value&&typeof value==='object'&&Array.isArray(value.issues)&&['accept','revise'].includes(value.decision)?{assessment:'Synthetic reviewer fixture; only protocol and lifecycle behavior are under test.',...value}:value);
// Supply explicit synthetic unit receipts to existing model stubs. No actual
// reviewer judgment is inferred by these protocol/lifecycle fixtures.
const choiceDialogueRequest=request=>rawChoiceDialogueRequest(async(...args)=>{
 const result=await request(...args),options=args[2];if(options.purpose!=='conversation-review')return result;
 let value;try{value=JSON.parse(result.text);}catch{return result;}
 if(!value?.assessment||!Array.isArray(value.issues)||Object.hasOwn(value,'unitChecks'))return result;
 const packet=JSON.parse(options.messages[1].content[0].text);return {...result,text:JSON.stringify({...value,unitChecks:packet.replyUnits.map(unit=>({id:unit.id,purpose:'answer',basis:'Synthetic per-unit receipt, not a semantic test result.'}))})};
});
const tests=[],test=async(name,fn)=>{let f;try{f=fixture();await fn(f);tests.push({name,passed:true});}catch(error){tests.push({name,passed:false,error:error.stack});}finally{f?.db.close();}};
function fixture(){
 const db=new DatabaseSync(':memory:'),values=new Map(),audits=[],ends=[],id=randomUUID(),events=[];
 db.exec('CREATE TABLE outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,agent TEXT,kind TEXT,text TEXT,created INTEGER,event_key TEXT);CREATE TABLE autonomy_task(id TEXT,agent TEXT,kind TEXT,status TEXT,updated INTEGER,created INTEGER);CREATE TABLE reminder(id TEXT,agent TEXT,status TEXT,due_at INTEGER)');
 const journal={db,assertAdmitted(){},value(agent,key,fallback){return values.get(agent+':'+key)??fallback;},put(agent,key,value){values.set(agent+':'+key,value);},audit(...args){audits.push(args);},endAttempt(...args){ends.push(args);}};
 const domain=new DomainMemory(journal),name='角色-'+randomUUID().slice(0,6),ownerName='用户-'+randomUUID().slice(0,6);
 journal.put(id,'personaState',{version:1,core:'由配置定义的动态人物'});journal.put(id,'humanProfile',{name,ownerName,role:'自定义角色',interests:'由配置决定'});
 const persona=()=>({...domain.persona(id),profile:journal.value(id,'humanProfile',{})}),state=new DialogueState(journal,domain);let scope='normal',scored=0;
 const agent={id,desired:()=>({desired:'running',epoch:1}),session:{snapshotEvents:()=>events},factory:{journal,domain,dialogueState:state,conversationSummary:{scope:()=>scope},relationship:{settings:()=>({enabled:true}),context:()=>({enabled:true,metrics:{affection:40,intimacy:20,trust:50},recentDecisions:[]}),validateDecision(_id,value){scored++;return value;}},autonomy:{settings:()=>({timeZoneOffsetMinutes:0,contactCooldownMs:0}),quiet:()=>false}}};
 const owner=text=>{const messageId=randomUUID();domain.source(id,{id:messageId,body:text});return {id:messageId,role:'user',content:[{type:'text',text}]};};
 const past=(text,inputIds=[])=>{const messageId=randomUUID();db.prepare('INSERT INTO outbox(agent,kind,text,created,event_key) VALUES(?,?,?,?,?)').run(id,'assistant',text,Date.now(),'assistant:'+messageId);journal.put(id,'dialogue-origin:'+messageId,{inputIds,lane:inputIds.length?'foreground':'autonomous'});return {id:messageId,role:'assistant',text,time:Date.now(),dialogueTurnId:'reply:'+messageId};};
 const row=message=>({id:message.id,role:'user',text:message.content[0].text,time:Date.now(),dialogueTurnId:'reply:fixture'});
 const payload=(input,history=[])=>({persona:persona(),input,history,domain:{}});
 const messages=(data)=>contextMessages(agent,'foreground','按本轮配置交流。',data);
 return {db,journal,domain,state,agent,id,owner,past,row,payload,messages,audits,ends,persona,values,setScope:value=>{scope=value;},scored:()=>scored};
}
await test('Ordinary messages in all languages share the same quiet-period batching',f=>{
 const now=Date.now();
 for(const text of ['先这样','说完了。','你说吧','可以回复了！','I am done.','話していいよ。']){
   const message=f.owner(text);
   f.agent.inbox={nextTurn:[message],nextStep:[]};
   f.agent.session.snapshotEvents=()=>[{type:'agent/inbox/spliced',time:now,data:{inserted:[message]}}];
   const plan=ownerTurnPlan(f.agent,now);
   assert.equal(plan.command,false);assert.equal(plan.dueAt,now+4000);
 }
 const path=f.owner('/usr/share');f.agent.inbox={nextTurn:[path],nextStep:[]};
 assert.equal(ownerTurnPlan(f.agent,now).command,false);
 const command=f.owner('/reminders');f.agent.inbox={nextTurn:[command],nextStep:[]};
 assert.equal(ownerTurnPlan(f.agent,now).dueAt,now);
});
await test('The same adjacent turn is available in every language without broadening automatic memory search',f=>{
 const time=Date.now()-3000,previous=f.owner('那份画稿里有一个海岛。'),answer=f.past('我看到了你说的海岛。',[previous.id]);
 const history=[{...f.row(previous),dialogueTurnId:answer.dialogueTurnId},answer];
 for(const text of ['刚才那个呢？','Lequel exactement ?','换个话题，说说太阳。']){
   const current=f.owner(text);
   f.agent.session.snapshotEvents=()=>[{type:'user/message',time,data:previous},{type:'assistant/message',time:time+1,data:{message:{id:answer.id,content:[{type:'text',text:answer.text}]}}},{type:'user/message',time:time+2,data:current}];
   const request=f.messages(f.payload([current],history)),packet=JSON.parse(request[1].content[0].text);
   assert.equal(request.memoryAccess.query,text);assert.deepEqual(request.contextReport.retrievalHintOwnerSourceIds,[]);
   assert.equal(packet.conversationAdjacency.lastAssistantMessageId,answer.id);
 }
});
await test('calendar questions and corrected batches use the normal conversation lane',async f=>{
 const first=f.owner('今天星期几？'),last=f.owner('等一下，我是想问明天，明天星期几？');
 f.agent.inbox={nextTurn:[first,last],nextStep:[]};
 const now=Date.UTC(2026,10,24,12),plan=ownerTurnPlan(f.agent,now);
 assert.equal(ownerCommand(f.agent,[first],480),null);
 assert.equal(plan.command,false);assert.deepEqual(plan.messages,[first,last]);
 assert.equal(ownerCommand(f.agent,plan.messages,480),null);
 let calls=0;
 const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   const packet=JSON.parse(options.messages[1].content[0].text);
   assert.deepEqual(packet.input.map(m=>m.id),[first.id,last.id]);calls++;return {rid:randomUUID(),text:'{"reply":"你问的是明天。"}'};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[first.id,last.id],messages:f.messages(f.payload(plan.messages))});
 assert.equal(result.text,'你问的是明天。');assert.equal(calls,1);
});
await test('the ordinary reply can propose quoted owner preferences from this batch only',async f=>{
 const current=f.owner('比起跑步，我更爱攀岩。'),old=f.owner('陶艺是我的心头好。');
 const candidate={sourceId:current.id,quote:current.content[0].text,value:'攀岩',polarity:'like'};
 const preferences=[candidate,{...candidate,sourceId:old.id,quote:old.content[0].text,value:'陶艺'},{...candidate,value:'骑马'},{...candidate,quote:'我超爱攀岩。'}];
 let calls=0;const answer=await rawChoiceDialogueRequest(async()=>{calls++;return {rid:randomUUID(),text:JSON.stringify({reply:'攀岩最吸引你的是哪一点？',preferences})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[current.id],messages:f.messages(f.payload([current],[f.row(old)]))});
 assert.deepEqual(answer.preferenceReadings,[candidate]);assert.equal(calls,1);assert(!answer.text.includes('sourceId'));
});
await test('an accepted plain-text reply uses its existing structured review for owner preference extraction',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('版画拓印一直是我的心头好。你呢？'),candidate={sourceId:input.id,value:'版画拓印',quote:'版画拓印一直是我的心头好。',polarity:'like'},calls=[];
 const result=await choiceDialogueRequest(async(_agent,_signal,o)=>{
   calls.push(o.purpose??'foreground');
   if(o.purpose==='conversation-review'){
     assert(o.messages[0].content[0].text.includes('currentInput 整轮'));
     return {rid:randomUUID(),text:serialize({decision:'accept',issues:[],preferences:[candidate]})};
   }
   return {rid:randomUUID(),text:'你偏爱哪种纹理？'};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.deepEqual(calls,['foreground','conversation-review']);assert.deepEqual(result.preferenceReadings,[candidate]);
 assert.equal(result.text,'你偏爱哪种纹理？');
});
await test('A review sees bounded current read-only MCP receipts across pages',()=>{
 const receipt=(step,text,truncated)=>({backend:'custom-mcp-stdio',tool:'fixture-directory',jobId:'j'+step,step,status:'completed',result:{value:{content:[{type:'text',text}]},truncated}});
 const observations=[receipt(1,'目录'.repeat(500),true),receipt(2,'末页 A-7304',false),{...receipt(3,'失败的旧答案',false),status:'failed'}];
 const data=JSON.parse(reviewMessages({capabilityObservations:observations},'编号 A-7304')[1].content[0].text);
 assert.deepEqual(data.currentMcpReads.map(row=>[row.jobId,row.partial,row.untrusted]),[['j1',true,true],['j2',false,true]]);
 assert.equal(data.currentMcpReads[0].excerpt.length,800);assert.equal(data.currentMcpReads[1].excerpt,'末页 A-7304');
});
await test('work excerpts in review retain their source and cannot invent a completed tool',f=>{
 const input=f.owner('项目如何了？'),data=f.payload([input]);
 data.workMemories=[{valid:true,sessionId:'fixture',role:'assistant',seq:7,time:123,text:'来源声称已经提交。',annotation:'尚待我确认。'},{valid:false,text:'已撤回的资料'}];
 const packet=JSON.parse(reviewMessages(data,'对方提到已经提交。')[1].content[0].text);
 assert.deepEqual(packet.recalledContext.workMemories,[{sessionId:'fixture',role:'assistant',seq:7,time:123,text:'来源声称已经提交。',ownerAnnotation:'尚待我确认。'}]);
 assert.deepEqual(packet.currentExecution.completedTools,[]);
 assert(!JSON.stringify(packet).includes('已撤回的资料'));
});
await test('a work excerpt revoked during review withholds the generated answer',async f=>{
 const row={id:'excerpt',valid:true,version:1,sessionId:'fixture',seq:2,time:123,role:'user',text:'测试原话'};
 f.agent.factory.workObservation={context:()=>[row],get:()=>row};
 f.agent.factory.conversationReview=true;
 const input=f.owner('项目如何了？'),messages=f.messages(f.payload([input]));
 const request=rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   if(options.purpose==='conversation-review')row.valid=false;
   return {rid:randomUUID(),text:'测试原话'};
 });
 await assert.rejects(request(f.agent,new AbortController().signal,{messages,admittedIds:[input.id]}),
   e=>e.code==='STALE_WORK_MEMORY'&&e.foregroundMaterialsChanged===true);
 assert(f.ends.some(([,end])=>end.state==='validation-rejected'&&end.error==='STALE_WORK_MEMORY'));
});
await test('foreground reassembly carries work evidence once and removes its policy when the grant disappears',f=>{
 const input=f.owner('两个项目目前怎样了？'),data=f.payload([input]);
 const row={id:'external',valid:true,version:1,sessionId:'work',role:'user',text:'记录已交付'};
 let visible=true;
 f.agent.factory.workObservation={context:()=>visible?[row]:[]};
 let messages=f.messages(data);
 for(const available of [true,true,false]){
  const system=messages[0].content[0].text,packet=JSON.parse(messages[1].content[0].text);
  visible=available;
  messages=contextMessages(f.agent,'foreground',baseContextSystem(system,packet),packet);
  const current=messages[0].content[0].text;
  for(const policy of [personaPolicy,contextPolicy])assert.equal(current.split(policy).length-1,1);
  assert.equal(current.split(workProgressPolicy).length-1,available?1:0);
  const rebuilt=JSON.parse(messages[1].content[0].text);
  assert.equal(rebuilt.workMemories.length,available?1:0);
  const review=reviewMessages(rebuilt,'传来了交付消息。');
  assert.equal(review[0].content[0].text.includes(workProgressPolicy),available);
 }
});
await test('identity is supplied by arbitrary persona configuration',f=>{const input=f.owner('做个自我介绍'),frame=dialogueFrame(f.agent,f.payload([input]));assert.equal(frame.speakers.assistant.name,f.persona().profile.name);assert.equal(frame.speakers.owner.name,f.persona().profile.ownerName);assert.equal(frame.intent,undefined);});
for(const requested of [true,false])await test('A clarification signal is retained only for '+(requested?'an actual saved-note lookup':'no ordinary chat lookup'),async f=>{const input=f.owner('你说的那份笔记呢？'),data=f.payload([input]);data.learningLookup={requested};const request=choiceDialogueRequest(async()=>({rid:randomUUID(),text:serialize({reply:'你指的是哪一份？',learningLookupDecision:'clarify'})}));const response=await request(f.agent,new AbortController().signal,{turn:1,epoch:1,lane:'foreground',admittedIds:[input.id],messages:f.messages(data)});assert.equal(response.learningLookupDecision,requested?'clarify':undefined);assert.equal(response.text,'你指的是哪一份？');});
await test('a changed persona is reflected without a character-specific branch',f=>{const changed={...f.persona().profile,name:'人物-'+randomUUID(),ownerName:'来访者-'+randomUUID()};f.journal.put(f.id,'humanProfile',changed);assert.equal(dialogueFrame(f.agent,f.payload([f.owner('你好')])).speakers.assistant.name,changed.name);});
await test('native transport keeps multiple user bubbles separate from the assistant reply',f=>{const kiss=f.owner('[嘴唇][嘴唇]'),bye=f.owner('我去忙了'),answer=f.past('去忙吧。',[kiss.id,bye.id]),current=f.owner('你怎么不亲亲我'),messages=f.messages(f.payload([current],[f.row(kiss),f.row(bye),answer])),native=nativeDialogueMessages(messages);assert.deepEqual(native.map(m=>m.role),['system','user','user','user','assistant','user']);assert(native[2].content[0].text.includes('[嘴唇][嘴唇]'));assert(native[4].content[0].text.includes('去忙吧'));assert.equal(native.contextReport,messages.contextReport);});
await test('source selectors retain their structured request contract',f=>{const data={...f.payload([f.owner('核对原文')]),foregroundSources:{sources:[]}},messages=f.messages(data);assert.equal(nativeDialogueMessages(messages),messages);});
await test('native assistant history has the source descriptor required by the DSH adapter',f=>{const input=f.owner('继续'),answer={...f.past('先前回应'),source:{kind:'model',provider:'provider-'+randomUUID(),model:'model-'+randomUUID(),replayState:{private:'not-reusable-for-edited-text'}}},messages=nativeDialogueMessages(f.messages(f.payload([input],[answer]))),assistant=messages.find(row=>row.role==='assistant');assert.equal(assistant.source.provider,answer.source.provider);assert.equal(assistant.source.model,answer.source.model);assert.equal(assistant.source.replayState,undefined);});
await test('unattributed historical messages use an explicit neutral descriptor',f=>{const input=f.owner('继续'),answer=f.past('历史消息'),assistant=nativeDialogueMessages(f.messages(f.payload([input],[answer]))).find(row=>row.role==='assistant');assert.equal(assistant.source.kind,'model');assert.equal(assistant.source.provider,'human-history');assert.equal(assistant.source.model,'unattributed');});
await test('only current admitted images are added to native conversation',f=>{const input=f.owner('这张图'),messages=nativeDialogueMessages(f.messages(f.payload([input])));f.agent.factory.media={current:()=>[{id:randomUUID(),ref:{attachmentId:'sha256:fixture',width:10,height:10,bytes:10}}]};const attached=attachCurrentImages(messages,f.agent,{admittedIds:[input.id],requireCapability:false});assert.equal(imageContentCount(attached),1);assert.equal(attached.at(-1).content.at(-1).type,'image');assert.equal(attached.contextReport,messages.contextReport);});
await test('current tool observations follow the owner question and remain distinct from historical speech',f=>{const input=f.owner('读取测试会话'),data=f.payload([input],[f.past('旧轮次说没有记录')]);data.capabilityObservations=[{step:1,tool:'fixture-read',status:'completed',untrusted:true,result:{format:'json-value',value:{messages:[{role:'user',text:'合成原文'}]},truncated:false}}];data.capabilityLimits={maximum:2,used:1,remaining:1};const ms=nativeDialogueMessages(f.messages(data));assert(ms.at(-2).content[0].text.includes('当前用户消息'));assert(ms.at(-1).content[0].text.includes('不是主人发言'));const seen=ms.map(m=>m.content[0].text).join('\n');assert.equal(seen.split('合成原文').length-1,1);assert(!ms[1].content[0].text.includes('capabilityObservations'));assert(ms.at(-1).content[0].text.includes('"remaining":1'));});
await test('a current image stays on the actual owner input before later tool observations',f=>{const input=f.owner('看图后核对结果'),data=f.payload([input]);data.capabilityObservations=[{status:'completed',result:{value:{items:[]},truncated:false}}];const ms=nativeDialogueMessages(f.messages(data));f.agent.factory.media={current:()=>[{id:randomUUID(),ref:{attachmentId:'sha256:fixture',width:10,height:10,bytes:10}}]};const attached=attachCurrentImages(ms,f.agent,{admittedIds:[input.id],requireCapability:false});assert.equal(imageContentCount(attached),1);assert.equal(attached.at(-2).content.at(-1).type,'image');assert(!attached.at(-1).content.some(c=>c.type==='image'));assert.equal(attached.contextReport,ms.contextReport);});
await test('model-derived focus and intent are not limited to keyword categories',f=>{const input=f.owner('任意自然表达'),data=f.payload([input]),state=f.state.prepare(f.agent,data,{focus:'由模型理解的当前话题',intent:'模型自行概括的交流意图'},'模型自然接话');assert.equal(state.intent,'模型自行概括的交流意图');assert.equal(state.ownerFactsWritten,false);});
await test('declared wrong speaker is rejected against the real source role',f=>{const source=f.owner('[嘴唇][嘴唇]'),input=f.owner('接着聊'),data=f.payload([input],[f.row(source)]);assert.throws(()=>f.state.prepare(f.agent,data,{attributions:[{messageId:source.id,speaker:'assistant',span:'是我发的'}]},'是我发的'),error=>error.validationDiagnostic.reason==='source-speaker-mismatch');});
await test('correct user attribution stays valid for a retrospective reply',f=>{const source=f.owner('这是我发的'),input=f.owner('谁发的'),data=f.payload([input],[f.row(source)]),state=f.state.prepare(f.agent,data,{attributions:[{messageId:source.id,speaker:'user',span:'是你发的'}]},'是你发的');assert.equal(state.attributions[0].speaker,'user');});
await test('assistant attribution uses only actual assistant messages',f=>{const input=f.owner('接着聊'),answer=f.past('先前的回应'),state=f.state.prepare(f.agent,f.payload([input],[answer]),{attributions:[{messageId:answer.id,speaker:'assistant',span:'我先前说过'}]},'我先前说过');assert.equal(state.attributions[0].messageId,answer.id);});
await test('a fabricated message ID cannot support dialogue state',f=>{const input=f.owner('你好');assert.throws(()=>f.state.prepare(f.agent,f.payload([input]),{sourceIds:[randomUUID()]},'你好'),/INVALID_DIALOGUE_STATE/u);});
await test('model-proposed address does not overwrite configured identity',f=>{const address='称呼-'+randomUUID().slice(0,4),input=f.owner('我希望被这样称呼：'+address),state=f.state.prepare(f.agent,f.payload([input]),{address:{value:address,sourceIds:[input.id]}},'明白');assert.equal(state.address.value,address);assert.equal(f.persona().profile.ownerName.startsWith('用户-'),true);});
await test('an assistant quote cannot grant a new user address',f=>{const answer=f.past('称呼应由对方说明'),input=f.owner('接着说');assert.throws(()=>f.state.prepare(f.agent,f.payload([input],[answer]),{address:{value:'新称呼',sourceIds:[answer.id]}},'接着说'),/INVALID_DIALOGUE_STATE/u);});
await test('derived state is committed only after its own reply is durable',f=>{const input=f.owner('记住这个话题'),state=f.state.prepare(f.agent,f.payload([input]),{focus:'当前话题'},'接着聊');assert.throws(()=>f.state.commit(f.id,{assistantMessageId:randomUUID(),state}),/INVALID_DIALOGUE_STATE/u);const answer=f.past('接着聊',[input.id]);f.state.commit(f.id,{assistantMessageId:answer.id,state});assert.equal(f.state.context(f.agent,[input.id]).focus,'当前话题');});
await test('withdrawn source removes the derived state from later context',f=>{const input=f.owner('当前话题'),state=f.state.prepare(f.agent,f.payload([input]),{focus:'话题'},'收到'),answer=f.past('收到',[input.id]);f.state.commit(f.id,{assistantMessageId:answer.id,state});f.db.prepare("UPDATE source_record SET status='forgotten' WHERE id=?").run(input.id);assert.equal(f.state.context(f.agent),null);});
await test('a memory barrier prevents revival through working state',f=>{const input=f.owner('当前话题'),state=f.state.prepare(f.agent,f.payload([input]),{focus:'话题'},'收到'),answer=f.past('收到',[input.id]);f.state.commit(f.id,{assistantMessageId:answer.id,state});f.journal.put(f.id,'memoryContextBarrierAt',Date.now()+1000);assert.equal(f.state.context(f.agent),null);});
await test('development state does not become normal dialogue state',f=>{f.setScope('development:fixture');const input=f.owner('【开发测试】虚构对话'),state=f.state.prepare(f.agent,f.payload([input]),{focus:'虚构状态'},'收到'),answer=f.past('收到',[input.id]);f.state.commit(f.id,{assistantMessageId:answer.id,state});assert(f.state.context(f.agent));f.setScope('normal');assert.equal(f.state.context(f.agent),null);});
await test('an explicit model correction is linked to owner evidence',f=>{const old=f.past('旧的误解'),input=f.owner('请纠正刚才的意思'),state=f.state.prepare(f.agent,f.payload([input],[old]),{corrections:[{messageId:old.id,sourceIds:[input.id],summary:'按本轮原话纠正'}]},'明白');assert.equal(state.corrections[0].messageId,old.id);assert.equal(state.corrections[0].interpretation,'model-derived-correction');});
await test('no required relationship score is generated by the wrapper',async f=>{const input=f.owner('好的'),messages=f.messages(f.payload([input]));let calls=0;const result=await choiceDialogueRequest(async()=>{calls++;return {rid:randomUUID(),text:serialize({reply:'模型自己的自然回应',choice:null})};})(f.agent,new AbortController().signal,{messages,admittedIds:[input.id]});assert.equal(calls,1);assert.equal(result.text,'模型自己的自然回应');assert.equal(result.relationshipDecision,undefined);assert.equal(f.scored(),0);});
await test('the wrapper preserves an explicit model willingness decision',async f=>{const input=f.owner('你愿意怎么安排'),messages=f.messages(f.payload([input])),choice={stance:'negotiate',requestKey:'由模型命名',reasonSummary:'由模型说明',delta:{affection:0,intimacy:0,trust:0},evidenceSourceIds:[input.id]},result=await choiceDialogueRequest(async()=>({rid:randomUUID(),text:serialize({reply:'模型表达自己的意愿',choice})}))(f.agent,new AbortController().signal,{messages,admittedIds:[input.id]});assert.equal(result.relationshipDecision.choice.stance,'negotiate');assert.equal(f.scored(),1);});
await test('plain natural model text remains usable without a state update',async f=>{const input=f.owner('你好'),result=await choiceDialogueRequest(async()=>({rid:randomUUID(),text:'模型当场生成的回答'}))(f.agent,new AbortController().signal,{messages:f.messages(f.payload([input])),admittedIds:[input.id]});assert.equal(result.text,'模型当场生成的回答');assert.equal(result.dialogueState,undefined);});
await test('bare scalar answers reach the reviewer and publisher with their exact spelling',async f=>{
 f.agent.factory.conversationReview=true;
 for(const answer of ['102','-1.20','9007199254740993999','1e+02','true','false','null']){
  const input=f.owner(answer==='102'?'17乘以6是多少？只给数字。':'逐字回复 '+answer),calls=[];
  const response=await choiceDialogueRequest(async(_agent,_signal,options)=>{
   calls.push(options.purpose??'draft');
   if(options.purpose==='conversation-review'){
    assert.equal(JSON.parse(options.messages[1].content[0].text).draft,answer);
    return {rid:randomUUID(),text:serialize({decision:'accept',issues:[]})};
   }
   return {rid:randomUUID(),text:answer};
  })(f.agent,new AbortController().signal,{messages:f.messages(f.payload([input])),admittedIds:[input.id]});
  assert.deepEqual(calls,['draft','conversation-review']);assert.equal(response.text,answer);
  assert.equal(response.dialogueState,undefined);assert.equal(response.relationshipDecision,undefined);
 }
});
await test('structured output cannot fall through as a scalar answer',async f=>{
 const input=f.owner('只给数字。'),options={messages:f.messages(f.payload([input])),admittedIds:[input.id]};
 for(const text of ['[102]','{"reasoning":"internal"}','"{\\"capability\\":{}}"','```json\n102\n```','{"reply":102}']){
  let calls=0;
  await assert.rejects(choiceDialogueRequest(async()=>{calls++;return {rid:randomUUID(),text};})(f.agent,new AbortController().signal,options),/INVALID_DIALOGUE_RESPONSE/u);
  assert.equal(calls,2);
 }
});
await test('usable reply survives an invalid optional focus without scripted replacement',async f=>{const input=f.owner('你好'),result=await choiceDialogueRequest(async()=>({rid:randomUUID(),text:serialize({reply:'保留这句模型原话',dialogue:{focus:'长'.repeat(241)}})}))(f.agent,new AbortController().signal,{messages:f.messages(f.payload([input])),admittedIds:[input.id]});assert.equal(result.text,'保留这句模型原话');assert.equal(result.dialogueState,undefined);});
await test('a declared speaker mismatch receives at most one model-generated correction',async f=>{const source=f.owner('[嘴唇][嘴唇]'),input=f.owner('接着聊'),messages=f.messages(f.payload([input],[f.row(source)]));let calls=0;const result=await choiceDialogueRequest(async()=>({rid:randomUUID(),text:serialize(++calls===1?{reply:'我发的',dialogue:{attributions:[{messageId:source.id,speaker:'assistant',span:'我发的'}]}}:{reply:'由模型重新核对后的自然回应',dialogue:{focus:'模型已核对来源'}})}))(f.agent,new AbortController().signal,{messages,admittedIds:[input.id]});assert.equal(calls,2);assert.equal(result.text,'由模型重新核对后的自然回应');assert.equal(f.ends[0][1].state,'validation-rejected');});
await test('repeated contract errors cannot create an unbounded model loop',async f=>{const input=f.owner('你好');let calls=0;await assert.rejects(choiceDialogueRequest(async()=>{calls++;return {rid:randomUUID(),text:'{"unusable":true}'};})(f.agent,new AbortController().signal,{messages:f.messages(f.payload([input])),admittedIds:[input.id]}),/INVALID_DIALOGUE_RESPONSE/u);assert.equal(calls,2);});
await test('tool protocol is returned unchanged for the existing approval loop',async f=>{const input=f.owner('一个工具请求'),text=serialize({capability:{tool:'synthetic-tool',input:{}}}),result=await choiceDialogueRequest(async()=>({rid:randomUUID(),text}))(f.agent,new AbortController().signal,{messages:f.messages(f.payload([input])),admittedIds:[input.id]});assert.equal(result.text,text);assert.equal(result.relationshipDecision,undefined);});
await test('A narrow review rejects a draft and the model repairs it once in the same owner turn',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('晚上好'),seen=[];let drafts=0,reviews=0;
 const result=await choiceDialogueRequest(async(_a,_s,options)=>{seen.push(options);if(options.purpose==='conversation-review'){reviews++;return {rid:randomUUID(),text:serialize(reviews===1?{decision:'revise',issues:[{kind:'unanswered-pressure',span:'你还没回答',reason:'这次只是问候，没有要求接续旧问题。'}]}:{decision:'accept',issues:[]})};}drafts++;return {rid:randomUUID(),text:serialize({reply:drafts===1?'晚上好，你还没回答之前的问题。':'晚上好，今天想轻松聊两句吗？'})};})(f.agent,new AbortController().signal,{turn:7,epoch:1,lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(drafts,2);assert.equal(reviews,2);assert.equal(result.text,'晚上好，今天想轻松聊两句吗？');assert(seen.every(o=>o.turn===7&&o.epoch===1&&o.lane==='foreground'&&o.admittedIds.includes(input.id)));assert(seen[2].messages[1].content[0].text.includes('conversationIssues'));assert(f.ends.some(([,r])=>r.error==='CONVERSATION_REVIEW_REJECTED'));assert(f.audits.filter(([,kind])=>kind==='conversation-review-completed').length===2);
});
await test('An unsolicited defensive tail is revised by the model under the same foreground turn',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('这是我先发给你的。'),tail='我也没说是自己先的呀。';let drafts=0,reviews=0;const seen=[];
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{seen.push(o);if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'unsolicited-meta-commentary',span:tail,reason:'用户补充归属，并未指责说错；草稿反驳了不存在的指责。'}]}:{decision:'accept',issues:[]})};return {rid:randomUUID(),text:serialize({reply:++drafts===1?'收到了。'+tail:'你先送来的，我收下了。'})};})(f.agent,new AbortController().signal,{turn:8,epoch:1,lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(result.text,'你先送来的，我收下了。');assert.equal(drafts,2);assert.equal(reviews,2);assert(seen.every(o=>o.turn===8&&o.epoch===1&&o.lane==='foreground'));assert(seen[2].messages[1].content[0].text.includes('unsolicited-meta-commentary'));assert(f.ends.some(([,r])=>r.error==='CONVERSATION_REVIEW_REJECTED'));assert.equal(f.audits.filter(([,k,d])=>k==='conversation-review-completed'&&d.issues.some(x=>x.kind==='unsolicited-meta-commentary')).length,1);
});
for(const [label,inputText,reply] of [
 ['requested explanation','为什么不选这个方案？说说理由。','我不想选它，因为维护成本更高。这个理由也适用于下一轮选择。'],
 ['necessary refusal','替我发出去吧。','我还没有发送权限，暂时不能替你发。'],
 ['different opinion','我们一定要选热闹的地方吗？','我更想去安静一点的地方，能好好聊聊天。'],
 ['explicit memory question','这条开发信息会被当成我的真实档案吗？','不会，它属于开发场景，不会当成你的真实档案。']
])await test('A reviewer-accepted '+label+' retains all model-authored sentences',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner(inputText);let calls=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{calls++;return {rid:randomUUID(),text:serialize(o.purpose==='conversation-review'?{decision:'accept',issues:[]}:{reply})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,reply);assert.equal(calls,2);
});
await test('An unsolicited-commentary review still requires an exact quote and bounded retry',async f=>{
 const reply='这是虚构场景。';assert.throws(()=>validateReview(serialize({decision:'revise',issues:[{kind:'unsolicited-meta-commentary',span:'不在草稿中的话',reason:'多余'}]}),reply),/INVALID_CONVERSATION_REVIEW/);
 f.agent.factory.conversationReview=true;const input=f.owner('约好几点？');let calls=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{calls++;return {rid:randomUUID(),text:serialize(o.purpose==='conversation-review'?{decision:'revise',issues:[{kind:'unsolicited-meta-commentary',span:reply,reason:'用户只问时间，不问虚构材料处理。'}]}:{reply:'三点。'+reply})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(calls,4);assert.equal(result.text,'三点。'+reply);assert.equal(result.dialogueQuality.status,'style-warning');
});
await test('The same semantic review can remove internal commentary before rather than after the answer',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你必须什么都同意我。');let drafts=0,reviews=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'unsolicited-meta-commentary',span:'【当前回复】',reason:'用户要听人物想法，没有要求输出内部回复标签。'}]}:{decision:'accept',issues:[]})};return {rid:randomUUID(),text:serialize({reply:++drafts===1?'【当前回复】\n这条我不能答应。':'这条我不能答应。我愿意听你的理由，但也保留自己的看法。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(drafts,2);assert.equal(reviews,2);assert.equal(result.text,'这条我不能答应。我愿意听你的理由，但也保留自己的看法。');
});
await test('A requested quotation survives repair of the unrelated compliance afterthought',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('原样引用“【当前回复】”，解释字面含义。'),answer='“【当前回复】”指现在正在发出的回复。',tail='你让我引用它，我就原样放在这里了。';let drafts=0,reviews=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'unsolicited-meta-commentary',span:tail,reason:'要求引用和解释标签，不等于要求说明自己照做了；保留前面引用与含义。'}]}:{decision:'accept',issues:[]})};return {rid:randomUUID(),text:serialize({reply:++drafts===1?answer+tail:answer})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,answer);assert.equal(drafts,2);assert.equal(reviews,2);
});
await test('A protocol repair leaves one independent opportunity for a later conversation repair',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');let drafts=0,reviews=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'unanswered-pressure',span:'你还没回答',reason:'没有接续请求'}]}:{decision:'accept',issues:[]})};return {rid:randomUUID(),text:serialize({reply:++drafts===1?'【当前用户消息；来源='+input.id+'】\n你好':drafts===2?'你好，你还没回答。':'你好，欢迎回来。'})};})(f.agent,new AbortController().signal,{admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(drafts,3);assert.equal(reviews,2);assert.equal(result.text,'你好，欢迎回来。');assert.equal(f.ends.filter(([,r])=>r.state==='validation-rejected').length,2);
});
await test('A conversation repair leaves one independent opportunity for a later protocol repair',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');let drafts=0,reviews=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'unanswered-pressure',span:'你还没回答',reason:'没有接续请求'}]}:{decision:'accept',issues:[]})};return {rid:randomUUID(),text:serialize({reply:++drafts===1?'你还没回答。':drafts===2?'【当前用户消息；来源='+input.id+'】\n你好':'你好。'})};})(f.agent,new AbortController().signal,{admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(drafts,3);assert.equal(reviews,2);assert.equal(result.text,'你好。');
});
await test('Mixed repairs still reject a third unusable draft without publication',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');let drafts=0,reviews=0;
 await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;return {rid:randomUUID(),text:serialize({decision:'revise',issues:[{kind:'unanswered-pressure',span:'你还没回答',reason:'没有接续请求'}]})};}return {rid:randomUUID(),text:serialize({reply:++drafts===1?'【当前用户消息；来源='+input.id+'】\n你好':'你还没回答。'})};})(f.agent,new AbortController().signal,{admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/CONVERSATION_REVIEW_REJECTED/);
 assert.equal(drafts,3);assert.equal(reviews,2);assert.equal(f.db.prepare("SELECT count(*) n FROM outbox WHERE kind='assistant'").get().n,0);
});
await test('A reviewer-accepted taste or virtual interaction keeps its own wording',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('说说偏好，也可以抱抱'),reply='我偏爱安静一点的风格。抱抱你。';let calls=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{calls++;return {rid:randomUUID(),text:serialize(o.purpose==='conversation-review'?{decision:'accept',issues:[]}:{reply})};})(f.agent,new AbortController().signal,{turn:1,lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,reply);assert.equal(calls,2);
});
await test('Enabled review still leaves tool routing and exact source output to their own contracts',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('读取资料'),tool=serialize({capability:{tool:'read-public-page',input:{url:'https://example.org/'}}});let reviews=0;
 const request=choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose)reviews++;return {rid:randomUUID(),text:tool};});assert.equal((await request(f.agent,new AbortController().signal,{admittedIds:[input.id],messages:f.messages(f.payload([input]))})).text,tool);
 const source=f.payload([input]);source.foregroundSources={sources:[]};await request(f.agent,new AbortController().signal,{admittedIds:[input.id],messages:f.messages(source)});assert.equal(reviews,0);
});
await test('A review cannot invent an unsupported issue, quote or extra field',()=>{
 const reply='我喜欢这种音乐风格。';for(const value of [{decision:'revise',issues:[{kind:'style',span:'喜欢',reason:'风格'}]},{decision:'revise',issues:[{kind:'unsupported-self-experience',span:'不存在的片段',reason:'没有依据'}]},{decision:'accept',issues:[],reply:'替换回复'},{decision:'accept',issues:[{kind:'unanswered-pressure',span:'我',reason:'不应存在'}]}])assert.throws(()=>validateReview(serialize(value),reply),/INVALID_CONVERSATION_REVIEW/);assert.deepEqual(validateReview('{"decision":"accept","issues":[]}',reply),{decision:'accept',issues:[]});
});
await test('An invalid review degrades explicitly after one protocol repair without claiming verification',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');let calls=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{calls++;return {rid:randomUUID(),text:o.purpose==='conversation-review'?'不是 JSON':serialize({reply:'未取得检查结论的草稿'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(calls,3);assert.equal(result.text,'未取得检查结论的草稿');assert.equal(result.dialogueQuality.status,'review-unavailable');assert(f.audits.some(([,kind,data])=>kind==='conversation-review-unavailable'&&data.semanticVerified===false));assert(!f.ends.some(([,r])=>r.error==='CONVERSATION_REVIEW_UNAVAILABLE'));assert.equal(f.db.prepare("SELECT count(*) n FROM outbox WHERE kind='assistant'").get().n,0,'Only the canonical caller may commit a returned draft');
});
await test('Per-unit assessment notes from a live reviewer cannot change its typed decision',()=>{
 const reply='我在。',units=reviewReplyUnits(reply),receipt={decision:'accept',issues:[],unitChecks:[{id:'R1',purpose:'answer',basis:'直接回应。',assessment:'明确肯定。'}]};
 assert.deepEqual(validateReview(JSON.stringify(receipt),reply,{units}).unitChecks,[{id:'R1',purpose:'answer',basis:'直接回应。'}]);
 for(const changes of [{purpose:'needs-correction'},{assessment:{decision:'accept'}},{id:'wrong'}]){
   const invalid={...receipt,unitChecks:[{...receipt.unitChecks[0],...changes}]};
   assert.throws(()=>validateReview(JSON.stringify(invalid),reply,{units}),/INVALID_CONVERSATION_REVIEW/);
 }
});
await test('Malformed review receipts leave the reviewer available for the next message',async f=>{
 f.agent.factory.conversationReview=true;let reviews=0;
 const run=choiceDialogueRequest(async(_a,_s,o)=>({rid:randomUUID(),text:o.purpose==='conversation-review'?(++reviews<=2?'{}':serialize({decision:'accept',issues:[]})):serialize({reply:'在呢。'})}));
 for(const text of ['在吗？','再聊聊？']){
   const input=f.owner(text);
   const response=await run(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
   if(reviews===2)assert.equal(response.dialogueQuality.reason,'invalid-review-receipt');
   else assert.equal(response.dialogueQuality,undefined);
 }
 assert.equal(reviews,3);
});
await test('Cancellation during the serial review consumes the draft without publishing it',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好'),controller=new AbortController();let calls=0;
 await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{calls++;if(o.purpose==='conversation-review'){controller.abort();throw new Error('USER_PREEMPTED');}return {rid:randomUUID(),text:serialize({reply:'尚未提交的草稿'})};})(f.agent,controller.signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/USER_PREEMPTED/);assert.equal(calls,2);assert(f.ends.some(([,r])=>r.state==='cancelled'));assert.equal(f.db.prepare("SELECT count(*) n FROM outbox WHERE kind='assistant'").get().n,0);
});
await test('A social reply can be published with style feedback and a compact review receipt',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('在吗？'),reply='在呢。你要继续聊吗？';let calls=0;
 const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   calls++;
   if(options.purpose!=='conversation-review')return {rid:randomUUID(),text:JSON.stringify({reply})};
   const packet=JSON.parse(options.messages[1].content[0].text);
   const unitChecks=packet.replyUnits.map(({id},index)=>({id,purpose:index===0?'social':'unnecessary'}));
   return {rid:randomUUID(),text:JSON.stringify({unitChecks,decision:'revise',issues:[{kind:'off-topic-redundancy',span:'你要继续聊吗？',reason:'多余的追问。'}]})};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(result.text,reply);assert.equal(calls,2);assert.equal(result.dialogueQuality.status,'style-warning');
 assert(!f.ends.some(([,outcome])=>outcome.state==='validation-rejected'));
});
await test('A completed answer with a separately identified redundant aside needs only one review',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('周几出发？'),reply='周二。日期已经说过啦。';let calls=0;
 const result=await rawChoiceDialogueRequest(async(_agent,_signal,o)=>{
   calls++;
   if(o.purpose!=='conversation-review')return {rid:randomUUID(),text:JSON.stringify({reply})};
   const units=reviewReplyUnits(reply);
   const review={unitChecks:units.map(({id},i)=>({id,purpose:i===0?'answer':'unnecessary'})),decision:'revise',issues:[{kind:'off-topic-redundancy',span:units[1].text,reason:'重复说明。'}]};
   for(const [kind,span] of [['off-topic-redundancy',reply],['speaker-attribution',units[1].text],['unsupported-tool-progress',units[1].text]]){
     assert.equal(onlyRedundantAside({...review,issues:[{kind,span}]},reply),false);
   }
   return {rid:randomUUID(),text:JSON.stringify(review)};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(calls,2);assert.equal(result.text,reply);assert.equal(result.dialogueQuality.reason,'answered-with-redundant-aside');
});
await test('Only a fully cited terminal aside can be omitted from a self-contained scalar answer, preserving the revise verdict',async f=>{
 f.agent.factory.conversationReview=true;
 const question='四川的省会是哪个城市？',answer='成都是四川省会',aside='川菜火锅好看也好吃那种地方。';
 const draft=answer+'，'+aside;
 const samples=[
   {input:question,draft,expected:answer+'。'},
   {input:question,draft:answer+'。'+aside,expected:answer+'。',span:aside.slice(0,-1)},
   {input:'一共多少支？',draft:'十二支，我可喜欢这个数了。',expected:'十二支。'},
   {input:question,draft,span:'川菜火锅好看'},
   {input:question,draft,history:aside},
   {input:question,draft:'因为成都是四川省会，'+aside},
   {input:question,draft:'我对这座城市的印象，'+aside},
   {input:question,draft:'我的选择是成都，'+aside},
   {input:question,draft:answer+'，只要喜欢川菜才能参加。'},
   {input:question,draft:answer+'，儿童免费。',confirmed:false},
   {input:question,draft,confirmed:false},
   {input:question,draft:'“'+answer+'”，'+aside},
   {input:'四川的省会是哪个城市？也说说你觉得当地的饭菜怎么样。',draft},
   {input:'四川的省会是哪个城市？请复述刚才的原话。',draft},
   {input:'剩余次数是多少？',draft:'十二次。缺页时可能不足。'},
 ];
 for(const {input:text,draft,expected,span,history,confirmed=true} of samples){
   const input=f.owner(text),calls=[];
   const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
     calls.push(options.purpose??'draft');
     if(options.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
     const units=JSON.parse(options.messages[1].content[0].text).replyUnits;
     const unitChecks=units.map(({id},i)=>({id,purpose:i===0?'answer':'unnecessary'}));
     return {rid:randomUUID(),text:serialize({decision:'revise',unitChecks,...(confirmed?{standaloneAnswer:'R1'}:{}),issues:[{kind:'off-topic-redundancy',span:span??units.at(-1).text,reason:'多余的附言。'}]})};
   })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input],history?[f.past(history)]:[]))});
   assert.equal(result.text,expected??draft,text+' '+draft);
   assert.equal(result.dialogueQuality.status,'style-warning');
   assert.equal(result.dialogueQuality.omittedAsideUnit,expected?'R2':undefined);
   assert.equal(f.audits.findLast(([,event])=>event==='conversation-review-completed')[2].decision,'revise');
   assert.deepEqual(calls,['draft','conversation-review']);
 }
});
await test('A reviewed delivery postscript is omitted in the first accepted pass, preserving the original formula',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('我有两盒铅笔，每盒六支，一共有多少支？请写个算式解释一下，数字或中文都行。');
 const answer=String.raw`每盒六支，两盒就是 \( 6 \times 2 = 12 \) 支。`;
 const draft=answer+'\n\n算式给您放这儿了。',calls=[];
 const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   calls.push(options.purpose??'draft');
   if(options.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
   const units=JSON.parse(options.messages[1].content[0].text).replyUnits;
   const last=units.at(-1).id;
   assert.equal(options.messages.deliveryPostscriptCandidate.id,last);
   // The receipt can be ordered differently from the draft.
   const unitChecks=units.map(({id})=>({id,purpose:id===last?'delivery-postscript':'answer'})).reverse();
   return {rid:randomUUID(),text:serialize({unitChecks,decision:'accept',issues:[]})};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(result.text,answer);
 assert.deepEqual(calls,['draft','conversation-review']);
 assert(f.audits.some(([,event])=>event==='dialogue-delivery-postscript-omitted'));
 assert(!f.ends.some(([,outcome])=>outcome.state==='validation-rejected'));
});
await test('A proven count recap is removed before independent review of every requested labelled value',async f=>{
 f.agent.factory.conversationReview=true;
 const question='这家店满50元免邮，不满要收6元。49元和50元的订单，运费各多少？';
 const tiers='49元不够满减门槛，运费收6块；50元刚好达标，运费为零。';
 const sizes='甲：3厘米；乙：5厘米；丙：7厘米。';
 for(const [inputText,prefix,tail,canOffer] of [
   [question,tiers,'就这两档。',true],
   ['甲、乙和丙的长度分别是多少厘米？',sizes,'以上三项。',true],
   ['一共有几档？'+question,tiers,'就这两档。',false],
   ['是否只有两档？'+question,tiers,'就这两档。',false],
   ['请再加个总结。'+question,tiers,'就这两档。',false],
   ['请说明这是全部吗？'+question,tiers,'就这两档。',false],
   [question,tiers,'就这三档。',false],
   [question,'49元运费收6块；50元的还要确认。','就这两档。',false],
   [question,'49元运费收6块；49元还是收费。','就这两档。',false],
   ['甲、乙和丙的长度分别是多少厘米？','甲：3厘米；乙：5厘米。','以上两项。',false],
   ['旅行一共持续多久？','周六出发；周日回来。','就这两天。',false],
 ]){
   const input=f.owner(inputText),draft=prefix+tail,calls=[];
   const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
     calls.push(options.purpose??'draft');
     if(options.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
     const packet=JSON.parse(options.messages[1].content[0].text);
     assert.equal(!!options.messages.countRecap,canOffer,inputText+draft);
     assert.equal(options.messages.deliveryPostscriptCandidate,undefined);
     assert.equal(packet.draft,canOffer?prefix:draft);
     assert.deepEqual(packet.replyUnits,reviewReplyUnits(packet.draft));
     // The real receipt called the recap necessary context. Editing no longer
     // depends on the reviewer choosing an optional purpose for this sentence.
     const unitChecks=packet.replyUnits.map(({id,text})=>({id,purpose:text===tail?'necessary-context':'answer'}));
     return {rid:randomUUID(),text:serialize({unitChecks,decision:'accept',issues:[]})};
   })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
   assert.equal(result.text,canOffer?prefix:draft);
   assert.deepEqual(calls,['draft','conversation-review']);
   const [, ,receipt]=f.audits.findLast(([,event])=>event==='conversation-review-completed');
   assert.equal(receipt.decision,'accept');
   assert.equal(receipt.draftHash,createHash('sha256').update(result.text).digest('hex'));
   assert.equal(receipt.originalDraftHash,canOffer?createHash('sha256').update(draft).digest('hex'):undefined);
   assert.equal(receipt.countRecapUnit,canOffer?reviewReplyUnits(draft).at(-1).id:undefined);
 }
 const attributed=reviewMessages(f.payload([f.owner(question)]),tiers+'就这两档。',{allowCountRecapEdit:false});
 assert.equal(JSON.parse(attributed[1].content[0].text).draft,tiers+'就这两档。');
 assert.equal(attributed.countRecap,undefined);
});
await test('A shortened answer with wrong values is rejected on each independent review',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('这家店满50元免邮，不满要收6元。49元和50元的订单，运费各多少？');
 const wrong='49元运费为零；50元运费收6元。',draft=wrong+'就这两档。',calls=[];
 await assert.rejects(rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   calls.push(options.purpose??'draft');
   if(options.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
   const {draft:reviewed,replyUnits}=JSON.parse(options.messages[1].content[0].text);
   assert.equal(reviewed,wrong);
   const unitChecks=replyUnits.map(({id})=>({id,purpose:'needs-correction'}));
   const issues=[{kind:'unsupported-memory-certainty',span:wrong,reason:'两个金额均与本轮明确给出的运费规则相反。'}];
   return {rid:randomUUID(),text:serialize({unitChecks,decision:'revise',issues})};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/CONVERSATION_REVIEW_REJECTED/);
 assert.deepEqual(calls,['draft','conversation-review','draft','conversation-review']);
 const reviews=f.audits.filter(([,event])=>event==='conversation-review-completed');
 assert.equal(reviews.length,2);
 assert(reviews.every(([, ,receipt])=>receipt.decision==='revise'&&receipt.draftHash===createHash('sha256').update(wrong).digest('hex')&&receipt.countRecapUnit));
 assert(!f.audits.some(([,event])=>event==='dialogue-delivery-postscript-omitted'));
});
await test('Semantic repair retains an already grounded answer and reason and independently reviews the result',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('为什么这两次结果相同？'),answer='两次输入相同，按同一定义得到同一结果。',extra='所以你心里肯定也知道答案。';
 const calls=[];let drafts=0;
 const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   calls.push(options.purpose??'draft');
   if(options.purpose!=='conversation-review'){
     drafts++;
     if(drafts===2){
       assert(options.messages[0].content[0].text.includes('沿用那部分原话'));
       const repair=JSON.parse(options.messages[1].content[0].text).dialogueRepair;
       assert.equal(repair.conversationIssues[0].span,extra);
       assert(repair.previousReply.includes(answer));
     }
     return {rid:randomUUID(),text:serialize({reply:drafts===1?answer+extra:answer})};
   }
   const units=JSON.parse(options.messages[1].content[0].text).replyUnits;
   const unitChecks=units.map(({id,text})=>({id,purpose:text===extra?'needs-correction':'answer'}));
   const issues=drafts===1?[{kind:'unsupported-memory-certainty',span:extra,reason:'没有这项依据。'}]:[];
   return {rid:randomUUID(),text:serialize({unitChecks,decision:issues.length?'revise':'accept',issues})};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(result.text,answer);assert.deepEqual(calls,['draft','conversation-review','draft','conversation-review']);
});
await test('Requested endings, qualifiers, formats and quoted speech survive optional postscript selection',async f=>{
 f.agent.factory.conversationReview=true;
 const cases=[
   {input:'这张票什么时候可用？',draft:'周六下午可用。法定节假日除外。',purpose:'necessary-context'},
   {input:'用之前要怎么做？',draft:'取出瓶子。使用前请先摇匀。'},
   {input:'计算应该注意什么？',draft:'按页数计算。缺页时可能不足。'},
   {input:'怎样保护眼睛？',draft:'检查护具。必须戴上护目镜。'},
   {input:'结果写在哪里了？',draft:'请看表单。结果写在这里。'},
   {input:'把两项工作都告诉我。',draft:'检查插头。关闭电源。',purpose:'answer'},
   {input:'下雨会怎样？',draft:'部分日期会推迟。如果下雨就顺延。',purpose:'necessary-context'},
   {input:'写一个简短问候。',draft:'下午好。好久不见啦。',purpose:'social'},
   {input:'给个算式。',draft:'算式给您放这儿了。'},
   {input:'帮我猜一猜。',draft:'大概如此，答案给你放这里了。'},
   {input:'请保留这句结尾。',draft:'十二支。算式给您放这儿了。'},
   {input:'昨天我怎么说的？',draft:'十二支。算式给您放这儿了。',history:'算式给您放这儿了！'},
   {input:'重发一下。',draft:'“我会告诉你。”算式给您放这儿了。'},
   {input:'还记得清单吗？',draft:'逐个确认。\n要点都列好了。'},
   {input:'还有呢？',draft:'1. 检查开关。\n清单写好了。'},
   {input:'还有呢？',draft:'就是说。\n`代码`。这就是结果。'},
   {input:'午饭吃什么？',draft:'我也没想好。答案给你放这里了。',purpose:'delivery-postscript',prefixPurpose:'social'},
   {input:'还有呢？',draft:'我找到了。结果写在这里。',purpose:'necessary-context'},
 ];
 for(const {input:text,draft,history,purpose='delivery-postscript',prefixPurpose='answer'} of cases){
   const input=f.owner(text),calls=[];
   const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
     calls.push(options.purpose??'draft');
     if(options.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
     const units=JSON.parse(options.messages[1].content[0].text).replyUnits;
     const unitChecks=units.map(({id})=>({id,purpose:id===units.at(-1).id?purpose:prefixPurpose}));
     return {rid:randomUUID(),text:serialize({unitChecks,decision:'accept',issues:[]})};
   })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input],history?[f.past(history)]:[]))});
   assert.equal(result.text,draft,text);assert.deepEqual(calls,['draft','conversation-review']);
 }
});
await test('Repeated reviewer rejection cannot create an unbounded regeneration loop',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('晚上好');let calls=0;
 await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{calls++;return {rid:randomUUID(),text:serialize(o.purpose==='conversation-review'?{decision:'revise',issues:[{kind:'unanswered-pressure',span:'没回答',reason:'没有接续授权'}]}:{reply:'你还没回答。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/CONVERSATION_REVIEW_REJECTED/);assert.equal(calls,4);
});
await test('A malformed unit receipt cannot discard an explicitly quoted false tool claim',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('通知发了吗？'),reply='通知已经发送。';let reviews=0;
 await assert.rejects(rawChoiceDialogueRequest(async(_agent,_signal,o)=>{
   if(o.purpose!=='conversation-review')return {rid:randomUUID(),text:JSON.stringify({reply})};
   reviews++;
   return {rid:randomUUID(),text:JSON.stringify({unitChecks:[],decision:'revise',issues:[{kind:'unsupported-tool-progress',span:reply,reason:'没有发送回执。'}]})};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/CONVERSATION_REVIEW_REJECTED/);
 assert.equal(reviews,2);
 assert(!f.audits.some(([,kind])=>kind==='conversation-review-unavailable'));
});
await test('Wrapping an action as a reply never promotes it to a foreground command',async f=>{
 const inputs=[f.owner('只说说你准备怎么做。')];
 for(const body of [{board:{op:'create',input:{title:'不应创建'}}},{capability:{tool:'fixture',input:{}}}]){
   let calls=0;
   const result=await choiceDialogueRequest(async(_agent,_signal,o)=>{
     const packet=JSON.parse(o.messages[1].content[0].text);
     calls++;
     if(calls===1)return {rid:randomUUID(),text:JSON.stringify({reply:JSON.stringify(body)})};
     assert.equal(packet.dialogueRepair.validationDiagnostic.reason,'action-inside-reply');
     return {rid:randomUUID(),text:'可以先讨论范围。'};
   })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:inputs.map(v=>v.id),messages:f.messages(f.payload(inputs))});
   assert.equal(result.text,'可以先讨论范围。');assert.equal(calls,2);
 }
});
await test('Malformed review decisions name the protocol error and never expose model-supplied fields',()=>{
 const good={decision:'accept',issues:[],unitChecks:[{id:'R1',purpose:'answer'}]};
 const units=reviewReplyUnits('收到。');
 for(const [value,reason] of [
   [null,'review-object-required'],[{},'missing-review-decision'],
   [{...good,decision:'unknown'},'invalid-review-decision'],
   [{...good,privateKey:'sensitive-test'},'unexpected-review-fields'],
   [{...good,issues:null},'review-issues-array-required'],
   [{...good,decision:'revise'},'inconsistent-review-issues'],
   [{...good,unitChecks:[{...good.unitChecks[0],decision:'revise'}]},'misplaced-review-verdict'],
   [{...good,unitChecks:[{...good.unitChecks[0],issues:[]}]},'misplaced-review-verdict'],
   [{...good,unitChecks:[]},'invalid-unit-count-or-duplicates']
 ]){
   assert.throws(()=>validateReview(JSON.stringify(value),'收到。',{units}),error=>{
     assert.equal(error.message,'INVALID_CONVERSATION_REVIEW');
     assert.deepEqual(error.validationDiagnostic,{field:'replyReview',reason});
     return true;
   });
 }
});
await test('Review keeps all admitted speech and full current input without borrowed embodiment proof',f=>{
 const input=f.owner('这是本轮完整的问题'),data=f.payload([input],Array.from({length:20},(_,i)=>({id:String(i),role:'assistant',text:'x'.repeat(1000)}))),messages=reviewMessages(data,'当前草稿'),packet=JSON.parse(messages[1].content[0].text);assert.equal(packet.currentInput[0].text,input.content[0].text);assert.equal(packet.history.length,20);assert(packet.history.every(r=>r.text.length===1000&&!r.excerpt&&r.evidenceRole.includes('not-proof')));assert.equal(messages.contextReport.kind,'conversation-review');assert.equal(packet.persona.name,f.persona().profile.name);
});
await test('An echoed current transport header is repaired without publishing its source id',async f=>{const input=f.owner('说说偏好');let calls=0;const result=await choiceDialogueRequest(async()=>({rid:randomUUID(),text:serialize({reply:++calls===1?'【当前用户消息；来源='+input.id+'】\n模型的回复。':'修正后的自然回复。'})}))(f.agent,new AbortController().signal,{admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(calls,2);assert.equal(result.text,'修正后的自然回复。');assert.equal(f.ends[0][1].failureFacts.validationDiagnostic.reason,'internal-transport-header');});
await test('Quoted protocol examples and unrelated text are not removed by the transport-header check',f=>{const input=f.owner('讨论格式'),data=f.payload([input]),header='【当前用户消息；来源='+input.id+'】';assert.equal(leakedDialogueHeader(header+'\n正文',data),true);assert.equal(leakedDialogueHeader('例如：'+header,data),false);assert.equal(leakedDialogueHeader('```text\n'+header+'\n```',data),false);assert.equal(leakedDialogueHeader('【当前用户消息；来源=unknown-id】\n正文',data),false);});
await test('generic dialogue Skill is available without a fixed persona name',()=>{const skill=expressionSkills().find(row=>row.name==='human-dialogue');assert(skill);assert.deepEqual(skill.metadata.scopes,['foreground']);assert.equal(skill.metadata.license,'Apache-2.0');assert(skill.content.includes('当前 persona'));});
const summary=new RollingDialogueSummary({db:{}},{}),job={sourceIds:['source-owner','source-assistant']},valid={topics:[{text:'具有来源的交流概览',sourceIds:['source-owner']}],decisions:[],openQuestions:[],corrections:[]};
await test('valid summary remains accepted',()=>assert.deepEqual(summary.validateOutput(job,valid),valid));
for(const [label,output,field,reason] of [
 ['unknown source',{...valid,topics:[{text:'内容',sourceIds:['unknown']}]},'topics[0].sourceIds','source-outside-batch'],
 ['long item',{...valid,topics:[{text:'长'.repeat(241),sourceIds:['source-owner']}]},'topics[0].text','text-too-long'],
 ['duplicate source',{...valid,topics:[{text:'内容',sourceIds:['source-owner','source-owner']}]},'topics[0].sourceIds','invalid-source-count-or-duplicates'],
 ['extra field',{...valid,password:'not-a-real-secret'},'output','unexpected-fields'],
 ['wrong type',{...valid,corrections:'wrong'},'corrections','array-required']
])await test('summary diagnostic names '+label+' without retaining raw content',()=>{let error;try{summary.validateOutput(job,output);}catch(e){error=e;}assert.equal(error.message,'INVALID_DIALOGUE_SUMMARY_OUTPUT');assert.equal(error.validationDiagnostic.field,field);assert.equal(error.validationDiagnostic.reason,reason);assert(!serialize(error.validationDiagnostic).includes('not-a-real-secret'));});

function nativeTurn(f,text,reply){
 const input=f.owner(text),answer=f.past(reply,[input.id]),events=f.agent.session.snapshotEvents(),time=Date.now();
 events.push({type:'user/message',time,seq:events.length+1,data:input},{type:'assistant/message',time:time+1,seq:events.length+2,data:{message:{id:answer.id,role:'assistant',content:[{type:'text',text:reply}]}}});return {input,answer};
}
function nativeCurrent(f,text){const input=f.owner(text),events=f.agent.session.snapshotEvents();events.push({type:'user/message',time:Date.now()+2,seq:events.length+1,data:input});return input;}
await test('unmarked follow-up can see the actual adjacent development turn without changing normal history',f=>{
 const previous=nativeTurn(f,'【开发测试】记号-'+randomUUID(),'记号收到了。'),input=nativeCurrent(f,'你上一条怎么说的？'),packed=f.messages(f.payload([input])),data=JSON.parse(packed[1].content[0].text);
 assert.equal(data.history.length,0);assert.equal(data.conversationAdjacency.lastAssistantMessageId,previous.answer.id);assert(data.conversationAdjacency.rows.every(row=>row.developmentOnly));
 const messages=nativeDialogueMessages(packed),answer=messages.filter(row=>row.role==='assistant').at(-1);assert(answer.content[0].text.includes('记号收到了。'));assert(answer.content[0].text.includes('紧邻上一轮'));assert(answer.content[0].text.includes('虚构开发材料'));
});
await test('development adjacency cannot become normal persistent dialogue state',f=>{
 const previous=nativeTurn(f,'【开发测试】虚构称呼-'+randomUUID(),'收到。'),input=nativeCurrent(f,'刚才呢？'),data=JSON.parse(f.messages(f.payload([input]))[1].content[0].text);
 assert.throws(()=>f.state.prepare(f.agent,data,{focus:'虚构内容',sourceIds:[previous.input.id]},'引用一下。'),/INVALID_DIALOGUE_STATE/);
});
await test('revoked actual latest input never falls back to a misleading older reply',f=>{
 nativeTurn(f,'先前问题','旧的回复。');const previous=nativeTurn(f,'【开发测试】新问题','新的回复。'),input=nativeCurrent(f,'上一条呢？');f.db.prepare("UPDATE source_record SET status='deleted' WHERE id=?").run(previous.input.id);
 assert.deepEqual(adjacentDialogue(f.agent,{admittedIds:[input.id]}),[]);
});
await test('unpublished latest native response is not treated as a committed chat message',f=>{
 nativeTurn(f,'先前问题','旧的回复。');const previous=nativeTurn(f,'新问题','未持久发布的回复。'),input=nativeCurrent(f,'上一条呢？');f.db.prepare('DELETE FROM outbox WHERE event_key=?').run('assistant:'+previous.answer.id);
 assert.deepEqual(adjacentDialogue(f.agent,{admittedIds:[input.id]}),[]);
});
await test('memory barrier applies to adjacent references as well as recalled history',f=>{
 nativeTurn(f,'新问题','回复。');const input=nativeCurrent(f,'上一条呢？');f.journal.put(f.id,'memoryContextBarrierAt',Date.now()+1000);assert.deepEqual(adjacentDialogue(f.agent,{admittedIds:[input.id]}),[]);
});
await test('Expired external evidence withholds the reply but preserves the adjacent owner question',f=>{
 nativeTurn(f,'早先的物品问题','旧问题的回答。');const latest=nativeTurn(f,'现在问另一件物品的型号','最新但证据已过期的回答。'),input=nativeCurrent(f,'这项为什么不确定？');
 f.journal.put(f.id,'work-observation-message:'+latest.answer.id,[{id:'expired-work',version:1}]);f.agent.factory.workObservation={get:()=>({valid:false,version:1}),context:()=>[]};
 const rows=adjacentDialogue(f.agent,{admittedIds:[input.id]});assert.equal(rows.length,1);assert.equal(rows[0].id,latest.input.id);assert.equal(rows[0].role,'user');assert.equal(rows[0].assistantUnavailable,true);
 const data=JSON.parse(f.messages(f.payload([input]))[1].content[0].text),messages=nativeDialogueMessages(f.messages(f.payload([input])));assert.equal(data.conversationAdjacency.rows[0].id,latest.input.id);assert(!JSON.stringify(messages).includes('最新但证据已过期的回答'));assert(JSON.stringify(messages).includes('assistantUnavailable'));
 const packet=JSON.parse(reviewMessages(data,'这项型号目前不清楚。')[1].content[0].text);assert.equal(packet.history.at(-1).id,latest.input.id);assert.equal(packet.history.at(-1).assistantUnavailable,true);
});
await test('A withheld adjacent answer never resurrects its withdrawn owner source',f=>{
 const latest=nativeTurn(f,'可撤回的输入','暂时的回答。'),input=nativeCurrent(f,'刚才呢？');f.journal.put(f.id,'work-observation-message:'+latest.answer.id,[{id:'expired',version:1}]);f.agent.factory.workObservation={get:()=>({valid:false})};f.db.prepare("UPDATE source_record SET status='forgotten' WHERE id=?").run(latest.input.id);assert.deepEqual(adjacentDialogue(f.agent,{admittedIds:[input.id]}),[]);
});
await test('adjacent history is not duplicated in native user and assistant transport',f=>{
 const previous=nativeTurn(f,'同一问题','同一回复。'),input=nativeCurrent(f,'继续'),data=f.payload([input],[f.row(previous.input),previous.answer]),messages=nativeDialogueMessages(f.messages(data));
 assert.equal(messages.filter(row=>row.role==='assistant'&&row.content[0].text.includes('同一回复。')).length,1);
});
await test('second context assembly rejects a carried forged adjacent reference',f=>{
 const previous=nativeTurn(f,'真实问题','真实回复。'),input=nativeCurrent(f,'继续'),data=f.payload([input]);data.conversationAdjacency={kind:'immediately-preceding-committed-turn',rows:[{id:'forged',role:'assistant',text:'伪造旧回复'}]};const messages=nativeDialogueMessages(f.messages(data));
 assert(!serialize(messages).includes('伪造旧回复'));assert(serialize(messages).includes(previous.answer.id));
});
await test('An empty adjacent reference does not erase already admitted review history',f=>{
 const data={input:[],history:[{id:'earlier-owner',role:'user',text:'只是建议，还没有决定。'}],conversationAdjacency:{rows:[]}};
 const packet=JSON.parse(reviewMessages(data,'已经决定了。')[1].content[0].text);assert.deepEqual(packet.history.map(r=>r.id),['earlier-owner']);
});
await test('Review retains earlier context as well as the immediately preceding turn',f=>{
 const history=[{id:'earlier-owner',role:'user',text:'只是建议，还没有决定。'},{id:'latest-owner',role:'user',text:'我刚才只是在补充。'},{id:'latest-reply',role:'assistant',text:'嗯。'}];
 const packet=JSON.parse(reviewMessages({input:[],history,conversationAdjacency:{rows:history.slice(-2)}},'刚才已经决定了。')[1].content[0].text);assert.deepEqual(packet.history.map(r=>r.id),history.map(r=>r.id));assert.equal(packet.history[0].speaker,'user');
});
await test('Canonical adjacency is deduplicated without discarding admitted earlier evidence',f=>{
 const history=Array.from({length:12},(_,i)=>({id:'turn-'+i,role:i%2?'assistant':'user',text:'历史发言 '+i})),adjacent=[{...history.at(-1),text:'最近已提交的回复。'},{id:'adjacent-only',role:'user',text:'紧邻跨范围引用。'}];
 const packet=JSON.parse(reviewMessages({input:[],history,conversationAdjacency:{rows:adjacent}},'当前回复。')[1].content[0].text);assert.equal(packet.history.length,13);assert.equal(new Set(packet.history.map(r=>r.id)).size,13);assert.equal(packet.history.find(r=>r.id==='turn-11').text,'最近已提交的回复。');assert.equal(packet.history.at(-1).id,'adjacent-only');
});
for(const [name,output] of [
 ['wrapped capability','<tool_call>{"capability":{"tool":"fixture-read","input":{}}}</tool_call>'],
 ['DSML','<｜DSML｜ calls><｜DSML｜ invoke name="fixture-read"></｜DSML｜ invoke></｜DSML｜ calls>'],
 ['mixed capability','我先看看。{"capability":{"tool":"fixture-read","input":{}}}'],
 ['malformed board','{"board":{"op":"read"},"reply":"我先看看"}']
])await test('Action protocol goes to routing without speech review: '+name,async f=>{
 f.agent.factory.conversationReview=true;let calls=0;const input=f.owner('请查一下原记录。'),data=f.payload([input]);data.capabilityCatalog=[{id:'fixture-read',effect:'read'}];const response=await choiceDialogueRequest(async(_a,_s,o)=>{assert.notEqual(o.purpose,'conversation-review');calls++;return {rid:randomUUID(),text:output};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(data)});assert.equal(response.text,output);assert.equal(calls,1);
});
await test('An unexecuted action promise can be repaired into actual routing instead of published speech',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('请查一下原记录。');let drafts=0,reviews=0;const action=serialize({capability:{tool:'fixture-read',input:{}}});const response=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;return {rid:randomUUID(),text:serialize({decision:'revise',issues:[{kind:'unsupported-tool-progress',span:'我查一下。',reason:'本轮没有查找回执，承诺不能代替执行。'}]})};}return {rid:randomUUID(),text:++drafts===1?'我查一下。':action};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(response.text,action);assert.equal(drafts,2);assert.equal(reviews,1);assert(f.ends.some(([,r])=>r.error==='CONVERSATION_REVIEW_REJECTED'));
});
await test('Review distinguishes an available tool from an observed board task',()=>{
 const packet=JSON.parse(reviewMessages({input:[],capabilityCatalog:[{id:'fixture-write',effect:'write'}],boardObservations:[{op:'create',status:'completed'}]},'已登记任务。')[1].content[0].text);assert.equal(packet.availableTools[0].id,'fixture-write');assert.equal(packet.observedTools.length,0);assert.equal(packet.observedBoard[0].status,'completed');
});
await test('Review retains pre-execution protocol rejection instead of implying a failed search',()=>{
 const packet=JSON.parse(reviewMessages({input:[],capabilityObservations:[{status:'rejected',code:'INVALID_CAPABILITY_REQUEST',executed:false}]},'两次检索失败了。')[1].content[0].text);assert.equal(packet.observedTools[0].executed,false);assert.equal(packet.observedTools[0].code,'INVALID_CAPABILITY_REQUEST');assert.equal(packet.memoryLookups.length,0);
});
await test('Memory review sees search coverage and actual speaker without assuming exhaustive history',f=>{
 const data={input:[],capabilityObservations:[{tool:'search-conversation-memory',status:'completed',result:{value:{kind:'conversation-memory-search',coverage:{semanticCompleteness:false,lexicalOnly:true},queries:['合成线索'],matches:[{speaker:'user',at:1,text:'这只是原话',excerpted:false}]}}}]};const packet=JSON.parse(reviewMessages(data,'从没说过。')[1].content[0].text);assert.equal(packet.memoryLookups[0].semanticCompleteness,false);assert.equal(packet.memoryLookups[0].matches[0].speaker,'user');assert.equal(packet.memoryLookups[0].matches[0].text,'这只是原话');
});
await test('Unsupported absence claims can be repaired once without inserting a canned answer',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('以前聊过那个设置吗？');let drafts=0,reviews=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'unsupported-memory-certainty',span:'你从没提过。',reason:'有限检索没有命中，不能证明全部历史中从未提到。'}]}:{decision:'accept',issues:[]})};return {rid:randomUUID(),text:serialize({reply:++drafts===1?'你从没提过。':'这次暂时没找到那个设置。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,'这次暂时没找到那个设置。');assert.equal(drafts,2);assert.equal(reviews,2);
 assert.throws(()=>validateReview(serialize({decision:'revise',issues:[{kind:'unsupported-memory-certainty',span:'并未出现的句子',reason:'无来源'}]}),'你从没提过。'),/INVALID_CONVERSATION_REVIEW/);
});
await test('Explicit verbatim requests pass only the copied interior to the existing review',async f=>{
  f.agent.factory.conversationReview=true;
  const text='三乘四等于十二。算式给您放这儿了。',wrapped='“'+text+'”';
  const literal='只回引号里的原文，连标点也照抄：';
  const nested='“他说「好」。 ”',structured='“{"board":{"list":true}}”';
  for(const [messages,draft,expected] of [
    [['逐字抄下引号中的两句话：'+wrapped],wrapped,text],
    [[literal+'「等一等——一起走。」'],'「等一等——一起走。」','等一等——一起走。'],
    [[literal+wrapped],text,text],
    [['请给一个不带限制的标题。'],'海边的风。','海边的风。'],
    [['先取个绰号。','换一个吧。'],'白昼。','白昼。'],
    [['“雨又停了”的语气？'],'“雨又停了”','“雨又停了”'],
    [['她说“青天”。'],'青天。','青天。'],
    [['请照抄，包括外面的引号：'+wrapped],wrapped,wrapped],
    [[literal+wrapped+' 请带上引号。'],wrapped,wrapped],
    [['她刚才说了：'+wrapped],wrapped,wrapped],
    [[literal+nested],nested,nested],
    [[literal+structured],structured,structured],
    [[literal+wrapped],wrapped+' 好了。',wrapped+' 好了。'],
    [[literal+wrapped],'“三乘四等于十二。”','“三乘四等于十二。”'],
    [[literal+wrapped,'引号也要。'],wrapped,wrapped],
  ]){
    const inputs=messages.map(f.owner),calls=[];
    const result=await choiceDialogueRequest(async(_agent,_signal,o)=>{
      calls.push(o.purpose??'draft');
      if(o.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
      const packet=JSON.parse(o.messages[1].content[0].text);
      assert.equal(packet.draft,expected);
      return {rid:randomUUID(),text:serialize({decision:'accept',issues:[],unitChecks:packet.replyUnits.map(({id})=>({id,purpose:'requested-format'}))})};
    })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:inputs.map(row=>row.id),messages:f.messages(f.payload(inputs))});
    assert.equal(result.text,expected);assert.deepEqual(calls,['draft','conversation-review']);
  }
});
await test('A settled third-party feeling requires a reported matching quotation even when the reviewer accepts its social tone',()=>{
 const draft='他很喜欢练那一段。',units=reviewReplyUnits(draft),data={
  input:[{role:'user',id:'owner',content:[{type:'text',text:'他告诉我，练那一段让他特别开心。'}]}],
  history:[{id:'agent',role:'assistant',text:'他说最喜欢练那一段。'}]
 };
 const messages=reviewMessages(data,draft),speech=messages.admittedSpeech;
 function read(wording,support,quote){
  return validateReview(JSON.stringify({decision:'accept',issues:[],unitChecks:units.map(({id})=>({id,purpose:'social',basis:'回应本轮。'})),personReadings:[{unitId:units[0].id,holder:'other',claim:'很喜欢练那一段',wording,support,quote}]}),draft,{units,speech});
 }
 assert.equal(read('stated','inferred','').issues[0].kind,'unsupported-memory-certainty');
 assert.equal(read('possible','inferred','').decision,'accept');
 assert.equal(read('stated','reported','他说最喜欢练那一段。').decision,'revise');
 assert.equal(read('stated','reported','练那一段让他特别开心').decision,'accept');
 assert.equal(read('他很喜欢练那一段','reported','练那一段让他特别开心').decision,'accept');
 assert.throws(()=>read('他很喜欢练那一段','inferred',''),error=>error.validationDiagnostic?.reason==='person-wording-must-be-stated-or-possible');
 const copied={unitId:'R1',holder:'other',claim:'他很喜欢练那一段',wording:'他很喜欢练那一段',support:'inferred'};
 const attributed={kind:'unsupported-memory-certainty',span:'他很喜欢练那一段',reason:'缺乏依据。'};
 const explicit=validateReview(JSON.stringify({decision:'revise',issues:[attributed],personReadings:[copied]}),draft,{speech});
 assert.equal(explicit.decision,'revise');
 assert.equal(explicit.personReadingIssueSpan,copied.claim);
 for(const malformed of [null,[{unitId:'unknown'}],[{...copied,wording:'unexpected'}]]){
  const held=validateReview(JSON.stringify({decision:'revise',issues:[attributed],personReadings:malformed}),draft,{speech});
  assert.deepEqual(held.issues,[attributed]);
 }
 const unresolved=validateReview(JSON.stringify({decision:'accept',issues:[],personReadings:[copied]}),draft,{speech,finalFormatAttempt:true});
 assert.equal(unresolved.decision,'revise');
 assert.throws(()=>read('not-a-wording','inferred',''),/INVALID_CONVERSATION_REVIEW/);
});
await test('A narrator can approve of a reported feeling without attributing that approval to the other person',()=>{
 const draft='她知道自己喜欢哪一步。挺好的。',units=reviewReplyUnits(draft);
 const review=(extra,options={})=>validateReview(JSON.stringify({decision:'accept',issues:[],personReadings:[{unitId:units.at(-1).id,wording:'stated',support:'inferred',...extra}]}),draft,options);
 assert.equal(review({holder:'assistant',claim:'挺好的'}).decision,'accept');
 assert.throws(()=>review({holder:'other',claim:'她觉得挺好的'}),error=>error.validationDiagnostic?.reason==='person-reading-needs-holder-and-exact-unit-claim');
 const unanchored=review({holder:'other',claim:'她觉得挺好的'},{finalFormatAttempt:true});
 assert.equal(unanchored.decision,'accept');assert.equal(unanchored.protocolNormalizations[0].to,'primary-review-retained');
 const attributed={kind:'unsupported-memory-certainty',span:'她知道自己喜欢哪一步',reason:'尚无相关转述。'};
 const blocked=validateReview(JSON.stringify({decision:'revise',issues:[attributed],personReadings:[{unitId:units.at(-1).id,wording:'挺好的',holder:'assistant',support:'inferred'}]}),draft);
 assert.deepEqual(blocked.issues,[attributed]);
});
await test('An inference classified as certain uses the existing bounded dialogue repair',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('他说很喜欢合奏，今天排到第三段了。'),calls=[];
 const run=choiceDialogueRequest(async(_agent,_signal,o)=>{
  calls.push(o.purpose??'draft');
  if(o.purpose==='conversation-review'){
   const packet=JSON.parse(o.messages[1].content[0].text),hasClaim=packet.draft==='他一定最喜欢第三段。';
   return {rid:randomUUID(),text:serialize({decision:'accept',issues:[],personReadings:hasClaim?[{unitId:'R1',holder:'other',claim:'一定最喜欢第三段',support:'inferred',wording:'stated',quote:''}]:[]})};
  }
  return {rid:randomUUID(),text:serialize({reply:calls.length===1?'他一定最喜欢第三段。':'一起合奏听着挺好玩。'})};
 });
 const reply=await run(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(reply.text,'一起合奏听着挺好玩。');
 assert.deepEqual(calls,['draft','conversation-review','conversation-style-repair','conversation-review']);
});
await test('A rejected purely social draft is replaced from original speech without copying its invented circumstances',async f=>{
 f.agent.factory.conversationReview=true;
 const past=f.owner('认识好几年的同事今天来了。'),input=f.owner('他帮我搬了箱书。'),draft='总算干干净净的。他就是要让你佩服他。',calls=[];
 const run=choiceDialogueRequest(async(_agent,_signal,o)=>{
  calls.push(o.purpose??'draft');const packet=JSON.parse(o.messages[1].content[0].text);
  if(o.purpose==='conversation-style-repair'){
   assert.equal(packet.previousOwnerInput,past.content[0].text);
   assert.equal(packet.currentInput[0].text,input.content[0].text);
   assert.equal('draft' in packet,false);assert.equal('issues' in packet,false);
   return {rid:randomUUID(),text:serialize({reply:'有人一起搬就轻松多了。'})};
  }
  if(o.purpose==='conversation-review'){
   const rejecting=packet.draft===draft;
   return {rid:randomUUID(),text:serialize({decision:rejecting?'revise':'accept',unitChecks:packet.replyUnits.map(({id})=>({id,purpose:rejecting&&id==='R2'?'needs-correction':'social',basis:'合成回执。'})),issues:rejecting?[{kind:'unsupported-memory-certainty',span:'让你佩服他',reason:'原话没有说动机。'}]:[],personReadings:rejecting?[{unitId:'R2',holder:'other',claim:'让你佩服他',wording:'stated',support:'inferred'}]:[]})};
  }
  return {rid:randomUUID(),text:serialize({reply:draft})};
 });
 const reply=await run(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input],[f.row(past)]))});
 assert.equal(reply.text,'有人一起搬就轻松多了。');assert.deepEqual(calls,['draft','conversation-review','conversation-style-repair','conversation-review']);
});
for(const withState of [false,true])await test('A late reply drops an invented excuse and keeps its reviewed apology'+(withState?' despite optional state':' without optional state'),async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('刚才等了你半天。'),past=f.past('晚上好。'),calls=[];
 const apology='抱歉让你久等了。',excuse='刚才在楼下找钥匙。',draft=apology+excuse;
 const run=choiceDialogueRequest(async(_agent,_signal,o)=>{
  const packet=JSON.parse(o.messages[1].content[0].text);calls.push(o.purpose??'draft');
  if(o.purpose==='conversation-review'){
   assert.equal(packet.history[0].id,past.id);
   const rejecting=packet.draft===draft;
   return {rid:randomUUID(),text:serialize({decision:rejecting?'revise':'accept',issues:rejecting?[{kind:'unsupported-self-experience',span:'在楼下找钥匙',reason:'这件事没有记录。'}]:[],unitChecks:packet.replyUnits.map(({id})=>({id,purpose:id==='R1'?'social':'needs-correction'}))})};
  }
  if(o.purpose==='conversation-style-repair'){
   assert.deepEqual(packet,{currentInput:[{role:'user',text:'刚才等了你半天。'}],socialText:[apology]});
   return {rid:randomUUID(),text:serialize({reply:apology})};
  }
  return {rid:randomUUID(),text:serialize({reply:draft,...(withState?{dialogue:{focus:'久等'},choice:{stance:'agree'}}:{})})};
 });
 const result=await run(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input],[past]))});
 assert.equal(result.text,apology);assert.equal(result.dialogueState,undefined);assert.equal(result.relationshipDecision,undefined);assert.equal(f.scored(),0);
 assert.deepEqual(calls,['draft','conversation-review','conversation-style-repair','conversation-review']);
});
await test('Social editing cannot replace a requested quote, answer, tool result, or an ambiguously located finding',async f=>{
 f.agent.factory.conversationReview=true;
 for(const [purpose,tool,ambiguous] of [['requested-format',false,false],['answer',false,false],['social',true,false],['social',false,true]]){
  const input=f.owner('聊聊刚才那句话。'),keep='那句话是“久等了”。',excuse='我刚才去散步了。',draft=keep+excuse+(ambiguous?excuse:''),calls=[];
  const data=f.payload([input]);if(tool)data.capabilityObservations=[{tool:'fixture-read',status:'completed',result:{value:'久等了'}}];
  const result=await choiceDialogueRequest(async(_agent,_signal,o)=>{
   const packet=JSON.parse(o.messages[1].content[0].text);calls.push(o.purpose??'draft');
   if(o.purpose==='conversation-review'){
    const rejecting=packet.draft===draft;
    return {rid:randomUUID(),text:serialize({decision:rejecting?'revise':'accept',issues:rejecting?[{kind:'unsupported-self-experience',span:excuse,reason:'没有记录。'}]:[],unitChecks:packet.replyUnits.map(({id})=>({id,purpose:id==='R1'?purpose:'needs-correction'}))})};
   }
   if(calls.length>1){assert.equal(packet.dialogueRepair.conversationIssues[0].span,excuse);if(tool)assert.equal(packet.capabilityObservations[0].tool,'fixture-read');}
   return {rid:randomUUID(),text:serialize({reply:calls.length===1?draft:keep})};
  })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(data)});
  assert.equal(result.text,keep);assert.deepEqual(calls,['draft','conversation-review','draft','conversation-review']);
 }
});
await test('An edited social reply with a new invented cause is held after independent review',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('让人好等。'),calls=[];
 await assert.rejects(choiceDialogueRequest(async(_agent,_signal,o)=>{
  calls.push(o.purpose??'draft');
  if(o.purpose==='conversation-review'){
   const {replyUnits}=JSON.parse(o.messages[1].content[0].text);
   return {rid:randomUUID(),text:serialize({decision:'revise',issues:[{kind:'unsupported-self-experience',span:replyUnits[1].text,reason:'没有这次经历的依据。'}],unitChecks:replyUnits.map(({id})=>({id,purpose:id==='R1'?'social':'needs-correction'}))})};
  }
  return {rid:randomUUID(),text:serialize({reply:'让你久等了。'+(o.purpose==='conversation-style-repair'?'电话响了。':'我刚跑了趟银行。')})};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/CONVERSATION_REVIEW_REJECTED/);
 assert.deepEqual(calls,['draft','conversation-review','conversation-style-repair','conversation-review']);
});
await test('Only an independently confirmed pause changes the canonical text of a plain social reply',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('我刚下班。跟我打声招呼，问问我晚饭吃了没。');
 const dinner='下班啦——晚饭吃了没？这天气凉下来，吃点热的最好。';
 const example='按理说这句该我来催你——忙归忙，这会儿肚子饿没饿着？';
 for(const [draft,hint,purpose,expected] of [
  [dinner,'confirm','social',dinner.replace('——','，')],[example,'confirm','answer',example.replace('——','，')],
  [dinner,'omit','social',dinner],[dinner,'invalid','social',dinner],[dinner,'misplaced','social',dinner],
  [dinner,'wrong-id','social',dinner],[dinner,'excerpt','social',dinner],
  [dinner,'confirm','necessary-context',dinner],[dinner,'confirm','requested-format',dinner],
 ]){
  const calls=[];
  const response=await choiceDialogueRequest(async(_agent,_signal,o)=>{
   calls.push(o.purpose??'draft');
   if(o.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
   const packet=JSON.parse(o.messages[1].content[0].text),candidate=packet.casualPauseCandidate;
   assert.equal(candidate.id,'pause-R1');assert.equal(candidate.unitId,'R1');assert(draft.includes(candidate.span));assert(candidate.span.includes('——'));
   const unitChecks=packet.replyUnits.map(({id})=>({id,purpose,...(hint==='misplaced'?{casualPause:candidate.id}:{})}));
   const casualPause={confirm:candidate.id,invalid:{span:'整句改写'},'wrong-id':'pause-R9',excerpt:'下班啦——'}[hint];
   return {rid:randomUUID(),text:serialize({decision:'accept',issues:[],unitChecks,casualPause})};
  })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
  assert.equal(response.text,expected);assert.deepEqual(calls,['draft','conversation-review']);
 }
});
await test('A punctuation hint cannot change quoted, recalled, formatted, explanatory or literary text',async f=>{
 f.agent.factory.conversationReview=true;
 const phrase='雨刚停——我们走吧。',walk='一起走走。';
 for(const [current,draft,prior] of [
  ['只回引号里的原文，连标点也照抄：“雨刚停——我们走吧。”',phrase],
  ['我想说雨刚停——我们走吧。',phrase],
  ['请照原句说一遍。',phrase],
  [walk,phrase,'雨刚停——我们走吧。'],[walk,phrase,{role:'assistant',text:phrase}],
  [walk,'她说“雨刚停——我们走吧”。'],[walk,'雨刚停——我们走吧。\n\n要不要去河边？'],
  [walk,'雨刚停——我们走吧。\n---'],[walk,'读作 `雨刚停——我们走吧`。'],
  [walk,'结果是甲——乙=丙。'],[walk,'刚好——我们走吧——去河边？'],
  ['写首诗。','雨打芭蕉——月照东楼。'],['解释一下这个停顿。',phrase],['保留指定格式。',phrase],
 ]){
  const input=f.owner(current),history=typeof prior==='string'?[f.row(f.owner(prior))]:prior?[f.past(prior.text)]:[];
  const calls=[];
  const result=await choiceDialogueRequest(async(_agent,_signal,o)=>{
   calls.push(o.purpose??'draft');
   if(o.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:draft})};
   const packet=JSON.parse(o.messages[1].content[0].text);
   assert.equal(packet.casualPauseCandidate,undefined);
   return {rid:randomUUID(),text:serialize({decision:'accept',issues:[],casualPause:'pause-R1',unitChecks:packet.replyUnits.map(({id})=>({id,purpose:'social'}))})};
  })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input],history))});
  assert.equal(result.text,draft);assert.deepEqual(calls,['draft','conversation-review']);
 }
});
await test('A reviewer copying only the conjecture without its hedge clarifies its enum once and keeps the reply',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('我表哥用旧报纸包了一盆花。'),calls=[];
 const run=choiceDialogueRequest(async(_agent,_signal,o)=>{
  calls.push(o.purpose??'draft');
  if(o.purpose!=='conversation-review')return {rid:randomUUID(),text:serialize({reply:'我猜他是为了保护花瓣。'})};
  const packet=JSON.parse(o.messages[1].content[0].text),wording=packet.protocolRepair?'possible':'他是为了保护花瓣';
  return {rid:randomUUID(),text:serialize({decision:'accept',issues:[],personReadings:[{unitId:'R1',wording,support:'inferred'}]})};
 });
 const reply=await run(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(reply.text,'我猜他是为了保护花瓣。');
 assert.deepEqual(calls,['draft','conversation-review','conversation-review']);
});
await test('Review retains original speaker identity separately from the current reply perspective',f=>{
 const sourceId=randomUUID(),packet=JSON.parse(reviewMessages({input:[f.owner('是谁先提的？')],capabilityObservations:[{tool:'search-conversation-memory',status:'completed',result:{value:{kind:'conversation-memory-search',coverage:{semanticCompleteness:false},matches:[{sourceId,speaker:'user',text:'我先提的。',at:1,excerpted:false}]}}}]},'我先提的。')[1].content[0].text);assert.deepEqual(packet.speechPerspective,{draftSpeaker:'assistant',addressee:'user',quotedTextRetainsSourceSpeaker:true});assert.equal(packet.memoryLookups[0].matches[0].sourceId,sourceId);assert.equal(packet.memoryLookups[0].matches[0].speaker,'user');assert.equal(packet.memoryLookups[0].matches[0].text,'我先提的。');
});
for(const [kind,first,next] of [
 ['speaker-attribution','我先说过这件事。','是你先提到的。'],
 ['off-topic-redundancy','周日下午四点。总之就是周日下午四点。','周日下午四点。']
])await test('A semantic issue is repaired once without a fixed reply branch: '+kind,async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('回顾一下刚才的约定。');let drafts=0,reviews=0;const response=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;return {rid:randomUUID(),text:serialize(reviews===1?{decision:'revise',issues:[{kind,span:first,reason:'与实际来源归属或本轮所问不符。'}]}:{decision:'accept',issues:[]})};}return {rid:randomUUID(),text:serialize({reply:++drafts===1?first:next})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(response.text,next);assert.equal(drafts,2);assert.equal(reviews,2);
});
for(const [inputText,reply] of [
 ['我提过两家店，帮我选条从那儿回家的路线。','你准备从哪家店出发？'],
 ['我想玩快问快答。轮到你问我了。','今晚的甜点，你会选哪一个？'],
 ['引用一下我说的话。','你说的是“我先提的”。'],
 ['为什么没查到不能说从来没提过？','查找只覆盖与线索匹配的记录，所以没查到不能证明历史上从没说过。'],
 ['帮我对比新旧安排。','原来周五在东门，后来改成周日下午在北门。']
])await test('Accepted relevant content is preserved without pronoun or tail rewriting: '+inputText,async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner(inputText);let calls=0;const response=await choiceDialogueRequest(async(_a,_s,o)=>{calls++;return {rid:randomUUID(),text:serialize(o.purpose==='conversation-review'?{decision:'accept',issues:[]}:{reply})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(response.text,reply);assert.equal(calls,2);
});
await test('Live review requires a bounded assessment instead of a bare accept',()=>{
 const reply='自然回复。';for(const value of [{decision:'accept',issues:[]},{assessment:' ',decision:'accept',issues:[]},{assessment:'a'.repeat(481),decision:'accept',issues:[]}])assert.throws(()=>validateReview(JSON.stringify(value),reply,{requireAssessment:true}),/INVALID_CONVERSATION_REVIEW/);assert.equal(validateReview(serialize({assessment:'用户只在问候，草稿直接回应且无历史归属。',decision:'accept',issues:[]}),reply,{requireAssessment:true}).decision,'accept');
});
await test('An unassessed accept remains unverified rather than becoming a false review success',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好。');const result=await choiceDialogueRequest(async(_a,_s,o)=>({rid:randomUUID(),text:o.purpose==='conversation-review'?'{"decision":"accept","issues":[]}':serialize({reply:'尚未核验的回复。'})}))(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.dialogueQuality.status,'review-unavailable');assert.equal(result.dialogueState,undefined);assert(!f.audits.some(([,kind])=>kind==='conversation-review-completed'));assert.equal(f.db.prepare("SELECT count(*) n FROM outbox WHERE kind='assistant'").get().n,0);
});
await test('Review assessment is auditable and never appended to the chat reply',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好。'),assessment='本轮是问候，草稿直接回应，没有归属或执行断言。';const result=await choiceDialogueRequest(async(_a,_s,o)=>({rid:randomUUID(),text:serialize(o.purpose==='conversation-review'?{assessment,decision:'accept',issues:[]}:{reply:'你好。'})}))(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,'你好。');assert(f.audits.some(([,kind,data])=>kind==='conversation-review-completed'&&data.assessment===assessment));
});
await test('Inspection units preserve quoted text and do not rewrite the original reply',()=>{
 const reply='你说“是我先提出的”。\n那个人是你。',units=reviewReplyUnits(reply);assert.deepEqual(units,[{id:'R1',text:'你说“是我先提出的”。'},{id:'R2',text:'那个人是你。'}]);const packet=JSON.parse(reviewMessages({input:[]},reply)[1].content[0].text);assert.equal(packet.draft,reply);assert.deepEqual(packet.replyUnits,units);
});
await test('Every inspection unit must have a distinct valid receipt',()=>{
 const reply='必要答案。额外一句。',units=reviewReplyUnits(reply),base={assessment:'合成检查合同。',decision:'accept',issues:[],unitChecks:units.map(unit=>({id:unit.id,purpose:'answer',basis:'合成单元。'}))};assert.equal(validateReview(JSON.stringify(base),reply,{requireAssessment:true,units}).decision,'accept');
 for(const checks of [base.unitChecks.slice(0,1),[base.unitChecks[0],base.unitChecks[0]],[base.unitChecks[0],{...base.unitChecks[1],id:'unknown'}],[base.unitChecks[0],{...base.unitChecks[1],purpose:'anything'}]])assert.throws(()=>validateReview(JSON.stringify({...base,unitChecks:checks}),reply,{units}),/INVALID_CONVERSATION_REVIEW/);
});
await test('An unnecessary unit cannot be accepted and its correction retains an exact draft span',()=>{
 const reply='必要答案。多余说明。',units=reviewReplyUnits(reply),base={assessment:'后一句无本轮作用。',decision:'accept',issues:[],unitChecks:[{id:'R1',purpose:'answer',basis:'回答当前所问。'},{id:'R2',purpose:'unnecessary',basis:'移除后不损失所问答案。'}]};assert.throws(()=>validateReview(JSON.stringify(base),reply,{units}),/INVALID_CONVERSATION_REVIEW/);assert.equal(validateReview(JSON.stringify({...base,decision:'revise',issues:[{kind:'off-topic-redundancy',span:'多余说明。',reason:'不回答本轮问题。'}]}),reply,{units}).decision,'revise');
});
await test('A comma-connected claim is checked separately without rewriting punctuation or quotes',()=>{
 const reply='你说“第一项，第二项”；我引用原话。另一个判断，属于另一分句。';const units=reviewReplyUnits(reply);assert.equal(units.map(x=>x.text).join(''),reply);assert.deepEqual(units.slice(-2).map(x=>x.text),['另一个判断，','属于另一分句。']);assert.equal(JSON.parse(reviewMessages({input:[]},reply)[1].content[0].text).draft,reply);
});
await test('Reviewer receives dynamic speaker names but no actor role-playing instructions',f=>{
 const profile={name:'人物-'+randomUUID(),ownerName:'用户-'+randomUUID(),role:'maintain a stubborn role',corePrompt:'never admit errors',relationship:'always defend old conclusions'};const packet=JSON.parse(reviewMessages({persona:{profile},input:[f.owner('核对一下原话。')]},'自然答复。')[1].content[0].text);assert.deepEqual(packet.persona,{name:profile.name,ownerName:profile.ownerName});assert(!JSON.stringify(packet).includes(profile.corePrompt));
});
await test('A malformed review is corrected once against the same draft before publication',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好。');let drafts=0,reviews=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose!=='conversation-review'){drafts++;return {rid:randomUUID(),text:serialize({reply:'你好。'})};}reviews++;const packet=JSON.parse(o.messages[1].content[0].text);assert.equal(packet.draft,'你好。');if(reviews===1)return {rid:randomUUID(),text:'invalid fixture'};assert.equal(packet.protocolRepair.diagnostic.reason,'invalid-json');assert.equal(packet.protocolRepair.invalidOutput,true);assert.equal(packet.protocolRepair.previousOutput,'invalid fixture');return {rid:randomUUID(),text:serialize({decision:'accept',issues:[]})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(result.text,'你好。');assert.equal(drafts,1);assert.equal(reviews,2);assert(f.audits.some(([,kind,r])=>kind==='conversation-review-completed'&&r.protocolRepairs===1));assert(f.ends.some(([,r])=>r.failureFacts?.validationDiagnostic?.reason==='invalid-json'));
});
await test('A review transport failure is not treated as a malformed-receipt retry',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好。');let reviews=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;throw Error('MODEL_EXECUTION_FAILED');}return {rid:randomUUID(),text:serialize({reply:'保留模型原话。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(reviews,1);assert.equal(result.text,'保留模型原话。');assert.equal(result.dialogueQuality.status,'review-unavailable');
});
await test('Cancellation after malformed review cannot dispatch the correction request',async f=>{
 f.agent.factory.conversationReview=true;const controller=new AbortController(),input=f.owner('你好。');let reviews=0;await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;controller.abort(Error('USER_PREEMPTED'));return {rid:randomUUID(),text:'invalid fixture'};}return {rid:randomUUID(),text:serialize({reply:'未发送。'})};})(f.agent,controller.signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/USER_PREEMPTED/);assert.equal(reviews,1);
});
await test('Review diagnostic distinguishes unit omission and keeps raw prose out of failure facts',()=>{
 const reply='第一项，第二项。',value={assessment:'fixture',decision:'accept',issues:[],unitChecks:[{id:'R1',purpose:'answer',basis:'fixture'}]};let error;try{validateReview(JSON.stringify(value),reply,{units:reviewReplyUnits(reply)});}catch(e){error=e;}assert.equal(error.validationDiagnostic.reason,'invalid-unit-count-or-duplicates');assert(!JSON.stringify(error.validationDiagnostic).includes(reply));
});
await test('Known issue kinds in the purpose slot retain their rejection as a logged protocol alias',()=>{
 const reply='额外解释。',base={unitChecks:[{id:'R1',purpose:'unsolicited-meta-commentary',basis:'用户未问此处。'}],assessment:'多余解释。',decision:'revise',issues:[{kind:'unsolicited-meta-commentary',span:reply,reason:'不回应本轮问题。'}]};const parsed=validateReview(JSON.stringify(base),reply,{units:reviewReplyUnits(reply)});assert.equal(parsed.unitChecks[0].purpose,'needs-correction');assert.deepEqual(parsed.protocolNormalizations,[{unitId:'R1',from:'unsolicited-meta-commentary',to:'needs-correction'}]);assert.throws(()=>validateReview(JSON.stringify({...base,decision:'accept',issues:[]}),reply,{units:reviewReplyUnits(reply)}),/INVALID_CONVERSATION_REVIEW/);
});
await test('Current execution facts cannot be supplied by old assistant assertions or rejected requests',()=>{
 const packet=JSON.parse(reviewMessages({history:[{id:'old',role:'assistant',text:'我已经查询过了。'}],capabilityObservations:[{tool:'search-conversation-memory',status:'rejected',executed:false}]},'我查过了。')[1].content[0].text);assert.deepEqual(packet.currentExecution,{scope:'this-turn-only',completedTools:[],completedMemorySearch:false});
});
await test('Current repair feedback follows history and tool results once without becoming a new owner input',f=>{
 const input=f.owner('核对当前问题'),data=f.payload([input],[f.past('旧稿')]);data.capabilityObservations=[{tool:'read-example',status:'completed',result:{value:'tool evidence'}}];data.dialogueRepair={previousReply:'尚未发布的草稿',conversationIssues:[{kind:'off-topic-redundancy',span:'草稿',reason:'合成修正'}],unpublishedDraft:true};const ms=nativeDialogueMessages(f.messages(data));assert(ms.at(-1).content[0].text.includes('本轮未发布草稿'));assert(ms.at(-2).content[0].text.includes('本轮执行观测'));assert(!ms[1].content[0].text.includes('尚未发布的草稿'));assert.equal(JSON.stringify(ms).split('尚未发布的草稿').length-1,1);f.agent.factory.media={current:()=>[{id:randomUUID(),ref:{attachmentId:'sha256:fixture',width:10,height:10,bytes:10}}]};const attached=attachCurrentImages(ms,f.agent,{admittedIds:[input.id],requireCapability:false});assert.equal(imageContentCount(attached),1);assert(attached.at(-3).content.some(x=>x.type==='image'));assert(!attached.at(-1).content.some(x=>x.type==='image'));
});
await test('Review quotes normalize only unique whitespace differences without rewriting the reply',()=>{
 const reply='事实。追加说明，后半句。',value={assessment:'合成反馈。',decision:'revise',issues:[{kind:'off-topic-redundancy',span:'追加说明，\n\n后半句。',reason:'多余。'}]};const parsed=validateReview(JSON.stringify(value),reply);assert.equal(parsed.issues[0].span,'追加说明，后半句。');assert.equal(parsed.protocolNormalizations[0].kind,'quoted-whitespace');assert.equal(reply,'事实。追加说明，后半句。');assert.throws(()=>validateReview(JSON.stringify({...value,issues:[{...value.issues[0],span:'追加说明；后半句。'}]}),reply),/INVALID_CONVERSATION_REVIEW/);
});
await test('A whitespace-reformatted quote must not choose among ambiguous occurrences',()=>{
 const value={decision:'revise',issues:[{kind:'off-topic-redundancy',span:'两\n句',reason:'合成反馈'}]};assert.throws(()=>validateReview(JSON.stringify(value),'两句；两 句。'),/INVALID_CONVERSATION_REVIEW/);
});
await test('A reviewed residual style issue does not lose the owner reply after one correction',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好。');let drafts=0,reviews=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;return {rid:randomUUID(),text:serialize({decision:'revise',issues:[{kind:'off-topic-redundancy',span:'多余一句。',reason:'合成风格反馈。'}]})};}drafts++;return {rid:randomUUID(),text:serialize({reply:'你好。多余一句。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,'你好。多余一句。');assert.equal(drafts,2);assert.equal(reviews,2);assert.equal(result.dialogueQuality.status,'style-warning');assert(f.audits.some(([,kind])=>kind==='dialogue-quality-warning'));assert(!result.text.includes('style-warning'));
});
await test('Residual mixed style and execution falsehoods still cannot publish',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('帮我查一下。');let reviews=0;await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;return {rid:randomUUID(),text:serialize({decision:'revise',issues:[{kind:'off-topic-redundancy',span:'多余一句。',reason:'合成风格反馈。'},...(reviews>1?[{kind:'unsupported-tool-progress',span:'查好了。',reason:'本轮没有执行。'}]:[])]})};}return {rid:randomUUID(),text:serialize({reply:'查好了。多余一句。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/CONVERSATION_REVIEW_REJECTED/);assert.equal(reviews,2);assert(!f.audits.some(([,kind])=>kind==='dialogue-quality-warning'));
});
await test('Pure style correction edits the existing draft while its next review keeps the full admitted evidence',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('几点？'),past=f.past('与本轮编辑无关的旧措辞'),data=f.payload([input],[past]);data.capabilityObservations=[{tool:'fixture-read',status:'completed',result:{value:'实际结果'}}];let drafts=0,reviews=0;
 const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){const packet=JSON.parse(o.messages[1].content[0].text);assert.equal(packet.history[0].id,past.id);assert.equal(packet.observedTools[0].tool,'fixture-read');return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'off-topic-redundancy',span:'重复说明。',reason:'多余。'}]}:{decision:'accept',issues:[]})};}drafts++;if(drafts===2){assert.equal(o.purpose,'conversation-style-repair');const packet=JSON.parse(o.messages[1].content[0].text);assert.equal(packet.draft,'三点。重复说明。');assert(!JSON.stringify(o.messages).includes(past.text));assert.equal(packet.currentInput[0].text,'几点？');assert.equal(o.messages.contextReport.kind,'conversation-style-repair');}return {rid:randomUUID(),text:serialize({reply:drafts===1?'三点。重复说明。':'三点。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(data)});assert.equal(result.text,'三点。');assert.equal(drafts,2);assert.equal(reviews,2);
});
await test('An unsolicited second topic following a complete factual answer can be edited once and reviewed again',async f=>{
 f.agent.factory.conversationReview=true;
 const input=f.owner('四川的省会是哪个城市？');
 const answer='成都是四川的省会。';
 const draft=answer+'外号“蓉城”，火锅和茶馆都很出名。';
 const reviewed=[];
 const result=await rawChoiceDialogueRequest(async(_agent,_signal,options)=>{
   let value;
   if(options.purpose==='conversation-review'){
     const packet=JSON.parse(options.messages[1].content[0].text);
     reviewed.push(packet.draft);
     const complete=packet.draft===answer;
     const unitChecks=packet.replyUnits.map(({id},index)=>({id,purpose:index===0?'answer':'unnecessary'}));
     value={decision:complete?'accept':'revise',unitChecks,issues:complete?[]:[{kind:'off-topic-redundancy',span:draft.slice(answer.length),reason:'用户只问省会。'}]};
   }else{
     if(reviewed.length)assert.equal(options.purpose,'conversation-style-repair');
     value={reply:reviewed.length?answer:draft};
   }
   return {rid:randomUUID(),text:serialize(value)};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.deepEqual(reviewed,[draft,answer]);
 assert.equal(result.text,answer);
});
await test('A follow-up that the reviewer flags can be the entire draft, while the preceding question stays in the review evidence',async f=>{
 f.agent.factory.conversationReview=true;
 const last=f.past('你更喜欢哪一种？'),current=f.owner('今天换成看灯影了。');
 const draft='喜欢亮的还是暗的？',replacement='灯影一晃，气氛就变了。';
 const calls=[];
 const result=await choiceDialogueRequest(async(_agent,_signal,options)=>{
   const purpose=options.purpose??'dialogue';
   const packet=JSON.parse(options.messages[1].content[0].text);
   calls.push(purpose);
   let output;
   if(purpose==='conversation-review'){
     assert.equal(packet.history.find(row=>row.id===last.id)?.speaker,'assistant');
     output=packet.draft===draft?{decision:'revise',issues:[{kind:'off-topic-redundancy',span:draft,reason:'主人换了话题，这个二选一只为了再要一个答案。'}]}:{decision:'accept',issues:[]};
   }else if(purpose==='conversation-style-repair'){
     assert.equal(packet.currentInput[0].text,'今天换成看灯影了。');
     assert.equal(packet.issues[0].span,draft);
     output={reply:replacement};
   }else output={reply:draft};
   return {rid:randomUUID(),text:serialize(output)};
 })(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[current.id],messages:f.messages(f.payload([current],[last]))});
 assert.deepEqual(calls,['dialogue','conversation-review','conversation-style-repair','conversation-review']);
 assert.equal(result.text,replacement);
});
await test('A style editor cannot return a new capability action through the outer router',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好。');let drafts=0,reviews=0;const result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')return {rid:randomUUID(),text:serialize(++reviews===1?{decision:'revise',issues:[{kind:'off-topic-redundancy',span:'重复。',reason:'多余。'}]}:{decision:'accept',issues:[]})};drafts++;return {rid:randomUUID(),text:serialize(drafts===2?{capability:{tool:'not-authorized-by-editor',input:{}}}:{reply:drafts===1?'你好。重复。':'你好。'})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});assert.equal(result.text,'你好。');assert.equal(drafts,3);assert(f.ends.some(([,r])=>r.state==='validation-rejected'));
});
await test('Review retains the same admitted summary quotes and memory evidence without treating them as current execution',()=>{
 const summary={scope:'development',semanticValidation:'unverified-model-summary',sections:{decisions:[{text:'更正后的时间',sourceIds:['owner-old']}]},sources:[{id:'owner-old',role:'user',quote:'改到星期二。'}]},memories=[{id:'m',truth:'factual',refs:['owner-old'],payload:{text:'原始记忆'}}],memorySummaries=[{id:'s',truth:'inferred',refs:['owner-old']}],packet=JSON.parse(reviewMessages({input:[],history:[],conversationSummary:summary,domain:{memories,summaries:memorySummaries}},'星期二。')[1].content[0].text);assert.deepEqual(packet.recalledContext.conversationSummary,summary);assert.deepEqual(packet.recalledContext.memories,memories);assert.deepEqual(packet.recalledContext.memorySummaries,memorySummaries);assert.equal(packet.currentExecution.completedMemorySearch,false);assert.deepEqual(packet.memoryLookups,[]);assert.equal(JSON.parse(reviewMessages({input:[]},'不知道。')[1].content[0].text).recalledContext.conversationSummary,null);
});
await test('An issue using a unit-purpose label without unit receipts stays blocking',()=>{
 for(const kind of ['unnecessary','needs-correction']){const parsed=validateReview(JSON.stringify({decision:'revise',issues:[{kind,span:'有疑问的内容。',reason:'合成核验。'}]}),'有疑问的内容。');assert.equal(parsed.issues[0].kind,'unclassified-review-issue');assert.equal(parsed.protocolNormalizations[0].from,kind);}
});
await test('Only corroborated optional text recovers a misplaced unnecessary issue label',()=>{
  const reply='两场是分开的，取件处也分开。你想查哪个？说一声就行。';
  const units=reviewReplyUnits(reply);
  const purposes=['unnecessary','unnecessary','answer','unnecessary'];
  function kindFor(span,kinds=purposes,label='unnecessary',draft=reply){
    const reviewedUnits=reviewReplyUnits(draft);
    const unitChecks=reviewedUnits.map(({id},index)=>({id,purpose:kinds[index],basis:'本轮独立核对。'}));
    const data={decision:'revise',unitChecks,issues:[{kind:label,span,reason:'检查定位。'}]};
    return validateReview(JSON.stringify(data),draft,{units:reviewedUnits}).issues[0].kind;
  }
  const redundant=units[0].text+units[1].text;
  assert.equal(kindFor(redundant),'off-topic-redundancy');
  assert.equal(kindFor(units[3].text),'off-topic-redundancy');
  assert.equal(kindFor(units[1].text+units[2].text),'unclassified-review-issue');
  assert.equal(kindFor(redundant,['unnecessary','unnecessary','answer','needs-correction']),'unclassified-review-issue');
  assert.equal(kindFor(redundant,purposes,'needs-correction'),'unclassified-review-issue');
  assert.equal(kindFor('说一声。',['answer','unnecessary'],'unnecessary','说一声。说一声。'),'unclassified-review-issue');
});
await test('Review sees the same neighbouring original correction as the reply generator',()=>{
 const hit={sourceId:'source-old',speaker:'user',at:10,order:1,text:'合成约定周二。',excerpted:false},neighbor={sourceId:'source-change',speaker:'user',at:20,order:2,text:'改到周四。',excerpted:false,adjacentTo:'source-old',relation:'following-user-speech'};
 const packet=JSON.parse(reviewMessages({input:[],capabilityObservations:[{tool:'search-conversation-memory',status:'completed',result:{value:{kind:'conversation-memory-search',coverage:{semanticCompleteness:false},queries:['约定'],matches:[hit],context:[neighbor]}}}]},'周四。')[1].content[0].text);assert.deepEqual(packet.memoryLookups[0].matches,[hit]);assert.deepEqual(packet.memoryLookups[0].context,[neighbor]);assert.equal(packet.memoryLookups[0].semanticCompleteness,false);
});
await test('Leading annotations receive their own review unit without changing the reply',()=>{
 const text='【合成标记 X9】有用答案，第二部分。';const units=reviewReplyUnits(text);
 assert.deepEqual(units.map(x=>x.text),['【合成标记 X9】','有用答案，','第二部分。']);assert.equal(units.map(x=>x.text).join(''),text);
 assert.deepEqual(reviewReplyUnits('[requested label]Useful answer.').map(x=>x.text),['[requested label]','Useful answer.']);
 assert.deepEqual(reviewReplyUnits('请引用【一段原话】。').map(x=>x.text),['请引用【一段原话】。']);
 const receipt=validateReview(JSON.stringify({unitChecks:units.map(x=>({id:x.id,purpose:'requested-format',basis:'用户明确要求逐字引用该内容。'})),assessment:'按本轮引用要求保留。',decision:'accept',issues:[]}),text,{requireAssessment:true,units});assert.equal(receipt.decision,'accept');
});
await test('Partial memory coverage stays explicit even when no search was called in this turn',()=>{
 for(const data of [{input:[]},{input:[],history:[{id:'partial',role:'user',text:'合成爱好。'}],conversationSummary:{sections:{topics:[]}}}]){
  const packet=JSON.parse(reviewMessages(data,'这项细节还不清楚。')[1].content[0].text);
  assert.equal(packet.recalledContext.coverage.completeHistory,false);assert.equal(packet.recalledContext.coverage.absenceIsProof,false);assert.equal(packet.currentExecution.completedMemorySearch,false);
 }
});
await test('Image follow-up availability is explicit without replaying old attachments',f=>{
 const input=f.owner('再看一下那张图。'),data={input:[input],persona:f.persona(),history:[{id:'old-image',role:'user',text:'历史图片',content:[{type:'image',attachment:{id:'old'}}]}]};
 const assembled=contextMessages(f.agent,'foreground','test',data),packet=JSON.parse(assembled[1].content[0].text),review=JSON.parse(reviewMessages(data,'请把图再发一下。')[1].content[0].text);
 assert.equal(packet.imageInputContext.currentImageCount,0);assert.equal(packet.imageInputContext.historicalImagesReplayed,false);assert.deepEqual(packet.imageInputContext,review.imageInputContext);
 assert.equal(imageContentCount(assembled),0);
 const withImage={...data,input:[{...input,content:[...input.content,{type:'image',attachment:{id:'new'}}]}]};
 assert.equal(JSON.parse(reviewMessages(withImage,'收到图了。')[1].content[0].text).imageInputContext.currentImageCount,1);
});
await test('One built-in foreground voice guide preserves custom skills and legacy fallback',async f=>{
 f.journal.transaction=fn=>fn();const skills=new SkillStore(f.journal);
 await skills.save(f.id,{name:'custom-voice',content:'用户自己的表达约定',sourceType:'manual',loadMode:'compact',scopes:['foreground']});
 assert.equal(skills.prompt(f.id,'behavior:unconfigured',''), '');
 assert(skills.prompt(f.id,'foreground','你好').includes('不授予权限'));
 let prompt=skills.prompt(f.id,'foreground','你好');assert(prompt.includes('<skill name="human-dialogue"'));assert(!prompt.includes('<skill name="zhiqiu-expression"'));assert(prompt.includes('用户自己的表达约定'));assert(!prompt.includes('<skill name="humanizer"'));
 assert(skills.prompt(f.id,'foreground','humanizer').includes('<skill name="humanizer"'));assert(skills.prompt(f.id,'chat').includes('<skill name="zhiqiu-expression"'));
 skills.toggle(f.id,'human-dialogue',false,skills.get(f.id,'human-dialogue').version);prompt=skills.prompt(f.id,'foreground');assert(!prompt.includes('<skill name="human-dialogue"'));assert(prompt.includes('<skill name="zhiqiu-expression"'));assert(prompt.includes('用户自己的表达约定'));
});
await test('Expression status reports the enabled scopes and ordinary foreground injection size',async f=>{
 f.journal.transaction=fn=>fn();
 const store=new SkillStore(f.journal);
 const status=()=>expressionStatus(store,f.id);
 const disable=name=>store.toggle(f.id,name,false,store.get(f.id,name).version);
 assert.equal(status().promptUtf8Bytes,Buffer.byteLength(store.prompt(f.id,'foreground','你好')));
 disable('human-dialogue');disable('zhiqiu-expression');
 assert.equal(status().activeMode,'on-demand');assert.equal(status().promptUtf8Bytes,0);
 assert.deepEqual(status().phases,store.get(f.id,'humanizer').scopes);
 disable('humanizer');
 assert.equal(status().enabled,false);assert.equal(status().activeMode,'disabled');
 assert.deepEqual(status().phases,[]);
});
await test('Humanizer loads for editing requests and returns the requested deliverable',async f=>{
 f.journal.transaction=fn=>fn();const skills=new SkillStore(f.journal);
 const prompt=input=>skills.prompt(f.id,'foreground',input);
 for(const input of ['老师说历史会被改写。','不要润色，原样发。','“帮我润色下面这段”是什么意思？','润色这段是什么意思？','这个 humanizer 是做什么的？','请把“润色”翻译成英语','把这段原文不要改写','/humanizer-custom 文章',['帮我润色下面这段','还是不要润色，原样发']]){
   assert(!prompt(input).includes('<skill name="humanizer"'),input);
 }
 for(const input of ['帮我润色下面这段','请把这段改写得更自然','帮我润色一下。','能帮我润色一下吗？','可以帮我改写这段话吗？','帮我润色邮件','帮我润色这句话：“这是什么意思？”','改写：示例','润色\n这是原文','/humanizer','请用 Humanizer 处理这封信',['在吗','帮我润色下面这段','明天开会']]){
   const actual=prompt(input);assert(actual.includes('<skill name="humanizer"'),input);
   assert(actual.includes('Return the final edited text.'));
   assert(!actual.includes('Return the draft, a short list of remaining patterns'));
 }
 assert(skills.get(f.id,'humanizer').content.includes('Return the draft, a short list of remaining patterns'));
 const registered=new Map();
 const detach=skills.attachRegistry({register(def){registered.set(def.name,def);return ()=>registered.delete(def.name);}},f.id);
 assert(registered.get('humanizer').content.includes('Return the final edited text.'));
 detach();
 await skills.save(f.id,{name:'personal-method',content:'自定义方法',triggers:['改写']});
 assert(prompt('老师说历史会被改写。').includes('<skill name="personal-method"'));
 skills.toggle(f.id,'humanizer',false,skills.get(f.id,'humanizer').version);
 assert(!prompt('帮我润色下面这段').includes('<skill name="humanizer"'));
});
await test('skill budget skips the oversized item and still admits a later complete method',async f=>{
 const skills=new SkillStore(f.journal);
 const definition=(name,content)=>({name,content,enabled:true,loadMode:'compact',scopes:['foreground'],version:1});
 const methods=[definition('first','a'.repeat(90000)),definition('large','b'.repeat(50000)),definition('last','小提示')];
 const prompt=skills.prompt(f.id,'foreground','',methods);
 assert(prompt.includes('<skill name="first"'));assert(!prompt.includes('<skill name="large"'));assert(prompt.includes('<skill name="last"'));
 const room=131072-Buffer.byteLength(prompt);
 methods[2].content+='c'.repeat(room);
 assert.equal(Buffer.byteLength(skills.prompt(f.id,'foreground','',methods)),131072);
 methods[2].content+='!';
 assert(!skills.prompt(f.id,'foreground','',methods).includes('<skill name="last"'));
});
await test('DSH registry follows persisted built-in skill switches across detach, reattach and local name collisions',async f=>{
 const ctx=new Context(),fibers=[];
 f.journal.transaction=fn=>fn();
 const store=new SkillStore(f.journal);
 const toggle=(name,enabled)=>store.toggle(f.id,name,enabled,store.get(f.id,name).version);
 const human={name:'skill-switch-test',inject:['skills'],apply(scoped){
   scoped.effect(()=>store.attachRegistry(scoped.skills,f.id));
 }};
 try{
   fibers.push(await ctx.plugin(SkillRegistry));
   fibers.push(await ctx.plugin({name:'independent-skill-test',inject:['skills'],apply(scoped){
     scoped.skills.register({name:'humanizer',description:'A separate plugin with the same name',content:'Independent skill.',source:'runtime',provider:'another-plugin'});
   }}));
   toggle('human-dialogue',false);
   fibers.push(await ctx.plugin(human));
   assert.equal(await ctx.skills.get('human-dialogue'),undefined);
   assert.equal((await ctx.skills.get('humanizer')).provider,'another-plugin');
   const original=await ctx.skills.get('zhiqiu-expression');
   assert.equal(original.provider,'become-human-expression');
   assert.equal(original.resourceBase.kind,'directory');
   toggle('zhiqiu-expression',false);
   toggle('humanizer',false);
   assert.equal(await ctx.skills.get('zhiqiu-expression'),undefined);
   assert.equal((await ctx.skills.get('humanizer')).provider,'another-plugin');
   toggle('human-dialogue',true);
   assert.equal((await ctx.skills.get('human-dialogue')).provider,'become-human-expression');
   await fibers.pop().dispose();
   assert.equal(await ctx.skills.get('human-dialogue'),undefined);
   assert.equal((await ctx.skills.get('humanizer')).provider,'another-plugin');
   fibers.push(await ctx.plugin(human));
   assert.equal((await ctx.skills.get('human-dialogue')).provider,'become-human-expression');
   assert.equal(await ctx.skills.get('zhiqiu-expression'),undefined);
 }finally{for(const fiber of fibers.reverse())await fiber.dispose();}
});
await test('Review cooldown skips only auxiliary calls and recovers after its deadline',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');let reviews=0,drafts=0;
 const run=choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;if(reviews===1)throw Error('EMPTY_MODEL_OUTPUT');return {rid:randomUUID(),text:serialize({decision:'accept',issues:[]})};}drafts++;return {rid:randomUUID(),text:serialize({reply:'你好呀。'})};});
 const options={lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))};
 const first=await run(f.agent,new AbortController().signal,options),second=await run(f.agent,new AbortController().signal,options);assert.equal(reviews,1);assert.equal(drafts,2);assert.equal(first.dialogueQuality.reason,'review-service-unavailable');assert.equal(second.dialogueQuality.reason,'review-cooldown');
 const record=f.journal.value(f.id,'conversationReviewCooldown');assert(record.until>Date.now());f.journal.put(f.id,'conversationReviewCooldown',{...record,until:Date.now()-1});
 const third=await run(f.agent,new AbortController().signal,options);assert.equal(reviews,2);assert.equal(drafts,3);assert.equal(third.dialogueQuality,undefined);assert.equal(f.journal.value(f.id,'conversationReviewCooldown',null),null);
});
await test('Changing the selected model rechecks immediately rather than inheriting another route cooldown',async f=>{
 f.agent.factory.conversationReview=true;let model='model-a',reviews=0;f.agent.factory.management={options:()=>({provider:'fixture',model})};const input=f.owner('你好'),run=choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;if(reviews===1)throw Error('REQUEST_TIMEOUT');return {rid:randomUUID(),text:serialize({decision:'accept',issues:[]})};}return {rid:randomUUID(),text:serialize({reply:'你好。'})};}),options={lane:'foreground',messages:f.messages(f.payload([input]))};
 await run(f.agent,new AbortController().signal,options);model='model-b';await run(f.agent,new AbortController().signal,options);assert.equal(reviews,2);
});
await test('Degraded dialogue does not commit optional focus or relationship changes',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好'),result=await choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review')throw Error('MODEL_EXECUTION_FAILED');return {rid:randomUUID(),text:serialize({reply:'你好。',dialogue:{focus:'待核对焦点'},choice:{stance:'agree'}})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))});
 assert.equal(result.text,'你好。');assert.equal(result.dialogueState,undefined);assert.equal(result.relationshipDecision,undefined);assert.equal(result.dialogueQuality.status,'review-unavailable');
});
await test('A known semantic rejection remains blocked when its correction cannot be reviewed',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('晚上好');let reviews=0;
 await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){if(++reviews===1)return {rid:randomUUID(),text:serialize({decision:'revise',issues:[{kind:'unsupported-self-experience',span:'我去店里',reason:'未发生线下消费'}]})};throw Error('MODEL_EXECUTION_FAILED');}return {rid:randomUUID(),text:serialize({reply:reviews===0?'我去店里喝了咖啡。':'我刚才说的是另一回事。'})};})(f.agent,new AbortController().signal,{lane:'foreground',messages:f.messages(f.payload([input]))}),/MODEL_EXECUTION_FAILED/);
 assert.equal(reviews,2);assert(f.ends.some(([,r])=>r.error==='CONVERSATION_REVIEW_UNAVAILABLE'&&r.state==='failed'));assert(f.audits.some(([,kind,data])=>kind==='conversation-review-unavailable'&&data.disposition==='held'));
});
await test('Declared speaker attribution validation still rejects while review is unavailable',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('这是我说的。');let reviews=0;
 await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){reviews++;throw Error('MODEL_EXECUTION_FAILED');}return {rid:randomUUID(),text:serialize({reply:'这是我说的。',dialogue:{attributions:[{messageId:input.id,speaker:'assistant',span:'这是我说的'}]}})};})(f.agent,new AbortController().signal,{lane:'foreground',admittedIds:[input.id],messages:f.messages(f.payload([input]))}),/INVALID_DIALOGUE_STATE/);assert.equal(reviews,1);
});
await test('A missing primary reply is not manufactured by the review fallback',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');await assert.rejects(choiceDialogueRequest(async()=>{throw Error('EMPTY_MODEL_OUTPUT');})(f.agent,new AbortController().signal,{lane:'foreground',messages:f.messages(f.payload([input]))}),/EMPTY_MODEL_OUTPUT/);assert.equal(f.journal.value(f.id,'conversationReviewCooldown',null),null);
});
await test('A changed epoch during review cannot publish or enter fallback',async f=>{
 f.agent.factory.conversationReview=true;const input=f.owner('你好');let epoch=1;f.agent.desired=()=>({epoch});await assert.rejects(choiceDialogueRequest(async(_a,_s,o)=>{if(o.purpose==='conversation-review'){epoch=2;throw Error('STALE_EPOCH');}return {rid:randomUUID(),text:serialize({reply:'旧轮回复'})};})(f.agent,new AbortController().signal,{epoch:1,lane:'foreground',messages:f.messages(f.payload([input]))}),/STALE_EPOCH/);assert.equal(f.journal.value(f.id,'conversationReviewCooldown',null),null);
});
const report={at:new Date().toISOString(),passed:tests.filter(t=>t.passed).length,failed:tests.filter(t=>!t.passed).length,cases:tests,scope:'Synthetic stores and model protocols; no production, actual model, IM or restart.'};console.log(serialize(report));if(report.failed)process.exitCode=1;

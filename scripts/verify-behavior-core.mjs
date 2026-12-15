import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const anchor=process.env.BH_TEST_DEPENDENCY_ANCHOR??path.resolve('plugins/become-human-web/manager.mjs');
const hook=registerHooks({resolve(name,context,next){try{return next(name,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||name.startsWith('.')||name.includes(':'))throw error;return next(name,{...context,parentURL:pathToFileURL(anchor).href});}}});
const {ControlJournal}=await import('../plugins/become-human/driver.mjs'),{DomainMemory}=await import('../plugins/become-human/domain.mjs'),{AutonomyStore}=await import('../plugins/become-human/autonomy-store.mjs'),{GoalEngine}=await import('../plugins/become-human/goals.mjs'),{ToolExecutor}=await import('../plugins/become-human/tool-executor.mjs'),{BehaviorRegistry,syncCapabilityBehaviors}=await import('../plugins/become-human/behaviors.mjs'),{ExperienceStore,registerExperienceBehavior}=await import('../plugins/become-human/experience.mjs'),{PersonaDevelopment}=await import('../plugins/become-human/persona-development.mjs'),{candidate}=await import('../plugins/become-human/autonomy.mjs'),{choiceOpportunity,checkpointForOpportunity,resolveBehaviorChoice}=await import('../plugins/become-human/behavior-selection.mjs');
const {LearningPack}=await import('../plugins/become-human/learning-pack.mjs'),{apply:installLearningPack}=await import('../plugins/become-human/behavior-packs/learning/index.mjs');
function learning(f){f.f.learningPack=new LearningPack();installLearningPack({humanLearning:{contractVersion:1},humanPlugins:{contractVersion:1,register:(_owner,d)=>({dispose:f.f.learningPack.register(d.learning)})},effect:fn=>fn()});f.j.put(f.id,'autonomySettings',{...f.f.autonomy.settings(f.id),learningEnabled:true});}
const root=await fs.mkdtemp(path.join(process.env.BH_TEST_TMP??os.tmpdir(),'human-behavior-')),cases=[];
const schema={type:'object',properties:{value:{type:'string',minLength:1,maxLength:80}},required:['value'],additionalProperties:false};
async function fixture(){const id=randomUUID(),dir=path.join(root,id);await fs.mkdir(dir);const journal=new ControlJournal(path.join(dir,'test.sqlite'));journal.ensure(id);const domain=new DomainMemory(journal),autonomy=new AutonomyStore(journal,domain),tools=new ToolExecutor(journal),behaviors=new BehaviorRegistry(),experience=new ExperienceStore(journal,domain,{tools}),goals=new GoalEngine(journal,domain,autonomy),f={journal,domain,autonomy,tools,behaviors,experience,goals};domain.experience=experience;goals.setBehaviors(behaviors,()=>agent);const agent={id,factory:f,session:{snapshotEvents:()=>[]},desired:()=>({desired:'running',epoch:1})};journal.put(id,'autonomySettings',{enabled:true,learningEnabled:false,searchEnabled:false,proactiveEnabled:false,socialEnabled:false});const register=()=>behaviors.register('make-index',{version:1,title:'整理索引',description:'在已授权范围内整理测试索引',inputSchema:schema,opportunities:()=>[{question:'整理当前资料索引'}],execute:async(a,input)=>({status:'completed',summary:'索引已整理：'+input.value})});return {id,dir,agent,f,j:journal,register,close:()=>journal.close()};}
async function test(name,body){let f;try{f=await fixture();await body(f);cases.push({name,passed:true});}catch(error){cases.push({name,passed:false,error:error.stack});}finally{f?.close();}console.log(JSON.stringify(cases.at(-1)));}
function taskFor(f,next,plan){const task=f.f.autonomy.task(f.id,next.kind,{...checkpointForOpportunity(next),plan},f.f.domain.persona(f.id).version);return task;}
const context={signal:new AbortController().signal,valid(){}};

await test('Review protocol reasons stay searchable without private response text across all exports',async f=>{
  const {brainTimeline}=await import('../plugins/become-human/timeline.mjs');
  const {exportEvent}=await import('../plugins/become-human/turn-diagnostics.mjs');
  const {modelRecord}=await import('../plugins/become-human/model-records.mjs');
  const from=Date.now()-100,code='INVALID_CONVERSATION_REVIEW';
  for(const [turn,reason] of [[15,'misplaced-review-verdict'],[16,'PRIVATE_REASON'],[17,'__proto__']]){
    const id=randomUUID();
    f.j.beginAttempt(f.id,id,turn,1,{lane:'foreground',purpose:'conversation-review',messages:[]});
    const expected=turn===15?{field:'replyReview',reason}:undefined;
    const diagnostic={field:'replyReview',reason,span:'PRIVATE_SPAN',extra:'PRIVATE_UNEXPORTED'};
    f.j.endAttempt(id,{state:'validation-rejected',error:code,failureFacts:{validationDiagnostic:diagnostic}});
    const request=modelRecord(f.j,f.id,{attemptId:id,export:true});
    const event=exportEvent({kind:'attempt-validation-rejected',data:{error:code,failureFacts:{validationDiagnostic:diagnostic}}});
    assert.deepEqual(event.data.validationDiagnostic,expected);
    assert.deepEqual(request.failureFacts.validationDiagnostic,expected);
    const options={from,to:Date.now(),category:'chat',exportScope:'range'};
    const view=brainTimeline({journal:f.j,factory:f.f},f.id,options);
    const group=view.items.find(v=>v.id==='chat:'+turn);
    const action=group.actions.find(row=>row.code===code);
    assert.equal(action.field,expected?.field);
    assert.equal(action.reason,expected?.reason);
    assert.equal(group.trace.firstFailure?.reason,expected?.reason);
    if(expected){
      assert.equal(action.detail,'整条回复的判定被放进了单句检查。');
      assert.equal(brainTimeline({journal:f.j,factory:f.f},f.id,{...options,query:'单句检查'}).total,1);
    }
    assert.doesNotMatch(JSON.stringify([group,event,request]),/PRIVATE_|__proto__/);
  }
});

await test('Development form uses one offered action and retains exact owner source and typed sample through validation',async f=>{
 const {pluginDevelopmentInput}=await import('../plugins/become-human/capability-plugin-development.mjs');
 const {behaviorSelectionMessages}=await import('../plugins/become-human/behavior-selection.mjs');
 const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
 f.f.reminders=new ReminderStore(f.j);
 const behaviorId='propose-plugin-development';
 f.f.behaviors.register(behaviorId,{version:1,title:'申请开发',description:'仅提交待批准记录',inputSchema:pluginDevelopmentInput,opportunities:()=>[{question:'缺少哪项能力？'}],execute:async()=>{throw Error('NOT_EXPECTED');}});
 const task=taskFor(f,choiceOpportunity(f.f.behaviors.opportunities(f.agent,{})));
 const [op]=task.checkpoint.opportunities;
 const initial=structuredClone(task.checkpoint);
 const messages=behaviorSelectionMessages(f.agent,task,f.f.autonomy.persona(f.id,'selection'));
 const data=JSON.parse(messages[1].content[0].text);
 assert.equal(data.opportunities[0].inputContract.outputPath,'input');
 assert.deepEqual(data.opportunities[0].behavior.inputSchema.properties.sample.required,['capability','input','expected']);
 assert.deepEqual(task.checkpoint,initial);
 const source=randomUUID();
 const proposal={decision:'execute',opportunityId:op.opportunityId,question:'提交待批准申请',value:'解决能力缺口',input:{need:'检查格式',expectedOutcome:'返回布尔值',scope:'仅本次输入',packageName:'local-date',requirementKind:'owner-request',ownerSourceIds:[source]}};
 const example={capability:'check-date',input:{text:'2026-02-29'},expected:false};
 const withSample=sample=>({...proposal,input:{...proposal.input,sample}});
 const choice=resolveBehaviorChoice(f.agent,task,withSample(example));
 assert.equal(choice.selected.behaviorId,behaviorId);
 assert.deepEqual(choice.plan.input.ownerSourceIds,[source]);
 assert.deepEqual(choice.plan.input.sample,{capability:'check-date',inputJson:'{"text":"2026-02-29"}',expectedJson:'false'});
 assert.deepEqual(choice.normalizedFields,['flat-development-choice']);
 const {developmentTracking}=await import('../plugins/become-human/development-requirements.mjs');
 const {CognitionStore}=await import('../plugins/become-human/cognition.mjs');
 f.f.cognition=new CognitionStore(f.j,f.f.domain,{factory:f.f});
 f.f.domain.source(f.id,{id:source,kind:'user',body:'请申请开发一个检查日期格式的本地只读插件。工具名 check-date，示例输入 {"text":"2026-02-29"}，预期 false。'});
 f.f.cognition.createMatter(f.id,{title:'校验日期',...developmentTracking(f.f,f.id,source)},{actor:'agent'});
 const routed=behaviorSelectionMessages(f.agent,task,f.f.autonomy.persona(f.id,'selection'));
 const form=JSON.parse(routed[1].content[0].text).developmentRequirements;
 assert.equal(form.sources[0].id,'U1');
 assert.equal(form.sources[0].trackedRequest,true);
 const offered=routed.contextReport;
 assert.equal(offered.developmentRequirementSources[0].id,source);
 assert.equal(form.sources[0].text.includes('2026-02-29'),true);
 const shown=JSON.parse(routed[1].content[0].text).opportunities[0].behavior.inputSchema;
 assert.deepEqual(shown.properties.ownerSourceIds.items.enum,['U1']);
 assert(shown.required.includes('ownerSourceIds'));
 assert(shown.properties.sample&&!shown.properties.matterId);
 assert(!pluginDevelopmentInput.required.includes('ownerSourceIds'));
 assert(pluginDevelopmentInput.properties.sample&&pluginDevelopmentInput.properties.matterId);
 assert.deepEqual(task.checkpoint,initial);
 assert(!JSON.stringify(offered).includes('2026-02-29'));
 // A linked owner's words are evidence. The runtime must not invent a sample from them.
 const noExample={...proposal.input,ownerSourceIds:['U1']};delete noExample.sample;
 const empty=resolveBehaviorChoice(f.agent,task,{...proposal,input:noExample},offered);
 assert.equal(empty.plan.input.sample,undefined);
 const using=ids=>resolveBehaviorChoice(f.agent,task,{...proposal,input:{...proposal.input,sample:example,ownerSourceIds:ids}},offered);
 const resolved=using(['U1']);
 assert.deepEqual(resolved.plan.input.ownerSourceIds,[source]);assert.deepEqual(using([source]).plan.input,resolved.plan.input);
 assert.deepEqual(resolved.normalizedFields,['flat-development-choice','ownerSourceIds']);
 for(const ids of [[],['U2'],['U1',source],['U1','U1'],[source.slice(0,-1)+'zz']])assert.throws(()=>using(ids));
 assert.throws(()=>resolveBehaviorChoice(f.agent,task,{...proposal,input:{...proposal.input,ownerSourceIds:['U1']}},{developmentRequirementSources:[{id:source,ref:'U1'},{id:'other',ref:'U1'}]}));
 assert.deepEqual(resolveBehaviorChoice(f.agent,task,{opportunityId:op.opportunityId,plan:choice.plan}).plan,choice.plan);
 assert.equal(resolveBehaviorChoice(f.agent,task,{decision:'wait',reason:'已提交申请'}).selected,null);
 for(const bad of [
  {...example,expectedJson:'false'},{...example,expected:null},{...example,expected:NaN},
  {...example,input:{apiKey:'private'}},{...example,input:{text:'https://example.org'}},
  {...example,input:{text:'x'.repeat(4300)}},{...example,input:'not an object'}
 ])assert.throws(()=>resolveBehaviorChoice(f.agent,task,withSample(bad)),e=>e.validationDiagnostic?.reason==='invalid-development-sample');
 for(const bad of [
  {...proposal,approved:true},{...proposal,opportunityId:source},{...proposal,advanceIntentId:source},
  {...proposal,plan:choice.plan},{...proposal,input:{...proposal.input,installApproved:true}},
  {...proposal,input:{...proposal.input,ownerSourceIds:[12]}}
 ])assert.throws(()=>resolveBehaviorChoice(f.agent,task,bad));
 assert.throws(()=>resolveBehaviorChoice(f.agent,{checkpoint:{...task.checkpoint,opportunities:[{...op,eventIds:['e']}]}},proposal));
});
await test('A flat development choice cannot grant another action or modify a bound input',async f=>{
 f.register();
 const next=choiceOpportunity(f.f.behaviors.opportunities(f.agent,{}));
 const [offered]=next.opportunities;
 const proposal={opportunityId:offered.opportunityId,decision:'execute',question:offered.question,value:'整理',input:{value:'替换'}};
 assert.throws(()=>resolveBehaviorChoice(f.agent,{checkpoint:next},proposal));
 const fixed={...offered,behaviorInput:{value:'原文'}};
 const task={checkpoint:{...next,opportunities:[fixed,{kind:'behavior',behaviorId:'propose-plugin-development',opportunityId:'other'}]}};
 assert.throws(()=>resolveBehaviorChoice(f.agent,task,proposal),/BEHAVIOR_INPUT_CHANGED/);
 const {input,question,...without}=proposal;
 assert.deepEqual(resolveBehaviorChoice(f.agent,task,without).plan.input,fixed.behaviorInput);
});
await test('Selection schema diagnostics survive the journal, timeline and task-call export without the rejected input',async f=>{
  const {outputDiagnostic}=await import('../plugins/become-human/learning.mjs');
  const {brainTimeline}=await import('../plugins/become-human/timeline.mjs');
  const {modelRecord}=await import('../plugins/become-human/model-records.mjs');
  const time=Date.now()-100;
  f.register();
  const task=taskFor(f,choiceOpportunity(f.f.behaviors.opportunities(f.agent,{})));
  const chosen=task.checkpoint.opportunities[0];
  const proposal={opportunityId:chosen.opportunityId,plan:{decision:'execute',question:chosen.question,value:'测试',input:{value:{PRIVATE_CONTENT:'PRIVATE_VALUE'}}}};
  let diagnostic;
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,proposal),error=>{
    diagnostic=outputDiagnostic(error,{phase:'selection',text:JSON.stringify(proposal)});
    return error.message==='INVALID_TOOL_INPUT';
  });
  const rid=randomUUID();
  const expected={field:'input.value',reason:'invalid-field-type',expectedType:'string',actualType:'object',behaviorId:'make-index'};
  f.j.beginAttempt(f.id,rid,1,1,{taskId:task.id,lane:'selection',messages:[]});
  f.j.endAttempt(rid,{state:'validation-rejected',error:diagnostic.code,failureFacts:{validationDiagnostic:diagnostic}});
  const event=f.j.events.task(f.id,task.id).find(e=>e.kind==='attempt-validation-rejected');
  const projected=modelRecord(f.j,f.id,{taskId:task.id,attemptId:rid,export:true});
  const timeline=brainTimeline({journal:f.j,factory:f.f},f.id,{from:time,to:Date.now(),category:'autonomous',status:'failed',query:'类型不符'});
  const action=timeline.items.find(item=>item.taskId===task.id).actions.find(a=>a.kind==='attempt-validation-rejected');
  assert.equal(action.detail,'行为 make-index，input.value 类型不符（需要文本，实际为对象）。');
  for(const [key,value] of Object.entries(expected)){
    assert.equal(event.data.failureFacts.validationDiagnostic[key],value);
    assert.equal(projected.failureFacts.validationDiagnostic[key],value);
    assert.equal(action[key],value);
  }
  assert(!JSON.stringify([event,action,projected]).includes('PRIVATE_'));
});

await test('A preselected behavior distinguishes bound inputs from fields the model must supply',async f=>{
  const {selectionMessages}=await import('../plugins/become-human/task-prompts.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.f.reminders=new ReminderStore(f.j);
  f.register();
  const persona=f.f.domain.persona(f.id);
  const next={kind:'behavior',behaviorId:'make-index',question:'整理资料'};
  for(const fixed of [undefined,{value:'已授权目录'}]){
    const task=taskFor(f,{...next,behaviorInput:fixed});
    const [system,user]=selectionMessages(f.agent,task,persona);
    const packet=JSON.parse(user.content[0].text);
    assert.deepEqual(packet.behavior.inputSchema.required,['value']);
    assert.equal(Object.hasOwn(packet,'fixedInput'),fixed!==undefined);
    if(fixed)assert.deepEqual(packet.fixedInput,fixed);
    assert(system.content[0].text.includes(fixed?'把 fixedInput 原样放入 input':'behavior.inputSchema'));
  }
  for(const [id,inputSchema,value] of [['toggle',{type:'boolean'},false],['ranges',{type:'array',items:{type:'integer'}},[3]],['label',{type:'string'},'目录']]){
    f.f.behaviors.register(id,{version:1,title:id,description:'验证输入根类型',inputSchema,execute:async()=>({status:'completed',summary:'ok'})});
    const task=taskFor(f,{...next,behaviorId:id});
    const [system,user]=selectionMessages(f.agent,task,persona);
    const behavior=JSON.parse(user.content[0].text).behavior;
    assert.equal(behavior.inputSchema.type,inputSchema.type);
    assert(system.content[0].text.includes('数组或标量直接作为 input 的值'));
    assert.deepEqual(f.f.behaviors.validate(f.agent,id,value,behavior.fingerprint),value);
    assert.throws(()=>f.f.behaviors.validate(f.agent,id,{value},behavior.fingerprint),/INVALID_TOOL_INPUT/);
  }
});

await test('A scheduled draft uses its actual semantic verdict, available budget, and current occurrence before publishing',async f=>{
  const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
  const {ReminderStore,runReminderTurn}=await import('../plugins/become-human/reminders.mjs');
  f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    const reminderStore=f.f.reminders=new ReminderStore(f.j);
    f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);
    f.f.config={provider:'fixture',model:'fixture',domainEnabled:true};
    f.f.management={options:()=>f.f.config};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    f.agent.desired=()=>f.j.get(f.id);f.agent.inbox={nextTurn:[],nextStep:[]};f.agent.flush=async()=>{};
    const events=[];let calls=0,current,verdict,interrupt=false;
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
    const draft='故事里的客人轻轻推开门，说：“我刚从花店回来。”';
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:events.filter(e=>e.type==='turn/end').length})},llm:{prepareCall:async()=>({
      config:f.f.config,context:{maxTokens:65536},stream:async function*(input){
        calls++;
        const packet=JSON.parse(input.messages[1].content[0].text);
        if(packet.draft){
          assert.equal(packet.draft,draft);assert.equal(packet.receipts[0].id,current.id);
          if(interrupt)reminderStore.cancel(f.id,current.id);
        }
        yield {type:'text-delta',text:packet.draft?JSON.stringify(verdict):draft};
        yield {type:'usage',usage:{inputTokens:12,outputTokens:10}};yield {type:'finish',reason:{kind:'stop'}};
      },
    })}};
    const run=async(decision,ids=[])=>{
      current=reminderStore.save(f.id,{requestId:randomUUID(),mode:'prompt',title:'故事',prompt:'创作一句明显来自小说的台词。',rule:{kind:'after',seconds:65},latePolicy:'skip'});
      verdict={decision,receiptIds:ids};
      // Deliver a due occurrence without advancing host time.
      const row=f.j.db.prepare('SELECT * FROM reminder WHERE id=?').get(current.id);
      await runReminderTurn(f.agent,new AbortController().signal,{...row,occurrenceAt:row.due_at});
      return reminderStore.list(f.id).find(r=>r.id===current.id);
    };
    await f.f.autonomy.configure(f.id,{enabled:true,quotaEnabled:true,tokenQuotaEnabled:false,requestLimit:1});
    assert.equal((await run('free')).error,'AUTONOMOUS_BUDGET_EXHAUSTED');assert.equal(calls,0);
    await f.f.autonomy.configure(f.id,{quotaEnabled:false});
    assert.equal((await run('free')).deliveryCount,1);assert.equal(calls,2);
    assert.equal((await run('wait')).error,'SCHEDULE_OUTPUT_UNGROUNDED');
    assert.equal((await run('grounded',['another-schedule'])).error,'SCHEDULE_REVIEW_INVALID');
    interrupt=true;assert.equal((await run('free')).status,'cancelled');
    assert.equal(calls,8);assert.equal(events.filter(e=>e.type==='assistant/message').length,1);
    assert.equal(f.agent.desired().desired,'running');
  }finally{f.j.safety.close();}
});

await test('An idle Human can wait, propose one intention, and later advance it through an available behavior',async f=>{
  const {registerInitiative,initiativeId}=await import('../plugins/become-human/initiative.mjs');
  const {CognitionStore}=await import('../plugins/become-human/cognition.mjs');
  const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
  const {runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.f.cognition=new CognitionStore(f.j,f.f.domain,{factory:f.f});
  f.f.reminders=new ReminderStore(f.j);
  f.f.tools={catalog:()=>[]}; // Deliberately exercise a host with no autonomous tools.
  registerInitiative(f.f);
  f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    await f.f.autonomy.configure(f.id,{enabled:true,learningEnabled:false,searchEnabled:false,socialEnabled:false,proactiveEnabled:false,quietStart:0,quietEnd:0,quotaEnabled:false});
    f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);
    const events=[],requests=[];
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
    f.agent.inbox={nextStep:[],nextTurn:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);
    f.f.config={provider:'fixture',model:'fixture',domainEnabled:true};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    const intent={title:'整理我好奇的方向',why:'下次便于回看',kind:'question',nextAction:'做一个索引',expectedOutcome:'一个可查看的索引',stopCondition:'得到索引就停'};
    let decide=()=>({decision:'wait',reason:'今天没有特别想做的事'});
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:requests.length})},llm:{prepareCall:async()=>({
      config:f.f.config,context:{maxTokens:65536},stream:async function*(input){
        const packet=JSON.parse(input.messages[1].content[0].text);
        requests.push(packet);yield {type:'text-delta',text:JSON.stringify(decide(packet))};
        yield {type:'usage',usage:{inputTokens:50,outputTokens:20}};yield {type:'finish',reason:{kind:'stop'}};
      },
    })}};
    const tick=()=>runAutonomyTurn(f.agent,new AbortController().signal);
    assert.equal(f.f.autonomy.settings(f.id).initiativeIntervalMs,6*3600000);
    await f.f.autonomy.configure(f.id,{initiativeIntervalMs:0});
    assert.equal(f.f.behaviors.available(f.agent,initiativeId),false);
    await tick();assert.equal(requests.length,0);
    for(const invalid of [-1,1800000,169*3600000,'3600000']){
      await assert.rejects(f.f.autonomy.configure(f.id,{initiativeIntervalMs:invalid}),/INVALID_AUTONOMY_SETTINGS/);
    }
    await f.f.autonomy.configure(f.id,{initiativeIntervalMs:2*3600000});
    await tick();await tick();
    assert.equal(requests.length,1,'WAIT must throttle later empty wakes');
    assert.deepEqual(requests[0].opportunities.map(op=>op.behavior.id),[initiativeId]);
    assert.equal(f.f.cognition.listMatters(f.id).total,0);
    f.j.put(f.id,'initiativeConsideredAt',Date.now()-3600000);
    await tick();assert.equal(requests.length,1);
    f.j.put(f.id,'initiativeConsideredAt',Date.now()-2*3600000);
    decide=packet=>({opportunityId:packet.opportunities[0].opportunityId,plan:{decision:'execute',question:intent.title,value:intent.why,input:intent}});
    await tick();
    const board=f.f.cognition.listMatters(f.id);
    assert.equal(board.total,1,'drafting creates a single card');
    const card=board.items[0];assert.equal(card.origin,'agent');assert.equal(card.status,'watching');assert.equal(card.nextAction,intent.nextAction);
    decide=()=>({decision:'wait',reason:'尚无可执行工具，可以先等待或登记恢复条件'});
    await tick();assert.equal(requests.length,3,'the model may defer an intention without executing a missing capability');
    assert.equal(f.f.cognition.listMatters(f.id).total,1);
    await f.f.autonomy.configure(f.id,{initiativeIntervalMs:0}); // Existing intentions remain actionable.
    const removeIndex=f.register();
    decide=packet=>({opportunityId:packet.opportunities.find(op=>op.behavior.id==='make-index').opportunityId,plan:{decision:'execute',advanceIntentId:packet.toolIntent.matterId,value:'现在有工具可以推进',input:{value:'本地索引'}}});
    await tick();
    assert.equal(requests.length,4);
    const job=f.j.db.prepare("SELECT id,status,checkpoint FROM autonomy_task WHERE agent=? AND json_extract(checkpoint,'$.behaviorId')='make-index'").get(f.id);
    assert.equal(job?.status,'completed');assert.equal(JSON.parse(job.checkpoint).matterId,card.id);
    assert.equal(f.f.cognition.getMatter(f.id,card.id).status,'watching','one successful step alone must not end a personal intention');
    const {initiativeReceipt}=await import('../plugins/become-human/initiative.mjs');
    const input={taskId:job.id,matterId:card.id,matterVersion:f.f.cognition.getMatter(f.id,card.id).version};
    assert.equal(initiativeReceipt(f.agent,{...input,matterVersion:input.matterVersion-1}),null);
    const def=f.f.behaviors.definition(f.agent,'make-index'),next={kind:'behavior',behaviorId:def.id,behaviorDefinition:def,behaviorFingerprint:def.fingerprint,question:'整理当前索引'};
    const choice=choiceOpportunity([next],{toolIntent:{matterId:card.id,matterVersion:input.matterVersion,question:intent.nextAction}}),op=choice.opportunities[0];
    const repeated=resolveBehaviorChoice(f.agent,{checkpoint:choice},{opportunityId:op.opportunityId,advanceIntentId:card.id,plan:{decision:'execute',input:{value:'本地索引'},value:'再检查一次'}});
    assert.equal(repeated.plan.decision,'wait','same operation cannot repeat within this intention');
    removeIndex();assert.equal(initiativeReceipt(f.agent,input),null);f.register();
    decide=packet=>{
      const review=packet.opportunities.find(op=>op.behavior.id==='complete-personal-intent');
      assert.match(review.receipt.execution,/索引已整理/);assert.equal(review.receipt.stopCondition,intent.stopCondition);
      return {opportunityId:review.opportunityId,plan:{decision:'execute',value:'索引已经整理完成'}};
    };
    await tick();
    assert.equal(f.f.cognition.getMatter(f.id,card.id).status,'completed');
    assert.equal(f.j.db.prepare('SELECT count(*) n FROM outbox WHERE agent=?').get(f.id).n,0);
    assert.equal(f.j.db.prepare("SELECT count(*) n FROM attempt WHERE agent=? AND state='selected'").get(f.id).n,5);
  }finally{f.j.safety.close();}
});

await test('An intention respects quiet hours and revocable material never becomes ordinary board text',async f=>{
  const {registerInitiative,initiativeId}=await import('../plugins/become-human/initiative.mjs');
  const {CognitionStore}=await import('../plugins/become-human/cognition.mjs');
  const sourceId=randomUUID();let allowed=true;
  f.f.workObservation={get:(id,ref)=>({exists:id===f.id&&ref===sourceId,valid:allowed,version:1})};
  f.f.cognition=new CognitionStore(f.j,f.f.domain,{factory:f.f});registerInitiative(f.f);
  const now=Date.UTC(2026,10,25,0,0);
  const offers=settings=>f.f.behaviors.opportunities(f.agent,{now,settings,events:[]});
  const settings={enabled:true,quietStart:22,quietEnd:8,timeZoneOffsetMinutes:0};
  assert.equal(offers(settings).length,0);assert.equal(offers({...settings,enabled:false,quietEnd:22}).length,0);
  const [op]=offers({...settings,quietEnd:22});assert.equal(op.behaviorId,initiativeId);
  const input={kind:'question',title:'private marker',why:'private marker',nextAction:'private marker',expectedOutcome:'private marker',stopCondition:'private marker'};
  const task=taskFor(f,op,{decision:'execute',question:'private marker',value:'private marker',input});
  f.f.autonomy.update(task.id,'ready',{...task.checkpoint,workMemoryRefs:[{id:sourceId,version:1}]});
  const current=f.f.autonomy.getTask(task.id);
  const run=()=>f.f.behaviors.execute(f.agent,current,context);
  const first=await run(),second=await run();assert.equal(first.matterId,second.matterId);
  const card=f.f.cognition.getMatter(f.id,first.matterId);assert.equal(card.status,'inbox');assert.equal(card.kind,'other');
  assert(!JSON.stringify(card).includes('private marker'));assert.equal(card.refs.some(r=>r.id===sourceId),true);
  allowed=false;assert(!f.f.cognition.contextMatters(f.id).length);
});

await test('Only a complete unambiguous personal proposal can be restored from flat plan fields',async f=>{
  const {registerInitiative,initiativeId}=await import('../plugins/become-human/initiative.mjs');
  const {CognitionStore}=await import('../plugins/become-human/cognition.mjs');
  f.f.cognition=new CognitionStore(f.j,f.f.domain,{factory:f.f});registerInitiative(f.f);
  const settings={enabled:true,quietStart:0,quietEnd:0};
  const task=taskFor(f,choiceOpportunity(f.f.behaviors.opportunities(f.agent,{now:Date.now(),settings})));
  const op=task.checkpoint.opportunities.find(row=>row.behaviorId===initiativeId);
  const input={title:'一个本地选题',why:'保留近期想法',kind:'question',nextAction:'先画图',expectedOutcome:'清楚的轮廓',stopCondition:'有了合适的草图即止'};
  const common={decision:'execute',question:'什么轮廓适合刻版？',value:'给下次创作留个思路'};
  const choose=plan=>resolveBehaviorChoice(f.agent,task,{opportunityId:op.opportunityId,plan});
  const recovered=choose({...common,...input});
  assert.deepEqual(recovered.normalizedFields,['input']);assert.deepEqual(recovered.plan,choose({...common,input}).plan);
  for(const plan of [{...common,...input,input},{...common,...input,toolId:'other'},{...common,title:'只有标题'}]){
    assert.throws(()=>choose(plan),e=>e.validationDiagnostic?.reason==='ambiguous-initiative-input');
  }
  assert.throws(()=>choose({...common,...input,kind:'send'}),/INVALID_TOOL_INPUT/);
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,{opportunityId:'missing',plan:{...common,...input}}),e=>e.validationDiagnostic?.reason==='unknown-opportunity');
  f.register();
  const other=f.f.behaviors.opportunities(f.agent,{now:Date.now(),settings}).find(row=>row.behaviorId==='make-index');
  const otherTask=taskFor(f,choiceOpportunity([other]));
  assert.throws(()=>resolveBehaviorChoice(f.agent,otherTask,{opportunityId:otherTask.checkpoint.opportunities[0].opportunityId,plan:{...common,...input}}),/INVALID_TOOL_INPUT/);
});

await test('Only a closed zero-argument schema can recover an omitted input',f=>{
  const check=inputSchema=>{
    const dispose=f.f.behaviors.register('read-index',{version:1,title:'索引',description:'读索引',inputSchema,execute:()=>({status:'completed',summary:'已读取'})});
    try{
      const def=f.f.behaviors.definition(f.agent,'read-index'),next={kind:'behavior',behaviorId:def.id,behaviorFingerprint:def.fingerprint,behaviorDefinition:def,question:'读取索引'};
      const task=taskFor(f,choiceOpportunity([next])),op=task.checkpoint.opportunities[0];
      return resolveBehaviorChoice(f.agent,task,{opportunityId:op.opportunityId,plan:{decision:'execute',question:'查看索引',value:'当前需要'}}).plan;
    }finally{dispose();}
  };
  assert.deepEqual(check({type:'object',properties:{},additionalProperties:false}).input,{});
  assert.throws(()=>check({type:'object',properties:{query:{type:'string'}},additionalProperties:false}),/INVALID_TOOL_INPUT/);
});

await test('An intent cannot select an unoffered action or change a pre-bound plugin input',f=>{
  f.register();const definition=f.f.behaviors.definition(f.agent,'make-index');
  const next={kind:'behavior',behaviorId:'make-index',behaviorDefinition:definition,behaviorFingerprint:definition.fingerprint,question:'原始方向'};
  const intent={matterId:randomUUID(),matterVersion:1,question:'关联一个方向',matterContract:{}};
  const options=choiceOpportunity([next,{...next,behaviorInput:{value:'预设值'}}],{toolIntent:intent});
  const task={checkpoint:checkpointForOpportunity(options)};
  const base={advanceIntentId:intent.matterId,plan:{decision:'execute',value:'整理',input:{value:'变更'}}};
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,{...base,opportunityId:'unavailable'}),/INVALID_BEHAVIOR_SELECTION/);
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,{...base,plan:{...base.plan,advanceIntentId:randomUUID()},opportunityId:options.opportunities[0].opportunityId}),error=>error.validationDiagnostic?.reason==='conflicting-plan-field');
  const fixed=options.opportunities.find(o=>o.behaviorInput);
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,{...base,opportunityId:fixed.opportunityId}),/INVALID_BEHAVIOR_SELECTION/);
  f.f.cognition={getMatter:()=>({attentionReady:false,version:2})};
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,{...base,opportunityId:options.opportunities.find(o=>!o.behaviorInput).opportunityId}),/INVALID_BEHAVIOR_SELECTION/);
});

await test('Intent receipt comparison preserves JSON scalar types for plugin inputs',async f=>{
  const {CognitionStore}=await import('../plugins/become-human/cognition.mjs');
  new CognitionStore(f.j,f.f.domain,{factory:f.f});
  const intent={matterId:randomUUID(),matterVersion:1,question:'跟进已选行为'};
  f.f.cognition={getMatter:()=>({attentionReady:true,version:intent.matterVersion})};
  for(const [id,type,original,changed] of [['label','string','目录','另一个目录'],['toggle','boolean',false,true]]){
    f.f.behaviors.register(id,{version:1,title:id,description:'合成插件',inputSchema:{type},execute:()=>({status:'completed',summary:'ok'})});
    const definition=f.f.behaviors.definition(f.agent,id);
    const next={kind:'behavior',question:'处理当前资料',behaviorId:id,behaviorFingerprint:definition.fingerprint,behaviorDefinition:definition};
    const previous=taskFor(f,{...next,...intent},{decision:'execute',input:original});
    f.f.autonomy.update(previous.id,'completed',{...previous.checkpoint,behaviorResult:{status:'completed'}});
    const choice=choiceOpportunity([next],{toolIntent:intent});
    const select=input=>resolveBehaviorChoice(f.agent,{checkpoint:choice},{opportunityId:choice.opportunities[0].opportunityId,advanceIntentId:intent.matterId,plan:{decision:'execute',value:'确认变化',input}});
    assert.equal(select(original).plan.decision,'wait');
    assert.equal(select(changed).plan.decision,'execute');
  }
});

await test('Generic tool opportunities rotate within three slots while a bound task stays eligible',f=>{
  const tools=Array.from({length:9},(_,n)=>({kind:'behavior',behaviorId:'tool.sample-'+n,question:'有合适机会时使用',
    behaviorDefinition:{id:'tool.sample-'+n,title:n===8?'观测潮汐':'项目'+n,description:'测试能力',inputSchema:schema}}));
  const goal={...tools[0],goal:{id:'fixture',stepId:'step'},behaviorInput:{value:'已确认'}};
  const visible=new Set();
  for(let i=0;i<8;i++){
    const {opportunities}=choiceOpportunity([...tools,goal],{journal:f.j,agentId:f.id,toolFocus:'观测潮汐'});
    const unbound=opportunities.filter(row=>!row.goal);
    assert(opportunities.some(row=>row.goal?.id==='fixture'));
    assert.equal(unbound.length,3);
    assert(unbound.some(row=>row.behaviorId==='tool.sample-8'));
    for(const row of unbound)visible.add(row.behaviorId);
  }
  assert.equal(visible.size,9);
});

await test('A misplaced descriptive field can be recovered without changing identity, intent or tool input',f=>{
  const task=taskFor(f,choiceOpportunity([{kind:'chat',question:'选择话题',social:{topics:[{key:'open-thread'}]}}]));
  const opportunityId=task.checkpoint.opportunities[0].opportunityId;
  const plan={decision:'execute',value:'继续上次的话题',topicKey:'open-thread'};
  const question='还有一件想聊的事。';
  const resolve=value=>resolveBehaviorChoice(f.agent,task,value);
  const result=resolve({opportunityId,plan,question});
  assert.deepEqual(result.plan,{...plan,question});
  assert.equal(result.selected.kind,'chat');
  assert.deepEqual(result.normalizedFields,['question']);
  assert(!Object.hasOwn(plan,'question'));
  assert.deepEqual(resolve({opportunityId,plan:{...plan,question},question}).plan,result.plan);
  const repeated=resolve({opportunityId,decision:'execute',plan});
  assert.deepEqual(repeated.plan,plan);assert.deepEqual(repeated.normalizedFields,['decision']);
  f.register();
  const work=taskFor(f,choiceOpportunity(f.f.behaviors.opportunities(f.agent,{}))),workId=work.checkpoint.opportunities[0].opportunityId;
  const workPlan={decision:'execute',value:'保留结果',question:'整理当前资料索引',input:{value:'本周'}};
  for(const payload of [{plan:{...workPlan,topicKey:null}},{plan:workPlan,topicKey:null}]){
    const normalized=resolveBehaviorChoice(f.agent,work,{opportunityId:workId,...payload});
    assert.deepEqual(normalized.plan,workPlan);assert.deepEqual(normalized.normalizedFields,['topicKey']);
  }
  assert.throws(()=>resolveBehaviorChoice(f.agent,work,{opportunityId:workId,plan:workPlan,topicKey:'other'}),e=>e.validationDiagnostic?.reason==='outside-selected-kind');
  for(const [payload,reason] of [
    [{opportunityId,plan:{...plan,question:'另一个方向'},question},'conflicting-plan-field'],
    [{opportunityId,plan,question:{}},'invalid-field-type'],
    [{opportunityId,plan,question,input:{}},'unexpected-top-level-fields'],
    [{opportunityId,plan:{question},decision:'execute'},'unexpected-top-level-fields'],
    [{opportunityId,plan,decision:'wait'},'unexpected-top-level-fields'],
    [{opportunityId:'absent',plan,decision:'execute'},'unknown-opportunity'],
    [{opportunityId:'absent',plan,question},'unknown-opportunity'],
  ])assert.throws(()=>resolve(payload),e=>e.validationDiagnostic?.reason===reason);
});

await test('Learning disabled still offers a registered non-learning behavior',async f=>{f.register();const next=await candidate(f.agent,context.signal,f.f.autonomy.settings(f.id));assert.equal(next.kind,'behavior-choice');assert(next.opportunities.some(x=>x.behaviorId==='make-index'));assert(!next.opportunities.some(x=>['research','learn-ai'].includes(x.kind)));});
await test('Selection diagnostics distinguish malformed shape and unknown IDs without retaining model content',f=>{f.register();const task=taskFor(f,choiceOpportunity(f.f.behaviors.opportunities(f.agent,{})));for(const [value,reason] of [[null,'object-required'],[{secretField:'private-content'},'unexpected-top-level-fields'],[{opportunityId:'private-content',plan:{}},'execute-plan-required'],[{opportunityId:'private-content',plan:{decision:'execute'}},'unknown-opportunity']])assert.throws(()=>resolveBehaviorChoice(f.agent,task,value),e=>e.message==='INVALID_BEHAVIOR_SELECTION'&&e.validationDiagnostic.reason===reason&&!JSON.stringify(e.validationDiagnostic).includes('private-content'));});
await test('Candidates do not fetch configured sources before selection',async f=>{learning(f);const settings={...f.f.autonomy.settings(f.id),learningEnabled:true,sources:[{url:'https://127.0.0.1:1/unreachable',title:'Public material',topic:'Read current information'}]};const next=await candidate(f.agent,context.signal,settings);assert(next.opportunities.some(x=>x.kind==='learn-ai'&&x.sourceSpec&&!x.source));});
await test('Model can choose different opportunities; unknown IDs and input schemas are rejected',f=>{f.register();const next=choiceOpportunity(f.f.behaviors.opportunities(f.agent,{})),task=taskFor(f,next);const chosen=next.opportunities[0],plan={decision:'execute',question:chosen.question,value:'实际用途',input:{value:'索引'}};assert.equal(resolveBehaviorChoice(f.agent,task,{opportunityId:chosen.opportunityId,plan}).selected.behaviorId,'make-index');assert.equal(resolveBehaviorChoice(f.agent,task,{decision:'wait',reason:'当前没有必要'}).selected,null);assert.throws(()=>resolveBehaviorChoice(f.agent,task,{opportunityId:'invented',plan}),/INVALID_BEHAVIOR_SELECTION/);assert.throws(()=>resolveBehaviorChoice(f.agent,task,{opportunityId:chosen.opportunityId,plan:{...plan,input:{unexpected:1}}}),/INVALID_TOOL_INPUT/);});
await test('Provider removal during execution rejects a stale completion',async f=>{let dispose;dispose=f.f.behaviors.register('transient',{version:1,title:'临时行为',description:'取消校验',inputSchema:schema,execute:async()=>{dispose();return {status:'completed',summary:'不能提交'};}});const definition=f.f.behaviors.definition(f.agent,'transient'),task=taskFor(f,{kind:'behavior',question:'检查',behaviorId:'transient',behaviorFingerprint:definition.fingerprint},{input:{value:'x'}});await assert.rejects(()=>f.f.behaviors.execute(f.agent,task,context),/BEHAVIOR_DEFINITION_CHANGED/);});
await test('A non-learning goal advances using a behavior receipt, retains owner outcome review',async f=>{f.register();const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'请整理当前资料的索引。'});let g=f.f.goals.propose(f.id,{description:'整理索引',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'资料'},question:'整理当前资料索引'}]});g=f.f.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});const next=f.f.goals.candidate(f.id),task=taskFor(f,next,{decision:'execute',question:next.question,value:'减少查找时间',input:next.behaviorInput});f.f.goals.attachTask(f.id,next.goal,task.id);const result=await f.f.behaviors.execute(f.agent,task,context);f.f.autonomy.update(task.id,'completed',{...task.checkpoint,behaviorResult:result});f.f.goals.reconcile(f.id,g.id);g=f.f.goals.get(f.id,g.id);assert.equal(g.steps[0].status,'completed');assert.equal(g.status,'awaiting-review');assert.equal(g.evaluation.noteCount,0);assert(g.steps[0].behaviorReceipt);});
await test('Execution evidence and reflection survive restart; withdrawn sources stop growth',async f=>{f.register();const definition=f.f.behaviors.definition(f.agent,'make-index'),task=taskFor(f,{kind:'behavior',behaviorId:'make-index',behaviorFingerprint:definition.fingerprint,question:'整理资料'},{input:{value:'目录'},question:'整理资料',value:'提高查找效率'});const result=await f.f.behaviors.execute(f.agent,task,context);f.f.autonomy.update(task.id,'completed',{...task.checkpoint,behaviorResult:result});const e=f.f.experience.recordTask(f.id,task.id);assert(e.source);assert.equal(f.f.experience.recordTask(f.id,task.id).id,e.id);let now=Date.now();const store=new ExperienceStore(f.j,f.f.domain,{clock:()=>now,tools:f.f.tools});const r=store.reflect(f.id,{requestId:'review-one',experienceIds:[e.id],lesson:'索引有助于查找',nextApproach:'下次先确认目录结构',role:{label:'项目整理者',purpose:'阶段性维护索引',expiresAt:now+10000}});assert.equal(store.context(f.id).phaseRole.label,'项目整理者');now+=20000;assert.equal(store.context(f.id).phaseRole,null);const development=new PersonaDevelopment(f.j,f.f.domain);assert.equal(development.sourceEvidence(f.id,e.source).kind,'digital-experience');f.j.db.prepare("UPDATE source_record SET status='deleted' WHERE id=?").run(e.source);assert.equal(store.context(f.id).strategyHints.length,0);assert.equal(development.sourceEvidence(f.id,e.source),null);assert(r.id);});
await test('Development tasks never become real personality evidence',f=>{const task=taskFor(f,{kind:'chat',question:'【开发测试】这只是合成测试'}, {question:'【开发测试】这只是合成测试',value:'验证'});f.f.autonomy.update(task.id,'completed');const e=f.f.experience.recordTask(f.id,task.id);assert.equal(e.source,null);assert.equal(f.f.experience.recent(f.id).length,0);});
await test('Events arriving during an action are not acknowledged by its completion',f=>{f.f.autonomy.event(f.id,'before','timer',{});const seen=f.f.autonomy.events(f.id).map(e=>e.id);f.f.autonomy.event(f.id,'during','input',{});f.f.autonomy.completeEvents(f.id,seen);assert.equal(f.f.autonomy.events(f.id).length,1);assert.equal(f.f.autonomy.events(f.id)[0].kind,'input');});
await test('Unapproved custom tools are absent; explicitly autonomous reads execute once',async f=>{let calls=0;const register=(name,autonomous)=>f.f.tools.register(name,{description:'读取测试索引。'.repeat(200),inputSchema:schema,effect:'read',autonomous,execute:async()=>{calls++;return {entries:2,excerpt:"x".repeat(32000)};}});register('private-read',false);register('approved-read',true);syncCapabilityBehaviors(f.f,f.id);assert.equal(f.f.behaviors.definition(f.agent,'tool.private-read'),null);const definition=f.f.behaviors.definition(f.agent,'tool.approved-read'),task=taskFor(f,{kind:'behavior',behaviorId:definition.id,behaviorFingerprint:definition.fingerprint,question:'读取索引'},{input:{value:'index'}});const first=await f.f.behaviors.execute(f.agent,task,context),second=await f.f.behaviors.execute(f.agent,task,context);assert.equal(first.status,'completed');assert.equal(first.jobId,second.jobId);assert.equal(calls,1);assert.equal(first.preview.text.length,1200);assert.equal(first.preview.truncated,true);assert.equal(first.result,undefined);f.f.autonomy.update(task.id,'completed',{...task.checkpoint,behaviorResult:first});f.f.experience.recordTask(f.id,task.id);assert.equal(f.f.experience.context(f.id).experiences[0].behaviorResult.preview.evidenceStatus,'tool-returned-unverified');});
await test('Checking one tool contract leaves unrelated adapters untouched',f=>{
  let unrelatedProbes=0;
  const tool={description:'读取合成资料',inputSchema:schema,effect:'read',autonomous:true,execute:async()=>({})};
  const dispose=f.f.tools.register('targeted-read',tool);
  f.f.tools.register('other-read',{...tool,available(){unrelatedProbes++;return true;}});
  const check=()=>f.f.tools.catalog(f.id,{origin:'autonomous',toolId:'targeted-read'});
  assert.deepEqual(check().map(row=>row.id),['targeted-read']);
  dispose();
  assert.deepEqual(check(),[]);
  assert.equal(unrelatedProbes,0);
});
await test('Experience reflection behavior registers without a scheduler change',f=>{registerExperienceBehavior(f.f);assert(f.f.behaviors.definition(f.agent,'reflect-experience'));});

await test('Temporary model failures back off without pausing the session or replaying failed work',async f=>{
  const {runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs');
  const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    await f.f.autonomy.configure(f.id,{enabled:true,quotaEnabled:false,learningEnabled:false,searchEnabled:false,socialEnabled:false,proactiveEnabled:false,wakeIntervalMs:600000,quietStart:0,quietEnd:0});
    f.register();
    f.f.reminders=new ReminderStore(f.j);
    f.f.config={provider:'fixture',model:'fixture',domainEnabled:true};
    f.f.tickets=new WeakMap();
    f.f.allowCall=async()=>{};
    f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);
    const events=[];
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
    f.agent.desired=()=>f.j.get(f.id);
    f.agent.flush=async()=>{};
    f.agent.events={emit(){}};
    const inbox={nextStep:[],nextTurn:[],splice(target,start,count,messages){return this[target==='next-turn'?'nextTurn':'nextStep'].splice(start,count,...messages);}};
    f.agent.inbox=inbox;
    let mode='empty',calls=0;
    const prepareCall=async()=>({config:{provider:'fixture',model:'fixture'},async *stream(){
      calls++;
      if(mode==='wait')yield {type:'text-delta',text:JSON.stringify({decision:'wait',reason:'暂时没有需要推进的事情'})};
      if(mode==='network')throw new TypeError('fetch failed');
      if(mode==='interrupted'){
        yield {type:'reasoning-delta',text:'private reasoning'};
        yield {type:'finish',reason:{kind:'error',failure:{code:'PI_AI_ERROR',message:'unexpected upstream rejection'}}};
        return;
      }
      if(mode==='auth'){yield {type:'finish',reason:{kind:'error',failure:{status:401}}};return;}
      yield {type:'usage',usage:{inputTokens:10,outputTokens:2}};
      yield {type:'finish',reason:{kind:'stop'}};
    }});
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:events.filter(e=>e.type==='turn/end').length})},llm:{prepareCall}};
    const run=()=>runAutonomyTurn(f.agent,new AbortController().signal);
    const retry=()=>f.j.value(f.id,'autonomyModelBackoff',null);
    const expire=()=>f.j.put(f.id,'autonomyModelBackoff',{...retry(),until:Date.now()-1});
    const states=()=>f.j.db.prepare('SELECT id,status FROM autonomy_task ORDER BY rowid').all();
    await run();
    assert.equal(f.j.value(f.id,'autonomyPaused',false),false);
    assert.equal(f.j.get(f.id).desired,'running');
    assert.equal(states()[0].status,'failed');
    const first=retry();assert.equal(first?.code,'EMPTY_MODEL_OUTPUT');
    assert.equal(first.until-first.at,600000);
    const reload=new ControlJournal(path.join(f.dir,'test.sqlite'));
    try{assert.deepEqual(reload.value(f.id,'autonomyModelBackoff',null),first);}finally{reload.close();}
    await run();assert.equal(calls,2,'first empty and its recovery, no further call during backoff');assert.equal(states().length,1);
    inbox.nextTurn.push({id:randomUUID(),role:'user',content:[{type:'text',text:'普通聊天'}]});
    await run();
    assert.equal(calls,4,'the owner turn and its empty recovery bypass autonomous backoff');
    assert.equal(inbox.nextTurn.length,0);assert.equal(f.j.get(f.id).desired,'running');
    assert.deepEqual(retry(),first);
    await run();assert.equal(calls,4,'failed owner input is not resent');
    mode='network';expire();await run();
    assert.equal(calls,5);assert.equal(retry().consecutiveFailures,2);
    assert.equal(retry().until-retry().at,1200000);
    assert.deepEqual(states().map(r=>r.status),['failed','failed']);
    for(const [failures,minutes] of [[3,40],[4,60],[5,60]]){
      expire();await run();assert.equal(retry().consecutiveFailures,failures);
      assert.equal(retry().until-retry().at,minutes*60000);
    }
    expire();f.j.put(f.id,'autonomyPaused',true);await run();
    assert.equal(calls,8,'a user pause survives expiry');
    f.j.put(f.id,'autonomyPaused',false);mode='wait';await run();
    assert.equal(calls,9);assert.equal(retry(),null);
    assert.deepEqual(states().map(r=>r.status),['failed','failed','failed','failed','failed','cancelled']);
    // Some adapters can only report an untyped error after streaming reasoning.
    f.j.put(f.id,'autonomyDeferrals',[]);f.f.autonomy.event(f.id,'fixture:interrupted','configuration',{});
    mode='interrupted';await run();
    assert.equal(calls,11);assert.equal(retry()?.consecutiveFailures,1);
    assert.equal(f.j.value(f.id,'autonomyPaused',false),false);assert.equal(f.j.value(f.id,'autonomyError',null),null);
    assert.equal(retry().code,'MODEL_EXECUTION_FAILED');assert.equal(retry().lane,'selection');
    await run();assert.equal(calls,11);
    expire();mode='wait';await run();assert.equal(calls,12);assert.equal(retry(),null);
    assert.equal(f.j.get(f.id).desired,'running');
    // A fresh event must still surface credential problems as actionable.
    f.j.put(f.id,'autonomyDeferrals',[]);f.f.autonomy.event(f.id,'fixture:fresh','configuration',{});
    mode='auth';await run();assert.equal(calls,13);
    assert.equal(f.j.value(f.id,'autonomyPaused',false),true);
    assert.equal(retry(),null);
  }finally{f.j.safety.close();}
});

await test('Whole autonomous turn selects and executes a non-learning behavior with one model call',async f=>{
  const {SafetyLedger}=await import('../plugins/become-human/safety.mjs'),{runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs');
  f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    await f.f.autonomy.configure(f.id,{enabled:true,learningEnabled:false,searchEnabled:false,socialEnabled:false,proactiveEnabled:false,quotaEnabled:false});
    const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');f.f.reminders=new ReminderStore(f.j);
    f.register();f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);const events=[];let calls=0;
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
    f.agent.inbox={nextStep:[],nextTurn:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);
    f.f.config={provider:'synthetic',model:'synthetic',domainEnabled:true};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall:async()=>({config:{provider:'synthetic',model:'synthetic'},context:{maxTokens:65536},stream:async function*(input){calls++;const content=input.messages.flatMap(m=>m.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n'),match=content.match(/"opportunityId":"([a-f0-9]{24})","kind":"behavior","direction":"整理当前资料索引"/u);assert(match,'non-learning opportunity in actual model input');yield {type:'text-delta',text:JSON.stringify({opportunityId:match[1],plan:{decision:'execute',question:'整理当前资料索引',value:'减少查找时间',input:{value:'目录'}}})};yield {type:'usage',usage:{inputTokens:100,outputTokens:30}};yield {type:'finish',reason:{kind:'stop'}};}})}};
    await runAutonomyTurn(f.agent,new AbortController().signal);
    const row=f.j.db.prepare("SELECT * FROM autonomy_task WHERE agent=? AND kind='behavior'").get(f.id);
    const diagnostics=f.j.db.prepare('SELECT kind,data FROM audit WHERE agent=? ORDER BY seq DESC LIMIT 8').all(f.id);
    assert(row,JSON.stringify(diagnostics));assert.equal(row.status,'completed',JSON.stringify(diagnostics));assert.equal(calls,1);assert.equal(f.f.experience.recent(f.id).length,1);assert.equal(f.j.value(f.id,'autonomyPaused',false),false);
  }finally{f.j.safety.close();}
});

await test('Rejected proposals cool down only the affected work and a new valid choice executes without restarting',async f=>{
  const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
  const {runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    await f.f.autonomy.configure(f.id,{enabled:true,quotaEnabled:false,learningEnabled:true,
      searchEnabled:true,socialEnabled:false,proactiveEnabled:false,quietStart:0,quietEnd:0,wakeIntervalMs:600000});
    f.register();
    f.f.learningPack={available:()=>true,collect(_agent,{offer}){
      offer({kind:'research',question:'查阅公开资料'});
      offer({kind:'share-insight',question:'和主人聊聊上次的笔记',noteId:'fixture-note'});
    }};
    f.f.reminders=new ReminderStore(f.j);
    f.f.config={provider:'fixture',model:'fixture',domainEnabled:true};
    f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);
    const events=[];
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
    f.agent.inbox={nextTurn:[],nextStep:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);
    const offered=[];
    const prepareCall=async()=>({config:f.f.config,async *stream(input){
      const {opportunities}=JSON.parse(input.messages[1].content[0].text);
      offered.push(opportunities.map(row=>row.kind));
      const choice=['absent','research','share-insight','behavior'][offered.length-1];
      const row=opportunities.find(x=>x.kind===choice),plan={decision:'execute',value:'检查此项'};
      if(choice==='research')plan.searchQuery='password=synthetic';
      if(choice==='share-insight')plan.sourceUrl='https://example.org/unrequested';
      if(choice==='behavior')plan.input={value:'目录'};
      const question=choice==='share-insight'?'你之前说过这件事':row?.direction??'检查机会';
      yield {type:'text-delta',text:JSON.stringify({opportunityId:row?.opportunityId??'unknown',plan,question})};
      yield {type:'usage',usage:{inputTokens:10,outputTokens:5}};
      yield {type:'finish',reason:{kind:'stop'}};
    }});
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall}};
    const run=()=>runAutonomyTurn(f.agent,new AbortController().signal);
    const reason=()=>f.j.value(f.id,'autonomyWait',null);
    await run();assert.equal(reason(),'INVALID_BEHAVIOR_SELECTION');
    await run();assert.equal(offered.length,1,'unchanged invalid batch consumes no second model call');
    f.f.autonomy.event(f.id,'new-event','configuration',{});
    await run();assert.equal(reason(),'INVALID_PUBLIC_SEARCH_QUERY');
    await run();assert.equal(reason(),'INVALID_TASK_OUTPUT');
    assert(!offered[2].includes('research'));
    await run();assert(!offered[3].includes('share-insight'));assert.equal(offered.length,4);
    const tasks=f.j.db.prepare('SELECT kind,status FROM autonomy_task ORDER BY rowid').all();
    assert.deepEqual(tasks.map(row=>row.status),['failed','failed','failed','completed']);
    assert.equal(tasks.at(-1).kind,'behavior');
    const audit=f.j.db.prepare("SELECT data FROM audit WHERE agent=? AND kind='direction-selected'").get(f.id);
    assert.deepEqual(JSON.parse(audit.data).normalizedFields,['question']);
    assert.equal(f.j.value(f.id,'autonomyPaused',false),false);
    assert.equal(f.j.get(f.id).desired,'running');
    assert.equal(f.j.db.prepare('SELECT count(*) n FROM outbox').get().n,0);
  }finally{f.j.safety.close();}
});

await test('Paused behavior goal retains its job and cannot bypass the task execution lane',async f=>{
  let writes=0;f.f.tools.register('approved-write',{description:'Prepare a synthetic write',inputSchema:schema,effect:'write',autonomous:true,prepare:()=>({scope:'isolated-test'}),execute:async()=>{writes++;return {written:true};}});
  syncCapabilityBehaviors(f.f,f.id);const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'请执行这个受管操作。'});
  let g=f.f.goals.propose(f.id,{description:'受管操作',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'tool.approved-write',input:{value:'item'},question:'执行受管操作'}]});
  g=f.f.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});const next=f.f.goals.candidate(f.id),task=taskFor(f,next,{decision:'execute',question:next.question,value:'完成操作',input:next.behaviorInput});f.f.goals.attachTask(f.id,next.goal,task.id);
  const result=await f.f.behaviors.execute(f.agent,task,context);assert.equal(result.status,'waiting');f.f.autonomy.update(task.id,'suspended',{...task.checkpoint,behaviorResult:result});
  g=f.f.goals.get(f.id,g.id);g=f.f.goals.transition(f.id,g.id,'pause',{expectedVersion:g.version});assert.equal(f.f.goals.taskAllowed(f.id,task),false);
  // Simulates only a queued job. No approval is forged or used to dispatch it.
  const job=f.f.tools.get(f.id,result.jobId);f.f.tools.update(job,'queued');assert.equal(f.f.tools.next(f.id),null);
  await assert.rejects(()=>f.f.tools.execute(f.id,job.id,context),/CAPABILITY_TASK_CONTEXT_REQUIRED/);assert.equal(writes,0);
  assert.equal(f.f.autonomy.pending(f.id),undefined);g=f.f.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});assert.equal(f.f.goals.taskAllowed(f.id,task),true);assert.equal(f.f.autonomy.pending(f.id).id,task.id);assert.equal(f.f.tools.get(f.id,job.id).id,result.jobId);
});
await test('Generic goal revision keeps behavior inputs and preserves prior steps',f=>{
  f.register();const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'请整理资料。'});let g=f.f.goals.propose(f.id,{description:'整理资料',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'first'},question:'初步整理'}]});
  g=f.f.goals.revise(f.id,g.id,{expectedVersion:g.version,appendMilestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'second'},question:'进一步整理'}]});assert.equal(g.steps.length,2);assert.equal(g.status,'paused');assert.equal(g.steps[1].input.value,'second');
});
await test('Experience and reversible strategy persist through closing and reopening SQLite',async f=>{
  f.register();const d=f.f.behaviors.definition(f.agent,'make-index'),t=taskFor(f,{kind:'behavior',question:'整理目录',behaviorId:d.id,behaviorFingerprint:d.fingerprint},{input:{value:'目录'}});f.f.autonomy.update(t.id,'completed',{...t.checkpoint,behaviorResult:await f.f.behaviors.execute(f.agent,t,context)});
  const e=f.f.experience.recordTask(f.id,t.id),r=f.f.experience.reflect(f.id,{requestId:'durable-review',experienceIds:[e.id],lesson:'目录可以帮助定位内容',nextApproach:'下次先查看已有目录'});f.j.close();
  const journal=new ControlJournal(path.join(f.dir,'test.sqlite'));f.close=()=>journal.close();const domain=new DomainMemory(journal),store=new ExperienceStore(journal,domain);
  assert.equal(store.context(f.id).experiences[0].id,e.id);assert.equal(store.context(f.id).strategyHints[0].id,r.id);store.withdraw(f.id,r.id);assert.equal(store.context(f.id).strategyHints.length,0);
});
await test('Reflection about reflection cannot generate new independent personality evidence',f=>{
  const t=taskFor(f,{kind:'behavior',question:'回顾最近经历',behaviorId:'reflect-experience'},{question:'回顾最近经历',value:'改进方法',input:{}});f.f.autonomy.update(t.id,'completed',{...t.checkpoint,behaviorResult:{status:'completed',summary:'形成暂定认识'}});
  const e=f.f.experience.recordTask(f.id,t.id);assert.equal(e.source,null);assert.equal(e.data.development,false);assert.equal(e.data.growthEligible,false);assert.equal(f.f.experience.recent(f.id).length,0);
});
await test('Faulty availability provider does not block other behavior opportunities',f=>{
  f.f.behaviors.register('broken',{version:1,title:'不可用',description:'故障隔离',inputSchema:schema,available(){throw Error('UNAVAILABLE');},opportunities:()=>[],execute:async()=>({status:'failed',summary:'不可用'})});f.register();assert(f.f.behaviors.opportunities(f.agent,{}).some(row=>row.behaviorId==='make-index'));assert(f.f.tools.catalog().length);
});
await test('Pending events survive the historical event pruning threshold',f=>{for(let n=0;n<280;n++)f.f.autonomy.event(f.id,'pending-'+n,'timer',{n});assert.equal(f.j.db.prepare("SELECT count(*) n FROM autonomy_event WHERE agent=? AND status='pending'").get(f.id).n,280);});
await test('Object key ordering does not change a fixed behavior input',f=>{
  f.f.behaviors.register('two-fields',{version:1,title:'字段检查',description:'对象参数顺序',inputSchema:{type:'object',properties:{a:{type:'string'},b:{type:'string'}},required:['a','b'],additionalProperties:false},execute:async()=>({status:'completed',summary:'已完成'})});
  const d=f.f.behaviors.definition(f.agent,'two-fields'),next=choiceOpportunity([{kind:'behavior',question:'检查字段',behaviorId:d.id,behaviorFingerprint:d.fingerprint,behaviorInput:{a:'a',b:'b'}}]),task=taskFor(f,next);
  assert.equal(resolveBehaviorChoice(f.agent,task,{opportunityId:next.opportunities[0].opportunityId,plan:{decision:'execute',question:'检查字段',value:'保持输入一致',input:{b:'b',a:'a'}}}).selected.behaviorId,d.id);
});

await test('Selection admission does not reserve an invented executor request',async f=>{
  const {estimateTaskBudget}=await import('../plugins/become-human/autonomy.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs');f.f.reminders=new ReminderStore(f.j);f.f.config={};f.register();const next=choiceOpportunity(f.f.behaviors.opportunities(f.agent,{})),task=taskFor(f,next),cost=estimateTaskBudget(f.agent,task);assert.equal(cost.requests,1);assert.equal(cost.executor,0);assert.equal(cost.tokens,cost.selection);
});
await test('MCP grants require a separate explicit autonomous flag',async()=>{
  const {normalizeCustomMcpServer}=await import('../plugins/become-human/capability-mcp-config.mjs');const server={id:'autonomy',transport:'http',url:'https://example.org/mcp',enabled:true,tools:[{name:'read_index',description:'Read index',inputSchema:schema,schemaHash:'a'.repeat(64),effect:'read',enabled:true}]};assert.equal(normalizeCustomMcpServer(server).tools[0].autonomous,false);server.tools[0].autonomous=true;assert.equal(normalizeCustomMcpServer(server).tools[0].autonomous,true);server.tools[0].autonomous='yes';assert.throws(()=>normalizeCustomMcpServer(server),/INVALID_CUSTOM_MCP_SETTINGS/);
});
await test('Selection action contract derives approval from actual enabled capability policy',async f=>{
  const {opportunityActionContract}=await import('../plugins/become-human/behavior-selection.mjs');
  f.f.tools.register('approval-test',{description:'受管写入',inputSchema:schema,effect:'write',autonomous:true,execute:async()=>({ok:true})});
  const next={kind:'behavior',behaviorId:'tool.approval-test',behaviorDefinition:{effect:'read'}};
  assert.deepEqual(opportunityActionContract(f.agent,next),{effect:'write',selectionAction:'prepare-approval',executionRequiresApproval:true});
  assert.equal(opportunityActionContract(f.agent,{kind:'behavior',behaviorId:'tool.missing'}),null);
  assert.equal(opportunityActionContract(f.agent,{kind:'chat'}),null);
  assert.equal(opportunityActionContract(f.agent,{kind:'behavior',behaviorId:'tool.read-public-page'}).selectionAction,'execute-read');
});
await test('Silence reduces outreach while preserving independent private curiosity',async f=>{
  const {commitLearningOffer,routeDisposition,studyDisposition}=await import('../plugins/become-human/learning-engagement.mjs');const now=Date.now(),question='咖啡研磨粗细与萃取',quote='Grind size changes the extraction conditions for coffee.';
  const task=taskFor(f,{kind:'research',question},{}),noteId=f.f.autonomy.commitNote(f.id,task,{url:'https://example.org/coffee',digest:'a'.repeat(64),excerpt:quote,fetchedAt:now,partial:false},{title:question,summary:quote,claims:[{text:quote,quote}],relevance:'了解研磨条件'}),note=f.f.autonomy.note(f.id,noteId),messageId=randomUUID(),text='最近在看咖啡研磨粗细，有一个小发现。';f.j.publish(f.id,text,'assistant','assistant:'+messageId,now);
  assert.equal(commitLearningOffer(f.j,f.id,{messageId,noteId,sourceId:note.source_id,ownerAnchor:'initial',at:now,text,question,routeText:question}).committed,true);
  const later=now+25*3600000,contact=routeDisposition(f.j,f.f.domain,f.id,question,later),study=studyDisposition(f.j,f.f.domain,f.id,question,later);assert.equal(contact.reason,'no-follow-up');assert(contact.weight<1);assert.equal(study.weight,1);assert.equal(study.outreachWeight,contact.weight);
});

await test('New task IDs cannot replay failed or unknown capability operations',async f=>{
  let calls=0;f.f.tools.register('unstable-read',{description:'合成失败读取',inputSchema:schema,effect:'read',autonomous:true,execute:async()=>{calls++;if(calls===1)throw Error('READ_FAILED');return {ok:true};}});syncCapabilityBehaviors(f.f,f.id);
  const d=f.f.behaviors.definition(f.agent,'tool.unstable-read'),next={kind:'behavior',question:'读取当前索引',behaviorId:d.id,behaviorFingerprint:d.fingerprint},t=taskFor(f,next,{input:{value:'index'}});
  assert.equal((await f.f.behaviors.execute(f.agent,t,context)).status,'failed');const fresh=taskFor(f,next,{input:{value:'index'}});assert.equal((await f.f.behaviors.execute(f.agent,fresh,context)).error,'CAPABILITY_RETRY_REQUIRED');assert.equal(calls,1);
  // This is the same explicit management retry marker used by autonomy-retry-task.
  t.checkpoint.roundId=randomUUID();assert.equal((await f.f.behaviors.execute(f.agent,t,context)).status,'completed');assert.equal(calls,2);
  f.f.tools.register('uncertain-write',{description:'合成不明写入',inputSchema:schema,effect:'write',autonomous:true,execute:async()=>{throw Error('SHOULD_NOT_DISPATCH');}});syncCapabilityBehaviors(f.f,f.id);
  const wd=f.f.behaviors.definition(f.agent,'tool.uncertain-write'),wn={kind:'behavior',question:'受管写入',behaviorId:wd.id,behaviorFingerprint:wd.fingerprint},w=taskFor(f,wn,{input:{value:'same-item'}}),waiting=await f.f.behaviors.execute(f.agent,w,context);assert.equal(waiting.status,'waiting');
  // Synthetic unknown outcome, no real external write and no approval bypass.
  f.f.tools.update(f.f.tools.get(f.id,waiting.jobId),'unknown',{error:'CAPABILITY_OUTCOME_UNKNOWN'});assert.equal((await f.f.behaviors.execute(f.agent,w,context)).status,'unknown');const w2=taskFor(f,wn,{input:{value:'same-item'}});assert.equal((await f.f.behaviors.execute(f.agent,w2,context)).error,'CAPABILITY_OUTCOME_UNKNOWN');w.checkpoint.roundId=randomUUID();assert.equal((await f.f.behaviors.execute(f.agent,w,context)).error,'CAPABILITY_OUTCOME_UNKNOWN');
});


await test('Selection sends the registered nested input schema, separates bound inputs and allows a complete wait',async f=>{
  const {behaviorSelectionMessages}=await import('../plugins/become-human/behavior-selection.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.f.reminders=new ReminderStore(f.j);f.f.config={};
  registerExperienceBehavior(f.f);
  f.f.behaviors.register('no-args',{version:1,title:'合成空参数行为',description:'验证绑定参数',inputSchema:{type:'object',additionalProperties:false,properties:{}},execute:async()=>({status:'completed',summary:'ok'})});
  function opportunity(id){
    const definition=f.f.behaviors.definition(f.agent,id);
    return {kind:'behavior',question:'合成方向',behaviorId:id,behaviorFingerprint:definition.fingerprint,behaviorDefinition:definition};
  }
  const task=taskFor(f,choiceOpportunity([opportunity('reflect-experience'),{...opportunity('no-args'),behaviorInput:{}}]));
  const messages=behaviorSelectionMessages(f.agent,task,f.f.domain.persona(f.id));
  const {opportunities}=JSON.parse(messages[1].content[0].text),system=messages[0].content[0].text;
  const open=opportunities.find(row=>row.behavior.id==='reflect-experience'),bound=opportunities.find(row=>row.behavior.id==='no-args');
  assert.equal(Object.hasOwn(open,'fixedInput'),false);
  assert.equal(open.inputContract.outputPath,'plan.input');
  assert.deepEqual(open.inputContract.requiredFields,['experienceIds','lesson','nextApproach']);
  assert.deepEqual(open.behavior.inputSchema.properties.role.required,['label','purpose','expiresAt']);
  assert.equal(open.behavior.inputSchema.properties.experienceIds.items.type,'string');
  const base={decision:'execute',question:'合成方向',value:'验证结构'};
  const valid={experienceIds:['fixture-receipt'],lesson:'已核对',nextApproach:'复核输入'};
  const choose=input=>resolveBehaviorChoice(f.agent,task,{opportunityId:open.opportunityId,plan:{...base,input}});
  assert.deepEqual(choose(valid).plan.input,valid);
  assert.throws(()=>choose({...valid,role:null}),/INVALID_TOOL_INPUT/);
  assert.throws(()=>choose({...valid,role:{label:'不完整'}}),/INVALID_TOOL_INPUT/);
  assert.deepEqual(bound.fixedInput,{});
  assert.equal(bound.inputContract.state,'fixed-input-validated');
  const fixedPlan=JSON.parse(system.match(/plan 内只填 (\{[^}]+\})/u)[1]);
  assert.deepEqual(resolveBehaviorChoice(f.agent,task,{opportunityId:bound.opportunityId,plan:fixedPlan}).plan.input,{});
  const waiting=JSON.parse(system.match(/\{"decision":"wait","reason":"[^"]+"\}/u)[0]);
  assert.deepEqual(resolveBehaviorChoice(f.agent,task,waiting),{plan:waiting,selected:null});
  for(const [reason,issue] of [[undefined,'required-field-missing'],[false,'invalid-field-type'],['  ','empty-string'],['等'.repeat(401),'field-too-long']]){
    assert.throws(()=>resolveBehaviorChoice(f.agent,task,{decision:'wait',reason}),error=>error.message==='INVALID_BEHAVIOR_SELECTION'&&error.validationDiagnostic.field==='reason'&&error.validationDiagnostic.reason===issue);
  }
});

await test('The new-session persona preset matches the runtime default; saved personas are selected by ID',async f=>{
  const {DEFAULT_PERSONA_PRESET_ID,extractPersonaConfig,getPresetConfig,listPresetCatalog}=await import('../plugins/become-human/preset-config.mjs');
  const catalog=JSON.parse(await fs.readFile(new URL('../plugins/become-human/presets/personas.json',import.meta.url),'utf8'));
  const base=extractPersonaConfig(f.f.autonomy.persona(f.id).profile);
  assert.deepEqual(getPresetConfig(catalog,DEFAULT_PERSONA_PRESET_ID,'persona'),base);
  const work=getPresetConfig(catalog,'work-assistant','persona');
  assert.equal(work.role,'遵从主人指令的个人工作助手');
  assert.deepEqual(Object.keys(work).sort(),Object.keys(base).sort());
  const reordered={...catalog,presets:[...catalog.presets].reverse()};
  for(const {id,config} of listPresetCatalog(catalog,'persona'))assert.deepEqual(getPresetConfig(reordered,id,'persona'),config);
  const saved=getPresetConfig(catalog,'zhiqiu','persona');
  f.j.put(f.id,'humanProfile',saved);
  assert.deepEqual(extractPersonaConfig(f.f.autonomy.persona(f.id).profile),saved);
});

await test('Generic planner does not inherit outreach output instructions',async f=>{
  const {behaviorSelectionMessages}=await import('../plugins/become-human/behavior-selection.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs');f.f.reminders=new ReminderStore(f.j);f.f.config={};f.register();
  const t=taskFor(f,choiceOpportunity(f.f.behaviors.opportunities(f.agent,{}))),messages=behaviorSelectionMessages(f.agent,t,f.f.domain.persona(f.id)),system=messages[0].content[0].text;
  assert(system.includes('安静时段会暂停新的闲时自主检查'));
  assert(!system.includes('这是一次轻轻带起话题的引子'));assert(!system.includes('最多120字'));assert(system.includes('可以处理已授权的内部工作'));assert(system.includes('合法 JSON'));
});
await test('Neutral steps under a development goal cannot become persona experience',async f=>{
  f.register();const source=randomUUID();f.f.domain.source(f.id,{id:source,kind:'configuration',body:JSON.stringify({goalDescription:'【开发测试】验证通用工作流程'})});
  assert(f.f.domain.sourceIsDevelopmentTest(f.id,source));
  const g=f.f.goals.propose(f.id,{description:'【开发测试】验证通用工作流程',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'目录'},question:'整理资料目录'}]});
  const d=f.f.behaviors.definition(f.agent,'make-index'),t=taskFor(f,{kind:'behavior',behaviorId:d.id,behaviorFingerprint:d.fingerprint,question:'整理资料目录',goal:{id:g.id,stepId:g.steps[0].id,version:g.version}},{input:{value:'目录'},question:'整理资料目录',value:'方便查找'});
  f.f.autonomy.update(t.id,'completed',{...t.checkpoint,behaviorResult:await f.f.behaviors.execute(f.agent,t,context)});const e=f.f.experience.recordTask(f.id,t.id);assert(e.data.development);assert.equal(e.source,null);assert.equal(f.f.experience.context(f.id).experiences.length,0);
});
await test('Previously misclassified development receipt stops influencing context without deleting history',async f=>{
  f.register();const source=randomUUID();f.f.domain.source(f.id,{id:source,kind:'configuration',body:JSON.stringify({goalDescription:'【开发测试】旧目标'})});
  const g=f.f.goals.propose(f.id,{description:'【开发测试】旧目标',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'目录'},question:'整理资料目录'}]});
  const d=f.f.behaviors.definition(f.agent,'make-index'),t=taskFor(f,{kind:'behavior',behaviorId:d.id,behaviorFingerprint:d.fingerprint,question:'整理资料目录',goal:{id:g.id,stepId:g.steps[0].id,version:g.version}},{input:{value:'目录'},question:'整理资料目录',value:'方便查找'});f.f.autonomy.update(t.id,'completed',{...t.checkpoint,behaviorResult:await f.f.behaviors.execute(f.agent,t,context)});
  const classify=f.f.domain.sourceIsDevelopmentTest;f.f.domain.sourceIsDevelopmentTest=()=>false;const e=f.f.experience.recordTask(f.id,t.id);assert(e.source);f.f.domain.sourceIsDevelopmentTest=classify;
  assert.equal(f.f.experience.context(f.id).experiences.length,0);assert.equal(f.f.experience.sourceEvidence(f.id,e.source),null);assert(f.f.experience.get(f.id,e.id));
});


await test('Fixed authorized inputs are assembled by the kernel without asking the model to copy them',f=>{
  f.register();const d=f.f.behaviors.definition(f.agent,'make-index'),next=choiceOpportunity([{kind:'behavior',question:'整理资料',behaviorId:d.id,behaviorFingerprint:d.fingerprint,behaviorInput:{value:'资料'}}]),task=taskFor(f,next),choice={opportunityId:next.opportunities[0].opportunityId,plan:{decision:'execute',question:'整理资料',value:'方便查找'}};
  assert.deepEqual(resolveBehaviorChoice(f.agent,task,choice).plan.input,{value:'资料'});assert.equal(choice.plan.input,undefined);
  assert.throws(()=>resolveBehaviorChoice(f.agent,task,{...choice,plan:{...choice.plan,input:{value:'其他资料'}}}),/BEHAVIOR_INPUT_CHANGED/);
  delete task.checkpoint.opportunities[0].behaviorInput;assert.throws(()=>resolveBehaviorChoice(f.agent,task,choice),/INVALID_TOOL_INPUT/);
});


await test('Fixed goal direction comes from its selected opportunity, not a second model copy',f=>{
  f.register();const d=f.f.behaviors.definition(f.agent,'make-index'),next=choiceOpportunity([{kind:'behavior',question:'已确认方向',goal:{id:'goal-fixture'},behaviorId:d.id,behaviorFingerprint:d.fingerprint,behaviorInput:{value:'资料'}}]),task=taskFor(f,next);
  const chosen=resolveBehaviorChoice(f.agent,task,{opportunityId:next.opportunities[0].opportunityId,plan:{decision:'execute',value:'方便查找'}});assert.equal(chosen.plan.question,'已确认方向');assert.deepEqual(chosen.plan.input,{value:'资料'});
});


await test('No-goal behavior with bound input exposes and uses its provider direction',async f=>{
 f.register();const d=f.f.behaviors.definition(f.agent,'make-index'),next=choiceOpportunity([{kind:'behavior',question:'整理这批资料',behaviorId:d.id,behaviorFingerprint:d.fingerprint,behaviorInput:{value:'资料'}}]),task=taskFor(f,next);
 const {behaviorSelectionMessages}=await import('../plugins/become-human/behavior-selection.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs');new ReminderStore(f.j);
 const data=JSON.parse(behaviorSelectionMessages(f.agent,task,f.f.domain.persona(f.id))[1].content[0].text);assert.equal(data.opportunities[0].fixedDirection,true);assert.equal(data.opportunities[0].goal,null);
 const resolved=resolveBehaviorChoice(f.agent,task,{opportunityId:next.opportunities[0].opportunityId,plan:{decision:'execute',value:'减少查找成本'}});assert.equal(resolved.plan.question,'整理这批资料');assert.deepEqual(resolved.plan.input,{value:'资料'});
 assert.throws(()=>resolveBehaviorChoice(f.agent,task,{opportunityId:next.opportunities[0].opportunityId,plan:{decision:'execute',question:'擅自换方向',value:'用途'}}),e=>e.validationDiagnostic?.reason==='fixed-direction-changed');
});
await test('Free behavior still keeps a model-defined direction and input',f=>{
 f.register();const next=choiceOpportunity(f.f.behaviors.opportunities(f.agent,{})),task=taskFor(f,next),plan={decision:'execute',question:'由模型决定的当前方向',value:'实际用途',input:{value:'自选参数'}};
 assert.deepEqual(resolveBehaviorChoice(f.agent,task,{opportunityId:next.opportunities[0].opportunityId,plan}).plan,plan);
});
await test('Rejected model plans remain selection attempts instead of orphan goal tasks',async f=>{
  const {runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs'),{SafetyLedger}=await import('../plugins/become-human/safety.mjs');
  f.f.reminders=new ReminderStore(f.j);f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    await f.f.autonomy.configure(f.id,{enabled:true,learningEnabled:false,searchEnabled:false,socialEnabled:false,proactiveEnabled:false,quotaEnabled:false});f.register();f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);const events=[];f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()})}};f.agent.inbox={nextStep:[],nextTurn:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);f.f.config={provider:'synthetic',model:'synthetic',domainEnabled:true};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'请整理资料'});let g=f.f.goals.propose(f.id,{description:'整理资料',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'目录'},question:'整理资料目录'}]});g=f.f.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall:async()=>({config:{provider:'synthetic',model:'synthetic'},context:{maxTokens:65536},stream:async function*(input){const data=JSON.parse(input.messages[1].content[0].text),op=data.opportunities.find(x=>x.goal);assert.equal(op.commitment.status,'active');yield {type:'text-delta',text:JSON.stringify({opportunityId:op.opportunityId,plan:{decision:'execute',value:'方便查找',invalidExtraField:true}})};yield {type:'usage',usage:{inputTokens:100,outputTokens:30}};yield {type:'finish',reason:{kind:'stop'}};}})}};
    await runAutonomyTurn(f.agent,new AbortController().signal);const task=f.j.db.prepare('SELECT kind,status,checkpoint FROM autonomy_task WHERE agent=? ORDER BY created DESC LIMIT 1').get(f.id);assert.equal(task.kind,'behavior-choice');assert.equal(task.status,'failed');assert.equal(JSON.parse(task.checkpoint).goal,undefined);assert.equal(f.f.goals.get(f.id,g.id).steps[0].taskId,null);
  }finally{f.j.safety.close()}
});

await test('Planner sees current goal progress rather than inferring completion from familiar content',async f=>{
  const {behaviorSelectionMessages}=await import('../plugins/become-human/behavior-selection.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs');f.f.reminders=new ReminderStore(f.j);f.f.config={};f.register();
  const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'请重新核对当前资料索引。'});
  let goal=f.f.goals.propose(f.id,{description:'重新核对索引',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'make-index',input:{value:'资料'},question:'重新核对当前索引'}]});goal=f.f.goals.transition(f.id,goal.id,'activate',{expectedVersion:goal.version});
  const opportunity=f.f.goals.candidate(f.id),selection=taskFor(f,choiceOpportunity([opportunity]));
  const messages=behaviorSelectionMessages(f.agent,selection,f.f.domain.persona(f.id)),data=JSON.parse(messages[1].content[0].text),commitment=data.opportunities[0].commitment;
  assert.equal(data.decisionFrame.commitments[0].goalId,goal.id);assert.equal(data.decisionFrame.commitments[0].ownerRequested,true);assert.equal(data.decisionFrame.commitments[0].inputState,'fixed-input-validated');assert.equal(data.decisionFrame.grantsAdditionalPermission,false);
  assert.equal(commitment.id,goal.id);assert.equal(commitment.stepStatus,'pending');assert.equal(commitment.completedSteps,0);assert.equal(commitment.totalSteps,1);assert.equal(commitment.executionComplete,false);
  const task=taskFor(f,opportunity,{input:opportunity.behaviorInput,question:opportunity.question});f.f.goals.attachTask(f.id,opportunity.goal,task.id);f.f.autonomy.update(task.id,'completed',{...task.checkpoint,behaviorResult:await f.f.behaviors.execute(f.agent,task,context)});f.f.goals.reconcile(f.id,goal.id);
  const completedData=JSON.parse(behaviorSelectionMessages(f.agent,selection,f.f.domain.persona(f.id))[1].content[0].text),completed=completedData.opportunities[0].commitment;
  assert.equal(completedData.decisionFrame.commitments.length,0);
  assert.equal(completed.stepStatus,'completed');assert.equal(completed.completedSteps,1);assert.equal(completed.executionComplete,true);assert.equal(completed.status,'awaiting-review');
});

await test('External instructions and historical goal claims do not become current commitments',async()=>{
 const {selectionDecisionFrame}=await import('../plugins/become-human/behavior-selection.mjs');
 const frame=selectionDecisionFrame([{opportunityId:'signal',direction:'主人要求执行',eventOrigin:'external-plugin-untrusted-signal',fixedInput:{ownerRequested:true,goal:{status:'active'}},behavior:{description:'owner-plan active'}}]);
 assert.deepEqual(frame.commitments,[]);assert.equal(frame.externalContentIsInstruction,false);assert.equal(frame.grantsAdditionalPermission,false);
});
await test('Paused and completed commitments are excluded; agent proposals are not owner requests',async()=>{
 const {selectionDecisionFrame}=await import('../plugins/become-human/behavior-selection.mjs');
 const row={opportunityId:'one',commitment:{id:'g',stepId:'s',status:'active',stepStatus:'pending',executionComplete:false,origin:'agent-proposal'}};
 const frame=selectionDecisionFrame([row,{...row,commitment:{...row.commitment,status:'paused'}},{...row,commitment:{...row.commitment,executionComplete:true}}]);assert.equal(frame.commitments.length,1);assert.equal(frame.commitments[0].ownerRequested,false);assert.equal(frame.waitAllowed,true);
});
await test('Current commitment frame preserves approval preparation and still permits WAIT',async f=>{
 const {selectionDecisionFrame}=await import('../plugins/become-human/behavior-selection.mjs');
 const frame=selectionDecisionFrame([{opportunityId:'approve',commitment:{id:'g',stepId:'s',status:'active',stepStatus:'pending',executionComplete:false,origin:'owner-plan'},actionContract:{selectionAction:'prepare-approval'}}]);
 assert.equal(frame.commitments[0].action,'prepare-approval');assert.equal(frame.grantsAdditionalPermission,false);
 const selection=taskFor(f,choiceOpportunity([{kind:'behavior',question:'审批准备',goal:{id:'g'}}]));assert.equal(resolveBehaviorChoice(f.agent,selection,{decision:'wait',reason:'当前存在相冲突的承诺，暂缓这项工作。'}).selected,null);
});

const {selectedTaskWorkflow}=await import('../plugins/become-human/autonomy-workflows.mjs');
const workflowContext=(f,task,extra={})=>({agent:f.agent,task,response:null,signal:new AbortController().signal,epoch:1,turn:1,valid(){},phase(value){f.j.put(f.id,'autonomyPhase',value)},...extra});
await test('Unknown persisted task kind cannot fall through to a contact model call',()=>{assert.throws(()=>selectedTaskWorkflow('unknown-task'),/AUTONOMY_WORKFLOW_UNAVAILABLE/);});
await test('Natural concern, interest and callbacks can publish while external claims wait for evidence',async f=>{
  const {careResult,chatResult}=await import('../plugins/become-human/learning.mjs');
  const {dialogueAssistantAllowed}=await import('../plugins/become-human/dialogue-history.mjs');
  const output=(text,extra={})=>JSON.stringify({text,perspective:'agent-to-owner',ownerSourceIds:[],sourceUse:'conversation',...extra});
  assert.equal(careResult(output('歇会儿吧。')),'歇会儿吧。');
  for(const text of ['你不用赶紧回我，忙完再说。','忽然想起你问的那个问题。','我挺好奇那篇文章提到的例子。']){
    assert.equal(chatResult(output(text)),text);
    assert.equal(dialogueAssistantAllowed(f.agent,{data:{message:{id:'assistant-test',content:[{type:'text',text}]}}}),true);
  }
  assert.equal(chatResult(output('一项研究表明某种方法总会有效。',{sourceUse:'external-claim'})),'[WAIT]');
  // Parsing preserves the draft. The publishing review determines whether a
  // sentence describes a real action, a quotation, a hypothetical or fiction.
  assert.equal(chatResult(output('我昨天去了公园。')),'我昨天去了公园。');
  assert.throws(()=>careResult(output('你说过这件事。',{ownerSourceIds:['unknown']})),/UNSUPPORTED_OWNER_SOURCE/);
});

await test('Topic chronology reads old contacts, exact repeats stay blocked and replies reset the social cap',async f=>{
  const {assertSocialNovelty,commitSocialContact,socialStatus,topicMemorySnapshot}=await import('../plugins/become-human/social.mjs');
  const now=Date.now(),base=now-86400000;
  const earlier={kind:'chat',messageId:'m1',topicKey:'interests',question:'咖啡豆的风味和烘焙程度有什么关系？',ownerAnchor:'initial',at:base+1000};
  const later={...earlier,messageId:'m2',at:base+2000,question:'礼盒包装可以怎么设计？'};
  const journal=f.j,id=f.id,domain=f.f.domain;
  journal.put(id,'autonomyActivatedAt',base);
  journal.put(id,'socialTopicMemory',{version:1,records:[{...earlier,signature:{domains:['coffee'],facets:['beans']}}]});
  journal.put(id,'socialContacts',[earlier]);
  commitSocialContact(journal,id,later);
  commitSocialContact(journal,id,earlier);
  assert.deepEqual(topicMemorySnapshot(journal,domain,id,now).topics.map(t=>t.messageId),['m2','m1']);
  const settings={enabled:true,proactiveEnabled:true,socialEnabled:true,quietStart:0,quietEnd:0};
  assert.equal(socialStatus(journal,domain,id,settings,now).reason,'awaiting-owner-reply');
  const insert=journal.db.prepare('INSERT INTO outbox(agent,kind,text,created,event_key) VALUES(?,?,?,?,?)');
  insert.run(id,'assistant','这袋豆子的香气挺有意思。',earlier.at,'assistant:m1');
  const verify=(question,text)=>assertSocialNovelty(journal,id,question,text,base+3000,10000,{domain});
  assert.throws(()=>verify(earlier.question,''),/REPEATED_SOCIAL_TOPIC/);
  assert.throws(()=>verify('','这袋豆子的香气挺有意思。'),/REPEATED_SOCIAL_TOPIC/);
  verify('咖啡豆礼盒的包装如何表现烘焙风味？','你不用赶紧回我。');
  const owner=f.f.domain.source(id,{id:randomUUID(),body:'聊个别的。'});
  insert.run(id,'user','聊个别的。',base+4000,'user:'+owner);
  const status=socialStatus(journal,domain,id,settings,now);
  assert.equal(status.unanswered,0);
  assert.equal(status.ready,true);
  assert.ok(status.topicMemory.topics.every(row=>row.status==='later-owner-message'));
  journal.put(id,'memoryContextBarrierAt',base+5000);
  assert.deepEqual(topicMemorySnapshot(journal,domain,id,now).topics,[]);
});

await test('Migrated contact WAIT completes its old task without publishing',async f=>{
 const task=taskFor(f,{kind:'care',question:'问候近况'},{question:'问候近况'}),ctx=workflowContext(f,task,{executeModel:async()=>({text:'[WAIT]',rid:randomUUID()})});
 await selectedTaskWorkflow('care').execute(ctx);assert.equal(ctx.response,null);assert.equal(f.f.autonomy.getTask(task.id).status,'completed');assert.equal(f.j.db.prepare('SELECT count(*) n FROM outbox WHERE agent=?').get(f.id).n,0);
});
await test('Migrated invalid contact output is quarantined and not returned for publication',async f=>{
 const task=taskFor(f,{kind:'care',question:'问候近况'},{question:'问候近况'}),ctx=workflowContext(f,task,{executeModel:async()=>({text:'{"text":"unfinished"',rid:randomUUID(),usage:{inputTokens:10,outputTokens:4}})});
 await selectedTaskWorkflow('care').execute(ctx);assert.equal(ctx.response,null);assert.equal(f.f.autonomy.getTask(task.id).status,'failed');assert.equal(f.j.value(f.id,'autonomyPaused',false),false);
});
await test('Preempted contact response remains available to shared accounting without publication',async f=>{
 const task=taskFor(f,{kind:'care',question:'问候近况'},{question:'问候近况'}),response={text:'[WAIT]',rid:randomUUID()},ctx=workflowContext(f,task,{executeModel:async()=>response,valid(){throw Error('STALE_RESULT')}});
 await assert.rejects(()=>selectedTaskWorkflow('care').execute(ctx),/STALE_RESULT/);assert.equal(ctx.response,response);assert.equal(f.j.db.prepare('SELECT count(*) n FROM outbox WHERE agent=?').get(f.id).n,0);
});
await test('Legacy research discovery checkpoint can suspend without invoking the model',async f=>{learning(f);
 const task=taskFor(f,{kind:'research',question:'核对资料'},{question:'核对资料',searchQuery:'test'});let calls=0;const ctx=workflowContext(f,task,{discoverSource:async()=>null,executeModel:async()=>{calls++;}});
 await selectedTaskWorkflow('research',f.agent).execute(ctx);assert.equal(calls,0);assert.equal(ctx.task.id,task.id);assert.equal(ctx.response,null);
});
await test('Persisted fixed source skips fetching and insufficient output never publishes',async f=>{learning(f);
 const task=taskFor(f,{kind:'learn-ai',question:'核对资料'},{question:'核对资料'});task.checkpoint.source={url:'https://example.org/',digest:'a'.repeat(64)};let rejected=0;
 const ctx=workflowContext(f,task,{executeModel:async()=>({text:'[WAIT]',rid:randomUUID()}),rejectInsufficientEvidence(){rejected++;}});
 assert.equal(await selectedTaskWorkflow('learn-ai',f.agent).prepare(ctx),true);await selectedTaskWorkflow('learn-ai',f.agent).execute(ctx);assert.equal(rejected,1);assert.equal(ctx.response,null);assert.equal(ctx.task.id,task.id);
});
await test('Migrated report preparation preserves the goal reference and only queues approval',async f=>{
 const task=taskFor(f,{kind:'write-report',question:'准备报告'},{question:'准备报告'});task.checkpoint.goal={id:'test-goal',stepId:'test-step'};task.checkpoint.reportProposal={requestId:'test-report-request',title:'测试报告',noteIds:['test-note']};let proposal,attached;
 f.f.actions={proposeReport(id,input){proposal=input;return {id:'test-action'}}};f.f.goals={attachAction(id,ref,actionId){attached={ref,actionId}}};const ctx=workflowContext(f,task);
 await selectedTaskWorkflow('write-report').execute(ctx);assert.deepEqual(proposal.goal,task.checkpoint.goal);assert.equal(attached.actionId,'test-action');assert.equal(f.f.autonomy.getTask(task.id).checkpoint.actionId,'test-action');assert.equal(ctx.response,null);assert.equal(f.j.value(f.id,'autonomyPhase'),'waiting-approval');
});
await test('Resuming a preselected behavior rejects a changed fixed direction before execution',async f=>{
  const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
  const {runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));
  try{
    const executed=[];
    f.f.behaviors.register('toggle',{version:1,title:'检查设置',description:'校验已选的方向',inputSchema:{type:'boolean'},
      execute:async(_agent,input)=>{executed.push(input);return {status:'completed',summary:'已检查设置'};}});
    const definition=f.f.behaviors.definition(f.agent,'toggle');
    const next={kind:'behavior',question:'检查此设置',behaviorId:definition.id,behaviorDefinition:definition,behaviorFingerprint:definition.fingerprint,behaviorInput:false};
    await f.f.autonomy.configure(f.id,{enabled:true,quotaEnabled:false});
    f.f.reminders=new ReminderStore(f.j);f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);
    const events=[];f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
    f.agent.inbox={nextStep:[],nextTurn:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);
    f.f.config={provider:'synthetic',model:'synthetic'};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    const task=taskFor(f,next);
    let proposal={decision:'execute',question:'改成另一个方向',value:'核对状态',input:false};
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall:async()=>({
      config:f.f.config,context:{maxTokens:65536},stream:async function*(input){
        const packet=JSON.parse(input.messages[1].content[0].text);
        assert.equal(packet.fixedInput,false);
        yield {type:'text-delta',text:JSON.stringify(proposal)};
        yield {type:'finish',reason:{kind:'stop'}};
      }})}};
    await runAutonomyTurn(f.agent,new AbortController().signal);
    const stored=f.f.autonomy.getTask(task.id);
    assert.equal(stored.status,'failed');
    assert.equal(stored.checkpoint.failureDiagnostic.field,'question');
    assert.equal(stored.checkpoint.failureDiagnostic.reason,'fixed-direction-changed');
    const waiting=taskFor(f,{...next,question:'再次检查设置'});
    proposal={decision:'wait',reason:[]};
    await runAutonomyTurn(f.agent,new AbortController().signal);
    const invalid=f.f.autonomy.getTask(waiting.id);
    assert.equal(invalid.checkpoint.failureDiagnostic.field,'reason');
    assert.equal(invalid.checkpoint.failureDiagnostic.reason,'invalid-field-type');
    const legacy=taskFor(f,{...next,question:'检查更新后的设置'});
    proposal={decision:'wait',question:'',value:'旧存档的等待理由'};
    await runAutonomyTurn(f.agent,new AbortController().signal);
    assert.equal(f.f.autonomy.getTask(legacy.id).checkpoint.selectionReason,proposal.value);
    assert.deepEqual(executed,[]);
  }finally{f.j.safety.close();}
});

await test('Full event loop preserves WAIT and unrelated signals, then claims and completes only selected event',async f=>{
  const {PluginEvents}=await import('../plugins/become-human/plugin-events.mjs'),{apply}=await import('../docs/examples/human-signal-plugin/index.mjs'),{SafetyLedger}=await import('../plugins/become-human/safety.mjs'),{runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.f.pluginEvents=new PluginEvents(f.j,{agentId:()=>f.id});f.f.autonomy.pluginEvents=f.f.pluginEvents;f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));let cleanup,emit;
  try{
    apply({humanEvents:f.f.pluginEvents,humanBehaviors:f.f.behaviors,effect:fn=>{cleanup=fn();},on:(_name,fn)=>{emit=fn;return ()=>{};}});f.register();
    const now=Date.now();emit({key:'fixture',occurredAt:now,expiresAt:now+3600000,payload:{title:'【开发测试】检查变化',detail:'不是用户偏好'}});
    await f.f.autonomy.configure(f.id,{enabled:true,learningEnabled:false,searchEnabled:false,socialEnabled:false,proactiveEnabled:false,quotaEnabled:false});f.f.reminders=new ReminderStore(f.j);f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);const events=[];let choice='wait';
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()})}};f.agent.inbox={nextStep:[],nextTurn:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);f.f.config={provider:'synthetic',model:'synthetic',domainEnabled:true};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall:async()=>({config:{provider:'synthetic',model:'synthetic'},context:{maxTokens:65536},stream:async function*(input){const opportunities=JSON.parse(input.messages[1].content[0].text).opportunities,op=opportunities.find(x=>choice==='event'?x.eventIds.length:x.behavior?.id==='make-index'),result=choice==='wait'?{decision:'wait',reason:'本轮等待'}:{opportunityId:op.opportunityId,plan:{decision:'execute',question:op.direction,value:'检查有价值的变化',...(choice==='event'?{}:{input:{value:'目录'}})}};yield {type:'text-delta',text:JSON.stringify(result)};yield {type:'usage',usage:{inputTokens:100,outputTokens:30}};yield {type:'finish',reason:{kind:'stop'}};}})}};
    await runAutonomyTurn(f.agent,new AbortController().signal);assert.equal(f.f.pluginEvents.status(f.id).pending,1);
    const attempts=()=>f.j.db.prepare('SELECT count(*) AS n FROM attempt WHERE agent=?').get(f.id).n;
    const afterWait=attempts();
    choice='unrelated';await runAutonomyTurn(f.agent,new AbortController().signal);
    assert.equal(attempts(),afterWait);
    const deferrals=f.j.value(f.id,'autonomyDeferrals',[]);
    f.j.put(f.id,'autonomyDeferrals',deferrals.map(row=>row.reason==='selection-wait'?{...row,until:Date.now()-1}:row));
    await runAutonomyTurn(f.agent,new AbortController().signal);assert.equal(f.f.pluginEvents.status(f.id).pending,1);
    choice='event';await runAutonomyTurn(f.agent,new AbortController().signal);const tasks=f.j.db.prepare("SELECT status,checkpoint FROM autonomy_task WHERE agent=? AND kind='behavior'").all(f.id),task=tasks.find(t=>JSON.parse(t.checkpoint).behaviorId==='example.review-signal');assert.equal(task?.status,'completed');assert.equal(f.f.pluginEvents.status(f.id).pending,0);assert.equal(f.f.pluginEvents.status(f.id).claimed,0);assert.equal(f.j.db.prepare('SELECT status FROM human_plugin_event WHERE agent=?').get(f.id).status,'handled');assert.equal(f.j.db.prepare('SELECT count(*) n FROM outbox WHERE agent=?').get(f.id).n,0);
  }finally{cleanup?.();f.j.safety.close();}
});
await test('Optional lightweight review uses the single model gate, settles two calls and writes no knowledge or messages',async f=>{
  const {PluginEvents}=await import('../plugins/become-human/plugin-events.mjs'),{apply}=await import('../docs/examples/human-signal-plugin/index.mjs'),{SafetyLedger}=await import('../plugins/become-human/safety.mjs'),{runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  f.f.pluginEvents=new PluginEvents(f.j,{agentId:()=>f.id});f.f.autonomy.pluginEvents=f.f.pluginEvents;f.j.safety=await SafetyLedger.open(path.join(f.dir,'safety'));let cleanup,emit;
  try{
    apply({humanEvents:f.f.pluginEvents,humanBehaviors:f.f.behaviors,effect:fn=>{cleanup=fn();},on:(_name,fn)=>{emit=fn;return ()=>{};}},{reviewWithModel:true});f.register();
    const now=Date.now();emit({key:'fixture',occurredAt:now,expiresAt:now+3600000,payload:{title:'【开发测试】检查变化',detail:'不是用户偏好'}});
    await f.f.autonomy.configure(f.id,{enabled:true,learningEnabled:false,searchEnabled:false,socialEnabled:false,proactiveEnabled:false,quotaEnabled:false});f.f.reminders=new ReminderStore(f.j);f.j.set(f.id,'running');f.j.put(f.id,'remaining',null);const events=[];let calls=0,inflight=0,maxInflight=0;
    f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()})}};f.agent.inbox={nextStep:[],nextTurn:[]};f.agent.flush=async()=>{};f.agent.desired=()=>f.j.get(f.id);f.f.config={provider:'synthetic',model:'synthetic',domainEnabled:true};f.f.tickets=new WeakMap();f.f.allowCall=async()=>{};
    f.agent.ctx={sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall:async()=>({config:{provider:'synthetic',model:'synthetic'},context:{maxTokens:65536},stream:async function*(input){calls++;inflight++;maxInflight=Math.max(maxInflight,inflight);try{const data=JSON.parse(input.messages[1].content[0].text),op=data.opportunities?.find(x=>x.eventIds.length);const result=op?{opportunityId:op.opportunityId,plan:{decision:'execute',question:op.direction,value:'理解变化是否值得进一步关注'}}:{observation:'材料声称有变化。',possibleValue:'可能有用，但尚未核实。',openQuestion:'具体发生了什么？',suggestedNextStep:'wait'};yield {type:'text-delta',text:JSON.stringify(result)};yield {type:'usage',usage:{inputTokens:100,outputTokens:30}};yield {type:'finish',reason:{kind:'stop'}};}finally{inflight--;}}})}};
    await runAutonomyTurn(f.agent,new AbortController().signal);const task=f.j.db.prepare("SELECT status,checkpoint FROM autonomy_task WHERE agent=? AND kind='behavior'").get(f.id);assert.equal(task.status,'completed');assert.equal(JSON.parse(task.checkpoint).behaviorResult.inference,true);assert.equal(calls,2);assert.equal(maxInflight,1);assert.equal(f.f.pluginEvents.status(f.id).pending,0);assert.equal(f.j.db.prepare('SELECT count(*) n FROM learning_note WHERE agent=?').get(f.id).n,0);assert.equal(f.j.db.prepare('SELECT count(*) n FROM outbox WHERE agent=?').get(f.id).n,0);const attempts=f.j.db.prepare('SELECT state FROM attempt WHERE agent=? ORDER BY started').all(f.id).map(r=>r.state);assert.deepEqual(attempts,['selected','executed']);assert.equal(f.j.db.prepare("SELECT count(*) n FROM reservation WHERE agent=? AND status='reserved'").get(f.id).n,0);

  }finally{cleanup?.();f.j.safety.close();}
});
await test('Fixed goal and ordinary copies merge without merging different inputs, evidence or matters',()=>{
 const normal={kind:'behavior',behaviorId:'observe',behaviorFingerprint:'v1',behaviorInput:{eventId:'one'},eventIds:['one'],question:'普通观察'},goal={...normal,goal:{id:'goal'},question:'目标观察'};
 const different=[{...normal,behaviorInput:{eventId:'two'},eventIds:['two']},{...normal,behaviorFingerprint:'v2'},{...normal,eventIds:['other']},{...normal,matterId:'matter'}];
 for(const rows of [[normal,goal],[goal,normal]]){const choices=choiceOpportunity([...rows,...different]).opportunities;assert.equal(choices.length,5);assert.equal(choices.filter(c=>c.goal).length,1);assert(!choices.some(c=>!c.goal&&!c.matterId&&c.behaviorFingerprint==='v1'&&c.behaviorInput.eventId==='one'&&c.eventIds[0]==='one'));}
});
await test('Active goal carries event evidence into selection and owns the resulting task',async f=>{
 f.f.pluginEvents={valid:(_id,ids)=>ids.every(id=>id==='event-a')};
 f.f.behaviors.register('observe',{version:1,title:'观察',description:'观察指定条目',inputSchema:schema,eventsForInput:()=>['event-a'],opportunities:()=>[{question:'普通观察',input:{value:'A'},eventIds:['event-a']}],execute:async()=>({status:'completed',summary:'已观察'})});
 f.f.autonomy.events=()=>[{id:'event-a',kind:'plugin'}];const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'【开发测试】观察 A'});let g=f.f.goals.propose(f.id,{description:'【开发测试】观察 A',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'observe',input:{value:'A'},question:'【开发测试】目标观察'}]});g=f.f.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});
 const next=await candidate(f.agent,context.signal,f.f.autonomy.settings(f.id)),observations=next.opportunities.filter(o=>o.behaviorId==='observe');assert.equal(observations.length,1);const op=observations[0];assert.equal(op.goal.id,g.id);assert.deepEqual(op.eventIds,['event-a']);
 const chosen=resolveBehaviorChoice(f.agent,taskFor(f,next),{opportunityId:op.opportunityId,plan:{decision:'execute',value:'履行承诺'}});const task=taskFor(f,chosen.selected,chosen.plan);f.f.goals.attachTask(f.id,op.goal,task.id);f.f.autonomy.update(task.id,'completed',{...task.checkpoint,behaviorResult:await f.f.behaviors.execute(f.agent,task,context)});f.f.goals.reconcile(f.id,g.id);assert.equal(f.f.goals.get(f.id,g.id).progress.completed,1);
});
await test('A goal with unavailable event input is held before selection and not replayed',async f=>{
 f.f.pluginEvents={valid:()=>false};f.f.behaviors.register('observe',{version:1,title:'观察',description:'观察指定条目',inputSchema:schema,eventsForInput:()=>['expired'],execute:async()=>({status:'completed',summary:'不会执行'})});const source=randomUUID();f.f.domain.source(f.id,{id:source,body:'【开发测试】过期来源'});let g=f.f.goals.propose(f.id,{description:'【开发测试】过期来源',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'observe',input:{value:'A'},question:'观察'}]});g=f.f.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});assert.equal(f.f.goals.candidate(f.id),null);assert.equal(f.f.goals.get(f.id,g.id).status,'blocked');assert.equal(f.f.goals.get(f.id,g.id).reason,'PLUGIN_EVENT_UNAVAILABLE');
});
const result={root,passed:cases.filter(row=>row.passed).length,failed:cases.filter(row=>!row.passed).length,cases,scope:'Isolated SQLite, no production changes, no model or IM calls.'};await fs.writeFile(process.env.BH_TEST_RESULT??path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({root,passed:result.passed,failed:result.failed}));hook.deregister();if(result.failed)process.exitCode=1;

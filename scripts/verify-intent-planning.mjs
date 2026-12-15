import './test-dependencies.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {AutonomyStore} from '../plugins/become-human/autonomy-store.mjs';
import {CognitionStore} from '../plugins/become-human/cognition.mjs';
import {GoalEngine} from '../plugins/become-human/goals.mjs';
import {BehaviorRegistry} from '../plugins/become-human/behaviors.mjs';
import {registerInitiative,initiativeId,initiativeReviewId,initiativeWaitId,noteInitiativeReview} from '../plugins/become-human/initiative.mjs';
import {boardOptions} from '../plugins/become-human/cognition-runtime.mjs';
import {choiceOpportunity,resolveBehaviorChoice,checkpointForOpportunity} from '../plugins/become-human/behavior-selection.mjs';
import {goalPlanningContext,goalPlanningId} from '../plugins/become-human/goal-planning.mjs';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'human-intent-planning-')),cases=[];
async function fixture(){
  const dir=path.join(root,randomUUID());await fs.mkdir(dir);const id=randomUUID(),journal=new ControlJournal(path.join(dir,'journal.sqlite'));journal.ensure(id);journal.set(id,'running');
  const domain=new DomainMemory(journal),autonomy=new AutonomyStore(journal,domain),behaviors=new BehaviorRegistry(),factory={journal,domain,autonomy,behaviors},agent={id,factory};
  factory.cognition=new CognitionStore(journal,domain,{factory});factory.goals=new GoalEngine(journal,domain,autonomy).setBehaviors(behaviors,()=>agent);
  journal.put(id,'autonomySettings',{enabled:true,quietStart:0,quietEnd:0,initiativeIntervalMs:3600000});registerInitiative(factory);
  const register=(name='read-a')=>behaviors.register(name,{version:1,title:name,description:'Synthetic read operation',inputSchema:{type:'object',properties:{value:{type:'string',maxLength:100}},required:['value'],additionalProperties:false},execute:async()=>({status:'completed',summary:'Synthetic result.'})});
  const task=(behaviorId,extra={})=>{const def=behaviors.definition(agent,behaviorId);return autonomy.task(id,'behavior',{behaviorId,behaviorFingerprint:def.fingerprint,plan:{input:{value:'one'}},...extra},domain.persona(id).version);};
  const propose=async n=>{const t=task(initiativeId),result=await behaviors.providers.get(initiativeId).execute(agent,{title:'方向 '+n,why:'探索 '+n,kind:'question',nextAction:'核对 '+n,expectedOutcome:'回执 '+n,stopCondition:'取得 '+n},{task:t,valid(){}});autonomy.update(t.id,result.status==='completed'?'completed':'failed',{...t.checkpoint,behaviorResult:result});return result;};
  const offers=behavior=>behaviors.providers.get(behavior).opportunities(agent,{now:Date.now(),settings:autonomy.settings(id)});
  return {id,journal,domain,autonomy,behaviors,factory,agent,register,task,propose,offers};
}
async function test(name,run){const f=await fixture();try{await run(f);cases.push({name,passed:true});}catch(error){cases.push({name,passed:false,error:error.stack});}finally{f.journal.close();}console.log(JSON.stringify(cases.at(-1)));}
await test('Four independent intentions coexist; duplicate ideas reuse one card and the fifth is bounded',async f=>{
  const a=await f.propose(1),duplicate=await f.propose(1);assert.equal(duplicate.matterId,a.matterId);
  for(let n=2;n<=4;n++)assert.equal((await f.propose(n)).status,'completed');
  assert.equal((await f.propose(5)).error,'INITIATIVE_BOARD_FULL');assert.equal(f.factory.cognition.listMatters(f.id).total,4);
});
await test('A conditionally waiting intention leaves room for new ideas and resumes only when its behavior is available',async f=>{
  const a=await f.propose(1),c=f.factory.cognition,item=c.getMatter(f.id,a.matterId);
  c.reviseMatter(f.id,item.id,{requestId:randomUUID(),expectedVersion:item.version,waitFor:{kind:'behavior',behaviorId:'future-reader'}},{actor:'agent'});
  assert.equal(c.getMatter(f.id,item.id).attentionReady,false);assert(f.offers(initiativeId).length);await f.propose(2);
  const remove=f.register('future-reader');assert.equal(c.getMatter(f.id,item.id).attentionReady,true);remove();assert.equal(c.getMatter(f.id,item.id).attentionReady,false);
});
await test('Time and owner-input conditions persist, reject malformed conditions, and never resurrect withdrawn input',async f=>{
  const a=await f.propose(1),c=f.factory.cognition;let now=Date.now();c.clock=()=>now;let item=c.getMatter(f.id,a.matterId);
  item=c.reviseMatter(f.id,item.id,{requestId:randomUUID(),expectedVersion:item.version,waitFor:{kind:'time',until:now+1000}},{actor:'agent'});assert(item.wait.waiting);now+=1001;assert(c.getMatter(f.id,item.id).attentionReady);
  assert.throws(()=>c.checkedWait(f.id,{kind:'time',until:now,behaviorId:'extra'}),/INVALID_MATTER_WAIT/);
  item=c.reviseMatter(f.id,item.id,{requestId:randomUUID(),expectedVersion:item.version,waitFor:{kind:'owner-input',after:now}},{actor:'agent'});assert(item.wait.waiting);
  const sid=randomUUID();f.domain.source(f.id,{id:sid,kind:'user',body:'收到，现在可以继续讨论。',occurred:now+1});assert(c.getMatter(f.id,item.id).wait.waiting);now++;assert(c.getMatter(f.id,item.id).attentionReady);
  f.journal.db.prepare("UPDATE source_record SET status='withdrawn' WHERE id=?").run(sid);assert(c.getMatter(f.id,item.id).wait.waiting);
  const reopened=new CognitionStore(f.journal,f.domain,{factory:f.factory,clock:()=>now});assert(reopened.getMatter(f.id,item.id).wait.waiting);
});
await test('Selection offers multiple intentions, can advance the second, and rejects a condition changed after offering',async f=>{
  await f.propose(1);const b=await f.propose(2);f.register();const board=boardOptions(f.agent,f.autonomy.settings(f.id));assert.equal(board.toolIntents.length,2);
  const def=f.behaviors.definition(f.agent,'read-a'),choice=choiceOpportunity([{kind:'behavior',behaviorId:def.id,behaviorFingerprint:def.fingerprint,behaviorDefinition:def,question:'核对目录'}],{toolIntents:board.toolIntents});
  const value={opportunityId:choice.opportunities[0].opportunityId,advanceIntentId:b.matterId,plan:{decision:'execute',value:'推进第二件事',input:{value:'one'}}};
  assert.equal(resolveBehaviorChoice(f.agent,{checkpoint:choice},value).selected.matterId,b.matterId);
  const item=f.factory.cognition.getMatter(f.id,b.matterId);f.factory.cognition.reviseMatter(f.id,item.id,{requestId:randomUUID(),expectedVersion:item.version,waitFor:{kind:'behavior',behaviorId:'missing'}},{actor:'agent'});
  assert.throws(()=>resolveBehaviorChoice(f.agent,{checkpoint:choice},value),/INVALID_BEHAVIOR_SELECTION/);
});
await test('Each receipt has an independent review cursor; selecting the second cannot consume the first',async f=>{
  f.register();const cards=[await f.propose(1),await f.propose(2)];
  for(const card of cards){const t=f.task('read-a',{matterId:card.matterId});f.autonomy.update(t.id,'completed',{...t.checkpoint,behaviorResult:{status:'completed',summary:'已取得回执'}});}
  const reviews=f.offers(initiativeReviewId);assert.equal(reviews.length,2);
  const ops=reviews.map(row=>({behaviorId:initiativeReviewId,behaviorInput:row.input})),selection={id:randomUUID(),checkpoint:{opportunities:ops}};
  noteInitiativeReview(f.agent,selection,ops[1],{decision:'execute'});
  assert.deepEqual(f.offers(initiativeReviewId).map(row=>row.input.matterId),[ops[0].behaviorInput.matterId]);
  noteInitiativeReview(f.agent,{id:randomUUID(),checkpoint:{opportunities:[ops[0]]}},null,{decision:'wait'});assert.equal(f.offers(initiativeReviewId).length,0);
});
await test('R11 an unchanged receipt becomes eligible again at its deadline, including after reopening the journal',async f=>{
  f.register();
  const {matterId}=await f.propose(1);
  const task=f.task('read-a',{matterId});
  f.autonomy.update(task.id,'completed',{...task.checkpoint,behaviorResult:{status:'completed',summary:'已取得回执'}});
  const provider=f.behaviors.providers.get(initiativeReviewId),settings=f.autonomy.settings(f.id);
  const opportunities=now=>provider.opportunities(f.agent,{now,settings});
  let now=Date.now();
  for(let day=0;day<7;day++){
    const [row]=opportunities(now);assert.equal(row.input.taskId,task.id);
    const input={behaviorId:initiativeReviewId,behaviorInput:row.input};
    noteInitiativeReview(f.agent,{id:randomUUID(),checkpoint:{opportunities:[input]}},null,{decision:'wait'},now);
    const schedule=f.journal.value(f.id,'initiativeReview:'+matterId);
    assert(schedule.nextReviewAt>now);
    assert.deepEqual(opportunities(schedule.nextReviewAt-1),[]);
    assert.equal(opportunities(schedule.nextReviewAt).length,1);
    assert.equal(f.autonomy.getTask(task.id).status,'completed');
    if(!day){
      const file=f.journal.db.prepare('PRAGMA database_list').get().file;
      const reopened=new ControlJournal(file);
      try{assert.deepEqual(reopened.value(f.id,'initiativeReview:'+matterId),schedule);}finally{reopened.close();}
    }
    now+=86400000;
  }
});
await test('Due-time eligibility uses one scan clock. One held intent leaves the other three eligible',async f=>{
  const now=Date.now(),until=now+900000,cards=[];
  for(let n=1;n<=4;n++)cards.push(await f.propose(n));
  const item=f.factory.cognition.getMatter(f.id,cards[0].matterId);
  f.factory.cognition.reviseMatter(f.id,item.id,{requestId:randomUUID(),expectedVersion:item.version,waitFor:{kind:'time',until}},{actor:'agent'});
  const scan=at=>boardOptions(f.agent,f.autonomy.settings(f.id),{now:at}).toolIntents.map(row=>row.matterId);
  assert.deepEqual(new Set(scan(until-1)),new Set(cards.slice(1).map(c=>c.matterId)));
  assert.deepEqual(new Set(scan(until)),new Set(cards.map(c=>c.matterId)));
  f.journal.put(f.id,'autonomyPaused',true);assert.deepEqual(scan(until+1),[]);
});
await test('The defer behavior requires an offered exact matter version and carries its condition through selection',async f=>{
  const card=await f.propose(1),item=f.factory.cognition.getMatter(f.id,card.matterId),def=f.behaviors.definition(f.agent,initiativeWaitId);
  const choice=choiceOpportunity([{kind:'behavior',behaviorId:def.id,behaviorFingerprint:def.fingerprint,behaviorDefinition:def,question:'等待条件'}],{toolIntents:[{matterId:item.id,matterVersion:item.version}]});
  const input={matterId:item.id,matterVersion:item.version,waitFor:{kind:'behavior',behaviorId:'missing'}};
  const selected=resolveBehaviorChoice(f.agent,{checkpoint:choice},{opportunityId:choice.opportunities[0].opportunityId,plan:{decision:'execute',question:'等待条件',value:'等待能力',input}}).selected;
  const t=f.task(initiativeWaitId,checkpointForOpportunity(selected));await f.behaviors.providers.get(initiativeWaitId).execute(f.agent,input,{task:t,valid(){}});
  assert(f.factory.cognition.getMatter(f.id,item.id).wait.waiting);
  const savedVersion=f.factory.cognition.getMatter(f.id,item.id).version;
  await f.behaviors.providers.get(initiativeWaitId).execute(f.agent,input,{task:t,valid(){}});assert.equal(f.factory.cognition.getMatter(f.id,item.id).version,savedVersion);
  await assert.rejects(()=>f.behaviors.providers.get(initiativeWaitId).execute(f.agent,{...input,waitFor:{kind:'behavior',behaviorId:'changed'}},{task:t,valid(){}}),/REQUEST_ID_CONFLICT/);
  await assert.rejects(()=>f.behaviors.providers.get(initiativeWaitId).execute(f.agent,input,{task:f.task(initiativeWaitId),valid(){}}),/STALE_INITIATIVE_INTENT/);
});
function goal(f){const source=randomUUID();f.domain.source(f.id,{id:source,kind:'user',body:'核对两个独立目录，保存结果。'});let g=f.factory.goals.propose(f.id,{description:'核对两个目录',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'read-a',question:'核对第一目录',input:{value:'first'}},{kind:'behavior',behaviorId:'read-a',question:'核对第二目录',input:{value:'second'}}]});return f.factory.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});}
await test('A deferred goal leaves another active goal selectable on the next scheduler scan',async f=>{
  const {candidate}=await import('../plugins/become-human/autonomy-opportunities.mjs');
  f.register();goal(f);
  const source=randomUUID();
  f.domain.source(f.id,{id:source,kind:'user',body:'Inspect a different directory.'});
  const second=f.factory.goals.propose(f.id,{description:'Other directory',refs:[source],expires:Date.now()+86400000,milestones:[{kind:'behavior',behaviorId:'read-a',question:'Inspect other directory',input:{value:'other'}}]});
  f.factory.goals.transition(f.id,second.id,'activate',{expectedVersion:second.version});
  f.agent.session={snapshotEvents:()=>[]};
  const now=Date.now(),settings=f.autonomy.settings(f.id);
  const scan=()=>candidate(f.agent,new AbortController().signal,settings,now);
  const first=(await scan()).opportunities.find(op=>op.goal);
  assert(first);
  f.autonomy.defer(f.id,{id:'isolated-selection',kind:first.kind,checkpoint:checkpointForOpportunity(first)},'INVALID_TOOL_INPUT',60000,now);
  const next=(await scan()).opportunities.find(op=>op.goal);
  assert(next);
  assert.notEqual(next.goal.id,first.goal.id);
  assert.equal(f.factory.goals.get(f.id,first.goal.id).steps[0].taskId,null);
});
function completeFirst(f,g){const step=g.steps[0],ref={id:g.id,stepId:step.id,version:g.version},t=f.task('read-a',{goal:ref,candidate:{question:step.question},plan:{input:step.input}});f.factory.goals.attachTask(f.id,ref,t.id);f.autonomy.update(t.id,'completed',{...t.checkpoint,behaviorResult:{status:'completed',summary:'已核对第一目录'}});return f.factory.goals.reconcile(f.id,g.id);}
await test('Replanning preserves completed execution receipts and replaces only never-started steps with auditable versions',f=>{
  f.register();f.register('read-b');let g=completeFirst(f,goal(f)),first=structuredClone(g.steps[0]),oldPending=g.steps[1];
  const before=g.version;g=f.factory.goals.revise(f.id,g.id,{expectedVersion:g.version,replacePendingMilestones:[{kind:'behavior',behaviorId:'read-b',question:'用新能力核对第二目录',input:{value:'second'}}],revisionReason:'旧方法不适用'});
  assert.equal(g.status,'paused');assert.deepEqual(g.steps[0],first);assert.equal(g.steps[1].behaviorId,'read-b');assert.equal(g.revisions.at(-1).removedStepIds[0],oldPending.id);assert.deepEqual(g.revisions.at(-1).prior.steps[0],first);assert.equal(g.revisions.at(-1).version,before);
  assert.throws(()=>f.factory.goals.revise(f.id,g.id,{expectedVersion:before,replacePendingMilestones:[]}),/STALE_GOAL/);
  g=f.factory.goals.transition(f.id,g.id,'activate',{expectedVersion:g.version});assert.equal(f.factory.goals.candidate(f.id).behaviorId,'read-b');
});
await test('Unknown or failed task history cannot be removed or replayed by replanning',f=>{
  f.register();let g=goal(f),step=g.steps[0],ref={id:g.id,stepId:step.id,version:g.version},t=f.task('read-a',{goal:ref,candidate:{question:step.question},plan:{input:step.input}});f.factory.goals.attachTask(f.id,ref,t.id);f.autonomy.update(t.id,'failed',{...t.checkpoint,behaviorResult:{status:'unknown',summary:'外部状态未知'}});g=f.factory.goals.reconcile(f.id,g.id);const before=structuredClone(f.autonomy.getTask(t.id));
  assert.throws(()=>f.factory.goals.revise(f.id,g.id,{expectedVersion:g.version,replacePendingMilestones:[{kind:'behavior',behaviorId:'read-a',question:'再做',input:{value:'again'}}]}),/GOAL_RETRY_REQUIRED/);assert.deepEqual(f.autonomy.getTask(t.id),before);assert.equal(f.factory.goals.get(f.id,g.id).steps[0].taskId,t.id);
});
await test('An unavailable next step exposes newly registered capabilities to the model and produces a paused replacement plan once',async f=>{
  const remove=f.register();let g=goal(f);remove();f.register('read-b');const context=goalPlanningContext(f.agent);assert.equal(context.goals[0].id,g.id);assert(context.behaviors.some(row=>row.id==='read-b'));
  const t=f.task(goalPlanningId),input={goalId:g.id,expectedVersion:g.version,reason:'旧能力已不可用，使用新读取能力保留原目标',steps:[{question:'核对两个目录',behaviorId:'read-b',inputJson:'{"value":"both"}'}]},run=()=>f.behaviors.providers.get(goalPlanningId).execute(f.agent,input,{task:t,valid(){}});
  await run();g=f.factory.goals.get(f.id,g.id);assert.equal(g.status,'paused');assert.equal(g.revisions.at(-1).actor,'agent');assert.equal(g.revisionCount,1);await run();assert.equal(f.factory.goals.get(f.id,g.id).revisionCount,1);
});
await test('Invalid replacement input and withdrawn goal sources cannot partially replace the original plan',f=>{
  f.register();let g=goal(f),before=structuredClone(f.factory.goals.raw(f.id,g.id));
  assert.throws(()=>f.factory.goals.revise(f.id,g.id,{expectedVersion:g.version,replacePendingMilestones:[{kind:'behavior',behaviorId:'read-a',question:'新步骤',input:{unauthorized:'value'}}]}),/INVALID_TOOL_INPUT/);
  assert.deepEqual(f.factory.goals.raw(f.id,g.id),before);
  f.journal.db.prepare("UPDATE source_record SET status='withdrawn' WHERE id=?").run(g.refs[0]);g=f.factory.goals.reconcile(f.id,g.id);
  assert.throws(()=>f.factory.goals.revise(f.id,g.id,{expectedVersion:g.version,replacePendingMilestones:[{kind:'behavior',behaviorId:'read-a',question:'新步骤',input:{value:'one'}}]}),/GOAL_SOURCE_INVALID/);
  assert.deepEqual(f.factory.goals.raw(f.id,g.id).steps,before.steps);
});
console.log(JSON.stringify({passed:cases.filter(row=>row.passed).length,failed:cases.filter(row=>!row.passed).length,scope:'Isolated SQLite and synthetic behaviors; no provider calls, external writes or live service changes.'}));if(cases.some(row=>!row.passed))process.exitCode=1;

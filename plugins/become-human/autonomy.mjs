import {assertCurrentRecall} from './conversation-recall.mjs';
import {assertCurrentScene} from './scene-state.mjs';
import {foregroundSignal,foregroundExpired,recoverableForegroundFailure} from './foreground-turn.mjs';
import {modelRequest,requestCost} from './model-gateway.mjs';
import {assertCurrentWorkMemories} from './work-observation.mjs';
import {selectionMessages,learningSemanticPolicy} from './task-prompts.mjs';
import {DshTaskExecutor} from './task-executor.mjs';
import {contactSourceHandles,contactEvidence,contactReviewMessages} from './contact-grounding.mjs';
import {discoverPublicSource} from './research-discovery.mjs';
export {modelRequest,requestCost,DshTaskExecutor,learningSemanticPolicy};
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {selectedTaskWorkflow} from './autonomy-workflows.mjs';
import {drainActivityFeedback} from './activity-feedback.mjs';
import {candidate,selectionMemoryKey} from './autonomy-opportunities.mjs';
import {noteInitiativeConsidered,noteInitiativeReview} from './initiative.mjs';
export {candidate} from './autonomy-opportunities.mjs';
import {checkpointForOpportunity,resolveBehaviorChoice} from './behavior-selection.mjs';
import {matterAllowed,linkMatterTask,bindMatterTask,reconcileCognition} from './cognition-runtime.mjs';
import {capabilityDialogue} from './capability-dialogue.mjs';
import {choiceDialogueRequest} from './choice-dialogue.mjs';
import {recentDialogue} from './dialogue-history.mjs';
import {compactConversation} from './dialogue-compaction.mjs';
import {cachedLearningDraft,learningSelectionPolicy} from './learning-selection-review.mjs';
import {createAssistantMessage} from './api.mjs';
import {conversationPolicy as baseConversationPolicy,experienceGroundingPolicy,foregroundConversationPolicy} from './conversation.mjs';
import {learningPlanFields,validateLearningPlan,admitLearningRoute,learningOfferReceipt,isLearningActivity} from './learning-pack.mjs';
import {currentLearningOffer} from './learning-engagement.mjs';
import {structured,outputDiagnostic,requireOutputText} from './learning.mjs';
import {expressionPrompt} from './expression.mjs';
import {autonomousBudgetEstimate} from './model-policy.mjs';
import {transientModelFailure} from './model-failure.mjs';
import {quotaAllows,roundDuration} from './quota.mjs';
import {contextMessages} from './context.mjs';
import {socialStatus,socialDelay,assertSocialNovelty} from './social.mjs';
import {ownerCommand,pendingOwnerCommand} from './owner-commands.mjs';
import {nextActionWork} from './action-loop.mjs';
import {ownerTurnPlan,beginOwnerBatch,bindOwnerResponse,restoreOwnerBatch,finishOwnerBatch} from './owner-turns.mjs';
const conversationPolicy=baseConversationPolicy+experienceGroundingPolicy;
const key=value=>createHash('sha256').update(value).digest('hex');

const failure=(code)=>Object.assign(new Error(code),{code});
const contractFailure=(field,reason,extra={})=>Object.assign(failure('INVALID_TASK_OUTPUT'),{validationDiagnostic:{field,reason,...extra}});
// These veto a proposal before any action has been admitted. Storage, model
// configuration and execution failures must retain their own recovery paths.
const selectionRejections=new Set([
  'INVALID_BEHAVIOR_SELECTION','INVALID_TOOL_INPUT','INVALID_CAPABILITY_INPUT','BEHAVIOR_INPUT_CHANGED',
  'BEHAVIOR_UNAVAILABLE','BEHAVIOR_DEFINITION_CHANGED','INVALID_TASK_OUTPUT','GOAL_DIRECTION_CHANGED',
  'MATTER_DIRECTION_CHANGED','REPEATED_SOCIAL_TOPIC','SOCIAL_REPLY_PRESSURE','SOCIAL_TASK_ROLE_MISMATCH',
  'INVALID_PUBLIC_SEARCH_QUERY',
]);

// These failures describe this model output. They do not change the owner's run intent.
const replyRejections = new Set([
  'INVALID_DIALOGUE_RESPONSE', 'INVALID_DIALOGUE_STATE', 'INVALID_STYLE_REPAIR_OUTPUT',
  'CONVERSATION_REVIEW_REJECTED', 'INVALID_CONVERSATION_REVIEW', 'CONVERSATION_REVIEW_UNAVAILABLE',
  'INVALID_FOREGROUND_SOURCE_REPLY', 'INVALID_CHAT_OUTPUT', 'EMPTY_MODEL_OUTPUT', 'OUTPUT_LIMIT',
]);
function deferAutonomousModel(journal,id,modelFailure,wakeIntervalMs){
  const previous=journal.value(id,'autonomyModelBackoff',null);
  const consecutiveFailures=(previous?.consecutiveFailures??0)+1;
  const at=Date.now();
  const interval=Math.max(60_000,wakeIntervalMs);
  const delay=Math.min(3_600_000,interval*2**Math.min(consecutiveFailures-1,6));
  journal.put(id,'autonomyModelBackoff',{at,until:at+delay,consecutiveFailures,lane:modelFailure.lane,code:modelFailure.code});
  journal.put(id,'autonomyWait','model-backoff');
}

function foregroundSystem(agent,admitted){
  const skill=agent.factory.management?.skills.prompt(agent.id,'foreground',admitted.map(m=>m.content.filter(c=>c.type==='text').map(c=>c.text).join('')))??expressionPrompt('foreground');
  return conversationPolicy+foregroundConversationPolicy+skill;
}
function recentMessages(agent,options={}){return recentDialogue(agent,options);}
function valid(agent,signal,epoch,personaVersion){signal.throwIfAborted();if(agent.activeCognitionTask)agent.factory.experience?.strategies.forTask(agent.id,agent.activeCognitionTask);if(agent.activeCognitionTask?.checkpoint.pluginEventIds?.length&&!agent.factory.pluginEvents?.valid(agent.id,agent.activeCognitionTask.checkpoint.pluginEventIds))throw failure('PLUGIN_EVENT_UNAVAILABLE');if(agent.activeCognitionTask&&!matterAllowed(agent,agent.activeCognitionTask))throw failure('MATTER_NO_LONGER_ACTIVE');if(agent.activeGoalTask&&agent.factory.autonomy.getTask(agent.activeGoalTask.id)?.status!=='completed'&&!agent.factory.goals?.taskAllowed(agent.id,agent.activeGoalTask))throw failure('GOAL_NO_LONGER_ACTIVE');agent.factory.journal.assertAdmitted(agent.id);if(agent.desired().desired!=='running'||agent.desired().epoch!==epoch)throw failure('STALE_RESULT');if(personaVersion!==undefined&&agent.factory.domain.persona(agent.id).version!==personaVersion)throw failure('STALE_PERSONA');}

// A bounded DSH model executor, using ephemeral task data rather than another durable Session.
export function estimateTaskBudget(agent,task){
  if(task.kind==='behavior'&&task.checkpoint.plan)return {tokens:0,requests:0,selection:0,executor:0,review:0}; // Any optional model call reserves at dispatch.
  const store=agent.factory.autonomy,config=agent.factory.management?.options(agent.id,'executor')??agent.factory.config,planned=!!task.checkpoint.plan;
  if(task.kind==='behavior-choice'){const selection=requestCost(selectionMessages(agent,task,store.persona(agent.id,'selection')),agent.factory.management?.options(agent.id,'selection')??config);return {tokens:selection,requests:1,selection,executor:0,review:0};} // Execution is unknown until chosen; each later call reserves separately.
  // Preliminary material estimate only; every actual call reserves again using
  // the host adapter's resolved output/default or context capacity.
  const contact=['chat','care','share-insight'].includes(task.kind);
  const messages=contact||planned&&(task.kind!=='research'||task.checkpoint.source)?new DshTaskExecutor().input(agent,{task,source:task.checkpoint.source,persona:store.persona(agent.id,'execution')}):null;
  const executor=requestCost(messages??{candidate:task.checkpoint.candidate??null,source:task.checkpoint.source??null},config);
  const selection=planned?0:requestCost(selectionMessages(agent,task,store.persona(agent.id,'selection')),agent.factory.management?.options(agent.id,'selection')??config);
  const reviewing=agent.factory.learningSelectionReview===true&&['research','learn-ai'].includes(task.kind),hasDraft=reviewing&&!!task.checkpoint.source&&!!cachedLearningDraft(task),review=reviewing?requestCost({policy:learningSelectionPolicy,question:task.checkpoint.plan?.question??task.checkpoint.candidate?.question,source:task.checkpoint.source??null,selectedText:' '.repeat(3200)},config):0;
  const contactReview=contact?requestCost(contactReviewMessages('文'.repeat(600),contactEvidence(agent,contactSourceHandles(JSON.parse(messages[1].content[0].text),task.kind==='share-insight'?task.checkpoint.noteId:null)),undefined,true),config):0;
  return {tokens:selection+(hasDraft?0:executor)+review+contactReview,requests:(planned?1:2)+(reviewing||contact?1:0)-(hasDraft?1:0),selection,executor:hasDraft?0:executor,review:review+contactReview};
}


export function discoverSource(agent,signal,task,settings,epoch,options={}){return discoverPublicSource(agent,signal,task,settings,epoch,{...options,valid});}


export async function runAutonomyTurn(agent,signal){
  const f=agent.factory,j=f.journal,store=f.autonomy,id=agent.id,epoch=agent.desired().epoch,settings=store.settings(id);
  const parentSignal=signal;let roundSignal,segment,segmentStartedMono;
  const remaining=j.value(id,'remaining',0);if(remaining!==null&&remaining<=0){j.set(id,'paused');return;}
  const turn=(agent.ctx.sessionProjections.stateOf(agent.session,'turnBoundary')?.lastTurn??0)+1;
  let task,response,stageId,entered=false,reason={kind:'completed'},admitted=[],ownerBatch,lane='autonomous';
  const phase=value=>j.put(id,'autonomyPhase',value);
  agent.session.append('turn/start',{turn});agent.session.append('step/start',{turn,step:1});entered=true;
  try{
    const plan=ownerTurnPlan(agent),target=plan?.target??'next-turn',pending=plan?.messages??[];
    const recoveredCommand=pending.length?null:pendingOwnerCommand(agent);
    if(pending.length||recoveredCommand){
      signal=foregroundSignal(parentSignal);
      lane='foreground';agent.activeLane='foreground';phase('dialogue');ownerBatch=recoveredCommand?null:beginOwnerBatch(agent,plan,turn);admitted=recoveredCommand?[recoveredCommand.message]:agent.inbox.splice(target,0,pending.length,[]);
      for(const m of admitted){if(!agent.session.snapshotEvents().some(e=>e.type==='user/message'&&e.data.id===m.id))agent.session.append('user/message',m,{surfaceOp:'append'});agent.events.emit('agent/inbox/claimed',{message:m,turn});f.domain.observe(id,m);}
      await agent.flush();valid(agent,signal,epoch);
      const persona=store.persona(id,'dialogue');
      const learningProvider=f.learningPack?.provider;
      let learningContext={};
      const reader=f.tools?.registry?.get('read-learning-note');
      if(f.learningPack?.available(settings)&&reader&&f.tools.enabled(reader,id)){
        const latestOffer=currentLearningOffer(j,f.domain,id);
        if(latestOffer)learningContext={learningLookup:{
          currentOffers:[latestOffer],
          scope:'Previously published invitation only. Interpret the current owner input before reading its note.'
        }};
      }
      const command=recoveredCommand?.receipt??ownerCommand(agent,admitted,settings.timeZoneOffsetMinutes);
      if(command&&agent.session.snapshotEvents().some(e=>e.type==='assistant/message'&&e.data.message.id===command.messageId)){phase('idle');return;}
      if(!command){await compactConversation(agent,signal,{turn,epoch,admittedIds:admitted.map(m=>m.id)},modelRequest);valid(agent,signal,epoch);}
      response=command?{rid:crypto.randomUUID(),text:command.text,provider:command.provider,model:'command',localMessageId:command.messageId,reasoningChars:0}:await capabilityDialogue(agent,signal,{request:choiceDialogueRequest(modelRequest),turn,epoch,lane,admittedIds:admitted.map(m=>m.id),messages:contextMessages(agent,'foreground',foregroundSystem(agent,admitted),{persona,input:admitted,history:recentMessages(agent,{lane:'foreground',admittedIds:admitted.map(m=>m.id)}),domain:{},...learningContext})});
      if(response.text?.trim()==='[WAIT]'||!response.text?.trim())throw failure('INVALID_DIALOGUE_RESPONSE');
      if(response.learningFollowUp&&learningProvider!==f.learningPack?.provider)throw failure('LEARNING_PACK_UNAVAILABLE');
      valid(agent,signal,epoch,persona.version);
    }else{
      if(!settings.enabled){phase('idle');return;}
      agent.activeLane='autonomous';
      if(j.value(id,'autonomyPaused',false)||j.value(id,'autonomyError',null)){phase('autonomy-paused');return;}
      if(j.value(id,'autonomyModelBackoff',null)?.until>Date.now()){
        j.put(id,'autonomyWait','model-backoff');phase('waiting');return;
      }
      drainActivityFeedback(f,id);f.goals?.reconcile(id);const next=await candidate(agent,signal,settings);valid(agent,signal,epoch);
      if(!next){const social=socialStatus(j,f.domain,id,settings);j.audit(id,'brain-wait',{reason:'no-eligible-event',turn,social:{reason:social.reason,nextEligibleAt:social.nextEligibleAt,unanswered:social.unanswered}});j.put(id,'autonomyWait','no-eligible-event');phase('waiting');store.completeEvents(id,store.events(id).filter(event=>event.kind!=='plugin').map(event=>event.id));return;}
      if(next.kind==='write-report'){
        try{const action=f.actions.proposeReport(id,{requestId:next.requestId,title:next.title,noteIds:next.noteIds,goal:{id:next.goal.id,stepId:next.goal.stepId}});f.goals.attachAction(id,next.goal,action.id);j.audit(id,'goal-report-prepared',{actionId:action.id,goalId:next.goal.id,title:next.title,lane:'action'});j.put(id,'autonomyWait','action-approval');phase('waiting-approval');}
        catch(error){f.goals.deferCandidate(id,next.goal,/^[A-Z_]{3,64}$/.test(error.message)?error.message:'ACTION_PROPOSAL_FAILED');phase('waiting');}
        return;
      }
      const persona=store.persona(id,'selection');
      task=next.task;
      if(!task){
        const checkpoint={...checkpointForOpportunity(next),eventIds:[...store.events(id).filter(event=>event.kind!=='plugin').map(event=>event.id),...next.eventIds??[]]};
        const cooldown=next.kind==='behavior-choice'&&store.deferred(id,checkpoint);
        if(cooldown){j.put(id,'autonomyWait',cooldown.reason);phase('waiting');return;}
        checkpoint.memoryKey=selectionMemoryKey(agent,next.kind);
        task=next.waitingSelection?{...next.waitingSelection,checkpoint}:store.task(id,next.kind,checkpoint,persona.version);
      }
      if(next.goal&&!next.task)f.goals.attachTask(id,next.goal,task.id);
      if(task.checkpoint.matterId){task=linkMatterTask(agent,task);store.update(task.id,task.status,{...task.checkpoint,memoryKey:selectionMemoryKey(agent,task.kind)});task=store.getTask(task.id);}
      if(task.checkpoint.goal)agent.activeGoalTask=task;agent.activeCognitionTask=task;
      const budget=store.budget(id),estimate=estimateTaskBudget(agent,task);
      if(!quotaAllows(budget,{tokens:estimate.tokens,requests:estimate.requests,roundId:task.checkpoint.roundId??task.id})){store.update(task.id,'waiting-budget',task.checkpoint);store.requestBudget(id,task.id,estimate);j.put(id,'autonomyWait','autonomous-budget');phase('waiting-budget');return;}
      if(next.waitingSelection){store.update(task.id,'ready',task.checkpoint);task=store.getTask(task.id);}
      agent.activeRoundId=task.checkpoint.roundId??task.id;
      const elapsed=roundDuration(j.safety,id,agent.activeRoundId),maxMs=settings.roundTimeoutMs-elapsed;
      if(maxMs<=0){store.update(task.id,'failed',{...task.checkpoint,reason:'AUTONOMOUS_ROUND_TIMEOUT'});store.defer(id,task,'AUTONOMOUS_ROUND_TIMEOUT',settings.sourceIntervalMs);phase('waiting');return;}
      j.put(id,'lastAutonomousFamily',['chat','care'].includes(task.kind)?'social':isLearningActivity(task.kind)?'learning':'activity');
      segmentStartedMono=performance.now();segment={id:crypto.randomUUID(),agent:id,roundId:agent.activeRoundId,started:Date.now(),maxMs};j.safety.appendSync('segment-start:'+segment.id,'autonomy-segment-start',segment);await j.safety.anchor();
      roundSignal=AbortSignal.timeout(maxMs);signal=AbortSignal.any([parentSignal,roundSignal]);
      const budgetRequest=j.value(id,'autonomyBudgetRequest',null);
      if(budgetRequest&&(budgetRequest.taskId===task.id||budgetRequest.taskId==='new-task'))j.put(id,'autonomyBudgetRequest',null);
      j.put(id,'autonomyWait',null);
      if(!task.checkpoint.plan){
        phase('selecting');agent.activeLane='selection';
        const hint=task.kind==='behavior-choice'?await f.workObservation?.selectionHint?.(agent,task,signal):null;
        valid(agent,signal,epoch,persona.version);
        const selectionInput=selectionMessages(agent,task,persona,hint);
        store.update(task.id,task.status,{...task.checkpoint,strategyCandidates:selectionInput.strategyCandidates??[]});task=store.getTask(task.id);
        const selection=await modelRequest(agent,signal,{turn,epoch,lane:'selection',taskId:task.id,messages:selectionInput,onDispatch:()=>noteInitiativeConsidered(agent,task,Date.now())});
        valid(agent,signal,epoch,persona.version);let plan,selectedOpportunity,normalizedFields;const selectionTask=task;
        try{
          plan=structured(selection.text);
          if(task.kind==='behavior-choice'){
            const choice=resolveBehaviorChoice(agent,task,plan,selectionInput.contextReport);plan=choice.plan;normalizedFields=choice.normalizedFields;
            if(choice.selected){selectedOpportunity=choice.selected;task={...task,kind:choice.selected.kind,checkpoint:{...checkpointForOpportunity(choice.selected),eventIds:[...new Set([...(task.checkpoint.eventIds??[]),...(choice.selected.eventIds??[])])],roundId:agent.activeRoundId,strategyCandidates:selectionTask.checkpoint.strategyCandidates??[],strategyUses:choice.strategyUses??[],memoryKey:selectionMemoryKey(agent,choice.selected.kind)}};}
          }
          // WAIT is a decision to do no work; it needs no invented question or
          // external search query. Keep the older question/value form readable.
          if(plan.decision==='wait'&&(Object.hasOwn(plan,'reason')||!Object.hasOwn(plan,'question')&&!Object.hasOwn(plan,'value'))){
            if(Object.keys(plan).some(field=>!['decision','reason'].includes(field)))throw contractFailure('output','unexpected-fields');
            plan={decision:'wait',question:'',value:requireOutputText(plan,'reason',400)};
          }
          if(!['execute','wait'].includes(plan.decision))throw contractFailure('decision','invalid-enum-value');
          const unexpected=Object.keys(plan).filter(k=>!['decision','question','value',...learningPlanFields(task.kind),...(task.kind==='chat'?['topicKey']:[]),...(task.kind==='behavior'?['input']:[])].includes(k));if(unexpected.length)throw contractFailure('output','unexpected-fields',{unexpectedFieldCount:unexpected.length,knownUnexpectedFields:unexpected.filter(k=>['searchQuery','sourceUrl','source','learningIntent','learning_intent','learningPurpose','reason','kind','topicKey','plan','rationale','version','origin'].includes(k))});
          for(const [field,max] of [['question',240],['value',400]]){if(typeof plan[field]!=='string')throw contractFailure(field,plan[field]===undefined?'required-field-missing':'invalid-field-type',{expectedType:'string'});if(plan[field].length>max)throw contractFailure(field,'field-too-long',{length:plan[field].length,maximum:max});}
          if(plan.decision==='execute'){requireOutputText(plan,'question',240);requireOutputText(plan,'value',400);}
          if((task.checkpoint.goal||task.checkpoint.matterId)&&plan.decision==='execute'&&plan.question.trim()!==task.checkpoint.candidate.question.trim())throw failure(task.checkpoint.goal?'GOAL_DIRECTION_CHANGED':'MATTER_DIRECTION_CHANGED');
          if(task.kind==='behavior'&&plan.decision==='execute'){
            if(task.checkpoint.behaviorInput!==undefined&&plan.question!==task.checkpoint.candidate.question)throw contractFailure('question','fixed-direction-changed');
            f.behaviors.validate(agent,task.checkpoint.behaviorId,plan.input,task.checkpoint.behaviorFingerprint);
            if(task.checkpoint.behaviorInput!==undefined&&!isDeepStrictEqual(plan.input,task.checkpoint.behaviorInput))throw failure('BEHAVIOR_INPUT_CHANGED');
          }
          if(task.kind==='chat'&&plan.topicKey!==undefined)requireOutputText(plan,'topicKey',64);
          if(task.kind==='chat'&&plan.decision==='execute')assertSocialNovelty(j,id,plan.question,'',Date.now(),settings.socialTopicCooldownMs,{domain:f.domain});
          validateLearningPlan(task,plan);
        }catch(error){
          // An invalid proposal never becomes an executable task or an orphan
          // goal attempt. Commit the chosen kind only after full validation.
          // The resolver may reject a tool input before returning its choice.
          // Use the offered ID only to scope the cooldown, never to admit it.
          const offered=task.kind==='behavior-choice'&&task.checkpoint.opportunities?.find(row=>row.opportunityId===plan?.opportunityId);
          const rejectedTask=offered?{id:task.id,kind:offered.kind,checkpoint:checkpointForOpportunity(offered)}:task;
          task=selectionTask;
          const diagnostic=outputDiagnostic(error,{phase:'selection',text:selection.text});
          j.audit(id,'autonomy-output-rejected',{taskId:task.id,attemptId:selection.rid,phase:'selection',code:error.message,responseHash:key(selection.text),textChars:selection.text.length,validationDiagnostic:diagnostic});
          j.endAttempt(selection.rid,{state:'validation-rejected',usage:selection.usage,usageConfidence:selection.usage?'reported':'unknown',error:error.message,textChars:selection.text.length,reasoningChars:selection.reasoningChars,failureFacts:{validationDiagnostic:diagnostic}});
          if(!selectionRejections.has(error.message))throw error;
          const contactVeto=['REPEATED_SOCIAL_TOPIC','SOCIAL_REPLY_PRESSURE','SOCIAL_TASK_ROLE_MISMATCH'].includes(error.message);
          store.defer(id,rejectedTask,error.message,contactVeto?socialDelay(settings,rejectedTask):settings.wakeIntervalMs);
          store.update(task.id,'failed',{...task.checkpoint,reason:error.message,failureDiagnostic:diagnostic});
          if(task.kind==='research')j.put(id,'lastResearchAt',Date.now());
          j.put(id,'autonomyWait',error.message);phase('waiting');return;
        }
        if(selectedOpportunity)j.transaction(()=>{f.pluginEvents?.claim(id,task.checkpoint.pluginEventIds??[]);task=store.selectOpportunity(task.id,selectedOpportunity,task.checkpoint);noteInitiativeReview(agent,selectionTask,selectedOpportunity,plan);});
        else if(plan.decision==='wait')noteInitiativeReview(agent,selectionTask,null,plan);
        j.audit(id,'direction-selected',{taskId:task.id,roundId:agent.activeRoundId,decision:plan.decision,question:plan.question,value:plan.value,...(normalizedFields?.length?{normalizedFields}:{}),...(plan.topicKey?{topicKey:plan.topicKey}:{}),...(plan.learningIntent?{learningIntent:plan.learningIntent}:{})});
        if(plan.decision==='wait'){if(task.kind==='research')j.put(id,'lastResearchAt',Date.now());store.defer(id,task,'selection-wait',task.kind==='behavior-choice'?settings.wakeIntervalMs:socialDelay(settings,task));store.update(task.id,task.checkpoint.goal?'suspended':'cancelled',{...task.checkpoint,reason:'selection-wait',selectionReason:plan.value});phase('waiting');return;}
        if(!admitLearningRoute(agent,task,plan,settings)){phase('waiting');return;}
        const workMemoryRefs=selection.workMemoryRefs??[];
        assertCurrentWorkMemories(agent,workMemoryRefs);
        j.transaction(()=>{store.update(task.id,'ready',{...task.checkpoint,plan,...(workMemoryRefs.length?{workMemoryRefs}:{})});task=store.getTask(task.id);f.experience?.strategies.bind(id,task,task.checkpoint.strategyUses??[]);});
        if(task.checkpoint.goal&&!f.goals.linked(id,task.id)&&task.kind!=='write-report')f.goals.attachTask(id,task.checkpoint.goal,task.id);
        if(task.checkpoint.goal)agent.activeGoalTask=task;
      }
      j.put(id,'lastAutonomousFamily',['chat','care'].includes(task.kind)?'social':isLearningActivity(task.kind)?'learning':'activity');
      assertCurrentWorkMemories(agent,task.checkpoint.workMemoryRefs??[]);
      const workflow=selectedTaskWorkflow(task.kind,agent),work={agent,task,response:null,signal,turn,epoch,phase,valid,modelRequest,discoverSource,executeModel:current=>new DshTaskExecutor().execute(agent,signal,{task:current,source:current.checkpoint.source,persona:store.persona(id,'execution'),turn,epoch})};
      try{
        if(workflow.prepare&&!await workflow.prepare(work))return;
        task=work.task;
        if(!workflow.direct){
          task=bindMatterTask(agent,task);store.update(task.id,task.status,{...task.checkpoint,memoryKey:selectionMemoryKey(agent,task.kind)});task=store.getTask(task.id);work.task=task;agent.activeCognitionTask=task;
          phase('executing');agent.activeLane='autonomous';store.update(task.id,'executing');valid(agent,signal,epoch,task.persona_version);
        }
        await workflow.execute(work);
      }finally{task=work.task;response=work.response;}
      if(!response)return;
    }
    valid(agent,signal,epoch);
    assertCurrentRecall(agent,response.recalledOwnerRefs);
    assertCurrentScene(agent,response.sceneRefs);
    if(response.workMemoryRefs?.length)assertCurrentWorkMemories(agent,response.workMemoryRefs);
    if(response.contactSourcesCurrent&&!response.contactSourcesCurrent())throw failure('STALE_CONTACT_EVIDENCE');
    if(!response.text?.trim())throw failure('EMPTY_MODEL_OUTPUT');
    const message={...createAssistantMessage({content:[{type:'text',text:response.text}],source:{provider:response.provider,model:response.model}}),...(response.localMessageId?{id:response.localMessageId}:{})};
    const data={turn,step:1,message,stream:[],...(response.usage?{usage:response.usage}:{})};
    if(response.workMemoryRefs?.length)j.put(id,'work-observation-message:'+data.message.id,response.workMemoryRefs);
    if(response.noteId)j.put(id,'learning-message:'+data.message.id,response.noteId);
    if(response.learningReadRefs?.length)j.put(id,'learning-read-refs:'+data.message.id,response.learningReadRefs);
    const contactTime=Date.now(),ownerAnchor=lane==='foreground'?null:socialStatus(j,f.domain,id,settings).ownerAnchor;
    const learningOffer=lane==='foreground'?null:learningOfferReceipt(agent,response,data.message.id,ownerAnchor,contactTime);
    if(response.localMessageId)j.put(id,'local-admitted:'+data.message.id,admitted.map(m=>m.id));
    bindOwnerResponse(agent,ownerBatch,message.id);
    j.stageResponse(id,response.rid,turn,epoch,'MESSAGE',{data,...(response.lookupRefs?.length?{lookupRefs:response.lookupRefs}:{}),...(lane==='foreground'&&response.createdWorkSessionId?{createdWorkSessionId:response.createdWorkSessionId}:{}),...(response.preferenceReadings?{preferenceReadings:response.preferenceReadings}:{}),usage:response.usage,textChars:response.text.length,reasoningChars:response.reasoningChars,...(response.dialogueState?{dialogueCommit:{assistantMessageId:data.message.id,state:response.dialogueState}}:{}),...(response.relationshipDecision?{relationshipCommit:{...response.relationshipDecision,assistantMessageId:data.message.id}}:{}),...(response.learningFollowUp?{learningFollowUpCommit:{...response.learningFollowUp,assistantMessageId:data.message.id}}:{}),...(ownerBatch?{ownerBatch:{id:ownerBatch.id,inputIds:ownerBatch.inputIds}}:{}),...(lane!=='foreground'?{autonomyCommit:{contactAt:contactTime,noteId:response.noteId??null,...(learningOffer?{learningOffer}:{}),careAnchor:task?.kind==='care'?task.checkpoint.anchor:null,social:{at:contactTime,messageId:data.message.id,taskId:task?.id,kind:task?.kind??'autonomous',topicKey:task?.checkpoint.plan?.topicKey??(response.noteId?'insight:'+response.noteId:task?.kind??'autonomous'),question:task?.checkpoint.plan?.question?.slice(0,240)??'',ownerAnchor,...(response.contactBasis?.length?{basis:response.contactBasis}:{}),...(task?.checkpoint?.matterId?{matterId:task.checkpoint.matterId}:{}),...(response.contactClosing?{closing:response.contactClosing}:{}),...(response.contactOwnerRefs?{ownerSourceIds:response.contactOwnerRefs}:{})}}}:{})});stageId=response.rid;
    valid(agent,signal,epoch);agent.session.append('assistant/message',data,{surfaceOp:'append'});await agent.flush();j.reconcile(agent.session);
    j.put(id,'lastError',null);store.completeEvents(id,task?.checkpoint.eventIds??[]);phase('idle');
  }catch(error){
    const roundTimeout=roundSignal?.aborted&&!parentSignal.aborted;
    const code=foregroundExpired(signal)?'FOREGROUND_TIMEOUT':roundTimeout?'AUTONOMOUS_ROUND_TIMEOUT':parentSignal.aborted?'USER_PREEMPTED':error.code??error.message;
    const transient=!parentSignal.aborted&&!roundTimeout&&!stageId&&error.modelFailure&&(code==='MODEL_ROUTE_UNAVAILABLE'||transientModelFailure(error.modelFailure));
    const backoff=transient&&task&&error.modelFailure.lane==='selection';
    const localBackoff=transient&&task&&error.modelFailure.lane==='executor'&&task.kind!=='behavior';
    if(ownerBatch){if(parentSignal.aborted||code==='CONTEXT_BUDGET_TOO_SMALL')restoreOwnerBatch(agent,ownerBatch);else j.put(id,'ownerBatch',{...ownerBatch,failed:true});}
    if(code==='CONTEXT_BUDGET_TOO_SMALL'&&lane==='foreground')for(const message of [...admitted].reverse())if(![...agent.inbox.nextTurn,...agent.inbox.nextStep].some(m=>m.id===message.id))agent.inbox.prepend('next-turn',message);
    if(task)j.transaction(()=>{
      const current=store.getTask(task.id);
      if(current&&current.status!=='completed')store.update(task.id,parentSignal.aborted?'suspended':code==='MATTER_NO_LONGER_ACTIVE'?'cancelled':code==='AUTONOMOUS_BUDGET_EXHAUSTED'?'waiting-budget':'failed',{...current.checkpoint,reason:/^[A-Z_]{3,64}$/.test(code)?code:'TASK_EXECUTION_FAILED'});
      if(backoff)deferAutonomousModel(j,id,error.modelFailure,settings.wakeIntervalMs);
    });
    if(code==='GOAL_NO_LONGER_ACTIVE'||code==='MATTER_NO_LONGER_ACTIVE'||code==='STALE_CONTACT_EVIDENCE'||['STALE_WORK_MEMORY','STALE_OWNER_SCENE'].includes(code)&&lane!=='foreground'){j.put(id,'autonomyWait',code);phase('waiting');}
    else if(localBackoff){
      store.defer(id,task,code,Math.max(settings.wakeIntervalMs,60000));
      j.put(id,'autonomyWait','task-backoff');phase('waiting');
    }
    else if(backoff){reason={kind:'error',error:{code:'HUMAN_AUTONOMY_ERROR',message:code}};phase('waiting');}
    else if(!parentSignal.aborted&&!roundTimeout&&code!=='AUTONOMOUS_BUDGET_EXHAUSTED'&&(task?.kind==='behavior'||['INVALID_BEHAVIOR_SELECTION','BEHAVIOR_UNAVAILABLE','BEHAVIOR_DEFINITION_CHANGED','BEHAVIOR_INPUT_CHANGED'].includes(code))){
      const delay=transient&&Number.isSafeInteger(error.behaviorRetryAfterMs)&&error.behaviorRetryAfterMs>0?Math.min(settings.sourceIntervalMs,error.behaviorRetryAfterMs):settings.sourceIntervalMs;
      if(task)store.defer(id,task,code,delay);
      j.put(id,'autonomyWait',code);phase('waiting');
    }
    else if(roundTimeout){store.defer(id,task,'AUTONOMOUS_ROUND_TIMEOUT',settings.sourceIntervalMs);j.put(id,'autonomyWait','AUTONOMOUS_ROUND_TIMEOUT');phase('waiting');}
    else if(parentSignal.aborted){reason=agent.cause?.kind==='owner-supplement'?{kind:'completed'}:{kind:'aborted',reason:agent.cause??{kind:'user'}};phase('preempted');}
    else if(code==='AUTONOMOUS_BUDGET_EXHAUSTED'){const estimate=task?estimateTaskBudget(agent,store.getTask(task.id)):{tokens:0,requests:1};store.requestBudget(id,task?.id??'new-task',autonomousBudgetEstimate(estimate,error.neededTokens));j.put(id,'autonomyWait','autonomous-budget');phase('waiting-budget');}
    else if(!stageId&&task&&lane!=='foreground'&&(selectionRejections.has(code)||replyRejections.has(code)||code==='INVALID_PROACTIVE_OUTPUT')){
      store.defer(id,task,code,settings.wakeIntervalMs);
      j.put(id,'autonomyWait',code);phase('waiting');
    }
    else if(!stageId&&(transient||recoverableForegroundFailure(code,error)||replyRejections.has(code))&&lane==='foreground'&&ownerBatch){
      // Consumed owner input stays available for an explicit retry.
      reason={kind:'error',error:{code:'HUMAN_AUTONOMY_ERROR',message:code}};
      j.put(id,'lastError',code);phase('idle');
    }
    else{reason={kind:'error',error:{code:'HUMAN_AUTONOMY_ERROR',message:/^[A-Z_]{3,64}$/.test(code)?code:'TASK_EXECUTION_FAILED'}};if(lane==='foreground'){j.put(id,'lastError',reason.error.message);j.set(id,'paused');j.put(id,'stopReason','error');agent.wake=false;clearTimeout(agent.timer);agent.timer=undefined;}else{j.put(id,'autonomyError',reason.error.message);j.put(id,'autonomyPaused',true);phase('autonomy-error');}}
    j.audit(id,'autonomy-turn-ended',{turn,lane,taskId:task?.id,contextBudget:error.context??null,code:/^[A-Z_]{3,64}$/.test(code)?code:'TASK_EXECUTION_FAILED'});
  }finally{
    if(segment){j.safety.appendSync('segment-end:'+segment.id,'autonomy-segment-end',{...segment,used:Math.min(segment.maxMs,Math.max(0,Math.round(performance.now()-segmentStartedMono)))});await j.safety.anchor();}agent.activeRoundId=undefined;
    if(stageId){const row=j.db.prepare('SELECT payload FROM response_stage WHERE id=?').get(stageId);const payload=row?.payload&&JSON.parse(row.payload);const committed=payload?.data&&agent.session.snapshotEvents().some(e=>e.type==='assistant/message'&&e.data.message.id===payload.data.message.id);if(!committed){j.db.prepare("UPDATE response_stage SET state='discarded',payload='null' WHERE id=?").run(stageId);j.endAttempt(stageId,{state:'cancelled',usageConfidence:'unknown',error:'STALE_RESPONSE'});stageId=null;}}
    if(entered)agent.session.append('step/end',{turn,step:1});agent.session.append('turn/end',{turn,reason});await agent.flush();finishOwnerBatch(agent,ownerBatch);if(stageId)j.commitResponse(stageId);j.reconcile(agent.session);
    if(response&&!stageId&&lane==='foreground')j.endAttempt(response.rid,{state:signal.aborted?'cancelled':'failed',usage:response.usage,usageConfidence:response.usage?'reported':'unknown',error:'RESPONSE_NOT_COMMITTED'});
    if(remaining!==null&&!(parentSignal.aborted&&agent.cause?.kind==='owner-supplement')){j.put(id,'remaining',Math.max(0,remaining-1));if(remaining<=1&&agent.desired().desired==='running'){j.set(id,'paused');j.put(id,'stopReason','cycle-limit');clearTimeout(agent.timer);agent.timer=undefined;}}
    agent.activeGoalTask=undefined;agent.activeCognitionTask=undefined;
    try{drainActivityFeedback(f,id);reconcileCognition(agent,task,{feedback:false});}catch(error){j.audit(id,'cognition-reconcile-held',{taskId:task?.id,code:/^[A-Z_]+$/.test(error.message)?error.message:'COGNITION_RECONCILE_FAILED'});}
    agent.activeLane=undefined;if(agent.inbox.nextTurn.length||agent.inbox.nextStep.length||pendingOwnerCommand(agent)||nextActionWork(agent))agent.wake=true;
  }
}

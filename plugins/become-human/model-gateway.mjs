import {assertCurrentRecall} from './conversation-recall.mjs';
import {assertCurrentScene} from './scene-state.mjs';
import {canRepairStream,claimRepair,foregroundExpired} from './foreground-turn.mjs';
import {strategyRequest} from './experience-strategy.mjs';
import {interruptedBeforeAnswer,modelFailureDiagnostic,saveModelFailure,clearModelFailure} from './model-failure.mjs';
import {attachCurrentImages,estimateImageRequestCost,imageContentCount,assertImageModel} from './multimodal.mjs';
import {nativeDialogueMessages} from './dialogue-frame.mjs';
import {recordContext} from './context.mjs';
import {assertCurrentModelRoute,modelCallOptions,modelOutputReservation,estimateModelCost} from './model-policy.mjs';
import {safeStreamFinish} from './model-records.mjs';
import {ModelStreamOutput} from './model-stream.mjs';
import {assertCurrentWorkMemories} from './work-observation.mjs';
import {emptyRecoveryMessages,emptyRecoveryOptions,isEmptyModelOutput} from './model-empty-recovery.mjs';
const failure=code=>Object.assign(new Error(code),{code});
export function requestCost(input,config={},context){return estimateModelCost(input,config,context)+(Array.isArray(input)?estimateImageRequestCost(input):0);}

// All model work stays under the parent driver's single active interval and ticket gate.
export async function modelRequest(agent,signal,options){
  const config=agent.factory.management?.options(agent.id,options.lane)??agent.factory.config;
  let recoveryOf,recoveryReason;
  if(options.lane==='foreground')claimRepair(signal,options.repairReason);
  try{return await modelAttempt(agent,signal,options,config);}
  catch(error){
    recoveryReason=error.retryableEmpty?'empty':error.streamRepair;
    if(!recoveryReason)throw error;
    recoveryOf=error.attemptId;
    if(options.lane==='foreground')claimRepair(signal,recoveryReason);
  }
  return modelAttempt(agent,signal,options,config,recoveryOf,recoveryReason);
}

async function modelAttempt(agent,signal,{turn,epoch,lane,messages,admittedIds=[],taskId,purpose,repairReason,assertMaterialsCurrent,onDispatch},config,recoveryOf,recoveryReason){
  const compacting=purpose==='conversation-summary';
  const reviewing=purpose==='conversation-review',styleRepair=purpose==='conversation-style-repair',learningReview=purpose==='learning-selection-review',contactReview=purpose==='contact-grounding',internal=compacting||reviewing||styleRepair||learningReview||contactReview;
  if(lane==='foreground'&&!internal)messages=attachCurrentImages(nativeDialogueMessages(messages),agent,{admittedIds,requireCapability:false});
  const f=agent.factory,j=f.journal,store=f.autonomy,budgetClass=lane==='foreground'?'foreground':'autonomous';
  signal.throwIfAborted();if(agent.desired().epoch!==epoch)throw failure('STALE_EPOCH');
  const strategyTask=lane==='executor'&&taskId&&!contactReview?store.getTask(taskId):null;
  const strategyUses=strategyTask?f.experience?.strategies.forTask(agent.id,strategyTask)??[]:[];
  messages=strategyRequest(messages,strategyUses);
  if(recoveryOf)messages=emptyRecoveryMessages(messages,{reason:recoveryReason});
  recordContext(agent,messages,{taskId,turn,lane:compacting?'conversation-summary':reviewing?'conversation-review':styleRepair?'conversation-style-repair':learningReview?'learning-selection-review':lane});
  const ownerInputRevision=admittedIds.length?admittedIds.reduce((n,id)=>Math.max(n,j.db.prepare('SELECT rowid AS n FROM user_request WHERE agent=? AND message_id=?').get(agent.id,id)?.n??0),0):j.db.prepare('SELECT COALESCE(max(rowid),0) AS n FROM user_request WHERE agent=?').get(agent.id).n;
  let rid,amount,usage,finish,dispatched=false,settled=false,route=config,callingModel=false;
  const output=new ModelStreamOutput();
  const requestSignal=signal;
  try{
    callingModel=true;
    assertCurrentModelRoute(f,config);
    const options=recoveryReason==='empty'?await emptyRecoveryOptions(agent,config,requestSignal):modelCallOptions(config);
    const prepared=await agent.ctx.llm.prepareCall(options,requestSignal);
    callingModel=false;
    assertCurrentRecall(agent,messages.contextReport?.recalledOwnerRefs);
    assertCurrentScene(agent,messages.contextReport?.sceneRefs);
    assertCurrentWorkMemories(agent,messages.contextReport?.workMemoryRefs??[]);assertMaterialsCurrent?.();
    route=prepared.config;
    assertImageModel(prepared.inputModalities,imageContentCount(messages));
    requestSignal.throwIfAborted();if(agent.desired().epoch!==epoch)throw failure('STALE_EPOCH');
    const b=store.budget(agent.id),outputReservation=modelOutputReservation(prepared.config,prepared.context);
    if(budgetClass==='autonomous'&&b.tokenLimit!=null&&outputReservation===null)throw failure('MODEL_BUDGET_ESTIMATE_UNAVAILABLE');
    amount=requestCost(messages,prepared.config,prepared.context);
    rid=j.reserve(agent.id,amount,Infinity,{turn,epoch,request:{messages,context:messages.contextReport??null,...(purpose?{purpose}:{}),...(recoveryOf?recoveryReason==='empty'?{emptyRecoveryOf:recoveryOf}:{streamRecoveryOf:recoveryOf,streamRecoveryReason:recoveryReason}:{}),admittedIds,ownerInputRevision,pauseRevision:j.value(agent.id,'pauseRevision',0),taskId,roundId:lane==='foreground'?undefined:agent.activeRoundId??taskId,lane,budgetClass,budgetTime:b.now,modelLimitPolicy:'host-provider-defaults',outputReservation}});
    if(!rid){j.put(agent.id,'autonomyNeededTokens',amount);throw Object.assign(failure('AUTONOMOUS_BUDGET_EXHAUSTED'),{neededTokens:amount});}
    if(lane==='foreground'&&(repairReason||recoveryOf))j.audit(agent.id,'foreground-retry-started',{turn,lane,attemptId:rid,retryId:rid,reason:recoveryReason??repairReason});
    assertCurrentModelRoute(f,config);
    j.dispatchAttempt(rid,prepared.config);await f.allowCall(requestSignal,{agent:agent.id,rid,epoch,config:prepared.config,messages});
    requestSignal.throwIfAborted();if(agent.desired().epoch!==epoch)throw failure('STALE_EPOCH');
    assertCurrentRecall(agent,messages.contextReport?.recalledOwnerRefs);
    assertCurrentScene(agent,messages.contextReport?.sceneRefs);
    assertCurrentWorkMemories(agent,messages.contextReport?.workMemoryRefs??[]);assertMaterialsCurrent?.();
    assertCurrentModelRoute(f,config);
    if(strategyUses.length)f.experience.strategies.delivered(agent.id,strategyTask,rid);
    j.audit(agent.id,'dispatch',{attemptId:rid,turn,epoch,lane,budgetClass,taskId,provider:prepared.config.provider,model:prepared.config.model,reserved:amount,admittedIds});
    if(!recoveryOf)onDispatch?.();
    dispatched=true;callingModel=true;
    for await(const chunk of prepared.stream({...prepared.config,messages,signal:requestSignal})){
      output.push(chunk);
      if(chunk.type==='usage'){const u=chunk.usage;usage=u&&['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens'].every(k=>k.endsWith('Tokens')&&u[k]===undefined&&k.startsWith('cache')||Number.isFinite(u[k])&&u[k]>=0)?u:undefined;}
      if(chunk.type==='finish')finish=chunk.reason;
    }
    signal.throwIfAborted();requestSignal.throwIfAborted();if(agent.desired().epoch!==epoch)throw failure('STALE_EPOCH');
    if(!finish)throw Object.assign(new Error('Stream ended without finish_reason'),{code:'MODEL_EXECUTION_FAILED'});
    if(output.unexpectedToolCall(finish))throw failure('UNEXPECTED_MODEL_TOOL_CALL');
    if(finish?.kind!=='stop'){const error=failure(['length','max-tokens'].includes(finish?.kind)?'OUTPUT_LIMIT':'MODEL_EXECUTION_FAILED');if(Number.isInteger(finish?.failure?.status)&&finish.failure.status>=400&&finish.failure.status<=599)error.status=finish.failure.status;throw error;}
    const {text,reasoningChars}=output;
    if(!text.trim())throw failure('EMPTY_MODEL_OUTPUT');
    callingModel=false;
    const total=usage?usage.inputTokens+(usage.cacheReadTokens??0)+(usage.cacheWriteTokens??0)+usage.outputTokens:undefined;
    j.settle(rid,total);settled=true;
    j.endAttempt(rid,{state:internal&&!reviewing?'completed':lane==='foreground'?'generated':lane==='selection'?'selected':'executed',usage,usageConfidence:usage?'reported':'unknown',textChars:text.length,reasoningChars,responseText:text});
    j.put(agent.id,'lastUsage',usage??null);j.put(agent.id,'lastUsageConfidence',usage?'reported':'unknown');
    clearModelFailure(j,agent.id,lane);
    if(lane!=='foreground'&&j.value(agent.id,'autonomyModelBackoff',null)?.lane===lane)j.put(agent.id,'autonomyModelBackoff',null);
    return {rid,text:text.trim()==='[WAIT]'?'[WAIT]':text,usage,reasoningChars,provider:prepared.config.provider,model:prepared.config.model,workMemoryRefs:messages.contextReport?.workMemoryRefs??[],...(messages.contextReport?.recalledOwnerRefs?{recalledOwnerRefs:messages.contextReport.recalledOwnerRefs}:{}),...(messages.contextReport?.sceneRefs?{sceneRefs:messages.contextReport.sceneRefs}:{})};
  }catch(error){
    if(!dispatched&&error.foregroundMaterialsChanged){
      // Permission or source changed while awaiting preparation or a local
      // ticket. The provider stream has not started.
      if(rid){j.release(rid,{streamNotStarted:true});j.endAttempt(rid,{state:'validation-rejected',usageConfidence:'not-dispatched',error:error.code??error.message,textChars:0,reasoningChars:0});}
      throw error;
    }
    const {text,reasoningChars}=output;
    const empty=callingModel&&dispatched&&isEmptyModelOutput(error,finish,output);
    const adapterTimeout=finish?.kind==='error'&&['TIMEOUT','LLM_STREAM_IDLE_TIMEOUT'].includes(finish.failure?.code)&&!finish.failure.status;
    const code=foregroundExpired(signal)?'FOREGROUND_TIMEOUT':signal.aborted?'USER_PREEMPTED':requestSignal.aborted||adapterTimeout?'REQUEST_TIMEOUT':empty?'EMPTY_MODEL_OUTPUT':error.code??error.message;
    const reportedTerminal=!!usage&&['stop','length','max-tokens','tool-calls'].includes(finish?.kind)&&!signal.aborted;
    if(rid&&!settled){if(dispatched)j.settle(rid,reportedTerminal?usage.inputTokens+(usage.cacheReadTokens??0)+(usage.cacheWriteTokens??0)+usage.outputTokens:undefined);else j.release(rid,{streamNotStarted:true});}
    const failureFacts={phase:dispatched?'stream':'prepare',...(finish?{streamFinish:safeStreamFinish(finish.kind)}:{}),exceptionType:['TypeError','RangeError','SyntaxError','Error'].includes(error.name)?error.name:'ProviderError',missingAssistantSource:messages.filter(message=>message.role==='assistant'&&!message.source).length,...(Number.isInteger(error.status)&&error.status>=400&&error.status<=599?{httpStatus:error.status}:{})};
    const streamFacts=output.facts(text);
    Object.assign(failureFacts,streamFacts);
    const retryableEmpty=empty&&!signal.aborted&&!recoveryOf;
    let streamRepair;
    if(!signal.aborted&&code!=='AUTONOMOUS_BUDGET_EXHAUSTED'){
      failureFacts.diagnostic=modelFailureDiagnostic(finish?.failure??error,code,failureFacts);
      const diagnostic=failureFacts.diagnostic;
      if(callingModel&&dispatched&&rid&&!recoveryOf&&!diagnostic.httpStatus){
        // Retry only this text request, including a review if needed. The
        // original tool receipt and all authorization checks remain in place.
        const ownerDraft=lane==='foreground'&&!internal;
        if(lane!=='foreground'||canRepairStream(signal)){
          if(code==='UNEXPECTED_MODEL_TOOL_CALL'&&output.unexpectedToolCall(finish))streamRepair='tool-protocol';
          else if(code==='MODEL_EXECUTION_FAILED'&&diagnostic.category==='incomplete-stream'&&
                  (ownerDraft||interruptedBeforeAnswer(failureFacts)))streamRepair='interrupted';
          else if(ownerDraft&&code==='OUTPUT_LIMIT')streamRepair='truncated';
          else if(ownerDraft&&code==='REQUEST_TIMEOUT'&&adapterTimeout)streamRepair='timeout';
        }
      }
      if(!retryableEmpty&&!streamRepair)saveModelFailure(j,agent.id,{at:Date.now(),attemptId:rid??null,lane,purpose:purpose??null,taskId:taskId??null,provider:route.provider,model:route.model,code:/^[A-Z_]{3,64}$/.test(code)?code:'MODEL_EXECUTION_FAILED',...failureFacts.diagnostic,streamFinish:failureFacts.streamFinish??null,...streamFacts},{notify:!reviewing});
    }
    if(rid)j.endAttempt(rid,{state:signal.aborted&&!foregroundExpired(signal)?'cancelled':'failed',usage,usageConfidence:reportedTerminal?'reported':dispatched?'unknown':'not-dispatched',error:/^[A-Z_]{3,64}$/.test(code)?code:'MODEL_EXECUTION_FAILED',textChars:text.length,reasoningChars,failureFacts,responseText:text});
    else j.audit(agent.id,'model-preparation-rejected',{turn,lane,taskId,code:/^[A-Z_]{3,64}$/.test(code)?code:'MODEL_EXECUTION_FAILED',failureFacts});
    const result=failure(/^[A-Z_]{3,64}$/.test(code)?code:'MODEL_EXECUTION_FAILED');
    result.attemptId=rid??null;
    if(retryableEmpty)result.retryableEmpty=true;
    if(streamRepair)result.streamRepair=streamRepair;
    if(recoveryOf)result.emptyRecoveryExhausted=true;
    if(callingModel&&failureFacts.diagnostic)result.modelFailure={code:result.code,category:failureFacts.diagnostic.category,httpStatus:failureFacts.diagnostic.httpStatus,lane,attemptId:result.attemptId};
    if(code==='AUTONOMOUS_BUDGET_EXHAUSTED'&&Number.isSafeInteger(error.neededTokens))result.neededTokens=error.neededTokens;
    throw result;
  }finally{f.tickets.delete(requestSignal);}
}

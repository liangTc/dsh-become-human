// Used on both sides of the RPC boundary. Export only a diagnostic projection.
// In particular never spread a stored payload, provider error or a model finding.
import {safeStreamFacts,validStreamCount} from './model-records.mjs';
import {safeReviewDiagnostic,reviewExplanation} from './review-diagnostic.mjs';
import {safeToolInputDiagnostic} from './capability-schema.mjs';
const token=value=>typeof value==='string'&&/^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/u.test(value)&&!/^sk-/i.test(value)?value:undefined;
const identifier=value=>typeof value==='string'&&/^[a-zA-Z0-9_:@./-]{1,200}$/u.test(value)&&!/(?:^|:)sk-/i.test(value)?value:undefined;
const list=value=>Array.isArray(value)?value.map(token).filter(Boolean).slice(0,30):undefined;
const count=n=>validStreamCount(n)?n:undefined;
const usageKeys=['inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens'];
const usage=data=>Object.fromEntries(usageKeys.filter(k=>validStreamCount(data?.[k])).map(k=>[k,data[k]]));
export function exportEvent({id,time,type,kind,status,lane,taskId,roundId,requestId,data={}}){
 const facts=data.failureFacts??{},diagnostic=facts.validationDiagnostic??data.validationDiagnostic;
 return {id:identifier(id),time,type:token(type),kind:token(kind),status:token(status),lane:token(lane),taskId:identifier(taskId),roundId:identifier(roundId),requestId:identifier(requestId),
  data:{turn:count(data.turn),code:token(data.code??data.error),stage:token(facts.phase??data.phase),attemptId:identifier(data.attemptId),jobId:identifier(data.jobId),tool:token(data.tool),
   messageSeq:count(data.messageSeq??data.outboxSeq),usage:usage(data.usage),started:count(data.started),ended:count(data.ended),
   decision:token(data.decision),issueKinds:list(data.issueKinds??diagnostic?.issueKinds??data.issues?.map?.(x=>x?.kind)),
   validationDiagnostic:diagnostic?.field==='replyReview'?safeReviewDiagnostic(diagnostic):safeToolInputDiagnostic(diagnostic),...safeStreamFacts(data),...safeStreamFacts(facts)}};
}
export function createTrace(){
 return {inputs:new Set(),retries:new Set(),attempts:[],jobs:new Map(),firstFailure:null,publications:new Set(),outbox:new Set(),notices:new Set(),approval:false};
}
export function addAttempt(trace,a,admitted,reported){
 for(const input of admitted)trace.inputs.add(input);
 if(a.recoveryOf)trace.retries.add(a.id);
 trace.attempts.push({id:identifier(a.id),stage:token(a.purpose??a.lane),state:token(a.state),started:a.started,ended:a.ended,elapsedMs:a.ended==null?null:Math.max(0,a.ended-a.started),recoveryOf:identifier(a.recoveryOf),usage:usage(reported)});
}
function failureInfo(step,data){
 const facts=data.failureFacts??{},code=token(step.code)??'UNKNOWN';
 const issues=list(step.issueKinds);
 let stage=token(facts.phase??step.stage)??'unknown',source='unknown',reason=token(step.reason);
 if(code==='INVALID_TOOL_INPUT'){source='local';stage='tool';}
 else if(/^(?:STALE_|.*REVOKED)/.test(code)){source='local';stage='source';}
 else if(/^CONVERSATION_REVIEW|INVALID_CONVERSATION_REVIEW/.test(code)){source='local';stage='review';reason??=issues?.[0];}
 else if(/^INVALID_(?:CHAT|DIALOGUE|CAPABILITY|STYLE)/.test(code)){source='local';stage='decode';}
 else if(/^(?:PUBLISH_|RESPONSE_NOT_COMMITTED)/.test(code)){source='local';stage='publication';}
 else if(code==='UNEXPECTED_MODEL_TOOL_CALL'){stage='stream';reason='unexpected-tool-call';}
 else if(code==='EMPTY_MODEL_OUTPUT'){stage='stream';reason=(facts.reasoningChars??data.reasoningChars)>0?'reasoning-only':'empty';}
 else if(code==='OUTPUT_LIMIT'){stage='stream';reason='truncated';}
 else if(code==='REQUEST_TIMEOUT'){reason='timeout';}
 else if(code==='MODEL_EXECUTION_FAILED'&&stage==='stream'&&(!facts.streamFinish||facts.diagnostic?.category==='incomplete-stream'))reason='interrupted';
 const status=count(facts.diagnostic?.httpStatus??facts.httpStatus);
 if(status>=400&&status<=599&&['stream','prepare'].includes(stage))source='provider-response';
 const {upstreamCode}=safeStreamFacts(facts);
 return {code,stage,source,reason,...(upstreamCode?{upstreamCode}:{}),issueKinds:issues,field:step.field,requestId:identifier(step.requestId),httpStatus:status,time:step.time};
}
export function recordStep(trace,step,data){
 const {kind,code}=step;
 if(kind==='response-published'){
  trace.publications.add(data.messageId??step.requestId??step.id);
  if(count(data.outboxSeq))trace.outbox.add(data.outboxSeq);
 }
 if(kind==='foreground-response-failed'&&(data.noticeId||data.outboxSeq))trace.notices.add(data.noticeId??data.outboxSeq);
 if(kind==='capability-dialogue-awaiting-review')trace.approval=true;
 if(data.jobId&&/^capability-dialogue-/.test(kind))trace.jobs.set(data.jobId,{jobId:identifier(data.jobId),tool:token(data.tool),status:token(data.status),time:step.time});
 if(kind==='foreground-retry-started')trace.retries.add(data.retryId??step.id);
 if(!trace.firstFailure&&code!=='USER_PREEMPTED'&&code!=='AUTONOMOUS_BUDGET_EXHAUSTED'&&
    (/^(?:attempt-failed|attempt-validation-rejected|foreground-tool-input-rejected|foreground-response-failed|conversation-review-unavailable|autonomy-turn-ended|capability-dialogue-protocol-rejected|model-preparation-rejected)$/.test(kind)||step.status==='failed'&&code)){
  trace.firstFailure=failureInfo(step,data);
 }
}
export function summarizeTrace(trace,group){
 const {attempts,firstFailure}=trace,usageTotals={};
 for(const a of attempts)for(const [k,n] of Object.entries(a.usage))usageTotals[k]=(usageTotals[k]??0)+n;
 const published=trace.publications.size>0;
 const outcome=trace.approval&&published?'awaiting-approval':published?'published':trace.notices.size?'failed-visible':group.status==='suspended'?'suspended':group.status==='wait'?'waiting':group.status==='failed'?'failed-unconfirmed':group.kind==='chat'?'unconfirmed':group.status;
 return {inputCount:trace.inputs.size,attempts,firstFailure,retryCount:trace.retries.size,usage:usageTotals,knownUsageAttempts:attempts.filter(a=>Object.keys(a.usage).length).length,jobs:[...trace.jobs.values()],
  elapsedMs:Math.max(0,group.ended-group.started),outcome,publicationCount:trace.publications.size,messageSeqs:[...trace.outbox],clientDisplay:'unknown',delivery:'unknown',userReceived:'unknown'};
}
export function exportActivity(g){
 const {time,started,ended,requests,reportedTokens,waitChecks,trace}=g;
 return {id:identifier(g.id),kind:token(g.kind),status:token(g.status),time,started,ended,requests,reportedTokens,waitChecks,trace,
   actions:g.actions.map(step=>({id:identifier(step.id),kind:token(step.kind),time:step.time,status:token(step.status),requestId:identifier(step.requestId),stage:token(step.stage),code:token(step.code),
    decision:token(step.decision),issueKinds:list(step.issueKinds),reason:token(step.reason),tool:token(step.tool),...(step.field==='replyReview'?safeReviewDiagnostic(step):safeToolInputDiagnostic(step)),
    ...(step.code==='INVALID_TOOL_INPUT'?{detail:step.detail}:step.field==='replyReview'?{detail:reviewExplanation(step)}:{}),...(step.failureFacts?{failureFacts:safeStreamFacts(step.failureFacts)}:{})})),
   memories:g.memories.map(m=>({id:identifier(m.id),type:token(m.type),status:token(m.status),version:count(m.version),created:count(m.created)}))};
}

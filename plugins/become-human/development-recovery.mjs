import {transientModelFailure} from './model-failure.mjs';
export const reviewRetryDelays=Object.freeze([60000,300000,900000]);
export function reviewFailureKind(code,error={}){
  if(code==='REVIEW_INTERRUPTED')return 'interrupted';
  if(['STALE_MEMORY_BATCH','MEMORY_BATCH_NOT_FOUND','MEMORY_BATCH_NOT_PROPOSED','STALE_PERSONA_DEVELOPMENT','MEMORY_NOT_FOUND','SOURCE_NOT_FOUND','STALE_EPOCH'].includes(code))return 'stale-source';
  if(['INVALID_TASK_OUTPUT','INVALID_DEVELOPMENT_REVIEW','INVALID_PERSONA_DEVELOPMENT','INVALID_PERSONA_REVIEW','INVALID_PERSONA_REVIEW_EVIDENCE','INVALID_PERSONA_EVIDENCE','INVALID_MEMORY_SUMMARY_EVIDENCE','INVALID_MEMORY_SUMMARY'].includes(code))return 'format';
  if(code==='AUTONOMOUS_ROUND_TIMEOUT'||transientModelFailure(error.modelFailure??{code}))return 'transient';
  return 'permanent';
}
export function reviewFailureState(job,code,error={},now=Date.now()){
  const failureKind=reviewFailureKind(code,error),retryCount=(job.retryCount??0)+1;
  const retryable=failureKind!=='permanent'&&retryCount<=reviewRetryDelays.length;
  return {status:retryable?'retry-wait':'failed',error:code,failureKind,retryCount,retryAt:retryable?now+reviewRetryDelays[retryCount-1]:null,manualRetryRequired:!retryable,updated:now};
}

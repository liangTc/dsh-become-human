// The foreground signal is shared by all sub-requests of one admitted batch.
// Tool steps and independent checks never count as repair calls.
const budgets=new WeakMap();
export function foregroundSignal(parent,{maxMs=180000,maxRepairs=2}={}){
 const deadline=AbortSignal.timeout(maxMs);
 const signal=AbortSignal.any([parent,deadline]);
 budgets.set(signal,{deadline,parent,repairs:0,maxRepairs,emptyUsed:false,streamUsed:false});
 return signal;
}
export function foregroundExpired(signal){
 const b=budgets.get(signal);
 return !!(b?.deadline.aborted&&!b.parent.aborted);
}
// Only admitted owner turns may repair a partial stream. Budgets stay
// shared with all other protocol and review corrections in that turn.
export function canRepairStream(signal){
 const b=budgets.get(signal);
 return !!b&&!signal.aborted&&!b.streamUsed&&b.repairs<b.maxRepairs;
}
export function claimRepair(signal,reason){
 signal.throwIfAborted();
 const b=budgets.get(signal);
 if(!b||!reason)return;
 const stream=['truncated','interrupted','timeout','tool-protocol'].includes(reason);
 if(b.repairs>=b.maxRepairs||reason==='empty'&&b.emptyUsed||stream&&b.streamUsed){
  const code=reason==='empty'?'EMPTY_MODEL_OUTPUT':'FOREGROUND_REPAIR_LIMIT';
  throw Object.assign(Error(code),{code,emptyRecoveryExhausted:reason==='empty'});
 }
 b.repairs++;
 if(reason==='empty')b.emptyUsed=true;
 if(stream)b.streamUsed=true;
}
// A consumed internal decision will never become the owner's reply. Finalize
// it separately so restarting cannot mistake it for an unpublished draft.
export function finishReviewAttempt(journal,response,{error,cancelled=false}={}){
 journal.endAttempt(response.rid,{
  state:cancelled?'cancelled':error?'validation-rejected':'completed',
  ...(error?{error}:{}),usage:response.usage,usageConfidence:response.usage?'reported':'unknown',
  textChars:response.text.length,reasoningChars:response.reasoningChars,
 });
}
export function responseFailureText(code){
 if(code==='MODEL_ROUTE_UNAVAILABLE')return '这个模型已不可用。请在 DSH 恢复配置，或在 Human 模型设置里重新选择。';
 if(code==='FOREGROUND_TIMEOUT'||code==='REQUEST_TIMEOUT')return '这次回复超时了。可以再问一次，已提交的操作请先核对结果。';
 if(code==='UNEXPECTED_MODEL_TOOL_CALL')return '模型返回了无法处理的函数请求。这次请求没有执行，已完成的操作请查看回执。';
 if(code==='EMPTY_MODEL_OUTPUT')return '模型没有返回正文。可以再问一次，已提交的操作请先核对结果。';
 if(['OUTPUT_LIMIT','MODEL_FINISH_max-tokens'].includes(code))return '回复超过长度上限，未发送。可以缩小问题范围后重试。';
 if(/^STALE_(?:CONVERSATION_MEMORY|WORK_MEMORY|LEARNING_NOTE|CONTACT_EVIDENCE)/.test(code))return '引用的材料已变动，回复已撤下。请按现有资料重新提问。';
 if(/^(?:INVALID_|FOREGROUND_REPAIR_LIMIT|CONVERSATION_REVIEW)/.test(code))return '这次没能核实回复。可以重新提问，具体原因已记入活动日志。';
 return '本轮调用失败，未投递回复。';
}
export function recoverableForegroundFailure(code,error){
 return code==='MODEL_ROUTE_UNAVAILABLE'||!!error.modelFailure||/^(?:EMPTY_MODEL_OUTPUT|OUTPUT_LIMIT|REQUEST_TIMEOUT|FOREGROUND_TIMEOUT|FOREGROUND_REPAIR_LIMIT|MODEL_EXECUTION_FAILED|UNEXPECTED_MODEL_TOOL_CALL|NETWORK_ERROR|INVALID_(?:DIALOGUE_RESPONSE|DIALOGUE_STATE|STYLE_REPAIR_OUTPUT|CHAT_OUTPUT|TOOL_INPUT|CONVERSATION_REVIEW|CAPABILITY_REQUEST|BOARD_REQUEST)|CONVERSATION_REVIEW_(?:REJECTED|UNAVAILABLE)|STALE_(?:WORK_MEMORY|CONVERSATION_MEMORY|LEARNING_NOTE|CONTACT_EVIDENCE))$/u.test(code);
}

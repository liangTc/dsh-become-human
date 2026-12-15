import {modelFailureDiagnostic} from './model-failure.mjs';
import {modelCallOptions} from './model-policy.mjs';

const finalAnswerInstruction='上次生成结束时最终正文为空。现在直接在最终正文中给出本轮结果，沿用原任务的格式、依据和权限。如果要求 JSON，就把完整 JSON 放在正文中；如果要求聊天回复，就直接回答对方。';

export function emptyRecoveryMessages(messages,{invalidWait=false,reason='empty'}={}){
  const instruction=invalidWait?'上一轮错误地选择了等待。用户的输入仍需回复，请直接回答或询问必要信息。':
    reason==='tool-protocol'?'上次返回了原生函数调用，这个调用没有执行。本轮只接收最终正文。按原要求直接写文本或完整的 JSON 对象，不调用函数。沿用已有回执，不能把未执行的请求当作结果。':
    reason==='truncated'?'上次输出超过长度上限。本次简短、完整地回答。保留必要的格式、依据和权限检查，已有结果直接使用，不重复调用工具。':
    reason!=='empty'?'上次生成中断，正文未发出。请按原任务的格式直接写出完整正文，不发起原生函数调用。沿用已有工具结果，遵守原任务的依据和权限。':finalAnswerInstruction;
  const out=messages.slice();
  const index=out.findIndex(message=>message.role==='system');
  if(index<0)out.unshift({role:'system',content:[{type:'text',text:instruction}]});
  else{
    const system=out[index];
    out[index]={...system,content:[...system.content,{type:'text',text:'\n'+instruction}]};
  }
  // Context, image ownership and permission references live on the array.
  for(const key of Object.getOwnPropertyNames(messages)){
    if(key!=='length'&&!/^\d+$/u.test(key))Object.defineProperty(out,key,Object.getOwnPropertyDescriptor(messages,key));
  }
  return out;
}

// pi-ai reports a completely empty completion as an error finish. Some native
// streams throw the same protocol code. Neither case supplies a usable answer.
export function isEmptyModelOutput(error,finish,output){
  if(output.text.trim())return false;
  if(finish?.kind==='stop'&&error?.code==='EMPTY_MODEL_OUTPUT')return true;
  if(error?.code!=='EMPTY_RESPONSE'&&!(finish?.kind==='error'&&finish.failure?.code==='EMPTY_RESPONSE'))return false;
  // A provider's HTTP refusal takes precedence over an adapter's empty marker.
  return !modelFailureDiagnostic(finish?.failure??error,'EMPTY_MODEL_OUTPUT').httpStatus;
}

export async function emptyRecoveryOptions(agent,config,signal){
  const options=modelCallOptions(config);
  if(options.reasoningEffort)return options;
  const llm=agent.ctx.llm;
  if(typeof llm.resolveModelInfo==='function'){
    // Failing to discover an optional setting must not prevent resubmission.
    try{
      const info=await llm.resolveModelInfo(options.provider,options.model,signal);
      if(info?.reasoning?.efforts?.some(effort=>effort.id==='off'))options.reasoningEffort='off';
    }catch{signal.throwIfAborted();}
  }else if(agent.factory.management?.reasoningEfforts?.(options).includes('off')){
    options.reasoningEffort='off';
  }
  return options;
}

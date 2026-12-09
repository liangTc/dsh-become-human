import {modelCallOptions} from './model-policy.mjs';

const finalAnswerInstruction='上次生成结束时最终正文为空。现在直接在最终正文中给出本轮结果，沿用原任务的格式、依据和权限。如果要求 JSON，就把完整 JSON 放在正文中；如果要求聊天回复，就直接回答对方。';

export function emptyRecoveryMessages(messages){
  const out=messages.slice();
  const index=out.findIndex(message=>message.role==='system');
  if(index<0)out.unshift({role:'system',content:[{type:'text',text:finalAnswerInstruction}]});
  else{
    const system=out[index];
    out[index]={...system,content:[...system.content,{type:'text',text:'\n'+finalAnswerInstruction}]};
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
  return error?.code==='EMPTY_RESPONSE'||finish?.kind==='error'&&finish.failure?.code==='EMPTY_RESPONSE'||
    finish?.kind==='stop'&&error?.code==='EMPTY_MODEL_OUTPUT';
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

// Opt-in QA adapter. Only synthetic messages, no host profiles or API credentials.
// The server must already have the model on disk. No installation, remote
// fallback, tool emulation, constrained decoding or canned review decisions.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';

// Optional for sustained local testing. Waiting is outside each measured turn.
// Never change GPU clocks, device power limits or system-wide settings.
export async function coolBeforeSample(){
  if(process.env.BH_QA_NVIDIA_COOLDOWN!=='1')return 0;
  const started=performance.now();
  for(let n=0;n<20;n++){
    const {stdout}=await promisify(execFile)('nvidia-smi',['--query-gpu=temperature.gpu','--format=csv,noheader,nounits'],{windowsHide:true,timeout:10000});
    const temperature=Number(stdout.trim().split(/\s+/)[0]);
    assert(Number.isFinite(temperature)&&temperature>0,'Temperature observation unavailable');
    if(temperature<(n?79:84))return n?Math.round(performance.now()-started):0;
    await delay(3000);
  }
  throw Error('GPU_COOLDOWN_INCOMPLETE');
}

export function localServer({port,model,token}) {
  assert(/^\d{4,5}$/.test(port)&&Number(port)>=1024&&Number(port)<=65535,'Invalid loopback port');
  assert(/^[a-zA-Z0-9_.:-]{1,120}$/.test(model)&&!/cloud/i.test(model),'Local model required');
  const base='http://127.0.0.1:'+Number(port);
  async function request(endpoint,init) {
    const headers=new Headers(init.headers);
    if(token)headers.set('authorization','Bearer '+token);
    const response=await fetch(base+endpoint,{...init,headers,redirect:'error'});
    if(!response.ok)throw Object.assign(Error('LOCAL_INFERENCE_HTTP_'+response.status),{status:response.status});
    return response;
  }
  async function verify() {
    const models=await (await request('/v1/models',{signal:AbortSignal.timeout(10000)})).json();
    assert(models.data?.some(m=>m.id===model),'Local model not advertised');
  }
  async function *stream({messages,signal,seed,maxTokens=2048,temperature=0.5},stat) {
    const start=performance.now();
    assert(Number.isSafeInteger(seed));
    // Do not cache prompts, raw responses or reasoning in the QA output.
    const req={model,messages,temperature,top_p:0.9,seed,max_tokens:maxTokens,
      stream:true,stream_options:{include_usage:true},chat_template_kwargs:{enable_thinking:false}};
    const response=await request('/v1/chat/completions',{method:'POST',signal,
      headers:{'content-type':'application/json'},body:JSON.stringify(req)});
    let buffer='',reason,usage,complete=false;
    const decode=new TextDecoder();
    try{
      for await(const chunk of response.body){
        buffer+=decode.decode(chunk,{stream:true});
        const lines=buffer.split(/\r?\n/);
        buffer=lines.pop();
        for(const line of lines){
          if(!line.startsWith('data:'))continue;
          const data=line.slice(5).trim();
          if(data==='[DONE]'){complete=true;continue;}
          if(!data)continue;
          const part=JSON.parse(data);
          if(part.error)throw Error('LOCAL_INFERENCE_STREAM_ERROR');
          const choice=part.choices?.[0];
          if(choice?.finish_reason)reason=choice.finish_reason;
          if(part.usage)usage=part.usage;
          const hidden=choice?.delta?.reasoning_content??choice?.delta?.reasoning;
          if(typeof hidden==='string'&&hidden)stat.reasoningChars=(stat.reasoningChars??0)+hidden.length;
          const text=choice?.delta?.content;
          if(typeof text==='string'&&text){
            stat.firstTokenMs??=Math.round(performance.now()-start);
            stat.chars=(stat.chars??0)+text.length;
            yield text;
          }
        }
      }
      if(!reason||!complete)throw Error('LOCAL_INFERENCE_STREAM_INTERRUPTED');
      stat.finish=reason;
      if(usage){
        stat.input=usage.prompt_tokens;
        stat.output=usage.completion_tokens;
        stat.cached=usage.prompt_tokens_details?.cached_tokens??null;
      }
    }finally{
      stat.elapsedMs=Math.round(performance.now()-start);
      if(signal?.aborted)stat.cancelled=true;
    }
  }
  return {verify,stream};
}

export function localTextMessages(messages) {
  return messages.map(({role,content})=>{
    assert(['user','assistant','system'].includes(role),'Text-only QA messages required');
    if(typeof content==='string')return {role,content};
    assert(Array.isArray(content)&&content.every(item=>item.type==='text'),'Non-text input not supported');
    return {role,content:content.map(item=>item.text).join('\n')};
  });
}

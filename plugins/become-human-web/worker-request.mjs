import {ownerIngressProof,developmentProof} from './runtime/owner-ingress.mjs';
const retryableReads=new Set(['behavior-catalog','workflow-catalog','runtime-status','chat-state']);
const transientCodes=new Set(['WORKER_REQUEST_TIMEOUT','WORKER_CONNECTION_FAILED']);

// Retry only observation requests against the very same worker. A successful
// mutation with a lost response must never be submitted a second time here.
export async function workerRequest({base,cookie,resource,body,ownerChannel,ownerIngressKey,sameWorker,fetcher=fetch,timeoutMs=45000,onFailure=()=>{},onRecovered=()=>{}}){
  const retrySafe=resource==='state'&&!body||resource==='read'&&retryableReads.has(body?.kind);
  const serialized=body?JSON.stringify(body):undefined;
  const probe=resource==='control'&&body?.op==='plugin-development-probe'&&ownerChannel==='development-verifier'&&developmentProof(ownerIngressKey,serialized);
  const proof=resource==='control'&&['message','person-speech'].includes(body?.op)&&ownerIngressProof(ownerIngressKey,ownerChannel,serialized);
  for(let attempt=0;attempt<(retrySafe?2:1);attempt++){
    if(!sameWorker())throw Error('WORKER_UNAVAILABLE');
    let response,data;
    try{
      const signal=AbortSignal.timeout(timeoutMs);
      try{
        response=await fetcher(base+'/api/become-human/'+resource,{...(body?{method:'POST',body:serialized}:{}),headers:{cookie,...(body?{'Content-Type':'application/json'}:{}),...(proof?{'x-human-owner-ingress':proof}:{}),...(probe?{'x-human-development-proof':probe}:{})},redirect:'error',signal});
        const raw=await response.text();
        try{data=JSON.parse(raw);}catch{if(response.ok)throw Error('WORKER_RESPONSE_INVALID');}
      }catch(error){
        if(signal.aborted)throw Error('WORKER_REQUEST_TIMEOUT');
        if(error instanceof TypeError)throw Error('WORKER_CONNECTION_FAILED');
        throw error;
      }
      if(!response.ok){const error=Error(/^[A-Z][A-Z0-9_]{2,64}$/.test(data?.error??'')?data.error:'WORKER_REQUEST_FAILED');error.status=response.status;throw error;}
      if(!sameWorker())throw Error('WORKER_UNAVAILABLE');
      onRecovered();return data;
    }catch(error){
      const code=/^[A-Z][A-Z0-9_]{2,64}$/.test(error.message??'')?error.message:'WORKER_REQUEST_FAILED';
      onFailure({code,operation:resource.split('?')[0],attempt:attempt+1,...(response?{status:response.status}:{})});
      if(attempt===0&&retrySafe&&transientCodes.has(code)&&sameWorker())continue;
      throw error;
    }
  }
}

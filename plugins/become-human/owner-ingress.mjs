import {createHmac,timingSafeEqual} from 'node:crypto';

// Only the manager knows which transport authenticated an incoming message.
// Bind that claim to the exact HTTP body and this worker's lifetime. Callers
// of the ordinary control endpoint cannot grant a message owner provenance.
export function ownerIngressProof(key,channel,body){
  if(!key||!['web','paired-im'].includes(channel))return undefined;
  const mac=createHmac('sha256',key).update(channel+'\n').update(body).digest('hex');
  return channel+'.'+mac;
}

export function verifiedOwnerChannel(key,header,body){
  const match=/^(web|paired-im)\.[a-f0-9]{64}$/.exec(header??'');
  if(!key||!match||match[0]!==header)return null;
  const expected=ownerIngressProof(key,match[1],body);
  return timingSafeEqual(Buffer.from(header),Buffer.from(expected))?match[1]:null;
}

// Separate from message provenance. The manager signs this operation only
// after verifying a development approval and the exact staged artifact.
export function developmentProof(key,body){
  if(key)return createHmac('sha256',key).update('development-probe\n').update(body).digest('hex');
}
export function verifiedDevelopmentProof(key,header,body){
  return !!key&&typeof header==='string'&&header.length===64&&/^[a-f0-9]{64}$/.test(header)&&timingSafeEqual(Buffer.from(header),Buffer.from(developmentProof(key,body)));
}

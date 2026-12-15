// A development approval can include one exact, synthetic read example. It
// never grants access to a file, credential store, host session, or network.
const reject=()=>{throw Error('DEVELOPMENT_SAMPLE_INVALID');};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
const forbiddenName=/^(?:__proto__|constructor|prototype|api[_-]?key|access[_-]?token|private[_-]?key|token|password|secret|authorization|cookie|sessionId|filePath|path|url|uri|directory|cwd|endpoint|env)$/i;
function checkValue(value,depth=0){
  if(depth>10)reject();
  if(typeof value==='number'&&!Number.isFinite(value))reject();
  if(typeof value==='string'&&/(?:https?|file|ftp):\/\/|(?:^|[\s"'])(?:[a-z]:[\\/]|\\\\|\/(?:etc|var|home|users|root|tmp)\/|\.\.[\\/])|\bBearer\s+\S+|\b(?:sk-|ghp_|npm_)[a-z0-9_-]{14,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|password|token|authorization|secret)\s*[:=]\s*\S+/i.test(value))reject();
  if(value&&typeof value==='object'){
    for(const [key,item] of Object.entries(value)){
      if(forbiddenName.test(key))reject();
      checkValue(key,depth+1);
      checkValue(item,depth+1);
    }
  }
}
export function developmentSample(value){
  if(value===undefined)return undefined;
  if(!record(value)||Object.keys(value).some(key=>!['capability','inputJson','expectedJson'].includes(key))||
    typeof value.capability!=='string'||!/^[a-z][a-z0-9.-]{0,47}$/.test(value.capability))reject();
  const parse=text=>{
    if(typeof text!=='string'||Buffer.byteLength(text)>4096)reject();
    let data;
    try{data=JSON.parse(text);}catch{reject();}
    checkValue(data);
    return data;
  };
  const input=parse(value.inputJson),expected=parse(value.expectedJson);
  if(!record(input)||expected===null)reject();
  return {capability:value.capability,inputJson:JSON.stringify(input),expectedJson:JSON.stringify(expected)};
}
export const developmentSampleSchema={
  type:'object',additionalProperties:false,
  properties:{capability:{type:'string',minLength:1,maxLength:48},inputJson:{type:'string',minLength:2,maxLength:4096},expectedJson:{type:'string',minLength:1,maxLength:4096}},
  required:['capability','inputJson','expectedJson']
};

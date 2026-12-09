export function invalidToolInput(field,reason,details={}){
  return Object.assign(new Error('INVALID_TOOL_INPUT'),{validationDiagnostic:{field,reason,...details}});
}
const inputRules=new Set(['invalid-tool-input','invalid-schema','invalid-field-type','unexpected-fields','required-field-missing','too-many-properties','too-few-items','too-many-items','string-too-short','string-too-long','control-character','invalid-uri','unsafe-integer','non-finite-number','below-minimum','above-maximum','not-in-enum','conflicting-fields','empty-after-trim']);
const inputTypes=new Set(['undefined','null','object','array','string','integer','number','boolean','bigint','symbol','function']);
// Use only a declared schema key or its position in the schema. In particular
// an unknown model-supplied key (which could contain private text) is never a path.
function declaredField(path,properties,key){
  const segment=/^[A-Za-z_][A-Za-z0-9_-]{0,39}$/u.test(key)&&!/^sk-|^ghp_|^github_pat_/iu.test(key)?key:'@'+Object.keys(properties).indexOf(key);
  return path+'.'+segment;
}
export function safeToolInputDiagnostic(d){
  if(!d||!inputRules.has(d.reason))return undefined;
  const safe={reason:d.reason};
  if(typeof d.field==='string'&&/^input(?:\.(?:[A-Za-z_][A-Za-z0-9_-]{0,39}|\d{1,3}|@\d{1,2})){0,9}$/u.test(d.field))safe.field=d.field;
  if(inputTypes.has(d.expectedType))safe.expectedType=d.expectedType;
  if(inputTypes.has(d.actualType))safe.actualType=d.actualType;
  if(typeof d.behaviorId==='string'&&/^[a-z][a-z0-9._:-]{0,159}$/u.test(d.behaviorId))safe.behaviorId=d.behaviorId;
  return safe;
}
const badSchema=()=>{throw new Error('INVALID_CAPABILITY_SCHEMA');};
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
export const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const unsafeKey=key=>['__proto__','prototype','constructor'].includes(key);
const common=['type','title','description','default','enum'];
const keywords={
  object:new Set([...common,'properties','required','additionalProperties']),
  array:new Set([...common,'items','minItems','maxItems']),
  string:new Set([...common,'minLength','maxLength','format']),
  integer:new Set([...common,'minimum','maximum']),
  number:new Set([...common,'minimum','maximum']),
  boolean:new Set(common),
};

function annotation(value,depth=0){
  if(depth>8)badSchema();
  if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return;
  if(Array.isArray(value)){if(value.length>256)badSchema();for(const item of value)annotation(item,depth+1);return;}
  if(plain(value)){if(Object.keys(value).length>40||Object.keys(value).some(unsafeKey))badSchema();for(const item of Object.values(value))annotation(item,depth+1);return;}
  badSchema();
}

// This is an intentionally bounded JSON Schema subset. Unsupported keywords
// (including pattern, oneOf, $ref and additionalProperties:true) fail at adapter
// registration instead of silently promising constraints we do not enforce.
// Defaults describe the interface only; omitted arguments are not auto-filled.
export function validateCapabilityInput(schema,value,depth=0){
  return normalize(schema,value,depth);
}
function normalize(schema,value,depth,skipEnum=false,path='input'){
  const actualType=value===null?'null':Array.isArray(value)?'array':typeof value;
  const reject=reason=>{throw invalidToolInput(path,reason,{expectedType:schema?.type,actualType});};
  if(depth>8||!plain(schema))reject('invalid-schema');
  // In JSON the only way for the entire input to be undefined is omission.
  if(path==='input'&&value===undefined)reject('required-field-missing');
  let output;
  switch(schema.type){
    case 'object':{
      if(!plain(value))reject('invalid-field-type');
      if(Object.keys(value).length>40)reject('too-many-properties');
      const properties=schema.properties??{};output={};
      if(Object.keys(value).some(key=>unsafeKey(key)||!own(properties,key)))reject('unexpected-fields');
      const missing=(schema.required??[]).find(key=>!own(value,key));
      if(missing!==undefined)throw invalidToolInput(declaredField(path,properties,missing),'required-field-missing',{expectedType:properties[missing]?.type,actualType:'undefined'});
      // Stable property order also makes durable request-id hashes independent
      // of the order chosen by a model or a JSON request serializer.
      for(const key of Object.keys(properties))if(own(value,key))output[key]=normalize(properties[key],value[key],depth+1,false,declaredField(path,properties,key));
      break;
    }
    case 'array':
      if(!Array.isArray(value))reject('invalid-field-type');
      if(value.length<(schema.minItems??0))reject('too-few-items');
      if(value.length>(schema.maxItems??40))reject('too-many-items');
      output=Array.from(value,(item,index)=>normalize(schema.items,item,depth+1,false,path+'.'+index));break;
    case 'string':
      if(typeof value!=='string')reject('invalid-field-type');
      if(value.length<(schema.minLength??0))reject('string-too-short');
      if(value.length>(schema.maxLength??4096))reject('string-too-long');
      if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))reject('control-character');
      if(schema.format!==undefined){
        if(schema.format!=='uri'||value!==value.trim()||/[\r\n\t]/u.test(value))reject('invalid-uri');
        try{new URL(value);}catch{reject('invalid-uri');}
        // Scheme, public-address and credential restrictions belong to the
        // adapter. A syntactically valid URL alone never grants network access.
      }
      output=value;break;
    case 'integer':
      if(typeof value!=='number')reject('invalid-field-type');
      if(!Number.isSafeInteger(value))reject('unsafe-integer');
      if(value<(schema.minimum??Number.MIN_SAFE_INTEGER))reject('below-minimum');
      if(value>(schema.maximum??Number.MAX_SAFE_INTEGER))reject('above-maximum');
      output=value;break;
    case 'number':
      if(typeof value!=='number')reject('invalid-field-type');
      if(!Number.isFinite(value))reject('non-finite-number');
      if(value<(schema.minimum??-Number.MAX_VALUE))reject('below-minimum');
      if(value>(schema.maximum??Number.MAX_VALUE))reject('above-maximum');
      output=value;break;
    case 'boolean':
      if(typeof value!=='boolean')reject('invalid-field-type');output=value;break;
    default:reject('invalid-schema');
  }
  if(!skipEnum&&schema.enum!==undefined){
    if(!Array.isArray(schema.enum)||!schema.enum.some(item=>JSON.stringify(normalize(schema,item,depth,true,path))===JSON.stringify(output)))reject('not-in-enum');
  }
  return output;
}

export function assertCapabilitySchema(schema,depth=0){
  if(depth>8||!plain(schema)||!own(keywords,schema.type)||Object.keys(schema).some(key=>!keywords[schema.type].has(key)))badSchema();
  if(own(schema,'title')&&(typeof schema.title!=='string'||schema.title.length>256)||own(schema,'description')&&(typeof schema.description!=='string'||schema.description.length>8192))badSchema();
  const bound=(key,{integer=false,min=-Number.MAX_VALUE,max=Number.MAX_VALUE}={})=>{
    if(!own(schema,key))return;
    const value=schema[key];
    if(!Number.isFinite(value)||integer&&!Number.isSafeInteger(value)||value<min||value>max)badSchema();
  };
  if(schema.type==='object'){
    const properties=schema.properties??{};
    if(own(schema,'properties')&&!plain(schema.properties)||!plain(properties)||Object.keys(properties).length>40||own(schema,'additionalProperties')&&schema.additionalProperties!==false)badSchema();
    for(const [key,value] of Object.entries(properties)){
      if(!key.length||key.length>100||unsafeKey(key))badSchema();assertCapabilitySchema(value,depth+1);
    }
    const required=schema.required??[];
    if(own(schema,'required')&&!Array.isArray(schema.required)||!Array.isArray(required)||required.length>40||new Set(required).size!==required.length||required.some(key=>typeof key!=='string'||!own(properties,key)))badSchema();
  }
  if(schema.type==='array'){
    assertCapabilitySchema(schema.items,depth+1);bound('minItems',{integer:true,min:0,max:256});bound('maxItems',{integer:true,min:0,max:256});
    if((schema.minItems??0)>(schema.maxItems??40))badSchema();
  }
  if(schema.type==='string'){
    bound('minLength',{integer:true,min:0,max:65536});bound('maxLength',{integer:true,min:0,max:65536});
    if((schema.minLength??0)>(schema.maxLength??4096)||own(schema,'format')&&schema.format!=='uri')badSchema();
  }
  if(schema.type==='integer'||schema.type==='number'){
    const options=schema.type==='integer'?{integer:true,min:Number.MIN_SAFE_INTEGER,max:Number.MAX_SAFE_INTEGER}:{};
    bound('minimum',options);bound('maximum',options);if((schema.minimum??-Infinity)>(schema.maximum??Infinity))badSchema();
  }
  if(own(schema,'enum')){
    if(!Array.isArray(schema.enum)||!schema.enum.length||schema.enum.length>64)badSchema();
    const normalized=[];
    for(const value of schema.enum){let item;try{item=JSON.stringify(normalize(schema,value,depth,true));}catch{badSchema();}if(normalized.includes(item))badSchema();normalized.push(item);}
  }
  // JSON Schema default is annotation, not an input constraint or autofill.
  // Some real servers advertise null for an optional string. Keep it as JSON
  // metadata without accepting null as an actual string argument.
  if(own(schema,'default'))annotation(schema.default,depth);
  try{if(Buffer.byteLength(JSON.stringify(schema))>16384)badSchema();}catch{badSchema();}
}

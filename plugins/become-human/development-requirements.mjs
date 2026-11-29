import {createHash} from 'node:crypto';

const fail=code=>{throw Error(code);};
const hash=text=>createHash('sha256').update(text).digest('hex');
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const idOk=value=>typeof value==='string'&&value.length>0&&value.length<=128;
export const requirementLimits=Object.freeze({sources:8,sourceChars:4096,sourceBytes:16384,totalBytes:32768,feedback:2000});

function ownerSource(factory,id,sourceId){
  if(!idOk(sourceId))fail('DEVELOPMENT_SOURCE_INVALID');
  const row=factory.journal.db.prepare("SELECT * FROM source_record WHERE agent=? AND id=? AND kind='user' AND namespace='real' AND root=id AND status='active'").get(id,sourceId);
  if(!row||!factory.domain.sourceUsable(id,sourceId))fail('DEVELOPMENT_SOURCE_STALE');
  if(typeof row.body!=='string'||!row.body.length||row.body.length>requirementLimits.sourceChars||Buffer.byteLength(row.body)>requirementLimits.sourceBytes)fail('DEVELOPMENT_REQUIREMENT_TOO_LARGE');
  // A development-only owner request can authorize a test task. It remains
  // labelled and must never be promoted into real personality evidence.
  return {id:sourceId,hash:hash(row.body),text:row.body,developmentOnly:factory.domain.sourceIsDevelopmentTest?.(id,sourceId)===true};
}
function checkedSources(factory,id,refs){
  if(!Array.isArray(refs)||refs.length<1||refs.length>requirementLimits.sources||new Set(refs.map(ref=>ref?.id)).size!==refs.length)fail('DEVELOPMENT_SOURCE_INVALID');
  const sources=refs.map(ref=>{const source=ownerSource(factory,id,ref.id);if(ref.hash!==source.hash)fail('DEVELOPMENT_SOURCE_STALE');return source;});
  if(sources.reduce((n,row)=>n+Buffer.byteLength(row.text),0)>requirementLimits.totalBytes)fail('DEVELOPMENT_REQUIREMENT_TOO_LARGE');
  return sources;
}
function checkedMatter(factory,id,ref){
  if(!plain(ref)||!idOk(ref.id)||!Number.isSafeInteger(ref.version))fail('DEVELOPMENT_SOURCE_INVALID');
  let item;try{item=factory.cognition.getMatter(id,ref.id);}catch{fail('DEVELOPMENT_SOURCE_STALE');}
  if(item.origin!=='agent'||item.version!==ref.version||!['inbox','watching'].includes(item.status)||item.refs.some(row=>row.valid===false||row.type==='work-memory'))fail('DEVELOPMENT_SOURCE_STALE');
  return {id:item.id,version:item.version,title:item.title,expectedOutcome:item.expectedOutcome};
}
export function validateDevelopmentRequirements(factory,id,basis){
  factory.journal.assertAdmitted(id);
  if(!plain(basis)||basis.version!==1)fail('DEVELOPMENT_SOURCE_INVALID');
  if(basis.kind==='owner-request')return {version:1,kind:'owner-request',sources:checkedSources(factory,id,basis.sources)};
  if(basis.kind==='agent-proposal'&&Array.isArray(basis.sources)&&basis.sources.length===0)return {version:1,kind:'agent-proposal',sources:[],...(basis.matter?{matter:checkedMatter(factory,id,basis.matter)}:{})};
  fail('DEVELOPMENT_SOURCE_INVALID');
}

// Candidates come only from this assembled request, never an implicit latest
// message lookup. The model chooses IDs; the kernel supplies exact source text.
export function developmentRequirementContext(agent,data){
  const ids=new Set((data.ownerEvidence??[]).map(row=>row.id));
  for(const row of [...(data.recent??[]),...(data.history??[]),...(data.input??[])])if(row.role==='user')ids.add(row.id);
  for(const memory of data.domain?.memories??[])for(const id of memory.refs??[])ids.add(id);
  for(const goal of data.domain?.goals??[])for(const id of goal.refs??[])ids.add(id);
  for(const overview of data.domain?.eventOverviews??[])for(const id of overview.sourceIds??[])ids.add(id);
  const sources=[];
  for(const id of ids){try{const source=ownerSource(agent.factory,agent.id,id);if(sources.reduce((n,row)=>n+Buffer.byteLength(row.text),0)+Buffer.byteLength(source.text)<=requirementLimits.totalBytes)sources.push(source);}catch{/* Unavailable or private evidence is not offered. */}if(sources.length===requirementLimits.sources)break;}
  const matters=[];
  for(const ref of data.cognition?.matters??[]){try{matters.push(checkedMatter(agent.factory,agent.id,ref));}catch{}}
  return {sources,matters,meaning:'原文由内核读取。主人来源按所给ID选择；保留格式、大小写、字段和失败条件。没有对应原话时明确选择agent-proposal，不声称是主人需求。这些来源本身不批准开发或安装。'};
}
function selectionBasis(factory,id,taskId){
  const row=factory.journal.db.prepare("SELECT request FROM attempt WHERE agent=? AND state='selected' AND json_extract(request,'$.lane')='selection' AND json_extract(request,'$.taskId')=? ORDER BY started DESC,rowid DESC LIMIT 1").get(id,taskId);
  if(!row)fail('DEVELOPMENT_SOURCE_NOT_VISIBLE');
  const context=JSON.parse(row.request).context;
  return {sources:context?.developmentRequirementSources??[],matters:context?.developmentRequirementMatters??[]};
}
export function captureDevelopmentRequirements(factory,id,input,task){
  const offered=selectionBasis(factory,id,task.id);
  if(input.requirementKind==='owner-request'){
    const ids=input.ownerSourceIds;if(!Array.isArray(ids)||!ids.length||ids.some(id=>!offered.sources.some(row=>row.id===id)))fail('DEVELOPMENT_SOURCE_NOT_VISIBLE');
    return validateDevelopmentRequirements(factory,id,{version:1,kind:'owner-request',sources:ids.map(id=>offered.sources.find(row=>row.id===id))});
  }
  if(input.requirementKind==='agent-proposal'){
    if(input.ownerSourceIds?.length||!offered.matters.some(row=>row.id===input.matterId))fail('DEVELOPMENT_SOURCE_NOT_VISIBLE');
    return validateDevelopmentRequirements(factory,id,{version:1,kind:'agent-proposal',sources:[],matter:offered.matters.find(row=>row.id===input.matterId)});
  }
  fail('DEVELOPMENT_SOURCE_INVALID');
}

export function syncDevelopmentFeedback(agent,items){
  if(!Array.isArray(items)||items.length>8||items.some(row=>!plain(row)||!idOk(row.id)||!Number.isSafeInteger(row.revision)||row.revision<1||!plain(row.pendingFeedback)||!idOk(row.pendingFeedback.requestId)||typeof row.pendingFeedback.text!=='string'||row.pendingFeedback.text.length>requirementLimits.feedback)||Buffer.byteLength(JSON.stringify(items))>262144)fail('DEVELOPMENT_INPUT_INVALID');
  agent.factory.journal.put(agent.id,'pluginDevelopmentRevisions',items);
  if(agent.desired().desired==='running'){agent.wake=true;agent.pump();}
  return {synced:true};
}

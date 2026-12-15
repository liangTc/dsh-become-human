import {derivedBarrier} from './memory-barrier.mjs';
// Model-interpreted feedback affects outreach only after the reply has committed.

import {createHash} from 'node:crypto';
import {developmentInput} from './knowledge-signals.mjs';

const DAY=86400000,HOUR=3600000,KEY='learningEngagement';
export const learningEngagementPolicy=Object.freeze({version:4,maxOffers:64,maxRoutes:128,maxOwnerRows:512,maxOfferChars:120,retentionMs:90*DAY,responseWindowMs:24*HOUR,silentAfterMs:24*HOUR,silentCooldownMs:3*DAY,rejectionCooldownMs:7*DAY,decayMs:14*DAY});
const normalize=text=>String(text??'').normalize('NFKC').toLowerCase();
const safeId=value=>typeof value==='string'&&value.length>0&&value.length<=160;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const dispositions=new Set(['interested','declined','changed-topic']);

export function learningOfferFeedback(response,offers,input,admittedIds,readNoteIds){
  const feedback=response?.learningFeedback;
  if(!feedback||!dispositions.has(feedback.disposition)||typeof feedback.quote!=='string'||!feedback.quote.trim()||feedback.quote.length>300)return null;
  const offer=offers?.at(-1),owner=input?.find(row=>row.id===feedback.ownerSourceId&&row.role==='user');
  if(!offer||offer.messageId!==feedback.messageId||!owner||!admittedIds.includes(owner.id))return null;
  if(!owner.content?.some(part=>part.type==='text'&&part.text?.includes(feedback.quote)))return null;
  if(feedback.disposition==='interested'&&!readNoteIds.includes(offer.noteId))return null;
  return {noteId:offer.noteId,offerMessageId:offer.messageId,disposition:feedback.disposition,ownerSourceId:owner.id,ownerQuote:feedback.quote};
}

// This records a model-interpreted reference only after its reply commits.
// It changes bounded route attention, never a user preference or permission.
export function commitLearningFollowUp(journal,id,value){
  if(!value||!['noteId','ownerSourceId','assistantMessageId','sourceId'].every(k=>safeId(value[k]))||!Number.isSafeInteger(value.memoryVersion)||typeof value.sourceHash!=='string')return false;
  const origin=journal.value(id,'dialogue-origin:'+value.assistantMessageId,null);
  if(origin?.lane!=='foreground'||!Array.isArray(origin.inputIds)||!origin.inputIds.includes(value.ownerSourceId))return false;
  const now=Math.max(Date.now(),journal.value(id,'timeHighWater',0));
  const row=journal.db.prepare("SELECT n.source_id,m.version,m.refs,s.hash,s.root FROM learning_note n JOIN memory_record m ON m.agent=n.agent AND m.id=n.memory_id JOIN source_record s ON s.agent=n.agent AND s.id=n.source_id WHERE n.agent=? AND n.id=? AND n.status='active' AND m.status='active' AND (m.valid_to IS NULL OR m.valid_to>?) AND s.status='active'").get(id,value.noteId,now);
  if(!row||row.source_id!==value.sourceId||row.version!==value.memoryVersion||row.hash!==value.sourceHash||!JSON.parse(row.refs).includes(row.source_id)||journal.db.prepare('SELECT 1 FROM extraction_block WHERE agent=? AND source=?').get(id,row.root))return false;
  if(value.disposition!==undefined&&value.disposition!=='read'){
    if(!dispositions.has(value.disposition)||!safeId(value.offerMessageId)||typeof value.ownerQuote!=='string'||!value.ownerQuote.trim()||value.ownerQuote.length>300)return false;
    const offer=ledger(journal,id,now).offers.at(-1);
    if(offer?.messageId!==value.offerMessageId||offer.noteId!==value.noteId||offer.sourceId!==row.source_id)return false;
    const owner=journal.db.prepare("SELECT body FROM source_record WHERE agent=? AND id=? AND kind='user' AND status='active' AND root=id").get(id,value.ownerSourceId);
    if(!owner?.body.includes(value.ownerQuote)||journal.db.prepare('SELECT 1 FROM extraction_block WHERE agent=? AND source=?').get(id,value.ownerSourceId))return false;
  }
  journal.audit(id,'learning-follow-up-committed',{noteId:value.noteId,ownerSourceId:value.ownerSourceId,assistantMessageId:value.assistantMessageId,sourceId:value.sourceId,sourceHash:value.sourceHash,memoryVersion:value.memoryVersion,...(value.disposition?{disposition:value.disposition,offerMessageId:value.offerMessageId}:{}),scope:'model-interpreted-current-owner-reference',isUserPreference:false});return true;
}

// A route groups exact normalized subjects. Model judgment about a user's
// response to one offer must never be assigned through similarity of words.
export function learningRoute(text){
  const subject=normalize(text).trim().replace(/\s+/gu,' ');
  return {key:createHash('sha256').update(subject).digest('hex').slice(0,24),empty:!subject};
}

function ledger(journal,id,now){
  const stored=journal.value(id,KEY,null),offers=Array.isArray(stored?.offers)?stored.offers:[],routes=Array.isArray(stored?.routes)?stored.routes:[];
  return {offers:offers.filter(row=>row&&safeId(row.messageId)&&safeId(row.noteId)&&safeId(row.sourceId)&&Number.isSafeInteger(row.at)&&row.at<=now&&now-row.at<learningEngagementPolicy.retentionMs).sort((a,b)=>a.at-b.at||a.messageId.localeCompare(b.messageId)).slice(-learningEngagementPolicy.maxOffers),routes:routes.filter(row=>row&&/^[a-f0-9]{24}$/u.test(row.key??'')&&Number.isSafeInteger(row.lastOfferedAt)&&row.lastOfferedAt<=now&&now-row.lastOfferedAt<learningEngagementPolicy.retentionMs).sort((a,b)=>a.lastOfferedAt-b.lastOfferedAt).slice(-learningEngagementPolicy.maxRoutes)};
}

function usable(domain,id,sourceId){return sourceId==='initial'||safeId(sourceId)&&typeof domain?.sourceUsable==='function'&&domain.sourceUsable(id,sourceId);}
function noteMaterial(journal,domain,id,offer,now){
  if(!usable(domain,id,offer.sourceId)||!usable(domain,id,offer.ownerAnchor))return null;
  // Read canonical material only after its provenance remains usable. A
  // withdrawn/corrected note must not survive through a metadata text copy.
  const row=journal.db.prepare("SELECT n.data,n.feedback,m.refs,m.version,s.hash FROM learning_note n JOIN memory_record m ON m.agent=n.agent AND m.id=n.memory_id JOIN source_record s ON s.agent=n.agent AND s.id=n.source_id WHERE n.agent=? AND n.id=? AND n.source_id=? AND n.status='active' AND m.status='active' AND (m.valid_to IS NULL OR m.valid_to>?) AND s.status='active'").get(id,offer.noteId,offer.sourceId,now);
  if(!row)return null;
  let data,refs,feedback;try{data=JSON.parse(row.data);refs=JSON.parse(row.refs);feedback=row.feedback?JSON.parse(row.feedback):null;}catch{return null;}
  if(!data||data.developmentOnly||!Array.isArray(refs)||!refs.includes(offer.sourceId)||!refs.every(ref=>usable(domain,id,ref)&&journal.db.prepare("SELECT 1 FROM source_record WHERE agent=? AND id=? AND status='active'").get(id,ref)))return null;
  if(developmentInput(feedback?.comment)||developmentInput(data.ownerRevision?.summary))return null;
  if(safeId(data.taskId)){
    const task=journal.db.prepare('SELECT checkpoint FROM autonomy_task WHERE agent=? AND id=?').get(id,data.taskId);
    let checkpoint;try{checkpoint=JSON.parse(task?.checkpoint??'null');}catch{return null;}
    if(developmentInput(checkpoint?.plan?.question??'')||developmentInput(checkpoint?.candidate?.question??'')||developmentInput(checkpoint?.correction?.comment))return null;
    const goalId=typeof checkpoint?.goal==='string'?checkpoint.goal:checkpoint?.goal?.id;
    if(safeId(goalId)){
      const goal=journal.db.prepare('SELECT description,refs FROM goal_record WHERE agent=? AND id=?').get(id,goalId);
      if(!goal)return null;
      let goalRefs;try{goalRefs=JSON.parse(goal.refs);}catch{return null;}
      if(!Array.isArray(goalRefs)||!goalRefs.every(ref=>usable(domain,id,ref)))return null;
      if(developmentInput(goal.description))return null;
    }
  }
  const question=String(data.researchQuestion??''),title=String(data.title??'');
  if(developmentInput(question)||developmentInput(title))return null;
  const route={...learningRoute(question+' '+title),aliases:[question,title].filter(Boolean).map(value=>learningRoute(value).key)};
  return {question,title,route,memoryVersion:row.version,sourceHash:row.hash};
}

function ownerRows(journal,domain,id,since,now){
  if(typeof domain?.sourceUsable!=='function')return {rows:[],coverageSince:now};
  const raw=journal.db.prepare("SELECT event_key,text,created FROM outbox WHERE agent=? AND kind='user' AND event_key LIKE 'user:%' AND created>=? AND created<=? ORDER BY created DESC,seq DESC LIMIT ?").all(id,since,now,learningEngagementPolicy.maxOwnerRows).reverse();
  const resolved=new Map();
  const references=journal.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit'").get()?journal.db.prepare("SELECT data FROM audit WHERE agent=? AND kind='learning-follow-up-committed' ORDER BY seq DESC LIMIT ?").all(id,learningEngagementPolicy.maxOwnerRows):[];
  for(const row of references){let ref;try{ref=JSON.parse(row.data);}catch{continue;}const origin=journal.value(id,'dialogue-origin:'+ref.assistantMessageId,null);
    if(!Number.isSafeInteger(ref.time)||ref.time<since||ref.time>now||origin?.lane!=='foreground'||!origin.inputIds?.includes(ref.ownerSourceId)||!usable(domain,id,ref.sourceId)||!journal.db.prepare("SELECT 1 FROM outbox WHERE agent=? AND kind='assistant' AND event_key=?").get(id,'assistant:'+ref.assistantMessageId))continue;
    const feedback=resolved.get(ref.ownerSourceId)??new Map();
    if(!feedback.has(ref.noteId))feedback.set(ref.noteId,ref);
    resolved.set(ref.ownerSourceId,feedback);
  }
  return {rows:raw.filter(row=>usable(domain,id,row.event_key.slice(5))&&!developmentInput(row.text)).map(row=>({sourceId:row.event_key.slice(5),at:row.created,feedback:resolved.get(row.event_key.slice(5))})),coverageSince:raw.length===learningEngagementPolicy.maxOwnerRows?raw[0].created:since};
}

function evaluatedOffer(offer,replies,nextAt,now,coverageSince){
  const repliesToOffer=replies.filter(row=>row.at>offer.at&&row.at<nextAt);
  // Ambient conversation can only weakly count in the initial response window.
  // An explicitly attributed, published response can reopen its exact subject later.
  const later=repliesToOffer.filter(row=>row.at-offer.at<=learningEngagementPolicy.responseWindowMs);
  const confirmed=repliesToOffer.flatMap(row=>{
    const ref=row.feedback?.get(offer.noteId);
    if(!ref||ref.sourceId!==offer.sourceId||ref.sourceHash!==offer.sourceHash||ref.memoryVersion!==offer.memoryVersion||ref.offerMessageId&&ref.offerMessageId!==offer.messageId)return [];
    const kind=ref.disposition??'interested'; // Pre-v4 committed note reference.
    return dispositions.has(kind)?[{row,kind}]:[];
  });
  const last=confirmed.at(-1);
  const status=last?.kind??(later.length?'owner-replied-elsewhere':coverageSince>offer.at?'unobserved-window':now-offer.at>=learningEngagementPolicy.silentAfterMs?'no-follow-up':'awaiting-owner-interest'),responseAt=last?.row.at??later.at(-1)?.at??offer.at;

  const penalty=status==='declined'?-.5:['changed-topic','owner-replied-elsewhere'].includes(status)?-.2:status==='no-follow-up'?-.15:status==='interested'?.3:0;
  const effect=penalty*Math.max(0,1-(now-responseAt)/learningEngagementPolicy.decayMs);
  const cooldownUntil=status==='interested'?null:status==='declined'?responseAt+learningEngagementPolicy.rejectionCooldownMs:['changed-topic','owner-replied-elsewhere'].includes(status)?responseAt+learningEngagementPolicy.silentCooldownMs:offer.at+(status==='no-follow-up'?learningEngagementPolicy.silentCooldownMs:learningEngagementPolicy.silentAfterMs);
  const {memoryVersion,sourceHash,...publicOffer}=offer;
  const modelReference=!!last;
  return {...publicOffer,status,responseSourceId:last?.row.sourceId??later.at(-1)?.sourceId??null,interestedSourceId:status==='interested'?last.row.sourceId:null,responseAt:last?.row.at??later.at(-1)?.at??null,weight:clamp(1+effect,.25,1.5),cooldownUntil:cooldownUntil>now?cooldownUntil:null,reason:status,evidenceKind:modelReference?'model-interpreted-owner-reference':['no-follow-up','owner-replied-elsewhere'].includes(status)?'weak-attention-signal':status==='unobserved-window'?'insufficient-observation':status==='awaiting-owner-interest'?'pending':'explicit-owner-response',semanticVerified:false,isUserPreference:false};
}

function publishedOffer(journal,domain,id,offer,barrier,now){
  if(!offer||offer.at<=barrier)return null;
  const material=noteMaterial(journal,domain,id,offer,now);if(!material||material.route.empty)return null;
  const body=journal.db.prepare("SELECT text FROM outbox WHERE agent=? AND kind='assistant' AND event_key=?").get(id,'assistant:'+offer.messageId)?.text;
  if(typeof body!=='string'||developmentInput(body))return null;
  return {...offer,route:material.route,memoryVersion:material.memoryVersion,sourceHash:material.sourceHash,question:material.question.slice(0,160),title:material.title.slice(0,100),text:Array.from(body).slice(0,learningEngagementPolicy.maxOfferChars).join('')};
}

// Ordinary dialogue needs only the latest current invitation, without scoring
// weeks of activity or falling back to an older one when a source is withdrawn.
export function currentLearningOffer(journal,domain,id,now=Date.now()){
  const offer=ledger(journal,id,now).offers.at(-1);
  const row=publishedOffer(journal,domain,id,offer,derivedBarrier(journal,id),now);
  return row&&{messageId:row.messageId,noteId:row.noteId,title:row.title,text:row.text,offeredAt:row.at};
}

export function learningEngagementSnapshot(journal,domain,id,now=Date.now()){
  const stored=ledger(journal,id,now),barrier=derivedBarrier(journal,id);
  const valid=stored.offers.map(offer=>publishedOffer(journal,domain,id,offer,barrier,now)).filter(Boolean);
  const replyWindow=valid.length?ownerRows(journal,domain,id,valid[0].at,now):{rows:[],coverageSince:now},evaluated=valid.map(offer=>{
    // Use the next row in the stable ledger order, including equal timestamps,
    // so a single reply cannot be credited to several same-millisecond offers.
    // An invalidated later offer still closes the older response window without
    // recalling its body.
    const storedIndex=stored.offers.findIndex(row=>row.messageId===offer.messageId),nextAt=stored.offers[storedIndex+1]?.at??Infinity;
    return evaluatedOffer(offer,replyWindow.rows,nextAt,now,replyWindow.coverageSince);
  });
  const groups=new Map();
  for(const offer of evaluated){const group=groups.get(offer.route.key)??[];group.push(offer);groups.set(offer.route.key,group);}
  const routes=[...groups].map(([key,offers])=>{
    const last=offers.at(-1),recent=offers.slice(-3),lastInterest=recent.findLast(row=>row.status==='interested');
    // A later explicit interest restores the route immediately; past silence
    // or a refusal is not a permanent personal characteristic.
    const selected=lastInterest&&lastInterest.at>=last.at?[lastInterest]:recent;
    return {key,aliases:[...new Set(offers.flatMap(o=>o.route.aliases))],exactSubject:true,weight:clamp(1+selected.reduce((sum,row)=>sum+row.weight-1,0),.25,1.5),cooldownUntil:last.cooldownUntil,reason:last.status,lastOfferedAt:last.at,offers:offers.length,responseSourceId:last.responseSourceId,interestedSourceId:last.interestedSourceId,isUserPreference:false};
  }).sort((a,b)=>b.lastOfferedAt-a.lastOfferedAt).slice(0,learningEngagementPolicy.maxRoutes);
  return {version:learningEngagementPolicy.version,method:'committed-offer-feedback',routes,offers:evaluated,latestOffer:evaluated.at(-1)??null,retainedContactCount:stored.offers.length,limitations:['Silence is weak attention evidence, never dislike or a durable user preference.','Model-selected current note references are source checked, not semantically verified owner preferences.','Unclassified replies do not authorize a lesson.','Explicit owner requests and active goals should bypass autonomous route ranking.']};
}

// Invoke only when the assistant response has durably committed. This helper
// does not publish, open transactions, call models, or write a preference.
export function commitLearningOffer(journal,id,offer){
  if(!offer||!safeId(offer.messageId)||!safeId(offer.noteId)||!safeId(offer.sourceId)||!Number.isSafeInteger(offer.at)||!(offer.ownerAnchor==='initial'||safeId(offer.ownerAnchor)))return {committed:false,reason:'invalid-offer'};
  const text=String(offer.text??''),question=String(offer.question??''),route=learningRoute(offer.routeText??question);
  if(!text.trim()||Array.from(text).length>learningEngagementPolicy.maxOfferChars||route.empty||developmentInput(text)||developmentInput(question)||developmentInput(offer.routeText??''))return {committed:false,reason:'not-a-real-short-learning-offer'};
  const current=ledger(journal,id,Math.max(Date.now(),offer.at)),existing=current.offers.find(row=>row.messageId===offer.messageId);
  if(existing)return {committed:false,reason:'already-committed',key:existing.routeKey};
  // Old crash replay must not evict recent offers or move a route backwards
  // once the bounded ledger has discarded its original identity.
  if(current.offers.length>=learningEngagementPolicy.maxOffers&&offer.at<=current.offers[0].at)return {committed:false,reason:'outside-retained-window',key:route.key};
  const previousRoute=current.routes.find(item=>item.key===route.key);
  const row={messageId:offer.messageId,noteId:offer.noteId,sourceId:offer.sourceId,ownerAnchor:offer.ownerAnchor,at:offer.at,routeKey:route.key};
  journal.put(id,KEY,{version:learningEngagementPolicy.version,offers:[...current.offers,row].sort((a,b)=>a.at-b.at||a.messageId.localeCompare(b.messageId)).slice(-learningEngagementPolicy.maxOffers),routes:[...current.routes.filter(item=>item.key!==route.key),{key:route.key,lastOfferedAt:Math.max(previousRoute?.lastOfferedAt??0,offer.at)}].sort((a,b)=>a.lastOfferedAt-b.lastOfferedAt).slice(-learningEngagementPolicy.maxRoutes)});
  return {committed:true,key:route.key};
}

// Contact silence is an outreach signal, not a change to the Agent's own
// curiosity. Explicit rejection can still reduce investment in that route.
export function studyDisposition(journal,domain,id,text,now=Date.now()){
  const route=routeDisposition(journal,domain,id,text,now);
  return {...route,weight:route.reason==='declined'?Math.min(1,route.weight):1,scope:'private-study-allocation',outreachWeight:route.weight};
}
export function routeDisposition(journal,domain,id,text,now=Date.now()){
  const candidate=learningRoute(text),snapshot=learningEngagementSnapshot(journal,domain,id,now),matches=snapshot.routes.filter(row=>!candidate.empty&&(row.key===candidate.key||row.aliases.includes(candidate.key)));
  const exact=matches.find(row=>row.key===candidate.key),selected=exact??(matches.length===1?matches[0]:null);
  if(selected)return {...selected,key:candidate.key,matchedKey:selected.key,known:true,exactSubject:true};
  // An opaque exact key permits short contact cooldowns after source removal,
  // without reviving its text, interest inference, or learning weight.
  const prior=ledger(journal,id,now).routes.find(row=>row.key===candidate.key),cooldownUntil=prior&&prior.lastOfferedAt+DAY>now?prior.lastOfferedAt+DAY:null;
  return {key:candidate.key,known:!!prior,weight:1,cooldownUntil,reason:prior?'contact-metadata-only':matches.length>1?'ambiguous-topic-match':'new-or-unmatched-route',exactSubject:true,isUserPreference:false};
}

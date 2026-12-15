import {createHash} from 'node:crypto';
import {derivedBarrier} from './memory-barrier.mjs';
import {developmentInput} from './knowledge-signals.mjs';
import {structured} from './learning.mjs';
import {admittedOwnerSource} from './domain.mjs';

const DAY=86400000;
export const topicMemoryPolicy=Object.freeze({version:2,maxRecords:256,retentionMs:180*DAY});
const closingForms=new Set(['standalone','open-invitation','offers-options']);
export const knownClosing=value=>closingForms.has(value)?value:undefined;
export const contactOpeningPolicy='question 是内部选题。交流有了值得说的内容，说完就可以停；想听对方谈一个具体问题时也可以问。不要为了给对方留接口，又让对方在你列出的选项中表态。social.topicMemory 的 question 是原计划；closing 是对已发表正文的描述，standalone 表示话说到这里就完整了，open-invitation 表示邀对方接话，offers-options 表示请对方做选择。旧记录有时没有 closing，可结合 recent 中仍可见的原话判断。留意这几次都是怎样开的口，按这一次的用意自然变化。自己的话和随后有主人来信，均不能证明主人答了某题或喜欢某个选项。';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
export function learningBasis(note){
  if(!note||note.sourceValid===false)return null;
  const source=note.data?.source;
  if(!source?.url||!source.digest)return null;
  let url;
  try{
    url=new URL(source.url);
    if(!['https:','http:'].includes(url.protocol))return null;
    url.hash='';for(const key of [...url.searchParams.keys()])if(/^utm_|^(?:gclid|fbclid)$/iu.test(key))url.searchParams.delete(key);
    url.searchParams.sort();
  }catch{return null;}
  const quotes=[...new Set((note.data.claims??[]).map(row=>plain(row.quote)).filter(Boolean))].sort();
  if(!quotes.length)return null;
  return {kind:'material',source:digest(url.href),version:digest(source.digest),information:digest(quotes)};
}
export function contactBasis(agent,task,receipts,ids){
  const accepted=new Set(ids);
  const basis=[];
  for(const row of receipts){
    if(!accepted.has(row.id))continue;
    if(['read-source-excerpt','saved-learning-note'].includes(row.kind)){
      const proof=learningBasis(agent.factory.autonomy.note(agent.id,row.id));if(proof)basis.push(proof);
    }else if(['owner-speech','saved-report'].includes(row.kind)){
      basis.push({kind:row.kind,source:digest([row.kind,row.id]),information:digest([row.at,row.kind==='owner-speech'?row.text:row.id])});
    }
  }
  return basis.slice(0,12);
}
// Only the durable contact ledger counts. A changed question/title, query
// tracker or new note id is not evidence of a new finding.
export function alreadyShared(journal,id,basis,now=Date.now(),cooldownMs=14400000){
  if(!basis?.length)return false;
  const contacts=journal.value(id,'socialContacts',[]);
  return basis.every(item=>{
    const latest=item.kind==='material'?journal.value(id,'lastSharedMaterial:'+item.source,null):null;
    if(latest&&(latest.version===item.version||latest.information===item.information))return true;
    return contacts.some(row=>row.at<=now&&now-row.at<(item.kind==='material'?topicMemoryPolicy.retentionMs:cooldownMs)&&row.basis?.some(old=>old.source===item.source&&
      (old.information===item.information||item.version&&item.version===old.version)));
  });
}
export function materialAlreadyShared(journal,id,note,now){
  const proof=learningBasis(note);
  return proof?alreadyShared(journal,id,[proof],now):false;
}

const usable=(domain,id,ref)=>ref==='initial'||typeof ref==='string'&&!!domain?.sourceUsable(id,ref);

// Missing references in a legacy contact are unknown. The executor receipt can
// establish them without reconstructing private dialogue from nearby messages.
export function contactOwnerSourcesUsable(journal,domain,id,row,attemptId){
  if(!usable(domain,id,row.ownerAnchor)||(row.ownerAnchor!=='initial'&&domain?.sourceIsDevelopmentTest?.(id,row.ownerAnchor)))return false;
  let refs=row.ownerSourceIds;
  if(refs===undefined){
    attemptId??=journal.value(id,'dialogue-origin:'+row.messageId,null)?.attemptId;
    if(!attemptId)return false;
    const prior=journal.db.prepare('SELECT response_text FROM attempt WHERE agent=? AND id=?').get(id,attemptId);
    try{refs=structured(prior?.response_text).ownerSourceIds;}catch{return false;}
  }
  return Array.isArray(refs)&&refs.every(ref=>typeof ref==='string'&&admittedOwnerSource(journal,domain,id,ref));
}

function storedRecords(journal,id,now){
  const saved=journal.value(id,'socialTopicMemory',null),rows=new Map();
  // Read old ledgers too. Version 1 fingerprints were a derived index,
  // not evidence that the owner answered or consented to a topic.
  for(const row of [...(Array.isArray(saved?.records)?saved.records:[]),...journal.value(id,'socialContacts',[])]){
    if(!row||typeof row.messageId!=='string'||!Number.isSafeInteger(row.at)||row.at>now||now-row.at>=topicMemoryPolicy.retentionMs)continue;
    if(!['chat','care'].includes(row.kind)||developmentInput(row.question))continue;
    const {messageId,taskId,kind,topicKey,ownerAnchor,at}=row;
    const closing=knownClosing(row.closing);
    rows.set(messageId,{messageId,taskId,kind,topicKey,ownerAnchor,at,question:String(row.question??'').slice(0,240),...(closing?{closing}:{}),...(Array.isArray(row.ownerSourceIds)?{ownerSourceIds:row.ownerSourceIds}:{})});
  }
  return [...rows.values()].sort((a,b)=>a.at-b.at).slice(-topicMemoryPolicy.maxRecords);
}

export function topicMemorySnapshot(journal,domain,id,now=Date.now()){
  const barrier=derivedBarrier(journal,id);
  const records=storedRecords(journal,id,now).filter(row=>row.at>barrier&&usable(domain,id,row.ownerAnchor));
  const topics=records.slice(-6).reverse();
  let latestOwnerAt=null;
  if(topics.length){
    const owners=journal.db.prepare("SELECT event_key,text,created FROM outbox WHERE agent=? AND kind='user' AND event_key LIKE 'user:%' AND created>? AND created<=? ORDER BY created DESC,seq DESC LIMIT 256").iterate(id,topics.at(-1).at,now);
    for(const row of owners){
      const sourceId=row.event_key.slice(5);
      if(usable(domain,id,sourceId)&&!domain?.sourceIsDevelopmentTest?.(id,sourceId)&&!developmentInput(row.text)){
        latestOwnerAt=row.created;
        break;
      }
    }
  }
  return {method:'contact-chronology',records:records.length,topics:topics.map(row=>({
    messageId:row.messageId,at:row.at,...(contactOwnerSourcesUsable(journal,domain,id,row)?{question:row.question.slice(0,100),topicKey:row.topicKey,...(row.closing?{closing:row.closing}:{})}:{}),
    status:latestOwnerAt>row.at?'later-owner-message':'no-later-visible-owner-message'
  }))};
}

// Called inside the durable response transaction, after the contact is recorded.
export function commitTopicMemory(journal,id,contact){
  if(developmentInput(contact.question))return;
  for(const item of contact.basis??[])if(item.kind==='material'&&/^[a-f0-9]{64}$/u.test(item.source)){
    const key='lastSharedMaterial:'+item.source,last=journal.value(id,key,null);
    if(!last||last.at<contact.at)journal.put(id,key,{at:contact.at,version:item.version,information:item.information});
  }
  if(!['chat','care'].includes(contact.kind))return;
  const saved=journal.value(id,'socialTopicMemory',null);
  if(saved?.version===topicMemoryPolicy.version&&saved.records.some(row=>row.messageId===contact.messageId))return;
  const latestAt=Math.max(contact.at,...(saved?.records??[]).map(row=>row.at),...journal.value(id,'socialContacts',[]).map(row=>row.at));
  journal.put(id,'socialTopicMemory',{version:topicMemoryPolicy.version,records:storedRecords(journal,id,latestAt)});
}

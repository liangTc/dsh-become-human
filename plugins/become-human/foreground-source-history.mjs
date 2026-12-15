import {derivedBarrier} from './memory-barrier.mjs';
import {createHash} from 'node:crypto';
import {researchUrl} from './learning.mjs';

const DAY=86400000,MAX_JOBS=64,MAX_AUDITS=32,MAX_OWNERS=6;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const safeId=value=>typeof value==='string'&&value.length>0&&value.length<=160;
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/iu.test(value);
const compact=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const json=(text,limit)=>{if(typeof text!=='string'||Buffer.byteLength(text)>limit)throw new Error('INVALID_HISTORY_JSON');return JSON.parse(text);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const none=reason=>({materials:[],mode:'none',reason});
const ambiguous=reason=>({materials:[],mode:'ambiguous',reason});
const ids=(value,max)=>Array.isArray(value)&&value.length>0&&value.length<=max&&value.every(safeId)&&new Set(value).size===value.length;
/**
 * Resolve already observed public-page material for a current owner turn.
 * No old assistant prose is used as evidence, and no data is written. Explicit
 * URLs deliberately require the current capability loop to read them again.
 */
export function foregroundSourceHistory(agent,{ownerText,admittedIds,title,now=Date.now()}={}){
  if(!safeId(agent?.id)||typeof ownerText!=='string'||!ownerText.trim()||ownerText.length>16000||!ids(admittedIds,MAX_OWNERS)||!Number.isSafeInteger(now)||now<0)return none('invalid-history-request');
  if(/[a-z][a-z0-9+.-]*:\/\//iu.test(ownerText))return none('explicit-url-needs-current-read');
  if(title!==undefined&&(typeof title!=='string'||!title.trim()||title.length>512))return none('invalid-title');
  const journal=agent.factory?.journal,db=journal?.db,domain=agent.factory?.domain,id=agent.id;
  if(!db?.prepare)return none('history-unavailable');
  try{
    journal.assertAdmitted?.(id);
    if(db.prepare('SELECT 1 FROM retirement WHERE id=?').get(id))return none('session-retired');
    // The existing forgetting barrier also covers an earlier URL-bearing
    // bubble in a batched owner turn when its last bubble is still active.
    const barrier=typeof journal.value==='function'?derivedBarrier(journal,id):0;
    if(!Number.isSafeInteger(barrier)||barrier<0||barrier>now)return none('invalid-memory-barrier');
    const since=Math.max(0,now-DAY,barrier+1);
    const usable=sourceId=>{
      if(!safeId(sourceId))return false;
      if(typeof domain?.sourceUsable==='function')return domain.sourceUsable(id,sourceId)===true;
      const row=db.prepare('SELECT root,status FROM source_record WHERE agent=? AND id=?').get(id,sourceId);
      return !!row&&row.status==='active'&&!db.prepare('SELECT 1 FROM extraction_block WHERE agent=? AND source=?').get(id,row.root);
    };
    const owners=db.prepare("SELECT seq,event_key,created FROM outbox WHERE agent=? AND kind='user' AND created>=? AND created<=? ORDER BY seq DESC LIMIT ?").all(id,since,now,MAX_OWNERS).map(row=>({...row,ownerId:typeof row.event_key==='string'&&row.event_key.startsWith('user:')?row.event_key.slice(5):null}));
    if(owners.some(row=>!Number.isSafeInteger(row.seq)||!Number.isSafeInteger(row.created)||row.created<since||row.created>now||!safeId(row.ownerId)))return none('owner-history-boundary-unavailable');
    const current=owners.filter(row=>admittedIds.includes(row.ownerId));
    if(current.length!==admittedIds.length||current.some(row=>!usable(row.ownerId)))return none('current-owner-source-unavailable');
    const first=current.reduce((a,b)=>a.seq<b.seq?a:b),previous=owners.find(row=>row.seq<first.seq);
    const rows=db.prepare("SELECT j.id,j.tool,CASE WHEN length(j.input)<=16384 THEN j.input END AS input,CASE WHEN length(j.result)<=131072 THEN j.result END AS result,j.created,j.updated,CASE WHEN length(m.snapshot)<=32768 THEN m.snapshot END AS snapshot,CASE WHEN length(m.prepared)<=131072 THEN m.prepared END AS prepared,m.policy_revision,m.digest,m.task_id FROM human_tool_job j JOIN human_capability_job m ON m.id=j.id AND m.agent=j.agent WHERE j.agent=? AND length(j.id)<=160 AND j.status='completed' AND j.tool IN ('read-public-page','compare-public-page','mcp-read-public-page') AND m.origin='owner' AND length(m.task_id)<=64 AND length(m.digest)=64 AND m.task_id GLOB 'foreground:[0-9]*' AND j.created>=? AND j.updated>=j.created AND j.updated<=? ORDER BY j.updated DESC,j.id DESC LIMIT ?").all(id,since,first.created,MAX_JOBS);
    const all=[],latestByUrl=new Map();
    for(const row of rows){
      const input=json(row.input,16384),result=json(row.result,131072),snapshot=json(row.snapshot,32768),prepared=row.prepared===null?null:json(row.prepared,131072);
      if(!Number.isSafeInteger(row.created)||!Number.isSafeInteger(row.updated)||row.created<since||row.updated<row.created||row.updated>first.created||!Number.isSafeInteger(row.policy_revision)||row.policy_revision<0||!/^foreground:\d{1,13}$/u.test(row.task_id)||!plain(input)||!plain(result)||!plain(snapshot)||snapshot.id!==row.tool||snapshot.effect!=='read'||snapshot.scope!=='public-web'||!hex(row.digest)||row.digest!==hash({tool:row.tool,input,snapshot,prepared,policyRevision:row.policy_revision}))continue;
      if(result.truncated===true||result.sourceValid===false||typeof result.title!=='string'||!result.title.trim()||result.title.length>512||typeof result.excerpt!=='string'||!result.excerpt.trim()||result.excerpt.length>32768||!hex(result.digest)||typeof result.partial!=='boolean')continue;
      if(result.fetchedAt!==undefined&&(!Number.isSafeInteger(result.fetchedAt)||result.fetchedAt<since||result.fetchedAt>now))continue;
      let url;try{researchUrl(input.url);url=researchUrl(result.url);}catch{continue;}
      const sourceOwner=db.prepare("SELECT seq,event_key,created FROM outbox WHERE agent=? AND kind='user' AND created<=? ORDER BY created DESC,seq DESC LIMIT 1").get(id,row.created),sourceOwnerId=sourceOwner?.event_key?.startsWith('user:')?sourceOwner.event_key.slice(5):null;
      if(!sourceOwner||sourceOwner.created<=barrier||!usable(sourceOwnerId)||admittedIds.includes(sourceOwnerId))continue;
      const material={jobId:row.id,url,title:result.title,digest:result.digest,excerpt:result.excerpt,partial:result.partial,reused:true,ownerId:sourceOwnerId,ownerAt:sourceOwner.created},entry={material,created:row.created,updated:row.updated,ownerId:sourceOwnerId};
      all.push(entry);if(!latestByUrl.has(url))latestByUrl.set(url,entry);
    }
    if(title!==undefined){
      const name=compact(title);
      if(!name)return none('invalid-title');
      const offered=[...latestByUrl.values()];
      const exact=offered.filter(entry=>compact(entry.material.title)===name);
      const matches=exact.length?exact:offered.filter(entry=>entry.material.title.split(/[|_—–]/u).some(part=>compact(part)===name));
      if(matches.length===1)return {materials:[matches[0].material],mode:'named'};
      return matches.length?ambiguous('multiple-named-sources'):none('named-source-not-found');
    }
    // A substantive question may still explicitly point at the unique page
    // in the preceding committed turn. Binding the page does not prove that
    // its observed excerpt supports the question; the selector checks that.
    if(!previous||!usable(previous.ownerId))return ambiguous('previous-owner-source-unavailable');
    const replies=db.prepare("SELECT seq,event_key,created FROM outbox WHERE agent=? AND kind='assistant' AND seq>? AND seq<? AND created>=? AND created<=? ORDER BY seq DESC LIMIT 2").all(id,previous.seq,first.seq,previous.created,first.created);
    if(replies.length!==1)return ambiguous('previous-source-reply-not-unique');
    const reply=replies[0],audits=db.prepare("SELECT seq,CASE WHEN length(data)<=16384 THEN data END AS data FROM audit WHERE agent=? AND kind='foreground-source-rendered' ORDER BY seq DESC LIMIT ?").all(id,MAX_AUDITS),rendered=[];
    for(const row of audits){
      const data=json(row.data,16384);
      if(!plain(data)||!Number.isSafeInteger(data.time)||data.time<since||data.time<previous.created||data.time>reply.created)continue;
      if(!ids(data.ownerMessageIds,MAX_OWNERS))return none('render-owner-source-unavailable');
      if(!data.ownerMessageIds.includes(previous.ownerId))continue;
      const valid=data.ownerMessageIds.every(ownerId=>!admittedIds.includes(ownerId)&&usable(ownerId))&&ids(data.jobIds,MAX_JOBS)&&hex(data.catalogHash),entries=valid?data.jobIds.map(jobId=>all.find(entry=>entry.material.jobId===jobId)):[];
      rendered.push({time:data.time,seq:row.seq,valid:valid&&entries.every(entry=>entry&&entry.updated<=data.time),entries});
    }
    rendered.sort((a,b)=>b.time-a.time||b.seq-a.seq);
    if(rendered[0]&&!rendered[0].valid)return ambiguous('rendered-source-unavailable');
    const visible=rendered[0]?.entries??all.filter(entry=>entry.ownerId===previous.ownerId&&entry.created>=previous.created&&entry.updated<=reply.created);
    const visibleByUrl=new Map();for(const entry of visible)if(!visibleByUrl.has(entry.material.url))visibleByUrl.set(entry.material.url,entry);
    if(!visibleByUrl.size&&!rendered.length){
      const messageId=reply.event_key?.replace(/^assistant:/u,'');
      const origin=messageId&&journal.value?.(id,'dialogue-origin:'+messageId,null);
      if(origin?.lane==='foreground'&&Number.isSafeInteger(origin.turn)&&ids(origin.inputIds,MAX_OWNERS)&&origin.inputIds.includes(previous.ownerId)&&origin.inputIds.every(usable)){
        const tools=db.prepare("SELECT DISTINCT j.tool,json_extract(m.snapshot,'$.scope') AS scope FROM human_tool_job j JOIN human_capability_job m ON m.id=j.id AND m.agent=j.agent WHERE j.agent=? AND m.task_id=? AND m.origin='owner' AND j.status='completed' AND j.created>=? AND j.updated<=? AND json_extract(m.snapshot,'$.effect')='read' AND json_extract(m.snapshot,'$.backend') IN ('custom-mcp-stdio','custom-mcp-http') LIMIT 2").all(id,'foreground:'+origin.turn,previous.created,reply.created);
        if(tools.length===1)return {mode:'tool',materials:[],tool:tools[0].tool,scope:tools[0].scope};
        if(tools.length>1)return ambiguous('multiple-previous-tools');
      }
    }
    if(visibleByUrl.size!==1)return ambiguous('previous-turn-has-no-unique-source');
    return {materials:[[...visibleByUrl.values()][0].material],mode:'deictic'};
  }catch{return none('history-boundary-unavailable');}
}

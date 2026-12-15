import {createHash,randomUUID} from 'node:crypto';

const invalid=code=>{throw Error(code??'INVALID_RECALL_FEEDBACK');};
const types=new Set(['wrong','missing','changed','different']);
const unique=ids=>[...new Set(ids.filter(id=>typeof id==='string'&&id.length>0&&id.length<=256))].slice(0,40);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The trace distinguishes candidates, material actually presented to the model,
// and optional, validated attribution in the published answer. Never infer use
// from a keyword overlap or from the existence of a search result.
export function commitRecallTrace(journal,agent,messageId,payload,request){
  const scope=request?.context,lookup=payload.lookupRefs??[];
  const retrieved=unique([...(scope?.retrievalHintOwnerSourceIds??[]),...(scope?.retrievedOwnerIds??[]),...lookup]);
  const presented=unique([...(scope?.retrievalHintOwnerSourceIds??[]),...(scope?.presentedOwnerIds??[]),...lookup]);
  const cited=unique((payload.dialogueCommit?.state?.attributions??[]).filter(a=>a.speaker==='user'&&presented.includes(a.messageId)&&a.span&&payload.data?.message?.content?.some(block=>block.text?.includes(a.span))).map(a=>a.messageId));
  if(!retrieved.length&&!presented.length)return;
  journal.put(agent,'recall-trace:'+messageId,{retrieved,presented,cited});
  journal.audit(agent,'recall-evidence',{messageId,retrieved:retrieved.length,presented:presented.length,explicitlyCited:cited.length});
}

// Feedback never becomes a new fact or a retrieval hint. Store identifiers and
// versions only, validate their current scope on every subsequent read.
export class RecallFeedback {
  constructor(domain){
    this.domain=domain;this.journal=domain.journal;this.db=domain.db;
    this.db.exec("CREATE TABLE IF NOT EXISTS recall_feedback(id TEXT PRIMARY KEY,agent TEXT NOT NULL,target TEXT NOT NULL,label TEXT NOT NULL,refs TEXT NOT NULL,created INTEGER NOT NULL,withdrawn INTEGER,signature TEXT NOT NULL);CREATE UNIQUE INDEX IF NOT EXISTS recall_feedback_active ON recall_feedback(agent,target,signature) WHERE withdrawn IS NULL");
  }
  source(agent,id){
    if(typeof id!=='string'||!id||id.length>256)return null;
    const row=this.db.prepare("SELECT s.id,s.occurred,s.body,s.hash,o.seq FROM source_record s JOIN outbox o ON o.agent=s.agent AND o.event_key='user:'||s.id AND o.kind='user' AND o.text=s.body WHERE s.agent=? AND s.id=? AND s.root=s.id AND s.namespace='real' AND s.kind='user' AND s.status='active' AND s.occurred>?").get(agent,id,this.journal.value(agent,'memoryContextBarrierAt',0));
    if(!row||digest(row.body)!==row.hash||!this.domain.sourceUsable(agent,id)||this.domain.sourceIsDevelopmentTest(agent,id))return null;
    return {id,at:row.occurred,seq:row.seq,text:row.body.slice(0,600),truncated:row.body.length>600};
  }
  target(agent,input){
    this.journal.assertAdmitted(agent);
    if(input.sessionId!==agent)invalid('STALE_SESSION');
    if(Number.isSafeInteger(input.messageSeq)&&input.messageSeq>0&&!input.memoryId){
      const row=this.db.prepare("SELECT event_key FROM outbox WHERE agent=? AND seq=? AND kind='assistant'").get(agent,input.messageSeq);
      if(!row?.event_key?.startsWith('assistant:'))invalid('RECALL_TARGET_UNAVAILABLE');
      const mid=row.event_key.slice(10);
      const origin=this.journal.value(agent,'dialogue-origin:'+mid,null);
      if(origin?.inputIds?.some(key=>this.domain.sourceIsDevelopmentTest(agent,key)))invalid('RECALL_TARGET_UNAVAILABLE');
      return {key:'answer:'+mid,trace:this.journal.value(agent,'recall-trace:'+mid,{})};
    }
    if(typeof input.memoryId!=='string'||input.messageSeq!==undefined||!Number.isSafeInteger(input.memoryVersion))invalid();
    const row=this.db.prepare("SELECT * FROM memory_record WHERE agent=? AND id=? AND version=? AND status='active' AND namespace='real' AND (valid_to IS NULL OR valid_to>?)").get(agent,input.memoryId,input.memoryVersion,this.domain.clock());
    if(!row||!this.domain.contextEvidenceUsable(agent,row))invalid('RECALL_TARGET_UNAVAILABLE');
    const ids=unique(JSON.parse(row.refs));
    return {key:'memory:'+row.id+':'+row.version,trace:{retrieved:ids,presented:[]}};
  }
  read(agent,input){
    const {key,trace}=this.target(agent,input);
    const query=(input.query??'');
    if(typeof query!=='string'||query.length>120)invalid();
    const before=input.before??Number.MAX_SAFE_INTEGER;
    if(!Number.isSafeInteger(before)||before<=0)invalid();
    const candidates=unique([...(trace.cited??[]),...(trace.presented??[]),...(trace.retrieved??[])]).map(id=>{
      const row=this.source(agent,id);
      return row?{...row,stage:trace.cited?.includes(id)?'cited':trace.presented?.includes(id)?'presented':'retrieved'}:null;
    }).filter(Boolean);
    const labels=[];
    for(const row of this.db.prepare('SELECT id,label,refs,created FROM recall_feedback WHERE agent=? AND target=? AND withdrawn IS NULL ORDER BY created DESC').all(agent,key)){
      const selected=JSON.parse(row.refs).map(id=>this.source(agent,id));
      if(selected.every(Boolean))labels.push({id:row.id,label:row.label,created:row.created,sources:selected});
    }
    const sources=[];
    if(input.search===true){
      const sql="SELECT s.id FROM outbox o JOIN source_record s ON s.id=substr(o.event_key,6) AND s.agent=o.agent WHERE o.kind='user' AND o.agent=? AND o.seq<? AND o.event_key LIKE 'user:%' AND s.status='active' AND s.kind='user' AND s.root=s.id AND s.namespace='real' AND s.occurred>? AND instr(lower(s.body),lower(?))>0 ORDER BY o.seq DESC";
      for(const {id} of this.db.prepare(sql).iterate(agent,before,this.journal.value(agent,'memoryContextBarrierAt',0),query.trim())){
        const source=this.source(agent,id);
        if(source)sources.push(source);
        if(sources.length===11)break;
      }
    }
    const next=sources.length>10?sources[9].seq:null;
    return {candidates,labels,sources:sources.slice(0,10),next};
  }
  change(agent,input){
    return this.journal.transaction(()=>{
      const {key}=this.target(agent,input),now=this.domain.clock();
      if(input.action==='undo'){
        if(typeof input.feedbackId!=='string')invalid();
        const {changes}=this.db.prepare('UPDATE recall_feedback SET withdrawn=? WHERE agent=? AND target=? AND id=? AND withdrawn IS NULL').run(now,agent,key,input.feedbackId);
        if(changes)this.journal.audit(agent,'recall-feedback-withdrawn',{feedbackId:input.feedbackId});
        return;
      }
      const ids=input.sourceIds;
      if(input.action!=='label'||!types.has(input.label)||!Array.isArray(ids)||ids.length>5||ids.length!==unique(ids).length||input.label==='missing'&&!ids.length||input.label==='different'&&ids.length!==2)invalid();
      if(ids.some(id=>!this.source(agent,id)))invalid('RECALL_SOURCE_UNAVAILABLE');
      const refs=ids.slice().sort(),signature=digest([input.label,refs]),id=randomUUID();
      const {changes}=this.db.prepare('INSERT OR IGNORE INTO recall_feedback VALUES(?,?,?,?,?,?,NULL,?)').run(id,agent,key,input.label,JSON.stringify(refs),now,signature);
      if(changes)this.journal.audit(agent,'recall-feedback-saved',{feedbackId:id,label:input.label,sourceCount:refs.length});
    });
  }
}

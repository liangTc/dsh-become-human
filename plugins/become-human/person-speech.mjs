import {reportedSpeech} from './recall-query.mjs';
import {createHash,randomUUID} from 'node:crypto';

// The owner explicitly groups published speech. No account identity, work
// observations or inferred relationship facts are created by this projection.
const fail=code=>{throw Error(code);};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const roles=['同事','朋友','同学','家人','妹妹','弟弟','姐姐','哥哥','妈妈','爸爸','母亲','父亲','女儿','儿子','外婆','外公','爱人','妻子','丈夫','室友','老板','客户','老师','其他'];
const normalized=text=>text.normalize('NFKC').toLowerCase().trim();
const aliasOK=value=>typeof value==='string'&&/^[\p{Script=Han}\p{L}0-9·_-]{2,24}$/u.test(value);
export class PersonSpeech {
  constructor(domain){
    this.domain=domain;this.journal=domain.journal;this.db=domain.db;
    this.db.exec("CREATE TABLE IF NOT EXISTS owner_person_link(id TEXT PRIMARY KEY,agent TEXT NOT NULL,person TEXT NOT NULL,role TEXT NOT NULL,source TEXT NOT NULL,proof TEXT NOT NULL,position INTEGER NOT NULL,size INTEGER NOT NULL,reported INTEGER NOT NULL,created INTEGER NOT NULL,removed INTEGER);CREATE UNIQUE INDEX IF NOT EXISTS active_owner_person_link ON owner_person_link(agent,source) WHERE removed IS NULL");
  }
  source(agent,id){
    if(this.journal.value(agent,'owner-channel:'+id,null)!=='web')return null;
    const row=this.domain.feedback.source(agent,id);
    if(!row||row.truncated)return null;
    return {...row,proof:digest([agent,id,row.at,row.seq,row.text])};
  }
  active(agent){
    const items=[];
    for(const row of this.db.prepare('SELECT * FROM owner_person_link WHERE agent=? AND removed IS NULL ORDER BY created,rowid').all(agent)){
      const source=this.source(agent,row.source);
      if(!source||source.proof!==row.proof)continue;
      const alias=source.text.slice(row.position,row.position+row.size);
      if(!aliasOK(alias)||!roles.includes(row.role))continue;
      items.push({id:row.id,person:row.person,role:row.role,reported:!!row.reported||reportedSpeech(source.text),alias,source,created:row.created});
    }
    return items;
  }
  revision(agent){return this.journal.value(agent,'personLinksRevision',0);}
  read(agent,input){
    this.journal.assertAdmitted(agent);
    if(agent!==input.sessionId)fail('STALE_SESSION');
    const items=this.active(agent),sources=[];
    if(input.search===true){
      const term=typeof input.query==='string'?input.query.trim():'',before=input.before??Number.MAX_SAFE_INTEGER;
      if(typeof term!=='string'||term.length<1||term.length>64||!Number.isSafeInteger(before)||before<1)fail('INVALID_PERSON_LINK');
      const rows=this.db.prepare("SELECT seq,substr(event_key,6) AS id FROM outbox WHERE agent=? AND seq<? AND kind='user' AND event_key LIKE 'user:%' AND instr(lower(text),lower(?))>0 ORDER BY seq DESC");
      for(const row of rows.iterate(agent,before,term)){
        const source=this.source(agent,row.id);
        if(source)sources.push(source);
        if(sources.length===9)break;
      }
    }
    return {revision:this.revision(agent),roles,items,sources:sources.slice(0,8),next:sources.length>8?sources[7].seq:null};
  }
  change(agent,input){
    this.journal.assertAdmitted(agent);
    if(agent!==input.sessionId)fail('STALE_SESSION');
    return this.journal.transaction(()=>{
      const revision=this.revision(agent);
      if(revision!==input.expectedRevision)fail('STALE_PERSON_LINK');
      const {action,sourceId,proof,alias,reported,person}=input;
      if(!['bind','remove'].includes(action)||typeof sourceId!=='string'||!sourceId||sourceId.length>256)fail('INVALID_PERSON_LINK');
      const source=this.source(agent,sourceId);
      if(!source||source.proof!==proof)fail('STALE_PERSON_LINK');
      const items=this.active(agent),prior=items.find(row=>row.source.id===sourceId);
      if((prior?.id??null)!==(input.priorId??null))fail('STALE_PERSON_LINK');
      const now=this.domain.clock();
      let target=null,linkId=null;
      if(prior)this.db.prepare('UPDATE owner_person_link SET removed=? WHERE agent=? AND id=? AND removed IS NULL').run(now,agent,prior.id);
      if(action==='bind'){
        if(person!=null&&(typeof person!=='string'||!person))fail('INVALID_PERSON_LINK');
        const group=person&&items.find(row=>row.person===person),role=group?.role??input.role;
        if(person&&!group)fail('STALE_PERSON_LINK');
        if(!aliasOK(alias)||!roles.includes(role)||typeof reported!=='boolean'||!source.text.includes(alias)||source.text.indexOf(alias)!==source.text.lastIndexOf(alias))fail('INVALID_PERSON_LINK');
        if(!prior&&items.length>=128)fail('PERSON_LINK_LIMIT');
        target=group?.person??randomUUID();linkId=randomUUID();
        const hearsay=reported||reportedSpeech(source.text);
        this.db.prepare('INSERT INTO owner_person_link VALUES(?,?,?,?,?,?,?,?,?,?,NULL)').run(linkId,agent,target,role,sourceId,proof,source.text.indexOf(alias),alias.length,hearsay?1:0,now);
      }else if(!prior)fail('STALE_PERSON_LINK');
      this.journal.put(agent,'personLinksRevision',revision+1);
      this.journal.audit(agent,'person-speech-linked',{action,sourceId,priorId:prior?.id??null,linkId,revision:revision+1});
      return {revision:revision+1};
    });
  }
  snapshot(agent){
    const revision=this.revision(agent);
    if(!revision)return null;
    const links=this.active(agent);
    const signature=digest([revision,...links.map(row=>[row.id,row.source.proof,row.person,row.role,row.reported])]);
    return {signature,links};
  }
  select(snapshot,plan){
    if(!snapshot)return null;
    const key=plan.person||plan.subject;
    if(!key)return null;
    const direct=snapshot.links.filter(row=>plan.person?row.role===key:normalized(row.alias)===key);
    if(!direct.length)return null;
    const people=new Set(direct.filter(row=>!row.reported).map(row=>row.person));
    if(people.size>1)return {ambiguous:true,bySource:new Map()};
    const bySource=new Map();
    for(const row of snapshot.links)if(people.has(row.person)&&!row.reported)bySource.set(row.source.id,normalized(row.alias));
    return {ambiguous:false,bySource};
  }
}

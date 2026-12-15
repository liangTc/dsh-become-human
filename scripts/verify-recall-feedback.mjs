import './test-dependencies.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {commitRecallTrace} from '../plugins/become-human/recall-feedback.mjs';

const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'human-feedback-')),file=path.join(tmp,'feedback.sqlite'),agent=randomUUID();
let journal,domain,passed=0;
function open(){
 journal=new ControlJournal(file);journal.ensure(agent);journal.set(agent,'running');domain=new DomainMemory(journal);
}
function owner(text,id=agent){
 const mid=randomUUID();domain.observe(id,{id:mid,source:{kind:'human'},content:[{type:'text',text}]});
 journal.publish(id,text,'user','user:'+mid);return mid;
}
const check=value=>{assert(value);passed++;};
try{
 open();const primary=owner('我的茶杯在一号桌。'),other=owner('给家人买的杯子在二号桌。');
 const third=owner('新买的杯子还在包里。'),answer=randomUUID(),seq=journal.publish(agent,'在一号桌。','assistant','assistant:'+answer);
 const target={sessionId:agent,messageSeq:seq};
 const read=more=>domain.feedback.read(agent,{...target,...more});
 const change=more=>domain.feedback.change(agent,{...target,...more});
 const miss={action:'label',label:'missing',sourceIds:[primary]};
 const state=()=>journal.db.prepare('SELECT * FROM memory_record WHERE agent=? ORDER BY id').all(agent);
 const baseline=state();
 check(read().candidates.length===0);
 check(read({search:true,query:'一号桌'}).sources[0].id===primary);
 change(miss);change(miss);check(read().labels.length===1);
 assert.deepEqual(state(),baseline);passed++;
 check(journal.get(agent).desired==='running');
 const result=read().labels[0],undo={action:'undo',feedbackId:result.id};
 journal.close();open();check(read().labels[0].id===result.id);
 change(undo);change(undo);check(!read().labels.length);
 commitRecallTrace(journal,agent,answer,{dialogueCommit:{state:{attributions:[{messageId:primary,speaker:'user',span:'一号桌'},{messageId:other,speaker:'user',span:'二号桌'}]}},data:{message:{content:[{text:'在一号桌。'}]}}},{context:{retrievedOwnerIds:[primary,other,third],presentedOwnerIds:[other,primary]}});
 assert.deepEqual(read().candidates.map(r=>r.stage),['cited','presented','retrieved']);passed++;
 change({action:'label',label:'different',sourceIds:[other,primary]});
 change({action:'label',label:'different',sourceIds:[primary,other]});
 check(read().labels.length===1);
 assert.throws(()=>change({action:'label',label:'different',sourceIds:[primary]}),/INVALID_RECALL_FEEDBACK/);passed++;
 assert.throws(()=>change({action:'label',label:'missing',sourceIds:[]}),/INVALID_RECALL_FEEDBACK/);passed++;
 const stranger=randomUUID();journal.ensure(stranger);journal.set(stranger,'running');const secret=owner('其他会话的杯子。',stranger);
 assert.throws(()=>change({...miss,sourceIds:[secret]}),/RECALL_SOURCE_UNAVAILABLE/);passed++;
 assert.throws(()=>read({sessionId:stranger}),/STALE_SESSION/);passed++;
 check(!read({search:true,query:'杯子'}).sources.some(row=>row.id===secret));
 const marked=owner('调试用的杯子。');journal.put(agent,'fixture:'+marked,true);
 check(!read({search:true,query:'杯子'}).sources.some(row=>row.id===marked));
 for(let n=0;n<15;n++)owner('分页原话'+n);
 const first=read({search:true,query:'分页'}),last=read({search:true,query:'分页',before:first.next});
 check(first.sources.length===10&&last.sources.length===5&&last.next===null);
 const mem=baseline.find(row=>JSON.parse(row.refs).includes(primary)),memory={sessionId:agent,memoryId:mem.id,memoryVersion:mem.version};
 domain.feedback.change(agent,{...memory,...miss,label:'changed'});
 check(domain.feedback.read(agent,memory).labels.length===1);
 assert.throws(()=>domain.feedback.read(agent,{...memory,memoryVersion:mem.version+1}),/RECALL_TARGET_UNAVAILABLE/);passed++;
 check(!JSON.stringify(journal.db.prepare('SELECT * FROM recall_feedback').all()).includes('杯子'));
 domain.forgetRecord(agent,mem.id);check(!read().labels.length&&read().candidates.every(row=>row.id!==primary));
 assert.throws(()=>change(miss),/RECALL_SOURCE_UNAVAILABLE/);passed++;
 journal.close();open();check(!read().labels.length&&read().candidates.length===2);
 change({action:'label',label:'wrong',sourceIds:[]});check(read().labels.length===1);
 domain.purgeAgent(agent);check(!journal.db.prepare('SELECT id FROM recall_feedback WHERE agent=?').get(agent));
 console.log(JSON.stringify({suite:'recall-feedback',passed,failed:0}));
}finally{journal?.close();await fs.rm(tmp,{recursive:true,force:true});}

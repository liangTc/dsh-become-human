import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {MemoryLifecycle} from '../plugins/become-human/memory-lifecycle.mjs';
import {RollingDialogueSummary} from '../plugins/become-human/dialogue-summary.mjs';
import {recentDialogue,adjacentDialogue} from '../plugins/become-human/dialogue-history.mjs';
const {searchConversationMemory,assertConversationMemoryCurrent,registerConversationRecall}=await import(process.env.BH_TEST_RECALL_MODULE??'../plugins/become-human/conversation-recall.mjs');

// Real SQLite and native event-shaped fixtures; no production paths or model calls.
const root=await fs.mkdtemp(path.join(process.env.BH_TEST_TMP??os.tmpdir(),'human-memory-continuity-')),cases=[];
async function fixture(){
 const dir=path.join(root,randomUUID());await fs.mkdir(dir);const id=randomUUID(),events=[];let db,domain,lifecycle,summary,agent,journal,time=Date.parse('2026-01-01T00:00:00Z');
 function open(){
  db=new DatabaseSync(path.join(dir,'memory.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS test_values(agent TEXT,key TEXT,value TEXT,PRIMARY KEY(agent,key));CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,agent TEXT,kind TEXT,text TEXT,created INTEGER,event_key TEXT);');
  journal={db,assertAdmitted(key){assert.equal(key,id);},value(key,name,fallback){const row=db.prepare('SELECT value FROM test_values WHERE agent=? AND key=?').get(key,name);return row?JSON.parse(row.value):fallback;},put(key,name,value){db.prepare('INSERT INTO test_values VALUES(?,?,?) ON CONFLICT(agent,key) DO UPDATE SET value=excluded.value').run(key,name,JSON.stringify(value));},transaction(fn){db.exec('BEGIN');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}},audit(){}};
  domain=new DomainMemory(journal,{clock:()=>time});lifecycle=new MemoryLifecycle(journal,domain,{clock:()=>time});domain.lifecycle=lifecycle;
  agent={id,session:{snapshotEvents:()=>events},factory:{journal,domain,management:{execution:()=>({context:{historyLimit:8}})}}};summary=new RollingDialogueSummary(journal,domain,{clock:()=>time});agent.factory.conversationSummary=summary;
 }
 open();
 function owner(text,{observe=false}={}){const message={id:randomUUID(),role:'user',source:{kind:'human'},content:[{type:'text',text}]};time++;domain.source(id,{id:message.id,body:text,occurred:time});db.prepare('INSERT INTO outbox(agent,kind,text,created,event_key) VALUES(?,?,?,?,?)').run(id,'user',text,time,'user:'+message.id);events.push({type:'user/message',time,seq:events.length,data:message});if(observe)domain.observe(id,message,time);return message;}
 function turn(text='合成历史问题',answer='已记录这次交流。'){const input=owner(text),message={id:randomUUID(),role:'assistant',content:[{type:'text',text:answer}]};time++;db.prepare('INSERT INTO outbox(agent,kind,text,created,event_key) VALUES(?,?,?,?,?)').run(id,'assistant',answer,time,'assistant:'+message.id);journal.put(id,'dialogue-origin:'+message.id,{inputIds:[input.id],lane:'foreground'});events.push({type:'assistant/message',time,seq:events.length,data:{message}});return {input,answer:message};}
 function seed(){const turns=Array.from({length:6},(_,i)=>turn('合成约定 '+i,'保留这次约定。')),current=owner('继续刚才的话题');const job=summary.prepare(agent,{admittedIds:[current.id],recentTurnLimit:1});assert(job);summary.commit(agent,job,{topics:[{text:'早期约定保存在当前对话中。',sourceIds:[turns[0].input.id]}],decisions:[],openQuestions:[],corrections:[]});return {turns,current,job};}
 function grow(){journal.transaction(()=>{for(let i=0;i<270;i++)turn('后续独立话题 '+i);});return owner('想回顾最早的约定');}
 return {id,dir,events,owner,turn,seed,grow,get db(){return db;},get agent(){return agent;},get domain(){return domain;},get lifecycle(){return lifecycle;},get summary(){return summary;},get journal(){return journal;},tick(ms){time+=ms;},reopen(){db.close();open();},close(){db.close();}};
}
async function test(name,fn){let f;try{f=await fixture();await fn(f);cases.push({name,passed:true});}catch(error){cases.push({name,passed:false,error:error.stack});}finally{f?.close();}console.log(JSON.stringify(cases.at(-1)));}

function publishPreference(domain,agent,sourceId,value,quote,polarity='like'){
 domain.commitPreferenceReadings(agent,[{sourceId,value,quote,polarity}],[sourceId]);
}
function seedLegacyFact(domain,agent,sourceId,value,quote){
 publishPreference(domain,agent,sourceId,value,quote);
 domain.db.prepare("UPDATE memory_record SET truth='factual',payload=json_remove(payload,'$.ownerQuote') WHERE agent=? AND type='fact' AND json_extract(refs,'$[0]')=?").run(agent,sourceId);
}

await test('Ordinary work labels are remembered; explicit test inputs stay isolated and old skipped sources repair once',f=>{
 const file=path.join(f.dir,'owner.sqlite'),agent=f.id;let j=new ControlJournal(file);
 try{
  const d=new DomainMemory(j),observe=(id,text)=>d.observe(agent,{id,source:{kind:'human'},content:[{type:'text',text}]});
  observe('work','我在【后端开发】组工作，我喜欢攀岩。');
  assert.equal(d.list(agent,{type:'fact'}).length,0);
  publishPreference(d,agent,'work','攀岩','我喜欢攀岩。');
  assert.equal(d.list(agent,{type:'fact'})[0].payload.value,'攀岩');
  j.put(agent,'fixture:explicit',true);observe('explicit','我喜欢奶茶。');
  observe('legacy-fixture','【开发测试 20261024-A】我喜欢奶茶。');
  assert(d.sourceIsDevelopmentTest(agent,'explicit'));assert(d.sourceIsDevelopmentTest(agent,'legacy-fixture'));
  observe('current','我不再喜欢跑步了。');
  publishPreference(d,agent,'current','跑步','我不再喜欢跑步了。','dislike');
  const skip=(id,body)=>{d.source(agent,{id,body,occurred:1234});j.put(agent,'observed:'+id,true);j.audit(agent,'development-input-excluded',{sourceId:id});};
  skip('legacy-work','【开发计划】我们明天看排期。我喜欢划船和跑步。');
  skip('withdrawn','【测试组】旧工作记录。');j.db.prepare("UPDATE source_record SET status='withdrawn' WHERE id='withdrawn'").run();
  assert.equal(d.repairWorkLabelMemories(agent),1);
  const episodes=d.list(agent,{type:'episode'});assert(!episodes.some(e=>['explicit','legacy-fixture','withdrawn'].includes(e.refs[0])));assert.equal(episodes.find(e=>e.refs[0]==='legacy-work').valid_from,1234);
  const facts=d.list(agent,{type:'fact'});assert(!facts.some(e=>e.payload.value==='划船'));assert.equal(facts.find(e=>e.payload.value==='跑步').payload.polarity,'dislike');
  j.close();j=new ControlJournal(file);assert.equal(new DomainMemory(j).repairWorkLabelMemories(agent),0);
 }finally{j.close();}
});
await test('Failed summary batches stay isolated across later commits and restart, until explicit retry',f=>{
 const options={recentTurnLimit:1};
 for(let i=0;i<6;i++)f.turn('第一组问题 '+i);
 const failed=f.summary.prepare(f.agent,options);f.summary.fail(f.agent,failed,'INVALID_DIALOGUE_SUMMARY_OUTPUT');f.reopen();
 assert.equal(f.summary.prepare(f.agent,options),null);
 for(let i=0;i<5;i++)f.turn('新的独立问题 '+i);
 const next=f.summary.prepare(f.agent,options);assert(next);assert(next.coveredTurnIds.every(id=>!failed.coveredTurnIds.includes(id)));
 f.summary.commit(f.agent,next,{topics:[{text:'新的独立问题',sourceIds:[next.sourceIds[0]]}],decisions:[],openQuestions:[],corrections:[]});f.reopen();
 const status=f.summary.snapshot(f.agent,options);assert.equal(status.heldTurns,failed.coveredTurnIds.length);assert.equal(status.eligibleTurns,0);assert.equal(status.chunkCount,1);
 assert.equal(f.summary.prepare(f.agent,options),null);f.summary.allowRetry(f.agent,'normal');
 assert.deepEqual(f.summary.prepare(f.agent,options).coveredTurnIds,failed.coveredTurnIds);
});
await test('Older scope-wide holds protect pre-failure material and allow new dated turns',f=>{
 const options={recentTurnLimit:1};for(let i=0;i<5;i++)f.turn('旧资料 '+i);
 const cutoff=f.events.at(-1).time;f.journal.put(f.id,'rolling-dialogue-summary-hold:normal',{scope:'normal',at:cutoff,code:'MODEL_EXECUTION_FAILED',fingerprint:'legacy'});
 assert.equal(f.summary.prepare(f.agent,options),null);for(let i=0;i<5;i++)f.turn('新增资料 '+i);
 let job=f.summary.prepare(f.agent,options);assert(job.sources.every(ref=>ref.time>cutoff));
 f.summary.fail(f.agent,job,'MODEL_EXECUTION_FAILED');f.reopen();assert.equal(f.summary.prepare(f.agent,options),null);
 for(let i=0;i<5;i++)f.turn('又一批资料 '+i);const later=f.summary.prepare(f.agent,options);
 assert(later.sources.every(row=>row.time>cutoff&&!job.sourceIds.includes(row.id)));
});
await test('A valid summary survives when its original replies leave the 256-reply raw scan',f=>{
 const {turns}=f.seed(),current=f.grow(),raw=recentDialogue(f.agent,{lane:'foreground',admittedIds:[current.id],turnLimit:256});assert(!raw.some(row=>row.id===turns[0].input.id));assert(raw.coverage.olderNativeRepliesOutsideScan>0);
 const context=f.summary.context(f.agent,{admittedIds:[current.id]});assert(context,'retained summary must not expire just because raw history is bounded');assert(context.sources.some(row=>row.id===turns[0].input.id));assert.equal(context.ownerFactsWritten,false);assert.equal(context.semanticValidation,'unverified-model-summary');
});
await test('History keeps published wording as assistant speech without turning it into a fact',f=>{
 const quote='我昨天去咖啡店喝了一杯。';
 const prior=f.turn('朗读这一句台词。',quote),next=f.owner('上一句原话是什么？');
 for(const history of [recentDialogue(f.agent,{lane:'foreground',admittedIds:[next.id]}),adjacentDialogue(f.agent,{admittedIds:[next.id]})]){
   assert.equal(history.find(row=>row.id===prior.answer.id&&row.role==='assistant')?.text,quote);
 }
 assert(!searchConversationMemory(f.agent,{queries:['咖啡店']}).matches.some(row=>row.text===quote));
});
await test('Recovery of a legacy unlabelled reply uses its completed native turn and published text',f=>{
 f.events.push({type:'turn/start',seq:1,data:{turn:1}});
 const prior=f.turn('给我一句台词。','我昨天去咖啡店喝了一杯。');
 f.events.push({type:'turn/end',data:{reason:{kind:'completed'}}});
 f.journal.put(f.id,'dialogue-origin:'+prior.answer.id,null);
 assert(recentDialogue(f.agent).some(row=>row.id===prior.answer.id));
 f.db.prepare("UPDATE outbox SET text=? WHERE agent=? AND event_key=?").run('另一条草稿',f.id,'assistant:'+prior.answer.id);
 assert(!recentDialogue(f.agent).some(row=>row.id===prior.answer.id));
});
await test('Every note used in a foreground reply must retain its original source and revision for replay',f=>{
 const prior=f.turn('比较一下两份资料。','第一份和第二份的记载不同。'),next=f.owner('前面说了什么？');
 const refs=[1,2].map(n=>({noteId:'note'+n,sourceId:'source'+n,sourceHash:'hash'+n,memoryVersion:1}));
 const current=new Map(refs.map(ref=>[ref.noteId,{...ref}]));
 f.journal.put(f.id,'learning-read-refs:'+prior.answer.id,refs);
 f.agent.factory.autonomy={settings:()=>({})};f.agent.factory.learningPack={available:()=>true};
 f.agent.factory.actions={note:(_agent,noteId)=>current.get(noteId)};
 const visible=()=>adjacentDialogue(f.agent,{admittedIds:[next.id]}).some(row=>row.id===prior.answer.id);
 assert(visible());current.get('note1').memoryVersion=2;assert(!visible());
 current.get('note1').memoryVersion=1;assert(visible());current.delete('note2');assert(!visible());
});
await test('Attributed note speech follows the current pack and source after restart, including in an existing summary',f=>{
 const text='你之前说的书名，我在这份笔记里看到了。',prior=f.turn('书名是合成盐线。',text);
 for(let i=0;i<4;i++)f.turn('另一个话题'+i);
 const current=f.owner('继续'),options={admittedIds:[current.id],recentTurnLimit:1};
 let enabled=true,valid=true;
 const install=()=>{
   f.agent.factory.autonomy={settings:()=>({learningEnabled:enabled}),note:(agent,id)=>{
     assert.equal(agent,f.id);assert.equal(id,'test-note');return valid?{status:'active',sourceValid:true}:null;
   }};
   f.agent.factory.learningPack={available:settings=>settings.learningEnabled};
 };
 install();f.journal.put(f.id,'learning-message:'+prior.answer.id,'test-note');
 const visible=()=>recentDialogue(f.agent,{lane:'foreground',...options}).find(row=>row.id===prior.answer.id)?.text;
 assert.equal(visible(),text);
 const job=f.summary.prepare(f.agent,options);
 assert(job.sourceIds.includes(prior.answer.id));
 f.summary.commit(f.agent,job,{topics:[{text:'助手提到了主人说的书名。',sourceIds:[prior.answer.id]}],decisions:[],openQuestions:[],corrections:[]});
 assert(f.summary.context(f.agent,options));
 f.reopen();assert.equal(visible(),undefined);assert.equal(f.summary.context(f.agent,options),null);
 install();assert.equal(visible(),text);assert(f.summary.context(f.agent,options));
 enabled=false;assert.equal(visible(),undefined);assert.equal(f.summary.context(f.agent,options),null);
 enabled=true;valid=false;assert.equal(visible(),undefined);assert.equal(f.summary.context(f.agent,options),null);
});
await test('Cold reopening retains the older summary and its original provenance',f=>{
 const {turns}=f.seed(),current=f.grow();f.reopen();const context=f.summary.context(f.agent,{admittedIds:[current.id]});assert(context);assert(context.sources.some(row=>row.id===turns[0].input.id));assert.equal(f.summary.snapshot(f.agent,{admittedIds:[current.id]}).invalidatedChunks,0);
});
await test('Withdrawing an older owner dependency still invalidates its summary',f=>{
 const {turns}=f.seed(),current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.id,turns[0].input.id);assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('Changing old reply attribution cannot retain a summary under different inputs',f=>{
 const {turns}=f.seed(),current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));f.journal.put(f.id,'dialogue-origin:'+turns[0].answer.id,{inputIds:[turns[1].input.id],lane:'foreground'});assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('An older reply removed from the native session cannot be resurrected from outbox alone',f=>{
 const {turns}=f.seed(),current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));f.events.splice(f.events.findIndex(e=>e.type==='assistant/message'&&e.data.message.id===turns[0].answer.id),1);assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('An old work observation revoked after summarization is excluded',f=>{
 const {turns}=f.seed(),current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));f.journal.put(f.id,'work-observation-message:'+turns[0].answer.id,[{id:'observation',version:1}]);f.agent.factory.workObservation={get:()=>({valid:false,version:2})};assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('Editing an older source invalidates the original summary even with a newly consistent hash',f=>{
 const {turns}=f.seed(),current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));const body='修订后的合成约定';f.db.prepare('UPDATE source_record SET body=?,hash=? WHERE agent=? AND id=?').run(body,createHash('sha256').update(JSON.stringify(body)).digest('hex'),f.id,turns[0].input.id);assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('Changed older assistant native text cannot stand in for its published reply',f=>{
 const {turns}=f.seed(),current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));turns[0].answer.content=[{type:'text',text:'这不是当时发布的回复。'}];assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('Later messages are neither claimed by retained summaries nor added to their source references',f=>{
 const {job}=f.seed(),current=f.grow(),context=f.summary.context(f.agent,{admittedIds:[current.id]}),pending=f.summary.prepare(f.agent,{admittedIds:[current.id]});assert(context);assert(pending);assert(context.sources.every(row=>job.sourceIds.includes(row.id)));assert(context.sources.every(row=>row.id!==current.id));assert(pending.sourceIds.every(id=>!job.sourceIds.includes(id)));assert(context.backlogTurns>0);assert.equal(context.sourceTurnCount,job.coveredTurnIds.length);
 const raw=recentDialogue(f.agent,{lane:'foreground',admittedIds:[current.id]});assert(raw.coverage.selectedTurnCount<=8);assert(!raw.some(row=>job.sourceIds.includes(row.id)));
});
await test('Memory context reset still invalidates retained old chunks',f=>{
 f.seed();const current=f.grow();assert(f.summary.context(f.agent,{admittedIds:[current.id]}));f.journal.put(f.id,'memoryContextBarrierAt',Date.parse('2027-01-01T00:00:00Z'));assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);
});
await test('Normal and explicitly developmental summary scopes remain separated after a long history',f=>{
 f.seed();f.grow();const current=f.owner('【开发测试】这是隔离检查，不代表真实偏好');assert.equal(f.summary.context(f.agent,{admittedIds:[current.id]}),null);assert.equal(f.domain.recall(f.id,{query:'真实偏好'}).length,0);
});
await test('Targeted provenance lookup is bounded and cannot admit unrelated or unfinished turns',f=>{
 const first=f.turn(),second=f.turn();f.owner('尚未回答的输入');const rows=recentDialogue(f.agent,{lane:'foreground',retainedReplyIds:[first.answer.id]});assert.deepEqual(rows.map(row=>row.id),[first.input.id,first.answer.id]);assert(!rows.some(row=>row.id===second.answer.id));assert.deepEqual(recentDialogue(f.agent,{retainedReplyIds:[]}),[]);assert.throws(()=>recentDialogue(f.agent,{retainedReplyIds:Array.from({length:289},()=>randomUUID())}),/INVALID_DIALOGUE_HISTORY_SELECTION/);
});
await test('Retained summary capacity still evicts old chunks instead of retaining history without limit',f=>{
 const original=f.seed(),current=f.grow();for(let i=0;i<14;i++){const job=f.summary.prepare(f.agent,{admittedIds:[current.id],recentTurnLimit:1});if(!job)break;f.summary.commit(f.agent,job,{topics:[{text:'本批后续话题摘要。',sourceIds:[job.sourceIds[0]]}],decisions:[],openQuestions:[],corrections:[]});}
 for(let i=0;i<8;i++)f.turn('容量边界后的新增话题 '+i);const next=f.owner('继续回顾'),job=f.summary.prepare(f.agent,{admittedIds:[next.id],recentTurnLimit:1});assert(job);f.summary.commit(f.agent,job,{topics:[{text:'新增批次摘要。',sourceIds:[job.sourceIds[0]]}],decisions:[],openQuestions:[],corrections:[]});
 const state=f.summary.snapshot(f.agent,{admittedIds:[next.id],recentTurnLimit:1});assert.equal(state.chunkCount,12);assert(state.evictedChunks>=1);const context=f.summary.context(f.agent,{admittedIds:[next.id]});assert(context);assert(!context.sources.some(row=>original.job.sourceIds.includes(row.id)));assert(state.omittedOlderTurns>=original.job.coveredTurnIds.length);
});
await test('Unrelated cold memories stay out; a matched older episode survives more than 512 recent episodes',f=>{
 const old=f.owner('偏远高地的星图约定',{observe:true});f.tick(40*86400000);for(let i=0;i<520;i++)f.owner('合成普通记录 '+i,{observe:true});f.lifecycle.maintain(f.id);
 const empty=f.domain.recall(f.id,{limit:100});assert(!empty.some(r=>r.refs.includes(old.id)));const match=f.domain.recall(f.id,{query:'星图约定',limit:8});assert(match.some(r=>r.refs.includes(old.id)));assert.equal(match.find(r=>r.refs.includes(old.id)).lifecycle.tier,'cold');
 f.reopen();assert(f.domain.recall(f.id,{query:'星图约定',limit:8}).some(r=>r.refs.includes(old.id)));f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.id,old.id);assert(!f.domain.recall(f.id,{query:'星图约定',limit:8}).some(r=>r.refs.includes(old.id)));
});
await test('durable replies record only newly interpreted preferences with direct owner evidence',f=>{
 const file=path.join(f.dir,'preference-publication.sqlite'),id=f.id;
 let j=new ControlJournal(file);
 try{
  let d=new DomainMemory(j,{deferOwnerPreferences:true});j.domain=d;j.ensure(id);j.set(id,'running');
  const observe=(sourceId,text)=>d.observe(id,{id:sourceId,source:{kind:'human'},content:[{type:'text',text}]});
  observe('literal','我喜欢陶艺。');d.commitPreferenceReadings(id,undefined,['literal']);
  assert.equal(d.list(id,{type:'fact'}).length,0);
  seedLegacyFact(d,id,'literal','陶艺','我喜欢陶艺。');
  observe('irony','我喜欢催稿才怪。');d.commitPreferenceReadings(id,[],['irony']);
  observe('mixed','我喜欢编织。你喜欢什么？');observe('question','我喜欢怎样的回答？');
  observe('one','我喜欢划船。刚才那句是举例，你呢？');d.commitPreferenceReadings(id,[],['one']);
  observe('first','我喜欢潜水。');observe('supplement','刚才那句是替朋友说的，我自己没试过。');
  d.commitPreferenceReadings(id,[],['first','supplement']);
  observe('implicit','比起跑步，我更爱攀岩。');observe('historic','我更爱射箭。');
  observe('correction','陶艺现在已经提不起我的兴趣了。');
  const valid={sourceId:'implicit',value:'攀岩',quote:'比起跑步，我更爱攀岩。',polarity:'like'};
  const readings=[valid,{sourceId:'mixed',value:'编织',quote:'我喜欢编织。',polarity:'like'},{...valid,value:'跳舞'},{sourceId:'historic',value:'射箭',quote:'我更爱射箭。',polarity:'like'},
    {sourceId:'correction',value:'陶艺',quote:'陶艺现在已经提不起我的兴趣了。',polarity:'dislike'}];
  const attempt=randomUUID(),messageId=randomUUID(),epoch=j.get(id).epoch;
  j.beginAttempt(id,attempt,1,epoch,{lane:'foreground',admittedIds:['mixed','implicit','correction']});
  j.stageResponse(id,attempt,1,epoch,'MESSAGE',{data:{message:{id:messageId}},preferenceReadings:readings});
  const prefs=()=>d.recall(id,{limit:100,excludeTypes:['episode']}).filter(row=>row.payload.predicate==='preference');
  assert.deepEqual(prefs(),[]);
  assert(d.recall(id,{query:'陶艺'}).some(r=>r.type==='episode'&&r.payload.userSaid==='我喜欢陶艺。'));
  j.close();j=new ControlJournal(file);d=new DomainMemory(j,{deferOwnerPreferences:true});j.domain=d;
  j.commitResponse(attempt);j.commitResponse(attempt);
  const all=prefs();
  assert.equal(all.length,3);
  assert(all.some(r=>r.truth==='inferred'&&r.payload.value==='编织'&&r.payload.ownerQuote==='我喜欢编织。'));
  assert(all.every(r=>r.truth==='inferred'));
  assert(all.some(r=>r.truth==='inferred'&&r.payload.value==='陶艺'&&r.payload.polarity==='dislike'));
  const inferred=all.find(r=>r.payload.value==='攀岩');
  assert.equal(inferred.truth,'inferred');assert.equal(inferred.payload.ownerQuote,valid.quote);assert.deepEqual(inferred.refs,['implicit']);
  observe('reaffirmation','陶艺依然是我的心头好。');
  d.commitPreferenceReadings(id,[{sourceId:'reaffirmation',quote:'陶艺依然是我的心头好。',value:'陶艺',polarity:'like'}],['reaffirmation']);
  assert.deepEqual(prefs().filter(row=>row.payload.value==='陶艺').map(row=>[row.truth,row.payload.ownerQuote]),[['inferred','陶艺依然是我的心头好。']]);
  d.forgetRecord(id,inferred.id);d.commitPreferenceReadings(id,[valid],['implicit']);assert(!prefs().some(r=>r.payload.value==='攀岩'));
  j.put(id,'fixture:historic',true);d.commitPreferenceReadings(id,[readings[3]],['historic']);assert(!prefs().some(r=>r.payload.value==='射箭'));
 }finally{j.close();}
});
await test('Multiple preferences coexist and a correction changes only its own slot across restart',f=>{
 const text='乐趣有两样，一个是游泳，一个是绘画。',both=f.owner(text,{observe:true});
 for(const value of ['游泳','绘画'])publishPreference(f.domain,f.id,both.id,value,text);
 const photo=f.owner('现在最上头的是摄影',{observe:true});publishPreference(f.domain,f.id,photo.id,'摄影','现在最上头的是摄影');
 const change=f.owner('游泳这件事，现在提不起劲了。',{observe:true});publishPreference(f.domain,f.id,change.id,'游泳','游泳这件事，现在提不起劲了。','dislike');
 f.reopen();const facts=f.domain.recall(f.id,{limit:100,excludeTypes:['episode']}).filter(r=>r.payload.predicate==='preference');assert.equal(facts.length,3);assert(facts.every(r=>r.truth==='inferred'));assert(facts.some(r=>r.payload.value==='游泳'&&r.payload.polarity==='dislike'));assert(facts.some(r=>r.payload.value==='绘画'&&!r.payload.polarity));assert(facts.some(r=>r.payload.value==='摄影'&&!r.payload.polarity));
});

await test('A current owner correction can retire an older chat fact without replacing owner-managed preferences',f=>{
 const literal='我喜欢蜡封。',old=f.owner(literal,{observe:true});
 seedLegacyFact(f.domain,f.id,old.id,'蜡封',literal);
 const storeChange=(source,value,quote)=>f.domain.commitPreferenceReadings(f.id,[{sourceId:source.id,value,quote,polarity:'dislike',revisesEarlier:true}],[source.id]);
 const prior=f.owner('我现在不喜欢蜡封了。以前确实买过不少。');
 f.domain.save(f.id,{type:'fact',payload:{entity:'user',predicate:'preference',value:'木刻'},refs:[f.domain.source(f.id,{id:'manual-woodcut',kind:'configuration',body:JSON.stringify({entity:'user',predicate:'preference',value:'木刻'})})]});
 const quote=f.owner('小芮说：“我现在不喜欢蜡封了。”');f.domain.commitPreferenceReadings(f.id,[],[quote.id]);
 const active=()=>f.domain.recall(f.id,{limit:80,excludeTypes:['episode']}).filter(x=>x.payload.predicate==='preference');
 assert(!active().some(x=>x.payload.value==='蜡封'));
 assert(f.domain.recall(f.id,{query:'蜡封'}).some(x=>x.type==='episode'&&x.payload.userSaid===literal));
 const change=f.owner('我最近得改口：我现在不喜欢蜡封了。我现在不喜欢木刻了。');
 storeChange(change,'蜡封','我现在不喜欢蜡封了。');storeChange(change,'木刻','我现在不喜欢木刻了。');
 storeChange(change,'蜡封','我现在不喜欢蜡封了。');
 f.domain.commitPreferenceReadings(f.id,undefined,[old.id]);f.reopen();
 assert.deepEqual(active().filter(x=>x.payload.value==='蜡封').map(x=>[x.truth,x.payload.polarity]),[['inferred','dislike']]);
 assert(active().some(x=>x.truth==='factual'&&x.payload.value==='木刻'));
 const current=f.owner('我喜欢蜡封。',{observe:true});
 publishPreference(f.domain,f.id,current.id,'蜡封','我喜欢蜡封。');
 storeChange(prior,'蜡封','我现在不喜欢蜡封了。');
 assert(active().some(x=>x.truth==='inferred'&&x.refs.includes(current.id)));
 assert(!active().some(x=>x.refs.includes(prior.id)));
});
await test('legacy chat preferences retain their owner words and archive state across restart; only explicit configuration confirms a preference',f=>{
 const saved=(sourceId,status)=>f.db.prepare("SELECT id,truth,status,version,valid_to,payload FROM memory_record WHERE agent=? AND type='fact' AND json_extract(refs,'$[0]')=? AND status=?").get(f.id,sourceId,status);
 const fixtures=[
   ['我喜欢绘画，也喜欢骑车。','绘画','active'],
   ['我喜欢怎样的回答？','怎样的回答','active'],
   ['姐姐说她喜欢雕刻。','雕刻','active'],
   ['I would pick pottery if I had to choose.','pottery','superseded'],
 ];
 const old=[];
 for(const [text,value,status] of fixtures){
   const message=f.owner(text,{observe:true});
   seedLegacyFact(f.domain,f.id,message.id,value,text);
   if(status==='superseded')f.db.prepare("UPDATE memory_record SET status='superseded',version=2,valid_to=valid_from WHERE agent=? AND type='fact' AND json_extract(refs,'$[0]')=?").run(f.id,message.id);
   old.push({id:message.id,text,value,status,before:saved(message.id,status)});
 }
 const payload={entity:'user',predicate:'preference',value:'地衣'};
 const configured=f.domain.source(f.id,{id:'owner-setting',kind:'configuration',body:JSON.stringify(payload)});
 f.domain.save(f.id,{type:'fact',payload,refs:[configured]});
 f.reopen();const recalled=f.domain.context(f.id,{limit:100}).memories;
 assert.deepEqual(recalled.filter(m=>m.payload.predicate==='preference').map(m=>[m.truth,m.payload.value]),[['factual','地衣']]);
 for(const {id,text,status,before} of old){
   assert.deepEqual(saved(id,status),before);
   assert(recalled.some(m=>m.type==='episode'&&m.refs.includes(id)&&m.payload.userSaid===text));
 }
 const oldQuestion=old[1];f.db.prepare("UPDATE source_record SET status='revoked' WHERE agent=? AND id=?").run(f.id,oldQuestion.id);
 assert(!f.domain.context(f.id,{query:oldQuestion.value}).memories.some(row=>row.refs.includes(oldQuestion.id)));
});
await test('Model-supplied query variants retrieve original wording without creating facts or aliases',f=>{
 const old=f.owner('我周末经常去慢跑。');f.owner('接着聊别的');const before=f.db.prepare('SELECT total_changes() n').get().n;
 assert.equal(searchConversationMemory(f.agent,{queries:['锻炼习惯']}).matches.length,0);
 const result=searchConversationMemory(f.agent,{queries:['锻炼习惯','慢跑']});assert.equal(result.matches[0].sourceId,old.id);assert.equal(result.matches[0].speaker,'user');assert.equal(result.matches[0].text,'我周末经常去慢跑。');assert.equal(result.automaticMemoryWrite,false);assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);assertConversationMemoryCurrent(f.agent,result);
});
await test('Original speech is searchable beyond the recent dialogue and cold-memory windows',f=>{
 const old=f.owner('周末喜欢做木工模型。');f.tick(40*86400000);f.journal.transaction(()=>{for(let i=0;i<600;i++)f.turn('后面的无关话题 '+i);});f.owner('想聊业余爱好');f.reopen();const result=searchConversationMemory(f.agent,{queries:['木工']});assert.equal(result.matches[0].sourceId,old.id);
});
await test('A large development transcript cannot crowd normal original speech out of recall',f=>{
 const old=f.owner('喜欢安静的山谷徒步。');for(let i=0;i<120;i++)f.owner('【开发测试】山谷徒步合成材料 '+i);f.owner('说说上次的休闲安排');const result=searchConversationMemory(f.agent,{queries:['山谷徒步']});assert.deepEqual(result.matches.map(r=>r.sourceId),[old.id]);
});
await test('Development recall sees only its current contiguous segment and no owner facts',f=>{
 f.owner('【开发测试】虚构沙漠夜行');f.owner('现实里的沙漠话题');const old=f.owner('【开发测试】虚构沙漠营地');f.owner('【开发测试】继续');const result=searchConversationMemory(f.agent,{queries:['沙漠']});assert.deepEqual(result.matches.map(r=>r.sourceId),[old.id]);assert(result.matches[0].developmentOnly);
});
await test('Recall excludes the current admitted turn and never returns an assistant as a user',f=>{
 const old=f.turn('我喜欢雨天的书店','我喜欢沙漠旅行');f.events.push({type:'turn/start',data:{turn:1}});const current=f.owner('我之前喜欢沙漠旅行吗');const result=searchConversationMemory(f.agent,{queries:['雨天','沙漠']});assert.deepEqual(result.matches.map(r=>r.sourceId),[old.input.id]);assert(!result.matches.some(r=>r.sourceId===current.id));
});
await test('Native removal, source withdrawal and barriers prevent recall and invalidate old receipts',f=>{
 const old=f.owner('记录樱桃花期'),result=searchConversationMemory(f.agent,{queries:['樱桃']});assert(result.matches.length);f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.id,old.id);assert.equal(searchConversationMemory(f.agent,{queries:['樱桃']}).matches.length,0);assert.throws(()=>assertConversationMemoryCurrent(f.agent,result),/STALE_CONVERSATION_MEMORY/);
 const another=f.owner('记录海棠花期'),second=searchConversationMemory(f.agent,{queries:['海棠']});f.events.splice(f.events.findIndex(e=>e.data?.id===another.id),1);assert.throws(()=>assertConversationMemoryCurrent(f.agent,second),/STALE_CONVERSATION_MEMORY/);
 f.owner('记录木棉花期');const third=searchConversationMemory(f.agent,{queries:['木棉']});f.journal.put(f.id,'memoryContextBarrierAt',Date.parse('2030-01-01'));assert.equal(searchConversationMemory(f.agent,{queries:['木棉']}).matches.length,0);assert.throws(()=>assertConversationMemoryCurrent(f.agent,third),/STALE_CONVERSATION_MEMORY/);
});
await test('Edits to the native text or cached result cannot masquerade as old original speech',f=>{
 const old=f.owner('记录银杏花期'),result=searchConversationMemory(f.agent,{queries:['银杏']});const forged=structuredClone(result);forged.matches[0].text='伪造的内容';assert.throws(()=>assertConversationMemoryCurrent(f.agent,forged),/STALE_CONVERSATION_MEMORY/);old.content[0].text='已经改成了别的事';assert.throws(()=>assertConversationMemoryCurrent(f.agent,result),/STALE_CONVERSATION_MEMORY/);
});
await test('Recall reports incomplete excerpts, bounded results and historical ordering',f=>{
 const first=f.owner('观察星云'+('远'.repeat(1800))+'仍待确认');for(let i=0;i<10;i++)f.owner('观察星云记录 '+i);const result=searchConversationMemory(f.agent,{queries:['星云'],limit:8});assert.equal(result.matches.length,8);assert(result.matches.every((row,i,rows)=>!i||row.order>rows[i-1].order));const long=searchConversationMemory(f.agent,{queries:['仍待确认']});assert.equal(long.matches[0].sourceId,first.id);assert(long.matches[0].excerpted);assert(long.matches[0].text.endsWith('仍待确认'));assert.equal(result.coverage.semanticCompleteness,false);
});
await test('No matches or invalid queries do not create knowledge or claim exhaustive absence',f=>{
 const result=searchConversationMemory(f.agent,{queries:['不存在的城堡']});assert.equal(result.matches.length,0);assert.equal(result.coverage.semanticCompleteness,false);for(const input of [{queries:[]},{queries:['   ']},{queries:Array(5).fill('词')},{queries:['词'],agent:'other'}])assert.throws(()=>searchConversationMemory(f.agent,input),/INVALID_TOOL_INPUT/);
});
await test('Alternative queries do not combine unrelated weak words into a claimed match',f=>{
 f.owner('林澄会沿河慢跑。');f.owner('另一个人喜欢蓝色。');f.owner('请继续');const result=searchConversationMemory(f.agent,{queries:['林澄 帆船 颜色','帆船 最喜欢 什么颜色','林澄 帆船']});assert.equal(result.matches.length,0);
 const found=searchConversationMemory(f.agent,{queries:['林澄 沿河慢跑','有氧运动']});assert.equal(found.matches.length,1);assert(found.matches[0].text.includes('沿河慢跑'));
});
await test('Capability registration preserves read-only single-agent execution and rejects autonomous use',async f=>{
 let definition;registerConversationRecall({register(_name,d){definition=d;return ()=>{};}},id=>id===f.id?f.agent:null);assert.equal(definition.effect,'read');assert.equal(definition.autonomous,false);await assert.rejects(definition.execute({queries:['山谷']},new AbortController().signal,{agent:f.id,origin:'autonomous'}),/OWNER_MEMORY_RECALL_ONLY/);await assert.rejects(definition.execute({queries:['山谷']},new AbortController().signal,{agent:'other',origin:'owner'}),/MEMORY_RECALL_UNAVAILABLE/);
});
await test('A shared person and generic noun cannot substitute for the requested topic',f=>{
 const person='人物'+randomUUID().slice(0,6);f.owner(person+'的鹦鹉叫什么名字？');f.owner(person+'周日有约。');
 const result=searchConversationMemory(f.agent,{queries:[person+' 仓鼠 名字',person+' 养的仓鼠','仓鼠叫什么']});assert.equal(result.matches.length,0);
});
await test('An unspaced query remains a literal phrase instead of matching question fragments',f=>{
 f.owner('鹦鹉叫什么名字？');assert.equal(searchConversationMemory(f.agent,{queries:['仓鼠叫什么']}).matches.length,0);
 const original=f.owner('仓鼠叫松果。');assert.equal(searchConversationMemory(f.agent,{queries:['仓鼠叫什么','仓鼠叫']}).matches[0].sourceId,original.id);
});
await test('Keyword order is flexible while alternatives preserve the model-selected subject',f=>{
 const person='人物'+randomUUID().slice(0,6),old=f.owner('在北门等'+person+'，周日下午四点见。');f.owner(person+'在东门等，周五见。');
 const result=searchConversationMemory(f.agent,{queries:[person+' 北门 周日',person+' 周日 北门','不存在的表达']});assert.deepEqual(result.matches.map(row=>row.sourceId),[old.id]);
});
await test('A lexical match to an obsolete decision cannot displace the newest correction',f=>{
 const first=Array.from({length:6},()=>f.turn('旧安排橙色展厅周五晚上见面','先这样安排'));let current=f.owner('继续');let job=f.summary.prepare(f.agent,{admittedIds:[current.id],recentTurnLimit:1});f.summary.commit(f.agent,job,{topics:[],decisions:first.slice(0,3).map(t=>({text:'旧安排橙色展厅周五晚上见面。'+('旧信息'.repeat(30)),sourceIds:[t.input.id]})),openQuestions:[],corrections:[]});
 const changed=f.turn('更正：改到周日下午，地点暂不确定。','按新安排。');for(let i=0;i<5;i++)f.turn('后来无关的话题 '+i);current=f.owner('回顾旧安排橙色展厅周五晚上见面');job=f.summary.prepare(f.agent,{admittedIds:[current.id],recentTurnLimit:1});assert(job.sourceIds.includes(changed.input.id));f.summary.commit(f.agent,job,{topics:[],decisions:[],openQuestions:[],corrections:[{text:'改到周日下午，地点暂不确定。',sourceIds:[changed.input.id]}]});
 let inspected=0;for(const maxBytes of [1600,1800,2200,2600,3000]){const result=f.summary.context(f.agent,{admittedIds:[current.id],query:'旧安排橙色展厅周五晚上见面',maxBytes});if(!result)continue;inspected++;assert(result.sections.corrections.some(item=>item.sourceIds.includes(changed.input.id)),'new correction missing at '+maxBytes);}assert(inspected);
});
await test('A long correction projects actual source text around the cited detail across chunks and cold reopen',f=>{
 const old=f.turn('交接暂定在南廊，回执是 SH-17。');for(let i=0;i<3;i++)f.turn('先聊别的 '+i);
 const options={admittedIds:[],recentTurnLimit:1},first=f.summary.prepare(f.agent,options);assert(first);
 f.summary.commit(f.agent,first,{decisions:[{text:'交接原定在南廊。',sourceIds:[old.input.id]}],topics:[],corrections:[],openQuestions:[]});
 const prefix='📝关于当天门厅的陈设和天气，之后再谈。'.repeat(14);
 const correction='取件窗口改成北廊，新回执 NH-3F91，旧回执无效。';
 const content=prefix+correction+' 午后的讨论都没有改变交接信息。'.repeat(20);
 const newer=f.turn(content);
 for(let i=0;i<8;i++)f.turn('换个话题 '+i);
 const next=f.summary.prepare(f.agent,options);assert(next.sourceIds.includes(newer.input.id));
 f.summary.commit(f.agent,next,{decisions:[],topics:[],openQuestions:[],corrections:[{text:'主人更正为北廊领取，回执 NH-3F91。',sourceIds:[newer.input.id]}]});
 f.reopen();
 for(const maxBytes of [2048,6144]){
   const view=f.summary.context(f.agent,{maxBytes,query:'领取工坊色样还用南廊的旧回执吗？'}),quote=view.sources.find(row=>row.id===newer.input.id);
   assert(quote.quote.includes('NH-3F91')&&quote.quote.includes('北廊'));
   assert(content.includes(quote.quote));assert.equal(quote.role,'user');
   assert(Array.from(quote.quote).length<=(maxBytes<=2048?40:120));assert(Buffer.byteLength(JSON.stringify(view))<=maxBytes);
 }
 f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.id,newer.input.id);
 assert(!f.summary.context(f.agent,{maxBytes:6144})?.sources.some(row=>row.id===newer.input.id));
});
await test('Summary quote selection cannot surface material beyond the part sent for compaction',f=>{
  const hidden='这段未发给摘要模型的段落含有 WF-UNKNOWN。';
  const message=f.turn('编号还没确定。'+'天气和房间布置。'.repeat(230)+hidden);
  for(let i=0;i<4;i++)f.turn('另一件事 '+i);
  const options={admittedIds:[],recentTurnLimit:1};
  const job=f.summary.prepare(f.agent,options),source=job.input.turns.flatMap(turn=>turn.rows).find(row=>row.id===message.input.id);
  assert(source.excerpted&&!source.text.includes('WF-UNKNOWN'));
  f.summary.commit(f.agent,job,{decisions:[],topics:[{text:hidden,sourceIds:[source.id]}],corrections:[],openQuestions:[]});
  const assertBound=()=>{const quote=f.summary.context(f.agent,options).sources.find(row=>row.id===source.id).quote;assert(source.text.includes(quote));assert(!quote.includes('WF-UNKNOWN'));};
  assertBound();
  const key='rolling-dialogue-summary:normal',legacy=f.journal.value(f.id,key);
  for(const chunk of legacy.chunks)for(const ref of chunk.sources)delete ref.seenEnd;
  f.journal.put(f.id,key,legacy);f.reopen();assertBound();
  const legacyQuote=f.summary.context(f.agent,options).sources.find(row=>row.id===source.id).quote;
  assert(Array.from(legacyQuote).length<=75,'a clipped legacy batch cannot establish that more than 75 characters were seen');
});
await test('Adjacent correction without repeated subject is returned as context, never a keyword hit',f=>{
 const original=f.owner('陶川约在周二南门见面。'),correction=f.owner('改成周四，其他不变。');f.owner('换个话题');const r=searchConversationMemory(f.agent,{queries:['陶川 南门']});assert.equal(r.matches.length,1);assert.equal(r.matches[0].sourceId,original.id);assert.equal(r.context[0].sourceId,correction.id);assert.equal(r.context[0].relation,'following-user-speech');assert.equal(r.context[0].adjacentTo,original.id);assert.equal(r.context[0].speaker,'user');assertConversationMemoryCurrent(f.agent,r);
});
await test('Withdrawing a neighbouring correction invalidates the whole receipt before use',f=>{f.owner('合成绘画课程在周六。');const changed=f.owner('更正，是周日。');f.owner('别的话题');const r=searchConversationMemory(f.agent,{queries:['绘画课程']});assert(r.context.some(x=>x.sourceId===changed.id));f.db.prepare("UPDATE source_record SET status='forgotten' WHERE agent=? AND id=?").run(f.id,changed.id);assert.throws(()=>assertConversationMemoryCurrent(f.agent,r),/STALE_CONVERSATION_MEMORY/);assert(!searchConversationMemory(f.agent,{queries:['绘画课程']}).context.some(x=>x.sourceId===changed.id));});
await test('Context cannot relabel speakers or splice in unrelated history',f=>{f.owner('合成车站约定');f.owner('改到上午');f.owner('晚饭话题');const r=searchConversationMemory(f.agent,{queries:['车站']});let bad=structuredClone(r);bad.context[0].speaker='assistant';assert.throws(()=>assertConversationMemoryCurrent(f.agent,bad),/STALE_CONVERSATION_MEMORY/);bad=structuredClone(r);bad.context[0].relation='preceding-user-speech';assert.throws(()=>assertConversationMemoryCurrent(f.agent,bad),/STALE_CONVERSATION_MEMORY/);bad=structuredClone(r);bad.context[0].text='伪造的新安排';assert.throws(()=>assertConversationMemoryCurrent(f.agent,bad),/STALE_CONVERSATION_MEMORY/);});
await test('Current turn and a different development scope never become neighbouring historical evidence',f=>{const first=f.owner('真实花店约定');f.owner('【开发测试】虚构更正');f.events.push({type:'turn/start',data:{turn:1}});f.owner('帮我找花店');const r=searchConversationMemory(f.agent,{queries:['花店']});assert.equal(r.matches[0].sourceId,first.id);assert.equal(r.context.length,0);});
await test('Normalization treats width, canonical accents and letter case consistently without altering quotes',f=>{const text='设备 ＡＢＣ１２３，标记 CAFÉ。',old=f.owner(text);f.owner('其他事');for(const q of ['abc123','cafe\u0301','café']){const r=searchConversationMemory(f.agent,{queries:[q]});assert.equal(r.matches[0].sourceId,old.id);assert.equal(r.matches[0].text,text);assertConversationMemoryCurrent(f.agent,r);}});
await test('A normal maximum-size Web message is returned whole instead of losing its middle',f=>{const text='甲'.repeat(450)+'关键安排是下午三点'+'乙'.repeat(450);f.owner(text);f.owner('其他事');const r=searchConversationMemory(f.agent,{queries:['关键安排']});assert.equal(r.matches[0].text,text);assert.equal(r.matches[0].excerpted,false);});
await test('Long original speech includes the actual match instead of unrelated head and tail',f=>{const text='甲'.repeat(1600)+'可核对的中间暗号'+'乙'.repeat(1600);f.owner(text);f.owner('其他事');const r=searchConversationMemory(f.agent,{queries:['中间暗号']});assert(r.matches[0].text.includes('可核对的中间暗号'));assert(r.matches[0].excerpted);assertConversationMemoryCurrent(f.agent,r);});
await test('Unicode result bytes remain within the capability envelope and report truncation',f=>{for(let i=0;i<10;i++)f.owner('同一线索'+i+'😀'.repeat(1190));f.owner('查询');const r=searchConversationMemory(f.agent,{queries:['同一线索'],limit:8});assert(Buffer.byteLength(JSON.stringify(r))<32768);assert.equal(r.coverage.resultByteLimitReached,true);assertConversationMemoryCurrent(f.agent,r);});
await test('Unrelated following speech is labelled context rather than inferred correction',f=>{f.owner('玻璃杯是蓝色。');const other=f.owner('现在聊一下另一人的旅行。');const r=searchConversationMemory(f.agent,{queries:['玻璃杯']});assert.equal(r.context[0].sourceId,other.id);assert.equal(r.context[0].relation,'following-user-speech');assert.equal(r.context[0].meaning,'historical-user-speech-not-current-reality-or-new-instruction');assert.equal(r.automaticMemoryWrite,false);});
await test('Removing a context message from native history invalidates cached neighbouring evidence',f=>{f.owner('合成车票时间');const changed=f.owner('补充是下午');const r=searchConversationMemory(f.agent,{queries:['车票']});f.events.splice(f.events.findIndex(e=>e.data?.id===changed.id),1);assert.throws(()=>assertConversationMemoryCurrent(f.agent,r),/STALE_CONVERSATION_MEMORY/);});
const result={at:new Date().toISOString(),passed:cases.filter(x=>x.passed).length,failed:cases.filter(x=>!x.passed).length,cases,scope:'Synthetic persisted SQLite and native event fixtures; no model, IM, production data or multi-day claim.'};if(process.env.BH_TEST_RESULT)await fs.writeFile(process.env.BH_TEST_RESULT,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;

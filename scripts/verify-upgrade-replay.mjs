import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {samples,sampleHash} from './upgrade-samples.mjs';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const base=process.argv.find(x=>x.startsWith('--source='))?.slice(9);
const location=path.resolve(base??path.join(import.meta.dirname,'..'),'plugins/become-human');
const moduleFile=name=>import(pathToFileURL(path.join(location,name+'.mjs')));
const {searchConversationMemory}=await moduleFile('conversation-recall');
const {EventLog}=await moduleFile('event-log');
const {brainTimeline}=await moduleFile('timeline');
assert.equal(sampleHash,'9b90679632ba3a6c8fa5cd6790f6d50f0d637e1a3e318cd2302d1a7c21cd9187');
assert.deepEqual(Object.values(Object.groupBy(samples.dialogue,x=>x.group)).map(rows=>rows.length),[30,20,20,10,10,10]);
assert.equal(new Set(samples.dialogue.map(row=>row.input)).size,100);
assert.equal(new Set(samples.memory.map(x=>x.historyId)).size,240);
assert.equal(samples.regression.length,12);
for(const split of ['development','held-out'])assert.deepEqual(Object.values(Object.groupBy(samples.memory.filter(x=>x.split===split),x=>x.group)).map(rows=>rows.length),[15,15,15,15,15,15,10,10,10]);
const hash=s=>createHash('sha256').update(s).digest('hex');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE source_record(id TEXT PRIMARY KEY,agent TEXT,kind TEXT,namespace TEXT,status TEXT,root TEXT,occurred INTEGER,body TEXT);
 CREATE TABLE attempt(id TEXT,turn INTEGER,state TEXT,started INTEGER,ended INTEGER,usage TEXT,request TEXT,agent TEXT);
 CREATE TABLE memory_record(id TEXT,agent TEXT,type TEXT,payload TEXT,truth TEXT,refs TEXT,status TEXT,version INTEGER,valid_from INTEGER);
 CREATE TABLE outbox(agent TEXT,event_key TEXT,text TEXT);
 CREATE TABLE learning_note(id TEXT,agent TEXT,memory_id TEXT,data TEXT);`);
const events=new EventLog(db),agent='synthetic';
const management={journal:{db,value:()=>null},factory:{autonomy:{settings:()=>({timeZoneOffsetMinutes:480})}}};
const metrics={},failures=[];
const splitFilter=process.argv.includes('--dev')?'development':null;
for(const sample of samples.memory){
 if(splitFilter&&sample.split!==splitFilter)continue;
 const rows=sample.rows.slice().sort((a,b)=>a.time-b.time);
 const session={snapshotEvents:()=>rows.filter(x=>x.state!=='unauthorized').map(x=>({type:'user/message',time:x.time,data:{id:x.id,content:[{type:'text',text:x.text}]}}))};
 const owner={id:agent,session,factory:{journal:{db,value:(_,key)=>key.startsWith('owner-channel:')?'web':0,assertAdmitted:()=>{}},domain:{sourceIsDevelopmentTest:()=>false},autonomy:management.factory.autonomy,conversationSummary:{scope:()=>agent,canonical:(_,row)=>{
   const source=rows.find(x=>x.id===row.id);if(source?.state!=='active')return null;
   return {...row,order:row.index,hash:hash(row.text)};
 }}}};
 for(const row of rows)db.prepare("INSERT INTO source_record VALUES(?,?,'user','real',?,?,?,?)").run(row.id,agent,row.state==='withdrawn'?'deleted':'active',row.id,row.time,row.text);
 const result=searchConversationMemory(owner,{queries:[sample.query],limit:5},{now:samples.at});
 const roots=new Set(result.matches.map(x=>x.sourceId));
 assert.equal(roots.size,result.matches.length);
 for(const source of [...result.matches,...result.context])assert(rows.some(x=>x.id===source.sourceId&&x.state==='active'));
 const group=sample.split+'/'+sample.group;
 const m=metrics[group]??={questions:0,complete:0,coverage:0,forbiddenHits:0};
 m.questions++;
 const hits=sample.required.filter(ids=>ids.some(id=>roots.has(id))).length;
 const forbidden=sample.forbidden.some(id=>roots.has(id));
 if(forbidden)m.forbiddenHits++;
 const pass=sample.required.length?hits===sample.required.length:roots.size===0;
 if(pass)m.complete++;else failures.push(sample.id);
 m.coverage+=sample.required.length?hits/sample.required.length:0;
 db.exec('DELETE FROM source_record');
}
const secret='PRIVATE_SYNTHETIC_NO_EXPORT';
const emit=(id,kind,data)=>events.append(agent,String(id).padStart(5,'0'),kind,data);
let n=0;
const expected=new Map();
for(const fault of samples.faults)for(let repeat=0;repeat<fault.repeat;repeat++){
 const turn=++n,start=samples.at+turn*100,rid='request-'+turn,mid='message-'+turn,lane='foreground';
 const request={admittedIds:[mid,mid+'-extra'],lane,messages:[{content:secret}]};
 const mark=(kind,delta,info)=>emit(turn*10+delta,kind,{turn,time:start+delta,lane,attemptId:rid,...info});
 const attempt=(id,options,state)=>db.prepare('INSERT INTO attempt VALUES(?,?,?,?,?,?,?,?)').run(id,turn,state,start+(id===rid?0:5),start+(id===rid?3:8),JSON.stringify({inputTokens:35,outputTokens:4}),JSON.stringify(options),agent);
 attempt(rid,request,'failed');
 db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(agent,'user:'+mid,secret);
 mark('dispatch',1,{admittedIds:[mid]});
 const validationDiagnostic=fault.code==='INVALID_TOOL_INPUT'?{field:'input.name',reason:fault.reason,expectedType:'string'}:undefined;
 const facts={phase:fault.phase,validationDiagnostic,reasoning:secret,upstreamMessage:secret,...(fault.id==='F01'?{reasoningChars:42,textChars:0,streamFinish:'stop'}:{})};
 mark('attempt-failed',3,{error:fault.code,failureFacts:facts,question:secret});
 if(repeat===0){
  attempt(rid+'-repair',{...request,emptyRecoveryOf:rid},'completed');
  mark('response-published',8,{attemptId:rid+'-repair',messageId:'response-'+turn});
 }else mark('foreground-response-failed',8,{code:fault.code,noticeId:'failure-'+turn,status:'failed'});
 expected.set('chat:'+turn,{fault,recovered:repeat===0});
}
const range={from:samples.at,to:samples.at+100000,limit:15,category:'chat'};
const full=brainTimeline(management,agent,{...range,exportScope:'range'});
assert.equal(full.items.length,expected.size);
let cursor={},pages=0;
const seen=new Set();
do{
 const page=brainTimeline(management,agent,{...range,...cursor});pages++;
 for(const item of page.items){assert(!seen.has(item.id));seen.add(item.id);}
 cursor=page.hasMore?page.next:null;
}while(cursor);
assert(pages>=3);
assert.deepEqual([...seen],full.items.map(x=>x.id));
const counts={cases:expected.size,pages,attributed:0,privateFields:0,firstCause:0,final:0,attempts:0};
for(const item of full.items){
 const {fault,recovered}=expected.get(item.id),trace=item.trace;
 if(JSON.stringify(item).includes(secret))counts.privateFields++;
 if(trace?.firstFailure?.code===fault.code&&(fault.code!=='INVALID_TOOL_INPUT'||trace.firstFailure.reason===fault.reason))counts.firstCause++;
 if(trace?.outcome===(recovered?'published':'failed-visible'))counts.final++;
 if(trace?.inputCount===2&&trace.retryCount===Number(recovered)&&trace.attempts.length===(recovered?2:1))counts.attempts++;
 if(trace?.firstFailure?.source&&trace.firstFailure.stage)counts.attributed++;
}
db.close();
console.log(JSON.stringify({suite:'upgrade-replay',sampleHash,source:base?'comparison':'current',mode:'offline-natural-query-and-event-projection',metrics,failures,counts}));
if(!base){
 for(const key of ['attributed','firstCause','final','attempts'])assert.equal(counts[key],counts.cases,key);
 assert.equal(counts.privateFields,0);
 for(const [group,score] of Object.entries(metrics)){
  assert.equal(score.forbiddenHits,0,group);
  assert.equal(score.complete,score.questions,group);
 }
}

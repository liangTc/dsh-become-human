import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AutonomyStore} from '../plugins/become-human/autonomy-store.mjs';
import {BehaviorRegistry} from '../plugins/become-human/behaviors.mjs';
import {contextMessages} from '../plugins/become-human/context.mjs';
import {reviewMessages} from '../plugins/become-human/conversation-review.mjs';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {ReminderStore} from '../plugins/become-human/reminders.mjs';
import {SafetyLedger} from '../plugins/become-human/safety.mjs';
import {assertCurrentWorkMemories,WorkObservation,workDirectoryPolicy} from '../plugins/become-human/work-observation.mjs';
import {queueWorkObservation,registerWorkObservationBehaviors,restoreWorkObservation} from '../plugins/become-human/work-observation-runtime.mjs';

const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'human-work-directories-')));
if(process.platform!=='win32')process.env.HOME=tmp;
const primary=path.join(tmp,'project'),secondary=path.join(tmp,'second'),external=path.join(tmp,'unobserved');
const id=randomUUID(),bridge={sessionReadEnabled:false,readSessionIds:[],allowedSessionIds:[]};
const content='fixture-file-body-never-observed';
let now=Date.now(),hostCalls=0,modelCalls=0,agent;
async function openWorker(){
  const journal=new ControlJournal(path.join(tmp,'worker.sqlite'));
  journal.ensure(id);journal.safety=await SafetyLedger.open(path.join(tmp,'ledger'));
  const domain=new DomainMemory(journal),autonomy=new AutonomyStore(journal,domain);
  const workObservation=new WorkObservation(journal,{bridgeSettings:()=>bridge,clock:()=>now});
  const factory={journal,domain,autonomy,reminders:new ReminderStore(journal),behaviors:new BehaviorRegistry(),
    learningPack:{provider:null},workObservation,config:{},tools:{configuration:()=>({revision:0,bridge})}};
  registerWorkObservationBehaviors(factory,{readHost:async()=>{hostCalls++;throw Error('Unexpected DSH session read');}});
  agent={id,factory,session:{snapshotEvents:()=>[]}};
  restoreWorkObservation(agent);
}
function closeWorker(){
  if(!agent)return;
  agent.factory.journal.safety.close();agent.factory.journal.close();agent=null;
}
const store=()=>agent.factory.workObservation;
const configure=settings=>store().configure(id,settings,store().settings(id).revision);
const activity=()=>store().read(id).directoryActivity;
const offers=()=>agent.factory.behaviors.opportunities(agent,{now,events:[]});
const changesFor=root=>activity().events.filter(event=>event.root===root).map(event=>[event.kind,event.relativePath]).sort();
async function check(){
  now+=1000;
  const {autonomy,behaviors}=agent.factory,taskId=queueWorkObservation(agent);
  assert.equal(queueWorkObservation(agent),taskId);
  const task=autonomy.getTask(taskId),signal=new AbortController().signal;
  const result=await behaviors.execute(agent,task,{signal,valid:()=>signal.throwIfAborted(),request:()=>{modelCalls++;throw Error('Unexpected model extraction');}});
  assert.equal(result.status,'completed');autonomy.update(taskId,'completed',task.checkpoint);
  return result;
}
function foreground(){
  return contextMessages(agent,'foreground','',{input:[],history:[],persona:agent.factory.autonomy.persona(id),domain:{memories:[],goals:[],summaries:[]}});
}
try{
  for(const dir of [primary,secondary,external,path.join(primary,'nest'),path.join(primary,'.cache'),path.join(primary,'node_modules')])await fs.mkdir(dir);
  const write=(root,name,value=content)=>fs.writeFile(path.join(root,name),value);
  await write(primary,'remove.txt');await write(primary,'edit.txt');
  await fs.symlink(external,path.join(primary,'linked'),process.platform==='win32'?'junction':'dir');
  await openWorker();
  assert.deepEqual(offers(),[]);assert.throws(()=>queueWorkObservation(agent),/WORK_OBSERVATION_NOT_AUTHORIZED/);
  await assert.rejects(configure({enabled:true,directories:['relative']}),/INVALID_WORK_DIRECTORIES/);
  await assert.rejects(configure({enabled:true,directories:[path.join(primary,'linked')]}),/WORK_DIRECTORY_CHANGED/);
  await assert.rejects(configure({enabled:true,directories:[primary,primary]}),/INVALID_WORK_DIRECTORIES/);
  const settings=await configure({enabled:true,directories:[primary,secondary]});
  assert.equal(settings.revision,1);assert.deepEqual(store().signedPolicy(id).directoryGrants.map(g=>g.root),[primary,secondary]);
  await assert.rejects(store().configure(id,{directories:[]},0),/STALE_WORK_OBSERVATION_POLICY/);
  assert.deepEqual(offers().map(row=>row.behaviorId),['observe-work-sessions']);
  await store().selectionHint(agent,{checkpoint:{opportunities:offers()}},new AbortController().signal);
  await check();assert.deepEqual(activity(),{events:[],issues:[],checkedAt:now});
  assert.equal(offers().length,0);

  await write(primary,'edit.txt',content+' edited');await fs.unlink(path.join(primary,'remove.txt'));
  const nested=path.join('nest','approved.txt');
  await write(primary,nested);await write(secondary,'touched.txt');
  await write(primary,path.join('.cache','hidden.txt'));await write(primary,path.join('node_modules','vendor.txt'));
  await write(external,'private.txt');
  await check();
  const expected=[['added',nested],['modified','edit.txt'],['removed','remove.txt']].sort();
  assert.deepEqual(changesFor(primary),expected);assert.deepEqual(changesFor(secondary),[['added','touched.txt']]);
  const records=store().context(id,{limit:6});assert.equal(records.length,4);
  assert(records.every(row=>row.valid&&row.role==='filesystem'&&row.ownerFact===false));
  const messages=foreground(),modelPacket=JSON.parse(messages[1].content[0].text);
  assert(messages[0].content[0].text.includes(workDirectoryPolicy));
  assert.equal(modelPacket.workMemories.length,3);
  const reviewed=JSON.parse(reviewMessages(modelPacket,'目录有变化。')[1].content[0].text);
  assert(reviewed.recalledContext.workMemoryScope.includes(workDirectoryPolicy));
  assert.deepEqual(reviewed.recalledContext.workMemories.map(row=>row.source),modelPacket.workMemories.map(row=>row.refs[0]));
  assert(!JSON.stringify([activity(),messages,reviewed]).includes(content));
  const withdrawn=records.find(row=>row.refs[0].root===secondary),retained=records.find(row=>row.refs[0].root===primary);

  await configure({intervalMs:60000});assert.deepEqual(changesFor(primary),expected);
  assertCurrentWorkMemories(agent,[retained,withdrawn]);
  const queued=queueWorkObservation(agent);closeWorker();await write(primary,'while-offline.txt');await openWorker();
  assert.deepEqual(store().settings(id).directories,[primary,secondary]);assert.equal(queueWorkObservation(agent),queued);
  await check();assert(activity().events.some(event=>event.relativePath==='while-offline.txt'));
  await configure({directories:[primary]});assertCurrentWorkMemories(agent,[retained]);
  assert.throws(()=>assertCurrentWorkMemories(agent,[withdrawn]),/STALE_WORK_MEMORY/);
  assert(!activity().events.some(event=>event.root===secondary));
  assert(!JSON.stringify(foreground()).includes(secondary));

  const moved=path.join(tmp,'temporarily-unavailable');
  await fs.rename(primary,moved);
  const unreadable=await check();assert.match(unreadable.summary,/检查未完成/);
  assert.deepEqual(activity().issues,[{root:primary,code:'WORK_DIRECTORY_UNAVAILABLE'}]);assertCurrentWorkMemories(agent,[retained]);
  await fs.mkdir(primary);await write(primary,'replacement-file.txt');
  await check();assert.deepEqual(activity().issues,[{root:primary,code:'WORK_DIRECTORY_CHANGED'}]);
  assert(!activity().events.some(event=>event.relativePath==='replacement-file.txt'));
  await fs.unlink(path.join(primary,'replacement-file.txt'));await fs.rmdir(primary);await fs.rename(moved,primary);
  await write(primary,'recovered.txt');await check();assert.deepEqual(activity().issues,[]);
  assert(activity().events.some(event=>event.relativePath==='recovered.txt'&&event.kind==='added'));

  const crowded=path.join(primary,'crowded');await fs.mkdir(crowded);
  for(let first=0;first<2001;first+=50)await Promise.all(Array.from({length:Math.min(50,2001-first)},(_,i)=>write(crowded,'file-'+(first+i))));
  await write(primary,'created-during-incomplete-scan.txt');
  const prior=activity().events;
  await check();assert.deepEqual(activity().issues,[{root:primary,code:'DIRECTORY_SCAN_LIMIT'}]);assert.deepEqual(activity().events,prior);
  await fs.rm(crowded,{recursive:true,force:true});await check();
  assert.deepEqual(activity().issues,[]);assert(activity().events.some(event=>event.relativePath==='created-during-incomplete-scan.txt'&&event.kind==='added'));

  await configure({enabled:false});
  assert.deepEqual(activity(),{events:[],issues:[],checkedAt:null});assert.equal(store().context(id).length,0);
  assert.throws(()=>assertCurrentWorkMemories(agent,[retained]),/STALE_WORK_MEMORY/);
  assert.throws(()=>queueWorkObservation(agent),/WORK_OBSERVATION_NOT_AUTHORIZED/);
  assert(!foreground()[0].content[0].text.includes(workDirectoryPolicy));
  await configure({enabled:true,directories:[primary,secondary]});await check();assert.deepEqual(activity().events,[]);
  await configure({directories:[]});assert.deepEqual(offers(),[]);
  assert.equal(hostCalls,0);assert.equal(modelCalls,0);
  console.log('Verified signed work directories, manual and autonomous eligibility, cold restore, metadata-only foreground and review, scoped revocation, ignored links and recovery from incomplete scans.');
}finally{
  closeWorker();await fs.rm(tmp,{recursive:true,force:true});
}

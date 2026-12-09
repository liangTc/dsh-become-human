import './test-dependencies.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
const {ControlJournal,HumanAgent}=await import('../plugins/become-human/driver.mjs');
const {DomainMemory}=await import('../plugins/become-human/domain.mjs');
const {AutonomyStore}=await import('../plugins/become-human/autonomy-store.mjs');
const {BehaviorRegistry}=await import('../plugins/become-human/behaviors.mjs');
const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
const {ToolExecutor}=await import('../plugins/become-human/tool-executor.mjs');
const {prepareRunRecovery,completeRunRecovery,applyRecoveryStop}=await import('../plugins/become-human/run-recovery.mjs');
const {WorkerRecovery,workerRecoveryBlock}=await import('../plugins/become-human-web/worker-recovery.mjs');
const {readSourceCredentialReferences}=await import('../plugins/become-human-web/source-credentials.mjs');
const {readSourceModelConfiguration}=await import('../plugins/become-human-web/source-models.mjs');
const {RuntimeSupervisor}=await import('../plugins/become-human-web/supervisor.mjs');
const {reviewFailureState,reviewFailureKind}=await import('../plugins/become-human/development-recovery.mjs');
const {initializeDevelopment,runDevelopmentReview}=await import('../plugins/become-human/development-runtime.mjs');
const root=await fs.mkdtemp(path.join(os.tmpdir(),'human-auto-recovery-'));
function continuous(j,id){j.ensure(id);j.set(id,'running');j.put(id,'driveMode','continuous');j.put(id,'remaining',null);}
test('A continuous run resumes once after a SQLite reopen, without resetting its quota or next tick',()=>{
  const file=path.join(root,'restart.sqlite'),id='fixture';let j=new ControlJournal(file);continuous(j,id);j.db.prepare('UPDATE control SET used=123,next_tick=456 WHERE id=?').run(id);
  prepareRunRecovery(j,id);assert.equal(j.get(id).desired,'paused');j.close();j=new ControlJournal(file);
  try{prepareRunRecovery(j,id);assert.equal(completeRunRecovery(j,id),true);assert.equal(completeRunRecovery(j,id),false);assert.equal(j.get(id).desired,'running');assert.equal(j.get(id).used,123);assert.equal(j.get(id).next_tick,456);}finally{j.close();}
});
for(const reason of ['user','maintenance','error','budget','cycle-limit'])test('A '+reason+' pause never becomes an automatic resume',()=>{
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);j.put(id,'stopReason',reason);prepareRunRecovery(j,id);assert.equal(completeRunRecovery(j,id),false);assert.equal(j.get(id).desired,'paused');}finally{j.close();}
});
test('An explicit pause during initialization fences off the saved restart intent',()=>{
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);prepareRunRecovery(j,id);j.set(id,'paused');assert.equal(completeRunRecovery(j,id),false);}finally{j.close();}
});
test('The real user cancel entry point revokes recovery even while initialization is already paused',()=>{
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);prepareRunRecovery(j,id);const epoch=j.get(id).epoch;
    const a=Object.assign(Object.create(HumanAgent.prototype),{id,factory:{journal:j}});a.cancel({kind:'user'},{keepInbox:true});
    assert(j.get(id).epoch>epoch);assert.equal(j.value(id,'runRecovery'),null);assert.equal(j.value(id,'stopReason'),'user');assert.equal(completeRunRecovery(j,id),false);
  }finally{j.close();}
});
test('Bounded checks and autonomous protection pauses retain their boundary',()=>{
  for(const protectedState of [false,true]){const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);if(protectedState)j.put(id,'autonomyPaused',true);else j.put(id,'remaining',1);prepareRunRecovery(j,id);assert.equal(completeRunRecovery(j,id),false);}finally{j.close();}}
});
test('Agent recovery is delayed until ready and only schedules one normal driver wake',()=>{
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);prepareRunRecovery(j,id);let wakes=0;
    const a=Object.assign(Object.create(HumanAgent.prototype),{id,factory:{journal:j},ready:false,pump(){wakes++;},arm(){},armReminder(){}});
    assert.throws(()=>a.resumeAfterRecovery(),/RUNTIME_NOT_READY/);a.ready=true;assert.equal(a.resumeAfterRecovery(),true);assert.equal(a.resumeAfterRecovery(),false);assert.equal(wakes,1);
  }finally{j.close();}
});
test('Graceful host shutdown fences current work, preserves inbox and resumes the continuous intent',async()=>{
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);const before=j.get(id).epoch,controller=new AbortController();let flushes=0;
    const a=Object.assign(Object.create(HumanAgent.prototype),{id,factory:{journal:j},ready:true,cancelController:controller,active:undefined,flush:async()=>{flushes++;}});
    await a.suspendForShutdown();assert(controller.signal.aborted);assert(j.get(id).epoch>before);assert.equal(j.get(id).desired,'paused');assert.equal(flushes,1);
    a.cancel({kind:'disposed'},{keepInbox:true});assert.equal(completeRunRecovery(j,id),true);
  }finally{j.close();}
});
test('Recovering the driver does not requeue an outcome-unknown external write',()=>{
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);const tools=new ToolExecutor(j);let effects=0;
    tools.register('fixture-write',{description:'isolated test write',effect:'write',inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>{effects++;return {};}});
    const job=tools.submit(id,{tool:'fixture-write',input:{},requestId:'fixture-write-1'});tools.update(job,'running');prepareRunRecovery(j,id);tools.recover(id);completeRunRecovery(j,id);
    assert.equal(tools.get(id,job.id).status,'unknown');assert.equal(tools.next(id),null);assert.equal(effects,0);
  }finally{j.close();}
});
function workerFixture(restart){let now=0,allowed=true,seq=0;const pending=new Map(),records=[];
  const r=new WorkerRecovery({restart,allowed:()=>allowed,record:(...a)=>records.push(a),now:()=>now,schedule:(fn,delay)=>{const id=++seq;pending.set(id,{fn,delay});return id;},cancel:id=>pending.delete(id)});
  return {r,records,pending,set allowed(v){allowed=v;},advance(ms){now+=ms;},async fire(){const [id,task]=pending.entries().next().value;pending.delete(id);now+=task.delay;await task.fn();}};
}
test('A prolonged worker outage keeps retrying at a capped interval and recovers without an owner start',async()=>{
  let attempts=0;const f=workerFixture(async()=>{attempts++;throw Error('WORKER_START_FAILED');});f.r.queue();assert.equal(f.r.queue(),false);
  for(const delay of [1000,5000,30000,60000,300000,...Array(100).fill(900000)]){assert.equal([...f.pending.values()][0].delay,delay);await f.fire();assert.equal(f.pending.size,1);}
  assert.equal(attempts,105);assert.equal(f.r.snapshot().phase,'slow');assert.equal(f.r.snapshot().exhausted,false);assert.equal(f.r.snapshot().maxAttempts,null);
  f.r.restart=async()=>f.r.ready();await f.fire();assert.equal(f.pending.size,0);assert.equal(f.r.snapshot().phase,'healthy');
  f.advance(300000);f.r.queue();assert.equal([...f.pending.values()][0].delay,1000);assert.equal(f.r.attempts,1);
});
test('Permanent worker configuration errors stop probing until a corrected explicit start resets them',async()=>{
  const f=workerFixture(async()=>{throw Error('MODEL_CREDENTIAL_MISSING');});f.r.queue();await f.fire();assert.equal(f.pending.size,0);assert.equal(f.r.snapshot().blockedReason,'MODEL_CREDENTIAL_MISSING');assert.equal(f.r.queue(),false);
  f.r.reset();f.r.restart=async()=>f.r.ready();assert(f.r.queue());await f.fire();assert.equal(f.r.snapshot().blockedReason,null);
});
test('A temporary credential-file I/O failure retains retryability without exposing its original text or cause',async t=>{
  const read=fs.readFile;let reads=0;
  t.mock.method(fs,'readFile',async(file,...args)=>{if(path.basename(String(file))==='.credentials.yaml'){reads++;throw Object.assign(Error('sensitive fixture text'),{code:'EBUSY'});}return read(file,...args);});
  let failure;await assert.rejects(readSourceCredentialReferences({sourceHome:root,sourceCwd:root},['FIXTURE_REFERENCE']),error=>{failure=error;return error.message==='SOURCE_CREDENTIALS_INVALID';});
  assert.equal(reads,1);assert.equal(workerRecoveryBlock(failure),null);assert.equal(failure.recoveryRetryable,true);assert.equal(failure.cause,undefined);assert.deepEqual(Object.keys(failure),[]);assert(!String(failure).includes('sensitive'));assert(!JSON.stringify(failure).includes('recoveryRetryable'));
  const f=workerFixture(async()=>{throw failure;});f.r.queue();await f.fire();assert.equal(f.pending.size,1);assert.equal(f.r.snapshot().blockedReason,null);f.r.stop();
});
test('Malformed credential configuration remains a permanent sanitized failure',async()=>{
  const dir=await fs.mkdtemp(path.join(root,'malformed-credentials-'));await fs.writeFile(path.join(dir,'.credentials.yaml'),'[sensitive fixture text');
  await assert.rejects(readSourceCredentialReferences({sourceHome:dir,sourceCwd:dir},['FIXTURE_REFERENCE']),error=>{
    assert.equal(error.message,'SOURCE_CREDENTIALS_INVALID');assert.equal(workerRecoveryBlock(error),'SOURCE_CREDENTIALS_INVALID');assert.equal(error.cause,undefined);assert(!String(error).includes('sensitive'));return true;
  });
});
for(const transient of [true,false])test('Official model reader preserves '+(transient?'temporary installation I/O':'permanent manifest validation')+' classification',async t=>{
  let reads=0;t.mock.method(fs,'readFile',async()=>{reads++;if(transient)throw Object.assign(Error('sensitive fixture path'),{code:'EIO'});return 'sensitive invalid JSON fixture';});
  await assert.rejects(readSourceModelConfiguration({sourceHome:root,sourceProfile:'web'}),error=>{
    assert.equal(error.message,'SOURCE_NATIVE_ADAPTER_UNSUPPORTED');assert.equal(workerRecoveryBlock(error),transient?null:'SOURCE_NATIVE_ADAPTER_UNSUPPORTED');assert.equal(error.cause,undefined);assert.deepEqual(Object.keys(error),[]);assert(!String(error).includes('sensitive'));return true;
  });assert.equal(reads,1);
});
test('Stopping low-frequency recovery cancels its timer and a stale callback cannot erase a newer timer',async()=>{
  let calls=0;const f=workerFixture(async()=>{calls++;throw Error('WORKER_START_FAILED');});f.r.queue();for(let i=0;i<6;i++)await f.fire();
  const stale=[...f.pending.values()][0].fn;f.r.stop();f.allowed=false;await stale();assert.equal(f.pending.size,0);assert.equal(calls,6);
  f.allowed=true;f.r.reset();f.r.queue();const timer=f.r.timer,nextAt=f.r.nextAt;await stale();assert.equal(f.r.timer,timer);assert.equal(f.r.nextAt,nextAt);assert.equal(f.pending.size,1);
});
test('A new incident waits for a cancelled in-flight attempt and ignores its late permanent failure',async()=>{
  let reject,calls=0;const f=workerFixture(()=>{calls++;return new Promise((_,no)=>{reject=no;});});f.r.queue();const old=f.fire();
  f.r.reset();assert.equal(f.r.queue(),false);assert.equal(calls,1);reject(Error('MODEL_CREDENTIAL_MISSING'));await old;
  assert.equal(f.r.snapshot().blockedReason,null);assert.equal(f.pending.size,1);f.r.restart=async()=>f.r.ready();await f.fire();assert.equal(f.pending.size,0);
});
test('Close cancels queued recovery; a late in-flight rejection cannot schedule another worker',async()=>{
  let reject;const f=workerFixture(()=>new Promise((_,no)=>{reject=no;}));f.r.queue();const pending=f.fire();f.r.stop();f.allowed=false;reject(Error('WORKER_START_FAILED'));await pending;assert.equal(f.pending.size,0);
});
test('Only sustained worker uptime resets the crash budget',async()=>{
  const f=workerFixture(async()=>f.r.ready());f.r.queue();await f.fire();f.advance(100);f.r.queue();assert.equal(f.r.attempts,2);await f.fire();f.advance(300000);f.r.queue();assert.equal(f.r.attempts,1);
});
test('Supervisor close cancels its recovery timer even without a worker or lease',async()=>{
  const supervisor=new RuntimeSupervisor({runtimeHome:path.join(root,'unused-supervisor')});supervisor.recordLifecycle=()=>{};let calls=0;supervisor.start=async()=>{calls++;};supervisor.recovery.queue();await supervisor.close();assert.equal(supervisor.recovery.timer,null);assert.equal(supervisor.closed,true);assert.equal(calls,0);
});
test('An explicit stop survives a failed pause RPC and a second journal reopen',async()=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'stop-')),supervisor=new RuntimeSupervisor({runtimeHome});
  supervisor.child={pid:0,exitCode:1,signalCode:null};supervisor.cookie='fixture';supervisor.control=async()=>{throw Error('WORKER_UNAVAILABLE');};
  await supervisor.close();const marker=path.join(runtimeHome,'become-human','recovery-stop.json');assert.equal(JSON.parse(await fs.readFile(marker,'utf8')).reason,'manual-stop');
  const file=path.join(runtimeHome,'fixture.sqlite'),id='fixture';let j=new ControlJournal(file);continuous(j,id);prepareRunRecovery(j,id);
  await applyRecoveryStop(j,id,marker);assert.equal(j.get(id).desired,'paused');assert.equal(j.value(id,'runRecovery'),null);assert.equal(j.value(id,'stopReason'),'user');await assert.rejects(fs.stat(marker),{code:'ENOENT'});j.close();
  j=new ControlJournal(file);try{prepareRunRecovery(j,id);assert.equal(completeRunRecovery(j,id),false);}finally{j.close();}
});
test('A rejected maintenance pause restores the prior stop intent and keeps a live worker running',async()=>{
  for(const prior of [null,JSON.stringify({version:1,id:'previous',reason:'manual-stop'})]){
    const runtimeHome=await fs.mkdtemp(path.join(root,'maintenance-')),supervisor=new RuntimeSupervisor({runtimeHome});
    const directory=path.join(runtimeHome,'become-human'),marker=path.join(directory,'recovery-stop.json');await fs.mkdir(directory);if(prior)await fs.writeFile(marker,prior);
    supervisor.child={pid:0,exitCode:null,signalCode:null};supervisor.cookie='fixture';supervisor.control=async()=>{throw Object.assign(Error('STALE_EPOCH'),{status:400});};
    await assert.rejects(supervisor.close({idleState:{sessionId:'fixture',cancelEpoch:1}}),/STALE_EPOCH/);assert.equal(supervisor.closed,false);assert.equal(supervisor.recoveryDisabled,false);
    if(prior)assert.equal(await fs.readFile(marker,'utf8'),prior);else await assert.rejects(fs.stat(marker),{code:'ENOENT'});supervisor.releaseRuntimeLease();
  }
});
test('An uncertain maintenance timeout keeps its stop intent',async()=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'maintenance-timeout-')),supervisor=new RuntimeSupervisor({runtimeHome});
  supervisor.child={pid:0,exitCode:null,signalCode:null};supervisor.control=async()=>{throw Error('WORKER_REQUEST_TIMEOUT');};
  await assert.rejects(supervisor.close({idleState:{sessionId:'fixture',cancelEpoch:1}}),/WORKER_REQUEST_TIMEOUT/);
  assert.equal(JSON.parse(await fs.readFile(path.join(runtimeHome,'become-human','recovery-stop.json'),'utf8')).reason,'maintenance');supervisor.releaseRuntimeLease();
});
test('Stopping an unavailable existing Human persists intent even when worker startup never completed',async()=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'unavailable-stop-')),supervisor=new RuntimeSupervisor({runtimeHome});await fs.mkdir(path.join(runtimeHome,'become-human'));await fs.writeFile(path.join(runtimeHome,'become-human','agent.json'),JSON.stringify({sessionId:'fixture'}));
  await supervisor.close();assert.equal(JSON.parse(await fs.readFile(path.join(runtimeHome,'become-human','recovery-stop.json'),'utf8')).reason,'manual-stop');assert.equal(supervisor.closed,true);assert.equal(supervisor.runtimeLease,null);
});
test('The existing close then explicit start contract reopens recovery without permitting a late close race',async t=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'restart-contract-')),supervisor=new RuntimeSupervisor({runtimeHome,sourceHome:path.join(root,'source-fixture'),runtimePort:65500});
  supervisor.child={pid:0,exitCode:1,signalCode:null};await supervisor.close();supervisor.closed=false;
  t.mock.method(globalThis,'fetch',async()=>{throw new TypeError('fixture has no listener');});let prepared=0;
  supervisor.prepare=async()=>{prepared++;assert.equal(supervisor.recoveryDisabled,false);throw Error('FIXTURE_PREPARED');};
  await assert.rejects(supervisor.start(),/FIXTURE_PREPARED/);assert.equal(prepared,1);assert.equal(supervisor.recoveryDisabled,false);
  let release,entered;const began=new Promise(resolve=>{entered=resolve;});supervisor.prepare=async()=>{entered();await new Promise(resolve=>{release=resolve;});};
  const starting=supervisor.start();const rejection=assert.rejects(starting,/RUNTIME_CLOSED/);await began;
  const closing=supervisor.close({preserveRun:true});release();await closing;await rejection;assert.equal(supervisor.closed,true);assert.equal(supervisor.recoveryDisabled,true);
});
test('Concurrent starts share one preparation and a transient first boot failure schedules recovery',async t=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'concurrent-start-')),supervisor=new RuntimeSupervisor({runtimeHome,sourceHome:path.join(root,'source-fixture'),runtimePort:65500});
  t.mock.method(globalThis,'fetch',async()=>{throw new TypeError('fixture has no listener');});let release,entered,prepares=0;const began=new Promise(resolve=>{entered=resolve;});
  supervisor.prepare=async()=>{prepares++;entered();await new Promise(resolve=>{release=resolve;});throw Error('WORKER_START_TIMEOUT');};
  const first=supervisor.start(),second=supervisor.start(),settled=Promise.allSettled([first,second]);await began;assert.equal(prepares,1);release();assert((await settled).every(r=>r.status==='rejected'));
  assert.equal(supervisor.health().recovery.requiresExplicitStart,false);assert(supervisor.recovery.nextAt);await supervisor.close({preserveRun:true});assert.equal(supervisor.recovery.timer,null);
});
test('A close holds the start fence while persisting its stop marker and concurrent closes share it',async()=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'closing-fence-')),supervisor=new RuntimeSupervisor({runtimeHome});supervisor.child={pid:0,exitCode:1,signalCode:null};
  supervisor.recordLifecycle=()=>{};
  let release,entered,writes=0;const began=new Promise(resolve=>{entered=resolve;});supervisor.persistStopIntent=async()=>{writes++;entered();await new Promise(resolve=>{release=resolve;});return null;};
  const closing=supervisor.close();await began;const second=supervisor.close();assert.equal(closing,second);await assert.rejects(supervisor.start(),/RUNTIME_CLOSED/);await assert.rejects(supervisor.start({recovering:true}),/RUNTIME_CLOSED/);
  assert.equal(writes,1);release();await closing;assert.equal(supervisor.closed,true);assert.equal(supervisor.recovery.timer,null);
});
test('Late ready and exit events from retired workers cannot mark a dead or replacement worker healthy',()=>{
  const supervisor=new RuntimeSupervisor({runtimeHome:path.join(root,'late-events')});supervisor.recordLifecycle=()=>{};
  const old={pid:1,exitCode:1,signalCode:null},current={pid:2,exitCode:null,signalCode:null};supervisor.child=old;
  assert.throws(()=>supervisor.workerReady(old,supervisor.lifecycleEpoch,{bootId:'old'}),/WORKER_UNAVAILABLE/);assert.equal(supervisor.recovery.readyAt,null);
  supervisor.child=current;supervisor.cookie='new-cookie';supervisor.workerReady(current,supervisor.lifecycleEpoch,{bootId:'new'});const exit=supervisor.lastExit;
  supervisor.workerExited(old,1,null);assert.equal(supervisor.lastExit,exit);assert.equal(supervisor.cookie,'new-cookie');assert.equal(supervisor.workerBootId,'new');assert.equal(supervisor.recovery.timer,null);
  supervisor.lifecycleEpoch++;assert.throws(()=>supervisor.workerReady(current,supervisor.lifecycleEpoch-1,{bootId:'late'}),/RUNTIME_CLOSED/);assert.equal(supervisor.workerBootId,'new');
});
test('A failed launch that could not stop its child never spawns an overlapping replacement',async()=>{
  const supervisor=new RuntimeSupervisor({runtimeHome:path.join(root,'stuck-start'),sourceHome:path.join(root,'source-fixture'),runtimePort:65500});let stops=0,prepared=0;
  supervisor.child={pid:1,exitCode:null,signalCode:null};supervisor.stopChild=async()=>{stops++;return false;};supervisor.prepare=async()=>{prepared++;};supervisor.recordLifecycle=()=>{};
  await assert.rejects(supervisor.start({recovering:true}),/WORKER_STOP_TIMEOUT/);assert.equal(stops,2);assert.equal(prepared,0);assert.equal(supervisor.child.pid,1);supervisor.recovery.stop();
});
test('A failed spawn without an OS pid is already stopped and cannot wedge recovery',async()=>{
  const supervisor=new RuntimeSupervisor({runtimeHome:path.join(root,'spawn-failed')});let kills=0;
  assert.equal(await supervisor.stopChild({__humanSpawnFailed:true,pid:undefined,exitCode:null,signalCode:null,kill(){kills++;}}),true);assert.equal(kills,0);
});
test('A stop marker remains durable when applying its journal transaction fails',async()=>{
  const dir=await fs.mkdtemp(path.join(root,'stop-failure-')),file=path.join(dir,'stop.json');await fs.writeFile(file,JSON.stringify({version:1,id:'fixture',reason:'maintenance'}));
  const j=new ControlJournal(':memory:'),id='fixture';try{continuous(j,id);const original=j.audit.bind(j);j.audit=()=>{throw Error('FIXTURE_COMMIT_FAILURE');};await assert.rejects(applyRecoveryStop(j,id,file),/FIXTURE_COMMIT_FAILURE/);assert.equal(j.get(id).desired,'running');assert(await fs.stat(file));j.audit=original;await applyRecoveryStop(j,id,file);assert.equal(j.value(id,'stopReason'),'maintenance');}finally{j.close();}
});
test('A replacement worker cannot overlap an unresolved external operation from its predecessor',async()=>{
  const runtimeHome=await fs.mkdtemp(path.join(root,'bridge-'));await fs.mkdir(path.join(runtimeHome,'become-human'));await fs.writeFile(path.join(runtimeHome,'become-human','agent.json'),JSON.stringify({sessionId:'fixture'}));
  const supervisor=new RuntimeSupervisor({runtimeHome}),sent=[],makeChild=()=>Object.assign(new EventEmitter(),{connected:true,send(message,callback){sent.push(message);callback();}});
  let release,signal,calls=0,started;const began=new Promise(resolve=>{started=resolve;});
  supervisor.capabilityHandler=async(_request,controllerSignal)=>{calls++;signal=controllerSignal;started();return new Promise(resolve=>{release=resolve;});};
  const old=makeChild();supervisor.child=old;supervisor.installCapabilityBridge(old);old.emit('message',{kind:'human-capability-request',id:'old-request',operation:'fixture',input:{},context:{agent:'fixture'}});await began;
  old.emit('exit');assert.equal(signal.aborted,true);const next=makeChild();supervisor.child=next;supervisor.installCapabilityBridge(next);
  next.emit('message',{kind:'human-capability-request',id:'new-request',operation:'fixture',input:{},context:{agent:'fixture'}});
  assert.equal(calls,1);assert(sent.some(message=>message.id==='new-request'&&message.error==='CAPABILITY_BRIDGE_BUSY'));
  release({done:true});await new Promise(resolve=>setImmediate(resolve));assert.equal(supervisor.capabilityActive.size,0);
});
test('Review errors distinguish transient, format, stale and permanent failures with a finite retry budget',()=>{
  assert.equal(reviewFailureKind('MODEL_EXECUTION_FAILED',{modelFailure:{category:'network'}}),'transient');
  assert.equal(reviewFailureKind('INVALID_TASK_OUTPUT'),'format');assert.equal(reviewFailureKind('STALE_MEMORY_BATCH'),'stale-source');
  assert.equal(reviewFailureKind('MODEL_EXECUTION_FAILED',{modelFailure:{category:'authentication',httpStatus:401}}),'permanent');
  let job={};for(let n=1;n<=4;n++){job={...job,...reviewFailureState(job,'REVIEW_INTERRUPTED',{},100)};assert.equal(job.retryCount,n);assert.equal(job.status,n===4?'failed':'retry-wait');}
});
async function reviewFixture(t){
  const dir=await fs.mkdtemp(path.join(root,'review-')),j=new ControlJournal(path.join(dir,'journal.sqlite')),id='fixture';continuous(j,id);
  j.safety=await SafetyLedger.open(path.join(dir,'safety'));await j.safety.configureBudget('fixture',1000000,0);
  const domain=new DomainMemory(j),autonomy=new AutonomyStore(j,domain);await autonomy.configure(id,{enabled:true,quotaEnabled:false,roundTimeoutMs:10000});
  let version=1,calls=0,applied=0,prepareHook=()=>{},response='{"memorySummary":null,"personaItems":[]}';
  const model={provider:'fixture',model:'fixture',maxTokens:256};
  const evidence=()=>[{id:'source-fixture',version,excerpt:'Synthetic isolated evidence.'}];
  const factory={journal:j,domain,autonomy,tickets:new Map(),allowCall:async()=>{},management:{options:()=>model,profile:()=>({name:'Fixture',interests:[]})},memoryLifecycle:{settings:()=>({enabled:false}),due:()=>({due:false}),eligible:()=>[]},personaDevelopment:{settings:()=>({enabled:true}),due:()=>true,evidence,snapshot:()=>({version,currentTraits:[]}),applyReview:()=>{applied++;return {review:{applied:0}};}}};
  const agent={id,factory,inbox:{nextTurn:[],nextStep:[]},desired:()=>j.get(id),session:{append(){}},flush:async()=>{},ctx:{sessionProjections:{stateOf:()=>({lastTurn:0})},llm:{prepareCall:async()=>{prepareHook();return {config:model,async *stream(){calls++;if(response instanceof Error)throw response;yield {type:'text-delta',index:0,text:response};yield {type:'usage',usage:{inputTokens:20,outputTokens:10}};yield {type:'finish',reason:{kind:'stop'}};}};}}}};
  t.after(()=>{j.safety.close();j.close();});
  return {j,id,factory,agent,get calls(){return calls;},get applied(){return applied;},set response(v){response=v;},set prepareHook(v){prepareHook=v;},bump(){version++;},retryNow(){const job=j.value(id,'developmentReview');j.put(id,'developmentReview',{...job,retryAt:Date.now()-1});},run:()=>runDevelopmentReview(agent,new AbortController().signal)};
}
test('A malformed review retries as a new request, rechecks budget, then commits once',async t=>{
  const f=await reviewFixture(t);f.response='not json';await f.run();const first=f.j.value(f.id,'developmentReview');assert.equal(first.status,'retry-wait');assert.equal(f.calls,1);assert.equal(await f.run(),false);assert.equal(f.calls,1);
  f.retryNow();f.response='{"memorySummary":null,"personaItems":[]}';const budget=f.factory.autonomy.budget.bind(f.factory.autonomy);f.factory.autonomy.budget=()=>({...budget(f.id),tokenLimit:0,reservedTokens:0});
  await f.run();const waiting=f.j.value(f.id,'developmentReview');assert.notEqual(waiting.id,first.id);assert.equal(waiting.status,'waiting-budget');assert.equal(f.calls,1);
  f.factory.autonomy.budget=budget;await f.run();assert.equal(f.calls,2);assert.equal(f.applied,1);assert.equal(f.j.value(f.id,'developmentReview').status,'completed');assert.equal(f.j.db.prepare('SELECT count(*) n FROM attempt').get().n,2);
});
test('Review restart marks the old job interrupted without replay and obtains a fresh reservation later',async t=>{
  const f=await reviewFixture(t);f.j.put(f.id,'developmentReview',{id:'development:old',status:'running',personaEnabled:true,batchId:null});initializeDevelopment(f.factory,f.id);
  const old=f.j.value(f.id,'developmentReview');assert.equal(old.status,'retry-wait');assert.equal(f.calls,0);initializeDevelopment(f.factory,f.id);assert.deepEqual(f.j.value(f.id,'developmentReview'),old);
  f.retryNow();await f.run();assert.notEqual(f.j.value(f.id,'developmentReview').id,old.id);assert.equal(f.calls,1);assert.equal(f.applied,1);
});
test('A source change while preparing a review prevents provider dispatch and schedules fresh evidence',async t=>{
  const f=await reviewFixture(t);f.prepareHook=()=>f.bump();await f.run();assert.equal(f.calls,0);assert.equal(f.applied,0);assert.equal(f.j.value(f.id,'developmentReview').failureKind,'stale-source');
  f.prepareHook=()=>{};f.retryNow();await f.run();assert.equal(f.calls,1);assert.equal(f.applied,1);
});
test('A network review failure retains its charged attempt and retries with fresh accounting',async t=>{
  const f=await reviewFixture(t);f.response=new TypeError('fetch failed');await f.run();const used=f.j.get(f.id).used,first=f.j.db.prepare('SELECT id,state,usage_confidence FROM attempt').get();assert.equal(first.state,'failed');assert.equal(first.usage_confidence,'unknown');assert.equal(f.j.value(f.id,'developmentReview').failureKind,'transient');
  f.retryNow();f.response='{"memorySummary":null,"personaItems":[]}';await f.run();assert(f.j.get(f.id).used>used);assert.equal(f.j.db.prepare('SELECT count(*) n FROM attempt').get().n,2);assert.equal(f.applied,1);
});
test('Exhausted review input stays stopped until its evidence changes or the owner retries',async t=>{
  const f=await reviewFixture(t);f.response='not json';await f.run();const failed=f.j.value(f.id,'developmentReview');
  f.j.put(f.id,'developmentReview',{...failed,status:'failed',retryCount:4,retryAt:null,manualRetryRequired:true});f.j.put(f.id,'developmentReviewLastAttemptAt',0);
  assert.equal(await f.run(),false);assert.equal(f.calls,1);
  f.bump();f.response='{"memorySummary":null,"personaItems":[]}';await f.run();assert.equal(f.calls,2);assert.equal(f.j.value(f.id,'developmentReview').status,'completed');
});
for(const exhausted of [false,true])test('The real driver executes independent work while a review is '+(exhausted?'exhausted':'backing off'),async t=>{
  const f=await reviewFixture(t);await f.factory.autonomy.configure(f.id,{quietStart:0,quietEnd:0});f.response='not json';
  for(let n=0;n<(exhausted?4:1);n++){if(n)f.retryNow();await f.run();}
  const review=f.j.value(f.id,'developmentReview');assert.equal(review.status,exhausted?'failed':'retry-wait');const calls=f.calls;
  f.j.put(f.id,'developmentReviewLastAttemptAt',0);const events=[];f.agent.session={id:f.id,append(type,data){events.push({seq:events.length,time:Date.now(),type,data});},snapshotEvents:()=>events};f.factory.config={};
  f.factory.behaviors=new BehaviorRegistry();let executed=0;f.factory.behaviors.register('independent-read',{version:1,title:'Independent read',description:'An isolated read after a failed review',inputSchema:{type:'object',properties:{},additionalProperties:false},execute:async()=>{executed++;return {status:'completed',summary:'Completed independently.'};}});
  const definition=f.factory.behaviors.definition(f.agent,'independent-read'),task=f.factory.autonomy.task(f.id,'behavior',{behaviorId:definition.id,behaviorFingerprint:definition.fingerprint,plan:{decision:'execute',input:{}}},f.factory.domain.persona(f.id).version);
  await HumanAgent.prototype.drive.call(f.agent,new AbortController().signal);
  assert.equal(executed,1);assert.equal(f.factory.autonomy.getTask(task.id).status,'completed');assert.equal(f.calls,calls);assert.equal(f.j.get(f.id).desired,'running');assert.equal(f.j.value(f.id,'autonomyPaused',false),false);assert.equal(f.j.value(f.id,'autonomyError',null),null);
});
async function selectionFixture(t){
  const {runAutonomyTurn}=await import('../plugins/become-human/autonomy.mjs');
  const {ReminderStore}=await import('../plugins/become-human/reminders.mjs');
  const f=await reviewFixture(t),events=[];
  await f.factory.autonomy.configure(f.id,{enabled:true,quotaEnabled:false,quietStart:0,quietEnd:0,learningEnabled:false,proactiveEnabled:false,socialEnabled:false});
  f.factory.config={provider:'fixture',model:'fixture'};
  f.factory.reminders=new ReminderStore(f.j);
  f.factory.management.skills={prompt:()=>''};
  f.factory.behaviors=new BehaviorRegistry();
  const unregister=f.factory.behaviors.register('idle-read',{version:1,title:'Read',description:'Synthetic read',inputSchema:{type:'object',properties:{},additionalProperties:false},opportunities:()=>[{question:'Read synthetic material'}],execute:async()=>assert.fail('WAIT must not execute')});
  f.agent.session={id:f.id,snapshotEvents:()=>events,append(type,data){events.push({type,data,time:Date.now()});}};
  f.response=JSON.stringify({decision:'wait',reason:'No new material.'});
  const run=()=>runAutonomyTurn(f.agent,new AbortController().signal);
  return {f,run,unregister};
}
test('A WAIT decision suppresses the same batch until expiry but admits a new event',async t=>{
  const {f,run}=await selectionFixture(t);
  await run();
  assert.equal(f.calls,1);
  assert.equal(f.factory.autonomy.deferred(f.id,JSON.parse(f.j.db.prepare('SELECT checkpoint FROM autonomy_task').get().checkpoint)).reason,'selection-wait');
  await run();
  assert.equal(f.calls,1);
  assert.equal(f.j.db.prepare('SELECT COUNT(*) AS n FROM autonomy_task').get().n,1);
  f.factory.autonomy.event(f.id,'new-evidence','configuration',{});
  await run();
  assert.equal(f.calls,2);
  const deferrals=f.j.value(f.id,'autonomyDeferrals',[]);
  f.j.put(f.id,'autonomyDeferrals',deferrals.map(row=>({...row,until:Date.now()-1})));
  await run();
  assert.equal(f.calls,3);
  assert.equal(f.j.get(f.id).desired,'running');
});
test('A selection waiting for quota keeps one request and refreshes the offer before dispatch',async t=>{
  const {f,run,unregister}=await selectionFixture(t);
  await f.factory.autonomy.configure(f.id,{quotaEnabled:true,tokenLimit:1024});
  await run();
  const request=f.factory.autonomy.pendingBudgetRequest(f.id);
  assert(request);assert.equal(f.calls,0);
  await run();
  assert.equal(f.factory.autonomy.pendingBudgetRequest(f.id).id,request.id);
  assert.equal(f.j.db.prepare('SELECT COUNT(*) AS n FROM autonomy_task').get().n,1);
  unregister();
  let executions=0;
  f.factory.behaviors.register('different-read',{version:1,title:'Other read',description:'New material',inputSchema:{type:'object',properties:{},additionalProperties:false},opportunities:()=>[{question:'Inspect the new material'}],execute:async()=>{executions++;return {status:'completed',summary:'New material checked'};}});
  f.prepareHook=()=>{
    const options=f.factory.autonomy.getTask(request.taskId).checkpoint.opportunities;
    assert.deepEqual(options.map(row=>row.behaviorId),['different-read']);
    f.response=JSON.stringify({opportunityId:options[0].opportunityId,plan:{decision:'execute',value:'Check new material',question:'Inspect the new material',input:{}}});
  };
  await f.factory.autonomy.grant(f.id,{mode:'once',tokens:100000,requests:0,days:1});
  await run();
  assert.equal(f.calls,1);assert.equal(executions,1);
  const task=f.factory.autonomy.getTask(request.taskId);
  assert.equal(task.status,'completed');assert.equal(task.checkpoint.behaviorId,'different-read');
});
console.log(JSON.stringify({scope:'Isolated SQLite, signed local ledger, synthetic providers and clocks; no production services or model calls.',root}));

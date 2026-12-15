// Opt-in final-package soak. Only homes made by verify-release-install are accepted.
// This uses a strict loopback synthetic provider, not a live supplier/model-quality test.
// node scripts/verify-release-soak.mjs --tgz <candidate> --home <QA-home> --hours 24 --output <evidence>
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {parseArgs,promisify} from 'node:util';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {ReleaseInstallHost,until,verifyArchiveFiles} from './verify-release-install.mjs';

const repository=path.resolve(import.meta.dirname,'..'),day=86400000,minute=60000;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const redact=value=>String(value).replace(/([?&]token=)[^\s"'<>]+/gi,'$1[redacted]').replace(/\bBearer\s+\S+/g,'Bearer [redacted]');
const alive=pid=>{if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}};
const within=(parent,child)=>{const relative=path.relative(parent,child);return relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
const json=file=>fs.readFile(file,'utf8').then(JSON.parse);
async function optionalJson(file){try{return await json(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function atomicJson(file,value){const temp=file+'.'+randomUUID()+'.tmp';const handle=await fs.open(temp,'wx');try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}try{await fs.rename(temp,file);}finally{await fs.unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}}
function localClock(at){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(at).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));return {date:parts.year+'-'+parts.month+'-'+parts.day,hour:Number(parts.hour),quiet:Number(parts.hour)>=23||Number(parts.hour)<7};}
// PowerShell startup can exceed ten seconds under desktop load. One bounded
// retry is for an expired sampler only. Never reuse a previous process record.
export async function readWindowsSample(command,{run=promisify(execFile),onTimeout}={}){
 const args=['-NoProfile','-NonInteractive','-Command',command];
 for(const timeout of [15000,25000]){
  try{
   const {stdout}=await run('powershell.exe',args,{windowsHide:true,timeout,maxBuffer:32768});
   const result=stdout.trim()?JSON.parse(stdout):[];
   return Array.isArray(result)?result:[result];
  }catch(error){
   if(!error.killed||error.signal!=='SIGTERM')throw error;
   await onTimeout?.(timeout);
   if(timeout===25000)throw Object.assign(Error('PROCESS_SAMPLE_TIMEOUT'),{cause:error});
  }
 }
}
async function processes(pids,onTimeout){
 const ids=[...new Set(pids.filter(pid=>Number.isSafeInteger(pid)&&pid>0))];if(!ids.length)return [];
 if(process.platform==='win32'){
  const command=`@(Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ pid=$_.Id; rss=$_.WorkingSet64; privateBytes=$_.PrivateMemorySize64; start=$_.StartTime.ToUniversalTime().ToString('o') } }) | ConvertTo-Json -Compress`;
  return readWindowsSample(command,{onTimeout});
 }
 return (await Promise.all(ids.map(async pid=>{try{const status=await fs.readFile('/proc/'+pid+'/status','utf8'),stat=await fs.readFile('/proc/'+pid+'/stat','utf8');return {pid,rss:Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]??0)*1024,start:stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]};}catch(error){if(error.code==='ENOENT')return null;throw error;}}))).filter(Boolean);
}
async function terminateOwned(pid,identity){
 if(!alive(pid))return;
 const current=(await processes([pid]))[0];assert(current&&current.start===identity.start,'Refusing to terminate a reused process id');
 if(process.platform==='win32'){const child=spawn('taskkill.exe',['/pid',String(pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});const [code]=await once(child,'exit');assert(code===0||!alive(pid),'Owned process termination failed');}
 else process.kill(pid,'SIGKILL');
 await until(()=>!alive(pid),10000);
}
async function validateHome(input,exe){
 const home=await fs.realpath(input),qaRoot=path.dirname(home),temporary=await fs.realpath(os.tmpdir()),verification=path.join(repository,'.dsh-verify');
 assert(['fresh','upgrade'].includes(path.basename(home))&&/^human-release-install-[A-Za-z0-9_-]+$/.test(path.basename(qaRoot)),'--home must be a fresh/upgrade QA home');
 assert(within(temporary,qaRoot)||within(verification,qaRoot),'QA home must belong to the temp or repository verification directory');
 assert.equal(path.resolve(input),home,'QA home may not be a linked or redirected directory');
 const profile=path.join(home,'profiles',exe?'desktop':'web'),manifest=await json(path.join(profile,'package.json'));
 assert.equal(manifest.name,'human-release-acceptance');assert(manifest.private&&manifest.dependencies?.['dsh-become-human-web'],'QA profile must contain an installed release');
 const installed=path.join(profile,'node_modules/dsh-become-human-web');assert.equal(await fs.realpath(installed),installed,'Release may not be a source junction');
 const manager=path.join(home,...(exe?['become-human-desktop']:[]),'become-human-manager'),runtime=path.join(manager,'runtime-home');
 for(const file of [path.join(runtime,'.human-running.lock'),path.join(runtime,'manager-process.json')]){
  const record=await optionalJson(file);if(!record)continue;const written=(await fs.stat(file)).mtimeMs;
  for(const pid of [record.pid,record.managerPid,record.workerPid])if(alive(pid)){
   const current=(await processes([pid]))[0],created=Date.parse(current?.start);
   // Windows can reuse a saved dead worker's pid for an unrelated process.
   // A process born after this record cannot belong to the recorded launch.
   assert(Number.isFinite(created)&&created>written+1000,'QA home still has an active or unverifiable process');
  }
 }
 return {home,profile,installed,manager,runtime};
}
async function acquireLease(home){
 // Serialize reclaim as well as creation. Never unlink a new owner's lease after
 // a concurrent stale-file check. An interrupted claim fails closed on rerun.
 const claimFile=path.join(home,'release-soak.claim'),claim=await fs.open(claimFile,'wx');
 try{
  const file=path.join(home,'release-soak.lock'),prior=await optionalJson(file);
  if(prior){assert.equal(prior.home,home);assert.equal(prior.kind,'human-release-soak');if(alive(prior.pid)){const current=(await processes([prior.pid]))[0];assert(prior.processStart&&current?.start&&prior.processStart!==current.start,'Another soak owns this home');}assert.equal((await fs.lstat(file)).isSymbolicLink(),false);await fs.unlink(file);}
  const processStart=(await processes([process.pid]))[0]?.start;assert(processStart,'Cannot establish process ownership');
  const lease={kind:'human-release-soak',home,pid:process.pid,processStart,nonce:randomUUID(),startedAt:new Date().toISOString()};const handle=await fs.open(file,'wx');try{await handle.writeFile(JSON.stringify(lease));await handle.sync();}finally{await handle.close();}
  return async()=>{const current=await optionalJson(file);if(current?.nonce===lease.nonce)await fs.unlink(file);};
 }finally{await claim.close();await fs.unlink(claimFile);}
}
function texts(value){if(typeof value==='string')return [value];if(Array.isArray(value))return value.flatMap(texts);return value&&typeof value==='object'?Object.values(value).flatMap(texts):[];}
function findObject(value,predicate){if(!value||typeof value!=='object')return null;if(predicate(value))return value;for(const child of Object.values(value)){const result=findObject(child,predicate);if(result)return result;}return null;}
// The regular chat path starts rolling up older turns after the history
// window is full. A summary is independent of the current owner message.
export function soakSummaryFixture(packet){
 const contract=packet?.outputContract, turns=packet?.input?.turns;
 if(!Array.isArray(turns)||!Array.isArray(contract?.onlySourceIds)||!Array.isArray(contract.topics))return null;
 const row=turns.flatMap(turn=>Array.isArray(turn?.rows)?turn.rows:[]).find(item=>
  typeof item?.id==='string'&&contract.onlySourceIds.includes(item.id)&&typeof item.text==='string'&&item.text.trim());
 assert(row,'Summary has no eligible source');
 const limit=Math.min(contract.maxItemTextChars??120,contract.maxTotalTextChars??120,120);
 return {topics:[{text:Array.from(row.text.trim()).slice(0,limit).join(''),sourceIds:[row.id]}],decisions:[],openQuestions:[],corrections:[]};
}
class SoakHost extends ReleaseInstallHost {
 constructor(options){super(options);this.requests=[];this.owned=new Map();}
 launch(args,ipc=false){
  // Web's CLI wrapper exits gracefully if its owning harness disappears.
  if(ipc&&!this.exe){args=[...args];const index=args.indexOf('-e');if(index>=0)args[index+1]="process.on('disconnect',()=>process.emit('SIGINT'));"+args[index+1];}
  const run=super.launch(args,ipc);run.child.on('error',()=>{});return run;
 }
 async prepare(){
  await super.prepare({existing:true});this.fixture.removeAllListeners('request');
  this.fixture.on('request',async(req,res)=>{
   try{
    assert.equal(req.socket.remoteAddress,'127.0.0.1');assert.equal(req.url,'/v1/chat/completions');assert.equal(req.method,'POST');assert.equal(req.headers.authorization,'Bearer isolated-fixture-only');
    let body='';for await(const part of req){body+=part;assert(Buffer.byteLength(body)<=2*1024*1024,'Fixture request too large');}const request=JSON.parse(body);assert.equal(request.model,this.model);
    const content=request.messages.flatMap(row=>texts(row.content)),objects=content.map(text=>{try{return JSON.parse(text);}catch{return null;}});
    const review=objects.map(value=>findObject(value,row=>Array.isArray(row.replyUnits))).find(Boolean),selection=objects.map(value=>findObject(value,row=>Array.isArray(row.opportunities))).find(Boolean),development=objects.map(value=>findObject(value,row=>Array.isArray(row.personaEvidence)&&'memoryBatch' in row)).find(Boolean);
    const summary=objects.map(soakSummaryFixture).find(Boolean);
    let reply,kind;
    if(summary){kind='conversation-summary';reply=summary;}
    else if(review){kind='review';reply={unitChecks:review.replyUnits.map(({id})=>({id,purpose:'answer',basis:'对应本次验收消息。'})),assessment:'确认接收消息。',decision:'accept',issues:[]};}
    else if(selection){kind='selection-wait';reply={decision:'wait',reason:'隔离验收 fixture，本轮没有额外操作。'};}
    else if(development){kind='development-review';reply={memorySummary:null,personaItems:[]};}
    else{assert(body.includes(this.ownerText),'Unexpected fixture request');kind='reply';reply={reply:this.answer};}
    this.calls.push(kind);this.requests.push({at:Date.now(),kind});const base={id:'chatcmpl-'+randomUUID(),created:Math.floor(Date.now()/1000),model:this.model},value=JSON.stringify(reply),usage={prompt_tokens:18,completion_tokens:9,total_tokens:27};
    if(request.stream){res.writeHead(200,{'content-type':'text/event-stream'});for(const packet of [{choices:[{index:0,delta:{role:'assistant',content:value},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'stop'}]},{choices:[],usage}])res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',...packet})+'\n\n');res.end('data: [DONE]\n\n');}
    else{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:value},finish_reason:'stop'}],usage}));}
   }catch(error){this.calls.push('unexpected:'+error.message);res.writeHead(400);res.end();}
  });
 }
 async observeProcesses(){
  const run=this.active;assert(run&&alive(run.child.pid),'Owned host exited');const metadata=await json(path.join(this.managerHome,'runtime-home/manager-process.json'));assert.equal(metadata.managerPid,run.child.pid,'Worker does not belong to this host');
  const rows=await processes([run.child.pid,metadata.workerPid],timeoutMs=>this.record('process-sample-timeout',{timeoutMs}));for(const row of rows)this.owned.set(row.pid,row);run.workerPid=metadata.workerPid;return {metadata,rows};
 }
 async close(){
  let failure;try{await super.close();}catch(error){failure=error;}
  try{for(const [pid,identity] of this.owned)if(alive(pid)){const current=(await processes([pid]))[0];if(current?.start===identity.start)await terminateOwned(pid,identity);}}
  finally{this.fixture?.closeAllConnections();if(this.fixture?.listening)await new Promise(resolve=>this.fixture.close(resolve));}
  if(failure)throw failure;
 }
}
function checkUnique(rows,key,label){const ids=rows.map(row=>row[key]);assert(ids.every(value=>value!==undefined),label+' missing identity');assert.equal(new Set(ids).size,ids.length,label+' duplicate identity');return ids;}
function rssTrend(heartbeats){const groups=new Map();for(const sample of heartbeats)for(const row of sample.processes??[]){if(row.pid!==sample.workerPid)continue;const key=row.pid+':'+row.start,group=groups.get(key)??[];group.push({elapsedMs:sample.elapsedMs,rss:row.rss});groups.set(key,group);}return [...groups].map(([process,samples])=>({process,samples:samples.length,first:samples[0].rss,last:samples.at(-1).rss,min:Math.min(...samples.map(s=>s.rss)),max:Math.max(...samples.map(s=>s.rss)),delta:samples.at(-1).rss-samples[0].rss,bytesPerHour:samples.length>1?(samples.at(-1).rss-samples[0].rss)*3600000/(samples.at(-1).elapsedMs-samples[0].elapsedMs):null}));}

export async function runSoak(options){
 assert(options.tgz&&options.home,'--tgz and --home are required');const hours=Number(options.hours??24);assert(Number.isFinite(hours)&&hours>0&&hours<=168,'--hours must be > 0 and <= 168');
 const tgz=await fs.realpath(options.tgz),exe=options.exe?await fs.realpath(options.exe):undefined,paths=await validateHome(options.home,exe),archiveFiles=await verifyArchiveFiles(tgz,paths.installed);
 const output=path.resolve(options.output??path.join(repository,'.dsh-verify/stable-release/soak',String(Date.now())));assert(!within(paths.home,output),'Evidence must be outside the installed home');await fs.mkdir(output,{recursive:true});
 const release=await acquireLease(paths.home),resultFile=path.join(output,'result.json'),abort=new AbortController(),started=Date.now(),monotonic=process.hrtime.bigint();
 const elapsed=()=>Number(process.hrtime.bigint()-monotonic)/1e6,report={schema:1,runId:randomUUID(),status:'starting',passed:false,qualifying:false,requestedHours:hours,startedAt:new Date(started).toISOString(),wallStartMs:started,clock:'Date.now and process.hrtime.bigint; no clock manipulation',archive:{file:tgz,sha256:sha(await fs.readFile(tgz)),filesVerified:archiveFiles},home:paths.home,platform:exe?'desktop':'web',provider:{kind:'strict-loopback-synthetic',realProviderCalls:0,meaning:'Transport, lifecycle and persistence only; not a live supplier or model quality soak.'},quietHours:{start:23,end:7,timeZone:'Asia/Shanghai',observed:false,nextDayWake:false},checks:{},heartbeats:[],events:[],workloads:[],errors:[]};
 let host,closing,heartbeatAt=0,workloadAt=0,lastQuiet=null,quietCalls=0,quietTick=0,quietDate=null,unavailableSince=null,stoppedBySignal=false;
 const persist=()=>atomicJson(resultFile,{...report,elapsedMs:elapsed(),wallElapsedMs:Date.now()-started,rssTrend:rssTrend(report.heartbeats)});
 const record=async(kind,data={})=>{report.events.push({at:new Date().toISOString(),elapsedMs:elapsed(),kind,...data});await persist();};
 const cleanup=()=>closing??=(async()=>{await host?.close();})();
 const interrupt=signal=>{stoppedBySignal=true;report.interruptedBy=signal;report.status='interrupted';report.passed=false;report.qualifying=false;abort.abort(Error(signal));void cleanup().catch(error=>{report.errors.push({phase:'signal-cleanup',code:redact(error.message)});});};
 const fatal=error=>{report.errors.push({phase:'uncaught',code:redact(error?.message??error)});abort.abort(error instanceof Error?error:Error(String(error)));void cleanup().catch(()=>{});};
 const signals=new Map(['SIGINT','SIGTERM'].map(signal=>[signal,()=>interrupt(signal)]));for(const [signal,fn] of signals)process.on(signal,fn);process.on('uncaughtException',fatal);process.on('unhandledRejection',fatal);
 const waitFor=(fn,ms=90000)=>until(async()=>{abort.signal.throwIfAborted();return fn();},ms);
 const wait=ms=>delay(ms,undefined,{signal:abort.signal});
 async function invariants(){
  const snapshot=await host.read('export');assert.equal(snapshot.sessionId,host.sessionId);
  const messageIds=checkUnique(snapshot.messages,'seq','messages'),memoryIds=checkUnique(snapshot.memories,'id','memories');checkUnique(snapshot.toolJobs,'id','tool jobs');checkUnique(snapshot.reminders,'id','scheduled tasks');
  for(const work of report.workloads){assert.equal(snapshot.messages.filter(m=>m.kind==='user'&&m.text===work.input).length,1,'Owner message replayed or lost');assert.equal(snapshot.messages.filter(m=>m.kind==='assistant'&&m.text===work.answer).length,1,'Assistant response replayed or lost');assert.equal(snapshot.memories.filter(m=>m.type==='episode'&&JSON.stringify(m).includes(work.input)).length,1,'Owner memory replayed or lost');if(work.reminderId){const task=snapshot.reminders.find(r=>r.id===work.reminderId);assert(task&&task.status==='committed','Scheduled task lost or not delivered');assert.equal(snapshot.messages.filter(m=>m.text.includes(work.reminderText)).length,1,'Scheduled task replayed');}}
  for(const id of report.baseline?.messageIds??[])assert(messageIds.includes(id),'Prior message lost');for(const id of report.baseline?.memoryIds??[])assert(memoryIds.includes(id),'Prior memory lost');
  return {messageIds,memoryIds,toolJobs:snapshot.toolJobs.length,scheduledTasks:snapshot.reminders.length};
 }
 async function workload(){
  const index=report.workloads.length+1;host.ownerText=`跨日隔离验收 ${report.runId} 第${index}次`;host.answer=`跨日验收已收到 ${report.runId} ${index}`;
  const input=host.ownerText,answer=host.answer,requestId=randomUUID();await host.control('message',{requestId,text:input});
  await waitFor(async()=>{const c=await host.read('chat-state');return !c.agentBusy&&c.messages.some(m=>m.kind==='assistant'&&m.text===answer);});
  const reminderText=`隔离定时回执 ${report.runId} ${index}`;await host.pause();await host.control('reminder-create',{requestId:randomUUID(),dueAt:Date.now()+31000,text:reminderText});
  const exported=await host.read('export'),reminder=exported.reminders.find(r=>r.text===reminderText);assert(reminder);await host.control('start');
  await waitFor(async()=>{const e=await host.read('export');return e.reminders.find(r=>r.id===reminder.id)?.status==='committed';});
  report.workloads.push({index,input,answer,requestId,reminderId:reminder.id,reminderText,at:new Date().toISOString()});await invariants();await record('workload-completed',{index,requestId,reminderId:reminder.id});
 }
 async function crashAndRecover(expected){
  const observation=await host.observeProcesses(),pid=observation.metadata.workerPid,identity=observation.rows.find(row=>row.pid===pid);assert(identity,'Owned worker identity unavailable');
  const before=await host.read('state');await record('worker-crash-requested',{pid,bootId:before.bootId,expectedDesired:expected});await terminateOwned(pid,identity);
  const recovered=await waitFor(async()=>{const s=await host.read('state');if(s.status==='unavailable'||!s.bootId||s.bootId===before.bootId)return false;assert.equal(s.sessionId,host.sessionId);return s;},120000);
  assert.equal(recovered.desired,expected);assert.equal(recovered.manager.health.lastExit.expected,false,'Crash must be reported as unexpected');const after=await host.observeProcesses();assert.notEqual(after.metadata.workerPid,pid);await invariants();await record('worker-recovered',{pid:after.metadata.workerPid,bootId:recovered.bootId,desired:expected});
 }
 try{
  await persist();abort.signal.throwIfAborted();host=new SoakHost({home:paths.home,exe,cache:path.resolve(options['cache-dir']??path.join(repository,'.dsh-verify/stable-release/install-cache')),record});await host.prepare();abort.signal.throwIfAborted();await host.start();abort.signal.throwIfAborted();await host.observeProcesses();await host.pause();
  const state=await host.read('state');report.version=state.manager.version;report.hostVersion=host.hostVersion;report.sessionId=host.sessionId;
  await host.control('autonomy-configure',{expectedRevision:state.management.revision,settings:{enabled:true,learningEnabled:false,proactiveEnabled:false,socialEnabled:false,searchEnabled:false,goalProposalsEnabled:false,goalAutoActivateEnabled:false,initiativeIntervalMs:0,quotaEnabled:false,wakeIntervalMs:10000,quietStart:23,quietEnd:7,quietTimeZone:'Asia/Shanghai'}});
  await host.control('start');await workload();report.baseline=await invariants();await crashAndRecover('running');report.checks.unexpectedWorkerRecovery=true;
  await host.pause();const calls=host.calls.length;await crashAndRecover('paused');await wait(21000);assert.equal((await host.read('chat-state')).desired,'paused');assert.equal(host.calls.length,calls,'Explicit pause issued a model request');report.checks.manualPausePreserved=true;await host.control('start');
  report.status='observing';await record('observation-started');heartbeatAt=elapsed();
  const cadence=hours>=24?minute:Math.min(minute,Math.max(2000,hours*3600000/3));report.heartbeatCadenceMs=cadence;
  while(elapsed()<hours*3600000||report.heartbeats.length<2){
   abort.signal.throwIfAborted();const now=Date.now(),local=localClock(now),heartbeatDue=elapsed()>=heartbeatAt;
   if(heartbeatDue){
    let state;try{state=await host.read('state');}catch(error){state={status:'unavailable'};report.errors.push({phase:'heartbeat',at:new Date().toISOString(),code:redact(error.message)});}
    const available=state.status!=='unavailable'&&state.sessionId===host.sessionId;
    if(!available){unavailableSince??=elapsed();assert(elapsed()-unavailableSince<20*minute,'Worker unavailable for over 20 minutes');}
    else{unavailableSince=null;assert.equal(state.desired,'running','Continuous intent unexpectedly paused');assert(!state.autonomy?.paused&&!state.autonomy?.error,'Autonomy entered protection pause');assert(!state.manager?.health?.recovery?.blockedReason,'Worker recovery blocked');}
    const observation=await host.observeProcesses(),sampledWall=Date.now(),sampledElapsed=elapsed(),sample={at:new Date(sampledWall).toISOString(),wallMs:sampledWall,elapsedMs:sampledElapsed,clockDriftMs:sampledWall-started-sampledElapsed,localDate:local.date,quiet:local.quiet,available,workerPid:observation.metadata.workerPid,processes:observation.rows,desired:state.desired??null,bootId:state.bootId??null,nextTickAt:state.nextTickAt??null,run:state.run??null,health:state.manager?.health??null,modelRequests:host.calls.length};
    if(available){sample.records=await invariants();if(local.quiet&&state.run?.activity==='安静时段'){report.quietHours.observed=true;if(lastQuiet===true)assert.equal(host.calls.length,quietCalls,'Background model activity during natural quiet hours');else quietDate=local.date;quietCalls=host.calls.length;quietTick=state.nextTickAt;}
     if(report.quietHours.observed&&!local.quiet&&quietTick>0&&now>=quietTick&&state.nextTickAt>quietTick&&local.date!==localClock(started).date){report.quietHours.nextDayWake=true;report.quietHours.wakeEvidence={at:sample.at,priorQuietDate:quietDate,awakeDate:local.date,priorNextTickAt:quietTick,nextTickAt:state.nextTickAt};}lastQuiet=local.quiet;}
    report.heartbeats.push(sample);heartbeatAt+=cadence;assert(!host.calls.some(c=>c.startsWith('unexpected:')),'Fixture rejected an unexpected request');await persist();
   }
   if(heartbeatDue&&!local.quiet&&elapsed()>=workloadAt){if(workloadAt!==0)await workload();workloadAt=elapsed()+3600000;}
   await wait(Math.min(1000,Math.max(100,heartbeatAt-elapsed())));
  }
  await invariants();report.archive.filesVerifiedAtEnd=await verifyArchiveFiles(tgz,paths.installed);assert.equal(sha(await fs.readFile(tgz)),report.archive.sha256,'Candidate archive changed');
  report.checks.uniqueMessagesMemoriesTasks=true;report.checks.finalPackageUnchanged=true;report.checks.rssObserved=report.heartbeats.filter(row=>row.processes.some(p=>p.pid===row.workerPid&&p.rss>0)).length>=2;
  report.checks.realCrossDay=localClock(Date.now()).date!==localClock(started).date;report.checks.realDuration24h=elapsed()>=day&&Date.now()-started>=day;
  abort.signal.throwIfAborted();report.passed=true;report.status='completed';report.qualifying=hours>=24&&report.checks.realDuration24h&&report.checks.realCrossDay&&report.quietHours.observed&&report.quietHours.nextDayWake&&report.checks.rssObserved&&report.checks.unexpectedWorkerRecovery&&report.checks.manualPausePreserved&&!report.errors.length;
  report.nonQualificationReasons=Object.entries({shortRequestedDuration:hours<24,elapsedUnder24h:!report.checks.realDuration24h,noDateBoundary:!report.checks.realCrossDay,noNaturalQuiet:!report.quietHours.observed,noNaturalWake:!report.quietHours.nextDayWake,noRssTrend:!report.checks.rssObserved,recordedErrors:!!report.errors.length}).filter(([,v])=>v).map(([key])=>key);
 }catch(error){report.status=stoppedBySignal?'interrupted':'failed';report.passed=false;report.qualifying=false;report.errors.push({phase:'run',code:redact(error.message)});process.exitCode=stoppedBySignal?130:1;}
 finally{
  try{await cleanup();await host?.close();report.checks.ownedProcessesClosed=true;}catch(error){report.errors.push({phase:'cleanup',code:redact(error.message)});report.passed=false;report.qualifying=false;report.status='failed';process.exitCode=1;}
  if(stoppedBySignal){report.status='interrupted';report.passed=false;report.qualifying=false;process.exitCode=130;}
  report.rssAssessment='Observed process RSS trend only; no memory-leak threshold or real-provider quality claim.';
  report.finishedAt=new Date().toISOString();report.provider.requests=host?.calls.length??0;report.provider.requestKinds=host?.calls??[];await persist();await release();for(const [signal,fn] of signals)process.off(signal,fn);process.off('uncaughtException',fatal);process.off('unhandledRejection',fatal);console.log(JSON.stringify({result:resultFile,passed:report.passed,qualifying:report.qualifying,elapsedMs:elapsed(),status:report.status}));
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const {values}=parseArgs({options:{tgz:{type:'string'},home:{type:'string'},exe:{type:'string'},'cache-dir':{type:'string'},output:{type:'string'},hours:{type:'string',default:'24'}}});await runSoak(values);}

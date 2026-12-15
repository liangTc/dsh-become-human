import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {resolveDshEntry,nodeChild} from './dsh-launch.mjs';
import {createServer} from 'node:net';
import {randomBytes,randomInt} from 'node:crypto';
import {prepareRuntimeProfile} from './runtime-profile.mjs';
import {readSourceModelConfiguration} from './source-models.mjs';
import {readSourceCredentialReferences} from './source-credentials.mjs';
import {runtimeAttachmentLimits} from './runtime/multimodal.mjs';
import {workerRequest} from './worker-request.mjs';
import {WorkerRecovery} from './worker-recovery.mjs';
export {readSourceModelConfiguration} from './source-models.mjs';
import {OperationsLog,operationsLogPolicy,safeOperationCode,assertOfflineStoreUnlocked,acquireRunningLock,releaseRunningLock,assertRunningLock} from './operations-log.mjs';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function availablePort(){
  // Some Windows ephemeral ranges include ports rejected by Fetch (e.g. 6669).
  for(let attempt=0;attempt<32;attempt++){
    const port=randomInt(49152,65536);
    try{
      await new Promise((resolve,reject)=>{const server=createServer();server.once('error',reject);server.listen({host:'127.0.0.1',port,exclusive:true},()=>server.close(error=>error?reject(error):resolve()));});
      return port;
    }catch(error){if(error.code!=='EADDRINUSE'&&error.code!=='EACCES')throw error;}
  }
  throw new Error('RUNTIME_NO_AVAILABLE_PORT');
}
export class RuntimeSupervisor {
  constructor(config){this.config=config;this.autoPort=config.runtimePort===undefined;this.cookie=null;this.child=null;this.closed=false;this.closing=null;this.lifecycleEpoch=0;this.base=config.runtimePort?'http://127.0.0.1:'+config.runtimePort:null;this.waiting=null;this.managerBootId=crypto.randomUUID();this.startedAt=Date.now();this.workerBootId=null;this.lastExit=null;this.lastRequestError=null;this.logs=new OperationsLog(config.runtimeHome,()=>({managerBootId:this.managerBootId,workerBootId:this.workerBootId,managerPid:process.pid,workerPid:this.child?.pid??null}));this.recoveryDisabled=false;this.recovery=new WorkerRecovery({restart:()=>this.start({recovering:true}),allowed:()=>!this.closed&&!this.closing&&!this.recoveryDisabled,unhealthy:()=>!!this.child&&(this.child.exitCode!==null||this.child.signalCode!==null),record:(kind,data)=>this.recordLifecycle(kind,data)});}
  recordLifecycle(kind,data={}){return this.logs.lifecycle(kind,data);}
  async persistStopIntent(reason){
    this.acquireRuntimeLease();
    const directory=path.join(this.config.runtimeHome,'become-human');await fs.mkdir(directory,{recursive:true});
    if(await fs.realpath(directory)!==directory)throw Error('LINKED_RUNTIME_HOME');
    const target=path.join(directory,'recovery-stop.json'),temporary=target+'.'+crypto.randomUUID()+'.tmp';
    const previous=await fs.readFile(target,'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;}),id=crypto.randomUUID();
    const file=await fs.open(temporary,'wx',0o600);
    try{await file.writeFile(JSON.stringify({version:1,id,reason,created:Date.now()}));await file.sync();}finally{await file.close();}
    await fs.rename(temporary,target);
    return {id,target,previous};
  }
  async restoreStopIntent(intent){
    if(!intent)return;
    let current;try{current=JSON.parse(await fs.readFile(intent.target,'utf8'));}catch(error){if(error.code==='ENOENT')return;throw error;}
    if(current.id!==intent.id)return;
    if(intent.previous===null){await fs.unlink(intent.target);return;}
    const temporary=intent.target+'.'+crypto.randomUUID()+'.tmp',file=await fs.open(temporary,'wx',0o600);
    try{await file.writeFile(intent.previous);await file.sync();}finally{await file.close();}await fs.rename(temporary,intent.target);
  }
  acquireRuntimeLease(){if(this.runtimeLease){assertRunningLock(this.runtimeLease);return;}this.runtimeLease=acquireRunningLock(this.config.runtimeHome);this.logs.lease=this.runtimeLease;}
  releaseRuntimeLease(){releaseRunningLock(this.runtimeLease);this.runtimeLease=null;this.logs.lease=null;}
  async stopChild(child){if(!child||child.__humanSpawnFailed||child.exitCode!==null||child.signalCode!==null)return true;child.__humanStopRequested=true;const ended=new Promise(resolve=>child.once('exit',resolve));child.kill();await Promise.race([ended,sleep(5000)]);return child.exitCode!==null||child.signalCode!==null;}
  installCapabilityBridge(child){
    // Keep this gate across worker generations: aborting an old request does
    // not prove an external operation has stopped or its outcome is known.
    const active=this.capabilityActive??=new Map();
    const send=message=>{if(child.connected)child.send(message,()=>{});};
    child.on('message',async message=>{
      if(message?.kind==='human-capability-cancel'){const pending=active.get(message.id);if(pending?.child===child)pending.controller.abort(new Error('CAPABILITY_CANCELLED'));return;}
      if(message?.kind!=='human-capability-request')return;
      const {id,operation,input,context}=message;
      const reject=code=>send({kind:'human-capability-result',id,error:code});
      if(this.closed||this.child!==child||typeof id!=='string'||id.length>64||typeof operation!=='string'||!context||Buffer.byteLength(JSON.stringify(message))>65536)return reject('INVALID_CAPABILITY_REQUEST');
      // Cancellation never releases this gate before the Host operation really
      // settles. A late external side effect cannot overlap a new operation.
      if(active.size)return reject('CAPABILITY_BRIDGE_BUSY');
      const controller=new AbortController();active.set(id,{controller,child});
      try{
        const identity=JSON.parse(await fs.readFile(path.join(this.config.runtimeHome,'become-human/agent.json'),'utf8'));
        if(context.agent!==identity.sessionId||typeof this.capabilityHandler!=='function')throw new Error('CAPABILITY_BRIDGE_UNAVAILABLE');
        const result=await this.capabilityHandler({operation,input,context},controller.signal);
        if(Buffer.byteLength(JSON.stringify(result??null))>524288)throw new Error('CAPABILITY_RESULT_TOO_LARGE');
        send({kind:'human-capability-result',id,result});
      }catch(error){reject(safeOperationCode(error,'CAPABILITY_BRIDGE_FAILED'));}
      finally{if(active.get(id)?.controller===controller)active.delete(id);}
    });
    child.once('exit',()=>{for(const pending of active.values())if(pending.child===child)pending.controller.abort(new Error('CAPABILITY_BRIDGE_DISCONNECTED'));});
  }
  health(state){
    const alive=!!this.child&&this.child.exitCode===null&&this.child.signalCode===null,available=alive&&!!this.cookie&&!this.closed;
    const recovery=this.recovery.snapshot();
    return {status:this.closed?'closed':this.waiting?'starting':!available?'unavailable':this.lastRequestError||this.logs.lastError?'degraded':'healthy',managerBootId:this.managerBootId,workerBootId:this.workerBootId,managerPid:process.pid,workerPid:this.child?.pid??null,startedAt:this.startedAt,lastReadyAt:this.lastReadyAt??null,lastExit:this.lastExit,lastError:this.lastRequestError??(this.lastError?{at:this.lastErrorAt??null,code:this.lastError}:null),logError:this.logs.lastError,logs:operationsLogPolicy,recovery:{policy:'continuous-backoff',requiresExplicitStart:!!recovery.blockedReason,...recovery,canRestart:!this.waiting&&!this.closing,canResume:available&&!this.closing&&state?.desired==='paused'&&!state?.agentBusy&&!state?.retiring,reason:!available?'worker-unavailable':state?.desired==='paused'?(state?.stopReason??'cold-start'):null}};
  }
  assertStarting(epoch,child){
    if(this.closed||this.closing||this.recoveryDisabled||this.lifecycleEpoch!==epoch)throw new Error('RUNTIME_CLOSED');
    if(child&&(this.child!==child||child.exitCode!==null||child.signalCode!==null))throw new Error('WORKER_UNAVAILABLE');
  }
  workerReady(child,epoch,state){
    this.assertStarting(epoch,child);this.workerBootId=state.bootId??null;this.lastReadyAt=Date.now();this.recovery.ready();child.__humanReady=true;
    this.recordLifecycle('worker-ready',{sessionId:state.sessionId,desired:state.desired,recoveryPolicy:'continuous-backoff'});
  }
  workerExited(child,exitCode,signal){
    const exit={at:Date.now(),exitCode,signal:signal??null,expected:this.closed||child.__humanStopRequested===true};
    if(this.child===child){this.lastExit=exit;if(!exit.expected){this.lastError=signal?'WORKER_EXIT_SIGNAL':'WORKER_EXIT_'+exitCode;this.lastErrorAt=exit.at;}this.cookie=null;}
    this.recordLifecycle('worker-exited',{...exit,workerPid:child.pid??null});
    if(this.child===child&&!exit.expected&&!this.waiting)this.recovery.queue();
  }
  async prepare(){
    const c=this.config;if(!path.isAbsolute(c.runtimeHome)||!path.isAbsolute(c.sourceHome)||c.runtimeHome===c.sourceHome)throw new Error('INVALID_RUNTIME_HOME');
    assertOfflineStoreUnlocked(c.runtimeHome);
    this.acquireRuntimeLease();
    if(!/^[a-zA-Z0-9_-]+$/.test(c.sourceProfile)||!/^[a-zA-Z0-9_-]+$/.test(c.runtimeProfile)||!Number.isInteger(c.runtimePort)||c.runtimePort<1024||c.runtimePort>65535)throw new Error('INVALID_RUNTIME_CONFIG');
    await fs.mkdir(c.runtimeHome,{recursive:true});if(await fs.realpath(c.runtimeHome)!==path.resolve(c.runtimeHome))throw new Error('LINKED_RUNTIME_HOME');
    const source=await readSourceModelConfiguration(c);
    const requested={provider:c.provider??source.defaultRoute?.provider,model:c.model??source.defaultRoute?.model};
    let selected=source.models.find(route=>route.provider===requested.provider&&route.model===requested.model);
    // A saved initial model may have been removed after Human selected another.
    // Boot the host with a valid route, but keep Human pinned. The model gateway
    // rejects any absent route until the owner selects a replacement.
    if(!selected?.credentialReady&&c.restoreModelSelection&&requested.provider&&requested.model){
      selected=source.models.find(route=>route.credentialReady)??selected;
    }
    if(!selected)throw new Error('MODEL_ROUTE_REQUIRES_SETUP');
    if(!selected.credentialReady)throw new Error('MODEL_CREDENTIAL_MISSING');
    const providerId=selected.provider,modelId=selected.model;
    const native=selected.adapter==='deepseek-native';
    const original=(native?source.nativeProviders:source.providers)[providerId];
    if(!original)throw new Error('MODEL_ROUTE_REQUIRES_SETUP');
    const provider=structuredClone(original);
    if(!provider.apiKeyEnv)throw new Error('MODEL_CREDENTIAL_REFERENCE_MISSING');
    provider.retryPolicy={mode:'normal',maxRetries:0};
    const safeProviders=Object.create(null);for(const [key,value] of Object.entries(source.readyProviders)){const clean=structuredClone(value);clean.retryPolicy={mode:'normal',maxRetries:0};safeProviders[key]=clean;}
    const safeNativeProviders=Object.create(null);for(const [key,value] of Object.entries(source.readyNativeProviders)){const clean=structuredClone(value);clean.retryPolicy={mode:'normal',maxRetries:0};safeNativeProviders[key]=clean;}
    (native?safeNativeProviders:safeProviders)[providerId]=provider;
    const readyRoutes=source.models.filter(route=>route.credentialReady),seen=new Set();
    this.modelCapabilities=readyRoutes.filter(route=>{const key=JSON.stringify([route.provider,route.model]);if(seen.has(key))return false;seen.add(key);return true;}).map(({provider,model,adapter,reasoningEfforts,inputModalities})=>({provider,model,adapter,...(reasoningEfforts?{reasoningEfforts}: {}),...(inputModalities?{inputModalities}: {})}));
    this.allowedRoutes=this.modelCapabilities.map(({provider,model})=>({provider,model}));
    const profile=path.join(c.runtimeHome,'profiles',c.runtimeProfile);await fs.mkdir(path.join(profile,'node_modules'),{recursive:true});
    for(const [name,target] of [['dsh-become-human-web',import.meta.dirname],['dsh-become-human-runtime',path.join(import.meta.dirname,'runtime-bundle')]]){
      const link=path.join(profile,'node_modules',name);
      const linkType=process.platform==='win32'?'junction':'dir';
      try{await fs.symlink(target,link,linkType);}catch(e){if(e.code!=='EEXIST')throw e;const existing=await fs.lstat(link);if(!existing.isSymbolicLink())throw new Error('PROFILE_PACKAGE_CONFLICT');if(await fs.realpath(link)!==await fs.realpath(target)){await fs.unlink(link);await fs.symlink(target,link,linkType);}}
    }
    const patch=[{id:'attachment-local',config:runtimeAttachmentLimits},{id:'llm-pi-ai',config:{providers:safeProviders}},{id:'llm-deepseek',name:'@deepseek-ai/dsh-llm-deepseek-api-key',disabled:!safeNativeProviders['deepseek-official'],config:safeNativeProviders['deepseek-official']??{}},{id:'agent-default-model',config:{provider:providerId,model:modelId}},{id:'become-human',config:{...requested,allowedRoutes:this.allowedRoutes,modelCapabilities:this.modelCapabilities,...(c.legacyQuietHours?{legacyQuietHours:c.legacyQuietHours}:{}),tokenBudget:c.tokenBudget,localQuotaEnabled:false,budgetRound:c.budgetRound,maxCycles:c.maxCycles,intervalMs:c.intervalMs,interactiveOnly:c.interactiveOnly}},...['hmr','session-title-llm','session-log-deepseek','session-log-download','plugin-package-inventory-deepseek','desktop-product-telemetry','product-analytics','session-telemetry-otel','ui-settings-account','account-controller'].map(id=>({id,disabled:true}))];
    await prepareRuntimeProfile(profile,patch);await fs.writeFile(path.join(c.runtimeHome,'runtime-selection.json'),JSON.stringify({...requested,apiKeyEnv:provider.apiKeyEnv,apiKeyEnvs:[...new Set([...Object.values(safeProviders),...Object.values(safeNativeProviders)].map(p=>p.apiKeyEnv))]}));
    this.selection=requested;this.recordRefs=source.recordRefs;this.preparingRevision=source.runtimeRevision;
  }
  async start({recovering=false}={}){
    if(this.closed||this.closing||recovering&&this.recoveryDisabled)throw new Error('RUNTIME_CLOSED');
    if(this.waiting)return this.waiting;
    if(this.child&&this.child.exitCode===null&&this.child.signalCode===null&&(!recovering||this.child.__humanReady))throw new Error('WORKER_ALREADY_RUNNING');
    if(!recovering){if(this.closed)throw new Error('RUNTIME_CLOSED');this.recoveryDisabled=false;this.recovery.reset();}
    let startingChild,startFailure;const epoch=this.lifecycleEpoch;
    this.waiting=(async()=>{
      if(this.closed)throw new Error('RUNTIME_CLOSED');
      // A timed-out launch may have resisted termination. Never overlap it;
      // subsequent slow probes retry termination before starting a replacement.
      if(this.child&&this.child.exitCode===null&&this.child.signalCode===null){if(!await this.stopChild(this.child))throw new Error('WORKER_STOP_TIMEOUT');this.assertStarting(epoch);}
      if(!path.isAbsolute(this.config.runtimeHome)||!path.isAbsolute(this.config.sourceHome)||this.config.runtimeHome===this.config.sourceHome)throw new Error('INVALID_RUNTIME_HOME');
      assertOfflineStoreUnlocked(this.config.runtimeHome);
      this.acquireRuntimeLease();
      this.lastError=null;this.lastRequestError=null;this.workerBootId=null;
      this.recordLifecycle('runtime-start-requested',{recoveryPolicy:'continuous-backoff',recovering});
      if(this.autoPort){this.config.runtimePort=await availablePort();this.base='http://127.0.0.1:'+this.config.runtimePort;}
      // An occupied port is never adopted: only this manager's child is trusted.
      const occupied=await fetch(this.base,{signal:AbortSignal.timeout(800)}).then(()=>true,error=>{if(error.cause?.message==='bad port')throw new Error('RUNTIME_PORT_BLOCKED_BY_FETCH');return false;});if(occupied)throw new Error('RUNTIME_PORT_ALREADY_IN_USE');
      await this.prepare();
      this.assertStarting(epoch);
      const launchFile=path.join(this.config.runtimeHome,'become-human/launch.json');
      await fs.unlink(launchFile).catch(error=>{if(error.code!=='ENOENT')throw error;});
      const dshEntry=resolveDshEntry(this.config.sourceInstallAnchor);
      const selection=JSON.parse(await fs.readFile(path.join(this.config.runtimeHome,'runtime-selection.json'),'utf8'));
      const credentials=await readSourceCredentialReferences(this.config,selection.apiKeyEnvs,this.recordRefs);
      this.assertStarting(epoch);
      if(!credentials.get(selection.apiKeyEnv))throw new Error('MODEL_CREDENTIAL_MISSING');
      const childEnv={...process.env};
      for(const ref of selection.apiKeyEnvs){
        // Remove inherited, possibly materialized .env values before applying
        // the source's resolved precedence. Values never enter a disk record.
        for(const key of Object.keys(childEnv))if(process.platform==='win32'?key.toUpperCase()===ref.toUpperCase():key===ref)delete childEnv[key];
        if(credentials.has(ref))childEnv[ref]=credentials.get(ref);
      }
      this.ownerIngressKey=randomBytes(32).toString('hex');
      const launch=nodeChild(path.join(import.meta.dirname,'worker.mjs'),[],{...childEnv,BH_OWNER_INGRESS_KEY:this.ownerIngressKey,BH_DSH_ENTRY:dshEntry,BH_RUNTIME_HOME:this.config.runtimeHome,BH_RUNTIME_PROFILE:this.config.runtimeProfile,BH_RUNTIME_PORT:String(this.config.runtimePort)});
      const child=spawn(process.execPath,launch.args,{windowsHide:true,stdio:['ignore','pipe','pipe','ipc'],env:launch.env});this.child=child;this.installCapabilityBridge(child);
      startingChild=child;
      this.recordLifecycle('worker-spawned',{runtimePort:this.config.runtimePort});
      for(const [name,stream] of [['stdout',child.stdout],['stderr',child.stderr]])stream.on('data',chunk=>this.logs.output(name,String(chunk),child.pid));
      child.once('error',error=>{if(!child.pid)child.__humanSpawnFailed=true;if(this.child===child){this.lastError='WORKER_SPAWN_FAILED';this.lastErrorAt=Date.now();}this.recordLifecycle('worker-spawn-error',{code:safeOperationCode(error,'WORKER_SPAWN_FAILED'),workerPid:child.pid??null});});
      child.once('exit',(exitCode,signal)=>this.workerExited(child,exitCode,signal));
      await fs.writeFile(path.join(this.config.runtimeHome,'manager-process.json'),JSON.stringify({managerPid:process.pid,workerPid:child.pid,runtimePort:this.config.runtimePort,source:'manager-owned child process'}));
      for(let i=0;i<150;i++){
        this.assertStarting(epoch,child);
        if(child.exitCode!==null||child.signalCode!==null||this.lastError==='WORKER_SPAWN_FAILED')throw new Error(this.lastError??'WORKER_EXIT');
        if(!this.cookie){
          // The worker writes this fresh file when its routes are installed.
          // CLI output and the timing of the host's ready gate vary by host.
          let link;try{link=JSON.parse(await fs.readFile(launchFile,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError){await sleep(200);continue;}throw error;}
          const login=new URL(link.url);if(login.origin!==this.base)throw new Error('INVALID_WORKER_LOGIN');login.pathname='/';
          const result=await fetch(login,{redirect:'manual',signal:AbortSignal.timeout(2000)}).catch(error=>{if(error.cause?.code==='ECONNREFUSED')return null;throw error;});
          this.assertStarting(epoch,child);
          if(result?.status!==303){await sleep(200);continue;}
          this.cookie=result.headers.getSetCookie().map(r=>r.split(';')[0]).join('; ');
        }
        try{const state=await this.state();this.workerReady(child,epoch,state);this.modelRevision=this.preparingRevision;return;}
        catch(error){if(error.status===401)this.cookie=null;else if(error.status!==404&&error.status!==503)throw error;}
        await sleep(200);
      }
      throw new Error('WORKER_START_TIMEOUT');
    })().catch(async error=>{startFailure=error;this.lastError=safeOperationCode(error,'WORKER_START_FAILED');this.lastErrorAt=Date.now();this.recordLifecycle('runtime-start-failed',{code:this.lastError});const stopped=await this.stopChild(startingChild);if(stopped){this.cookie=null;if(startingChild&&this.child===startingChild)this.child=null;}else this.recordLifecycle('worker-stop-timeout',{code:'WORKER_STOP_TIMEOUT'});throw error;}).finally(()=>{this.waiting=null;if(!recovering&&epoch===this.lifecycleEpoch&&(startFailure||startingChild?.__humanReady&&startingChild===this.child&&!startingChild.__humanStopRequested&&(startingChild.exitCode!==null||startingChild.signalCode!==null)))this.recovery.queue(startFailure);});return this.waiting;
  }
  async request(resource,body,ownerChannel){
    if(!this.cookie||!this.child||this.child.exitCode!==null||this.child.signalCode!=null)throw new Error('WORKER_UNAVAILABLE');
    const child=this.child,cookie=this.cookie;
    return workerRequest({base:this.base,cookie,resource,body,ownerChannel,ownerIngressKey:this.ownerIngressKey,
      timeoutMs:resource==='read'&&body?.kind==='identity'?4000:resource==='state'||resource==='read'&&['behavior-catalog','workflow-catalog','extension-page-catalog','chat-state','runtime-status'].includes(body?.kind)?10000:45000,
      sameWorker:()=>this.child===child&&this.cookie===cookie&&child.exitCode===null&&child.signalCode==null,
      onFailure:details=>{if(this.child!==child||this.cookie!==cookie||details.status>=400&&details.status<500)return;if(this.lastRequestError?.code!==details.code)this.recordLifecycle('worker-request-failed',details);this.lastRequestError={at:Date.now(),...details};},
      onRecovered:()=>{if(this.child===child&&this.cookie===cookie&&this.lastRequestError){this.recordLifecycle('worker-request-recovered',{operation:resource.split('?')[0]});this.lastRequestError=null;}}
    });
  }
  state(mode='full'){return mode==='full'?this.request('state'):this.read({kind:mode});}
  control(body,ownerChannel){return this.request('control',body,ownerChannel);}
  read(body){return this.request('read',body);}
  events(after=0){return this.request('events?after='+after);}
  close(options={}){
    if(this.closing)return this.closing;
    this.recoveryDisabled=true;this.recovery.stop();this.lifecycleEpoch++;
    this.closing=this.closeRuntime(options).finally(()=>{this.closing=null;if(!this.closed&&!this.recoveryDisabled&&(!this.child||this.child.exitCode!==null||this.child.signalCode!==null))this.recovery.queue();});
    return this.closing;
  }
  async closeRuntime({idleState,preserveRun=false}={}){
    if(!this.runtimeLease&&!this.child&&!this.waiting&&!this.cookie){
      if(!preserveRun){const exists=await fs.stat(path.join(this.config.runtimeHome,'become-human','agent.json')).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});if(exists){await this.persistStopIntent('manual-stop');this.releaseRuntimeLease();}}
      this.closed=true;return;
    }
    const stopIntent=!preserveRun?await this.persistStopIntent(idleState?'maintenance':'manual-stop'):null;
    if(idleState)try{await this.control({op:preserveRun?'refresh-models-if-idle':'maintenance-pause-if-idle',sessionId:idleState.sessionId,expectedEpoch:idleState.cancelEpoch});}catch(error){
      // These rejections occur before changing the worker's control state.
      // A timeout/connection failure has an unknown outcome and keeps intent.
      if(['STALE_SESSION','STALE_EPOCH','AGENT_BUSY','PAUSE_REQUIRED'].includes(error.message))await this.restoreStopIntent(stopIntent);
      this.recoveryDisabled=false;if(this.child&&(this.child.exitCode!==null||this.child.signalCode!==null))this.recovery.queue();throw error;
    }
    this.closed=true;this.recordLifecycle('runtime-stop-requested');
    if(this.waiting)await this.waiting.catch(()=>{});
    if(!idleState&&this.cookie)await this.control({op:preserveRun?'shutdown-pause':'pause'}).catch(error=>{this.recordLifecycle('runtime-pause-on-close-failed',{code:safeOperationCode(error,'WORKER_PAUSE_FAILED')});});
    if(!await this.stopChild(this.child)){this.lastError='WORKER_STOP_TIMEOUT';this.lastErrorAt=Date.now();this.recordLifecycle('worker-stop-timeout',{code:this.lastError});throw new Error(this.lastError);}
    this.cookie=null;if(this.runtimeLease)this.recordLifecycle('runtime-stopped');this.releaseRuntimeLease();
  }
}

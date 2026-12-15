import {developmentSample} from './runtime/development-sample.mjs';
import {pageClientAsset} from './extension-page-bridge.mjs';
import {extensionPages,activeExtensionPages} from './extension-pages.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {resolveDshEntry,nodeChild} from './dsh-launch.mjs';
import {spawn,execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {validateLocalUpgrade,verifyUpgradeImage,verifyUpgradePolicy} from './extension-upgrade.mjs';
import {archiveManifest} from './extension-archive.mjs';
export {archiveManifest} from './extension-archive.mjs';
import YAML from 'yaml';
import {runtimeExtensionPatch,behaviorReplacementIds,workflowIds,externalBehaviorOwners,runtimeProfileManifest} from './runtime-profile.mjs';
import {extensionEditors,validateEditorEntries} from './extension-config.mjs';
import {researchUrl} from './runtime/public-document.mjs';
import {ExtensionRecovery,profileImage} from './extension-recovery.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex'),fail=code=>{throw Error(code);};
const packageName=value=>typeof value==='string'&&/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value);
const protectedNames=new Set(['@deepseek-ai/dsh','@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-become-human-runtime','dsh-become-human-web','dsh-become-human']);
const editable=name=>packageName(name)&&!protectedNames.has(name)&&!name.startsWith('@deepseek-ai/');
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const errorCode=e=>/^[A-Z][A-Z0-9_]{2,64}$/.test(e?.message??'')?e.message:'EXTENSION_OPERATION_FAILED';
async function regular(file,{optional=false,limit=524288}={}){try{const s=await fs.lstat(file);if(s.isSymbolicLink()||!s.isFile()||s.size>limit)fail('EXTENSION_FILE_INVALID');return await fs.readFile(file);}catch(e){if(optional&&e.code==='ENOENT')return null;throw e;}}
async function atomic(file,value){const tmp=file+'.'+randomUUID()+'.tmp';await regular(file,{optional:true,limit:24*1024*1024});try{await fs.writeFile(tmp,value,{flag:'wx'});await fs.rename(tmp,file);}finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}}
export function extensionTarget(source){
  if(typeof source!=='string'||source.length>2048||/[\x00-\x1f]/.test(source)||source!==source.trim())fail('EXTENSION_SOURCE_INVALID');
  if(path.isAbsolute(source)){if(!/\.tgz$/i.test(source))fail('EXTENSION_ARCHIVE_REQUIRED');return {kind:'archive',path:source};}
  const m=/^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)$/.exec(source);
  if(!m||!editable(m[1]))fail('EXTENSION_SOURCE_INVALID');return {kind:'registry',name:m[1],version:m[2],spec:source};
}
export async function runExtensionCli({entry,home,profile,args,signal}){
  const env={};for(const key of ['PATH','Path','PATHEXT','SYSTEMROOT','SystemRoot','WINDIR','COMSPEC','ComSpec','TEMP','TMP','TMPDIR','USERPROFILE','APPDATA','LOCALAPPDATA','HOME','HTTPS_PROXY','HTTP_PROXY','NO_PROXY'])if(process.env[key])env[key]=process.env[key];
  return new Promise((resolve,reject)=>{
    const launch=nodeChild(path.join(import.meta.dirname,'extension-worker.mjs'),[entry,home,profile,...args],env);
    const posix=process.platform!=='win32';
    const child=spawn(process.execPath,launch.args,{env:launch.env,windowsHide:true,stdio:'ignore',shell:false,detached:posix});let aborted=false;
    const abort=()=>{
      aborted=true;
      if(!child.pid||child.exitCode!==null||child.signalCode!==null)return;
      if(posix){
        // The CLI starts its own package manager. Stop both before profile recovery.
        try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')reject(error);}
      }else execFile('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});
    };
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    child.once('error',()=>{signal?.removeEventListener('abort',abort);reject(Error('EXTENSION_CLI_START_FAILED'));});
    child.once('exit',code=>{signal?.removeEventListener('abort',abort);if(aborted)reject(Error('EXTENSION_INSTALL_INTERRUPTED'));else if(code!==0)reject(Error('EXTENSION_CLI_FAILED'));else resolve();});
  });
}
export class RuntimeExtensions {
  constructor({root,runtime,remote,run=runExtensionCli,cliOptions=[]}){this.root=path.join(root,'extensions');this.runtime=runtime;this.remote=remote;this.run=run;this.cliOptions=cliOptions;this.active=null;this.closed=false;}
  async init(){
    await fs.mkdir(this.root,{recursive:true});const stat=await fs.lstat(this.root);if(!stat.isDirectory()||stat.isSymbolicLink())fail('EXTENSION_FILE_INVALID');
    this.file=path.join(this.root,'operations.json');this.jobs=JSON.parse((await regular(this.file,{optional:true,limit:24*1024*1024}))?.toString()??'[]');
    if(!Array.isArray(this.jobs))fail('EXTENSION_HISTORY_INVALID');
    const file=path.join(this.root,'history.sqlite'),info=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(info&&!info.isFile())fail('EXTENSION_FILE_INVALID');
    this.archive=new DatabaseSync(file);
    try{
      this.archive.exec('CREATE TABLE IF NOT EXISTS completed_job(request_id TEXT PRIMARY KEY NOT NULL,name TEXT,job TEXT NOT NULL);CREATE INDEX IF NOT EXISTS completed_job_name ON completed_job(name)');
      for(const job of this.jobs)if(['queued','running'].includes(job.status)){job.status='interrupted';job.code='EXTENSION_INSTALL_INTERRUPTED';job.finishedAt=Date.now();}
      await this.save();return this;
    }catch(error){this.archive.close();this.archive=null;throw error;}
  }
  async save(){
    const older=this.jobs.slice(0,-100).filter(job=>['failed','completed','interrupted'].includes(job.status)&&(!job.recovery||['committed','restored'].includes(job.recovery.status)));
    if(!older.length){await atomic(this.file,JSON.stringify(this.jobs,null,2));return;}
    // Commit replay records before trimming the live file. After a crash the
    // live copy wins; repeating this archive step is safe.
    this.archive.exec('BEGIN IMMEDIATE');
    try{
      const write=this.archive.prepare('INSERT OR REPLACE INTO completed_job VALUES(?,?,?)');
      for(const job of older)write.run(job.requestId,job.name??null,JSON.stringify(job));
      this.archive.exec('COMMIT');
    }catch(error){this.archive.exec('ROLLBACK');throw error;}
    const archived=new Set(older),keep=this.jobs.filter(job=>!archived.has(job));
    await atomic(this.file,JSON.stringify(keep,null,2));this.jobs=keep;
  }
  get recoveryStore(){return new ExtensionRecovery(this.root,this.profile);}
  get blocked(){return this.jobs.findLast(j=>j.recovery&&!['committed','restored'].includes(j.recovery.status))??null;}
  canRecover(job){return !!job?.recovery&&!!job.recovery.after&&(['failed','prepared'].includes(job.recovery.status)||
    !!job.upgrade&&['interrupted','starting'].includes(job.recovery.status)&&job.recovery.after===job.candidateProfile);}
  async cli(args,signal){
    const entry=resolveDshEntry(this.runtime.config.sourceInstallAnchor);
    const text=await regular(path.join(this.profile,'node_modules','.modules.yaml'),{optional:true}),modules=text?YAML.parse(text.toString()):null,store=modules?.storeDir;
    const storeArgs=typeof store==='string'&&path.isAbsolute(store)?['--store-dir='+(/^v\d+$/.test(path.basename(store))?path.dirname(store):store)]:[];
    return this.run({entry,home:this.runtime.config.runtimeHome,profile:this.runtime.config.runtimeProfile,args:[...args,...storeArgs,...(args[0]==='remove'?[]:this.cliOptions)],signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])});
  }
  async verifyBehaviorOwnership(ready,signal){
    signal.throwIfAborted();
    const list=await this.list(),claimed=list.items.filter(item=>item.registered&&(item.replacesBehaviors?.length||item.providesWorkflows?.length));
    signal.throwIfAborted();
    const pluginClaims=list.items.filter(item=>item.registered&&item.pluginContract===1);
    const pageClaims=list.items.filter(item=>item.registered).flatMap(item=>(item.pages??[]).filter(page=>page.version===2&&item.nodes.some(node=>node.id===page.nodeId&&!node.disabled)).map(page=>({...page,key:item.name+':'+page.id})));
    if(!claimed.length&&!pageClaims.length&&!pluginClaims.length)return;
    for(let attempt=0;attempt<11;attempt++){
      signal.throwIfAborted();const behaviors=await this.runtime.read({kind:'behavior-catalog',sessionId:ready.sessionId}),workflows=claimed.some(item=>item.providesWorkflows?.length)?await this.runtime.read({kind:'workflow-catalog',sessionId:ready.sessionId}):[];
      signal.throwIfAborted();
      const catalog=Array.isArray(behaviors)&&Array.isArray(workflows)?[...behaviors,...workflows]:null;
      const pageCatalog=pageClaims.length?await this.runtime.read({kind:'extension-page-catalog',sessionId:ready.sessionId}):[];
      const pagesReady=pageClaims.every(page=>pageCatalog.some(row=>row.key===page.key&&page.methods.every(method=>row.methods.some(m=>m.name===method.name&&m.mode===method.mode))));
      const pluginCatalog=pluginClaims.length?await this.runtime.read({kind:'plugin-catalog',sessionId:ready.sessionId}):[];
      const pluginsReady=pluginClaims.every(item=>pluginCatalog.filter(row=>row.owner===item.name).length===(item.nodes.some(node=>!node.disabled)?1:0));
      if(pluginsReady&&pagesReady&&Array.isArray(catalog)&&claimed.every(item=>[...(item.replacesBehaviors??[]),...(item.providesWorkflows??[])].every(id=>catalog.filter(row=>row.id===id).length===(item.nodes.some(node=>!node.disabled)?1:0))))return;
      if(attempt<10)await new Promise(resolve=>setTimeout(resolve,100));
    }
    fail('EXTENSION_BEHAVIOR_REGISTRATION_FAILED');
  }
  async maintenanceState(){
    let state;
    try{state=await this.runtime.state('runtime-status');}catch(error){
      if(this.runtime.cookie||this.runtime.waiting||this.runtime.child?.exitCode===null&&this.runtime.child.signalCode==null)throw error;
      return;
    }
    if(state?.agentBusy||state?.desired==='running'&&state.inbox>0)fail('AGENT_BUSY');
    if(state?.desired==='running'&&state.driveMode==='bounded')fail('PAUSE_REQUIRED');
    return state;
  }
  async stopForChange(job,input,signal){
    let sessionId=input.sessionId;
    while(true){
      signal.throwIfAborted();
      try{
        const previous=await this.maintenanceState();
        if(sessionId&&previous?.sessionId&&sessionId!==previous.sessionId)fail('STALE_SESSION');
        sessionId??=previous?.sessionId;
        signal.throwIfAborted();this.remote.maintenance=true;this.waitingForIdle=false;
        await this.remote.stopRuntime({idleState:previous,keepWakePreference:!!previous});
        return previous;
      }catch(error){
        if(!['AGENT_BUSY','STALE_EPOCH'].includes(error.message))throw error;
        this.remote.maintenance=false;this.waitingForIdle=true;
        if(!job.waitingForIdle){job.waitingForIdle=true;await this.save();}
        await delay(500,undefined,{signal});
      }
    }
  }
  async recover(job,signal){
    const snapshot=await this.recoveryStore.load(job);
    if((await profileImage(this.profile)).digest!==job.recovery.after)fail('EXTENSION_RECOVERY_CONFLICT');
    await this.remote.stopRuntime({idleState:await this.maintenanceState()});signal.throwIfAborted();
    if((await profileImage(this.profile)).digest!==job.recovery.after)fail('EXTENSION_RECOVERY_CONFLICT');
    job.recovery.status='restoring';await this.save();
    try{
      await this.recoveryStore.restoreFiles(snapshot);signal.throwIfAborted();
      if(snapshot.packages){
        const isolated=await this.recoveryStore.isolateEmptyBaselineModules(snapshot);
        if(isolated){job.recovery.isolatedModules=[...(job.recovery.isolatedModules??[]),isolated];await this.save();}
        await this.cli(['install',snapshot.files['pnpm-lock.yaml']?'--frozen-lockfile':'--config.lockfile=false','--offline','--ignore-scripts'],signal);await this.recoveryStore.verifyPackages(snapshot);await this.recoveryStore.restoreFiles(snapshot);
      }
      if((await profileImage(this.profile)).digest!==snapshot.digest)fail('EXTENSION_RECOVERY_VERIFY_FAILED');
      if(job.upgrade)await verifyUpgradeImage(this,job.upgrade,'previous');
      job.recovery.filesVerified=true;this.runtime.closed=false;await this.runtime.start();signal.throwIfAborted();const ready=await this.runtime.state();
      await this.verifyBehaviorOwnership(ready,signal);
      if(job.upgrade)await verifyUpgradePolicy(this,job.upgrade);
      if(snapshot.sessionId&&ready.sessionId!==snapshot.sessionId){await this.remote.stopRuntime();fail('STALE_SESSION');}
      if(ready.desired!=='paused'){await this.remote.stopRuntime();fail('EXTENSION_RECOVERY_NOT_PAUSED');}
      signal.throwIfAborted();
      job.recovery={...job.recovery,status:'restored',finishedAt:Date.now(),runtime:'paused',code:null};await this.save();await this.recoveryStore.discard(job.id).catch(()=>{job.recovery.cleanupPending=true;});
    }catch(error){
      await this.runtime.close?.().catch(()=>{});job.recovery.status=signal.aborted?'interrupted':'failed';job.recovery.code=errorCode(error);
      job.recovery.after=(await profileImage(this.profile)).digest;await this.save();throw error;
    }
  }
  get profile(){const c=this.runtime.config;if(!path.isAbsolute(c.runtimeHome)||c.runtimeHome===c.sourceHome||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(c.runtimeProfile))fail('INVALID_RUNTIME_HOME');return path.join(c.runtimeHome,'profiles',c.runtimeProfile);}
  async configuration(){
    const stat=await fs.lstat(this.profile);if(!stat.isDirectory()||stat.isSymbolicLink())fail('EXTENSION_FILE_INVALID');
    const manifestText=(await regular(path.join(this.profile,'package.json'))).toString(),patchText=(await regular(path.join(this.profile,'human-extensions.patch.yml'),{optional:true}))?.toString()??'';
    const manifest=JSON.parse(manifestText),patch=runtimeExtensionPatch(patchText?YAML.parse(patchText,{uniqueKeys:true}):[]);
    return {manifest,patch,revision:hash(manifestText+'\0'+patchText)};
  }
  async describe(name,patch){
    if(!editable(name))fail('EXTENSION_PACKAGE_PROTECTED');
    const directory=path.join(this.profile,'node_modules',name),manifest=JSON.parse((await regular(path.join(directory,'package.json'))).toString()),relative=manifest.dsh?.bundle?.patch;
    if(manifest.name!==name||typeof relative!=='string'||path.isAbsolute(relative)||relative.includes('\\')||relative.split('/').includes('..'))fail('EXTENSION_PACKAGE_UNSUPPORTED');
    const patchFile=path.resolve(directory,relative);if(!patchFile.startsWith(path.resolve(directory)+path.sep))fail('EXTENSION_PACKAGE_UNSUPPORTED');
    const installedRoot=await fs.realpath(directory),actualFile=await fs.realpath(patchFile);if(!actualFile.startsWith(installedRoot+path.sep))fail('EXTENSION_FILE_INVALID');
    const layers=YAML.parse((await regular(patchFile)).toString(),{uniqueKeys:true});
    if(!Array.isArray(layers))fail('EXTENSION_NAMESPACE_REQUIRED');
    const nodes=layers.flatMap(layer=>plain(layer)&&Object.keys(layer).length===1&&Array.isArray(layer.insert)?layer.insert:[layer]);
    if(!Array.isArray(nodes)||!nodes.length||nodes.length>64||nodes.some(n=>!plain(n)||typeof n.id!=='string'||!/^human-extension\.[a-z0-9][a-z0-9._-]{0,120}$/.test(n.id))||new Set(nodes.map(n=>n.id)).size!==nodes.length)fail('EXTENSION_NAMESPACE_REQUIRED');
    const pages=extensionPages(manifest,nodes);for(const page of pages)if(page.version===2)await pageClientAsset(this.profile,{...page,packageName:name});
    return {name,title:typeof manifest.dsh?.human?.plugin?.title==='string'?manifest.dsh.human.plugin.title.slice(0,64):name,pluginContract:manifest.dsh?.human?.plugin?.version??null,version:manifest.version,description:typeof manifest.description==='string'?manifest.description.slice(0,300):'',replacesBehaviors:behaviorReplacementIds(manifest),providesWorkflows:workflowIds(manifest),pages,configEditors:extensionEditors(manifest,nodes),nodes:nodes.map(n=>({id:n.id,disabled:patch.find(p=>p.id===n.id)?.disabled??!!n.disabled,config:patch.find(p=>p.id===n.id)?.config??n.config??{}}))};
  }
  async list(){
    const c=await this.configuration(),bundles=c.manifest.dsh?.profile?.bundles??[],liveNames=new Set(this.jobs.map(job=>job.name));
    const archived=this.archive.prepare('SELECT 1 FROM completed_job WHERE name=? LIMIT 1');
    const managed=Object.keys(c.manifest.dependencies??{}).filter(name=>liveNames.has(name)||archived.get(name));
    const names=[...new Set([...bundles,...managed])].filter(editable),items=[];
    for(const name of names)try{items.push({...await this.describe(name,c.patch),manageable:bundles.includes(name),registered:bundles.includes(name),...(!bundles.includes(name)?{code:'EXTENSION_NOT_REGISTERED'}:{})});}catch(e){items.push({name,manageable:false,registered:bundles.includes(name),code:errorCode(e),nodes:[]});}
    return {revision:c.revision,items,jobs:this.jobs.slice(-20).reverse().map(j=>({...j,canRecover:this.canRecover(j)})),recoveryRequired:this.blocked?{id:this.blocked.id,name:this.blocked.name,canRecover:this.canRecover(this.blocked)}:null,busy:!!this.active,scope:'human-private-runtime',trustedCode:true,installScripts:false};
  }
  async similarCapabilities(sessionId,capability){
    if(!capability)return [];
    const catalog=await this.runtime.read({kind:'plugin-catalog',sessionId});
    if(!Array.isArray(catalog))fail('DEVELOPMENT_RUNTIME_UNAVAILABLE');
    return catalog.filter(row=>row.capabilities?.includes(capability)).map(row=>row.owner).sort();
  }
  async pages(){const catalog=await this.list();return {pages:activeExtensionPages(catalog.items),revision:catalog.revision};}
  async stageArchive(input){
    if(typeof input.data!=='string'||input.data.length>6990508||!input.data.length||input.data.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data))fail('EXTENSION_ARCHIVE_INVALID');
    const bytes=Buffer.from(input.data,'base64');if(bytes.length>5*1024*1024||bytes.toString('base64')!==input.data)fail('EXTENSION_ARCHIVE_INVALID');
    const manifest=archiveManifest(bytes),sha256=hash(bytes),source=path.join(this.root,sha256+'.tgz');
    try{await fs.writeFile(source,bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;if(hash(await regular(source,{limit:5*1024*1024}))!==sha256)fail('EXTENSION_FILE_INVALID');}
    return {source,name:manifest.name,version:manifest.version,sha256};
  }
  lookupRequest(requestId){
    if(typeof requestId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(requestId))fail('EXTENSION_REQUEST_INVALID');
    const job=this.jobs.find(j=>j.requestId===requestId)??JSON.parse(this.archive.prepare('SELECT job FROM completed_job WHERE request_id=?').get(requestId)?.job??'null');
    return job?structuredClone(job):null;
  }
  // The HTTP route passes exactly one argument. Only PluginDevelopment may
  // attach an approval, independently of fields supplied by a UI client.
  submit(input,approval){
    const next=(this.submission??Promise.resolve()).catch(()=>{}).then(()=>this.submitOne(input,approval));
    this.submission=next;return next;
  }
  async submitOne(input,approval){
    if(this.closed)fail('EXTENSION_MANAGER_CLOSED');
    if(!plain(input)||!['install','remove','toggle','configure','recover'].includes(input.action)||typeof input.requestId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(input.requestId)||input.trustedCode!==true)fail('EXTENSION_REQUEST_INVALID');
    if(!approval&&input.requestId.startsWith('development-'))fail('DEVELOPMENT_APPROVAL_REQUIRED');
    if(approval){
      if(input.action!=='install'||input.requestId!=='development-'+approval.taskId||input.sessionId!==approval.sessionId||!approval.sessionId||!/^[a-f0-9]{64}$/.test(approval.approvalDigest))fail('DEVELOPMENT_APPROVAL_REQUIRED');
      developmentSample(approval.sample);
    }
    const developmentDigest=approval&&hash(JSON.stringify(approval));
    const basis=hash(JSON.stringify({developmentDigest,action:input.action,source:input.source,name:input.name,enabled:input.enabled,entries:input.entries,operationId:input.operationId,expectedRevision:input.expectedRevision}));
    const old=this.jobs.find(j=>j.requestId===input.requestId)??JSON.parse(this.archive.prepare('SELECT job FROM completed_job WHERE request_id=?').get(input.requestId)?.job??'null');
    if(old){if(old.basis!==basis)fail('REQUEST_ID_CONFLICT');return {...old};}
    if(this.active)fail('EXTENSION_OPERATION_BUSY');
    const c=await this.configuration();if(input.expectedRevision!==c.revision)fail('EXTENSION_CONFIGURATION_CHANGED');
    if(input.action==='recover'){
      const original=this.blocked;if(!original||original.id!==input.operationId||!this.canRecover(original))fail('EXTENSION_RECOVERY_UNAVAILABLE');
      if((await profileImage(this.profile)).digest!==original.recovery.after)fail('EXTENSION_RECOVERY_CONFLICT');
      const job={id:randomUUID(),requestId:input.requestId,basis,action:'recover',name:original.name,operationId:original.id,status:'queued',createdAt:Date.now(),code:null};this.jobs.push(job);await this.save();
      const controller=new AbortController();this.controller=controller;this.remote.maintenance=true;
      this.active=(async()=>{try{job.status='running';await this.save();await this.recover(original,controller.signal);job.status='completed';job.runtime='paused';}catch(e){job.status='failed';job.code=errorCode(e);}finally{job.finishedAt=Date.now();await this.save();this.active=null;this.controller=null;this.remote.maintenance=false;}})();this.active.catch(()=>{});return {...job};
    }
    if(this.blocked)fail('EXTENSION_RECOVERY_REQUIRED');
    let target,name=input.name;
    if(input.action==='install'){
      target=extensionTarget(input.source);if(target.kind==='archive'){const bytes=await regular(target.path,{limit:20*1024*1024}),manifest=archiveManifest(bytes),sha256=hash(bytes);name=manifest.name;const staged=path.join(this.root,sha256+'.tgz');try{await fs.writeFile(staged,bytes,{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;if(hash(await regular(staged,{limit:20*1024*1024}))!==sha256)fail('EXTENSION_ARCHIVE_CHANGED');}target={kind:'archive',path:staged,name,version:manifest.version,sha256};}
      else name=target.name;
    }else if(!editable(name)||!(c.manifest.dsh?.profile?.bundles??[]).includes(name)&&!Object.hasOwn(c.manifest.dependencies??{},name))fail('EXTENSION_PACKAGE_PROTECTED');
    let descriptor;if(input.action==='remove')try{descriptor=await this.describe(name,c.patch);}catch{}
    if(['toggle','configure'].includes(input.action)){descriptor=await this.describe(name,c.patch);if(input.action==='toggle'&&typeof input.enabled!=='boolean')fail('EXTENSION_REQUEST_INVALID');if(input.action==='configure'){runtimeExtensionPatch(input.entries);const ids=new Set(descriptor.nodes.map(n=>n.id));if(input.entries.length!==ids.size||input.entries.some(n=>!ids.has(n.id)))fail('EXTENSION_CONFIGURATION_INVALID');}}
    if(input.action==='configure'||input.action==='toggle'&&input.enabled){
      const proposed=input.action==='configure'?input.entries:descriptor.nodes.map(n=>({...n,disabled:!input.enabled})),active=validateEditorEntries(descriptor,proposed,researchUrl);
      const all=await this.list();for(const other of all.items.filter(i=>i.name!==name&&i.manageable))for(const source of validateEditorEntries(other,other.nodes,researchUrl))if(active.has(source))fail('EXTENSION_SOURCE_ID_CONFLICT');
    }
    if(approval&&(name!==approval.packageName||target.kind!=='archive'||target.sha256!==approval.sha256))fail('DEVELOPMENT_ARTIFACT_CHANGED');
    if(approval?.upgrade)await validateLocalUpgrade(this,approval,target,true);
    else if(approval&&target.version!=='0.1.0')fail('DEVELOPMENT_ARTIFACT_CHANGED');
    const job={id:randomUUID(),requestId:input.requestId,basis,action:input.action,name,...(approval?.upgrade?{upgrade:structuredClone(approval.upgrade)}:{}),...(approval?{developmentDigest,delivery:{state:'pending',stages:{}}}:{}),version:target?.version??null,status:'queued',createdAt:Date.now(),code:null};
    this.jobs.push(job);await this.save();
    const controller=new AbortController();this.controller=controller;this.remote.maintenance=true;
    this.active=this.execute(job,{...input,target,descriptor,configuration:c},controller.signal,approval).finally(()=>{this.active=null;this.controller=null;this.remote.maintenance=false;});
    this.active.catch(()=>{});return {...job};
  }
  stage(job,key,status,code){
    if(!job.delivery)return;
    const stages=job.delivery.stages,now=Date.now(),started=stages[key]?.started??now;
    stages[key]={status,started,...(status==='running'?{}:{elapsedMs:Math.max(0,now-started)}),...(code?{code}:{})};
  }
  async verifyDevelopment(job,ready,approval,signal){
    const delivery=job.delivery;
    if(!approval.sample){
      delivery.state='pending-verification';delivery.reason='DEVELOPMENT_SAMPLE_REQUIRED';
      for(const key of ['business','restart'])this.stage(job,key,'pending');
      return;
    }
    const verify=async(state,stage)=>{
      if(!state?.bootId||state.sessionId!==approval.sessionId||state.desired!=='paused'||state.agentBusy)fail('EXTENSION_RUNTIME_STATE_CHANGED');
      signal.throwIfAborted();
      const proof=await this.runtime.control({op:'plugin-development-probe',sessionId:approval.sessionId,taskId:approval.taskId,
        approvalDigest:approval.approvalDigest,owner:job.name,sample:approval.sample,stage},'development-verifier');
      signal.throwIfAborted();
      if(proof?.taskId!==approval.taskId||proof.stage!==stage||proof.matched!==true||!/^[a-f0-9]{64}$/.test(proof.definitionHash))fail('DEVELOPMENT_SAMPLE_FAILED');
      if(job.upgrade){
        if(proof.definitionHash!==job.upgrade.definitionHash)fail('UPGRADE_DEFINITION_CHANGED');
        await verifyUpgradePolicy(this,job.upgrade);
        await verifyUpgradeImage(this,job.upgrade,'candidate');
      }
      return proof.definitionHash;
    };
    this.stage(job,'business','running');await this.save();
    delivery.definitionHash=await verify(ready,'business');
    this.stage(job,'business','passed');
    this.stage(job,'restart','running');await this.save();
    await this.remote.stopRuntime({idleState:await this.maintenanceState(),keepWakePreference:true});
    signal.throwIfAborted();this.runtime.closed=false;await this.runtime.start();
    const next=await this.runtime.state();
    if(next.bootId===ready.bootId||next.sessionId!==approval.sessionId)fail('DEVELOPMENT_RESTART_FAILED');
    await this.verifyBehaviorOwnership(next,signal);
    if(await verify(next,'restart')!==delivery.definitionHash)fail('DEVELOPMENT_RESTART_CHANGED');
    this.stage(job,'restart','passed');
    delivery.state='passed';
    return next;
  }
  async execute(job,input,signal,approval){
    let stopped=false;
    try{
      job.status='running';await this.save();const previous=await this.stopForChange(job,input,signal);
      stopped=true;job.waitingForIdle=false;signal.throwIfAborted();
      const resume=previous?.desired==='running';
      // Check again after stopping: an external CLI or editor may have changed
      // the profile since the management preview.
      const current=await this.configuration();if(current.revision!==input.configuration.revision)fail('EXTENSION_CONFIGURATION_CHANGED');
      const identity=JSON.parse((await regular(path.join(this.runtime.config.runtimeHome,'become-human','agent.json'),{optional:true}))?.toString()??'null');
      const expectedSession=previous?.sessionId??input.sessionId??identity?.sessionId??null;
      if(identity?.sessionId&&expectedSession!==identity.sessionId)fail('STALE_SESSION');
      job.recovery=await this.recoveryStore.capture(job.id,{packages:['install','remove'].includes(job.action),sessionId:expectedSession});await this.save();
      if(job.upgrade)await validateLocalUpgrade(this,approval,input.target,false);
      job.recovery.status='mutating';this.stage(job,'install','running');await this.save();
      if(['install','remove'].includes(job.action)){
        if(input.target?.kind==='archive'&&hash(await regular(input.target.path,{limit:20*1024*1024}))!==input.target.sha256)fail('EXTENSION_ARCHIVE_CHANGED');
        const args=job.action==='remove'?['remove',job.name]:['add',input.target.kind==='archive'?input.target.path:input.target.spec,'--ignore-scripts'];
        await this.cli(args,signal);
      }
      let after=await this.configuration(),patch=after.patch;
      if(job.action==='install'){
        const installed=await this.describe(job.name,patch);if(installed.version!==input.target.version||!(after.manifest.dsh?.profile?.bundles??[]).includes(job.name))fail('EXTENSION_INSTALL_VERIFICATION_FAILED');
        if(job.upgrade)await verifyUpgradeImage(this,job.upgrade,'candidate');
        const all=await this.list(),ids=all.items.flatMap(i=>i.nodes.map(n=>n.id));if(ids.length!==new Set(ids).size)fail('EXTENSION_NODE_CONFLICT');
        await externalBehaviorOwners(this.profile,runtimeProfileManifest(after.manifest));
        const sources=new Set();for(const item of all.items.filter(i=>i.manageable))for(const source of validateEditorEntries(item,item.nodes,researchUrl)){if(sources.has(source))fail('EXTENSION_SOURCE_ID_CONFLICT');sources.add(source);}
      }else if(job.action==='remove'){
        if((after.manifest.dsh?.profile?.bundles??[]).includes(job.name))fail('EXTENSION_REMOVE_VERIFICATION_FAILED');
        const ids=new Set(input.descriptor?.nodes.map(n=>n.id)??[]);
        patch=patch.filter(n=>!ids.has(n.id));
      }else{
        const ids=new Set(input.descriptor.nodes.map(n=>n.id)),replacement=job.action==='configure'?input.entries:input.descriptor.nodes.map(n=>({id:n.id,config:n.config,disabled:!input.enabled}));
        patch=[...patch.filter(n=>!ids.has(n.id)),...replacement];
      }
      runtimeExtensionPatch(patch);if(JSON.stringify(patch)!==JSON.stringify(after.patch))await atomic(path.join(this.profile,'human-extensions.patch.yml'),YAML.stringify(patch));
      this.stage(job,'install','passed');this.stage(job,'registration','running');
      job.recovery.after=(await profileImage(this.profile)).digest;
      if(job.upgrade)job.candidateProfile=job.recovery.after;
      job.recovery.status='starting';await this.save();
      signal.throwIfAborted();this.runtime.closed=false;await this.runtime.start();signal.throwIfAborted();let ready=await this.runtime.state();
      await this.verifyBehaviorOwnership(ready,signal);
      if(expectedSession&&ready.sessionId!==expectedSession){await this.runtime.close();fail('STALE_SESSION');}
      this.stage(job,'registration','passed');
      if(approval)ready=await this.verifyDevelopment(job,ready,approval,signal)??ready;
      if(resume){
        if(ready.desired!=='paused'||ready.autonomy?.paused!==previous.autonomy?.paused||ready.autonomy?.error!==previous.autonomy?.error)fail('EXTENSION_RUNTIME_STATE_CHANGED');
        await this.remote.controlRuntime({op:'start',sessionId:ready.sessionId,expectedEpoch:ready.cancelEpoch},{maintenanceRestore:true});
      }
      signal.throwIfAborted();
      job.status='completed';job.finishedAt=Date.now();job.runtime='started';job.resumed=!!resume;
      job.recovery.status='committed';await this.save();await this.recoveryStore.discard(job.id).catch(()=>{job.recovery.cleanupPending=true;});
    }catch(e){
      if(job.delivery){
        job.delivery.state='failed';
        for(const [key,row] of Object.entries(job.delivery.stages))if(row.status==='running')this.stage(job,key,'failed',errorCode(e));
      }
      if(stopped)this.remote.blockWake?.('extension-maintenance-failed');
      // A late startup/control response cannot leave the driver running after
      // shutdown cancelled this operation. The mutation remains unconfirmed.
      if(signal.aborted&&stopped)await this.remote.stopRuntime().catch(()=>{});
      job.status=signal.aborted?'interrupted':'failed';job.code=errorCode(e);job.finishedAt=Date.now();job.runtime='check-required';
      if(job.recovery&&!['committed','restored'].includes(job.recovery.status)){
        if(signal.aborted){job.recovery.status='interrupted';job.recovery.code='EXTENSION_RECOVERY_INSPECTION_REQUIRED';}
        else try{job.recovery.after=(await profileImage(this.profile)).digest;job.recovery.status='failed';await this.save();await this.recover(job,signal);job.runtime='restored-paused';}
        catch(error){job.recovery.code=errorCode(error);}
      }
    }
    finally{
      this.waitingForIdle=false;job.waitingForIdle=false;job.finishedAt=Date.now();await this.save();
      // The job above remains the authoritative record after an interrupted
      // shutdown. The worker's running-store lease has already been released.
      if(!this.runtime.closed)this.runtime.recordLifecycle?.('extension-operation',{action:job.action,name:job.name,status:job.status,code:job.code,recovery:job.recovery?.status??null});
    }
  }
  async close(){
    this.closed=true;
    const reason=Error('EXTENSION_INSTALL_INTERRUPTED');
    this.controller?.abort(reason);
    await this.submission?.catch(()=>{});
    this.controller?.abort(reason); // A submission may have been finishing its preflight.
    await this.active;this.archive?.close();this.archive=null;
  }
}

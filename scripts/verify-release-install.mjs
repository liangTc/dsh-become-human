// Opt-in final-artifact acceptance. Uses real DSH package installation and host
// processes; the local model fixture tests transport/persistence, not model quality.
// node scripts/verify-release-install.mjs --tgz <candidate> --old <beta45> [--exe <Desktop.exe>]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createRequire} from 'node:module';

const repository=path.resolve(import.meta.dirname,'..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const redact=text=>String(text).replace(/([?&]token=)[^\s"'<>]+/gi,'$1[redacted]');
export async function until(fn,ms=90000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await delay(250);}throw Error('Acceptance deadline exceeded');}
function fixtureExtension(){
 const name='human-release-preservation-fixture';
 const files={'package.json':JSON.stringify({name,version:'0.1.0',type:'module',main:'index.mjs',dsh:{bundle:{patch:'./cordis.patch.yml'}}}),'cordis.patch.yml':JSON.stringify([{insert:[{id:'human-extension.release-preservation',name}]}]),'index.mjs':`export const inject=['humanPlugins'];export function apply(ctx){ctx.effect(()=>{const handle=ctx.humanPlugins.register('${name}',{version:1,title:'Installation preservation fixture',behaviors:[{id:'probe',descriptor:{version:1,title:'Probe',description:'No opportunity or external effect.',inputSchema:{type:'object',properties:{},additionalProperties:false},opportunities:()=>[],execute:async()=>({status:'completed',summary:'Fixture only'})}}]});return()=>handle.dispose();});}`};
 const chunks=[];for(const [file,content] of Object.entries(files)){const body=Buffer.from(content),h=Buffer.alloc(512);h.write('package/'+file);h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);h.write(body.length.toString(8).padStart(11,'0')+'\0',124);h.fill(32,148,156);h.write('0',156);h.write('ustar\0',257);h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);chunks.push(h,body,Buffer.alloc((512-body.length%512)%512));}chunks.push(Buffer.alloc(1024));return {name,bytes:gzipSync(Buffer.concat(chunks))};
}
export async function verifyArchiveFiles(tgz,directory){
 const tar=gunzipSync(await fs.readFile(tgz));let count=0,paxPath=null;
 for(let offset=0;offset+512<=tar.length;){const h=tar.subarray(offset,offset+512);if(h.every(b=>b===0))break;const field=(start,end)=>h.subarray(start,end).toString('utf8').split('\0')[0];const size=parseInt(field(124,136).trim()||'0',8);assert(Number.isSafeInteger(size)&&size>=0&&offset+512+size<=tar.length);const body=tar.subarray(offset+512,offset+512+size),type=field(156,157);let name=field(0,100);const prefix=field(345,500);if(prefix)name=prefix+'/'+name;offset+=512+Math.ceil(size/512)*512;
  if(type==='x'||type==='g'){const p=body.toString('utf8').split('\n').find(l=>/^\d+ path=/.test(l));if(p)paxPath=p.slice(p.indexOf('path=')+5);continue;}if(type==='L'){paxPath=body.toString('utf8').replace(/\0.*$/s,'');continue;}if(type==='5')continue;assert(type===''||type==='0','Unexpected archive link or special entry');name=paxPath??name;paxPath=null;assert(name.startsWith('package/')&&!name.split('/').some(part=>part==='..'),'Unexpected archive path');
  const relative=name.slice(8),installed=await fs.readFile(path.join(directory,relative));assert.equal(sha(installed),sha(body),'Installed bytes differ from release archive: '+relative);count++;
 }assert(count>100,'Incomplete release archive');return count;
}
async function npxPackageManager(){
 for(const directory of (process.env.PATH??process.env.Path??'').split(path.delimiter)){
  if(!directory)continue;const shim=path.join(directory,process.platform==='win32'?'pnpm.cmd':'pnpm');try{await fs.access(shim);}catch{continue;}
  // Record only the first executable resolution. A global shim earlier on PATH
  // must not be relabeled as the pinned npx package farther down the list.
  if(!directory.replaceAll('\\','/').includes('/_npx/'))return {kind:'unverified-system-path'};
  try{const pkgRoot=path.resolve(directory,'../pnpm'),pkg=JSON.parse(await fs.readFile(path.join(pkgRoot,'package.json'),'utf8')),entry=pkg.bin?.pnpm;if(pkg.name!=='pnpm'||typeof entry!=='string')return {kind:'unverified-system-path'};return {version:pkg.version,kind:'npx-node-js-cli',sha256:sha(await fs.readFile(path.join(pkgRoot,entry)))};}catch{return {kind:'unverified-system-path'};}
 }
 return {kind:'unverified-system-path'};
}

export class ReleaseInstallHost {
 constructor({home,exe,cache,pnpm,record=async()=>{},personaPreset='zhiqiu'}){
  Object.assign(this,{home,exe,cache,pnpm,record,personaPreset});this.profileName=exe?'desktop':'web';this.profile=path.join(home,'profiles',this.profileName);
  this.managerHome=path.join(home,...(exe?['become-human-desktop']:[]),'become-human-manager');
  this.calls=[];this.fixtureApiKey='isolated-fixture-only';this.ownerText='安装升级验收 '+randomUUID();this.answer='已经收到这条安装验收消息。';this.provider='release-install-fixture';this.model='fixture-chat';
  const system=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(APPDATA|LOCALAPPDATA|USERPROFILE|TEMP|TMP|PATH|PATHEXT|SystemRoot|SystemDrive|ComSpec|WINDIR|ProgramData|ProgramFiles(\(x86\))?|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY|NODE_EXTRA_CA_CERTS)$/i.test(k)));
  this.env={...system,...(process.platform!=='win32'?{HOME:home}:{}),...(exe?{ELECTRON_RUN_AS_NODE:'1'}:{}),DSH_HOME:home,CI:'true',DSH_TELEMETRY_ENABLED:'false',DSH_TELEMETRY_DISABLED:'1',BH_QA_SYNTHETIC_API_KEY:'isolated-fixture-only',PNPM_HOME:path.join(cache,'pnpm-home'),XDG_CACHE_HOME:path.join(cache,'metadata'),npm_config_cache:path.join(cache,'npm'),npm_config_registry:'https://registry.npmjs.org/'};
 }
 async prepare({existing=false}={}){
  await fs.mkdir(this.profile,{recursive:true});await fs.mkdir(this.cache,{recursive:true});
  if(this.pnpm){
   assert(!this.exe,'Desktop uses its own package manager');
   const bin=path.join(this.home,'qa-bin');
   await fs.mkdir(bin,{recursive:true});
   if(process.platform==='win32'){
    assert(!/["%\r\n]/.test(this.pnpm+process.execPath),'Unsupported shim path');
    await fs.writeFile(path.join(bin,'pnpm.cmd'),'@echo off\r\n"'+process.execPath+'" "'+this.pnpm+'" %*\r\nexit /b %errorlevel%\r\n');
   }else{
    const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
    await fs.writeFile(path.join(bin,'pnpm'),'#!/bin/sh\nexec '+quote(process.execPath)+' '+quote(this.pnpm)+' "$@"\n',{mode:0o700});
   }
   const key=Object.keys(this.env).find(k=>k.toLowerCase()==='path'),priorPath=this.env[key]??'';
   delete this.env[key];this.env.PATH=bin+path.delimiter+priorPath;
  }
  this.fixture=http.createServer(async(req,res)=>{try{
   assert.equal(req.url,'/v1/chat/completions');assert.equal(req.method,'POST');assert(req.headers.authorization==='Bearer '+this.fixtureApiKey,'Synthetic authorization did not match');
   let body='';for await(const part of req){body+=part;if(body.length>2*1024*1024)throw Error('REQUEST_TOO_LARGE');}const request=JSON.parse(body);
   assert.equal(request.model,this.model);
   const review=request.messages.map(row=>{try{return JSON.parse(row.content);}catch{return null;}}).find(row=>Array.isArray(row?.replyUnits));
   if(!review)assert(body.includes(this.ownerText),'Unexpected fixture request');
   const reply=JSON.stringify(review?{unitChecks:review.replyUnits.map(({id})=>({id,purpose:'answer',basis:'对应本次验收消息。'})),assessment:'确认接收消息。',decision:'accept',issues:[]}:{reply:this.answer});
   this.calls.push(review?'review':'reply');const base={id:'chatcmpl-'+randomUUID(),created:Math.floor(Date.now()/1000),model:this.model};
   const usage={prompt_tokens:18,completion_tokens:9,total_tokens:27};
   if(request.stream){res.writeHead(200,{'content-type':'text/event-stream'});for(const packet of [{choices:[{index:0,delta:{role:'assistant',content:reply},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'stop'}]},{choices:[],usage}])res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',...packet})+'\n\n');res.end('data: [DONE]\n\n');}
   else{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:reply},finish_reason:'stop'}],usage}));}
  }catch(error){this.calls.push('unexpected:'+error.message);res.writeHead(400);res.end();}});
  this.fixture.listen(0,'127.0.0.1');await once(this.fixture,'listening');
  const baseURL='http://127.0.0.1:'+this.fixture.address().port+'/v1';
  if(!existing){await fs.writeFile(path.join(this.profile,'package.json'),JSON.stringify({name:'human-release-acceptance',private:true,type:'module',dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));await fs.writeFile(path.join(this.profile,'pnpm-workspace.yaml'),'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n');}
  else assert(JSON.parse(await fs.readFile(path.join(this.profile,'package.json'),'utf8')).dependencies?.['dsh-become-human-web'],'Existing test home has no installed Human');
  const patch=[{id:'llm-pi-ai',config:{providers:{[this.provider]:{displayName:'Local acceptance fixture',api:'openai-completions',baseURL,apiKeyEnv:'BH_QA_SYNTHETIC_API_KEY',models:[{id:this.model,name:'Fixture'}]}}}},{id:'agent-default-model',config:{provider:this.provider,model:this.model}},...['hmr','session-title-llm','desktop-product-telemetry','product-analytics','session-telemetry-otel','session-log-deepseek','session-log-download','plugin-package-inventory-deepseek'].map(id=>({id,disabled:true}))];
  const prior=existing?(createRequire(path.join(this.profile,'node_modules/dsh-become-human-web/package.json'))('yaml').parse(await fs.readFile(path.join(this.profile,'cordis.patch.yml'),'utf8'))??[]):[];assert(Array.isArray(prior),'Profile patch must contain an array');
  await fs.writeFile(path.join(this.profile,'cordis.patch.yml'),JSON.stringify([...prior.filter(p=>!patch.some(n=>n.id===p.id)),...patch]));if(!existing)await fs.writeFile(path.join(this.profile,'cordis.yml'),'[]\n');
 }
 launch(args,ipc=false){
  assert(!this.active,'Another owned process remains active');const child=spawn(this.exe??process.execPath,args,{cwd:this.profile,env:this.env,windowsHide:true,stdio:['ignore','pipe','pipe',...(ipc?['ipc']:[])]});
  const run={child,exit:once(child,'exit'),tail:''};this.active=run;for(const stream of [child.stdout,child.stderr])stream.on('data',data=>run.tail=(run.tail+redact(data)).slice(-6000));return run;
 }
 async stop(){
  const run=this.active;if(!run)return;this.active=null;let metadataError;
  if(run.workerPid){try{const current=JSON.parse(await fs.readFile(path.join(this.managerHome,'runtime-home/manager-process.json'),'utf8'));if(current.managerPid===run.child.pid&&Number.isSafeInteger(current.workerPid))run.workerPid=current.workerPid;}catch(error){if(error.code!=='ENOENT')metadataError=error;}}
  if(run.child.pid&&run.child.exitCode===null&&run.child.signalCode===null){
   if(run.child.connected)run.child.send(this.exe?{type:'shutdown'}:'shutdown',()=>{});
   if(!await Promise.race([run.exit.then(()=>true),delay(12000,false,{ref:false})])){if(process.platform==='win32'){const killer=spawn('taskkill.exe',['/pid',String(run.child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});await once(killer,'exit');}else run.child.kill('SIGKILL');await run.exit;}
  }
  if(run.workerPid)await until(()=>{try{process.kill(run.workerPid,0);return false;}catch(error){if(error.code!=='ESRCH')throw error;return true;}},10000);
  if(metadataError)throw metadataError;
 }
 webCli(){return path.join(repository,'plugins/become-human-web/node_modules/@deepseek-ai/dsh/lib/bin.js');}
 async install(tgz){
  assert(!this.active);const args=['plugin','--profile',this.profileName,'add',tgz,'--ignore-scripts','--registry=https://registry.npmjs.org/','--cache-dir='+this.cache,'--store-dir='+path.join(this.cache,'store')];
  const code=this.exe?"import path from 'node:path';import{pathToFileURL}from'node:url';const{runDesktopCli}=await import(pathToFileURL(path.join(process.resourcesPath,'app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')));process.argv=[process.execPath,'dsh',...JSON.parse(process.argv[1])];await runDesktopCli(path.join(process.resourcesPath,'runtime'));":`import{pathToFileURL}from'node:url';const{runCli}=await import(pathToFileURL(${JSON.stringify(this.webCli())}));process.argv=[process.execPath,'dsh',...JSON.parse(process.argv[1])];await runCli();`;
  const run=this.launch([...(this.exe?['--expose-internals']:[]),'--input-type=module','-e',code,JSON.stringify(args)]);
  let timeout;try{const [exit]=await Promise.race([run.exit,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Package installation timed out')),300000);})]);assert.equal(exit,0,'DSH CLI failed: '+run.tail);}finally{clearTimeout(timeout);await this.stop();}
  const dir=path.join(this.profile,'node_modules/dsh-become-human-web');assert.equal((await fs.lstat(dir)).isSymbolicLink(),false,'Install must not reuse a source junction');
  const archiveFilesVerified=await verifyArchiveFiles(tgz,dir),manifest=JSON.parse(await fs.readFile(path.join(dir,'package.json'),'utf8'));await this.record('installed',{version:manifest.version,archiveSha256:sha(await fs.readFile(tgz)),archiveFilesVerified,actualCli:true});return manifest.version;
 }
 async start({expectMissingCredential=false}={}){
  const started=Date.now();let run,ready,desktopSecret;
  if(this.exe){
   const resources=process.platform==='darwin'?path.resolve(path.dirname(this.exe),'../Resources'):path.join(path.dirname(this.exe),'resources');
   const runtime=path.join(resources,'app.asar/dsh'),support=path.join(resources,'runtime');
   run=this.launch(['--expose-internals',path.join(runtime,'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'),runtime,this.profile,path.join(support,'primary-runtime'),path.join(support,'primary-runtime/dependencies/pnpm/bin/pnpm.mjs'),path.join(support,'bin')],true);
   // Desktop 0.3 requests a fresh credential over its parent IPC channel.
   // This test owns the child and creates a new secret for every boot.
   const messages=new Promise((resolve,reject)=>run.child.on('message',message=>{
    if(message?.type==='starting'&&!desktopSecret){
     desktopSecret=randomBytes(32).toString('base64url');
     run.child.send({type:'desktop-auth',secret:desktopSecret},error=>{if(error)reject(error);});
    }
    if(message?.type==='ready'){try{resolve(new URL(message.url));}catch{reject(Error('Invalid Desktop ready URL'));}}
    if(message?.type==='fatal')reject(Error('Desktop fatal: '+redact(message.message??'').slice(0,500)));
   }));
   ready=await Promise.race([messages,run.exit.then(()=>{throw Error('Desktop exited '+run.tail);}),delay(90000,undefined,{ref:false}).then(()=>{throw Error('Desktop startup timed out');})]);
  }else{
   const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
   const code=`import{pathToFileURL}from'node:url';process.on('message',m=>{if(m==='shutdown')process.emit('SIGINT')});process.argv=[process.execPath,'dsh','--profile','web','--no-open','--port',${JSON.stringify(String(port))}];await(await import(pathToFileURL(${JSON.stringify(this.webCli())}))).runCli();`;
   run=this.launch(['--input-type=module','-e',code],true);
   ready=await until(async()=>{if(run.child.exitCode!==null)throw Error('Web exited '+run.tail);const file=path.join(this.managerHome,'launch.json');try{if((await fs.stat(file)).mtimeMs<started)return false;const data=JSON.parse(await fs.readFile(file,'utf8'));const url=new URL(data.url);return url.port===String(port)&&url;}catch{return false;}});
  }
  assert.equal(ready.hostname,'127.0.0.1','Test host must be local');
  let cookie;
  if(desktopSecret&&ready.pathname==='/'&&!ready.search){
   cookie='dsh-desktop-session='+desktopSecret;
  }else{
   const login=await fetch(ready,{redirect:'manual',signal:AbortSignal.timeout(10000)});
   assert.equal(login.status,303);cookie=login.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
  }
  assert(cookie);
  this.rpc=async(method,payload)=>{const resp=await fetch(new URL('/api/become-human-native',ready),{method:'POST',headers:{cookie,origin:ready.origin,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method:'become-human-native',payload:{method,payload}}),signal:AbortSignal.timeout(90000)});assert.equal(resp.status,200);const packet=await resp.json();if(!packet.result?.ok)throw Error('RPC '+(payload.op??payload.kind)+' '+JSON.stringify(packet.result?.error));return packet.result.value;};
  const state=await this.read('state');assert.equal(state.setup.environment.sourceProfile,this.profileName);assert(state.setup.environment.supported);this.hostVersion=state.setup.environment.dsh;
  if(expectMissingCredential){
   assert(!state.setup.required);
   assert.equal(state.status,'unavailable');
   assert.equal(state.manager.error,'MODEL_CREDENTIAL_MISSING');
   return state;
  }
  if(state.setup.required)await this.control('setup-complete',{requestId:randomUUID(),expectedRevision:state.setup.revision,provider:this.provider,model:this.model,ownerName:'',personaPreset:this.personaPreset,budgetPreset:'low',timeZone:'Asia/Shanghai',startAutonomy:false});
  const chat=await this.read('chat-state');if(this.sessionId)assert.equal(chat.sessionId,this.sessionId);this.sessionId=chat.sessionId;
  const info=JSON.parse(await fs.readFile(path.join(this.managerHome,'runtime-home/manager-process.json'),'utf8'));assert.equal(info.managerPid,run.child.pid);run.workerPid=info.workerPid;
  return this.read('state');
 }
 read(kind,extra={}){return this.rpc('read',{kind,sessionId:this.sessionId,...extra});}
 control(op,extra={}){return this.rpc('control',{op,sessionId:this.sessionId,...extra});}
 async pause(){await this.control('pause');await until(async()=>!(await this.read('chat-state')).agentBusy);}
 async close(){await this.stop();this.fixture?.closeAllConnections();if(this.fixture?.listening)await new Promise(resolve=>this.fixture.close(resolve));}
}

async function verifyWorkAssistant(host){
 const state=await host.read('export');
 assert.equal(state.profile.name,'工作助手');
 assert.equal(state.capabilitySettings.bridge.sessionReadEnabled,false);
 const calls=host.calls.length;
 const project=await fs.mkdtemp(path.join(host.home,'work-project-'));
 const read=()=>host.read('work-observation');
 const saveDirectories=async directories=>{
  const {settings}=await read();
  await host.control('configuration-save',{command:{op:'work-observation-configure',expectedRevision:settings.revision,settings:{enabled:true,directories}}});
 };
 const scan=async()=>{
  const previous=(await read()).directoryActivity.checkedAt;
  await host.control('work-observation-check');
  await host.control('once');
  const activity=await until(async()=>{
   const {directoryActivity}=await read();
   return directoryActivity.checkedAt>previous&&directoryActivity;
  });
  await host.pause();
  return activity;
 };
 assert.equal((await read()).settings.enabled,false);
 await saveDirectories([project]);
 await host.pause();
 await host.control('autonomy-configure',{settings:{enabled:true,proactiveEnabled:false,socialEnabled:false,quietStart:0,quietEnd:0}});
 assert.deepEqual((await scan()).events,[]);
 await fs.writeFile(path.join(project,'delivery.txt'),'private fixture body');
 const {events}=await scan();
 assert.equal(events.length,1);
 assert.equal(events[0].relativePath,'delivery.txt');
 assert.equal(events[0].kind,'added');
 assert(!JSON.stringify(events).includes('private fixture body'));
 await host.stop();await host.start();
 assert.deepEqual((await read()).directoryActivity.events,events);
 await saveDirectories([]);
 assert.deepEqual((await read()).directoryActivity.events,[]);
 assert.equal(host.calls.length,calls);
 await host.control('autonomy-configure',{settings:{enabled:false,quietStart:state.autonomy.quietStart,quietEnd:state.autonomy.quietEnd}});
 await host.record('work-assistant',{directoryOnly:true,metadataOnly:true,survivedRestart:true,revoked:true,modelCalls:0});
}

async function main(){
 const {values}=parseArgs({options:{tgz:{type:'string'},old:{type:'string'},exe:{type:'string'},'old-exe':{type:'string'},'pnpm-js':{type:'string'},'cache-dir':{type:'string'},'home-parent':{type:'string'},output:{type:'string'},mode:{type:'string'},'baseline-only':{type:'boolean'},'work-assistant':{type:'boolean'}}});assert(values.tgz&&(values.mode==='fresh'&&!values['baseline-only']||values.old),'--tgz required; upgrade and baseline runs also require --old');assert(!values.mode||['fresh','upgrade'].includes(values.mode),'--mode must be fresh or upgrade');
 const tgz=await fs.realpath(values.tgz),old=values.old?await fs.realpath(values.old):null,exe=values.exe?await fs.realpath(values.exe):undefined,pnpm=values['pnpm-js']?await fs.realpath(values['pnpm-js']):undefined;
 const oldExe=values['old-exe']?await fs.realpath(values['old-exe']):undefined;
 if(oldExe)assert(exe&&values.mode!=='fresh'&&!values['baseline-only'],'--old-exe requires a Desktop upgrade');
 const evidence=path.resolve(values.output??path.join(repository,'.dsh-verify/stable-release/install',exe?'desktop':'web',String(Date.now())));await fs.mkdir(evidence,{recursive:true});
 const parent=path.resolve(values['home-parent']??os.tmpdir());await fs.mkdir(parent,{recursive:true});const root=await fs.mkdtemp(path.join(await fs.realpath(parent),'human-release-install-'));
 const report={startedAt:new Date().toISOString(),baselineOnly:!!values['baseline-only'],candidateSha256:sha(await fs.readFile(tgz)),previousSha256:old?sha(await fs.readFile(old)):null,platform:exe?'desktop':'web',exe,oldExe,pnpm,root,realProviderCalls:0,phases:[],homes:[]};if(pnpm)report.packageManager={version:JSON.parse(await fs.readFile(path.resolve(pnpm,'../../package.json'),'utf8')).version,sha256:sha(await fs.readFile(pnpm)),kind:'isolated-node-js-cli'};
 if(!exe&&!pnpm)report.packageManager=await npxPackageManager();
 const record=async(name,value)=>{report.phases.push({name,...value});await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(report,null,2));console.log(name,JSON.stringify(value));};
 await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(report,null,2));
 let host;try{
  for(const mode of values['baseline-only']?['baseline']:values.mode?[values.mode]:['fresh','upgrade']){
   host=new ReleaseInstallHost({home:path.join(root,mode),personaPreset:mode==='fresh'&&values['work-assistant']?'work-assistant':'zhiqiu',exe:mode==='upgrade'&&oldExe?oldExe:exe,pnpm,cache:path.resolve(values['cache-dir']??path.join(repository,'.dsh-verify/stable-release/install-cache')),record:(name,data)=>record(mode+':'+name,data)});await host.prepare();report.homes.push({mode,home:host.home,profile:host.profile,managerHome:host.managerHome});
   const baselineVersion=await host.install(mode==='fresh'?tgz:old);const initial=await host.start();assert.equal(initial.manager.version,baselineVersion);
   if(mode==='fresh'&&values['work-assistant'])await verifyWorkAssistant(host);
   await host.control('message',{requestId:randomUUID(),text:host.ownerText});if((await host.read('chat-state')).desired==='paused')await host.control('once');await until(async()=>{const c=await host.read('chat-state');return c.messages.some(m=>m.kind==='assistant'&&m.text===host.answer);});await host.pause();
   const extension=fixtureExtension(),staged=await host.control('extension-stage',{data:extension.bytes.toString('base64')}),catalog=await host.read('extensions');
   const submitted=await host.control('extension-apply',{action:'install',requestId:randomUUID(),source:staged.source,expectedRevision:catalog.revision,trustedCode:true});
   const installed=await until(async()=>{const list=await host.read('extensions');const job=list.jobs.find(j=>j.id===submitted.extensionJob.id);return !list.busy&&job&&!['queued','running'].includes(job.status)&&job;},180000);assert.equal(installed.status,'completed',JSON.stringify(installed));
   assert((await host.read('plugin-center')).lifecycle.some(p=>p.owner===extension.name));
   const before=await host.read('export');assert(before.memories.some(m=>m.type==='episode'&&JSON.stringify(m).includes(host.ownerText)),'Owner episode not persisted');
   const tools=(await host.read('tool-catalog')).filter(t=>t.available).map(t=>t.id).sort();assert(tools.length>0);const calls=host.calls.length;await host.stop();
   if(mode==='upgrade'){
    if(oldExe){
     await record('upgrade:previous-host',{hostVersion:host.hostVersion,version:baselineVersion});
     host.exe=exe;
    }
    await host.install(tgz);
   }
   const after=await host.start();assert.equal(after.manager.version,JSON.parse(await fs.readFile(path.join(host.profile,'node_modules/dsh-become-human-web/package.json'),'utf8')).version);
   assert.equal((await host.read('chat-state')).desired,'paused','User pause must survive installation and reopen');
   const persisted=await host.read('export');assert.deepEqual(persisted.profile,before.profile);assert.deepEqual(persisted.memories,before.memories);assert.deepEqual(persisted.messages,before.messages);assert.equal(host.calls.length,calls,'Completed chat replayed on reopen');
   const afterTools=new Set((await host.read('tool-catalog')).filter(t=>t.available).map(t=>t.id));
   // Old builds included arithmetic. Only an explicitly installed plugin adds it now.
   for(const id of tools)if(id!=='calculate-numbers')assert(afterTools.has(id),'Existing capability lost: '+id);
   if(mode!=='baseline')assert(!afterTools.has('calculate-numbers'),'The optional arithmetic plugin was installed by default');
   const pluginCenter=await host.read('plugin-center');assert.equal(pluginCenter.items.filter(p=>p.name===extension.name&&p.registered).length,1);assert.equal(pluginCenter.lifecycle.filter(p=>p.owner===extension.name).length,1);
   await record(mode+':preservation',{hostVersion:host.hostVersion,version:after.manager.version,sessionId:host.sessionId,persona:true,memoryRecords:before.memories.length,messages:before.messages.length,userPause:true,availableCapabilities:afterTools.size,extensionRegisteredOnce:true,noRepeatedModelCalls:true});
   if(values['baseline-only']){await host.close();host=null;continue;}
   await host.control('start');await until(async()=>(await host.read('chat-state')).desired==='running');await host.stop();
   await host.start();await until(async()=>(await host.read('chat-state')).desired==='running');assert.equal(host.calls.length,calls,'Idle continuous reopen issued a model call');await host.pause();await host.stop();await host.start();assert.equal((await host.read('chat-state')).desired,'paused');
   assert(!host.calls.some(c=>c.startsWith('unexpected')));await record(mode+':continuous-and-pause',{continuousIntentResumed:true,explicitPausePreserved:true,sessionPreserved:true,modelRequests:host.calls});await host.close();host=null;
  }
  report.passed=true;
 }catch(error){report.passed=false;report.error=redact(error.stack).slice(-6000);if(host){report.fixtureRequests=host.calls;try{const chat=await host.read('chat-state');report.failureState={desired:chat.desired,agentBusy:chat.agentBusy,lastError:chat.run?.lastError};}catch{}}throw error;}
 finally{try{await host?.close();report.ownedProcessesClosed=true;}catch(error){report.ownedProcessesClosed=false;report.passed=false;report.cleanupError=redact(error.message);process.exitCode=1;}report.finishedAt=new Date().toISOString();await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(report,null,2));console.log('Evidence '+evidence);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();

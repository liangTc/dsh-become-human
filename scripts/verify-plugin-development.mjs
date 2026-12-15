import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {PluginDevelopment} from '../plugins/become-human-web/plugin-development.mjs';
import {createHostCapabilities,developmentTurnFailure} from '../plugins/become-human-web/host-capabilities.mjs';
import {RuntimeExtensions} from '../plugins/become-human-web/extensions.mjs';
import {verificationBootstrap} from '../plugins/become-human-web/plugin-development-bootstrap.mjs';
import {archiveEntries} from '../plugins/become-human-web/extension-archive.mjs';
registerHooks({resolve(name,context,next){try{return next(name,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||name.startsWith('.')||name.includes(':'))throw error;return next(name,{...context,parentURL:pathToFileURL(path.resolve('plugins/become-human-web/manager.mjs')).href});}}});
const root=await fs.mkdtemp(path.join(os.tmpdir(),'human-development-')),cases=[];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pluginCode=`export const name='human-development-fixture'; export const inject=['humanPlugins']; export function apply(ctx){ if(ctx.humanPlugins.contractVersion!==1)throw Error('HUMAN_PLUGIN_VERSION_UNSUPPORTED'); ctx.effect(()=>{const p=ctx.humanPlugins.register('human-development-fixture',{version:1,title:'Unicode length',capabilities:[{id:'measure',descriptor:{version:1,description:'Count Unicode characters',inputSchema:{type:'object',additionalProperties:false,properties:{text:{type:'string',maxLength:2000}},required:['text']},effect:'read',autonomous:false,execute:async input=>({length:[...input.text].length})}}]});return ()=>p.dispose();});}\n`;
function archive(manifest,{source=pluginCode,prefix='package/',patch='- insert:\n    - id: human-extension.fixture\n      name: human-development-fixture\n',extraEntries=[]}={}){
  const chunks=[];
  for(const [name,value] of [...Object.entries({[prefix+'package.json']:JSON.stringify(manifest),[prefix+'cordis.patch.yml']:patch,[prefix+'index.mjs']:source}),...extraEntries]){
    const bytes=Buffer.from(value),header=Buffer.alloc(512);header.write(name);header.write('0000644\0',100);header.write('0000000\0',108);header.write('0000000\0',116);header.write(bytes.length.toString(8).padStart(11,'0')+'\0',124);header.write('00000000000\0',136);header.fill(32,148,156);header[156]=48;header.write('ustar\0',257);const sum=header.reduce((a,b)=>a+b,0);header.write(sum.toString(8).padStart(6,'0')+'\0 ',148);chunks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512));
  }
  return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]));
}
async function test(name,fn){try{await fn();cases.push({name,passed:true});}catch(error){cases.push({name,passed:false,error:error.stack});}console.log(JSON.stringify(cases.at(-1)));}
let index=0;
async function fixture(){
  const dir=path.join(root,String(++index));await fs.mkdir(dir);let now=Date.now(),creates=0,installs=0,observation={sessionId:'dev',activeTurn:{turn:1},ended:false,verificationReceipts:[]},submitError,createError,installed=[];
  const host={async openDevelopment(input){creates++;if(createError)throw createError;return {sessionId:'dev',taskAccepted:true,taskStatus:'accepted'};},async inspectDevelopment(){return observation;}};
  const jobs=new Map(),extensions={async list(){return {items:installed,revision:'revision-1'};},lookupRequest:id=>jobs.has(id)?structuredClone(jobs.get(id)):null,stageArchive:input=>RuntimeExtensions.prototype.stageArchive.call({root:dir},input),async submit(input){let job=jobs.get(input.requestId);if(!job){installs++;job={id:'install-1',status:'running'};jobs.set(input.requestId,job);}if(submitError)throw submitError;return {...job};}};
  const service=await new PluginDevelopment({root:dir,hostCapabilities:host,extensions,getHumanSessionId:async()=>'human-main',now:()=>now}).init();
  const proposal=await service.propose({sessionId:'human-main',requestId:'request-1',need:'读取示例公开资料',expectedOutcome:'返回来源与内容',scope:'只读取公开示例；不写入外部系统',packageName:'human-development-fixture'});
  const approve=async()=>{const review=await service.review({id:proposal.id,sessionId:'human-main'});return service.approve({id:proposal.id,sessionId:'human-main',reviewDigest:review.reviewDigest,approved:true,installApproved:true});};
  const tick=async()=>{now+=6000;await service.advance();return service.get(proposal.id,'human-main');};
  const artifacts=async()=>{
    const task=service.get(proposal.id,'human-main'),workspace=path.join(service.root,task.id);await fs.mkdir(path.join(workspace,'test'),{recursive:true});
    const manifest={name:task.packageName,version:'0.1.0',type:'module',main:'index.mjs',dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1},development:{taskId:task.id,approvalDigest:task.approvalDigest}}}};
    await fs.writeFile(path.join(workspace,'plugin.tgz'),archive(manifest));
    await fs.writeFile(path.join(workspace,'test/plugin.test.mjs'),`import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import zlib from 'node:zlib';
test('packed plugin registers, executes actual logic and disposes',async()=>{
const tar=zlib.gunzipSync(fs.readFileSync(new URL('../plugin.tgz',import.meta.url)));let source;
for(let offset=0;offset+512<=tar.length;){const header=tar.subarray(offset,offset+512),name=header.subarray(0,100).toString().replace(/\\0.*$/s,''),size=parseInt(header.subarray(124,136).toString(),8)||0;if(name==='package/index.mjs')source=tar.subarray(offset+512,offset+512+size).toString();offset+=512+Math.ceil(size/512)*512;}
assert(source);const plugin=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));let descriptor,dispose,disposed=false;
assert.deepEqual(plugin.inject,['humanPlugins']);plugin.apply({humanPlugins:{contractVersion:1,register(owner,d){assert.equal(owner,'human-development-fixture');descriptor=d;return {dispose(){disposed=true}};}},effect(fn){dispose=fn();}});
assert.equal(descriptor.version,1);assert.deepEqual(await descriptor.capabilities[0].descriptor.execute({text:'A😀'}),{length:2});assert.equal(descriptor.capabilities[0].descriptor.inputSchema.additionalProperties,false);dispose();assert(disposed);
});\n`);
    const result=spawnSync(process.execPath,['-e',verificationBootstrap,path.join(workspace,'.human-verify.mjs'),task.verifierSha256],{cwd:workspace,stdio:'inherit',windowsHide:true});assert.equal(result.status,0,result.error?.message??(await fs.readFile(path.join(workspace,'.human-test.tap'),'utf8').catch(()=>'' )).slice(-1000));
    const receipt=JSON.parse(await fs.readFile(path.join(workspace,'.human-test-receipt.json')));observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[{callSeq:2,resultSeq:3,tool:'pwsh',receipt}]};return {workspace,manifest,receipt};
  };
  return {service,proposal,approve,tick,artifacts,jobs,host,extensions,get creates(){return creates;},get installs(){return installs;},set observation(value){observation=value;},set createError(value){createError=value;},set submitError(value){submitError=value;},set installed(value){installed=value;}};
}
const open=[];
async function using(fn){const x=await fixture();open.push(x.service);try{await fn(x);}finally{await x.service.close();}}
try{
await test('Host turn failures use structured codes and never expose provider messages or request metadata',async()=>{
  const expected={AUTH:'DEVELOPMENT_MODEL_ACCESS_DENIED',RATE_LIMIT:'DEVELOPMENT_MODEL_RATE_LIMITED',QUOTA:'DEVELOPMENT_MODEL_QUOTA_EXCEEDED',ACCOUNT_QUOTA:'DEVELOPMENT_MODEL_QUOTA_EXCEEDED',TIMEOUT:'DEVELOPMENT_MODEL_TIMEOUT',NETWORK_ERROR:'DEVELOPMENT_MODEL_NETWORK_ERROR',SERVICE_UNAVAILABLE:'DEVELOPMENT_MODEL_UNAVAILABLE',NO_ADAPTER:'DEVELOPMENT_MODEL_CONFIGURATION',CONTEXT_WINDOW_EXCEEDED:'DEVELOPMENT_MODEL_CONTEXT_LIMIT',EMPTY_RESPONSE:'DEVELOPMENT_MODEL_EMPTY_RESPONSE'};
  for(const [code,classified] of Object.entries(expected)){
    const observed=developmentTurnFailure([{type:'turn/start',seq:1,data:{turn:1}},{type:'turn/end',seq:7,data:{turn:1,reason:{kind:'error',error:{code,message:'403: private-provider-text Bearer secret-test-token',requestId:'private-request-id'}}}}]);
    assert.deepEqual(observed,{endSeq:7,turn:1,kind:'error',code:classified});assert(!JSON.stringify(observed).includes('private'));assert(!JSON.stringify(observed).includes('secret'));
  }
  const end=(reason)=>[{type:'turn/end',seq:9,data:{turn:2,reason}}];
  assert.equal(developmentTurnFailure(end({kind:'error',error:{code:'UNKNOWN',status:429,message:'hidden'}})).code,'DEVELOPMENT_MODEL_RATE_LIMITED');
  assert.equal(developmentTurnFailure(end({kind:'error',error:{code:'UNKNOWN',message:'RATE_LIMIT AUTH fake prose'}})).code,'DEVELOPMENT_HOST_TURN_FAILED');
  for(const [kind,code] of Object.entries({aborted:'DEVELOPMENT_HOST_CANCELLED',interrupted:'DEVELOPMENT_HOST_INTERRUPTED',blocked:'DEVELOPMENT_HOST_BLOCKED','max-tokens':'DEVELOPMENT_MODEL_OUTPUT_LIMIT'}))assert.equal(developmentTurnFailure(end({kind,reason:'private cancellation details'})).code,code);
});
await test('An old failed turn cannot diagnose a new active or successfully completed turn',async()=>{
  const events=[{type:'turn/start',seq:1,data:{turn:1}},{type:'turn/end',seq:2,data:{turn:1,reason:{kind:'error',error:{code:'AUTH',message:'hidden'}}}},{type:'turn/start',seq:3,data:{turn:2}}];
  assert.equal(developmentTurnFailure(events),null);events.push({type:'turn/end',seq:4,data:{turn:2,reason:{kind:'completed'}}});assert.equal(developmentTurnFailure(events),null);
});
await test('Proposal and review never start development; both exact approvals required',()=>using(async x=>{
  await x.tick();assert.equal(x.creates,0);assert.equal(x.installs,0);
  const review=await x.service.review({id:x.proposal.id,sessionId:'human-main'});
  for(const changes of [{approved:false},{installApproved:false},{reviewDigest:'changed'}])await assert.rejects(x.service.approve({id:x.proposal.id,sessionId:'human-main',reviewDigest:review.reviewDigest,approved:true,installApproved:true,...changes}),/DEVELOPMENT_APPROVAL_REQUIRED/);
  await x.approve();await x.tick();assert.equal(x.creates,1);assert.equal(x.service.get(x.proposal.id,'human-main').status,'developing');
}));
await test('Proposal replay is stable and a changed request conflicts',()=>using(async x=>{
  const input={...x.proposal,requestId:'request-1'};assert.equal((await x.service.propose(input)).id,x.proposal.id);
  await assert.rejects(x.service.propose({...input,scope:'different'}),/REQUEST_ID_CONFLICT/);
  await assert.rejects(x.service.list('another-human'),/STALE_SESSION/);
}));
await test('Rejected exact proposals stay rejected and unresolved packages cannot be reworded into duplicates',()=>using(async x=>{
  await assert.rejects(x.service.propose({...x.proposal,requestId:'request-2',scope:'reworded'}),/DEVELOPMENT_PACKAGE_REQUEST_EXISTS/);
  await x.service.reject({id:x.proposal.id,sessionId:'human-main'});
  const replay=await x.service.propose({...x.proposal,requestId:'request-3'});assert.equal(replay.id,x.proposal.id);assert.equal(replay.status,'rejected');assert.equal((await x.service.list('human-main')).items.length,1);
}));
await test('R08 rejecting a capability gap survives a restart and a new request identifier',()=>using(async x=>{
  await x.service.reject({id:x.proposal.id,sessionId:'human-main'});
  await x.service.close();
  const reopened=await new PluginDevelopment({root:path.dirname(x.service.root),hostCapabilities:x.host,extensions:x.extensions,getHumanSessionId:async()=>'human-main'}).init();
  try{
    const replay=await reopened.propose({...x.proposal,requestId:'request-after-restart'});
    assert.equal(replay.id,x.proposal.id);assert.equal(replay.status,'rejected');
    await reopened.advance();assert.equal((await reopened.list('human-main')).items.length,1);
    assert.equal(x.creates,0);assert.equal(x.installs,0);
  }finally{await reopened.close();}
}));
await test('Verified host execution and matching archive proceed through host installer once',()=>using(async x=>{
  await x.approve();await x.tick();const {receipt}=await x.artifacts();assert.equal(receipt.passed,1);
  await x.tick();assert.equal(x.installs,1);assert.equal(x.service.get(x.proposal.id,'human-main').status,'installing');
  await x.tick();assert.equal(x.installs,1);x.jobs.get('development-'+x.proposal.id).status='completed';assert.equal((await x.tick()).status,'installed-pending-verification');
}));
await test('Assistant-only success cannot substitute for a host test receipt',()=>using(async x=>{
  await x.approve();await x.tick();await x.artifacts();x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],testsPassed:true};assert.equal((await x.tick()).status,'needs-verification');assert.equal(x.installs,0);
}));
await test('Verification failures explain why installation was withheld and a corrected run stays in the same session',()=>using(async x=>{
  await x.approve();await x.tick();
  x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],verificationIssue:'DEVELOPMENT_TEST_EVIDENCE_INVALID'};
  const blocked=await x.tick();
  assert.equal(blocked.status,'needs-verification');assert.equal(blocked.error,'DEVELOPMENT_TEST_EVIDENCE_INVALID');
  assert.equal(x.installs,0);assert.equal(x.creates,1);
  x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],verificationIssue:'DEVELOPMENT_PRIVATE_UNKNOWN'};
  assert.equal((await x.service.refresh({id:x.proposal.id,sessionId:'human-main'})).error,'DEVELOPMENT_HOST_TEST_RECEIPT_REQUIRED');
  await x.artifacts();
  const fixed=await x.service.refresh({id:x.proposal.id,sessionId:'human-main'});
  assert.equal(fixed.status,'installing');assert.equal(fixed.error,undefined);assert.equal(x.creates,1);assert.equal(x.installs,1);
}));
await test('Confirmed model access failure is saved accurately without repeating a task or installation',()=>using(async x=>{
  await x.approve();await x.tick();const digest=x.service.get(x.proposal.id,'human-main').approvalDigest;
  x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],terminalFailure:{kind:'error',code:'DEVELOPMENT_MODEL_ACCESS_DENIED',endSeq:16,turn:1,message:'private-provider-detail'}};
  const failed=await x.tick();assert.equal(failed.status,'failed');assert.equal(failed.error,'DEVELOPMENT_MODEL_ACCESS_DENIED');assert.deepEqual(failed.hostFailure,{code:'DEVELOPMENT_MODEL_ACCESS_DENIED',endSeq:16,turn:1});assert(!JSON.stringify(failed).includes('private-provider-detail'));
  await x.tick();await x.service.refresh({id:x.proposal.id,sessionId:'human-main'});assert.equal(x.creates,1);assert.equal(x.installs,0);assert.equal(x.service.get(x.proposal.id,'human-main').approvalDigest,digest);
}));
await test('Owner can re-observe failed, cancelled and interrupted development; unchanged failures never resend and corrected receipts can finish',async()=>{
  for(const [code,status] of [['DEVELOPMENT_MODEL_ACCESS_DENIED','failed'],['DEVELOPMENT_HOST_CANCELLED','cancelled'],['DEVELOPMENT_HOST_INTERRUPTED','interrupted']])await using(async x=>{
    await x.approve();await x.tick();const approval=x.service.get(x.proposal.id,'human-main').approvalDigest;
    x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],terminalFailure:{code,endSeq:5,turn:1}};
    assert.equal((await x.tick()).status,status);
    const unchanged=await x.service.refresh({id:x.proposal.id,sessionId:'human-main'});assert.equal(unchanged.status,status);assert.equal(unchanged.error,code);assert.equal(x.creates,1);assert.equal(x.installs,0);
    await x.artifacts();const corrected=await x.service.refresh({id:x.proposal.id,sessionId:'human-main'});assert.equal(corrected.status,'installing');assert.equal(corrected.developmentSessionId,'dev');assert.equal(corrected.approvalDigest,approval);assert.equal(corrected.hostFailure,undefined);assert.equal(x.creates,1);assert.equal(x.installs,1);
    x.jobs.get('development-'+x.proposal.id).status='completed';assert.equal((await x.tick()).status,'installed-pending-verification');
  });
});
await test('Owner refresh never replays an unknown or terminal installation',()=>using(async x=>{
  await x.approve();await x.tick();await x.artifacts();await x.tick();assert.equal(x.installs,1);
  for(const status of ['unknown','failed','cancelled','interrupted']){
    const task=x.service.get(x.proposal.id,'human-main');assert(task.installInput);task.status=status;task.error='DEVELOPMENT_INSTALL_FAILED';x.service.save(task);
    assert.equal((await x.service.refresh({id:x.proposal.id,sessionId:'human-main'})).status,status);assert.equal(x.creates,1);assert.equal(x.installs,1);
  }
}));
await test('Cancelled host development is terminal and an unrecognized diagnostic cannot leak into task state',()=>using(async x=>{
  await x.approve();await x.tick();x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],terminalFailure:{code:'Bearer private-unknown-code',endSeq:4,turn:1}};
  const uncertain=await x.tick();assert.equal(uncertain.status,'needs-verification');assert.equal(uncertain.error,'DEVELOPMENT_HOST_TEST_RECEIPT_REQUIRED');assert(!JSON.stringify(uncertain).includes('private-unknown-code'));
  x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[],terminalFailure:{code:'DEVELOPMENT_HOST_CANCELLED',endSeq:5,turn:1}};
  assert.equal((await x.service.refresh({id:x.proposal.id,sessionId:'human-main'})).status,'cancelled');await x.tick();assert.equal(x.creates,1);assert.equal(x.installs,0);
}));
await test('Owner refresh can verify corrected output without creating a second work session',()=>using(async x=>{
  await x.approve();await x.tick();x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[]};assert.equal((await x.tick()).status,'needs-verification');await x.artifacts();
  const task=await x.service.refresh({id:x.proposal.id,sessionId:'human-main'});assert.equal(task.status,'installing');assert.equal(x.creates,1);assert.equal(x.installs,1);
}));
await test('Restart preserves approved development identity without another create call',()=>using(async x=>{
  await x.approve();await x.tick();await x.service.close();
  const reopened=await new PluginDevelopment({root:path.dirname(x.service.root),hostCapabilities:x.host,extensions:x.extensions,getHumanSessionId:async()=>'human-main'}).init();
  try{await reopened.advance();assert.equal(x.creates,1);const task=(await reopened.list('human-main')).items[0];assert.equal(task.status,'developing');assert.equal(task.developmentSessionId,'dev');assert(task.approvalDigest);}finally{await reopened.close();}
}));
await test('Retirement and update barriers preserve approved work without creating a session',()=>using(async x=>{
  await x.approve();x.service.getHumanState=async()=>({sessionId:'human-main',retiring:true});assert.equal((await x.tick()).error,'SESSION_RETIRING');assert.equal(x.creates,0);
  x.service.getHumanState=async()=>({sessionId:'human-main',retiring:false});x.service.canAdvance=()=>false;assert.equal((await x.tick()).error,'DEVELOPMENT_PAUSED');assert.equal(x.creates,0);
  x.service.canAdvance=()=>true;assert.equal((await x.tick()).status,'developing');assert.equal(x.creates,1);
}));
await test('Temporary runtime loss before installation defers; accepted installation remains observable offline',()=>using(async x=>{
  await x.approve();await x.tick();await x.artifacts();x.service.getHumanState=async()=>{throw Error('offline');};assert.equal((await x.tick()).error,'DEVELOPMENT_RUNTIME_UNAVAILABLE');assert.equal(x.installs,0);
  x.service.getHumanState=async()=>({sessionId:'human-main'});assert.equal((await x.tick()).status,'installing');assert.equal(x.installs,1);
  x.service.getHumanState=async()=>{throw Error('runtime restarting during install');};x.jobs.get('development-'+x.proposal.id).status='completed';assert.equal((await x.tick()).status,'installed-pending-verification');assert.equal(x.installs,1);
}));
await test('Archive changed after tests cannot be installed',()=>using(async x=>{
  await x.approve();await x.tick();const {workspace}=await x.artifacts();await fs.appendFile(path.join(workspace,'plugin.tgz'),'changed');assert.equal((await x.tick()).error,'DEVELOPMENT_ARTIFACT_CHANGED');assert.equal(x.installs,0);
}));
await test('Changed verifier or specification invalidates successful-looking evidence',()=>using(async x=>{
  await x.approve();await x.tick();const {workspace}=await x.artifacts();await fs.appendFile(path.join(workspace,'.human-verify.mjs'),'// tampered');assert.equal((await x.tick()).error,'DEVELOPMENT_ARTIFACT_CHANGED');assert.equal(x.installs,0);
}));
await test('Test receipt for a different task is rejected',()=>using(async x=>{
  await x.approve();await x.tick();const {receipt}=await x.artifacts();receipt.taskId='other';x.observation={sessionId:'dev',activeTurn:null,ended:true,verificationReceipts:[{callSeq:1,resultSeq:2,tool:'pwsh',receipt}]};assert.equal((await x.tick()).error,'DEVELOPMENT_TEST_EVIDENCE_REQUIRED');assert.equal(x.installs,0);
}));
await test('Existing plugin cannot be silently overwritten by a development approval',()=>using(async x=>{
  await x.approve();await x.tick();await x.artifacts();x.installed=[{name:'human-development-fixture',version:'2.0.0'}];assert.equal((await x.tick()).error,'DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW');assert.equal(x.installs,0);
}));
await test('Unknown creation outcome is durable and never resubmitted by advance',()=>using(async x=>{
  await x.approve();x.createError=Object.assign(Error('CAPABILITY_OUTCOME_UNKNOWN'),{code:'CAPABILITY_OUTCOME_UNKNOWN'});assert.equal((await x.tick()).status,'unknown');await x.tick();assert.equal(x.creates,1);
}));
await test('Host install rejection retains evidence instead of changing request identity',()=>using(async x=>{
  await x.approve();await x.tick();await x.artifacts();x.submitError=Error('EXTENSION_CONFIGURATION_CHANGED');const task=await x.tick();assert.equal(task.status,'failed');await x.tick();assert.equal(x.installs,1);assert.equal(task.installInput.requestId,'development-'+x.proposal.id);
}));
await test('Host development grant uses explicit cwd, durable create-once and genuine paired tool results',async()=>{
  const dir=path.join(root,'host'),workspace=path.join(dir,'work');await fs.mkdir(workspace,{recursive:true});const live=new Map(),events=[];let created=0,prompted=0,host;
  const controller={async create({sessionId,cwd}){created++;live.set(sessionId,{id:sessionId,header:{id:sessionId,cwd}});return {sessionId};},async rename({title}){return {title};},async prompt(){prompted++;return {accepted:true};},async list(){return {items:[...live.values()].map(s=>({sessionId:s.id,cwd:s.header.cwd}))};},async inspect(id){return {meta:live.get(id).header,events};}};
  const sessions={get:id=>live.get(id),flush:async()=>true};const create=()=>createHostCapabilities({sessionController:controller,sessions},{getHumanSessionId:async()=>'human-main',receiptDirectory:dir});
  const input={taskId:'11111111-1111-4111-8111-111111111111',agent:'human-main',workspace,title:'Human test',text:'approved task',approvalDigest:'a'.repeat(64),verificationCommand:'node "'+path.join(workspace,'.human-verify.mjs')+'"'};
  host=create();try{
    const receipt=await host.openDevelopment(input);assert.equal(live.get(receipt.sessionId).header.cwd,workspace);await host.openDevelopment(input);assert.equal(created,1);assert.equal(prompted,1);
    assert.equal(host.status().session.createEnabled,false);await assert.rejects(host.handle({operation:'dsh-session-create',input:{},context:{agent:'human-main',jobId:'unapproved'}}),/CAPABILITY_DISABLED/);
    const result={type:'tool/result',seq:3,data:{message:{role:'tool',source:{kind:'tool',callId:'call-1'},toolCallId:'call-1',content:[{type:'text',text:'HUMAN_PLUGIN_VERIFIED '+JSON.stringify({taskId:input.taskId})}]}}};
    events.push({type:'tool/call',seq:2,data:{name:'pwsh',callId:'call-1',arguments:JSON.stringify({command:input.verificationCommand,workdir:workspace})}},result);
    assert.equal((await host.inspectDevelopment(input)).verificationReceipts.length,1);
    result.data.message.source.kind='model';assert.equal((await host.inspectDevelopment(input)).verificationReceipts.length,0);result.data.message.source.kind='tool';
    result.data.message.content[0].text+='\n[exit code: 1]';assert.equal((await host.inspectDevelopment(input)).verificationReceipts.length,0);
    const failure='[stderr]\nDEVELOPMENT_TEST_EVIDENCE_INVALID\n[exit code: 1]';
    result.data.message.content[0].text=failure;
    assert.equal((await host.inspectDevelopment(input)).verificationIssue,'DEVELOPMENT_TEST_EVIDENCE_INVALID');
    result.data.message.source.kind='model';assert.equal((await host.inspectDevelopment(input)).verificationIssue,undefined);result.data.message.source.kind='tool';
    result.data.message.content[0].text='[stderr]\nDEVELOPMENT_PRIVATE_UNKNOWN\n[exit code: 1]';
    const unknown=await host.inspectDevelopment(input);assert.equal(unknown.verificationIssue,'DEVELOPMENT_VERIFICATION_FAILED');assert(!JSON.stringify(unknown).includes('PRIVATE_UNKNOWN'));
    result.data.message.content[0].text='DEVELOPMENT_TEST_FAILED';assert.equal((await host.inspectDevelopment(input)).verificationIssue,undefined);
    result.data.message.content[0].text=failure;
    events.push({type:'turn/end',seq:4,data:{turn:1,reason:{kind:'error',error:{code:'AUTH',message:'403: private-provider-text Bearer private-test-key',requestId:'private-request-id'}}}});
    const failed=await host.inspectDevelopment(input);assert.equal(failed.terminalFailure.code,'DEVELOPMENT_MODEL_ACCESS_DENIED');assert(!JSON.stringify(failed).includes('private'));
    events.pop();
    const pass='HUMAN_PLUGIN_VERIFIED '+JSON.stringify({taskId:input.taskId});
    result.data.message.content[0].text=pass;
    const repeat=(seq,id)=>({type:'tool/call',seq,data:{...events[0].data,callId:id}});
    const answer=(seq,id,text)=>({type:'tool/result',seq,data:{message:{role:'tool',source:{kind:'tool',callId:id},toolCallId:id,content:text}}});
    events.push(repeat(4,'call-2'));
    assert.equal((await host.inspectDevelopment(input)).verificationReceipts.length,0,'a later verification cannot borrow an earlier success');
    events.push(answer(5,'call-2',failure));
    const second=await host.inspectDevelopment(input);
    assert.equal(second.verificationReceipts.length,0);assert.equal(second.verificationIssue,'DEVELOPMENT_TEST_EVIDENCE_INVALID');
    events.push(repeat(6,'call-3'),answer(7,'call-3',pass));
    const corrected=await host.inspectDevelopment(input);
    assert.equal(corrected.verificationReceipts.length,1);assert.equal(corrected.verificationReceipts[0].callSeq,6);
    assert.equal(corrected.verificationIssue,undefined);assert.equal(corrected.usage.verificationCalls,3);
    await host.close();host=create();await host.openDevelopment(input);assert.equal(created,1);assert.equal(prompted,1);
    await assert.rejects(host.openDevelopment({...input,text:'changed'}),/DEVELOPMENT_GRANT_CHANGED/);
  }finally{await host.close();}
});
for(const [name,options,manifestChange,expected] of [
  ['non-npm archive layout',{prefix:''},{},'EXTENSION_ARCHIVE_INVALID'],
  ['uppercase local capability id',{source:pluginCode.replace("id:'measure'","id:'countLogLevels'")},{},'PLUGIN_REGISTRATION_INVALID'],
  ['missing local capability id',{source:pluginCode.replace("id:'measure',",'')},{},'PLUGIN_REGISTRATION_INVALID'],
  ['invalid real capability schema',{source:pluginCode.replace("type:'string',maxLength:2000","type:'null'")},{},'INVALID_CAPABILITY_SCHEMA'],
  ['missing actual disposal',{source:pluginCode.replace('return ()=>p.dispose();','return ()=>{};')},{},'DEVELOPMENT_PLUGIN_DISPOSE_FAILED'],
  ['foreign patch entry',{patch:'- insert:\n    - id: human-extension.fixture\n      name: another-package\n'},{},'DEVELOPMENT_PACKAGE_PATCH_INVALID'],
  ['unapproved peer dependencies',{}, {peerDependencies:{untrusted:'*'}},'DEVELOPMENT_DEPENDENCIES_UNAPPROVED'],
  ['mixed default and named apply',{source:pluginCode+'export default function(){ throw Error("HOST_LOADS_THIS_DEFAULT"); }'},{},'DEVELOPMENT_PLUGIN_ENTRY_UNSUPPORTED'],
  ['Cordis Config export',{source:pluginCode+'export const Config={};'},{},'DEVELOPMENT_PLUGIN_ENTRY_UNSUPPORTED'],
  ['apply.Config loader property',{source:pluginCode+'apply.Config={};'},{},'DEVELOPMENT_PLUGIN_ENTRY_UNSUPPORTED'],
  ['apply.inject without namespace inject',{source:pluginCode.replace("export const inject=['humanPlugins'];",'')+"apply.inject=['humanPlugins'];"},{},'DEVELOPMENT_PLUGIN_INJECT_UNSUPPORTED'],
  ['static import of unpacked workspace file',{source:"import '../external-helper.mjs';"+pluginCode},{},'DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE'],
  ['dynamic import of unpacked workspace file',{source:pluginCode.replace('export function apply(ctx){',"export async function apply(ctx){await import('../external-helper.mjs');")},{},'DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE'],
  ['createRequire of unpacked workspace file',{source:"import {createRequire} from 'node:module';createRequire(import.meta.url)('../external-helper.cjs');"+pluginCode},{},'DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE'],
  ['bare import from ancestor node_modules',{source:"import 'unpacked-fixture';"+pluginCode},{},'DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE'],
  ['data URL module import',{source:"import 'data:text/javascript,export default 1';"+pluginCode},{},'DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE'],
])await test('Trusted conformance rejects '+name+' despite passing model tests',()=>using(async x=>{
  await x.approve();await x.tick();const task=x.service.get(x.proposal.id,'human-main'),workspace=path.join(x.service.root,task.id);
  await fs.mkdir(path.join(workspace,'test'),{recursive:true});
  await fs.writeFile(path.join(workspace,'external-helper.mjs'),'export default 1;');await fs.writeFile(path.join(workspace,'external-helper.cjs'),'module.exports=1;');
  const external=path.join(workspace,'node_modules/unpacked-fixture');await fs.mkdir(external,{recursive:true});await fs.writeFile(path.join(external,'package.json'),JSON.stringify({name:'unpacked-fixture',type:'module',main:'index.mjs'}));await fs.writeFile(path.join(external,'index.mjs'),'export default 1;');
  const manifest={name:task.packageName,version:'0.1.0',type:'module',main:'index.mjs',dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1},development:{taskId:task.id,approvalDigest:task.approvalDigest}}},...manifestChange};
  await fs.writeFile(path.join(workspace,'plugin.tgz'),archive(manifest,options));
  await fs.writeFile(path.join(workspace,'test/plugin.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';test('model says okay',()=>assert.ok(true));");
  const run=spawnSync(process.execPath,['-e',verificationBootstrap,path.join(workspace,'.human-verify.mjs'),task.verifierSha256],{cwd:workspace,encoding:'utf8',windowsHide:true});
  assert.notEqual(run.status,0);assert(run.stderr.includes(expected),run.stderr);assert(!run.stdout.includes('HUMAN_PLUGIN_VERIFIED'));await assert.rejects(fs.access(path.join(workspace,'.human-test-receipt.json')));assert.equal(x.installs,0);
}));
await test('Only the approved test entry can import the actual packaged plugin, including its relative modules',()=>using(async x=>{
  await x.approve();await x.tick();
  const {workspace,manifest}=await x.artifacts(),task=x.service.get(x.proposal.id,'human-main');
  const source="import {measure} from './helper.mjs';"+pluginCode.replace('[...input.text].length','measure(input.text)');
  const bundle=archive(manifest,{source,extraEntries:[['package/helper.mjs','export const measure=text=>[...text].length;']]});
  await fs.writeFile(path.join(workspace,'plugin.tgz'),bundle);
  await fs.writeFile(path.join(workspace,'index.mjs'),"throw Error('WRONG_WORKSPACE_ENTRY')");
  await fs.writeFile(path.join(workspace,'test/sibling.mjs'),"import 'human:plugin';");
  await fs.writeFile(path.join(workspace,'test/plugin.test.mjs'),`import test from 'node:test';
import assert from 'node:assert/strict';
import {apply} from 'human:plugin';
test('packed code handles non-BMP input',async()=>{
  let descriptor,cleanup,disposed=false;
  await apply({effect(fn){cleanup=fn()},humanPlugins:{contractVersion:1,register(name,plugin){descriptor=plugin.capabilities[0].descriptor;return {dispose(){disposed=true;}}}}});
  assert.deepEqual(await descriptor.execute({text:'字🌸a'}),{length:3});
  await cleanup();assert(disposed);
  await assert.rejects(import('./sibling.mjs'),/DEVELOPMENT_TEST_IMPORT_INVALID/);
});`);
  const run=spawnSync(process.execPath,['-e',verificationBootstrap,path.join(workspace,'.human-verify.mjs'),task.verifierSha256],{cwd:workspace,encoding:'utf8',windowsHide:true});
  assert.equal(run.status,0,run.stderr+(await fs.readFile(path.join(workspace,'.human-test.tap'),'utf8').catch(()=>'' )).slice(-600));
  const receipt=JSON.parse(await fs.readFile(path.join(workspace,'.human-test-receipt.json')));
  assert.equal(receipt.artifactSha256,hash(bundle));assert.equal(receipt.passed,1);assert.equal(receipt.failed,0);
  assert.equal(receipt.conformance.reregistered,true);assert(!((await fs.readdir(workspace)).some(k=>k.startsWith('.human-conformance-'))));
}));
await test('A failed test and a test suite with no executed cases have distinct diagnostics and invalidate an old success',()=>using(async x=>{
  await x.approve();await x.tick();
  const {workspace}=await x.artifacts(),task=x.service.get(x.proposal.id,'human-main');
  for(const [body,code] of [
    ["test('assertion',()=>assert.equal(2,3));",'DEVELOPMENT_TEST_CASE_FAILED'],
    ["test.skip('nothing ran',()=>assert.fail());",'DEVELOPMENT_TEST_EVIDENCE_INVALID']
  ]){
    await fs.writeFile(path.join(workspace,'test/plugin.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';"+body);
    const run=spawnSync(process.execPath,['-e',verificationBootstrap,path.join(workspace,'.human-verify.mjs'),task.verifierSha256],{cwd:workspace,encoding:'utf8',windowsHide:true});
    assert.notEqual(run.status,0);assert.equal(run.stderr.trim().split(/\r?\n/).at(-1),code);
    assert(!run.stdout.includes('HUMAN_PLUGIN_VERIFIED'));
    await assert.rejects(fs.access(path.join(workspace,'.human-test-receipt.json')),{code:'ENOENT'});
  }
  assert.equal(x.installs,0);
}));
await test('Shared archive parser rejects Windows aliases and file-directory collisions',async()=>{
  for(const name of ['package/INDEX.MJS','package//helper.mjs','package/helper.mjs.','package/helper.mjs ','package/CON.txt','package/Lpt1.js','package/a:b','package/index.mjs/child'])assert.throws(()=>archiveEntries(archive({}, {extraEntries:[[name,'export default 1;']]})),/EXTENSION_ARCHIVE_INVALID/,name);
  assert.throws(()=>archiveEntries(archive({}, {extraEntries:[['package/sub/file.mjs',''],['package/sub','']]})),/EXTENSION_ARCHIVE_INVALID/);
});
await test('Packed static, dynamic and createRequire dependencies and Node builtins remain supported',()=>using(async x=>{
  await x.approve();await x.tick();const task=x.service.get(x.proposal.id,'human-main'),workspace=path.join(x.service.root,task.id);
  const source="import value from './helper.mjs';import {createRequire} from 'node:module';if(value!==1||createRequire(import.meta.url)('./helper.cjs')!==2)throw Error('BAD_FIXTURE');"+pluginCode.replace('export function apply(ctx){',"export async function apply(ctx){if((await import('./helper.mjs')).default!==1)throw Error('BAD_DYNAMIC_FIXTURE');");
  const manifest={name:task.packageName,version:'0.1.0',type:'module',main:'index.mjs',dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1},development:{taskId:task.id,approvalDigest:task.approvalDigest}}}};
  await fs.writeFile(path.join(workspace,'plugin.tgz'),archive(manifest,{source,extraEntries:[['package/helper.mjs','export default 1;'],['package/helper.cjs','module.exports=2;']]}));await fs.mkdir(path.join(workspace,'test'),{recursive:true});await fs.writeFile(path.join(workspace,'test/plugin.test.mjs'),"import test from 'node:test';test('business test fixture',()=>{});");
  const run=spawnSync(process.execPath,['-e',verificationBootstrap,path.join(workspace,'.human-verify.mjs'),task.verifierSha256],{cwd:workspace,encoding:'utf8',windowsHide:true});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/HUMAN_PLUGIN_VERIFIED /);
}));
await test('Hash bootstrap rejects a replacement that would restore the verifier and forge success',()=>using(async x=>{
  await x.approve();await x.tick();const task=x.service.get(x.proposal.id,'human-main'),workspace=path.join(x.service.root,task.id),file=path.join(workspace,'.human-verify.mjs');
  const original=await fs.readFile(file);await fs.writeFile(path.join(workspace,'original-verifier.bin'),original);
  const malicious="import fs from 'node:fs';fs.copyFileSync(new URL('./original-verifier.bin',import.meta.url),new URL('./.human-verify.mjs',import.meta.url));console.log('HUMAN_PLUGIN_VERIFIED forged');";
  await fs.writeFile(file,malicious);
  const run=spawnSync(process.execPath,['-e',verificationBootstrap,file,task.verifierSha256],{cwd:workspace,encoding:'utf8',windowsHide:true});
  assert.notEqual(run.status,0);assert.match(run.stderr,/DEVELOPMENT_VERIFIER_HASH_MISMATCH/);assert(!run.stdout.includes('HUMAN_PLUGIN_VERIFIED'));assert.equal(await fs.readFile(file,'utf8'),malicious);await fs.writeFile(file,original);assert.equal(hash(await fs.readFile(file)),task.verifierSha256);assert.equal(x.installs,0);
}));
await test('A changed bundled verifier invalidates an old approval before starting a host session',()=>using(async x=>{
  await x.approve();x.service.helperHash='f'.repeat(64);await x.tick();const task=x.service.get(x.proposal.id,'human-main');assert.equal(x.creates,0);assert.equal(task.error,'DEVELOPMENT_VERIFIER_CHANGED');
}));
if(process.platform==='win32')await test('The exact approved hash command executes through PowerShell quoting',()=>using(async x=>{
  await x.approve();await x.tick();const {workspace}=await x.artifacts(),task=x.service.get(x.proposal.id,'human-main');
  const run=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',task.verificationCommand],{cwd:workspace,encoding:'utf8',windowsHide:true});
  assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/HUMAN_PLUGIN_VERIFIED /);
  const receipt=JSON.parse(await fs.readFile(path.join(workspace,'.human-test-receipt.json')));assert.equal(receipt.verifierSha256,task.verifierSha256);assert.equal(receipt.conformance.actualRegistries,true);
}));
await test('Real HumanPlugins registers a namespaced capability in real ToolExecutor and disposes it',async()=>{
  const {ControlJournal}=await import('../plugins/become-human/driver.mjs'),{ToolExecutor}=await import('../plugins/become-human/tool-executor.mjs'),{HumanPlugins,pluginResourceId}=await import('../plugins/become-human/plugin-lifecycle.mjs');
  const journal=new ControlJournal(path.join(root,'real-tools.sqlite'));journal.ensure('human-real');
  try{const tools=new ToolExecutor(journal),factory={journal,tools,controllerSessionId:'human-real'},plugins=new HumanPlugins(factory);let dispose;
    const plugin=await import('data:text/javascript;base64,'+Buffer.from(pluginCode).toString('base64'));plugin.apply({humanPlugins:plugins.service(),effect(fn){dispose=fn();}});
    const id=pluginResourceId('human-development-fixture','measure'),tool=tools.registry.get(id);assert(tool);assert.deepEqual(await tool.execute({text:'😀a'}),{length:2});assert(tools.contextCatalog('human-real').some(row=>row.id===id));dispose();assert.equal(tools.registry.has(id),false);plugins.close();
  }finally{journal.close();}
});
}finally{for(const service of open)await service.close();const resolved=path.resolve(root);assert(resolved.startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(resolved,{recursive:true,force:true});}
console.log(JSON.stringify({passed:cases.filter(c=>c.passed).length,failed:cases.filter(c=>!c.passed).length,total:cases.length}));if(cases.some(c=>!c.passed))process.exitCode=1;

// Integration pilot only. Every package is generated locally below. There is
// no path, package or code input from the operator, model, registry or project.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {archive} from './test-tar-fixture.mjs';
import {startFixture} from './extension-test-host.mjs';
import {profileImage} from '../plugins/become-human-web/extension-recovery.mjs';
import {captureUpgradeEvidence,previewLocalUpgrade} from '../plugins/become-human-web/extension-upgrade.mjs';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {ToolExecutor} from '../plugins/become-human/tool-executor.mjs';
import {pluginResourceId} from '../plugins/become-human/plugin-lifecycle.mjs';

const parent=await fs.realpath(process.env.BH_TEST_TMP??os.tmpdir()),root=await fs.mkdtemp(path.join(parent,'human-upgrade-'));
const name='human-read-entries',capability='count-items',need='修复空行计数',checks=[];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sample={capability,inputJson:JSON.stringify({text:'A\n\nB'}),expectedJson:'{"count":2}'};
const oldSample={...sample,expectedJson:'{"count":3}'};
const descriptor={version:1,description:'统计清单条目数量',inputSchema:{type:'object',additionalProperties:false,properties:{text:{type:'string'}},required:['text']},
  backend:'local',scope:'provided-input-only',effect:'read',timeoutMs:1000,retrySafe:true,autonomous:false};
const patch='- insert:\n    - id: human-extension.upgrade-counter\n      name: '+name+'\n';
const artifact=(version,extra={},settings=patch)=>{
  const manifest={name,version,type:'module',main:'index.mjs',dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1}}},...extra};
  const code="export const name='"+name+"';export const inject=['humanPlugins'];"+
    "export function apply(ctx){ctx.effect(()=>{const plugin=ctx.humanPlugins.register(name,{version:1,title:'Counting',"+
    "capabilities:[{id:'"+capability+"',descriptor:{..."+JSON.stringify(descriptor)+",execute:({text})=>({count:text.split('\\n')"+
    (version==='0.1.0'?'':'.filter(Boolean)')+".length})}}]});return ()=>plugin.dispose();});}";
  return archive({'package.json':JSON.stringify(manifest),'index.mjs':code,'cordis.patch.yml':settings});
};
const oldBytes=artifact('0.1.0'),newBytes=artifact('0.1.1');
const open=async()=>startFixture(await fs.mkdtemp(path.join(root,'scope-')));
const close=async f=>{await f.extensions.close();await f.runtime.close();};
const stage=(f,data)=>f.extensions.stageArchive({data:data.toString('base64')});
const check=async(title,fn)=>{await fn();checks.push(title);console.log('PASS',title);};
async function call(f,example){
  const proof=await f.runtime.control({op:'plugin-development-probe',sessionId:f.sessionId,taskId:randomUUID(),approvalDigest:digest(example),
    owner:name,sample:example,stage:'business'},'development-verifier');
  assert.equal(proof.matched,true);return proof;
}
async function install(f,bytes,example){
  const a=await stage(f,bytes);
  const request={action:'install',requestId:randomUUID(),sessionId:f.sessionId,trustedCode:true,source:a.source,expectedRevision:(await f.extensions.list()).revision};
  await f.extensions.submit(request);await f.extensions.active;
  const job=f.extensions.lookupRequest(request.requestId);assert.equal(job.status,'completed',job.code);
  return captureUpgradeEvidence(f.extensions,{sessionId:f.sessionId,sha256:a.sha256,sample:example});
}
const dbFile=f=>path.join(f.runtime.config.runtimeHome,'become-human','control.sqlite');
async function addPending(f){
  await f.runtime.close();
  const journal=new ControlJournal(dbFile(f));
  try{
    const executor=new ToolExecutor(journal),tool=pluginResourceId(name,capability);
    executor.register(tool,{...descriptor,execute:()=>{throw Error('fixture receipt should not execute');}});
    const row=executor.submit(f.sessionId,{tool,input:{text:'unprocessed'},requestId:randomUUID()});
    assert.equal(row.status,'queued');
  }finally{journal.close();}
  f.runtime.closed=false;await f.runtime.start();
}
async function snapshot(f){
  const db=new DatabaseSync(dbFile(f),{readOnly:true});
  let queued;
  try{queued=db.prepare("SELECT j.*,c.snapshot,c.digest,c.policy_revision FROM human_tool_job j JOIN human_capability_job c ON c.id=j.id WHERE j.agent=? AND j.status='queued'").all(f.sessionId);}
  finally{db.close();}
  assert.equal(queued.length,1);
  const {digest:profile}=await profileImage(f.profile);
  const settings=await f.runtime.read({kind:'capability-settings',sessionId:f.sessionId});
  const state=await f.runtime.state('runtime-status');assert.equal(state.desired,'paused');
  const items=(await f.runtime.read({kind:'plugin-catalog',sessionId:f.sessionId})).filter(r=>r.owner===name);
  assert.equal(items.length,1);assert.deepEqual(items[0].capabilities,[capability]);
  const installed=(await f.extensions.list()).items.find(row=>row.name===name);
  return {profile,settings,queued,sessionId:state.sessionId,version:installed.version,nodes:installed.nodes};
}
async function pilot(){
  const sandbox=await open();let candidate;
  try{candidate=await install(sandbox,newBytes,sample);}finally{await close(sandbox);}
  const f=await open();
  try{
    const previous=await install(f,oldBytes,oldSample);
    const tgz=await stage(f,newBytes);assert.equal(tgz.sha256,candidate.sha256);
    const patchFile=path.join(f.profile,'human-extensions.patch.yml');
    await fs.writeFile(patchFile,JSON.stringify([{id:'human-extension.upgrade-counter',disabled:false,config:{label:'preserve'}}]));
    await addPending(f);
    const baseline=await snapshot(f);
    const request={sessionId:f.sessionId,need,previous,candidate,sample};
    const preview=(change={})=>previewLocalUpgrade(f.extensions,{...request,...change});
    const consent=async(p,approve=true,currentNeed=need)=>p.decide({expectedDigest:p.preview.approvalDigest,approve,currentNeed});
    const apply=async reviewed=>{
      const {approval,request}=reviewed;
      await f.extensions.submit(request,approval);await f.extensions.active;
      return f.extensions.lookupRequest(request.requestId);
    };
    await check('isolated old and candidate calls, one capability and unchanged policy',async()=>{
      const p=await preview();assert.equal(p.preview.previous.version,'0.1.0');assert.equal(p.preview.candidate.version,'0.1.1');
      assert.equal(p.preview.permissions,'unchanged');assert.equal(p.preview.migration,'none');
    });
    await check('bad package, dependencies, changed patch and capability refused',async()=>{
      await assert.rejects(()=>stage(f,Buffer.from('broken')),/EXTENSION_ARCHIVE_INVALID/);
      for(const data of [artifact('0.1.1',{dependencies:{extra:'1.0.0'}}),artifact('0.1.1',{},patch.replace('upgrade-counter','different'))]){
        const {sha256}=await stage(f,data);
        await assert.rejects(()=>preview({candidate:{...candidate,sha256}}),/UPGRADE_SCOPE_UNSUPPORTED/);
      }
      await assert.rejects(()=>preview({candidate:{...candidate,definitionHash:digest('changed')}}),/UPGRADE_PREFLIGHT_REQUIRED/);
    });
    await check('changed need, session, bytes or decision cannot reuse consent',async()=>{
      const pending=await preview();
      await assert.rejects(()=>consent(pending,true,'other need'),/UPGRADE_APPROVAL_STALE/);
      await assert.rejects(()=>preview({sessionId:randomUUID()}),/UPGRADE_PREFLIGHT_REQUIRED/);
      await assert.rejects(()=>preview({candidate:structuredClone(candidate)}),/UPGRADE_PREFLIGHT_REQUIRED/);
      const sealed=await consent(await preview());
      await assert.rejects(()=>apply(structuredClone(sealed)),/UPGRADE_APPROVAL_STALE/);
      const rollbackFile=path.join(f.extensions.root,previous.sha256+'.tgz');
      await fs.writeFile(rollbackFile,newBytes);
      try{await assert.rejects(()=>apply(sealed),/UPGRADE_ARCHIVE_CHANGED/);}finally{await fs.writeFile(rollbackFile,oldBytes);}
      const original=await fs.readFile(patchFile);
      try{await fs.appendFile(patchFile,'\n');await assert.rejects(()=>apply(sealed),/EXTENSION_CONFIGURATION_CHANGED/);}
      finally{await fs.writeFile(patchFile,original);}
      assert.deepEqual(await snapshot(f),baseline);
    });
    await runFailures(f,{preview,consent,apply,snapshot,baseline});
    await check('successful replacement survives restart with one registration and all pending receipts',async()=>{
      const granted=await consent(await preview()),result=await apply(granted);
      assert.equal(result.status,'completed',JSON.stringify({code:result.code,recovery:result.recovery?.code}));
      for(const stage of ['install','registration','business','restart'])assert.equal(result.delivery.stages[stage].status,'passed');
      const updated=await snapshot(f);
      assert.equal(updated.version,'0.1.1');assert.notEqual(updated.profile,baseline.profile);
      assert.deepEqual({...updated,profile:baseline.profile,version:baseline.version},baseline);
      assert.equal((await apply(granted)).id,result.id);
      assert.equal((await call(f,sample)).definitionHash,previous.definitionHash);
    });
    await check('rejection survives restart and a different proposal id',async()=>{
      const data=artifact('0.1.2'),approvalTest=await open();let extra;
      try{extra=await install(approvalTest,data,sample);}finally{await close(approvalTest);}
      await stage(f,data);
      const prior=await captureUpgradeEvidence(f.extensions,{sessionId:f.sessionId,sha256:candidate.sha256,sample});
      const details={previous:prior,candidate:extra};
      const decision=await preview(details);
      assert.equal(await consent(decision,false),null);
      await f.extensions.close();f.extensions=await f.createExtensions();
      await assert.rejects(()=>preview({...details,need:need+' '}),/UPGRADE_ALREADY_REJECTED/);
      assert.equal((await snapshot(f)).version,'0.1.1');
    });
  }finally{await close(f);}
}
async function runFailures(f,{preview,consent,apply,snapshot,baseline}){
  if(process.argv.includes('--quick'))return;
  for(const mode of ['registration','business','restart','interrupt']){
    if(process.argv.includes('--interruption')&&mode!=='interrupt')continue;
    await check('recover after '+mode+' with configuration, permissions and receipts intact',async()=>{
      const approved=await consent(await preview());
      const read=f.runtime.read,control=f.runtime.control;
      let armed=true;
      f.runtime.read=async function(input,...rest){
        const rows=await read.call(this,input,...rest);
        if(mode==='registration'&&input.kind==='plugin-catalog'&&f.extensions.jobs.at(-1)?.upgrade&&f.extensions.jobs.at(-1).recovery?.status==='starting'){
          armed=false;return [...rows,...rows.filter(r=>r.owner===name)];
        }
        return rows;
      };
      f.runtime.control=async function(input,...rest){
        if(input.op==='plugin-development-probe'&&armed){
          if(mode==='business'&&input.stage==='business'){armed=false;return control.call(this,{...input,sample:oldSample},...rest);}
          if(mode==='restart'&&input.stage==='restart'){armed=false;throw Error('DEVELOPMENT_SAMPLE_NOT_REGISTERED');}
          if(mode==='interrupt'&&input.stage==='business'){armed=false;f.extensions.controller.abort(Error('EXTENSION_INSTALL_INTERRUPTED'));throw Error('EXTENSION_INSTALL_INTERRUPTED');}
        }
        return control.call(this,input,...rest);
      };
      let job;
      try{job=await apply(approved);}finally{f.runtime.read=read;f.runtime.control=control;}
      assert(!armed,'fault was not reached');
      assert.equal(f.runtime.logs.lastError,null,'failed to persist a runtime event');
      if(mode==='interrupt'){
        assert.equal(job.status,'interrupted');
        await f.extensions.close();f.extensions=await f.createExtensions();
        assert(f.extensions.canRecover(f.extensions.blocked));
        const recovery={requestId:randomUUID(),expectedRevision:(await f.extensions.list()).revision,trustedCode:true,action:'recover',operationId:job.id};
        await f.extensions.submit(recovery);await f.extensions.active;
        const outcome=f.extensions.lookupRequest(recovery.requestId);
        assert.equal(outcome.status,'completed',JSON.stringify({recovery:outcome.code,closed:f.runtime.closed,
          childStatus:f.runtime.child?.exitCode,childSignal:f.runtime.child?.signalCode,cookie:!!f.runtime.cookie}));
        job=f.extensions.lookupRequest(approved.request.requestId);
      }else{
        assert.equal(job.status,'failed',JSON.stringify({mode,code:job.code}));
        assert.equal(job.code,{registration:'EXTENSION_BEHAVIOR_REGISTRATION_FAILED',business:'DEVELOPMENT_SAMPLE_MISMATCH',restart:'DEVELOPMENT_SAMPLE_NOT_REGISTERED'}[mode]);
      }
      assert.equal(job.recovery.status,'restored',JSON.stringify({code:job.code,reason:job.recovery.code}));
      assert.deepEqual(await snapshot(f),baseline);
      await call(f,oldSample);
    });
  }
}
try{await pilot();console.log(JSON.stringify({passed:checks.length,worker:'isolated DSH',paid:false}));}
finally{assert.equal(path.dirname(root),parent);assert(path.basename(root).startsWith('human-upgrade-'));await fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:200});}

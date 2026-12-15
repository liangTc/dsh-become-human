// Run only on inactive, upgraded release-test profiles with loopback fixtures.
import {ReleaseInstallHost,verifyArchiveFiles,until} from './verify-release-install.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';

const {values}=parseArgs({options:{install:{type:'string'},tgz:{type:'string'},exe:{type:'string'}}});
const install=JSON.parse(await fs.readFile(values.install,'utf8')),exe=values.exe?await fs.realpath(values.exe):undefined;
assert(install.passed&&install.ownedProcessesClosed&&install.platform===(exe?'desktop':'web'));
if(exe)assert.equal(install.exe,exe);
assert.equal(install.candidateSha256,createHash('sha256').update(await fs.readFile(values.tgz)).digest('hex'));
const homes=await fs.realpath(path.resolve(import.meta.dirname,'../.dsh-verify/stable-release/install-homes'));
const home=await fs.realpath(install.homes.find(r=>r.mode==='upgrade').home);
assert(path.dirname(path.dirname(home))===homes&&path.basename(home)==='upgrade');
assert(/^human-release-install-[\w-]+$/.test(path.basename(path.dirname(home))));
const host=new ReleaseInstallHost({home,exe,cache:path.resolve('.dsh-verify/stable-release/install-cache')});
const manifest=JSON.parse(await fs.readFile(path.join(host.profile,'package.json'),'utf8'));
assert(manifest.name==='human-release-acceptance'&&manifest.private);
await verifyArchiveFiles(values.tgz,path.join(host.profile,'node_modules/dsh-become-human-web'));
const file=path.join(host.profile,'cordis.patch.yml');
let original;
try{
 await host.prepare({existing:true});
 original=await fs.readFile(file,'utf8');
 const patch=JSON.parse(original),entry=patch.find(r=>r.id==='llm-pi-ai').config.providers[host.provider];
 assert.equal(new URL(entry.baseURL).hostname,'127.0.0.1');
 assert.equal(entry.apiKeyEnv,'BH_QA_SYNTHETIC_API_KEY');
 entry.apiKeyEnv='BH_QA_INTENTIONALLY_MISSING';
 await fs.writeFile(file,JSON.stringify(patch));
 await host.start({expectMissingCredential:true});
 console.log('PASS missing credential on startup',host.hostVersion);
 await until(async()=>(await host.read('state')).setup.modelSync?.state==='missing',16000);
 const restoredAt=Date.now();
 await fs.writeFile(file,original);
 const restored=await until(async()=>{
  const s=await host.read('state').catch(()=>null);
  return s?.management&&s.setup.modelSync?.state==='current'&&s;
 },25000);
 const restoreMs=Date.now()-restoredAt;
 assert.equal(restored.sessionId,install.phases.find(p=>p.name==='upgrade:preservation').sessionId);
 assert.equal(restored.desired,'paused');
 assert(restored.management.allowedRoutes.some(r=>r.provider===host.provider&&r.model===host.model));
 host.sessionId=restored.sessionId;
 const managerFile=path.join(host.managerHome,'runtime-home/manager-process.json');
 const info=JSON.parse(await fs.readFile(managerFile,'utf8'));
 assert.equal(info.managerPid,host.active.child.pid);
 host.active.workerPid=info.workerPid;
 console.log('PASS repaired credential automatically recovers the original paused session',restoreMs);
 await host.control('runtime-stop');
 await until(async()=>(await host.read('state')).status==='unavailable',12000);
 entry.apiKeyEnv='BH_QA_SYNTHETIC_API_KEY';
 entry.displayName='Account updated while explicitly stopped';
 await fs.writeFile(file,JSON.stringify(patch));
 const stopped=await until(async()=>{
  const s=await host.read('state');
  return s.setup.models.some(m=>m.providerLabel===entry.displayName)&&s;
 },15000);
 console.log('sync after manual stop',stopped.setup.modelSync?.state);
 await wait(3500);
 const inactive=await host.read('state');
 assert.equal(inactive.status,'unavailable');
 assert.equal(inactive.sessionId,null);
 assert(!inactive.management);
 await host.control('runtime-restart');
 const resumed=await until(async()=>{
  const s=await host.read('state').catch(()=>null);
  return s?.management&&s.setup.modelSync?.state==='current'&&s;
 },25000);
 assert.equal(resumed.sessionId,restored.sessionId);
 assert.equal(resumed.desired,'paused');
 assert.deepEqual(host.calls,[]);
 console.log(JSON.stringify({passed:true,version:host.hostVersion,restoreMs,manualStopPreserved:true,modelCalls:host.calls.length}));
}finally{
 try{await host.close();}finally{if(original)await fs.writeFile(file,original);}
}

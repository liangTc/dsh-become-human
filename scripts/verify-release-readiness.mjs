// Synthetic evidence exercises the gate only. No fixture is a release acceptance.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {readWindowsSample,soakSummaryFixture} from './verify-release-soak.mjs';
import {evaluateReadiness} from './release-readiness.mjs';
import {stableReleaseSuites} from './release-suites.mjs';
const directory=await fs.mkdtemp(path.join(os.tmpdir(),'human-readiness-unit-')),tgz=path.join(directory,'candidate.tgz'),fingerprint='a'.repeat(64),old=path.join(directory,'previous.tgz'),day=86400000;
async function writePackage(file,version){
const bytes=Buffer.from(JSON.stringify({name:'dsh-become-human-web',version})),header=Buffer.alloc(512);header.write('package/package.json');header.write(bytes.length.toString(8).padStart(11,'0')+'\0',124);header.fill(32,148,156);header.write('0',156);header.write(header.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);const archive=gzipSync(Buffer.concat([header,bytes,Buffer.alloc((512-bytes.length%512)%512),Buffer.alloc(1024)]));await fs.writeFile(file,archive);return createHash('sha256').update(archive).digest('hex');}
const oldHash=await writePackage(old,'0.7.3'),candidateSha256=await writePackage(tgz,'0.8.0');
const finishedAt=new Date(Date.now()-10000).toISOString(),startedAt=new Date(Date.now()-day-20000).toISOString(),close={ownedProcessesClosed:true,finishedAt};
const index={schema:1,package:'package.json',install:{web:'install-web.json',desktopRc3:'install-rc3.json',desktopRc5:'install-rc5.json',desktop030Rc2:'install-030rc2.json'},ui:{web:'ui-web.json',desktopRc3:'ui-rc3.json',desktopRc5:'ui-rc5.json',desktop030Rc2:'ui-030rc2.json'},regression:'regression.log',model:'model.json',soak:{web:'soak-web.json',desktop:'soak-desktop.json'}};
const data={'evidence-index.json':index,'package.json':{version:'0.8.0',sha256:candidateSha256,sourceFingerprint:fingerprint}};
for(const [key,platform,hostVersion] of [['web','web','0.2.0-rc.2'],['rc3','desktop','0.2.2-rc.3'],['rc5','desktop','0.2.2-rc.5'],['030rc2','desktop','0.3.0-rc.2']]){
 const phases=[];for(const mode of ['fresh','upgrade']){if(mode==='upgrade')phases.push({name:mode+':installed',version:'0.7.3',archiveSha256:oldHash,archiveFilesVerified:340,actualCli:true});phases.push({name:mode+':installed',version:'0.8.0',archiveSha256:candidateSha256,actualCli:true,archiveFilesVerified:341},{name:mode+':preservation',version:'0.8.0',hostVersion,persona:true,userPause:true,extensionRegisteredOnce:true,noRepeatedModelCalls:true,memoryRecords:1,messages:2},{name:mode+':continuous-and-pause',continuousIntentResumed:true,explicitPausePreserved:true,sessionPreserved:true});}
 data['install-'+key+'.json']={...close,passed:true,baselineOnly:false,previousSha256:oldHash,candidateSha256,platform,phases,packageManager:{version:'11.28.5',kind:'npx-node-js-cli'}};
 data['ui-'+key+'.json']={...close,passed:true,candidateSha256,kind:platform==='desktop'?'actual-packaged-electron-ui':'actual-web-ui',platform,hostVersion,errors:[],verification:{rendererLoaded:true,chatEditable:true,approvalRequired:true,feedbackPersisted:true,revisionBlocksApproval:true,rejectionPersisted:true,noRuntimeErrors:true}};
}
data['model.json']={...close,schema:1,passed:true,candidateSha256,realProviderCalls:5,checks:{autonomousDiscovery:true,ownerApproval:true,realDevelopment:true,trustedVerification:true,hostInstallation:true,businessAcceptance:true,restartPersistence:true}};
data['regression.log']={profile:'stable',releaseRegression:stableReleaseSuites.map(suite=>({suite,exitCode:0})),sourceFingerprint:fingerprint,sourceUnchanged:true};
for(const platform of ['web','desktop'])data['soak-'+platform+'.json']={schema:1,status:'completed',passed:true,qualifying:true,version:'0.8.0',platform,hostVersion:platform==='web'?'0.2.0-rc.2':'0.2.2-rc.5',archive:{sha256:candidateSha256,filesVerified:341,filesVerifiedAtEnd:341},requestedHours:24,elapsedMs:day+1000,wallElapsedMs:day+1000,startedAt,finishedAt,clock:'Date.now and process.hrtime.bigint; no clock manipulation',quietHours:{observed:true,nextDayWake:true},checks:{ownedProcessesClosed:true,unexpectedWorkerRecovery:true,manualPausePreserved:true,uniqueMessagesMemoriesTasks:true,finalPackageUnchanged:true,rssObserved:true,realCrossDay:true,realDuration24h:true},errors:[],heartbeats:Array.from({length:1440},(_,i)=>({elapsedMs:(i+1)*60000}))};
const write=(file,value)=>fs.writeFile(path.join(directory,file),JSON.stringify(value));for(const [file,value] of Object.entries(data))await write(file,value);
const check=options=>evaluateReadiness({tgz,old,candidateSha256,previousSha256:oldHash,evidence:directory,fingerprint:async()=>fingerprint,probeOwnership:async()=>true,...options});
let cases=0;async function rejected(name,file,mutate,code){const copy=structuredClone(data[file]);mutate(copy);await write(file,copy);try{const result=await check();assert.equal(result.ready,false,name);assert(result.blockers.some(b=>b.code===code),JSON.stringify(result.blockers));assert(!JSON.stringify(result).includes(directory),'Local path leaked');cases++;}finally{await write(file,data[file]);}}
try{
 const summaryRequest={input:{turns:[{rows:[{id:'excluded',text:'unavailable'},{id:'a',text:'一段原文'}]}]},outputContract:{topics:[],onlySourceIds:['a'],maxItemTextChars:3}};
 assert.deepEqual(soakSummaryFixture(summaryRequest),{topics:[{text:'一段原',sourceIds:['a']}],decisions:[],openQuestions:[],corrections:[]});cases++;
 assert.equal(soakSummaryFixture({input:summaryRequest.input}),null);cases++;
 assert.throws(()=>soakSummaryFixture({...summaryRequest,input:{turns:[]}}),/no eligible source/);cases++;
 const expired=Object.assign(Error('sampler timeout'),{killed:true,signal:'SIGTERM'});
 const delays=[],timeouts=[];
 const rows=await readWindowsSample('fixture',{run:async(_cmd,_args,options)=>{
  delays.push(options.timeout);if(delays.length===1)throw expired;
  return {stdout:JSON.stringify({pid:42,rss:1536})};
 },onTimeout:ms=>timeouts.push(ms)});
 assert.deepEqual(delays,[15000,25000]);assert.deepEqual(timeouts,[15000]);
 assert.deepEqual(rows,[{pid:42,rss:1536}]);cases++;
 let retries=0;
 await assert.rejects(readWindowsSample('fixture',{run:async()=>{retries++;throw expired;}}),/PROCESS_SAMPLE_TIMEOUT/);
 assert.equal(retries,2);cases++;
 for(const error of [Error('access denied'),Object.assign(Error('buffer exceeded'),{killed:true,code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'})]){
  let count=0;await assert.rejects(readWindowsSample('fixture',{run:async()=>{count++;throw error;}}),e=>e===error);
  assert.equal(count,1);cases++;
 }
 await assert.rejects(readWindowsSample('fixture',{run:async()=>({stdout:'not valid'})}),SyntaxError);cases++;
 assert.equal((await check()).ready,true);cases++;
 for(const [options,code] of [
  [{old:undefined},'PREVIOUS_PATH_AND_SHA_REQUIRED'],[{candidateSha256:undefined},'CANDIDATE_PATH_AND_SHA_REQUIRED'],
  [{previousSha256:candidateSha256},'PREVIOUS_SHA_MISMATCH'],[{candidateSha256:oldHash},'CANDIDATE_SHA_MISMATCH'],
  [{old:tgz,previousSha256:candidateSha256},'UPGRADE_REQUIRES_NEWER_CANDIDATE'],
  [{old:tgz,tgz:old,previousSha256:candidateSha256,candidateSha256:oldHash},'UPGRADE_REQUIRES_NEWER_CANDIDATE'],
 ]){assert((await check(options)).blockers.some(b=>b.code===code),code);cases++;}
 await rejected('wrong previous archive','install-rc5.json',r=>{r.previousSha256=candidateSha256;},'INSTALL_PREVIOUS_SHA_MISMATCH');
 await rejected('wrong previous version','install-web.json',r=>{r.phases.find(p=>p.archiveSha256===oldHash).version='0.7.1';},'UPGRADE_BASELINE_UNVERIFIED');
 await rejected('wrong previous digest','install-web.json',r=>{r.phases.find(p=>p.archiveSha256===oldHash).archiveSha256=fingerprint;},'UPGRADE_BASELINE_UNVERIFIED');
 await rejected('unexpected reinstall','install-web.json',r=>{r.phases.push(r.phases.find(p=>p.archiveSha256===oldHash));},'UPGRADE_BASELINE_UNVERIFIED');
 await rejected('stale archive','install-web.json',r=>{r.candidateSha256=oldHash;},'CANDIDATE_SHA_MISMATCH');
 await rejected('baseline alone','install-web.json',r=>{r.baselineOnly=true;},'INSTALL_NOT_COMPLETED');
 await rejected('missing upgrade','install-web.json',r=>{r.phases=r.phases.filter(p=>!p.name.startsWith('upgrade:'));},'INSTALL_UPGRADE_ARTIFACT_UNVERIFIED');
 await rejected('native old pnpm','install-web.json',r=>{r.packageManager.version='11.23.0';},'WEB_PACKAGE_MANAGER_UNVERIFIED');
 await rejected('package built from other source','package.json',r=>{r.sourceFingerprint=oldHash;},'PACKAGE_SOURCE_MISMATCH');
 await rejected('stale regression','regression.log',r=>{r.sourceFingerprint=oldHash;},'REGRESSION_SOURCE_MISMATCH');
 await rejected('mutated during test','regression.log',r=>{r.sourceUnchanged=false;},'REGRESSION_SOURCE_MISMATCH');
 await rejected('too few suites','regression.log',r=>{r.releaseRegression.pop();},'STABLE_REGRESSION_INCOMPLETE');
 await rejected('duplicate suites','regression.log',r=>{r.releaseRegression[1].suite=r.releaseRegression[0].suite;},'STABLE_REGRESSION_INCOMPLETE');
 await rejected('malformed suite','regression.log',r=>{r.releaseRegression[1]=null;},'STABLE_REGRESSION_INCOMPLETE');
 await rejected('required requirements suite replaced at same count','regression.log',r=>{r.releaseRegression.find(s=>s.suite==='development-requirements').suite='synthetic-replacement';},'STABLE_REGRESSION_INCOMPLETE');
 await rejected('required readiness suite missing','regression.log',r=>{r.releaseRegression=r.releaseRegression.filter(s=>s.suite!=='release-readiness');},'STABLE_REGRESSION_INCOMPLETE');
 await rejected('stub business evidence','model.json',r=>{r.checks.businessAcceptance=false;},'MODEL_BUSINESS_ACCEPTANCE_UNVERIFIED');
 await rejected('synthetic model','model.json',r=>{r.realProviderCalls=0;},'REAL_MODEL_ACCEPTANCE_INCOMPLETE');
 await rejected('new Desktop reuses old renderer results','ui-030rc2.json',r=>{r.hostVersion='0.2.2-rc.5';},'UI_SURFACE_NOT_VERIFIED');
 await rejected('new Desktop omits upgrade','install-030rc2.json',r=>{r.phases=r.phases.filter(p=>!p.name.startsWith('upgrade:'));},'UPGRADE_BASELINE_UNVERIFIED');
 await rejected('unbound UI','ui-rc5.json',r=>{delete r.candidateSha256;},'CANDIDATE_SHA_MISMATCH');
 await rejected('UI not actual renderer','ui-rc5.json',r=>{r.kind='synthetic-react';},'UI_SURFACE_NOT_VERIFIED');
 await rejected('UI missing persisted feedback','ui-web.json',r=>{delete r.verification.feedbackPersisted;},'UI_CHECKS_INCOMPLETE');
 await rejected('UI revision can still be approved','ui-rc3.json',r=>{r.verification.revisionBlocksApproval=false;},'UI_CHECKS_INCOMPLETE');
 await rejected('short soak disguised as qualifying','soak-web.json',r=>{r.elapsedMs=120000;},'SOAK_REAL_DURATION_UNDER_24H');
 await rejected('wall clock jump','soak-web.json',r=>{r.wallElapsedMs=120000;},'SOAK_REAL_DURATION_UNDER_24H');
 await rejected('soak observation gap','soak-web.json',r=>{r.heartbeats=[r.heartbeats[0],r.heartbeats.at(-1)];},'SOAK_OBSERVATION_INCOMPLETE');
 await rejected('soak still running','soak-web.json',r=>{r.status='observing';},'SOAK_NOT_QUALIFYING');
 await rejected('soak errors','soak-desktop.json',r=>{r.errors=['token=PRIVATE_SHOULD_NOT_BE_COPIED'];},'SOAK_CHECKS_INCOMPLETE');
 await rejected('not closed','ui-web.json',r=>{r.ownedProcessesClosed=false;},'OWNED_PROCESSES_NOT_CONFIRMED_CLOSED');
 const live=await check({probeOwnership:async()=>false});assert(live.blockers.some(b=>b.code==='OWNED_PROCESSES_ACTIVE_OR_UNVERIFIABLE'));cases++;
 await fs.unlink(path.join(directory,'model.json'));assert((await check()).blockers.some(b=>b.code==='EVIDENCE_MISSING_OR_UNREADABLE'));await write('model.json',data['model.json']);cases++;
 await rejected('path escape','evidence-index.json',r=>{r.model='../private.json';},'EVIDENCE_PATH_MISSING_OR_INVALID');
 await fs.unlink(path.join(directory,'evidence-index.json'));assert((await check()).blockers.some(b=>b.code==='INDEX_MISSING_OR_INVALID'));cases++;
 console.log(JSON.stringify({suite:'release-readiness',passed:cases,failed:0,scope:'synthetic gate unit cases; not release acceptance'}));
}finally{assert.equal(path.dirname(directory),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true,force:true});}

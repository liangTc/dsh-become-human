// Read-only evidence gate. It never installs, starts a host, publishes, or repairs
// evidence. Only explicit evidence-index.json paths are considered.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {execFile} from 'node:child_process';
import {promisify,parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {root,sourceFingerprint} from './release-files.mjs';
import {stableReleaseSuites} from './release-suites.mjs';

const releaseHosts=[
 ['web','web','0.2.0-rc.2'],
 ['desktopRc3','desktop','0.2.2-rc.3'],
 ['desktopRc5','desktop','0.2.2-rc.5'],
 ['desktop030Rc2','desktop','0.3.0-rc.2']
];

const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),day=86400000;
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const within=(base,file)=>{const p=path.relative(base,file);return p===''||p!=='..'&&!p.startsWith('..'+path.sep)&&!path.isAbsolute(p);};
const positive=value=>Number.isSafeInteger(value)&&value>0;
const json=file=>fs.readFile(file,'utf8').then(JSON.parse);
const endTime=report=>Number.isFinite(Date.parse(report.finishedAt));
function artifact(bytes){
 const tar=gunzipSync(bytes,{maxOutputLength:128*1024*1024}),names=new Set();let manifest;
 for(let offset=0;offset+512<=tar.length;){const header=tar.subarray(offset,offset+512);if(header.every(b=>b===0))break;
  const field=(a,b)=>header.subarray(a,b).toString('utf8').split('\0')[0].trim(),sizeText=field(124,136),sum=field(148,156),type=field(156,157),name=[field(345,500),field(0,100)].filter(Boolean).join('/');
  if(!/^[0-7]+$/.test(sizeText)||!/^[0-7]+$/.test(sum)||header.reduce((n,b,i)=>n+(i>=148&&i<156?32:b),0)!==parseInt(sum,8))throw Error('INVALID_ARCHIVE');
  const size=parseInt(sizeText,8);if(!name.startsWith('package/')||name.includes('\\')||name.split('/').some(s=>s==='.'||s==='..')||!['','0','5'].includes(type)||offset+512+size>tar.length||names.has(name.toLowerCase()))throw Error('INVALID_ARCHIVE');
  names.add(name.toLowerCase());if(name==='package/package.json')manifest=JSON.parse(tar.subarray(offset+512,offset+512+size).toString());offset+=512+Math.ceil(size/512)*512;
 }if(manifest?.name!=='dsh-become-human-web'||!/^\d+\.\d+\.\d+$/.test(manifest.version))throw Error('NOT_STABLE_CANDIDATE');return {name:manifest.name,version:manifest.version,sha256:hash(bytes)};
}
async function processStart(pid){
 try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return null;throw error;}
 if(process.platform==='win32'){
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop'; $p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){$p.StartTime.ToUniversalTime().ToString('o')}`],{windowsHide:true,timeout:10000,maxBuffer:2048});return stdout.trim()||null;
 }
 const stat=await fs.readFile('/proc/'+pid+'/stat','utf8');return stat.slice(stat.lastIndexOf(')')+2).split(' ')[19];
}
async function ownership(report){
 const explicit=report.ownedProcesses;if(Array.isArray(explicit)){
  if(!explicit.length)return false;
  for(const item of explicit){if(!positive(item.pid)||typeof item.start!=='string')return false;const current=await processStart(item.pid);if(current!==null&&(current===item.start||Date.parse(current)===Date.parse(item.start)))return false;}
  return true;
 }
 const homes=Array.isArray(report.homes)?report.homes.map(item=>item.home):report.home?[report.home]:[];if(!homes.length)return false;
 const temporary=await fs.realpath(os.tmpdir());
 for(const home of homes){
  if(typeof home!=='string'||!path.isAbsolute(home))return false;const qaRoot=path.dirname(home);
  if(!['fresh','upgrade'].includes(path.basename(home))||!/^human-release-install-[A-Za-z0-9_-]+$/.test(path.basename(qaRoot))||!within(temporary,qaRoot)&&!within(path.join(root,'.dsh-verify'),qaRoot))return false;
  const real=await fs.realpath(home);if(real!==path.resolve(home))return false;
  const runtime=path.join(home,...(report.platform==='desktop'?['become-human-desktop']:[]),'become-human-manager/runtime-home');
  for(const name of ['manager-process.json','.human-running.lock']){
   const file=path.join(runtime,name);let data,stat;try{stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink())return false;data=await json(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
   for(const pid of [data.pid,data.managerPid,data.workerPid].filter(positive)){const current=await processStart(pid);if(current!==null){const born=Date.parse(current);if(!Number.isFinite(born)||born<=stat.mtimeMs+1000)return false;}}
  }
 }
 return true;
}

export async function evaluateReadiness({tgz,old,candidateSha256,previousSha256,evidence=path.join(root,'.dsh-verify/stable-release'),fingerprint=sourceFingerprint,probeOwnership=ownership}={}){
 const report={schema:1,status:'blocked',ready:false,candidate:null,previous:null,checks:[],blockers:[]};let candidate,previous,currentFingerprint,index;
 const add=(id,reference,reasons)=>{const unique=[...new Set(reasons)];report.checks.push({id,status:unique.length?'blocked':'passed',...(reference?{evidence:reference}:{}),reasons:unique});for(const code of unique)report.blockers.push({check:id,code,...(reference?{evidence:reference}:{})});};
 async function verifyPackage(id,file,expected){
  const key=id.toUpperCase();
  if(typeof file!=='string'||!file||!sha(expected)){add(id,null,[key+'_PATH_AND_SHA_REQUIRED']);return;}
  try{
   const data=artifact(await fs.readFile(file));
   if(data.sha256!==expected){add(id,null,[key+'_SHA_MISMATCH']);return;}
   if(id==='candidate'){currentFingerprint=await fingerprint();if(!sha(currentFingerprint))throw Error('INVALID_FINGERPRINT');}
   report[id]=id==='candidate'?{...data,sourceFingerprint:currentFingerprint}:data;
   add(id,null,[]);return data;
  }catch{add(id,null,[key+'_MISSING_OR_INVALID']);}
 }
 candidate=await verifyPackage('candidate',tgz,candidateSha256);
 previous=await verifyPackage('previous',old,previousSha256);
 if(candidate&&previous){
  const parts=candidate.version.split('.').map(Number),prior=previous.version.split('.').map(Number);
  const difference=parts.findIndex((n,i)=>n!==prior[i]);
  add('upgrade',null,difference>=0&&parts[difference]>prior[difference]&&previous.sha256!==candidate.sha256?[]:['UPGRADE_REQUIRES_NEWER_CANDIDATE']);
 }
 try{index=await json(path.join(evidence,'evidence-index.json'));if(index.schema!==1)throw Error('INVALID_INDEX');add('index','evidence-index.json',[]);}catch{add('index','evidence-index.json',['INDEX_MISSING_OR_INVALID']);return report;}
 async function load(id,reference,format='json'){
  if(typeof reference!=='string'||!reference||!reference.match(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)||reference.split('/').some(part=>!part||part==='.'||part==='..')){add(id,null,['EVIDENCE_PATH_MISSING_OR_INVALID']);return null;}
  try{const base=await fs.realpath(evidence),file=await fs.realpath(path.join(base,reference));if(!within(base,file))throw Error('PATH_ESCAPE');const bytes=await fs.readFile(file);if(bytes.length>64*1024*1024)throw Error('TOO_LARGE');
   const value=format==='regression'?JSON.parse(bytes.toString().trimEnd().split(/\r?\n/).at(-1)):JSON.parse(bytes);if(!value||typeof value!=='object'||Array.isArray(value))throw Error('INVALID_SCHEMA');return {value,reference};
  }catch{add(id,reference,['EVIDENCE_MISSING_OR_UNREADABLE']);return null;}
 }
 const exactSha=(value,reasons)=>{if(!candidate||!sha(value)||value!==candidate.sha256)reasons.push('CANDIDATE_SHA_MISMATCH');};
 async function closed(value,reasons,flag=value.ownedProcessesClosed){if(flag!==true)reasons.push('OWNED_PROCESSES_NOT_CONFIRMED_CLOSED');try{if(!await probeOwnership(value))reasons.push('OWNED_PROCESSES_ACTIVE_OR_UNVERIFIABLE');}catch{reasons.push('OWNED_PROCESSES_ACTIVE_OR_UNVERIFIABLE');}}
 const packaged=await load('package',index.package);if(packaged){const p=packaged.value,reasons=[];exactSha(p.sha256,reasons);if(p.version!==candidate?.version)reasons.push('PACKAGE_VERSION_MISMATCH');if(p.sourceFingerprint!==currentFingerprint||!sha(p.sourceFingerprint))reasons.push('PACKAGE_SOURCE_MISMATCH');add('package',packaged.reference,reasons);}
 for(const [key,platform,hostVersion] of releaseHosts){
  const entry=await load('install.'+key,index.install?.[key]);if(!entry)continue;const r=entry.value,reasons=[];exactSha(r.candidateSha256,reasons);
  if(!previous||r.previousSha256!==previous.sha256)reasons.push('INSTALL_PREVIOUS_SHA_MISMATCH');
  if(r.passed!==true||r.baselineOnly!==false||!endTime(r))reasons.push('INSTALL_NOT_COMPLETED');if(r.platform!==platform)reasons.push('HOST_PLATFORM_MISMATCH');
  if(key==='web'&&(r.packageManager?.version!=='11.28.5'||!['isolated-node-js-cli','npx-node-js-cli'].includes(r.packageManager?.kind)))reasons.push('WEB_PACKAGE_MANAGER_UNVERIFIED');
  for(const mode of ['fresh','upgrade']){
   const phases=Array.isArray(r.phases)?r.phases.filter(p=>p&&typeof p==='object'):[],installed=phases.filter(p=>p.name===mode+':installed'&&p.version===candidate?.version),preserved=phases.filter(p=>p.name===mode+':preservation'),resumed=phases.filter(p=>p.name===mode+':continuous-and-pause');
   if(installed.length!==1||installed[0].archiveSha256!==candidate?.sha256||installed[0].actualCli!==true||!positive(installed[0].archiveFilesVerified))reasons.push('INSTALL_'+mode.toUpperCase()+'_ARTIFACT_UNVERIFIED');
   const p=preserved[0];if(preserved.length!==1||p?.version!==candidate?.version||p?.hostVersion!==hostVersion||!['persona','userPause','extensionRegisteredOnce','noRepeatedModelCalls'].every(k=>p?.[k]===true)||!positive(p?.memoryRecords)||!positive(p?.messages))reasons.push('INSTALL_'+mode.toUpperCase()+'_PRESERVATION_INCOMPLETE');
   if(resumed.length!==1||!['continuousIntentResumed','explicitPausePreserved','sessionPreserved'].every(k=>resumed[0]?.[k]===true))reasons.push('INSTALL_'+mode.toUpperCase()+'_RECOVERY_INCOMPLETE');
   const installs=phases.filter(p=>p.name===mode+':installed');
   if(mode==='upgrade'){
    const first=installs[0];
    if(!previous||installs.length!==2||first?.version!==previous.version||first.archiveSha256!==previous.sha256||first.actualCli!==true||!positive(first.archiveFilesVerified)||installs[1]!==installed[0])reasons.push('UPGRADE_BASELINE_UNVERIFIED');
   }else if(installs.length!==1)reasons.push('INSTALL_FRESH_ARTIFACT_UNVERIFIED');
  }
  await closed(r,reasons);add('install.'+key,entry.reference,reasons);
 }
 const regression=await load('regression',index.regression,'regression');if(regression){const r=regression.value,reasons=[],rows=r.releaseRegression;
  if(r.profile!=='stable'||!Array.isArray(rows)||rows.length<stableReleaseSuites.length||rows.some(s=>!s||typeof s.suite!=='string'||s.exitCode!==0||s.error)||new Set(rows.map(s=>s.suite)).size!==rows.length||stableReleaseSuites.some(suite=>rows.filter(row=>row.suite===suite).length!==1))reasons.push('STABLE_REGRESSION_INCOMPLETE');
  if(r.sourceUnchanged!==true||!sha(r.sourceFingerprint)||r.sourceFingerprint!==currentFingerprint)reasons.push('REGRESSION_SOURCE_MISMATCH');add('regression',regression.reference,reasons);
 }
 const model=await load('model',index.model);if(model){const r=model.value,reasons=[];exactSha(r.candidateSha256,reasons);
  if(r.schema!==1||r.passed!==true||!endTime(r)||!positive(r.realProviderCalls))reasons.push('REAL_MODEL_ACCEPTANCE_INCOMPLETE');
  for(const key of ['autonomousDiscovery','ownerApproval','realDevelopment','trustedVerification','hostInstallation','businessAcceptance','restartPersistence'])if(r.checks?.[key]!==true)reasons.push('MODEL_'+key.replace(/[A-Z]/g,s=>'_'+s).toUpperCase()+'_UNVERIFIED');
  await closed(r,reasons);add('model',model.reference,reasons);
 }
 for(const [key,platform,hostVersion] of releaseHosts){
  const entry=await load('ui.'+key,index.ui?.[key]);if(!entry)continue;const r=entry.value,reasons=[];exactSha(r.candidateSha256,reasons);
  if(r.passed!==true||!endTime(r)||r.kind!==(platform==='desktop'?'actual-packaged-electron-ui':'actual-web-ui')||r.platform!==platform||r.hostVersion!==hostVersion)reasons.push('UI_SURFACE_NOT_VERIFIED');
  if(!['rendererLoaded','chatEditable','approvalRequired','feedbackPersisted','revisionBlocksApproval','rejectionPersisted','noRuntimeErrors'].every(k=>r.verification?.[k]===true)||!Array.isArray(r.errors)||r.errors.length)reasons.push('UI_CHECKS_INCOMPLETE');
  await closed(r,reasons);add('ui.'+key,entry.reference,reasons);
 }
 for(const platform of ['web','desktop']){
  const entry=await load('soak.'+platform,index.soak?.[platform]);if(!entry)continue;const r=entry.value,reasons=[];exactSha(r.archive?.sha256,reasons);
  if(r.schema!==1||r.status!=='completed'||r.passed!==true||r.qualifying!==true||r.platform!==platform||r.version!==candidate?.version)reasons.push('SOAK_NOT_QUALIFYING');
  if(!releaseHosts.some(([,os,version])=>os===platform&&r.hostVersion===version))reasons.push('SOAK_HOST_VERSION_UNVERIFIED');
  if(![r.requestedHours,r.elapsedMs,r.wallElapsedMs].every(Number.isFinite)||!(r.requestedHours>=24&&r.elapsedMs>=day&&r.wallElapsedMs>=day&&Date.parse(r.finishedAt)-Date.parse(r.startedAt)>=day&&Date.parse(r.finishedAt)<=Date.now()+60000)||r.clock!=='Date.now and process.hrtime.bigint; no clock manipulation')reasons.push('SOAK_REAL_DURATION_UNDER_24H');
  if(!['unexpectedWorkerRecovery','manualPausePreserved','uniqueMessagesMemoriesTasks','finalPackageUnchanged','rssObserved','realCrossDay','realDuration24h'].every(k=>r.checks?.[k]===true)||r.quietHours?.observed!==true||r.quietHours?.nextDayWake!==true||!Array.isArray(r.errors)||r.errors.length)reasons.push('SOAK_CHECKS_INCOMPLETE');
  const beats=r.heartbeats;if(!Array.isArray(beats)||beats.length<2||beats.some((b,i,a)=>!b||!Number.isFinite(b.elapsedMs)||i>0&&(b.elapsedMs<=a[i-1]?.elapsedMs||b.elapsedMs-a[i-1]?.elapsedMs>300000))||!(beats.at(-1)?.elapsedMs-beats[0]?.elapsedMs>=day-300000)||!(beats.at(-1)?.elapsedMs<=r.elapsedMs)||r.archive?.filesVerifiedAtEnd!==r.archive?.filesVerified||!positive(r.archive?.filesVerified))reasons.push('SOAK_OBSERVATION_INCOMPLETE');
  await closed(r,reasons,r.checks?.ownedProcessesClosed);add('soak.'+platform,entry.reference,reasons);
 }
 report.ready=report.blockers.length===0;report.status=report.ready?'ready':'blocked';return report;
}

async function main(){const {values}=parseArgs({options:{tgz:{type:'string'},old:{type:'string'},'sha256':{type:'string'},'old-sha256':{type:'string'},evidence:{type:'string'},'allow-pending':{type:'boolean'}}});const report=await evaluateReadiness({tgz:values.tgz,old:values.old,candidateSha256:values.sha256,previousSha256:values['old-sha256'],evidence:values.evidence});const directory=path.join(root,'dist');await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'release-readiness.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,ready:report.ready,report:'dist/release-readiness.json',blockers:report.blockers}));if(!report.ready&&!values['allow-pending'])process.exitCode=1;}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();

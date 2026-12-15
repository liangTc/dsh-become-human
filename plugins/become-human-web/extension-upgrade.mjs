// Private, opt-in host pilot. The web service and the model have no operation
// that issues a grant. The caller must have tested these exact trusted packages
// in separate disposable profiles. Neither a manifest nor an RPC payload is
// proof of a review, and the checks here are not a sandbox for unknown code.
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {archiveEntries,archiveManifest} from './extension-archive.mjs';
import {profileImage} from './extension-recovery.mjs';
import {developmentSample} from './runtime/development-sample.mjs';

const grants=new WeakMap(),evidence=new WeakMap();
const fail=message=>{throw Error(message);};
const hash=data=>createHash('sha256').update(data).digest('hex');
const digest=data=>hash(JSON.stringify(data));
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const files=['cordis.patch.yml','index.mjs','package.json'];
const invalid='UPGRADE_REVIEW_INVALID',stale='UPGRADE_APPROVAL_STALE';

async function bytes(file){
  const stat=await fs.lstat(file).catch(()=>null);
  if(!stat?.isFile()||stat.isSymbolicLink()||stat.size>5*1024*1024)fail('UPGRADE_RECOVERY_MATERIAL_MISSING');
  return fs.readFile(file);
}

async function artifact(manager,sha256){
  if(!hex(sha256))fail(invalid);
  const file=path.join(manager.root,sha256+'.tgz'),data=await bytes(file);
  if(hash(data)!==sha256)fail('UPGRADE_ARCHIVE_CHANGED');
  const manifest=archiveManifest(data),entries=archiveEntries(data);
  const {name,version,dsh}=manifest;
  if(manifest.type!=='module'||manifest.main!=='index.mjs'||dsh.bundle.patch!=='./cordis.patch.yml'||
     dsh.human?.plugin?.version!==1||!/^0\.1\.(0|[1-9]\d{0,5})$/.test(version)||
     Object.keys(manifest).some(key=>!['type','main','version','name','description','dsh'].includes(key))||
     !isDeepStrictEqual(dsh,{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1}}})||
     entries.size!==files.length||files.some(key=>entries.get('package/'+key)?.directory!==false))
    fail('UPGRADE_SCOPE_UNSUPPORTED');
  const hashes=Object.fromEntries(files.map(key=>[key,hash(entries.get('package/'+key).bytes)]));
  return {name,version,sha256,file,hashes};
}

async function installed(manager,artifact){
  const {name,file,hashes}=artifact,c=await manager.configuration();
  const spec=c.manifest.dependencies?.[name];
  if(!spec?.startsWith('file:')||path.resolve(manager.profile,spec.slice(5))!==file||
     c.manifest.dsh.profile.bundles.filter(id=>id===name).length!==1)fail('UPGRADE_ORIGIN_UNKNOWN');
  const dir=path.join(manager.profile,'node_modules',name);
  const listed=(await fs.readdir(dir)).sort();
  if(!isDeepStrictEqual(listed,files))fail('UPGRADE_INSTALLED_CHANGED');
  for(const key of files)if(hash(await bytes(path.join(dir,key)))!==hashes[key])fail('UPGRADE_INSTALLED_CHANGED');
  const info=await manager.describe(name,c.patch);
  if(info.nodes.length!==1||info.nodes[0].disabled)fail('UPGRADE_SCOPE_UNSUPPORTED');
  return {revision:c.revision,configHash:digest(info.nodes)};
}

async function policy(manager,sessionId,name,capability){
  const rules=await manager.runtime.read({kind:'capability-settings',sessionId});
  const catalog=await manager.runtime.read({kind:'plugin-catalog',sessionId});
  const registered=catalog.filter(entry=>entry.owner===name);
  const plugin=registered[0];
  if(!Number.isSafeInteger(rules?.revision)||registered.length!==1||
     !isDeepStrictEqual(plugin.capabilities,[capability])||plugin.schedules.length||
     plugin.hooks.length||plugin.held.length||Object.entries(plugin.counts).some(([key,n])=>key!=='capabilities'&&n!==0))
    fail('UPGRADE_SCOPE_UNSUPPORTED');
  return digest(rules);
}

function rejected(manager,subject){
  return !!manager.archive.prepare('SELECT 1 FROM rejected_upgrade WHERE subject=?').get(subject);
}

async function validateBase(manager,contract,live){
  const {previous,candidate,sessionId,packageName,capability}=contract;
  if(rejected(manager,contract.subject)||Date.now()>=contract.expiresAt)fail(stale);
  const a=await artifact(manager,previous.sha256),b=await artifact(manager,candidate.sha256);
  const prior=await installed(manager,a);
  if(a.name!==packageName||b.name!==packageName||prior.revision!==contract.revision||prior.configHash!==contract.configHash||
     (await profileImage(manager.profile)).digest!==contract.profileHash)fail(stale);
  if(live&&(await policy(manager,sessionId,packageName,capability))!==contract.policyHash)fail(stale);
}

// Obtain a real proof from the paused worker. A copied JSON document or a
// model's claim that the package was tested cannot substitute for this handle.
export async function captureUpgradeEvidence(manager,{sessionId,sha256,sample}){
  const test=developmentSample(sample);
  if(!test||!sessionId||manager.active||manager.blocked)fail(invalid);
  const pkg=await artifact(manager,sha256);
  const before=await installed(manager,pkg);
  const state=await manager.runtime.state('runtime-status');
  if(!state.bootId||state.sessionId!==sessionId||state.desired!=='paused'||state.agentBusy)fail('UPGRADE_IDLE_REQUIRED');
  const taskId=randomUUID(),approvalDigest=digest([sessionId,sha256,test]);
  const proof=await manager.runtime.control({op:'plugin-development-probe',taskId,approvalDigest,
    sessionId,owner:pkg.name,sample:test,stage:'business'},'development-verifier');
  const current=await manager.runtime.state('runtime-status');
  if(proof?.taskId!==taskId||proof.matched!==true||!hex(proof.definitionHash)||current.bootId!==state.bootId||
     !isDeepStrictEqual(before,await installed(manager,pkg)))fail('UPGRADE_PREFLIGHT_REQUIRED');
  await policy(manager,sessionId,pkg.name,test.capability);
  const token=Object.freeze({sha256,definitionHash:proof.definitionHash,capability:test.capability,sampleHash:digest(test)});
  evidence.set(token,{profile:await fs.realpath(manager.profile),sessionId});
  return token;
}

export async function previewLocalUpgrade(manager,{sessionId,need,previous,candidate,sample}){
  const checked=developmentSample(sample);
  if(!checked||!sessionId||typeof need!=='string'||!need.trim()||need.length>500||manager.active||manager.blocked)fail(invalid);
  const a=await artifact(manager,previous?.sha256),b=await artifact(manager,candidate?.sha256);
  if(a.name!==b.name||Number(a.version.split('.')[2])>=Number(b.version.split('.')[2])||
     a.hashes['cordis.patch.yml']!==b.hashes['cordis.patch.yml'])fail('UPGRADE_SCOPE_UNSUPPORTED');
  const priorProof=evidence.get(previous),nextProof=evidence.get(candidate);
  if(!priorProof||!nextProof||priorProof.sessionId!==sessionId||priorProof.profile!==await fs.realpath(manager.profile)||
     priorProof.profile===nextProof.profile||nextProof.sessionId===sessionId)fail('UPGRADE_PREFLIGHT_REQUIRED');
  if(!hex(previous.definitionHash)||previous.definitionHash!==candidate.definitionHash||
     previous.capability!==checked.capability||candidate.capability!==checked.capability||
     candidate.sampleHash!==digest(checked))
    fail('UPGRADE_PREFLIGHT_REQUIRED');
  const state=await manager.runtime.state('runtime-status');
  if(state.sessionId!==sessionId||state.desired!=='paused'||state.agentBusy)fail('UPGRADE_IDLE_REQUIRED');
  const subject=digest([sessionId,a.name,a.sha256,checked.capability]);
  manager.archive.exec('CREATE TABLE IF NOT EXISTS rejected_upgrade(subject TEXT PRIMARY KEY, decision_time INTEGER NOT NULL)');
  if(rejected(manager,subject))fail('UPGRADE_ALREADY_REJECTED');
  const {revision,configHash}=await installed(manager,a),image=await profileImage(manager.profile);
  if(!image.files['pnpm-lock.yaml'])fail('UPGRADE_RECOVERY_MATERIAL_MISSING');
  const policyHash=await policy(manager,sessionId,a.name,checked.capability);
  const contract={
    sessionId,subject,packageName:a.name,revision,configHash,profileHash:image.digest,policyHash,
    previous:{version:a.version,sha256:a.sha256},candidate:{version:b.version,sha256:b.sha256},
    definitionHash:previous.definitionHash,capability:checked.capability,needHash:digest(need),sampleHash:digest(checked),
    compatibility:'human-v1-local-read',permissions:'unchanged',configuration:'unchanged',
    migration:'none',rollback:'locked-offline-restore',expiresAt:Date.now()+15*60000,
  };
  const approvalDigest=digest(contract);
  let decided=false;
  const decide=async({approve,expectedDigest,currentNeed})=>{
    if(decided||typeof approve!=='boolean'||expectedDigest!==approvalDigest||currentNeed!==need)fail(stale);
    decided=true;
    if(!approve){
      manager.archive.prepare('INSERT OR IGNORE INTO rejected_upgrade VALUES(?,?)').run(subject,Date.now());
      return null;
    }
    await validateBase(manager,contract,true);
    const approval={sessionId,packageName:a.name,sha256:b.sha256,taskId:randomUUID(),sample:checked,approvalDigest,upgrade:structuredClone(contract)};
    grants.set(approval,{manager,contract,fingerprint:digest(approval)});
    return {approval,request:{action:'install',requestId:'development-'+approval.taskId,sessionId,trustedCode:true,source:b.file,expectedRevision:revision}};
  };
  return {preview:structuredClone({...contract,need,sample:checked,approvalDigest}),decide};
}

export async function validateLocalUpgrade(manager,approval,target,live){
  const grant=grants.get(approval);
  if(!grant||grant.manager!==manager||grant.fingerprint!==digest(approval)||
     target.sha256!==grant.contract.candidate.sha256||target.version!==grant.contract.candidate.version)fail(stale);
  await validateBase(manager,grant.contract,live);
}

export async function verifyUpgradeImage(manager,contract,version){
  const verified=await artifact(manager,contract[version].sha256);
  if(verified.name!==contract.packageName||(await installed(manager,verified)).configHash!==contract.configHash)
    fail('UPGRADE_INSTALL_CHANGED');
}

export async function verifyUpgradePolicy(manager,contract){
  if(await policy(manager,contract.sessionId,contract.packageName,contract.capability)!==contract.policyHash)
    fail('UPGRADE_POLICY_CHANGED');
}

// Standalone bundle, executed only in an approved host shell. The manager
// never loads generated plugin code. Both processes execute verified bytes.
import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {run} from 'node:test';
import {tap} from 'node:test/reporters';
import {pipeline} from 'node:stream/promises';
import {verifyPluginConformance} from './plugin-development-conformance.mjs';
import {verificationBootstrap} from './plugin-development-bootstrap.mjs';
const verifier=process.argv[1],expectedVerifierSha=process.argv[2],workspace=path.dirname(verifier);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function file(name,max){
  const target=path.join(workspace,name),stat=await fs.lstat(target);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>max)throw Error('DEVELOPMENT_FILE_INVALID');
  if(await fs.realpath(target)!==target)throw Error('DEVELOPMENT_FILE_INVALID');
  return fs.readFile(target);
}
async function removeFile(name){try{const target=path.join(workspace,name),stat=await fs.lstat(target);if(!stat.isFile()||stat.isSymbolicLink())throw Error('DEVELOPMENT_FILE_INVALID');await fs.unlink(target);}catch(e){if(e.code!=='ENOENT')throw e;}}
try{
  const specBytes=await file('.human-development.json',256*1024),spec=JSON.parse(specBytes),archive=await file('plugin.tgz',5*1024*1024),test=await file('test/plugin.test.mjs',512*1024);
  if(spec.version!==2||!test.length||!/^[a-f0-9]{64}$/.test(expectedVerifierSha??''))throw Error('DEVELOPMENT_TEST_REQUIRED');
  if(process.argv[3]==='--trusted-child'){
    const conformance=await verifyPluginConformance(workspace,spec,archive,async testFile=>{
      const stream=run({files:[testFile],isolation:'none'});
      await pipeline(stream.compose(tap),createWriteStream(path.join(workspace,'.human-test.tap'),{flags:'wx'}));
    });
    await fs.writeFile(path.join(workspace,'.human-conformance.json'),JSON.stringify(conformance),{flag:'wx'});
  }else{
    for(const name of ['.human-test-receipt.json','.human-test.tap','.human-conformance.json'])await removeFile(name);
    const result=spawnSync(process.execPath,['-e',verificationBootstrap,verifier,expectedVerifierSha,'--trusted-child'],{cwd:workspace,stdio:'inherit',timeout:60000,windowsHide:true,shell:false});
    if(result.error||result.status!==0||result.signal)throw Error('DEVELOPMENT_TEST_FAILED');
    const output=await file('.human-test.tap',2*1024*1024),text=output.toString(),tests=Number(text.match(/^# tests (\d+)$/m)?.[1]),failed=Number(text.match(/^# fail (\d+)$/m)?.[1]),passed=Number(text.match(/^# pass (\d+)$/m)?.[1]);
    if(failed>0||/^not ok /m.test(text))throw Error('DEVELOPMENT_TEST_CASE_FAILED');
    if(!Number.isSafeInteger(tests)||!Number.isSafeInteger(passed)||tests<1||passed<1||passed>tests||failed!==0)throw Error('DEVELOPMENT_TEST_EVIDENCE_INVALID');
    const conformance=JSON.parse(await file('.human-conformance.json',32768));
    if(conformance.version!==1||conformance.owner!==spec.packageName||!conformance.archiveValidated||!conformance.actualRegistries||!conformance.disposed||!conformance.reregistered)throw Error('DEVELOPMENT_CONFORMANCE_REQUIRED');
    if(digest(await file('plugin.tgz',5*1024*1024))!==digest(archive)||digest(await file('test/plugin.test.mjs',512*1024))!==digest(test)||digest(await file('.human-development.json',256*1024))!==digest(specBytes)||digest(await file(path.basename(verifier),2*1024*1024))!==expectedVerifierSha)throw Error('DEVELOPMENT_ARTIFACT_CHANGED');
    const receipt={version:1,taskId:spec.taskId,approvalDigest:spec.approvalDigest,verifierSha256:expectedVerifierSha,artifactSha256:digest(archive),testSha256:digest(test),testLogSha256:digest(output),conformance,tests,passed,failed,exitCode:0};
    await fs.writeFile(path.join(workspace,'.human-test-receipt.json'),JSON.stringify(receipt),{flag:'wx'});
    process.stdout.write('HUMAN_PLUGIN_VERIFIED '+JSON.stringify(receipt)+'\n');
  }
}catch(error){process.stderr.write((/^[A-Z][A-Z0-9_]{2,100}$/.test(error.message)?error.message:'DEVELOPMENT_CONFORMANCE_FAILED')+'\n');process.exitCode=1;}

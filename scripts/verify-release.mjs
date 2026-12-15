import fs from 'node:fs';import os from 'node:os';import {spawnSync} from 'node:child_process';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {sourceFingerprint} from './release-files.mjs';
import {packagedHostSuites,releaseSuites,stableReleaseSuites,extendedChecks} from './release-suites.mjs';
const root=path.resolve(import.meta.dirname,'..');
const initialFingerprint=await sourceFingerprint();
const stable=process.argv.includes('--stable');
if(process.argv.slice(2).some(argument=>argument!=='--stable'))throw Error('UNKNOWN_RELEASE_VERIFICATION_OPTION');
const suites=stable?stableReleaseSuites:releaseSuites;
// Canonicalize hosted Windows 8.3 TEMP aliases without relaxing root safety checks.
const tempParent=path.join(root,'.dsh-verify');fs.mkdirSync(tempParent,{recursive:true});
const testTemp=fs.realpathSync.native(fs.mkdtempSync(path.join(tempParent,'release-tests-')));
const results=[];
for(const suite of suites){
 const preload=packagedHostSuites.includes(suite)?[]:['--import',pathToFileURL(path.join(root,'scripts/test-dependencies.mjs')).href];
 const [driver,...args]=extendedChecks[suite]??[suite];
 const r=spawnSync(process.execPath,[...preload,path.join(root,'scripts/verify-'+driver+'.mjs'),...args],{cwd:root,encoding:'utf8',windowsHide:true,timeout:['memory-continuity','process-crash','reply-publication','development-install','extension-upgrade'].includes(driver)?600000:120000,env:{...process.env,TEMP:testTemp,TMP:testTemp,BH_TEST_DEPENDENCY_ANCHOR:path.join(root,'plugins/become-human-web/manager.mjs'),NODE_PATH:path.join(root,'plugins/become-human-web/node_modules')}});
 process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');results.push({suite,exitCode:r.status,error:r.error?.code});if(r.status!==0)break;
}
const finalFingerprint=await sourceFingerprint(),sourceUnchanged=initialFingerprint===finalFingerprint;
console.log(JSON.stringify({releaseRegression:results,profile:stable?'stable':'release',sourceFingerprint:finalFingerprint,sourceUnchanged}));if(!sourceUnchanged||results.length!==suites.length||results.some(x=>x.exitCode!==0))process.exitCode=1;

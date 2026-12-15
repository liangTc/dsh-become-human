import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root,digest,checkPublicText,version,sourceFingerprint} from './release-files.mjs';
const directory=path.join(root,'plugins/become-human-web'),releaseVersion=await version(),destination=path.join(root,'dist','packages');
const initialFingerprint=await sourceFingerprint();
for(const relative of ['package.json','plugins/become-human/package.json','plugins/become-human-web/package-lock.json']){
 const metadata=JSON.parse(await fs.readFile(path.join(root,relative),'utf8'));
 if(metadata.version!==releaseVersion||(metadata.packages?.['']&&metadata.packages[''].version!==releaseVersion))throw Error('RELEASE_VERSION_MISMATCH:'+relative);
}
await fs.mkdir(destination,{recursive:true});
for(const file of ['client.js','im-client.js','im/lib/index.js','plugin-development-verifier.bundle.mjs','runtime/index.mjs','runtime-bundle/package.json','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md'])await fs.access(path.join(directory,file));
const verifierBuild=JSON.parse(await fs.readFile(path.join(directory,'build-meta/plugin-verifier.manifest.json'),'utf8'));
if(verifierBuild.file!=='plugin-development-verifier.bundle.mjs'||verifierBuild.sha256!==digest(await fs.readFile(path.join(directory,verifierBuild.file))))throw Error('BUILD_FIRST: plugin verifier differs');
const runtime=JSON.parse(await fs.readFile(path.join(directory,'runtime-bundle/package.json'),'utf8'));if(runtime.version!==releaseVersion)throw Error('BUILD_FIRST: runtime version differs');
const npmExec=process.env.npm_execpath??path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
const run=args=>{const result=spawnSync(process.execPath,[npmExec,...args],{cwd:directory,encoding:'utf8',windowsHide:true,timeout:120000});if(result.status!==0)throw Error(result.stderr?.slice(-2000)||'NPM_PACK_FAILED');return JSON.parse(result.stdout)[0];};
const preview=run(['pack','--ignore-scripts','--dry-run','--json']);
const manifest=JSON.parse(await fs.readFile(path.join(directory,'package.json'),'utf8'));
const icon=preview.files.find(file=>file.path===manifest.icon?.replace(/^\.\//,''));
if(!icon||icon.size>256*1024)throw Error('DESKTOP_PLUGIN_ICON_MISSING_OR_TOO_LARGE');
for(const file of preview.files){if(/(?:node_modules|\.dsh-verify|\.manager-test|\.web-test|whatsapp|libsignal|baileys)/i.test(file.path))throw Error('PACKAGE_BOUNDARY_REVIEW_REQUIRED:'+file.path);checkPublicText(file.path,await fs.readFile(path.join(directory,file.path)));}
for(const file of ['client.js','im-client.js','im/lib/index.js','runtime/vendor/schedule-rules.mjs']){const body=await fs.readFile(path.join(directory,file),'utf8');if(/SessionCipher|Bad MAC|No session record|whatsapp-rust-bridge/.test(body))throw Error('EXCLUDED_TRANSPORT_DETECTED:'+file);}
const packed=run(['pack','--ignore-scripts','--json','--pack-destination',destination]),file=path.join(destination,packed.filename),sha256=digest(await fs.readFile(file));
await fs.writeFile(file+'.sha256',sha256+'  '+packed.filename+'\n');
// Packaging does not certify stability or publish a release. Acceptance is tied
// to this archive hash, separately from its intended release channel.
if(initialFingerprint!==await sourceFingerprint())throw Error('SOURCE_CHANGED_DURING_PACKAGING');
const result={version:releaseVersion,status:'candidate',targetChannel:releaseVersion.includes('-')?'prerelease':'stable',published:false,sourceFingerprint:initialFingerprint,file,sha256,files:packed.files.length,bytes:packed.size};
// GitHub resolves /releases/latest/download/ using the exact asset name.
// Keep prereleases away from the stable download and its matching checksum.
if(result.targetChannel==='stable'){
 const assetName=manifest.name.replace(/^@/,'').replace('/','-')+'.tgz';
 const asset=path.join(destination,assetName);
 await fs.copyFile(file,asset);
 if(digest(await fs.readFile(asset))!==sha256)throw Error('RELEASE_ASSET_MISMATCH');
 await fs.writeFile(asset+'.sha256',sha256+'  '+assetName+'\n');
 result.stableAsset=assetName;
}
await fs.writeFile(path.join(destination,'release-manifest.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));

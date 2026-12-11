import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {runExtensionCli} from '../plugins/become-human-web/extensions.mjs';

const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'human-extension-stop-'));
const ready=path.join(root,'ready'),lateWrite=path.join(root,'late-write'),entry=path.join(root,'fixture.mjs');
const controller=new AbortController();
try{
  // The grandchild represents the package manager spawned by the DSH CLI.
  // If it survives cancellation it writes into the profile after recovery starts.
  const childSource=`
    const fs=require('node:fs');
    fs.writeFileSync(process.argv[1],process.env.TMPDIR);
    setTimeout(()=>fs.writeFileSync(process.argv[2],'late'),1800);
  `;
  await fs.writeFile(entry,`
    import {spawn} from 'node:child_process';
    export function runCli(){
      spawn(process.execPath,['-e',${JSON.stringify(childSource)},${JSON.stringify(ready)},${JSON.stringify(lateWrite)}],{stdio:'ignore'});
    }`);
  process.env.TMPDIR=root;
  const work=runExtensionCli({entry,home:root,profile:'web',args:[],signal:controller.signal});
  const cancelled=assert.rejects(work,/EXTENSION_INSTALL_INTERRUPTED/);
  const deadline=Date.now()+12000;
  while(true){
    try{assert.equal(await fs.readFile(ready,'utf8'),root);break;}
    catch(error){if(error.code!=='ENOENT'||Date.now()>=deadline)throw error;await delay(25);}
  }
  controller.abort();
  await cancelled;
  await delay(2000);
  await assert.rejects(fs.stat(lateWrite),{code:'ENOENT'});
  console.log(JSON.stringify({passed:true,platform:process.platform,extensionDescendantStopped:true}));
}finally{
  controller.abort();
  await fs.rm(root,{recursive:true,force:true});
}

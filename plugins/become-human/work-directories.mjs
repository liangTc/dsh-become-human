import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const maxEntries=2000;
const maxEvents=50;
const unavailable='WORK_DIRECTORY_UNAVAILABLE';
const changed='WORK_DIRECTORY_CHANGED';

async function directoryIdentity(root){
  const stat=await fs.lstat(root,{bigint:true});
  if(!stat.isDirectory()||stat.isSymbolicLink()||await fs.realpath(root)!==root)throw Error(changed);
  return String(stat.dev)+':'+String(stat.ino);
}

export async function directoryGrants(paths,previous=[]){
  if(!Array.isArray(paths)||paths.length>8)throw Error('INVALID_WORK_DIRECTORIES');
  const grants=[];
  for(const input of paths){
    if(typeof input!=='string'||input.length>2048||!path.isAbsolute(input)||/[\x00-\x1f]/u.test(input)||/^[\\/]{2}/u.test(input))throw Error('INVALID_WORK_DIRECTORIES');
    const absolute=path.resolve(input);
    if(absolute===path.parse(absolute).root)throw Error('INVALID_WORK_DIRECTORIES');
    const existing=previous.find(grant=>grant.root===absolute);
    if(existing){grants.push(existing);continue;}
    try{
      if((await fs.lstat(absolute)).isSymbolicLink())throw Error(changed);
      const root=await fs.realpath(absolute);
      grants.push({root,identity:await directoryIdentity(root)});
    }catch(error){throw Error(error.message===changed?changed:unavailable);}
  }
  if(new Set(grants.map(g=>g.root)).size!==grants.length)throw Error('INVALID_WORK_DIRECTORIES');
  return grants;
}

async function snapshot(grant,signal){
  if(await directoryIdentity(grant.root)!==grant.identity)throw Error(changed);
  const files=new Map(),pending=[grant.root];
  let count=0;
  while(pending.length){
    const directory=pending.pop();
    if(await fs.realpath(directory)!==directory)throw Error(changed);
    for await(const entry of await fs.opendir(directory)){
      signal.throwIfAborted();
      if(++count>maxEntries)throw Error('DIRECTORY_SCAN_LIMIT');
      if(entry.name.startsWith('.')||entry.name==='node_modules'||entry.isSymbolicLink())continue;
      const child=path.join(directory,entry.name);
      if(entry.isDirectory()){pending.push(child);continue;}
      if(entry.isFile()){
        const stat=await fs.lstat(child,{bigint:true});
        if(stat.isFile())files.set(path.relative(grant.root,child),[stat.size,stat.mtimeNs,stat.ino].join(':'));
      }
    }
    if(await fs.realpath(directory)!==directory)throw Error(changed);
  }
  if(await directoryIdentity(grant.root)!==grant.identity)throw Error(changed);
  return files;
}

// A failed or partial listing cannot establish deletion. Keep the last complete baseline.
export async function scanWorkDirectories(grants,previous,now,signal){
  const baselines=[],issues=[],events=[...previous.events];
  let changes=0;
  for(const grant of grants){
    const old=previous.baselines.find(row=>row.root===grant.root&&row.identity===grant.identity);
    let files;
    try{files=await snapshot(grant,signal);}
    catch(error){
      signal.throwIfAborted();
      if(old)baselines.push(old);
      issues.push({root:grant.root,code:[changed,'DIRECTORY_SCAN_LIMIT'].includes(error.message)?error.message:unavailable});
      continue;
    }
    if(old){
      const before=new Map(old.files);
      for(const relativePath of new Set([...before.keys(),...files.keys()])){
        if(before.get(relativePath)===files.get(relativePath))continue;
        const kind=!files.has(relativePath)?'removed':before.has(relativePath)?'modified':'added';
        events.unshift({id:'dir-'+randomUUID(),root:grant.root,relativePath,kind,observedAt:now});
        if(events.length>maxEvents)events.pop();
        changes++;
      }
    }
    baselines.push({...grant,files:[...files]});
  }
  return {baselines,events,issues,checkedAt:now,changes};
}

import {gunzipSync} from 'node:zlib';
const fail=code=>{throw Error(code);};
const protectedNames=new Set(['@deepseek-ai/dsh','@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-become-human-runtime','dsh-become-human-web','dsh-become-human']);
const editable=name=>typeof name==='string'&&/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)&&!protectedNames.has(name)&&!name.startsWith('@deepseek-ai/');

// Shared by the host installer and the approved development verifier. No
// package code is evaluated while reading this bounded npm tar archive.
export function archiveEntries(bytes){
  let tar;try{tar=gunzipSync(bytes,{maxOutputLength:32*1024*1024});}catch{fail('EXTENSION_ARCHIVE_INVALID');}
  const entries=new Map(),canonicalEntries=new Map(),requiredDirectories=new Set();
  for(let offset=0;offset+512<=tar.length;){
    const h=tar.subarray(offset,offset+512);if(h.every(v=>v===0))break;
    const raw=(a,b)=>h.subarray(a,b).toString('utf8').replace(/\0.*$/s,''),str=(a,b)=>raw(a,b).trim(),name=[raw(345,500),raw(0,100)].filter(Boolean).join('/'),type=str(156,157);
    const sizeText=str(124,136),sumText=str(148,156);if(!/^[0-7]+$/.test(sizeText)||!/^[0-7]+$/.test(sumText))fail('EXTENSION_ARCHIVE_INVALID');
    const size=parseInt(sizeText,8),checksum=h.reduce((n,b,i)=>n+(i>=148&&i<156?32:b),0);
    const directory=type==='5',parts=(directory&&name.endsWith('/')?name.slice(0,-1):name).split('/');
    if(checksum!==parseInt(sumText,8)||!name.startsWith('package/')||name.includes('\\')||!['','0','5'].includes(type)||offset+512+size>tar.length||directory&&size!==0||parts.some(p=>!p||p==='..'||p==='.'||/[\u0000-\u001f<>:"|?*]/.test(p)||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))fail('EXTENSION_ARCHIVE_INVALID');
    // Archives must have one unambiguous layout on Windows as well as POSIX.
    const key=parts.map(p=>p.normalize('NFC').toLowerCase()).join('/');
    if(canonicalEntries.has(key)||!directory&&requiredDirectories.has(key))fail('EXTENSION_ARCHIVE_INVALID');
    for(let i=1;i<parts.length;i++){const parent=parts.slice(0,i).map(p=>p.normalize('NFC').toLowerCase()).join('/');if(canonicalEntries.get(parent)===false)fail('EXTENSION_ARCHIVE_INVALID');requiredDirectories.add(parent);}
    canonicalEntries.set(key,directory);
    entries.set(name,{directory:type==='5',bytes:tar.subarray(offset+512,offset+512+size)});
    offset+=512+Math.ceil(size/512)*512;
  }
  return entries;
}
export function archiveManifest(bytes){
  const entry=archiveEntries(bytes).get('package/package.json');let found;
  if(entry){if(entry.directory||entry.bytes.length>524288)fail('EXTENSION_ARCHIVE_INVALID');try{found=JSON.parse(entry.bytes.toString());}catch{fail('EXTENSION_ARCHIVE_INVALID');}}
  if(!found||!editable(found.name)||typeof found.version!=='string'||typeof found.dsh?.bundle?.patch!=='string')fail('EXTENSION_PACKAGE_UNSUPPORTED');
  return found;
}

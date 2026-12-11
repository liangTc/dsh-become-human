import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';

const prefix='human-posix-v1:';
const aad=Buffer.from(prefix);
export const posixKeyDirectory=()=>path.join(fs.realpathSync(os.homedir()),'.dsh-become-human-keys');

function checkDirectory(dir,create){
  const owner=process.getuid();
  const home=fs.statSync(path.dirname(dir));
  if(home.uid!==owner||(home.mode&0o022)!==0)throw Error('UNSAFE_KEY_DIRECTORY');
  if(create){
    try{fs.mkdirSync(dir,{mode:0o700});}
    catch(error){if(error.code!=='EEXIST')throw error;}
  }
  const info=fs.lstatSync(dir);
  if(!info.isDirectory()||info.uid!==owner||(info.mode&0o077)!==0)throw Error('UNSAFE_KEY_DIRECTORY');
}

function readKey(file){
  const flags=fs.constants;
  const fd=fs.openSync(file,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);
  try{
    const info=fs.fstatSync(fd);
    if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)!==0||info.size!==32)throw Error('UNSAFE_WRAPPING_KEY');
    const key=fs.readFileSync(fd);
    if(key.length!==32)throw Error('INVALID_WRAPPING_KEY');
    return key;
  }finally{fs.closeSync(fd);}
}

function wrappingKey(create){
  const dir=posixKeyDirectory(),file=path.join(dir,'wrapping.key');
  checkDirectory(dir,create);
  try{return readKey(file);}
  catch(error){if(!create||error.code!=='ENOENT')throw error;}
  // Install a complete key exactly once even if multiple profiles start at once.
  const temp=path.join(dir,randomUUID()+'.tmp');
  const fd=fs.openSync(temp,'wx',0o600);
  try{
    const key=randomBytes(32);
    try{fs.writeFileSync(fd,key);fs.fsyncSync(fd);}finally{key.fill(0);}
    try{fs.linkSync(temp,file);}catch(error){if(error.code!=='EEXIST')throw error;}
  }finally{fs.closeSync(fd);fs.unlinkSync(temp);}
  return readKey(file);
}

export function protectPosixKey(operation,text){
  if(operation!=='protect'&&operation!=='unprotect')throw Error('INVALID_KEY_OPERATION');
  const encrypt=operation==='protect';
  if(!encrypt&&!text.startsWith(prefix))throw Error('INCOMPATIBLE_KEY_BACKEND');
  const key=wrappingKey(encrypt);
  try{
    if(encrypt){
      const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
      cipher.setAAD(aad);
      const input=Buffer.from(text,'hex');
      try{
        const ciphertext=Buffer.concat([cipher.update(input),cipher.final()]);
        return prefix+Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]).toString('base64');
      }finally{input.fill(0);}
    }
    const bytes=Buffer.from(text.slice(prefix.length),'base64');
    if(bytes.length<28)throw Error('INVALID_KEY_ENVELOPE');
    const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(12,28));
    const result=Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]);
    try{return result.toString('hex');}finally{result.fill(0);}
  }finally{key.fill(0);}
}

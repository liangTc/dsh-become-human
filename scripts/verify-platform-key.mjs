import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {protectKey,keyBackend} from '../plugins/become-human/dpapi.mjs';

const value=Buffer.from('isolated sample credential').toString('hex');
if(process.argv[2]==='--seal'){
  process.stdout.write(protectKey('protect',value));
}else{
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'human-platform-key-'));
  const posix=process.platform!=='win32';
  if(posix)process.env.HOME=dir;
  try{
    const seal=()=>protectKey('protect',value);
    const unseal=text=>protectKey('unprotect',text);
    if(posix){
      const spawn=promisify(execFile);
      const results=await Promise.all(Array.from({length:4},()=>spawn(process.execPath,[import.meta.filename,'--seal'],{env:process.env})));
      for(const result of results)assert.equal(unseal(result.stdout),value);
    }
    const sealed=seal();
    assert.equal(unseal(sealed),value);
    assert.notEqual(sealed,seal());
    if(posix){
      const base=path.join(dir,'.dsh-become-human-keys'),key=path.join(base,'wrapping.key');
      assert.equal(fs.statSync(base).mode&0o777,0o700);
      assert.equal(fs.statSync(key).mode&0o777,0o600);
      const parts=sealed.split(':'),body=Buffer.from(parts[1],'base64');
      body[12]^=1;
      assert.throws(()=>unseal(parts[0]+':'+body.toString('base64')));
      assert.throws(()=>unseal('legacy-windows-value'),/INCOMPATIBLE_KEY_BACKEND/);
      fs.chmodSync(key,0o644);
      assert.throws(()=>unseal(sealed),/UNSAFE_WRAPPING_KEY/);
      fs.chmodSync(key,0o600);
      fs.renameSync(key,key+'.saved');
      assert.throws(()=>unseal(sealed),{code:'ENOENT'});
      assert.equal(fs.existsSync(key),false);
      fs.symlinkSync(key+'.saved',key);
      assert.throws(()=>unseal(sealed));
      fs.unlinkSync(key);
      fs.renameSync(key+'.saved',key);
      fs.chmodSync(base,0o755);
      assert.throws(()=>seal(),/UNSAFE_KEY_DIRECTORY/);
      fs.chmodSync(base,0o700);
      assert.equal(unseal(sealed),value);
    }
    const {SafetyLedger}=await import('../plugins/become-human/safety.mjs');
    const file=path.join(dir,'safety');
    const ledger=await SafetyLedger.open(file);
    const id=ledger.id;
    try{await ledger.prepare('signed-record','example',{count:1});}
    finally{ledger.close();}
    const again=await SafetyLedger.open(file);
    try{
      assert.equal(again.id,id);
      assert.equal(again.status().keyBackend,keyBackend);
      assert.equal(again.rows.length,1);
    }finally{again.close();}
    console.log(JSON.stringify({passed:true,platform:process.platform,keyBackend,ledgerReopened:true,concurrentPosixInitialization:posix}));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

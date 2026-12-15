import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolveDshManifest} from '../plugins/become-human-web/dsh-launch.mjs';

// Route first-party imports from the source checkout to the actual host under
// test. Packaged plugins normally receive this resolution from DSH startup.
const anchor=pathToFileURL(resolveDshManifest()).href;
const hook=registerHooks({resolve(name,context,next){
  if(name.startsWith('@deepseek-ai/')||name==='zod')return next(name,{...context,parentURL:anchor});
  return next(name,context);
}});
const {Context}=await import('@deepseek-ai/cordis');
const sessionApi=await import('@deepseek-ai/dsh-session');
async function detachedSession(id){
  if(sessionApi.Session)return sessionApi.Session.create(id);
  const {Session}=await import('@deepseek-ai/dsh-session-store');
  const {ArraySessionData}=await import('@deepseek-ai/dsh-session-data');
  const log=sessionApi.checkSessionLog(id,sessionApi.buildSessionHeader(id),undefined,undefined,'snapshot');
  return Session.fromData(new ArraySessionData(log),{mode:'create'});
}
const {GuardedJsonl}=await import('../plugins/become-human/safety.mjs');
const tempRoot=await fs.realpath(os.tmpdir());
const dir=await fs.mkdtemp(path.join(tempRoot,'human-storage-routing-'));
async function open(){
  const ctx=new Context();
  const fiber=await ctx.plugin(GuardedJsonl,{root:path.join(dir,'sessions'),safetyRoot:path.join(dir,'safety'),compression:'none'});
  await ctx.sessionPersistence.ready;
  return {ctx,fiber,storage:ctx.sessionPersistence};
}
// A crash between staging and native append must publish the staged reply
// once, before an interrupted-turn closer or the store's restore marker.
async function verifyStoreRecovery({ctx,storage}){
  const {SessionStore}=await import('@deepseek-ai/dsh-session-store');
  const {SessionDataService}=await import('@deepseek-ai/dsh-session-data');
  const {createAssistantMessage}=await import('@deepseek-ai/dsh-llm');
  const {prepareHumanSession}=await import('../plugins/become-human/session-adapter.mjs');
  const data=await ctx.plugin(SessionDataService),store=await ctx.plugin(SessionStore);
  try{
    for(const staged of [true,false]){
      const id=crypto.randomUUID(),source=await detachedSession(id);
      source.append('turn/start',{turn:1});source.append('step/start',{turn:1,step:1});
      const init=await storage.create(source.header);
      try{await init.append(source.snapshotEvents());await init.flush();}finally{await init.close();}
      const message=createAssistantMessage({content:[{type:'text',text:'synthetic staged reply'}],source:{provider:'local',model:'storage-test'}});
      for(const pass of [1,2]){
        const writer=await storage.open(id,'write');
        try{
          const prepared=await prepareHumanSession(ctx,id,{},writer,{recoverResponses(session){
            if(!staged||session.snapshotEvents().some(e=>e.type==='turn/end'))return [];
            session.append('assistant/message',{turn:1,step:1,message,stream:[]},{surfaceOp:'append'});
            session.append('step/end',{turn:1,step:1});
            session.append('turn/end',{turn:1,reason:{kind:'completed'}});
            return ['receipt'];
          }});
          assert.deepEqual(prepared.recovered,pass===1&&staged?['receipt']:[]);
          const events=prepared.session.snapshotEvents(),extra=events.slice(prepared.stored);
          assert.equal(events.filter(e=>e.type==='assistant/message').length,Number(staged));
          assert.equal(events.filter(e=>e.type==='turn/end').length,1);
          assert.equal(events.find(e=>e.type==='turn/end').data.reason.kind,staged?'completed':'interrupted');
          assert(events.every((event,i)=>event.seq===i));
          if(extra.length)await writer.append(extra);
          await writer.flush();
        }finally{await writer.close();}
      }
    }
  }finally{await store.dispose();await data.dispose();}
}
let service;
try{
  service=await open();
  if(!sessionApi.Session)await verifyStoreRecovery(service);
  const id=crypto.randomUUID(),session=await detachedSession(id);
  const writer=await service.storage.create(session.header);
  session.append('user/message',{id:crypto.randomUUID(),role:'user',source:{kind:'storage-test'},content:[{type:'text',text:'synthetic'}]},{surfaceOp:'append'});
  for(const event of session.snapshotEvents())service.ctx.emit('session/event',session,event);
  await service.ctx.parallel('session/flush',session);
  await writer.close();
  await service.fiber.dispose();
  service=await open();
  const reader=await service.storage.open(id,'read');
  assert.equal((await reader.read()).events.length,session.snapshotEvents().length);
  assert.ok((await service.storage.list()).some(row=>row.header.id===id));
  await reader.close();
  // The storage service itself must never expose an already-retired body.
  await service.storage.ledger.prepare(crypto.randomUUID(),'retire',{oldId:id,newId:crypto.randomUUID()});
  await service.fiber.dispose();
  service=await open();
  await assert.rejects(()=>service.storage.open(id,'read'),/SESSION_RETIRED/);
  assert.equal(await service.storage.stat(id),undefined);
  assert.ok(!(await service.storage.list()).some(row=>row.header.id===id));
  console.log('Verified native event routing, cold reopen and retired-session guards.');
}finally{
  try{await service?.fiber.dispose();}finally{
    hook.deregister();
    if(path.dirname(await fs.realpath(dir))!==tempRoot)throw Error('UNEXPECTED_TEMP_DIRECTORY');
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}

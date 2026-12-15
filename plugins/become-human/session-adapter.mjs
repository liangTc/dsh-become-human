import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {interruptedTurnClosers} from './api.mjs';

// The guarded JSONL handle remains the only writer. In DSH 0.3 the
// store accepts checked SessionData and prohibits appends until publication.
// Resolve outstanding drafts and interrupted turns before handing it the log.
export async function prepareHumanSession(ctx,id,options,writer,journal){
  const read=writer&&await writer.read();
  const meta=writer?writer.header:options.meta;
  const seed=read?read.events:options.seed;
  const inheritedEventCount=writer?writer.inheritedEventCount:options.inheritedEventCount;
  const sessionData=ctx.get?.('sessionData');
  let recovered=[],session;
  if(sessionData){
    const host=createRequire(import.meta.resolve('@deepseek-ai/dsh-session/package.json'));
    const {ArraySessionData}=await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-session-data')).href);
    const {buildSessionHeader,checkSessionLog}=await import('@deepseek-ai/dsh-session');
    const header=writer?meta:buildSessionHeader(id,meta);
    let log=checkSessionLog(id,header,seed,inheritedEventCount,read?.eventState??'snapshot');
    if(read){
      // Native restore would otherwise interrupt the in-flight turn before
      // the journal has reconciled its durable, staged response. Only recheck
      // the log when this recovery step supplied new events.
      const events=log.events;
      recovered=journal.recoverResponses({id,snapshotEvents:()=>events.slice(),append(type,data,surface){
        events.push({type,data,time:Date.now(),seq:events.length,...surface});
      }});
      events.push(...interruptedTurnClosers(events));
      if(events.length>seed.length)log=checkSessionLog(id,header,events,inheritedEventCount,'snapshot');
    }
    session=ctx.sessions.prepare(new ArraySessionData(log,sessionData),{mode:read?'restore':'create'});
  }else{
    session=ctx.sessions.prepare(id,{meta,seed,inheritedEventCount,eventState:read?.eventState});
    if(read){
      recovered=journal.recoverResponses(session);
      for(const closer of interruptedTurnClosers(session.snapshotEvents()))session.append(closer.type,closer.data);
    }
  }
  return {session,recovered,stored:read?.events.length??0};
}

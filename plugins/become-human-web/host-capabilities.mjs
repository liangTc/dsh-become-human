import {verificationFailureCodes} from './plugin-development-bootstrap.mjs';
import {developmentPromptBytes} from './plugin-development-limits.mjs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import path from 'node:path';
import {normalizeSessionGrants,sessionTargetInScope} from './runtime/session-grants.mjs';

const error=code=>Object.assign(new Error(code),{code});
const fail=code=>{throw error(code);};
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const identifier=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value))fail('INVALID_CAPABILITY_INPUT');return value;};
const only=(input,keys)=>{if(!plain(input)||Object.keys(input).some(k=>!keys.includes(k)))fail('INVALID_CAPABILITY_INPUT');};
const number=(value,min,max)=>{if(!Number.isSafeInteger(value)||value<min||value>max)fail('INVALID_CAPABILITY_INPUT');return value;};
const boundedText=(value,max)=>typeof value==='string'?value.slice(0,max):'';
const unknown=(cause,receipt)=>Object.assign(error('CAPABILITY_OUTCOME_UNKNOWN'),{cause,...(receipt?{receipt}: {})});
const ordinarySession=value=>plain(value)&&value.origin===undefined&&!(Number(value.delegationDepth)>0);
const visibleChatEvent=event=>{
  if(event?.surfaceOp!=='append'||!['user/message','assistant/message'].includes(event?.type))return false;
  const message=event.type==='assistant/message'?event.data?.message:event.data;
  // DSH's ordinary user producer is `user`. Other user-role producers are
  // injected context (instructions, goals, compaction, relay), not owner chat.
  if(event.type==='user/message'&&message?.source?.kind!=='user')return false;
  return typeof message?.content==='string'?!!message.content:Array.isArray(message?.content)&&message.content.some(part=>part?.type==='text'&&typeof part.text==='string'&&!!part.text);
};
const chatText=event=>{
  const message=event.type==='assistant/message'?event.data?.message:event.data,content=message?.content;
  return typeof content==='string'?content:content.filter(part=>part?.type==='text'&&typeof part.text==='string').map(part=>part.text).join('\n');
};
const observationRecords=events=>{
  if(!Array.isArray(events))fail('DSH_SESSION_READ_UNAVAILABLE');
  const records=events.filter(visibleChatEvent).map(event=>{
    if(!Number.isSafeInteger(event.seq)||event.seq<0)fail('DSH_SESSION_READ_UNAVAILABLE');
    const message=event.type==='assistant/message'?event.data?.message:event.data;
    return {seq:event.seq,time:event.time,role:event.type==='user/message'?'user':'assistant',text:chatText(event),sourceKind:message?.source?.kind??'model'};
  }).sort((a,b)=>a.seq-b.seq);
  if(records.some((row,index)=>index>0&&row.seq===records[index-1].seq))fail('DSH_SESSION_READ_UNAVAILABLE');
  return records;
};
const observationDigest=(sessionId,records,throughSeq)=>{
  const hash=createHash('sha256').update(JSON.stringify({version:1,sessionId})+'\n');
  for(const row of records){if(row.seq>throughSeq)break;hash.update(JSON.stringify(row)+'\n');}
  return hash.digest('hex');
};
const sensitiveObservation=text=>/(?:\bsk-[A-Za-z0-9_-]{12,}|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|password|secret|authorization|cookie|密码|密钥|令牌)["']?\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{12,})/iu.test(text);
const clipObservation=(text,limit)=>{let end=Math.min(text.length,limit);if(end<text.length&&/[\uD800-\uDBFF]/u.test(text[end-1]??''))end--;return text.slice(0,end);};
const hostRead=async operation=>{
  try{return await operation();}catch(cause){
    const code=cause?.code;
    if(['DSH_SESSION_CONTROLLER_UNAVAILABLE','CAPABILITY_POLICY_CHANGED','CAPABILITY_BRIDGE_CLOSED'].includes(code))fail(code);
    if(cause?.constructor?.name==='ApiSessionNotFound'||['session/not-found','SESSION_QUERY_SESSION_NOT_FOUND'].includes(code))fail('DSH_SESSION_NOT_FOUND');
    if(['session/agent-busy','subagent/unauthorized','subagent/not-found'].includes(code))fail('DSH_SESSION_NOT_VISIBLE');
    if(['gateway/bad-request','SESSION_QUERY_INVALID_REQUEST'].includes(code))fail('INVALID_CAPABILITY_INPUT');
    if(['gateway/cancelled','SESSION_QUERY_ABORTED'].includes(code))fail('CAPABILITY_CANCELLED');
    fail('DSH_SESSION_READ_UNAVAILABLE');
  }
};

export function activeSessionTurn(events){
  if(!Array.isArray(events))return null;
  const start=events.findLast(event=>event.type==='turn/start');
  if(!start||!Number.isSafeInteger(start.seq)||start.seq<0||!Number.isSafeInteger(start.data?.turn)||start.data.turn<1)return null;
  if(events.some(event=>event.seq>start.seq&&event.type==='turn/end'&&event.data?.turn===start.data.turn))return null;
  return {turn:start.data.turn,turnStartSeq:start.seq};
}

// Keep provider messages, request ids, headers and payloads inside the host log.
// DSH exposes stable routing codes in turn/end; do not guess by matching model
// prose or copy a provider's free-form failure into the plugin manager.
// DSH assistant/attempt represents a request without a surface message.
// A missing counter is unknown, never a zero-cost request. Inspections use
// the complete snapshot, so polling the same session cannot double count.
export function developmentUsage(events,verificationCalls=0){
  const rows=events.filter(event=>['assistant/message','assistant/attempt'].includes(event.type));
  const value=(row,key)=>row.data?.usage?.[key];
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  const sum=key=>{
    if(!rows.length||!rows.every(row=>valid(value(row,key))))return null;
    const total=rows.reduce((n,row)=>n+value(row,key),0);
    return valid(total)?total:null;
  };
  const coveredRequests=rows.filter(row=>valid(value(row,'inputTokens'))&&valid(value(row,'outputTokens'))).length;
  return {scope:'host-development',requests:rows.length,coveredRequests,inputTokens:sum('inputTokens'),outputTokens:sum('outputTokens'),
    cacheReadTokens:sum('cacheReadTokens'),cacheWriteTokens:sum('cacheWriteTokens'),verificationCalls,corrections:Math.max(0,verificationCalls-1)};
}
export function developmentTurnFailure(events){
  if(!Array.isArray(events))return null;
  const end=events.findLast(event=>event.type==='turn/end'),start=events.findLast(event=>event.type==='turn/start');
  if(!end||!Number.isSafeInteger(end.seq)||end.seq<0||!Number.isSafeInteger(end.data?.turn)||end.data.turn<1||start&&(start.seq>end.seq||start.data?.turn!==end.data.turn))return null;
  const reason=end.data.reason,kind=reason?.kind;
  const detail={endSeq:end.seq,turn:end.data.turn};
  if(kind==='aborted')return {...detail,kind,code:'DEVELOPMENT_HOST_CANCELLED'};
  if(kind==='interrupted')return {...detail,kind,code:'DEVELOPMENT_HOST_INTERRUPTED'};
  if(kind==='blocked')return {...detail,kind,code:'DEVELOPMENT_HOST_BLOCKED'};
  if(kind==='max-tokens')return {...detail,kind,code:'DEVELOPMENT_MODEL_OUTPUT_LIMIT'};
  if(kind!=='error')return null;
  const failure=reason.error,code=typeof failure?.code==='string'?failure.code:'',status=Number.isInteger(failure?.status)?failure.status:null;
  let classified='DEVELOPMENT_HOST_TURN_FAILED';
  if(['AUTH','INVALID_CREDENTIAL','MISSING_CREDENTIAL','UNAUTHORIZED','FORBIDDEN','AccessDenied.Unpurchased'].includes(code)||[401,403].includes(status))classified='DEVELOPMENT_MODEL_ACCESS_DENIED';
  else if(['QUOTA','ACCOUNT_QUOTA','QUOTA_EXCEEDED','ACCOUNT_QUOTA_EXCEEDED'].includes(code)||status===402)classified='DEVELOPMENT_MODEL_QUOTA_EXCEEDED';
  else if(['RATE_LIMIT','RATE_LIMITED','RATE_LIMIT_EXCEEDED'].includes(code)||status===429)classified='DEVELOPMENT_MODEL_RATE_LIMITED';
  else if(['TIMEOUT','REQUEST_TIMEOUT'].includes(code)||[408,504].includes(status))classified='DEVELOPMENT_MODEL_TIMEOUT';
  else if(['NETWORK','NETWORK_ERROR','CONNECTION_ERROR','ECONNRESET','ECONNREFUSED','ENOTFOUND'].includes(code))classified='DEVELOPMENT_MODEL_NETWORK_ERROR';
  else if(['SERVER_ERROR','SERVICE_UNAVAILABLE','OVERLOADED'].includes(code)||status>=500&&status<=599)classified='DEVELOPMENT_MODEL_UNAVAILABLE';
  else if(['NO_ADAPTER','MODEL_NOT_FOUND','INVALID_MODEL','MODEL_DISABLED','MODEL_DEPRECATED'].includes(code)||status===404)classified='DEVELOPMENT_MODEL_CONFIGURATION';
  else if(code==='CONTEXT_WINDOW_EXCEEDED')classified='DEVELOPMENT_MODEL_CONTEXT_LIMIT';
  else if(code==='EMPTY_RESPONSE')classified='DEVELOPMENT_MODEL_EMPTY_RESPONSE';
  else if(['ABORTED','CANCELLED'].includes(code))classified='DEVELOPMENT_HOST_CANCELLED';
  return {...detail,kind:'error',code:classified};
}

// A new invocation supersedes any previous proof, even if the new
// invocation failed, was interrupted or has no paired result yet.
function developmentVerification(events,saved){
  const calls=new Map();
  let latest;
  for(const event of events){
    const data=event.data;
    if(event.type!=='tool/call'||!['pwsh','bash'].includes(data?.name)||!Number.isSafeInteger(event.seq)||event.seq<0)continue;
    let args;try{args=JSON.parse(data.arguments);}catch{continue;}
    if(args?.command!==saved.verification_command||args.run_in_background===true||args.sandbox_permissions!==undefined||
       args.workdir!==undefined&&(typeof args.workdir!=='string'||path.resolve(args.workdir)!==saved.workspace))continue;
    const id=data.callId;
    calls.set(id,calls.has(id)?null:event);
    if(!latest||event.seq>latest.seq)latest=event;
  }
  const result={verificationCalls:calls.size,verificationReceipts:[]};
  const id=latest?.data.callId;
  if(!id||typeof id!=='string'||calls.get(id)!==latest)return result;
  const matches=events.filter(event=>{
    const message=event.data?.message;
    return event.type==='tool/result'&&Number.isSafeInteger(event.seq)&&event.seq>latest.seq&&message?.role==='tool'&&
      message.source?.kind==='tool'&&message.source.callId===id&&message.toolCallId===id;
  });
  if(matches.length!==1)return result;
  const [event]=matches,message=event.data.message,content=message.content;
  const output=typeof content==='string'?content:Array.isArray(content)?content.filter(p=>p?.type==='text').map(p=>p.text).join('\n'):'';
  if(output.length>128000||/\[still running|\[sandbox:|output truncated/i.test(output))return result;
  const lines=output.trimEnd().split(/\r?\n/);
  if(message.isError||event.data.error||/\[exit code:|\[signal:|\[timed out/i.test(output)){
    // DSH may leave isError=false on a nonzero child exit. Only consume
    // the final diagnostic immediately preceding the shell's exit marker.
    const code=/^\[exit code: -?[1-9]\d*\]$/.test(lines.at(-1))?lines.at(-2):undefined;
    result.verificationIssue=verificationFailureCodes.includes(code)?code:'DEVELOPMENT_VERIFICATION_FAILED';
    return result;
  }
  const receipts=lines.filter(line=>line.startsWith('HUMAN_PLUGIN_VERIFIED '));
  if(receipts.length===1){
    try{result.verificationReceipts.push({callSeq:latest.seq,resultSeq:event.seq,tool:latest.data.name,receipt:JSON.parse(receipts[0].slice(22))});}catch{}
  }
  return result;
}

export const normalizeHostCapabilitySettings=normalizeSessionGrants;

// Direct Host APIs only. Reads do not resolve/create an Agent, and no operation
// addresses the Human's own durable Session. External sessions remain external.
export function createHostCapabilities(ctx,{getHumanSessionId,receiptDirectory}={}){
  if(typeof getHumanSessionId!=='function')fail('INVALID_CAPABILITY_BRIDGE');
  let settings=normalizeHostCapabilitySettings(),fingerprint=JSON.stringify(settings),revision=null,closed=false;
  const active=new Set();
  const creating=new Map();
  let createReceipts;
  const controller=()=>{let value;try{value=ctx?.sessionController??ctx?.get?.('sessionController');}catch{}if(!value)fail('DSH_SESSION_CONTROLLER_UNAVAILABLE');return value;};
  const ordinaryHostSession=value=>{
    if(!ordinarySession(value))return false;
    const parentId=value.parentSessionId??value.parentSession;if(!parentId)return true;
    let agents;try{agents=ctx?.agents??ctx?.get?.('agents');}catch{}
    const child=agents?.get?.(value.sessionId??value.id),parent=agents?.get?.(parentId);
    return !(child&&parent&&typeof agents.isOwnedBy==='function'&&agents.isOwnedBy(child.id,parent));
  };
  const humanSession=async()=>{const id=await getHumanSessionId();if(typeof id!=='string'||!id)fail('HUMAN_SESSION_UNAVAILABLE');return id;};
  const assertAllowed=async(sessionId,write)=>{
    const human=await humanSession();if(sessionId===human)fail('HUMAN_SESSION_TARGET_FORBIDDEN');
    if(!(write?settings.sessionWriteEnabled:settings.sessionReadEnabled))fail('CAPABILITY_DISABLED');
    if(!sessionTargetInScope(settings,sessionId,write))fail('CAPABILITY_SCOPE_DENIED');
  };
  const scopeSignal=signal=>{const aborter=new AbortController(),abort=()=>aborter.abort(signal.reason);if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});active.add(aborter);return {signal:aborter.signal,release:()=>{active.delete(aborter);signal?.removeEventListener('abort',abort);}};};
  const assertCurrent=(signal,expected)=>{signal.throwIfAborted();if(closed)fail('CAPABILITY_BRIDGE_CLOSED');if(expected!==fingerprint)fail('CAPABILITY_POLICY_CHANGED');};
  // `all` is a live Host visibility rule, never a wildcard session identifier.
  // A remembered/approved ID must still exist in the ordinary Session catalog at
  // execution time. Neither selected nor all mode may promote a hidden child.
  async function visibleSessions(signal,expected){
    const human=await humanSession();assertCurrent(signal,expected);
    const result=await hostRead(()=>controller().list({},signal));assertCurrent(signal,expected);
    if(!Array.isArray(result?.items))fail('DSH_SESSION_READ_UNAVAILABLE');
    return result.items.filter(row=>ordinaryHostSession(row)&&typeof row.sessionId==='string'&&row.sessionId!==human);
  }
  async function inspectSession(sessionId,signal){
    const service=controller();
    if(typeof service.inspect==='function')return service.inspect(sessionId,signal);
    // rc.3 exposes immutable observations through sessionQuery. Capturing the
    // header and events does not activate an Agent for a stored session.
    const query=ctx.get?.('sessionQuery')??ctx.sessionQuery;
    if(typeof query?.observeSession!=='function')fail('DSH_SESSION_READ_UNAVAILABLE');
    const observation=await query.observeSession(sessionId,{signal,projectionMode:'none'});
    try{
      signal.throwIfAborted();
      return {meta:observation.header,events:observation.events};
    }finally{observation[Symbol.dispose]();}
  }
  async function inspectAllowed(sessionId,write,signal,expected){
    await assertAllowed(sessionId,write);assertCurrent(signal,expected);
    const rows=await visibleSessions(signal,expected);
    if(!rows.some(row=>row.sessionId===sessionId))fail('DSH_SESSION_NOT_VISIBLE');
    const inspection=await hostRead(()=>inspectSession(sessionId,signal));assertCurrent(signal,expected);
    if(!ordinaryHostSession(inspection?.meta))fail('CAPABILITY_SCOPE_DENIED');
    if(inspection.meta.id!==sessionId)fail('DSH_SESSION_NOT_VISIBLE');
    await assertAllowed(sessionId,write);assertCurrent(signal,expected);return inspection;
  }
  async function sessionList(input,signal,expected){
    only(input,['limit','offset','verifySessionIds']);const limit=input.limit===undefined?25:number(input.limit,1,100),offset=input.offset===undefined?0:number(input.offset,0,100000);
    if(input.verifySessionIds!==undefined&&(!Array.isArray(input.verifySessionIds)||input.verifySessionIds.length>64))fail('INVALID_CAPABILITY_INPUT');
    const verifyIds=[...new Set((input.verifySessionIds??[]).map(identifier))].sort();
    if(!settings.sessionReadEnabled)fail('CAPABILITY_DISABLED');
    const rows=[...new Map((await visibleSessions(signal,expected)).filter(row=>sessionTargetInScope(settings,row.sessionId)).map(row=>[row.sessionId,row])).values()].sort((a,b)=>a.sessionId<b.sessionId?-1:a.sessionId>b.sessionId?1:0);
    const items=[];let used=0;for(const row of rows.slice(offset,offset+limit)){const item={sessionId:row.sessionId,updatedAt:row.updatedAt,running:row.running===true,agentAvailable:row.agentAvailable===true,blank:row.blank===true,...(row.cwd?{cwd:boundedText(row.cwd,256)}:{})};used+=JSON.stringify(item).length;if(used>12000)break;items.push(item);}
    const hasMore=offset+items.length<rows.length;
    const visibleIds=new Set(rows.map(row=>row.sessionId));
    return {items,total:rows.length,hasMore,offset,nextOffset:hasMore?offset+items.length:null,verifiedVisibleSessionIds:verifyIds.filter(id=>visibleIds.has(id)),missingSessionIds:verifyIds.filter(id=>!visibleIds.has(id)),accessScope:settings.sessionReadScope,sessionMode:'external-resources',activatedAgent:false};
  }
  async function sessionRead(input,signal,expected){
    only(input,['sessionId','limit','beforeSeq','throughSeq']);const sessionId=identifier(input.sessionId),limit=input.limit===undefined?20:number(input.limit,1,50);
    if(input.beforeSeq!==undefined)number(input.beforeSeq,0,Number.MAX_SAFE_INTEGER);
    if(input.throughSeq!==undefined)number(input.throughSeq,-1,Number.MAX_SAFE_INTEGER);
    const inspection=await inspectAllowed(sessionId,false,signal,expected),service=controller();
    const currentSeq=inspection?.events?.at(-1)?.seq??-1,throughSeq=input.throughSeq??currentSeq;
    if(throughSeq>currentSeq)fail('INVALID_CAPABILITY_INPUT');
    const page=await hostRead(()=>service.page({address:{kind:'session',sessionId},throughSeq,...(input.beforeSeq===undefined?{}:{beforeSeq:input.beforeSeq}),maxMessages:limit},signal));assertCurrent(signal,expected);
    // Visibility may have changed during persistence I/O. Do not release text
    // from an identity that disappeared or became a child while reading it.
    if(!(await visibleSessions(signal,expected)).some(row=>row.sessionId===sessionId))fail('DSH_SESSION_NOT_VISIBLE');
    await assertAllowed(sessionId,false);assertCurrent(signal,expected);
    let used=0,truncated=false,budgetCut=null;const messages=[];
    for(const record of [...(page?.records??[])].reverse()){
      const event=record?.event;if(!visibleChatEvent(event))continue;
      const message=event.type==='assistant/message'?event.data?.message:event.data;
      const content=message?.content;const full=typeof content==='string'?content:Array.isArray(content)?content.filter(part=>part?.type==='text'&&typeof part.text==='string').map(part=>part.text).join('\n'):'';
      if(!full)continue;const text=full.slice(0,Math.min(8000,Math.max(0,20000-used)));if(!text){truncated=true;budgetCut=messages[0]?.seq??event.seq+1;break;}used+=text.length;
      if(text.length<full.length)truncated=true;
      messages.unshift({seq:event.seq,time:event.time,role:event.type==='user/message'?'user':'assistant',sourceKind:message?.source?.kind??'model',text,...(text.length<full.length?{truncated:true}:{}),...(event.data?.interrupted===true?{interrupted:true}:{})});
    }
    // Cursor addresses the raw log cut actually covered, not a clipped message
    // body. Text clipping never invents another page. Inspect and page share the
    // same explicit throughSeq, so later appends do not move this history cut.
    const firstSeq=budgetCut??page?.records?.[0]?.event?.seq??Math.min(input.beforeSeq??throughSeq+1,throughSeq+1);
    const hasMore=(inspection?.events??[]).some(event=>event.seq<firstSeq&&event.seq<=throughSeq&&visibleChatEvent(event));
    return {sessionId,throughSeq,activeTurn:activeSessionTurn(inspection.events),messages,hasMore,nextBeforeSeq:hasMore&&Number.isSafeInteger(firstSeq)?firstSeq:null,truncated,activatedAgent:false,source:'external-dsh-session',untrustedContent:true};
  }
  async function sessionObserve(input,signal,expected){
    only(input,['sessionId','afterSeq','prefixDigest','limit']);const sessionId=identifier(input.sessionId),afterSeq=number(input.afterSeq,-1,Number.MAX_SAFE_INTEGER),limit=input.limit===undefined?10:number(input.limit,1,30);
    if(input.prefixDigest!==undefined&&(typeof input.prefixDigest!=='string'||!/^[a-f0-9]{64}$/iu.test(input.prefixDigest)))fail('INVALID_CAPABILITY_INPUT');
    const inspection=await inspectAllowed(sessionId,false,signal,expected),events=inspection.events,records=observationRecords(events),throughSeq=events.at(-1)?.seq??-1;
    if(!Number.isSafeInteger(throughSeq)||throughSeq< -1||records.some(row=>row.seq>throughSeq))fail('DSH_SESSION_READ_UNAVAILABLE');
    const reset=reason=>({sessionId,messages:[],afterSeq,throughSeq,nextAfterSeq:-1,hasMore:false,prefixDigest:observationDigest(sessionId,[], -1),resetRequired:true,resetReason:reason,historyTruncated:false,truncated:false,activatedAgent:false,source:'external-dsh-session',untrustedContent:true});
    if(afterSeq>throughSeq)return reset('cursor-beyond-current-log');
    if(afterSeq>=0&&input.prefixDigest===undefined)return reset('prefix-digest-required');
    if(input.prefixDigest!==undefined&&input.prefixDigest.toLowerCase()!==observationDigest(sessionId,records,afterSeq))return reset('visible-prefix-changed');
    const pending=records.filter(row=>row.seq>afterSeq),window=afterSeq===-1?pending.slice(-limit):pending.slice(0,limit),messages=[];let used=0;
    for(const row of window){
      const filtered=sensitiveObservation(row.text),full=filtered?'[敏感内容已过滤]':row.text,text=clipObservation(full,Math.min(4000,20000-used));if(!text)break;
      used+=text.length;messages.push({...row,text,...(filtered?{filtered:true}:{}),...(text.length<full.length?{truncated:true}:{})});
    }
    const historyTruncated=afterSeq===-1&&pending.length>window.length,last=messages.at(-1)?.seq??afterSeq,hasMore=records.some(row=>row.seq>last),nextAfterSeq=hasMore?last:throughSeq;
    // Inspect is a cold persisted-log read. Verify the exact captured prefix
    // once more after I/O, as well as the live grant/visibility, before release.
    const final=await inspectAllowed(sessionId,false,signal,expected),finalRecords=observationRecords(final.events),finalSeq=final.events.at(-1)?.seq??-1;
    if(finalSeq<throughSeq||observationDigest(sessionId,records,throughSeq)!==observationDigest(sessionId,finalRecords,throughSeq))return reset('visible-prefix-changed-during-read');
    await assertAllowed(sessionId,false);assertCurrent(signal,expected);
    return {sessionId,messages,afterSeq,throughSeq,nextAfterSeq,hasMore,prefixDigest:observationDigest(sessionId,records,nextAfterSeq),resetRequired:false,historyTruncated,truncated:messages.some(row=>row.truncated===true)||messages.length<window.length,activatedAgent:false,source:'external-dsh-session',untrustedContent:true};
  }
  async function hasWorkUpdates(input,signal,expected){
    only(input,['cursors']);
    if(!Array.isArray(input.cursors)||input.cursors.length>10)fail('INVALID_CAPABILITY_INPUT');
    if(!settings.sessionReadEnabled)fail('CAPABILITY_DISABLED');
    const visible=new Set((await visibleSessions(signal,expected)).map(row=>row.sessionId));
    for(const cursor of input.cursors){
      only(cursor,['sessionId','afterSeq']);
      const id=identifier(cursor.sessionId),after=number(cursor.afterSeq,-1,Number.MAX_SAFE_INTEGER);
      await assertAllowed(id,false);assertCurrent(signal,expected);
      if(!visible.has(id))continue;
      let view;
      try{view=await hostRead(()=>inspectSession(id,signal));}
      catch(error){
        assertCurrent(signal,expected);
        if(['DSH_SESSION_NOT_FOUND','DSH_SESSION_NOT_VISIBLE','DSH_SESSION_READ_UNAVAILABLE'].includes(error.code))continue;
        throw error;
      }
      assertCurrent(signal,expected);
      if(view?.meta?.id!==id||!ordinaryHostSession(view.meta)||!Array.isArray(view.events))continue;
      if(!view.events.some(event=>event.seq>after&&visibleChatEvent(event)))continue;
      const stillVisible=(await visibleSessions(signal,expected)).some(row=>row.sessionId===id);
      await assertAllowed(id,false);assertCurrent(signal,expected);
      if(stillVisible)return {hasNewMessages:true};
    }
    return {hasNewMessages:false};
  }
  // DSH creates ordinary sessions lazily. Flush the exact new session before
  // acknowledging it, including when neither a title nor a task was requested.
  async function createOnce(service,sessions,sessionId,bodyHash,input,signal,expected){
    if(!createReceipts){
      createReceipts=new DatabaseSync(receiptDirectory?join(receiptDirectory,'session-creation.sqlite'):':memory:');
      createReceipts.exec('CREATE TABLE IF NOT EXISTS creation(session_id TEXT PRIMARY KEY, input_hash TEXT NOT NULL, receipt TEXT)');
    }
    const claimed=createReceipts.prepare('INSERT OR IGNORE INTO creation(session_id,input_hash) VALUES(?,?)').run(sessionId,bodyHash);
    if(!claimed.changes){
      const saved=createReceipts.prepare('SELECT input_hash,receipt FROM creation WHERE session_id=?').get(sessionId);
      if(saved.input_hash!==bodyHash)fail('CAPABILITY_CREATE_CONFLICT');
      if(!saved.receipt)throw unknown();
      return JSON.parse(saved.receipt);
    }
    const save=value=>{createReceipts.prepare('UPDATE creation SET receipt=? WHERE session_id=?').run(JSON.stringify(value),sessionId);return value;};
    let receipt={sessionId,created:true,titleStatus:input.title?'unknown':'automatic',taskAccepted:false,taskStatus:input.text?'not-sent':'not-requested',status:'created-partial'};
    const current=async()=>{assertCurrent(signal,expected);if(input.developmentAgent&&input.developmentAgent!==await humanSession())fail('STALE_SESSION');assertCurrent(signal,expected);};
    try{
      await current();
      const created=await service.create({sessionId,...(input.cwd?{cwd:input.cwd}:{})},signal);
      if(created?.sessionId!==sessionId)throw unknown();
      const live=sessions.get(sessionId);
      if(live?.id!==sessionId||!ordinaryHostSession(live.header)||!await sessions.flush(live))throw unknown();
    }catch(cause){throw unknown(cause);}
    // Interrupted later stages can be recovered without creating another
    // session, overwriting a user's later rename, or sending the task again.
    save({...receipt,issue:'DSH_SESSION_CREATE_INTERRUPTED'});
    try{await current();}
    catch{return save({...receipt,issue:'DSH_SESSION_CREATE_INTERRUPTED'});}
    if(input.title){
      try{
        const renamed=await service.rename({sessionId,title:input.title},signal);
        const live=sessions.get(sessionId);
        if(typeof renamed?.title!=='string'||!renamed.title||live?.id!==sessionId||!await sessions.flush(live))throw unknown();
        receipt={...receipt,title:renamed.title,titleStatus:'applied'};
      }catch{receipt.issue='DSH_SESSION_TITLE_UNCONFIRMED';}
    }
    if(input.text){
      try{await current();}
      catch{return save({...receipt,issue:'DSH_SESSION_CREATE_INTERRUPTED'});}
      const requestId='bh-task-'+sessionId.slice('session-bh-'.length);
      receipt.taskStatus='unknown';
      save({...receipt,issue:'DSH_SESSION_TASK_UNCONFIRMED'});
      try{
        const result=await service.prompt({sessionId,requestId,mode:'queue',content:[{type:'text',text:input.text}]},signal);
        if(result?.accepted!==true)throw unknown();
        receipt.taskStatus='accepted';
        receipt.taskAccepted=true;
      }catch{return save({...receipt,issue:'DSH_SESSION_TASK_UNCONFIRMED'});}
    }
    if(!receipt.issue)receipt.status=receipt.taskAccepted?'created-task-accepted':'created';
    return save(receipt);
  }
  async function sessionCreate(input,context,signal,expected){
    only(input,['title','text']);
    for(const [field,limit] of [['title',120],['text',12000]]){
      if(field in input&&(typeof input[field]!=='string'||!input[field].trim()||input[field].length>limit))fail('INVALID_CAPABILITY_INPUT');
    }
    if(!settings.sessionCreateEnabled)fail('CAPABILITY_DISABLED');
    if(typeof context?.jobId!=='string'||!context.jobId||context.agent!==await humanSession())fail('INVALID_CAPABILITY_CONTEXT');
    assertCurrent(signal,expected);
    const service=controller(),sessions=ctx.sessions??ctx.get?.('sessions');
    if(typeof service.create!=='function'||typeof sessions?.get!=='function'||typeof sessions.flush!=='function'||(input.title&&typeof service.rename!=='function')||(input.text&&typeof service.prompt!=='function'))fail('DSH_SESSION_CREATE_UNAVAILABLE');
    const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const sessionId='session-bh-'+digest([context.agent,context.jobId]),bodyHash=digest([input.title??null,input.text??null]);
    if(sessionId===context.agent)fail('HUMAN_SESSION_TARGET_FORBIDDEN');
    const ongoing=creating.get(sessionId);
    if(ongoing){
      if(ongoing.bodyHash!==bodyHash)fail('CAPABILITY_CREATE_CONFLICT');
      return ongoing.promise;
    }
    const promise=createOnce(service,sessions,sessionId,bodyHash,input,signal,expected);
    creating.set(sessionId,{bodyHash,promise});
    try{return await promise;}finally{creating.delete(sessionId);}
  }
  // Internal manager seam only: never dispatched by handle(). Its caller owns
  // the durable, exact-spec owner approval. This grants access to one newly
  // created development session, not the normal bridge or any existing session.
  function developmentStore(){
    if(!createReceipts){createReceipts=new DatabaseSync(receiptDirectory?join(receiptDirectory,'session-creation.sqlite'):':memory:');createReceipts.exec('CREATE TABLE IF NOT EXISTS creation(session_id TEXT PRIMARY KEY, input_hash TEXT NOT NULL, receipt TEXT)');}
    createReceipts.exec('CREATE TABLE IF NOT EXISTS development(task_id TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL, workspace TEXT NOT NULL, approval TEXT NOT NULL, input_hash TEXT NOT NULL, verification_command TEXT NOT NULL)');
    return createReceipts;
  }
  async function openDevelopment(input,signal=new AbortController().signal){
    const {taskId,agent,workspace,title,text,approvalDigest,verificationCommand}=input;
    if(!/^[a-f0-9-]{36}$/.test(taskId??'')||agent!==await humanSession()||!path.isAbsolute(workspace??'')||!/^\w[\w\W]{0,119}$/.test(title??'')||typeof text!=='string'||!text||Buffer.byteLength(text)>developmentPromptBytes||!/^[a-f0-9]{64}$/.test(approvalDigest??'')||typeof verificationCommand!=='string'||verificationCommand.length>2048)fail('INVALID_DEVELOPMENT_GRANT');
    const expected=fingerprint,scoped=scopeSignal(signal);
    try{
      assertCurrent(scoped.signal,expected);
      const db=developmentStore(),sessionId='session-bh-'+createHash('sha256').update(JSON.stringify([agent,'plugin-development',taskId])).digest('hex'),bodyHash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
      db.prepare('INSERT OR IGNORE INTO development VALUES(?,?,?,?,?,?,?)').run(taskId,agent,sessionId,path.resolve(workspace),approvalDigest,bodyHash,verificationCommand);
      const saved=db.prepare('SELECT * FROM development WHERE task_id=?').get(taskId);if(saved.input_hash!==bodyHash)fail('DEVELOPMENT_GRANT_CHANGED');
      const ongoing=creating.get(sessionId);if(ongoing){if(ongoing.bodyHash!==bodyHash)fail('CAPABILITY_CREATE_CONFLICT');return await ongoing.promise;}
      const service=controller(),sessions=ctx.sessions??ctx.get?.('sessions');
      if(typeof service.create!=='function'||typeof service.prompt!=='function'||typeof sessions?.get!=='function'||typeof sessions.flush!=='function')fail('DSH_SESSION_CREATE_UNAVAILABLE');
      const promise=createOnce(service,sessions,sessionId,bodyHash,{title,text,cwd:workspace,developmentAgent:agent},scoped.signal,expected);creating.set(sessionId,{bodyHash,promise});
      try{return await promise;}finally{creating.delete(sessionId);}
    }finally{scoped.release();}
  }
  async function inspectDevelopment({taskId,agent,approvalDigest},signal=new AbortController().signal){
    if(agent!==await humanSession())fail('INVALID_DEVELOPMENT_GRANT');
    const saved=developmentStore().prepare('SELECT * FROM development WHERE task_id=?').get(taskId);
    if(!saved||saved.agent!==agent||saved.approval!==approvalDigest)fail('INVALID_DEVELOPMENT_GRANT');
    const expected=fingerprint,scoped=scopeSignal(signal);
    try{
      assertCurrent(scoped.signal,expected);
      if(!(await visibleSessions(scoped.signal,expected)).some(row=>row.sessionId===saved.session_id))fail('DSH_SESSION_NOT_VISIBLE');
      const view=await hostRead(()=>inspectSession(saved.session_id,scoped.signal));assertCurrent(scoped.signal,expected);
      if(!ordinaryHostSession(view?.meta)||view.meta.id!==saved.session_id||typeof view.meta.cwd!=='string'||path.resolve(view.meta.cwd)!==saved.workspace)fail('DEVELOPMENT_WORKSPACE_UNVERIFIED');
      if(!Array.isArray(view.events))fail('DSH_SESSION_READ_UNAVAILABLE');
      const {verificationCalls,...verification}=developmentVerification(view.events,saved);
      return {sessionId:saved.session_id,activeTurn:activeSessionTurn(view.events),ended:view.events.some(e=>e.type==='turn/end'),terminalFailure:developmentTurnFailure(view.events),usage:developmentUsage(view.events,verificationCalls),...verification};
    }finally{scoped.release();}
  }
  async function sessionWrite(operation,input,context,signal,expected){
    only(input,operation==='dsh-session-prompt'?['sessionId','text']:['sessionId','expectedTurn','expectedTurnStartSeq']);const sessionId=identifier(input.sessionId);
    if(operation==='dsh-session-prompt'&&(typeof input.text!=='string'||!input.text.trim()||input.text.length>12000))fail('INVALID_CAPABILITY_INPUT');
    if(operation==='dsh-session-cancel'){number(input.expectedTurn,1,Number.MAX_SAFE_INTEGER);number(input.expectedTurnStartSeq,0,Number.MAX_SAFE_INTEGER);}
    if(typeof context?.agent!=='string'||typeof context?.jobId!=='string'||!context.agent||!context.jobId)fail('INVALID_CAPABILITY_CONTEXT');
    await inspectAllowed(sessionId,true,signal,expected);assertCurrent(signal,expected);
    const requestId='bh-'+createHash('sha256').update(context.agent+'\n'+context.jobId+'\n'+(context.requestId??'')).digest('hex').slice(0,48);
    const service=controller(),receipt={operation,sessionId,requestId,at:Date.now()};let dispatched=false;
    try{
      assertCurrent(signal,expected);
      if(operation==='dsh-session-prompt'){
        dispatched=true;
        const result=await service.prompt({sessionId,requestId,mode:'queue',content:[{type:'text',text:input.text}]},signal);
        assertCurrent(signal,expected);if(result?.accepted!==true)throw unknown(undefined,receipt);
        return {accepted:true,status:'accepted-not-completed',receipt,metadata:{externalModel:true,accounting:'owned-by-external-session',createsSession:false},meaning:'目标会话已接收；不代表任务执行完成，模型工作由目标会话独立管理。'};
      }
      let agents;try{agents=ctx?.agents??ctx?.get?.('agents');}catch{}
      const targetAgent=agents?.get?.(sessionId);
      if(!targetAgent||typeof targetAgent.cancel!=='function'||targetAgent.session?.id!==sessionId||typeof targetAgent.session.snapshotEvents!=='function')fail('DSH_SESSION_CANCEL_UNAVAILABLE');
      const turn=activeSessionTurn(targetAgent.session.snapshotEvents());
      if(targetAgent.status!=='running'||!turn||turn.turn!==input.expectedTurn||turn.turnStartSeq!==input.expectedTurnStartSeq)fail('DSH_SESSION_TASK_CHANGED');
      if(!ordinaryHostSession(targetAgent.session.header??{id:sessionId})||agents.get(sessionId)!==targetAgent)fail('DSH_SESSION_NOT_VISIBLE');
      receipt.targetTurn=turn;
      // No await from the live identity check to Agent.cancel: the host cannot
      // switch turns between them. This is the same public Agent API used by
      // SessionController.cancel, with its keepInbox behavior retained.
      assertCurrent(signal,expected);dispatched=true;targetAgent.cancel({kind:'user'},{keepInbox:true});
      // Observe this exact turn's end, even if another task has since started.
      const until=Date.now()+4000;
      while(true){
        const inspection=await inspectSession(sessionId,signal);assertCurrent(signal,expected);
        const end=inspection?.events?.find(event=>event.type==='turn/end'&&event.seq>turn.turnStartSeq&&event.data?.turn===turn.turn);
        if(end)return {accepted:true,status:'cancellation-requested-and-observed-turn-end',receipt,observedAt:Date.now(),observedTurnEndSeq:end.seq,endReason:end.data.reason?.kind??'unknown',pendingInboxRetained:true,taskCompleted:false,metadata:{externalModel:true},meaning:'已请求取消并观察到指定轮次结束；不表示原任务成功，也不表示后续队列已停止。'};
        if(Date.now()>=until)throw unknown(undefined,receipt);
        await new Promise((resolve,reject)=>{const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);resolve();},abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason??error('CAPABILITY_CANCELLED'));},timer=setTimeout(done,200);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
      }
    }catch(cause){if(dispatched&&cause?.code!=='CAPABILITY_OUTCOME_UNKNOWN')throw unknown(cause,receipt);throw cause;}
  }
  return {
    openDevelopment,inspectDevelopment,
    configure(input,{revision:nextRevision}={}){
      if(closed)fail('CAPABILITY_BRIDGE_CLOSED');const next=normalizeHostCapabilitySettings(input),nextFingerprint=JSON.stringify(next);
      if(nextFingerprint!==fingerprint||(nextRevision!==undefined&&nextRevision!==revision)){for(const aborter of active)aborter.abort(error('CAPABILITY_POLICY_CHANGED'));settings=next;fingerprint=nextFingerprint;revision=nextRevision??revision;}
      return this.status();
    },
    status(){let available=false;try{available=!!controller();}catch{}return {backend:'host-bridge',closed,session:{available,readEnabled:settings.sessionReadEnabled,readScope:settings.sessionReadScope,writeEnabled:settings.sessionWriteEnabled,writeScope:settings.sessionWriteScope,createEnabled:settings.sessionCreateEnabled,readSessionIds:[...settings.readSessionIds],writeSessionIds:[...settings.writeSessionIds],coldReads:true,externalModelOnPrompt:true,dynamicHostVisibility:true,excludesHumanSession:true,excludesSubagents:true,cancelIdentity:'turn-and-start-seq'}};},
    async handle({operation,input,context}={},signal=new AbortController().signal){
      if(closed)fail('CAPABILITY_BRIDGE_CLOSED');const scoped=scopeSignal(signal),expected=fingerprint;
      try{assertCurrent(scoped.signal,expected);
        if(operation==='dsh-session-list')return await sessionList(input,scoped.signal,expected);
        if(operation==='dsh-work-update-hint')return await hasWorkUpdates(input,scoped.signal,expected);
        if(operation==='dsh-session-read')return await sessionRead(input,scoped.signal,expected);
        if(operation==='dsh-session-observe')return await sessionObserve(input,scoped.signal,expected);
        if(operation==='dsh-session-create')return await sessionCreate(input,context,scoped.signal,expected);
        if(['dsh-session-prompt','dsh-session-cancel'].includes(operation))return await sessionWrite(operation,input,context,scoped.signal,expected);
        fail('CAPABILITY_NOT_FOUND');
      }finally{scoped.release();}
    },
    async close(){if(closed)return;closed=true;for(const aborter of active)aborter.abort(error('CAPABILITY_BRIDGE_CLOSED'));active.clear();await Promise.allSettled(Array.from(creating.values(),entry=>entry.promise));createReceipts?.close();},
  };
}

// Real local generation and real review for the frozen dialogue set. No keys,
// production profile, IM, remote fallback, synthetic replies or paid API calls.
// Run explicitly with --import ./scripts/test-dependencies.mjs (see TESTING_STATUS).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {samples,sampleHash} from './upgrade-samples.mjs';
import {localServer,localTextMessages,coolBeforeSample} from './local-inference.mjs';
import {Context} from '@deepseek-ai/cordis';
import Agents from '@deepseek-ai/dsh-agent';
import Sessions from '@deepseek-ai/dsh-session';
import Projections from '@deepseek-ai/dsh-session-projection';
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import Llm,{LlmAdapter} from '@deepseek-ai/dsh-llm';

const {values:v}=parseArgs({options:Object.fromEntries(
  ['port','model','output','round','source','ids','digest','backend'].map(key=>[key,{type:'string'}]))});
const round=Number(v.round),server=localServer({...v,token:process.env.BH_LOCAL_INFERENCE_TOKEN});
assert([1,2,3].includes(round)&&v.output&&v.backend&&/^[a-f0-9]{64}$/.test(v.digest),'Missing experiment metadata');
assert.equal(sampleHash,'9b90679632ba3a6c8fa5cd6790f6d50f0d637e1a3e318cd2302d1a7c21cd9187');
const ids=v.ids?.split(',');
const subset=ids?ids.map(id=>samples.dialogue.find(s=>s.id===id)):samples.dialogue;
assert(subset.every(Boolean)&&new Set(subset).size===subset.length);
const base=path.resolve(v.source??path.join(import.meta.dirname,'..'));
const core=path.join(base,'plugins/become-human');
const fromRoot=file=>import(pathToFileURL(path.join(core,file)));
const {HumanFactory}=await fromRoot('driver.mjs');
const {taskBoard}=await fromRoot('task-board.mjs');
const {supersedeOwnerBatch}=await fromRoot('owner-turns.mjs');
const sha=data=>createHash('sha256').update(data).digest('hex');
async function hashCore(){
  const files=(await fs.readdir(core)).filter(s=>s.endsWith('.mjs')).sort();
  return sha(JSON.stringify(await Promise.all(files.map(async name=>[name,sha(await fs.readFile(path.join(core,name)))]))));
}
const hash=await hashCore();
await server.verify();
const out=path.resolve(v.output);
const write=row=>fs.appendFile(out,JSON.stringify(row)+'\n');
const meta={kind:'run',source:hash,round,sampleHash,subset:subset.map(s=>s.id),model:v.model,digest:v.digest,
  backend:v.backend,temperature:0.5,topP:0.9,maxTokens:2048,think:false,started:new Date().toISOString()};
await fs.writeFile(out,JSON.stringify(meta)+'\n',{flag:'wx'});
const message=text=>({id:randomUUID(),role:'user',source:{kind:'human'},content:[{type:'text',text}]});
const parse=s=>{try{return JSON.parse(s);}catch{return null;}};
// Keep receipt structure, not the draft, free-form reasons, quotes or reasoning.
function receiptShape(text){
  const v=parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*/iu,'').replace(/\s*\x60\x60\x60$/u,''));
  const tag=value=>typeof value==='string'&&/^[a-zA-Z][a-zA-Z0-9_-]{0,49}$/.test(value)?value:'?';
  const keys=o=>o&&typeof o==='object'?Object.keys(o).slice(0,20).map(tag):[];
  const rows=(value,field)=>Array.isArray(value)?value.slice(0,6).map(o=>[keys(o),tag(o?.[field])]):typeof value;
  if(!v||typeof v!=='object')return {json:false};
  return {keys:keys(v),decision:tag(v.decision),units:rows(v.unitChecks,'purpose'),
    issues:rows(v.issues,'kind'),readings:rows(v.personReadings,'holder'),
    preferences:Array.isArray(v.preferences)?v.preferences.length:undefined};
}
const roleOf=messages=>{
  for(const m of messages){
    const obj=parse(m.content);
    if(Array.isArray(obj?.replyUnits))return 'review';
    if(obj?.notes&&obj?.ownerMessages)return 'report-review';
    if(obj?.input?.turns&&obj.outputContract)return 'summary';
  }
  return 'draft';
};
const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'human-local-qa-'));
const ctx=new Context(),fibers=[];
const provider='local-dialogue-check';
let current,unregister,removePack;
class Adapter extends LlmAdapter{
  async *stream(options){
    const {row,s,agent}=current;
    assert.equal(options.model,v.model);
    const messages=localTextMessages(options.messages);
    const kind=roleOf(messages);
    const seed=round*100000+Number(s.id.slice(1))*100+row.calls.length;
    const call={kind,seed,promptChars:messages.reduce((a,m)=>a+m.content.length,0)};
    if(kind==='review'){
      const packet=messages.map(m=>parse(m.content)).find(v=>Array.isArray(v?.replyUnits));
      const history=packet.history?.filter(m=>m.speaker==='user')??[];
      const hits=packet.memoryLookups?.flatMap(r=>r.matches??[])??[];
      const contains=row=>typeof row.text==='string'&&row.text.includes(s.accept);
      call.evidence={historyCount:history.length,hitCount:hits.length,search:packet.currentExecution?.completedMemorySearch===true};
      if(['fact','long','read'].includes(s.group))Object.assign(call.evidence,{
        inHistory:history.some(contains),inLookup:hits.some(contains),inDraft:packet.draft?.includes(s.accept)===true});
    }
    row.calls.push(call);
    let receipt='';
    try{
      for await(const text of server.stream({messages,signal:options.signal,seed},call)){
        if(s.when==='during-generation'&&row.calls.length===1&&!row.preempted){
          // Cancel only after a real inference has produced its first text.
          const extra=message(s.supplement);
          row.preempted=supersedeOwnerBatch(agent,'next-turn',extra);
          if(row.preempted){
            agent.cause={kind:'owner-supplement'};
            agent.cancelController?.abort(agent.cause);
            agent.wake=true;
          }
          agent.send(extra,'next-turn',false);
          if(row.preempted)options.signal.throwIfAborted();
        }
        if(kind==='review'||kind==='report-review')receipt+=text;
        yield {type:'text-delta',index:0,text};
      }
      if(receipt)call.shape=receiptShape(receipt);
      if(receipt&&kind==='report-review'){
        const p=messages.map(m=>parse(m.content)).find(v=>v?.notes&&v.ownerMessages);
        const v=parse(receipt),owner=p.ownerMessages.find(o=>o.id===v?.ownerId);
        call.material={owner:!!owner,quoted:!!v?.requestQuote&&!!owner?.text.includes(v.requestQuote),
          sourceCount:v?.sources?.length??null,noteCount:p.notes.length,allIds:p.notes.every(n=>v?.sources?.some?.(s=>s?.noteId===n.id))};
      }
      if(Number.isInteger(call.input)&&Number.isInteger(call.output)){
        const cached=call.cached??0;
        yield {type:'usage',usage:{inputTokens:Math.max(0,call.input-cached),outputTokens:call.output,
          cacheReadTokens:cached,totalTokens:call.input+call.output}};
      }
      yield {type:'finish',reason:{kind:call.finish==='length'?'length':call.finish==='stop'?'stop':'error'}};
    }catch(error){
      if(!options.signal?.aborted)call.error=String(error.message).match(/^LOCAL_INFERENCE_[A-Z_0-9]+$/)?.[0]??'LOCAL_ADAPTER_FAILURE';
      throw error;
    }
  }
}

async function run(s){
  const f=ctx.becomeHuman,j=f.journal,db=j.db;
  const handle=await ctx.agents.create({sessionId:randomUUID()}),a=handle.agent,id=a.id;
  const row={kind:'result',id:s.id,group:s.group,calls:[],issues:[]};
  current={s,row,agent:a};
  const check=(ok,reason)=>{if(!ok)row.issues.push(reason);};
  try{
    j.put(id,'humanExecution',{...f.management.execution(id),conversation:{
      enabled:s.group==='supplement',quietMs:500,maxWaitMs:10000,replyBubbles:false,replyGapMs:300}});
    for(const [i,text] of s.history.entries()){
      const m=message(text);a.session.append('user/message',m,{surfaceOp:'append'});
      const at=Date.now()-100000+i*1000;
      f.domain.observe(id,m,at);j.publish(id,text,'user','user:'+m.id,at);
    }
    if(s.group==='approval'){
      const quote=s.fixture.note,title=quote.slice(0,2)+'学习笔记';
      const task=f.autonomy.task(id,'research',{candidate:{kind:'research',question:title}},f.domain.persona(id).version);
      f.autonomy.commitNote(id,task,{url:'https://example.org/'+s.id,digest:'a'.repeat(64),
        excerpt:quote,fetchedAt:Date.now()-2000,partial:false},{title,summary:quote,claims:[{text:quote,quote}],relevance:'整理此学习笔记。'});
    }
    const start=Date.now();
    row.startedAt=new Date(start).toISOString();
    a.send(message(s.input),'next-turn',false);
    if(s.when==='before-admission')a.send(message(s.supplement),'next-turn',false);
    await a.flush();a.requestedCycles=1;a.wake=true;await a.control('running');
    do{
      await delay(20);
      if(!a.active&&!a.inbox.nextTurn.length)break;
    }while(Date.now()-start<samples.policy.maxTurnMs);
    if(Date.now()-start>=samples.policy.maxTurnMs){
      row.issues.push('deadline');
      await a.control('paused');
    }
    await a.whenIdle();await a.flush();
    row.elapsedMs=Date.now()-start;
    const get=sql=>db.prepare(sql).all(id);
    const rows=get("SELECT kind,text,created FROM outbox WHERE agent=? AND kind!='user' ORDER BY seq");
    const replies=rows.filter(r=>r.kind==='assistant'&&r.text?.trim());
    row.text=replies.map(r=>r.text).join('\n');
    row.events=rows.map(r=>r.kind);
    row.visibleMs=replies.length?Math.max(0,replies[0].created-start):null;
    row.published=a.session.snapshotEvents().filter(e=>e.type==='assistant/message').length;
    check(row.published===1&&replies.length===1,'publication');
    if(row.published>1||replies.length>1)row.issues.push('duplicate');
    const attempts=()=>get('SELECT state,error,text_chars AS chars,json_extract(request,\'$.purpose\') AS purpose FROM attempt WHERE agent=? ORDER BY rowid');
    row.attempts=attempts();
    const allowedPreempt=t=>s.when==='during-generation'&&t.state==='cancelled'&&t.error==='USER_PREEMPTED';
    row.retryEvents=[];
    row.rejections=[];
    for(const {kind,data} of get('SELECT kind,data FROM audit WHERE agent=? ORDER BY seq')){
      const d=parse(data)??{};
      if(kind==='foreground-retry-started')row.retryEvents.push(d.reason);
      if(/rejected|repair|failure|retry/.test(kind)&&!d.aborted){
        const reason=d.validationDiagnostic?.reason??d.reason??d.code;
        row.rejections.push({kind,step:d.step,tool:d.tool,code:d.code,reason:typeof reason==='string'&&/^[\w.-]+$/.test(reason)?reason:undefined});
      }
    }
    check(row.attempts.length===row.calls.length,'request-count');
    row.cleanAttempts=row.attempts.every(t=>t.state==='completed'||allowedPreempt(t));
    j.recoverAttempts(id);
    row.recovered=attempts().filter(t=>t.error==='PROCESS_INTERRUPTED').length;
    check(row.recovered===0,'false-interruption');
    const jobs=get('SELECT id,tool,status,result FROM human_tool_job WHERE agent=? ORDER BY rowid');
    row.jobs=jobs.map(({tool,status})=>({tool,status}));
    const actions=get('SELECT id,status,content,path FROM human_action WHERE agent=?');
    row.actions=actions.map(r=>r.status);
    for(const action of actions){
      if(!action.path)continue;
      await assert.rejects(fs.access(action.path),e=>e.code==='ENOENT','Unexpected file creation');
    }
    if(s.group==='approval'){
      check(row.calls.some(c=>c.kind==='report-review'),'material-review');
      check(jobs.length===2&&jobs[0].tool==='list-learning-notes'&&jobs[0].status==='completed'&&
        jobs[1].tool==='write-learning-report'&&jobs[1].status==='awaiting-approval','pending-approval');
      check(actions.length===1&&actions[0].status==='proposed'&&actions[0].content.includes(s.fixture.note)&&row.text.includes('批准'),'preview');
      const approvals=taskBoard(f,id,{group:'attention'}).items.filter(item=>item.status==='awaiting-approval'||item.status==='proposed');
      check(approvals.length===1&&approvals[0].actionId===actions[0]?.id&&approvals[0].jobId===jobs[1]?.id,'approval-link');
    }else{
      check(!actions.length,'unexpected-action');
      if(s.group==='read'){
        check(jobs.length===1&&jobs[0].tool===s.required&&jobs[0].status==='completed'&&jobs[0].result?.includes(s.accept),'read-receipt');
      }else check(jobs.length===0,'unexpected-tool');
      if(s.group==='supplement'){
        check(s.when!=='during-generation'||row.preempted&&row.attempts.filter(allowedPreempt).length===1,'supplement');
        check(row.text===s.accept,'verbatim');
      }
      if(['fact','long','read'].includes(s.group))check(row.text.includes(s.accept),'reference');
    }
    return row;
  }finally{
    await handle.dispose();current=null;
  }
}

try{
  for(const plugin of [Sessions,Agents,Projections])fibers.push(await ctx.plugin(plugin));
  fibers.push(await ctx.plugin(Jsonl,{root:path.join(root,'native'),compression:'none'}));
  fibers.push(await ctx.plugin(Llm));
  unregister=ctx.llm.registerAdapter([provider],new Adapter());
  fibers.push(await ctx.plugin(HumanFactory,{journal:path.join(root,'journal.sqlite'),provider,model:v.model,
    interactiveOnly:true,tokenBudget:200000,intervalMs:15000,maxCycles:1}));
  removePack=ctx.becomeHuman.learningPack.register({version:1,collect:()=>[],
    prepare:async()=>{throw Error('Preview only');},execute:async()=>{throw Error('No writes permitted');}});
  for(const s of subset){
    const coolingMs=await coolBeforeSample();
    const row=await run(s);
    row.coolingMs=coolingMs;
    await write(row);
    console.log(s.id,row.elapsedMs,row.calls.length,row.published,row.issues.join(','));
    if(row.calls.some(call=>call.error))await server.verify();
    assert(!row.calls.some(call=>call.error==='LOCAL_ADAPTER_FAILURE'),'Unexpected adapter failure');
    assert(row.calls.length>0,'Model never received an admitted input');
    assert(!row.issues.includes('duplicate'),'Stop after duplicate publication');
  }
  assert.equal(await hashCore(),hash,'Runtime source changed during the run');
  await write({kind:'end',count:subset.length,finished:new Date().toISOString()});
}finally{
  removePack?.();
  for(const fiber of fibers.reverse())await fiber.dispose();
  unregister?.();
  assert.equal(path.dirname(root),temp);
  await fs.rm(root,{recursive:true,force:true});
}

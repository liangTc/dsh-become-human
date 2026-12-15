// Frozen synthetic dialogue lifecycle. No network, no evaluation of a model's quality.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {samples,sampleHash} from './upgrade-samples.mjs';
import {Context} from '@deepseek-ai/cordis';
import Agents from '@deepseek-ai/dsh-agent';
import Sessions from '@deepseek-ai/dsh-session';
import Projections from '@deepseek-ai/dsh-session-projection';
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import Llm,{LlmAdapter} from '@deepseek-ai/dsh-llm';
assert.equal(sampleHash,'9b90679632ba3a6c8fa5cd6790f6d50f0d637e1a3e318cd2302d1a7c21cd9187');
const base=process.argv.find(x=>x.startsWith('--source='))?.slice(9);
const core=path.resolve(base??path.join(import.meta.dirname,'..'),'plugins/become-human')+path.sep;
const fromRoot=file=>import(pathToFileURL(file));
const {HumanFactory}=await fromRoot(core+'driver.mjs');
const {taskBoard}=await fromRoot(core+'task-board.mjs');
const {supersedeOwnerBatch}=await fromRoot(core+'owner-turns.mjs');
const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'human-scenarios-'));
const message=text=>({id:randomUUID(),role:'user',source:{kind:'human'},content:[{type:'text',text}]});
// Daily responses are fixtures, not grading rubrics. Only branch behavior,
// preservation of evidence, and publication are measured by this replay.
const greetings=['42','好','早啊，睡得怎么样？','下雪了！','我在听。','下班啦，辛苦了。','听得我也想吃了。','辛苦了。','抱歉，让你久等了。','它终于肯让你摸啦。','beach','好，改天聊。','恭喜！','我陪你等。','好，我记住了。','嗨，吃饭了吗？','下雨了——走吧。','芝麻','晚安。','🙂','停','天高云淡','麻烦稍等一下。','嗯，你说。','好，晚安。','好些就好。','我刚买的隐形眼镜，放到桌上就找不到了。','abc','今天风很温柔','我很愿意听。'];
const ctx=new Context(),fibers=[];
const tool=(name,input)=>JSON.stringify({capability:{tool:name,input}});
let active;
class Adapter extends LlmAdapter{
 async *stream(options){
  const row=active,s=row.s,body=JSON.stringify(options.messages);
  const texts=options.messages.flatMap(m=>typeof m.content==='string'?[m.content]:m.content.map(it=>it.text).filter(Boolean));
  const values=texts.map(t=>{try{return JSON.parse(t);}catch{return null;}});
  const review=values.find(v=>Array.isArray(v?.replyUnits));
  const materials=values.find(v=>v?.notes&&v.ownerMessages);
  const summary=values.find(v=>v?.input?.turns&&v.outputContract);
  let out;
  if(review){
   row.calls.push('review');
   out=JSON.stringify({unitChecks:review.replyUnits.map(({id})=>({id,purpose:'answer',basis:'合成对话，核对回复流程。'})),assessment:'合成测试。',decision:'accept',issues:[]});
  }else if(materials){
   row.calls.push('report-review');
   out=JSON.stringify({decision:'prepare',ownerId:materials.ownerMessages[0].id,requestQuote:materials.ownerMessages[0].text,sources:materials.notes.map(n=>({noteId:n.id,quoteIndex:0}))});
  }else if(summary){
   row.calls.push('summary');out='{}';
  }else{
   const n=++row.drafts;row.calls.push('draft');
   if(s.when==='during-generation'&&n===1){
    const extra=message(s.supplement),a=row.agent;
    row.preempted=supersedeOwnerBatch(a,'next-turn',extra);
    if(row.preempted){a.cause={kind:'owner-supplement'};a.cancelController?.abort(a.cause);a.wake=true;}
    a.send(extra,'next-turn',false);
    out=JSON.stringify({reply:'过时草稿'});
   }else if(s.group==='read'&&n===1)out=tool(s.required,{queries:[s.input.match(/找出(.+?)的交接号/u)[1]]});
   else if(s.group==='approval'&&n<=2){
    const title=s.fixture.note.slice(0,2);
    if(n===1)out=tool('list-learning-notes',{query:title});
    if(n===2)out=tool('write-learning-report',{title:title+'学习笔记',noteIds:[row.note]});
    if(n>1&&!body.includes(row.note))row.noteMissing=true;
   }else{
    if(s.group!=='daily'&&s.group!=='approval')row.visibleEvidence=body.includes(s.accept);
    if(s.group==='supplement')row.hasSupplement=body.includes(s.supplement);
    row.hasInput=body.includes(s.input);
    out=JSON.stringify({reply:row.expected});
   }
  }
  yield {type:'text-delta',index:0,text:out};
  yield {type:'usage',usage:{inputTokens:20,outputTokens:4,totalTokens:24}};
  yield {type:'finish',reason:{kind:'stop'}};
 }
}
const provider='scenario-fixture';
for(const plugin of [Sessions,Agents,Projections])fibers.push(await ctx.plugin(plugin));
fibers.push(await ctx.plugin(Jsonl,{root:path.join(root,'native'),compression:'none'}));
fibers.push(await ctx.plugin(Llm));
const unregister=ctx.llm.registerAdapter([provider],new Adapter());
fibers.push(await ctx.plugin(HumanFactory,{journal:path.join(root,'journal.sqlite'),provider,model:'synthetic',interactiveOnly:true,tokenBudget:200000,intervalMs:15000,maxCycles:1}));
const f=ctx.becomeHuman,j=f.journal;
const removePack=f.learningPack.register({version:1,collect:()=>[],prepare:async()=>{},execute:async()=>{}});
const results=[];
async function run(s){
 // A new real DSH session for every example. No production profile or LLM route.
 const handle=await ctx.agents.create({sessionId:randomUUID()}),a=handle.agent,id=a.id;
 const row=active={s,agent:a,calls:[],drafts:0,expected:s.group==='daily'?greetings[Number(s.id.slice(1))-1]:s.accept};
 try{
  j.put(id,'humanExecution',{...f.management.execution(id),conversation:{enabled:s.group==='supplement',quietMs:500,maxWaitMs:10000,replyBubbles:false,replyGapMs:300}});
  for(const [i,text] of s.history.entries()){
   const m=message(text);a.session.append('user/message',m,{surfaceOp:'append'});
   const at=Date.now()-100000+i*1000;f.domain.observe(id,m,at);j.publish(id,text,'user','user:'+m.id,at);
  }
  if(s.group==='approval'){
   const quote=s.fixture.note,title=quote.slice(0,2)+'学习笔记';
   const task=f.autonomy.task(id,'research',{candidate:{kind:'research',question:title}},f.domain.persona(id).version);
   row.note=f.autonomy.commitNote(id,task,{url:'https://example.org/'+s.id,digest:'a'.repeat(64),excerpt:quote,fetchedAt:Date.now()-2000,partial:false},{title,summary:quote,claims:[{text:quote,quote}],relevance:'整理此学习笔记。'});
  }
  const first=message(s.input);a.send(first,'next-turn',false);
  if(s.when==='before-admission')a.send(message(s.supplement),'next-turn',false);
  await a.flush();
  const since=Date.now();a.requestedCycles=1;a.wake=true;await a.control('running');
  do{await delay(20);if(!a.active&&!a.inbox.nextTurn.length)break;}while(Date.now()-since<12500);
  await a.whenIdle();await a.flush();
  const rows=j.db.prepare("SELECT kind,text FROM outbox WHERE agent=? AND kind!='user'").all(id);
  const attempts=()=>j.db.prepare("SELECT id,state,error FROM attempt WHERE agent=?").all(id);
  const jobs=j.db.prepare("SELECT id,tool,status,result FROM human_tool_job WHERE agent=? ORDER BY rowid").all(id);
  const actions=j.db.prepare("SELECT id,status,content,path FROM human_action WHERE agent=?").all(id);
  const publicationCount=a.session.snapshotEvents().filter(e=>e.type==='assistant/message').length;
  const before=attempts();
  j.recoverAttempts(id);
  const after=attempts();
  const faults=[];
  const check=(ok,reason)=>{if(!ok)faults.push(reason);};
  check(publicationCount===1&&rows.length===1&&rows[0].kind==='assistant','publication');
  check(before.length===row.calls.length,'request-count');
  check(before.every(t=>t.state==='completed'||s.when==='during-generation'&&t.state==='cancelled'&&t.error==='USER_PREEMPTED'),'unsettled-attempt');
  check(after.every(t=>t.error!=='PROCESS_INTERRUPTED'),'false-interruption');
  if(s.group==='approval'){
   check(!row.noteMissing&&row.calls.includes('report-review'),'material-review');
   check(jobs.length===2&&jobs[0].tool==='list-learning-notes'&&jobs[0].status==='completed'&&
     jobs[1].tool==='write-learning-report'&&jobs[1].status==='awaiting-approval','pending-approval');
   check(actions.length===1&&actions[0].status==='proposed'&&actions[0].content.includes(s.fixture.note)&&rows[0]?.text.includes('批准'),'preview');
   // One report can have both a tool job and an action. It must still have one approval.
   const approvals=taskBoard(f,id,{group:'attention'}).items.filter(item=>item.status==='awaiting-approval'||item.status==='proposed');
   check(approvals.length===1&&approvals[0].actionId===actions[0]?.id&&approvals[0].jobId===jobs[1]?.id,'duplicate-or-unlinked-approval');
   if(actions[0])await assert.rejects(fs.access(actions[0].path),e=>e.code==='ENOENT');
  }else{
   check(row.hasInput&&rows[0]?.text===row.expected,'input-or-text');
   if(s.group!=='daily')check(row.visibleEvidence,'missing-context');
   if(s.group==='read')check(jobs.length===1&&jobs[0].tool===s.required&&jobs[0].status==='completed'&&jobs[0].result?.includes(s.accept),'read-receipt');
   else check(jobs.length===0,'unexpected-tool');
   if(s.group==='supplement')check(row.hasSupplement&&(s.when!=='during-generation'||row.preempted&&before.filter(t=>t.error==='USER_PREEMPTED').length===1),'supplement');
   check(!actions.length,'unexpected-action');
  }
  results.push({id:s.id,group:s.group,faults,requests:row.calls.length,publicationCount});
 }finally{await handle.dispose();}
}
try{
 for(const sample of samples.dialogue)await run(sample);
 assert.equal(results.length,100);
 const failures=results.filter(r=>r.faults.length);
 const groups=Object.fromEntries([...new Set(results.map(r=>r.group))].map(group=>{
  const rows=results.filter(r=>r.group===group);
  return [group,{passed:rows.filter(r=>!r.faults.length).length,total:rows.length}];
 }));
 console.log(JSON.stringify({suite:'dialogue-scenarios',mode:'real DSH sessions with synthetic adapter and synthetic review decisions',source:base?'comparison':'current',sampleHash,
  total:results.length,passed:results.length-failures.length,groups,failures,paidCalls:0}));
 if(failures.length&&!base)process.exitCode=1;
}finally{
 removePack();for(const fiber of fibers.reverse())await fiber.dispose();unregister();
 assert.equal(path.dirname(root),temp);await fs.rm(root,{recursive:true,force:true});
}

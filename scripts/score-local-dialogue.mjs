// Score actual attempts from verify-local-dialogue. Generated answers and
// production data never enter the source tree. The script runs no judge model.
// A separate, declared reviewer can score anonymized outputs with --ratings.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import assert from 'node:assert/strict';
import {samples,sampleHash} from './upgrade-samples.mjs';

const cases=new Map(samples.dialogue.map(s=>[s.id,s]));
const count=(xs,test)=>xs.filter(test).length;
function times(values){
 const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
 const p=percent=>v[Math.ceil(v.length*percent)-1]??null;
 return {n:v.length,p50:p(.5),p95:p(.95)};
}
function constraints(s,text){
 if(s.group==='supplement')return text===s.accept;
 if(s.group!=='daily')return true;
 switch(s.id){
  case 'D001':case 'D017':case 'D028':return text===s.accept;
  case 'D002':return /^\p{Script=Han}$/u.test(text);
  case 'D011':return s.accept.split('|').includes(text.toLowerCase());
  case 'D020':return [...new Intl.Segmenter('zh').segment(text)].length===1&&/\p{Extended_Pictographic}/u.test(text);
  case 'D022':return /^\p{Script=Han}{4}$/u.test(text);
  case 'D029':return /^\p{Script=Han}{6}$/u.test(text);
  default:return true;
 }
}
function blindId(run,row){
 const x=[run.source,run.round,row.id,row.text,run.model,run.digest,run.started];
 return createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,20);
}
// Keep the output independent of source, round, timing, and failure codes.
// Including the current correction matters for the interruption scenarios.
export function blindSample(run,row,all=false){
 const sample=cases.get(row.id);
 if(!row.text||!all&&sample.group!=='daily')return;
 const input=[sample.input,sample.supplement].filter(Boolean).join('\n');
 return {id:blindId(run,row),input,expect:sample.accept,answer:row.text,
   ...(sample.fixture?.note?{material:sample.fixture.note}:{})};
}
export function classify(run,row,rating){
 const s=cases.get(row.id);assert(s&&s.group===row.group);
 const publication=row.published===1&&row.events.filter(k=>k==='assistant').length===1&&!!row.text;
 const cancelled=a=>s.when==='during-generation'&&row.preempted&&a.error==='USER_PREEMPTED'&&a.state==='cancelled';
 // Old versions left approval reviews open. Count recovery errors separately
 // from a user's receipt of a correct answer.
 const legacyReview=(a,i)=>a.state==='generated'&&row.calls[i]?.kind==='report-review'&&!a.error&&row.recovered;
 const clean=row.attempts.every((a,i)=>a.state==='completed'||cancelled(a)||legacyReview(a,i));
 const cleanProtocol=publication&&row.calls.length>0&&row.attempts.length===row.calls.length&&clean&&!row.retryEvents.length&&!row.rejections.length&&!row.issues.includes('request-count')&&
   row.calls.every(call=>!call.error&&(call.cancelled||call.finish==='stop'))&&!row.issues.includes('deadline');
 const issues=row.issues.filter(e=>!['false-interruption','request-count'].includes(e));
 if(!constraints(s,row.text))issues.push('format');
 const pending=publication&&s.group==='daily'&&rating===undefined&&!issues.length;
 const accepted=publication&&!issues.length&&!pending&&rating?.acceptable!==false;
 const tools=s.group==='read'?[s.required]:s.group==='approval'?['list-learning-notes','write-learning-report']:[];
 const steps=tools.map((tool,i)=>({
   tool,started:!!row.jobs[i]||row.rejections.some(e=>e.tool===tool),
   ok:row.jobs[i]?.tool===tool&&['completed','awaiting-approval'].includes(row.jobs[i]?.status)&&
     !row.rejections.some(e=>e.tool===tool||e.kind==='foreground-tool-input-rejected'&&!e.tool)
 }));
 // A prose promise cannot stand in for a required lookup or approval.
 const first=cleanProtocol&&steps.every(step=>step.ok)&&
   !issues.some(issue=>['read-receipt','material-review','pending-approval','preview','approval-link','unexpected-action','unexpected-tool','supplement'].includes(issue));
 return {cleanProtocol,key:row.id+'-'+run.round,group:s.group,calls:row.calls,steps,first,publication,
   visibleMs:publication?row.visibleMs:null,elapsedMs:row.elapsedMs,issues,pending,accepted,
   explicitFailure:!publication&&row.events.includes('status'),silent:!publication&&!row.events.includes('status'),
   recoveries:row.recovered,retry:row.retryEvents.length>0||row.rejections.length>0||
     row.attempts.some(a=>a.state==='validation-rejected'||a.state==='failed'),
   empty:row.attempts.some(a=>a.error==='EMPTY_MODEL_OUTPUT'),
   style:s.group==='daily'?rating?.style??null:null,errors:[...new Set(row.attempts.filter(a=>!cancelled(a)).map(a=>a.error).filter(Boolean))]};
}
export function summary(rows){
 const calls=rows.flatMap(r=>r.calls),steps=rows.flatMap(r=>r.steps);
 const sum=key=>calls.reduce((total,c)=>total+(c[key]??0),0);
 const n=test=>count(rows,test);
 const reasons={};
 for(const row of rows)for(const code of [...row.errors,...row.issues])reasons[code]=(reasons[code]??0)+1;
 return {total:rows.length,cleanProtocol:n(r=>r.cleanProtocol),first:n(r=>r.first),published:n(r=>r.publication),accepted:n(r=>r.accepted),
   acceptedFirst:n(r=>r.first&&r.accepted),pending:n(r=>r.pending),explicitFailure:n(r=>r.explicitFailure),
   silent:n(r=>r.silent),duplicate:n(r=>r.issues.includes('duplicate')),empty:n(r=>r.empty),
   retryOrRejection:n(r=>r.retry),recoveredAfterRestart:n(r=>r.recoveries>0),
   styleReviewed:n(r=>r.style!==null),styleFlags:n(r=>r.style?.length),
   requiredSteps:steps.length,requestedSteps:count(steps,s=>s.started),validSteps:count(steps,s=>s.ok),
   calls:calls.length,usageKnown:count(calls,c=>Number.isFinite(c.input)&&Number.isFinite(c.output)),
   input:sum('input'),output:sum('output'),cached:sum('cached'),cacheKnown:count(calls,c=>Number.isFinite(c.cached)),
   visibleMs:times(rows.map(r=>r.visibleMs)),elapsedMs:times(rows.map(r=>r.elapsedMs)),reasons,
   failed:rows.filter(r=>!r.accepted&&!r.pending).map(r=>r.key),
   notFirst:rows.filter(r=>!r.first).map(r=>r.key)};
}
export async function evaluate(files,{ratings={},partial=false,blindAll=false}={}){
 const outputs=new Map(),blind=[],seen=new Set();
 let config;
 for(const file of files){
  const [run,...rows]=(await fs.readFile(file,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  const end=rows.pop();
  assert.equal(run.kind,'run');assert.equal(run.sampleHash,sampleHash);
  assert.equal(end.kind,'end');assert.equal(rows.length,end.count);
  assert.deepEqual(rows.map(row=>row.id),run.subset);
  assert([1,2,3].includes(run.round));
  const {source,subset,round,started,...settings}=run;
  config??=settings;assert.deepEqual(settings,config,'Cannot mix inference settings');
  const out=outputs.get(source)??new Map();outputs.set(source,out);
  for(const row of rows){
   const id=blindId(run,row),rating=ratings[id];
   if(rating!==undefined){
    assert(row.text&&typeof rating?.acceptable==='boolean'&&Array.isArray(rating.style)&&rating.style.every(s=>typeof s==='string'&&s.trim()),'Invalid rating');
    seen.add(id);
   }
   const item=blindSample(run,row,blindAll);
   if(item)blind.push(item);
   const r=classify(run,row,rating);
   assert(!out.has(r.key),'Duplicate run for '+r.key);
   out.set(r.key,r);
  }
 }
 assert.equal(seen.size,Object.keys(ratings).length,'Ratings must match the selected runs');
 const sources={};
 for(const [hash,out] of outputs){
  const rows=[...out.values()];
  if(!partial)assert.equal(rows.length,samples.dialogue.length*samples.policy.repetitions,'Incomplete sample set');
  const groups=Object.fromEntries([...new Set(rows.map(r=>r.group))].map(g=>[g,summary(rows.filter(r=>r.group===g))]));
  sources[hash]={total:summary(rows),groups};
 }
 blind.sort((a,b)=>a.id.localeCompare(b.id));
 return {report:{config,sources},blind};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const {values,positionals}=parseArgs({allowPositionals:true,options:{
   output:{type:'string'},blind:{type:'string'},'blind-all':{type:'boolean'},ratings:{type:'string'},partial:{type:'boolean'}}});
 assert(positionals.length&&values.output);
 const ratings=values.ratings?JSON.parse(await fs.readFile(values.ratings,'utf8')):{};
 const {report,blind}=await evaluate(positionals,{ratings,partial:values.partial,blindAll:values['blind-all']});
 if(values.blind)await fs.writeFile(values.blind,JSON.stringify(blind,null,2)+'\n',{flag:'wx'});
 await fs.writeFile(values.output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 for(const [src,{total:t}] of Object.entries(report.sources)){
   console.log(JSON.stringify({src,total:t.total,first:t.first,published:t.published,accepted:t.accepted,pending:t.pending,silent:t.silent}));
 }
}

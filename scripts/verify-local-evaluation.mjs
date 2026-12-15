// Tests only the local comparison harness. Never contact an installed model.
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {localServer,localTextMessages} from './local-inference.mjs';
import {classify,summary,blindSample} from './score-local-dialogue.mjs';
import {run as checkReview} from './verify-local-review.mjs';

let passed=0;
await assert.rejects(checkReview({digest:'unverified'}),/Invalid local weight digest/);passed++;
const run={round:1};
const good={id:'D001',text:'42',group:'daily',events:['assistant'],published:1,
  calls:[{kind:'draft',finish:'stop'},{kind:'review',finish:'stop'}],attempts:[{state:'completed'},{state:'completed'}],
  retryEvents:[],rejections:[],jobs:[],issues:[],elapsedMs:8,visibleMs:7,recovered:0};
const grade=(changes={},rating={acceptable:true,style:[]})=>classify(run,{...good,...changes},rating);
assert(grade().first&&grade().accepted);passed++;
assert(!grade({text:'42，我把算式放这儿了。'}).accepted);passed++;
assert(!grade({text:'下雨了，走吧。',id:'D017'}).accepted);passed++;
assert(grade({text:'下雨了——走吧。',id:'D017'}).accepted);passed++;
assert(!grade({retryEvents:['empty']}).first&&grade({retryEvents:['empty']}).accepted);passed++;
assert(!grade({rejections:[{kind:'foreground-tool-input-rejected'}]}).first);passed++;
assert(!grade({calls:[],attempts:[]}).first);passed++;
assert(!grade({published:2,events:['assistant','assistant'],issues:['duplicate']}).accepted);passed++;
const blind=blindSample(run,good);
assert.match(blind.id,/^[a-f0-9]{20}$/);assert.deepEqual(Object.keys(blind).sort(),['answer','expect','id','input']);passed++;
assert.notEqual(blindSample({...run,round:2},good).id,blind.id);passed++;
assert.equal(blindSample(run,{...good,id:'D091'}),undefined);
assert.match(blindSample(run,{...good,id:'D091'},true).input,/更正/);passed++;
assert(blindSample(run,{...good,id:'D071'},true).material.includes('三种配色'));passed++;
assert.equal(grade({id:'D031',group:'fact'}, {acceptable:false,style:[]}).style,null);passed++;
const noText={text:'',published:0,visibleMs:null,issues:['publication']};
const error=grade({...noText,events:['status']}),silent=grade({...noText,events:[]});
const pending=classify(run,good);
const result=summary([grade(),error,silent,pending]);
assert.equal(result.silent,1);assert.equal(result.explicitFailure,1);
assert.equal(result.pending,1);assert.equal(result.accepted,1);assert.equal(result.visibleMs.n,2);passed++;
const skipped=grade({id:'D051',group:'read',text:'H710',issues:['read-receipt']});
assert(skipped.cleanProtocol&&!skipped.first&&!skipped.accepted);passed++;
assert(!grade({id:'D071',group:'approval',text:'稍后给你预览。',issues:['preview']}).first);passed++;
assert(grade({id:'D092',group:'supplement',text:'远山',preempted:true,
 attempts:[{state:'cancelled',error:'USER_PREEMPTED'},{state:'completed'}]}).first);passed++;
assert.throws(()=>localServer({port:'12345/path',model:'test'}));passed++;
assert.throws(()=>localServer({port:'12345',model:'host:cloud'}));passed++;
assert.throws(()=>localTextMessages([{role:'user',content:[{type:'image'}]}]));passed++;

const fixture=http.createServer(async(req,res)=>{
  if(req.headers.authorization!=='Bearer only-local'){res.writeHead(403).end();return;}
  if(req.url==='/v1/models'){res.writeHead(200).end(JSON.stringify({data:[{id:'mock'}]}));return;}
  if(req.url!=='/v1/chat/completions'){res.writeHead(400).end();return;}
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);
  if(body.seed===12){res.writeHead(307,{location:'/v1/models'}).end();return;}
  res.writeHead(200,{'content-type':'text/event-stream'});
  const send=row=>res.write('data: '+JSON.stringify(row)+'\r\n\r\n');
  send({choices:[{delta:{reasoning_content:'sensitive-test'}}]});
  const bytes=Buffer.from('data: '+JSON.stringify({choices:[{delta:{content:'你好'}}]})+'\n\n');
  const cut=bytes.indexOf(Buffer.from('你'))+1;
  res.write(bytes.subarray(0,cut));res.write(bytes.subarray(cut));
  if(body.seed===9){res.end();return;}
  send({choices:[{finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:4,prompt_tokens_details:{cached_tokens:6}}});
  res.end('data: [DONE]\n\n');
});
fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
try{
  const config={port:String(fixture.address().port),model:'mock',token:'only-local'};
  const server=localServer(config);await server.verify();
  await assert.rejects(localServer({...config,token:undefined}).verify(),/403/);passed++;
  await assert.rejects(localServer({...config,model:'wrong'}).verify(),/advertised/);passed++;
  const collect=async seed=>{
    const stat={};let answer='';
    for await(const part of server.stream({messages:[{role:'user',content:'问候'}],seed},stat))answer+=part;
    return {answer,stat};
  };
  const response=await collect(7);assert.equal(response.answer,'你好');
  assert(!JSON.stringify(response).includes('sensitive-test'));assert.equal(response.stat.reasoningChars,14);
  assert.equal(response.stat.cached,6);assert.equal(response.stat.output,4);passed++;
  await assert.rejects(collect(9),/STREAM_INTERRUPTED/);passed++;
  await assert.rejects(collect(12),/fetch failed|redirect/i);passed++;
}finally{
  fixture.closeAllConnections();fixture.close();
}
console.log(JSON.stringify({suite:'local-evaluation',passed,failed:0,mode:'test transport and grading only'}));

// Run against the locally built Web package. Optional --task-log replays the
// executor response from a local export. Only a loopback model and IM adapter are used.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {chatResult} from '../plugins/become-human/learning.mjs';
import {publishedMessageParts} from '../plugins/become-human/reply-parts.mjs';
import {RemoteGateway} from '../plugins/become-human-web/remote.mjs';

const pkgDir=path.resolve(import.meta.dirname,'../plugins/become-human-web');
const cli=path.join(pkgDir,'node_modules/@deepseek-ai/dsh/lib/bin.js');
const {values}=parseArgs({options:{'task-log':{type:'string'}}});
const cases=[
  {label:'batched request',inputs:['请给我链接','好的'],text:'https://example.org/search?q=a%20b&lang=zh#结果'},
  {label:'location only',inputs:['我们在哪见？'],text:'位置：南门售票处旁边，五点见。'},
  {label:'quotation only',inputs:['通知怎么说的？'],text:'原文：周五停水，周六恢复。'},
  {label:'ordinary chat in two bubbles',inputs:['能分两句话吗？'],text:'可以呀。\n\n还有一件小事。'},
  {label:'identifiers',inputs:['刚才的结果呢？'],text:'已登记。\n任务编号：BH-204\nSHA-256: '+'0123456789abcdef'.repeat(4)},
  {label:'paths and commands',inputs:['导出到哪儿了？也给我操作方法。'],text:'  路径：D:\\导出 文件\\结果.md\n/home/me/output/report.txt\n位置：%DATA_ROOT%\\private\\settings.yml\n$PROJECT_HOME/sample.txt\n'+'$'+'{APP_ROOT}/settings.yml\ncurl https://example.org/tool -o tool\nrun()\n'},
  {label:'Markdown and footnotes',inputs:['不要文件路径，请给我链接。'],text:'打开[说明](https://example.org/wiki/a_(b))。参见原文[^1]。\n[^1]: https://example.org/help?x=1&y=2#part'},
];
if(values['task-log']){
  const log=JSON.parse((await fs.readFile(values['task-log'],'utf8')).replace(/^\uFEFF/u,''));
  const call=log.calls.findLast(item=>item.request?.lane==='executor'&&item.responseRecorded);
  assert.equal(log.kind,'chat');assert.ok(call);
  const context=call.messages.flatMap(message=>message.content).map(block=>{try{return JSON.parse(block.text);}catch{return null;}}).find(value=>Array.isArray(value?.eligibleOwnerSourceIds));
  const text=chatResult(call.response,context.eligibleOwnerSourceIds);
  assert.equal(text,JSON.parse(call.response).text);
  cases.unshift({label:'exported autonomous reply',inputs:['告诉我地址呀'],text});
}
cases.push({label:'scheduled reply with no owner input',scheduled:true,inputs:[],text:'  文件位置：D:\\导出 文件\\结果.md\nhttps://example.org/export?format=text#done\nrun()\n'});
const tmp=await fs.realpath(os.tmpdir()),home=await fs.mkdtemp(path.join(tmp,'bh-publication-'));
const profile=path.join(home,'profiles/web'),link=path.join(profile,'node_modules/dsh-become-human-web');
const key=randomUUID(),provider='publication-fixture',model='fixture',sent=[];
let active,host,exit,im,db,linked=false,scheduledReviews=0;
const server=http.createServer(async(req,res)=>{
  try{
    assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer '+key);
    let raw='';for await(const chunk of req)raw+=chunk;
    const request=JSON.parse(raw);assert.equal(request.model,model);assert.ok(active);
    const packets=request.messages.map(({content})=>{try{return JSON.parse(content);}catch{return null;}});
    const review=packets.find(v=>Array.isArray(v?.replyUnits));
    const contact=packets.find(v=>typeof v?.draft==='string'&&Array.isArray(v?.receipts));
    let content;
    if(contact){assert(active.scheduled);assert.equal(contact.draft,active.text);const receipt=contact.receipts.find(r=>r.kind==='owner-schedule'&&r.text.includes(active.text.trim()));assert(receipt,'Owner schedule must contain the supplied fixture text');scheduledReviews++;content=JSON.stringify({decision:'grounded',receiptIds:[receipt.id],closing:'standalone'});}
    else content=active.scheduled?active.text:JSON.stringify(review?{unitChecks:review.replyUnits.map(({id})=>({id,purpose:'answer',basis:'对应本轮验收请求。'})),assessment:'包含请求的内容。',decision:'accept',issues:[]}:{reply:active.text});
    const base={id:randomUUID(),created:Math.floor(Date.now()/1000),model},usage={prompt_tokens:18,completion_tokens:9,total_tokens:27};
    if(!request.stream){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}],usage}));return;}
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const choices of [[{index:0,delta:{role:'assistant',content},finish_reason:null}],[{index:0,delta:{},finish_reason:'stop'}],[]]){
      res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices,...(!choices.length?{usage}:{})})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  }catch(error){console.error('Unexpected loopback model call:',error.name,error.message.slice(0,500));res.writeHead(400);res.end();}
});
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;}
async function until(fn,label,ms=45000){
  const end=Date.now()+ms;
  while(Date.now()<end){if(host?.exitCode!=null)throw Error('Isolated DSH exited '+host.exitCode);const value=await fn();if(value)return value;await wait(150);}
  throw Error('Timed out waiting for '+label);
}
async function login(file){
  const info=await until(()=>fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null),'isolated login file');
  const url=new URL(info.url);assert.equal(url.hostname,'127.0.0.1');url.pathname='/';
  const resp=await fetch(url,{redirect:'manual'});assert.equal(resp.status,303);
  return {origin:url.origin,cookie:resp.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')};
}
const exact=(actual,expected,where)=>assert.ok(actual===expected,where+' changed the published text ('+(actual?.length??'missing')+' vs '+expected.length+')');
try{
  const baseURL=(await listen(server))+'/v1';
  await fs.mkdir(path.dirname(link),{recursive:true});
  await fs.symlink(pkgDir,link,process.platform==='win32'?'junction':'dir');linked=true;
  const {name,version}=JSON.parse(await fs.readFile(path.join(pkgDir,'package.json'),'utf8'));
  await fs.writeFile(path.join(profile,'package.json'),JSON.stringify({name:'publication-test',private:true,type:'module',dependencies:{[name]:version},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name]}}}));
  const patch=[{id:'llm-pi-ai',config:{providers:{[provider]:{api:'openai-completions',baseURL,apiKeyEnv:'BH_REPLY_TEST_KEY',models:[{id:model,name:model}]}}}},{id:'agent-default-model',config:{provider,model}},...['hmr','session-title-llm','desktop-product-telemetry','product-analytics','session-telemetry-otel','session-log-deepseek','session-log-download','plugin-package-inventory-deepseek','ui-settings-account'].map(id=>({id,disabled:true}))];
  await fs.writeFile(path.join(profile,'cordis.patch.yml'),JSON.stringify(patch));await fs.writeFile(path.join(profile,'cordis.yml'),'[]\n');
  const probe=net.createServer(),port=new URL(await listen(probe)).port;await new Promise(resolve=>probe.close(resolve));
  const boot="process.on('message',m=>{if(m==='shutdown')process.emit('SIGINT')});const cli=await import(process.argv[1]);process.argv=[process.execPath,'dsh','--profile','web','--no-open','--port',process.argv[2]];await cli.runCli()";
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:APPDATA|LOCALAPPDATA|USERPROFILE|HOME|TEMP|TMP|PATH|PATHEXT|SystemRoot|SystemDrive|ComSpec|WINDIR|ProgramData|ProgramFiles(?:\(x86\))?|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(k)));
  host=spawn(process.execPath,['--input-type=module','-e',boot,pathToFileURL(cli).href,port],{cwd:profile,env:{...env,DSH_HOME:home,CI:'true',DSH_TELEMETRY_ENABLED:'false',BH_REPLY_TEST_KEY:key},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});exit=once(host,'exit');
  const manager=path.join(home,'become-human-manager'),web=await login(path.join(manager,'launch.json'));
  const rpc=async(method,payload)=>{
    const response=await fetch(web.origin+'/api/become-human-native',{method:'POST',headers:{cookie:web.cookie,origin:web.origin,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method:'become-human-native',payload:{method,payload}}),signal:AbortSignal.timeout(45000)});
    const {result}=await response.json();assert.ok(result?.ok,'Web RPC '+(payload.kind??payload.op)+' '+result?.error?.code);return result.value;
  };
  const first=await rpc('read',{kind:'state'});assert.ok(first.setup.required);
  await rpc('control',{op:'setup-complete',requestId:randomUUID(),expectedRevision:first.setup.revision,provider,model,ownerName:'',personaPreset:'zhiqiu',budgetPreset:'high',timeZone:'Asia/Shanghai',startAutonomy:false});
  const chat=()=>rpc('read',{kind:'chat-state'}),s=await chat(),sessionId=s.sessionId;assert.ok(sessionId);
  const control=(op,extra={})=>rpc('control',{op,sessionId,...extra});
  const runtimeRoot=path.join(manager,'runtime-home/become-human'),worker=await login(path.join(runtimeRoot,'launch.json'));
  const events=async after=>(await fetch(worker.origin+'/api/become-human/events?after='+after,{headers:{cookie:worker.cookie}})).json();
  db=new DatabaseSync(path.join(runtimeRoot,'control.sqlite'),{readOnly:true});
  im=new RemoteGateway(':memory:',{state:chat,events},{seal:v=>v,unseal:v=>v});
  im.register('capture',{validate:async()=>{},verify:async()=>({privateOwner:true}),send:async(_config,body)=>{sent.push(body);return {sent:true};}});
  await im.save({id:'test-im',kind:'capture',config:{}});await im.enable('test-im',true);
  for(const sample of cases){
    active=sample;
    if((await chat()).desired!=='paused')await control('pause');
    const before=(await chat()).latestSeq;
    if(sample.scheduled){
      await control('autonomy-configure',{settings:{enabled:true,quotaEnabled:false,quietStart:0,quietEnd:0,proactiveEnabled:false,learningEnabled:false}});
      await control('autonomy-resume');
      await control('schedule-create',{requestId:randomUUID(),title:'Publication test',prompt:'这是隔离验收样例，原样输出以下提供文本，不声称真实创建了文件：\n'+sample.text,rule:{kind:'after',seconds:1},mode:'prompt',latePolicy:'latest'});
      await wait(1200);
    }
    for(const text of sample.inputs)await control('message',{requestId:randomUUID(),text});
    if((await chat()).desired==='paused')await control('once');
    const row=await until(async()=> (await chat()).messages.find(v=>v.seq>before&&v.kind==='assistant'),sample.label);
    if(sample.scheduled)assert.equal(scheduledReviews,1,'Scheduled publication must pass its actual grounding-review protocol exactly once');
    const stored=db.prepare("SELECT text FROM outbox WHERE agent=? AND seq=? AND kind='assistant'").get(sessionId,row.seq);
    exact(stored?.text,sample.text,'SQLite');exact(row.text,sample.text,'Web');exact(row.displayText,sample.text,'Web display');
    const parts=publishedMessageParts(row);assert.deepEqual(parts,row.bubbleParts);
    if(parts.length===1)exact(parts[0],sample.text,'Web bubble');else exact(parts.join('').replace(/\s/gu,''),sample.text.replace(/\s/gu,''),'bubbles');
    const feed=(await events(before)).events,entry=feed.find(v=>v.seq===row.seq);exact(entry.text,sample.text,'IM feed');assert.deepEqual(entry.presentation.parts,parts);
    assert.equal(entry.replyToRequests.length,sample.inputs.length,'all inputs admitted in one turn');
    const offset=sent.length;await until(async()=>{await im.tick();return im.db.prepare("SELECT state FROM delivery WHERE channel=? AND session=? AND seq=?").get('test-im',sessionId,row.seq)?.state==='sent';},'local IM delivery');
    const delivered=sent.slice(offset).filter(text=>!text.startsWith('[我 · ')).map(text=>text.replace(/^\[助手\] /u,''));
    assert.deepEqual(delivered,parts);await im.tick();assert.equal(sent.length,offset+sample.inputs.length+parts.length,'unexpected duplicate');
    console.log('PASS '+sample.label+' ('+row.text.length+' chars, '+parts.length+' bubbles)');
  }
  const legacy={kind:'assistant',text:cases[0].text,displayText:'',bubbleParts:['']};
  exact(publishedMessageParts(legacy)[0],legacy.text,'mixed-version Web');
}finally{
  db?.close();await im?.close();
  if(host?.connected)host.send('shutdown');
  if(exit&&host.exitCode===null&&host.signalCode===null){
    if(!await Promise.race([exit.then(()=>true),wait(10000,false,{ref:false})])){host.kill();await exit;}
  }
  server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));
  if(linked)await fs.unlink(link);
  assert.equal(path.dirname(await fs.realpath(home)),tmp);await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}

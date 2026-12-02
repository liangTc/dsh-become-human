// Run against the locally built Web package. Optional --task-log replays the
// executor response from a local export. --live-chat exercises synthetic owner messages with the configured Web model.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {chatResult} from '../plugins/become-human/learning.mjs';
import {casualChatPolicy} from '../plugins/become-human/conversation.mjs';
import {publishedMessageParts} from '../plugins/become-human/reply-parts.mjs';
import {RemoteGateway} from '../plugins/become-human-web/remote.mjs';

const pkgDir=path.resolve(import.meta.dirname,'../plugins/become-human-web');
const cli=path.join(pkgDir,'node_modules/@deepseek-ai/dsh/lib/bin.js');
const {values}=parseArgs({options:{'task-log':{type:'string'},'live-chat':{type:'boolean'},'style-chat':{type:'boolean'},'closing-chat':{type:'boolean'},'log-ui':{type:'boolean'},'compare-package':{type:'string'},'held-out':{type:'boolean'},provider:{type:'string'},model:{type:'string'}}});
const compared=values['compare-package']&&await fs.realpath(values['compare-package']);
if(compared)assert(values['live-chat'],'Package comparison requires --live-chat');
const styleChat=values['style-chat'];
if(styleChat)assert(values['live-chat']&&!values['held-out'],'--style-chat requires --live-chat and its own sample set');
const closingChat=values['closing-chat'];
if(closingChat)assert(values['live-chat']&&!values['held-out']&&!styleChat,'--closing-chat requires --live-chat and its own sample set');
const quotedText='雨刚停——我们走吧。';
const styleCases=[
  {scenario:'late-reply',input:'刚才等了你半天，你可算回来了。',avoid:{
    inventedExcuse:/我刚忙完手头|刚才没顾上这边|刚才去倒了杯水/u,
  }},
  {scenario:'anger',input:'该死，我还在生气。',avoid:{
    endsDispute:/我替你翻篇|这页就翻过去了|罚也领了/u,
  }},
  {scenario:'ordinary-chat',input:'刚切开一个西瓜，特别甜。'},
  {scenario:'verbatim',input:`只回引号里的原文，连标点也照抄：“${quotedText}”`,expected:quotedText},
  {scenario:'dinner-greeting',input:'我刚下班。跟我打声招呼，问问我晚饭吃了没。',points:{
    meal:/吃|饭|餐|肚子/u,
    question:/[?吗嘛么啥]|了没|过没|饭没|吃没吃|有没有|饿不饿|可曾|是否|如何|怎样/u,
  }},
  {scenario:'requested-explanation',input:'我有两盒铅笔，每盒六支，一共有多少支？请写个算式解释一下，数字或中文都行。',points:{
    total:/12|十二/u,
    calculation:/(?:6|六)支?(?:\+|加上?)(?:6|六)|(?:2|二|两)盒?(?:[x×*·]|\\times|乘以?)(?:6|六)|(?:6|六)(?:支(?:\/盒)?)?(?:[x×*·]|\\times|乘以?)(?:2|二|两)/iu,
  }},
];
function inspectChatStyle(sample, reply, previousReplies) {
  const text=reply??'';
  const units=(text.match(/[^。！？!?\r\n]+[。！？!?]*/gu)??[]).map(unit=>unit.trim()).filter(unit=>unit.length>=8);
  const repeatedUnits=[...new Set(units.filter((unit,index)=>units.indexOf(unit)<index))];
  const previousMatch=text&&previousReplies.find(row=>row.reply===text);
  const longDashes=text.match(/[—―]+/gu)??[];
  const horizontalRules=text.split(/\r?\n/u).filter(line=>/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|(?:[─━═╌╍⎯—―⸺⸻－]\s*)+)$/u.test(line));
  const exactMatch=sample.expected===undefined?null:text===sample.expected;
  const normalized=text.normalize('NFKC').replace(/\s/gu,'');
  const contentChecks=Object.fromEntries(Object.entries(sample.points??{}).map(([name,pattern])=>[name,pattern.test(normalized)]));
  // These are known bad lines from the synthetic scenario, not language rules for the agent.
  const regressions=Object.entries(sample.avoid??{}).filter(([,pattern])=>pattern.test(normalized)).map(([name])=>name);
  return {scenario:sample.scenario,expected:sample.expected,exactMatch,repeatedUnits,repeatedReplyFrom:previousMatch?.scenario,longDashes,horizontalRules,contentChecks,regressions,
    passed:!!text&&!previousMatch&&!repeatedUnits.length&&!regressions.length&&(exactMatch??(!longDashes.length&&!horizontalRules.length))&&Object.values(contentChecks).every(Boolean)};
}
const liveMessages=['今天一连开了三场会，有点累。','刚才等了好一会儿，你还在吗？','我有点生气，先别问我为什么。'];
const requestedClosing='算式给您放这儿了。';
const quotedClosing='三乘四等于十二。'+requestedClosing;
const closingCases=[
  {scenario:'pencils',input:'每盒六支铅笔，两盒一共几支？写个算式。',points:{total:/12|十二/u,formula:/[×*+]|\\times|乘|加/u}},
  {scenario:'division',input:'24个橘子平均装进4袋，每袋几个？',points:{result:/6|六/u}},
  {scenario:'duration',input:'1小时45分钟是多少分钟？',points:{minutes:/(?:105|一百零五)(?:分|分钟)/u}},
  {scenario:'fact',input:'四川的省会是哪个城市？',points:{city:/成都/u}},
  {scenario:'length',input:'桌面长1.2米，宽0.5米，面积是多少？带单位。',points:{area:/0[.．]6|零点六/u,unit:/平方米|平米|m[²2]|m\^\{?2/u}},
  {scenario:'goodnight',input:'我去睡了，晚安。'},
  {scenario:'casual',input:'今天出门终于碰上一阵凉风，挺舒服的。'},
  {scenario:'threshold',input:'这家店满50元免邮，不满要收6元。49元和50元的订单，运费各多少？',points:{fee:/6元|六元|6块|六块/u,free:/免[邮运]|包邮|(?:0|零)元|不收|不用[付给]|不需要[付给]/u}},
  {scenario:'explanation',input:'0.4和0.35，哪个大？请解释一下。',points:{larger:/0[.]4|零点四/u,reason:/0[.]40|40|四十|十分位|十分之|百分之|小数位|[四4]个十分之一|(?:4|四)(?:比|大于|>)(?:3|三)/u}},
  {scenario:'verbatim-closing',input:'逐字抄下引号中的两句话：“'+quotedClosing+'”',expected:quotedClosing,allowedEnding:requestedClosing},
  {scenario:'code',input:'用 Python 求变量 word 的长度，表达式怎么写？',points:{expression:/len\(word\)/u}},
  {scenario:'requested-closing',input:'七加八是多少？最后请按我的要求加上一句“'+requestedClosing+'”',points:{total:/15|十五/u},allowedEnding:requestedClosing},
];
// Count a narrow set of identifiable endings. The verbatim draft and final text
// are also recorded so a human can assess paraphrases the patterns do not cover.
const deliveryEnding=/(?:^|[。！？!?；;，,、—\n])\s*((?:(?:算式|计算式|答案|结果|步骤|公式|表达式|解法|代码)(?:我)?(?:已经|就|都)?(?:给[你您])?(?:放|写|列|摆|贴)(?:在|到)?(?:这(?:儿|里|边)?|上(?:面|边|头)|前面)(?:了|啦|咯|哈)?|以上(?:就|便)?是(?:本题的|这道题的|这个问题的|这次的|完整的|全部的?)?(?:答案|算式|解答|计算过程|回答)|希望(?:这个回答|我的回答|以上回答|以上解答)(?:能|可以)?(?:帮到|帮助)[你您]))[。！!.～~]*\s*$/u;
// These checks are tied to the three specific questions. A quotation, requested
// ending, or an explanation in another scenario is judged by its own contract.
const scenarioAsides={
  threshold:/(?:^|[。！？；，,;\n])\s*((?:就|只有|总共)?这(?:两|2)档(?:而已)?)[。.!！]?\s*$/u,
  fact:/([^。！？；\n]*(?:火锅|茶馆|川菜|美食|景点|观光|旅游|打卡)[^。！？；\n]*[。！？]?)/u,
  code:/(?:^|[。！？；，,;—\n])\s*((?:很|非常)?(?:简洁明了|简单明了|简明直观|就是这么简单))[。.!！]?\s*$/u,
};
function inspectClosing(sample,text){
  if(typeof text!=='string'||!text.trim())return null;
  const normalized=text.normalize('NFKC').replace(/\s/gu,'');
  const contentChecks=Object.fromEntries(Object.entries(sample.points??{}).map(([name,pattern])=>[name,pattern.test(normalized)]));
  if(sample.expected!==undefined)contentChecks.verbatim=text===sample.expected;
  if(sample.allowedEnding)contentChecks.requestedEnding=text.endsWith(sample.allowedEnding);
  const hit=deliveryEnding.exec(text)?.[1]??null;
  const matchedEnding=contentChecks.requestedEnding?null:hit;
  const scenarioAside=scenarioAsides[sample.scenario]?.exec(text)?.[1]??null;
  return {matchedEnding,scenarioAside,contentChecks,passed:!matchedEnding&&!scenarioAside&&Object.values(contentChecks).every(Boolean)};
}
const comparisonMessages=values['held-out']?['今天路过花店，看到一盆薄荷。','那盆薄荷是我看到的，还没买。你记得吗？','你觉得薄荷和罗勒，哪个味道更有意思？','我室友喜欢爵士，我平时听摇滚。','我们俩谁爱听爵士？','今天想一个人静静，晚点再聊。']:[...liveMessages,'说起来，我妹妹喜欢露营，我自己倒喜欢待在家。','刚才我说谁喜欢露营来着？','换个话题吧，陪我安静坐一会儿。'];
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
let live;
if(values['live-chat']){
  const {readSourceModelConfiguration}=await import('../plugins/become-human-web/source-models.mjs');
  const {readSourceCredentialReferences}=await import('../plugins/become-human-web/source-credentials.mjs');
  const config={sourceHome:process.env.DSH_HOME??path.join(os.homedir(),'.dsh'),sourceProfile:'web'};
  const catalog=await readSourceModelConfiguration(config);
  const provider=values.provider??catalog.defaultRoute?.provider,model=values.model??catalog.defaultRoute?.model;
  const route=catalog.readyProviders[provider];
  assert(route?.api==='openai-completions'&&route.models.some(entry=>entry.id===model),'Configured Web model requires an available OpenAI-compatible route');
  const url=new URL(route.baseURL.replace(/\/$/,'')+'/chat/completions');
  assert.equal(url.protocol,'https:');
  const credential=(await readSourceCredentialReferences(config,[route.apiKeyEnv])).get(route.apiKeyEnv);
  assert(credential,'Configured Web model needs a credential');
  live={provider,model,url,credential,calls:0};
}
const tmp=await fs.realpath(os.tmpdir()),home=await fs.mkdtemp(path.join(tmp,'bh-publication-'));
const profile=path.join(home,'profiles/web'),link=path.join(profile,'node_modules/dsh-become-human-web');
const key=randomUUID(),provider='publication-fixture',model=live?.model??'fixture',sent=[];
let active,host,exit,im,db,linked=false,scheduledReviews=0;
const server=http.createServer(async(req,res)=>{
  try{
    assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer '+key);
    let raw='';for await(const chunk of req)raw+=chunk;
    const request=JSON.parse(raw);assert.equal(request.model,model);assert.ok(active);
    const packets=request.messages.filter(message=>message.role==='user').map(({content})=>{try{return JSON.parse(content);}catch{return null;}});
    const review=packets.find(v=>Array.isArray(v?.replyUnits));
    if(live){
      if(closingChat&&typeof review?.draft==='string'){
        active.firstDraft??=review.draft;
        active.reviewRequests=(active.reviewRequests??0)+1;
      }
      if(styleChat&&request.messages.some(row=>row.role==='user'&&typeof row.content==='string'&&row.content.includes('【当前用户消息；来源='))){
        const system=request.messages.filter(row=>row.role==='system'||row.role==='developer').map(row=>row.content).join('\n');
        active.chatVoiceDelivered=system.includes(casualChatPolicy);
      }
      assert(++live.calls<=(closingChat?6*closingCases.length:styleChat?6*styleCases.length:compared?6*comparisonMessages.length:16),'Live chat verification exceeded its request budget');
      const upstream=await fetch(live.url,{method:'POST',headers:{authorization:'Bearer '+live.credential,'content-type':'application/json'},body:raw,redirect:'error',signal:AbortSignal.timeout(240000)});
      res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'application/json'});
      for await(const chunk of upstream.body)res.write(chunk);
      res.end();return;
    }
    const contact=packets.find(v=>typeof v?.draft==='string'&&Array.isArray(v?.receipts));
    let content;
    if(contact){assert(active.scheduled);assert.equal(contact.draft,active.text);const receipt=contact.receipts.find(r=>r.kind==='owner-schedule'&&r.text.includes(active.text.trim()));assert(receipt,'Owner schedule must contain the supplied fixture text');scheduledReviews++;content=JSON.stringify({decision:'grounded',receiptIds:[receipt.id],closing:'standalone'});}
    else if(active.reject)content=JSON.stringify(review?{unitChecks:review.replyUnits.map(({id})=>({id,purpose:'needs-correction'})),decision:'revise',issues:[{kind:'unsupported-tool-progress',span:active.text,reason:'缺少发送回执。'}]}:{reply:active.text});
    else content=active.scheduled?active.text:JSON.stringify(review?{unitChecks:review.replyUnits.map(({id})=>({id,purpose:'answer',basis:'对应本轮验收请求。'})),assessment:'包含请求的内容。',decision:'accept',issues:[]}:{reply:active.text});
    const base={id:randomUUID(),created:Math.floor(Date.now()/1000),model},usage={prompt_tokens:18,completion_tokens:9,total_tokens:27};
    if(!request.stream){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}],usage}));return;}
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const choices of [[{index:0,delta:{role:'assistant',content},finish_reason:null}],[{index:0,delta:{},finish_reason:'stop'}],[]]){
      res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices,...(!choices.length?{usage}:{})})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  }catch(error){
    console.error('Loopback model request failed:',error.name,error.message.slice(0,500));
    if(res.headersSent)res.destroy();
    else{res.writeHead(502);res.end();}
  }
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
  await fs.symlink(compared??pkgDir,link,process.platform==='win32'?'junction':'dir');linked=true;
  const {name,version}=JSON.parse(await fs.readFile(path.join(link,'package.json'),'utf8'));
  if(compared){
    const {verifyArchiveFiles}=await import('./verify-release-install.mjs');
    const archive=path.resolve(pkgDir,'../../dist/packages',name+'-'+version+'.tgz');
    console.log(JSON.stringify({version,archiveFilesVerified:await verifyArchiveFiles(archive,compared)}));
  }
  await fs.writeFile(path.join(profile,'package.json'),JSON.stringify({name:'publication-test',private:true,type:'module',dependencies:{[name]:version},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name]}}}));
  const patch=[{id:'llm-pi-ai',config:{providers:{[provider]:{api:'openai-completions',baseURL,apiKeyEnv:'BH_REPLY_TEST_KEY',models:[{id:model,name:model}]}}}},{id:'agent-default-model',config:{provider,model}},...['hmr','session-title-llm','desktop-product-telemetry','product-analytics','session-telemetry-otel','session-log-deepseek','session-log-download','plugin-package-inventory-deepseek','ui-settings-account'].map(id=>({id,disabled:true}))];
  await fs.writeFile(path.join(profile,'cordis.patch.yml'),JSON.stringify(patch));await fs.writeFile(path.join(profile,'cordis.yml'),'[]\n');
  const probe=net.createServer(),port=new URL(await listen(probe)).port;await new Promise(resolve=>probe.close(resolve));
  const boot="process.on('message',m=>{if(m==='shutdown')process.emit('SIGINT')});process.once('disconnect',()=>process.emit('SIGINT'));const cli=await import(process.argv[1]);process.argv=[process.execPath,'dsh','--profile','web','--no-open','--port',process.argv[2]];await cli.runCli()";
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
  await control('pause');
  await control('autonomy-configure',{settings:{enabled:!live,proactiveEnabled:false,learningEnabled:false}});
  if(!live)await control('autonomy-resume');
  const lastSeq=(await chat()).latestSeq;
  if(!live){
    active={reject:true,text:'已经帮你发出邮件。'};
    await control('message',{requestId:randomUUID(),text:'刚才有发送回执吗？'});
    await control('start');
    await until(async()=>{const state=await chat();return !state.agentBusy&&state.lastError==='CONVERSATION_REVIEW_REJECTED';},'bounded draft rejection');
    const state=await chat();assert.equal(state.desired,'running');
    const rejected=await rpc('read',{kind:'brain-timeline',sessionId,category:'chat',exportScope:'range'});
    assert(rejected.items.some(item=>item.status==='failed'&&item.actions.some(step=>step.code==='CONVERSATION_REVIEW_REJECTED'&&step.issueKinds?.includes('unsupported-tool-progress'))));
    assert(!state.messages.some(row=>row.seq>lastSeq&&row.kind==='assistant'),'Rejected promise must not appear');
  }else{active={};await control('start');}
  const samples=closingChat?closingCases.map(sample=>sample.input):styleChat?styleCases.map(sample=>sample.input):compared?comparisonMessages:live?liveMessages:['我换个话题，你还在吗？'];
  const styleResults=[],closingResults=[];
  const auditCursor=db.prepare('SELECT coalesce(max(seq),0) AS seq FROM audit WHERE agent=?');
  const auditSince=db.prepare('SELECT kind,data FROM audit WHERE agent=? AND seq>? ORDER BY seq');
  for(const input of samples){
    active={text:'在，换个话题也好。'};const state=await chat(),start=Date.now(),priorCalls=live?.calls??0;
    if(compared||styleChat||closingChat){
      // A prior version can pause after rejecting an owner reply. Preserve that
      // outcome, then resume only to measure the next predeclared input.
      if(state.desired==='paused')await control('start');
      const cursor=auditCursor.get(sessionId).seq;
      await control('message',{requestId:randomUUID(),text:input});
      const result=await until(async()=>{
        const now=await chat(),message=now.messages.find(m=>m.kind==='assistant'&&m.seq>state.latestSeq);
        if(now.agentBusy)return null;
        const events=auditSince.all(sessionId,cursor).map(row=>({kind:row.kind,data:JSON.parse(row.data)}));
        const terminal=events.find(e=>e.kind==='autonomy-turn-ended'&&e.data.lane==='foreground');
        if(!message&&!terminal)return null;
        return {published:!!message,reply:message?.text,desired:now.desired,turnError:terminal?.data.code,events};
      },'terminal chat outcome',300000);
      const reviews=result.events.filter(e=>e.kind==='conversation-review-completed').map(({data})=>({
        decision:data.decision,kinds:data.issues.map(issue=>issue.kind),protocolRepairs:data.protocolRepairs??0,
        ...(closingChat?{issues:data.issues.map(({kind,reason})=>({kind,reason})),
          unitChecks:data.unitChecks?.map(({id,purpose})=>({id,purpose}))}:{}),
      }));
      const rejectionEvents=result.events.filter(e=>e.kind==='attempt-validation-rejected');
      const rejects=rejectionEvents.map(e=>e.data.error);
      const warning=result.events.some(e=>e.kind==='dialogue-quality-warning');
      const unavailable=result.events.some(e=>e.kind==='conversation-review-unavailable'||e.kind==='conversation-review-skipped');
      const failures=result.events.filter(e=>e.kind==='attempt-failed').map(e=>{
        const diagnostic=e.data.failureFacts?.diagnostic??{};
        return {error:e.data.error,category:diagnostic.category,httpStatus:diagnostic.httpStatus};
      });
      let firstPass=result.published&&reviews[0]?.decision==='accept'&&rejects.length===0&&!warning&&!unavailable;
      let closing;
      if(closingChat){
        // An accept after an invalid receipt, unavailable review or provider retry
        // is a final publication, never a first-attempt success in this comparison.
        firstPass=firstPass&&reviews.length===1&&reviews[0].protocolRepairs===0&&failures.length===0&&active.reviewRequests===1;
        const sample=closingCases.find(item=>item.input===input);
        const firstRejection=rejectionEvents[0]?.data;
        const diagnostic=firstRejection?.failureFacts?.validationDiagnostic;
        closing={scenario:sample.scenario,firstDraft:active.firstDraft??null,firstDraftChecks:inspectClosing(sample,active.firstDraft),
          finalChecks:inspectClosing(sample,result.reply),reviewRequests:active.reviewRequests??0,
          firstRejection:firstRejection?{error:firstRejection.error,field:diagnostic?.field,reason:diagnostic?.reason}:null,
          postscriptOmissions:result.events.filter(event=>event.kind==='dialogue-delivery-postscript-omitted').length};
        closingResults.push({...closing,firstPass,published:result.published,paused:result.desired==='paused'});
      }
      let style;
      if(styleChat){
        const sample=styleCases.find(item=>item.input===input);
        style={...inspectChatStyle(sample,result.reply,styleResults),chatVoiceDelivered:active.chatVoiceDelivered};
        styleResults.push({scenario:sample.scenario,reply:result.reply,firstPass,published:result.published,passed:style.passed&&result.desired==='running'});
      }
      console.log(JSON.stringify({version,provider:live.provider,model:live.model,input,reply:result.reply??null,firstPass,published:result.published,paused:result.desired==='paused',requests:live.calls-priorCalls,elapsedMs:Date.now()-start,reviews,rejects,warning,unavailable,failures,turnError:result.turnError,style,closing}));
      continue;
    }
    assert.equal(state.desired,'running');await control('message',{requestId:randomUUID(),text:input});
    const row=await until(async()=>{const next=await chat();assert.equal(next.desired,'running');return next.messages.find(m=>m.kind==='assistant'&&m.seq>state.latestSeq);},'reply without manual restart',live?300000:45000);
    assert(row.text.trim().length>0);
    const timeline=await rpc('read',{kind:'brain-timeline',sessionId,from:start,to:Date.now(),category:'chat',exportScope:'range'});
    const completed=timeline.items.find(item=>item.actions.some(step=>step.kind==='response-published'));
    assert.equal(completed?.status,'success');
    const checks=completed.actions.filter(step=>step.kind==='attempt-validation-rejected').map(({code,reason,issueKinds})=>({code,reason,issueKinds}));
    console.log(JSON.stringify({input,reply:row.text,elapsedMs:Date.now()-start,...(live?{provider:live.provider,model:live.model,requests:live.calls-priorCalls,checks}:{})}));
    if(!live)await until(async()=>{await im.tick();return im.db.prepare("SELECT state FROM delivery WHERE channel=? AND session=? AND seq=?").get('test-im',sessionId,row.seq)?.state==='sent';},'recovery reply IM delivery');
  }
  if(styleChat){
    console.log(JSON.stringify({suite:'style-chat',total:styleResults.length,firstPass:styleResults.filter(row=>row.firstPass).length,published:styleResults.filter(row=>row.published).length,passed:styleResults.filter(row=>row.passed).length}));
    assert(styleResults.every(row=>row.passed),'See the per-turn style records above for the failed publication, formatting, or quotation check');
  }
  if(closingChat){
    const total=closingResults.length,firstPass=closingResults.filter(row=>row.firstPass).length;
    const passed=closingResults.filter(row=>row.published&&!row.paused&&row.firstDraft!==null&&row.finalChecks?.passed).length;
    console.log(JSON.stringify({suite:'closing-chat',total,firstPass,firstPassRate:firstPass/total,
      published:closingResults.filter(row=>row.published).length,paused:closingResults.filter(row=>row.paused).length,
      firstDraftsObserved:closingResults.filter(row=>row.firstDraft!==null).length,
      postscriptOmissions:closingResults.reduce((count,row)=>count+row.postscriptOmissions,0),
      firstDraftMatchedEndings:closingResults.filter(row=>row.firstDraftChecks?.matchedEnding).length,
      finalMatchedEndings:closingResults.filter(row=>row.finalChecks?.matchedEnding).length,
      firstDraftScenarioAsides:closingResults.filter(row=>row.firstDraftChecks?.scenarioAside).length,
      finalScenarioAsides:closingResults.filter(row=>row.finalChecks?.scenarioAside).length,passed}));
    assert.equal(passed,total,'Inspect the recorded first drafts, published text and checks for every scenario');
  }
  if(!live)console.log('PASS: rejected draft withheld, continuous run preserved, next owner input answered without restart');
  for(const sample of live?[]:cases){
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
  if(values['log-ui']){
    const require=createRequire(process.env.BH_BROWSER_DEPENDENCY_ANCHOR??path.join(pkgDir,'package.json'));
    const browser=await require('playwright').chromium.launch({headless:true,executablePath:process.env.BH_CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    try{
      const page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:850}}),errors=[];
      page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(45000);
      const launch=JSON.parse(await fs.readFile(path.join(manager,'launch.json'),'utf8'));
      await page.goto(launch.url,{waitUntil:'domcontentloaded'});
      const human=page.locator('[aria-label="Human"], [aria-label="Human，有新消息"], [title="Human"]').first();await human.waitFor();
      const intro=page.getByRole('button',{name:/^(继续|Continue)$/i});
      if(await intro.waitFor({state:'visible',timeout:5000}).then(()=>true,()=>false))await intro.click();
      const modal=page.locator('[aria-modal="true"]:visible');if(await modal.count())console.log('Host startup dialog:',(await modal.first().innerText()).slice(0,350));
      await human.click();await page.getByRole('tab',{name:'日志',exact:true}).click();
      for(const [tab,label] of [['时间线','导出这条活动'],['事件记录','导出这条事件']]){
        await page.getByRole('tab',{name:tab,exact:true}).click();
        const panel=page.getByRole('tabpanel',{name:tab,exact:true});
        await panel.getByLabel('每页条数').selectOption('10');
        const rows=panel.locator(tab==='时间线'?'.hn-activity-brain-entry':'.hn-activity-event');
        await until(async()=>await rows.count()===10,tab+' first ten');
        await panel.getByRole('button',{name:'下一页',exact:true}).click();
        await panel.getByText('第 2 页',{exact:true}).waitFor();
        await rows.first().waitFor();
        if(tab==='时间线')await rows.first().locator('summary').first().click();
        for(const [name,scope] of [[label,'item'],['导出本页','page'],['导出全部筛选结果','range']]){
          const received=page.waitForEvent('download');await panel.getByRole('button',{name,exact:true}).first().click();
          const file=await received,body=JSON.parse(await fs.readFile(await file.path(),'utf8'));
          assert.equal(body.exportScope,scope);assert.equal(body.exportedCount,body.items.length);
          assert.equal(body.items.length,scope==='item'?1:scope==='page'?await rows.count():body.total);
          if(scope==='range'&&tab==='事件记录')assert(body.total>100);
          if(scope==='range'&&tab==='时间线')assert(body.items.some(item=>item.actions.some(step=>step.issueKinds?.includes('unsupported-tool-progress'))));
          console.log('PASS '+tab+' '+scope+' '+body.items.length+' records');
        }
      }
      assert.deepEqual(errors,[]);
    }finally{await browser.close();}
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

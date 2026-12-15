import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';

const root=path.resolve(import.meta.dirname,'..'),web=path.join(root,'plugins/become-human-web');
const require=createRequire(path.join(web,'package.json'));
const uiRequire=createRequire(process.env.BH_UI_DEPENDENCY_ANCHOR??path.join(web,'package.json'));
const browserRequire=createRequire(process.env.BH_BROWSER_DEPENDENCY_ANCHOR??path.join(web,'package.json'));
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'human-personal-agent-ui-')),cases=[],errors=[];
const fixture=`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import PluginDevelopment from ${JSON.stringify(path.join(web,'native-plugin-development.tsx'))};
import {HumanClient,apply as applyClient} from ${JSON.stringify(path.join(web,'native-client.tsx'))};
import {ReviewStatus} from ${JSON.stringify(path.join(web,'native-development.tsx'))};
import {GoalRevision} from ${JSON.stringify(path.join(web,'native-goals.tsx'))};
import Onboarding from ${JSON.stringify(path.join(web,'native-onboarding.tsx'))};
import WorkObservation from ${JSON.stringify(path.join(web,'native-work-observation.tsx'))};
import theme from ${JSON.stringify(path.join(web,'native-theme.css'))};
import styles from ${JSON.stringify(path.join(web,'native-management.css'))};
const originalRequirement='逐行统计日志。\\n必须返回 {counts:{INFO:1,WARN:0,ERROR:0},ignored:0}，保留大写键名。';
const proposals=[{id:'proposal-one',revision:1,requirementBasis:{kind:'owner-request',sources:[{id:'owner-message',text:originalRequirement,developmentOnly:true}]},need:'需要解析设备日志',expectedOutcome:'从样例日志提取时间与错误类型',scope:'只读取本任务目录中的合成日志',packageName:'human-log-parser',sample:{capability:'parse',inputJson:JSON.stringify({text:'INFO ok'}),expectedJson:JSON.stringify({counts:{INFO:1,WARN:0,ERROR:0},ignored:0})},status:'proposed',sessionId:'human-one',createdAt:Date.now()},{id:'proposal-feedback',revision:1,requirementBasis:{kind:'agent-proposal'},need:'为重复事项补充工具',expectedOutcome:'明确输入和输出',scope:'本测试任务',packageName:'human-feedback-tool',status:'proposed',sessionId:'human-one',createdAt:Date.now()}];
window.actions=[];
const backend={read:async input=>input.kind==='behavior-catalog'?[{id:'read-log',title:'读取日志',inputSchema:{type:'object',properties:{},additionalProperties:false}}]:({items:input.sessionId==='human-one'?structuredClone(proposals):[]}),control:async input=>{
 window.actions.push(input);
 if(input.op==='goal-revise')return {status:'paused'};
 const item=proposals.find(p=>p.id===input.id);if(!item||input.sessionId!==item.sessionId)throw Error('STALE_SESSION');
 if(input.op==='plugin-development-review')return {proposal:structuredClone(item),reviewDigest:'review-one',workspace:'C:/isolated/development',permissions:['创建一个宿主工作会话','仅在指定目录开发和测试'],installIntent:'通过核验后由宿主安装本次插件'};
 if(input.op==='plugin-development-request-changes'){if(input.expectedRevision!==item.revision||!input.requestId)throw Error('DEVELOPMENT_REVISION_STALE');item.status='changes-requested';item.revision++;item.pendingFeedback={text:input.feedback};return structuredClone(item);}
 if(input.op==='plugin-development-approve'){if(input.reviewDigest!=='review-one'||!input.approved||!input.installApproved)throw Error('DEVELOPMENT_APPROVAL_REQUIRED');item.status='approved';return structuredClone(item);}
 if(input.op==='plugin-development-reject'){item.status='rejected';return structuredClone(item);}
 throw Error('UNKNOWN_OPERATION');
}};
const api=new HumanClient({connection:{rpc:{call:async(path,method,{method:operation,payload})=>({ok:true,value:await backend[operation](payload)})}}});
api.publish({state:{sessionId:'human-one',desired:'paused',management:{profile:{name:'测试人物'}},messages:[]}});window.client=api;
const Button=({children,primary,danger,...props})=><button type="button" className="hn-button" {...props}>{children}</button>;
const ui={Button,Check:({label,value,onChange})=><label><input type="checkbox" checked={value} onChange={e=>onChange(e.target.checked)}/>{label}</label>,Band:({children})=><div className="hn-band">{children}</div>,errorText:x=>x};
Object.assign(ui,{Detail:({title,children})=><section role="dialog" aria-label={title}>{children}</section>,Field:({label,children})=><label><span>{label}</span>{children}</label>,Text:({onChange,...props})=><textarea {...props} onChange={e=>onChange(e.target.value)}/>,Input:({onChange,...props})=><input {...props} onChange={e=>onChange(e.target.value)}/>,Select:({options,onChange,...props})=><select {...props} onChange={e=>onChange(e.target.value)}>{options.map(([id,title])=><option key={id} value={id}>{title}</option>)}</select>});
const goal={id:'goal-one',version:2,revisionCount:0,revisionLimit:3,priority:3,expectedValue:'找到错误原因',acceptance:{minNotes:0,minIndependentSources:0,requiredTerms:[],requiredQuestions:[],ownerReview:true},steps:[{id:'done',status:'completed',question:'取得样例日志'},{id:'pending',status:'pending',question:'旧方法分析'}]};
function App(){const [sessionId,setSessionId]=useState('human-one'),[editing,setEditing]=useState(false);return <div className="human-native"><style>{theme+styles}</style><main className="hn-content"><h1>Personal Agent 验证</h1><Button onClick={()=>setSessionId('human-two')}>切换测试人物</Button><PluginDevelopment api={api} s={{sessionId}} ui={ui}/><ReviewStatus api={api} s={{desired:'running',agentBusy:false}} busy={false} ui={ui} runtime={{job:{id:'review',status:'retry-wait',retryAt:Date.now()+60000,updated:Date.now()}}}/><Button onClick={()=>setEditing(true)}>调整测试计划</Button>{editing&&<GoalRevision goal={goal} api={api} run={fn=>fn()} disabled={false} onClose={()=>setEditing(false)} ui={ui} s={{autonomy:{learningPack:{available:false},settings:{sources:[]}}}}/>}</main></div>;}
function FirstRun(){
 const [defaultModel,setDefaultModel]=useState('a'),modelIds=['a','b','c'];
 const pending=location.search.includes('pending')?{requestId:'fixture-pending',provider:'fixture',model:'a',personaPreset:'zhiqiu',budgetPreset:'low',timeZone:'UTC',startAutonomy:false}:undefined;
 const setup={phase:pending?'failed':'welcome',revision:1,models:modelIds.map(model=>({provider:'fixture',model,credentialReady:true})),pending};
 if(!location.search.includes('legacy'))setup.defaultRoute=location.search.includes('unavailable')?null:{provider:'fixture',model:defaultModel};
 return <Onboarding ui={ui} busy={false} s={{setup}} api={{run:fn=>fn(),control:command=>{window.actions.push(command);if(command.op==='setup-refresh')setDefaultModel(current=>current==='a'?'b':'a');}}}/>;
}
function DirectorySettings(){
 const run=new URLSearchParams(location.search).get('run');
 let settings={enabled:!!run,revision:0,directories:run?['/work']:[]},phase=run==='running'?'queued':'idle';
 const workApi={read:async()=>({settings:{...settings},status:{phase}}),control:async command=>{
   window.actions.push(command);
   if(command.op==='work-observation-check')phase='queued';
   else settings={...command.settings,revision:settings.revision+1};
 },run:async(fn,message)=>{await fn();window.notice=message;}};
 const s={sessionId:'work',desired:run==='running'?'running':'paused',autonomy:{settings:{enabled:run!=='disabled'},paused:run==='paused'}};
 return <WorkObservation api={workApi} s={s} busy={false} ui={{...ui,JsonDetails:()=>null}} mode={run?'diagnostics':'settings'} bridge={{sessionReadEnabled:false}}/>;
}
function settingsPanel(){
 const state={sessionId:'existing-human',desired:'running',management:{revision:1,profile:{name:'测试人物',ownerName:'小齐'}},autonomy:{settings:{quietStart:22,quietEnd:8,enabled:true,proactiveEnabled:false,quotaEnabled:false,wakeIntervalMs:600000,timeZoneOffsetMinutes:0}}};
 const model={provider:'fixture',model:'chosen'};
 Object.assign(state.management,{allowedRoutes:[model,{provider:'fixture',model:'other'}],execution:{routes:{foreground:model,selection:model,executor:model},reasoningEffort:'',context:{memoryLimit:8,historyLimit:5,learningLimit:0}}});
 const now=Date.now(),digest='a'.repeat(64);
 const job={id:'work-job',tool:'dsh-session-create',status:'awaiting-approval',version:4,digest,input:{title:'检查结算差异',text:'整理本周的异常记录'},updated:now-2*86400000,approvalExpires:now+60000,capabilitySnapshot:{title:'新建工作会话'}};
 const report={id:'study-report',title:'本周调研总结',status:'proposed',sourceValid:true,content:'本周调研结果待复核',bytes:27,digest,path:'reports/week.md',created:now-3*86400000,version:3,noteIds:['source-1']};
 const chatReport=location.search.includes('humanTask=tools');
 const reportJob={id:'report-job',tool:'write-learning-report',version:7,digest:'b'.repeat(64),status:'awaiting-approval',input:{title:report.title,noteIds:report.noteIds},updated:report.created,prepared:{actionId:report.id,digest:report.digest,path:report.path,content:report.content,bytes:report.bytes},capabilitySnapshot:{title:'保存学习报告',backend:'managed-report'}};
 if(chatReport)report.capabilityJobId=reportJob.id;
 if(location.search.includes('staleReport'))report.content='已失效版本';
 state.autonomy.learningPack={available:true};
 const rows=[
   ['schedule','team','提醒我参加周会','pending','pending','待触发'],
   ['goal','analysis','汇总项目进度','running','active','推进中'],
   ['autonomy','weekly','整理上周工作记录','done','completed','已完成'],
   ['tool',job.id,'新建工作会话','attention',job.status,'待批准'],
   ['action',report.id,report.title,'attention',report.status,'待确认']
 ].map(([source,id,title,group,status,statusLabel],i)=>({source,id,recordId:id,title,group,status,statusLabel,updated:i<3?now-i*3600000:i===3?job.updated:report.created}));
 const counts=items=>Object.fromEntries(['pending','running','attention','done'].map(group=>[group,items.filter(r=>r.group===group).length]));
 let Panel,client;
 const connection={rpc:{call:async(_path,_name,{method,payload})=>{
  if(method==='read'&&payload.kind==='task-board'){
    const matches=rows.filter(row=>(!payload.from||row.updated>=payload.from)&&(!payload.to||row.updated<=payload.to)&&(!payload.query||row.title.includes(payload.query))&&(payload.source==='all'||row.source===payload.source));
    const items=matches.filter(row=>payload.group==='all'||row.group===payload.group);
    return {ok:true,value:{sessionId:state.sessionId,updatedAt:now,counts:counts(rows),filteredCounts:counts(matches),items,total:items.length}};
  }
  if(method==='read'&&payload.kind==='tool-job'&&payload.jobId===reportJob.id)return {ok:true,value:structuredClone(reportJob)};
  if(method==='read'&&payload.kind==='tool-job'&&payload.jobId===job.id)return {ok:true,value:structuredClone(job)};
  if(method==='read'&&payload.kind==='action'&&payload.actionId===report.id)return {ok:true,value:structuredClone(report)};
  if(method==='control'){
   if(['tool-approve','action-approve'].includes(payload.op)){
    const record=payload.op==='tool-approve'?(payload.jobId===job.id?job:reportJob):report;
    if((payload.jobId??payload.actionId)!==record.id||payload.digest!==record.digest||payload.expectedVersion!==record.version)throw Error('WRONG_APPROVAL');
    window.actions.push(payload);record.status=record===report?'approved':'queued';record.version++;
    Object.assign(rows.find(row=>row.id===(record===reportJob?report.id:record.id)),{status:record.status,group:'pending',statusLabel:record===report?'已批准':'待执行'});
    return {ok:true,value:structuredClone(state)};
   }
   if(payload.op!=='configuration-save'||payload.command.expectedRevision!==state.management.revision)throw Error('UNEXPECTED_SETTING_WRITE');
   if(payload.command.op==='autonomy-configure')state.autonomy.settings=payload.command.settings;
   else if(payload.command.op==='profile-save')state.management.profile=payload.command.profile;
   else throw Error('UNEXPECTED_SETTING_WRITE');
   window.actions.push(payload);state.management.revision++;
  }
  return {ok:true,value:structuredClone(state)};
 }}};
 applyClient({connection,effect:()=>{},inject:()=>{},slots:{inject:(_name,mount)=>mount(),register:(slot,component)=>{if(slot.key==='become-human'){Panel=component;client=slot.inject().api;}return ()=>{};}}});
 client.publish({state:structuredClone(state)});
 const useHuman=()=>React.useSyncExternalStore(client.subscribe,client.getSnapshot);
 return <Panel api={client} useHuman={useHuman}/>;
}
createRoot(document.getElementById('root')).render(location.search.startsWith('?directories')?<DirectorySettings/>:location.search.includes('humanView=')?settingsPanel():location.search?<FirstRun/>:<App/>);`;
const entry=path.join(dir,'fixture.tsx');await fs.writeFile(entry,fixture);
const output=await require('esbuild').build({entryPoints:[entry],bundle:true,format:'iife',platform:'browser',write:false,loader:{'.css':'text','.png':'dataurl'},alias:{react:uiRequire.resolve('react'),'react-dom/client':uiRequire.resolve('react-dom/client'),'react-dom':uiRequire.resolve('react-dom')},logLevel:'silent'});
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Personal Agent UI QA</title></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>';
const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/fixture.js'?'text/javascript':'text/html; charset=utf-8');res.end(req.url==='/fixture.js'?output.outputFiles[0].text:html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+server.address().port;
let browser;const check=async(name,fn)=>{await fn();cases.push(name);};
try{
 browser=await browserRequire('playwright').chromium.launch({headless:true,executablePath:process.env.BH_CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const page=await browser.newPage({viewport:{width:1280,height:850}});page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(['error','warning'].includes(message.type()))errors.push(message.text());});
 await page.goto(url+'?setup');
 await check('The wizard follows the hosted default until an explicit model choice, and starts with the neutral persona',async()=>{
  const routes=page.getByRole('combobox',{name:'选择首次使用的模型'}),route=model=>JSON.stringify(['fixture',model]);
  assert.equal(await routes.inputValue(),route('a'));
  await page.getByRole('button',{name:'重新检查',exact:true}).click();
  await page.waitForFunction(expected=>document.querySelector('select').value===expected,route('b'));
  await routes.selectOption(route('c'));
  await page.getByRole('button',{name:'重新检查',exact:true}).click();
  await page.getByRole('button',{name:'下一步'}).click();
  assert(await page.locator('input[value="human"]').isChecked());
  assert.equal(await page.locator('input[value="zhiqiu"]').isChecked(),false);
  await page.getByRole('button',{name:'下一步'}).click();
  await page.getByText('fixture / c',{exact:true}).waitFor();
  assert.equal(await page.getByText(/测试版本/).count(),0);
 });
 await page.goto(url+'?pending');
 await check('A saved pre-upgrade wizard still displays its chosen persona',async()=>{
  await page.getByText('御姐知秋',{exact:true}).waitFor();
  await page.getByRole('button',{name:'继续创建并启动'}).waitFor();
 });
 await page.goto(url+'?setup');
 await check('Work assistant can be selected at first run without granting observation',async()=>{
  await page.getByRole('button',{name:'下一步'}).click();
  await page.locator('input[value="work-assistant"]').check();
  await page.getByRole('button',{name:'下一步'}).click();
  await page.getByText(/创建后到“设置 → 工具连接 → 工作观察”/).waitFor();
  await page.getByRole('button',{name:'创建并启动'}).click();
  const writes=await page.evaluate(()=>window.actions);
  assert.equal(writes.length,1);assert.equal(writes[0].personaPreset,'work-assistant');
  assert.equal(writes[0].startAutonomy,false);assert.equal('directories' in writes[0],false);
 });
 await page.goto(url+'?directories');
 await check('Directory observation can grant and withdraw a root independently of DSH session reads',async()=>{
  const directories=page.getByRole('textbox',{name:'允许观察的工作目录'}),save=page.getByRole('button',{name:'保存工作观察',exact:true});
  await page.getByRole('checkbox',{name:'开启工作观察',exact:true}).check();
  await directories.fill('/work/alpha\n/work/beta');
  await save.click();await page.waitForFunction(()=>window.actions.length===1);
  await directories.fill('/work/beta');
  await save.click();await page.waitForFunction(()=>window.actions.length===2);
  assert.deepEqual(await page.evaluate(()=>window.actions.map(row=>[row.op,row.expectedRevision,row.settings.directories])),[
    ['work-observation-configure',0,['/work/alpha','/work/beta']],['work-observation-configure',1,['/work/beta']]]);
 });
 await check('Queued work checks show only outstanding autonomy and runtime prerequisites',async()=>{
  for(const [mode,message] of [
   ['disabled','工作检查已排队，请在“设置 → 自主行为”开启自主活动，再点右上角“恢复运行”。'],
   ['paused','工作检查已排队，请在运行诊断点“恢复自主活动”，再点右上角“恢复运行”。'],
   ['ready','工作检查已排队，请点右上角“恢复运行”。'],
   ['running','工作检查已排队，等待下一次自主调度。'],
  ]){
   await page.goto(url+'?directories&run='+mode);
   if(mode!=='running'){
    await page.getByText('检查状态与手动安排',{exact:true}).click();
    await page.getByRole('button',{name:'安排一次工作检查',exact:true}).click();
    await page.waitForFunction(expected=>window.notice===expected,message);
   }
   await page.getByText(message,{exact:true}).waitFor();
  }
 });
 await page.goto(url+'?humanView=settings&humanSetting=persona');
 await check('Switching an existing profile preserves owner settings and opens work configuration separately',async()=>{
  await page.getByRole('combobox',{name:'人物预设',exact:true}).selectOption('work-assistant');
  assert.equal(await page.evaluate(()=>window.actions.length),0);
  await page.getByRole('button',{name:'保存设置',exact:true}).click();
  const next=page.getByRole('button',{name:'设置工作观察范围'});
  await next.waitFor();
  const writes=await page.evaluate(()=>window.actions);
  assert.equal(writes.length,1);assert.equal(writes[0].command.op,'profile-save');
  assert.equal(writes[0].command.profile.ownerName,'小齐');
  assert.equal(writes[0].command.profile.name,'工作助手');
  await page.screenshot({path:path.join(dir,'work-assistant.png')});
  await next.click();
  await page.waitForURL(/humanSetting=capability/);
 });
 await page.goto(url+'?unavailable');
 await check('An explicitly unavailable host default waits for the user to pick another route',async()=>{
  const routes=page.getByRole('combobox',{name:'选择首次使用的模型'}),next=page.getByRole('button',{name:'下一步'});
  assert.equal(await routes.inputValue(),'');
  assert(await next.isDisabled());
  await routes.selectOption(JSON.stringify(['fixture','b']));
  await next.click();
  assert(await page.locator('input[value="human"]').isChecked());
 });
 await page.goto(url+'?legacy');
 await check('A host without default-route support still preselects a credential-ready model',async()=>{
  const routes=page.getByRole('combobox',{name:'选择首次使用的模型'});
  assert.equal(await routes.inputValue(),JSON.stringify(['fixture','a']));
 });
 await page.goto(url+'?setup');
 await check('The onboarding summary and creation request both keep the all-day schedule',async()=>{
  await page.getByRole('button',{name:'下一步'}).click();
  const allDay=page.getByRole('button',{name:'全天开放'}),end=page.getByLabel('安静时段结束');
  assert.equal(await end.inputValue(),'8');
  await allDay.click();
  assert.equal(await end.inputValue(),'22');
  assert(await allDay.isDisabled());
  await page.getByRole('button',{name:'下一步'}).click();
  await page.getByText('全天开放',{exact:true}).waitFor();
  await page.getByRole('button',{name:'创建并启动'}).click();
  const saved=await page.evaluate(()=>window.actions.find(action=>action.op==='setup-complete'));
  assert.deepEqual([saved.quietStart,saved.quietEnd],[22,22]);
 });
 await page.goto(url+'?humanView=settings&humanSetting=autonomy');
 await check('The registered autonomy settings save all-day hours and can restore the previous interval',async()=>{
  const allDay=page.getByRole('button',{name:'全天开放'}),save=page.getByRole('button',{name:'保存设置',exact:true});
  await allDay.click();await save.click();
  await page.waitForFunction(()=>window.actions.length===1);
  assert(await allDay.isDisabled());
  await allDay.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(dir,'all-day-settings.png')});
  await page.getByLabel('安静时段结束').selectOption('8');await save.click();
  await page.waitForFunction(()=>window.actions.length===2);
  assert.deepEqual(await page.evaluate(()=>window.actions.map(({command})=>[command.settings.quietStart,command.settings.quietEnd])),[[22,22],[22,8]]);
 });
 await check('Retired grant bookmarks open the budget controls in autonomy',async()=>{
  await page.goto(url+'?humanView=settings&humanSetting=permission');
  await page.getByText('启用预算并设置至少一项用量上限后，可以临时补充额度。').waitFor({timeout:5000});
  assert.equal(await page.getByRole('tab',{name:'额外额度'}).count(),0);
  assert.equal(new URL(page.url()).searchParams.get('humanSetting'),'autonomy');
 });
 await check('Shared and separate model modes present one selector for each route',async()=>{
  await page.goto(url+'?humanView=settings&humanSetting=model');
  await page.getByLabel('默认模型',{exact:true}).waitFor({timeout:5000});
  await page.getByText('高级模型设置',{exact:true}).click();
  await page.getByLabel('分别为不同工作选择模型').check();
  assert.equal(await page.getByLabel('默认模型',{exact:true}).count(),0);
  for(const name of ['聊天模型','选择方向','执行任务'])assert.equal(await page.getByRole('combobox',{name,exact:true}).count(),1);
 });
 await check('A changed chat report cannot be approved from a stale preview',async()=>{
  await page.goto(url+'?humanView=tasks&humanTask=tools&staleReport=1');
  await page.getByRole('button',{name:'查看任务：本周调研总结'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByText(/报告依据或内容发生变化/).waitFor({timeout:5000});
  assert(await dialog.getByRole('checkbox').isDisabled());assert(await dialog.getByRole('button',{name:'批准这一笔操作'}).isDisabled());
  assert.equal(await page.evaluate(()=>window.actions.length),0);
 });
 for(const [old,width,height] of [['tools',1280,850],['actions',390,844]]){
  await check('Task board handles old '+old+' links, approvals and historic requests at '+width,async()=>{
   await page.setViewportSize({width,height});
   await page.goto(url+'?humanView=tasks&humanTask='+old);
   await page.addStyleTag({content:'html,body,#root{height:100%;margin:0}'});
   await page.getByText('全部任务 · 5 项').waitFor({timeout:5000});
   assert.equal(new URL(page.url()).searchParams.get('humanTask'),'overview');
   assert.equal(await page.title(),'Personal Agent UI QA');
   assert.equal(await page.locator('vite-error-overlay,nextjs-portal').count(),0);
   assert.deepEqual(await page.getByRole('tablist',{name:'任务分类'}).getByRole('tab').allTextContents(),['任务看板','目标','定时任务','关注事项']);
   assert.equal(await page.getByText(/调用工具|工具执行|报告与文件|提交只读任务/).count(),0);
   assert(await page.locator('.hn-task-workspace .hn-settingbody').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await page.screenshot({path:path.join(dir,'tasks-'+width+'.png')});
   await page.getByRole('button',{name:'分栏',exact:true}).click();
   await page.locator('.hn-task-columns').waitFor();
   await page.getByRole('button',{name:'列表',exact:true}).click();
   await page.getByLabel('搜索任务').fill('周会');
   await page.getByText('全部任务 · 1 项').waitFor();
   await page.locator('.hn-task-more-filters summary').click();
   await page.getByRole('button',{name:'近 24 小时'}).click();
   await page.getByRole('button',{name:/需处理.*2/}).click();
   await page.getByText('需处理 · 2 项').waitFor();
   assert.equal(await page.getByLabel('搜索任务').inputValue(),'');
   for(const [name,approve] of [['新建工作会话','批准这一笔操作'],['本周调研总结',old==='tools'?'批准这一笔操作':'批准此版本写入']]){
    await page.getByRole('button',{name:'查看任务：'+name}).click();
    const dialog=page.getByRole('dialog'),submit=dialog.getByRole('button',{name:approve});
    await submit.waitFor({timeout:4000});assert(await submit.isDisabled());
    assert(await dialog.getByText(name==='新建工作会话'?'整理本周的异常记录':'本周调研结果待复核',{exact:true}).isVisible());
    await dialog.getByRole('checkbox').check();
    assert(await submit.isEnabled());await submit.click();
    await submit.waitFor({state:'detached'});await dialog.getByText(/已批准|排队中/).first().waitFor({timeout:4000});await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached',timeout:4000});
   }
   await page.getByText('没有需要处理的任务。').waitFor();
   assert.deepEqual(await page.evaluate(()=>window.actions.map(a=>a.op)),['tool-approve',old==='tools'?'tool-approve':'action-approve']);
  });
 }
 await page.setViewportSize({width:1280,height:850});
 await page.goto(url);
 await check('correct nonblank page without framework overlay',async()=>{assert.equal(await page.title(),'Personal Agent UI QA');await page.getByRole('heading',{name:'能力开发',exact:true}).waitFor();await page.getByText('需要解析设备日志',{exact:true}).waitFor();assert.equal(await page.locator('vite-error-overlay,nextjs-portal').count(),0);});
 const primary=page.locator('article').filter({hasText:'human-log-parser'}),feedbackProposal=page.locator('article').filter({hasText:'human-feedback-tool'});
 await check('reading and opening a review never approves development',async()=>{await primary.getByRole('button',{name:'查看需求与授权'}).click();await page.getByRole('region',{name:'批准能力开发'}).waitFor();assert.equal(await page.getByRole('button',{name:'批准开发并安装'}).isDisabled(),true);assert.deepEqual(await page.evaluate(()=>window.actions.map(a=>a.op)),['plugin-development-review']);});
 await check('approved local example and complete expected result are readable before consent',async()=>{const sample=page.getByRole('region',{name:'批准能力开发'}).getByRole('region',{name:'只读验收样例'});assert.deepEqual((await sample.locator('code').allInnerTexts()).map(x=>JSON.parse(x)),[{text:'INFO ok'},{counts:{INFO:1,WARN:0,ERROR:0},ignored:0}]);});
 await check('approval shows literal original requirements independently from model interpretation',async()=>{const original=page.getByRole('region',{name:'主人原始需求'});assert.match(await original.innerText(),/逐行统计日志。\n必须返回 \{counts:\{INFO:1,WARN:0,ERROR:0\},ignored:0\}/);assert.equal(await original.locator('blockquote').evaluate(el=>getComputedStyle(el).whiteSpace),'pre-wrap');await page.getByText('Human 的实现理解：需要解析设备日志',{exact:true}).waitFor();});
 await check('approval scope and automatic recovery are visible',async()=>{await page.getByText('通过核验后由宿主安装本次插件',{exact:true}).waitFor();await page.getByText('等待自动恢复',{exact:true}).waitFor();assert.match(await page.getByRole('region',{name:'经历回顾状态'}).innerText(),/重新核对来源和额度/);});
 await page.screenshot({path:path.join(dir,'approval-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await check('mobile approval remains readable without horizontal overflow',async()=>{assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.getByRole('button',{name:'批准开发并安装'}).scrollIntoViewIfNeeded();});
 await page.screenshot({path:path.join(dir,'approval-mobile.png'),fullPage:true});
 await check('owner feedback binds the current revision and prevents approval until revised',async()=>{await page.getByRole('button',{name:'暂不批准',exact:true}).click();await feedbackProposal.getByRole('button',{name:'查看需求与授权'}).click();await page.getByRole('textbox',{name:'开发需求修改意见'}).fill('请明确上限为 4000 字符，拒绝多余字段。');await page.getByRole('button',{name:'要求修订后再批准'}).click();await feedbackProposal.getByText('等待按反馈修订',{exact:true}).waitFor();const calls=await page.evaluate(()=>window.actions.filter(a=>a.op==='plugin-development-request-changes'));assert.equal(calls.length,1);assert.equal(calls[0].expectedRevision,1);assert.equal(calls[0].feedback,'请明确上限为 4000 字符，拒绝多余字段。');assert.match(calls[0].requestId,/^[a-f0-9-]{36}$/);assert.equal(await page.getByRole('region',{name:'批准能力开发'}).count(),0);await feedbackProposal.getByRole('button',{name:'查看需求与授权'}).click();await page.getByRole('checkbox').check();assert.equal(await page.getByRole('button',{name:'批准开发并安装'}).isDisabled(),true);await page.getByRole('button',{name:'暂不批准',exact:true}).click();await primary.getByRole('button',{name:'查看需求与授权'}).click();});
 await check('explicit approval binds both development and installation exactly once',async()=>{await page.getByRole('checkbox').check();await page.getByRole('button',{name:'批准开发并安装'}).click();await page.getByText('已批准，等待开发',{exact:true}).waitFor();const calls=await page.evaluate(()=>window.actions.filter(a=>a.op==='plugin-development-approve'));assert.equal(calls.length,1);assert.equal(calls[0].reviewDigest,'review-one');assert.equal(calls[0].sessionId,'human-one');assert.equal(calls[0].approved,true);assert.equal(calls[0].installApproved,true);assert.equal(await page.getByRole('region',{name:'批准能力开发'}).count(),0);});
 await check('switching identity clears old proposals and approval state',async()=>{await page.getByRole('button',{name:'切换测试人物'}).click();await page.getByText(/还没有能力开发请求/).waitFor();assert.equal(await page.getByText('需要解析设备日志',{exact:true}).count(),0);});
 await check('goal editor explicitly replaces only never-started steps',async()=>{await page.getByRole('button',{name:'调整测试计划'}).click();await page.getByRole('dialog',{name:'修订目标与后续步骤'}).waitFor();await page.getByLabel(/^调整方式/).selectOption('replace');assert.equal(await page.getByRole('button',{name:'保存本次修订'}).isDisabled(),true);await page.getByLabel('替代步骤要完成什么',{exact:true}).fill('使用新方法分析日志');await page.getByLabel(/^替代步骤行为/).selectOption('read-log');await page.getByRole('button',{name:'保存本次修订'}).click();await page.getByRole('dialog').waitFor({state:'detached'});const calls=await page.evaluate(()=>window.actions.filter(a=>a.op==='goal-revise'));assert.equal(calls.length,1);assert.equal(calls[0].expectedVersion,2);assert.equal(calls[0].replacePendingMilestones.length,1);assert.equal(calls[0].replacePendingMilestones[0].behaviorId,'read-log');assert.equal(calls[0].appendMilestones,undefined);});
 assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:cases.length,cases,url,viewports:['1280x850','390x844'],browser:'Browser plugin not available; existing Playwright with Chrome',screenshots:dir,pageErrors:errors}));
}catch(error){console.error(JSON.stringify({passed:cases.length,cases,pageErrors:errors}));throw error;}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}

import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {ReleaseInstallHost,verifyArchiveFiles} from './verify-release-install.mjs';

const {values}=parseArgs({options:{'model-sync':{type:'boolean'},home:{type:'string'},exe:{type:'string'},tgz:{type:'string'},output:{type:'string'}}});
const home=await fs.realpath(values.home),exe=values.exe?await fs.realpath(values.exe):undefined,tgz=await fs.realpath(values.tgz),output=path.resolve(values.output),platform=exe?'desktop':'web';
const homes=await fs.realpath(path.resolve(import.meta.dirname,'../.dsh-verify/stable-release/install-homes'));
assert(home.startsWith(homes+path.sep)&&path.resolve(values.home)===home);
assert(['fresh','upgrade'].includes(path.basename(home))&&/^human-release-install-[A-Za-z0-9_-]+$/.test(path.basename(path.dirname(home))));
const manifest=JSON.parse(await fs.readFile(path.join(home,'profiles',platform,'package.json'),'utf8'));
assert.equal(manifest.name,'human-release-acceptance');assert(manifest.private&&manifest.dependencies?.['dsh-become-human-web']);
const browserRequire=createRequire(process.env.BH_BROWSER_DEPENDENCY_ANCHOR);
const {_electron,chromium}=browserRequire('playwright');
await fs.mkdir(output,{recursive:true});
const host=new ReleaseInstallHost({home,exe,cache:path.resolve('.dsh-verify/stable-release/install-cache')});
const report={kind:exe?'actual-packaged-electron-ui':'actual-web-ui',platform,candidateSha256:createHash('sha256').update(await fs.readFile(tgz)).digest('hex'),startedAt:new Date().toISOString(),home,exe,checks:[],errors:[],warnings:[],realProviderCalls:0};
const clean=value=>String(value).replace(/([?&]token=)[^\s"'<>]+/g,'$1[redacted]').slice(0,600);
let application,browser,page,closing=false;
try{
 report.archive=await verifyArchiveFiles(tgz,path.join(home,'profiles',platform,'node_modules/dsh-become-human-web'));
 await host.prepare({existing:true});
 await host.start();
 const proposal=await host.control('plugin-development-propose',{requestId:randomUUID(),packageName:'human-release-ui-'+randomUUID().slice(0,8),need:'桌面验收：统计隔离输入文本中的错误级别',expectedOutcome:'只对提供的文本统计 INFO、WARN、ERROR 行数，返回固定结构；这是一项界面验收请求。',scope:'仅限本隔离测试人物，不联网、不读取外部文件、不改变其他会话；本轮只查看和拒绝，不批准开发。'});
 report.proposalId=proposal.id;await host.stop();
 report.shutdownMessages=[];
 const watch=p=>{p.on('pageerror',e=>(closing?report.shutdownMessages:report.errors).push(clean(e.message)));p.on('console',m=>{if(m.type()==='error')(closing?report.shutdownMessages:report.errors).push(clean(m.text()));if(m.type()==='warning')report.warnings.push(clean(m.text()));});};
 if(exe){
  const env={...host.env,APPDATA:path.join(output,'appdata'),LOCALAPPDATA:path.join(output,'localappdata'),TEMP:output,TMP:output};delete env.ELECTRON_RUN_AS_NODE;
  application=await _electron.launch({executablePath:exe,cwd:path.dirname(exe),env,args:['--user-data-dir='+path.join(output,'user-data')],timeout:90000});
  report.native=await application.evaluate(({app,BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows()){w.webContents.setBackgroundThrottling(false);w.hide();}return {version:app.getVersion(),userData:app.getPath('userData'),dshHome:process.env.DSH_HOME};});
  assert.equal(await fs.realpath(report.native.dshHome),home);assert(report.native.userData.startsWith(output));report.hostVersion=report.native.version;
  application.on('window',watch);for(const p of application.windows())watch(p);page=await application.firstWindow();
 }else{
  await host.start();report.hostVersion=host.hostVersion;
  browser=await chromium.launch({executablePath:process.env.BH_CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1280,height:850}});watch(page);
  const login=JSON.parse(await fs.readFile(path.join(host.managerHome,'launch.json'),'utf8'));assert.equal(new URL(login.url).hostname,'127.0.0.1');await page.goto(login.url,{waitUntil:'domcontentloaded'});
 }
 page.setDefaultTimeout(20000);
 const end=Date.now()+120000;
 while(Date.now()<end){if(application)page=application.windows().filter(p=>!p.isClosed()).at(-1)??page;if(await page.locator('[aria-label="Human"], [aria-label="Human，有新消息"], [title="Human"]').first().isVisible().catch(()=>false))break;await delay(500);}
 report.title=await page.title();report.pageScheme=new URL(page.url()).protocol;
 // DSH can mount the preview notice after its navigation is already visible.
 await page.addLocatorHandler(page.getByText('预览版说明',{exact:true}),async()=>{
  await page.getByRole('button',{name:'继续',exact:true}).click();
 },{times:1});
 await page.locator('[aria-label="Human"], [aria-label="Human，有新消息"], [title="Human"]').first().click();
 await page.locator('.human-native').waitFor();
 await page.getByRole('textbox',{name:'发送给 Human 的消息'}).waitFor();
 report.checks.push('Actual '+platform+' renderer loads the installed candidate and existing Human');
 const composer=page.getByRole('textbox',{name:'发送给 Human 的消息'});await composer.fill('稳定版桌面草稿验收');assert.equal(await composer.inputValue(),'稳定版桌面草稿验收');await composer.fill('');
 report.checks.push('Chat draft is editable without submitting a model request');
 await page.screenshot({path:path.join(output,'desktop-chat.png'),fullPage:true});
 if(values['model-sync']){
   await page.locator('.human-native').getByRole('tab',{name:'设置',exact:true}).click();
   await page.locator('#hn-nav-model:visible').click();
   const section=page.locator('#hn-section-model:visible');
   const model=section.locator('select[aria-label="默认模型"],select[aria-label="聊天模型"]').first();
   const prior=await model.inputValue();
   assert.equal(JSON.parse(prior).provider,host.provider);
   const marker=randomUUID();
   await page.evaluate(value=>window.__modelMarker=value,marker);
   const details=section.getByText('查看 DSH 内置第三方目录',{exact:true});
   await details.click();
   const browse=section.getByRole('combobox',{name:'内置第三方提供商'});
   await browse.selectOption('deepseek');
   const entries=section.getByRole('list',{name:'内置模型'});
   await entries.getByText('未添加',{exact:true}).first().waitFor();
   report.catalogProviders=await browse.locator('option').count();
   assert(report.catalogProviders>0);
   assert.equal(await model.inputValue(),prior);
   const file=path.join(host.profile,'cordis.patch.yml'),before=await fs.readFile(file,'utf8');
   const yaml=createRequire(path.join(host.profile,'node_modules/dsh-become-human-web/package.json'))('yaml');
   const patch=yaml.parse(before),providers=patch.find(item=>item.id==='llm-pi-ai').config.providers;
   const testProfile=providers[host.provider];
   assert.equal(new URL(testProfile.baseURL).hostname,'127.0.0.1');assert.equal(testProfile.apiKeyEnv,'BH_QA_SYNTHETIC_API_KEY');
   assert(!Object.hasOwn(providers,'deepseek'));
   const started=Date.now();
   providers.deepseek={apiKeyEnv:testProfile.apiKeyEnv,baseURL:testProfile.baseURL};
   const modified=JSON.stringify(patch);
   try{
     await fs.writeFile(file,modified);
     await entries.getByText('已配置',{exact:true}).first().waitFor({timeout:25000});
     const waitForProvider=async enabled=>page.waitForFunction(({enabled})=>{
       const picker=document.querySelector('#hn-section-model select[aria-label="默认模型"],#hn-section-model select[aria-label="聊天模型"]');
       return picker&&[...picker.options].some(o=>!o.disabled&&o.value&&JSON.parse(o.value).provider==='deepseek')===enabled;
     },{enabled},{timeout:25000});
     await waitForProvider(true);
     report.syncMs=Date.now()-started;
     assert.equal(await model.inputValue(),prior);
     await entries.evaluate(el=>el.closest('details').scrollIntoView({block:'center'}));
     await page.screenshot({path:path.join(output,'model-catalog.png'),fullPage:true});
     assert.equal(await fs.readFile(file,'utf8'),modified);
     await fs.writeFile(file,before);
     await entries.getByText('未添加',{exact:true}).first().waitFor({timeout:25000});
     await waitForProvider(false);
     assert.equal(await model.inputValue(),prior);assert.equal(await page.evaluate(()=>window.__modelMarker),marker);
     assert(!host.calls.length);
     report.checks.push('Offline built-ins, add and remove, pinned selection, no reload, no model calls');
     report.modelSync=true;
   }finally{
     if(await fs.readFile(file,'utf8')===modified)await fs.writeFile(file,before);
   }
   await details.click();
 }
 await page.locator('.human-native').getByText('插件',{exact:true}).first().click();
 await page.locator('.human-native').getByText('能力开发',{exact:true}).click();
 const development=page.getByRole('region',{name:'能力开发',exact:true});await development.waitFor();
 const request=development.locator('article').filter({hasText:proposal.packageName});
 await request.getByRole('button',{name:'查看需求与授权'}).click();
 const review=page.getByRole('region',{name:'批准能力开发',exact:true});await review.waitFor();
 const approve=review.getByRole('button',{name:'批准开发并安装'});assert(await approve.isDisabled());
 await review.getByRole('checkbox').check();assert(await approve.isEnabled());await review.getByRole('checkbox').uncheck();assert(await approve.isDisabled());
 report.checks.push('Actual host review requires explicit consent before development and installation');
 await page.screenshot({path:path.join(output,'desktop-plugin-review.png'),fullPage:true});
 if(!exe){await page.setViewportSize({width:390,height:844});await review.scrollIntoViewIfNeeded();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:path.join(output,'web-mobile-review.png'),fullPage:true});report.checks.push('Actual Web approval remains usable at 390 x 844');}
 await review.getByRole('textbox',{name:'开发需求修改意见'}).fill('请保留原始输出格式，明确拒绝多余字段；修订完成后再批准。');
 await review.getByRole('button',{name:'要求修订后再批准'}).click();
 await request.getByText('等待按反馈修订',{exact:true}).waitFor();await review.waitFor({state:'detached'});
 await request.getByRole('button',{name:'查看需求与授权'}).click();await review.waitFor();
 await review.getByRole('checkbox').check();assert(await approve.isDisabled());
 await page.screenshot({path:path.join(output,'development-feedback.png'),fullPage:true});
 report.checks.push('Owner feedback persists and blocks approval while the proposal awaits revision');
 await request.getByRole('button',{name:'拒绝此请求'}).click();await request.getByText('已拒绝',{exact:true}).waitFor();
 report.checks.push('Rejecting the request persists the actual host decision without developing or installing');
 report.buttons=await page.getByRole('button').allTextContents();
 await fs.writeFile(path.join(output,'visible.txt'),await page.locator('body').innerText());
 assert.equal(await page.locator('vite-error-overlay,nextjs-portal').count(),0);
 report.checks.push('No blank screen or framework error overlay');
 assert.deepEqual(report.errors,[]);report.verification={rendererLoaded:true,chatEditable:true,approvalRequired:true,feedbackPersisted:true,revisionBlocksApproval:true,rejectionPersisted:true,noRuntimeErrors:true};report.passed=true;
}catch(error){report.passed=false;report.error=clean(error.stack);if(page&&!page.isClosed()){await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await fs.writeFile(path.join(output,'failure-visible.txt'),await page.locator('body').innerText().catch(()=>''));}process.exitCode=1;}
finally{
 const metadata=await fs.readFile(path.join(host.managerHome,'runtime-home/manager-process.json'),'utf8').then(JSON.parse).catch(()=>({}));const pids=[application?.process().pid,metadata.managerPid,metadata.workerPid].filter(Number.isSafeInteger);
 closing=true;if(application)await application.close().catch(e=>{report.closeError=clean(e.message);report.passed=false;process.exitCode=1;});await browser?.close();await host.close();
 const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}};const deadline=Date.now()+15000;while(pids.some(alive)&&Date.now()<deadline)await delay(200);report.ownedProcessesClosed=pids.length>0&&!pids.some(alive);if(!report.ownedProcessesClosed){report.passed=false;process.exitCode=1;}
 report.finishedAt=new Date().toISOString();await fs.writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,checks:report.checks,error:report.error,ownedProcessesClosed:report.ownedProcessesClosed,output}));
}

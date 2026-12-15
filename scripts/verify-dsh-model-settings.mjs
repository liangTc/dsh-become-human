// Acceptance test against two actual DSH tabs. Only accepts a disposable
// profile created and verified by verify-release-install.mjs. All model traffic
// must resolve to its loopback fixture. Never use a user's DSH_HOME.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {ReleaseInstallHost,verifyArchiveFiles,until} from './verify-release-install.mjs';

const {values}=parseArgs({options:{install:{type:'string'},tgz:{type:'string'},output:{type:'string'}}});
const install=JSON.parse(await fs.readFile(values.install,'utf8'));
assert(install.passed&&install.platform==='web'&&install.ownedProcessesClosed);
const archive=await fs.realpath(values.tgz);
assert.equal(createHash('sha256').update(await fs.readFile(archive)).digest('hex'),install.candidateSha256);
const homes=await fs.realpath(path.resolve(import.meta.dirname,'../.dsh-verify/stable-release/install-homes'));
const home=await fs.realpath(install.homes.find(row=>row.mode==='fresh').home);
assert(path.dirname(path.dirname(home))===homes&&path.basename(home)==='fresh');
assert(/^human-release-install-[\w-]+$/.test(path.basename(path.dirname(home))));
const host=new ReleaseInstallHost({home,cache:path.resolve('.dsh-verify/stable-release/install-cache')});
const manifest=JSON.parse(await fs.readFile(path.join(host.profile,'package.json'),'utf8'));
assert(manifest.name==='human-release-acceptance'&&manifest.private);
const installed=path.join(host.profile,'node_modules/dsh-become-human-web');
const verified=await verifyArchiveFiles(archive,installed);
const yaml=createRequire(path.join(installed,'package.json'))('yaml');
const {chromium}=createRequire(process.env.BH_BROWSER_DEPENDENCY_ANCHOR)('playwright');
const output=path.resolve(values.output),provider='qwen-token-plan-cn',model='deepseek-v4.1-flash';
const source=path.join(host.profile,'cordis.patch.yml');
const readPatch=async()=>yaml.parse(await fs.readFile(source,'utf8'));
const providers=rows=>rows.find(row=>row.id==='llm-pi-ai')?.config.providers;
const report={candidateSha256:install.candidateSha256,verified,startedAt:new Date().toISOString(),passed:false,errors:[]};
const match=(page,text)=>page.getByText(text,{exact:true}).first();
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const unchanged=(state,prior)=>{
 assert.equal(state.sessionId,prior.sessionId);
 assert.equal(state.desired,'paused');
};
async function openTab(ctx,url){
 const tab=await ctx.newPage();
 tab.setDefaultTimeout(10000);
 await tab.goto(url,{waitUntil:'domcontentloaded'});
 await tab.locator('[aria-label="Human"], [aria-label="Human，有新消息"], [title="Human"]').first().waitFor({timeout:30000});
 await tab.addLocatorHandler(match(tab,'预览版说明'),async()=>{
  await button(tab,'继续').click();
 },{times:1});
 return tab;
}
async function reply(round){
 const count=host.calls.length;
 host.ownerText='请告诉我收到没有，测试消息编号 '+round;
 host.answer='收到了第'+round+'条。';
 const previous=(await host.read('chat-state')).latestSeq;
 await host.control('start');
 await host.control('message',{requestId:randomUUID(),text:host.ownerText});
 await until(async()=>(await host.read('chat-state')).messages.some(m=>m.seq>previous&&m.kind==='assistant'&&m.text===host.answer),30000);
 assert.deepEqual(host.calls.slice(count),['reply','review']);
 await host.pause();
}
let browser;
await fs.mkdir(output,{recursive:true});
try{
 await host.prepare({existing:true});
 const raw=await readPatch(),test=providers(raw)[host.provider];
 assert.equal(new URL(test.baseURL).hostname,'127.0.0.1');
 assert.equal(test.apiKeyEnv,'BH_QA_SYNTHETIC_API_KEY');
 assert(!Object.hasOwn(providers(raw),provider));
 // Use the host's normal save path, including hot reload when supplied by DSH.
 await fs.writeFile(source,JSON.stringify(raw.filter(row=>row.id!=='hmr')));
 const state=await host.start();
 assert.equal(state.desired,'paused');
 report.hostVersion=host.hostVersion;
 // Let a failed earlier run on this same disposable fixture be repeated.
 if(state.management.execution.routes.foreground?.provider===provider){
  const execution=state.management.execution;
  execution.routes=Object.fromEntries(['foreground','selection','executor'].map(lane=>[lane,{provider:host.provider,model:host.model}]));
  await host.control('execution-save',{execution,expectedRevision:state.management.revision});
 }
 const login=JSON.parse(await fs.readFile(path.join(host.managerHome,'launch.json'),'utf8'));
 const {origin,hostname}=new URL(login.url);
 assert.equal(hostname,'127.0.0.1');
 browser=await chromium.launch({executablePath:process.env.BH_BROWSER_EXECUTABLE??process.env.BH_CHROME_PATH,headless:true});
 const ctx=await browser.newContext({viewport:{width:1280,height:850},locale:'zh-CN'});
 await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 ctx.on('page',page=>{
  page.on('pageerror',e=>report.errors.push(e.name));
  page.on('console',msg=>{if(['error','warning'].includes(msg.type()))report.errors.push(msg.type());});
 });
 const human=await openTab(ctx,login.url);
 await human.locator('[aria-label="Human"], [aria-label="Human，有新消息"], [title="Human"]').first().click();
 await human.locator('.human-native').getByRole('tab',{name:'设置',exact:true}).click();
 await human.locator('#hn-nav-model:visible').click();
 const pane=human.locator('#hn-section-model'),picker=pane.locator('select[aria-label="默认模型"]');
 const prior=await picker.inputValue(),marker=randomUUID();
 assert.equal(JSON.parse(prior).provider,host.provider);
 await human.evaluate(id=>{window.__dshEditorTest=id;},marker);
 const options=()=>picker.evaluate(el=>[...el.options].filter(o=>o.value).map(o=>({...JSON.parse(o.value),value:o.value,disabled:o.disabled})),null,{timeout:2400}).catch(()=>[]);
 const apiKey='human-local-'+randomUUID(),newKey='human-local-'+randomUUID();
 const assertNoKey=s=>{const text=JSON.stringify(s);assert(!text.includes(apiKey)&&!text.includes(newKey),'Secret in public state or patch');};
 const page=await openTab(ctx,origin);
 await match(page,'设置').click();
 await match(page,'模型').click();
 await button(page,'添加模型提供商').click();
 const selector=page.getByRole('combobox',{name:'提供商'});
 const ids=await selector.evaluate(el=>[...el.options].map(o=>o.value).filter(Boolean).sort());
 const presets=await host.rpc('read',{kind:'model-catalog'});
 assert.deepEqual(presets.providers.map(r=>r.id).sort(),ids);
 report.providers=ids.length;
 await selector.selectOption(provider);
 const preset=await host.rpc('read',{kind:'model-catalog',provider});
 assert(preset.models.some(m=>m.id===model));
 await page.getByLabel('API 密钥',{exact:true}).first().fill(apiKey);
 await match(page,'自定义设置').click();
 await page.getByLabel('API 地址',{exact:true}).fill(test.baseURL);
 const start=Date.now();
 await button(page,'保存').click();
 const saved=await until(async()=>providers(await readPatch())?.[provider],15000);
 assert.equal(saved.baseURL,test.baseURL);
 assert(!saved.models?.length);
 assertNoKey(saved);
 const routes=await until(async()=>{
  const rows=(await options()).filter(o=>o.provider===provider);
  return rows.length===preset.models.length&&rows.every(o=>!o.disabled)&&rows;
 },30000);
 report.addMs=Date.now()-start;
 report.inherited=routes.length;
 assert.deepEqual(routes.map(r=>r.model).sort(),preset.models.map(r=>r.id).sort());
 assert.equal(await picker.inputValue(),prior);
 const added=await host.read('state');
 unchanged(added,state);
 assertNoKey(added);
 assert.deepEqual(host.calls,[]);
 const choice=routes.find(o=>o.model===model).value;
 await picker.selectOption(choice);
 await button(pane,'保存设置').click();
 await until(async()=>{
  const route=(await host.read('state')).management.execution.routes.foreground;
  return route?.provider===provider&&route.model===model;
 },15000);
 const catalog=pane.getByText('查看 DSH 内置第三方目录',{exact:true});
 await catalog.click();
 const chooser=pane.getByRole('combobox',{name:'内置第三方提供商'});
 const list=pane.getByRole('list',{name:'内置模型'});
 await list.waitFor();
 report.defaultCatalogProvider=await chooser.inputValue();
 // Open the configured provider as a user would. Playwright's selectOption
 // emits change even when the same option was already chosen by the browser.
 const alternate=presets.providers.find(row=>row.id!==provider&&row.id!==report.defaultCatalogProvider&&row.count>0&&row.count<12);
 assert(alternate,'Expected a second provider with a small built-in list');
 await chooser.selectOption(alternate.id);
 await until(async()=>await list.getByRole('listitem').count()===alternate.count,10000);
 assert.equal(await chooser.inputValue(),alternate.id);
 assert.equal(await picker.inputValue(),choice);
 await chooser.selectOption(provider);
 await until(async()=>await list.getByRole('listitem').count()===preset.models.length,10000);
 await catalog.click();
 await chooser.waitFor({state:'detached'});
 await catalog.click();
 const search=pane.getByRole('searchbox',{name:'筛选内置模型'});
 await search.fill(model);
 assert.equal(await chooser.inputValue(),provider);
 // Re-selecting an already active option can also fire change. Keep the
 // current catalog and search, even though no effect will run for a new id.
 await chooser.selectOption(provider);
 assert.equal(await search.inputValue({timeout:2500}),model);
 assert.equal(await list.getByRole('listitem').count(),1);
 report.sameSelectionRetained=true;
 report.switchedVia=alternate.id;
 report.reopened=true;
 await list.getByText('已配置',{exact:true}).first().waitFor();
 assert.equal(await list.getByRole('listitem').count(),1);
 assert.equal(await picker.inputValue(),choice);
 assertNoKey(await human.locator('body').innerText());
 await human.screenshot({path:path.join(output,'selected-provider.png')});
 host.model=model;
 host.fixtureApiKey=apiKey;
 await reply(1);

 const runtime=path.join(host.managerHome,'runtime-home');
 const checkFiles=async()=>{
  for(const file of ['runtime-selection.json','manager-process.json','manager-lifecycle.jsonl','manager-worker.log','profiles/become-human-runtime/cordis.patch.yml']){
   const contents=await fs.readFile(path.join(runtime,file),'utf8');
   assertNoKey(contents);
  }
 };
 await checkFiles();
 const previous=await host.read('state');
 await button(page,'编辑 '+provider).click();
 await page.getByLabel('API 密钥',{exact:true}).first().fill(newKey);
 const rotatedAt=Date.now();
 await button(page,'保存').click();
 const changed=await until(async()=>{
  const current=await host.read('state').catch(()=>null);
  return current?.management&&current.setup?.modelSync?.state==='current'&&current.bootId!==previous.bootId&&current;
 },30000);
 report.rotateMs=Date.now()-rotatedAt;
 unchanged(changed,state);
 assertNoKey(changed);
 assert.equal(await picker.inputValue(),choice);
 const afterRotation=providers(await readPatch())[provider];
 assertNoKey(afterRotation);
 assert.deepEqual(afterRotation,saved);
 host.fixtureApiKey=newKey;
 await reply(2);
 await checkFiles();
 await button(page,'删除 '+provider).click();
 await match(page,'删除 '+provider+'？').waitFor();
 const removedAt=Date.now();
 await button(page,'删除 '+provider).last().click();
 const removed=await until(async()=>{
  const current=await host.read('state').catch(()=>null);
  if(!current?.management||current.setup.modelSync?.state!=='current'||current.management.allowedRoutes.some(r=>r.provider===provider))return false;
  return (await options()).some(r=>r.provider===provider&&r.model===model&&r.disabled)&&current;
 },30000);
 report.removeMs=Date.now()-removedAt;
 unchanged(removed,state);
 assertNoKey(removed);
 assert.equal(removed.management.execution.routes.foreground.provider,provider);
 assert.equal(await picker.inputValue(),choice);
 assert((await picker.locator('option:checked').textContent()).includes('已不可用'));
 assert.equal(await human.evaluate(()=>window.__dshEditorTest),marker);
 assert(!Object.hasOwn(providers(await readPatch()),provider));
 await list.getByText('未添加',{exact:true}).first().waitFor();
 assertNoKey(await human.locator('body').innerText());
 await human.screenshot({path:path.join(output,'removed-provider.png')});
 await catalog.click();
 await picker.selectOption(prior);
 await button(pane,'保存设置').click();
 await until(async()=>(await host.read('state')).management.execution.routes.foreground?.provider===host.provider,15000);
 await checkFiles();
 assert.equal(await picker.inputValue(),prior);
 assert.equal(host.calls.length,4);
 report.loopbackCalls=host.calls.length;
 assert.deepEqual(report.errors,[]);
 report.passed=true;
}finally{
 try{await browser?.close();}finally{await host.close();}
 report.finishedAt=new Date().toISOString();
 await fs.writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}

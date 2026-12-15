// Mount both management plugins with one synthetic DSH_HOME. The caller owns
// the transport and the sample profile, so no real IM or model is dispatched.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {apply,managerStoreHome} from '../plugins/become-human-web/manager.mjs';
import {resolveDshManifest,resolveDshEntry,webServiceEntry} from '../plugins/become-human-web/dsh-launch.mjs';
import {readSourceModelConfiguration} from '../plugins/become-human-web/source-models.mjs';

const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'human-manager-profiles-'));
const home=path.join(temp,'home');
const closed=[];
try{
 // Keep Web pinned to the installed Web CLI even when this test is run
 // inside Electron. Exercise the packaged version for the Desktop anchor.
 const hostRequire=createRequire(new URL('../plugins/become-human-web/manager.mjs',import.meta.url));
 const webAnchor=hostRequire.resolve('@deepseek-ai/dsh/package.json');
 const serverRequire=process.versions.electron?createRequire(resolveDshManifest()):hostRequire;
 const {WebServer}=await import(pathToFileURL(serverRequire.resolve('@deepseek-ai/dsh-host-webserver')));
 const desktopVersion=process.versions.electron?JSON.parse(await fs.readFile(resolveDshManifest(),'utf8')).version:'0.2.2-rc.3';
 const desktopAnchor=path.join(temp,'desktop-install','package.json');
 await fs.mkdir(path.dirname(desktopAnchor),{recursive:true});
 await fs.writeFile(desktopAnchor,JSON.stringify({name:'@deepseek-ai/dsh',version:desktopVersion}));
 function host(){
  const routes=new Map();
  const webServer={exact:new Map(),prefixes:new Map(),port:0,register:WebServer.prototype.register};
  return {routes,webServer};
 }
 async function mount(name,{routes,webServer}=host()){
  const im=[];
  const dir=name==='desktop'?path.join(temp,'desktop-project'):path.join(home,'profiles',name);
  await fs.mkdir(dir,{recursive:true});
  const ctx={
   profileContext:{name,dir,home,installAnchor:name==='desktop'?desktopAnchor:webAnchor},
   connection:{fetch:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path);}},authenticatedUrl:url=>url},
   webServer,get(){},provide(){},
   plugin(_plugin,options){im.push(options.dshHome);},effect(factory){closed.push(factory());},
  };
  await apply(ctx,{});
  const state=await (await routes.get('/api/become-human/state').fetch()).json();
  return {setup:state.setup,im:im[0],root:path.join(managerStoreHome(home,name),'become-human-manager')};
 }
 const shared=host();
 await mount('desktop',shared);
 await closed.pop()();
 await mount('desktop',shared);
 await closed.pop()();
 assert.equal(shared.webServer.exact.size,0);
 assert.equal(shared.routes.size,0);
 const other={kind:'exact',path:'/become-human',handler(){}};
 const removeOther=shared.webServer.register(other);
 await assert.rejects(mount('desktop',shared),/duplicate exact route/);
 assert.deepEqual([...shared.webServer.exact.values()],[other]);
 assert.equal(shared.routes.size,0);
 removeOther();
 const web=await mount('web'),desktop=await mount('desktop',shared);
 const directory=path.join(home,'profiles','web');
 const route=(model)=>({api:'openai-completions',apiKeyEnv:'HUMAN_PROBE_KEY',baseURL:'http://127.0.0.1:9876/v1',models:[{id:model,name:model}]});
 await fs.writeFile(path.join(directory,'cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{first:route('first-model'),second:route('second-model')}}},{id:'agent-default-model',config:{provider:'first',model:'first-model'}}]));
 await fs.writeFile(path.join(home,'.env'),'HUMAN_PROBE_KEY=synthetic-only\n');
 for(const [overrides,provider,model] of [[{},'first','first-model'],[{provider:'second'},'second','second-model'],[{model:'second-model'},'second','second-model']]){
  const source=await readSourceModelConfiguration({sourceHome:home,sourceInstallAnchor:webAnchor,sourceProfile:'web',sourceCwd:home,...overrides});
  assert.deepEqual(source.defaultRoute,{provider,model});
 }
 assert.equal(web.root,path.join(home,'become-human-manager'));
 for(const [profile,version,host] of [['web','0.2.0-rc.2',web],['desktop',desktopVersion,desktop]]){
  assert.equal(host.setup.environment.sourceProfile,profile);
  assert.equal(host.setup.environment.dsh,version);
  assert.equal(host.setup.environment.supported,true);
  assert.equal(host.setup.required,true);assert.equal(host.im,path.join(host.root,'im-home'));
  await fs.access(path.join(host.root,'remote.sqlite'));
  await fs.access(path.join(path.dirname(host.root),'.human-running.lock'));
 }
 assert.notEqual(web.root,desktop.root);
 await fs.access(path.join(web.root,'launch.json'));
 assert.equal(webServiceEntry(home,'web'),resolveDshEntry(webAnchor));
 await assert.rejects(fs.access(path.join(desktop.root,'launch.json')),{code:'ENOENT'});
 console.log('Web rc.2 and Desktop '+desktopVersion+' setup, routes, data homes, leases and IM state passed under a shared synthetic DSH_HOME.');
}finally{
 for(const close of closed.reverse())await close();
 await fs.rm(temp,{recursive:true,force:true});
}

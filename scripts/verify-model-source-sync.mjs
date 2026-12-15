// No network, actual DSH composition and local installed provider catalog.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {readBuiltinModelCatalog,readSourceModelConfiguration} from '../plugins/become-human-web/source-models.mjs';
import {readSourceCredentialReferences} from '../plugins/become-human-web/source-credentials.mjs';
import {ModelSourceSync} from '../plugins/become-human-web/model-source-sync.mjs';
import {assertCurrentModelRoute} from '../plugins/become-human/model-policy.mjs';

const tmp=await fs.realpath(os.tmpdir()),home=await fs.mkdtemp(path.join(tmp,'human-model-sync-'));
const config={sourceHome:home,sourceProfile:process.versions.electron?'desktop':'web',sourceCwd:home};
const patch=providers=>fs.writeFile(path.join(home,'cordis.patch.yml'),JSON.stringify([
  {id:'llm-pi-ai',config:{providers}},{id:'agent-default-model',config:{provider:'deepseek',model:'deepseek-chat'}},
]));
const savedKey=randomUUID(),grant=randomUUID();
const vault=value=>fs.writeFile(path.join(home,'.credentials.yaml'),JSON.stringify({version:1,records:{
  'llm-pi-ai/deepseek':{kind:'api-key',key:value},'llm-pi-ai/openai':{kind:'grant',payload:{opaque:grant}},
},refs:{BH_FAKE_VALUE:savedKey}}));
let passed=0;
try{
 if(process.versions.electron){
   const dir=path.join(home,'profiles','desktop');
   await fs.mkdir(dir,{recursive:true});
   await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({name:'human-desktop-sync',private:true,type:'module',dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
 }
 const catalog=await readBuiltinModelCatalog(config);
 assert(catalog.providers.some(item=>item.id==='qwen-token-plan-cn'&&item.count>0));passed++;
 assert.equal(catalog.providers.length,new Set(catalog.providers.map(p=>p.id)).size);
 assert(catalog.providers.every(item=>Object.keys(item).sort().join('/')==='count/id/name'));passed++;
 const selected=await readBuiltinModelCatalog(config,'deepseek');
 assert.equal(selected.models.length,catalog.providers.find(p=>p.id==='deepseek').count);
 assert(selected.models.every(item=>Object.keys(item).sort().join('/')==='id/name'));passed++;
 await assert.rejects(()=>readBuiltinModelCatalog(config,'__proto__'),/SOURCE_PROVIDER_UNKNOWN/);passed++;
 await vault(savedKey);await patch({deepseek:{},openai:{},'qwen-token-plan-cn':{apiKeyEnv:'BH_FAKE_VALUE'}});
 const source=await readSourceModelConfiguration(config);
 assert(source.models.some(m=>m.provider==='deepseek'&&m.credentialReady));passed++;
 assert(source.models.some(m=>m.provider==='openai'&&!m.credentialReady));passed++;
 assert(source.models.some(m=>m.provider==='qwen-token-plan-cn'&&m.credentialReady));passed++;
 const ref=source.readyProviders.deepseek.apiKeyEnv;
 assert.equal((await readSourceCredentialReferences(config,[ref],source.recordRefs)).get(ref),savedKey);passed++;
 assert(!JSON.stringify(source).includes(savedKey)&&!JSON.stringify(source).includes(grant));
 assert(!Object.keys(source).includes('runtimeRevision'));passed++;
 const first=source.models.find(m=>m.provider==='deepseek');
 assert(source.inherited.get(JSON.stringify(['deepseek',first.model]))?.api);passed++;
 const implicitKey=randomUUID();
 await fs.writeFile(path.join(home,'.env'),'QWEN_TOKEN_PLAN_CN_API_KEY='+implicitKey+'\nOPENAI_API_KEY='+implicitKey+'\nDEEPSEEK_API_KEY='+implicitKey+'\n');
 const isolated={...config,sourceLaunchEnvironment:{get:()=>undefined,getFrom:()=>undefined}};
 await patch({deepseek:{},openai:{},'qwen-token-plan-cn':{}});
 const ambient=await readSourceModelConfiguration(isolated);
 const name=ambient.readyProviders['qwen-token-plan-cn']?.apiKeyEnv;
 const ambientKeys=await readSourceCredentialReferences(isolated,[ref,name],ambient.recordRefs);
 assert.equal(ambientKeys.get(name),implicitKey);passed++;
 assert.equal(ambientKeys.get(ref),savedKey);passed++;
 assert(!ambient.models.some(m=>m.provider==='openai'&&m.credentialReady));passed++;
 assert(!JSON.stringify(ambient).includes(implicitKey));passed++;
 await patch({'qwen-token-plan-cn':{baseURL:'http://127.0.0.1:1/test-other-endpoint'}});
 const repointed=await readSourceModelConfiguration(isolated);
 assert(!repointed.models.some(m=>m.provider==='qwen-token-plan-cn'&&m.credentialReady));passed++;
 await fs.writeFile(path.join(home,'.env'),'');
 await patch({deepseek:{},openai:{},'qwen-token-plan-cn':{apiKeyEnv:'BH_FAKE_VALUE'}});
 const changed=randomUUID();await vault(changed);const second=await readSourceModelConfiguration(config);
 assert.notEqual(second.runtimeRevision,source.runtimeRevision);passed++;
 await patch({deepseek:{modelOverrides:{[first.model]:{name:'Synthetic Override'}}}});
 const modified=await readSourceModelConfiguration(config);
 assert.equal(modified.models.find(m=>m.provider==='deepseek'&&m.model===first.model)?.modelLabel,'Synthetic Override');
 assert.equal(modified.readyProviders.deepseek.models,undefined);passed++;
 await patch({deepseek:{apiKeyEnv:'NO_SUCH_SYNTHETIC_REF',models:[{id:first.model}]}});
 const explicit=await readSourceModelConfiguration(config);
 assert(!explicit.models.some(m=>m.provider==='deepseek'&&m.credentialReady));passed++;
 await patch({many:{api:'openai-completions',baseURL:'http://127.0.0.1:1/v1',apiKeyEnv:'BH_FAKE_VALUE',models:Array.from({length:530},(_,n)=>({id:'large-'+n}))},deepseek:{}});
 const large=await readSourceModelConfiguration(config);
 assert(large.models.some(m=>m.provider==='many'&&m.model==='large-529')&&large.models.some(m=>m.provider==='deepseek'));passed++;
 const route={provider:'old',model:'m'},key=JSON.stringify([route.provider,route.model]);
 const factory={config:{allowedRoutes:[route]},blockedModelRoutes:new Set([key])};
 assert.throws(()=>assertCurrentModelRoute(factory,route),/MODEL_ROUTE_UNAVAILABLE/);passed++;
 const state={sessionId:'s',desired:'running',driveMode:'continuous',agentBusy:true,inbox:0};
 let closed=0,started=0,restricted=0,stamp='a';
 const runtime={config,cookie:'test',allowedRoutes:[route],modelRevision:'old',state:async()=>state,recordLifecycle(){},
   async control(input){assert.equal(input.op,'model-source-restrict');restricted++;},
   async close(options){assert(options.preserveRun&&options.idleState===state);closed++;},
   async start(){started++;this.modelRevision=source.runtimeRevision;}};
 const onboarding={supported:true,required:false,refresh:async next=>{onboarding.models=next.models;}};
 const sync=new ModelSourceSync({runtime,onboarding,remote:{queueControl:fn=>fn()},read:async()=>source,probe:async()=>stamp,canApply:()=>true});
 await sync.check(true);assert.equal(onboarding.modelSync.state,'waiting');assert.equal(closed,0);assert.equal(restricted,1);passed++;
 state.agentBusy=false;state.inbox=1;await sync.check(true);assert.equal(closed,0);passed++;
 state.inbox=0;await sync.check(true);assert.equal(closed,1);assert.equal(started,1);passed++;
 await sync.check(true);assert.equal(started,1);passed++;
 sync.read=async()=>{throw Error(savedKey);};
 await sync.check(true);assert.equal(onboarding.modelSync.state,'error');assert(!JSON.stringify(onboarding).includes(savedKey));assert.equal(closed,1);passed++;
 sync.read=async()=>source;
 let reads=0;
 const deferred=new ModelSourceSync({runtime,onboarding,remote:{queueControl:fn=>fn()},read:async()=>{reads++;return source;},probe:async()=>stamp,now:()=>ms,canApply:()=>false});
 let ms=1000;runtime.modelRevision='stale';await deferred.check();
 ms+=2000;await deferred.check();assert.equal(reads,1);passed++;
 stamp='b';ms+=2000;await deferred.check();assert.equal(reads,2);passed++;
 const before=started;
 const offline={...runtime,cookie:null,lastError:'MODEL_CREDENTIAL_MISSING',modelRevision:null};
 const restarting=new ModelSourceSync({runtime:offline,onboarding,remote:{queueControl:fn=>fn()},read:async()=>source,probe:async()=>stamp,canApply:()=>true});
 await restarting.check(true);assert.equal(started,before+1);passed++;
 // Hold a state read between the worker response and the manager's IM read.
 // Publishing the new setup here used to pair 'missing' with one old route.
 const view={models:[route],modelSync:{state:'current'},describe(){return {models:this.models,modelSync:this.modelSync};}};
 const pendingSync=new ModelSourceSync({runtime,onboarding:view});
 let passes=0;
 const response=await pendingSync.snapshot(async setup=>{
   const allowedRoutes=passes++===0?[route]:[];
   if(passes===1){view.models=[];pendingSync.report('missing','MODEL_CREDENTIAL_MISSING');}
   return {allowedRoutes,setup};
 });
 assert.equal(passes,2);assert.equal(response.setup.modelSync.state,'missing');assert.deepEqual(response.allowedRoutes,[]);passed++;
 let swaps=0;
 const worker=await pendingSync.snapshot(async()=>{const initial=runtime.child;if(!swaps++)runtime.child={};return initial;});
 assert.equal(swaps,2);assert.equal(worker,runtime.child);passed++;
 let churn=0;
 const last=await pendingSync.snapshot(async setup=>{pendingSync.report('waiting');churn++;return setup.modelSync;});
 assert.equal(churn,3);assert.notEqual(last,view.modelSync);passed++;
 console.log(JSON.stringify({suite:'model-source-sync',passed,failed:0}));
}finally{
 assert.equal(path.dirname(home),tmp);await fs.rm(home,{recursive:true,force:true});
}

import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {RuntimeSupervisor} from '../plugins/become-human-web/supervisor.mjs';
import {RuntimeExtensions} from '../plugins/become-human-web/extensions.mjs';

export async function startFixture(dir){
  const sourceHome=path.join(dir,'host'),runtimeHome=path.join(dir,'runtime');
  await fs.mkdir(sourceHome,{recursive:true});
  const provider='test-local',model='isolated',runtimeProfile='isolated';
  await fs.writeFile(path.join(sourceHome,'cordis.patch.yml'),JSON.stringify([
    {id:'llm-pi-ai',config:{providers:{[provider]:{api:'openai-completions',baseURL:'http://127.0.0.1:1/v1',apiKeyEnv:'BH_DELIVERY_TEST',models:[{id:model}]}}}},
    {id:'agent-default-model',config:{provider,model}}]));
  await fs.writeFile(path.join(sourceHome,'.credentials.yaml'),JSON.stringify({version:1,refs:{BH_DELIVERY_TEST:randomUUID()}}));
  const runtime=new RuntimeSupervisor({sourceHome,sourceProfile:'web',sourceCwd:sourceHome,runtimeHome,runtimeProfile,provider,model,
    interactiveOnly:true,intervalMs:600000,tokenBudget:40000,budgetRound:'test-delivery',maxCycles:1});
  try{
    await runtime.start();
    const ready=await runtime.state();assert(ready.sessionId);assert(ready.bootId);assert.equal(ready.desired,'paused');
    const remote={stopRuntime:options=>runtime.close(options),controlRuntime:input=>runtime.control(input)};
    const profile=path.join(runtimeHome,'profiles',runtimeProfile);
    await fs.writeFile(path.join(profile,'.npmrc'),'registry=http://127.0.0.1:1/\nfetch-retries=0\n');
    const createExtensions=()=>new RuntimeExtensions({root:path.join(dir,'manager'),runtime,remote,
      cliOptions:['--offline','--fetch-retries=0','--store-dir='+path.join(dir,'store'),'--cache-dir='+path.join(dir,'cache')]}).init();
    return {runtime,sessionId:ready.sessionId,extensions:await createExtensions(),profile,createExtensions};
  }catch(e){await runtime.close();throw e;}
}

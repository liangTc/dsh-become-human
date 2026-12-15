import {isDeepStrictEqual} from 'node:util';
import {ControlJournal} from './driver.mjs';
import {ToolExecutor} from './tool-executor.mjs';
import {pluginResourceId} from './plugin-lifecycle.mjs';
import {developmentSample} from './development-sample.mjs';

// Run the currently registered implementation through the normal executor.
// Its sample job, inputs, results and audit rows exist only for this check.
// Plugins remain trusted local code. This is not a sandbox for unknown code.
export async function probeDevelopment(factory,id,input,valid){
  const owner=input.owner,sample=developmentSample(input.sample);
  if(!sample||!['business','restart'].includes(input.stage)||!/^[-a-f0-9]{36}$/.test(input.taskId)||!/^([a-f0-9]{64})$/.test(input.approvalDigest))throw Error('DEVELOPMENT_SAMPLE_INVALID');
  const entry=factory.plugins.entries.get(owner),tool=pluginResourceId(owner,sample.capability);
  const adapter=factory.tools.registry.get(tool),d=adapter?.definition;
  if(!entry||entry.disposed||!adapter||entry.capabilities?.get(sample.capability)!==adapter)throw Error('DEVELOPMENT_SAMPLE_NOT_REGISTERED');
  if(d.effect!=='read'||d.backend!=='local'||d.externalModel||!d.retrySafe||
    !['explicit-input','provided-text-only','provided-input-only'].includes(d.scope)||typeof adapter.scope==='function'||
    adapter.prepare||adapter.assertTarget||adapter.assertPrepared||!factory.tools.enabled(adapter,id))throw Error('DEVELOPMENT_SAMPLE_UNSAFE');
  const policy=factory.tools.configuration(id);
  const guard=()=>{
    valid();
    if(entry.disposed||factory.tools.registry.get(tool)!==adapter||factory.tools.configuration(id).revision!==policy.revision||!factory.tools.enabled(adapter,id))throw Error('DEVELOPMENT_SAMPLE_CHANGED');
  };
  guard();
  const temp=new ControlJournal(':memory:');
  try{
    temp.ensure(id);
    const executor=new ToolExecutor(temp);
    executor.configuration=()=>structuredClone(policy);
    executor.registry.set(tool,adapter);
    const job=executor.submit(id,{tool,input:JSON.parse(sample.inputJson),requestId:'sample-'+input.stage+'-'+input.taskId});
    const outcome=await executor.execute(id,job.id,{valid:guard,signal:AbortSignal.timeout(10000)});
    guard();
    if(outcome.status!=='completed')throw Error('DEVELOPMENT_SAMPLE_FAILED');
    if(!isDeepStrictEqual(outcome.result,JSON.parse(sample.expectedJson)))throw Error('DEVELOPMENT_SAMPLE_MISMATCH');
    return {stage:input.stage,taskId:input.taskId,definitionHash:adapter.definitionHash,matched:true};
  }catch(error){
    if(['DEVELOPMENT_SAMPLE_CHANGED','DEVELOPMENT_SAMPLE_MISMATCH'].includes(error?.message))throw error;
    throw Error('DEVELOPMENT_SAMPLE_FAILED');
  }finally{temp.close();}
}

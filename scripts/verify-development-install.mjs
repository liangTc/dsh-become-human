// Isolated integration. The proposal decision and generated source are deterministic
// fixtures. The approval, verifier, installer, worker, registry and calls are real.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import {archive} from './test-tar-fixture.mjs';
import {startFixture} from './extension-test-host.mjs';
import {PluginDevelopment} from '../plugins/become-human-web/plugin-development.mjs';
import {createHostCapabilities} from '../plugins/become-human-web/host-capabilities.mjs';
import {verificationBootstrap} from '../plugins/become-human-web/plugin-development-bootstrap.mjs';
import {BehaviorRegistry} from '../plugins/become-human/behaviors.mjs';
import {registerPluginDevelopmentCapability,pluginDevelopmentBehavior} from '../plugins/become-human/capability-plugin-development.mjs';
import {validateDevelopmentRequirements} from '../plugins/become-human/development-requirements.mjs';
import {validateCapabilityInput} from '../plugins/become-human/capability-schema.mjs';
const exec=promisify(execFile);
const tmp=await fs.realpath(process.env.BH_TEST_TMP??os.tmpdir());
const root=await fs.mkdtemp(path.join(tmp,'human-delivery-'));
const args=process.argv.slice(2);
const passes=args.includes('--matrix')?3:1;
const results=[];
const fingerprint=x=>createHash('sha256').update(x).digest('hex');
const examples=[
  {id:'parse-log',need:'解析文本日志内的报错行',fn:({text})=>({errors:text.split('\n').filter(s=>s.startsWith('ERROR '))}),
    text:'INFO ready\nERROR No rows\nERROR Retry failed',expected:{errors:['ERROR No rows','ERROR Retry failed']},edge:{errors:[]}},
  {id:'count-list',need:'统计清单中的非空项和已完成项',fn:({text})=>{const items=text.split('\n').map(s=>s.trim()).filter(Boolean);return {total:items.length,done:items.filter(s=>/^\[x\]/i.test(s)).length};},
    text:'[x] 已交\n\n[ ] 待交\n[X] 已完成',expected:{total:3,done:2},edge:{total:0,done:0}},
  {id:'check-format',need:'校验以 INV 开头的六位编号',fn:({text})=>({valid:/^INV-\d{6}$/.test(text)}),
    text:'INV-243982',expected:{valid:true},edge:{valid:false}}
];
function sampleFor(example){return {capability:example.id,inputJson:JSON.stringify({text:example.text}),expectedJson:JSON.stringify(example.expected)};}
async function develop(task,example,mode){
  const workspace=task.developmentInput.workspace,name=task.packageName;
  const spec=JSON.parse(await fs.readFile(path.join(workspace,'.human-development.json'),'utf8'));
  assert.deepEqual(spec.sample,sampleFor(example));assert.equal(spec.approvalDigest,task.approvalDigest);
  const manifest={name,version:'0.1.0',type:'module',main:'index.mjs',dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1},development:{taskId:task.id,approvalDigest:task.approvalDigest}}}};
  const descriptor={version:1,description:example.need,inputSchema:{type:'object',additionalProperties:false,properties:{text:{type:'string',maxLength:2000}},required:['text']},
    backend:'local',scope:'provided-input-only',effect:'read',timeoutMs:1000,retrySafe:true,autonomous:false};
  const source=[
    "export const name="+JSON.stringify(name)+";export const inject=['humanPlugins'];",
    "export function apply(ctx){ctx.effect(()=>{const plugin=ctx.humanPlugins.register(name,{version:1,title:'Isolated sample',capabilities:[{id:'"+example.id+"',",
    "descriptor:{..."+JSON.stringify(descriptor)+",execute:"+(mode==='wrong'?'()=>('+JSON.stringify(example.edge)+')':example.fn.toString())+"}}]});return ()=>plugin.dispose();});}"
  ].join('\n');
  const patch='- insert:\n    - id: human-extension.fixture-'+task.id+'\n      name: '+name+'\n';
  const bytes=archive({'package.json':JSON.stringify(manifest),'index.mjs':source,'cordis.patch.yml':patch});
  await fs.writeFile(path.join(workspace,'plugin.tgz'),bytes);
  await fs.mkdir(path.join(workspace,'test'));
  const test=[
    "import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import zlib from 'node:zlib';",
    "test('packed capability, boundary case and cleanup',async()=>{",
    "const tar=zlib.gunzipSync(fs.readFileSync(new URL('../plugin.tgz',import.meta.url)));",
    "const size=parseInt(tar.subarray(124,135).toString(),8),offset=512+Math.ceil(size/512)*512;",
    "assert.equal(tar.subarray(offset,offset+17).toString(),'package/index.mjs');",
    "const entry=tar.subarray(offset+512,offset+512+parseInt(tar.subarray(offset+124,offset+135).toString(),8));",
    "const plugin=await import('data:text/javascript;base64,'+entry.toString('base64'));let descriptor,dispose,disposed=false;",
    "plugin.apply({effect(fn){dispose=fn();},humanPlugins:{register(name,d){descriptor=d.capabilities[0].descriptor;return {dispose(){disposed=true;}}}}});",
    "assert.equal(descriptor.inputSchema.additionalProperties,false);assert.deepEqual(await descriptor.execute({text:''}),"+JSON.stringify(example.edge)+");",
    mode==='wrong'?'':"assert.deepEqual(await descriptor.execute("+spec.sample.inputJson+"),"+spec.sample.expectedJson+");",
    "dispose();assert(disposed);});"
  ].join('\n');
  await fs.writeFile(path.join(workspace,'test/plugin.test.mjs'),test);
  const {stdout}=await exec(process.execPath,['-e',verificationBootstrap,path.join(workspace,'.human-verify.mjs'),task.verifierSha256],{cwd:workspace,windowsHide:true,timeout:60000});
  assert.match(stdout,/HUMAN_PLUGIN_VERIFIED /);
  return {stdout,digest:fingerprint(bytes)};
}
async function exercise(f,dir,example,round,mode='ok'){
  const {runtime,sessionId,extensions}=f,events=[],live=new Map(),metadata=new Map();
  const sessionController={
    async create({sessionId,cwd}){live.set(sessionId,{id:sessionId,header:{id:sessionId,cwd}});return {sessionId};},
    async rename({title}){return {title};},async prompt(){return {accepted:true};},
    async list(){return {items:[...live.values()].map(s=>({sessionId:s.id,cwd:s.header.cwd}))};},
    async inspect(id){return {meta:live.get(id).header,events};}
  };
  const getHumanSessionId=async()=>sessionId;
  const host=createHostCapabilities({sessionController,sessions:{get:id=>live.get(id),flush:async()=>true}},{getHumanSessionId,receiptDirectory:dir});
  const matter={id:'pending-'+example.id+'-'+round,version:1,origin:'agent',status:'watching',refs:[],title:example.need,expectedOutcome:'本地文本检查'};
  const factory={behaviors:new BehaviorRegistry(),autonomy:{quiet:()=>false},
    journal:{assertAdmitted(){},db:{prepare:()=>({get:()=>({request:JSON.stringify({context:{developmentRequirementMatters:[{id:matter.id,version:1}]}})})})},
      value:(_id,key,fallback)=>metadata.get(key)??fallback,put:(_id,key,value)=>metadata.set(key,value),audit(){}},
    cognition:{listMatters:()=>({items:[matter]}),getMatter:()=>matter},goals:{list:()=>[]}};
  const service=await new PluginDevelopment({root:dir,hostCapabilities:host,getHumanSessionId,extensions,getHumanState:()=>runtime.state('runtime-status'),
    validateRequirementBasis:(id,basis)=>validateDevelopmentRequirements(factory,id,basis)}).init();
  const dispose=registerPluginDevelopmentCapability({register:()=>()=>{}},{factory,request:(operation,input,{context})=>{
    assert.equal(operation,'plugin-development-propose');return service.propose({...input,requestId:context.requestId,sessionId});}});
  const agent={factory,id:sessionId},behavior=factory.behaviors.providers.get(pluginDevelopmentBehavior);
  const input={packageName:'human-test-'+example.id+'-'+randomUUID().slice(0,8),need:example.need,expectedOutcome:'返回与样例结构一致的 JSON',scope:'仅本次提供的文本',
    requirementKind:'agent-proposal',matterId:matter.id,sample:sampleFor(example)};
  const read=runtime.read.bind(runtime);let installed=false;
  try{
    assert.equal(behavior.opportunities(agent,{now:Date.now(),settings:{enabled:true}}).length,1);
    const {proposalId:id}=await behavior.execute(agent,validateCapabilityInput(behavior.inputSchema,input),{task:{id:randomUUID(),checkpoint:{}},valid(){}});
    const review=await service.review({sessionId,id});assert.equal(review.proposal.status,'proposed');assert.deepEqual(review.proposal.sample,input.sample);
    await service.advance();assert.equal(live.size,0);
    await service.approve({sessionId,id,reviewDigest:review.reviewDigest,approved:true,installApproved:true});
    const tick=async()=>{service.nextCheckAt=0;await service.advance();return service.get(id,sessionId);};
    const task=await tick();assert.equal(task.status,'developing',task.error);assert.equal(live.size,1);
    const {stdout,digest}=await develop(task,example,mode);
    events.push({seq:1,type:'turn/start',data:{turn:1}},
      {seq:2,type:'tool/call',data:{name:'pwsh',callId:'verify',arguments:JSON.stringify({workdir:task.developmentInput.workspace,command:task.verificationCommand})}},
      {seq:3,type:'tool/result',data:{message:{role:'tool',source:{kind:'tool',callId:'verify'},toolCallId:'verify',content:[{type:'text',text:stdout}]}}},
      {seq:4,type:'turn/end',data:{turn:1}});
    const before=await runtime.state();
    if(mode==='restart-loss'||mode==='registration'){
      let first;
      runtime.read=async data=>{
        const rows=await read(data);
        if(data.kind!=='plugin-catalog'||!rows.some(x=>x.owner===input.packageName))return rows;
        first??=runtime.child.pid;
        return mode==='registration'||first!==runtime.child.pid?rows.filter(x=>x.owner!==input.packageName):rows;
      };
    }
    const pending=await tick();assert.equal(pending.status,'installing',pending.error);assert.equal(pending.artifact.sha256,digest);
    await extensions.active;const outcome=await tick(),model=(await service.listForModel(sessionId)).items[0];
    const after=await runtime.state();assert.notEqual(before.bootId,after.bootId);assert.equal(after.sessionId,sessionId);
    const catalog=await read({kind:'plugin-catalog',sessionId});
    installed=catalog.some(x=>x.owner===input.packageName);
    const result={example:example.id,round,mode,status:outcome.status,error:outcome.error??null,stages:outcome.delivery?.stages,recovery:outcome.recovery?.status,
      promptBytes:outcome.promptBytes,specBytes:outcome.specBytes,hostUsage:outcome.hostUsage};
    console.log(JSON.stringify(result));
    if(mode==='ok'){
      assert.equal(outcome.status,'completed',outcome.error);assert.equal(model.verification,'passed');assert(installed);
      assert.equal(after.desired,before.desired);
      for(const stage of ['install','registration','business','restart'])assert.equal(outcome.delivery.stages[stage].status,'passed');
    }else{
      assert.equal(outcome.status,'failed');assert.equal(model.verification,'failed');assert(!installed);assert.equal(outcome.recovery?.status,'restored');
      assert.equal(outcome.delivery.stages[mode==='wrong'?'business':mode==='restart-loss'?'restart':'registration'].status,'failed');
      if(mode==='wrong')assert.equal(outcome.error,'DEVELOPMENT_SAMPLE_MISMATCH');
      assert.equal(after.desired,'paused');
    }
    assert.equal((await tick()).status,outcome.status);assert.equal(extensions.jobs.length,1);
    results.push(result);
  }finally{runtime.read=read;dispose();await service.close();await host.close();}
}
async function one(example,round,mode){
  const dir=await fs.mkdtemp(path.join(root,'run-'));
  const f=await startFixture(dir);
  try{await exercise(f,dir,example,round,mode);}
  finally{await f.extensions.close();await f.runtime.close();}
}
try{
  const failures=[];
  for(let i=1;i<=passes;i++)for(const example of (args.includes('--first')?[examples[0]]:examples)){
    try{await one(example,i,args.includes('--wrong')?'wrong':'ok');}catch(error){failures.push(error);console.error(example.id,i,error.stack);if(!results.length)throw error;}
  }
  if(args.includes('--matrix'))for(const mode of ['wrong','registration','restart-loss']){
    try{await one(examples[0],1,mode);}catch(error){failures.push(error);console.error(mode,error.stack);}
  }
  console.log(JSON.stringify({passed:results.length,failed:failures.length,developer:'deterministic-fixture',worker:'isolated DSH',paidCalls:0}));
  if(failures.length)process.exitCode=1;
}finally{
  assert.equal(path.dirname(root),tmp);assert(path.basename(root).startsWith('human-delivery-'));
  await fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:200});
}

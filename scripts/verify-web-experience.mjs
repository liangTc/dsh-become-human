import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {saveConfiguration,configurationOperations} from '../plugins/become-human-web/configuration-save.mjs';
import {extensionPages,activeExtensionPages} from '../plugins/become-human-web/extension-pages.mjs';
import {UnreadMessages} from '../plugins/become-human-web/unread-messages.mjs';
const cases=[];
async function check(name,fn){await fn();cases.push(name);}
function fixture(patch={}){
 const state={sessionId:'same-session',desired:'running',driveMode:'continuous',cancelEpoch:7,agentBusy:false,autonomy:{paused:false},management:{revision:3},...patch},calls=[];
 const runtime={state:async()=>structuredClone(state),control:async command=>{calls.push(command.op);if(command.op==='pause'){state.desired='paused';state.cancelEpoch++;}else if(command.op==='start'){assert.equal(command.expectedEpoch,state.cancelEpoch);state.desired='running';}else state.management.revision++;}};
 const remote={maintenance:false,queueControl:fn=>fn(),blockWake:reason=>calls.push(reason)};
 return {state,calls,runtime,remote,input:{sessionId:state.sessionId,command:{op:'profile-save',expectedRevision:3}}};
}
await check('Running configuration resumes the same session',async()=>{const f=fixture();await saveConfiguration(f);assert.deepEqual(f.calls,['pause','profile-save','start']);assert.equal(f.state.desired,'running');assert.equal(f.remote.maintenance,false);});
await check('User-paused run stays paused',async()=>{const f=fixture({desired:'paused'});await saveConfiguration(f);assert.deepEqual(f.calls,['profile-save']);});
await check('Autonomy protection is retained',async()=>{const f=fixture({autonomy:{paused:true}});await saveConfiguration(f);assert.equal(f.state.autonomy.paused,true);});
await check('Busy execution is not interrupted',async()=>{const f=fixture({agentBusy:true});await assert.rejects(()=>saveConfiguration(f),/AGENT_BUSY/);assert.deepEqual(f.calls,[]);});
await check('Stale revision is rejected before pausing',async()=>{const f=fixture();f.input.command.expectedRevision=2;await assert.rejects(()=>saveConfiguration(f),/STALE_CONFIGURATION/);assert.deepEqual(f.calls,[]);});
await check('Work observation uses its own signed settings revision during a continuous run',async()=>{
 const f=fixture({workObservation:{settingsRevision:0,revision:47}});
 f.input.command={op:'work-observation-configure',expectedRevision:0,settings:{enabled:true,directories:[]}};
 const control=f.runtime.control;
 f.runtime.control=async command=>{
   if(command.op==='work-observation-configure')assert.equal(command.expectedRevision,f.state.workObservation.settingsRevision);
   return control(command);
 };
 await saveConfiguration(f);assert.deepEqual(f.calls,['pause','work-observation-configure','start']);
});
await check('Stale or missing work settings revisions cannot interrupt a running session',async()=>{
 for(const [settingsRevision,expectedRevision] of [[4,3],[4,undefined],[undefined,undefined]]){
   const f=fixture({workObservation:{settingsRevision,revision:3}});
   f.input.command={op:'work-observation-configure',expectedRevision,settings:{enabled:false}};
   await assert.rejects(()=>saveConfiguration(f),/STALE_WORK_OBSERVATION_POLICY/);
   assert.deepEqual(f.calls,[]);assert.equal(f.state.desired,'running');
 }
});
await check('Stale session is rejected before pausing',async()=>{const f=fixture();f.input.sessionId='other';await assert.rejects(()=>saveConfiguration(f),/STALE_SESSION/);assert.deepEqual(f.calls,[]);});
await check('Dangerous operations cannot enter configuration save',async()=>{const f=fixture();f.input.command.op='session-delete-confirm';await assert.rejects(()=>saveConfiguration(f),/INVALID_CONFIGURATION_OPERATION/);assert.deepEqual(f.calls,[]);});
await check('Uncertain save failure does not restart',async()=>{const f=fixture(),control=f.runtime.control;f.runtime.control=async c=>{if(c.op==='profile-save')throw Error('WORKER_UNAVAILABLE');return control(c);};await assert.rejects(()=>saveConfiguration(f),/WORKER_UNAVAILABLE/);assert.equal(f.state.desired,'paused');assert.equal(f.remote.maintenance,false);assert(!f.calls.includes('start'));});
await check('Changed epoch cannot be resumed',async()=>{const f=fixture(),control=f.runtime.control;f.runtime.control=async c=>{await control(c);if(c.op==='profile-save')f.state.cancelEpoch++;};await assert.rejects(()=>saveConfiguration(f),/NOT_RESUMED/);assert(!f.calls.includes('start'));});
await check('Bounded manual runs are not turned into continuous runs',async()=>{const f=fixture({driveMode:'bounded'});await assert.rejects(()=>saveConfiguration(f),/PAUSE_REQUIRED/);assert.deepEqual(f.calls,[]);});
const nodes=[{id:'human-extension.example',disabled:false}],page={id:'overview',version:1,nodeId:nodes[0].id,title:'Example',blocks:[{type:'text',text:'Hello'},{type:'list',items:['one']},{type:'runtime-status'}]},manifest={name:'example',dsh:{human:{pages:[page]}}};
await check('Page declarations are validated and namespaced',()=>{const pages=extensionPages(manifest,nodes);const result=activeExtensionPages([{name:'example',version:'1',manageable:true,registered:true,nodes,pages}]);assert.equal(result[0].key,'example:overview');});
await check('Disabled and removed extensions expose no pages',()=>{const pages=extensionPages(manifest,nodes);assert.deepEqual(activeExtensionPages([{name:'example',manageable:true,registered:true,nodes:[{...nodes[0],disabled:true}],pages}]),[]);assert.deepEqual(activeExtensionPages([]),[]);assert.deepEqual(activeExtensionPages([{name:'example',manageable:false,registered:false,nodes,pages}]),[]);});
await check('Scripts, foreign nodes, duplicates and oversized declarations reject',()=>{for(const pages of [[{...page,blocks:[{type:'html',text:'<script/>'}]}],[{...page,nodeId:'host.core'}],[page,page],[{...page,title:'x'.repeat(65)}]])assert.throws(()=>extensionPages({dsh:{human:{pages}}},nodes),/EXTENSION_PAGE_INVALID/);});
// Execute the actual client class without loading unrelated JSX or requiring a
// browser. The UI suite separately imports this same class into the renderer.
const clientSource=await readFile(new URL('../plugins/become-human-web/native-client.tsx',import.meta.url),'utf8');
const classSource=clientSource.slice(clientSource.indexOf('export class HumanClient {'),clientSource.indexOf('export function HumanSidebar'));
assert(classSource.startsWith('export class HumanClient {'));
const HumanClient=new Function('UnreadMessages','configurationOperations','messages',stripTypeScriptTypes(classSource.replace('export class','class'))+'\nreturn HumanClient;')(UnreadMessages,configurationOperations,{});
function clientFixture(response){
 const calls=[],client=new HumanClient({connection:{rpc:{call:async(route,method,{method:operation,payload})=>{calls.push({operation,payload});return {ok:true,value:await response(payload,operation)};}}}});
 const state={sessionId:'same-session',desired:'paused',cancelEpoch:7,management:{revision:3,profile:{name:'QA'}},messages:[]};client.publish({state});
 return {client,state,calls};
}
await check('Actual HumanClient can review immediately after feedback without a state poll',async()=>{
 const proposal={id:'proposal',sessionId:'same-session',status:'changes-requested',revision:2},review={proposal,reviewDigest:'bound-revision-two'};
 const f=clientFixture(input=>input.op==='plugin-development-request-changes'?proposal:review);
 assert.equal(await f.client.control({op:'plugin-development-request-changes',id:proposal.id,expectedRevision:1,feedback:'Keep exact contract'}),proposal);
 assert.equal(f.client.snapshot.state,f.state);assert.equal(await f.client.control({op:'plugin-development-review',id:proposal.id}),review);
 assert.deepEqual(f.calls.map(row=>row.payload.op),['plugin-development-request-changes','plugin-development-review']);assert(f.calls.every(row=>row.operation==='control'));f.client.dispose();
});
await check('Operation records carrying sessionId never replace actual Human state',async()=>{
 for(const op of ['plugin-development-propose','plugin-development-approve','plugin-development-reject','plugin-development-refresh','media-upload']){
  const result={id:'record',sessionId:'same-session',status:'completed'},f=clientFixture(()=>result);
  assert.equal(await f.client.control({op}),result);assert.equal(f.client.snapshot.state,f.state);assert.equal(f.client.snapshot.formVersion,0);f.client.dispose();
 }
});
await check('Full and wrapped runtime responses still publish and preserve action results',async()=>{
 const next={sessionId:'same-session',desired:'running',management:{revision:4},messages:[]};
 for(const result of [next,{state:next,action:{id:'action'}}]){const f=clientFixture(()=>result);assert.equal(await f.client.control({op:'profile-rollback'}),result);assert.equal(f.client.snapshot.state,next);assert.equal(f.client.snapshot.formVersion,1);f.client.dispose();}
});
await check('Unavailable and setup snapshots remain visible and block ordinary operations',async()=>{
 for(const state of [{sessionId:null,status:'unavailable'},{sessionId:null,setup:{required:true,phase:'welcome'}}]){
  const f=clientFixture(()=>state);await f.client.control({op:'runtime-stop'});assert.equal(f.client.snapshot.state,state);
  await assert.rejects(()=>f.client.control({op:'plugin-development-review'}),/WORKER_UNAVAILABLE/);assert.equal(f.calls.length,1);f.client.dispose();
 }
});
await check('Retirement snapshots still clear authority despite null management',async()=>{
 const state={sessionId:'same-session',retiring:true,management:null,status:'maintenance',desired:'paused'},f=clientFixture(()=>state);
 await f.client.control({op:'session-delete-confirm'});assert.equal(f.client.snapshot.state,state);await assert.rejects(()=>f.client.control({op:'message'}),/WORKER_UNAVAILABLE/);f.client.dispose();
});
await check('A stale poll cannot replace the runtime after a control response',async()=>{
 let release;const stale=new Promise(resolve=>{release=resolve;});const next={sessionId:'same-session',desired:'running',management:{revision:4},messages:[]};
 const f=clientFixture((input,operation)=>operation==='read'?stale:next);const pending=f.client.refresh();await f.client.control({op:'start'});release({...f.state,desired:'paused'});await pending;assert.equal(f.client.snapshot.state,next);f.client.dispose();
});
await check('The production controllers exclude manual submissions and deletion experiments',async()=>{
 const source=file=>readFile(new URL('../plugins/'+file,import.meta.url),'utf8');
 for(const name of ['become-human-web/manager.mjs','become-human/index.mjs']){
  const content=await source(name);
  assert.doesNotMatch(content,/tool-submit|action-propose-report|delete-fixture-|DeletionLab|become-human-client\.js|become-human-remote\.js/);
  for(const op of ['tool-approve','tool-cancel','action-approve','action-cancel','session-delete-preview'])assert.ok(content.includes(op),op);
 }
 const files=JSON.parse(await source('become-human/package.json')).files;
 for(const file of ['panel.html','client.js','deletion.mjs','p0-contract.json','capability-calculation.mjs','behavior-packs/calculation'])assert(!files.includes(file),file);
 assert(files.includes('native-client.js'));
});
console.log(JSON.stringify({passed:cases.length,cases},null,2));

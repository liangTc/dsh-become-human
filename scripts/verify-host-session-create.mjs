import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHostCapabilities} from '../plugins/become-human-web/host-capabilities.mjs';

// Synthetic host and private receipt store. None of these calls targets the
// user's DSH sessions, model, or bound messaging channel.
const root=await mkdtemp(join(process.env.BH_TEST_TMP??tmpdir(),'bh-session-create-'));
const live=new Map(),disk=new Map(),prompts=[],creates=[],renames=[];
let onFlush,onCreate,onPrompt,onRename,host;
const controller={
  async create({sessionId}){
    creates.push(sessionId);
    live.set(sessionId,{id:sessionId,header:{id:sessionId}});
    await onCreate?.();
    return {sessionId};
  },
  async rename({sessionId,title}){
    renames.push(sessionId);
    await onRename?.();
    live.get(sessionId).title=title;
    return {title};
  },
  async prompt(input){
    prompts.push(input);
    await onPrompt?.();
    return {accepted:true};
  },
};
const sessions={
  get:id=>live.get(id),
  async flush(session){
    await onFlush?.();
    disk.set(session.id,structuredClone(session));
    return true;
  },
};
function open(){
  host=createHostCapabilities({sessionController:controller,sessions},{getHumanSessionId:async()=>'human-main',receiptDirectory:root});
}
function call(jobId,input={},context={}){
  return host.handle({operation:'dsh-session-create',input,context:{agent:'human-main',jobId,...context}});
}
const enable=()=>host.configure({sessionCreateEnabled:true});
try{
  open();
  await assert.rejects(call('disabled'),{code:'CAPABILITY_DISABLED'});
  host.configure({sessionReadEnabled:true,sessionReadScope:'all',sessionWriteEnabled:true,sessionWriteScope:'all'});
  await assert.rejects(call('disabled'),{code:'CAPABILITY_DISABLED'});
  enable();
  await assert.rejects(call('spoofed',{}, {agent:'other'}),{code:'INVALID_CAPABILITY_CONTEXT'});
  for(const input of [{sessionId:'human-main'},{cwd:'private'},{title:' '},{text:' '},{title:'x'.repeat(121)},{text:'t'.repeat(12001)}]){
    await assert.rejects(call('invalid',input),{code:'INVALID_CAPABILITY_INPUT'});
  }
  assert.equal(creates.length,0);
  const empty=await call('empty');
  assert.equal(empty.status,'created');
  assert.equal(empty.taskStatus,'not-requested');
  assert.equal(empty.taskAccepted,false);
  assert.equal(disk.has(empty.sessionId),true);
  assert.equal(renames.length,0);
  assert.equal(prompts.length,0);

  const content={title:'独立测试',text:'整理这次测试的结果。'};
  const [named,joined]=await Promise.all([call('named',content),call('named',content)]);
  assert.deepEqual(named,joined);
  assert.equal(named.status,'created-task-accepted');
  assert.equal(named.taskAccepted,true);
  assert.equal(named.title,'独立测试');
  assert.equal(disk.get(named.sessionId).title,'独立测试');
  assert.deepEqual(prompts[0].content,[{type:'text',text:content.text}]);
  assert.equal(prompts[0].sessionId,named.sessionId);
  assert.equal(prompts[0].mode,'queue');
  assert.notEqual(named.sessionId,empty.sessionId);
  assert.deepEqual([creates.length,renames.length,prompts.length],[2,1,1]);
  await assert.rejects(host.handle({operation:'dsh-session-read',input:{sessionId:named.sessionId}}),{code:'CAPABILITY_DISABLED'});
  await assert.rejects(host.handle({operation:'dsh-session-prompt',input:{sessionId:named.sessionId,text:'later'},context:{agent:'human-main',jobId:'later'}}),{code:'CAPABILITY_DISABLED'});
  await host.close();open();enable();
  assert.deepEqual(await call('named',content),named);
  await assert.rejects(call('named',{...content,text:'changed'}),{code:'CAPABILITY_CREATE_CONFLICT'});
  assert.deepEqual([creates.length,renames.length,prompts.length],[2,1,1]);

  onPrompt=()=>{throw new Error('Lost response after admission');};
  const partial=await call('lost-prompt',content);
  assert.equal(partial.created,true);
  assert.equal(partial.status,'created-partial');
  assert.equal(partial.taskStatus,'unknown');
  assert.equal(partial.issue,'DSH_SESSION_TASK_UNCONFIRMED');
  const sentCount=prompts.length;
  onPrompt=undefined;
  assert.deepEqual(await call('lost-prompt',content),partial);
  assert.equal(prompts.length,sentCount);
  onRename=()=>{throw new Error('Title service unavailable');};
  const untitled=await call('rename-failed',content);
  assert.equal(untitled.status,'created-partial');
  assert.equal(untitled.titleStatus,'unknown');
  assert.equal(untitled.title,undefined);
  assert.equal(untitled.taskAccepted,true);
  onRename=undefined;
  onFlush=()=>{host.configure({});};
  const interrupted=await call('revoked',content);
  assert.equal(interrupted.taskStatus,'not-sent');
  assert.equal(interrupted.issue,'DSH_SESSION_CREATE_INTERRUPTED');
  assert.equal(prompts.length,sentCount+1);
  onFlush=undefined;enable();
  assert.deepEqual(await call('revoked',content),interrupted);
  onCreate=()=>{throw new Error('Lost response after creation');};
  await assert.rejects(call('lost-create'),{code:'CAPABILITY_OUTCOME_UNKNOWN'});
  const createCount=creates.length;
  await host.close();open();enable();onCreate=undefined;
  await assert.rejects(call('lost-create'),{code:'CAPABILITY_OUTCOME_UNKNOWN'});
  assert.equal(creates.length,createCount);
  assert.equal(live.has('human-main'),false);
  console.log('Host session creation passed: independent grants, durable empty session, reviewed first task, concurrent and post-restart replay, partial outcomes, revocation and lost acknowledgements.');
}finally{
  await host?.close();
  await rm(root,{recursive:true,force:true});
}

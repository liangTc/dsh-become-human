import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {resolveImHome} from '../plugins/become-human-web/im/plugin-src/host/im-home.mjs';
import {managementRequestError} from '../plugins/become-human-web/im/plugin-src/client/channels/weixin/api.js';
import {callManagementRpc} from '../plugins/become-human-web/im/plugin-src/management-rpc.mjs';
import {brainTimeline} from '../plugins/become-human/timeline.mjs';

const home=path.resolve('test-profile'),managed=path.join(home,'become-human-manager','im-home');
assert.equal(resolveImHome({profileContext:{home}},{},{}),managed);
assert.equal(resolveImHome({}, {dshHome:managed}, {}),managed);
assert.equal(resolveImHome({}, {}, {DSH_HOME:home}),managed);
assert.equal(resolveImHome({profileContext:{home}}, {}, {DSH_HOME:path.resolve('wrong-home')}),managed);
assert.throws(()=>resolveImHome({}, {}, {}),/INVALID_IM_HOME/);
assert.throws(()=>resolveImHome({}, {dshHome:'relative'}, {}),/INVALID_IM_HOME/);
for(const status of [401,403,404,500]){
  const connection={rpc:{call:async()=>{throw Object.assign(new Error('private server content'),{status});}}};
  let original;try{await callManagementRpc(connection,'/weixin','connection.status',{});}catch(error){original=error;}
  const visible=managementRequestError(original,'connection.status');
  assert.equal(visible.details.httpStatus,status);
  assert.equal(JSON.stringify(visible).includes('private server content'),false);
}
const abort=Object.assign(new Error('stop'),{name:'AbortError'});
assert.equal(managementRequestError(abort,'connection.status'),abort);

const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE human_event(id TEXT,time INTEGER,kind TEXT,data TEXT,agent TEXT,task_id TEXT,request_id TEXT,round_id TEXT,status TEXT);
CREATE TABLE attempt(id TEXT,turn TEXT,state TEXT,started INTEGER,ended INTEGER,usage TEXT,error TEXT,request TEXT,agent TEXT);
CREATE TABLE memory_record(id TEXT,type TEXT,payload TEXT,truth TEXT,refs TEXT,status TEXT,version INTEGER,valid_from INTEGER,agent TEXT);
CREATE TABLE learning_note(id TEXT,data TEXT,agent TEXT,memory_id TEXT);`);
const t=Date.now()-10000,agent='test';let seq=0;
function event(kind,data={}){const id=String(++seq);db.prepare('INSERT INTO human_event VALUES(?,?,?,?,?,NULL,NULL,NULL,NULL)').run(id,t+seq,kind,JSON.stringify(data),agent);return id;}
const maintained=event('memory-lifecycle-maintained',{changed:0});
event('memory-lifecycle-batch-proposed',{batchId:'done'});
event('memory-lifecycle-summary-committed',{batchId:'done'});
event('memory-lifecycle-batch-proposed',{batchId:'failed'});
event('memory-lifecycle-batch-failed',{batchId:'failed',code:'INVALID_SUMMARY'});
event('memory-lifecycle-batch-proposed',{batchId:'pending'});
const persona=event('persona-development-applied',{});
const management={journal:{db,value:()=>null},factory:{autonomy:{settings:()=>({timeZoneOffsetMinutes:480}),getTask:()=>null}}};
try{
  const result=brainTimeline(management,agent,{from:t,to:t+100,limit:50});
  const states=Object.fromEntries(result.items.map(item=>[item.id,item.status]));
  assert.equal(states['memory-event:'+maintained],'success');
  assert.equal(states['memory-batch:done'],'success');
  assert.equal(states['memory-batch:failed'],'failed');
  assert.equal(states['memory-batch:pending'],'wait');
  assert.equal(states['memory-event:'+persona],'success');
  assert.equal(result.items.filter(item=>item.status==='running').length,0);
  assert.equal(brainTimeline(management,agent,{from:t,to:t+100,status:'failed'}).items.length,1);
  const from=t+seq+1,range={from,to:t+15000};
  db.prepare('INSERT INTO attempt VALUES(?,?,?,?,?,?,?,?,?)').run('req-1','1437','completed',from,from+3,null,null,'{"purpose":"conversation-review","lane":"foreground"}',agent);
  const tag=(kind,data)=>db.prepare('UPDATE human_event SET request_id=? WHERE id=?').run('req-1',event(kind,data));
  tag('attempt-validation-rejected',{error:'CONVERSATION_REVIEW_REJECTED',failureFacts:{validationDiagnostic:{field:'reply',reason:'conversation-behavior',issueKinds:['unsupported-tool-progress']},rawResponse:'PRIVATE_UNEXPORTED'}});
  tag('conversation-review-completed',{decision:'revise',issues:[{kind:'unsupported-tool-progress',reason:'没有发送回执。',spanHash:'a'.repeat(64)}]});
  tag('response-published',{});
  event('autonomy-turn-ended',{turn:1438,lane:'foreground',code:'USER_PREEMPTED'});
  for(let i=0;i<160;i++)event('memory-lifecycle-maintained',{});
  for(let i=0;i<4050;i++)tag('context-assembled',{});
  const preview=brainTimeline(management,agent,{...range,limit:15});
  assert(preview.partial);
  const full=brainTimeline(management,agent,{...range,exportScope:'range',limit:15});
  assert.equal(full.total,162);assert.equal(full.items.length,full.total);assert.equal(full.partial,false);assert.equal(full.hasMore,false);
  const chat=full.items.find(item=>item.id==='chat:1437');
  assert.equal(chat.status,'success');assert.equal(chat.actions.length,4053);assert.equal(chat.actions[1].findings[0].reason,'没有发送回执。');assert.equal(chat.actions[0].reason,'conversation-behavior');
  assert.deepEqual(chat.actions[0].issueKinds,['unsupported-tool-progress']);assert.equal(chat.actions[0].stage,'conversation-review');
  assert.equal(full.items.find(item=>item.id==='chat:1438').status,'suspended');assert(!JSON.stringify(chat).includes('PRIVATE_UNEXPORTED'));
  const selected=full.items.slice(1,16).map(item=>item.id);
  assert.deepEqual(brainTimeline(management,agent,{...range,itemIds:selected,exportScope:'page'}).items.map(item=>item.id),selected);
  assert.deepEqual(brainTimeline(management,agent,{...range,itemIds:[chat.id],exportScope:'item'}).items,[chat]);
  assert.equal(brainTimeline(management,agent,{...range,exportScope:'range',query:'unsupported-tool-progress'}).total,1);
  console.log('PASS: full range beyond preview caps, selected page, one complete activity, rejection diagnostics, publication and preemption states.');
  console.log('PASS: profile without DSH_HOME, explicit directory, legacy compatibility, HTTP diagnostics, cancellation, and independent maintenance batch states.');
}finally{db.close();}

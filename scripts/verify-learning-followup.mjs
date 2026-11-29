import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {learningOfferFeedback,commitLearningOffer,commitLearningFollowUp,learningEngagementSnapshot,currentLearningOffer} from '../plugins/become-human/learning-engagement.mjs';
const anchor=process.env.BH_TEST_DEPENDENCY_ANCHOR;
const hook=anchor?registerHooks({resolve(name,context,next){try{return next(name,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||name.startsWith('.')||name.startsWith('/')||name.includes(':'))throw error;return next(name,{...context,parentURL:pathToFileURL(anchor).href});}}}):null;
const {ControlJournal}=await import('../plugins/become-human/driver.mjs');
const {DomainMemory}=await import('../plugins/become-human/domain.mjs');
const {AutonomyStore}=await import('../plugins/become-human/autonomy-store.mjs');
const {ActionStore}=await import('../plugins/become-human/actions.mjs');
const root=await fs.mkdtemp(path.join(process.env.BH_TEST_TMP??os.tmpdir(),'bh-learning-followup-')),cases=[];
const message=text=>({id:randomUUID(),role:'user',content:[{type:'text',text}]});
function fixture(){
  const directory=path.join(root,randomUUID());
  // Each case owns its actual SQLite database; all records and timestamps are synthetic.
  const file=directory+'.sqlite',journal=new ControlJournal(file),id=randomUUID();journal.ensure(id);
  const domain=new DomainMemory(journal),store=new AutonomyStore(journal,domain),actions=new ActionStore(journal,domain,{root:directory,validNote:(a,n)=>store.note(a,n)}),at=Date.now()-60000;
  const owner=randomUUID();domain.source(id,{id:owner,kind:'user',body:'之前说的那份配置说明。',occurred:at-1000});journal.publish(id,'之前说的那份配置说明。','user','user:'+owner,at-1000);
  const add=(title,question)=>{const task=store.task(id,'research',{candidate:{kind:'research',question}},domain.persona(id).version),quote='This documentation describes the configuration and its credential boundaries.';return store.commitNote(id,task,{url:'https://example.org/'+randomUUID(),digest:'a'.repeat(64),excerpt:quote,fetchedAt:at-1000,partial:false},{title,summary:quote,claims:[{text:quote,quote}],relevance:'A bounded description of configuration.'});};
  const note=add('模型配置与凭据边界','保存后的密钥在哪里，页面能看到什么？'),other=add('月相与光照','月相为什么变化？'),offer=randomUUID(),material=store.note(id,note),text='最近在看模型配置里凭据的边界，有个区别挺细的。';journal.publish(id,text,'assistant','assistant:'+offer,at);
  assert.equal(commitLearningOffer(journal,id,{messageId:offer,noteId:note,sourceId:material.source_id,ownerAnchor:owner,at,text,question:material.data.researchQuestion,routeText:material.data.researchQuestion+' '+material.data.title}).committed,true);
  const reply=(text='回到刚才模型配置那个点，给我讲讲吧。',{publish=true,noteId=note}={})=>{const ownerSourceId=randomUUID(),assistantMessageId=randomUUID();domain.source(id,{id:ownerSourceId,kind:'user',body:text,occurred:at+1000});journal.publish(id,text,'user','user:'+ownerSourceId,at+1000);journal.put(id,'dialogue-origin:'+assistantMessageId,{lane:'foreground',inputIds:[ownerSourceId]});if(publish)journal.publish(id,'按这份笔记，只说明本次读取到的内容。','assistant','assistant:'+assistantMessageId,at+2000);const current=actions.note(id,noteId);return {noteId,ownerSourceId,assistantMessageId,sourceId:current.sourceId,sourceHash:current.sourceHash,memoryVersion:current.memoryVersion};};
  return {journal,domain,store,actions,id,note,other,offer,reply,at,snapshot:()=>learningEngagementSnapshot(journal,domain,id),reopen(){const Database=journal.db.constructor;journal.db.close();journal.db=new Database(file);domain.db=store.db=actions.db=journal.db;},close(){journal.close();}};
}
async function test(name,body){let f;try{f=fixture();await body(f);cases.push({name,passed:true});}catch(error){cases.push({name,passed:false,error:error.stack});}finally{f?.close();}console.log(JSON.stringify(cases.at(-1)));}
await test('Only an approved owner quote and a matching actual note read can count as interest',f=>{
 const input=message('Der Gedanke interessiert mich.'),offers=[{messageId:f.offer,noteId:f.note}],ids=[input.id];
 const evidence={messageId:f.offer,ownerSourceId:input.id,quote:input.content[0].text,disposition:'interested'};
 const evaluate=(change={},read=f.note)=>learningOfferFeedback({learningFeedback:{...evidence,...change}},offers,[input],ids,read?[read]:[]);
 assert.equal(evaluate()?.disposition,'interested');
 assert.equal(evaluate({},f.other),null);assert.equal(evaluate({quote:'not said'}),null);
 assert.equal(evaluate({ownerSourceId:randomUUID()}),null);assert.equal(evaluate({messageId:randomUUID()}),null);
 assert.equal(evaluate({disposition:'declined'},null)?.disposition,'declined');
});
await test('Previously influential words alone never select or reject a saved note',f=>{
 const ref=f.reply('不想聊那份笔记只是我的示例，其实还没决定。');
 assert.equal(f.snapshot().latestOffer.status,'owner-replied-elsewhere');
 commitLearningFollowUp(f.journal,f.id,{...ref,disposition:'read'});assert.equal(f.snapshot().latestOffer.status,'owner-replied-elsewhere');
});
await test('Only the published current invitation is offered to the foreground model',f=>{
 const read=now=>currentLearningOffer(f.journal,f.domain,f.id,now);
 assert.deepEqual(Object.keys(read()).sort(),['messageId','noteId','offeredAt','text','title']);assert.equal(read().messageId,f.offer);
 assert.equal(read(f.at+24*3600000+1).offeredAt,f.at);
 f.store.deleteNote(f.id,f.note);assert.equal(read(),null);
});
await test('An interpreted reference cannot be committed against another offer or a fabricated quote',f=>{
 const ref=f.reply('それはまた今度。'),record={...ref,disposition:'declined',offerMessageId:f.offer,ownerQuote:'それはまた今度。'};
 assert.equal(commitLearningFollowUp(f.journal,f.id,{...record,offerMessageId:randomUUID()}),false);
 assert.equal(commitLearningFollowUp(f.journal,f.id,{...record,ownerQuote:'not said'}),false);
 assert(commitLearningFollowUp(f.journal,f.id,record));assert.equal(f.snapshot().latestOffer.status,'declined');
});
await test('A committed model-selected note restores its exact route without word-order matching',f=>{const ref=f.reply();assert.equal(f.snapshot().latestOffer.status,'owner-replied-elsewhere');assert.equal(commitLearningFollowUp(f.journal,f.id,ref),true);const value=f.snapshot();assert.equal(value.latestOffer.status,'interested');assert.equal(value.latestOffer.interestedSourceId,ref.ownerSourceId);assert.equal(value.latestOffer.isUserPreference,false);assert(value.routes[0].weight>1.29);assert.equal(value.routes[0].cooldownUntil,null);});
await test('An unrelated note read does not restore the offered note route',f=>{const ref=f.reply(undefined,{noteId:f.other});assert.equal(commitLearningFollowUp(f.journal,f.id,ref),true);assert.notEqual(f.snapshot().latestOffer.status,'interested');});
await test('A read without a committed assistant reply does not restore attention',f=>{const ref=f.reply(undefined,{publish:false});commitLearningFollowUp(f.journal,f.id,ref);assert.notEqual(f.snapshot().latestOffer.status,'interested');});
await test('The current input binding is required for follow-up evidence',f=>{const ref=f.reply();f.journal.put(f.id,'dialogue-origin:'+ref.assistantMessageId,{lane:'foreground',inputIds:[randomUUID()]});assert.equal(commitLearningFollowUp(f.journal,f.id,ref),false);});
await test('An autonomous response cannot manufacture owner interest',f=>{const ref=f.reply();f.journal.put(f.id,'dialogue-origin:'+ref.assistantMessageId,{lane:'autonomous',inputIds:[ref.ownerSourceId]});assert.equal(commitLearningFollowUp(f.journal,f.id,ref),false);});
await test('A changed source hash or memory version cannot commit stale evidence',f=>{const ref=f.reply();assert.equal(commitLearningFollowUp(f.journal,f.id,{...ref,sourceHash:'b'.repeat(64)}),false);assert.equal(commitLearningFollowUp(f.journal,f.id,{...ref,memoryVersion:ref.memoryVersion+1}),false);});
await test('Forgetting the note before reply commit prevents restoration',f=>{const ref=f.reply(),note=f.store.note(f.id,f.note);f.domain.forgetRecord(f.id,note.memory_id);assert.equal(commitLearningFollowUp(f.journal,f.id,ref),false);assert.equal(f.snapshot().latestOffer,null);});
await test('Withdrawing a previously interested source removes its projected route',f=>{const ref=f.reply();assert(commitLearningFollowUp(f.journal,f.id,ref));f.store.deleteNote(f.id,f.note);assert.equal(f.snapshot().latestOffer,null);assert.equal(f.snapshot().routes.length,0);});
await test('A clear refusal remains a refusal even if a model selected the note',f=>{const ref=f.reply('不想聊模型配置和密钥了，别讲了。');commitLearningFollowUp(f.journal,f.id,{...ref,disposition:'declined',offerMessageId:f.offer,ownerQuote:'别讲了。'});assert.equal(f.snapshot().latestOffer.status,'declined');});
await test('Development-labelled owner input cannot become real route interest',f=>{const ref=f.reply('【开发测试】讲讲模型配置笔记。');commitLearningFollowUp(f.journal,f.id,ref);assert.notEqual(f.snapshot().latestOffer.status,'interested');});
await test('An explicit model-attributed topic change lowers only the matching outreach route',f=>{
 const ref=f.reply('Je préfère passer à autre chose.'),feedback={...ref,disposition:'changed-topic',offerMessageId:f.offer,ownerQuote:'passer à autre chose'};
 assert(commitLearningFollowUp(f.journal,f.id,feedback));const result=f.snapshot();assert.equal(result.latestOffer.status,'changed-topic');assert(result.routes[0].weight<.81);assert(result.routes[0].cooldownUntil>Date.now());
});
await test('Follow-up projection survives a real SQLite close and reopen',f=>{const ref=f.reply();assert(commitLearningFollowUp(f.journal,f.id,ref));const before=f.snapshot();f.reopen();const after=f.snapshot();assert.equal(after.latestOffer.status,'interested');assert.equal(after.latestOffer.interestedSourceId,ref.ownerSourceId);assert.equal(after.routes[0].key,before.routes[0].key);assert.equal(after.retainedContactCount,1);assert.equal(after.routes[0].isUserPreference,false);});
const result={at:new Date().toISOString(),passed:cases.filter(r=>r.passed).length,failed:cases.filter(r=>!r.passed).length,cases,scope:'Maintained modules, real isolated SQLite, synthetic records and timestamps. No production, model, network or phone access.'};await fs.writeFile(process.env.BH_TEST_RESULT??path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({passed:result.passed,failed:result.failed,root}));hook?.deregister();if(result.failed)process.exitCode=1;

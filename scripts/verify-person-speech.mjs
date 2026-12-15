import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {RollingDialogueSummary} from '../plugins/become-human/dialogue-summary.mjs';
import {searchConversationMemory,foregroundRecall,assertCurrentRecall,assertConversationMemoryCurrent} from '../plugins/become-human/conversation-recall.mjs';
const checks=[];
const check=(name,fn)=>{fn();checks.push(name);};
const parent=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(parent,'human-person-speech-'));
const id=randomUUID(),other=randomUUID(),events=[],now=Date.now();
let journal,domain,agent,people;
function open(){
 journal=new ControlJournal(path.join(root,'control.sqlite'));journal.ensure(id);journal.ensure(other);
 domain=new DomainMemory(journal);people=domain.people;
 agent={id,session:{snapshotEvents:()=>events},factory:{journal,domain,conversationSummary:new RollingDialogueSummary(journal,domain)}};
}
function add(text,channel='web',agentId=id){
 const time=now-100000+events.length,mid=randomUUID(),data={id:mid,role:'user',source:{kind:'human'},content:[{type:'text',text}]};
 domain.observe(agentId,data,time);journal.publish(agentId,text,'user','user:'+mid,time);
 if(agentId===id)events.push({type:'user/message',time,data});
 if(channel)journal.put(agentId,'owner-channel:'+mid,channel);
 return mid;
}
const review=query=>people.read(id,{sessionId:id,query,search:!!query});
const data=(sourceId,alias,role='同事',person=null,reported=false)=>{
 const prior=review().items.find(row=>row.source.id===sourceId);
 return {action:'bind',sessionId:id,sourceId,proof:people.source(id,sourceId)?.proof,alias,role,person,reported,priorId:prior?.id??null,expectedRevision:review().revision};
};
const bind=(...args)=>{const input=data(...args);people.change(id,input);return review().items.find(row=>row.source.id===input.sourceId);};
const query=text=>searchConversationMemory(agent,{queries:[text],limit:5},{now});
const ids=text=>query(text).matches.map(row=>row.sourceId);
try{
 open();
 check('implicit aliases never join private IM or unverified history to owner speech',()=>{
   const named=add('我爸爸叫老陈。');
   add('老陈喜欢喝红茶。','paired-im');add('老陈喜欢喝奶茶。',null);
   add('她说：“老陈喜欢喝咖啡。”');add('群里说老陈喜欢喝冰水。');
   assert.deepEqual(ids('我爸爸喜欢喝什么？'),[]);
   const own=add('老陈喜欢喝豆浆。');
   assert.deepEqual(ids('我爸爸喜欢喝什么？'),[named,own]);
   journal.put(id,'owner-channel:'+named,'paired-im');
   assert.deepEqual(ids('我爸爸喜欢喝什么？'),[]);
 });
 const tea=add('小满喜欢喝乌龙茶。'),water=add('小满喜欢喝冰水。'),name=add('我妹妹叫阿晴。'),reported=add('转述小满喜欢喝酸奶。');
 const paired=add('小满喜欢喝可乐。','paired-im'),unknown=add('小满喜欢喝咖啡。',null),foreign=add('小满也喜欢喝拿铁。','web',other),fixture=add('小满建议带糖。');
 journal.put(id,'fixture:'+fixture,true);
 check('unknown channels, private IM, test messages and other owners stay out',()=>{
   assert.deepEqual(review('小满').sources.map(row=>row.id),[reported,water,tea]);
   for(const sourceId of [paired,unknown,foreign,fixture])assert.throws(()=>people.change(id,data(sourceId,'小满')),/STALE_PERSON_LINK/);
 });
 check('private work records cannot be bound even with a forged web label',()=>{
   const sourceId=randomUUID();domain.source(id,{id:sourceId,kind:'trusted-result',body:'小满项目文件。'});
   journal.put(id,'owner-channel:'+sourceId,'web');journal.publish(id,'小满项目文件。','user','user:'+sourceId);
   assert.equal(people.source(id,sourceId),null);assert.throws(()=>people.change(id,data(sourceId,'小满')),/STALE_PERSON_LINK/);
 });
 check('unpublished, tampered and unconfirmed aliases stay out',()=>{
   assert.throws(()=>people.change(id,data(tea,'未出现')),/INVALID_PERSON_LINK/);
   assert.throws(()=>people.change(id,{...data(tea,'小满'),proof:'other'}),/STALE_PERSON_LINK/);
   assert.throws(()=>people.change(id,data(tea,'小满','同事',randomUUID())),/STALE_PERSON_LINK/);
   assert.throws(()=>people.change(id,data(add('小明问小明。'),'小明')),/INVALID_PERSON_LINK/);
   assert.equal(review().items.length,0);
 });
 const stale=data(tea,'小满'),coworker=bind(tea,'小满'),sister=bind(water,'小满','妹妹');
 check('same alias keeps two separate owners of statements',()=>{
   assert.notEqual(sister.person,coworker.person);assert.throws(()=>people.change(id,stale),/STALE_PERSON_LINK/);
   assert.deepEqual(ids('小满喜欢喝什么？'),[]);assert(query('小满喜欢喝什么？').coverage.ambiguousIdentity);
   assert.deepEqual(ids('同事喜欢喝什么？'),[tea]);assert.deepEqual(ids('妹妹喜欢喝什么？'),[water]);
 });
 check('reported speech is only visible to the owner as a quotation',()=>{
   const link=bind(reported,'小满','妹妹',sister.person);assert(link.reported);
   assert.deepEqual(ids('妹妹喜欢喝什么？'),[water]);
 });
 check('an explicit additional alias can only find the linked evidence',()=>{
   bind(name,'阿晴','妹妹',sister.person);
   assert.deepEqual(ids('阿晴喜欢喝什么？'),[water]);assert.deepEqual(ids('同事喜欢喝什么？'),[tea]);
 });
 check('a reported name is not proof that it belongs to the same person',()=>{
   const rumor=add('群里说阿柳喜欢喝果汁。');
   const joined=bind(rumor,'阿柳','妹妹',sister.person);
   assert(joined.reported);assert.deepEqual(ids('阿柳喜欢喝什么？'),[]);assert.deepEqual(ids('妹妹喜欢喝什么？'),[water]);
   people.change(id,{...data(rumor,'阿柳'),action:'remove'});
 });
 const held=query('阿晴喜欢喝什么？');
 const recall=foregroundRecall(agent,'阿晴喜欢喝什么？',{now,limit:5,inputIds:new Set()});
 check('manual attribution survives a clean restart',()=>{
   journal.close();open();assert.equal(review().items.length,4);
   assertCurrentRecall(agent,recall.refs);assertConversationMemoryCurrent(agent,held);
 });
 check('split recomputes immediately and fences old lookup and foreground results',()=>{
   const split=bind(name,'阿晴','朋友');assert.notEqual(split.person,sister.person);
   assert.deepEqual(ids('阿晴喜欢喝什么？'),[]);
   assert.throws(()=>assertCurrentRecall(agent,recall.refs),/STALE_CONVERSATION_MEMORY/);
   assert.throws(()=>assertConversationMemoryCurrent(agent,held),/STALE_CONVERSATION_MEMORY/);
 });
 check('relink, then withdraw an alias root without changing the matched text',()=>{
   bind(name,'阿晴','妹妹',sister.person);const prior=query('阿晴喜欢喝什么？');assert.equal(prior.matches[0].sourceId,water);
   journal.db.prepare("UPDATE source_record SET status='deleted' WHERE agent=? AND id=?").run(id,name);
   assert(!review().items.some(row=>row.source.id===name));assert.throws(()=>assertConversationMemoryCurrent(agent,prior),/STALE_CONVERSATION_MEMORY/);
   assert.deepEqual(ids('阿晴喜欢喝什么？'),[]);
 });
 check('role switching, revocation and stale actions fail closed',()=>{
   assert.throws(()=>people.read(other,{sessionId:id}),/STALE_SESSION/);
   assert.throws(()=>people.change(other,data(water,'小满')),/STALE_SESSION/);
   assert.equal(people.read(other,{sessionId:other}).items.length,0);
   const pending=data(tea,'小满');journal.put(id,'owner-channel:'+tea,'paired-im');
   assert.throws(()=>people.change(id,pending),/STALE_PERSON_LINK/);assert(!review().items.some(row=>row.source.id===tea));
 });
 check('remove a link without removing the original text or reviving invalid links',()=>{
   const link=data(water,'小满');people.change(id,{...link,action:'remove'});
   assert(people.source(id,water));assert(!review().items.some(row=>row.source.id===water));
   assert.throws(()=>people.change(id,link),/STALE_PERSON_LINK/);
 });
 check('purge removes all association records',()=>{
   domain.purgeAgent(id);assert.equal(journal.db.prepare('SELECT count(*) n FROM owner_person_link WHERE agent=?').get(id).n,0);
 });
 console.log(JSON.stringify({passed:checks.length,failed:0,checks}));
}finally{journal?.close();assert.equal(path.dirname(root),parent);await fs.rm(root,{recursive:true,force:true,maxRetries:3});}

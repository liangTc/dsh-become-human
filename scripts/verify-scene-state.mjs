import './test-dependencies.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {AutonomyStore} from '../plugins/become-human/autonomy-store.mjs';
import {ReminderStore} from '../plugins/become-human/reminders.mjs';
import {contextMessages} from '../plugins/become-human/context.mjs';
import {sceneReadings,assertCurrentScene,sceneRefs} from '../plugins/become-human/scene-state.mjs';
import {socialStatus} from '../plugins/become-human/social.mjs';
import {contactPublicationHold} from '../plugins/become-human/contact-workflow.mjs';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'bh-scene-')),file=path.join(root,'state.sqlite'),events=[];
const id=randomUUID(),min=60000,now=Date.now()-100;
let journal,domain,autonomy,agent,passed=0,at=now;
function open(){
  journal=new ControlJournal(file);journal.ensure(id);
  domain=new DomainMemory(journal,{clock:()=>at});autonomy=new AutonomyStore(journal,domain);
  agent={id,factory:{journal,domain,autonomy,reminders:new ReminderStore(journal,{now:()=>at})},session:{snapshotEvents:()=>events},desired:()=>journal.get(id)};
}
function observe(text,time=at,kind='human'){
  const message={id:randomUUID(),role:'user',source:{kind},content:[{type:'text',text}]};
  if(kind==='human')events.push({type:'user/message',time,data:message});
  domain.observe(id,message,time);return message.id;
}
function check(value,reason){assert(value,reason);passed++;}
try{
 open();journal.set(id,'running');
 journal.put(id,'autonomySettings',{enabled:true,proactiveEnabled:true,socialEnabled:false,quietTimeZone:'Asia/Shanghai',quietStart:0,quietEnd:0});
 const src=observe('我正在开会，结束后再聊');
 const current=()=>domain.scenes.read(id,at);
 check(current().entries[0].value==='meeting'&&current().entries[0].sourceId===src,'owner subject');
 const refs=sceneRefs(current());assertCurrentScene(agent,refs);
 const policies=autonomy.settings(id);
 check(!socialStatus(journal,domain,id,policies,at).canContact,'social-disabled care respects contact hold');
 check(contactPublicationHold(agent,{kind:'care',checkpoint:{anchor:src}},at)==='owner-contact-hold','last gate');
 for(const lane of ['foreground','selection']){
   const packets=contextMessages(agent,lane,'Test',{input:[],domain:{},persona:domain.persona(id)});
   check(packets.contextReport.sceneRefs.length===2&&JSON.stringify(packets).includes('after-meeting'),lane);
 }
 at+=180*min;
 journal.close();open();
 check(!current().entries.length&&current().holds.length===1,'separate instruction lifetime');
 assert.throws(()=>assertCurrentScene(agent,refs),/STALE_OWNER_SCENE/);passed++;
 observe('能再看一下刚才那个报错吗？');
 check(current().holds.length===1&&journal.get(id).desired==='running','normal message cannot release a hold');
 observe('散会了，刚才那个报错查到了吗？');check(!current().holds.length,'explicit release');
 for(const [owner,correct,slot,soft,hard] of [
  ['我去倒杯水','水倒好了','action',2,10],
  ['现在接不了电话','我现在可以接电话了','availability',15,60],
  ['今天在出差','今天没出差','situation',360,720],
 ]){
   at+=min;
   const source=observe(owner),start=at;
   const state=elapsed=>domain.scenes.read(id,start+elapsed).entries.find(r=>r.slot===slot);
   check(state(soft*min-1)?.phase==='reported-current',slot+' before soft');
   check(state(soft*min)?.phase==='past-only',slot+' soft');
   journal.close();open();
   check(state(hard*min-1)?.phase==='past-only',slot+' persisted');
   check(!state(hard*min)&&!state(hard*min+1),slot+' hard');
   const change=observe(correct,at+1000);
   check(!state(1000)&&domain.scenes.history(id,source).some(r=>r.supersededBy===change),'corrected '+slot);
   journal.db.prepare("UPDATE source_record SET status='revoked' WHERE id=?").run(change);
   check(!state(2000),'old state stays superseded');
   const second=observe(owner,at+2001);
   const row=journal.db.prepare("SELECT id FROM memory_record WHERE agent=? AND type='episode' AND json_extract(refs,'$[0]')=?").get(id,second);
   domain.forgetRecord(id,row.id);check(!state(2002),slot+' withdrawal');
 }
 at+=min;
 for(const text of ['她今天在出差','如果我正在开会，结束后再聊','小李说：我正在开会，结束后再聊','我不是在开会','明天我去倒杯水','你说“我在开会，结束后再聊”','我在开会？','不要忘记联系我','昨天我在开会'])check(!sceneReadings(text,at).length,'no inference '+text);
 observe('我正在开会，结束后再聊',at,'agent');check(!current().holds.length,'agent is not owner');
 const third=observe('我妹妹说：我喜欢红茶。');
 domain.commitPreferenceReadings(id,[{sourceId:third,quote:'我喜欢红茶。',polarity:'like',value:'红茶'}],[third]);
 check(!domain.recall(id,{query:'红茶'}).some(r=>r.type==='fact'),'short quote from another person');
 const deadline=Date.parse('2026-12-16T01:00:00Z');at=deadline-13*60*min;
 observe('明早九点前不要联系我');
 check(domain.scenes.hold(id,deadline-1)?.until===deadline&&domain.scenes.hold(id,deadline)===null,'China time boundary');
 const dst=sceneReadings('明早九点前不要联系我',Date.parse('2026-03-07T22:00:00Z'),{quietTimeZone:'America/New_York'});
 check(dst[0]?.hard===Date.parse('2026-03-08T13:00:00Z'),'DST transition');
 observe('散会后再聊');observe('散会了',at+1);check(domain.scenes.hold(id,at+2)?.until===deadline,'one condition does not clear another');
 observe('别主动联系我',at+3);check(domain.scenes.hold(id,deadline+1)?.until===null,'explicit hold');
 observe('现在可以主动联系我了',at+4);check(!domain.scenes.hold(id,at+4),'release all');
 check(!domain.scenes.read(randomUUID(),at).holds.length,'other owner');
 // R04. Simulated local midnight and actual journal reopen. The reminder
 // and contact restriction have independent lifetimes.
 at=Date.parse('2026-12-17T23:20:00+08:00');
 const anchor=observe('在开会，结束再聊');
 const reminder=agent.factory.reminders.create(id,{requestId:randomUUID(),dueAt:at+180*min,text:'查看测试任务进度'});
 at+=180*min;journal.close();open();
 check(journal.get(id).desired==='running','continuous work survives meeting and midnight');
 check(!current().entries.length&&current().holds.length===1,'meeting expires without releasing contact hold');
 check(contactPublicationHold(agent,{kind:'care',checkpoint:{anchor}},at)==='owner-contact-hold','midnight contact gate');
 check(agent.factory.reminders.due(id)?.id===reminder.id,'explicit reminder is still due');
 observe('散会了，刚才那个报错查到了吗？',++at);
 check(!current().holds.length,'owner release after midnight');
 console.log(JSON.stringify({suite:'scene-state',passed,failed:0}));
}finally{journal?.close();await fs.rm(root,{recursive:true,force:true});}

import './test-dependencies.mjs';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {AutonomyStore} from '../plugins/become-human/autonomy-store.mjs';
import {ReminderStore} from '../plugins/become-human/reminders.mjs';
import {RollingDialogueSummary} from '../plugins/become-human/dialogue-summary.mjs';
import {contextMessages} from '../plugins/become-human/context.mjs';
import {searchConversationMemory,assertCurrentRecall} from '../plugins/become-human/conversation-recall.mjs';
import {sceneReadings} from '../plugins/become-human/scene-state.mjs';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'human-recall-')),now=Date.now()-1000,day=86400000;
const rows=[
 ['前天紫藤排期的进度如何？',[['紫藤排期完成了两成。',2],['紫藤排期进度完成八成。',1]],[0]],
 ['本周水杉的进展怎么样？',[['水杉的进度已经过半。',0],['水杉进展缓慢。',9]],[0]],
 ['雪原最初的预算是多少？',[['雪原经费预留一万。',17],['雪原预算追加为两万。',4]],[0]],
 ['秋雨现在由谁负责？',[['秋雨的联系人是阿棠。',10],['秋雨交给罗工负责。',2]],[1]],
 ['我妹妹去荷塘喝了什么？',[['我的妹妹名叫小安。',6],['小安在荷塘喝了红茶。',4],['我在荷塘喝了牛奶。',1]],[0,1]],
 ['弟弟在南站买的什么？',[['我弟弟也叫阿玲。',5],['我同事也叫阿玲。',4],['阿玲在南站买了杯茶。',1]],[],true],
 ['上次那个结算错误',[['山川对账少了一笔。',2]],[0]],
 ['上次那个结算错误',[['山川对账少了一笔。',2],['碧泉对账多记两笔。',1]],[0,1],true],
 ['月港上次登录出错',[['月港的账号登不进。',5],['石岸不能登录。',3]],[0]],
 ['上一次青竹的通知怎么了？',[['青竹推送迟到十分钟。',7],['青竹通知发了两遍。',3]],[1]],
 ['谁负责秋水项目？',[['秋水项目的负责人是林工。',4],['夕阳项目的负责人是林工。',2]],[0]],
 ['松鼠库之前和现在的地址分别在哪里？',[['松鼠库位置在二号楼。',17],['松鼠库地址改到一号楼。',1]],[0,1]],
 ['平安巷最新的交付时间是什么时候？',[['平安巷的截止时间改为周日。',1],['平安巷的截止时间是周二。',10]],[0]],
 ['我姐姐在星辰点的什么？',[['我妹妹在星辰点了奶茶。',2],['我姐姐在隔壁点了咖啡。',1]],[]],
 ['七里目前的预算多少？',[['七里湾的预算是十万元。',2],['七里仍在筹划，九洲预算已经定了。',1]],[]],
 ['昨天彩云项目进度怎么样？',[['彩云项目进度有问题吗？',1],['彩云项目进度正常。',0]],[]],
 ['星辰 交付 周日',[['星辰项目交付时间是周日。',1],['星辰上周日放假。',1]],[0]],
 ['我妹妹在星辰点了什么？',[['我妹妹又叫小鱼。',3],['我妹妹又叫阿洁。',2],['阿洁在星辰点了一碗粥。',1]],[],true],
 ['前天慢谷费用有多少？',[['慢谷花费三十元。',2],['慢谷费用三十元。',1]],[0]],
 ['2026年2月30日云端的进度？',[['云端进展不错。',1]],[]],
];
const digest=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
assert.equal(digest,'867d3c17add34b70fe2bde461b3dba3c30466e5b76d9857d6e755fb58896dde8');
const failed=[];let checks=0,journal;
function setup(){
 const id=randomUUID(),events=[],db=journal.db;
 journal.ensure(id);journal.set(id,'running');
 const domain=new DomainMemory(journal),autonomy=new AutonomyStore(journal,domain);
 const factory={journal,domain,autonomy,reminders:new ReminderStore(journal),conversationSummary:new RollingDialogueSummary(journal,domain)};
 const agent={id,factory,session:{snapshotEvents:()=>events},desired:()=>journal.get(id)};
 function owner(text,days=0){
  const time=now-days*day,mid=randomUUID(),message={id:mid,role:'user',source:{kind:'human'},content:[{type:'text',text}]};
  domain.observe(id,message,time);journal.publish(id,text,'user','user:'+mid,time);journal.put(id,'owner-channel:'+mid,'web');
  events.push({type:'user/message',time,data:message});return message;
 }
 return {agent,domain,id,owner,events,db};
}
try{
 journal=new ControlJournal(path.join(root,'recall.sqlite'));
 for(const [i,[query,history,expected,ambiguity=false]] of rows.entries()){
   const {agent,owner}=setup(),ids=history.map(([text,age])=>owner(text,age).id);
   const result=searchConversationMemory(agent,{queries:[query],limit:5},{now});
   const found=result.matches.map(m=>ids.indexOf(m.sourceId)).sort();
   const uncertain=!!(result.coverage.ambiguousIdentity||result.coverage.uncertainTopic);
   if(uncertain!==ambiguity||JSON.stringify(found)!==JSON.stringify(expected))failed.push({i,expected,found,uncertain});
 }
 console.log(JSON.stringify({digest,passed:rows.length-failed.length,total:rows.length,failed}));
 assert(sceneReadings('在开会，结束再聊',now).some(r=>r.slot==='meeting-hold'));checks++;
 const {agent,owner,id,domain,events,db}=setup();
 const old=owner('朝露预算是九万。',4),next=owner('朝露预算已经改为七万。',2);
 const cases=[['朝露现在的预算是多少？',next],['朝露目前的经费是多少？',next],['朝露最新预算是多少？',next],['最初朝露的预算是多少？',old]];
 for(const [query,expected] of cases){
  const result=searchConversationMemory(agent,{queries:[query],limit:5},{now});
  assert.deepEqual(result.matches.map(m=>m.sourceId),[expected.id],query);checks++;
 }
 for(let n=0;n<12;n++)owner('别的记录'+n+'。',1);
 events.push({type:'turn/start'});const ask=owner('朝露现在的预算是多少？');
 const request=()=>contextMessages(agent,'foreground','test',{input:[ask],persona:domain.persona(id),history:[],domain:{}});
 const packet=request(),data=JSON.parse(packet[1].content[0].text),refs=packet.contextReport.recalledOwnerRefs;
 assert.deepEqual(refs.map(r=>r.sourceId),[next.id]);checks++;
 assert(data.domain.originalSpeech.passages[0].text.includes('七万')&&!JSON.stringify(data.domain).includes('九万'));checks++;
 assertCurrentRecall(agent,refs);
 db.prepare("UPDATE source_record SET status='revoked' WHERE agent=? AND id=?").run(id,next.id);
 assert.throws(()=>assertCurrentRecall(agent,refs),/STALE_CONVERSATION_MEMORY/);checks++;
 assert(!JSON.stringify(request()).includes('七万'));checks++;
 const text='昨天说的无糖是给妹妹买的，我自己喝原味',fact=owner(text);
 domain.commitPreferenceReadings(id,[{sourceId:fact.id,polarity:'like',value:'无糖',quote:'昨天说的无糖是给妹妹买的'},{sourceId:fact.id,polarity:'like',value:'原味',quote:'我自己喝原味'}],[fact.id]);
 assert.deepEqual(domain.recall(id,{query:'口味'}).filter(m=>m.payload.predicate==='preference').map(m=>m.payload.value),['原味']);checks++;
 assert(old.id!==next.id);assert.deepEqual(failed,[]);
 console.log(JSON.stringify({suite:'recall-queries',passed:checks+rows.length,failed:0}));
}finally{journal?.close();await fs.rm(root,{recursive:true,force:true});}

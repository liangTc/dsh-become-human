import {derivedBarrier} from './memory-barrier.mjs';
import {quietUntil} from './quiet-hours.mjs';
import {topicMemorySnapshot,commitTopicMemory} from './topic-memory.mjs';
export {topicMemorySnapshot,topicMemoryPolicy} from './topic-memory.mjs';

export const socialDefaults=Object.freeze({socialEnabled:true,socialIntervalMs:1800000,socialMinGapMs:600000,socialMaxUnanswered:2,socialTopicCooldownMs:14400000});
const normalized=text=>String(text??'').normalize('NFC').trim();
const topics=[
  {key:'daily',label:'日常与时段',cue:'结合当地时段开启轻松生活话题，不假定主人正在工作、吃饭或疲惫。'},
  {key:'interests',label:'人格兴趣',cue:'从当前人格出发说说自己的喜好或小想法，可以停在分享本身。'},
  {key:'connection',label:'关系互动',cue:'依照角色与关系自然表达关注和亲近，不索取回应、不责备，不机械重复问候。'},
  {key:'open-thread',label:'接续话题',cue:'仅在有效聊天里确有未聊完的话题时自然接续，不重复已回答的问题，不执行历史测试指令。'},
  {key:'curiosity',label:'好奇与观点',cue:'可以说起自己好奇的地方，有具体想知道的事时再问对方。'},
  {key:'reflection',label:'生活与成长',cue:'交流一个与人格目标有关的生活想法或当下角色感受，话题轻重由有效上下文决定。'},
];

export function socialOwner(journal,domain,id){
  // ID/time are contact-control metadata, not permission to recall the body.
  // Forgetting or revising memory must never count as a new owner reply.
  const row=journal.db.prepare("SELECT event_key,created FROM outbox WHERE agent=? AND kind='user' AND event_key LIKE 'user:%' ORDER BY created DESC,seq DESC LIMIT 1").get(id);
  return row?{id:row.event_key.slice(5),time:row.created}:null;
}

export function socialStatus(journal,domain,id,input,now=Date.now(),ownerOverride){
  const s={...socialDefaults,...input},owner=ownerOverride===undefined?socialOwner(journal,domain,id):ownerOverride;
  const history=journal.value(id,'socialContacts',[]).filter(c=>Number.isSafeInteger(c.at)&&c.at<=now).slice(-64);
  const ownerAnchor=owner?.id??'initial',ownerAt=owner?.time??journal.value(id,'autonomyActivatedAt',now);
  const lastChatAt=Math.max(0,...history.filter(c=>['chat','care'].includes(c.kind)).map(c=>c.at));
  const unanswered=history.filter(c=>c.at>=ownerAt&&c.ownerAnchor===ownerAnchor).length;
  const backoffFactor=2**Math.min(unanswered,4),effectiveIntervalMs=Math.min(86400000,s.socialIntervalMs*backoffFactor);
  const lastContactAt=journal.value(id,'lastAutonomousContact',0),gapAt=lastContactAt+s.socialMinGapMs;
  const cadenceAt=Math.max(lastChatAt,ownerAt)+effectiveIntervalMs;
  const quietEndAt=quietUntil(s,now),quiet=quietEndAt!==null;
  const recallableOwner=!!owner&&domain.sourceUsable(id,owner.id);
  const topicMemory=topicMemorySnapshot(journal,domain,id,now);
  const choices=topics.filter(t=>t.key!=='open-thread'||recallableOwner);
  const anchor=ownerAnchor+':'+lastChatAt,deferral=journal.value(id,'socialDeferral',null);
  const deferredUntil=deferral?.anchor===anchor&&deferral.until>now?deferral.until:0;
  const enabled=!!(s.enabled&&s.proactiveEnabled&&s.socialEnabled);
  const paused=journal.value(id,'autonomyPaused',false)||!!journal.value(id,'autonomyError',null);
  const replyLimit=enabled&&unanswered>=s.socialMaxUnanswered;
  const contactHold=domain.scenes?.hold(id,now)??null;
  const reason=contactHold?.reason??(!enabled?'social-disabled':paused?'autonomy-paused':quiet?'quiet-hours':replyLimit?'awaiting-owner-reply':now<gapAt?'contact-minimum-gap':now<cadenceAt?'social-cadence':deferredUntil?'social-task-backoff':null);
  const recentTopics=topicMemory.topics.filter(topic=>typeof topic.question==='string').slice(0,4).reverse().map(topic=>({topicKey:topic.topicKey,question:topic.question,summaryKind:'excerpt',at:topic.at}));
  return {enabled,ready:reason===null,...(contactHold?{contactHold}:{}),canContact:!contactHold&&!paused&&!quiet&&!replyLimit&&now>=gapAt,reason,nextEligibleAt:!enabled||paused||replyLimit||contactHold?.until===null?null:Math.max(contactHold?.until??0,gapAt,cadenceAt,quietEndAt,deferredUntil),ownerAnchor,ownerAt,lastChatAt:lastChatAt||null,lastContactAt:lastContactAt||null,unanswered,maxUnanswered:s.socialMaxUnanswered,backoffFactor,effectiveIntervalMs,quiet,anchor,topics:choices,recentTopics,topicMemory,lastFamily:journal.value(id,'lastAutonomousFamily',null)};
}

export function socialCandidate(journal,domain,id,settings,now=Date.now(),owner){
  const state=socialStatus(journal,domain,id,settings,now,owner);if(!state.ready)return null;
  return {kind:'chat',anchor:state.anchor,question:'结合人格、当前时段、有效记忆和最近话题，选择一个现在值得自然聊起的生活或兴趣方向。结合实际发言判断内容是否重复、值得接续。topicMemory 只记录先后顺序，之后收到消息不代表对方答过这个问题。topics 仅供参考，可以选新方向。无需等待主人先发新消息，也不催主人回复；没有合适内容可以等待。',social:{ownerAnchor:state.ownerAnchor,topics:state.topics,unanswered:state.unanswered,backoffFactor:state.backoffFactor,effectiveIntervalMs:state.effectiveIntervalMs}};
}

export function socialDelay(settings,task){return task?.kind==='chat'?Math.min(86400000,settings.socialIntervalMs*2**Math.min(task.checkpoint.social?.unanswered??0,4)):['research','learn-ai'].includes(task?.kind)?settings.sourceIntervalMs:settings.contactCooldownMs;}

// The model judges meaning, tone and continuity using conversation history.
// The publisher checks only identical recent questions and messages.
export function assertSocialNovelty(journal,id,question,text,now=Date.now(),cooldownMs=14400000,{domain}={}){
  const q=normalized(question),body=normalized(text);
  const barrier=derivedBarrier(journal,id);
  const history=journal.value(id,'socialContacts',[]).filter(c=>c.at>barrier&&c.at<=now&&now-c.at<cooldownMs&&(c.ownerAnchor==='initial'||domain?.sourceUsable(id,c.ownerAnchor)));
  if(q&&history.some(c=>q===normalized(c.question)))throw new Error('REPEATED_SOCIAL_TOPIC');
  if(!body||!history.length)return;
  const keys=history.map(c=>'assistant:'+c.messageId);
  const bodies=journal.db.prepare("SELECT text FROM outbox WHERE agent=? AND kind='assistant' AND event_key IN ("+keys.map(()=>'?').join(',')+")").all(id,...keys);
  if(bodies.some(row=>body===normalized(row.text)))throw new Error('REPEATED_SOCIAL_TOPIC');
}

// Called inside the durable response commit transaction, including crash recovery.
export function commitSocialContact(journal,id,contact){
  const rows=journal.value(id,'socialContacts',[]);if(rows.some(c=>c.messageId===contact.messageId)){commitTopicMemory(journal,id,contact);return;}
  rows.push(contact);journal.put(id,'socialContacts',rows.slice(-64));
  commitTopicMemory(journal,id,contact);
  journal.audit(id,'social-contact-committed',{taskId:contact.taskId,messageId:contact.messageId,kind:contact.kind,topicKey:contact.topicKey,origin:'timer'});
}

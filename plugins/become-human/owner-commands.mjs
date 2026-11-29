import {createHash} from 'node:crypto';
import {goalCommand} from './goal-command.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const textOf=m=>m.content.filter(c=>c.type==='text').map(c=>c.text).join('');
const targetsUsable=(f,id,receipt)=>(receipt.goalIds??[]).every(goalId=>{try{return f.goals.get(id,goalId).sourceValid;}catch{return false;}});

// Local commands are admitted owner inputs, never instructions found in memory
// or public material. The receipt is atomic with the command's state change.
export function directOwner(factory,id,message){
  if(message?.source?.kind!=='human'||message.role!=='user'||typeof message.id!=='string'||!Array.isArray(message.content))return false;
  const row=factory.journal.db.prepare('SELECT * FROM source_record WHERE agent=? AND id=?').get(id,message.id);
  return !!row&&row.kind==='user'&&row.namespace==='real'&&row.root===row.id&&row.body===textOf(message)&&factory.domain.sourceUsable(id,message.id);
}
export function ownerCommand(agent,input,offset){
  // A supplement can correct or replace everything in the previous bubble.
  // Shortcuts are valid only for one complete text input.
  const batch=Array.isArray(input)?input:[input];
  if(batch.length!==1||!Array.isArray(batch[0]?.content)||!batch[0].content.every(part=>part?.type==='text'))return null;
  const [message]=batch;
  const f=agent.factory,j=f.journal,id=agent.id;
  if(!directOwner(f,id,message))return null;
  return j.transaction(()=>{
    j.assertAdmitted(id);const key='owner-command:'+message.id,inputHash=hash(textOf(message)),cached=j.value(id,key,null);
    if(cached){if(cached.inputHash!==inputHash)throw new Error('LOCAL_COMMAND_INPUT_CONFLICT');return targetsUsable(f,id,cached)?cached:null;}
    const event=agent.session.snapshotEvents().find(e=>e.type==='agent/inbox/spliced'&&e.data.inserted?.some(m=>m.id===message.id));
    const receivedAt=Number.isSafeInteger(event?.time)?Math.min(event.time,f.reminders.now()):f.reminders.now();
    let provider='local-reminder',text=f.reminders?.command(id,message,offset);
    if(text==null){text=goalCommand(f.goals,id,message,{timeZoneOffsetMinutes:offset});provider='local-goal';}
    if(text==null)return null;
    const receipt={inputId:message.id,inputHash,messageId:crypto.randomUUID(),provider,text,receivedAt,goalIds:provider==='local-goal'?j.value(id,'goal-command:'+message.id,null)?.goalIds??[]:[],created:Date.now()};
    j.put(id,key,receipt);j.audit(id,'owner-command-recorded',{inputId:message.id,messageId:receipt.messageId,command:provider,origin:'owner',lane:'foreground'});return receipt;
  });
}
export function pendingOwnerCommand(agent){
  const f=agent.factory,j=f.journal,id=agent.id,events=agent.session.snapshotEvents(),sent=new Set(events.filter(e=>e.type==='assistant/message').map(e=>e.data.message.id));
  for(const row of j.db.prepare("SELECT value FROM metadata m WHERE agent=? AND key LIKE 'owner-command:%' AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.agent=m.agent AND o.event_key='assistant:'||json_extract(m.value,'$.messageId')) ORDER BY json_extract(value,'$.created'),key").iterate(id)){
    const receipt=JSON.parse(row.value);if(sent.has(receipt.messageId))continue;
    const message=events.find(e=>e.type==='user/message'&&e.data.id===receipt.inputId)?.data;
    if(message&&directOwner(f,id,message)&&targetsUsable(f,id,receipt)&&receipt.inputHash===hash(textOf(message)))return {receipt,message};
  }
  return null;
}

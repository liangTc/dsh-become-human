import {alreadyShared,materialAlreadyShared} from './topic-memory.mjs';
import {createHash} from 'node:crypto';
import {contactDraft,outputDiagnostic} from './learning.mjs';
import {learningInvitationResult} from './learning-policy.mjs';
import {routeDisposition} from './learning-engagement.mjs';
import {socialStatus,socialDelay,assertSocialNovelty} from './social.mjs';
import {ownerSourceUsable} from './context.mjs';
import {reviewContact} from './contact-grounding.mjs';
const key=value=>createHash('sha256').update(value).digest('hex');
export function contactPublicationHold(agent,task,now=Date.now()){
  const {autonomy:store,domain,journal}=agent.factory,id=agent.id,s=store.settings(id);
  if(!s.enabled||!s.proactiveEnabled||journal.value(id,'autonomyPaused',false)||journal.value(id,'autonomyError',null))return 'contact-disabled';
  if(store.quiet(s,now))return 'quiet-hours';
  const last=agent.session.snapshotEvents().findLast(e=>e.type==='user/message');
  const owner=last?{id:last.data.id,time:last.time}:null,anchor=owner?.id??'initial:'+task.persona_version;
  const social=socialStatus(journal,domain,id,s,now,owner);
  if(social.contactHold)return social.contactHold.reason;
  if(task.kind==='chat')return task.checkpoint.anchor!==social.anchor?'contact-anchor-changed':social.reason;
  if(task.kind==='share-insight'){
    const note=agent.factory.learningPack?.available(s)&&store.offerableNote(id,store.note(id,task.checkpoint.noteId));
    if(!note||materialAlreadyShared(journal,id,note,now)||note.feedback?.value==='not-now'||journal.value(id,'learning-shared:'+note.id,false))return 'learning-invitation-deferred';
    const disposition=routeDisposition(journal,domain,id,(note.data.researchQuestion??'')+' '+note.data.title,now);
    const lastContact=Math.max(journal.value(id,'lastAutonomousContact',0),owner?.time??journal.value(id,'autonomyActivatedAt',now));
    return disposition.cooldownUntil>now||s.socialEnabled&&!social.canContact||now-lastContact<s.contactCooldownMs?'learning-invitation-deferred':null;
  }
  if(anchor!==task.checkpoint.anchor||journal.value(id,'care-user-anchor',null)===anchor)return 'contact-anchor-changed';
  if(s.socialEnabled)return 'care-mode-changed';
  const lastContact=Math.max(journal.value(id,'lastAutonomousContact',0),owner?.time??journal.value(id,'autonomyActivatedAt',now));
  return now-lastContact<s.contactCooldownMs?'contact-minimum-gap':null;
}
export async function executeContact(ctx){
  const {agent,signal,epoch,phase,valid,task}=ctx;
  const {journal,autonomy,domain}=agent.factory,id=agent.id,settings=autonomy.settings(id);
  let response;
  try{
    response=await ctx.executeModel(task);
    valid(agent,signal,epoch,task.persona_version);
    try{
      if(task.kind==='share-insight'){
        const note=autonomy.note(id,task.checkpoint.noteId);
        const evidenceIds=note?.data.claims?.flatMap(claim=>claim.evidenceIds??(claim.evidenceId?[claim.evidenceId]:[]))??[];
        response.text=learningInvitationResult(response.text,{evidenceIds});
      }else{
        const eligible=(response.ownerSourceIds??[]).filter(sourceId=>ownerSourceUsable(agent,sourceId));
        const draft=contactDraft(response.text,eligible,task.kind,{reviewPlain:true});
        response.text=draft.text;
        response.claimedOwnerSourceIds=draft.ownerSourceIds;
        response.plainContactDraft=draft.plain===true;
        if(task.kind==='chat'&&response.text!=='[WAIT]')assertSocialNovelty(journal,id,task.checkpoint.plan.question,response.text,Date.now(),settings.socialTopicCooldownMs,{domain});
      }
    }catch(error){
      const diagnostic=outputDiagnostic(error,{phase:'execution',text:response.text});
      journal.audit(id,'autonomy-output-rejected',{taskId:task.id,attemptId:response.rid,phase:'execution',code:error.message,responseHash:key(response.text),textChars:response.text.length,validationDiagnostic:diagnostic});
      journal.endAttempt(response.rid,{state:'validation-rejected',usage:response.usage,usageConfidence:response.usage?'reported':'unknown',error:error.message,textChars:response.text.length,reasoningChars:response.reasoningChars});
      if(!['INVALID_TASK_OUTPUT','INVALID_PROACTIVE_OUTPUT','INVALID_CARE_OUTPUT','INVALID_CHAT_OUTPUT','REPEATED_SOCIAL_TOPIC','UNSUPPORTED_OWNER_SOURCE','INTERNAL_EVIDENCE_REFERENCE'].includes(error.message))throw error;
      autonomy.defer(id,task,error.message,socialDelay(settings,task));
      autonomy.update(task.id,'failed',{...task.checkpoint,reason:error.message,failureDiagnostic:diagnostic});
      journal.put(id,'autonomyWait',error.message);response=null;phase('waiting');return;
    }
    if(response.text==='[WAIT]'){
      autonomy.update(task.id,'completed',task.checkpoint);
      autonomy.defer(id,task,'executor-wait',socialDelay(settings,task));
      response=null;phase('waiting');return;
    }
    // Check admission both sides of the async review. Only the eventual
    // durable message commits a chat, care or learning-invitation task.
    let reason=contactPublicationHold(agent,task);
    if(!reason&&!await reviewContact(ctx,response))reason='contact-grounding-wait';
    reason??=contactPublicationHold(agent,task);
    if(!reason&&alreadyShared(journal,id,response.contactBasis,Date.now(),settings.socialTopicCooldownMs))reason='contact-source-already-shared';
    if(reason){
      journal.endAttempt(response.rid,{state:'wait',usage:response.usage,usageConfidence:response.usage?'reported':'unknown',textChars:response.text.length,reasoningChars:response.reasoningChars});
      journal.audit(id,'social-publication-deferred',{taskId:task.id,reason});
      autonomy.defer(id,task,reason,socialDelay(settings,task));autonomy.update(task.id,'cancelled',{...task.checkpoint,reason});journal.put(id,'autonomyWait',reason);
      response=null;phase('waiting');return;
    }
    if(task.kind==='share-insight')response.noteId=task.checkpoint.noteId;
  }finally{ctx.response=response;}
}

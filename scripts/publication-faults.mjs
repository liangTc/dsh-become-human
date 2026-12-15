import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';

const answer='42';
const call=input=>JSON.stringify({capability:{tool:'search-conversation-memory',input}});
const unexpectedNative=['native-only','native-mixed','native-review','native-twice'];
const types=[...unexpectedNative,'reasoning-error','reasoning-error-twice','F01','F02','F03','F04','F05','F06','F07','F09','F13','F14','F15','cut-twice','read-then-empty','clean-after-failure'];

const expected={
  ...Object.fromEntries(unexpectedNative.map(key=>[key,['UNEXPECTED_MODEL_TOOL_CALL','unexpected-tool-call']])),
  'reasoning-error':['MODEL_EXECUTION_FAILED','interrupted'],'reasoning-error-twice':['MODEL_EXECUTION_FAILED','interrupted'],
  F01:['EMPTY_MODEL_OUTPUT','reasoning-only'],F02:['OUTPUT_LIMIT','truncated'],F03:['REQUEST_TIMEOUT','timeout'],
  F04:['INVALID_TOOL_INPUT','required-field-missing','input.queries'],F05:['INVALID_TOOL_INPUT','unexpected-fields','input'],
  F06:['INVALID_TOOL_INPUT','invalid-field-type','input.queries'],F07:['INVALID_CONVERSATION_REVIEW','invalid-json'],
  F09:['MODEL_EXECUTION_FAILED','interrupted'],F13:['INVALID_DIALOGUE_RESPONSE','natural-reply-required'],
  F14:['CONVERSATION_REVIEW_REJECTED','conversation-behavior'],
  'read-then-empty':['EMPTY_MODEL_OUTPUT','reasoning-only'],'cut-twice':['MODEL_EXECUTION_FAILED','interrupted'],
};
// Actual DSH adapter input. Never inject these into a live connection.
export async function replyFault(active,review,request,res,base,summary){
  const kind=summary?'summary':active.kind;
  assert(request.stream);
  if(review)active.reviews++;else if(!summary)active.drafts++;
  const first=active.drafts===1;
  const delta={role:'assistant'};
  const generationError=!review&&!summary&&(first&&kind==='reasoning-error'||kind==='reasoning-error-twice');
  let finish='stop';
  if(summary){
    const row=summary.input.turns[0].rows[0];
    delta.content=JSON.stringify({topics:[{text:'先前的对话',sourceIds:[row.sourceId??row.id]}],decisions:[],openQuestions:[],corrections:[]});
  }else if(unexpectedNative.includes(kind)&&(kind==='native-review'?review&&active.reviews===1:!review&&(first||kind==='native-twice'))){
    assert(!request.tools?.length);
    finish='tool_calls';
    delta.tool_calls=[{index:0,id:'call_unrequested',type:'function',function:{name:'search_conversation_memory',arguments:'{"queries":["synthetic-private-sentinel"]}'}}];
    if(kind==='native-mixed')delta.content='邮件已经发出了。';
  }else if(review){
    if(kind==='F07')delta.content='not-a-review';
    else if(kind==='F14')delta.content=JSON.stringify({unitChecks:review.replyUnits.map(({id})=>({id,purpose:'needs-correction'})),decision:'revise',issues:[{kind:'unsupported-tool-progress',span:'邮件已经发出了。',reason:'缺少发送回执。'}]});
    else delta.content=JSON.stringify({unitChecks:review.replyUnits.map(({id})=>({id,purpose:'answer',basis:'只给所问结果。'})),assessment:'有直接的答案。',decision:'accept',issues:[]});
  }else if(generationError||first&&kind==='F01'||!first&&kind==='read-then-empty'){
    delta.reasoning_content='synthetic-private-sentinel';delta.content='';
  }else if(first&&kind==='F02'){delta.content='{"reply":"不完整';finish='length';}
  else if(first&&kind==='F04')delta.content=call({});
  else if(first&&kind==='F05')delta.content=call({queries:['上次 报告'],extra:'synthetic-private-sentinel'});
  else if(first&&kind==='F06')delta.content=call({queries:'上次 报告'});
  else if(first&&kind==='F13')delta.content='{"reply":';
  else if(kind==='F14')delta.content=JSON.stringify({reply:'邮件已经发出了。'});
  else if(first&&kind==='read-then-empty')delta.content=call({queries:['上次 报告']});
  else if(first&&['F03','F09'].includes(kind)||kind==='cut-twice')delta.content='{"reply":"中断';
  else delta.content=answer;
  res.writeHead(200,{'content-type':'text/event-stream'});
  const write=choices=>res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices,
    ...(!choices.length?{usage:{prompt_tokens:18,completion_tokens:9,total_tokens:27}}:{})})+'\n\n');
  write([{index:0,delta,finish_reason:null}]);
  if(generationError){
    assert(!request.tools?.length);
    res.write('data: '+JSON.stringify({error:{message:'generation ended before final text',type:'server_error'}})+'\n\n');
    res.end('data: [DONE]\n\n');return;
  }
  if(!review&&first&&kind==='F03'){
    await wait(3500);
    if(!res.destroyed)res.destroy();
    return;
  }
  if(!review&&(first&&kind==='F09'||kind==='cut-twice')){await wait(150);res.destroy();return;}
  write([{index:0,delta:{},finish_reason:finish}]);write([]);
  res.end('data: [DONE]\n\n');
}

export async function publicationFaults({chat,control,sessionId,until,rpc,im,db,activate,probe}){
  const findings=[],errors=[];
  let started=false;
  for(let round=1;round<=(probe?1:3);round++)for(const kind of types){
    const question=kind==='F14'?'邮件有发送回执吗？':kind==='read-then-empty'?'帮我查查上次报告的原话。':'把18和24加起来，只给结果';
    const state={kind,drafts:0,reviews:0,deliveryAttempts:0};
    activate(state);
    const since=(await chat()).latestSeq;
    await control('message',{text:question,requestId:randomUUID()});
    if(!started){await control('start');started=true;}
    const final=await until(async()=>{
      const s=await chat();
      return !s.agentBusy&&s.messages.some(row=>row.seq>since&&['assistant','status'].includes(row.kind))&&s;
    },kind+' final status',70000);
    const shown=final.messages.filter(row=>row.seq>since&&['assistant','status'].includes(row.kind));
    const log=await rpc('read',{kind:'brain-timeline',sessionId,category:'chat',exportScope:'range'});
    const trace=log.items[0].trace;
    if(probe&&['F01','F02','F03','F09','read-then-empty'].includes(kind)){
      const facts=trace.attempts.map(({id})=>{
        const row=db.prepare("SELECT failure_facts FROM attempt WHERE id=?").get(id);
        const f=JSON.parse(row?.failure_facts??'null');
        if(!f)return {};
        const d=f.diagnostic;
        return {phase:f.phase,finish:f.streamFinish,type:f.exceptionType,category:d?.category,upstream:d?.upstreamCode,
          message:d?.upstreamMessage?.slice(0,112),reasoning:f.reasoningChars,chars:f.textChars};
      });
      console.log('PROBE '+kind+' '+JSON.stringify({facts,jobs:trace.jobs.map(j=>[j.tool,j.status])}));
    }
    const record={kind,round,drafts:state.drafts,reviews:state.reviews,visible:shown.map(r=>r.kind),answered:shown[0]?.text===answer,
      attempts:trace.attempts.length,first:trace.firstFailure?.code,reason:trace.firstFailure?.reason,stage:trace.firstFailure?.stage,
      field:trace.firstFailure?.field,count:trace.publicationCount,repairs:trace.retryCount,outcome:trace.outcome};
    try{
      assert.equal(final.desired,'running');assert.equal(final.sessionId,sessionId);
      assert.equal(shown.length,1);assert.equal(trace.publicationCount,Number(shown[0].kind==='assistant'));
      assert(!JSON.stringify(log).includes('synthetic-private-sentinel'));
      assert(!shown.some(row=>/中断|不完整|邮件已经发出了|synthetic-private-sentinel/.test(row.text)&&row.kind==='assistant'));
      if(shown[0].kind==='assistant'){
        state.deliverySeq=shown[0].seq;
        await until(async()=>{await im.tick();return im.db.prepare("SELECT state FROM delivery WHERE channel=? AND session=? AND seq=?").get('test-im',sessionId,shown[0].seq)?.state===(kind==='F15'?'unknown':'sent');},kind+' delivery');
        im.withDeliveryTrace(sessionId,log);
        record.delivery=trace.delivery;
        assert.equal(trace.userReceived,'unknown');
        if(kind==='F15'){
          await im.tick();await im.tick();
          assert.equal(state.deliveryAttempts,1);
          assert.equal(trace.delivery,'unknown');
        }
      }
      assert.equal(trace.outcome,shown[0].kind==='assistant'?'published':'failed-visible');
      const expectFailure=['native-twice','reasoning-error-twice','F14','read-then-empty','cut-twice'].includes(kind);
      assert.equal(trace.outcome,expectFailure?'failed-visible':'published');
      if(!expectFailure)assert.equal(record.answered,true);
      const [code,reason,field]=expected[kind]??[];
      assert.equal(record.first,code);assert.equal(record.reason,reason);
      if(field)assert.equal(record.field,field);
      assert.equal(record.repairs,code?1:0);
      if(kind==='read-then-empty'){
        assert.deepEqual(trace.jobs.map(j=>[j.tool,j.status]),[['search-conversation-memory','completed']]);
        assert.equal(record.attempts,3);
      }
      if(kind==='cut-twice')assert.equal(record.attempts,2);
      if(kind==='reasoning-error'||kind==='reasoning-error-twice'){
        assert.equal(state.drafts,2);assert.equal(trace.jobs.length,0);
        assert.equal(trace.firstFailure.upstreamCode,'PI_AI_ERROR');
        assert.equal(trace.firstFailure.httpStatus,undefined);
        assert.equal(state.reviews,kind==='reasoning-error'?1:0);
        const rows=trace.attempts.map(({id})=>db.prepare("SELECT request,failure_facts FROM attempt WHERE id=?").get(id));
        assert(!JSON.stringify(rows).includes('synthetic-private-sentinel'));
        assert.equal(rows.filter(row=>JSON.parse(row.request).streamRecoveryReason==='interrupted').length,1);
      }
      if(unexpectedNative.includes(kind)){
        assert.equal(trace.jobs.length,0);
        assert.equal(state.drafts,kind==='native-review'?1:2);
        assert.equal(state.reviews,kind==='native-twice'?0:kind==='native-review'?2:1);
        const attempts=trace.attempts.map(({id})=>db.prepare("SELECT request,usage_confidence,failure_facts FROM attempt WHERE id=?").get(id));
        assert(!JSON.stringify(attempts).includes('synthetic-private-sentinel'));
        const rejected=attempts.filter(a=>JSON.parse(a.failure_facts??'null')?.diagnostic?.category==='unexpected-tool-call');
        assert.equal(rejected.length,kind==='native-twice'?2:1);
        for(const row of rejected){
          const facts=JSON.parse(row.failure_facts);
          assert.equal(facts.streamFinish,'tool-calls');
          assert.equal(facts.nativeToolOutput,true);
          assert.equal(row.usage_confidence,'reported');
        }
        assert.equal(attempts.filter(a=>JSON.parse(a.request).streamRecoveryReason==='tool-protocol').length,1);
      }
    }catch(error){errors.push({kind,round,reason:error.message.slice(0,162)});}
    findings.push(record);
    console.log('FAULT '+JSON.stringify(record));
  }
  console.log(JSON.stringify({mode:'isolated DSH with local provider',count:findings.length,errors}));
  assert.deepEqual(errors,[]);
}

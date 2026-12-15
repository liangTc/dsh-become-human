import './test-dependencies.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {ControlJournal} from '../plugins/become-human/driver.mjs';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {PersonaDevelopment} from '../plugins/become-human/persona-development.mjs';

const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'human-growth-')),id=randomUUID(),file=path.join(tmp,'journal.sqlite'),day=86400000;
let journal,domain,p,passed=0,time=Date.now()-9*day;
const clock=()=>time,check=value=>{assert(value);passed++;};
function open(){
 journal=new ControlJournal(file);journal.ensure(id);journal.set(id,'running');
 domain=new DomainMemory(journal,{clock});p=new PersonaDevelopment(journal,domain,{clock});
 domain.development=p;journal.domain=domain;
}
function source(body,age=0){
 const mid=randomUUID();
 domain.observe(id,{id:mid,source:{kind:'human'},content:[{type:'text',text:body}]},time-age);
 return mid;
}
function review(refs,extra={}){
 const item={target:'agent-tendency',kind:'habit',key:'verify-before-reporting',label:'核对后汇报',description:'汇报任务前先确认产物状态。',strength:.55,confidence:.87,reason:'复核任务时减少了重复确认。',refs,...extra};
 return p.applyReview(id,{items:[item],reviewId:randomUUID(),baseVersion:p.settings(id).version});
}
try{
 open();const initial=domain.persona(id).core;
 p.configure(id,{enabled:true});
 const repeated=[source('这次核对得很好。',2*day),source('这次核对得很好。',day),source('这次核对得很好。')];
 const duplicate=review(repeated);check(!duplicate.review.applied&&duplicate.pending[0].independentRoots===1);
 time+=day;
 const words=['我妹妹说你做得很好。','我喜欢蓝色。','转述同事的建议。'];
 for(const body of words)check(!p.sourceEvidence(id,source(body)));
 const fixture=source('这条来自开发样例。');journal.put(id,'fixture:'+fixture,true);check(!p.sourceEvidence(id,fixture));
 const prior=[source('发布前核过版本号。',2*day),source('今天核对了清单。',day),source('导出后检查了实际内容。')];
 check(review(prior,{confidence:.69}).review.applied===0);
 time+=day;const accepted=review(prior),change=accepted.history[0];
 check(accepted.review.applied===1&&change.before===0&&change.after===.1&&change.adoption==='automatic');
 check(domain.persona(id).core===initial&&p.context(id)[0].strength===.1);
 const key='habit:verify-before-reporting',messageId=randomUUID();
 p.recordUse(id,{messageId,shown:[key],used:[]});
 p.recordUse(id,{messageId,shown:[key],used:[key]});
 p.recordUse(id,{messageId:randomUUID(),shown:[key],used:[key,'unknown']});
 const stats=p.snapshot(id).currentTraits[0];check(stats.shown===2&&stats.declared===1);
 time+=day;
 const fresh=[source('看到输出格式正确。',1000),source('会话在恢复后仍然相同。',500),source('回复带上了运行结果。')];
 const narrow=review([...prior,...fresh]);
 check(!narrow.review.applied&&narrow.pending[0].statusReason==='longer-observation-needed');
 time+=day;check(review(prior,{key:'new-name'}).review.applied===0);
 journal.close();open();check(p.context(id).length===1);
 time+=day;
 const next=review([fresh[0],fresh[1],source('再次核对了更新后的列表。')]);
 check(next.review.applied===1&&next.currentTraits[0].strength===.2);
 const recent=next.history[0];p.revert(id,recent.id,next.version);
 check(p.context(id)[0].strength===.1);
 time+=day;p.configure(id,{enabled:false});
 assert.throws(()=>review(fresh),/PERSONA_DEVELOPMENT_DISABLED/);passed++;
 check(!p.context(id).length);p.configure(id,{enabled:true});
 journal.db.prepare("UPDATE source_record SET status='revoked' WHERE agent=? AND id=?").run(id,prior[1]);
 check(!p.context(id).length);
 time+=day;domain.setCore(id,'以工作助手身份协助当前主人。');
 journal.close();open();
 check(!p.context(id).length&&domain.persona(id).core==='以工作助手身份协助当前主人。');
 const final=p.snapshot(id);check(final.history.some(row=>row.status==='invalid'&&row.redacted)&&final.history.some(row=>row.id===recent.id&&row.status==='reverted'));
 console.log(JSON.stringify({suite:'persona-week',simulatedDays:7,passed,failed:0}));
}finally{journal?.close();await fs.rm(tmp,{recursive:true,force:true});}

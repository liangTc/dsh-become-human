import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {DomainMemory} from '../plugins/become-human/domain.mjs';
import {BehaviorRegistry} from '../plugins/become-human/behaviors.mjs';
import {PluginDevelopment} from '../plugins/become-human-web/plugin-development.mjs';
import {createHostCapabilities} from '../plugins/become-human-web/host-capabilities.mjs';
import {developmentPromptBytes} from '../plugins/become-human-web/plugin-development-limits.mjs';
import {developmentRequirementContext,captureDevelopmentRequirements,validateDevelopmentRequirements,syncDevelopmentFeedback} from '../plugins/become-human/development-requirements.mjs';
import {registerPluginDevelopmentCapability,pluginDevelopmentRevisionBehavior} from '../plugins/become-human/capability-plugin-development.mjs';

const parent=path.resolve('.dsh-verify');await fs.mkdir(parent,{recursive:true});const root=await fs.mkdtemp(path.join(parent,'requirements-'));
const original='完整契约：\r\n输入 {text:字符串}；结果严格为 {Totals:{Accepted:数字,Rejected:数字},Skipped:数字}。\n保留大小写与嵌套；缺失 text、非字符串和多余字段均拒绝；空串返回全零。仅处理提供的文本。';
const passed=[];let count=0;
registerHooks({resolve(name,context,next){try{return next(name,context);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||name.startsWith('.')||name.includes(':'))throw error;return next(name,{...context,parentURL:pathToFileURL(path.resolve('plugins/become-human-web/manager.mjs')).href});}}});
async function fixture(){
  const dir=path.join(root,String(++count)),db=new DatabaseSync(':memory:'),values=new Map();let creates=0,installs=0;
  db.exec('CREATE TABLE attempt(id TEXT PRIMARY KEY,agent TEXT,state TEXT,request TEXT,started INTEGER)');
  const journal={db,assertAdmitted(id){assert.equal(id,'human');},value:(_id,key,fallback)=>values.has(key)?values.get(key):fallback,put:(_id,key,value)=>values.set(key,value)};
  const domain=new DomainMemory(journal),matter={id:'matter-a',version:1,origin:'agent',status:'watching',title:'可复用计算能力',expectedOutcome:'由自主建议发起，等待主人审查',refs:[]};
  const factory={journal,domain,cognition:{getMatter(id,key){assert.equal(id,'human');assert.equal(key,matter.id);return structuredClone(matter);}},autonomy:{quiet:()=>false},behaviors:new BehaviorRegistry()};
  const agent={id:'human',factory},task={id:'selection-a',checkpoint:{}};
  const add=(id,body=original,extra={})=>domain.source('human',{id,body,...extra});add('owner-a');add('not-visible','另一条不在本轮可见上下文中的主人原话');
  const select=(ids=['owner-a'],state='selected')=>{
    const catalog=developmentRequirementContext(agent,{recent:ids.map(id=>({id,role:'user'})),cognition:{matters:[matter]}});
    db.prepare('INSERT OR REPLACE INTO attempt VALUES(?,?,?,?,?)').run(task.id,'human',state,JSON.stringify({taskId:task.id,lane:'selection',context:{developmentRequirementSources:catalog.sources.map(({id,hash})=>({id,hash})),developmentRequirementMatters:catalog.matters.map(({id,version})=>({id,version}))}}),Date.now());return catalog;
  };
  select();const capture=(input={requirementKind:'owner-request',ownerSourceIds:['owner-a']})=>captureDevelopmentRequirements(factory,'human',input,task);
  const options={root:dir,hostCapabilities:{async openDevelopment(){creates++;return {sessionId:'developer',taskAccepted:true};}},extensions:{async submit(){installs++;}},getHumanSessionId:async()=>'human',validateRequirementBasis:(id,basis)=>validateDevelopmentRequirements(factory,id,basis)};
  let service=await new PluginDevelopment(options).init();
  const spec=()=>({sessionId:'human',requestId:'proposal-a',need:'补齐可复用能力',expectedOutcome:'严格保留主人原文契约',scope:'只处理输入文本',packageName:'human-requirements-fixture',requirementBasis:capture()});
  const propose=()=>service.propose(spec());
  const review=id=>service.review({id,sessionId:'human'});
  const approve=async(id,prior)=>service.approve({id,sessionId:'human',reviewDigest:(prior??await review(id)).reviewDigest,approved:true,installApproved:true});
  const feedback=(proposal,extra={})=>service.requestChanges({id:proposal.id,sessionId:'human',requestId:'feedback-a',expectedRevision:proposal.revision,feedback:'请逐字核对原结果结构和全部失败条件，不新增返回字段。',...extra});
  const revision=(proposal,extra={})=>service.revise({proposalId:proposal.id,sessionId:'human',requestId:'revision-a',expectedRevision:proposal.revision,feedbackRequestId:proposal.pendingFeedback.requestId,need:'按原文实现可复用能力',expectedOutcome:'精确的嵌套结果和输入失败条件',scope:'仅处理明确输入，不访问外部系统',...extra});
  return {db,journal,domain,values,factory,agent,task,matter,add,select,capture,spec,propose,review,approve,feedback,revision,get service(){return service;},get creates(){return creates;},get installs(){return installs;},async reopen(){await service.close();service=await new PluginDevelopment(options).init();},async close(){await service.close();db.close();}};
}
async function check(name,fn){const x=await fixture();try{await fn(x);passed.push(name);console.log('ok '+passed.length+' - '+name);}finally{await x.close();}}
try{
await check('A failed SQLite initialization releases its file and retains the original error',async()=>{
  const service=new PluginDevelopment({root:path.join(root,'failed-init')});
  const file=path.join(service.root,'plugin-development.sqlite');
  await fs.mkdir(service.root,{recursive:true});
  const bad=Buffer.alloc(1024,42);
  await fs.writeFile(file,bad,{flag:'wx'});
  try{
    await assert.rejects(service.init(),e=>e.code==='ERR_SQLITE_ERROR');
    assert.equal(service.db,undefined);
    assert.deepEqual(await fs.readFile(file),bad);
    await fs.rename(file,file+'.preserved');
    await service.init();
  }finally{await service.close();}
});
await check('catalog contains only visible direct owner sources and preserves exact complete text',x=>{
  const catalog=x.select();assert.deepEqual(catalog.sources.map(row=>row.id),['owner-a']);assert.equal(catalog.sources[0].text,original);assert.equal(x.capture().sources[0].text,original);
  assert.throws(()=>x.capture({requirementKind:'owner-request',ownerSourceIds:['not-visible']}),/NOT_VISIBLE/);
});
await check('imported, derived and other-session sources cannot become owner requirements',x=>{
  x.add('imported','材料',{kind:'imported'});x.add('derived','改写',{kind:'derived',root:'owner-a'});x.add('other','外部主人');x.db.prepare('UPDATE source_record SET agent=? WHERE id=?').run('someone-else','other');
  assert.deepEqual(x.select(['imported','derived','other']).sources,[]);assert.throws(()=>x.capture({requirementKind:'owner-request',ownerSourceIds:['other']}),/NOT_VISIBLE/);
});
await check('only an actual selected attempt can establish source visibility',x=>{x.select(['owner-a'],'failed');assert.throws(()=>x.capture(),/NOT_VISIBLE/);});
await check('withdrawal after selection invalidates captured owner requirements',x=>{x.db.prepare("UPDATE source_record SET status='deleted' WHERE id='owner-a'").run();assert.throws(()=>x.capture(),/SOURCE_STALE/);});
await check('a changed source hash after selection is never silently refreshed',x=>{x.db.prepare("UPDATE source_record SET body='changed' WHERE id='owner-a'").run();assert.throws(()=>x.capture(),/SOURCE_STALE/);});
await check('duplicate source identities are refused',x=>{assert.throws(()=>x.capture({requirementKind:'owner-request',ownerSourceIds:['owner-a','owner-a']}),/SOURCE_INVALID/);});
await check('development test labels remain explicit without disqualifying the owner task',x=>{x.values.set('fixture:owner-a',true);x.select();const basis=x.capture();assert.equal(basis.sources[0].developmentOnly,true);assert.equal(basis.sources[0].text,original);assert.equal(x.db.prepare('SELECT count(*) n FROM memory_record').get().n,0);});
await check('overlong legacy source fails without truncating its body',x=>{x.db.prepare("UPDATE source_record SET body=? WHERE id='owner-a'").run('a'.repeat(4097));assert.throws(()=>validateDevelopmentRequirements(x.factory,'human',{version:1,kind:'owner-request',sources:[{id:'owner-a',hash:'irrelevant'}]}),/REQUIREMENT_TOO_LARGE/);});
await check('aggregate limit measures UTF-8 bytes instead of Chinese character count',x=>{
  const refs=[];for(let i=0;i<3;i++){const id='han-'+i;x.add(id,'汉'.repeat(4096));const catalog=developmentRequirementContext(x.agent,{recent:[{id,role:'user'}]});refs.push(catalog.sources[0]);}
  assert(refs.reduce((n,r)=>n+r.text.length,0)<16384);assert(refs.reduce((n,r)=>n+Buffer.byteLength(r.text),0)>32768);
  assert.throws(()=>validateDevelopmentRequirements(x.factory,'human',{version:1,kind:'owner-request',sources:refs}),/REQUIREMENT_TOO_LARGE/);
});
await check('agent proposal is labelled and bound to a visible current agent matter',x=>{const basis=x.capture({requirementKind:'agent-proposal',matterId:'matter-a'});assert.equal(basis.kind,'agent-proposal');assert.deepEqual(basis.sources,[]);assert.equal(basis.matter.id,'matter-a');x.matter.version++;assert.throws(()=>x.capture({requirementKind:'agent-proposal',matterId:'matter-a'}),/SOURCE_STALE/);});
await check('owner and agent proposal source kinds cannot be mixed',x=>{assert.throws(()=>x.capture({requirementKind:'agent-proposal',matterId:'matter-a',ownerSourceIds:['owner-a']}),/NOT_VISIBLE/);});
await check('review and approved development spec contain the same complete requirement snapshot',async x=>{const proposal=await x.propose(),review=await x.review(proposal.id);assert.equal(review.proposal.requirementBasis.sources[0].text,original);const approved=await x.approve(proposal.id,review);await x.service.prepare(approved);const spec=JSON.parse(await fs.readFile(path.join(approved.workspace,'.human-development.json')));assert.equal(spec.requirementBasis.sources[0].text,original);assert.equal(spec.revision,1);assert.equal(spec.approvalDigest,review.reviewDigest);assert(approved.need!==original);assert.equal(x.creates,0);});
await check('model supplied rewritten source text cannot replace kernel evidence',async x=>{const input=x.spec();input.requirementBasis.sources[0].text='改写过的伪原文';await assert.rejects(x.service.propose(input),/SOURCE_STALE/);});
await check('withdrawn source makes a previously displayed approval unusable',async x=>{const p=await x.propose(),r=await x.review(p.id);x.db.prepare("UPDATE source_record SET status='deleted' WHERE id='owner-a'").run();await assert.rejects(x.approve(p.id,r),/SOURCE_STALE/);assert.equal(x.service.get(p.id,'human').status,'proposed');});
await check('withdrawal after approval prevents developer preparation and host session creation',async x=>{const p=await x.propose(),a=await x.approve(p.id);x.db.prepare("UPDATE source_record SET status='deleted' WHERE id='owner-a'").run();await assert.rejects(x.service.prepare(a),/SOURCE_STALE/);await x.service.advance();assert.equal(x.creates,0);assert.equal(x.installs,0);});
await check('owner feedback increments revision and blocks the old approval digest',async x=>{const p=await x.propose(),r=await x.review(p.id),changed=await x.feedback(p);assert.equal(changed.status,'changes-requested');assert.equal(changed.revision,2);await assert.rejects(x.approve(p.id,r),/APPROVAL_REQUIRED/);await assert.rejects(x.approve(p.id),/STATE_CHANGED/);});
await check('feedback request replay is idempotent and changed payload conflicts',async x=>{const p=await x.propose(),a=await x.feedback(p),b=await x.feedback(p);assert.equal(a.revision,b.revision);assert.equal(b.feedbackHistory.length,1);await assert.rejects(x.feedback(p,{feedback:'另一条反馈'}),/REQUEST_ID_CONFLICT/);});
await check('feedback CAS rejects a second independent stale owner update',async x=>{const p=await x.propose();await x.feedback(p);await assert.rejects(x.feedback(p,{requestId:'feedback-b'}),/REVISION_STALE/);});
await check('model revision retains immutable original requirements and all owner feedback',async x=>{const p=await x.propose(),pending=await x.feedback(p),done=await x.revision(pending);assert.equal(done.status,'proposed');assert.equal(done.revision,3);assert.deepEqual(done.requirementBasis,p.requirementBasis);assert.equal(done.feedbackHistory[0].text,pending.pendingFeedback.text);assert.equal(done.revisionHistory.length,2);assert(!done.approvalDigest);const approved=await x.approve(done.id);await x.service.prepare(approved);const spec=JSON.parse(await fs.readFile(path.join(approved.workspace,'.human-development.json')));assert.equal(spec.ownerFeedback[0].text,pending.pendingFeedback.text);assert.equal(spec.revision,3);});
await check('model revision replay stays one revision and conflicting retry is refused',async x=>{const p=await x.propose(),pending=await x.feedback(p),done=await x.revision(pending),replay=await x.revision(pending);assert.equal(done.revision,replay.revision);await assert.rejects(x.revision(pending,{scope:'扩大权限'}),/REQUEST_ID_CONFLICT/);});
await check('new owner feedback invalidates an already planned model revision',async x=>{const p=await x.propose(),first=await x.feedback(p);await x.feedback(first,{requestId:'feedback-b'});await assert.rejects(x.revision(first),/REVISION_STALE/);});
await check('concurrent feedback during source validation cannot be overwritten by approval',async x=>{
  const p=await x.propose(),r=await x.review(p.id);let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  x.service.validateRequirementBasis=async(id,basis)=>{entered();await gate;return validateDevelopmentRequirements(x.factory,id,basis);};
  const approval=x.approve(p.id,r);await started;await x.feedback(p);release();await assert.rejects(approval,/REVISION_STALE/);assert.equal(x.service.get(p.id,'human').status,'changes-requested');
});
await check('rejection while model revision awaits source validation never resurrects the proposal',async x=>{
  const p=await x.propose(),pending=await x.feedback(p);let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  x.service.validateRequirementBasis=async(id,basis)=>{entered();await gate;return validateDevelopmentRequirements(x.factory,id,basis);};
  const revision=x.revision(pending);await started;await x.service.reject({id:p.id,sessionId:'human'});release();await assert.rejects(revision,/STATE_CHANGED/);assert.equal(x.service.get(p.id,'human').status,'rejected');
});
await check('terminal, approved and uncertain operations cannot be revised or reopened by feedback',async x=>{const p=await x.propose();for(const status of ['rejected','unknown','approved','creating','developing','checking','needs-verification','failed','interrupted','cancelled','installing','completed']){const t=x.service.get(p.id,'human');t.status=status;x.service.save(t);await assert.rejects(x.feedback(p,{requestId:'feedback-'+status}),/STATE_CHANGED/);await assert.rejects(x.revision({...p,pendingFeedback:{requestId:'any'}},{requestId:'revision-'+status}),/STATE_CHANGED/);}assert.equal(x.creates,0);assert.equal(x.installs,0);});
await check('presence of developer or installation receipts blocks revision even with forged pending status',async x=>{const p=await x.propose();for(const key of ['developmentSessionId','developmentInput','installInput','approvalDigest']){const t={...p,[key]:'existing'};x.service.save(t);await assert.rejects(x.feedback(p,{requestId:'feedback-'+key}),/STATE_CHANGED/);}});
await check('old and revised exact rejected specs remain deduplicated',async x=>{const p=await x.propose(),pending=await x.feedback(p),done=await x.revision(pending);await x.service.reject({id:p.id,sessionId:'human'});const old=await x.service.propose({...x.spec(),requestId:'again-old'}),revised=await x.service.propose({...x.spec(),need:done.need,expectedOutcome:done.expectedOutcome,scope:done.scope,requestId:'again-revised'});assert.equal(old.id,p.id);assert.equal(revised.id,p.id);assert.equal(revised.status,'rejected');});
await check('unresolved package rewording is still blocked',async x=>{await x.propose();await assert.rejects(x.service.propose({...x.spec(),need:'换措辞',requestId:'another'}),/PACKAGE_REQUEST_EXISTS/);});
await check('pending feedback and idempotency survive service restart without development side effects',async x=>{const p=await x.propose();await x.feedback(p);await x.reopen();const pending=x.service.get(p.id,'human');assert.equal(pending.status,'changes-requested');assert.equal((await x.feedback(p)).revision,2);await x.service.advance();assert.equal(x.creates,0);});
await check('feedback projection respects manual pause and replaces stale projections',x=>{let wakes=0;const agent={...x.agent,desired:()=>({desired:'paused'}),pump(){wakes++;}};const row={id:'proposal',revision:2,pendingFeedback:{requestId:'feedback',text:'修改'},requirementBasis:{version:1,kind:'agent-proposal',sources:[]}};syncDevelopmentFeedback(agent,[row]);assert.equal(wakes,0);agent.desired=()=>({desired:'running'});syncDevelopmentFeedback(agent,[]);assert.equal(wakes,1);assert.deepEqual(x.values.get('pluginDevelopmentRevisions'),[]);});
await check('autonomous revision behavior uses only exact pending owner feedback and never grants approval',async x=>{const p=await x.propose(),pending=await x.feedback(p);x.values.set('pluginDevelopmentRevisions',[pending]);const operations=[];const dispose=registerPluginDevelopmentCapability({register(){return ()=>{};}},{factory:x.factory,request:async(operation,input,options)=>{operations.push(operation);return x.service.revise({...input,sessionId:options.context.agent,requestId:options.context.requestId});}});try{const b=x.factory.behaviors.providers.get(pluginDevelopmentRevisionBehavior);assert.equal(b.opportunities(x.agent,{now:Date.now(),settings:{enabled:true}}).length,1);const input={proposalId:p.id,expectedRevision:pending.revision,feedbackRequestId:pending.pendingFeedback.requestId,need:'修订需要',expectedOutcome:'按原文验收',scope:'原范围'};const result=await b.execute(x.agent,input,{task:x.task,valid(){}});assert.equal(result.proposalId,p.id);assert.deepEqual(operations,['plugin-development-revise']);assert.equal(x.service.get(p.id,'human').status,'proposed');assert.equal(x.creates,0);await assert.rejects(b.execute(x.agent,input,{task:x.task,valid(){}}),/REVISION_STALE/);}finally{dispose();}});
await check('complete UTF-8 spec size is checked before approval',async x=>{const p=await x.propose(),t=x.service.get(p.id,'human');t.feedbackHistory=[{requestId:'oversized',text:'汉'.repeat(90000)}];x.service.save(t);await assert.rejects(x.approve(p.id),/REQUIREMENT_TOO_LARGE/);assert.equal(x.service.get(p.id,'human').status,'proposed');assert.equal(x.creates,0);});
await check('actual selection context records exact source catalog for later kernel capture',async()=>{
  const {ControlJournal}=await import('../plugins/become-human/driver.mjs'),{AutonomyStore}=await import('../plugins/become-human/autonomy-store.mjs'),{ReminderStore}=await import('../plugins/become-human/reminders.mjs'),{contextMessages}=await import('../plugins/become-human/context.mjs');
  const journal=new ControlJournal(path.join(root,'context.sqlite')),id='context-human';journal.ensure(id);
  try{
    const domain=new DomainMemory(journal),autonomy=new AutonomyStore(journal,domain),reminders=new ReminderStore(journal),factory={journal,domain,autonomy,reminders},agent={id,factory,session:{snapshotEvents:()=>[]},desired:()=>journal.get(id)};
    const longText='请保留完整合同。'.repeat(40)+original;domain.source(id,{id:'original-request',body:longText});domain.save(id,{type:'episode',payload:{userSaid:longText},refs:['original-request'],confidence:1});
    const task=autonomy.task(id,'behavior-choice',{candidate:{question:'补齐当前执行能力'}},domain.persona(id).version);
    const messages=contextMessages(agent,'selection','核对当前能力与需求',{persona:domain.persona(id),opportunities:[{behavior:{id:'propose-plugin-development'}}],domain:{}},task),data=JSON.parse(messages[1].content[0].text);
    assert.equal(data.developmentRequirements.sources[0].text,longText);assert(data.domain.memories[0].payload.userSaid.length<longText.length);
    const request={taskId:task.id,lane:'selection',context:messages.contextReport,messages};journal.db.prepare('INSERT INTO attempt(id,agent,state,request,started) VALUES(?,?,?,?,?)').run('selection-receipt',id,'selected',JSON.stringify(request),Date.now());
    assert.equal(captureDevelopmentRequirements(factory,id,{requirementKind:'owner-request',ownerSourceIds:['original-request']},task).sources[0].text,longText);
    const feedback=[{id:'proposal',revision:2,pendingFeedback:{requestId:'feedback',text:'逐字核对'},requirementBasis:{version:1,kind:'owner-request',sources:data.developmentRequirements.sources}}];journal.put(id,'pluginDevelopmentRevisions',feedback);
    const revisionMessages=contextMessages(agent,'selection','按反馈修订',{persona:domain.persona(id),opportunities:[{behavior:{id:'revise-plugin-development'}}],domain:{}},task);
    assert.deepEqual(JSON.parse(revisionMessages[1].content[0].text).developmentRevisions,feedback);
  }finally{journal.close();}
});
await check('listing many Chinese proposals remains within the read-tool byte limit',async x=>{for(let i=0;i<12;i++)await x.service.propose({...x.spec(),requestId:'proposal-'+i,packageName:'human-proposal-'+i,need:'需求'.repeat(500),expectedOutcome:'预期'.repeat(500),scope:'范围'.repeat(500)});const list=await x.service.listForModel('human');assert.equal(list.total,12);assert.equal(list.more,true);assert(list.items.length>0);assert(Buffer.byteLength(JSON.stringify(list))<=32768);});
await check('replaying approval after source withdrawal cannot revive its authority',async x=>{const p=await x.propose(),review=await x.review(p.id);await x.approve(p.id,review);x.db.prepare("UPDATE source_record SET status='deleted' WHERE id='owner-a'").run();await assert.rejects(x.approve(p.id,review),/SOURCE_STALE/);assert.equal(x.creates,0);});
await check('large approval is persisted once in the private workspace and referenced by the host prompt',async x=>{
  const base=x.spec(),ids=[];for(let i=0;i<3;i++){const id='long-'+i;x.add(id,'合同'.repeat(1600));ids.push(id);}x.select(ids);
  const p=await x.service.propose({...base,requirementBasis:x.capture({requirementKind:'owner-request',ownerSourceIds:ids})}),a=await x.approve(p.id);await x.service.prepare(a);const input=x.service.get(p.id,'human').developmentInput;assert(input.text.includes('.human-development.json'));assert(!input.text.includes('合同'.repeat(15)));assert(Buffer.byteLength(input.text)<developmentPromptBytes);
  assert.match(input.text,/description.+command/u);
  assert.match(input.text,/权限受限或结果不明/u);
  assert.equal(input.text.split('\n').at(-1),input.verificationCommand);
  const spec=JSON.parse(await fs.readFile(path.join(input.workspace,'.human-development.json'),'utf8'));
  assert.deepEqual(spec.requirementBasis.sources.map(row=>row.text),ids.map(()=>'合同'.repeat(1600)));assert.equal(spec.approvalDigest,input.approvalDigest);
  const live=new Map();let prompted=null,created=0;const controller={async create({sessionId,cwd}){created++;live.set(sessionId,{id:sessionId,header:{id:sessionId,cwd}});return {sessionId};},async rename({title}){return {title};},async prompt({content}){prompted=content[0].text;return {accepted:true};}},host=createHostCapabilities({sessionController:controller,sessions:{get:id=>live.get(id),flush:async()=>true}},{getHumanSessionId:async()=>'human'});
  try{await host.openDevelopment(input);assert.equal(created,1);assert.equal(prompted,input.text);await assert.rejects(host.openDevelopment({...input,text:'汉'.repeat(Math.ceil(developmentPromptBytes/3)+1)}),/INVALID_DEVELOPMENT_GRANT/);assert.equal(created,1);await assert.rejects(host.handle({operation:'dsh-session-create',input:{text:'a'.repeat(12001)},context:{agent:'human',jobId:'ordinary'}}),/INVALID_CAPABILITY_INPUT/);}finally{await host.close();}
});
await check('approval checks complete prompt bytes independently of spec bytes',async x=>{const p=await x.propose(),task=x.service.get(p.id,'human');task.packageName='a'.repeat(150000);x.service.save(task);assert(Buffer.byteLength(JSON.stringify(x.service.specification(task)))<262144);await assert.rejects(x.approve(p.id),/REQUIREMENT_TOO_LARGE/);assert.equal(x.service.get(p.id,'human').status,'proposed');assert.equal(x.creates,0);});
console.log(JSON.stringify({passed:passed.length,cases:passed,scope:'Real SQLite source admission and persisted proposal transactions; synthetic model transport; no external effects.'}));
}finally{assert(root.startsWith(parent+path.sep));await fs.rm(root,{recursive:true,force:true});}

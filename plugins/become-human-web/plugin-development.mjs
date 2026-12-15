import {developmentSample} from './runtime/development-sample.mjs';
import {developmentSpecBytes,developmentPromptBytes} from './plugin-development-limits.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {archiveManifest} from './extensions.mjs';
import {verificationCommand,verificationFailureCodes} from './plugin-development-bootstrap.mjs';

const hash=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=(value,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u0008]/u.test(value))fail('DEVELOPMENT_INPUT_INVALID');return value.trim();};
const permissions=Object.freeze(['创建一个独立宿主 DSH 工作会话；其模型用量由宿主计量。','只在本任务工作目录开发、构建和运行测试；沿用宿主现有工具权限，不自动提权。','不得读取主人物数据、凭据或修改宿主配置；不得部署、发布或对外发送消息。','测试回执与安装包核验通过后，调用宿主现有插件安装器安装本任务产物一次；可执行插件属于受信任本机代码。','此批准不启用新增工具操作权限；不包含外部运行时依赖或再次发布安装。']);
const progressing=new Set(['approved','creating','developing','checking','installing']);
const terminalFailureCodes=new Set(['DEVELOPMENT_MODEL_ACCESS_DENIED','DEVELOPMENT_MODEL_QUOTA_EXCEEDED','DEVELOPMENT_MODEL_RATE_LIMITED','DEVELOPMENT_MODEL_TIMEOUT','DEVELOPMENT_MODEL_NETWORK_ERROR','DEVELOPMENT_MODEL_UNAVAILABLE','DEVELOPMENT_MODEL_CONFIGURATION','DEVELOPMENT_MODEL_CONTEXT_LIMIT','DEVELOPMENT_MODEL_OUTPUT_LIMIT','DEVELOPMENT_MODEL_EMPTY_RESPONSE','DEVELOPMENT_HOST_CANCELLED','DEVELOPMENT_HOST_INTERRUPTED','DEVELOPMENT_HOST_BLOCKED','DEVELOPMENT_HOST_TURN_FAILED']);
const filename='plugin-development.sqlite';
const sampleFields=sample=>sample===undefined?{}:{sample:developmentSample(sample)};
const normalized=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'');
function sameRejectedNeed(task,spec){
  if(task.status!=='rejected')return false;
  const prior=task.requirementBasis,current=spec.requirementBasis;
  if(current?.kind==='owner-request'){
    const rejected=new Set(prior?.sources?.map(row=>row.id));
    // A new, independently authored message can request a new proposal.
    return current.sources.every(source=>rejected.has(source.id));
  }
  if(current?.matter?.id&&current.matter.id===prior?.matter?.id)return true;
  return [task,...task.revisionHistory??[]].some(row=>normalized(row.need)===normalized(spec.need)&&
    (normalized(row.expectedOutcome)===normalized(spec.expectedOutcome)||spec.packageName===task.packageName));
}
function deliveryStatus(task){
  if(task.status==='completed'&&task.delivery?.state!=='passed')return 'installed-pending-verification';
  return task.status;
}
const approvalFor=task=>({taskId:task.id,sessionId:task.sessionId,approvalDigest:task.approvalDigest,packageName:task.packageName,sha256:task.artifact.sha256,...sampleFields(task.sample)});
const reference=({packageName:owner,taskId,approvalDigest})=>[
  '# Human 插件 v1 开发参考',
  '以 .human-development.json 中主人批准的规格为准。从原始需求列出一个正常输入、一个边界输入、一个应拒绝的输入以及各自的预期结果。用这些用例编写业务测试。',
  '清单与补丁已填入本任务的包名和批准标识。示例入口只演示 Unicode 规范化。按实际需求编写能力、输入约束、返回值和测试。',
  '## package.json','```json',
  JSON.stringify({name:owner,version:'0.1.0',type:'module',main:'index.mjs',files:['index.mjs','cordis.patch.yml'],dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1,title:'文本规范化'},development:{taskId,approvalDigest}}}},null,2),
  '```','## cordis.patch.yml','```yaml',
  '- insert:\n    - id: human-extension.dev-'+taskId+'\n      name: '+JSON.stringify(owner),
  '```','## index.mjs','```js',
  'export const name = '+JSON.stringify(owner)+';',
  "export const inject = ['humanPlugins'];",
  'export function apply(ctx) {',
  "  if (ctx.humanPlugins.contractVersion !== 1) throw Error('HUMAN_PLUGIN_VERSION_UNSUPPORTED');",
  '  ctx.effect(() => {',
  '    const plugin = ctx.humanPlugins.register(name, {',
  "      version: 1, title: '文本规范化',",
  "      capabilities: [{ id: 'normalize-text', descriptor: {",
  "        version: 1, title: '文本规范化', description: '返回 Unicode NFC 规范化后的文本',",
  "        inputSchema: { type: 'object', additionalProperties: false, properties: {text:{type:'string',maxLength:2000}}, required:['text'] },",
  "        effect: 'read', backend: 'local', scope: 'provided-input-only', timeoutMs: 1000, maxResultBytes: 8192, retrySafe: true, autonomous: false,",
  "        execute({text}) { return text.normalize('NFC'); },",
  '      }}],',
  '    });',
  '    return () => plugin.dispose();',
  '  });',
  '}',
  '```','## 资源与权限',
  'capability execute(input, AbortSignal, context)；写操作必须 effect:write 并且经过Human逐笔审批。不要在register/hooks/opportunities中联网或写入外部系统。',
  'inputSchema 使用 object、array、string、number、integer 或 boolean。每个 object 声明 properties 和 additionalProperties:false，用 required 列出必填字段。数组用 items、minItems、maxItems，字符串用 minLength、maxLength，数字用 minimum、maximum。enum 限制枚举值；default 只是注释。null、const、oneOf、$ref、pattern 会在注册时被拒绝。',
  'execute 直接返回约定的 JSON 值。若有批准样例，按 JSON.parse(sample.expectedJson) 的类型、字段和含义实现。工具回执由宿主另行生成，不要把回执、摘要或其他字段包装进结果。',
  '所有capabilities/behaviors/events/schedules的局部id必须匹配 /^[a-z][a-z0-9.-]{0,47}$/，只用小写字母、数字、点、连字符；禁止大写和下划线。',
  '当前开发验证支持单一ESM main入口、具名export function apply、具名export const inject=["humanPlugins"]和一个insert节点；不支持default/Config/apply.Config、package.exports、多入口、pages/sources/learning或额外注入。必须用真实注册与dispose清理。',
  '所有相对导入、动态import和createRequire依赖必须包含在最终tgz内，不能引用任务目录中未打包的文件或祖先node_modules；仅Node内建模块可位于包外。合同验证检查注册阶段实际加载的模块，业务测试仍需覆盖延迟执行的分支。',
  'tgz必须是标准npm包：全部条目在package/下，包含package/package.json、实际main入口及patch文件。建议npm pack --cache .npm-cache再重命名；直接tar当前目录会缺package/层并被拒绝。不得声明peerDependencies或bundledDependencies。',
  '行为填在 behaviors[i].descriptor 中，提供 version、title、description、inputSchema 与 execute(agent,input,context)。可用同步 opportunities(agent,snapshot) 返回候选，例如 [{question:"是否处理这条提醒？",input:{}}]，前提是 {} 满足本行为的 schema。没有机会时返回 []。执行时用 context.valid() 检查任务仍有效，再返回实际结果。工具副作用仍走现有能力审批。',
  '事件: events:[{id,descriptor:{version:1,title,inputSchema}}]；定时:schedules:[{id,title,source:本包event局部id,payload,rule:{kind:"every",seconds:3600}}]。定时只发事件。',
  'hooks只接受input/selection/result/feedback/memory/growth/delivery同步函数(event,{state,now})，返回{state?,events?}且<=16KiB；不能修改核心人格/权限。',
  '## 打包和验证',
  '1. 用 npm pack --dry-run --ignore-scripts 检查文件清单，再运行 npm pack --ignore-scripts --cache .npm-cache，把 npm 输出的实际 tgz 文件重命名为 plugin.tgz。源码若引用同包辅助模块，请把相应目录列入 files。批准规格、测试、缓存和回执留在包外。',
  "2. 仅在 test/plugin.test.mjs 中使用 import {apply} from 'human:plugin' 加载最终归档的真实入口。验证器负责解包。测试用 node:test、node:assert/strict 和独立的预期结果，覆盖正常与边界输入、输入约束和清理。用 ctx.effect(fn) 执行 fn 并保留清理函数，ctx.humanPlugins.contractVersion 为 1。register(owner, plugin) 保存 plugin.capabilities[i].descriptor 并返回含 dispose 的句柄。直接调用 execute 不经过宿主参数校验。",
  '3. 重新打包后，用批准消息中的完整验证命令在原工作目录前台运行。验证器会先装卸两次注册项，再运行测试并写 .human-test.tap。若测试失败，查看 not ok 对应的断言；若注册失败，先看子进程的具体错误。修正源码或测试后重新打包、执行同一命令。',
  '4. 成功的工具结果包含一行 HUMAN_PLUGIN_VERIFIED。保留 plugin.tgz、test/plugin.test.mjs 和验证产物原样，结束开发轮次，交给宿主核对回执并安装。',
].join('\n');

// Durable owner-approved orchestration; all model/code execution stays in the
// host's ordinary work session, and installation stays in RuntimeExtensions.
export class PluginDevelopment{
  constructor({root,hostCapabilities,extensions,getHumanSessionId,getHumanState,canAdvance,validateRequirementBasis,now=Date.now}){
    this.root=path.join(root,'plugin-development');this.host=hostCapabilities;this.extensions=extensions;this.getHumanSessionId=getHumanSessionId;this.getHumanState=getHumanState;this.canAdvance=canAdvance;this.now=now;this.active=null;this.closed=false;
    this.validateRequirementBasis=validateRequirementBasis;
  }
  async init(){
    // Verify the bundled helper before acquiring a database handle. A failed
    // startup must leave the workspace available for recovery and reinstall.
    this.helper=await fs.readFile(new URL('./plugin-development-verifier.bundle.mjs',import.meta.url));
    this.helperHash=hash(this.helper);
    await fs.mkdir(this.root,{recursive:true});
    const db=new DatabaseSync(path.join(this.root,filename));
    try{
      db.exec('CREATE TABLE IF NOT EXISTS task(id TEXT PRIMARY KEY,agent TEXT NOT NULL,request_id TEXT NOT NULL,basis TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(agent,request_id))');
      db.exec('CREATE TABLE IF NOT EXISTS task_request(agent TEXT NOT NULL,request_id TEXT NOT NULL,task TEXT NOT NULL,kind TEXT NOT NULL,basis TEXT NOT NULL,PRIMARY KEY(agent,request_id))');
    }catch(error){
      db.close();
      throw error;
    }
    this.db=db;
    return this;
  }
  async identity(id){if(this.closed)fail('DEVELOPMENT_CLOSED');const current=await this.getHumanSessionId();if(typeof current!=='string'||!current||id!==current)fail('STALE_SESSION');return current;}
  async permitted(task,signal){
    signal?.throwIfAborted();await this.identity(task.sessionId);
    await this.requirements(task.sessionId,task.requirementBasis);
    if(this.canAdvance&&!await this.canAdvance())fail('DEVELOPMENT_PAUSED');
    if(this.getHumanState){let state;try{state=await this.getHumanState();}catch{fail('DEVELOPMENT_RUNTIME_UNAVAILABLE');}
      if(state?.retiring)fail('SESSION_RETIRING');if(!state?.sessionId)fail('DEVELOPMENT_RUNTIME_UNAVAILABLE');if(state.sessionId!==task.sessionId)fail('STALE_SESSION');}
    signal?.throwIfAborted();if(this.closed)fail('DEVELOPMENT_CLOSED');
  }
  get(id,agent){if(typeof id!=='string')fail('DEVELOPMENT_INPUT_INVALID');const record=this.db.prepare('SELECT body FROM task WHERE id=? AND agent=?').get(id,agent);if(!record)fail('DEVELOPMENT_NOT_FOUND');return JSON.parse(record.body);}
  save(task){task.updatedAt=this.now();this.db.prepare('UPDATE task SET body=? WHERE id=? AND agent=?').run(JSON.stringify(task),task.id,task.sessionId);return task;}
  public(task){
    const {developmentInput,installInput,installApproval,verificationCommand,specDigests,...visible}=task;
    return {...visible,status:deliveryStatus(task),revision:task.revision??1,requirementBasis:task.requirementBasis??{version:1,kind:'agent-proposal',sources:[]},workspace:path.join(this.root,task.id),permissions:[...permissions,...(task.sample?['只在安装后及后台重启后各执行一次下列只读样例，按完整 JSON 结果核验。']:[])],installIntent:'安装与本任务及批准规格绑定、通过测试的 '+task.packageName+'@0.1.0；不自动授予新增工具权限。'};}
  async requirements(agent,input){
    const basis=input??{version:1,kind:'agent-proposal',sources:[]};
    if(!plain(basis)||basis.version!==1||!['owner-request','agent-proposal'].includes(basis.kind)||!Array.isArray(basis.sources)||basis.sources.length>8||Buffer.byteLength(JSON.stringify(basis))>131072)fail('DEVELOPMENT_SOURCE_INVALID');
    if(basis.kind==='owner-request'&&(!basis.sources.length||basis.sources.some(row=>!plain(row)||typeof row.id!=='string'||typeof row.hash!=='string'||typeof row.text!=='string'||row.text.length>4096))||basis.kind==='agent-proposal'&&basis.sources.length)fail('DEVELOPMENT_SOURCE_INVALID');
    if(basis.sources.some(row=>Buffer.byteLength(row.text)>16384)||basis.sources.reduce((n,row)=>n+Buffer.byteLength(row.text),0)>32768)fail('DEVELOPMENT_REQUIREMENT_TOO_LARGE');
    if(basis.kind==='owner-request'||basis.matter){
      if(!this.validateRequirementBasis)fail('DEVELOPMENT_SOURCE_UNAVAILABLE');
      const current=await this.validateRequirementBasis(agent,{version:1,kind:basis.kind,sources:basis.sources.map(({id,hash})=>({id,hash})),...(basis.matter?{matter:{id:basis.matter.id,version:basis.matter.version}}:{})});
      if(hash(current)!==hash(basis))fail('DEVELOPMENT_SOURCE_STALE');
    }else if(hash(basis)!==hash({version:1,kind:'agent-proposal',sources:[]}))fail('DEVELOPMENT_SOURCE_INVALID');
    return structuredClone(basis);
  }
  async propose(input){
    if(!plain(input))fail('DEVELOPMENT_INPUT_INVALID');const agent=await this.identity(input.sessionId),requestId=text(input.requestId,128);
    const spec={...sampleFields(input.sample),need:text(input.need,1000),expectedOutcome:text(input.expectedOutcome,1000),scope:text(input.scope,1000),packageName:text(input.packageName,128),...(input.goalId===undefined?{}:{goalId:text(input.goalId,128)}),requirementBasis:await this.requirements(agent,input.requirementBasis)};
    if(!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(spec.packageName)||spec.packageName.startsWith('@deepseek-ai/')||['dsh-become-human','dsh-become-human-web','dsh-become-human-runtime'].includes(spec.packageName))fail('DEVELOPMENT_PACKAGE_INVALID');
    const catalog=await this.extensions.list?.(),similar=await this.extensions.similarCapabilities?.(agent,spec.sample?.capability)??[];
    const basis=hash(spec),old=this.db.prepare('SELECT basis,body FROM task WHERE agent=? AND request_id=?').get(agent,requestId);
    if(old){if(old.basis!==basis)fail('REQUEST_ID_CONFLICT');return this.public(JSON.parse(old.body));}
    const duplicate=this.db.prepare('SELECT body FROM task WHERE agent=? AND basis=? ORDER BY rowid DESC LIMIT 1').get(agent,basis);if(duplicate)return this.public(JSON.parse(duplicate.body));
    const existing=this.db.prepare('SELECT body FROM task WHERE agent=?').all(agent).map(row=>JSON.parse(row.body));
    const revisedDuplicate=existing.find(task=>task.specDigests?.includes(basis)||sameRejectedNeed(task,spec));if(revisedDuplicate)return this.public(revisedDuplicate);
    // A lost outcome or rejected exact proposal is never made new by changing
    // the model's request id. Rewording an unresolved package is not recovery.
    if(catalog?.items.some(item=>item.name===spec.packageName))fail('DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW');
    const samePackage=existing.find(task=>task.packageName===spec.packageName&&!['completed','rejected','failed'].includes(task.status));
    if(samePackage)fail('DEVELOPMENT_PACKAGE_REQUEST_EXISTS');
    if(this.db.prepare('SELECT count(*) n FROM task WHERE agent=?').get(agent).n>=128)fail('DEVELOPMENT_CAPACITY_REACHED');
    const task={id:randomUUID(),sessionId:agent,requestId,...spec,...(similar.length?{similar}:{}),revision:1,specDigests:[basis],revisionHistory:[],feedbackHistory:[],status:'proposed',createdAt:this.now(),updatedAt:this.now()};
    this.db.prepare('INSERT INTO task VALUES(?,?,?,?,?)').run(task.id,agent,requestId,basis,JSON.stringify(task));return this.public(task);
  }
  async list(sessionId){const agent=await this.identity(sessionId);return {items:this.db.prepare('SELECT body FROM task WHERE agent=? ORDER BY rowid DESC LIMIT 128').all(agent).map(row=>this.public(JSON.parse(row.body)))};}
  async listForModel(sessionId){
    const data=await this.list(sessionId),result={total:data.items.length,items:[],more:false};
    for(const item of data.items){
      const row={id:item.id,status:item.status,verification:item.delivery?.state??(item.status==='installed-pending-verification'?'pending-verification':null),revision:item.revision,need:item.need.slice(0,400),expectedOutcome:item.expectedOutcome.slice(0,400),scope:item.scope.slice(0,400),packageName:item.packageName,goalId:item.goalId??null,requirementKind:item.requirementBasis.kind,pendingFeedback:item.pendingFeedback??null,error:item.error??null};
      if(result.items.length>=24||Buffer.byteLength(JSON.stringify({...result,items:[...result.items,row],more:true}))>32768)break;result.items.push(row);
    }
    result.more=result.items.length<data.items.length;return result;
  }
  reviewBody(task){return {version:2,id:task.id,revision:task.revision??1,sessionId:task.sessionId,need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,requirementBasis:this.public(task).requirementBasis,ownerFeedback:task.feedbackHistory??[],...sampleFields(task.sample),...(task.similar?{similar:task.similar}:{}),packageName:task.packageName,packageVersion:'0.1.0',workspace:path.join(this.root,task.id),permissions:this.public(task).permissions,installIntent:this.public(task).installIntent,verificationVersion:this.helperHash};}
  specification(task){
    const spec={version:2,taskId:task.id,revision:task.revision??1,approvalDigest:task.approvalDigest??'0'.repeat(64),packageName:task.packageName,packageVersion:'0.1.0',need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,requirementBasis:this.public(task).requirementBasis,ownerFeedback:task.feedbackHistory??[],...sampleFields(task.sample)};
    if(Buffer.byteLength(JSON.stringify(spec))>developmentSpecBytes)fail('DEVELOPMENT_REQUIREMENT_TOO_LARGE');return spec;
  }
  async review({id,sessionId}){const agent=await this.identity(sessionId),task=this.get(id,agent),review=this.reviewBody(task);return {proposal:this.public(task),reviewDigest:hash(review),workspace:review.workspace,permissions:review.permissions,installIntent:review.installIntent};}
  async approve({id,sessionId,reviewDigest,approved,installApproved}){
    const agent=await this.identity(sessionId),task=this.get(id,agent);
    if(approved!==true||installApproved!==true||reviewDigest!==hash(this.reviewBody(task)))fail('DEVELOPMENT_APPROVAL_REQUIRED');
    this.developmentInput({...task,approvalDigest:reviewDigest});
    await this.requirements(agent,task.requirementBasis);
    if(task.status==='proposed'){
      if((await this.extensions.list?.())?.items.some(row=>row.name===task.packageName))fail('DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW');
      const similar=await this.extensions.similarCapabilities?.(agent,task.sample?.capability)??[];
      if(hash(similar)!==hash(task.similar??[]))fail('DEVELOPMENT_CAPABILITIES_CHANGED');
    }
    const current=this.get(id,agent);if(current.status!==task.status||hash(this.reviewBody(current))!==reviewDigest)fail('DEVELOPMENT_REVISION_STALE');
    if(task.status!=='proposed'){if(task.approvalDigest===reviewDigest)return this.public(task);fail('DEVELOPMENT_STATE_CHANGED');}
    task.status='approved';task.approvalDigest=reviewDigest;task.approvedAt=this.now();task.installApproved=true;this.save(task);
    return this.public(task);
  }
  async reject({id,sessionId}){const agent=await this.identity(sessionId),task=this.get(id,agent);if(!['proposed','changes-requested'].includes(task.status))fail('DEVELOPMENT_STATE_CHANGED');task.status='rejected';delete task.pendingFeedback;return this.public(this.save(task));}
  editable(task){if(!['proposed','changes-requested'].includes(task.status)||task.approvedAt||task.approvalDigest||task.developmentInput||task.developmentSessionId||task.installInput)fail('DEVELOPMENT_STATE_CHANGED');}
  replayRevision(agent,id,requestId,kind,basis){
    const old=this.db.prepare('SELECT * FROM task_request WHERE agent=? AND request_id=?').get(agent,requestId);
    if(!old)return null;if(old.task!==id||old.kind!==kind||old.basis!==basis)fail('REQUEST_ID_CONFLICT');return this.public(this.get(id,agent));
  }
  commitRevision(task,prior,{requestId,kind,basis}){
    this.db.exec('BEGIN IMMEDIATE');try{
      const replay=this.replayRevision(task.sessionId,task.id,requestId,kind,basis);if(replay){this.db.exec('COMMIT');return replay;}
      this.editable(this.get(task.id,task.sessionId));task.updatedAt=this.now();
      const changed=this.db.prepare("UPDATE task SET body=? WHERE id=? AND agent=? AND COALESCE(json_extract(body,'$.revision'),1)=?").run(JSON.stringify(task),task.id,task.sessionId,prior);
      if(changed.changes!==1)fail('DEVELOPMENT_REVISION_STALE');
      this.db.prepare('INSERT INTO task_request VALUES(?,?,?,?,?)').run(task.sessionId,requestId,task.id,kind,basis);this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}return this.public(task);
  }
  async requestChanges({id,sessionId,requestId,expectedRevision,feedback}){
    const agent=await this.identity(sessionId);requestId=text(requestId,128);feedback=text(feedback,2000);
    const basis=hash({id,expectedRevision,feedback}),replay=this.replayRevision(agent,id,requestId,'feedback',basis);if(replay)return replay;
    const task=this.get(id,agent);this.editable(task);if(expectedRevision!==(task.revision??1))fail('DEVELOPMENT_REVISION_STALE');if((task.feedbackHistory?.length??0)>=16)fail('DEVELOPMENT_REVISION_LIMIT');
    task.revisionHistory=[...(task.revisionHistory??[]),{revision:expectedRevision,need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,status:task.status,at:this.now()}];
    task.revision=expectedRevision+1;task.status='changes-requested';task.pendingFeedback={requestId,text:feedback,revision:task.revision,at:this.now()};task.feedbackHistory=[...(task.feedbackHistory??[]),task.pendingFeedback];
    this.specification(task);return this.commitRevision(task,expectedRevision,{requestId,kind:'feedback',basis});
  }
  async revise({proposalId:id,sessionId,requestId,expectedRevision,feedbackRequestId,need,expectedOutcome,scope,sample}){
    const agent=await this.identity(sessionId);requestId=text(requestId,128);feedbackRequestId=text(feedbackRequestId,128);
    const fields={...sampleFields(sample),need:text(need,1000),expectedOutcome:text(expectedOutcome,1000),scope:text(scope,1000)},basis=hash({id,expectedRevision,feedbackRequestId,...fields}),replay=this.replayRevision(agent,id,requestId,'revision',basis);if(replay)return replay;
    const task=this.get(id,agent);this.editable(task);if(task.status!=='changes-requested'||expectedRevision!==task.revision||feedbackRequestId!==task.pendingFeedback?.requestId)fail('DEVELOPMENT_REVISION_STALE');
    await this.requirements(agent,task.requirementBasis);
    const similar=await this.extensions.similarCapabilities?.(agent,(fields.sample??task.sample)?.capability)??[];
    if(similar.length)task.similar=similar;else delete task.similar;
    task.revisionHistory.push({revision:expectedRevision,...sampleFields(task.sample),need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,status:task.status,at:this.now()});Object.assign(task,fields,{revision:expectedRevision+1,status:'proposed'});delete task.pendingFeedback;
    task.specDigests=[...(task.specDigests??[]),hash({...sampleFields(task.sample),...fields,packageName:task.packageName,...(task.goalId?{goalId:task.goalId}:{}),requirementBasis:this.public(task).requirementBasis})];
    this.specification(task);return this.commitRevision(task,expectedRevision,{requestId,kind:'revision',basis});
  }
  async refresh({id,sessionId}){
    const agent=await this.identity(sessionId),task=this.get(id,agent);
    // Re-observe an existing work session after the owner has inspected or
    // corrected its output; never recreate a session or replay an unknown write.
    if(['needs-verification','failed','cancelled','interrupted'].includes(task.status)&&task.developmentSessionId&&!task.installInput){task.status='developing';delete task.error;this.save(task);}
    this.nextCheckAt=0;await this.advance();return this.public(this.get(id,agent));
  }
  async safeFile(workspace,name,max){
    const file=path.join(workspace,name),resolved=await fs.realpath(file),root=await fs.realpath(workspace),stat=await fs.lstat(file);
    if(!resolved.startsWith(root+path.sep)||resolved!==file||!stat.isFile()||stat.isSymbolicLink()||stat.size>max)fail('DEVELOPMENT_FILE_INVALID');
    return fs.readFile(file);
  }
  developmentInput(task){
    const spec=this.specification(task),workspace=path.join(this.root,task.id),command=verificationCommand(path.join(workspace,'.human-verify.mjs'),this.helperHash);
    const prompt=[
      '执行主人已批准的 Human 插件开发任务 '+task.packageName+'。仅在 '+workspace+' 内开发和测试。不得读取 Human 主数据或凭据、提权、修改宿主配置、安装、部署、发布或发送消息。',
      '先阅读 .human-development.json（唯一批准规格）及 .human-plugin-reference.md（v1 接口与打包示例）。完整遵守主人原始字段、嵌套结构、限制、失败条件和历次反馈。严禁用自测改写合同。仅处理本任务，遇到宿主限制报告。',
      ...spec.sample?['按 sample.capability 注册本地只读工具，backend=local、scope=provided-input-only、retrySafe=true。样例的 inputJson 与 expectedJson 都是完整 JSON。按实际业务逻辑实现，保留返回值的原始类型和结构，禁止硬编码结果。']:[],
      '实现无依赖的 '+task.packageName+'@0.1.0，用 ctx.humanPlugins.register 注册并用 ctx.effect 清理，dsh.human.development 必须为 '+JSON.stringify({taskId:task.id,approvalDigest:spec.approvalDigest})+'。生成 plugin.tgz，限 5 MiB。',
      '在 test/plugin.test.mjs 中从 human:plugin 导入最终包入口，以 node:test 和真实断言测试正常、边界和拒绝输入。不得修改 .human-* 文件。宿主将独立核验归档、注册、清理和测试回执。',
      '最后在工作目录用 pwsh 或 bash 前台单独执行以下命令。按当前工具定义填写必填项，description 单独说明验证目的，command 完整照抄。禁止添加前后缀、重定向、串联、run_in_background 或 sandbox_permissions。仅在明确的实现、打包或测试失败且已修正时重跑原命令。权限受限或结果不明时如实报告，不盲目重试。只有 HUMAN_PLUGIN_VERIFIED 回执和哈希匹配后才可由宿主安装。',
      command
    ].join('\n');
    const input={taskId:task.id,agent:task.sessionId,workspace,title:'Human 插件开发 '+task.packageName.slice(0,80),text:prompt,approvalDigest:spec.approvalDigest,verificationCommand:command};
    if(Buffer.byteLength(prompt)>developmentPromptBytes)fail('DEVELOPMENT_REQUIREMENT_TOO_LARGE');
    if(command.length>2048||input.title.length>120)fail('DEVELOPMENT_INPUT_INVALID');return input;
  }
  async prepare(task){
    if(task.approvalDigest!==hash(this.reviewBody(task)))fail('DEVELOPMENT_VERIFIER_CHANGED');
    const workspace=path.join(this.root,task.id);await fs.mkdir(workspace,{recursive:true});
    if(await fs.realpath(workspace)!==workspace)fail('DEVELOPMENT_WORKSPACE_INVALID');
    await this.requirements(task.sessionId,task.requirementBasis);const spec=this.specification(task);
    for(const [name,bytes] of [['.human-development.json',Buffer.from(JSON.stringify(spec))],['.human-verify.mjs',this.helper],['.human-plugin-reference.md',Buffer.from(reference(spec))]]){
      try{await fs.writeFile(path.join(workspace,name),bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;if(hash(await this.safeFile(workspace,name,name==='.human-verify.mjs'?2*1024*1024:256*1024))!==hash(bytes))fail('DEVELOPMENT_SPEC_CHANGED');}
    }
    task.specSha256=hash(JSON.stringify(spec));task.verifierSha256=this.helperHash;task.verificationCommand=verificationCommand(path.join(workspace,'.human-verify.mjs'),task.verifierSha256);
    task.developmentInput=this.developmentInput(task);
    task.promptBytes=Buffer.byteLength(task.developmentInput.text);task.specBytes=Buffer.byteLength(JSON.stringify(spec));this.save(task);
  }
  async validateArtifact(task,proof,signal){
    const workspace=path.join(this.root,task.id),receipt=proof?.receipt;
    if(!receipt||receipt.version!==1||receipt.taskId!==task.id||receipt.approvalDigest!==task.approvalDigest||receipt.exitCode!==0||receipt.failed!==0||!Number.isSafeInteger(receipt.passed)||receipt.passed<1||!Number.isSafeInteger(receipt.tests)||receipt.tests<receipt.passed||!Number.isSafeInteger(proof.callSeq)||!Number.isSafeInteger(proof.resultSeq)||proof.resultSeq<=proof.callSeq)fail('DEVELOPMENT_TEST_EVIDENCE_REQUIRED');
    const conformance=receipt.conformance;
    if(receipt.verifierSha256!==task.verifierSha256||conformance?.version!==1||conformance.owner!==task.packageName||conformance.archiveValidated!==true||conformance.actualRegistries!==true||conformance.disposed!==true||conformance.reregistered!==true)fail('DEVELOPMENT_CONFORMANCE_REQUIRED');
    const [archive,spec,verifier,test,log]=await Promise.all([this.safeFile(workspace,'plugin.tgz',5*1024*1024),this.safeFile(workspace,'.human-development.json',256*1024),this.safeFile(workspace,'.human-verify.mjs',2*1024*1024),this.safeFile(workspace,'test/plugin.test.mjs',512*1024),this.safeFile(workspace,'.human-test.tap',2*1024*1024)]);
    if(hash(spec)!==task.specSha256||hash(verifier)!==task.verifierSha256||hash(archive)!==receipt.artifactSha256||hash(test)!==receipt.testSha256||hash(log)!==receipt.testLogSha256)fail('DEVELOPMENT_ARTIFACT_CHANGED');
    const manifest=archiveManifest(archive);
    if(manifest.name!==task.packageName||manifest.version!=='0.1.0'||manifest.dsh?.human?.plugin?.version!==1||manifest.dsh?.human?.development?.taskId!==task.id||manifest.dsh?.human?.development?.approvalDigest!==task.approvalDigest)fail('DEVELOPMENT_PACKAGE_MISMATCH');
    if(['dependencies','devDependencies','optionalDependencies','peerDependencies','bundleDependencies','bundledDependencies'].some(key=>Object.keys(manifest[key]??{}).length||manifest[key]===true))fail('DEVELOPMENT_DEPENDENCIES_UNAPPROVED');
    await this.permitted(task,signal);
    const staged=await this.extensions.stageArchive({name:'plugin.tgz',data:archive.toString('base64')});
    if(staged.sha256!==receipt.artifactSha256||staged.name!==task.packageName||staged.version!=='0.1.0')fail('DEVELOPMENT_ARTIFACT_CHANGED');
    return {source:staged.source,sha256:staged.sha256,proof:{callSeq:proof.callSeq,resultSeq:proof.resultSeq,tool:proof.tool,tests:receipt.tests,passed:receipt.passed,testLogSha256:receipt.testLogSha256,verifierSha256:receipt.verifierSha256,conformance}};
  }
  async step(task,signal){
    await this.identity(task.sessionId);signal.throwIfAborted();
    if(task.status==='approved'){
      await this.permitted(task,signal);
      task.preparationStartedAt??=this.now();
      await this.prepare(task);task.preparedAt=this.now();task.status='creating';delete task.error;this.save(task);
    }
    if(task.status==='creating'){
      await this.permitted(task,signal);
      const receipt=await this.host.openDevelopment(task.developmentInput,signal);task.developmentSessionId=receipt.sessionId;task.creationReceipt=receipt;task.openedAt=this.now();
      if(!receipt.taskAccepted){task.status='unknown';task.error=receipt.issue??'DEVELOPMENT_CREATE_UNKNOWN';this.save(task);return;}
      task.status='developing';delete task.error;this.save(task);return;
    }
    if(['developing','checking'].includes(task.status)){
      const observation=await this.host.inspectDevelopment({taskId:task.id,agent:task.sessionId,approvalDigest:task.approvalDigest},signal);
      if(observation.sessionId!==task.developmentSessionId)fail('DEVELOPMENT_SESSION_CHANGED');
      const changed=observation.usage&&JSON.stringify(task.hostUsage)!==JSON.stringify(observation.usage);
      if(changed)task.hostUsage=observation.usage;
      if(observation.activeTurn){if(changed||task.error||task.hostFailure){delete task.error;delete task.hostFailure;this.save(task);}return;}
      if(observation.ended)task.hostEndedAt=this.now();
      if(!observation.verificationReceipts?.length){
        if(observation.ended){
          const failure=observation.terminalFailure,known=terminalFailureCodes.has(failure?.code)&&Number.isSafeInteger(failure.endSeq)&&failure.endSeq>=0&&Number.isSafeInteger(failure.turn)&&failure.turn>0;
          const issue=verificationFailureCodes.includes(observation.verificationIssue)?observation.verificationIssue:'DEVELOPMENT_HOST_TEST_RECEIPT_REQUIRED';
          task.error=known?failure.code:issue;
          task.status=!known||failure.code==='DEVELOPMENT_HOST_BLOCKED'?'needs-verification':failure.code==='DEVELOPMENT_HOST_CANCELLED'?'cancelled':failure.code==='DEVELOPMENT_HOST_INTERRUPTED'?'interrupted':'failed';
          if(known)task.hostFailure={code:failure.code,endSeq:failure.endSeq,turn:failure.turn};else delete task.hostFailure;
          this.save(task);
        }return;
      }
      task.status='checking';task.checkStartedAt=this.now();delete task.hostFailure;this.save(task);
      task.artifact=await this.validateArtifact(task,observation.verificationReceipts.at(-1),signal);task.checkedAt=this.now();
      const existing=await this.extensions.list();
      if(existing.items.some(item=>item.name===task.packageName))fail('DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW');
      task.installInput={action:'install',source:task.artifact.source,requestId:'development-'+task.id,expectedRevision:existing.revision,trustedCode:true,sessionId:task.sessionId};
      task.status='installing';task.installRequestedAt=this.now();task.installApproval=approvalFor(task);delete task.error;this.save(task);
    }
    if(task.status==='installing'){
      // RuntimeExtensions durably deduplicates this exact request even after a
      // lost submit response. A request is never regenerated with a new id.
      let job=this.extensions.lookupRequest?.(task.installInput.requestId);
      const approval=task.installApproval;
      if(!job){
        await this.permitted(task,signal);
        if(approval&&(hash(approval)!==hash(approvalFor(task))||task.approvalDigest!==hash(this.reviewBody(task))))fail('DEVELOPMENT_APPROVAL_REQUIRED');
        job=await this.extensions.submit(task.installInput,approval??approvalFor(task));
      }
      if(job.developmentDigest&&job.developmentDigest!==hash(approval??approvalFor(task))||task.sample&&!job.developmentDigest)fail('DEVELOPMENT_APPROVAL_REQUIRED');
      if(job.delivery)task.delivery=structuredClone(job.delivery);
      if(job.recovery)task.recovery={status:job.recovery.status,code:job.recovery.code,filesVerified:job.recovery.filesVerified};
      task.installJobId=job.id;delete task.error;
      if(job.status==='completed'){
        task.installedAt=this.now();
        if(task.sample&&job.delivery?.state==='passed'&&['install','registration','business','restart'].every(key=>job.delivery.stages?.[key]?.status==='passed')){
          task.status='completed';task.completedAt=this.now();
        }else{
          task.status='installed-pending-verification';
          task.delivery={...job.delivery,state:'pending-verification',reason:'DEVELOPMENT_SAMPLE_REQUIRED'};
        }
      }
      else if(['failed','interrupted'].includes(job.status)){task.status='failed';task.error=job.code??'DEVELOPMENT_INSTALL_FAILED';}
      this.save(task);
    }
  }
  async advance(){
    if(this.closed||this.active||this.now()<(this.nextCheckAt??0))return this.active;
    this.nextCheckAt=this.now()+5000;
    const run=async()=>{
      const agent=await this.getHumanSessionId(),rows=this.db.prepare('SELECT body FROM task WHERE agent=? ORDER BY rowid').all(agent),tasks=rows.map(row=>JSON.parse(row.body));
      const task=tasks.find(t=>progressing.has(t.status));if(!task)return;
      const controller=new AbortController();this.controller=controller;
      try{await this.step(task,controller.signal);}catch(error){
        if(controller.signal.aborted)return;
        const code=/^[A-Z][A-Z0-9_]{2,80}$/.test(error.code??error.message)?error.code??error.message:'DEVELOPMENT_FAILED';
        if(['CAPABILITY_POLICY_CHANGED','DSH_SESSION_READ_UNAVAILABLE','DSH_SESSION_NOT_VISIBLE','EXTENSION_OPERATION_BUSY','DEVELOPMENT_RUNTIME_UNAVAILABLE','DEVELOPMENT_PAUSED','SESSION_RETIRING'].includes(code)){task.error=code;this.save(task);return;}
        task.status=task.status==='creating'||task.status==='installing'&&code==='DEVELOPMENT_FAILED'?'unknown':task.status==='checking'?'needs-verification':'failed';task.error=code;this.save(task);
      }finally{this.controller=null;}
    };
    this.active=run().finally(()=>{this.active=null;});return this.active;
  }
  async close(){if(this.closed)return;this.closed=true;this.controller?.abort(Error('DEVELOPMENT_CLOSED'));await this.active?.catch(()=>{});this.db?.close();}
}

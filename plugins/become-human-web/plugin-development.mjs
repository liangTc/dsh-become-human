import {developmentSpecBytes,developmentPromptBytes} from './plugin-development-limits.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {archiveManifest} from './extensions.mjs';
import {verificationCommand} from './plugin-development-bootstrap.mjs';

const hash=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=(value,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u0008]/u.test(value))fail('DEVELOPMENT_INPUT_INVALID');return value.trim();};
const permissions=Object.freeze(['创建一个独立宿主 DSH 工作会话；其模型用量由宿主计量。','只在本任务工作目录开发、构建和运行测试；沿用宿主现有工具权限，不自动提权。','不得读取主人物数据、凭据或修改宿主配置；不得部署、发布或对外发送消息。','测试回执与安装包核验通过后，调用宿主现有插件安装器安装本任务产物一次；可执行插件属于受信任本机代码。','此批准不启用新增工具操作权限；不包含外部运行时依赖或再次发布安装。']);
const progressing=new Set(['approved','creating','developing','checking','installing']);
const terminalFailureCodes=new Set(['DEVELOPMENT_MODEL_ACCESS_DENIED','DEVELOPMENT_MODEL_QUOTA_EXCEEDED','DEVELOPMENT_MODEL_RATE_LIMITED','DEVELOPMENT_MODEL_TIMEOUT','DEVELOPMENT_MODEL_NETWORK_ERROR','DEVELOPMENT_MODEL_UNAVAILABLE','DEVELOPMENT_MODEL_CONFIGURATION','DEVELOPMENT_MODEL_CONTEXT_LIMIT','DEVELOPMENT_MODEL_OUTPUT_LIMIT','DEVELOPMENT_MODEL_EMPTY_RESPONSE','DEVELOPMENT_HOST_CANCELLED','DEVELOPMENT_HOST_INTERRUPTED','DEVELOPMENT_HOST_BLOCKED','DEVELOPMENT_HOST_TURN_FAILED']);
const filename='plugin-development.sqlite';
const reference=owner=>[
  '# Human 插件 v1 开发参考',
  '以下为最小可运行的纯计算能力示例。请根据批准需求替换业务逻辑、输入schema、测试和scope，不要原样交付示例。',
  'package.json: '+JSON.stringify({name:owner,version:'0.1.0',type:'module',main:'index.mjs',files:['index.mjs','cordis.patch.yml'],dsh:{bundle:{patch:'./cordis.patch.yml'},human:{plugin:{version:1,title:'按实际需求填写'},development:'替换为批准规格中的taskId和approvalDigest对象'}}}),
  'cordis.patch.yml (标准 insert 层):',
  '- insert:\n    - id: human-extension.'+owner.replace(/[^a-z0-9.-]/g,'-')+'\n      name: '+owner,
  'index.mjs:',
  "export const name = 'human-developed-plugin';",
  "export const inject = ['humanPlugins'];",
  'const owner = '+JSON.stringify(owner)+';',
  'export function apply(ctx) {',
  "  if (ctx.humanPlugins.contractVersion !== 1) throw Error('HUMAN_PLUGIN_VERSION_UNSUPPORTED');",
  '  ctx.effect(() => {',
  '    const plugin = ctx.humanPlugins.register(owner, {',
  "      version: 1, title: '文本长度',",
  "      capabilities: [{ id: 'measure', descriptor: {",
  "        version: 1, title: '文本长度', description: '计算输入文本的Unicode字符个数',",
  "        inputSchema: { type: 'object', additionalProperties: false, properties: {text:{type:'string',maxLength:2000}}, required:['text'] },",
  "        effect: 'read', backend: 'local', scope: 'provided-text-only', timeoutMs: 1000, maxResultBytes: 8192, retrySafe: true, autonomous: false,",
  "        execute: async input => ({length: [...input.text].length}),",
  '      }}],',
  '    });',
  '    return () => plugin.dispose();',
  '  });',
  '}',
  'capability execute(input, AbortSignal, context)；写操作必须 effect:write 并且经过Human逐笔审批。不要在register/hooks/opportunities中联网或写入外部系统。',
  'inputSchema支持object/array/string/number/integer/boolean及properties/required/items/enum/bounds；每个object必须additionalProperties:false，不支持null/const/oneOf/$ref/pattern。',
  '所有capabilities/behaviors/events/schedules的局部id必须匹配 /^[a-z][a-z0-9.-]{0,47}$/，只用小写字母、数字、点、连字符；禁止大写和下划线。',
  '当前开发验证支持单一ESM main入口、具名export function apply、具名export const inject=["humanPlugins"]和一个insert节点；不支持default/Config/apply.Config、package.exports、多入口、pages/sources/learning或额外注入。必须用真实注册与dispose清理。',
  '所有相对导入、动态import和createRequire依赖必须包含在最终tgz内，不能引用任务目录中未打包的文件或祖先node_modules；仅Node内建模块可位于包外。合同验证检查注册阶段实际加载的模块，业务测试仍需覆盖延迟执行的分支。',
  'tgz必须是标准npm包：全部条目在package/下，包含package/package.json、实际main入口及patch文件。建议npm pack --cache .npm-cache再重命名；直接tar当前目录会缺package/层并被拒绝。不得声明peerDependencies或bundledDependencies。',
  '若要自主行为：behaviors:[{id,descriptor:{version:1,title,description,inputSchema,opportunities(agent,snapshot){return [{question,input,eventIds:[]}]},async execute(agent,input,context){context.valid(); return {status:"completed",summary:"实际结果"}}}}]。执行受现有执行线约束；工具副作用仍走能力审批，不要自行绕开权限。',
  '事件: events:[{id,descriptor:{version:1,title,inputSchema}}]；定时:schedules:[{id,title,source:本包event局部id,payload,rule:{kind:"every",seconds:3600}}]。定时只发事件。',
  'hooks只接受input/selection/result/feedback/memory/growth/delivery同步函数(event,{state,now})，返回{state?,events?}且<=16KiB；不能修改核心人格/权限。',
  '测试应解压最终plugin.tgz并import其index.mjs，用stub humanPlugins验证owner/version/schema/dispose及execute实际行为与失败边界。生成包不依赖外部npm模块，注入服务由宿主提供；使用Node内建库无需dependencies。',
].join('\n');

// Durable owner-approved orchestration; all model/code execution stays in the
// host's ordinary work session, and installation stays in RuntimeExtensions.
export class PluginDevelopment{
  constructor({root,hostCapabilities,extensions,getHumanSessionId,getHumanState,canAdvance,validateRequirementBasis,now=Date.now}){
    this.root=path.join(root,'plugin-development');this.host=hostCapabilities;this.extensions=extensions;this.getHumanSessionId=getHumanSessionId;this.getHumanState=getHumanState;this.canAdvance=canAdvance;this.now=now;this.active=null;this.closed=false;
    this.validateRequirementBasis=validateRequirementBasis;
  }
  async init(){
    await fs.mkdir(this.root,{recursive:true});this.db=new DatabaseSync(path.join(this.root,filename));
    this.db.exec('CREATE TABLE IF NOT EXISTS task(id TEXT PRIMARY KEY,agent TEXT NOT NULL,request_id TEXT NOT NULL,basis TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(agent,request_id))');
    this.db.exec('CREATE TABLE IF NOT EXISTS task_request(agent TEXT NOT NULL,request_id TEXT NOT NULL,task TEXT NOT NULL,kind TEXT NOT NULL,basis TEXT NOT NULL,PRIMARY KEY(agent,request_id))');
    this.helper=await fs.readFile(new URL('./plugin-development-verifier.bundle.mjs',import.meta.url));this.helperHash=hash(this.helper);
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
  public(task){return {...task,revision:task.revision??1,requirementBasis:task.requirementBasis??{version:1,kind:'agent-proposal',sources:[]},workspace:path.join(this.root,task.id),permissions:[...permissions],installIntent:'安装与本任务及批准规格绑定、通过测试的 '+task.packageName+'@0.1.0；不自动授予新增工具权限。'};}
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
    const spec={need:text(input.need,1000),expectedOutcome:text(input.expectedOutcome,1000),scope:text(input.scope,1000),packageName:text(input.packageName,128),...(input.goalId===undefined?{}:{goalId:text(input.goalId,128)}),requirementBasis:await this.requirements(agent,input.requirementBasis)};
    if(!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(spec.packageName)||spec.packageName.startsWith('@deepseek-ai/')||['dsh-become-human','dsh-become-human-web','dsh-become-human-runtime'].includes(spec.packageName))fail('DEVELOPMENT_PACKAGE_INVALID');
    const basis=hash(spec),old=this.db.prepare('SELECT basis,body FROM task WHERE agent=? AND request_id=?').get(agent,requestId);
    if(old){if(old.basis!==basis)fail('REQUEST_ID_CONFLICT');return this.public(JSON.parse(old.body));}
    const duplicate=this.db.prepare('SELECT body FROM task WHERE agent=? AND basis=? ORDER BY rowid DESC LIMIT 1').get(agent,basis);if(duplicate)return this.public(JSON.parse(duplicate.body));
    const revisedDuplicate=this.db.prepare('SELECT body FROM task WHERE agent=?').all(agent).map(row=>JSON.parse(row.body)).find(task=>task.specDigests?.includes(basis));if(revisedDuplicate)return this.public(revisedDuplicate);
    // A lost outcome or rejected exact proposal is never made new by changing
    // the model's request id. Rewording an unresolved package is not recovery.
    const samePackage=this.db.prepare('SELECT body FROM task WHERE agent=?').all(agent).map(row=>JSON.parse(row.body)).find(task=>task.packageName===spec.packageName&&!['completed','rejected','failed'].includes(task.status));
    if(samePackage)fail('DEVELOPMENT_PACKAGE_REQUEST_EXISTS');
    if(this.db.prepare('SELECT count(*) n FROM task WHERE agent=?').get(agent).n>=128)fail('DEVELOPMENT_CAPACITY_REACHED');
    const task={id:randomUUID(),sessionId:agent,requestId,...spec,revision:1,specDigests:[basis],revisionHistory:[],feedbackHistory:[],status:'proposed',createdAt:this.now(),updatedAt:this.now()};
    this.db.prepare('INSERT INTO task VALUES(?,?,?,?,?)').run(task.id,agent,requestId,basis,JSON.stringify(task));return this.public(task);
  }
  async list(sessionId){const agent=await this.identity(sessionId);return {items:this.db.prepare('SELECT body FROM task WHERE agent=? ORDER BY rowid DESC LIMIT 128').all(agent).map(row=>this.public(JSON.parse(row.body)))};}
  async listForModel(sessionId){
    const data=await this.list(sessionId),result={total:data.items.length,items:[],more:false};
    for(const item of data.items){
      const row={id:item.id,status:item.status,revision:item.revision,need:item.need.slice(0,400),expectedOutcome:item.expectedOutcome.slice(0,400),scope:item.scope.slice(0,400),packageName:item.packageName,goalId:item.goalId??null,requirementKind:item.requirementBasis.kind,pendingFeedback:item.pendingFeedback??null,error:item.error??null};
      if(result.items.length>=24||Buffer.byteLength(JSON.stringify({...result,items:[...result.items,row],more:true}))>32768)break;result.items.push(row);
    }
    result.more=result.items.length<data.items.length;return result;
  }
  reviewBody(task){return {version:2,id:task.id,revision:task.revision??1,sessionId:task.sessionId,need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,requirementBasis:this.public(task).requirementBasis,ownerFeedback:task.feedbackHistory??[],packageName:task.packageName,packageVersion:'0.1.0',workspace:path.join(this.root,task.id),permissions:[...permissions],installIntent:this.public(task).installIntent,verificationVersion:this.helperHash};}
  specification(task){
    const spec={version:2,taskId:task.id,revision:task.revision??1,approvalDigest:task.approvalDigest??'0'.repeat(64),packageName:task.packageName,packageVersion:'0.1.0',need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,requirementBasis:this.public(task).requirementBasis,ownerFeedback:task.feedbackHistory??[]};
    if(Buffer.byteLength(JSON.stringify(spec))>developmentSpecBytes)fail('DEVELOPMENT_REQUIREMENT_TOO_LARGE');return spec;
  }
  async review({id,sessionId}){const agent=await this.identity(sessionId),task=this.get(id,agent),review=this.reviewBody(task);return {proposal:this.public(task),reviewDigest:hash(review),workspace:review.workspace,permissions:review.permissions,installIntent:review.installIntent};}
  async approve({id,sessionId,reviewDigest,approved,installApproved}){
    const agent=await this.identity(sessionId),task=this.get(id,agent);
    if(approved!==true||installApproved!==true||reviewDigest!==hash(this.reviewBody(task)))fail('DEVELOPMENT_APPROVAL_REQUIRED');
    this.developmentInput({...task,approvalDigest:reviewDigest});
    await this.requirements(agent,task.requirementBasis);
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
  async revise({proposalId:id,sessionId,requestId,expectedRevision,feedbackRequestId,need,expectedOutcome,scope}){
    const agent=await this.identity(sessionId);requestId=text(requestId,128);feedbackRequestId=text(feedbackRequestId,128);
    const fields={need:text(need,1000),expectedOutcome:text(expectedOutcome,1000),scope:text(scope,1000)},basis=hash({id,expectedRevision,feedbackRequestId,...fields}),replay=this.replayRevision(agent,id,requestId,'revision',basis);if(replay)return replay;
    const task=this.get(id,agent);this.editable(task);if(task.status!=='changes-requested'||expectedRevision!==task.revision||feedbackRequestId!==task.pendingFeedback?.requestId)fail('DEVELOPMENT_REVISION_STALE');
    await this.requirements(agent,task.requirementBasis);
    task.revisionHistory.push({revision:expectedRevision,need:task.need,expectedOutcome:task.expectedOutcome,scope:task.scope,status:task.status,at:this.now()});Object.assign(task,fields,{revision:expectedRevision+1,status:'proposed'});delete task.pendingFeedback;
    task.specDigests=[...(task.specDigests??[]),hash({...fields,packageName:task.packageName,...(task.goalId?{goalId:task.goalId}:{}),requirementBasis:this.public(task).requirementBasis})];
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
      '你正在执行主人已批准的 Human 插件开发任务。批准仅适用于下面规格；不要要求另一轮批准来开始此任务。',
      JSON.stringify(spec),
      '工作目录：'+workspace+'。仅在此目录写入。禁止读取 Human 主数据、凭据、修改宿主配置、提权、安装插件、部署、发布、发消息。沿用宿主工具权限，遇到宿主限制立即报告。',
      '先阅读本目录 .human-plugin-reference.md，按其中经过核对的注册和注入合同实现。插件最大5 MiB；文件清单只含运行入口和必要资产，不打包验证器、测试回执或任务批准文件。',
      '创建无外部 runtime 依赖的 Human 插件，humanPlugins 合同 v1。package.json name='+task.packageName+' version=0.1.0，dsh.bundle.patch 指向本包 cordis.patch.yml，dsh.human.plugin.version=1。不要声明 dependencies/optionalDependencies/devDependencies。',
      'package.json 的 dsh.human.development 必须为 '+JSON.stringify({taskId:task.id,approvalDigest:spec.approvalDigest})+'。需求与权限不得自行扩大。',
      '实现真实可用逻辑；使用 ctx.humanPlugins.register 注册 capabilities/behaviors/events，ctx.effect 清理。不要用空实现或定时直接调用模型；工具操作走 Human 授权。',
      '编写 test/plugin.test.mjs 使用 node:test 与 assert 验证功能及失败边界，至少一个真实断言。测试从最终 plugin.tgz 解包并加载其入口，勿只测工作目录源码；测试不得修改最终包或验证器。',
      '将完整插件打包为当前目录 plugin.tgz（可 npm pack 再重命名）。不得改动 .human-development.json 和 .human-verify.mjs。最后使用宿主 pwsh 或 bash 工具、workdir='+workspace+'、前台直接执行唯一命令：'+command+'。不要加前后缀、重定向、命令串联或 run_in_background，不请求 sandbox_permissions。',
      '固定命令先核对完整验证器SHA并执行同一份字节。验证器先用真实Human注册器检查标准归档、输入schema、注册与dispose，再运行业务测试；错误必须修正源码/打包/测试后重跑同一命令，不得修改验证器。成功输出 HUMAN_PLUGIN_VERIFIED 回执；只有宿主真实回执与包哈希匹配才会安装，聊天自报通过无效。业务实现必须保持批准规格和原需求快照的字段名、嵌套结构、限制和拒绝条件，不得用自测改写验收条件。'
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
    for(const [name,bytes] of [['.human-development.json',Buffer.from(JSON.stringify(spec))],['.human-verify.mjs',this.helper],['.human-plugin-reference.md',Buffer.from(reference(task.packageName))]]){
      try{await fs.writeFile(path.join(workspace,name),bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;if(hash(await this.safeFile(workspace,name,name==='.human-verify.mjs'?2*1024*1024:256*1024))!==hash(bytes))fail('DEVELOPMENT_SPEC_CHANGED');}
    }
    task.specSha256=hash(JSON.stringify(spec));task.verifierSha256=this.helperHash;task.verificationCommand=verificationCommand(path.join(workspace,'.human-verify.mjs'),task.verifierSha256);
    task.developmentInput=this.developmentInput(task);this.save(task);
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
      await this.prepare(task);task.status='creating';delete task.error;this.save(task);
    }
    if(task.status==='creating'){
      await this.permitted(task,signal);
      const receipt=await this.host.openDevelopment(task.developmentInput,signal);task.developmentSessionId=receipt.sessionId;task.creationReceipt=receipt;
      if(!receipt.taskAccepted){task.status='unknown';task.error=receipt.issue??'DEVELOPMENT_CREATE_UNKNOWN';this.save(task);return;}
      task.status='developing';delete task.error;this.save(task);return;
    }
    if(['developing','checking'].includes(task.status)){
      const observation=await this.host.inspectDevelopment({taskId:task.id,agent:task.sessionId,approvalDigest:task.approvalDigest},signal);
      if(observation.sessionId!==task.developmentSessionId)fail('DEVELOPMENT_SESSION_CHANGED');
      if(observation.activeTurn){if(task.error||task.hostFailure){delete task.error;delete task.hostFailure;this.save(task);}return;}
      if(!observation.verificationReceipts?.length){
        if(observation.ended){
          const failure=observation.terminalFailure,known=terminalFailureCodes.has(failure?.code)&&Number.isSafeInteger(failure.endSeq)&&failure.endSeq>=0&&Number.isSafeInteger(failure.turn)&&failure.turn>0;
          task.error=known?failure.code:'DEVELOPMENT_HOST_TEST_RECEIPT_REQUIRED';
          task.status=!known||failure.code==='DEVELOPMENT_HOST_BLOCKED'?'needs-verification':failure.code==='DEVELOPMENT_HOST_CANCELLED'?'cancelled':failure.code==='DEVELOPMENT_HOST_INTERRUPTED'?'interrupted':'failed';
          if(known)task.hostFailure={code:failure.code,endSeq:failure.endSeq,turn:failure.turn};
          this.save(task);
        }return;
      }
      task.status='checking';delete task.hostFailure;this.save(task);task.artifact=await this.validateArtifact(task,observation.verificationReceipts.at(-1),signal);
      const existing=await this.extensions.list();
      if(existing.items.some(item=>item.name===task.packageName))fail('DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW');
      task.installInput={action:'install',source:task.artifact.source,requestId:'development-'+task.id,expectedRevision:existing.revision,trustedCode:true,sessionId:task.sessionId};
      task.status='installing';delete task.error;this.save(task);
    }
    if(task.status==='installing'){
      // RuntimeExtensions durably deduplicates this exact request even after a
      // lost submit response. A request is never regenerated with a new id.
      let job=this.extensions.lookupRequest?.(task.installInput.requestId);
      if(!job){await this.permitted(task,signal);job=await this.extensions.submit(task.installInput);}
      task.installJobId=job.id;delete task.error;
      if(job.status==='completed'){task.status='completed';task.completedAt=this.now();}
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

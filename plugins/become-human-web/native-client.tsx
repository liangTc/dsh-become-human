import {PersonSpeech} from './native-person-speech';
import {RecallFeedback} from './native-recall-feedback';
import {readableRecord} from './record-presentation.mjs';
import ExtensionPages from './native-extension-pages';
import {configurationOperations} from './configuration-save.mjs';
import {useLocationValue,useLocationHistory} from './native-navigation';
import {PersonaDevelopment,MemoryLifecycle,ReviewStatus} from './native-development';
import NativeChat,{SavedImage} from './native-chat';
import Detail from './native-detail';
import {QuietHours} from './native-quiet-hours';
import JsonDetails,{RecordContent} from './native-records';
import managementCss from './native-management.css';
import ModelAlerts from './native-model-alert';
import {HumanAvatar} from './native-brand';
import {UnreadMessages} from './unread-messages.mjs';
import RelationshipSettings from './native-relationship';
import PresetPicker,{QuickPresetPicker} from './native-presets';
import Extensions from './native-extensions';
import CapabilitySettings from './native-capability-settings';
import WorkObservation from './native-work-observation';
import {Readiness,Recovery,DeliveryReview,Usage} from './native-support';
import React, {useEffect,useRef,useState} from 'react';
import css from './native-theme.css';
import noviceCss from './native-novice.css';
import ActivityPage from './native-activity';
import UsageStatistics from './native-usage';
import CharacterBoard from './native-character-board';
import TaskBoard from './native-task-board';
import TaskExecutionDetail from './native-task-detail';
import {DraftProvider,DraftPrompt,SectionWorkspace,WorkspaceTabs,moveTab,settingsSections,resourceSections,taskSections,SettingRow,OptionalSection,useDraftGuard,useDraftNavigation,useSectionContext,useConfigRevision} from './native-shell';
import Schedules from './native-schedules';
import ContextStatus from './native-context';
import SocialSettings from './native-social';
import Goals,{Topics} from './native-goals';
import {ActionDetail} from './native-actions';
import Onboarding,{BuiltinModelCatalog,hostDefaultLabel,modelLabel,useModelUpdates} from './native-onboarding';
import HumanUpdate from './native-update';
import {presentWeixinDelivery} from './im/plugin-src/client/channels/weixin/api.js';

export const inject=['slots','connection','layout','modules'];
const PANEL='become-human',EVENTS='become-human-events',TIMELINE='become-human-timeline';
const time=(n:any)=>n?new Date(n).toLocaleString('zh-CN',{hour12:false}):'—';
const num=(n:any)=>n==null?'不限':Number(n).toLocaleString('zh-CN');
const json=(v:any)=>JSON.stringify(v,null,2);
const messages:any={INVALID_CONVERSATION_QUERY:'会话筛选无效，请重置筛选后重试。',CONFIGURATION_SAVED_NOT_RESUMED:'设置已保存，但运行状态有变化，未自动恢复。请核对运行诊断。',INVALID_CONFIGURATION_OPERATION:'此操作不能作为普通配置保存。',INVALID_USAGE_STATISTICS_QUERY:'统计时间范围无效，请切换到近24小时或当前额度周期重新读取。',CONTEXT_BUDGET_TOO_SMALL:'这是旧版本输入预算留下的暂停记录。Human 已移除本地输入预算；可手动恢复自主执行，旧失败任务不会自动重试。',MODEL_BUDGET_ESTIMATE_UNAVAILABLE:'当前宿主模型未提供输出或窗口容量，无法核对自主 token 预算；请检查 DSH 模型配置。主人聊天继续可用。',AUTONOMY_DISABLED:'请先在“设置 → 自主行为”启用自主运行，再恢复需要调用模型的定时任务。',STALE_SCHEDULE:'任务已被修改或已经投递，请重新打开再编辑。',INVALID_SCHEDULE_RULE:'时间规则无效，请检查日期、时区、重复间隔或 Cron 表达式。',INVALID_SCHEDULE_TEXT:'请填写有效的任务名称与内容。',SCHEDULE_NOT_EDITABLE:'这条任务当前不能修改，请刷新查看状态。',AGENT_BUSY:'Human 正在执行，请稍后重试或先暂停。',INVALID_TIMELINE_RANGE:'请选择有效的时间段，一次最多查看 31 天。',AUTONOMOUS_BUDGET_EXHAUSTED:'自主额度不足；补充额度后可恢复任务。',AUTONOMOUS_ROUND_TIMEOUT:'本轮已达到执行时长上限，恢复任务前请检查配置。',AUTONOMY_PAUSED:'自主执行已暂停，恢复自主后可继续任务。',INVALID_CONFIGURATION:'配置值超出范围，请检查字段标注。',PAUSE_REQUIRED:'请先暂停 Human，再保存修改。',STALE_CONFIGURATION:'配置已被其他页面修改，请重新打开此页后编辑。',STALE_MEMORY:'这条记忆已变化，请刷新后重试。',STALE_SKILL:'Skill 已更新，请重新打开后编辑。',STALE_SESSION:'当前会话已变化，请重新载入。',MODEL_ROUTE_NOT_ALLOWED:'该模型尚未配置在 DSH 中。',WORKER_UNAVAILABLE:'独立运行模块不可用，请查看数据与运行。',BUNDLED_SKILL_COPY_REQUIRED:'内置 Skill 请复制为新名称后编辑。'};
Object.assign(messages,{
  UPDATE_RESTART_OR_RECOVERY_REQUIRED:'Human 正在更新或等待重启，请在“版本与更新”中查看进度或恢复。',
  WORKER_REQUEST_TIMEOUT:'后台响应超时，请刷新查看当前状态。已经提交的安装、移除或消息不会自动重发。',
  WORKER_CONNECTION_FAILED:'暂时无法连接后台，请刷新查看运行状态。已经提交的操作不会自动重发。',
  MEDIA_TYPE_UNSUPPORTED:'目前支持 PNG、JPEG、WebP 图片，其他文件类型暂不支持。',
  MEDIA_IMAGE_INVALID:'图片内容无法读取或格式不符，请选择有效图片。',
  MEDIA_CONTENT_INVALID:'图片内容无法读取，请重新打开或选择有效图片。',
  MEDIA_IMAGE_UNAVAILABLE:'保存的图片暂时无法读取，请核对存储状态后重新读取。',
  MEDIA_ALREADY_BOUND:'这张图片已属于一条已发送消息，不能作为另一条新消息重复提交；请重新选择图片。',
  INVALID_MEDIA_NAME:'图片文件名过长或无效，请重命名后重新选择。',
  INVALID_MEDIA_REFERENCE:'图片引用无效，请移除后重新选择图片。',
  INVALID_MEDIA_UPLOAD:'图片上传参数无效，请重新选择图片。',
  MEDIA_TOO_LARGE:'单张图片不能超过 5 MB，请缩小后再发送。',
  MEDIA_TOO_MANY:'每条消息最多发送 4 张图片。',
  MEDIA_MESSAGE_TOO_LARGE:'同一条消息的图片合计不能超过 12 MB。',
  MEDIA_NOT_FOUND:'图片已不可用或不属于当前会话，请重新选择。',
  MEDIA_SOURCE_UNAVAILABLE:'图片来源已失效，当前不能读取。',
  MEDIA_STORAGE_LIMIT:'图片存储已达到上限，请先在数据维护中处理后重试。',
  MEDIA_SERVICE_UNAVAILABLE:'图片服务暂时不可用，请检查独立运行模块。',
  MEDIA_READ_FAILED:'无法读取选择的图片，请重新选择。',
  MEDIA_UPLOAD_NOT_CONFIRMED:'图片上传尚未确认，消息草稿已保留，请核对后重试。',
  MODEL_IMAGE_INPUT_UNSUPPORTED:'当前对话模型只支持文字，请在“模型与对话”选择支持图片输入的模型。',
  MODEL_IMAGE_CAPABILITY_UNKNOWN:'当前对话模型尚未声明支持图片，请先核对模型输入能力。',
  INVALID_RELATIONSHIP_SETTINGS:'请检查关系起点、变化幅度和每日上限。',
  STALE_RELATIONSHIP:'关系设置已在其他页面变化，当前草稿保留，请核对最新版本。',
  INVALID_GOAL_CURSOR:'目标分页参数无效，请返回第一页重新查找。',
  STALE_GOAL_LIST_CURSOR:'目标列表已有更新，已返回第一页并保留筛选。',
  INVALID_GOAL_QUERY:'目标筛选无效，请检查关键词、状态和排序。',
  INSUFFICIENT_SOURCE_EVIDENCE:'已读取的资料不足以支持本次问题；任务未取得学习成果，请补充来源或调整问题。',
  UNSUPPORTED_LEARNING_EVIDENCE_COVERAGE:'模型输出未通过来源引用检查，未保存为知识；可展开任务查看失败字段。',
  LEARNING_EVIDENCE_SELECTION_TOO_LONG:'选择的连续原文过长，未保存为知识；需要选择更短、完整的证据范围。',
  INVALID_LEARNING_SOURCE_SELECTION:'没有选到有效来源原文，未保存为知识。',
  WORK_OBSERVATION_NOT_AUTHORIZED:'请先开启工作观察，并指定工作目录或授权读取 DSH 会话。',
  INVALID_WORK_DIRECTORIES:'请填写最多 8 个可读取的本机工作目录，每行一个绝对路径。',
  WORK_DIRECTORY_UNAVAILABLE:'工作目录暂时不可读，请检查路径和访问权限。',
  WORK_DIRECTORY_CHANGED:'工作目录已被替换或指向链接，请重新核对并授权。',
  WORK_OBSERVATION_RETRY_REQUIRED:'工作观察上次未完成，请在暂停后核对原因，并明确允许重新检查。',
  STALE_WORK_OBSERVATION_POLICY:'工作观察设置已经更新，当前草稿保留，请核对最新版本。',
  INVALID_WORK_OBSERVATION_SETTINGS:'工作观察设置无效，请检查间隔、有效天数和每次读取数量。',
  INVALID_CUSTOM_MCP_SETTINGS:'请检查 MCP 服务名称、完整程序路径、地址、超时与工具授权配置。',
  INVALID_MCP_ENV_REFERENCE:'MCP 凭据只能引用 MCP_ 开头的专用环境变量；请检查引用格式。',
  MCP_ENV_REFERENCE_MISSING:'所引用的 MCP 环境变量不可用。请在启动 DSH 的环境中设置实际值后重新启动服务。',
  MCP_ABSOLUTE_COMMAND_REQUIRED:'填写本机可执行文件的绝对路径，例如 C:\\Program Files\\nodejs\\node.exe 或 /usr/local/bin/node。',
  MCP_ABSOLUTE_CWD_REQUIRED:'MCP 工作目录需要完整路径。',
  MCP_EXECUTABLE_REQUIRED:'选择可直接运行的程序。启动 Node 服务时，填写 node 的绝对路径，将脚本路径作为参数。',
  INVALID_MCP_URL:'请填写 HTTPS 或本机 HTTP 的 MCP 端点，地址中不包含账号、查询参数或片段。',
  MCP_SECRET_ARGUMENT_FORBIDDEN:'启动参数疑似包含密钥，请改用 MCP_ 环境变量引用。',
  MCP_UNSUPPORTED_INPUT_SCHEMA:'工具参数含当前执行器尚不支持的 JSON Schema 约束',
  MCP_OBJECT_INPUT_REQUIRED:'工具需要受支持的对象类型参数',
  MCP_ASYNC_TASK_UNSUPPORTED:'此工具要求异步 MCP task，当前尚未支持',
  MCP_TOOL_DEFINITION_CHANGED:'MCP 工具定义已经变化，请重新发现、核对权限并重新提交任务。',
  MCP_TOOL_NO_LONGER_AVAILABLE:'MCP 服务不再提供此工具，请重新发现工具。',
  MCP_PROCESS_EXIT_UNCONFIRMED:'无法确认本地 MCP 程序已退出，已停止继续连接；请核对程序状态。',
  MCP_REQUEST_TIMEOUT:'连接或调用 MCP 已超时，请检查服务；不会自动重试。',
  CUSTOM_MCP_BUSY:'MCP 正在连接或调用，请稍后操作。',
  CUSTOM_MCP_REQUEST_FAILED:'MCP 连接失败，请检查服务地址、可执行文件、依赖和凭据引用。',
  CAPABILITY_POLICY_CHANGED:'工具授权范围已经变化，旧任务或结果不再生效；请按新范围重新提交。',
});
Object.assign(messages,{
  INVALID_PERSONA_SESSION:'人格偏移的会话编号无效，请重新载入当前 Human。',
  PERSONA_SESSION_NOT_FOUND:'未找到关联的 Human 会话，请重新载入并核对运行状态。',
  INVALID_PERSONA_DEVELOPMENT_SETTINGS:'人格偏移设置无效，请检查开关并重新保存。',
  STALE_PERSONA_DEVELOPMENT:'人格偏移或相关依据已经更新，当前草稿保留。请刷新结果、核对最新版本后再操作。',
  INVALID_PERSONA_EVIDENCE_QUERY:'人格依据的查询范围无效，请重新读取偏移结果。',
  INVALID_PERSONA_DEVELOPMENT:'本次人格偏移结果不符合保存要求，未应用变化。请查看对应任务的错误记录。',
  PERSONA_CORE_CHANGE_REFUSED:'本次变化涉及基础身份、关系、职责或权限，不能通过人格偏移自动修改；请在对应设置中明确配置。',
  INVALID_PERSONA_REVIEW:'人格回顾结果格式无效，本次未应用变化。请查看对应任务的记录。',
  PERSONA_REVIEW_CONFLICT:'这次人格回顾与已有记录不一致，已停止重复提交。请刷新核对实际结果。',
  PERSONA_DEVELOPMENT_DISABLED:'人格偏移尚未开启，当前不执行自动回顾或使用偏移。',
  PERSONA_REVIEW_COOLDOWN:'尚未到下一次人格回顾时间，请等待正常调度；重复唤醒不会跳过冷却期。',
  INVALID_PERSONA_EVIDENCE:'人格回顾所依据的原记录不可用或已变化，本次未应用偏移。',
  INVALID_PERSONA_REVERT:'人格偏移撤回请求无效，请重新打开这条记录后操作。',
  PERSONA_CHANGE_NOT_FOUND:'未找到这条人格偏移，请刷新历史后核对。',
  STALE_MEMORY_LIFECYCLE:'记忆整理设置或分层状态已更新，当前草稿保留。请刷新并核对最新版本。',
  INVALID_MEMORY_LIFECYCLE_SETTINGS:'请检查整理周期、触发条数和冷热天数；冷记忆起点必须晚于热记忆范围。',
  MEMORY_NOT_FOUND:'这条记忆已不可用、已到期或依据失效，请刷新记忆库后核对。',
  INVALID_MEMORY_QUERY:'记忆查询条件无效，请缩小查询范围后重新读取。',
  IMPORTANT_MEMORY_CANNOT_ARCHIVE:'身份、事实、目标、工作记忆以及仍关联有效目标的记忆受到保护，不能下沉归档。',
  INVALID_MEMORY_LIFECYCLE_ACTION:'这项记忆分层操作无效，请刷新后重新选择。',
  INVALID_MEMORY_BATCH:'记忆整理批次范围无效，本次未生成摘要。',
  MEMORY_BATCH_NOT_FOUND:'未找到这批记忆整理记录，请刷新批次列表。',
  MEMORY_BATCH_NOT_PROPOSED:'这批整理已不处于待提交状态，不能重复保存摘要。请刷新核对。',
  STALE_MEMORY_BATCH:'整理批次或原记忆已经变化，旧结果不能直接应用。请刷新核对最新记录。',
  INVALID_MEMORY_SUMMARY:'记忆摘要格式或内容不符合保存要求，本次未替换原记忆。',
  INVALID_MEMORY_SUMMARY_EVIDENCE:'记忆摘要的来源与所选原记忆不一致，本次未保存摘要。',
  UNSUPPORTED_MEMORY_SUMMARY_QUOTE:'摘要中的摘录未能在原始来源逐字核对，本次未保存摘要。',
  INCOMPLETE_MEMORY_SUMMARY_EVIDENCE:'记忆摘要缺少部分来源的原文摘录，本次未保存摘要。',
  MEMORY_BATCH_NOT_COMPLETED:'这批整理尚未完成或已经恢复，当前不能再次恢复。请刷新批次列表。',
  STALE_DEVELOPMENT_REVIEW:'经历回顾记录已经变化，请刷新后核对当前任务再操作。',
  DEVELOPMENT_REVIEW_NOT_FAILED:'当前回顾不处于失败或中断状态，无需重新允许安排。请刷新查看进度。',
  INVALID_DEVELOPMENT_REVIEW:'经历回顾输出格式不符合要求，本次结果未应用。请查看任务记录后明确处理。',
  INVALID_PERSONA_REVIEW_EVIDENCE:'人格回顾引用了本次未提供的来源，本次结果未应用。',
  REVIEW_INTERRUPTED:'运行服务在上次回顾期间中断，结果尚未确认。不会自动重复调用模型，请核对后明确允许重新安排。',
  DEVELOPMENT_REVIEW_FAILED:'经历回顾未完成，请核对模型服务和任务记录；不会自动重试。',
});
Object.assign(messages,{INVALID_QUIET_TIME_ZONE:'无法识别这个时区。请填写 Asia/Shanghai 这样的地区名称，或留空以使用固定偏移。',INVALID_GOAL_REQUEST_ID:'目标创建请求缺少有效编号，请刷新页面后重新提交。',REQUEST_ID_CONFLICT:'同一请求编号对应的内容已变化，请核对最新记录后重新提交。',DSH_SESSION_TASK_CHANGED:'目标任务已经结束或切换，旧取消操作未执行。请重新读取目标会话并核对要取消的轮次。',DSH_SESSION_CANCEL_UNAVAILABLE:'宿主未提供可核对轮次的取消能力，本次未执行。'});
export class HumanClient {
  ctx:any; snapshot:any={state:null,error:'',transportError:'',busy:false,notice:'',formVersion:0};listeners=new Set<()=>void>();timer:any;inflight:any;closed=false;generation=0;im:any=null;
  unread:UnreadMessages; detailReaders=0; openWorkSession?: (sessionId:string)=>void;
  retainDetails(){this.detailReaders++;void this.refresh();return ()=>{this.detailReaders--;};}
  constructor(ctx:any){this.ctx=ctx;let storage;try{storage=window.localStorage;}catch{}this.unread=new UnreadMessages(storage);}
  getSnapshot=()=>this.snapshot;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);if(this.listeners.size===1){void this.refresh();this.timer=setInterval(()=>void this.refresh(),4000);}return ()=>{this.listeners.delete(listener);if(!this.listeners.size)clearInterval(this.timer);};};
  publish(p:any){if(this.closed)return;if(p.state)this.unread.update(p.state);this.snapshot={...this.snapshot,...p,unread:this.unread.unread};for(const l of this.listeners)l();}
  markRead(session:string,through:number){const before=this.unread.unread;this.unread.read(session,through);if(before!==this.unread.unread)this.publish({});}
  async rpc(method:string,payload:any){const result=await this.ctx.connection.rpc.call('/api','become-human-native',{method,payload},AbortSignal.timeout(60000));if(!result.ok)throw new Error(result.error?.code??'NATIVE_REQUEST_FAILED');return result.value;}
  async refresh(){
    if(this.inflight||this.closed)return this.inflight;
    const detailed=this.detailReaders>0,kind=detailed?'state':'chat-state',generation=this.generation;
    this.inflight=this.rpc('read',{kind}).then(state=>{if(generation===this.generation)this.publish({state,transportError:''});})
      .catch(e=>{if(generation===this.generation)this.publish({transportError:messages[e.message]??e.message});})
      .finally(()=>{this.inflight=null;if(detailed!==(this.detailReaders>0)&&this.listeners.size)void this.refresh();});
    return this.inflight;
  }
  async control(body:any){
    if((this.snapshot.transportError||!this.snapshot.state?.management)&&!['runtime-restart','runtime-stop','setup-refresh','setup-complete','setup-reset','extension-apply','update-check','update-apply'].includes(body.op))throw new Error('WORKER_UNAVAILABLE');
    this.generation++;const sid=this.snapshot.state?.sessionId,value=await this.rpc('control',configurationOperations.has(body.op)?{op:'configuration-save',sessionId:sid,command:body}:{sessionId:sid,...body}),state=value?.state??value;
    // Proposals, uploads and other operation results can also carry sessionId.
    // Only runtime snapshots may replace the state used by the connection gate.
    if(state?.management||state?.setup||state?.status==='unavailable'||state?.retiring===true)this.publish({state,formVersion:this.snapshot.formVersion+(['profile-rollback','execution-save','data-save','autonomy-configure'].includes(body.op)?1:0)});
    return value;
  }
  read(body:any){return this.rpc('read',{sessionId:this.snapshot.state?.sessionId,...body});}
  run=async(action:()=>Promise<any>,notice='已完成')=>{if(this.snapshot.busy)return;this.publish({busy:true,error:'',notice:''});try{await action();this.publish({notice});}catch(e:any){this.publish({error:messages[e.message]??e.message});}finally{this.publish({busy:false});await this.refresh();}};
  dispose(){this.closed=true;clearInterval(this.timer);this.listeners.clear();}
}
export function HumanSidebar({api}:any){
 const [unread,setUnread]=useState(api.snapshot.unread===true);
 useEffect(()=>{const update=()=>setUnread(api.snapshot.unread===true);const unsubscribe=api.subscribe(update);update();return unsubscribe;},[api]);
 const label=unread?'Human，有新消息':'Human';
 return <span role="img" aria-label={label} title={label} style={{position:'relative',display:'inline-flex',width:26,height:26}}><HumanAvatar size={26}/>{unread&&<span aria-hidden="true" style={{position:'absolute',right:-3,top:-3,width:9,height:9,borderRadius:'50%',background:'#ff916e',border:'2px solid #102130',boxSizing:'content-box'}}/>}</span>;
}
function Icon({size=18,log=false}:any){return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{log?<><path d="M7 4h13v17H7zM3 8h8M3 13h8M3 18h8M14 9h3M14 14h3"/></>:<><circle cx="12" cy="8" r="4"/><path d="M4 22v-2a8 8 0 0 1 16 0v2M18 3l2 2 3-3"/></>}</svg>;}
function Button({children,onClick,primary=false,danger=false,disabled=false,...rest}:any){return <button type="button" className={'hn-button'+(primary?' hn-primary':'')+(danger?' hn-danger':'')} disabled={disabled} onClick={onClick} {...rest}>{children}</button>;}
function Field({label,children,wide=false,hint}:any){return <label className={'hn-field'+(wide?' hn-wide':'')}><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;}
function Input({value,onChange,type='text',...props}:any){return <input className="hn-input" type={type} value={value??''} onChange={e=>onChange(type==='number'?Number(e.target.value):e.target.value)} {...props}/>;}
function Text({value,onChange,rows=3,...props}:any){return <textarea className="hn-input" value={value??''} onChange={e=>onChange(e.target.value)} rows={rows} {...props}/>;}
function Select({value,onChange,options,...props}:any){return <select className="hn-input" value={value} onChange={e=>onChange(e.target.value)} {...props}>{options.map((o:any)=>{const [v,label]=Array.isArray(o)?o:[o,o];return <option key={v} value={v} disabled={Array.isArray(o)&&o[2]===true}>{label}</option>;})}</select>;}
function Check({label,value,onChange,disabled=false,...props}:any){return <label className="hn-check"><input type="checkbox" checked={!!value} disabled={disabled} onChange={e=>onChange(e.target.checked)} {...props}/>{label}</label>;}
function Band({children}:any){return <div className="hn-band">{children}</div>;}
function Empty({children='暂无记录'}:any){return <div className="hn-empty">{children}</div>;}
function Save({api,s,busy,revision,action,label,dirty}:any){
 const context=useSectionContext(),draft=useDraftNavigation(),stale=revision!==undefined&&revision!==s.management.revision,changed=dirty??draft?.dirty,otherDraft=!changed&&draft?.dirty;
 return <div className="hn-save"><div><strong>{changed?'有未保存的修改':otherDraft?'高级区域还有未保存的修改':'设置已保存'}</strong><p>{otherDraft?'展开对应区域，使用该区域的保存按钮。':stale?'其他页面已更新配置，请重新打开后核对。':s.desired==='running'?'空闲时保存，成功后保持原运行状态。':'准备好后可在右上角恢复运行。'}</p></div><div className="hn-row">{changed&&<Button disabled={busy} onClick={context.reset}>放弃修改</Button>}<Button primary disabled={busy||stale||!changed} onClick={()=>api.run(async()=>{await action();},'设置已保存，原运行状态已保留')}>{label??'保存设置'}</Button></div></div>;
}

function useRead(api:any,input:any,nonce=0){const [result,setResult]=useState<any>({loading:true,data:null,error:''}),key=JSON.stringify([api.snapshot.state?.sessionId,input]);useEffect(()=>{let live=true;setResult({loading:true,data:null,error:''});api.read(input).then((data:any)=>{if(live)setResult({loading:false,data,error:''});}).catch((e:any)=>{if(live)setResult({loading:false,data:null,error:messages[e.message]??e.message});});return ()=>{live=false;};},[api,key,nonce]);return result;}
function ReadState({result,children}:any){return result.loading?<Empty>正在读取…</Empty>:result.error?<Band>{result.error}</Band>:children(result.data);}
function download(value:any,name:string){const a=document.createElement('a'),url=URL.createObjectURL(new Blob([json(value)],{type:'application/json'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}

function Chat(props:any){return <NativeChat {...props} ui={nativeUi}/>;}


function TaskDetail(props:any){return <TaskExecutionDetail {...props} ui={{...nativeUi,errorText:(value:string)=>messages[value]??value}}/>;}

function Persona({api,s,busy,onSection}:any){
 const [p,setP]=useState(s.management.profile),set=(key:string,value:any)=>setP((previous:any)=>({...previous,[key]:value}));
 const dirty=JSON.stringify(p)!==JSON.stringify(s.management.profile),rev=useConfigRevision(s.management.revision,dirty,s.management.profile);useDraftGuard(dirty);
 return <><QuickPresetPicker kind="persona" value={p} dirty={dirty} onApply={(config:any)=>setP((previous:any)=>({...previous,...config}))} ui={nativeUi} onWorkSettings={()=>onSection('capability')}/>
  <section className="hn-form-section"><div className="hn-fields"><Field label="人物名字"><Input value={p.name} maxLength={64} placeholder="人物名字" onChange={(value:any)=>set('name',value)}/></Field><Field label="与我的关系"><Input value={p.role} maxLength={160} placeholder="例如：日常伙伴、学习搭档" onChange={(value:any)=>set('role',value)}/></Field><Field label="人格与相处方式" wide hint="描述性格、兴趣，以及你希望怎样相处。"><Text value={p.corePrompt} rows={5} maxLength={512} onChange={(value:any)=>set('corePrompt',value)}/></Field></div></section>
  <OptionalSection title="更多人物信息"><div className="hn-fields"><Field label="角色的兴趣" wide><Text value={p.interests} maxLength={500} onChange={(value:any)=>set('interests',value)}/></Field><Field label="长期方向与职责" wide><Text value={p.goals} maxLength={800} onChange={(value:any)=>set('goals',value)}/></Field><Field label="希望怎样称呼你"><Input value={p.ownerName} maxLength={80} onChange={(value:any)=>set('ownerName',value)}/></Field><Field label="所在城市"><Input value={p.ownerCity} maxLength={100} onChange={(value:any)=>set('ownerCity',value)}/></Field><Field label="你的作息与交流偏好" wide><Text value={p.ownerPreferences} maxLength={800} onChange={(value:any)=>set('ownerPreferences',value)}/></Field></div></OptionalSection>
  <OptionalSection title="关系与成长"><RelationshipSettings {...{api,s,busy}} ui={nativeUi} mode="settings"/><PersonaDevelopment {...{api,s,busy}} ui={nativeUi} mode="settings"/><p className="hn-help">当前变化、选择与依据在资料中查看。</p><Button onClick={()=>onSection('growth')}>查看人物成长</Button></OptionalSection>
  <Save {...{api,s,busy,dirty,revision:rev}} action={async()=>{const result=await api.control({op:'profile-save',profile:p,expectedRevision:rev});setP((result.state??result).management.profile);}}/>
 </>;
}

function ProfileHistory({api,s,busy}:any){const [open,setOpen]=useState(false);return <><Button onClick={()=>setOpen(true)}>查看核心人格历史</Button>{open&&<ProfileHistoryDialog {...{api,s,busy}} onClose={()=>setOpen(false)}/>}</>;}
function ProfileHistoryDialog({api,s,busy,onClose}:any){const r=useRead(api,{kind:'profile-history'}),draft=useDraftNavigation();return <Detail title="核心人格与档案历史 · 最近 50 次" onClose={onClose}>{draft?.dirty&&<Band>请先保存或放弃当前表单的修改，再恢复历史人格，避免未保存的关系设置丢失。</Band>}<ReadState result={r}>{(rows:any[])=>rows.length?rows.slice().reverse().map(row=><div className="hn-line" key={row.version}><div><strong>配置修订 {row.version} · {time(row.time)}</strong><JsonDetails value={row.profile}/></div><Button disabled={busy||s.desired!=='paused'||draft?.dirty} onClick={()=>api.run(async()=>{await api.control({op:'profile-rollback',version:row.version,expectedRevision:s.management.revision});onClose();},'核心人格已恢复为新版本')}>恢复此版本</Button></div>):<Empty>首次修订后开始保留历史</Empty>}</ReadState></Detail>;}
function Models({api,s,busy}:any){
  useModelUpdates(api);
  const formValue=(state:any)=>{const x=structuredClone(state.management.execution);x.conversation={enabled:true,quietMs:4000,maxWaitMs:15000,replyBubbles:true,replyGapMs:900,...x.conversation};for(const lane of ['foreground','selection','executor'])x.routes[lane]??={provider:state.provider,model:state.model};return x;};
  const [e,setE]=useState(()=>formValue(s)),routes=s.management.allowedRoutes,dirty=JSON.stringify(e)!==JSON.stringify(formValue(s));
  const capabilities=s.management.modelCapabilities??[],effortLabels:any={'':'供应商默认',off:'关闭推理',low:'低',medium:'中',high:'高',max:'最高'};
  const selectedRoutes=['foreground','selection','executor'].map(lane=>e.routes[lane]),supported=(route:any)=>{const cap=capabilities.find((item:any)=>item.provider===route.provider&&item.model===route.model);if(cap?.adapter!=='deepseek-native')return ['low','medium','high'];const native=['off','low','high','max'];return Array.isArray(cap.reasoningEfforts)?native.filter(value=>cap.reasoningEfforts.includes(value)):native;};
  const sharedEfforts=['off','low','medium','high','max'].filter(value=>selectedRoutes.every(route=>supported(route).includes(value))),effortSupported=e.reasoningEffort===''||sharedEfforts.includes(e.reasoningEffort);
  const effortOptions=[['','供应商默认'],...sharedEfforts.map(value=>[value,effortLabels[value]]),...(!effortSupported?[[e.reasoningEffort,`${effortLabels[e.reasoningEffort]??e.reasoningEffort} · 当前模型不支持`]]:[])];
  const patch=(k:string,v:any)=>setE((x:any)=>({...x,[k]:v})),conversation=(k:string,v:any)=>setE((x:any)=>({...x,conversation:{...x.conversation,[k]:v}})),context=(k:string,v:any)=>setE((x:any)=>({...x,context:{...x.context,[k]:v}}));
  const rev=useConfigRevision(s.management.revision,dirty,formValue(s));
  useDraftGuard(dirty);
  const [separate,setSeparate]=useState(()=>!selectedRoutes.every(route=>json(route)===json(e.routes.foreground)));
  const sync=s.setup?.modelSync?.state;
  const hostModels=s.setup?.models??[];
  const byRoute=new Map<string,any>(hostModels.map((item:any)=>[json([item.provider,item.model]),item]));
  const routeOptions=routes.map((route:any)=>{
    const info=byRoute.get(json([route.provider,route.model]));
    const name=info?.providerLabel&&info.providerLabel!==route.provider?info.providerLabel+' ('+route.provider+')':route.provider;
    const missing=!!sync&&(!info||!info.credentialReady);
    return [json(route),name+' / '+modelLabel(info??route)+hostDefaultLabel(s.setup,route)+(missing?' · 已不可用':''),missing];
  });
  const listed=new Set(routeOptions.map((item:any)=>item[0]));
  for(const info of hostModels){
    const id=json({provider:info.provider,model:info.model});
    if(listed.has(id))continue;
    const name=info.providerLabel&&info.providerLabel!==info.provider?info.providerLabel+' ('+info.provider+')':info.provider;
    routeOptions.push([id,name+' / '+modelLabel(info)+hostDefaultLabel(s.setup,info)+(info.credentialReady?' · 等待同步':' · 凭据待配置'),true]);
    listed.add(id);
  }
  for(const route of selectedRoutes)if(!listed.has(json(route))){routeOptions.push([json(route),route.provider+' / '+route.model+' · 已不可用',true]);listed.add(json(route));}
  const invalidSelection=selectedRoutes.some(route=>!routeOptions.some((item:any)=>item[0]===json(route)&&!item[2]));
  const mainLabel=separate?'聊天模型':'默认模型';
  return <>
    {invalidSelection&&<Band>所选模型已不可用。请在 DSH 恢复配置或选择其他模型。</Band>}
    {!effortSupported&&<Band>当前思考强度与所选模型不兼容，请在高级模型设置中选择共同支持的值。</Band>}
    <section className="hn-form-section"><Field label={mainLabel} hint={separate?'自主选择和执行任务的模型可在下方分别设置。':'用于聊天、选择方向和执行任务。'}><Select aria-label={mainLabel} value={json(e.routes.foreground)} options={routeOptions} onChange={(value:any)=>{const route=JSON.parse(value);setE((previous:any)=>({...previous,routes:separate?{...previous.routes,foreground:route}:Object.fromEntries(['foreground','selection','executor'].map(lane=>[lane,route]))}));}}/></Field><p className="hn-help">{sync==='waiting'||sync==='applying'?'DSH 的模型配置已更新，当前任务结束后生效。':sync==='error'?'暂时无法同步 DSH，稍后会自动重试。':sync==='missing'?'DSH 暂无可用模型。请先补全 API 密钥。':'模型和凭据由 DSH 提供，保存后自动同步。'} <button type="button" className="hn-link" disabled={busy} onClick={()=>api.run(()=>api.control({op:'setup-refresh'}))}>重新检查</button></p><BuiltinModelCatalog api={api} models={hostModels}/></section>
    <SettingRow title="连续消息合并" description="等你短暂补充，再合起来回应。"><Check label="" aria-label="连续消息合并" value={e.conversation.enabled} onChange={(value:boolean)=>conversation('enabled',value)}/></SettingRow>
    <SettingRow title="分条回复" description="适合的日常回复分成少量气泡。"><Check label="" aria-label="分条回复" value={e.conversation.replyBubbles} onChange={(value:boolean)=>conversation('replyBubbles',value)}/></SettingRow>
    <OptionalSection title="高级模型设置" defaultOpen={separate||!effortSupported}><Check label="分别为不同工作选择模型" value={separate} onChange={(value:boolean)=>{setSeparate(value);if(!value)setE((previous:any)=>({...previous,routes:Object.fromEntries(['foreground','selection','executor'].map(lane=>[lane,previous.routes.foreground]))}));}}/>{separate&&<div className="hn-fields">{[['selection','选择方向'],['executor','执行任务']].map(([lane,label])=><Field key={lane} label={label}><Select value={json(e.routes[lane])} options={routeOptions} onChange={(value:any)=>setE((previous:any)=>({...previous,routes:{...previous.routes,[lane]:JSON.parse(value)}}))}/></Field>)}</div>}<Field label="思考强度" hint="仅显示所选模型都支持的档位。"><Select value={e.reasoningEffort} options={effortOptions} onChange={(value:any)=>patch('reasoningEffort',value)}/></Field></OptionalSection>
    <OptionalSection title="消息节奏与历史检索"><div className="hn-fields">{e.conversation.enabled&&<><Field label="补充消息等待 · 秒"><Input type="number" min={0.5} max={10} step={0.5} value={e.conversation.quietMs/1000} onChange={(value:any)=>conversation('quietMs',Math.round(value*1000))}/></Field><Field label="最多合并等待 · 秒"><Input type="number" min={2} max={30} value={e.conversation.maxWaitMs/1000} onChange={(value:any)=>conversation('maxWaitMs',Math.round(value*1000))}/></Field></>}{e.conversation.replyBubbles&&<Field label="手机气泡间隔 · 秒"><Input type="number" min={0.3} max={3} step={0.1} value={e.conversation.replyGapMs/1000} onChange={(value:any)=>conversation('replyGapMs',Math.round(value*1000))}/></Field>}{[['memoryLimit','记忆候选 · 条',1,100],['historyLimit','近期完整对话 · 轮',1,40],['learningLimit','学习笔记候选 · 条',0,10]].filter(([key])=>key!=='learningLimit'||s.autonomy.learningPack?.available).map(([key,label,min,max]:any)=><Field key={key} label={label}><Input type="number" min={min} max={max} value={e.context[key]} onChange={(value:any)=>context(key,value)}/></Field>)}</div><p className="hn-help">较早的问答按需整理为摘要。实际装入内容在日志的运行诊断中查看。</p></OptionalSection>
    <Save {...{api,s,dirty,revision:rev}} busy={busy||!effortSupported||invalidSelection||sync==='waiting'||sync==='applying'} action={()=>api.control({op:'execution-save',execution:e,expectedRevision:rev})}/>
  </>;
}

function Autonomy({api,s,busy}:any){
 const [v,setV]=useState(s.autonomy.settings),[budgetOpen,setBudgetOpen]=useState(false),dirty=JSON.stringify(v)!==JSON.stringify(s.autonomy.settings);
 const patch=(key:string,value:any)=>setV((previous:any)=>({...previous,[key]:value})),rev=useConfigRevision(s.management.revision,dirty,s.autonomy.settings);useDraftGuard(dirty);
 const [budgetSection]=useLocationValue('humanBudget','',['grants']);
 return <>
  <SettingRow title="自主运行" description="有合适的事情时主动安排，也可以等待。"><Check label="" aria-label="自主运行" value={v.enabled} onChange={(value:boolean)=>patch('enabled',value)}/></SettingRow>
  <SettingRow title="主动联系我" description="分享值得聊的发现，或关心你的近况。"><Check label="" aria-label="主动联系我" value={v.proactiveEnabled} onChange={(value:boolean)=>patch('proactiveEnabled',value)}/></SettingRow>
  {v.initiativeIntervalMs!==undefined&&<Field label="自主提议间隔（小时）" hint="默认 6 小时。填 0 可停止提出新想法，已有事项仍可推进。"><Input type="number" min={0} max={168} step={1} value={v.initiativeIntervalMs/3600000} onChange={(hours:number)=>patch('initiativeIntervalMs',hours*3600000)}/></Field>}
  <section className="hn-form-section"><div className="hn-fields"><Field label="检查间隔 · 分钟"><Input type="number" min={1/6} max={60} step="any" value={v.wakeIntervalMs/60000} onChange={(value:any)=>patch('wakeIntervalMs',Math.round(value*60000))}/></Field><QuietHours start={v.quietStart} end={v.quietEnd} patch={patch} Select={Select}/><Field label="安静时段时区" hint="填写地区名称可跟随夏令时；留空使用日常 UTC 偏移。"><Input aria-label="安静时段时区" value={v.quietTimeZone??''} maxLength={100} placeholder="例如 America/New_York" onChange={(value:string)=>patch('quietTimeZone',value.trim()||null)}/></Field></div><p className="hn-help">起止时间相同可关闭安静时段。当前按{v.quietTimeZone??('UTC'+(v.timeZoneOffsetMinutes<0?'−':'+')+Math.abs(v.timeZoneOffsetMinutes/60))}计算。</p></section>
  <OptionalSection title="更多主动联系设置"><SocialSettings value={v} patch={patch} ui={nativeUi}/><div className="hn-fields"><Field label="技术分享与关心间隔 · 分钟"><Input type="number" min={10} max={1440} value={v.contactCooldownMs/60000} onChange={(value:any)=>patch('contactCooldownMs',Math.round(value*60000))}/></Field><Field label="日常时区 · UTC 偏移分钟"><Input type="number" min={-720} max={840} step={1} value={v.timeZoneOffsetMinutes} onChange={(value:any)=>patch('timeZoneOffsetMinutes',value)}/></Field></div></OptionalSection>
  <section className="hn-form-section"><div className="hn-row hn-between"><h3>自主额度</h3><Check label="启用预算" value={v.quotaEnabled} onChange={(value:boolean)=>patch('quotaEnabled',value)}/></div>{v.quotaEnabled?<QuickPresetPicker kind="autonomy-budget" value={v} dirty={dirty} onCustom={()=>setBudgetOpen(true)} onApply={(config:any)=>setV((previous:any)=>({...previous,...config}))} ui={nativeUi}/>:<p className="hn-help">已关闭用量上限，消耗仍会记录。</p>}<p className="hn-help">预算只管理自主活动，你主动发起的聊天不占自主额度。</p></section>
  <details className="hn-advanced hn-optional" open={budgetOpen} onToggle={event=>setBudgetOpen(event.currentTarget.open)}><summary>{v.quotaEnabled?'详细额度与执行时限':'执行时限'}</summary>{budgetOpen&&<div className="hn-optional-body"><div className="hn-fields">{v.quotaEnabled&&<>{[['token','token 用量',1024,20000000],['request','请求次数',1,10000],['round','自主轮次',1,10000]].map(([key,label,min,max]:any)=><div className="hn-field" key={key}><Check label={'限制'+label} value={v[key+'QuotaEnabled']} onChange={(value:boolean)=>patch(key+'QuotaEnabled',value)}/><Input aria-label={label+'上限'} type="number" min={min} max={max} disabled={!v[key+'QuotaEnabled']} value={v[key+'Limit']} onChange={(value:any)=>patch(key+'Limit',value)}/></div>)}<Field label="额度统计周期"><Select value={v.budgetWindow} options={[["local-day","本地自然日"],["utc-day","UTC 自然日"],["rolling-day","滚动24小时"]]} onChange={(value:any)=>patch('budgetWindow',value)}/></Field></>}<Field label="每轮累计执行 · 分钟"><Input type="number" min={1/60} max={60} step="any" value={v.roundTimeoutMs/60000} onChange={(value:any)=>patch('roundTimeoutMs',Math.round(value*60000))}/></Field></div><p className="hn-help">每轮时限包括选题和执行，不计入中途回复你消息的时间。</p></div>}</details>
  <Grants {...{api,s,busy,dirty}} linked={budgetSection==='grants'}/>
  <Save {...{api,s,busy,dirty,revision:rev}} action={async()=>{const {quotaTransitionStart,quotaTransitionUntil,...settings}=v;const result=await api.control({op:'autonomy-configure',settings,expectedRevision:rev});setV((result.state??result).autonomy.settings);}}/>
 </>;
}

function MemoryEdit({api,row,s,busy,onClose,onSaved}:any){const contentKey=typeof row.payload==='string'?'': ['text','content','summary','description','value','内容','fact','title'].find(key=>typeof row.payload?.[key]==='string'),editable=contentKey!==undefined;const [body,setBody]=useState(contentKey===''?row.payload:contentKey?row.payload[contentKey]:''),[expiry,setExpiry]=useState(row.valid_to?new Date(row.valid_to-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16):''),[forget,setForget]=useState(false),history=useRead(api,{kind:'memory-history',memoryId:row.id});return <Detail title="记忆详情与修订" onClose={onClose}><p>{memoryKinds[row.type]??"记忆"} · {row.status==="active"?"当前有效":"已归档"}</p>{editable?<Field label="记忆内容"><Text rows={6} value={body} onChange={setBody}/></Field>:<RecordContent value={row.payload}/>}<Field label="到期时间 · 留空为长期"><Input type="datetime-local" value={expiry} onChange={setExpiry}/></Field><Band>原始来源为只读。修订写入新的主人确认版本，并使依赖旧结论的内容失效；遗忘会从活动记忆检索中移除，不会删除聊天原文。</Band><JsonDetails value={row.evidence} label="原始来源与时间"/>{row.status==='active'&&row.namespace!=='fictional'&&<RecallFeedback {...{api,busy}} ui={nativeUi} sessionId={s.sessionId} memory={row}/>} <ReadState result={history}>{(data:any)=><JsonDetails value={data.versions} label="修订历史"/>}</ReadState><div className="hn-row"><Button primary disabled={busy||s.desired!=='paused'||row.status!=='active'||row.type==='skill'||!editable} onClick={()=>api.run(async()=>{await api.control({op:'memory-revise',memoryId:row.id,expectedVersion:row.version,payload:contentKey===''?body:{...row.payload,[contentKey!]:body},validTo:expiry?new Date(expiry).getTime():null});onSaved();onClose();},'记忆已修订')}>保存修订</Button><Button danger disabled={busy||s.desired!=='paused'||row.status!=='active'} onClick={()=>setForget(true)}>遗忘此记忆</Button></div>{forget&&<Band>确认从活动检索中移除并清空本插件的修订正文？<div className="hn-row"><Button danger disabled={busy} onClick={()=>api.run(async()=>{await api.control({op:'memory-forget',memoryId:row.id,expectedVersion:row.version});onSaved();onClose();},'已遗忘')}>确认遗忘</Button><Button onClick={()=>setForget(false)}>取消</Button></div></Band>}</Detail>;}
const memoryKinds:any={identity:'身份',working:'当前工作',episode:'交流经历',fact:'已知事实',goal:'目标',skill:'学到的知识'};
function memorySummary(payload:any):string{if(typeof payload==='string')return payload;if(!payload||typeof payload!=='object')return '';const values=['text','content','summary','description','value','内容','fact','title'].map(key=>payload[key]).filter(value=>typeof value==='string');return (values.length?Array.from(new Set(values)).join(' · '):Object.values(payload).filter(value=>typeof value==='string').join(' · ')).slice(0,400)||'展开查看原记录';}
function Memories({api,s,busy}:any){const [query,setQuery]=useState(''),[type,setType]=useState(''),[offset,setOffset]=useState(0),[nonce,setNonce]=useState(0),[active,setActive]=useState(true),[row,setRow]=useState<any>(null),[add,setAdd]=useState(false),[body,setBody]=useState('');const r=useRead(api,{kind:'memories',query,type,offset,limit:20,activeOnly:active},nonce);return <><div className="hn-row"><Input value={query} onChange={(v:any)=>{setQuery(v);setOffset(0);}} placeholder="查找记忆" aria-label="查找记忆"/><Select value={type} onChange={(v:any)=>{setType(v);setOffset(0);}} aria-label="记忆类型" options={[["","全部类型"],...Object.entries(memoryKinds)]}/><Check label="只看活动记忆" value={active} onChange={(v:any)=>{setActive(v);setOffset(0);}}/><Button onClick={()=>setNonce(n=>n+1)}>刷新</Button><Button onClick={()=>setAdd(true)}>添加记忆</Button><PersonSpeech {...{api,s,busy}} ui={nativeUi}/></div><ReadState result={r}>{(data:any)=><><p className="hn-note">共 {data.total} 条。“学到的知识”是记忆类型，Skills 技能在设置中管理。</p>{data.items.map((m:any)=><div className="hn-line" key={m.id}><div className="hn-grow"><strong>{memoryKinds[m.type]??'记忆'}</strong><p>{({active:'当前有效',archived:'已归档',forgotten:'已遗忘'} as any)[m.status]??m.status} · {time(m.valid_from)}</p><div className="hn-preview">{memorySummary(m.payload)}</div></div><Button onClick={()=>setRow(m)}>查看 / 修订</Button></div>)}{!data.items.length&&<Empty/>}<div className="hn-row hn-between"><Button disabled={offset===0} onClick={()=>setOffset(o=>Math.max(0,o-20))}>上一页</Button><Button disabled={offset+20>=data.total} onClick={()=>setOffset(o=>o+20)}>下一页</Button></div></>}</ReadState>{row&&<MemoryEdit {...{api,s,busy,row}} onClose={()=>setRow(null)} onSaved={()=>setNonce(n=>n+1)}/>} {add&&<Detail title="添加主人确认的记忆" onClose={()=>setAdd(false)}><Field label="需要记住什么"><Text rows={5} value={body} onChange={setBody}/></Field><Button primary disabled={busy||s.desired!=='paused'} onClick={()=>api.run(async()=>{await api.control({op:'memory-save',type:'fact',payload:{内容:body}});setAdd(false);setNonce(n=>n+1);},'记忆已添加')}>保存为已确认事实</Button></Detail>}</>;}
function LocalTabs({entries,active,onSelect,label}:any){const navigation=useDraftNavigation();return <div className="hn-tabs hn-local-tabs" role="tablist" aria-label={label}>{entries.map(([id,title]:any)=><Button key={id} role="tab" aria-selected={active===id} tabIndex={active===id?0:-1} onKeyDown={moveTab} onClick={()=>{if(active!==id)navigation.navigate(()=>onSelect(id));}}>{title}</Button>)}</div>;}
function MemoryConfiguration(props:any){return <MemoryLifecycle {...props} mode="settings" ui={nativeUi}/>;}
function WorkResources({mode='records',...props}:any){const result=useRead(props.api,{kind:'capability-settings'},props.s.management?.capabilityRevision??props.s.management?.revision??0);return <ReadState result={result}>{(data:any)=><WorkObservation {...props} ui={nativeUi} bridge={data.settings?.bridge??data.bridge} mode={mode}/>}</ReadState>;}
function Growth(props:any){return <><RelationshipSettings {...props} ui={nativeUi} mode="records"/><PersonaDevelopment {...props} ui={nativeUi} mode="records"/><OptionalSection title="基础人格的修改历史"><ProfileHistory {...props}/></OptionalSection></>;}
function Organization(props:any){return <MemoryLifecycle {...props} ui={nativeUi} mode="records"/>;}

function SkillEdit({api,s,busy,skill,onClose}:any){const [v,setV]=useState<any>(skill?{...skill,expectedVersion:skill.builtin?0:skill.version,name:skill.builtin?skill.name+'-custom':skill.name,sourceType:skill.builtin?'manual':skill.sourceType,source:skill.origin}: {name:'',description:'',content:'',sourceType:'manual',source:'',ref:'',file:'SKILL.md',scopes:['foreground'],loadMode:'on-demand',triggers:[],enabled:true,expectedVersion:0}),[triggers,setTriggers]=useState((skill?.triggers??[]).join(','));const patch=(k:string,x:any)=>setV((o:any)=>({...o,[k]:x}));return <Detail title={skill?'编辑 Skill / 复制内置':'添加开放式 Skill'} onClose={onClose}><div className="hn-fields"><Field label="来源"><Select value={v.sourceType} options={[["manual","手动文本"],["local","本机 SKILL.md"],["github","GitHub 仓库"]]} onChange={(x:any)=>patch('sourceType',x)}/></Field><Field label="名称 · 小写英文与连字符"><Input value={v.name} maxLength={80} onChange={(x:any)=>patch('name',x)}/></Field><Field label="描述" wide><Input value={v.description} onChange={(x:any)=>patch('description',x)}/></Field>{v.sourceType==='manual'?<Field label="SKILL.md 内容" wide><Text value={v.content} onChange={(x:any)=>patch('content',x)} rows={12}/></Field>:<><Field label={v.sourceType==='github'?'仓库 URL':'本机绝对路径'} wide><Input value={v.source} onChange={(x:any)=>patch('source',x)}/></Field>{v.sourceType==='github'&&<><Field label="分支 / Tag / Commit"><Input value={v.ref} onChange={(x:any)=>patch('ref',x)}/></Field><Field label="仓库中的文件路径"><Input value={v.file??'SKILL.md'} onChange={(x:any)=>patch('file',x)}/></Field></>}</>}<Field label="载入模式"><Select value={v.loadMode} options={[["compact","在指定阶段注入"],["on-demand","名称或关键词触发"]]} onChange={(x:any)=>patch('loadMode',x)}/></Field><Field label="触发词 · 逗号分隔"><Input value={triggers} onChange={setTriggers}/></Field></div><div className="hn-checks">{['foreground','selection','executor','learning','care','chat','share-insight'].map(k=><Check key={k} label={({foreground:'主人聊天',selection:'选择方向',executor:'执行任务',learning:'学习资料',care:'主动关心',chat:'主动闲聊','share-insight':'分享学习成果'} as any)[k]??k} value={v.scopes.includes(k)} onChange={(yes:boolean)=>patch('scopes',yes?[...v.scopes,k]:v.scopes.filter((x:string)=>x!==k))}/>)}</div><Band>仅导入文本指令。GitHub 内容固定到已解析的 commit；不安装依赖，不执行仓库脚本，也不增加工具权限。请自行确认来源与授权。</Band><Button primary disabled={busy||s.agentBusy} onClick={()=>api.run(async()=>{await api.control({op:'skill-save',skill:{...v,triggers:triggers.split(/[,，]/).map(x=>x.trim()).filter(Boolean)}});onClose();},'Skill 已保存')}>保存 Skill</Button></Detail>;}
function SkillHistory({api,s,busy,skill,onClose}:any){const r=useRead(api,{kind:'skill-history',name:skill.name});return <Detail title={skill.name+' · 版本'} onClose={onClose}><ReadState result={r}>{(rows:any[])=>rows.length?rows.map(row=><div className="hn-line" key={row.version}><div><strong>v{row.version}</strong><p>{time(row.changed)}</p><JsonDetails value={row.definition}/></div><Button disabled={busy||s.desired!=='paused'||skill.builtin} onClick={()=>api.run(async()=>{await api.control({op:'skill-rollback',name:skill.name,version:row.version,expectedVersion:skill.version});onClose();},'Skill 已回滚为新版本')}>恢复此版本</Button></div>):<Empty>尚无自定义修订</Empty>}</ReadState></Detail>;}
function Skills({api,s,busy}:any){const [edit,setEdit]=useState<any>(undefined),[history,setHistory]=useState<any>(null);return <><div className="hn-row hn-between"><div><h3>开放式 Skills</h3><p className="hn-note">每个 Human 独立配置，支持手动、本机路径和 GitHub 导入。</p></div><Button primary onClick={()=>setEdit(null)}>添加 Skill</Button></div>{s.management.skills.map((skill:any)=><div className="hn-line" key={skill.name}><div className="hn-grow"><strong>{skill.name}</strong> <span className="hn-tag">{skill.packageVersion} · v{skill.version} {skill.builtin?'内置':''}</span><p>{skill.description}</p><p>{skill.scopes.map((scope:string)=>({foreground:'主人聊天',selection:'选择方向',executor:'执行任务',learning:'学习',care:'关心',chat:'闲聊','share-insight':'成果分享'} as any)[scope]??scope).join(' · ')} · {skill.loadMode==='compact'?'指定阶段加载':'关键词触发'} · {num(skill.contentBytes)} 字节</p><OptionalSection title="来源与加载细节"><p className="hn-mono">{skill.origin} {skill.ref}</p></OptionalSection></div><div className="hn-row"><Check label="启用" disabled={busy} value={skill.enabled} onChange={(enabled:boolean)=>api.run(async()=>{await api.control({op:'skill-toggle',name:skill.name,enabled,expectedVersion:skill.version});},'技能设置已保存，原运行状态已保留')}/><Button onClick={()=>api.run(async()=>setEdit(await api.read({kind:'skill',name:skill.name})), '')}>{skill.builtin?'查看 / 复制':'编辑'}</Button><Button onClick={()=>setHistory(skill)}>版本</Button></div></div>)}<Band>Skill 只在已有模型请求中注入，不另开思考线。单个文件上限 96 KiB，一次注入上限 128 KiB；超出总上限的整项将跳过。selection 范围必须保留协调器的 JSON 协议；Skill 不执行脚本。实际工具与目标范围需在“工具连接”独立配置，写操作逐笔批准。</Band>{edit!==undefined&&<SkillEdit {...{api,s,busy}} skill={edit} onClose={()=>setEdit(undefined)}/>} {history&&<SkillHistory {...{api,s,busy}} skill={history} onClose={()=>setHistory(null)}/>}</>;}

function BoundWeixinStatus({binding}:any){
 const status=presentWeixinDelivery(binding.weixinDelivery),d=status.delivery;
 const connection=({connected:'消息同步在线',connecting:'消息同步连接中',offline:'消息同步离线',error:'消息同步异常'} as any)[binding.connectionState]??'消息同步状态未提供';
 return <section className="hn-group" aria-label="绑定主人微信发送状态"><h4>微信连接与发送</h4><div className="hn-row"><span className="hn-tag">{connection}</span><strong>{status.label}</strong></div><div className="hn-fields">
  <div className="hn-field"><span>绑定主人最后真实微信互动</span><div>{d?.lastInboundAt?time(d.lastInboundAt):'尚无记录'}</div></div>
  <div className="hn-field"><span>24 小时预计到期</span><div>{d?.estimatedWindowExpiresAt?time(d.estimatedWindowExpiresAt):'暂无可估算记录'}</div></div>
  <div className="hn-field"><span>预计剩余</span><div>{status.windowLabel}</div></div>
  {d?.lastSendFailureAt&&<div className="hn-field"><span>最近发送失败</span><div>{time(d.lastSendFailureAt)}</div></div>}
  {d?.lastSendSuccessAt&&<div className="hn-field"><span>最近平台接受发送</span><div>{time(d.lastSendSuccessAt)}</div></div>}
 </div><p className="hn-note">窗口仅按绑定主人的真实微信入站互动估算，不保证平台允许发送。网页消息、自主思考和主动活动不会刷新窗口；平台接受发送不代表手机已读。</p>{status.failureHint&&<Band>{status.failureHint}</Band>}{(d?.sendability==='refresh-needed'||d?.sendability==='failed')&&<Band>请在已绑定微信私聊发送一条消息，再核对后续发送结果。重新读取或检查连接不会刷新互动窗口；未知投递不会自动重发。</Band>}{(!d||d.scope!=='bound-owner')&&<p className="hn-note">当前后端未提供绑定主人的窗口记录，不能根据连接在线或其他用户互动推断可发送。</p>}</section>;
}

function Channels({api,s,busy,onSection}:any){
 const [show,setShow]=useState(false),[pair,setPair]=useState<any>(null),im=s.im??{};
 return <><p className="hn-help">网页与手机共享同一段对话。更换渠道会替换旧绑定，聊天历史继续保留。</p>
  <SettingRow title="手机消息回复" description="接收手机消息，唤醒并回复。"><Check label="" aria-label="手机消息回复" value={s.remote?.replyEnabled} disabled={busy} onChange={(enabled:boolean)=>api.run(()=>api.control({op:'remote-reply',enabled}),'手机回复设置已更新')}/></SettingRow>
  {(s.remote?.channels??[]).map((c:any)=>{const binding=(im.paired??[]).find((item:any)=>item.id===c.id);return <SettingRow key={c.id} title={binding?.platform==='weixin'?'已绑定微信':c.kind} description={c.enabled?'绑定已启用；实际发送状态见日志。':'此绑定已停用。'}><Button disabled={busy} onClick={()=>api.run(()=>api.control({op:'remote-enable',id:c.id,enabled:!c.enabled}))}>{c.enabled?'停用':'启用'}</Button></SettingRow>;})}
  {!(s.remote?.channels??[]).length&&<Empty>尚未绑定手机，先添加渠道账户，再生成配对码。</Empty>}
  <div className="hn-row"><Button onClick={()=>setShow(value=>!value)}>{show?'收起账户配置':'管理渠道账户'}</Button><Button onClick={()=>onSection('delivery')}>查看连接与投递日志</Button></div>
  {show&&<div className="hn-im">{api.im?api.im.render():<Band>渠道账户面板尚未加载，请刷新后重试。</Band>}</div>}<Pairing {...{api,s,busy,pair,setPair}}/>
 </>;
}
function DeliveryLogs({api,s}:any){return <><div className="hn-row hn-between"><p className="hn-help">连接在线与平台接受发送，不代表手机实际收到。未知投递不会自动重发。</p><Button onClick={()=>api.refresh()}>刷新状态</Button></div>{(s.im?.paired??[]).filter((item:any)=>item.enabled&&item.platform==='weixin').map((binding:any)=><BoundWeixinStatus key={binding.id} binding={binding}/>)}<Button onClick={()=>download(readableRecord({im:s.im,remote:s.remote}),"human-delivery-log.json")}>导出日志</Button><DeliveryReview {...{api,s}} ui={nativeUi}/></>;}
function DevelopmentDiagnostics({api,s,busy}:any){const result=useRead(api,{kind:'persona-development'});return <ReadState result={result}>{(data:any)=><ReviewStatus {...{api,s,busy}} ui={nativeUi} runtime={data.runtime} onChanged={()=>api.refresh()}/>}</ReadState>;}
function RuntimeDiagnostics({api,s,busy,onSection}:any){return <div className="hn-runtime-diagnostics"><div className="hn-stats"><div><small>运行模块</small><strong>{s.agentBusy?'正在处理':s.desired==='running'?'在线':'已暂停'}</strong></div><div><small>自主活动</small><strong>{s.run?.activity??(s.autonomy.paused?'已暂停':s.autonomy.settings.enabled?'已开启':'未开启')}</strong></div></div>
 {s.lastError&&<Band>任务需要处理：{nativeUi.errorText(s.lastError)}</Band>}
 {s.autonomy.error&&<Band>{nativeUi.errorText(s.autonomy.error)}</Band>}
 <div className="hn-row"><Button disabled={busy||s.agentBusy||!s.autonomy.settings.enabled} onClick={()=>api.run(()=>api.control({op:s.autonomy.paused?'autonomy-resume':'autonomy-pause'}),s.autonomy.paused?'已恢复自主调度，旧失败任务保留':'已暂停自主活动，聊天仍可用')}>{s.autonomy.paused?'恢复自主活动':'仅暂停自主活动'}</Button><span className="hn-note">旧失败任务不会自动重试。</span></div>
 <Readiness {...{api,s,onSection}} ui={nativeUi} initialOpen/>
 <OptionalSection title="上下文与记忆装配"><ContextStatus {...{api,s,busy}} ui={nativeUi}/></OptionalSection>
 <OptionalSection title="工作观察检查"><WorkResources {...{api,s,busy}} mode="diagnostics"/></OptionalSection>
 <OptionalSection title="经历回顾状态"><DevelopmentDiagnostics {...{api,s,busy}}/></OptionalSection>
 <OptionalSection title="运行恢复"><Recovery {...{api,s}} ui={nativeUi}/></OptionalSection>
 <Button onClick={()=>download(readableRecord(s),"human-runtime-log.json")}>导出日志</Button>
 </div>;}

function Pairing({api,s,busy,pair,setPair}:any){const [channel,setChannel]=useState('');return <details><summary>绑定或更换本人手机渠道</summary><p className="hn-note">先在渠道账户面板登录机器人，再生成一次性配对码。生成新码将替换已有待配对码；配对成功会替换旧渠道。</p><Field label="渠道类型"><Select value={channel} onChange={setChannel} options={[["","选择已登录的渠道类型"],...(s.im?.channels??[]).filter((c:any)=>c.available&&!c.connector).map((c:any)=>[c.id,c.id+' · '+c.bots+' 个账户'])]}/></Field><Button disabled={busy||!channel} onClick={()=>api.run(async()=>{const result=await api.control({op:'im-pair',channel});setPair(result.pair);},'配对码已生成')}>生成本人配对码</Button>{pair&&<Band>请在本人私聊发送 <code>/pair {pair.code}</code><p>到期：{time(pair.expires)} · 只用一次</p></Band>}</details>;}
function Grants({api,s,busy,dirty,linked}:any){
 const {settings,budget,pendingBudgetRequest:request}=s.autonomy,grants=budget?.grants??[];
 const [open,setOpen]=useState(!!request||linked);
 useEffect(()=>{if(request||linked)setOpen(true);},[request?.id,linked]);
 const initial={mode:'once',tokens:0,requests:0,rounds:0,days:1};
 const [draft,setDraft]=useState(initial);
 const fields=[
  {key:'tokens',label:'额外 token',max:20000000,enabled:settings.tokenQuotaEnabled!==false},
  {key:'requests',label:'额外请求次数',max:10000,enabled:settings.requestQuotaEnabled!==false},
  {key:'rounds',label:'额外自主轮次',max:10000,enabled:settings.roundQuotaEnabled===true}
 ] as const;
 const active=fields.filter(field=>field.enabled);
 const patch=(key:string,value:number|string)=>setDraft(previous=>({...previous,[key]:value}));
 const amounts={...draft,days:draft.mode==='daily'?draft.days:1};
 for(const field of fields)if(!field.enabled)amounts[field.key]=0;
 const valid=Number.isSafeInteger(amounts.days)&&amounts.days>=1&&amounts.days<=30&&active.some(({key})=>amounts[key]>0)&&active.every(({key,max})=>Number.isSafeInteger(amounts[key])&&amounts[key]>=0&&amounts[key]<=max);
 const available=settings.quotaEnabled&&active.length>0;
 if(!available&&!grants.length&&!linked&&!request)return null;
 return <details className="hn-advanced hn-optional" open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>额外额度{request?' · 待处理':grants.length?' · 已授权 '+grants.length+' 笔':''}</summary>
  <div className="hn-optional-body">
   {request&&<Band><strong>{request.objective}</strong><p>{request.value}</p><p>预计还需 {num(request.suggestedTokens??0)} token、{request.suggestedRequests??0} 次请求、{request.suggestedRounds??0} 轮。申请有效至 {time(request.expiresAt)}。</p></Band>}
   {dirty?<p className="hn-note">请先保存或放弃自主行为设置的修改，再补充额度。</p>:!available?<p className="hn-note">启用预算并设置至少一项用量上限后，可以临时补充额度。</p>:<>
    <p className="hn-help">批准后立即增加自主活动可用的额度，不改变日常上限和工具权限。</p>
    <div className="hn-fields">
     <Field label="授权周期"><Select value={draft.mode} options={[["once","仅当前周期"],["daily","每日补充"]]} onChange={(value:string)=>patch('mode',value)}/></Field>
     {draft.mode==='daily'&&<Field label="有效天数 · 1–30"><Input type="number" min={1} max={30} step={1} value={draft.days} onChange={(value:number)=>patch('days',value)}/></Field>}
     {active.map(({key,label,max})=><Field key={key} label={label}><Input type="number" min={0} max={max} step={1} placeholder="0" value={draft[key]||''} onChange={(value:number)=>patch(key,value)}/></Field>)}
    </div>
    <Button disabled={busy||!valid} onClick={()=>api.run(async()=>{await api.control({op:'autonomy-grant',...amounts});setDraft(initial);},'额外额度已授权')}>批准这笔补额</Button>
   </>}
   {grants.map((g:any)=><div className="hn-line" key={g.id}><div><strong>{num(g.tokens)} token / {g.requests} 次请求 / {g.rounds??0} 轮</strong><p>{g.mode==='daily'?'每日补充':'当前周期'} · 至 {time(g.expires)}</p></div><Button disabled={busy} onClick={()=>api.run(()=>api.control({op:'autonomy-grant-revoke',grantId:g.id}),'补额已撤销')}>撤销</Button></div>)}
   {!!grants.length&&<p className="hn-note">撤销后保留已发生的用量。</p>}
  </div>
 </details>;
}
function DataRuntime({api,s,busy}:any){
 const [v,setV]=useState(s.management.data),dirty=JSON.stringify(v)!==JSON.stringify(s.management.data),rev=useConfigRevision(s.management.revision,dirty,s.management.data),[deleting,setDeleting]=useState(false),[confirm,setConfirm]=useState('');useDraftGuard(dirty);
 return <><SettingRow title="自动清理普通日志" description="只清理普通事件和审计记录，会话及额度账务继续保留。"><Check label="" aria-label="自动清理普通日志" value={v.logRetentionEnabled} onChange={(enabled:boolean)=>setV((previous:any)=>({...previous,logRetentionEnabled:enabled}))}/></SettingRow>
 <Field label="日志保留 · 天" hint="1–3650 天。"><Input type="number" min={1} max={3650} disabled={!v.logRetentionEnabled} value={v.logRetentionDays} onChange={(days:number)=>setV((previous:any)=>({...previous,logRetentionDays:days}))}/></Field>
 <Save {...{api,s,busy,dirty,revision:rev}} action={()=>api.control({op:'data-save',enabled:v.logRetentionEnabled,days:v.logRetentionDays,expectedRevision:rev})}/>
 <section className="hn-form-section"><h3>导出与备份</h3><p className="hn-help">导出人物、消息、记忆、笔记和配置供查看。不包含密钥，不能直接用于恢复运行库。</p><Button disabled={busy} onClick={()=>api.run(async()=>download(await api.read({kind:'export'}),'human-readable-export.json'),'已导出可读快照')}>导出当前 Human</Button></section>
 <OptionalSection title="离线备份与迁移说明"><p className="hn-help">先保存并退出管理与运行服务。安装包提供 offline-store.mjs，可执行 backup、verify、restore；参数为 --runtime-home、--manager-home、--destination（备份）或 --archive（核验/恢复）。备份使用 AES-GCM 加密，Windows 使用当前账户的 DPAPI，Linux 和 macOS 使用用户主目录中的私有包装密钥，包含配置、会话、控制库和渠道数据，并逐文件核验 SHA-256。恢复需保留原用户密钥、使用原绝对路径且目标目录为空；插件依赖需重新安装。跨机器使用新的安装和可读导出作迁移参考，当前不提供跨机器密钥恢复。</p></OptionalSection>
 <OptionalSection title="费用估算价格"><Usage {...{api,s}} ui={nativeUi} settingsOnly/></OptionalSection>
 <OptionalSection title="危险操作"><div className="hn-danger-zone"><h3>删除当前 Human 的会话</h3><p>将退休当前会话并创建新会话。额度历史继续累计，手机上已经收到的消息无法撤回。</p><Button danger disabled={busy||s.desired!=='paused'||s.agentBusy} onClick={()=>api.run(async()=>{await api.control({op:'session-delete-preview'});setDeleting(true);},'删除预览已准备')}>预览删除范围</Button></div></OptionalSection>
 {deleting&&<Detail title="删除预览 · 需要最终确认" onClose={()=>{setDeleting(false);setConfirm('');}}><JsonDetails value={s.retirement?.preview} label="预览范围与不可撤回部分"/><Field label="输入 删除当前会话 以确认"><Input value={confirm} onChange={setConfirm}/></Field><Button danger disabled={busy||confirm!=='删除当前会话'} onClick={()=>api.run(async()=>{const p=s.retirement?.preview;if(!p)throw new Error('DELETE_PREVIEW_EXPIRED');await api.control({op:'session-delete-confirm',requestId:crypto.randomUUID(),id:s.sessionId,token:p.token,confirmation:confirm});setDeleting(false);},'当前会话已受管退休')}>确认删除并创建新会话</Button></Detail>}
 </>;
}

function Settings({api,s,busy,formVersion,kind='settings',active,onSelect,onSection}:any){
 const [resetVersion,setResetVersion]=useState(0),sections=kind==='tasks'?taskSections:kind==='resources'?resourceSections:settingsSections;
 const components:any={update:HumanUpdate,overview:TaskBoard,attention:CharacterBoard,self:CharacterBoard,reflections:CharacterBoard,persona:Persona,goals:Goals,capability:CapabilitySettings,skills:Skills,model:Models,autonomy:Autonomy,memory:MemoryConfiguration,channel:Channels,tasks:Schedules,data:DataRuntime,memories:Memories,work:WorkResources,topics:Topics,growth:Growth,organization:Organization},Body=components[active]??Persona;
 return <SectionWorkspace kind={kind==='tasks'?'任务':kind==='resources'?'资料':'设置'} sections={sections} active={active} onSelect={onSelect} onReset={()=>setResetVersion(n=>n+1)}><Body key={active+':'+s.sessionId+':'+resetVersion} {...{api,s,busy,onSection}} embedded initialSection={active==='attention'?'items':active} ui={nativeUi}/></SectionWorkspace>;
}

Object.assign(messages,{'goal-evidence-invalid':'用于验收的笔记或报告已失效，目标暂不能完成。请补充有效依据后明确重试。','goal-task-failed':'关联目标步骤失败，等待明确处理。','goal-expired':'目标已超过有效期。','selection-wait':'本轮选择等待，没有继续执行。','insufficient-source-evidence':'可用来源证据不足。',INVALID_TASK_OUTPUT:'模型输出未通过任务格式或证据检查。',REPEATED_SOCIAL_TOPIC:'该话题与近期交流重复，本轮未继续发送。',SEARCH_RESULTS_OFF_TOPIC:'搜索结果与研究问题不够相关。',UNSUPPORTED_OWNER_ATTRIBUTION:'结果包含缺少证据的主人信息，已阻止保存。',DSH_SESSION_NOT_FOUND:'未找到允许读取的DSH会话。',HUMAN_SESSION_TARGET_FORBIDDEN:'不能把当前Human主会话作为外部读取目标。',CAPABILITY_BRIDGE_FAILED:'宿主能力连接未能完成。'});
Object.assign(messages,{STALE_GOAL:'目标已变化，请刷新后操作。',GOAL_BACKOFF:'该目标仍在失败冷却期，请到期后明确重试。',GOAL_SOURCE_INVALID:'目标依据已失效，请重新建立目标。',INVALID_GOAL:'请检查目标内容、到期时间和步骤。',INVALID_GOAL_MILESTONE:'步骤需要明确研究问题；指定来源需来自现有学习来源。',GOAL_DIRECTION_CHANGED:'本次方向偏离目标步骤，已停止此任务。',GOAL_RETRY_REQUIRED:'失败步骤需要明确授权重试，旧任务不会恢复。',GOAL_NOT_RETRYABLE:'该目标当前不能重试，请检查来源与状态。',GOAL_TASK_RETRY_REQUIRED:'该任务属于目标步骤，请到目标管理明确重试或补证。',INVALID_TASK_BOARD_QUERY:'任务筛选无效，请检查关键词长度、时间范围和分页参数。'});
Object.assign(messages,{STALE_BOARD_ITEM:'事项已被更新，当前草稿保留。请刷新看板并核对最新版本后重新编辑。',STALE_CHARACTER_BOARD:'人物看板已变化，请刷新后核对当前关注。',STALE_BOARD_REFLECTION:'反思记录已变化，请刷新后核对是否已经采纳。',BOARD_ITEM_NOT_FOUND:'关联事项已不可用，请刷新人物看板后核对。',BOARD_REFLECTION_NOT_FOUND:'未找到这条反思记录，请刷新后核对。',INVALID_BOARD_ITEM:'请检查事项名称、类别、重要程度及时间字段。',INVALID_BOARD_TRANSITION:'该事项当前不能切换至此状态，请刷新后核对。',BOARD_ITEM_CLOSED:'这项事项已经结束；如需继续关注，请明确重新打开。',BOARD_REFLECTION_NOT_APPLICABLE:'这条建议当前不能采纳，可能已处理或关联事项已变化。',BOARD_ITEM_LIMIT_REACHED:'事项数量已达到当前上限，请先整理已有事项。'});
Object.assign(messages,{SOURCE_ADDRESS_NOT_PUBLIC:'目标域名解析到非公网地址，访问已停止；请核对代理或 DNS 设置。',SOURCE_DNS_FAILED:'公开网页的域名解析失败，请检查网络后再明确重试。',SOURCE_DNS_TIMEOUT:'公开域名安全解析超时，任务已保留。',SOURCE_DNS_RESPONSE_INVALID:'公开域名解析结果未通过校验，访问已停止。',REFLECTION_EVIDENCE_CHANGED:'关联笔记或来源已经变化，旧建议不能直接采纳。请先重新核对，也可选择不采用。',STALE_MATTER:'事项已被更新，草稿仍保留。请刷新看板并核对最新版本后重新编辑。',STALE_ATTENTION:'当前关注已变化，请刷新看板后重新选择。',STALE_REFLECTION_REVIEW:'反思的处理状态已变化，请刷新后核对是否已处理。',MATTER_NOT_FOUND:'未找到关联事项，请刷新人物看板后核对。',INVALID_MATTER:'请检查事项名称、类别、内容长度、重要程度及时间。',INVALID_MATTER_TRANSITION:'这项事项当前不能切换至所选状态，请刷新后核对。',INVALID_MATTER_ACTION:'事项状态调整无效，请刷新后重新选择。',MATTER_CLOSED:'事项已结束；如需继续，请先明确重新打开。',MATTER_ATTENTION_CONTRACT_REQUIRED:'加入关注前，请填写为什么关注、预期结果、停止条件，并核对关联依据是否仍有效。',MATTER_LIMIT:'待处理事项已达到上限，请先整理并完成或放下已有事项。',REFLECTION_NOT_FOUND:'未找到这条反思记录，请刷新看板后核对。',REFLECTION_ALREADY_REVIEWED:'这条反思已经处理，请刷新查看结果。',REFLECTION_MATTER_MISMATCH:'反思与事项的关联已变化，请刷新后核对。',INVALID_REFLECTION_REVIEW:'反思处理请求无效，请刷新后重新选择。',INVALID_REFLECTION_SUGGESTION:'这条反思建议不能直接应用，请手动检查事项。',ATTENTION_TASK_BUSY:'当前关注有关联任务正在处理。若需停止，请暂放该事项；清除关注不会中止任务。',ATTENTION_FOCUS_BUSY:'另一个关注事项仍在当前执行段内，请等待完成或明确暂放。',ATTENTION_GATE_CLOSED:'当前需要等待主人输入、暂停状态、预算或既有任务处理完成；请核对注意力等待原因。',MATTER_NOT_ATTENTION_READY:'事项尚未准备好。请先填写关注依据与停止条件，再加入关注。',MATTER_NOT_ATTENTION_ELIGIBLE:'这项事项暂未到可选择的时机，请核对检查时间、冷却期与反思状态。',OWNER_MATTER_CLOSURE_REQUIRES_OWNER:'主人创建的事项需要由主人明确完成或放下。',OWNER_MATTER_REVISION_REQUIRES_OWNER:'主人创建的事项需要由主人在人物看板修改。',MATTER_LINK_NOT_FOUND:'未找到关联记录，请核对任务、目标或证据编号。',INVALID_MATTER_LINK:'关联记录无效，请核对记录类型和编号。',REQUEST_ID_CONFLICT:'这次请求与已有记录不一致，请刷新核对实际结果后重新操作。','owner-priority':'优先处理主人输入','driver-paused':'全部处理已暂停','autonomy-paused':'自主已暂停','autonomy-error':'自主执行异常，需要处理','budget-wait':'等待预算或授权','task-running':'已有任务正在处理','evidence-or-contract-unavailable':'关注条件或关联依据不足','cooldown':'尚在关注冷却期','review-not-due':'尚未到检查时间','reflection-review-required':'等待确认结果反思'});
Object.assign(messages,{STALE_CAPABILITY_CONFIGURATION:'连接设置已变化，请核对最新版本后重新编辑。',INVALID_CAPABILITY_CONFIGURATION:'连接配置无效，请检查 MCP 服务、会话 ID 和授权范围。',CAPABILITY_UNAVAILABLE:'此能力尚未启用或连接不可用，请检查“工具连接”。',CAPABILITY_SCOPE_DENIED:'当前目标不在允许范围内，请先核对连接设置。',INVALID_TOOL_INPUT:'工具参数无效，请按字段提示填写。',STALE_TOOL_JOB:'任务已变化，请刷新预览后重试。',TOOL_APPROVAL_EXPIRED:'本次操作批准已到期，请查看最新任务状态。',TOOL_APPROVAL_REQUIRED:'这项写操作需要先预览并批准这一笔。',TOOL_RESULT_UNKNOWN:'操作结果未确认，请人工核对目标；不会自动重试。'});
Object.assign(messages,{INVALID_CAPABILITY_SETTINGS:'连接配置无效，请核对 MCP 服务和 DSH 会话的读写授权范围。',INVALID_CAPABILITY_INPUT:'工具参数无效，请核对目标 ID 及字段范围。',CAPABILITY_BRIDGE_UNAVAILABLE:'宿主连接尚未可用，请核对管理服务与 DSH 插件状态。',CAPABILITY_BRIDGE_DISCONNECTED:'宿主连接已断开，请查看任务回执，外部写操作不要直接重试。',CAPABILITY_BRIDGE_TIMEOUT:'宿主操作等待超时，请核对目标处实际结果。',CAPABILITY_NOT_FOUND:'未找到此能力，请刷新工具列表。',MCP_NOT_CONNECTED:'只读 MCP 尚未连接，请核对工具连接设置。',MCP_REQUEST_TIMEOUT:'MCP 读取超时，本次没有取得完整结果。',MCP_PROCESS_EXITED:'只读 MCP 服务已退出，请查看运行诊断。',MCP_TOOL_RESULT_TOO_LARGE:'MCP 返回结果超过本次上限，请缩小读取范围。'});
Object.assign(messages,{STALE_CAPABILITY_SETTINGS:'连接设置已被其他页面修改，请核对最新版本后重新编辑。',CAPABILITY_DISABLED:'此能力尚未启用或当前连接不可用，请检查“工具连接”。',CAPABILITY_NOT_APPROVABLE:'此任务当前不能批准，请刷新查看状态。',CAPABILITY_PREVIEW_MISMATCH:'任务预览摘要不一致，请刷新并重新核对完整预览。',CAPABILITY_POLICY_CHANGED:'连接范围或能力定义已变化，这份预览不能继续批准。',CAPABILITY_APPROVAL_EXPIRED:'本次操作授权或任务预览已到期，请核对最新任务状态。',CAPABILITY_APPROVAL_INVALID:'未取得这笔操作的有效批准，请查看任务预览与授权状态。',CAPABILITY_DEFINITION_CHANGED:'工具定义已变化，旧任务已停止，请核对最新能力说明。',CAPABILITY_RESULT_TOO_LARGE:'结果超过本次读取上限，请缩小查询范围。',CAPABILITY_INPUT_TOO_LARGE:'输入参数过大，请缩短内容或减少项目。',INVALID_CAPABILITY_PREVIEW:'未取得完整操作预览，不能执行写操作。',CAPABILITY_OUTCOME_UNKNOWN:'操作可能已经发生，但未取得确定回执。请人工核对目标，不要直接重试。',TOOL_QUEUE_FULL:'工具任务队列已满，请先处理已有任务。',TOOL_JOB_NOT_FOUND:'未找到这条工具任务，请刷新任务列表。'});
Object.assign(messages,{SETUP_REQUIRED:'请先完成首次设置。',SETUP_ALREADY_COMPLETE:'这个 Human 已完成初始化，请返回现有会话。',SETUP_IN_PROGRESS:'首次设置正在进行，请等待当前操作完成。',SETUP_PENDING:'本次初始化进度已保存，请继续完成。',STALE_SETUP:'设置或模型列表已更新，请重新检查并核对最新选项。',INVALID_SETUP:'请检查模型、人物和额度选择。',INVALID_SETUP_CONFIGURATION:'首次设置包含无效字段，请重新检查选项。',INVALID_SETUP_REQUEST:'首次设置请求无效，请刷新后重试。',SETUP_EXISTING_SESSION:'已检测到原有会话，请保留现有配置并从运行恢复入口处理。',SETUP_MODEL_UNAVAILABLE:'所选模型当前不可用，请检查 DSH 中的模型与凭据设置。',SETUP_MODEL_NOT_AVAILABLE:'所选模型当前不可用，请检查 DSH 中的模型与凭据设置。',MODEL_CREDENTIAL_REFERENCE_MISSING:'该模型缺少凭据引用，请先在 DSH 中补全配置。',MODEL_CREDENTIAL_MISSING:'该模型尚未取得可用凭据，请在 DSH 中补全后重新检查。',MODEL_ROUTE_REQUIRES_SETUP:'请先在 DSH 中配置当前支持的模型路由。',UNSUPPORTED_DSH_VERSION:'当前 DSH 宿主版本不在支持范围。请在首次设置的环境检查中核对版本。',UNSUPPORTED_KEY_PLATFORM:'此系统缺少受支持的本地密钥保护方式。',UNSUPPORTED_NODE_VERSION:'当前插件需要 Node.js 24 或以上。',RUNTIME_PORT_ALREADY_IN_USE:'内部运行端口被占用，请重新检查后继续。',WORKER_START_TIMEOUT:'后台启动超时，已保留本次设置，请核对运行环境后重试。'});
Object.assign(messages,{SETUP_INTERRUPTED:'上次首次设置被中断，已保留原会话与进度，请继续完成。',SETUP_RESET_DENIED:'当前已保存会话或运行数据，请继续原来的初始化，不可重新选择。',SETUP_REQUEST_CONFLICT:'这次初始化已有保存的选择，请继续原来的设置，不要替换初始化请求。',SETUP_SESSION_CHANGED:'初始化会话已变化，请重新载入并检查现有会话。',SETUP_RUNTIME_NOT_READY:'运行模块尚未准备完成，请重新检查后继续。',SETUP_PAUSE_REQUIRED:'请先暂停当前运行任务，再继续首次设置。',SETUP_STATE_INVALID:'本机首次设置记录需要处理，请查看运行诊断后再继续。',INVALID_SETUP_TIMEZONE:'请填写有效时区，例如 Asia/Shanghai 或 UTC。',SETUP_ENVIRONMENT_UNSUPPORTED:'当前运行环境不受支持，请核对操作系统、Node.js 和 DSH 版本。',SOURCE_PROFILE_NOT_FOUND:'未找到当前 DSH 配置，请核对宿主 profile 后重新检查。',SOURCE_MODEL_CONFIGURATION_INVALID:'当前 DSH 模型配置无法读取，请在 DSH 中修正后重新检查。',SOURCE_CREDENTIALS_INVALID:'当前 DSH 凭据配置无法读取，请在 DSH 中修正后重新检查。'});
Object.assign(messages,{SETUP_RESET_NOT_ALLOWED:'当前已保存会话或运行数据，请继续原来的初始化，不可重新选择。',SETUP_SESSION_MISSING:'原会话标识文件缺失，已阻止创建新会话。请检查数据或恢复备份。',SETUP_SESSION_INVALID:'原会话标识无法读取，请检查运行诊断或恢复备份。',MODEL_SELECTION_MISSING:'无法恢复原模型选择，请补全已有高级配置后重启。',SETUP_STATE_WRITE_FAILED:'首次设置记录无法写入，请检查数据目录权限与磁盘空间后重试。'});
const nativeUi={OptionalSection,SavedImage,RecordContent,Button,Field,Input,Text,Select,Check,Band,Empty,ReadState,useRead,Detail,TaskDetail,ActionDetail,JsonDetails,download,json,time,num,formatTime:(n:number,part?:string)=>n?new Date(n).toLocaleString('zh-CN',part==='time'?{hour:'2-digit',minute:'2-digit',hour12:false}:part==='date'?{month:'numeric',day:'numeric'}:{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'—',errorText:(code:string)=>messages[code]??code};
function PanelContent({api,useHuman,initialView='chat',renderSlot,pageSlot}:any){
 const {state:liveState,error,transportError,busy:requestBusy,notice,formVersion}=useHuman((value:any)=>value),navigation=useDraftNavigation(),lastGood=useRef<any>(null);
 if(liveState?.retiring||liveState?.setup?.required)lastGood.current=null;
 else if(liveState?.management)lastGood.current=liveState;
 const s=liveState?.retiring?null:liveState?.management?liveState:lastGood.current,disconnected=!!transportError||(!liveState?.management&&!!s),busy=requestBusy||disconnected;
 const normalize=(view:string)=>['brain','activity','events'].includes(view)?'logs':view==='board'?'tasks':view;

 useLocationHistory();

 const [view,setView]=useLocationValue('humanView',normalize(initialView),['chat','tasks','resources','logs','statistics','settings','extensions']),[activityMode,setActivityMode]=useLocationValue('humanLog',initialView==='activity'?'events':'brain',['brain','events','runtime','delivery']),[setting,setSetting]=useLocationValue('humanSetting','persona',settingsSections.map(x=>x.id)),[resource,setResource]=useLocationValue('humanResource','memories',resourceSections.map(x=>x.id)),[task,setTask]=useLocationValue('humanTask',initialView==='board'?'attention':'overview',taskSections.map(x=>x.id));
 useEffect(()=>{if(view!=='chat')return api.retainDetails();},[api,view]);
 useEffect(()=>{const url=new URL(window.location.href),p=url.searchParams,section=p.get('humanSetting'),tool=p.get('humanToolTab');let changed=false;
  if(['tools','actions'].includes(p.get('humanTask')??'')){p.set('humanTask','overview');changed=true;}
  if(p.get('humanView')==='tasks'&&['self','reflections','permission'].includes(p.get('humanTask')??'')){const old=p.get('humanTask')!;p.set('humanView',old==='permission'?'settings':'resources');p.set(old==='permission'?'humanSetting':'humanResource',old);p.delete('humanTask');changed=true;}
  if(p.get('humanSetting')==='permission'){p.set('humanSetting','autonomy');p.set('humanBudget','grants');changed=true;}
  if(section==='capability'&&['extensions','skills'].includes(tool??'')){p.set('humanSetting',tool!);changed=true;}
  if(section==='memory'&&p.get('humanMemoryTab')==='sources'){p.set('humanSetting','learning');changed=true;}
  if(p.get('humanSetting')==='extensions'||p.get('humanSetting')==='learning'||p.get('humanResource')==='notes'){p.set('humanView','extensions');if(p.get('humanSetting')==='learning'||p.get('humanResource')==='notes')p.set('humanPlugin','dsh-human-learning');p.delete('humanSetting');p.delete('humanResource');changed=true;}
  if(p.has('humanToolTab')||p.has('humanMemoryTab')){p.delete('humanToolTab');p.delete('humanMemoryTab');changed=true;}
  if(changed){window.history.replaceState(window.history.state,'',url);window.dispatchEvent(new Event('human-location'));}
 },[]);
 const changeView=(next:string)=>{if(next!==view)navigation.navigate(()=>setView(next));};
 const goSection=(next:string)=>navigation.navigate(()=>{
  if(['extensions','learning','notes'].includes(next)){setView('extensions');return;}
  if(next==='statistics'){setView('statistics');return;}
  if(['context','diagnostics','runtime','delivery','events','brain'].includes(next)){setActivityMode(next==='context'||next==='diagnostics'?'runtime':next);setView('logs');return;}
  if(resourceSections.some(item=>item.id===next)){setResource(next);setView('resources');return;}
  if(taskSections.some(item=>item.id===next)){setTask(next);setView('tasks');return;}
  setSetting(settingsSections.some(item=>item.id===next)||next==='skills'?next:'persona');setView('settings');
 });
 if(liveState?.setup&&(liveState.setup.required||['welcome','creating','failed'].includes(liveState.setup.phase)))return <div className="human-native"><style>{css+noviceCss+managementCss}</style><Onboarding api={api} s={liveState} busy={requestBusy} ui={nativeUi} error={error} transportError={transportError}/></div>;
 if(!s?.management){const unavailable=liveState??s,code=unavailable?.setup?.error??unavailable?.manager?.error;return <div className="human-native"><style>{css+noviceCss+managementCss}</style><div className="hn-content"><h2>Human</h2><Band>{error||transportError||(code?nativeUi.errorText(code):'正在连接运行服务，请稍候…')}</Band>{unavailable?.setup?.environment?.issues?.map((issue:any)=><p key={issue.code}>{issue.message}</p>)}<Recovery api={api} s={unavailable} ui={nativeUi}/><HumanUpdate api={api} ui={nativeUi}/>{unavailable?.setup&&!unavailable.setup.required&&<Extensions api={api} ui={{...nativeUi,OptionalSection}}/>}</div></div>;}
 const running=s.desired==='running',status=disconnected?'连接中断':s.run?.text??(running?'聊天在线':'聊天处理已暂停');
 return <div className="human-native"><style>{css+noviceCss+managementCss}</style><header className="hn-header"><div className="hn-identity"><span className="hn-avatar" style={{width:40,height:40}}><HumanAvatar/></span><div><div className="hn-identity-title"><h1>{s.management.profile.name}</h1><button type="button" className={'hn-live-state'+(running?'':' hn-paused-state')} onClick={()=>goSection('runtime')} title="查看运行状态与诊断"><i/>{status}</button></div><p>网页与手机共享同一会话</p></div></div><WorkspaceTabs active={view} onChange={changeView}/><Button disabled={busy||s.status==='unavailable'} title={running?'暂停后台任务与消息处理；新消息会保留排队':'恢复原有运行方式，不自动重试失败任务'} onClick={()=>api.run(()=>api.control(running?{op:'pause'}:{op:'start',expectedEpoch:s.cancelEpoch}),running?'已暂停全部处理，新消息会保留排队':'已恢复 Human')}>{running?'暂停全部':'恢复运行'}</Button></header>
 <ModelAlerts s={s} onSection={goSection}/>
 {(error||transportError)&&<div className="hn-notice hn-error" role="alert">{error||transportError}{!transportError&&<button onClick={()=>api.publish({error:''})} aria-label="关闭错误提示">×</button>}</div>}
 {disconnected&&<details className="hn-offline-panel" open><summary>服务连接中断，当前草稿已保留。恢复前不能提交修改。</summary><Recovery api={api} s={liveState} ui={nativeUi}/></details>}
 {notice&&<div className="hn-notice" role="status">{notice}<button onClick={()=>api.publish({notice:''})} aria-label="关闭成功提示">×</button></div>}
 {view!=='chat'&&s.lightweight?<div className="hn-scroll" role="status">正在读取此页详情…</div>:view==='extensions'?<ExtensionPages api={api} s={s} ui={nativeUi} renderSlot={renderSlot} pageSlot={pageSlot}/>:view==='chat'?<Chat {...{api,s,busy}}/>:view==='board'?<div className="hn-scroll"><CharacterBoard {...{api,s,busy}} ui={nativeUi} onSection={goSection}/></div>:view==='statistics'?<div className="hn-scroll"><UsageStatistics {...{api,s,busy}} ui={nativeUi}/></div>:view==='logs'?<div className="hn-scroll"><ActivityPage {...{api,s}} ui={nativeUi} initialMode={activityMode} onModeChange={setActivityMode} renderRuntime={()=> <RuntimeDiagnostics {...{api,s,busy}} onSection={goSection}/>} renderDelivery={()=> <DeliveryLogs {...{api,s}}/>}/></div>:<Settings {...{api,s,busy,formVersion}} kind={view} active={view==='tasks'?task:view==='resources'?resource:setting} onSelect={(next:string)=>{if(next===(view==='tasks'?task:view==='resources'?resource:setting))return;navigation.navigate(()=>view==='tasks'?setTask(next):view==='resources'?setResource(next):setSetting(next));}} onSection={goSection}/>}<DraftPrompt ui={nativeUi}/></div>;
}
Object.assign(messages,{
 MODEL_CREDENTIAL_REFERENCE_MISSING:'该模型缺少兼容的凭据引用，请先在 DSH 模型设置中补全配置。',
 MODEL_CREDENTIAL_MISSING:'该模型尚未取得可用凭据，请在 DSH 模型设置中补全 API 密钥后重新检查。',
 MODEL_ROUTE_REQUIRES_SETUP:'请先在 DSH 模型设置中配置原生 DeepSeek API 或兼容的第三方模型，再重新检查。',
 SOURCE_NATIVE_MODEL_CONFIGURATION_INVALID:'DSH 原生 DeepSeek API Key 配置无效或包含不支持的字段，请在 DSH 模型设置中修正后重新检查。',
 SOURCE_NATIVE_ADAPTER_UNSUPPORTED:'当前 DSH 原生 DeepSeek 适配器不兼容，请在宿主中核对模型配置与插件版本后重新检查。',
 SOURCE_MODEL_ROUTE_CONFLICT:'第三方提供商 ID 与原生 DeepSeek 的 deepseek-official 冲突，请在 DSH 中为第三方提供商换用其他 ID 后重新检查。',
 MISSING_CREDENTIAL:'模型尚未取得 API 凭据，请在 DSH 模型设置中补全并保存，Human 会自动同步。',
 INVALID_CREDENTIAL:'模型 API 凭据无效，请在 DSH 模型设置中更新并保存，Human 会自动同步。',
 UNSUPPORTED_REASONING_EFFORT:'当前模型不支持所选思考强度，请在 DSH 模型设置中调整并保存，Human 会自动同步。',
 MODEL_REASONING_EFFORT_UNSUPPORTED:'当前模型路线不支持已选思考强度，请暂停后在“模型与对话”选择共同支持的值或供应商默认。原生 DeepSeek 不支持 medium，不会自动转换。',
});

function Panel(props:any){return <DraftProvider ui={nativeUi}><PanelContent {...props}/></DraftProvider>;}

Object.assign(messages,{
  DSH_SESSION_CREATE_UNAVAILABLE:'当前 DSH 宿主缺少本次创建所需的会话接口，请检查宿主版本。',
  DSH_SESSION_CREATE_INTERRUPTED:'创建流程已中断，请在 DSH 中核对会话和首条任务的状态。',
  DSH_SESSION_TITLE_UNCONFIRMED:'DSH 尚未确认保存会话标题。',
  DSH_SESSION_TASK_UNCONFIRMED:'DSH 尚未确认接收首条任务。',
});

export function apply(ctx:any){
  const api=new HumanClient(ctx);
  ctx.effect(()=>()=>api.dispose(),'Human native client model');
  ctx.inject(['uiWorkspace'],(scope:any)=>{
    api.openWorkSession=(sessionId:string)=>scope.uiWorkspace.openSession(sessionId);
    api.publish({});
    scope.effect(()=>()=>{api.openWorkSession=undefined;api.publish({});});
  });
  ctx.inject(['dshImClient'],(scope:any)=>{api.im=scope.dshImClient;const was=api.im.settingsVisible();api.im.setSettingsVisible(false);scope.effect(()=>()=>{api.im?.setSettingsVisible(was);api.im=null;});});
  const register=(key:string,fn:()=>any)=>ctx.slots.inject(key,fn);
  register('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:PANEL,order:11,label:'Human'},()=> <HumanSidebar api={api}/>));
  register('main',()=>{const one=ctx.slots.register({name:'main',key:PANEL,children:{'human.pages':{kind:'keyed',scope:'root'}},inject:()=>({api,pageSlot:'human.pages',initialView:'chat',hooks:{human:api}})},Panel),two=ctx.slots.register({name:'main',key:EVENTS,children:{'human.event-pages':{kind:'keyed',scope:'root'}},inject:()=>({api,pageSlot:'human.event-pages',initialView:'activity',hooks:{human:api}})},Panel),three=ctx.slots.register({name:'main',key:TIMELINE,children:{'human.timeline-pages':{kind:'keyed',scope:'root'}},inject:()=>({api,pageSlot:'human.timeline-pages',initialView:'brain',hooks:{human:api}})},Panel);if(new URLSearchParams(location.search).get('human')==='1')queueMicrotask(()=>ctx.layout.selectPanel(PANEL));return ()=>{three();two();one();};});
}


Object.assign(messages,{INVALID_GOAL_ACCEPTANCE:'请检查目标验收条件和数量范围。',INVALID_GOAL_VALUE:'请填写明确的预期价值。',GOAL_REVISION_LIMIT:'该目标已达到计划修订次数上限。',GOAL_PLAN_BUSY:'请先暂停目标并等待当前步骤结束。',INVALID_GOAL_REVIEW:'请检查验收决定与说明。',GOAL_NOT_REVIEWABLE:'当前目标尚未到主人验收阶段。',GOAL_ACCEPTANCE_UNMET:'验收条件尚未满足，请查看缺项并补证。',GOAL_GAP_REQUIRES_OWNER_SOURCE:'研究问题需要当前会话的真实主人原话依据。',TOOL_QUEUE_FULL:'网页工具队列已满，请先处理现有任务。',TOOL_JOB_NOT_CANCELLABLE:'该任务已在执行或结束，请刷新。',STALE_TOOL_JOB:'任务已变化，请刷新后操作。',INVALID_TOOL_REQUEST:'请检查工具类型和请求。',INVALID_TOOL_INPUT:'工具参数不符合要求，请查看该操作的具体原因。',OFFLINE_STORE_LOCKED:'数据正在离线备份或恢复，暂时不能启动服务。',RUNNING_STORE_LOCKED:'该运行目录已由另一个服务持有，请检查进程。','goal-acceptance-unmet':'目标仍缺验收证据','goal-owner-review-required':'等待主人验收成果','goal-owner-review-rejected':'主人要求继续完善成果','goal-plan-revised':'目标计划已修订'});

Object.assign(messages,{GOAL_CANCELLED:'该目标已取消，未完成的步骤已停止。','goal-cancelled':'该目标已取消，未完成的步骤已停止。'});

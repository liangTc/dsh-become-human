import React,{useEffect,useRef,useState} from 'react';

const labels:Record<string,string>={proposed:'等待批准','changes-requested':'等待按反馈修订',pending:'等待批准',approved:'已批准，等待开发',developing:'正在开发',creating:'正在准备开发会话',checking:'正在核验',verifying:'正在核验',installing:'宿主正在安装',completed:'业务和重启验证通过','installed-pending-verification':'已安装，待业务验证',rejected:'已拒绝',failed:'未完成','needs-verification':'需要核验',unknown:'结果待确认',interrupted:'已中断',cancelled:'已取消'};
const errors:Record<string,string>={
  DEVELOPMENT_SAMPLE_INVALID:'样例须为合成数据，请核对工具名和 JSON，移除密钥、路径和网址。',
  DEVELOPMENT_SAMPLE_NOT_REGISTERED:'未找到批准样例所需的工具，无法验证本次交付。',
  DEVELOPMENT_SAMPLE_UNSAFE:'工具不满足本地只读条件，未执行验收样例。',
  DEVELOPMENT_SAMPLE_FAILED:'业务样例未执行成功，请核对输入约束、输出和工具配置。',
  DEVELOPMENT_SAMPLE_MISMATCH:'实际业务结果与批准样例不一致。',
  DEVELOPMENT_SAMPLE_CHANGED:'验证过程中工具定义或权限有变化，结果无效。',
  DEVELOPMENT_RESTART_FAILED:'未能确认后台已重启并保留原会话。',
  DEVELOPMENT_RESTART_CHANGED:'重启后工具定义发生变化，本次验证未通过。',
  DEVELOPMENT_CAPABILITIES_CHANGED:'可复用的插件已经变化，请重新核对开发需求。',
  STALE_SESSION:'人物会话已变化，请重新打开此页。',
  SESSION_RETIRING:'人物正在退役，已暂停推进本次开发。',
  REQUEST_ID_CONFLICT:'此请求的内容与已有记录不同，请刷新并核对原请求。',
  DEVELOPMENT_APPROVAL_REQUIRED:'需求或审批内容可能已变化，请重新查看并确认开发范围和安装许可。',
  DEVELOPMENT_STATE_CHANGED:'开发请求状态已变化，请刷新后查看。',
  DEVELOPMENT_REVISION_STALE:'需求版本或反馈已变化，请重新查看后操作。',
  DEVELOPMENT_REVISION_LIMIT:'本提案的反馈轮次已达到上限，请先核对和处理现有请求。',
  DEVELOPMENT_SOURCE_STALE:'原需求已撤回、修正或不可用，旧批准不能继续使用。',
  DEVELOPMENT_SOURCE_NOT_VISIBLE:'无法将需求关联到本轮可见的主人原话，请先明确原始需求。',
  DEVELOPMENT_SOURCE_INVALID:'原需求来源无法核验，请重新核对。',
  DEVELOPMENT_SOURCE_UNAVAILABLE:'暂时无法核验原需求来源。',
  DEVELOPMENT_REQUIREMENT_TOO_LARGE:'完整需求超过可保留的大小限制，请拆分需求后重新提出；系统未截断原文。',
  DEVELOPMENT_CONFORMANCE_REQUIRED:'尚缺真实 Human 注册合同的通过回执，暂未安装。',
  DEVELOPMENT_VERIFIER_CHANGED:'审批后验证器版本发生变化，需要重新核对批准内容。',
  DEVELOPMENT_VERIFIER_HASH_MISMATCH:'验证器内容与本次批准摘要不一致，已停止核验。',
  DEVELOPMENT_CONFORMANCE_FAILED:'插件未通过真实 Human 注册合同验证，暂未安装。',
  DEVELOPMENT_PACKAGE_ENTRY_INVALID:'插件运行入口无效。',
  DEVELOPMENT_PACKAGE_ENTRY_UNSUPPORTED:'插件运行入口格式不受支持。',
  DEVELOPMENT_PACKAGE_ENTRY_MISSING:'插件包缺少运行入口。',
  DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE:'插件引用了安装包外的模块，请将所需文件打包后重新验证。',
  DEVELOPMENT_PACKAGE_PATCH_INVALID:'插件配置补丁无效。',
  DEVELOPMENT_PACKAGE_PATCH_UNSUPPORTED:'插件配置补丁格式不受支持。',
  DEVELOPMENT_PLUGIN_ENTRY_INVALID:'插件入口不符合 Human 合同。',
  DEVELOPMENT_PLUGIN_ENTRY_UNSUPPORTED:'插件使用了本次开发不支持的 default 或 Config 入口，请改为具名 apply 和 inject 导出。',
  DEVELOPMENT_PLUGIN_INJECT_UNSUPPORTED:'插件请求了本次开发不支持的注入服务。',
  DEVELOPMENT_PLUGIN_CLEANUP_REQUIRED:'插件缺少注册资源的清理逻辑。',
  DEVELOPMENT_PLUGIN_OWNER_MISMATCH:'插件注册的所属包与批准内容不一致。',
  DEVELOPMENT_PLUGIN_DISPOSE_FAILED:'插件资源清理未通过验证。',
  DEVELOPMENT_PLUGIN_SURFACE_UNSUPPORTED:'插件声明了本次开发不支持的扩展接口。',
  DEVELOPMENT_INPUT_INVALID:'开发需求填写不完整或超出长度限制，请核对需求、预期结果和范围。',
  DEVELOPMENT_PACKAGE_INVALID:'插件包名无效或属于宿主保留名称，请调整开发请求。',
  DEVELOPMENT_NOT_FOUND:'未找到此人物的开发请求，请刷新后查看。',
  DEVELOPMENT_CAPACITY_REACHED:'开发记录已达到容量限制，暂不能添加新请求。',
  DEVELOPMENT_PACKAGE_REQUEST_EXISTS:'同名插件已有待处理的开发请求，请先核对原请求。',
  DEVELOPMENT_CLOSED:'能力开发服务已关闭，请检查宿主运行状态。',
  DEVELOPMENT_PAUSED:'宿主正在更新或关闭，开发进度已保留，暂不继续执行。',
  DEVELOPMENT_RUNTIME_UNAVAILABLE:'Human 后台暂时不可用，开发进度已保留，等待后台恢复。',
  DEVELOPMENT_CREATE_UNKNOWN:'开发会话创建结果待确认；系统不会自动创建第二个会话，请核对宿主记录。',
  DEVELOPMENT_TEST_REQUIRED:'未找到可运行的插件测试。请在原开发会话中检查测试文件和批准的验证命令。',
  DEVELOPMENT_TEST_FAILED:'验证进程未成功结束。请在原开发会话中核对注册和测试输出，修正后重新验证。',
  DEVELOPMENT_TEST_CASE_FAILED:'插件测试未通过，暂未安装。在原开发会话中查看 .human-test.tap 里的首个 not ok，对照需求核对实现和测试预期。',
  DEVELOPMENT_TEST_EVIDENCE_INVALID:'未取得有效的测试结果。请在原开发会话中检查 .human-test.tap，确认有用例执行且通过。',
  DEVELOPMENT_VERIFICATION_FAILED:'宿主已执行验证命令，但命令未成功。请检查原开发会话的工具输出，暂未安装。',
  DEVELOPMENT_HOST_TEST_RECEIPT_REQUIRED:'尚未找到宿主执行验证命令的真实回执，暂未安装。核对开发记录后可再次核验。',
  DEVELOPMENT_MODEL_ACCESS_DENIED:'开发模型拒绝访问。请检查宿主模型的凭据、账户权限及开通状态；本任务未自动重新提交。',
  DEVELOPMENT_MODEL_QUOTA_EXCEEDED:'开发模型的账户余额或套餐额度不足，本任务未自动重新提交。',
  DEVELOPMENT_MODEL_RATE_LIMITED:'开发模型受到请求频率限制，本任务已停止推进，未自动重新提交。',
  DEVELOPMENT_MODEL_TIMEOUT:'等待开发模型响应超时，请核对宿主记录与网络状态；本任务未自动重新提交。',
  DEVELOPMENT_MODEL_NETWORK_ERROR:'连接开发模型服务失败，请检查网络、代理或连接配置；本任务未自动重新提交。',
  DEVELOPMENT_MODEL_UNAVAILABLE:'开发模型服务暂时不可用，本任务未自动重新提交。',
  DEVELOPMENT_MODEL_CONFIGURATION:'宿主无法使用所选开发模型，请核对模型名称、适配器和访问权限。',
  DEVELOPMENT_MODEL_CONTEXT_LIMIT:'开发会话输入超出模型上下文容量，尚未取得可安装的验证产物。',
  DEVELOPMENT_MODEL_OUTPUT_LIMIT:'开发会话因输出长度限制结束，尚未取得可安装的验证产物。',
  DEVELOPMENT_MODEL_EMPTY_RESPONSE:'开发模型返回了空响应，尚未取得可安装的验证产物。',
  DEVELOPMENT_HOST_CANCELLED:'宿主开发轮次已取消，未自动重新提交，也未安装本次产物。',
  DEVELOPMENT_HOST_INTERRUPTED:'宿主开发轮次被中断，请核对原会话；系统不会自动新建或重发任务。',
  DEVELOPMENT_HOST_BLOCKED:'宿主开发轮次受阻，请在宿主会话核对待处理事项，完成后可再次核验。',
  DEVELOPMENT_HOST_TURN_FAILED:'宿主开发轮次发生错误，当前无法确定具体原因；请核对宿主记录，本任务未自动重新提交。',
  DEVELOPMENT_TEST_EVIDENCE_REQUIRED:'测试回执不完整或不属于本次批准，暂未安装。',
  DEVELOPMENT_ARTIFACT_CHANGED:'安装包、测试或验证文件在核验后发生变化，暂未安装。请核对产物并重新验证。',
  DEVELOPMENT_PACKAGE_MISMATCH:'安装包名称、版本或任务标识与本次批准不一致，暂未安装。',
  DEVELOPMENT_DEPENDENCIES_UNAPPROVED:'安装包包含本次批准范围外的依赖，暂未安装。',
  DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW:'同名插件已经安装；本次开发批准不包含覆盖升级，暂不替换。',
  DEVELOPMENT_FILE_INVALID:'产物文件的路径、类型或大小不符合要求，暂未安装。',
  DEVELOPMENT_WORKSPACE_INVALID:'开发目录无法确认，已停止推进，请核对宿主记录。',
  DEVELOPMENT_WORKSPACE_UNVERIFIED:'宿主开发会话的工作目录与批准范围不一致，已停止推进。',
  DEVELOPMENT_SPEC_CHANGED:'已批准的需求或验证文件发生变化，已停止推进，请核对原任务。',
  DEVELOPMENT_SESSION_CHANGED:'宿主返回的开发会话与本任务不一致，已停止推进。',
  DEVELOPMENT_GRANT_CHANGED:'宿主开发授权与原任务记录不一致，已停止推进。',
  INVALID_DEVELOPMENT_GRANT:'无法确认本任务的开发授权，已停止推进。',
  DEVELOPMENT_INSTALL_FAILED:'宿主安装未完成，请到插件管理核对安装结果和恢复状态。',
  DEVELOPMENT_FAILED:'本次开发未完成，请核对开发记录和宿主插件操作结果。',
  CAPABILITY_OUTCOME_UNKNOWN:'宿主操作结果待确认，系统不会自动重复执行，请核对原开发会话。',
  CAPABILITY_POLICY_CHANGED:'宿主权限已变化，开发进度已保留，等待重新核对。',
  CAPABILITY_BRIDGE_CLOSED:'宿主会话连接已关闭，请检查宿主运行状态。',
  DSH_SESSION_CREATE_UNAVAILABLE:'当前宿主无法创建开发工作会话，请检查宿主版本与会话服务。',
  DSH_SESSION_CREATE_INTERRUPTED:'开发会话创建过程被中断，系统不会自动重建，请核对宿主记录。',
  DSH_SESSION_TASK_UNCONFIRMED:'开发任务是否送达尚未确认，系统不会重复发送，请核对原开发会话。',
  DSH_SESSION_NOT_VISIBLE:'开发会话暂不可见，进度已保留，请检查宿主会话状态。',
  DSH_SESSION_READ_UNAVAILABLE:'暂时无法读取开发会话回执，进度已保留，稍后继续核对。',
  EXTENSION_OPERATION_BUSY:'宿主正在处理其他插件操作，请稍后查看。',
};
const time=(value:any)=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'—';

function Delivery({item}:any){
  const d=item.delivery,usage=item.hostUsage;
  if(!d&&!usage&&!item.artifact&&!item.openedAt)return null;
  const stages:any={install:'宿主安装',registration:'能力注册',business:'业务样例',restart:'重启再测'};
  const states:any={pending:'待验证',running:'进行中',passed:'通过',failed:'失败'};
  const elapsed=(start:number,end:number)=>Number.isFinite(end-start)?' · '+Math.max(0,(end-start)/1000).toFixed(1)+' 秒':'';
  return <>
    {item.status==='installed-pending-verification'&&<p>没有已核验的只读样例。实际业务结果仍待确认。</p>}
    {item.recovery?.status==='restored'?<p>已恢复安装前的配置和插件，后台处于暂停状态。</p>:['failed','interrupted'].includes(item.recovery?.status)?<p>恢复尚未完成，请查看插件安装记录。</p>:null}
    <details className="hn-advanced">
      <summary>开发用量和核验记录</summary>
      <p>开发会话{elapsed(item.openedAt,item.hostEndedAt)} · 观察到 {usage?.requests??'未知'} 次模型请求 · 重跑验证 {usage?.corrections??'未知'} 次</p>
      <p>输入 {usage?.inputTokens??'未知'} · 输出 {usage?.outputTokens??'未知'} · 缓存读取 {usage?.cacheReadTokens??'未知'} · 缓存写入 {usage?.cacheWriteTokens??'未知'} token</p>
      {item.artifact&&<p>包校验通过{elapsed(item.checkStartedAt,item.checkedAt)} · 测试 {item.artifact.proof?.passed}/{item.artifact.proof?.tests}</p>}
      {Object.entries<any>(d?.stages??{}).map(([key,row])=><p key={key}>{stages[key]} · {states[row.status]}{elapsed(0,row.elapsedMs)}</p>)}
      {item.sample&&<Sample sample={item.sample}/>}
    </details>
  </>;
}
function Sample({sample}:any){
  return <section aria-label="只读验收样例" style={{overflowWrap:'anywhere'}}>
    <strong>只读验收样例 · {sample.capability}</strong>
    <p>输入 <code>{sample.inputJson}</code></p>
    <p>完整预期输出 <code>{sample.expectedJson}</code></p>
  </section>;
}
export default function PluginDevelopment({api,s,ui}:any){
  const {Button,Check,Band}=ui,sessionId=s.sessionId;
  const [data,setData]=useState<any>(null),[error,setError]=useState(''),[pending,setPending]=useState(false),[review,setReview]=useState<any>(null),[consent,setConsent]=useState(false),[nonce,setNonce]=useState(0);
  const [feedback,setFeedback]=useState(''),feedbackRequest=useRef<string|null>(null);
  useEffect(()=>{
    let live=true,timer:any;setData(null);setReview(null);setConsent(false);
    const read=async()=>{try{const result=await api.read({kind:'plugin-development',sessionId});if(live){setData(result);setError('');}}catch(e:any){if(live)setError(errors[e.message]??ui.errorText?.(e.message)??e.message);}finally{if(live)timer=setTimeout(read,4000);}};
    void read();return ()=>{live=false;clearTimeout(timer);};
  },[api,sessionId,nonce]);
  const control=async(op:string,id:string,extra:any={})=>{
    setPending(true);setError('');
    try{const result=await api.control({op,id,sessionId,...extra});setFeedback('');feedbackRequest.current=null;if(op==='plugin-development-review'){setReview(result);setConsent(false);}else{setReview(null);setConsent(false);setNonce(n=>n+1);}return result;}
    catch(e:any){setError(errors[e.message]??ui.errorText?.(e.message)??e.message);}
    finally{setPending(false);}
  };
  return <section aria-label="能力开发" className="hn-extensions">
    <div className="hn-row hn-between"><h3>能力开发</h3><Button disabled={pending} onClick={()=>setNonce(n=>n+1)}>刷新开发进度</Button></div>
    <p>Human 会说明当前事项缺少什么能力。你批准具体需求后，由宿主工作会话开发和测试，再通过宿主安装插件。</p>
    <p className="hn-note">安装完成后，工具的读写授权仍由你管理。</p>
    {error&&<Band><span role="alert">{error}</span></Band>}
    {!data&&!error?<p role="status">正在读取能力请求…</p>:null}
    {data&&!data.items?.length?<p className="hn-note">还没有能力开发请求。开启自主活动后，Human 可以为确实受阻的事项提出需求。</p>:null}
    {(data?.items??[]).map((item:any)=><article className="hn-group" key={item.id}>
      <div className="hn-row hn-between"><strong>{item.need}</strong><span className="hn-tag">{labels[item.status]??item.status}</span></div>
      <p>预期结果：{item.expectedOutcome}</p><p>开发范围：{item.scope}</p>
      <p className="hn-note">第 {item.revision??1} 版 · {item.requirementBasis?.kind==='owner-request'?'依据主人原始需求':'Human 自行提出的建议'}</p>
      {item.pendingFeedback?<p>待处理反馈：{item.pendingFeedback.text}</p>:null}
      <p className="hn-note">{item.packageName} · {time(item.updatedAt??item.updated??item.createdAt??item.created)}</p>
      {item.code||item.error?<p role="status">{errors[item.code??item.error]??ui.errorText?.(item.code??item.error)??item.code??item.error}</p>:null}
      {item.developmentSessionId||item.hostSessionId?<p className="hn-note">开发记录：{item.developmentSessionId??item.hostSessionId}</p>:null}
      <Delivery item={item}/>
      <div className="hn-row">
        {['proposed','pending','changes-requested'].includes(item.status)?<><Button primary disabled={pending} onClick={()=>control('plugin-development-review',item.id)}>查看需求与授权</Button><Button disabled={pending} onClick={()=>control('plugin-development-reject',item.id)}>拒绝此请求</Button></>:null}
        {!['proposed','pending','changes-requested','completed','installed-pending-verification','rejected','cancelled'].includes(item.status)||item.status==='cancelled'&&item.developmentSessionId&&!item.installInput?<Button disabled={pending} onClick={()=>control('plugin-development-refresh',item.id)}>核对当前结果</Button>:null}
      </div>
    </article>)}
    {review?<section className="hn-card" aria-label="批准能力开发">
      <h4>确认本次开发与安装 · 第 {review.proposal.revision??1} 版</h4>
      {review.proposal.requirementBasis?.kind==='owner-request'?<section aria-label="主人原始需求"><strong>主人原始需求</strong>{review.proposal.requirementBasis.sources.map((source:any)=><blockquote key={source.id} style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{source.text}{source.developmentOnly?<small>（开发测试需求，不作为人格经历）</small>:null}</blockquote>)}</section>:<p>这是 Human 自行提出的建议，尚未获得开发与安装授权。</p>}
      <p>Human 的实现理解：{review.proposal.need}</p><p>验收结果：{review.proposal.expectedOutcome}</p><p>开发范围：{review.proposal.scope}</p>
      {review.proposal.similar?.length?<p>已有插件注册了同名工具，请先核对是否可以复用。{review.proposal.similar.join('、')}</p>:null}
      {review.proposal.sample?<Sample sample={review.proposal.sample}/>:<p>此请求未提供只读样例，安装后将标为待业务验证。不会使用真实写入来验收。</p>}
      {(review.proposal.feedbackHistory??[]).map((row:any)=><p key={row.requestId}>主人反馈（第 {row.revision} 版）：{row.text}</p>)}
      <label className="hn-field"><span>需要修改的地方</span><textarea aria-label="开发需求修改意见" rows={3} maxLength={2000} value={feedback} onChange={event=>{setFeedback(event.target.value);feedbackRequest.current=null;}}/></label>
      <Button disabled={pending||!feedback.trim()} onClick={()=>{feedbackRequest.current??=crypto.randomUUID();void control('plugin-development-request-changes',review.proposal.id,{requestId:feedbackRequest.current,expectedRevision:review.proposal.revision??1,feedback});}}>要求修订后再批准</Button>
      <p className="hn-note" style={{overflowWrap:'anywhere'}}>工作目录：{review.workspace}</p>
      <ul>{(Array.isArray(review.permissions)?review.permissions:[]).map((permission:any,i:number)=><li key={i}>{typeof permission==='string'?permission:permission.description??permission.title??JSON.stringify(permission)}</li>)}</ul>
      <p>{typeof review.installIntent==='string'?review.installIntent:'测试和产物核验通过后，允许宿主安装本次生成的插件。安装可能短暂重启 Human 后台。'}</p>
      <Check label="我批准此范围的开发、测试，以及核验通过后的宿主安装" value={consent} onChange={setConsent}/>
      <div className="hn-row"><Button primary disabled={pending||!consent||review.proposal.status!=='proposed'} onClick={()=>control('plugin-development-approve',review.proposal.id,{reviewDigest:review.reviewDigest,approved:true,installApproved:true})}>批准开发并安装</Button><Button disabled={pending} onClick={()=>{setReview(null);setConsent(false);}}>暂不批准</Button></div>
    </section>:null}
  </section>;
}

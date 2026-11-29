import {capabilityName} from './record-presentation.mjs';
import {RecordContent} from './native-records';
import React,{useRef,useState} from 'react';
import {useDraftGuard,useDraftNavigation} from './native-shell';

const statusLabels:Record<string,string>={queued:'排队中','awaiting-approval':'等待本次批准',running:'执行中',suspended:'已暂停 · 保留进度',completed:'已完成',failed:'失败 · 不自动重试',cancelled:'已取消',expired:'授权已到期',unknown:'结果待核对 · 不自动重试'};
const rowsOf=(data:any)=>Array.isArray(data)?data:Array.isArray(data?.items)?data.items:[];
const catalogOf=(data:any)=>Array.isArray(data)?data:Array.isArray(data?.items)?data.items:Array.isArray(data?.tools)?data.tools:[];
const time=(value:any)=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'—';
const print=(value:any)=>typeof value==='string'?value:JSON.stringify(value,null,2);
const previewStyle:any={whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'none'};
const fieldLabels:Record<string,string>={url:'网页地址',sessionId:'DSH 会话 ID',expectedTurn:'要取消的轮次',expectedTurnStartSeq:'该轮开始事件序号',text:'文本内容',limit:'最多读取条数',beforeSeq:'读取此序号之前的消息',throughSeq:'截至此消息序号',title:'报告标题',noteIds:'学习笔记 ID'};
const fieldHints:Record<string,string>={sessionId:'填写当前授权范围内的外部 DSH 会话 ID；可先用会话列表工具查看。授权全部会话时无需逐个添加 ID。',expectedTurn:'先读取目标会话，填写结果 activeTurn.turn。任务已结束或切换时，旧取消操作会被拒绝。',expectedTurnStartSeq:'填写同一次读取结果中的 activeTurn.turnStartSeq；与轮次一起核对，不会取消后来开始的工作。'};
const schemaFields=(schema:any)=>Object.entries(schema?.properties??{}) as [string,any][];
const supported=(schema:any):boolean=>schema?.type==='object'&&schemaFields(schema).every(([,field])=>['string','integer','number','boolean','object'].includes(field.type)||field.type==='array'&&field.items?.type==='string'||Array.isArray(field.enum));
const initialInput=(schema:any)=>Object.fromEntries(schemaFields(schema).filter(([,field])=>field.default!==undefined&&field.default!==null||field.type==='boolean').map(([key,field])=>[key,field.default??false]));

export function normalizeInput(schema:any,value:any){
  const input:any={};
  for(const [key,field] of schemaFields(schema)){
    const raw=value[key],required=(schema.required??[]).includes(key),label=field.title??fieldLabels[key]??key;
    if(raw===undefined||raw===''){if(required)throw new Error('请填写“'+label+'”。');continue;}
    let parsed=raw;
    if(['integer','number'].includes(field.type)){
      parsed=Number(raw);
      if(!Number.isFinite(parsed)||field.type==='integer'&&!Number.isSafeInteger(parsed))throw new Error('“'+label+'”需要填写'+(field.type==='integer'?'整数':'数字')+'。');
      if(field.minimum!==undefined&&parsed<field.minimum||field.maximum!==undefined&&parsed>field.maximum)throw new Error('“'+label+'”超出允许范围。');
    }
    if(field.type==='boolean'&&typeof parsed!=='boolean')throw new Error('请确认“'+label+'”。');
    if(field.type==='string'){
      parsed=String(raw);
      if(required&&!parsed.trim())throw new Error('请填写“'+label+'”。');
      if(field.minLength!==undefined&&parsed.length<field.minLength||field.maxLength!==undefined&&parsed.length>field.maxLength)throw new Error('“'+label+'”长度不符合要求。');
    }
    if(field.type==='array'){
      parsed=Array.isArray(raw)?raw:String(raw).split(/\r?\n/).map(item=>item.trim()).filter(Boolean);
      if(!parsed.every((item:any)=>typeof item==='string')||field.minItems!==undefined&&parsed.length<field.minItems||field.maxItems!==undefined&&parsed.length>field.maxItems)throw new Error('“'+label+'”的项目数量或格式不正确。');
    }
    if(field.type==='object'){
      try{parsed=typeof raw==='string'?JSON.parse(raw):raw;}catch{throw new Error('“'+label+'”需要填写有效的 JSON 对象。');}
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('“'+label+'”需要填写 JSON 对象。');
    }
    if(Array.isArray(field.enum)&&!field.enum.includes(parsed))throw new Error('请重新选择“'+label+'”。');
    input[key]=parsed;
  }
  return input;
}

export function ToolFields({schema,value,onChange,disabled,ui}:any){
  const {Field,Input,Text,Select,Check}=ui;
  return <div className="hn-fields">{schemaFields(schema).map(([key,field])=>{
    const label=(field.title??fieldLabels[key]??key)+((schema.required??[]).includes(key)?' *':''),hint=field.description??fieldHints[key];
    if(Array.isArray(field.enum))return <Field key={key} label={label} hint={hint}><Select disabled={disabled} value={value[key]===undefined?'':String(value[key])} options={[["","请选择"],...field.enum.map((item:any)=>[String(item),String(item)])]} onChange={(next:string)=>onChange(key,next===''?undefined:field.enum.find((item:any)=>String(item)===next))}/></Field>;
    if(field.type==='boolean')return <Field key={key} label={label} hint={hint}><Check label="启用此选项" disabled={disabled} value={value[key]} onChange={(next:boolean)=>onChange(key,next)}/></Field>;
    if(['integer','number'].includes(field.type))return <Field key={key} label={label} hint={hint}><input className="hn-input" type="number" disabled={disabled} min={field.minimum} max={field.maximum} step={field.type==='integer'?1:'any'} value={value[key]??''} onChange={event=>onChange(key,event.target.value)}/></Field>;
    if(field.type==='array')return <Field key={key} label={label+' · 每行一项'} hint={hint} wide><Text disabled={disabled} value={Array.isArray(value[key])?value[key].join('\n'):value[key]??''} rows={3} onChange={(next:string)=>onChange(key,next)}/></Field>;
    if(field.type==='object')return <Field key={key} label={label+' · JSON 对象'} hint={hint} wide><Text disabled={disabled} value={typeof value[key]==='object'?JSON.stringify(value[key],null,2):value[key]??''} rows={5} onChange={(next:string)=>onChange(key,next)}/></Field>;
    return <Field key={key} label={label} hint={hint} wide={field.maxLength>300||key==='text'}>{field.maxLength>300||key==='text'?<Text disabled={disabled} value={value[key]??''} maxLength={field.maxLength} rows={3} onChange={(next:string)=>onChange(key,next)}/>:<Input disabled={disabled} value={value[key]??''} maxLength={field.maxLength} placeholder={field.format==='uri'?'https://…':undefined} onChange={(next:string)=>onChange(key,next)}/>}</Field>;
  })}</div>;
}

function ToolSubmit({descriptor,api,s,busy,ui,onSubmitted}:any){
  const {Button,Band,JsonDetails}=ui,[input,setInput]=useState<any>(()=>initialInput(descriptor.inputSchema)),pending=useRef<any>(null);
  const signature=JSON.stringify(input),dirty=signature!==JSON.stringify(initialInput(descriptor.inputSchema));useDraftGuard(dirty);
  const canRender=supported(descriptor.inputSchema),available=descriptor.available!==false;
  const submit=()=>api.run(async()=>{
    const normalized=normalizeInput(descriptor.inputSchema,input),key=JSON.stringify([descriptor.id,normalized]);
    if(pending.current?.key!==key)pending.current={key,requestId:crypto.randomUUID()};
    await api.control({op:'tool-submit',tool:descriptor.id,input:normalized,requestId:pending.current.requestId});
    pending.current=null;setInput(initialInput(descriptor.inputSchema));onSubmitted();
  },descriptor.effect==='write'?'已生成待批准任务，请核对目标和参数后批准这一笔':s.desired==='running'?'已加入唯一执行队列':'已排队，恢复 Human 后执行');
  return <section className="hn-group"><h3>{capabilityName(descriptor.title??descriptor.description??descriptor.id)}</h3><p className="hn-note"> {descriptor.effect==='write'?'写入或外部操作 · 逐笔批准':'只读'}</p>
    {descriptor.title&&descriptor.description&&<p className="hn-help">{descriptor.description}</p>}
    <p className="hn-note">单次超时 {Math.round((descriptor.timeoutMs??0)/1000)} 秒 · 结果上限 {descriptor.maxResultBytes??'—'} 字节 · {descriptor.autonomous?'允许自主任务提出调用':'仅手动提交'}</p>
    {descriptor.scope&&<JsonDetails value={descriptor.scope} label="查看本项允许范围"/>}
    {!available&&<Band>当前不可用：{ui.errorText(descriptor.unavailableReason??'请在设置 → 工具与连接中配置范围。')}</Band>}
    {canRender?<ToolFields schema={descriptor.inputSchema} value={input} onChange={(key:string,next:any)=>setInput((previous:any)=>({...previous,[key]:next}))} disabled={busy} ui={ui}/>:<Band>当前参数类型尚不能在此表单中编辑。请查看能力描述；本页不会猜测或提交未支持的参数。</Band>}
    {descriptor.effect==='write'&&<Band>提交仅生成预览。需要你核对完整目标与参数、逐笔批准后，才由唯一执行通道操作。批准不会扩大现有连接范围。</Band>}
    <Button primary disabled={busy||!available||!canRender} onClick={submit}>{descriptor.effect==='write'?'生成本次操作预览':'提交只读任务'}</Button>
  </section>;
}

function ToolResult({row,ui,api}:any){
  const {Band,Button}=ui;
  const result=row.result;
  if(result===undefined||result===null)return <Band>尚无可用结果。请查看任务状态与原因。</Band>;
  if(row.tool==='dsh-session-create'&&result.created===true&&result.sessionId){
    return <section className="hn-group"><h4>普通 DSH 工作会话已创建</h4>
      {result.title&&<p className="hn-record-text">{result.title}</p>}
      <p>会话 ID <code>{result.sessionId}</code></p>
      {result.titleStatus==='unknown'&&<p>会话标题尚待核对。</p>}
      <p>{result.taskAccepted?'DSH 已接收首条任务，执行进度可在新会话中查看。':result.taskStatus==='not-sent'?'首条任务未发送。':row.input?.text?'DSH 未确认接收首条任务，请在新会话中核对。':'已创建空会话。'}</p>
      {result.issue&&<p className="hn-note">原因：{ui.errorText(result.issue)}</p>}
      {api.openWorkSession&&<Button onClick={()=>api.run(()=>api.openWorkSession(result.sessionId))}>在 DSH 中打开会话</Button>}
    </section>;
  }
  if(typeof result==='object'&&typeof result.excerpt==='string')return <>{result.fetchedAt&&<p className="hn-note">读取时间：{time(result.fetchedAt)}</p>}{result.comparison&&<Band>{!result.comparison.baselineExists?'已建立首次成功读取基线':result.comparison.changed?'提取正文有变化':'提取正文指纹未变化'}。这不是语义差异分析。</Band>}<Band>{result.partial?'当前为部分摘录':'已提取可用正文'}；内容尚未经知识结论验证。</Band><pre className="hn-preview" style={previewStyle}>{result.excerpt}</pre></>;
  if(Array.isArray(result.messages))return <><p className="hn-note">当次读取的 DSH 会话片段 · {result.messages.length} 条{result.hasMore?' · 还有更早记录，可在读取工具中使用返回的分页位置继续读取。':''}{result.truncated?' · 部分内容被来源截断。':''}</p><ol className="hn-transcript">{result.messages.map((message:any,index:number)=><li className={'hn-transcript-message hn-transcript-'+message.role} key={message.seq??index}><header><strong>{message.role==='user'?'用户':message.role==='assistant'?'助手':'系统'}</strong><time>{time(message.time)}</time></header><p className="hn-record-text">{message.text}</p>{message.truncated&&<p className="hn-note">这条消息在来源中被截断。</p>}</li>)}</ol></>;
  return typeof result==='string'?<p className="hn-record-text">{result}</p>:<RecordContent value={result}/>;
}

function PreparedPreview({row,ui}:any){
  const {Band}=ui,prepared=row.prepared,isReport=row.tool==='write-learning-report'||row.capabilitySnapshot?.backend==='managed-report';
  if(!prepared)return isReport?<Band>尚未取得完整文件预览，不能批准保存。请刷新任务。</Band>:null;
  if(isReport)return <section className="hn-group"><h3>准备写入的实际文件</h3><p className="hn-mono" style={previewStyle}>{prepared.path??'未取得写入路径'}</p><p className="hn-note">下方是本次批准绑定的完整报告原文。文件内容摘要与上方任务预览摘要用途不同，均需保持一致。</p>{typeof prepared.content==='string'&&prepared.content.length?<pre className="hn-preview" style={previewStyle}>{prepared.content}</pre>:<Band>未取得完整报告原文，不能批准保存。</Band>}</section>;
  return <section className="hn-group"><h3>本次操作的完整预览</h3><RecordContent value={prepared} sanitize={false}/></section>;
}

function ToolJob({row,api,busy,ui,onChanged}:any){
  const {Button,Check,Band,JsonDetails}=ui,[reviewed,setReviewed]=useState(''),approvalKey=JSON.stringify([row.id,row.version,row.digest]),expiryValue=row.approvalExpires??row.expires,expires=expiryValue?new Date(expiryValue).getTime():0,expired=expires>0&&expires<=Date.now();
  const isReport=row.tool==='write-learning-report'||row.capabilitySnapshot?.backend==='managed-report',prepared=row.prepared,hasReportPreview=!isReport||typeof prepared?.content==='string'&&prepared.content.length>0&&typeof prepared?.path==='string'&&prepared.path.length>0&&/^[a-f0-9]{64}$/i.test(prepared?.digest??'')&&Number.isSafeInteger(prepared?.bytes)&&prepared.bytes>0;
  const approve=()=>api.run(async()=>{await api.control({op:'tool-approve',jobId:row.id,expectedVersion:row.version,digest:row.digest});setReviewed('');onChanged();},'只批准了当前版本的这一笔操作，等待唯一执行通道');
  const cancel=()=>api.run(async()=>{await api.control({op:'tool-cancel',jobId:row.id,expectedVersion:row.version});onChanged();},'任务已取消');
  return <><Band>{statusLabels[row.status]??row.status} · 版本 {row.version} · 更新 {time(row.updated)}</Band>
    {row.tool==='dsh-session-create'?<section className="hn-group">
      <h3>在当前 DSH 宿主新建工作会话</h3>
      <dl className="hn-record-fields">
        <div><dt>会话标题</dt><dd>{row.input?.title??'使用 DSH 默认标题'}</dd></div>
        <div><dt>首条任务</dt><dd>{row.input?.text?<pre className="hn-preview" style={previewStyle}>{row.input.text}</pre>:'仅创建空会话'}</dd></div>
      </dl>
      {row.input?.text&&<p className="hn-help">本次批准包括将上方任务提交给新会话，可能产生模型用量。</p>}
    </section>:<><h3>本次目标与完整参数</h3><RecordContent value={row.input} sanitize={false}/></>}
    {row.approvalExpires?<p className="hn-note">本次批准有效至：{time(row.approvalExpires)}</p>:row.expires?<p className="hn-note">任务预览保留至：{time(row.expires)}</p>:null}
    <PreparedPreview row={row} ui={ui}/>
    {row.status==='awaiting-approval'&&<><Band>请核对上方目标、完整参数{isReport?'、文件路径与完整报告原文':''}和当前版本。批准只作用于这一笔，不授权后续其他操作。{expired?'这份预览已到期，请重新检查任务。':''}</Band><Check label={isReport?'我已核对完整报告原文、写入路径与参数，批准保存当前版本':'我已核对目标和参数，批准执行当前版本的这一笔操作'} value={reviewed===approvalKey} disabled={busy||expired||!row.digest||!hasReportPreview} onChange={(checked:boolean)=>setReviewed(checked?approvalKey:'')}/><div className="hn-row"><Button primary disabled={busy||expired||!row.digest||!hasReportPreview||reviewed!==approvalKey} onClick={approve}>批准这一笔操作</Button></div></>}
    {row.status==='unknown'&&<Band>操作可能已经发生，但未取得确定回执。请先人工核对目标页面或会话；此任务不会自动重试，本页也不会重新提交。</Band>}
    {row.error&&<Band>原因：{ui.errorText(typeof row.error==='string'?row.error:row.error.code??row.error.message??print(row.error))}</Band>}
    {row.capabilitySnapshot&&<JsonDetails value={row.capabilitySnapshot} label="提交时的能力与范围快照"/>}
    {['queued','awaiting-approval','suspended','failed'].includes(row.status)&&<Button danger disabled={busy} onClick={cancel}>取消任务</Button>}
    <h3 className="hn-section-title">执行结果</h3><ToolResult row={row} ui={ui} api={api}/>
  </>;
}

export function ToolJobDetail({id,api,busy,ui,nonce,onChanged,onClose}:any){
  const {Detail,Button,ReadState,useRead}=ui,result=useRead(api,{kind:'tool-job',jobId:id},nonce);
  return <Detail title="工具任务 · 目标、批准与回执" onClose={onClose}><Button disabled={busy} onClick={onChanged}>刷新当前任务</Button><ReadState result={result}>{(row:any)=><ToolJob key={row.id+':'+row.version+':'+row.digest} row={row} {...{api,busy,ui,onChanged}}/>}</ReadState></Detail>;
}

function ToolCatalog({api,s,busy,ui,nonce,tool,setTool,refresh}:any){
  const {Select,Field,Band,Empty,ReadState,useRead}=ui,navigation=useDraftNavigation();
  const catalog=useRead(api,{kind:'tool-catalog'},nonce);
  return <ReadState result={catalog}>{(data:any)=>{
    const items=catalogOf(data);
    if(!items.length)return <Empty>暂无已注册能力。</Empty>;
    const selected=tool?items.find((item:any)=>item.id===tool):items.find((item:any)=>item.available!==false)??items[0];
    const options=items.map((item:any)=>[item.id,capabilityName(item.title??item.description??item.id)+(item.available===false?' · 未启用':'')]);
    if(!selected)options.unshift(['','原能力已移除，请重新选择']);
    return <><Field label="选择能力"><Select value={selected?.id??''} options={options} onChange={(next:string)=>{if(next&&next!==selected?.id)navigation?.navigate?navigation.navigate(()=>setTool(next)):setTool(next);}}/></Field>
      {selected?.available===false?<Band>当前工具未启用，请检查工具授权。</Band>:selected&&<ToolSubmit key={selected.id} descriptor={selected} {...{api,s,busy,ui}} onSubmitted={refresh}/>}</>;
  }}</ReadState>;
}

export default function Tools({api,s,busy,ui}:any){
  const {Button,Select,Field,Band,Empty,ReadState,useRead}=ui,[tool,setTool]=useState(''),[nonce,setNonce]=useState(0),[activeId,setActiveId]=useState(''),[filter,setFilter]=useState('');
  const revision=Number(s.management?.toolRevision??0),rows=useRead(api,{kind:'tool-jobs',limit:50},nonce+revision);
  const catalogKey=JSON.stringify([s.bootId,s.sessionId,s.management?.capabilityRevision,s.management?.catalogRevision,s.autonomy?.learningPack?.available]);
  const refresh=()=>setNonce(value=>value+1);
  return <><div className="hn-row hn-between"><h3>调用工具</h3><Button disabled={busy} onClick={refresh}>刷新能力与任务</Button></div><Band>所有任务与聊天、学习共用唯一执行通道。只读工具按已配置范围读取；写操作需要逐笔预览批准。工具结果不会自动成为长期记忆。</Band>
    <ToolCatalog key={catalogKey} {...{api,s,busy,ui,nonce,tool,setTool,refresh}}/>
    <h3 className="hn-section-title">任务与回执</h3><Field label="筛选任务状态"><Select value={filter} options={[["","全部状态"],...Object.entries(statusLabels)]} onChange={setFilter}/></Field>
    <ReadState result={rows}>{(data:any)=>{const visible=rowsOf(data).filter((row:any)=>!filter||row.status===filter);return visible.length?visible.map((row:any)=><section className="hn-group" key={row.id}><div className="hn-row hn-between"><strong>{capabilityName(row.capabilitySnapshot?.title??row.tool)}</strong><span>{statusLabels[row.status]??row.status}</span></div><p className="hn-note">{time(row.updated)} · 版本 {row.version}</p><p className="hn-note">{row.input?.title??row.input?.url??(row.input?.sessionId?'DSH 会话操作':'参数与结果见详情')}</p>{row.error&&<p className="hn-note">原因：{ui.errorText(typeof row.error==='string'?row.error:row.error.code??row.error.message??print(row.error))}</p>}<Button onClick={()=>setActiveId(row.id)}>{row.status==='awaiting-approval'?'预览目标 / 批准':'查看结果与回执'}</Button></section>):<Empty>暂无符合条件的工具任务。</Empty>;}}</ReadState>
    {activeId&&<ToolJobDetail key={activeId} id={activeId} {...{api,busy,ui}} nonce={nonce+revision} onChanged={refresh} onClose={()=>setActiveId('')}/>}
  </>;
}

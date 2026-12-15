import {capabilityName} from './record-presentation.mjs';
import {RecordContent} from './native-records';
import React,{useState} from 'react';
const statusLabels:Record<string,string>={queued:'排队中','awaiting-approval':'等待本次批准',running:'执行中',suspended:'已暂停 · 保留进度',completed:'已完成',failed:'失败 · 不自动重试',cancelled:'已取消',expired:'授权已到期',unknown:'结果待核对 · 不自动重试'};
const time=(value:any)=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'—';
const print=(value:any)=>typeof value==='string'?value:JSON.stringify(value,null,2);
const previewStyle:any={whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'none'};
const fieldLabels:Record<string,string>={url:'网页地址',sessionId:'DSH 会话 ID',expectedTurn:'要取消的轮次',expectedTurnStartSeq:'该轮开始事件序号',text:'文本内容',limit:'最多读取条数',beforeSeq:'读取此序号之前的消息',throughSeq:'截至此消息序号',title:'标题',noteIds:'学习笔记 ID'};
const schemaFields=(schema:any)=>Object.entries(schema?.properties??{}) as [string,any][];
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
    const label=(field.title??fieldLabels[key]??key)+((schema.required??[]).includes(key)?' *':''),hint=field.description;
    if(Array.isArray(field.enum))return <Field key={key} label={label} hint={hint}><Select disabled={disabled} value={value[key]===undefined?'':String(value[key])} options={[["","请选择"],...field.enum.map((item:any)=>[String(item),String(item)])]} onChange={(next:string)=>onChange(key,next===''?undefined:field.enum.find((item:any)=>String(item)===next))}/></Field>;
    if(field.type==='boolean')return <Field key={key} label={label} hint={hint}><Check label="启用此选项" disabled={disabled} value={value[key]} onChange={(next:boolean)=>onChange(key,next)}/></Field>;
    if(['integer','number'].includes(field.type))return <Field key={key} label={label} hint={hint}><input className="hn-input" type="number" disabled={disabled} min={field.minimum} max={field.maximum} step={field.type==='integer'?1:'any'} value={value[key]??''} onChange={event=>onChange(key,event.target.value)}/></Field>;
    if(field.type==='array')return <Field key={key} label={label+' · 每行一项'} hint={hint} wide><Text disabled={disabled} value={Array.isArray(value[key])?value[key].join('\n'):value[key]??''} rows={3} onChange={(next:string)=>onChange(key,next)}/></Field>;
    if(field.type==='object')return <Field key={key} label={label+' · JSON 对象'} hint={hint} wide><Text disabled={disabled} value={typeof value[key]==='object'?JSON.stringify(value[key],null,2):value[key]??''} rows={5} onChange={(next:string)=>onChange(key,next)}/></Field>;
    return <Field key={key} label={label} hint={hint} wide={field.maxLength>300||key==='text'}>{field.maxLength>300||key==='text'?<Text disabled={disabled} value={value[key]??''} maxLength={field.maxLength} rows={3} onChange={(next:string)=>onChange(key,next)}/>:<Input disabled={disabled} value={value[key]??''} maxLength={field.maxLength} placeholder={field.format==='uri'?'https://…':undefined} onChange={(next:string)=>onChange(key,next)}/>}</Field>;
  })}</div>;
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
  if(Array.isArray(result.messages))return <><p className="hn-note">当次读取的 DSH 会话片段 · {result.messages.length} 条{result.hasMore?' · 还有更早的记录，可在聊天中请 Human 继续查询。':''}{result.truncated?' · 部分内容被来源截断。':''}</p><ol className="hn-transcript">{result.messages.map((message:any,index:number)=><li className={'hn-transcript-message hn-transcript-'+message.role} key={message.seq??index}><header><strong>{message.role==='user'?'用户':message.role==='assistant'?'助手':'系统'}</strong><time>{time(message.time)}</time></header><p className="hn-record-text">{message.text}</p>{message.truncated&&<p className="hn-note">这条消息在来源中被截断。</p>}</li>)}</ol></>;
  return typeof result==='string'?<p className="hn-record-text">{result}</p>:<RecordContent value={result}/>;
}

function PreparedPreview({row,ui}:any){
  const {Band}=ui,prepared=row.prepared,isReport=row.tool==='write-learning-report'||row.capabilitySnapshot?.backend==='managed-report';
  if(!prepared)return isReport?<Band>尚未取得完整文件预览，不能批准保存。请刷新任务。</Band>:null;
  if(isReport)return <section className="hn-group"><h3>准备写入的实际文件</h3><p className="hn-mono" style={previewStyle}>{prepared.path??'未取得写入路径'}</p><p className="hn-note">批准后将把以下内容保存到此路径。</p>{typeof prepared.content==='string'&&prepared.content.length?<pre className="hn-preview" style={previewStyle}>{prepared.content}</pre>:<Band>未取得完整报告原文，不能批准保存。</Band>}</section>;
  return <section className="hn-group"><h3>本次操作的完整预览</h3><RecordContent value={prepared} sanitize={false}/></section>;
}

function ToolJob({row,api,busy,ui,onChanged,report}:any){
  const {Button,Check,Band,JsonDetails}=ui,[reviewed,setReviewed]=useState(''),approvalKey=JSON.stringify([row.id,row.version,row.digest]),expiryValue=row.approvalExpires??row.expires,expires=expiryValue?new Date(expiryValue).getTime():0,expired=expires>0&&expires<=Date.now();
  const isReport=row.tool==='write-learning-report'||row.capabilitySnapshot?.backend==='managed-report',prepared=row.prepared,matchesReport=!report||report.sourceValid===true&&report.id===prepared?.actionId&&report.digest===prepared?.digest&&report.content===prepared?.content&&report.path===prepared?.path&&report.bytes===prepared?.bytes;
  const hasReportPreview=!isReport||matchesReport&&typeof prepared?.content==='string'&&prepared.content.length>0&&typeof prepared?.path==='string'&&prepared.path.length>0&&/^[a-f0-9]{64}$/i.test(prepared?.digest??'')&&Number.isSafeInteger(prepared?.bytes)&&prepared.bytes>0;
  const approve=()=>api.run(async()=>{await api.control({op:'tool-approve',jobId:row.id,expectedVersion:row.version,digest:row.digest});setReviewed('');onChanged();},'已批准本次操作，等待 Human 执行');
  const cancel=()=>api.run(async()=>{await api.control({op:'tool-cancel',jobId:row.id,expectedVersion:row.version});onChanged();},'任务已取消');
  return <><h3>{capabilityName(row.capabilitySnapshot?.title??row.tool)}</h3><Band>{statusLabels[row.status]??row.status} · 版本 {row.version} · 更新 {time(row.updated)}</Band>
    {row.tool==='dsh-session-create'?<section className="hn-group">
      <h3>在当前 DSH 宿主新建工作会话</h3>
      <dl className="hn-record-fields">
        <div><dt>会话标题</dt><dd>{row.input?.title??'使用 DSH 默认标题'}</dd></div>
        <div><dt>首条任务</dt><dd>{row.input?.text?<pre className="hn-preview" style={previewStyle}>{row.input.text}</pre>:'仅创建空会话'}</dd></div>
      </dl>
      {row.input?.text&&<p className="hn-help">本次批准包括将上方任务提交给新会话，可能产生模型用量。</p>}
    </section>:<><h3>操作内容</h3><RecordContent value={row.input} sanitize={false}/></>}
    {row.approvalExpires?<p className="hn-note">本次批准有效至：{time(row.approvalExpires)}</p>:row.expires?<p className="hn-note">任务预览保留至：{time(row.expires)}</p>:null}
    {report&&!hasReportPreview?<Band>报告依据或内容发生变化，不能批准。请核对笔记后重新生成。</Band>:<PreparedPreview row={row} ui={ui}/>}
    {row.status==='awaiting-approval'&&<><Band>批准仅对当前版本的这次操作有效。{expired?'这份预览已到期，请重新检查任务。':''}</Band><Check label={isReport?'我已核对完整报告原文、写入路径与参数，批准保存当前版本':'我已核对本次操作的目标和参数'} value={reviewed===approvalKey} disabled={busy||expired||!row.digest||!hasReportPreview} onChange={(checked:boolean)=>setReviewed(checked?approvalKey:'')}/><div className="hn-row"><Button primary disabled={busy||expired||!row.digest||!hasReportPreview||reviewed!==approvalKey} onClick={approve}>批准这一笔操作</Button></div></>}
    {row.status==='unknown'&&<Band>操作可能已经发生，但未取得确定回执。请先人工核对目标页面或会话；此任务不会自动重试，本页也不会重新提交。</Band>}
    {row.error&&<Band>原因：{ui.errorText(typeof row.error==='string'?row.error:row.error.code??row.error.message??print(row.error))}</Band>}
    {row.capabilitySnapshot&&<JsonDetails value={row.capabilitySnapshot} label="提交时的能力与范围快照"/>}
    {['queued','awaiting-approval','suspended','failed'].includes(row.status)&&<Button danger disabled={busy} onClick={cancel}>取消任务</Button>}
    {row.status!=='awaiting-approval'&&<><h3 className="hn-section-title">执行结果</h3><ToolResult row={row} ui={ui} api={api}/></>}
  </>;
}

export function ToolJobDetail({id,api,busy,ui,nonce,onChanged,onClose,report}:any){
  const {Detail,Button,ReadState,useRead}=ui,result=useRead(api,{kind:'tool-job',jobId:id},nonce);
  return <Detail title={report?"报告详情":"操作详情"} onClose={onClose}><Button disabled={busy} onClick={onChanged}>刷新当前任务</Button><ReadState result={result}>{(row:any)=>report&&(row.id!==report.capabilityJobId||row.tool!=='write-learning-report')?<ui.Band>无法核对这份报告的关联操作。</ui.Band>:<ToolJob report={report} key={row.id+':'+row.version+':'+row.digest} row={row} {...{api,busy,ui,onChanged}}/>}</ReadState></Detail>;
}

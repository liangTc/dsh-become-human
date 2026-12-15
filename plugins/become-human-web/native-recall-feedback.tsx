import React,{useState} from 'react';
import Detail from './native-detail';
import {useRetainedRead} from './native-disclosure';

type Source={id:string,at:number,text:string,truncated:boolean,stage?:'retrieved'|'presented'|'cited'};
type Label='wrong'|'missing'|'changed'|'different';
const labels:Record<Label,string>={wrong:'引用错了',missing:'漏掉一条',changed:'这条已经变了',different:'这两条不是一件事'};
const stages={retrieved:'检索到',presented:'提供给模型',cited:'回复明确引用'};
const errorText=(code:string)=>({
 RECALL_TARGET_UNAVAILABLE:'这条记录已变更，或不属于可反馈的正式对话。请关闭后重新选择。',
 RECALL_SOURCE_UNAVAILABLE:'选中的原话已失效，请重新选择。',
 STALE_SESSION:'会话已切换，请关闭后重新选择。',
 INVALID_RECALL_FEEDBACK:'请检查所选原话和反馈类型。',
} as Record<string,string>)[code]??'当前无法处理反馈，请稍后重试。';

function FeedbackForm({api,ui,sessionId,target,busy}:any){
 const {Button,Input,Select,Field,time}=ui;
 const [label,setLabel]=useState<Label>('wrong'),[selection,setSelection]=useState<Source[]>([]);
 const [term,setTerm]=useState(''),[query,setQuery]=useState<string|null>(null),[pages,setPages]=useState<number[]>([]);
 const [nonce,setNonce]=useState(0),[saving,setSaving]=useState(false),[status,setStatus]=useState('');
 const read=useRetainedRead(api,{kind:'recall-feedback',sessionId,...target,query:query??'',search:query!==null,before:pages.at(-1)},nonce);
 const data=read.data,disabled=busy||read.loading||saving;
 const limit=label==='different'?2:5;
 const valid=label==='different'?selection.length===2:label!=='missing'||selection.length>0;
 const change=async(payload:any)=>{
   if(disabled)return;
   setSaving(true);setStatus('');
   try{
     await api.control({op:'recall-feedback',sessionId,...target,...payload});
     setStatus(payload.action==='undo'?'已撤销反馈':'已记录反馈，记忆内容未变。');
     setSelection([]);setNonce(n=>n+1);
   }catch(e:any){
     setStatus(errorText(e.message));
     if(e.message==='RECALL_SOURCE_UNAVAILABLE'){setSelection([]);setNonce(n=>n+1);}
   }finally{setSaving(false);}
 };
 const remove=(row:Source)=>setSelection(items=>items.filter(s=>s.id!==row.id));
 const option=(row:Source)=>{
   const checked=selection.some(s=>s.id===row.id);
   return <label className="hn-feedback-source" key={row.id}>
     <input type="checkbox" checked={checked} disabled={disabled||!checked&&selection.length>=limit}
       onChange={()=>checked?remove(row):setSelection(items=>[...items,row])}/>
     <span><small>{row.stage?stages[row.stage]+' · ':''}{time(row.at)}</small>{row.text}{row.truncated?'…':''}</span>
   </label>;
 };
 const candidates:Source[]=data?.candidates??[],found:Source[]=(data?.sources??[]).filter((row:Source)=>!candidates.some(s=>s.id===row.id));
 const elsewhere=selection.filter(row=>![...candidates,...found].some(other=>row.id===other.id));
 return <div className="hn-recall-feedback">
   <style>{'.hn-recall-feedback{display:grid;gap:12px;min-width:0;font-size:14px;line-height:1.55;overflow-wrap:anywhere}.hn-feedback-source{display:flex;align-items:flex-start;gap:10px;cursor:pointer;padding:8px 2px;line-height:1.5}.hn-feedback-source input{flex:none;margin-top:5px}.hn-feedback-source small{display:block;opacity:.75;margin-bottom:2px}.hn-recall-feedback h4,.hn-recall-feedback p{margin:0}.hn-recall-feedback form .hn-input{flex:1;min-width:105px}.hn-feedback-list{max-height:35vh;overflow:auto}'}</style>
   <p className="hn-note">反馈只保存在本机。要改动事实，请在记忆详情中修订。</p>
   {read.error?<p role="alert">{errorText(read.error)}</p>:<>
     <Field label="哪里有问题"><Select aria-label="反馈类型" options={Object.entries(labels)} value={label}
       onChange={(value:Label)=>{setLabel(value);setStatus('');if(value==='different')setSelection(rows=>rows.slice(0,2));}}/></Field>
     <h4>相关原话</h4>
     {read.loading?<p role="status">正在核对来源…</p>:candidates.length?<div className="hn-feedback-list">{candidates.map(option)}</div>:<p className="hn-note">没有找到直接关联的原话，可以从会话中补选。</p>}
     <form className="hn-row" onSubmit={event=>{event.preventDefault();setQuery(term.trim());setPages([]);setStatus('');setNonce(n=>n+1);}}>
       <Input aria-label="查找我的原话" placeholder="输入原话关键词，留空看最近记录" maxLength={120} value={term} onChange={setTerm}/>
       <button className="hn-button" disabled={disabled} type="submit">查找原话</button>
     </form>
     {query!==null&&data&&<>
       <div className="hn-feedback-list">{found.map(option)}{!found.length&&<p className="hn-note">没有其他匹配的原话。</p>}</div>
       {(pages.length>0||data.next)&&<div className="hn-row"><Button disabled={!pages.length||disabled} onClick={()=>setPages(p=>p.slice(0,-1))}>上一页</Button>
         <Button disabled={!data.next||disabled} onClick={()=>setPages(p=>[...p,data.next])}>下一页</Button></div>}
     </>}
     {elsewhere.length>0&&<div><h4>其他已选原话</h4>{elsewhere.map(option)}</div>}
     <div className="hn-row hn-between"><span className="hn-note">已选 {selection.length} 条 · {label==='different'?'请选择两条':label==='missing'?'至少选一条':'可不选'}</span>
       <Button primary disabled={disabled||!valid||!data} onClick={()=>change({action:'label',label,sourceIds:selection.map(row=>row.id)})}>记录反馈</Button></div>
     {data?.labels?.length>0&&<section><h4>已记录</h4>{data.labels.map((entry:any)=><div className="hn-line" key={entry.id}>
       <div className="hn-grow"><strong>{labels[entry.label as Label]}</strong><p className="hn-note">{time(entry.created)}</p>
         {entry.sources.map((row:Source)=><p key={row.id}>{row.text}{row.truncated?'…':''}</p>)}</div>
       <Button disabled={disabled} onClick={()=>change({action:'undo',feedbackId:entry.id})}>撤销反馈</Button></div>)}</section>}
   </>}
   {status&&<p role="status">{status}</p>}
 </div>;
}

export function RecallFeedback({api,ui,sessionId,busy,messageSeq,memory}:any){
 const [selected,setSelected]=useState('');
 const target=memory?{memoryId:memory.id,memoryVersion:memory.version}:{messageSeq};
 const anchor=JSON.stringify([sessionId,target]);
 const dialog=selected===anchor;
 return <><button type="button" className={memory?'hn-button':'hn-recall-trigger'} title="反馈记忆问题" aria-label="反馈记忆问题"
   onClick={()=>setSelected(anchor)}>{memory?'反馈记忆问题':'纠错'}</button>
   {dialog&&<Detail title="反馈记忆问题" onClose={()=>setSelected('')}>
     <FeedbackForm key={anchor} {...{api,ui,sessionId,target,busy}}/>
   </Detail>}</>;
}

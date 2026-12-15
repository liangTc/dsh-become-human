import React,{useState} from 'react';
import Detail from './native-detail';
import {useRetainedRead} from './native-disclosure';

type Speech={id:string,at:number,proof:string,text:string};
type Link={id:string,person:string,role:string,alias:string,source:Speech,reported:boolean};
type Group={id:string,role:string,names:string[],links:Link[]};
function groupByPerson(items:Link[]){
 const groups=new Map<string,Group>();
 for(const item of items){
   let group=groups.get(item.person);
   if(!group){group={id:item.person,role:item.role,names:[],links:[]};groups.set(item.person,group);}
   if(!group.names.includes(item.alias))group.names.push(item.alias);
   group.links.push(item);
 }
 return [...groups.values()];
}
const errors:Record<string,string>={
 STALE_PERSON_LINK:'原话或人物关联已有变化，请重新选择。',
 INVALID_PERSON_LINK:'请填写在这条原话里只出现一次的称呼，限 2 到 24 个字。',
 PERSON_LINK_LIMIT:'当前最多关联 128 条原话。请先移除不再需要的关联。',
 SIGNED_CONTROL_REQUIRED:'请在当前 Human 界面中操作。',STALE_SESSION:'主会话已切换，请重新打开。'
};
function People({api,sessionId,busy,ui}:any){
 const {Button,Field,Input,Select,Check,time}=ui;
 const [term,setTerm]=useState(''),[query,setQuery]=useState(''),[pages,setPages]=useState<number[]>([]);
 const [selected,setSelected]=useState<Speech|null>(null),[alias,setAlias]=useState(''),[group,setGroup]=useState(''),[role,setRole]=useState('其他'),[reported,setReported]=useState(false);
 const [status,setStatus]=useState(''),[nonce,setNonce]=useState(0),[saving,setSaving]=useState(false);
 const read=useRetainedRead(api,{kind:'person-speech',sessionId,search:!!query,query,before:pages.at(-1)},nonce);
 const data=read.error?null:read.data,items:Link[]=data?.items??[],groups=groupByPerson(items);
 const prior=(source:Speech)=>items.find(item=>item.source.id===source.id);
 const disabled=busy||saving||read.loading||!data;
 const choose=(row:Speech)=>{
   const link=prior(row);
   setSelected(row);setGroup(link?.person??'');setAlias(link?.alias??(row.text.includes(query)?query:''));setRole(link?.role??'其他');setReported(!!link?.reported);setStatus('');
 };
 const change=async(action:'bind'|'remove')=>{
   if(disabled||!selected)return;
   setSaving(true);setStatus('');
   try{
     await api.control({op:'person-speech',sessionId,expectedRevision:data.revision,action,sourceId:selected.id,proof:selected.proof,priorId:prior(selected)?.id??null,
       ...(action==='bind'?{person:group||null,role,alias:alias.trim(),reported}:{})});
     setStatus(action==='remove'?'已解除关联，原话保留。':'关联已保存。');setSelected(null);setNonce(n=>n+1);
   }catch(error:any){
     setStatus(errors[error.message]??'暂时无法保存，请重试。');
     if(error.message==='STALE_PERSON_LINK'){setSelected(null);setNonce(n=>n+1);}
   }finally{setSaving(false);}
 };
 const title=(g:Group)=>g.names.join(' / ')+' · '+g.role;
 return <div className="hn-person-links">
  <p className="hn-note">仅关联你在主会话界面发出的短消息。同名可以分开记录，转述只供查看。不会联系对方或开放资料。</p>
  {read.error&&<p role="alert">人物资料读取失败。<Button onClick={()=>setNonce(n=>n+1)}>重新读取</Button></p>}
  {status&&<p role="status">{status}</p>}
  {selected&&data?<section className="hn-group" aria-label="编辑人物关联">
   <blockquote>{selected.text}</blockquote>
   <p className="hn-note">{time(selected.at)}</p>
   <Field label="原话中的称呼"><Input aria-label="原话中的称呼" value={alias} maxLength={24} onChange={setAlias}/></Field>
   <Field label="关联到"><Select aria-label="关联到" value={group} onChange={setGroup} options={[['',prior(selected)?'拆分为另一个人':'新建人物'],...groups.map(g=>[g.id,title(g)+' · '+time(g.links[0].source.at)])]}/></Field>
   {!group&&<Field label="和你的关系"><Select aria-label="和你的关系" value={role} onChange={setRole} options={data.roles}/></Field>}
   <Check label="这段话是转述" value={reported} onChange={setReported}/>
   <div className="hn-row"><Button primary disabled={disabled||!alias.trim()} onClick={()=>change('bind')}>保存关联</Button>
    {prior(selected)&&<Button disabled={disabled} onClick={()=>change('remove')}>解除关联</Button>}
    <Button disabled={saving} onClick={()=>{setSelected(null);setStatus('');}}>返回</Button></div>
  </section>:<>
    <form className="hn-row" onSubmit={e=>{e.preventDefault();setQuery(term.trim());setPages([]);setNonce(n=>n+1);setStatus('');}}>
      <Input value={term} onChange={setTerm} aria-label="查找人物原话" maxLength={64} placeholder="输入称呼或原话关键词"/>
      <button className="hn-button" type="submit" disabled={disabled||!term.trim()}>查找原话</button>
      {query&&<Button onClick={()=>{setTerm('');setQuery('');setPages([]);}}>回到人物</Button>}
    </form>
    {read.loading&&!data?<p role="status">正在查找原话…</p>:null}
    {data&&query?<section aria-label="原话搜索结果">
     {!data.sources.length&&<p className="hn-note">没有可关联的原话。只显示来源可核对且不超过 600 字的消息。</p>}
     {data.sources.map((source:Speech)=><div className="hn-line" key={source.id}>
       <div className="hn-grow"><p>{source.text}</p><small>{time(source.at)}</small></div>
       <Button disabled={disabled} onClick={()=>choose(source)}>{prior(source)?'修改关联':'关联人物'}</Button>
     </div>)}
     {(pages.length>0||data.next)&&<div className="hn-row"><Button disabled={disabled||!pages.length} onClick={()=>setPages(old=>old.slice(0,-1))}>上一页</Button><Button disabled={disabled||!data.next} onClick={()=>setPages(old=>[...old,data.next])}>下一页</Button></div>}
    </section>:data&&groups.length?groups.map(g=><details className="hn-group" key={g.id}>
      <summary>{title(g)} · {g.links.length} 条</summary>
      {g.links.map(item=><div className="hn-line" key={item.id}><div className="hn-grow"><p>{item.source.text}</p><small>{item.reported?'转述 · ':''}{time(item.source.at)}</small></div><Button disabled={disabled} onClick={()=>choose(item.source)}>修改关联</Button></div>)}
    </details>):data&&<p className="hn-note">还没有关联。先查找一条提到对方的原话。</p>}
  </>}
 </div>;
}
export function PersonSpeech({api,s,busy,ui}:any){
 const [open,setOpen]=useState<string|null>(null);
 return <><ui.Button onClick={()=>setOpen(s.sessionId)}>人物与原话</ui.Button>
  {open&&open===s.sessionId&&<Detail title="人物与原话" onClose={()=>setOpen(null)}>
   <People key={open} {...{api,sessionId:open,busy,ui}}/>
  </Detail>}
 </>;
}

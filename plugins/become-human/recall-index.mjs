import {createHash} from 'node:crypto';
import {recallAlias} from './recall-query.mjs';

// One bounded, disposable index per live session. Postings are positions in
// the native owner transcript. They carry no row bodies, permission decisions,
// or SQLite handles. Authority is always reread before a candidate can rank.
const indexes=new WeakMap();
const normalize=value=>value.normalize('NFKC').toLowerCase();
const keyAt=(s,i)=>s.charCodeAt(i)*65536+s.charCodeAt(i+1);
const MAX_PAIRS=40000,MAX_POSTINGS=320000;
function signature(rows,count){
  const h=createHash('sha256');
  for(let i=0;i<count;i++){
    const text=rows[i].text;
    h.update(String(text.length)+':').update(text,'utf16le');
  }
  return h.digest('hex');
}
function build(session,rows){
  let idx=indexes.get(session);
  if(!idx||idx.length>rows.length||signature(rows,idx.length)!==idx.signature){
    idx={length:0,postings:new Map(),aliases:[],unindexed:[],count:0};
  }
  if(idx.length===rows.length)return idx;
  for(let n=idx.length;n<rows.length;n++){
    if(idx.count>=MAX_POSTINGS||idx.postings.size>=MAX_PAIRS||rows[n].text.length>2048){idx.unindexed.push(n);continue;}
    const text=normalize(rows[n].text);
    if(recallAlias(text))idx.aliases.push(n);
    for(let i=0;i+1<text.length;i++){
      const pair=keyAt(text,i);
      let list=idx.postings.get(pair);
      if(list?.at(-1)===n)continue;
      if(idx.count>=MAX_POSTINGS||!list&&idx.postings.size>=MAX_PAIRS){idx.unindexed.push(n);break;}
      if(!list)idx.postings.set(pair,list=[]);
      list.push(n);idx.count++;
    }
  }
  idx.length=rows.length;idx.signature=signature(rows,rows.length);
  indexes.set(session,idx);return idx;
}
function shortest(idx,term){
  let best;
  for(let i=0;i+1<term.length;i++){
    const list=idx.postings.get(keyAt(term,i));
    if(!list)return [];
    if(!best||list.length<best.length)best=list;
  }
  return best;
}
export function indexedRecallRows(session,rows,structured,literal){
  if(rows.length<128||!session)return rows;
  const terms=[];
  for(const plan of structured){
    if(plan.subject?.length>=2)terms.push(plan.subject);
    else terms.push(...plan.terms);
  }
  // A literal alternative requires all words, so one complete word is a
  // sufficient filter. Short or unsupported queries retain the full scan.
  for(const text of literal)terms.push(normalize(text).split(/\s+/u).sort((a,b)=>b.length-a.length)[0]);
  if(!terms.length||terms.some(term=>term.length<2))return rows;
  const idx=build(session,rows),selected=new Set(idx.unindexed);
  if(structured.some(plan=>plan.person))for(const n of idx.aliases)selected.add(n);
  for(const term of new Set(terms))for(const n of shortest(idx,term))selected.add(n);
  return [...selected].sort((a,b)=>a-b).map(n=>rows[n]);
}
export function clearRecallIndex(session){indexes.delete(session);}

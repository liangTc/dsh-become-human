import {retrievalTerms} from './knowledge-signals.mjs';

const normalize=value=>String(value??'').normalize('NFKC').toLowerCase();

// Requests with an attached example often put the actual operation last.
// Keep both ends of long messages in the same bounded retrieval budget.
function dialogueTerms(text){
  const terms=retrievalTerms(text,{expand:false,limit:Number.MAX_SAFE_INTEGER});
  return terms.length<=64?terms:[...terms.slice(0,32),...terms.slice(-32)];
}
export function matchesToolTitle(catalog,query){
  const terms=dialogueTerms(normalize(query));
  return catalog.some(({id,title})=>{
    if(!title||title===id)return false;
    const name=normalize(title);
    return terms.filter(t=>name.includes(t)).length>=2;
  });
}

// Ranking changes which schemas the model sees first. Only the live executor
// catalog determines which tools can actually be used.
export function matchingCapabilities(catalog,query,limit,{dialogue=false}={}){
  const text=normalize(query);
  const terms=dialogue?dialogueTerms(text):retrievalTerms(text,{expand:false,limit:48});
  if(!terms.length)return [];
  // Generic description words (for example “结果”) can match unrelated
  // tools at once. Keep their index entries and explicitly requested schemas.
  const descriptions=dialogue?catalog.map(entry=>normalize(entry.description)):[];
  const common=new Set(terms.filter(term=>dialogue&&term.length<=2&&descriptions.filter(text=>text.includes(term)).length>=3));
  return catalog.map(entry=>{
    const id=normalize(entry.id),title=normalize(entry.title),description=normalize(entry.description);
    let score=text.includes(id)?1000:0;
    for(const term of terms){
      if(id.includes(term)||title.includes(term))score+=4;
      else if(!common.has(term)&&description.includes(term))score++;
    }
    return {entry,score};
  }).filter(row=>row.score>0).sort((a,b)=>b.score-a.score).slice(0,limit).map(row=>row.entry);
}

export function dialogueCapabilityView(catalog,query,requestedIds=[]){
  const matches=matchingCapabilities(catalog,query,3,{dialogue:true});
  const detailed=new Set([...matches.map(row=>row.id),...requestedIds]);
  return {
    capabilityCatalog:catalog.filter(row=>detailed.has(row.id)),
    capabilityIndex:catalog.filter(row=>!detailed.has(row.id)).map(({id,title,description,effect})=>({
      id,effect,hint:(title&&title!==id?title:description??id).slice(0,64),
    })),
  };
}

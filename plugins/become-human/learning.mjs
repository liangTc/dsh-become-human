import {sourceProjection,sourceText,pageMetadata} from './public-text.mjs';
import {safeToolInputDiagnostic} from './capability-schema.mjs';
export {sourceText} from './public-text.mjs';
import {createHash} from 'node:crypto';
import {lexicalCoverage,sourceSignals,retrievalTerms,questionSignals} from './knowledge-signals.mjs';
import {researchUrl,fetchPublicDocument} from './public-document.mjs';
export {researchUrl,publicAddress,fetchPublicDocument,sourceFailureDiagnostic} from './public-document.mjs';
import {evidenceScope,assertScopedInterpretation,selectedSourceText,observedSourceTitle,claimTextProjection} from './learning-scope.mjs';
export {evidenceScope,claimTextProjection} from './learning-scope.mjs';

// Pick one contiguous slice of the observed body, never a generated summary or
// search snippet. A later relevant paragraph can otherwise be lost behind a
// long page introduction. No match keeps the original leading-window behavior.
export function researchExcerpt(text,topic,{maxChars=2800}={}){
  if(typeof text!=='string'||typeof topic!=='string'||!Number.isInteger(maxChars)||maxChars<100||maxChars>2800)throw new Error('INVALID_RESEARCH_EXCERPT');
  const stop=new Set(['the','and','for','with','from','what','how','are','this','that','into','about','using','latest','recent','一个','什么','如何','哪些','最新','研究','资料','问题','了解','相关','学习','是否','以及','可以','进行','方向','内容','来源']);
  const identifiers=new Set(questionSignals(topic).identifiers),terms=[...new Set([...identifiers,...retrievalTerms(topic,{limit:32})].filter(t=>!stop.has(t)&&(!/^\d+$/.test(t)||identifiers.has(t))))].slice(0,32);
  // NFKC can change offsets (for example a ligature). Match on the original
  // lowercase body so every selected offset still addresses exact source text.
  const observed=text.replace(/[A-Z]/g,char=>char.toLowerCase()),candidates=new Set([0]);
  const boundary=start=>{
    start=Math.max(0,Math.min(start,Math.max(0,text.length-maxChars)));
    if(!start)return 0;
    const nearby=text.slice(Math.max(0,start-180),start),last=[...nearby.matchAll(/[。！？!?\n]|\.(?=\s)/gu)].at(-1);
    if(last)return Math.max(0,start-180)+last.index+last[0].length;
    // No nearby sentence boundary: advance past a clipped word instead of
    // presenting a tail such as "nt includes" as the start of source evidence.
    if(start&&/[\p{L}\p{N}_]/u.test(text[start-1])&&/[\p{L}\p{N}_]/u.test(text[start]??'')){
      const next=/\s/u.exec(text.slice(start,start+180));if(next)start+=next.index+1;
    }
    return start;
  };
  for(const term of terms){let at=0;for(let n=0;n<24;n++){at=observed.indexOf(term,at);if(at<0)break;candidates.add(boundary(at-Math.floor(maxChars/5)));candidates.add(boundary(at-maxChars+180));at+=term.length;}}
  const score=start=>{const slice=observed.slice(start,start+maxChars);let value=0;for(const term of terms){let at=0,count=0;const numeric=/^\d+$/u.test(term);while(count<3&&(at=slice.indexOf(term,at))>=0){const found=at;at+=term.length;if(/^[a-z0-9_.+#-]+$/u.test(term)&&(/[a-z0-9_]/u.test(slice[found-1]??'')||/[a-z0-9_]/u.test(slice[at]??'')))continue;count++;}if(count)value+=(4+count)*(identifiers.has(term)?numeric?8:4:1);}for(let n=0;n<terms.length-1;n++){const pair=terms[n]+' '+terms[n+1];if(slice.includes(pair))value+=3;}return value;};
  let start=0,best=score(0);for(const candidate of candidates){const value=score(candidate);if(value>best||value===best&&candidate<start){start=candidate;best=value;}}
  // Keep selection bounded to an exact slice even when a query used fullwidth
  // characters. Query normalization may help term matching; offsets never use it.
  let end=Math.min(text.length,start+maxChars);
  if(end<text.length){
    const window=text.slice(start,end),sentence=[...window.matchAll(/[。！？?]|!(?=\s|$)|\.(?=\s|$)/gu)].at(-1);
    if(sentence&&sentence.index>=maxChars/2)end=start+sentence.index+1;
    else if(/[\p{L}\p{N}_]/u.test(text[end-1])&&/[\p{L}\p{N}_]/u.test(text[end]??'')){const gap=window.lastIndexOf(' ');if(gap>=maxChars*.6)end=start+gap;}
  }
  const excerpt=text.slice(start,end);
  return {excerpt,start,end:start+excerpt.length,selection:start?'query-window':'leading-window'};
}
export async function fetchResearch(source,signal){
  if(researchUrl(source.url).length>1200)throw new Error('SOURCE_URL_TOO_LONG');
  const result=await fetchPublicDocument(source.url,signal),{url}=result;
  if(url.length>1200)throw new Error('SOURCE_URL_TOO_LONG');
  const observed=new URL(url),projection=sourceProjection(result.body,result.type,{fragment:observed.hash,markdown:/\.md(?:own)?$/iu.test(observed.pathname)}),text=projection.text;if(text.length<100)throw new Error('SOURCE_CONTENT_TOO_SHORT');
  let maxChars=2800,selection=researchExcerpt(text,String(source.topic??source.title??''),{maxChars});
  while(JSON.stringify({url,excerpt:selection.excerpt,digest:'0'.repeat(64),fetchedAt:Date.now()}).length>3800&&maxChars>100){maxChars-=100;selection=researchExcerpt(text,String(source.topic??source.title??''),{maxChars});}
  const {excerpt}=selection;
  const metadata=pageMetadata(result.body,result.type);
  return {url,title:metadata.title||source.title,topic:source.topic,excerpt,excerptOffset:selection.start,excerptSelection:selection.selection,contentScope:projection.scope,digest:createHash('sha256').update(text).digest('hex'),digestScope:'observed-extracted-text',fetchedAt:result.fetchedAt,partial:!!result.truncated||text.length>excerpt.length,transportTruncated:!!result.truncated,publishedAt:metadata.publishedAt??null,publishedAtStatus:metadata.publishedAtStatus??'unknown',signals:sourceSignals({url,title:metadata.title||source.title}),...(source.discovery?{discovery:source.discovery}:{})};
}
const outputError=(code,field,reason,extra={})=>Object.assign(new Error(code),{validationDiagnostic:{field,reason,...extra}});
const valueType=value=>value===null?'null':Array.isArray(value)?'array':typeof value;
export function requireOutputText(value,field,max,{code='INVALID_TASK_OUTPUT'}={}){
  const text=value?.[field];
  if(typeof text!=='string')throw outputError(code,field,text===undefined?'required-field-missing':'invalid-field-type',{actualType:valueType(text),expectedType:'string'});
  if(!text.trim())throw outputError(code,field,'empty-string',{length:text.length,maximum:max});
  if(text.length>max)throw outputError(code,field,'field-too-long',{length:text.length,maximum:max});
  return text;
}
// All rejected output paths share a bounded diagnostic envelope. Never retain
// the output, unexpected field names, supplied identifiers or free-form errors.
export function outputDiagnostic(error,{phase='unknown',text='',source=null}={}){
  const knownPhases=new Set(['selection','execution','learning','unknown']),d=error?.validationDiagnostic??{},format=error?.formatDiagnostic;
  const safe={},numeric=['length','maximum','providedCount','allowedCount','unknownCount','unsupportedCount','unexpectedFieldCount','claimIndex','textLength'];
  for(const field of ['field','reason','actualType','expectedType'])if(typeof d[field]==='string'&&/^[a-zA-Z0-9_.:-]{1,100}$/u.test(d[field]))safe[field]=d[field];
  for(const field of numeric)if(Number.isFinite(d[field])&&d[field]>=0)safe[field]=d[field];
  const output={version:1,phase:knownPhases.has(phase)?phase:'unknown',code:/^[A-Z_]{3,64}$/u.test(error?.message??'')?error.message:'OUTPUT_VALIDATION_FAILED',textChars:typeof text==='string'?text.length:0,...safe};
  if(output.code==='INVALID_TOOL_INPUT')return {version:1,phase:output.phase,code:output.code,textChars:output.textChars,...(safeToolInputDiagnostic(d)??{reason:'invalid-tool-input'}),nextAction:'inspect-output-contract'};
  if(typeof d.present==='boolean')output.fieldPresent=d.present;
  if(['implied-first-person-physical','first-person-physical','habitual-first-person-physical','inverted-first-person-physical','first-person-physical-location','unattributed-recovery','english-first-person-physical'].includes(d.rule))output.rule=d.rule;
  if(Number.isSafeInteger(d.start)&&d.start>=0&&d.start<=8192)output.start=d.start;
  if(typeof d.matchHash==='string'&&/^[a-f0-9]{64}$/u.test(d.matchHash))output.matchHash=d.matchHash;
  if(format)output.format=Object.fromEntries(['unquotedKey','singleQuotedKey','startsWithObject','endsWithObject'].map(k=>[k,format[k]===true]));
  if(!output.reason)output.reason=output.code==='INVALID_TASK_OUTPUT'?'output-contract-mismatch':output.code.toLowerCase().replaceAll('_','-');
  if(Array.isArray(d.knownUnexpectedFields))output.knownUnexpectedFields=d.knownUnexpectedFields.filter(k=>['searchQuery','sourceUrl','source','learningIntent','learning_intent','learningPurpose','reason','kind','topicKey','plan','rationale','version','origin'].includes(k)).slice(0,8);
  if(source)output.evidence={availableUnits:typeof source.excerpt==='string'?evidenceUnits(source).length:0,sourcePartial:!!source.partial,semanticVerified:false};
  output.nextAction=output.reason==='invalid-json'?'inspect-json-format':output.code.startsWith('UNSUPPORTED_LEARNING')?'inspect-source-and-claim-evidence':output.code==='UNSUPPORTED_OWNER_SOURCE'?'inspect-owner-evidence-links':'inspect-output-contract';
  return output;
}
export function structured(text){
  if(typeof text!=='string')throw outputError('INVALID_TASK_OUTPUT','output','invalid-field-type',{actualType:valueType(text),expectedType:'string'});
  const trimmed=text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');let value;
  try{value=JSON.parse(trimmed);}catch{throw Object.assign(outputError('INVALID_TASK_OUTPUT','output','invalid-json'),{formatDiagnostic:{unquotedKey:/(?:^|[{,])\s*[A-Za-z_][\w-]*\s*:/u.test(trimmed),singleQuotedKey:/(?:^|[{,])\s*'[^']+'\s*:/u.test(trimmed),startsWithObject:trimmed.startsWith('{'),endsWithObject:trimmed.endsWith('}')}});}
  if(!value||typeof value!=='object'||Array.isArray(value))throw outputError('INVALID_TASK_OUTPUT','output','object-required',{actualType:valueType(value),expectedType:'object'});return value;
}
export function careResult(text,ownerSourceIds=[]){
  return contactDraft(text,ownerSourceIds,'care').text;
}
export function chatResult(text,ownerSourceIds=[]){
  return contactDraft(text,ownerSourceIds,'chat').text;
}
// Some providers typeset the JSON delimiters along with the Chinese message.
// Normalize the envelope only; preserve punctuation and nested quotes in speech.
function contactObject(text){
  try{return structured(text);}catch(error){
    if(error.validationDiagnostic?.reason!=='invalid-json'||text.length>4096)throw error;
    const input=text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
    if(!input.startsWith('{')||!input.endsWith('}')||!/[“：，]/u.test(input))throw error;
    let output='',straight=false,depth=0;
    for(let index=0;index<input.length;index++){
      let char=input[index];
      if((straight||depth)&&char==='\\'){
        output+=input.slice(index,index+2);index++;continue;
      }
      if(straight){
        if(char==='"')straight=false;
      }else if(depth){
        if(char==='"')throw error;
        if(char==='“')depth++;
        if(char==='”'){
          depth--;
          if(depth===0)char='"';
        }
      }else if(char==='“'){
        depth=1;char='"';
      }else if(char==='"')straight=true;
      else if(char==='：')char=':';
      else if(char==='，')char=',';
      output+=char;
    }
    if(depth||straight||output===input)throw error;
    return structured(output);
  }
}
export function contactDraft(text,ownerSourceIds,kind,{reviewPlain=false}={}){
  const code=kind==='chat'?'INVALID_CHAT_OUTPUT':'INVALID_CARE_OUTPUT';
  if(text.trim()==='[WAIT]')return {text:'[WAIT]',ownerSourceIds:[]};
  let value;
  try{value=contactObject(text);}catch(error){
    // Only the publishing workflow may pass unlabelled speech to the independent
    // reviewer. Broken objects, code blocks and control messages stay rejected.
    if(!reviewPlain||error.validationDiagnostic?.reason!=='invalid-json'||text.trimStart().startsWith('[')||/[{}`\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text))throw error;
    requireOutputText({text},'text',600,{code});
    return {text,ownerSourceIds:[],plain:true};
  }
  const allowed=new Set(ownerSourceIds);
  const unexpected=Object.keys(value).filter(k=>!['text','perspective','ownerSourceIds','sourceUse'].includes(k));
  if(unexpected.length)throw outputError(code,'output','unexpected-fields',{unexpectedFieldCount:unexpected.length});
  if(value.perspective!=='agent-to-owner')throw outputError(code,'perspective',value.perspective===undefined?'required-field-missing':'invalid-enum-value',{actualType:valueType(value.perspective)});
  requireOutputText(value,'text',600,{code});
  if(value.sourceUse!==undefined&&!['conversation','external-claim'].includes(value.sourceUse))throw outputError(code,'sourceUse','invalid-enum-value');
  if(!Array.isArray(value.ownerSourceIds)||value.ownerSourceIds.length>4||new Set(value.ownerSourceIds).size!==value.ownerSourceIds.length)throw outputError(code,'ownerSourceIds',!Array.isArray(value.ownerSourceIds)?'array-required':'invalid-reference-count',{actualType:valueType(value.ownerSourceIds),providedCount:Array.isArray(value.ownerSourceIds)?value.ownerSourceIds.length:0,maximum:4});
  const unknownCount=value.ownerSourceIds.filter(id=>typeof id!=='string'||!allowed.has(id)).length;
  if(unknownCount)throw Object.assign(new Error('UNSUPPORTED_OWNER_SOURCE'),{validationDiagnostic:{field:'ownerSourceIds',reason:'outside-request-evidence',providedCount:value.ownerSourceIds.length,allowedCount:allowed.size,unknownCount}});
  // This contact lane has no external evidence. The model identifies a claim
  // in context; a casual mention of a book or an article is fine.
  if(value.sourceUse==='external-claim')return {text:'[WAIT]',ownerSourceIds:[]};
  return {text:value.text,ownerSourceIds:value.ownerSourceIds};
}
export function insightResult(text,{evidenceIds=[]}={}){
  if(text.trim()==='[WAIT]')return '[WAIT]';
  const value=structured(text);
  const unexpected=Object.keys(value).filter(k=>!['text','perspective'].includes(k));
  if(unexpected.length)throw outputError('INVALID_PROACTIVE_OUTPUT','output','unexpected-fields',{unexpectedFieldCount:unexpected.length});
  if(value.perspective!=='agent-proposal')throw outputError('INVALID_PROACTIVE_OUTPUT','perspective',value.perspective===undefined?'required-field-missing':'invalid-enum-value',{actualType:valueType(value.perspective)});
  requireOutputText(value,'text',1200,{code:'INVALID_PROACTIVE_OUTPUT'});
  const references=new Set(evidenceIds.filter(id=>typeof id==='string'&&/^E[1-9]\d*$/.test(id)));
  if([...value.text.matchAll(/\bE[1-9]\d*\b/gu)].some(match=>references.has(match[0])))throw Object.assign(new Error('INTERNAL_EVIDENCE_REFERENCE'),{validationDiagnostic:{field:'text',internalReference:true}});
  return value.text;
}
export function evidenceUnits(source){
  if(typeof source?.excerpt!=='string')throw new Error('INVALID_LEARNING_SOURCE');
  const units=[],text=source.excerpt,segmented=text.replace(/\[![A-Z]+\]/gu,marker=>marker.replace('!','x')),boundaries=[...new Intl.Segmenter('en',{granularity:'sentence'}).segment(segmented)].map(row=>row.index+row.segment.length),starts=new Set([0,...boundaries]),ends=new Set(boundaries);
  for(let offset=0;offset<text.length;){
    let end=Math.min(offset+240,text.length);
    const sentenceEnd=boundaries.find(at=>at>=offset+8&&at<=end);
    if(sentenceEnd)end=sentenceEnd;
    else if(end<text.length&&/[\p{L}\p{N}_]/u.test(text[end-1])&&/[\p{L}\p{N}_]/u.test(text[end]??'')){const gap=text.slice(offset,end).lastIndexOf(' ');if(gap>=120)end=offset+gap+1;}
    if(end<text.length&&text.length-end<8){if(ends.has(end)){if(text.length-offset<=240)end=text.length;}else end-=8-(text.length-end);}
    const start=offset;
    units.push({id:'E'+(units.length+1),quote:text.slice(start,end),start,end,sentenceStart:starts.has(start),sentenceEnd:ends.has(end)});offset=end;
  }
  return units;
}
function assertClaimEvidence(text,quote,field='claims.text'){
  const normalized=value=>value.normalize('NFKC').replace(/(?<=\d),(?=\d{3}(?:\D|$))/g,'').replace(/\s+/g,' ').trim();
  const observed=normalized(quote),numbers=new Set(observed.match(/\d+(?:\.\d+)?/g)??[]);
  const unsupportedNumbers=(normalized(text).match(/\d+(?:\.\d+)?/g)??[]).filter(number=>!numbers.has(number));
  if(unsupportedNumbers.length)throw Object.assign(new Error('UNSUPPORTED_LEARNING_EVIDENCE_COVERAGE'),{validationDiagnostic:{field,reason:'number-outside-evidence',unsupportedCount:unsupportedNumbers.length}});
  for(const match of text.matchAll(/[“"]([^”"\n]{8,120})[”"]/gu))if(!observed.toLowerCase().includes(normalized(match[1]).toLowerCase()))throw Object.assign(new Error('UNSUPPORTED_LEARNING_EVIDENCE_COVERAGE'),{validationDiagnostic:{field,reason:'quotation-outside-evidence',unsupportedCount:1}});
}
function evidenceError(reason,providedCount,allowedCount){
  return Object.assign(new Error('UNSUPPORTED_LEARNING_EVIDENCE'),{validationDiagnostic:{field:'claims.evidenceIds',reason,providedCount,allowedCount}});
}
// Normalize only explicit E identifiers. These are formatting-equivalent
// references, not model repair: bare numbers, ranges and unknown IDs never gain
// evidence. Canonical order is safe because the same exact contiguous span is
// bound below, independently of the order in which it was cited.
export function normalizeEvidenceReferences(value,units,{singular=false}={}){
  let raw=value;
  if(typeof raw==='string'){
    if(raw.length>120)throw evidenceError('invalid-reference-format',null,units.length);
    raw=raw.normalize('NFKC').trim();
    if(raw.startsWith('[')&&raw.endsWith(']'))raw=raw.slice(1,-1).trim();
    raw=raw.split(/[,、]/u);
  }
  if(!Array.isArray(raw)||!raw.length||raw.length>3||singular&&raw.length!==1)throw evidenceError('invalid-reference-count',Array.isArray(raw)?raw.length:null,units.length);
  const ids=raw.map(id=>{
    if(typeof id!=='string'||id.length>40)throw evidenceError('invalid-reference-format',raw.length,units.length);
    let normalized=id.normalize('NFKC').trim();if(normalized.startsWith('[')&&normalized.endsWith(']'))normalized=normalized.slice(1,-1).trim();
    const match=/^E\s*([1-9]\d{0,4})$/iu.exec(normalized);
    if(!match)throw evidenceError('invalid-reference-format',raw.length,units.length);
    return 'E'+match[1];
  });
  if(new Set(ids).size!==ids.length)throw evidenceError('duplicate-reference',ids.length,units.length);
  const evidence=new Map(units.map((unit,index)=>[unit.id,{...unit,index}]));
  if(ids.some(id=>!evidence.has(id)))throw evidenceError('outside-source-evidence',ids.length,units.length);
  ids.sort((a,b)=>evidence.get(a).index-evidence.get(b).index);
  if(ids.some((id,index)=>index>0&&evidence.get(id).index!==evidence.get(ids[index-1]).index+1))throw evidenceError('non-contiguous-reference',ids.length,units.length);
  return ids;
}
export function learningResult(text,source,{strictSelection=false}={}){
  const value=structured(text),keys=['title','summary','claims','relevance','question','share','evidenceStatus'];
  if(value.evidenceStatus==='insufficient'){
    const unexpected=Object.keys(value).filter(k=>!['evidenceStatus','reason'].includes(k));
    if(unexpected.length)throw outputError('INVALID_TASK_OUTPUT','output','unexpected-fields',{unexpectedFieldCount:unexpected.length});
    requireOutputText(value,'reason',300);
    return value;
  }
  if(value.evidenceStatus!==undefined&&value.evidenceStatus!=='sufficient'||source.discovery&&value.evidenceStatus!=='sufficient')throw outputError('INVALID_TASK_OUTPUT','evidenceStatus',value.evidenceStatus===undefined?'required-field-missing':'invalid-enum-value',{actualType:valueType(value.evidenceStatus)});
  const unexpected=Object.keys(value).filter(k=>!keys.includes(k));if(unexpected.length)throw outputError('INVALID_TASK_OUTPUT','output','unexpected-fields',{unexpectedFieldCount:unexpected.length});
  for(const k of ['title','summary','relevance','question','share'])requireOutputText(value,k,({title:100,summary:800,relevance:400,question:240,share:600}[k]));
  if(!Array.isArray(value.claims)||!value.claims.length||value.claims.length>4)throw outputError('INVALID_LEARNING_CLAIM_COUNT','claims',!Array.isArray(value.claims)?'array-required':'claim-count-out-of-range',{actualType:valueType(value.claims),providedCount:Array.isArray(value.claims)?value.claims.length:0,maximum:4});
  const modelDraft={version:1,role:'unverified-agent-learning-draft',externalEvidence:false,knowledge:false,semanticVerified:false,title:value.title,summary:value.summary,relevance:value.relevance,question:value.question,share:value.share,claims:[]};
  const units=evidenceUnits(source),evidence=new Map(units.map((u,index)=>[u.id,{...u,index}]));
  value.claims=value.claims.map((c,claimIndex)=>{
    try{requireOutputText(c,'text',400,{code:'INVALID_LEARNING_CLAIM_TEXT'});}catch(error){error.validationDiagnostic.claimIndex=claimIndex;error.validationDiagnostic.field='claims.text';throw error;}
    modelDraft.claims.push({claimIndex,text:c.text});
    if(Object.hasOwn(c,'evidenceId')||Object.hasOwn(c,'evidenceIds')){
      if(Object.hasOwn(c,'evidenceId')&&Object.hasOwn(c,'evidenceIds'))throw evidenceError('ambiguous-reference-fields',null,units.length);
      if(Object.keys(c).some(k=>!['text','evidenceId','evidenceIds','quote'].includes(k)))throw evidenceError('unexpected-reference-field',null,units.length);
      const singular=Object.hasOwn(c,'evidenceId'),ids=normalizeEvidenceReferences(singular?c.evidenceId:c.evidenceIds,units,{singular});
      const selected=ids.map(id=>evidence.get(id));
      const block=source.excerpt.slice(selected[0].start,selected.at(-1).end);let start=selected[0].start,end=selected.at(-1).end,quote=block;
      if(Object.hasOwn(c,'quote')){
        if(typeof c.quote!=='string'||c.quote.length<8||c.quote.length>400||!block.includes(c.quote)||block.indexOf(c.quote)!==block.lastIndexOf(c.quote))throw evidenceError('ambiguous-or-invalid-selected-span',ids.length,units.length);
        quote=c.quote;start+=block.indexOf(quote);end=start+quote.length;
        const word=char=>/[\p{L}\p{N}_]/u.test(char??'');
        if(word(source.excerpt[start-1])&&word(quote[0])||word(source.excerpt[end])&&word(quote.at(-1)))throw evidenceError('selected-span-cuts-word',ids.length,units.length);
      }else if(strictSelection&&(!selected[0].sentenceStart||!selected.at(-1).sentenceEnd))throw evidenceError('partial-sentence-selection',ids.length,units.length);
      const scope=evidenceScope(source,{start,end});
      // In strict mode the only knowledge is the actual selected source span.
      // The independent review sees its full surrounding text before storage.
      // Older interpretation records still require their evidence checks.
      if(!strictSelection){assertClaimEvidence(c.text,quote);assertScopedInterpretation(c.text,scope,quote);}
      return {text:selectedSourceText(quote,{claimIndex}),quote,evidenceIds:ids,...(scope.types.length?{scope}:{}),textRole:'observed-source-excerpt'};
    }
    if(strictSelection)throw evidenceError('explicit-unit-selection-required',null,units.length);
    if(Object.keys(c).some(k=>!['text','quote'].includes(k)))throw outputError('UNSUPPORTED_LEARNING_CLAIM','claims','unexpected-claim-fields',{claimIndex,unexpectedFieldCount:Object.keys(c).filter(k=>!['text','quote'].includes(k)).length});
    if(typeof c.quote!=='string'||c.quote.length<8||c.quote.length>200||!source.excerpt.includes(c.quote))throw outputError('UNSUPPORTED_LEARNING_CLAIM','claims.quote',typeof c.quote!=='string'?'quote-string-required':c.quote.length<8||c.quote.length>200?'quote-length-out-of-range':'quote-outside-source',{claimIndex,length:typeof c.quote==='string'?c.quote.length:0,maximum:200});
    assertClaimEvidence(c.text,c.quote);
    const offsets=[...source.excerpt.matchAll(new RegExp(c.quote.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'g'))].map(match=>match.index),scopes=offsets.map(start=>evidenceScope(source,{start,end:start+c.quote.length}));
    // Repeated identical quotations may have different applicability. Legacy
    // quote-only output cannot choose the unscoped occurrence to evade a cue.
    const scope={version:1,types:[...new Set(scopes.flatMap(item=>item.types))],cues:scopes.flatMap(item=>item.cues).slice(0,6),semanticVerified:false};assertScopedInterpretation(c.text,scope,c.quote);
    return {text:selectedSourceText(c.quote,{claimIndex}),quote:c.quote,...(scope.types.length?{scope}:{}),textRole:'observed-source-excerpt'};
  });
  // Titles and narrative are model drafts too. A non-factual purpose label
  // must not be mistaken for a literal source quotation, and free model prose
  // must not become knowledge simply because it has no numbers or quotes.
  value.title=observedSourceTitle(source);
  const {text:summary,...summaryProjection}=claimTextProjection(value.claims,{maxChars:800});
  value.summary=summary;value.summaryProjection=summaryProjection;
  value.relevance='仅保留本次已选择的来源原文；原模型解释与用途草稿尚未核验。';
  value.question='接下来还需要核对哪些不同来源或适用边界？';
  value.share='最近在核对一份资料，先记下原文，等有合适的话题再聊。';
  value.modelDraft=modelDraft;
  value.knowledgeProjection={version:1,method:'whole-selected-source-spans',claimTextRole:'observed-source-excerpt',modelDraftIsKnowledge:false,semanticVerified:false};
  value.narrativeProvenance={version:2,title:'observed-source-title',summary:'selected-source-excerpt-projection',claims:'selected-source-excerpts',relevance:'neutral-compilation-not-source-fact',share:'neutral-compilation-not-message',question:'neutral-review-proposal',modelDraft:'unverified-agent-draft-not-knowledge',semanticVerified:false};
  // Exact observed text proves traceability, not source truth, question
  // coverage, independent agreement or the validity of a model explanation.
  return value;
}

export function learningCoverage(result,source,researchQuestion=source?.topic??''){
  const claims=Array.isArray(result?.claims)?result.claims:[],signals=source?.signals??sourceSignals(source),evidence=new Set(claims.flatMap(c=>c.evidenceIds??[]));
  const projected=result?.knowledgeProjection?.method==='whole-selected-source-spans';
  return {version:1,researchQuestion:String(researchQuestion).slice(0,240),status:'source-linked-partial',supportedClaimCount:claims.length,evidenceCount:evidence.size||claims.filter(c=>typeof c.quote==='string').length,sourceCount:1,semanticVerified:false,...(projected?{claimTextRole:'observed-source-excerpt',exactSelectedSourceText:true,modelDraftIsKnowledge:false}:{}),lexicalQuestionCoverage:lexicalCoverage(researchQuestion,claims.map(c=>c.text+' '+(c.quote??'')).join(' ')),sourceType:signals.type,sourceSignals:signals,scope:projected?'Whole selected excerpts from one observed source; source truth, question coverage, independent agreement, model explanations and real-world effect are not established.':'Traceable interpretation of one observed source; question coverage, independent agreement and real-world effect are not established.'};
}

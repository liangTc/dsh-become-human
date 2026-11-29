export const preferenceKey=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'').replace(/[。！!，,；;]+$/gu,'');

export function quotedPreferenceSupported(payload,body){
  const {value,ownerQuote,polarity}=payload;
  return payload.entity==='user'&&payload.predicate==='preference'&&
    typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=80&&
    typeof ownerQuote==='string'&&ownerQuote.length<=240&&ownerQuote.length>value.length&&
    ownerQuote.includes(value)&&body.includes(ownerQuote)&&
    (polarity===undefined||polarity==='dislike');
}

export const preferenceKey=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'').replace(/[。！!，,；;]+$/gu,'');

// A model can quote only the words after “她说” and still produce a
// verbatim substring. Verify the surrounding clause as well as the quote.
function ownerAttribution(body,quote){
  const pos=body.indexOf(quote);
  if(pos<0||body.indexOf(quote,pos+1)>=0)return false;
  const left=body.slice(0,pos).split(/[。！!？?\n；;]/u).at(-1);
  const clause=(left+quote).trim();
  if(/[“「『"'‘]/u.test(left)||/[?？]/u.test(quote)||/^(?:如果|假如|比如|例如|转述|转发|假设)|(?:举例|才怪|开玩笑|替.{1,6}说的)/u.test(clause))return false;
  if(/(?:他|她|同事|朋友|老板|客户|家人|妹妹|弟弟|姐姐|哥哥|爸爸|妈妈|对象|[小老][\p{Script=Han}])(?:自己|也|还|最|很|更|总是|一直|其实|特别|不|的)?(?:喜欢|爱|讨厌|偏好|说|表示|想要|要求|习惯)/u.test(clause)&&!/[，,](?:但)?我(?:自己)?(?:喜欢|爱|偏好|更|讨厌|不喜欢)/u.test(clause))return false;
  if(/(?:是|买|带|送|留)?给(?:他|她|我?妹|我?弟|我?姐|我?哥|我?爸|我?妈|朋友|同事|家人|客户)/u.test(quote))return false;
  const right=body.slice(pos+quote.length).split(/[，,。！!？?\n；;]/u)[0];
  if(/^(?:是|那是)?给(?:他|她|我?妹|我?弟|我?姐|我?哥|我?爸|我?妈|朋友|同事|家人|客户)/u.test(right))return false;
  return !/(?:说|表示|原话|要求|发来)[：:]\s*[^。！？]*$/u.test(left);
}

export function quotedPreferenceSupported(payload,body){
  const {value,ownerQuote,polarity}=payload;
  return payload.entity==='user'&&payload.predicate==='preference'&&
    typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=80&&
    typeof ownerQuote==='string'&&ownerQuote.length<=240&&ownerQuote.length>value.length&&
    ownerQuote.includes(value)&&ownerAttribution(body,ownerQuote)&&
    (polarity===undefined||polarity==='dislike');
}

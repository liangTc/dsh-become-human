import {quietOffset} from './quiet-hours.mjs';

// Lookup vocabulary only. A related term can locate an original passage but
// never substitute for an exact quote, identity, or a confirmed fact.
const topics=[
 ['负责人','由谁负责','谁负责','谁接手','谁在跟','负责同事','联系人','对接人','交给谁','谁来管','负责'],
 ['预算','经费','预估费用','费用上限'],['进度','进展','完成度','完成了多少','完成了','已完成','做到哪'],
 ['截止日期','截止时间','交付日期','交付时间','何时交付','什么时候交付','哪天交','工期'],
 ['报销','报账','费用申请','差旅费'],['结算','对账','核账','账单','账目'],
 ['报表','导出','表格','电子表格','数据表','excel','csv'],
 ['网页','页面','加载','转圈','白屏','打开网站'],['通知','推送','消息提醒','提醒消息','消息重复'],
 ['发票','开票','票据','抬头'],['登录','登陆','登不进','账号','账户','认证失败'],
 ['包裹','快递','物流','运单','配送','送货'],['会议','开会','例会','周会','碰头会'],
 ['崩溃','闪退','异常退出','意外退出','死机','crash'],['更新','升级','新版本','新版'],
 ['故障','报错','错误信息','异常信息','出错'],['修复','修好','解决','处理好了'],
 ['密码提示','暗号','口令提示'],['交接号','交接编号','移交编号'],
 ['喜欢','偏好','爱喝','爱吃','最爱','爱好','讨厌','不喜欢'],['薪酬','工资','薪水'],
 ['地址','地点','位置','在哪儿','在哪里'],['约定','约好','说好'],['安排','计划','打算'],
 ['订单','下单','订购'],['附件','文件','文档'],['测试','验收','验证'],
 ['出行','行程','旅行','出差'],['请假','休假','年假'],['预约','预订','预定'],
 ['部署','上线','发布'],['费用','花费','开销','支出'],['缓存','cache'],
];
export function topicAlternatives(input){
  const s=norm(input),set=new Set();
  for(const group of topics){
    if(!group.some(word=>s.includes(word)))continue;
    for(const word of group)if(!s.includes(word))set.add(word);
    if(set.size>=8)break;
  }
  return [...set].slice(0,8);
}
const byLength=topics.flatMap((words,i)=>words.map(word=>({word,i}))).sort((a,b)=>b.word.length-a.word.length);
const norm=value=>String(value??'').normalize('NFKC').toLowerCase().trim();
const comparison=/(?:最初|第一次|一开始|最早|起初|以前|之前|原来|过去).{0,5}(?:最近|最新|现在|后来|最后|目前|如今)|前后变化|变化过程/u;
const first=/(?:最早|最初|起初|首次|第一次|一开始)/u;
const current=/(?:最近|最新|最后|现在|当前|目前|如今|更新后|改成|更正后)/u;
const single=/(?:上一次|上次|上一回|上回)/u;
const dayPrefix=/^(今天|今日|昨[天日]|前天|大前天|上周|本周|这周|上个月|这个月|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?|\d{1,2}月\d{1,2}[日号])/u;
const lead=/^(?:请问|请|麻烦|帮我|能否|能不能|回忆一下|查一下|找一下|查查|你还记得|还记得|记得|我之前说的|之前说过的|关于|当时|之前提到的|我说过的|想问下)[，, ]*/u;
const tails=/(?:究竟|到底|大概|各)?(?:是|有|叫|为|都)?(?:什么(?:情况|时候)?|怎么样|怎么了|如何|谁|多少|哪[天个里位]|怎样|有没有变|是什么时候|是什么来着)?(?:来着|了|吗|呢|啊|呀|吧)*$/u;
const family='(?:妹妹|弟弟|姐姐|哥哥|妈妈|爸爸|母亲|父亲|女儿|儿子|外婆|外公|爱人|妻子|丈夫|朋友|同事|同学|室友|老板|客户|老师)';
const relative=new RegExp('^(?:我(?:的)?)?('+family+')(?:在|到|去|的|最|喜欢|爱|吃|喝|点|买)','u');
const alias=new RegExp('^(?:我(?:的)?)?('+family+')(?:的名字是|又叫|也叫|叫做|叫|名叫|是|小名叫)([\\p{Script=Han}a-z0-9]{2,12})[。!！]?$','u');
const temporalNoise=/(?:最初|第一次|首次|一开始|最早|起初|以前|原来|之前|过去|上一次|上次|上一回|上回|这次|那次|最近|最新|最后|现在|当前|目前|如今|后来|更正后|前后变化|变化过程)/gu;
const strip=s=>s.replace(/^(?:的|和|与|跟|及|分别|再|那次|那条|那个|那项|这项|当时|关于|关于我|我提到的)+/u,'').replace(/(?:的|和|与|跟|及|那次|这次|那条|那个|那项|这个|各|是|曾经|问题|情况|分别)+$/u,'');
function local(t,s){return new Date(t+quietOffset(s,t)*60000);}
function dayOf(t,s){return local(t,s).toISOString().slice(0,10);}
function rangeFor(when,now,settings){
  const today=dayOf(now,settings),d=new Date(today),day=86400000;
  if(!when)return ()=>true;
  if(when.endsWith('周')){
    const start=Date.parse(today)-((d.getUTCDay()+6)%7+(when==='上周'?7:0))*day;
    return t=>{const x=Date.parse(dayOf(t,settings));return x>=start&&x<start+7*day;};
  }
  if(when.endsWith('个月')){
    if(when==='上个月'){d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-1);}
    const month=d.toISOString().slice(0,7);
    return t=>dayOf(t,settings).startsWith(month);
  }
  const numbers=when.match(/\d+/gu)?.map(Number);
  let target;
  if(numbers){
    const [year,month,day]=numbers.length===3?numbers:[d.getUTCFullYear(),...numbers];
    const date=new Date(Date.UTC(year,month-1,day));
    if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return ()=>false;
    target=date.toISOString().slice(0,10);
  }else target=new Date(d.getTime()-day*({昨天:1,昨日:1,前天:2,大前天:3}[when]??0)).toISOString().slice(0,10);
  return t=>dayOf(t,settings)===target;
}
function splitTopic(s){
  const groups=[];
  for(const {word,i} of byLength){
    const pos=s.indexOf(word);
    if(pos>=0&&!groups.some(x=>x.i===i||pos<x.end&&pos+word.length>x.pos))groups.push({i,pos,end:pos+word.length,word});
  }
  groups.sort((a,b)=>a.pos-b.pos);
  const topic=groups[0];
  if(topic){
    const subject=/^(?:由谁负责|谁负责|谁接手|谁在跟|谁来管)$/u.test(topic.word)&&!topic.pos?strip(s.slice(topic.end)):strip(s.slice(0,topic.pos));
    const alternatives=topics[topic.i];
    return {subject,terms:alternatives,keyword:topic.word,extra:groups.slice(1,4).map(x=>topics[x.i])};
  }
  const parts=s.split('的').map(strip).filter(part=>part.length>=2);
  if(parts.length!==2)return null;
  return {subject:parts[0],terms:[parts[1]],keyword:parts[1],extra:[]};
}

export function planRecallQuery(input,{now=Date.now(),settings={timeZoneOffsetMinutes:480}}={}){
  let s=norm(input);
  // Preserve the original AND contract and explicitly quoted phrases.
  if(!s||s.length>120||/\s|[“”「」『』"'‘’]|逐字|原话|原文/u.test(s))return null;
  const question=/[?？]|什么|多少|谁|哪位|何时|怎么样|如何|记得|查一下/u.test(s);
  s=s.replace(/[?？。!！]+$/u,'').replace(lead,'').replace(lead,'');
  const when=s.match(dayPrefix)?.[0];
  if(when)s=s.slice(when.length);
  const order=comparison.test(s)?'both':first.test(s)?'first':current.test(s)||single.test(s)?'last':null;
  const person=s.match(relative)?.[1],priorSubject=s.match(/^(.{2,30}?)(?:上一次|上次|上一回|上回|那次)/u)?.[1];
  if(!question&&!order&&!when)return null;
  s=strip(s.replace(temporalNoise,'').replace(tails,''));
  let topic;
  if(person){
    const rest=s.slice(s.indexOf(person)+person.length);
    const action=/^(?:在|去|到)(.+?)(点|吃|喝|买|住|订|选|拿|借|看)(?:的|了|过)?$/u.exec(rest);
    if(action)topic={subject:action[1],terms:[action[2]],keyword:action[2],extra:[],action:true};
    else topic=splitTopic(strip(rest));
  }else topic=splitTopic(s);
  if(priorSubject&&topic&&!person)topic.subject=strip(priorSubject);
  if(!topic||topic.subject.length>45)return null;
  const openSubject=!topic.subject&&!person&&!!order&&topic.keyword.length>=2;
  if(topic.subject.length<2&&!person&&!openSubject&&!(when&&topic.keyword.length>=2))return null;
  topic.openSubject=openSubject;
  return {...topic,person,when,order,within:rangeFor(when,now,settings)};
}

export const recallAlias=normalized=>alias.test(normalized.trim());
export function possibleRecall(plan,text){
  const value=norm(text);
  return (!plan.subject||value.includes(plan.subject))&&plan.terms.some(term=>value.includes(term))||!!plan.person&&alias.test(value);
}
export const reportedSpeech=text=>/(?:转述|转发|听说|原话是|引用[:：]|(?:群里|[他她]|有人)(?:说|提到)|说[：:“「『"]|[“「『].*?[”」』])/u.test(text);
const unusableStatement=text=>/[?？]$/u.test(text)||/^(?:如果|假如|假设|举例|比如|转述|转发)/u.test(text);
function topicScore(plan,text,person){
  // Require the object and its predicate in the same clause. Prefixes
  // shared by two names are insufficient evidence of the same object.
  let best=0;
  for(const clause of text.split(/[。！!？?，,；;\n]/u)){
    if(!clause)continue;
    if(plan.subject){
      const pos=clause.indexOf(plan.subject);
      if(pos<0)continue;
      const before=clause.slice(0,pos),after=clause.slice(pos+plan.subject.length);
      if(after&&!plan.terms.some(t=>after.startsWith(t))&&!/^(?:的|项目|工程|这[个项次]|那[个项次]|由|交给|最近|刚|在|已|又|现在|目前|上[周次月]|昨[天晚]|前天|今天|新|老|[：: /·-])/u.test(after))continue;
      if(before&&/[\p{Script=Han}a-z0-9]$/u.test(before)&&!/(?:在|到|去|说|看|查|是|关于|负责|处理|昨[天晚]|前天|今天|昨天的|现在|更正|之前|给|了|的)$/u.test(before))continue;
    }
    best=Math.max(best,clauseScore(plan,clause,person));
  }
  return unusableStatement(text)?0:best;
}
function clauseScore(plan,text,person){
  if(unusableStatement(text))return 0;
  if(person&&!text.includes(person))return 0;
  if(plan.subject&&!text.includes(plan.subject))return 0;
  if(plan.action&&!text.includes(plan.subject+plan.keyword))return 0;
  const hit=plan.terms.find(word=>text.includes(word));
  if(!hit)return 0;
  const extra=plan.extra.filter(words=>words.some(word=>text.includes(word))).length;
  return (text.includes(plan.keyword)?4:2)+extra*3+(text.includes(plan.subject+hit)||text.includes(plan.subject+'的'+hit)?1:0);
}

// Input is limited to the active canonical owner scope before ranking.
// Alias declarations are returned alongside the event. Ambiguous names
// deliberately do not produce inferred identity links.
export function rankRecall(plan,rows,{limit=8,association}={}){
  if(association?.ambiguous)return {ids:[],ambiguous:true,uncertainTopic:false};
  const names=new Map(),aliases=[];
  if(plan.person&&!association)for(const row of rows){
    if(row.ownerChannel!=='web')continue;
    const pair=norm(row.text).match(alias);
    if(!pair)continue;
    const [,relation,name]=pair;
    if(!names.has(name))names.set(name,new Set());
    names.get(name).add(relation);
    if(relation===plan.person)aliases.push({name,row});
  }
  const unambiguous=new Set(aliases.map(x=>x.name)).size===1&&names.get(aliases[0]?.name)?.size===1;
  const link=unambiguous?aliases.at(-1):null;
  const ranked=[];
  for(const row of rows){
    if(!plan.within(row.time)||((plan.person||association)&&reportedSpeech(row.text)))continue;
    const text=norm(row.text);
    let score,via;
    if(association){
      const alias=association.bySource.get(row.id);
      if(!alias)continue;
      // Manual membership constrains the exact sources. An alias does not
      // label other messages containing the same string or quoted speech.
      score=topicScore(plan.person?plan:{...plan,subject:alias},text,plan.person?alias:undefined);
    }else score=topicScore(plan,text,plan.person);
    if(!score&&link&&row.ownerChannel==='web'&&limit>=2){score=topicScore(plan,text,link.name);if(score)via=link.row.id;}
    if(score)ranked.push({id:row.id,score,at:row.time,index:row.index,via});
  }
  ranked.sort((a,b)=>a.at-b.at||a.index-b.index);
  let selected;
  const uncertainTopic=plan.openSubject&&ranked.length>1;
  if(uncertainTopic)selected=ranked.slice().reverse();
  else if(plan.order==='both')selected=ranked.length>1?[ranked[0],ranked.at(-1)]:ranked;
  else if(plan.order==='first')selected=ranked.slice(0,1);
  else if(plan.order==='last')selected=ranked.slice(-1);
  else selected=ranked.sort((a,b)=>b.score-a.score||b.at-a.at||b.index-a.index);
  const result=new Set();
  for(const row of selected){
    if(row.via&&!result.has(row.via)&&result.size+2>limit)continue;
    if(row.via)result.add(row.via);
    result.add(row.id);
    if(result.size>=limit)break;
  }
  return {ids:[...result],ambiguous:!!aliases.length&&!unambiguous,uncertainTopic};
}

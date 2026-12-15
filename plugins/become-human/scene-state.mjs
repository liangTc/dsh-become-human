import {createHash} from 'node:crypto';
import {quietOffset} from './quiet-hours.mjs';

const minute=60000,day=1440*minute;
const limits={action:[2,10],availability:[15,60],situation:[360,720]};
const slots=[...Object.keys(limits),'meeting-hold','time-hold','contact-hold'];
const hash=body=>createHash('sha256').update(JSON.stringify(body)).digest('hex');
function number(text){
  if(/^[0-9]+$/u.test(text))return Number(text);
  const digits='零一二三四五六七八九',parts=text.replace('两','二').split('十');
  if(parts.some(part=>part.length>1||!digits.includes(part))||parts.length>2)return NaN;
  return parts.length===1?digits.indexOf(parts[0]):(parts[0]?digits.indexOf(parts[0]):1)*10+digits.indexOf(parts[1]);
}

// Convert an explicit wall-clock deadline in the owner's zone. Choose the
// later occurrence on a fall-back boundary and never end a hold early.
function deadline(match,at,settings){
  const [,date,period,h,m]=match;
  let hour=number(h),minutes=m==='半'?30:number(m??'0');
  if(!Number.isInteger(hour)||hour>23||!Number.isInteger(minutes)||minutes>59)return;
  if(/下午|晚/u.test(period??date)&&hour<12)hour+=12;
  if(hour===12&&/凌晨|早/u.test(period??date))hour=0;
  const local=at+quietOffset(settings,at)*minute;
  let wall=Math.floor(local/day)*day+(hour*60+minutes)*minute;
  if(date?.startsWith('明'))wall+=day;
  else if(!date&&wall<local)wall+=day;
  const offsets=[quietOffset(settings,wall-day),quietOffset(settings,wall+day)];
  const choices=offsets.map(offset=>wall-offset*minute).filter(t=>t+quietOffset(settings,t)*minute===wall);
  if(choices.length)return Math.max(...choices);
  // Nonexistent local time at a spring-forward transition.
  for(let t=wall-Math.max(...offsets)*minute;t<=wall-Math.min(...offsets)*minute;t+=minute)
    if(t+quietOffset(settings,t)*minute>=wall)return t;
}

const timed=/^(?:请|在|到|直到)?(明早|明晚|明天|今天|今晚)?(早上|上午|凌晨|中午|下午|晚上)?([零一二两三四五六七八九十\d]{1,3})(?:点|时|:|：)(半|[零一二三四五六七八九十\d]{1,3})?分?(?:以|之)?前(?:请)?(?:先|都|再)?(?:别|不要|不用|不许)(?:再|主动)?(?:联系|打扰|找|叫醒|发消息给)我[啦了吧]?$/u;
const quotes=/[“”「」『』《》"'‘’\x60]/u;
export function sceneReadings(body,at,settings={timeZoneOffsetMinutes:480}){
  const readings=new Map();
  // Prefer omission to interpreting a forwarded instruction as consent.
  if(!body||quotes.test(body)||/转发|转述|【引用|(?:他|她|同事|客户|朋友|老板|妹妹|妈妈|有人|对方)说|(?:说|表示|发来|原话)[：:]|(?:假如|假设|如果|比如|举例)/u.test(body))return [];
  let meeting=false;
  for(const part of body.matchAll(/[^，,。！!；;\n？?]+/gu)){
    const text=part[0].trim();
    if(!text||/[?？]/u.test(body[part.index+part[0].length]??''))continue;
    const start=part.index+part[0].indexOf(text),end=start+text.length;
    const set=(slot,value,until)=>{
      const ttl=limits[slot];
      readings.set(slot,{slot,value,start,end,soft:ttl?at+ttl[0]*minute:null,hard:ttl?at+ttl[1]*minute:until??null});
    };
    const s=text.replace(/^(?:更正一下|说错了|其实|刚才说错了)[：: ]*/u,'');
    if(/^(?:我|我现在)(?:先|现在|这就)?去倒(?:一?杯)?水[啦了哈]?$/u.test(s))set('action','getting-water');
    if(/^(?:我)?(?:倒完水了|水倒好了|不去倒水了|回来了)$/u.test(s))set('action','clear');
    if(/^(?:我|我这边)?(?:现在|这会儿|此刻)?(?:正|正在|在)开会(?:中|呢|了)?$/u.test(s)||/^(?:我)?开会中$/u.test(s)){
      set('availability','meeting');meeting=true;
    }
    if(/^(?:我|我这边)?(?:现在|这会儿|暂时)?(?:接不了|不能接|不方便接)电话[了呢]?$/u.test(s))set('availability','cannot-take-call');
    if(/^(?:我)?(?:现在|已经|刚才|刚)?(?:散会了|会开完了|开完会了|会议结束了|会结束了|会议取消了|没在开会|不在开会(?:了)?)$/u.test(s)){
      set('availability','clear');set('meeting-hold','clear');meeting=false;
    }
    if(/^(?:我)?(?:现在|已经)?(?:可以接电话了|有空了|没在忙)$/u.test(s))set('availability','clear');
    if(/^(?:我|今天|我今天|我现在|这两天|我这两天)(?:正在|在|还在)出差(?:中|呢)?$/u.test(s))set('situation','travel');
    if(/^(?:我)?(?:今天|现在|已经)?(?:没(?:有|在)?出差|出差结束了|出差回来了|不在出差了)$/u.test(s))set('situation','clear');
    if(/^(?:等(?:我)?)?(?:散会|开完会|会议结束|会结束)(?:以后|之后|后|了)?再(?:聊|联系(?:我)?|找我)[吧哈]?$/u.test(s)||
       meeting&&/^(?:等)?结束(?:以后|之后|后|了)?再(?:聊|联系(?:我)?|找我)[吧哈]?$/u.test(s))set('meeting-hold','after-meeting');
    const when=timed.exec(s);
    if(when){
      const until=deadline(when,at,settings);
      if(until>at)set('time-hold','until',until);
    }
    if(/^(?:请)?(?:暂时|先|以后)?(?:别|不要|不用)(?:再|主动)?(?:联系我|打扰我|找我|给我发消息)[了吧]?$/u.test(s))set('contact-hold','until-released');
    if(/^(?:你)?(?:现在|以后)?(?:可以(?:再|主动)?(?:联系我|找我|给我发消息)了|恢复主动联系|解除免打扰)$/u.test(s))
      for(const slot of slots.slice(3))set(slot,'clear');
  }
  return [...readings.values()];
}

export class OwnerScenes {
  constructor(domain){
    this.domain=domain;this.db=domain.db;
    this.db.exec('CREATE TABLE IF NOT EXISTS owner_scene(agent TEXT,source TEXT,slot TEXT,value TEXT,from_char INTEGER,to_char INTEGER,occurred INTEGER,zone TEXT,offset INTEGER,soft INTEGER,hard INTEGER,source_hash TEXT,PRIMARY KEY(agent,source,slot));CREATE INDEX IF NOT EXISTS owner_scene_latest ON owner_scene(agent,slot,occurred DESC)');
  }
  observe(agent,source){
    const d=this.domain,row=this.db.prepare("SELECT * FROM source_record WHERE agent=? AND id=? AND root=id AND kind='user' AND namespace='real' AND status='active'").get(agent,source);
    if(!row||!Number.isSafeInteger(row.occurred)||hash(row.body)!==row.hash||!d.sourceUsable(agent,source)||d.sourceIsDevelopmentTest(agent,source))return;
    const settings=d.journal.autonomy?.settings(agent)??{timeZoneOffsetMinutes:480,...d.journal.value(agent,'autonomySettings',{})};
    const zone=settings.quietTimeZone??null,offset=quietOffset(settings,row.occurred);
    for(const r of sceneReadings(row.body,row.occurred,settings)){
      this.db.prepare('INSERT OR IGNORE INTO owner_scene VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(agent,source,r.slot,r.value,r.start,r.end,row.occurred,zone,offset,r.soft,r.hard,row.hash);
    }
  }
  read(agent,at=this.domain.clock()){
    const entries=[],holds=[];
    // Select the last statement *before* checking validity. Withdrawal of a
    // correction cannot turn an older value back into a current assertion.
    const latest=this.db.prepare('SELECT * FROM owner_scene WHERE agent=? AND slot=? AND occurred<=? ORDER BY occurred DESC,rowid DESC LIMIT 1');
    for(const slot of slots){
      const row=latest.get(agent,slot,at);
      if(!row||row.value==='clear'||row.hard!==null&&at>=row.hard)continue;
      const source=this.db.prepare("SELECT body,hash FROM source_record WHERE agent=? AND id=? AND root=id AND namespace='real' AND kind='user' AND status='active'").get(agent,row.source);
      if(!source||source.hash!==row.source_hash||hash(source.body)!==source.hash||!this.domain.sourceUsable(agent,row.source)||this.domain.sourceIsDevelopmentTest(agent,row.source))continue;
      const ref={subject:'owner',slot,value:row.value,sourceId:row.source,span:[row.from_char,row.to_char],occurred:row.occurred,zone:row.zone,offsetMinutes:row.offset,softUntil:row.soft,hardUntil:row.hard};
      if(limits[slot])entries.push({...ref,phase:at<row.soft?'reported-current':'past-only'});
      else holds.push(ref);
    }
    return {entries,holds};
  }
  hold(agent,at){
    const {holds}=this.read(agent,at);
    if(!holds.length)return null;
    return {reason:'owner-contact-hold',until:holds.every(h=>h.hardUntil!==null)?Math.max(...holds.map(h=>h.hardUntil)):null};
  }
  history(agent,source){
    return this.db.prepare('SELECT a.slot,(SELECT b.source FROM owner_scene b WHERE b.agent=a.agent AND b.slot=a.slot AND (b.occurred>a.occurred OR b.occurred=a.occurred AND b.rowid>a.rowid) ORDER BY b.occurred,b.rowid LIMIT 1) AS supersededBy FROM owner_scene a WHERE a.agent=? AND a.source=?').all(agent,source);
  }
}

export function sceneRefs(scene){
  return [...(scene?.entries??[]),...(scene?.holds??[])].map(({sourceId,slot,phase})=>({sourceId,slot,phase:phase??'instruction'}));
}
export function assertCurrentScene(agent,refs){
  if(!refs?.length)return;
  const current=sceneRefs(agent.factory.domain.scenes.read(agent.id));
  if(refs.some(ref=>!current.some(r=>r.sourceId===ref.sourceId&&r.slot===ref.slot&&r.phase===ref.phase)))
    throw Object.assign(Error('STALE_OWNER_SCENE'),{code:'STALE_OWNER_SCENE',foregroundMaterialsChanged:true});
}

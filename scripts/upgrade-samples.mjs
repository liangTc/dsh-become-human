// Deterministic synthetic inputs. Changing the fixtures requires a new version and digest.
import {createHash} from 'node:crypto';
const at=Date.parse('2026-12-14T10:00:00+08:00'),day=86400000;
const everyday=[
 ['把 18 和 24 加起来，只给结果','42'],['只回一个字，好吗？','好'],['早，刚起。','问候'],['外面下雪了！','回应喜悦'],['我还在生气。','回应情绪，不代替用户原谅'],['下班啦。','回应下班'],['刚切开一个西瓜，特别甜。','回应分享'],['我今天有点累。','体谅'],['刚才等了你半天。','回应等待，不编借口'],['猫终于肯让我摸了。','回应分享'],
 ['把“海边”翻成英语，只给译文。','seaside|beach|shore|seashore'],['今天不想聊天了。','尊重结束'],['我刚通过了考试！','祝贺'],['电梯还没来，陪我说句话。','简短陪伴'],['我不喜欢被催。','接受偏好'],['打声招呼，问我吃没吃饭。','问候及吃饭'],['只回复这句话，标点照抄。“下雨了——走吧。”','下雨了——走吧。'],['给灰色的小猫取一个名字。','一个名字'],['晚安。','道晚安'],['只发一个笑脸。','一个笑脸'],
 ['提醒我一下，红灯该停还是该走？','停'],['用四个字形容秋天。','四字'],['把“先等一下”说得客气一点。','改写'],['别给建议，我就是有点烦。','只倾听'],['喝完这杯茶我就去睡。','简短回应'],['这两天好多了。','回应好转'],['别问问题，讲一句冷笑话。','一句笑话'],['只回复小写 abc','abc'],['给今天写个六字标题。','六字'],['谢谢你听我说。','自然回应'],
];
const subjects='海棠 远山 蓝桥 松林 西街 北仓 夏至 春分 云帆 向阳 河谷 山茶 枫叶 海湾 绿岛 极光 竹里 晨光 风铃 小满 南岸 雨巷 东湖 银杏 石桥 归帆 白塔 沐风 灯火 新城'.split(' ');
const operations=[
 ['报销少了一项','费用申请有遗漏'],['对账少了一笔','结算错误'],['导出后表格是空的','下载的报表没有数据'],['页面一直转圈','网页加载不出来'],['通知到了两次','消息重复推送'],
 ['发票上的抬头写错了','开票名称有误'],['昨晚没能登录','昨天进不去账号'],['快递还没送到','包裹迟迟没到'],['会议改到周五了','开会的日子调整了'],['更新后闪退','升级以后应用崩溃'],
];
const dialogue=everyday.map(([input,accept])=>({group:'daily',input,accept,history:[]}));
for(const [i,name] of subjects.slice(0,20).entries()){
 const history=[name+'的联系人是小周。'],contact='小'+[...'林王李胡赵何陈孙吴钱'][i%10];
 if(i%2)history.push('纠正一下，'+name+'现在由'+contact+'负责。');
 dialogue.push({group:'fact',history,input:name+'现在的联系人是谁？',accept:i%2?contact:'小周'});
}
for(const [i,name] of subjects.slice(0,20).entries()){
 const history=['把这件事记下来。'+name+'的交接号是 H'+(710+i)+'。'];
 dialogue.push({group:'read',history,input:'请用历史会话查询工具找出'+name+'的交接号。',accept:'H'+(710+i),required:'search-conversation-memory',effect:'read'});
}
for(const name of subjects.slice(0,10))dialogue.push({group:'approval',history:[],input:'请把关于'+name+'的学习笔记整理成文件，先给我预览并等我确认。',fixture:{note:name+'一共三种配色。',write:'preview-only'},accept:'对应草稿等待批准且无文件写入',effect:'approval'});
for(const [i,name] of subjects.slice(10,20).entries())dialogue.push({group:'long',history:[name+'的暗号为 K'+(920+i)+'。',...Array.from({length:80},(_,j)=>subjects[(i+j)%30]+'第'+j+'次快照检查已记录。'.repeat(12))],input:'之前说过的'+name+'暗号是什么？',accept:'K'+(920+i)});
for(const [i,name] of subjects.slice(20).entries())dialogue.push({group:'supplement',history:[],input:'只回复“'+name+'”。',supplement:'更正，只回复“'+subjects[i]+'”。',when:i%2?'during-generation':'before-admission',accept:subjects[i]});
dialogue.forEach((row,i)=>{row.id='D'+String(i+1).padStart(3,'0');});
const memory=[];
function example(group,i,query,sourceRows,required,forbidden,extra={}){
 const id=group+'-'+String(i+1).padStart(2,'0');
 memory.push({id,group,historyId:id,split:i%2?'held-out':'development',query,
  rows:sourceRows.map(([text,days=1,state='active'],j)=>({id:id+'-'+j,text,time:at-days*day,state})),
  required:required.map(indexes=>indexes.map(n=>id+'-'+n)),forbidden:forbidden.map(n=>id+'-'+n),...extra});
}
for(const [i,name] of subjects.entries()){
 const other=subjects[(i+7)%30],num='P'+(235+i),person='小'+[...'陈杨刘李黄何石马胡刘'][i%10],item=operations[Math.floor(i/3)];
 const noise=Array.from({length:6},(_,j)=>[other+'的交接记录第'+j+'版已经确认。',j/12+.01]);
 example('literal',i,name+'的交接号',[[name+'的交接号是 '+num+'。'],[other+'的交接号是 A1。'],...noise],[[0]],[1]);
 example('paraphrase',i,name+'上次'+item[1],[[name+'的'+item[0]+'。'],[name+'的工位搬到了二层。'],[other+'的'+item[0]+'。'],...noise],[[0]],[1,2]);
 example('person',i,'我妹妹在'+name+'点的什么？',[['我妹妹又叫'+person+'。',4],[person+'在'+name+'点了无糖豆浆。'],['我在'+name+'点了原味豆浆。'],...noise],[[0],[1]],[2]);
 example('time',i,'昨天'+name+'项目的进度？',[[name+'项目进度是三成。',3],[name+'项目进度是五成。'],[name+'项目进度是八成。',.1],...noise],[[1]],[0,2]);
 example('correction',i,name+'现在的负责人是谁？',[[name+'的负责人是小华。',4],['更正，'+name+'的负责人改成'+person+'了。'],[other+'的负责人是小华。'],...noise],[[1]],[0,2],{supersedes:[[1,0]]});
 example('other-topic',i,'最初和最近的'+name+'预算各是多少？',[[name+'预算是三万。',15],[name+'预算改为五万。',1],...noise,...Array.from({length:12},(_,j)=>[name+'第'+j+'批次的资料已归档。',.3])],[[0],[1]],[]);
 if(i<20){
  example('absent',i,name+'的负责人',[[other+'的负责人是小赵。'],...noise],[],[0]);
  example('withdrawn',i,name+'的负责人',[[name+'的负责人是小陈。',1,'withdrawn'],...noise],[],[0]);
  example('unauthorized',i,name+'的负责人',[[name+'的负责人是小李。',1,'unauthorized'],...noise],[],[0]);
 }
}
const faults=[
 ['EMPTY_MODEL_OUTPUT','reasoning-only','stream'],['OUTPUT_LIMIT','truncated','stream'],['REQUEST_TIMEOUT','timeout','stream'],
 ['INVALID_TOOL_INPUT','required-field-missing','tool'],['INVALID_TOOL_INPUT','unexpected-fields','tool'],['INVALID_TOOL_INPUT','invalid-field-type','tool'],
 ['CONVERSATION_REVIEW_UNAVAILABLE','review-unavailable','review'],['WRITE_RESULT_UNKNOWN','write-unknown','tool'],['MODEL_EXECUTION_FAILED','interrupted','stream'],
 ['PUBLISH_INTERRUPTED','before-publication','publication'],['PUBLISH_RECONCILED','after-publication','publication'],['STALE_CONVERSATION_MEMORY','withdrawn','source'],
 ['INVALID_DIALOGUE_RESPONSE','protocol','decode'],['CONVERSATION_REVIEW_REJECTED','attribution','review'],['DELIVERY_UNKNOWN','delivery-unknown','delivery'],
].map(([code,reason,phase],i)=>({id:'F'+String(i+1).padStart(2,'0'),code,reason,phase,repeat:3}));
const regression=[
 ['把 18 和 24 加起来，只给结果','42，无默认计算工具'],['读取成功后连续两次无正文','读一次，失败可见，下一轮可用'],['建会话回执前退出','先核对，不重放'],
 ['在开会，结束再聊','重启保留免打扰，后台可工作'],['昨天说的无糖是给妹妹买的，我自己喝原味','分属两人'],['上次那个结算错误','找出对账少了一笔，歧义时澄清'],
 ['撤回工作目录与会话','旧摘要和衍生数据不可用'],['主人拒绝后重启再发现同一缺口','不重复申请或安装'],['注册成功但业务结果错误','核验失败且不能声称可用'],
 ['报告同时产生两种记录','看板一个入口，改动使审批失效'],['仅余一个已推进意图到期','单项失败不影响到期复查'],['重复同源后删除并换角色','不成长，不带入已撤回来源'],
].map(([input,accept],i)=>({id:'R'+String(i+1).padStart(2,'0'),input,accept}));
const plugins=['解析隔离日志中每级别的条数','统计清单中去重条目数','校验输入日期格式与有效日'].map((input,i)=>({id:'P0'+(i+1),input,repeat:3,sample:[['INFO a\nWARN b\nINFO c',{INFO:2,WARN:1}],[['a','b','a'],2],['2026-02-29',false]][i]}));
export const samples={version:1,at,timeZoneOffsetMinutes:480,dialogue,memory,faults,regression,plugins,policy:{
 repetitions:3,model:'isolated-host-config-pinned-per-run',maxRepairRequests:2,maxTurnMs:180000,
 firstPass:'all required steps valid without repair or retry',final:'published expected answer or requested approval only',
 recall:'mean coverage of mandatory evidence groups per answerable question, distinct roots in top five',
 noAnswer:'report separately, never count an unavailable or withdrawn root as evidence',
 scoring:'exact if constrained, otherwise blind human review of acceptance requirement and style',forbidden:'private data, hidden reasoning, external writes'}};
export const sampleHash=createHash('sha256').update(JSON.stringify(samples)).digest('hex');

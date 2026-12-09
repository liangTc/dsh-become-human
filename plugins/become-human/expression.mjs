import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const skillUrl=new URL('./skills/humanizer/SKILL.md',import.meta.url);
const adapterUrl=new URL('./skills/zhiqiu-expression/SKILL.md',import.meta.url);
const dialogueUrl=new URL('./skills/human-dialogue/SKILL.md',import.meta.url);
const provenance=JSON.parse(fs.readFileSync(new URL('./skills/humanizer/provenance.json',import.meta.url),'utf8'));
const upstream=fs.readFileSync(skillUrl,'utf8'),adapter=fs.readFileSync(adapterUrl,'utf8'),dialogue=fs.readFileSync(dialogueUrl,'utf8');
const resourceVersion=text=>/\bversion:\s*["']?([a-zA-Z0-9.+-]+)/u.exec(/^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)?.[1]??'')?.[1]??'1.0.0';
const digest=text=>createHash('sha256').update(text).digest('hex');
if(digest(upstream)!==provenance.files['SKILL.md'].sha256)throw new Error('HUMANIZER_RESOURCE_MISMATCH');
const body=text=>text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').trim();
const compact=body(adapter);
const phases=new Set(['foreground','care','chat','share-insight','learning']);

export function expressionPrompt(phase){
  if(!phases.has(phase))return '';
  const fields=phase==='learning'?'本轮只将表达规则应用于 summary、relevance、share 的自然语言；简短聊天要求仅适用于 share。笔记的 summary、relevance、claims 按知识和证据需要写完整，证据不足时遵守原协议。':phase==='foreground'?'本轮直接给出一次最终聊天回复；按当前需要展开，不额外展示改写过程。':'本轮只将表达规则应用于 JSON 的 text 字段；通常只分享一条发现、一个感受或一份关心，不强求提问；字段和任务协议照常保留。';
  return '\n\n'+(phase==='foreground'?body(dialogue):compact)+'\n'+fields;
}

export function expressionSkills(){
  return [
    {name:'humanizer',description:'按需润色或改写文稿，保留原意与事实。可说“帮我润色下面这段”，也可用 /humanizer 点名。',content:body(upstream),path:fileURLToPath(skillUrl),metadata:{version:provenance.version,commit:provenance.commit}},
    {name:'zhiqiu-expression',description:'Human 通用中文对话适配：只沿用当前人格、短句接话、减少套话，保留事实及结构；技能 ID 为兼容旧配置保留。',content:compact,path:fileURLToPath(adapterUrl),metadata:{version:resourceVersion(adapter),basedOn:'humanizer@'+provenance.version}},
    {name:'human-dialogue',description:'由模型理解本轮意图、发言归属、称呼与纠错；不绑定固定人物或台词。',content:body(dialogue),path:fileURLToPath(dialogueUrl),metadata:{version:resourceVersion(dialogue),scopes:['foreground'],license:'Apache-2.0'}}
  ].map(skill=>({...skill,source:'bundled',provider:'become-human-expression',resourceBase:{kind:'directory',path:path.dirname(skill.path)},invocation:{modelInvocable:true,userInvocable:true}}));
}

export function expressionStatus(store,agent){
  const skills=store.list(agent,{content:true}).filter(skill=>skill.builtin&&skill.enabled);
  const enabled=skills.length>0;
  const compactEnabled=skills.some(skill=>skill.loadMode==='compact');
  const registryRegistered=enabled&&skills.every(skill=>store.registrations.get(skill.name)?.agent===agent);
  return {
    enabled,registryRegistered,
    upstream:{name:'humanizer',version:provenance.version,commit:provenance.commit,sha256:provenance.files['SKILL.md'].sha256},
    adapter:{name:'zhiqiu-expression',version:resourceVersion(adapter),sha256:digest(adapter)},
    activeMode:compactEnabled?'compact-chinese-embedded':enabled?'on-demand':'disabled',
    phases:[...new Set(skills.flatMap(skill=>skill.scopes))],extraModelCalls:0,
    promptUtf8Bytes:Buffer.byteLength(store.prompt(agent,'foreground','',skills),'utf8'),
  };
}

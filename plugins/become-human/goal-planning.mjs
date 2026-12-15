import {createHash} from 'node:crypto';

export const goalPlanningId='propose-goal-replan';
const short=maxLength=>({type:'string',minLength:1,maxLength});
const unstarted=step=>step.status==='pending'&&!step.taskId&&!step.actionId&&!step.attempts.length;
function candidates(agent){
  const engine=agent.factory.goals;if(!engine?.list)return [];
  const settings=agent.factory.autonomy.settings(agent.id);
  return engine.list(agent.id,{status:'active',limit:8}).filter(goal=>goal.sourceValid&&goal.revisionCount<3&&goal.steps.some(unstarted)&&!goal.steps.some(step=>['failed','running','awaiting-approval'].includes(step.status))&&!engine.eligible(agent.id,goal.steps.find(step=>step.status!=='completed'),settings));
}
export function goalPlanningContext(agent){
  const goals=candidates(agent).map(goal=>({id:goal.id,version:goal.version,description:goal.description,continuation:goal.continuation,expectedValue:goal.expectedValue,acceptance:goal.acceptance,sourceRefs:goal.refs,steps:goal.steps.map(step=>({id:step.id,kind:step.kind,question:step.question,status:step.status,behaviorId:step.behaviorId,replaceable:unstarted(step),receipt:step.behaviorReceipt??step.receipt??null}))}));
  if(!goals.length)return null;
  const behaviors=[...agent.factory.behaviors.providers.keys()].filter(id=>!['propose-personal-intent','complete-personal-intent','defer-personal-intent',goalPlanningId].includes(id)).map(id=>agent.factory.behaviors.definition(agent,id)).filter(Boolean).slice(0,32);
  return {goals,behaviors,scope:'Replace only never-started steps for the same objective. Keep actual completed receipts. Proposed changes pause this goal for owner activation; they grant no execution or write permission.'};
}
export function registerGoalPlanning(factory){
  return factory.behaviors.register(goalPlanningId,{
    version:1,title:'为缺少执行条件的目标修订后续计划',
    description:'仅当当前目标的下一步无法使用时，根据 goalPlanning 中的目标与现有行为，提出保持原目标范围的替代步骤。填写 goalId、expectedVersion、reason 和 steps。每步使用已注册 behaviorId 和匹配其 schema 的 inputJson（JSON字符串）。只替换从未执行步骤，保留完成回执；修订后暂停等待主人激活，不自动执行或扩大权限。',
    inputSchema:{type:'object',properties:{goalId:short(128),expectedVersion:{type:'integer',minimum:1},reason:short(500),steps:{type:'array',minItems:1,maxItems:6,items:{type:'object',properties:{question:short(240),behaviorId:short(160),inputJson:short(16384)},required:['question','behaviorId','inputJson'],additionalProperties:false}}},required:['goalId','expectedVersion','reason','steps'],additionalProperties:false},
    opportunities(agent,{settings}){return settings.enabled&&candidates(agent).length?[{question:'当前目标的后续步骤缺少条件，是否有已授权可用的能力能支持一个替代计划？'}]:[];},
    async execute(agent,input,{valid,task}){
      valid();const key='goalReplan:'+task.id,digest=createHash('sha256').update(JSON.stringify(input)).digest('hex'),saved=factory.journal.value(agent.id,key,null);
      if(saved){if(saved.digest!==digest)throw Error('GOAL_REPLAN_CONFLICT');return {status:'completed',summary:'替代计划已登记，等待主人核对并激活。',goalId:saved.goalId};}
      if(!candidates(agent).some(goal=>goal.id===input.goalId&&goal.version===input.expectedVersion))throw Error('STALE_GOAL_REPLAN');
      const milestones=input.steps.map(step=>{let parsed;try{parsed=JSON.parse(step.inputJson);}catch{throw Error('INVALID_GOAL_MILESTONE');}if(['propose-personal-intent','complete-personal-intent','defer-personal-intent',goalPlanningId].includes(step.behaviorId))throw Error('INVALID_GOAL_MILESTONE');return {kind:'behavior',question:step.question,behaviorId:step.behaviorId,input:parsed};});
      return factory.journal.transaction(()=>{
        const goal=factory.goals.revise(agent.id,input.goalId,{expectedVersion:input.expectedVersion,replacePendingMilestones:milestones,revisionActor:'agent',revisionReason:input.reason});
        factory.journal.put(agent.id,key,{digest,goalId:goal.id,version:goal.version});
        return {status:'completed',summary:'已保留完成回执并登记替代步骤，目标暂停等待主人核对并激活。',goalId:goal.id};
      });
    },
  });
}

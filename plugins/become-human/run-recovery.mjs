import fs from 'node:fs/promises';
// Persist a restart fence before loading the session. Only a previously
// continuous run can pass it, and any intervening pause changes its epoch.
const protectedRun=(journal,id)=>!!journal.value(id,'stopReason',null)||journal.value(id,'autonomyPaused',false)||!!journal.value(id,'autonomyError',null);
export function prepareRunRecovery(journal,id){
  return journal.transaction(()=>{
    const state=journal.get(id),prior=journal.value(id,'runRecovery',null);
    if(state.desired==='paused')return prior?.epoch===state.epoch?prior:null;
    if(state.desired!=='running')return null;
    const eligible=journal.value(id,'driveMode',null)==='continuous'&&journal.value(id,'remaining',0)===null&&!protectedRun(journal,id);
    journal.set(id,'paused');
    const recovery=eligible?{epoch:journal.get(id).epoch,created:Date.now(),mode:'continuous'}:null;
    journal.put(id,'runRecovery',recovery);
    journal.audit(id,eligible?'restart-recovery-pending':'restart-paused',{mode:eligible?'continuous':'bounded-or-protected'});
    return recovery;
  });
}
export function completeRunRecovery(journal,id){
  journal.assertAdmitted(id);
  return journal.transaction(()=>{
    const state=journal.get(id),recovery=journal.value(id,'runRecovery',null);
    if(!recovery)return false;
    journal.put(id,'runRecovery',null);
    if(state.desired!=='paused'||state.epoch!==recovery.epoch||protectedRun(journal,id)||journal.value(id,'driveMode',null)!=='continuous'||journal.value(id,'remaining',0)!==null){
      journal.audit(id,'restart-recovery-cancelled',{reason:'run-state-changed'});return false;
    }
    journal.set(id,'running');journal.audit(id,'restart-recovered',{priorEpoch:recovery.epoch,epoch:journal.get(id).epoch});return true;
  });
}

// Consume the manager's durable stop intent before native-response recovery
// or route registration. Deleting it is safe only after the paused epoch is
// committed: a failed start then still has a durable pause in the journal.
export async function applyRecoveryStop(journal,id,file){
  let intent;try{const raw=await fs.readFile(file,'utf8');if(raw.length>2048)throw Error('INVALID_RECOVERY_STOP');intent=JSON.parse(raw);}catch(error){if(error.code==='ENOENT')return false;throw error;}
  if(intent?.version!==1||typeof intent.id!=='string'||!['manual-stop','maintenance'].includes(intent.reason))throw Error('INVALID_RECOVERY_STOP');
  journal.assertAdmitted(id);
  journal.transaction(()=>{journal.set(id,'paused');journal.put(id,'runRecovery',null);journal.put(id,'stopReason',intent.reason==='maintenance'?'maintenance':'user');journal.audit(id,'restart-stop-intent-applied',{intentId:intent.id,reason:intent.reason});});
  await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});return true;
}

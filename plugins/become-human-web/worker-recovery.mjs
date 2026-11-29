// Fast recovery becomes a low-frequency probe during a prolonged outage.
// Only configuration/integrity failures require an explicit corrected start.
const blockedCodes=new Set([
  'INVALID_RUNTIME_HOME','INVALID_RUNTIME_CONFIG','LINKED_RUNTIME_HOME','PROFILE_PACKAGE_CONFLICT',
  'MODEL_ROUTE_REQUIRES_SETUP','MODEL_CREDENTIAL_MISSING','MODEL_CREDENTIAL_REFERENCE_MISSING',
  'SOURCE_MODEL_CONFIGURATION_INVALID','SOURCE_MODEL_ROUTE_CONFLICT','SOURCE_NATIVE_ADAPTER_UNSUPPORTED',
  'SOURCE_NATIVE_MODEL_CONFIGURATION_INVALID','SOURCE_CREDENTIALS_INVALID','SOURCE_PROFILE_NOT_FOUND',
  'INVALID_RUNTIME_BEHAVIOR_OVERRIDE','INVALID_RUNTIME_EXTENSION_PATCH','INVALID_RUNTIME_PLUGIN_BUNDLES',
  'INVALID_RUNTIME_PROFILE_FILE','INVALID_RUNTIME_PROFILE_MANIFEST','INVALID_RUNTIME_WORKFLOW',
  'RUNTIME_BEHAVIOR_OVERRIDE_CONFLICT','RUNTIME_EXTENSION_PACKAGE_MISSING','RUNTIME_EXTENSION_PATCH_TOO_LARGE',
  'SERVICE_DSH_INSTALLATION_INVALID','INVALID_WORKER_LOGIN','INVALID_RECOVERY_STOP','RUNNING_STORE_LOCK_CHANGED',
]);
export function workerRecoveryBlock(error){if(error?.recoveryRetryable===true)return null;const code=error?.code??error?.message;return blockedCodes.has(code)?code:null;}
export class WorkerRecovery {
  constructor({restart,allowed,record,unhealthy=()=>false,now=()=>Date.now(),schedule=setTimeout,cancel=clearTimeout,delays=[1000,5000,30000],slowDelays=[60000,300000,900000],stableMs=300000}){
    Object.assign(this,{restart,allowed,record,unhealthy,now,schedule,cancel,delays,slowDelays,stableMs});this.attempts=0;this.timer=null;this.ticket=null;this.nextAt=null;this.running=false;this.generation=0;this.readyAt=null;this.blockedReason=null;this.pendingGeneration=null;this.delayMs=null;
  }
  ready(){this.readyAt=this.now();this.blockedReason=null;}
  reset(){this.stop();this.attempts=0;this.readyAt=null;this.blockedReason=null;}
  stop(){this.generation++;if(this.timer!==null)this.cancel(this.timer);this.timer=null;this.ticket=null;this.nextAt=null;this.delayMs=null;this.pendingGeneration=null;}
  queue(error){
    if(!this.allowed())return false;
    const blocked=workerRecoveryBlock(error);if(blocked){this.stop();this.blockedReason=blocked;this.record('worker-recovery-blocked',{code:blocked});return false;}
    if(this.blockedReason||this.timer!==null)return false;
    // A new recovery incident can arrive while a cancelled attempt is settling.
    // Its finalizer may schedule this generation, but may never reuse the old one.
    if(this.running){this.pendingGeneration=this.generation;return false;}
    if(this.readyAt!==null&&this.now()-this.readyAt>=this.stableMs)this.attempts=0;
    this.readyAt=null;
    const delay=this.attempts<this.delays.length?this.delays[this.attempts]:this.slowDelays[Math.min(this.attempts-this.delays.length,this.slowDelays.length-1)],generation=this.generation,ticket={};
    this.attempts=Math.min(Number.MAX_SAFE_INTEGER,this.attempts+1);this.delayMs=delay;this.nextAt=this.now()+delay;this.ticket=ticket;
    this.record('worker-recovery-scheduled',{attempt:this.attempts,nextAt:this.nextAt,delayMs:delay,phase:this.attempts>this.delays.length?'slow':'fast'});
    this.timer=this.schedule(async()=>{
      if(this.ticket!==ticket||generation!==this.generation)return;
      this.timer=null;this.ticket=null;this.nextAt=null;this.delayMs=null;
      if(!this.allowed())return;
      this.running=true;let failure;
      try{await this.restart();}catch(error){failure=error;this.record('worker-recovery-failed',{attempt:this.attempts,code:/^[A-Z_]{3,80}$/.test(error?.message)?error.message:'WORKER_START_FAILED'});}
      finally{
        this.running=false;const requested=this.pendingGeneration===this.generation;this.pendingGeneration=null;
        if(generation===this.generation&&(failure||requested||this.unhealthy()))this.queue(failure);
        else if(requested)this.queue();
      }
    },delay);this.timer?.unref?.();return true;
  }
  snapshot(){return {attempts:this.attempts,maxAttempts:null,nextAt:this.nextAt,delayMs:this.delayMs,maxIntervalMs:this.slowDelays.at(-1),phase:this.blockedReason?'blocked':this.readyAt!==null?'healthy':this.attempts>this.delays.length?'slow':'fast',blockedReason:this.blockedReason,inProgress:this.running,exhausted:false};}
}

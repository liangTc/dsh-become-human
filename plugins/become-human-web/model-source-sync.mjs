import fs from 'node:fs/promises';
import path from 'node:path';
import {readSourceModelConfiguration} from './source-models.mjs';

async function stamp(config){
  const home=config.sourceHome,profile=config.sourceProfileDir??path.join(home,'profiles',config.sourceProfile);
  const paths=[path.join(profile,'package.json'),path.join(profile,'cordis.patch.yml'),path.join(home,'cordis.patch.yml'),
    path.join(home,'.credentials.yaml'),path.join(home,'.env'),path.join(config.sourceCwd??process.cwd(),'.env')];
  return (await Promise.all([...new Set(paths)].map(async file=>{
    try{const stat=await fs.stat(file,{bigint:true});return [stat.ino,stat.mtimeNs,stat.ctimeNs,stat.size].join('/');}
    catch(error){if(error.code==='ENOENT')return '-';throw error;}
  }))).join('|');
}
const busyCodes=new Set(['AGENT_BUSY','STALE_EPOCH','STALE_SESSION','PAUSE_REQUIRED','EXTENSION_OPERATION_BUSY']);
const blockedStart=/^(?:MODEL_ROUTE_REQUIRES_SETUP|MODEL_CREDENTIAL_MISSING|MODEL_CREDENTIAL_REFERENCE_MISSING|SOURCE_(?:MODEL|NATIVE_MODEL|CREDENTIALS|PROFILE)_)/u;

// A new provider list and rotated credentials must reach the same isolated
// worker generation. Reuse the recovery fence, never cancel an in-flight turn.
export class ModelSourceSync {
  constructor({runtime,onboarding,remote,canApply,read=readSourceModelConfiguration,probe=stamp,now=Date.now}){
    Object.assign(this,{runtime,onboarding,remote,canApply,read,probe,now});
    this.dirty=true;this.retryAt=0;this.lastCheck=0;this.nextProbe=0;
  }
  invalidate(){this.dirty=true;this.retryAt=0;}
  report(state,code){
    this.onboarding.modelSync={state,...(code?{code}:{}),checkedAt:this.lastCheck};
  }
  // Keep one catalog generation paired with the state read from its worker.
  // In particular, an IM read can straddle removal of the last credential.
  // Never attach a newly published sync status to an older route list.
  async snapshot(read){
    for(let attempt=0;;attempt++){
      if(this.current&&this.onboarding.modelSync?.state==='applying')await this.current;
      const setup=this.onboarding.describe(),child=this.runtime.child;
      const value=await read(setup);
      if(child===this.runtime.child&&setup.modelSync===this.onboarding.modelSync&&setup.models===this.onboarding.models)return value;
      // A burst of edits must not starve the read. This result still uses the
      // earlier captured setup. The client will poll its older checkedAt again.
      if(attempt>=2)return value;
    }
  }
  async check(force=false){
    if(this.current){if(force)this.invalidate();return this.current;}
    this.current=this.poll(force).catch(error=>{
      this.dirty=true;this.retryAt=this.now()+5000;
      const code=error?.message;
      this.report(busyCodes.has(code)?'waiting':'error',busyCodes.has(code)?code:'MODEL_SYNC_UNAVAILABLE');
    }).finally(()=>{this.current=null;});
    return this.current;
  }
  async poll(force){
    const {runtime:r,onboarding:o}=this,now=this.now();
    if(!o.supported||!force&&now<this.retryAt)return;
    if(!force&&!this.dirty&&now<this.nextProbe)return;
    this.nextProbe=now+1500;
    const before=await this.probe(r.config);
    if(!force&&!this.dirty&&!this.pending&&this.previous===before&&now-this.lastCheck<60000)return;
    const reuse=!force&&!this.dirty&&this.previous===before&&now-this.lastCheck<60000&&this.pending;
    this.dirty=false;
    const source=reuse||await this.read(r.config);
    // Discard a mixed read when either the profile or its credentials were
    // saved again. Never start a new worker from half a settings transaction.
    if(before!==await this.probe(r.config)){this.dirty=true;return;}
    this.previous=before;if(!reuse)this.lastCheck=now;
    if(!reuse)await o.refresh(source);
    this.pending=null;
    if(o.required){this.report('current');return;}
    if(r.modelRevision===source.runtimeRevision&&r.cookie&&!this.restricted){this.report('current');return;}
    if(!this.canApply()||r.waiting||r.closing||r.closed||this.remote.maintenance){this.pending=source;this.report('waiting');return;}
    const ready=source.models.filter(m=>m.credentialReady);
    if(!r.cookie&&!blockedStart.test(r.lastError??'')&&!this.recovering){this.report('offline');return;}
    if(r.cookie){
      const available=new Set(ready.map(m=>JSON.stringify([m.provider,m.model])));
      const removed=(r.allowedRoutes??[]).filter(old=>!available.has(JSON.stringify([old.provider,old.model])));
      if(this.restrictedWorker!==r.child){this.restrictedWorker=r.child;this.restrictedKeys=null;}
      const keys=JSON.stringify(removed);
      if(removed.length&&keys!==this.restrictedKeys){
        await r.control({op:'model-source-restrict',routes:removed});
        this.restricted=true;this.restrictedKeys=keys;
      }
    }
    if(!ready.length){this.report('missing','MODEL_CREDENTIAL_MISSING');return;}
    this.pending=source;
    this.report('waiting');
    await this.remote.queueControl(async()=>{
      if(!this.canApply()||this.remote.maintenance||this.remote.closed||r.waiting||r.closing||r.closed)return;
      const previous=r.cookie?await r.state('runtime-status'):null;
      if(previous?.agentBusy||previous?.retiring||previous?.desired==='running'&&(previous.inbox||previous.driveMode!=='continuous')||r.capabilityActive?.size)return;
      if(!this.canApply()||this.dirty||before!==await this.probe(r.config))return;
      this.report('applying');
      this.remote.maintenance=true;
      try{
        if(previous){
          await r.close({idleState:previous,preserveRun:true});
          r.closed=false;r.config.restoreModelSelection=true;
        }
        this.recovering=true;
        await r.start();
        this.recovering=false;
        const next=await r.state('runtime-status');
        if(previous&&previous.sessionId!==next.sessionId)throw Error('STALE_SESSION');
        // An intentionally paused autonomous lane can coexist with an online
        // chat. Its protection prevents the normal restart auto-resume.
        if(previous?.desired==='running'&&previous.autonomy?.paused&&next.desired==='paused'&&next.autonomy?.paused&&
           !next.stopReason&&next.pauseRevision===previous.pauseRevision&&this.canApply()){
          await r.control({op:'start',sessionId:next.sessionId,expectedEpoch:next.cancelEpoch});
        }
        this.restricted=false;this.restrictedKeys=null;
        this.pending=null;
        this.report('current');
        r.recordLifecycle('source-models-refreshed',{available:r.allowedRoutes.length});
      }finally{this.remote.maintenance=false;}
    });
  }
}

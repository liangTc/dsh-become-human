import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {createRequire,findPackageJSON} from 'node:module';
import {pathToFileURL} from 'node:url';
import {readSourceCredentialReferences,retryableSourceRead,sourceReadError} from './source-credentials.mjs';
import {resolveDshManifest} from './dsh-launch.mjs';
import {supportedRuntimeVersion} from './runtime/dsh-compatibility.mjs';

// These APIs are part of the DSH ABI declared by this package. Reading the
// composition never boots a profile or imports any source-profile plugin.
const localKey=randomBytes(32);
const nativeProvider='deepseek-official';
const providerFields=['apiKeyEnv','displayName','api','baseURL','models','modelOverrides','compat','defaultContextWindow','defaultMaxTokens','defaultInput','cacheRetention','transport','maxRequestImageBytes','requestImagePixelBudget','requestImageMaxBytes','reasoning','thinkingBudgets','timeoutMs','streamIdleTimeoutMs'];
const nativeFields=['apiKeyEnv','baseURL','thinking','reasoningEffort','maxTokens','defaultContextWindow','models','streamIdleTimeoutMs','maxRequestFilesBytes','maxInlineRequestImageBytes','maxImagesPerRequest','imageOffloadByteQuantum','inlineImageOffloadByteQuantum','imageOffloadCountQuantum','filesApiTimeoutMs','fileExpiresAfterSeconds','fileRefreshMarginSeconds','fileQuotaCleanupBatch','retryPolicy','fileUploadConcurrency','fileUploadMaxRetries','fileUploadRetryDelayMs','modelsTimeoutMs','modelsMaxAgeMs'];
const credentialName=value=>typeof value==='string'&&/^\w+$/.test(value);
const record=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const modalities=model=>{const value=model.inputModalities??model.input;return Array.isArray(value)?{inputModalities:[...new Set(value.filter(value=>value==='text'||value==='image'))]}:{};};

// Resolve the host's own adapter without mounting it or fetching a model
// list. Desktop 0.3 exports the protocol resolver separately from its
// credential configuration. Both modules must match the running DSH version.
async function resolveNative(load,options,environment){
  const adapter=await load('@deepseek-ai/dsh-llm-deepseek-api-key');
  const validated=adapter.Config(structuredClone(options));
  if(typeof adapter.resolveAdapterOptions==='function')return adapter.resolveAdapterOptions(options,environment);
  const protocol=await load('@deepseek-ai/dsh-llm-deepseek');
  const {apiKeyEnv,modelsTimeoutMs,modelsMaxAgeMs,...settings}=protocol.plainOptions(validated);
  protocol.resolveListingTiming({modelsTimeoutMs,modelsMaxAgeMs},'llm-deepseek-api-key');
  return {...protocol.resolveAdapterOptions(settings,environment),apiKeyEnv:validated.apiKeyEnv.get()};
}

async function officialModules(config){
  try{
    const installAnchor=config.sourceInstallAnchor??resolveDshManifest(),installation=createRequire(installAnchor);
    const dshManifest=installation.resolve('@deepseek-ai/dsh/package.json');
    const {version}=JSON.parse(await fs.readFile(dshManifest,'utf8'));
    if(!supportedRuntimeVersion(version))throw new Error('SOURCE_NATIVE_ADAPTER_UNSUPPORTED');
    const baseAnchor=installation.resolve('@deepseek-ai/dsh-base/package.json'),base=createRequire(baseAnchor);
    const load=async name=>{
      let manifestFile;try{manifestFile=installation.resolve(name+'/package.json');}catch{manifestFile=base.resolve(name+'/package.json');}
      const manifest=JSON.parse(await fs.readFile(manifestFile,'utf8'));
      if(manifest.version!==version)throw new Error('SOURCE_NATIVE_ADAPTER_UNSUPPORTED');
      return import(pathToFileURL(createRequire(manifestFile).resolve(name)).href);
    };
    const catalog=async()=>{
      // Resolve against the host adapter, including packaged Desktop. The
      // catalog is local metadata. Never issue provider discovery requests.
      const adapter='@deepseek-ai/dsh-llm-pi-ai';
      let anchor;try{anchor=installation.resolve(adapter+'/package.json');}catch{anchor=base.resolve(adapter+'/package.json');}
      // This dependency exposes ESM import conditions only. Resolve its
      // declared export relative to the adapter rather than Human's dependencies.
      const manifest=findPackageJSON('@earendil-works/pi-ai',anchor);
      const pkg=JSON.parse(await fs.readFile(manifest,'utf8')),target=pkg.exports?.['./providers/all']??pkg.exports?.['./providers/*'];
      const entry=(typeof target==='string'?target:target?.import)?.replace('*','all');
      if(!entry?.startsWith('./')||entry.includes('..'))throw Error('SOURCE_PROVIDER_CATALOG_UNAVAILABLE');
      const pi=await import(new URL(entry,pathToFileURL(manifest)).href);
      let {recordKeyFor}=await load(adapter);
      if(!recordKeyFor){
        const {credentialKey}=await load('@deepseek-ai/dsh-credentials');
        recordKeyFor=id=>credentialKey('llm-pi-ai',id);
      }
      return {providers:new Map(pi.builtinProviders().map(row=>[row.id,row])),ids:pi.getBuiltinProviders,models:pi.getBuiltinModels,recordKeyFor};
    };
    return {installAnchor,catalog,boot:await load('@deepseek-ai/dsh-app-boot'),resolveNative:(options,env)=>resolveNative(load,options,env)};
  }catch(error){throw sourceReadError('SOURCE_NATIVE_ADAPTER_UNSUPPORTED',error);}
}

// The DSH catalog is independent of the currently enabled providers. Only
// enumerate public names and IDs, on demand. No auth resolver, host profile,
// endpoint, or environment value is read by this path.
export async function readBuiltinModelCatalog(config,provider){
  const catalog=await (await officialModules(config)).catalog();
  const ids=catalog.ids();
  if(provider===undefined){
    const providers=ids.map(id=>({id,name:String(catalog.providers.get(id)?.name||id),count:catalog.models(id).length}));
    return {providers};
  }
  if(typeof provider!=='string'||!ids.includes(provider))throw Error('SOURCE_PROVIDER_UNKNOWN');
  const models=catalog.models(provider).map(({id,name})=>({id,name:String(name||id)}));
  return {provider,models};
}

// Discover simple native API-key variable names using only the installed
// catalog's offline resolver. It sees no credentials, files or process env.
// Do not turn a cloud identity, OAuth token or header into a bearer API key.
async function defaultKeyNames(provider,profile){
  const auth=provider?.auth?.apiKey;
  if(!auth?.resolve||auth.check||['amazon-bedrock','google-vertex','cloudflare-ai-gateway','cloudflare-workers-ai'].includes(provider.id))return [];
  if(profile.baseURL&&profile.baseURL!==provider.baseUrl||[...(profile.models??[]),...Object.values(profile.modelOverrides??{})].some(m=>m?.baseURL&&m.baseURL!==provider.baseUrl))return [];
  const discovered=new Set(),signal=AbortSignal.timeout(1000);
  const probe=async name=>auth.resolve({signal,ctx:{
    env:async ref=>{if(credentialName(ref))discovered.add(ref);return ref===name?'human-synthetic-key':undefined;},
    fileExists:async()=>false,
  }});
  try{
    await probe(null);
    const choices=[];
    for(const name of [...discovered].slice(0,8)){
      const result=await probe(name);
      choices.push({name,simple:result?.auth?.apiKey==='human-synthetic-key'&&!result?.auth?.headers});
    }
    return choices;
  }catch{return [];}
}

async function exists(file){try{await fs.access(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function composition(config,modules){
  const dir=config.sourceProfileDir??path.join(config.sourceHome,'profiles',config.sourceProfile),manifestFile=path.join(dir,'package.json'),boot=modules.boot;
  let profile;
  try{
    if(await exists(manifestFile)){
      profile=boot.loadProfileDirectory('become-human',dir,modules.installAnchor);
    }else{
      // A shipped profile's first launch initializes exactly these bundles.
      // Discover the same defaults without creating files in the source home.
      const template=boot.PROFILE_TEMPLATES?.[config.sourceProfile];
      if(!template)throw new Error('SOURCE_PROFILE_NOT_FOUND');
      const layers=[],skippedBundles=[];
      for(const packageName of template.bundles){
        try{
          const packageDir=boot.resolveBundleDir('become-human',packageName,modules.installAnchor,dir);
          const manifest=JSON.parse(await fs.readFile(path.join(packageDir,'package.json'),'utf8'));
          const patches=boot.bundlePatchPaths(packageDir,manifest.dsh?.bundle).flatMap(file=>boot.loadOverlayPatches('become-human',file));
          layers.push({packageName,patches});
        }catch(error){if(retryableSourceRead(error))throw sourceReadError('SOURCE_MODEL_CONFIGURATION_INVALID',error);skippedBundles.push({packageName});}
      }
      profile={layers,patches:boot.loadOptionalPatches('become-human',path.join(dir,'cordis.patch.yml'))??[],skippedBundles};
    }
    const home=boot.loadOptionalPatches('become-human',path.join(config.sourceHome,'cordis.patch.yml'))??[];
    return {entries:boot.composeEntries([...profile.layers.map(layer=>layer.patches),profile.patches,home]),
      warnings:profile.skippedBundles.map(bundle=>({code:'SOURCE_BUNDLE_UNAVAILABLE',bundle:bundle.packageName}))};
  }catch(error){if(error.message==='SOURCE_PROFILE_NOT_FOUND')throw error;throw sourceReadError('SOURCE_MODEL_CONFIGURATION_INVALID',error);}
}

function findRow(entries,id,inheritedDisabled=false){
  for(const row of entries){
    if(!record(row))continue;
    const disabled=inheritedDisabled||!!row.disabled;
    if(row.id===id)return {...row,disabled};
    if(Array.isArray(row.config)){const found=findRow(row.config,id,disabled);if(found)return found;}
  }
  return null;
}
function safeConfig(value,fields){
  const clean=Object.create(null);
  for(const key of fields)if(value[key]!==undefined)clean[key]=structuredClone(value[key]);
  return clean;
}
function containsInlineCredentials(value,seen=new Set()){
  if(!value||typeof value!=='object'||seen.has(value))return false;
  seen.add(value);
  return Object.entries(value).some(([key,item])=>key==='apiKey'||key==='headers'||containsInlineCredentials(item,seen));
}
/** Return detached model configuration and credential references, never values. */
export async function readSourceModelConfiguration(config){
  if(!path.isAbsolute(config.sourceHome??'')||typeof config.sourceProfile!=='string'||!/^[a-zA-Z0-9_-]+$/.test(config.sourceProfile))throw new Error('INVALID_RUNTIME_CONFIG');
  const modules=await officialModules(config),{entries,warnings}=await composition(config,modules);
  const providers=Object.create(null),readyProviders=Object.create(null),nativeProviders=Object.create(null),readyNativeProviders=Object.create(null),models=[];
  const pi=findRow(entries,'llm-pi-ai'),rawProviders=pi&&!pi.disabled?pi.config?.providers??{}:{};
  if(!record(rawProviders))throw new Error('SOURCE_MODEL_CONFIGURATION_INVALID');
  const native=findRow(entries,'llm-deepseek'),nativeActive=native&&!native.disabled&&native.name==='@deepseek-ai/dsh-llm-deepseek-api-key';
  const requestedRefs=Object.values(rawProviders).map(provider=>provider?.apiKeyEnv).filter(credentialName);
  const recordRefs=new Map(),recordNames=new Map(),inherited=new Map();
  let catalog;
  if(Object.keys(rawProviders).length){
    try{catalog=await modules.catalog();}catch{warnings.push({code:'SOURCE_PROVIDER_CATALOG_UNAVAILABLE'});}
  }
  for(const [id,profile] of Object.entries(rawProviders)){
    if(!record(profile)||profile.apiKeyEnv!==undefined||!catalog?.recordKeyFor||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id))continue;
    const ref='BH_PI_RECORD_'+createHash('sha256').update(id).digest('hex').slice(0,24).toUpperCase();
    if(requestedRefs.some(name=>name.toUpperCase()===ref))throw Error('SOURCE_MODEL_ROUTE_CONFLICT');
    const native=catalog.providers.get(id);
    const fallback=native&&(!profile.models||Array.isArray(profile.models))?await defaultKeyNames(native,profile):[];
    recordNames.set(id,ref);recordRefs.set(ref,{key:catalog.recordKeyFor(id),fallback});
  }
  if(nativeActive){
    const raw=native.config??{},ref=raw.apiKeyEnv??'DEEPSEEK_API_KEY';
    if(!record(raw)||containsInlineCredentials(raw)||Object.hasOwn(raw,'protocol')||!credentialName(ref))throw new Error('SOURCE_NATIVE_MODEL_CONFIGURATION_INVALID');
    if(recordRefs.has(ref.toUpperCase()))throw Error('SOURCE_MODEL_ROUTE_CONFLICT');
    requestedRefs.push(ref);
  }
  const credentialRefs=await readSourceCredentialReferences(config,[...new Set([...requestedRefs,...recordRefs.keys()])],recordRefs),credentialReady=ref=>credentialName(ref)&&!!credentialRefs.get(ref);
  for(const [provider,original] of Object.entries(rawProviders)){
    if(!provider||provider.length>256||!record(original)||containsInlineCredentials(original)||original.models!==undefined&&!Array.isArray(original.models))continue;
    const clean=safeConfig(original,providerFields),builtin=catalog?.providers.get(provider);
    const defaults=new Map((builtin?catalog.models(provider):[]).map(row=>[row.id,row]));
    const explicit=clean.models?.length>0;
    if(explicit&&Object.keys(clean.modelOverrides??{}).length){warnings.push({code:'SOURCE_PROVIDER_CONFLICT'});continue;}
    const entries=explicit?clean.models:[...defaults.keys()].map(id=>({...clean.modelOverrides?.[id],id}));
    const ref=clean.apiKeyEnv??recordNames.get(provider);
    if(ref!==undefined&&!credentialName(ref))continue;
    if(!entries.length){warnings.push({code:'SOURCE_PROVIDER_MODELS_UNAVAILABLE'});continue;}
    if(ref)clean.apiKeyEnv=ref;
    const ready=credentialReady(ref);
    providers[provider]=clean;if(ready)readyProviders[provider]=clean;
    // Catalog defaults describe UI choices only. Passing both an expanded list
    // and modelOverrides to the adapter would invalidate the whole route.
    for(const model of entries){
      if(!record(model)||typeof model.id!=='string'||!model.id||model.id.length>256)continue;
      const base=defaults.get(model.id);
      const api=model.api??clean.api??base?.api,baseURL=model.baseURL??clean.baseURL??base?.baseUrl??builtin?.baseUrl;
      if(api&&baseURL)inherited.set(JSON.stringify([provider,model.id]),{api,baseURL});
      models.push({provider,model:model.id,providerLabel:String(clean.displayName??builtin?.name??provider).slice(0,160),modelLabel:String(model.name??model.displayName??base?.name??model.id).slice(0,200),credentialReady:ready,adapter:'pi-ai',...modalities({input:model.inputModalities??model.input??base?.input??clean.defaultInput})});
    }
  }
  if(nativeActive){
    if(Object.hasOwn(providers,nativeProvider))throw new Error('SOURCE_MODEL_ROUTE_CONFLICT');
    const raw=native.config??{};
    if(!record(raw)||containsInlineCredentials(raw))throw new Error('SOURCE_NATIVE_MODEL_CONFIGURATION_INVALID');
    let resolved;
    try{
      // Endpoint resolution uses the current host's inherited environment. It
      // does not parse source .env files or mutate the host's process.env.
      const environment=config.sourceLaunchEnvironment??{get:name=>process.env[name]===undefined?undefined:{source:'process',value:process.env[name]},getFrom:(name,sources)=>sources.includes('process')&&process.env[name]!==undefined?{source:'process',value:process.env[name]}:undefined};
      resolved=await modules.resolveNative(safeConfig(raw,nativeFields),environment);
    }catch(error){if(error.message==='SOURCE_NATIVE_ADAPTER_UNSUPPORTED')throw error;throw sourceReadError('SOURCE_NATIVE_MODEL_CONFIGURATION_INVALID',error);}
    if(!credentialName(resolved.apiKeyEnv)||!Array.isArray(resolved.models))throw new Error('SOURCE_NATIVE_MODEL_CONFIGURATION_INVALID');
    const clean=safeConfig(raw,nativeFields);
    clean.apiKeyEnv=resolved.apiKeyEnv;clean.baseURL=resolved.baseURL;clean.models=structuredClone(resolved.models);
    const ready=credentialReady(clean.apiKeyEnv);nativeProviders[nativeProvider]=clean;if(ready)readyNativeProviders[nativeProvider]=clean;
    const reasoningEfforts=raw.thinking==='disabled'||resolved.defaults?.thinking==='disabled'?['off']:['off','low','high','max'];
    for(const model of clean.models){
      if(typeof model.id!=='string'||!model.id)continue;
      models.push({provider:nativeProvider,model:model.id,providerLabel:'DeepSeek',modelLabel:String(model.name??model.id).slice(0,200),credentialReady:ready,adapter:'deepseek-native',reasoningEfforts:[...reasoningEfforts],...modalities(model)});
    }
  }
  const defaultRow=findRow(entries,'agent-default-model'),configuredDefault=defaultRow&&!defaultRow.disabled?defaultRow.config:null;
  const hostDefault=models.find(route=>route.provider===configuredDefault?.provider&&route.model===configuredDefault?.model);
  const hostDefaultRoute=hostDefault?{provider:hostDefault.provider,model:hostDefault.model}:null;
  const eligible=models.filter(route=>route.credentialReady&&(!config.provider||route.provider===config.provider)&&(!config.model||route.model===config.model));
  const preferred=eligible.find(route=>route.provider===(config.provider??configuredDefault?.provider)&&route.model===(config.model??configuredDefault?.model))??eligible[0];
  const result={providers,readyProviders,nativeProviders,readyNativeProviders,recordRefs,inherited,models,hostDefaultRoute,defaultRoute:preferred?{provider:preferred.provider,model:preferred.model}:null,warnings};
  // Detect rotations even when the configured env reference is unchanged.
  // This is a process-local comparison, never a portable credential digest.
  const revision=createHmac('sha256',localKey).update(JSON.stringify([readyProviders,readyNativeProviders,models.filter(m=>m.credentialReady),[...credentialRefs]])).digest('hex');
  Object.defineProperty(result,'runtimeRevision',{value:revision});
  return result;
}

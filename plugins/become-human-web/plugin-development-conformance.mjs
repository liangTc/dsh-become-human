import fs from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {registerHooks,isBuiltin} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import YAML from 'yaml';
import {archiveEntries,archiveManifest} from './extension-archive.mjs';
import {HumanPlugins} from '../become-human/plugin-lifecycle.mjs';
import {ToolExecutor} from '../become-human/tool-executor.mjs';
import {BehaviorRegistry} from '../become-human/behaviors.mjs';
import {PluginEvents} from '../become-human/plugin-events.mjs';
const fail=code=>{throw Error(code);};
const dependencyFields=['dependencies','devDependencies','optionalDependencies','peerDependencies','bundleDependencies','bundledDependencies'];
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const entryPath=value=>{if(typeof value!=='string'||!value||path.isAbsolute(value)||value.includes('\\')||value.split('/').some(x=>x==='..')||value.includes('\0'))fail('DEVELOPMENT_PACKAGE_ENTRY_INVALID');return value.replace(/^\.\//,'');};

export async function verifyPluginConformance(workspace,spec,archive,runTests){
  const entries=archiveEntries(archive),manifest=archiveManifest(archive);
  if(manifest.name!==spec.packageName||manifest.version!==spec.packageVersion||manifest.dsh?.human?.plugin?.version!==1||manifest.dsh?.human?.development?.taskId!==spec.taskId||manifest.dsh?.human?.development?.approvalDigest!==spec.approvalDigest)fail('DEVELOPMENT_PACKAGE_MISMATCH');
  if(dependencyFields.some(key=>Object.keys(manifest[key]??{}).length||typeof manifest[key]==='boolean'&&manifest[key]))fail('DEVELOPMENT_DEPENDENCIES_UNAPPROVED');
  // A single ESM entry and insert node are the explicit development MVP.
  if(manifest.type!=='module'||manifest.exports!==undefined)fail('DEVELOPMENT_PACKAGE_ENTRY_UNSUPPORTED');
  const main=entryPath(manifest.main??'index.js'),patchName=entryPath(manifest.dsh.bundle.patch);
  if(!entries.has('package/'+main)||entries.get('package/'+main).directory||!entries.has('package/'+patchName)||entries.get('package/'+patchName).directory)fail('DEVELOPMENT_PACKAGE_ENTRY_MISSING');
  let patch;try{patch=YAML.parse(entries.get('package/'+patchName).bytes.toString(),{customTags:[],uniqueKeys:true});}catch{fail('DEVELOPMENT_PACKAGE_PATCH_INVALID');}
  if(!Array.isArray(patch)||patch.length!==1||Object.keys(patch[0]??{}).join(',')!=='insert'||!Array.isArray(patch[0].insert)||patch[0].insert.length!==1)fail('DEVELOPMENT_PACKAGE_PATCH_UNSUPPORTED');
  const node=patch[0].insert[0];
  if(!node||node.name!==manifest.name||typeof node.id!=='string'||!/^human-extension\.[a-z0-9][a-z0-9._-]{0,120}$/.test(node.id)||Object.keys(node).some(key=>!['id','name','config'].includes(key)))fail('DEVELOPMENT_PACKAGE_PATCH_INVALID');
  const directory=await fs.mkdtemp(path.join(workspace,'.human-conformance-'));
  const db=new DatabaseSync(':memory:'),values=new Map(),agent='isolated-plugin-conformance';
  db.exec('CREATE TABLE audit(seq INTEGER PRIMARY KEY,agent TEXT,kind TEXT,data TEXT)');
  const journal={db,transactionDepth:0,assertAdmitted(id){if(id!==agent)fail('DEVELOPMENT_CONFORMANCE_IDENTITY');},value(_id,key,fallback){return values.has(key)?values.get(key):fallback;},put(_id,key,value){values.set(key,value);},audit(id,kind,data){db.prepare('INSERT INTO audit(agent,kind,data) VALUES(?,?,?)').run(id,kind,JSON.stringify(data));},transaction(fn){this.transactionDepth++;try{return fn();}finally{this.transactionDepth--;}}};
  const tools=new ToolExecutor(journal),behaviors=new BehaviorRegistry(),pluginEvents=new PluginEvents(journal,{agentId:()=>agent});
  const unsupported={register(){fail('DEVELOPMENT_PLUGIN_SURFACE_UNSUPPORTED');}};
  const factory={journal,tools,behaviors,pluginEvents,publicSources:unsupported,learningPack:unsupported,controllerSessionId:agent};
  const plugins=new HumanPlugins(factory),baseline=[tools.registry.size,behaviors.providers.size,pluginEvents.sources.size];
  let cleanups=[],moduleBoundary;
  try{
    for(const [name,entry] of entries){const target=path.join(directory,name.slice('package/'.length));if(entry.directory){await fs.mkdir(target,{recursive:true});continue;}await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,entry.bytes,{flag:'wx'});}
    const inside=url=>{if(!url?.startsWith('file:'))return false;const relative=path.relative(directory,realpathSync(fileURLToPath(url)));return relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
    const entryURL=pathToFileURL(path.join(directory,main)).href;
    const testFile=path.join(workspace,'test','plugin.test.mjs'),testURL=pathToFileURL(testFile).href;
    moduleBoundary=registerHooks({resolve(specifier,context,next){
      // Only the verifier's test entry can import this exact archived module.
      // Relative imports from the plugin stay within the extracted package.
      if(specifier==='human:plugin'){
        if(context.parentURL!==testURL)fail('DEVELOPMENT_TEST_IMPORT_INVALID');
        return {url:entryURL,shortCircuit:true};
      }
      if(!inside(context.parentURL)||isBuiltin(specifier))return next(specifier,context);
      const resolved=next(specifier,context);if(!inside(resolved.url))fail('DEVELOPMENT_PACKAGE_IMPORT_OUTSIDE');return resolved;
    }});
    const plugin=await import(entryURL),apply=plugin.apply;
    // Cordis unwraps default first and validates Config itself. These loader
    // forms are outside this MVP, so never validate a different named entry.
    if(plugin.default!==undefined||plugin.Config!==undefined||apply?.Config!==undefined)fail('DEVELOPMENT_PLUGIN_ENTRY_UNSUPPORTED');
    if(typeof apply!=='function')fail('DEVELOPMENT_PLUGIN_ENTRY_INVALID');
    const inject=plugin.inject;if(!Array.isArray(inject)||inject.length!==1||inject[0]!=='humanPlugins')fail('DEVELOPMENT_PLUGIN_INJECT_UNSUPPORTED');
    const context={humanPlugins:plugins.service(),effect(fn){const cleanup=fn();if(typeof cleanup!=='function')fail('DEVELOPMENT_PLUGIN_CLEANUP_REQUIRED');cleanups.push(cleanup);return cleanup;}};
    const mount=async()=>{const cleanup=await apply(context,node.config??{});if(cleanup!==undefined){if(typeof cleanup!=='function')fail('DEVELOPMENT_PLUGIN_CLEANUP_REQUIRED');cleanups.push(cleanup);}if(plugins.entries.size!==1||!plugins.entries.has(manifest.name))fail('DEVELOPMENT_PLUGIN_OWNER_MISMATCH');};
    const unmount=async()=>{for(const cleanup of cleanups.reverse())await cleanup();cleanups=[];if(plugins.entries.size||tools.registry.size!==baseline[0]||behaviors.providers.size!==baseline[1]||pluginEvents.sources.size!==baseline[2])fail('DEVELOPMENT_PLUGIN_DISPOSE_FAILED');};
    await mount();
    const capabilities=[...tools.registry.values()].filter(x=>x.definition.id.startsWith('p.')).map(x=>x.definition),definitions={owner:manifest.name,capabilities,behaviors:[...behaviors.providers.values()].map(x=>x.definition),events:[...pluginEvents.sources.values()].map(x=>x.definition)};
    await unmount();await mount();await unmount();
    await runTests?.(testFile);
    return {version:1,owner:manifest.name,resources:{capabilities:capabilities.map(x=>x.id),behaviors:definitions.behaviors.map(x=>x.id),events:definitions.events.map(x=>x.source)},definitionsSha256:hash(definitions),archiveValidated:true,actualRegistries:true,disposed:true,reregistered:true,businessSemanticsVerified:false};
  }finally{
    moduleBoundary?.deregister();
    plugins.close();db.close();
    const target=path.resolve(directory);if(!target.startsWith(path.resolve(workspace)+path.sep)||!path.basename(target).startsWith('.human-conformance-'))fail('DEVELOPMENT_CONFORMANCE_PATH_INVALID');
    await fs.rm(target,{recursive:true,force:true});
  }
}

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {calculateNumbers,apply,calculationSchema} from '../plugins/become-human/behavior-packs/calculation/index.mjs';
import {assertCapabilitySchema,validateCapabilityInput} from '../plugins/become-human/capability-schema.mjs';
import {HumanPlugins,pluginResourceId} from '../plugins/become-human/plugin-lifecycle.mjs';
import {ToolExecutor} from '../plugins/become-human/tool-executor.mjs';
const cases=[],tests=[],test=(name,fn)=>tests.push({name,fn});
const c=(operation,values,precision)=>calculateNumbers({operation,values,...(precision!==undefined?{precision}:{})});
test('Decimal sums are exact rather than binary floating point',()=>assert.deepEqual(c('sum',['0.1','0.2']).exact,{numerator:'3',denominator:'10'}));
test('Numbers beyond safe JavaScript integers are preserved',()=>assert.equal(c('sum',['9007199254740993','2']).decimal,'9007199254740995'));
test('Observed table values sum correctly, with and without the failed row',()=>{const values=['18240','8640','12600','5390','2710','6180','3240'];assert.equal(c('sum',values).decimal,'57000');assert.equal(c('sum',[...values,'420']).decimal,'57420');});
test('Signed subtraction and multiplication',()=>{assert.equal(c('subtract',['2','3','4']).decimal,'-5');assert.equal(c('multiply',['-1.25','4']).decimal,'-5');});
test('Nonterminating division retains exact fraction and explicit rounding',()=>{const x=c('divide',['124','92'],4);assert.deepEqual(x.exact,{numerator:'31',denominator:'23'});assert.equal(x.decimal,'1.3478');assert.equal(x.rounded,true);});
test('Negative halfway rounds away from zero and tiny negative never produces negative zero',()=>{assert.equal(c('divide',['-1','2'],0).decimal,'-1');assert.equal(c('divide',['-1','1000'],2).decimal,'0');});
test('Zero, trailing decimal zeros, and integer zeros render correctly',()=>{assert.equal(c('sum',['-0','0.000']).decimal,'0');assert.equal(c('sum',['100','0']).decimal,'100');assert.equal(c('sum',['1.20','0.030']).decimal,'1.23');});
test('Division by zero is refused',()=>assert.throws(()=>c('divide',['1','0']),/CALCULATION_DIVISION_BY_ZERO/u));
for(const value of ['1-2','01','1,000','1e3','NaN','Infinity','1\n',' 1','1;process.exit()'])test('No executable or ambiguous number form: '+JSON.stringify(value),()=>assert.throws(()=>c('sum',[value]),/INVALID_CALCULATION_NUMBER/u));
test('Excessive count and digits are bounded',()=>{assert.throws(()=>c('sum',Array(101).fill('1')),/INVALID_CALCULATION_INPUT/u);assert.throws(()=>c('sum',['1'.repeat(25)]),/INVALID_CALCULATION_NUMBER/u);assert.throws(()=>c('multiply',Array(100).fill('999999999999999999999999')),/CALCULATION_TOO_LARGE/u);});
test('Unknown fields, invalid precision, and insufficient division operands refused',()=>{assert.throws(()=>calculateNumbers({operation:'sum',values:['1'],code:'2'}),/INVALID_CALCULATION_INPUT/u);assert.throws(()=>c('sum',['1'],13),/INVALID_CALCULATION_INPUT/u);assert.throws(()=>c('divide',['1']),/INVALID_CALCULATION_INPUT/u);});
test('Core package, startup and dialogue omit the optional calculator',async()=>{
  const read=file=>fs.readFile(new URL('../plugins/become-human/'+file,import.meta.url),'utf8');
  const {files}=JSON.parse(await read('package.json'));
  assert(!files.some(file=>file.includes('calculation')||file==='behavior-packs'));
  for(const file of ['driver.mjs','capability-dialogue.mjs']){
    assert.doesNotMatch(await read(file),/calculate-numbers|数值计算|capability-calculation|behavior-packs\/calculation/);
  }
});
test('Installing and removing the optional plugin changes the live catalog without losing receipts',async()=>{
  const id=crypto.randomUUID(),db=new DatabaseSync(':memory:');
  const journal={db,assertAdmitted:agent=>assert.equal(agent,id),transaction:fn=>fn(),audit(){},value:()=>0};
  const tools=new ToolExecutor(journal),plugins=new HumanPlugins({journal,controllerSessionId:id,tools});
  try{
    const tool=pluginResourceId('dsh-human-calculation','calculate-numbers');
    const catalog=()=>tools.contextCatalog(id),before=catalog();
    const submit=()=>tools.submit(id,{tool,input:{operation:'sum',values:['0.1','0.2']},requestId:crypto.randomUUID()});
    assert(!before.some(item=>item.id===tool||item.id==='calculate-numbers'));
    assert.throws(submit,/INVALID_TOOL_REQUEST/);
    let cleanup;
    apply({humanPlugins:plugins.service(),effect:setup=>{cleanup=setup();}});
    assert.equal(plugins.catalog()[0].counts.capabilities,1);
    const item=tools.catalog(id).find(row=>row.id===tool);
    assert.equal(item.effect,'read');assert.equal(item.backend,'local-calculation');assert.equal(item.autonomous,false);
    assertCapabilitySchema(calculationSchema);
    const input={operation:'sum',values:['1','2']};
    assert.deepEqual(validateCapabilityInput(item.inputSchema,input),input);
    assert(catalog().some(row=>row.id===tool));
    const job=submit(),completed=await tools.execute(id,job.id,{signal:new AbortController().signal,valid(){}});
    assert.equal(completed.status,'completed',completed.error);
    assert.equal(completed.result.decimal,'0.3');assert.equal(completed.result.inputValuesVerified,false);
    cleanup();
    assert.deepEqual(plugins.catalog(),[]);assert.deepEqual(catalog(),before);
    assert.throws(submit,/INVALID_TOOL_REQUEST/);
    assert.deepEqual(tools.get(id,job.id).result,completed.result);
  }finally{plugins.close();db.close();}
});
for(const {name,fn} of tests){
  try{await fn();cases.push({name,passed:true});}
  catch(e){cases.push({name,passed:false,error:e.message});}
}
const result={at:new Date().toISOString(),passed:cases.filter(x=>x.passed).length,failed:cases.filter(x=>!x.passed).length,cases,scope:'Decimal arithmetic, optional plugin lifecycle and historical receipts using in-memory SQLite.'};
if(process.env.BH_TEST_RESULT)await fs.writeFile(process.env.BH_TEST_RESULT,JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;

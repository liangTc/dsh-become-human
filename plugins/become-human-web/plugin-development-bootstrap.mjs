// The shell executes the bytes it hashes, never rereads a checked pathname.
// Both the outer verifier and its bounded child use this exact bootstrap.
export const verificationBootstrap="const{readFileSync}=require('node:fs'),{createHash}=require('node:crypto');(async()=>{const b=readFileSync(process.argv[1]);if(createHash('sha256').update(b).digest('hex')!==process.argv[2])throw Error('DEVELOPMENT_VERIFIER_HASH_MISMATCH');await import('data:text/javascript;base64,'+b.toString('base64'))})().catch(e=>{process.stderr.write(String(e.message).slice(0,200)+'\\n');process.exitCode=1})";
// Only verifier protocol codes may leave the original host tool result.
export const verificationFailureCodes=Object.freeze([
  'DEVELOPMENT_TEST_REQUIRED','DEVELOPMENT_TEST_FAILED','DEVELOPMENT_TEST_CASE_FAILED','DEVELOPMENT_TEST_EVIDENCE_INVALID',
  'DEVELOPMENT_CONFORMANCE_FAILED','DEVELOPMENT_CONFORMANCE_REQUIRED','DEVELOPMENT_VERIFIER_HASH_MISMATCH',
  'DEVELOPMENT_FILE_INVALID','DEVELOPMENT_ARTIFACT_CHANGED','DEVELOPMENT_VERIFICATION_FAILED'
]);
export function verificationCommand(file,sha){
  if(typeof file!=='string'||/[\r\n"`$]/.test(file)||!/^[a-f0-9]{64}$/.test(sha))throw Error('DEVELOPMENT_WORKSPACE_INVALID');
  return 'node -e "'+verificationBootstrap+'" "'+file+'" "'+sha+'"';
}

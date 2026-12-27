import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as diagnostics from './diagnostics.mjs';

test('recovery snapshot diagnostics distinguish host validation and wrapped engine responses without copying payloads', () => {
  const classify = diagnostics.classifyRecoverySnapshotRefusal;
  assert.equal(typeof classify, 'function');
  assert.deepEqual(classify({code:'opencode_invalid_response',message:'OpenCode returned invalid session messages',details:{issues:['PRIVATE']}}),
    {code:'opencode_invalid_response',validation:'messages'});
  assert.deepEqual(classify({code:'opencode_invalid_cursor',message:'The engine repeated a todo history cursor.'}),
    {code:'opencode_invalid_cursor',validation:'todo-cursor'});
  assert.deepEqual(classify({code:'opencode_request_failed',message:'PRIVATE',details:{status:502,detail:{code:'opencode_invalid_response',message:'The ordinary engine returned invalid session statuses.',extra:'PRIVATE'}}}),
    {code:'opencode_request_failed',upstreamStatus:502,validation:'ordinary-statuses'});
  assert.deepEqual(classify({code:'opencode_request_failed',details:{status:401,detail:'PRIVATE'}}),
    {code:'opencode_request_failed',upstreamStatus:401});
  assert.deepEqual(classify({code:'protected_history_invalid',message:'PRIVATE'}),{code:'protected_history_invalid'});
  for(const body of [null, 'PRIVATE', [], {code:'PRIVATE'}, {code:['internal_error']}, {code:'toString'}])
    assert.deepEqual(classify(body),{code:'unclassified'});
  for(const status of ['502',503.1,200,600,{},null]) {
    const body={code:'opencode_request_failed',details:{status,detail:{code:'PRIVATE',message:'The ordinary engine returned invalid session statuses.'}}};
    assert.deepEqual(classify(body),{code:'opencode_request_failed'});
  }
});

test('native recovery reports only the classified failure and keeps the original strict snapshot checks', async () => {
  const source=await readFile(new URL('../../../../scripts/test-isir-native.mjs',import.meta.url),'utf8');
  const start=source.indexOf("diagnostics.recoveryStage('snapshot-check')");
  const end=source.indexOf('const mappingResponse =',start);
  assert.ok(start>0&&end>start);
  const logs=[];
  const item={session:{id:'ses_original',location:{directory:'moved'}},messages:[{type:'user',id:'msg_original'}]};
  const run=(status,body,log=(...args)=>logs.push(args),mode='synthetic')=>runInNewContext(source.slice(start,end),{
    assert,diagnostics:{recoveryStage(){}},classifyRecoverySnapshotRefusal:diagnostics.classifyRecoverySnapshotRefusal,
    corpus:{mode},console:{error:log},recovered:{response:{status},body},moved:'moved',evidence:[{sessionId:'ses_original',messageId:'msg_original'}],
  });
  const denied={code:'opencode_request_failed',details:{status:503,detail:'PRIVATE'},message:'PRIVATE'};
  const primary=error=>error.code==='ERR_ASSERTION'&&error.actual===502&&error.expected===200;
  assert.throws(()=>run(502,denied),primary);
  assert.deepEqual(logs,[['Native recovery snapshot refusal',JSON.stringify({code:'opencode_request_failed',upstreamStatus:503})]]);
  assert.throws(()=>run(502,denied,()=>{throw new Error('PRIVATE');}),primary);
  assert.throws(()=>run(502,denied,undefined,'external'),primary);
  run(200,{item});
  for(const invalid of [{...item,messages:[]},{...item,session:{...item.session,id:'other'}},{...item,session:{...item.session,location:{directory:'old'}}}])
    assert.throws(()=>run(200,{item:invalid}),{code:'ERR_ASSERTION'});
  assert.equal(logs.length,1);
});

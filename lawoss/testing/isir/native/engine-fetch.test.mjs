import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

test('owned engine fetch observation preserves results/errors and excludes external or unknown routes', async () => {
  const module=await import('./engine-fetch.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return null;throw error;});
  assert.equal(typeof module?.observeNativeEngineFetch,'function','Passive owned engine fetch observation is required');
  const response=new Response('{}'),failure=new TypeError('private credential'),calls=[],records=[];
  const original=async(...args)=>{calls.push(args);if(args[1]?.fail)throw failure;return response;};
  const observed=module.observeNativeEngineFetch(original,record=>records.push(record));
  const options={method:'POST',headers:{authorization:'secret'},body:'private'};
  assert.equal(await observed('http://127.0.0.1:4321/api/debug/location?location%5Bdirectory%5D=private',{...options,method:'DELETE'}),response);
  assert.deepEqual(calls[0][1],{...options,method:'DELETE'});
  await assert.rejects(observed('http://127.0.0.1:4321/api/mcp',{fail:true}),error=>error===failure);
  // v1 routes no longer exist on engine 2.1.4 and are not observed.
  await observed('http://127.0.0.1:4321/instance/dispose',{method:'POST'});
  await observed('http://127.0.0.1:4321/mcp');
  const before=records.length;
  await observed('https://external.invalid/api/mcp');
  await observed('http://127.0.0.1:4321/unknown');
  assert.equal(records.length,before);
  assert.deepEqual(records.map(r=>[r.endpoint,r.state]),[['engine.dispose','pending'],['engine.dispose','headers'],['engine.warmup','pending'],['engine.warmup','failed']]);
  await observed('http://127.0.0.1:4321/api/experimental/mcp/synthetic/connect',{method:'POST'});
  await observed('http://127.0.0.1:4321/api/location/reload',{method:'POST'});
  assert.deepEqual(records.slice(4).map(r=>[r.endpoint,r.state]),[['engine.mcp','pending'],['engine.mcp','headers'],['engine.reload','pending'],['engine.reload','headers']]);
  assert.doesNotMatch(JSON.stringify(records),/secret|private|credential|127\.0|directory|external|authorization/);
  const brokenObserver=module.observeNativeEngineFetch(original,()=>{throw new Error('observer failed');});
  assert.equal(await brokenObserver('http://127.0.0.1:4321/api/mcp'),response);
});

test('owned engine fetch stdout parsing validates its allowlist and caps records', async () => {
  const module=await import('./engine-fetch.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return null;throw error;});
  assert.equal(typeof module?.nativeEngineFetchRecords,'function','Only validated bounded fetch receipts can reach CI logs');
  const lines=[];
  const observed=module.observeNativeEngineFetch(async()=>new Response('{}'),record=>lines.push(module.ENGINE_FETCH_PREFIX+JSON.stringify(record)));
  for(const [route,method] of [['/api/mcp','GET'],['/api/experimental/mcp/synthetic','PUT'],['/api/debug/location','DELETE']])
    for(let i=0;i<100;i++)await observed('http://127.0.0.1:4321'+route,{method});
  assert.equal(lines.length,64);
  const invalid=[
    {endpoint:'private',state:'pending',elapsedMs:0,request:1},
    {endpoint:'engine.dispose',state:'headers',elapsedMs:0,request:1,status:200,url:'secret'},
    {endpoint:'engine.dispose',state:'headers',elapsedMs:NaN,request:1,status:200},
    {endpoint:'engine.dispose',state:'headers',elapsedMs:0,request:1,status:999},
  ].map(record=>module.ENGINE_FETCH_PREFIX+JSON.stringify(record));
  const result=module.nativeEngineFetchRecords(['raw private stdout',...invalid,...lines,...lines].join('\n'));
  assert.equal(result.length,64);
  assert.doesNotMatch(JSON.stringify(result),/secret|private|url|NaN|999/);
});

test('early MCP pressure cannot displace later disposal receipts or concurrent completion pairs', async () => {
  const {observeNativeEngineFetch}=await import('./engine-fetch.mjs');
  const records=[],releases=[],response=new Response('{}');
  const observed=observeNativeEngineFetch(()=>new Promise(resolve=>releases.push(()=>resolve(response))),record=>records.push(record));
  const calls=[
    ...Array.from({length:100},()=>observed('http://127.0.0.1:4321/api/mcp')),
    ...Array.from({length:100},()=>observed('http://127.0.0.1:4321/api/experimental/mcp/synthetic/connect',{method:'POST'})),
    ...Array.from({length:8},()=>observed('http://127.0.0.1:4321/api/debug/location',{method:'DELETE'})),
  ];
  assert.equal(releases.length,208,'Every original fetch executes, regardless of admission to observation');
  for(const release of releases)release();
  assert.ok((await Promise.all(calls)).every(result=>result===response));
  assert.equal(records.length,64);
  assert.deepEqual(records.filter(r=>r.endpoint==='engine.dispose').map(r=>r.state),[...Array(8).fill('pending'),...Array(8).fill('headers')]);
  for(const pending of records.filter(r=>r.state==='pending'))
    assert.ok(records.some(r=>r.request===pending.request&&r.state==='headers'),'Every admitted request keeps its completion pair');
});

test('only synthetic credential GET failures are reported after many successful reads, without consuming the ordinary receipt budget', async () => {
  const {observeNativeEngineFetch,nativeEngineFetchRecords,ENGINE_FETCH_PREFIX}=await import('./engine-fetch.mjs');
  const synthetic={syntheticCredentials:true};
  const url='http://127.0.0.1:41000/api/credential';
  const lines=[];
  const log=r=>lines.push(ENGINE_FETCH_PREFIX+JSON.stringify(r));
  const ok=new Response('sensitive response');
  const denied=new Response('sensitive rejection',{status:401});
  const options={headers:{authorization:'Bearer sensitive token'}};
  let outcome=denied;
  const original=async (input, init)=>{
    if(String(input).endsWith('/api/credential'))assert.equal(init,options);
    if(outcome instanceof Error)throw outcome;
    return outcome;
  };
  const inactive=observeNativeEngineFetch(original,log);
  assert.equal(await inactive(url,options),denied);
  const observed=observeNativeEngineFetch(original,log,synthetic);
  assert.equal(await observed('https://outside.invalid/api/credential',options),denied);
  assert.equal(lines.length,0);
  outcome=ok;
  for(let i=0;i<200;i++)assert.equal(await observed(url,options),ok);
  assert.equal(ok.bodyUsed,false);
  assert.deepEqual(lines,[]);
  for(let i=0;i<100;i++)await observed('http://127.0.0.1:41000/api/mcp',options);
  for(const [route,method] of [['/api/experimental/mcp/fixture','PUT'],['/api/debug/location','DELETE']])
    for(let i=0;i<100;i++)await observed('http://127.0.0.1:41000'+route,{method});
  assert.equal(lines.length,64);
  outcome=denied;
  assert.equal(await observed(url,options),denied);
  assert.equal(denied.bodyUsed,false);
  for(const [name,code] of [['Error','ECONNREFUSED'],['Error','ECONNRESET'],['Error','UND_ERR_SOCKET'],['TimeoutError',undefined],['Error','UND_ERR_HEADERS_TIMEOUT'],['AbortError',undefined],['Error','sensitive cause']]){
    const inner=Object.assign(new Error('sensitive nested detail'),{name,code});
    outcome=new TypeError('sensitive outer detail',{cause:inner});
    await assert.rejects(observed(new URL(url),options),error=>error===outcome);
  }
  outcome=denied;
  for(let i=0;i<200;i++)assert.equal(await observed(url,options),denied);
  assert.equal(lines.length,72);
  assert.doesNotMatch(lines.join(''),/sensitive|127\.0|outside|fixture|Bearer|Authorization/i);
  const result=nativeEngineFetchRecords(lines.join('\n'),synthetic);
  assert.equal(result.length,72);
  assert.equal(nativeEngineFetchRecords(lines.join('\n')).length,64);
  assert.deepEqual(result.slice(64).map(row=>row.causeCode??row.status),[401,'ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET','timeout','timeout','aborted','other']);
  assert.ok(result.slice(64).every(row=>row.endpoint==='engine.credential'));
});

test('credential receipts reject unknown fields, codes, status/state combinations and successful-response payloads', async () => {
  const {nativeEngineFetchRecords,ENGINE_FETCH_PREFIX}=await import('./engine-fetch.mjs');
  const base={endpoint:'engine.credential',request:1,state:'failed',elapsedMs:1,causeCode:'other'};
  const invalid=[
    {...base, causeCode:'Bearer sensitive'}, {...base, elapsedMs:-1}, {...base, headers:{}}, {...base, status:401},
    {...base, state:'headers', status:503}, {...base,state:'headers',status:200,causeCode:undefined},
    {...base, state:'pending',causeCode:undefined}, {...base, endpoint:'engine.dispose',errorName:'TypeError'},
  ];
  assert.deepEqual(nativeEngineFetchRecords(invalid.map(r=>ENGINE_FETCH_PREFIX+JSON.stringify(r)).join('\n'),{syntheticCredentials:true}),[]);
});

test('owned process output retains independent normal and credential limits across relaunch', async () => {
  const {ownedNativeEngineFetchRecords,ENGINE_FETCH_PREFIX}=await import('./engine-fetch.mjs');
  const owner=(label,ordinary,credentials)=>({label,output:()=>[
    ...Array.from({length:ordinary},(_,i)=>({endpoint:'engine.mcp',request:i+1,state:'headers',status:200,elapsedMs:1})),
    ...Array.from({length:credentials},(_,i)=>({endpoint:'engine.credential',request:i+1,state:'failed',causeCode:'ECONNRESET',elapsedMs:1})),
  ].map(r=>ENGINE_FETCH_PREFIX+JSON.stringify(r)).join('\n')});
  const owners=[owner('electron',64,8),{label:'vite',output:()=>{throw new Error('Unowned stream read');}},owner('electron-relaunch',3,2)];
  const receipts=ownedNativeEngineFetchRecords(owners,{syntheticCredentials:true});
  assert.equal(receipts.length,72);
  assert.deepEqual(receipts.filter(r=>r.endpoint==='engine.credential').map(r=>r.process),[...Array(6).fill('electron'),'electron-relaunch','electron-relaunch']);
  assert.deepEqual(receipts.slice(0,64).map(r=>r.process),[...Array(61).fill('electron'),...Array(3).fill('electron-relaunch')]);
  assert.deepEqual(ownedNativeEngineFetchRecords(owners),receipts.slice(0,64));
});

test('a throwing observer never changes a credential fetch',async()=>{
  const {observeNativeEngineFetch}=await import('./engine-fetch.mjs');
  const denied=new Response('rejected',{status:401});
  const observed=observeNativeEngineFetch(async()=>denied,()=>{throw new Error('observer failure');},{syntheticCredentials:true});
  assert.equal(await observed('http://127.0.0.1:41000/api/credential',{}),denied);
});

test('engine-fetch.mjs never swallows an error without saying why',async()=>{
  // An empty catch hides the reason it is safe. Say why in a comment, as the other handlers here do.
  const source=await readFile(new URL('./engine-fetch.mjs',import.meta.url),'utf8');
  assert.deepEqual(source.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g)??[],[],'engine-fetch.mjs has an empty catch block: give it a comment that states why the error is safe to ignore');
});

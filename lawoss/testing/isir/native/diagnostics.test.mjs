import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import { mkdtemp, readFile, rm, mkdir, writeFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNativeDiagnostics, summarizeNetwork, errorMetadata, settleCleanup, projectEngineLog, observePromptClick, summarizePromptEvents } from './diagnostics.mjs';

test('recovered renderer identity waits for the actual settled moved root and owned client', async () => {
  const { recoveryRendererIdentity } = await import('./diagnostics.mjs');
  assert.equal(typeof recoveryRendererIdentity, 'function');
  const expected={workspaceId:'synthetic-workspace',root:'/synthetic/moved',baseUrl:'http://127.0.0.1:4321/'};
  const ready={selectedWorkspaceId:expected.workspaceId,workspaces:[{id:expected.workspaceId,path:expected.root}],baseUrl:'http://127.0.0.1:4321',connected:true,loading:false,retryingWorkspaceIds:[]};
  assert.equal(recoveryRendererIdentity(ready,expected).ready,true);
  for (const snapshot of [undefined,null,{}, {...ready,selectedWorkspaceId:'old'}, {...ready,workspaces:[{id:expected.workspaceId,path:'/synthetic/old'}]}, {...ready,baseUrl:'http://127.0.0.1:1234'}, {...ready,baseUrl:'https://private.example'}, {...ready,baseUrl:'http://private:secret@127.0.0.1:4321'}, {...ready,loading:true}, {...ready,connected:false}, {...ready,retryingWorkspaceIds:[expected.workspaceId]}, {...ready,retryingWorkspaceIds:null}, {...ready,retryingWorkspaceIds:[null]}, {...ready,workspaces:null}]) {
    assert.equal(recoveryRendererIdentity(snapshot,expected).ready,false);
  }
  assert.equal(recoveryRendererIdentity(ready,{}).ready,false);
  assert.equal(recoveryRendererIdentity(ready,null).ready,false);
  assert.doesNotMatch(JSON.stringify(recoveryRendererIdentity({...ready,raw:'private DOM',error:'secret'},expected)),/synthetic|private|secret|4321|baseUrl/);
});

test('recovery diagnostics project fixed panel states and bounded values without arbitrary metadata', async () => {
  const { summarizeRecoveryVerification } = await import('./diagnostics.mjs');
  assert.equal(typeof summarizeRecoveryVerification, 'function');
  const result = summarizeRecoveryVerification({
    visibility:'visible',focused:true,viewportWidth:1800,viewportHeight:1400,panelCount:2,visiblePanelCount:1,firstPanelVisible:false,firstPanelVerified:false,visible:true,folderMatches:true,selectedFiles:4,alerts:1,
    badges:{verified:0,checking:2,invalid:1,secret:'private DOM'},
    controls:{prepareFolder:{count:1,disabled:0,error:'private error'},validate:{count:2,disabled:2},secret:'private URL'},
    identity:{ready:true,workspaceRoot:false,serverOrigin:true,private:'private identity'},
    text:'private source',url:'https://private.example',error:'private message',
  }, []);
  assert.equal(result.panel.focused,true);
  assert.equal(result.panel.selectedFiles,4);
  assert.deepEqual(result.panel.viewport,{width:1800,height:1400});
  assert.equal(result.panel.visiblePanelCount,1);assert.equal(result.panel.firstPanelVisible,false);
  assert.equal(result.panel.badges.checking,2);
  assert.deepEqual(result.panel.controls.validate,{count:2,disabled:2});
  assert.equal(result.identity.ready,true);assert.equal(result.identity.workspaceRoot,false);
  assert.doesNotMatch(JSON.stringify(result),/private|secret|text|url|error/);
  const malformed=summarizeRecoveryVerification({visibility:'private source',focused:'private',panelCount:Infinity,selectedFiles:21,badges:{checking:-1},controls:{validate:{count:1e99,disabled:NaN}}},[]);
  assert.equal(malformed.panel.visibility,'unknown');assert.equal(malformed.panel.focused,null);
  assert.equal(malformed.panel.selectedFiles,null);assert.equal(malformed.panel.panelCount,0);
  assert.equal(malformed.panel.badges.checking,0);assert.equal(malformed.panel.controls.validate.count,0);
});

test('recovery request timings use fixed document categories and monotonic network timestamps', async () => {
  const { summarizeRecoveryVerification } = await import('./diagnostics.mjs');
  assert.equal(typeof summarizeRecoveryVerification, 'function');
  const event=(method,params)=>({method,params});
  const request=(requestId,url,timestamp,method='GET')=>event('Network.requestWillBeSent',{requestId,timestamp,request:{url,method,headers:{authorization:'private'},postData:'private'}});
  const result=summarizeRecoveryVerification({},[
    request('private-read','http://127.0.0.1:1234/workspace/private/lawoss/documents/private-id/read?token=private',1),
    event('Network.responseReceived',{requestId:'private-read',timestamp:1.4,response:{status:200}}),
    event('Network.loadingFinished',{requestId:'private-read',timestamp:1.5}),
    request('private-outputs','http://127.0.0.1:1234/workspace/private/lawoss/documents/outputs',1.5),
    request('external','https://private.example/workspace/private/lawoss/documents/outputs',1.6),
    request('prepare','http://127.0.0.1:1234/workspace/private/lawoss/documents/prepare',1.7,'POST'),
    event('Network.loadingFailed',{requestId:'prepare',timestamp:2,errorText:'private'}),
    event('Runtime.exceptionThrown',{timestamp:1792219181652,exceptionDetails:{text:'private'}}),
  ]);
  assert.deepEqual(result.requests.read,{started:1,pending:0,finished:1,failed:0,httpOk:1,httpFailure:0,maxElapsedMs:500,maxHeadersMs:400});
  assert.equal(result.requests.outputs.pending,1);assert.equal(result.requests.outputs.maxElapsedMs,500);
  assert.equal(result.requests.prepare.failed,1);assert.equal(result.requests.prepare.maxElapsedMs,300);
  const bounded=summarizeRecoveryVerification({},[
    request('bounded','http://127.0.0.1:1234/workspace/private/lawoss/documents',1),
    event('Network.loadingFinished',{requestId:'bounded',timestamp:1e99}),
  ]);
  assert.equal(bounded.requests.sources.maxElapsedMs,300_000);
  assert.deepEqual(Object.keys(bounded.requests),['sources','read','outputs','prepare']);
  assert.doesNotMatch(JSON.stringify(result),/private|https|127\.0|requestId|headers|postData|errorText/);
});

test('workspace engine proxy diagnostics keep typed endpoints without workspace identities', () => {
  const result = summarizeNetwork([
    { method:'Network.requestWillBeSent',params:{requestId:'synthetic',timestamp:1,request:{url:'http://127.0.0.1:999/workspace/private-id/opencode/info'}} },
    { method:'Network.requestWillBeSent',params:{requestId:'reload',timestamp:2,request:{url:'http://127.0.0.1:999/workspace/private-id/engine/reload'}} },
    { method:'Network.requestWillBeSent',params:{requestId:'model',timestamp:3,request:{url:'http://127.0.0.1:999/workspace/private-id/opencode/model?location%5Bdirectory%5D=private'}} },
    { method:'Network.requestWillBeSent',params:{requestId:'queue',timestamp:4,request:{url:'http://127.0.0.1:999/workspace/private-id/sessions/ses_private/queue',method:'POST'}} },
    { method:'Network.requestWillBeSent',params:{requestId:'v1',timestamp:5,request:{url:'http://127.0.0.1:999/workspace/private-id/opencode/path?directory=private'}} },
  ]);
  // LAWOSS v2: engine 2.1.4 routes; the v1 `/path` probe is no longer a typed endpoint.
  assert.deepEqual(result.requests.map(r=>r.endpoint), ['engine.info','engine.reload','engine.model','queue','other']);
  assert.doesNotMatch(JSON.stringify(result), /private-id|127\.0/);
});

test('network diagnostics retain pending prepare and streams without payload, IDs, URLs or headers', () => {
  const events = [
    { method:'Network.requestWillBeSent',params:{requestId:'secret-id',timestamp:1,request:{url:'http://127.0.0.1:999/workspace/private/lawoss/documents/prepare?token=secret',method:'POST',headers:{authorization:'secret'},postData:'private-source'}}},
    { method:'Network.requestWillBeSent',params:{requestId:'other-secret',timestamp:2,request:{url:'http://127.0.0.1:999/event?directory=private',method:'GET'}}},
    { method:'Network.responseReceived',params:{requestId:'other-secret',timestamp:3,response:{status:200,mimeType:'text/event-stream',headers:{cookie:'secret'}}}},
  ];
  const result=summarizeNetwork(events);
  assert.equal(result.pending,2); assert.equal(result.streams,1);
  assert.deepEqual(result.requests.map(r=>[r.endpoint,r.status]),[['documents.prepare',null],['scoped-workspace-engine',200]]);
  assert.doesNotMatch(JSON.stringify(result),/secret|private|127\.0|headers|postData/);
});

test('network durations use only monotonic Network timestamps and stop at completion',()=>{
  const result=summarizeNetwork([
    {method:'Network.requestWillBeSent',params:{requestId:'a',timestamp:10,request:{url:'http://localhost/provider'}}},
    {method:'Runtime.consoleAPICalled',params:{timestamp:1800000000000,args:[{value:'private'}]}},
    {method:'Network.loadingFinished',params:{requestId:'a',timestamp:10.25}},
    {method:'Network.requestWillBeSent',params:{requestId:'b',timestamp:11,request:{url:'http://localhost/provider'}}},
  ]);
  assert.equal(result.requests.find(r=>r.state==='finished').ageMs,250);
  assert.equal(result.requests.find(r=>r.state==='pending').ageMs,0);
});

test('document epochs separate historical pending requests and classify independent subscriptions',()=>{
  const request=(id,loader,url,time,type='Fetch')=>({method:'Network.requestWillBeSent',params:{requestId:id,loaderId:loader,frameId:'private-frame',type,timestamp:time,request:{url:`http://localhost${url}`}}});
  const result=summarizeNetwork([
    request('a','old','/sync/events',1),
    request('b','old','/event',2),
    request('c','old','/event?directory=private-root',3),
    request('d','old','/workspace/ws_native_7/events',4),
    request('navigation','new','/',5,'Document'),
    {method:'Page.frameNavigated',params:{frame:{id:'private-frame',loaderId:'new',url:'http://localhost/?secret=private'}}},
    request('e','new','/workspace/ws_native_8/opencode/event',6),
    {method:'Network.responseReceived',params:{requestId:'e',timestamp:6.1,response:{status:200,mimeType:'text/event-stream'}}},
  ]);
  assert.equal(result.pending,2);assert.equal(result.streams,1);
  assert.equal(result.history.pending,4);assert.equal(result.history.total,4);
  assert.deepEqual(result.history.requests.map(r=>r.endpoint),['app-sync','unscoped-engine','scoped-workspace-engine','reload-poll']);
  assert.equal(result.requests.find(r=>r.stream).workspaceIndex,8);
  assert.ok(result.history.requests.every(r=>r.epoch<result.epoch));
  assert.doesNotMatch(JSON.stringify(result),/private|localhost|frame|loader|directory/);
});

test('redirects and request ID reuse preserve bounded history without silently finishing old requests',()=>{
  const events=[];
  for(let i=0;i<300;i++){
    events.push({method:'Network.requestWillBeSent',params:{requestId:'reused',loaderId:`loader-${i}`,type:'Document',frameId:'frame',timestamp:i+1,request:{url:'http://localhost/'}}});
    events.push({method:'Page.frameNavigated',params:{frame:{id:'frame',loaderId:`loader-${i}`}}});
  }
  events.push({method:'Network.requestWillBeSent',params:{requestId:'reused',loaderId:'loader-299',timestamp:301,redirectResponse:{status:302},request:{url:'http://localhost/provider'}}});
  const result=summarizeNetwork(events);
  assert.equal(result.total,2);assert.equal(result.pending,1);
  assert.equal(result.history.total,299);assert.equal(result.history.pending,299);
  assert.ok(result.history.requests.length<=128);assert.ok(result.requests.length<=128);
  assert.equal(result.requests.find(r=>r.state==='redirected').status,302);
});

test('late old-document completion updates history and subframe navigation does not reset the main epoch',()=>{
  const result=summarizeNetwork([
    {method:'Network.requestWillBeSent',params:{requestId:'old',loaderId:'one',frameId:'main',timestamp:1,request:{url:'http://localhost/event'}}},
    {method:'Network.responseReceived',params:{requestId:'old',timestamp:2,response:{status:200,mimeType:'text/event-stream'}}},
    {method:'Page.frameNavigated',params:{frame:{id:'main',loaderId:'two'}}},
    {method:'Page.frameNavigated',params:{frame:{id:'child',parentId:'main',loaderId:'three'}}},
    {method:'Network.requestWillBeSent',params:{requestId:'new',loaderId:'two',frameId:'main',timestamp:3,request:{url:'http://localhost/provider'}}},
    {method:'Network.loadingFailed',params:{requestId:'old',timestamp:4}},
  ]);
  assert.equal(result.epoch,1);assert.equal(result.pending,1);
  assert.equal(result.history.pending,0);assert.equal(result.history.streams,0);
  assert.equal(result.history.requests[0].state,'failed');
  assert.equal(result.history.requests[0].ageMs,3000);
});

test('diagnostic storage is bounded and lost request correlation is explicit',()=>{
  const events=Array.from({length:5000},(_,i)=>({method:'Network.requestWillBeSent',params:{requestId:`private-${i}`,timestamp:i,request:{url:`http://origin-${i}/provider`}}}));
  const result=summarizeNetwork(events);
  assert.equal(result.total,5000);assert.equal(result.pending,5000);
  assert.equal(result.trackingDropped,904);
  assert.equal(result.requests.length,128);assert.equal(result.history.requests.length,0);
  assert.ok(result.requests.every(r=>r.origin===null));
  assert.doesNotMatch(JSON.stringify(result),/private|origin-/);
});

test('renderer aggregates retain failed imports under pending tail pressure without private paths or exception text', () => {
  const events = [
    { method:'Network.requestWillBeSent',params:{requestId:'private-dependency',timestamp:1,request:{url:'http://127.0.0.1:999/node_modules/private-client.js?token=secret'}} },
    { method:'Network.responseReceived',params:{requestId:'private-dependency',timestamp:2,response:{status:500}} },
    { method:'Network.loadingFinished',params:{requestId:'private-dependency',timestamp:3} },
    ...Array.from({length:130},(_,i)=>({method:'Network.requestWillBeSent',params:{requestId:`private-${i}`,timestamp:4,request:{url:`http://127.0.0.1:999/src/private-case-${i}.tsx`}}})),
    { method:'Runtime.exceptionThrown',params:{timestamp:1792219181651,exceptionDetails:{text:'secret private-case',exception:{className:'TypeError',description:'secret'}}} },
    { method:'Runtime.exceptionThrown',params:{timestamp:1792219181652,exceptionDetails:{exception:{className:'PrivateClientError'}}} },
  ];
  const result=summarizeNetwork(events);
  assert.equal(result.requests.length,128);
  assert.ok(result.renderer,'All renderer requests must contribute to bounded aggregates');
  assert.deepEqual(result.renderer.network,[
    {category:'dependency',statusFamily:'5xx',state:'finished',count:1},
    {category:'source',statusFamily:'none',state:'pending',count:130},
  ]);
  assert.equal(result.renderer.http500Count,1);
  assert.deepEqual(result.renderer.exceptions,[{name:'TypeError',count:1},{name:'Error',count:1}]);
  assert.equal(result.requests[0].ageMs,0,'Runtime epoch timestamps must not enter the Network monotonic clock');
  assert.doesNotMatch(JSON.stringify(result),/private|secret|127\.0|PrivateClientError|tsx|\.js/);
});

test('adversarial renderer statuses cannot create unbounded aggregate keys', () => {
  const events=Array.from({length:2000},(_,i)=>[
    {method:'Network.requestWillBeSent',params:{requestId:String(i),timestamp:1,request:{url:'http://127.0.0.1:999/src/private.ts'}}},
    {method:'Network.responseReceived',params:{requestId:String(i),timestamp:2,response:{status:i-1000}}},
    {method:'Network.loadingFinished',params:{requestId:String(i),timestamp:3}},
  ]).flat();
  const result=summarizeNetwork(events);
  assert.ok(result.renderer.network.length<=84,'Four fixed categories, seven status families and three states bound the aggregate');
  assert.equal(result.renderer.network.reduce((sum,r)=>sum+r.count,0),2000);
  assert.equal(result.renderer.http500Count,1);
  assert.ok(result.renderer.network.every(r=>['none','1xx','2xx','3xx','4xx','5xx','other'].includes(r.statusFamily)));
});

test('renderer request categories and monotonic ages use fixed labels only', () => {
  const result=summarizeNetwork([
    ...['/assets/private.png','/@vite/client','/@fs/private/node_modules/pkg/index.js'].map((pathname,i)=>({method:'Network.requestWillBeSent',params:{requestId:String(i),timestamp:1,request:{url:`http://127.0.0.1:999${pathname}`}}})),
    {method:'Network.loadingFailed',params:{requestId:'0',timestamp:2,errorText:'private failure'}},
    {method:'Runtime.consoleAPICalled',params:{timestamp:1792219181652,args:[{value:'secret'}]}},
  ]);
  assert.ok(result.renderer,'Renderer categories must be summarized');
  assert.deepEqual(result.renderer.network.map(r=>[r.category,r.state]),[['asset','failed'],['internal','pending'],['dependency','pending']]);
  assert.ok(result.requests.every(r=>r.ageMs===1000));
  assert.doesNotMatch(JSON.stringify(result),/private|secret|127\.0|errorText/);
});

test('only explicitly enabled CI synthetic diagnostics can publish the allowlisted artifact', async () => {
  assert.throws(()=>createNativeDiagnostics({enabled:true,ci:true,mode:'local',outputFile:'/tmp/nope'}),/synthetic/);
  const root=await mkdtemp(path.join(tmpdir(),'native-diagnostics-test-'));
  try {
    const outputFile=path.join(root,'safe.json');
    const diagnostics=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    diagnostics.phase('startup');
    await assert.rejects(diagnostics.fetch('http://127.0.0.1:1/provider?token=secret',{},30),Error);
    await diagnostics.write({events:[],error:new Error('credential=secret',{cause:Object.assign(new Error('private'),{code:'UND_ERR_HEADERS_TIMEOUT'})})});
    const result=await readFile(outputFile,'utf8');
    assert.match(result,/UND_ERR_HEADERS_TIMEOUT/);assert.match(result,/provider/);assert.doesNotMatch(result,/secret|private|credential|127\.0/);
    assert.equal(JSON.parse(result).requests[0].state,'failed');
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('cleanup attempts every owned resource and preserves the primary failure', async()=>{
  const primary=new Error('primary');let last=false;
  const result=await settleCleanup(primary,[()=>{throw new Error('cleanup');},()=>{last=true;}]);
  assert.equal(result.error,primary);assert.equal(last,true);assert.equal(result.failures.length,1);
  assert.equal((await settleCleanup(null,[()=>{throw new Error('cleanup');}])).error.name,'AggregateError');
  assert.deepEqual(errorMetadata(Object.assign(new Error('secret'),{code:'EPERM'})),{name:'Error',code:'EPERM'});
});

test('a real stalled HTTP header boundary aborts with endpoint and timing retained',async()=>{
  const { createServer }=await import('node:http');
  const server=createServer(()=>{});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const root=await mkdtemp(path.join(tmpdir(),'native-timeout-test-'));
  try {
    const outputFile=path.join(root,'safe.json');
    const diagnostics=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    diagnostics.phase('configure-provider');
    await assert.rejects(diagnostics.fetch(`http://127.0.0.1:${server.address().port}/provider?directory=private`,{},40),{name:'TimeoutError'});
    await diagnostics.write();
    const result=JSON.parse(await readFile(outputFile,'utf8'));
    assert.equal(result.requests[0].endpoint,'provider');assert.equal(result.requests[0].state,'failed');
    assert.ok(result.requests[0].elapsedMs>=30&&result.requests[0].elapsedMs<1000);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});

test('failure probes reach the actual failing case and otherwise the selected workspace',async()=>{
  const {createServer}=await import('node:http');
  const received=[];
  const server=createServer((req,res)=>{received.push(req.url);res.writeHead(200).end('{"documents":[],"secret":"private"}');});
  const root=await mkdtemp(path.join(tmpdir(),'native-probe-test-'));
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const outputFile=path.join(root,'safe.json');
    const diagnostics=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    const args={serverInfo:{baseUrl:`http://127.0.0.1:${server.address().port}`},serverAuth:{authorization:'Bearer private'},workspaces:Array.from({length:10},(_,i)=>({id:`ws_native_${i+1}`})),selectedIndex:4};
    diagnostics.phase('preparation-admission',7);
    await diagnostics.probeWorkspace(args);
    diagnostics.phase('extra-cases');
    await diagnostics.probeWorkspace(args);
    assert.deepEqual(received,['/workspace/ws_native_7/lawoss/documents','/workspace/ws_native_4/lawoss/documents']);
    await diagnostics.write();
    const text=await readFile(outputFile,'utf8'),result=JSON.parse(text);
    assert.deepEqual(result.requests.map(r=>[r.probeCaseIndex,r.status]),[[7,200],[4,200]]);
    assert.doesNotMatch(text,/private|secret|Bearer|127\.0|ws_native/);
  } finally {
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true});
  }
});

test('selected-instance category and finite startup/census projections are bounded and exclude raw identity',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'native-stages-test-'));
  try{
    const outputFile=path.join(root,'safe.json'),d=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    d.phase('startup');
    for(let i=0;i<40;i++)d.startup(['request','headers','body','verified'][i%4]);
    for(let i=0;i<150;i++)d.ownedProcess({stage:'term-wait',index:i+1,elapsedMs:i,knownLive:1,unknown:0,moved:0,mismatched:0,leaderExited:true,anchored:true,pid:987654,uid:987654,start:'PRIVATE-IDENTITY',command:'PRIVATE-COMMAND',directory:'PRIVATE-ROOT'});
    assert.throws(()=>d.startup('PRIVATE-STAGE'),/stage/);
    assert.throws(()=>d.ownedProcess({stage:'PRIVATE-STAGE'}),/stage/);
    assert.throws(()=>d.ownedProcess({stage:'term-wait',index:-1}),/census/);
    await d.write({events:[{method:'Network.requestWillBeSent',params:{requestId:'PRIVATE-ID',timestamp:1,request:{url:'http://private-host/info?location%5Bdirectory%5D=PRIVATE-ROOT&token=PRIVATE-TOKEN'}}}]});
    const text=await readFile(outputFile,'utf8'),result=JSON.parse(text);
    assert.equal(result.schema,7);assert.equal(result.network.requests[0].endpoint,'engine.info');
    assert.equal(result.startup.length,32);assert.equal(result.startupDropped,8);
    assert.equal(result.ownedProcesses.length,128);assert.equal(result.ownedProcessesDropped,22);
    assert.deepEqual(result.ownedProcesses[0],{phase:'startup',stage:'term-wait',index:23,elapsedMs:22,knownLive:1,unknown:0,moved:0,mismatched:0,leaderExited:true,anchored:true});
    assert.doesNotMatch(text,/PRIVATE|private-host|987654|"pid"|"uid"|command|"directory"/);
  }finally{await rm(root,{recursive:true,force:true});}
});

// Source-format synthetic fixtures only. Removing the scope, grammar or bounded
// read checks must make these assertions fail, without publishing fixture bytes.
const logLaunch=Date.parse('2026-10-15T10:00:00.000Z');
const logLine=(message,extra='',level='INFO',time=logLaunch+1,run='PRIVATE-RUN')=>
  `timestamp=${new Date(time).toISOString()} level=${level} run=${run} message=${JSON.stringify(message)}${extra?' '+extra:''}\n`;
async function logFixture(run){
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'lawoss-isir-native-')));
  try{
    const selectedDirectory=path.join(root,'cases','PRIVATE-CASE');
    await mkdir(selectedDirectory,{recursive:true});
    const logFile=path.join(root,'runtime/engine-home/data/opencode/log/opencode.log');
    await mkdir(path.dirname(logFile),{recursive:true});
    const outputFile=path.join(root,'safe.json');
    const capture={error:new Error('PRIVATE-PRIMARY'),selectedDirectory,launchWallMs:logLaunch,deadlineWallMs:logLaunch+90000,captureWallMs:logLaunch+90001};
    const make=(options={})=>{const d=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',ownedRoot:root,outputFile,...options});d.phase('startup');return d;};
    await run({root,selectedDirectory,logFile,outputFile,capture,make});
  }finally{await rm(root,{recursive:true,force:true});}
}
async function capturedLog(f,d=f.make(),capture=f.capture){
  await d.captureEngineLog(capture);
  await d.write({error:capture.error});
  return JSON.parse(await readFile(f.outputFile,'utf8'));
}
function assertClosedLog(value){
  const keys=['status','clockWindowValid','correlation','absenceInconclusive','bytesRead','unscannedBytesAtOpen','fileChanged','scannedLines','oversizedLineCount','partialLineCount','malformedCount','unknownCount','timestampOutlierCount','otherDirectoryCount','runCount','directoryCount','ambiguous','lineLimitReached','eventLimitReached','droppedEvents','events'];
  assert.deepEqual(Object.keys(value).sort(),keys.sort());
  assert.ok(['disabled','unavailable','missing','unreadable','unsafe','available'].includes(value.status));
  assert.equal(value.correlation,'unavailable');assert.equal(value.absenceInconclusive,true);
  for(const key of ['bytesRead','unscannedBytesAtOpen','scannedLines','oversizedLineCount','partialLineCount','malformedCount','unknownCount','timestampOutlierCount','otherDirectoryCount','runCount','directoryCount','droppedEvents'])assert.ok(Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=Number.MAX_SAFE_INTEGER,key);
  for(const key of ['clockWindowValid','absenceInconclusive','fileChanged','ambiguous','lineLimitReached','eventLimitReached'])assert.equal(typeof value[key],'boolean',key);
  assert.ok(value.bytesRead<=262144);assert.ok(value.scannedLines<=4096);assert.ok(value.events.length<=64);
  for(const event of value.events){
    assert.deepEqual(Object.keys(event).sort(),['event','evidenceScope']);
    assert.ok(['selected-directory','engine-run'].includes(event.evidenceScope));
    // LAWOSS v2: markers verified against the engine 2.1.4 derivative log.
    assert.match(event.event,/^(?:(location\.(boot|evict|reload)|cli\.start|database\.bootstrap|plugin\.(load-error|watch-error))-observed|service\.registration-(read-failed|replaced))$/);
  }
}
test('default engine log uses exact tuples, private fields and selected-directory scope only',async()=>{
  await logFixture(async f=>{
    const sentinels=['PRIVATE-AUTH','https://PRIVATE-URL','PRIVATE-BODY','PRIVATE-ERROR','PRIVATE-CAUSE','PRIVATE-STACK','PRIVATE-COMMAND','PRIVATE-PLUGIN','PRIVATE-RUN','PRIVATE-CASE','PRIVATE-ANNOTATION'];
    const extras=sentinels.map((v,i)=>`field${i}=${JSON.stringify(v+' \"quoted\" \\ escaped')}`).join(' ');
    const known=[['cli starting','INFO','cli.start-observed'],['database schema bootstrap completed','INFO','database.bootstrap-observed'],['location services reloaded','INFO','location.reload-observed'],['failed to load plugin','WARN','plugin.load-error-observed'],['configured plugin watch failed','ERROR','plugin.watch-error-observed']];
    const selected=['location services booted','location services evicted'];
    await writeFile(f.logFile,selected.map(m=>logLine(m,`directory=${JSON.stringify(f.selectedDirectory)} ${extras}`)).join('')+known.map(([m,l])=>logLine(m,extras,l)).join(''));
    const result=await capturedLog(f),log=result.engineLog;
    assert.equal(result.schema,7);assertClosedLog(log);assert.equal(log.status,'available');
    assert.deepEqual(log.events.slice(0,2),['location.boot-observed','location.evict-observed'].map(event=>({event,evidenceScope:'selected-directory'})));
    assert.deepEqual(log.events.slice(2),known.map(([, ,event])=>({event,evidenceScope:'engine-run'})));
    assert.equal(log.runCount,1);assert.equal(log.directoryCount,1);assert.equal(log.ambiguous,false);
    for(const sentinel of sentinels)assert.ok(!JSON.stringify(result).includes(sentinel),sentinel);
  });
});
test('engine records reject spoofed fields, duplicate keys, malformed, partial and time outliers',async()=>{
  await logFixture(async f=>{
    const dir=`directory=${JSON.stringify(f.selectedDirectory)}`;
    const records=[
      logLine('location services booted',dir),
      logLine('PRIVATE-UNKNOWN',`fake=${JSON.stringify('message=bootstrapping')} ${dir}`),
      logLine('location services booted',dir,'ERROR'),
      logLine('location services booted',dir+' message=bootstrapping'),
      logLine('location services booted',dir+' level=INFO'),
      logLine('location services booted',dir+' directory=PRIVATE-OTHER'),
      logLine('location services booted',`directory=${JSON.stringify(path.join(f.root,'PRIVATE-OTHER'))}`),
      logLine('location services booted',dir,'INFO',logLaunch-1),
      logLine('location services booted',dir,'INFO',logLaunch+90001),
      'timestamp=PRIVATE-TIME level=INFO run=PRIVATE-RUN message=bootstrapping\n',
      'timestamp=2026-10-15T10:00:00.001Z level=INFO run=PRIVATE-RUN message="bad\\q"\n',
      logLine('location services booted',dir+' bad="unterminated'),
      'x'.repeat(16385)+'\n',
      logLine('location services booted',dir).trimEnd(),
    ];
    await writeFile(f.logFile,records.join(''));
    const {engineLog:log}=await capturedLog(f);assertClosedLog(log);
    assert.equal(log.events.length,1);assert.equal(log.malformedCount,6);assert.equal(log.unknownCount,2);
    assert.equal(log.otherDirectoryCount,1);assert.equal(log.timestampOutlierCount,2);
    assert.equal(log.oversizedLineCount,1);assert.equal(log.partialLineCount,1);
    assert.doesNotMatch(JSON.stringify(log),/PRIVATE/);
  });
});
test('engine log guard has zero filesystem operations without an eligible primary failure',async()=>{
  await logFixture(async f=>{
    const io=new Proxy({}, {get(){throw new Error('PRIVATE-FS-MUST-NOT-RUN');}});
    for(const [options,capture,phase] of [[{enabled:false},f.capture,'startup'],[{enabled:false,ci:false,mode:'local'},f.capture,'startup'],[{}, {...f.capture,selectedDirectory:path.dirname(f.root)},'startup'],[{}, {...f.capture,error:null},'startup'],[{ownedRoot:path.dirname(f.root)},f.capture,'startup'],[{},f.capture,'complete']]){
      const d=f.make({...options,engineLogFs:io});d.phase(phase);
      await d.captureEngineLog(capture);
      // Disabled diagnostics intentionally do not write an artifact.
      if(options.enabled!==false){await d.write();assertClosedLog(JSON.parse(await readFile(f.outputFile,'utf8')).engineLog);}
    }
    for(const options of [{ci:false},{mode:'local'}])assert.throws(()=>f.make({...options,engineLogFs:io}),/synthetic/);
  });
});
test('engine log reports missing, unreadable and unsafe files without replacing the primary error',async()=>{
  await logFixture(async f=>{
    assert.equal((await capturedLog(f)).engineLog.status,'missing');
    await writeFile(f.logFile,logLine('cli starting'));
    const denied={...fs,open:async()=>{throw Object.assign(new Error('PRIVATE-ACCESS'),{code:'EACCES'});}};
    assert.equal((await capturedLog(f,f.make({engineLogFs:denied}))).engineLog.status,'unreadable');
    await rm(f.logFile);await mkdir(f.logFile);
    assert.equal((await capturedLog(f)).engineLog.status,'unsafe');
    await rm(f.logFile,{recursive:true});
    const outside=path.join(f.root,'PRIVATE-OUTSIDE');await writeFile(outside,logLine('cli starting'));
    await symlink(outside,f.logFile);
    assert.equal((await capturedLog(f)).engineLog.status,'unsafe');
    await rm(f.logFile);await rm(path.join(f.root,'runtime'),{recursive:true});
    await symlink(f.root,path.join(f.root,'runtime'),process.platform==='win32'?'junction':'dir');
    assert.equal((await capturedLog(f)).engineLog.status,'unsafe');
    const primary=f.capture.error;
    assert.equal((await settleCleanup(primary,[()=>f.make().captureEngineLog(f.capture)])).error,primary);
  });
});
test('one prefix read bounds bytes, line and event retention and reports concurrent change',async()=>{
  await logFixture(async f=>{
    let reads=0,requested=0;
    await writeFile(f.logFile,logLine('cli starting').repeat(6000));
    const io={...fs,open:async(...args)=>{
      const handle=await fs.open(...args);
      return {stat:options=>handle.stat(options),close:()=>handle.close(),read:async(...readArgs)=>{
        reads++;requested=readArgs[2];const result=await handle.read(...readArgs);
        await fs.appendFile(f.logFile,'PRIVATE-CONCURRENT\n');return result;
      }};
    }};
    const d=f.make({engineLogFs:io});const {engineLog:log}=await capturedLog(f,d);
    await d.captureEngineLog(f.capture);
    assertClosedLog(log);assert.equal(reads,1);assert.equal(requested,262144);
    assert.equal(log.bytesRead,262144);assert.ok(log.unscannedBytesAtOpen>0);assert.equal(log.fileChanged,true);
    assert.equal(log.events.length,64);assert.equal(log.eventLimitReached,true);assert.ok(log.droppedEvents>0);
    assert.equal(log.partialLineCount,1);assert.doesNotMatch(JSON.stringify(log),/PRIVATE/);
    await writeFile(f.logFile,'x\n'.repeat(5000));
    const limited=(await capturedLog(f)).engineLog;
    assert.equal(limited.scannedLines,4096);assert.equal(limited.lineLimitReached,true);assert.equal(limited.malformedCount,4096);
  });
});
test('generation failure reads the current case window in the bounded private engine log tail',async()=>{
  await logFixture(async f=>{
    const retired=path.join(f.root,'profile/legalwork-dev-data/xdg/data/opencode/log/opencode.log');
    await mkdir(path.dirname(retired),{recursive:true});
    await writeFile(retired,logLine('cli starting'));
    const readFailure='managed service registration check failed; shutting down';
    const replaced='managed service registration replaced; shutting down';
    const privateFields='cause="PRIVATE-KEY" registration="PRIVATE-PATH" serviceID="PRIVATE-ID"';
    await writeFile(f.logFile,logLine('cli starting')+'x'.repeat(262144)+'\n'
      +logLine(readFailure,privateFields,'WARN',logLaunch-1)
      +logLine('location services evicted',`directory=${JSON.stringify(f.selectedDirectory)}`)
      +logLine(readFailure,privateFields,'WARN')
      +logLine(replaced,privateFields,'INFO')+logLine(replaced+' PRIVATE-DETAIL',privateFields,'WARN')
      +logLine(replaced,privateFields,'WARN'));
    const d=f.make();d.phase('generation',4);d.failure(f.capture.error);
    const {engineLog:log}=await capturedLog(f,d);
    assertClosedLog(log);assert.equal(log.bytesRead,262144);assert.ok(log.unscannedBytesAtOpen>0);
    assert.equal(log.partialLineCount,1);assert.equal(log.timestampOutlierCount,1);
    assert.deepEqual(log.events,[
      {event:'location.evict-observed',evidenceScope:'selected-directory'},
      {event:'service.registration-read-failed',evidenceScope:'engine-run'},
      {event:'service.registration-replaced',evidenceScope:'engine-run'},
    ]);
    assert.doesNotMatch(JSON.stringify(log),/PRIVATE|shutting down|opencode\.log/);
    await rm(f.logFile);
    const missing=f.make();missing.phase('generation',4);missing.failure(f.capture.error);
    assert.equal((await capturedLog(f,missing)).engineLog.status,'missing');
  });
});
test('engine log distinguishes ambiguous runs and directories; invalid clock cannot confer evidence',async()=>{
  await logFixture(async f=>{
    await writeFile(f.logFile,logLine('location services booted',`directory=${JSON.stringify(f.selectedDirectory)}`)+logLine('location services evicted',`directory=${JSON.stringify(path.join(f.root,'cases','OTHER'))}`,'INFO',logLaunch+2,'OTHER-RUN')+logLine('database schema bootstrap completed'));
    const log=(await capturedLog(f)).engineLog;
    assert.equal(log.runCount,2);assert.equal(log.directoryCount,2);assert.equal(log.ambiguous,true);
    assert.deepEqual(log.events.map(e=>e.evidenceScope),['selected-directory','engine-run']);
    const invalid=(await capturedLog(f,f.make(),{...f.capture,launchWallMs:NaN})).engineLog;
    assert.equal(invalid.status,'unavailable');assert.equal(invalid.clockWindowValid,false);assert.equal(invalid.events.length,0);
  });
});

test('selected directory matching preserves Windows normalization and excludes neighboring roots',()=>{
  const context={selectedDirectory:'C:\\owned\\Case',platform:'win32',launchWallMs:logLaunch,deadlineWallMs:logLaunch+90000,captureWallMs:logLaunch+90001};
  const log=projectEngineLog(Buffer.from(logLine('location services booted','directory="c:/OWNED/case/"')+logLine('location services booted','directory="c:/owned/case-other"')+logLine('location services booted','directory="C:relative"')),context);
  assertClosedLog(log);assert.equal(log.events.length,1);assert.equal(log.otherDirectoryCount,1);assert.equal(log.unknownCount,1);
  assert.deepEqual(log.events[0],{event:'location.boot-observed',evidenceScope:'selected-directory'});
  assert.doesNotMatch(JSON.stringify(log),/owned|case-other|C:/);
});
test('read/open identity races and projector failures become finite status and retain primary failure',async()=>{
  await logFixture(async f=>{
    await writeFile(f.logFile,logLine('cli starting'));
    let reads=0;
    const io={...fs,open:async(...args)=>{
      const handle=await fs.open(...args);
      return {close:()=>handle.close(),stat:async options=>Object.assign(Object.create(Object.getPrototypeOf(await handle.stat(options))),await handle.stat(options),{ino:0n}),read:async()=>{reads++;throw new Error('PRIVATE-READ');}};
    }};
    const d=f.make({engineLogFs:io}),primary=f.capture.error;
    assert.equal((await capturedLog(f,d)).engineLog.status,'unsafe');assert.equal(reads,0);
    assert.equal((await settleCleanup(primary,[()=>d.captureEngineLog(f.capture)])).error,primary);
    const broken=f.make({engineLogFs:{...fs,lstat:async()=>{throw new Error('PRIVATE-PROJECTOR');}}});
    const result=await capturedLog(f,broken);
    assertClosedLog(result.engineLog);assert.equal(result.engineLog.status,'unreadable');assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  });
});

test('all reserved-key duplication and unsupported levels stay unrecognized, never inferred markers',()=>{
  const context={selectedDirectory:'/PRIVATE-ROOT',launchWallMs:logLaunch,deadlineWallMs:logLaunch+90000,captureWallMs:logLaunch+90001};
  const lines=['timestamp=2026-10-15T10:00:00.001Z','level=INFO','run=PRIVATE-ALIAS','message=bootstrapping','directory=/PRIVATE-ROOT'].map(extra=>logLine('location services booted','directory=/PRIVATE-ROOT '+extra));
  lines.push(logLine('location services booted','directory=/PRIVATE-ROOT','PRIVATE-LEVEL'));
  lines.push(logLine('location services booted','directory=/PRIVATE-ROOT trailing=PRIVATE-END '));
  lines.push(logLine('init','path=/PRIVATE-ROOT'));
  const log=projectEngineLog(Buffer.from(lines.join('')),context);
  assertClosedLog(log);assert.equal(log.events.length,0);assert.equal(log.malformedCount,7);assert.equal(log.unknownCount,1);
  assert.doesNotMatch(JSON.stringify(log),/PRIVATE/);
});
test('root aliases and component replacement refuse log reads outside the exact owned file',async()=>{
  await logFixture(async f=>{
    await writeFile(f.logFile,logLine('cli starting'));
    const alias=f.root+'alias';let reads=0;
    const io={...fs,open:async(...args)=>{
      const handle=await fs.open(...args);
      await rm(f.logFile);await symlink(path.join(f.root,'PRIVATE-FOREIGN'),f.logFile);
      return {stat:options=>handle.stat(options),close:()=>handle.close(),read:async(...args)=>{reads++;return handle.read(...args);}};
    }};
    await writeFile(path.join(f.root,'PRIVATE-FOREIGN'),logLine('cli starting'));
    await symlink(f.root,alias,process.platform==='win32'?'junction':'dir');
    try{
      const aliasDiagnostic=f.make({ownedRoot:alias});
      const aliased=await capturedLog(f,aliasDiagnostic,{...f.capture,selectedDirectory:path.join(alias,'cases','PRIVATE-CASE')});
      assert.equal(aliased.engineLog.status,'unsafe');
      assert.equal((await capturedLog(f,f.make({engineLogFs:io}))).engineLog.status,'unsafe');assert.equal(reads,0);
    }finally{await rm(alias);}
  });
});
test('replacement after the single read discards parsed evidence and reports the actual read bytes',async()=>{
  await logFixture(async f=>{
    const data=logLine('cli starting');await writeFile(f.logFile,data);
    const io={...fs,open:async(...args)=>{
      const handle=await fs.open(...args);
      return {stat:options=>handle.stat(options),close:()=>handle.close(),read:async(...args)=>{
        const result=await handle.read(...args);await rm(f.logFile);await writeFile(f.logFile,logLine('PRIVATE-REPLACEMENT'));return result;
      }};
    }};
    const {engineLog:log}=await capturedLog(f,f.make({engineLogFs:io}));
    assertClosedLog(log);assert.equal(log.status,'unsafe');assert.equal(log.bytesRead,Buffer.byteLength(data));assert.equal(log.fileChanged,true);assert.equal(log.events.length,0);
  });
});

test('late root binding performs no filesystem operation and cannot replace the owned root',async()=>{
  await logFixture(async f=>{
    const io=new Proxy({}, {get(){throw new Error('PRIVATE-NO-BIND-IO');}});
    const unbound=f.make({ownedRoot:undefined,engineLogFs:io});
    assert.equal((await capturedLog(f,unbound)).engineLog.status,'unavailable');
    const d=f.make({ownedRoot:undefined,engineLogFs:io});
    assert.doesNotThrow(()=>d.bindOwnedRoot(f.root));
    assert.doesNotThrow(()=>d.bindOwnedRoot(f.root));
    assert.throws(()=>d.bindOwnedRoot(f.root+'other'),/root/);
    assert.throws(()=>f.make({ownedRoot:undefined,engineLogFs:io}).bindOwnedRoot(path.dirname(f.root)),/root/);
    await writeFile(f.logFile,logLine('cli starting'));
    const real=f.make({ownedRoot:undefined});real.bindOwnedRoot(f.root);
    assert.equal((await capturedLog(f,real)).engineLog.status,'available');
  });
});


// A missing stage, an unbounded value or a secondary overwrite would make the
// primary failure ambiguous or disclose operands in the published projection.
test('primary recovery failure publishes only the fixed operation stages',()=>{
  const stages=['snapshot-request','snapshot-body','snapshot-save','snapshot-check',
    'session-open','composer-wait','prompt-insert','prompt-click','prompt-observe','runtime-readiness',
    'fresh-poll','fresh-check','retained-files','verification-open','verification-folder',
    'verification-prepare','verification-wait','engine-info','engine-health','engine-identity','receipt-write'];
  for(const stage of stages){
    const diagnostics=createNativeDiagnostics({});
    diagnostics.phase('recovery');diagnostics.recoveryStage(stage);
    assert.equal(diagnostics.failure(new Error('private-error')).recoveryStage,stage);
  }
  for(const value of [undefined,null,'','private-path/secret','snapshot-request-private',{},Symbol('private')]){
    const diagnostics=createNativeDiagnostics({});
    diagnostics.phase('recovery');diagnostics.recoveryStage(value);
    const failure=diagnostics.failure(new Error('private-error'));
    assert.equal(failure.recoveryStage,'unknown');
    assert.doesNotMatch(JSON.stringify(failure),/private|secret|path/);
  }
  const unset=createNativeDiagnostics({});unset.phase('recovery');
  assert.equal(unset.failure(new Error()).recoveryStage,'unknown');
});

test('primary recovery stage freezes before secondary diagnostics and cleanup',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'native-stage-test-'));
  try{
    const outputFile=path.join(root,'safe.json');
    const diagnostics=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    diagnostics.phase('recovery');diagnostics.recoveryStage('snapshot-body');
    const primary=new Error('private-primary');
    assert.equal(diagnostics.failure(primary).recoveryStage,'snapshot-body');
    diagnostics.recoveryStage('fresh-check');diagnostics.phase('complete');
    await settleCleanup(primary,[()=>{diagnostics.recoveryStage('receipt-write');throw new Error('private-cleanup');}]);
    assert.equal(diagnostics.failure(new Error('private-secondary')).recoveryStage,'snapshot-body');
    await diagnostics.write({error:primary});
    const result=JSON.parse(await readFile(outputFile,'utf8'));
    assert.equal(result.schema,7);assert.equal(result.recoveryStage,'snapshot-body');
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('recovery stage is null without a primary recovery failure',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'native-stage-null-test-'));
  try{
    const outputFile=path.join(root,'safe.json');
    const diagnostics=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    diagnostics.phase('recovery');diagnostics.recoveryStage('snapshot-save');
    await diagnostics.write();
    assert.equal(JSON.parse(await readFile(outputFile,'utf8')).recoveryStage,null);
    diagnostics.phase('native-case');diagnostics.recoveryStage('snapshot-body');
    assert.equal(diagnostics.failure(new Error()).recoveryStage,null);
    diagnostics.phase('recovery');diagnostics.recoveryStage('snapshot-check');
    await diagnostics.write({error:new Error()});
    assert.equal(JSON.parse(await readFile(outputFile,'utf8')).recoveryStage,null);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('only the exact own wait code is projected and arbitrary messages stay generic',()=>{
  assert.deepEqual(errorMetadata(Object.assign(new Error('private'),{code:'ISIR_NATIVE_WAIT_EXPIRED'})),{name:'Error',code:'ISIR_NATIVE_WAIT_EXPIRED'});
  for(const error of [new Error('ISIR_NATIVE_WAIT_EXPIRED'),new Error('Timed out: private; last=secret'),Object.assign(new Error(),{code:'ISIR_NATIVE_WAIT_EXPIRED-private'}),new SyntaxError('ISIR_NATIVE_WAIT_EXPIRED')]){
    assert.deepEqual(errorMetadata(error),{name:'Error'});
  }
});

// Execute the actual local API helper, avoiding the harness's app/engine side
// effects. Only nativeFetch is controlled; the header/body await seam is real.
test('first snapshot body remains pending or rejected at snapshot-body with one fetch',async()=>{
  const source=await readFile(new URL('../../../../scripts/test-isir-native.mjs',import.meta.url),'utf8');
  const apiSource=source.match(/  const api = (async[\s\S]*?\n  });/)[1];
  for(const rejectBody of [false,true]){
    const diagnostics=createNativeDiagnostics({});diagnostics.phase('recovery');
    diagnostics.recoveryStage('snapshot-request');
    let release,bodyStarted,bodyReads=0,fetches=0;
    const started=new Promise(resolve=>{bodyStarted=resolve;});
    const failure=new SyntaxError('private-body');
    const pending=new Promise((resolve,reject)=>{release=()=>rejectBody?reject(failure):resolve({item:'safe'});});
    const response={json(){bodyReads++;bodyStarted();return pending;}};
    const nativeFetch=async(url,options)=>{
      fetches++;assert.equal(url,'http://controlled/workspace/fixture/snapshot');
      assert.equal(options.headers.authorization,'controlled');return response;
    };
    const api=runInNewContext('('+apiSource+')',{nativeFetch,serverInfo:{baseUrl:'http://controlled'},serverAuth:{authorization:'controlled'}});
    const operation=api({id:'fixture'},'snapshot',undefined,()=>diagnostics.recoveryStage('snapshot-body'));
    await started;
    assert.equal(diagnostics.failure(new Error()).recoveryStage,'snapshot-body');
    assert.equal(fetches,1);assert.equal(bodyReads,1);
    release();
    if(rejectBody)await assert.rejects(operation,error=>error===failure);
    else{const result=await operation;assert.equal(result.response,response);assert.equal(result.body.item,'safe');}
  }
});

test('API after-headers metadata failure cannot replace body result or rejection',async()=>{
  const source=await readFile(new URL('../../../../scripts/test-isir-native.mjs',import.meta.url),'utf8');
  const apiSource=source.match(/  const api = (async[\s\S]*?\n  });/)[1];
  const failure=new Error('private-original');
  for(const rejectBody of [false,true]){
    let fetches=0,bodyReads=0,metadataCalls=0;
    const response={async json(){bodyReads++;if(rejectBody)throw failure;return 'safe';}};
    const api=runInNewContext('('+apiSource+')',{nativeFetch:async()=>{fetches++;return response;},serverInfo:{baseUrl:'http://controlled'},serverAuth:{}});
    const operation=api({id:'fixture'},'snapshot',undefined,()=>{metadataCalls++;throw new Error('private-metadata');});
    if(rejectBody)await assert.rejects(operation,error=>error===failure);
    else assert.equal((await operation).body,'safe');
    assert.equal(fetches,1);assert.equal(bodyReads,1);assert.equal(metadataCalls,1);
    // Existing callers omit the callback and keep their original result.
    if(!rejectBody)assert.equal((await api({id:'fixture'},'snapshot')).body,'safe');
  }
});


const promptContext={sessionId:'PRIVATE-SESSION',workspaceId:'PRIVATE-WORKSPACE',marker:'PRIVATE-MARKER'};
const promptRequest=(id,url='/workspace/PRIVATE-WORKSPACE/opencode/session/PRIVATE-SESSION/prompt',body=JSON.stringify({text:'PRIVATE-MARKER'}),method='POST')=>({method:'Network.requestWillBeSent',params:{requestId:id,request:{method,url:url.startsWith('/')?'http://PRIVATE-HOST'+url:url,...(body===null?{}:{postData:body}),headers:{authorization:'PRIVATE-SECRET'}}}});
const promptResponse=(id,status)=>({method:'Network.responseReceived',params:{requestId:id,response:{status,url:'PRIVATE-IGNORED',headers:{cookie:'PRIVATE-SECRET'}}}});
// LAWOSS v2: a protected generation task is queued (`enqueue`) on the host session queue.
const generationRequest=(id,url='/workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue',body=JSON.stringify({type:'enqueue',execution:{kind:'prompt',text:'PRIVATE-MARKER'}}),method='POST')=>promptRequest(id,url,body,method);
const countKeys=['count','originalSuffix','queryPresent','sessionMatch','sessionMismatch','workspaceMatch','workspaceMismatch','workspaceUnknown','bodyKnown','bodyUnknown','bodyOversized','inlineMarker','jsonValid','jsonInvalid','jsonTextMarker','loadingFailed'];
const statusKeys=['unknown','informational','success','redirect','clientError','serverError'];
function assertPromptClosed(result){
  assert.deepEqual(Object.keys(result),['scannedEvents','droppedEvents','correlationDropped','anyPost','prompt','restore']);
  assert.deepEqual(Object.keys(result.prompt),[...countKeys,'responses']);
  assert.deepEqual(Object.keys(result.restore),['attempted','responses','loadingFailed']);
  for(const row of [result.prompt.responses,result.restore.responses])assert.deepEqual(Object.keys(row),statusKeys);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
}
test('prompt classifier separates original suffix, scope, inline body and correlated response without disclosing operands',()=>{
  const events=[promptRequest('PRIVATE-ID'),promptResponse('PRIVATE-ID',204),promptResponse('PRIVATE-UNRELATED',500),
    promptRequest('query','/workspace/PRIVATE-WORKSPACE/opencode/session/PRIVATE-SESSION/prompt?directory=PRIVATE-ROOT'),promptResponse('query',400),
    promptRequest('wrong','/workspace/OTHER/opencode/session/OTHER/prompt',null),
    promptRequest('direct','/session/PRIVATE-SESSION/prompt',JSON.stringify({files:[{uri:'PRIVATE-MARKER'}]})),
    promptRequest('bad','PRIVATE-BAD-URL'),promptRequest('suffix','/session/PRIVATE-SESSION/prompt/extra'),
    promptRequest('restore','/workspace/PRIVATE-WORKSPACE/opencode/session/PRIVATE-SESSION',null,'PATCH'),promptResponse('restore',503),
    {method:'Network.loadingFailed',params:{requestId:'direct',errorText:'PRIVATE-ERROR'}}];
  const result=summarizePromptEvents(events,promptContext);assertPromptClosed(result);
  assert.equal(result.anyPost,6);assert.equal(result.prompt.count,4);assert.equal(result.prompt.originalSuffix,3);assert.equal(result.prompt.queryPresent,1);
  assert.equal(result.prompt.sessionMatch,3);assert.equal(result.prompt.sessionMismatch,1);assert.equal(result.prompt.workspaceMatch,2);assert.equal(result.prompt.workspaceMismatch,1);assert.equal(result.prompt.workspaceUnknown,1);
  assert.equal(result.prompt.bodyKnown,3);assert.equal(result.prompt.bodyUnknown,1);assert.equal(result.prompt.inlineMarker,3);assert.equal(result.prompt.jsonTextMarker,2);
  assert.deepEqual(result.prompt.responses,{unknown:2,informational:0,success:1,redirect:0,clientError:1,serverError:0});
  assert.equal(result.prompt.loadingFailed,1);assert.equal(result.restore.attempted,1);assert.equal(result.restore.responses.serverError,1);
});
test('missing, malformed and oversized bodies remain bounded unknown; JSON text marker differs from substring',()=>{
  const result=summarizePromptEvents([promptRequest('missing',undefined,null),promptRequest('invalid',undefined,'PRIVATE-MARKER'),promptRequest('other',undefined,JSON.stringify({text:'other',private:'PRIVATE-MARKER'})),promptRequest('huge',undefined,'PRIVATE-MARKER'.repeat(10000))],promptContext);
  assertPromptClosed(result);assert.equal(result.prompt.bodyUnknown,2);assert.equal(result.prompt.bodyOversized,1);assert.equal(result.prompt.bodyKnown,2);assert.equal(result.prompt.jsonInvalid,1);assert.equal(result.prompt.inlineMarker,2);assert.equal(result.prompt.jsonTextMarker,0);
});
test('prompt correlation and counters are capped, missing responses stay unknown, original event boundary is respected',()=>{
  const events=Array.from({length:9000},(_,i)=>promptRequest('PRIVATE-'+i));events.push(promptResponse('PRIVATE-0',200));
  const result=summarizePromptEvents(events,promptContext,1,9000);assertPromptClosed(result);
  assert.equal(result.scannedEvents,8192);assert.equal(result.droppedEvents,807);assert.equal(result.correlationDropped,128);assert.equal(result.anyPost,128);assert.equal(result.prompt.count,128);assert.equal(result.prompt.responses.unknown,128);
  const bounded=summarizePromptEvents([promptRequest('before'),promptRequest('inside'),promptResponse('inside',204),promptResponse('inside',500)],promptContext,1,3);
  assert.equal(bounded.prompt.count,1);assert.equal(bounded.prompt.responses.success,1);assert.equal(bounded.prompt.responses.serverError,0);
});
const clickKeys=['slicePresent','sessionMatches','workspaceMatches','markerInDraft','draftEmpty','attachmentsPresent','sending','errorPresent','editorCount','markerInEditor','focusInside','selectionInside','nativeButton','disabled','ariaDisabled','uniqueMatch'];
function clickFixture(slice){
  const editor={innerText:'PRIVATE-MARKER',contains:value=>value==='inside'};
  const button={tagName:'BUTTON',disabled:false,getAttribute:()=>null,textContent:'Run task',getBoundingClientRect:()=>({width:1})};
  const document={activeElement:'inside',querySelectorAll:selector=>selector==='[contenteditable="true"]'?[editor]:[button]};
  const window={__legalwork:{slice:()=>slice},getSelection:()=>({anchorNode:'inside',focusNode:'inside'})};
  return {editor,button,document,window};
}
function readClick(fixture){return runInNewContext('('+observePromptClick.toString()+')(context,button)',{...fixture,context:promptContext});}
test('click observation returns only closed booleans and buckets; mismatched or failing hook leaves draft unknown',()=>{
  const fixture=clickFixture({...promptContext,draft:'PRIVATE-MARKER',draftLength:14,attachments:[{name:'PRIVATE-FILE'}],sending:false,error:null});
  const result=readClick(fixture);assert.deepEqual(Object.keys(result),clickKeys);
  assert.equal(result.markerInDraft,true);assert.equal(result.markerInEditor,true);assert.equal(result.focusInside,true);assert.equal(result.selectionInside,true);assert.equal(result.nativeButton,true);assert.equal(result.uniqueMatch,true);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  for(const slice of [undefined,{...promptContext,sessionId:'OTHER',draft:'PRIVATE-MARKER'}, {...promptContext,draft:'PRIVATE-MARKER',draftLength:0}]){
    fixture.window.__legalwork.slice=()=>slice;const observed=readClick(fixture);assert.equal(observed.markerInDraft,null);assert.equal(observed.sending,null);
  }
  fixture.window.__legalwork.slice=()=>{throw new Error('PRIVATE-GETTER');};
  assert.equal(readClick(fixture).slicePresent,null);assert.equal(readClick(fixture).markerInEditor,true);
});
test('prompt role projections freeze before secondary events and reject arbitrary observation fields',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'native-prompt-test-'));
  try{
    const outputFile=path.join(root,'safe.json');const d=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    const events=[promptRequest('before')];d.promptStart('attachment',events,1,promptContext);
    events.push(promptRequest('inside'));d.promptClick('attachment',{markerInDraft:true,editorCount:'many',private:'PRIVATE-SENTINEL'});d.promptEnd('attachment');
    d.promptStart('recovery',events,events.length,promptContext);events.push(promptRequest('recovered'));
    d.phase('recovery');d.recoveryStage('prompt-observe');const primary=new Error('PRIVATE-PRIMARY');d.failure(primary);
    events.push(promptResponse('recovered',500));d.promptClick('recovery',{markerInDraft:true});d.promptStart('PRIVATE-ROLE',events,0,promptContext);
    await d.write({error:primary});const result=JSON.parse(await readFile(outputFile,'utf8'));
    assert.equal(result.schema,7);assert.deepEqual(Object.keys(result.promptObservations),['attachment','recovery']);
    assert.equal(result.promptObservations.attachment.network.prompt.count,1);assert.equal(result.promptObservations.attachment.click.markerInDraft,true);assert.equal(result.promptObservations.attachment.click.editorCount,'many');
    assert.deepEqual(Object.keys(result.promptObservations.attachment.click),clickKeys);
    assert.equal(result.promptObservations.recovery.network.prompt.responses.unknown,1);assert.equal(result.promptObservations.recovery.click,null);
    assert.equal(result.recoveryStage,'prompt-observe');assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  }finally{await rm(root,{recursive:true,force:true});}
});

// Execute the actual harness helper in a renderer-shaped VM: evaluate returns
// the result of the real selection/click expression, not a canned click receipt.
test('actual click retries false, observes only successful configured click and preserves primary errors without extra actions',async()=>{
  const source=await readFile(new URL('../../../../scripts/test-isir-native.mjs',import.meta.url),'utf8');
  const helper=source.match(/  const click = (async[\s\S]*?\n  };)/)[1].slice(0,-1);
  for(const configured of [false,true]){
    let clicks=0,evaluations=0,attempts=0,captures=0,captured=null;
    const f=clickFixture({...promptContext,draft:'PRIVATE-MARKER',draftLength:14,attachments:[],sending:false,error:{message:'PRIVATE-ERROR'}});
    f.button.click=()=>{clicks++;};
    const select=f.document.querySelectorAll;
    f.document.querySelectorAll=selector=>selector==='button'?[]:attempts===1?[]:select(selector);
    const cdp={evaluate:async expression=>{evaluations++;return runInNewContext(expression,f);}};
    const until=async read=>{attempts++;assert.equal(await read(),false);attempts++;return await read();};
    const diagnostics={promptClick:(role,value)=>{captures++;captured={role,value};throw new Error('PRIVATE-METADATA');}};
    const click=runInNewContext('('+helper+')',{cdp,until,diagnostics,observePromptClick});
    await click('Run task',configured?{role:'recovery',context:promptContext}:undefined);
    assert.equal(clicks,1);assert.equal(evaluations,3);assert.equal(captures,configured?1:0);
    if(configured){assert.equal(captured.role,'recovery');assert.equal(captured.value.nativeButton,true);assert.equal(captured.value.errorPresent,true);}
    const primary=new Error('PRIVATE-CDP');cdp.evaluate=async()=>{throw primary;};
    await assert.rejects(click('Run task',configured?{role:'recovery',context:promptContext}:undefined),error=>error===primary);
    assert.equal(clicks,1);
  }
});

test('unavailable hook, absent editors and duplicate controls retain explicit unknowns without serializing hook payloads',()=>{
  const f=clickFixture(undefined);delete f.window.__legalwork;
  f.document.querySelectorAll=selector=>selector==='[contenteditable="true"]'?[]:[f.button,f.button];
  const result=readClick(f);assert.deepEqual(Object.keys(result),clickKeys);
  assert.equal(result.slicePresent,false);assert.equal(result.markerInDraft,null);assert.equal(result.editorCount,'0');assert.equal(result.markerInEditor,null);assert.equal(result.selectionInside,null);assert.equal(result.uniqueMatch,false);
  for(const [aria,want] of [['true',true],['false',false],['PRIVATE-ARIA',null]]){
    f.button.getAttribute=()=>aria;assert.equal(readClick(f).ariaDisabled,want);
  }
  f.window.__legalwork={slice:()=>({...promptContext,draft:'',draftLength:0,attachments:[],sending:true,error:null,private:'PRIVATE-SLICE'})};
  const empty=readClick(f);assert.equal(empty.draftEmpty,true);assert.equal(empty.sending,true);assert.equal(empty.attachmentsPresent,false);assert.doesNotMatch(JSON.stringify(empty),/PRIVATE/);
});
test('prompt status classes, restore failure and ID correlations do not borrow unrelated responses or scopes',()=>{
  const events=[];
  for(const [id,status] of [['a',103],['b',302],['c',499],['d',599],['e',999]])events.push(promptRequest(id),promptResponse(id,status));
  events.push(promptRequest('restore','/session/PRIVATE-SESSION',null,'PATCH'),{method:'Network.loadingFailed',params:{requestId:'restore',errorText:'PRIVATE-ERROR'}},promptRequest('wrong-restore','/workspace/OTHER/opencode/session/PRIVATE-SESSION',null,'PATCH'),promptResponse('wrong-restore',200),promptResponse('PRIVATE-NEVER-REQUESTED',200));
  const result=summarizePromptEvents(events,promptContext);assertPromptClosed(result);
  assert.deepEqual(result.prompt.responses,{unknown:1,informational:1,success:0,redirect:1,clientError:1,serverError:1});
  assert.equal(result.restore.attempted,1);assert.equal(result.restore.loadingFailed,1);assert.equal(result.restore.responses.unknown,1);assert.equal(result.restore.responses.success,0);
  const reused=summarizePromptEvents([promptRequest('same'),promptResponse('same',204),{method:'Network.loadingFinished',params:{requestId:'same'}},promptRequest('same')],promptContext);
  assert.equal(reused.prompt.responses.success,1);assert.equal(reused.prompt.responses.unknown,1);
});
test('projection fault cannot replace the primary failure or reopen a frozen role',()=>{
  const d=createNativeDiagnostics({});const primary=new Error('PRIVATE-PRIMARY');
  d.promptStart('recovery',[{get method(){d.recoveryStage('fresh-poll');throw new Error('PRIVATE-METADATA');}}],0,promptContext);
  d.phase('recovery');d.recoveryStage('prompt-observe');
  assert.doesNotThrow(()=>d.failure(primary));assert.equal(d.failure(primary).recoveryStage,'prompt-observe');
});

test('queue prompt observations retain marker and owner correlation at current dev public boundary',()=>{
  const context={sessionId:'private-session',workspaceId:'private-workspace',marker:'private-marker'};
  const events=[
    {method:'Network.requestWillBeSent',params:{requestId:'private-request',request:{method:'POST',url:'http://localhost/workspace/private-workspace/sessions/private-session/queue',postData:JSON.stringify({type:'enqueue',execution:{kind:'prompt',text:'private-marker'}})}}},
    {method:'Network.responseReceived',params:{requestId:'private-request',response:{status:200}}},
    {method:'Network.loadingFinished',params:{requestId:'private-request'}},
  ];
  const result=summarizePromptEvents(events,context);
  assert.equal(result.prompt.count,1);assert.equal(result.prompt.originalSuffix,0);
  assert.equal(result.prompt.sessionMatch,1);assert.equal(result.prompt.workspaceMatch,1);
  assert.equal(result.prompt.jsonTextMarker,1);assert.equal(result.prompt.responses.success,1);
  assert.doesNotMatch(JSON.stringify(result),/private|localhost|parts|enqueue/);
});

test('critical generation receipts retain exact owned first submissions beyond network ring eviction and freeze primary failure',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'native-critical-prompt-'));
  try {
    const outputFile=path.join(root,'safe.json');
    const d=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    const context={origin:'http://private-host',workspaceId:'PRIVATE-WORKSPACE',sessionId:'PRIVATE-SESSION'};
    const events=[generationRequest('outside-boundary')];
    const emit=event=>{events.push(event);d.observeNetworkEvent(event);};
    const poll=n=>{for(let i=0;i<n;i++){emit(generationRequest('poll-'+i,'/workspace/PRIVATE-WORKSPACE/sessions',null,'GET'));emit(promptResponse('poll-'+i,200));}};
    // Registration must replay an already emitted primary prompt, without
    // reading its payload or headers. The first request precedes many polls.
    events.push(generationRequest('accepted'),promptResponse('accepted',204),{method:'Network.loadingFinished',params:{requestId:'accepted'}});
    poll(300);
    d.generationStart(1,events,1,context);
    d.generationStart(1,[],0,context);
    d.generationStart(2,events,events.length,context);
    emit(generationRequest('wrong-origin','http://foreign-host/workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue'));
    emit(generationRequest('wrong-workspace','/workspace/OTHER/sessions/PRIVATE-SESSION/queue'));
    emit(generationRequest('wrong-session','/workspace/PRIVATE-WORKSPACE/sessions/OTHER/queue'));
    emit(promptResponse('wrong-origin',204));emit(promptResponse('wrong-workspace',204));emit(promptResponse('wrong-session',204));
    const denied=generationRequest('denied','/workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue?directory=PRIVATE-PATH',null);
    Object.defineProperties(denied.params.request,{postData:{get(){throw new Error('PRIVATE-BODY-MUST-NOT-BE-READ');}},headers:{get(){throw new Error('PRIVATE-HEADERS-MUST-NOT-BE-READ');}}});
    emit(denied);emit(promptResponse('denied',403));emit({method:'Network.loadingFinished',params:{requestId:'denied'}});
    d.generationStart(3,events,events.length,context);
    poll(300);
    d.generationStart(4,events,events.length,context);
    emit(generationRequest('failed'));emit({method:'Network.loadingFailed',params:{requestId:'failed',errorText:'net::ERR_CONNECTION_RESET',private:'PRIVATE-FAILURE'}});
    d.phase('generation',4);const primary=new Error('PRIVATE-PRIMARY');d.failure(primary);
    emit(generationRequest('too-late'));emit(promptResponse('too-late',500));emit(promptResponse('failed',200));
    d.generationStart(5,events,0,context);
    await d.write({events,error:primary});
    const result=JSON.parse(await readFile(outputFile,'utf8'));
    assert.deepEqual(result.generationPrompts,[
      {caseIndex:1,issued:true,route:'queue',state:'finished',status:204,failure:null},
      {caseIndex:2,issued:true,route:'queue',state:'finished',status:403,failure:null},
      {caseIndex:3,issued:false,route:null,state:'unissued',status:null,failure:null},
      {caseIndex:4,issued:true,route:'queue',state:'failed',status:null,failure:'connection-reset'},
    ]);
    assert.equal(result.network.requests.some(row=>row.endpoint==='queue'&&row.status===204),false,'Rolling network history has evicted the accepted primary prompt');
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-host|foreign-host|net::|postData|authorization/);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('critical generation receipt capacity is ten cases and pending/header states remain explicit',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'native-critical-bounds-'));
  try {
    const outputFile=path.join(root,'safe.json'),d=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    const context={origin:'http://private-host',workspaceId:'PRIVATE-WORKSPACE',sessionId:'PRIVATE-SESSION'};
    for(let i=1;i<=12;i++)d.generationStart(i,[],0,context);
    d.observeNetworkEvent(generationRequest('pending'));
    await d.write();let result=JSON.parse(await readFile(outputFile,'utf8'));
    assert.equal(result.generationPrompts.length,10);assert.ok(result.generationPrompts.slice(0,9).every(row=>row.state==='unissued'));
    assert.equal(result.generationPrompts[9].state,'pending');assert.equal(result.generationPrompts[9].status,null);
    d.observeNetworkEvent(promptResponse('pending',204));await d.write();result=JSON.parse(await readFile(outputFile,'utf8'));
    assert.equal(result.generationPrompts[9].state,'headers');assert.equal(result.generationPrompts[9].status,204);
  } finally {await rm(root,{recursive:true,force:true});}
});

// A real owned CDP socket exercises the same event observer and read command as
// the native harness. These protocol fixtures never issue an application prompt.
async function generationResponseFixture(run, {enabled=true,readFailure=false}={}) {
  const {createServer}=await import('node:http');
  const {createRequire}=await import('node:module');
  const {connectRenderer}=await import('./cdp.mjs');
  const {WebSocketServer}=createRequire(new URL('../../../../apps/desktop/package.json',import.meta.url))('ws');
  const root=await mkdtemp(path.join(tmpdir(),'native-generation-response-'));
  const outputFile=path.join(root,'safe.json'),reads=[],held=new Map();let renderer,socket;
  const bodies=new Map();
  const server=createServer((_request,response)=>{
    response.setHeader('content-type','application/json');
    response.end(JSON.stringify([{type:'page',url:`http://127.0.0.1:${server.address().port}/synthetic`,webSocketDebuggerUrl:`ws://127.0.0.1:${server.address().port}/synthetic`} ]));
  });
  const sockets=new WebSocketServer({server});
  sockets.on('connection',connected=>{socket=connected;connected.on('message',bytes=>{
    const command=JSON.parse(String(bytes));
    if(command.method==='Network.getResponseBody'){
      reads.push(command.params.requestId);
      const respond=()=>connected.send(JSON.stringify({id:command.id,...(readFailure?{error:{code:-32000,message:'PRIVATE-CDP-FAILURE'}}:{result:bodies.get(command.params.requestId)})}));
      if(held.has(command.params.requestId))held.set(command.params.requestId,respond);else respond();
    }else connected.send(JSON.stringify({id:command.id,result:{}}));
  });});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const diagnostics=createNativeDiagnostics({enabled,ci:true,mode:'synthetic',outputFile,readGenerationResponseBody:id=>renderer.send('Network.getResponseBody',{requestId:id})});
  try {
    renderer=await connectRenderer(`http://127.0.0.1:${server.address().port}`,fetch,diagnostics.observeNetworkEvent);
    const context={origin:'http://private-host',workspaceId:'PRIVATE-WORKSPACE',sessionId:'PRIVATE-SESSION'};
    const flush=()=>renderer.send('Runtime.evaluate',{expression:'0'});
    const emit=event=>socket.send(JSON.stringify(event));
    const receipt=async()=>{await diagnostics.write();return JSON.parse(await readFile(outputFile,'utf8'));};
    await run({diagnostics,context,reads,bodies,held,emit,flush,receipt,events:renderer.events});
  } finally {renderer?.close();for(const connection of sockets.clients)connection.terminate();await new Promise(resolve=>sockets.close(resolve));await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
}

test('provisioning failure before a session exists retains its exact owned response and bounded host category',async()=>{
  await generationResponseFixture(async f=>{
    const route='/workspace/PRIVATE-WORKSPACE/lawoss/documents/generation';
    f.bodies.set('PRIVATE-PROVISION',{body:JSON.stringify({code:'internal_error',message:'PRIVATE-CAUSE'}),base64Encoded:false});
    f.diagnostics.provisioningStart(2,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-FOREIGN','/workspace/OTHER/lawoss/documents/generation'));
    f.emit(generationRequest('PRIVATE-PROVISION',route));f.emit(promptResponse('PRIVATE-PROVISION',500));
    await f.flush();assert.deepEqual(f.reads,[]);
    f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE-PROVISION'}});await f.flush();await f.flush();
    f.diagnostics.failure(new Error('PRIVATE-PRIMARY'));
    f.diagnostics.captureGenerationHostErrors([{label:'electron',output:()=>
      '[legalwork-server] Unhandled error: POST '+route+' Error: Protected engine worker exited (1, phase engine-health, health unreachable, initialization unobserved).\n'+
      '    at PRIVATE (file:///PRIVATE/lawoss/protected-ai/vm-engine.js:141:24)\n'}]);
    const result=await f.receipt();
    assert.equal(result.provisioning[0].caseIndex,2);assert.equal(result.provisioning[0].status,500);
    assert.equal(result.provisioning[0].state,'finished');assert.equal(result.provisioning[0].responseError.code,'internal_error');
    assert.deepEqual(result.generationPrompts,[]);
    assert.deepEqual(result.provisioningHostErrors,[{caseIndex:2,category:'worker-exited',name:'Error',code:null,phase:'engine-health',frames:[{module:'lawoss/protected-ai/vm-engine.js',line:141,column:24}]}]);
    assert.deepEqual(f.reads,['PRIVATE-PROVISION']);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-host|Unhandled error|worker exited|file:\/\/|stack/);
  });
});

test('provisioning diagnostics stay bounded, freeze on failure and never replace prompt receipts',async()=>{
  await generationResponseFixture(async f=>{
    for(let index=1;index<=12;index++)f.diagnostics.provisioningStart(index,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-OK','/workspace/PRIVATE-WORKSPACE/lawoss/documents/generation'));
    f.emit(promptResponse('PRIVATE-OK',200));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE-OK'}});await f.flush();
    f.diagnostics.generationStart(10,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-PROMPT'));f.emit(promptResponse('PRIVATE-PROMPT',204));await f.flush();
    const before=await f.receipt();
    assert.equal(before.provisioning.length,10);assert.equal(before.provisioning[9].status,200);
    assert.equal(before.generationPrompts[0].status,204);assert.deepEqual(f.reads,[]);
    f.diagnostics.failure(new Error('PRIVATE-PRIMARY'));
    f.emit(promptResponse('PRIVATE-OK',500));await f.flush();
    f.diagnostics.provisioningStart(1,[],0,f.context);
    const after=await f.receipt();assert.deepEqual(after.provisioning,before.provisioning);
    assert.deepEqual(after.generationPrompts,before.generationPrompts);assert.deepEqual(f.reads,[]);
  });
});

test('prompt startup cannot erase late provisioning completion or its failure diagnostic',async()=>{
  await generationResponseFixture(async f=>{
    const route='/workspace/PRIVATE-WORKSPACE/lawoss/documents/generation';
    f.bodies.set('PRIVATE-PROVISION',{body:'{"code":"internal_error","message":"PRIVATE"}',base64Encoded:false});
    f.diagnostics.provisioningStart(1,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-PROVISION',route));f.emit(promptResponse('PRIVATE-PROVISION',500));await f.flush();
    f.diagnostics.generationStart(1,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-PROMPT'));f.emit(promptResponse('PRIVATE-PROMPT',204));
    f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE-PROVISION'}});
    f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE-PROMPT'}});await f.flush();await f.flush();
    const result=await f.receipt();
    assert.equal(result.provisioning[0].state,'finished');assert.equal(result.generationPrompts[0].state,'finished');
    assert.deepEqual(f.reads,['PRIVATE-PROVISION']);
  });
});

test('owned completed generation5xx reads the actual CDP response once and retains only recognized envelope metadata',async()=>{
  await generationResponseFixture(async f=>{
    for(const [index,body,shape,name,code] of [
      [1,{code:'internal_error',message:'PRIVATE-HOST-MESSAGE'},'host-error-envelope',null,'internal_error'],
      [2,{name:'UnknownError',data:{message:'PRIVATE-ENGINE-MESSAGE',ref:'PRIVATE-REFERENCE'}},'engine-error-envelope','UnknownError',null],
      [3,{_tag:'InternalServerError'},'engine-error-envelope','InternalServerError',null],
      [4,{_tag:'UnknownError',message:'PRIVATE-ENGINE-MESSAGE',ref:'PRIVATE-REFERENCE'},'engine-error-envelope','UnknownError',null],
    ]){
      const id='PRIVATE-'+index;
      f.bodies.set(id,{body:JSON.stringify(body),base64Encoded:false});
      f.diagnostics.generationStart(index,f.events,f.events.length,f.context);
      f.emit(generationRequest(id));f.emit(promptResponse(id,500));await f.flush();
      assert.equal(f.reads.length,index-1,'No body read before its actual completion');
      f.emit({method:'Network.loadingFinished',params:{requestId:id}});await f.flush();await f.flush();
      const result=await f.receipt(),row=result.generationPrompts.at(-1);
      assert.equal(row.status,500);assert.equal(row.state,'finished');
      assert.deepEqual(row.responseError,{category:'recognized',shape,name,code});
      assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-host|message|data|ref|body|header/i);
      f.emit({method:'Network.loadingFinished',params:{requestId:id}});await f.flush();
    }
    assert.deepEqual(f.reads,['PRIVATE-1','PRIVATE-2','PRIVATE-3','PRIVATE-4']);
  });
});

test('owned completed 503 retains only the verified unavailable envelope discriminator',async()=>{
  await generationResponseFixture(async f=>{
    const id='PRIVATE-UNAVAILABLE';
    f.bodies.set(id,{body:JSON.stringify({_tag:'ServiceUnavailableError',message:'PRIVATE-UNAVAILABLE-MESSAGE',service:'PRIVATE-SERVICE'}),base64Encoded:false});
    f.diagnostics.generationStart(1,f.events,f.events.length,f.context);
    f.emit(generationRequest(id));f.emit(promptResponse(id,503));
    f.emit({method:'Network.loadingFinished',params:{requestId:id}});await f.flush();await f.flush();
    const result=await f.receipt(),row=result.generationPrompts[0];
    assert.equal(row.status,503);assert.equal(row.state,'finished');
    assert.deepEqual(row.responseError,{category:'recognized',shape:'engine-error-envelope',name:'ServiceUnavailableError',code:null});
    assert.deepEqual(f.reads,[id]);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-host|message|service"|body|header/i);
  });
});

test('frozen owning generation 500 retains only closed metadata from actual owned Node console formatting',async()=>{
  const {spawnSync}=await import('node:child_process');
  const route='/workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue';
  const child=spawnSync(process.execPath,['-e',`
    const error=new Error('Too many protected engine requests.');
    error.stack+='\\n    at owned (file:///PRIVATE-ROOT/apps/server/dist/lawoss/protected-ai/vm-engine.js:167:55)';
    console.error('[legalwork-server] Unhandled error:','POST',${JSON.stringify(route)},error);
  `],{encoding:'utf8'});
  assert.equal(child.status,0);
  await generationResponseFixture(async f=>{
    f.bodies.set('PRIVATE-HOST',{body:'{}',base64Encoded:false});
    f.diagnostics.generationStart(1,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-HOST'));f.emit(promptResponse('PRIVATE-HOST',500));
    f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE-HOST'}});await f.flush();await f.flush();
    const before=(await f.receipt()).generationPrompts;
    const primary=new Error('PRIVATE-PRIMARY');f.diagnostics.failure(primary);
    f.diagnostics.captureGenerationHostErrors([{label:'electron',output:()=>child.stderr}]);
    const result=await f.receipt();
    assert.deepEqual(result.generationHostErrors,[{caseIndex:1,category:'engine-capacity',name:'Error',code:null,phase:null,frames:[{module:'lawoss/protected-ai/vm-engine.js',line:167,column:55}]}]);
    assert.deepEqual(result.generationPrompts,before);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-host|Unhandled error|Too many|file:\/\/|stack/);
  });
});

test('host console projection has finite closed categories and allowlisted bounded stack locations',async()=>{
  await generationResponseFixture(async f=>{
    const cases=[
      ['Error: Private protected engine request failed','guest-rpc-failed','Error',null,null],
      ['Error: Protected engine command queue is full.','command-queue-full','Error',null,null],
      ['Error: Protected engine worker exited (1, phase serve, health accepted, initialization ready).','worker-exited','Error',null,'serve'],
      ["Error: ENOENT: PRIVATE missing '/PRIVATE-PATH'",'filesystem','Error','ENOENT',null],
      ['SyntaxError: PRIVATE-SYNTAX','syntax-error','SyntaxError',null,null],
      ['ZodError: PRIVATE-SCHEMA','schema-invalid','ZodError',null,null],
      ['DOMException [TimeoutError]: PRIVATE-TIMEOUT','timeout','TimeoutError',null,null],
      ['TypeError: PRIVATE-TYPE','unknown','TypeError',null,null],
      ['Error: PRIVATE-UNKNOWN','unknown','Error',null,null],
      ['PRIVATE-MALFORMED','unknown','Error',null,null],
    ];
    const frames=[
      '    at PRIVATE (file:///PRIVATE/embedded.js:1260:19)',
      '    at PRIVATE (/PRIVATE/lawoss/protected-ai/runtime.js:510:5)',
      '    at PRIVATE (C:\\PRIVATE\\apps\\server\\src\\lawoss\\protected-ai\\transport.ts:12:34)',
      '    at PRIVATE (/PRIVATE/client-secret.js:1:2)',
      '    at PRIVATE (/PRIVATE/lawoss/protected-ai/runtime.js:0:1)',
      '    at PRIVATE (/PRIVATE/lawoss/protected-ai/runtime.js:1000001:1)',
      '    at PRIVATE (/PRIVATE/lawoss/protected-ai/runtime.js:1:1000001)',
      ...Array.from({length:9},()=> '    at PRIVATE (/PRIVATE/lawoss/protected-ai/bundle.js:77:88)'),
    ];
    let output='';
    for(let i=0;i<cases.length;i++){
      const id='PRIVATE-'+i;f.bodies.set(id,{body:'{}',base64Encoded:false});
      f.diagnostics.generationStart(i+1,f.events,f.events.length,{...f.context,sessionId:'PRIVATE-'+i});
      const route='/workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-'+i+'/queue';
      f.emit(generationRequest(id,route));f.emit(promptResponse(id,500));f.emit({method:'Network.loadingFinished',params:{requestId:id}});await f.flush();await f.flush();
      output+='[legalwork-server] Unhandled error: POST '+route+' '+cases[i][0]+'\n'+frames.join('\n')+'\n';
    }
    f.diagnostics.generationStart(11,f.events,f.events.length,f.context);
    const before=(await f.receipt()).generationPrompts;f.diagnostics.failure(new Error('PRIVATE-PRIMARY'));
    f.diagnostics.captureGenerationHostErrors([{label:'electron',output:()=>output}]);
    const result=await f.receipt();assert.equal(result.generationHostErrors.length,10);
    for(let i=0;i<cases.length;i++){
      const [,category,name,code,phase]=cases[i],row=result.generationHostErrors[i];
      assert.deepEqual({...row,frames:[]},{caseIndex:i+1,category,name,code,phase,frames:[]});
      if(i===9)assert.deepEqual(row.frames,[]);
      else {assert.equal(row.frames.length,6);assert.deepEqual(row.frames.slice(0,3),[{module:'embedded.js',line:1260,column:19},{module:'lawoss/protected-ai/runtime.js',line:510,column:5},{module:'apps/server/src/lawoss/protected-ai/transport.ts',line:12,column:34}]);}
    }
    assert.deepEqual(result.generationPrompts,before);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|file:\/\/|client-secret|Unhandled error/);
  });
});

test('host console capture ignores foreign owners and routes and remains unknown when ambiguous or outside its bounded tail',async()=>{
  await generationResponseFixture(async f=>{
    f.bodies.set('PRIVATE',{body:'{}',base64Encoded:false});
    f.diagnostics.generationStart(1,f.events,f.events.length,f.context);f.emit(generationRequest('PRIVATE'));f.emit(promptResponse('PRIVATE',500));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE'}});await f.flush();await f.flush();
    f.diagnostics.failure(new Error('PRIVATE-PRIMARY'));
    let inspected=0;
    f.diagnostics.captureGenerationHostErrors([
      {label:'provider',output:()=>{throw new Error('Foreign owner inspected');}},
      {label:'electron',output:()=>{inspected++;throw new Error('PRIVATE-OUTPUT-FAILURE');}},
      {label:'electron-relaunch',output:()=>{inspected++;return '[legalwork-server] Unhandled error: POST /workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue Error: Too many protected engine requests.\n'+'x'.repeat(256*1024);}},
      {label:'electron',output:()=>{inspected++;return 'UNBOUNDED-THIRD-OWNER';}},
    ]);
    const result=await f.receipt();assert.equal(inspected,2);
    assert.deepEqual(result.generationHostErrors,[{caseIndex:1,category:'unknown',name:'Error',code:null,phase:null,frames:[]}]);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|UNBOUNDED|OUTPUT|xxxx/);
  });
  for(const text of [
    '[legalwork-server] Unhandled error: GET /workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue Error: Too many protected engine requests.',
    '[legalwork-server] Unhandled error: POST /workspace/FOREIGN/sessions/PRIVATE-SESSION/queue Error: Too many protected engine requests.',
    '[legalwork-server] Unhandled error: POST /workspace/PRIVATE-WORKSPACE/sessions/FOREIGN/queue Error: Too many protected engine requests.',
    Array(2).fill('[legalwork-server] Unhandled error: POST /workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue Error: Too many protected engine requests.').join('\n'),
  ])await generationResponseFixture(async f=>{
    f.bodies.set('PRIVATE',{body:'{}',base64Encoded:false});f.diagnostics.generationStart(1,f.events,f.events.length,f.context);f.emit(generationRequest('PRIVATE'));f.emit(promptResponse('PRIVATE',500));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE'}});await f.flush();await f.flush();
    f.diagnostics.failure(new Error('PRIVATE'));f.diagnostics.captureGenerationHostErrors([{label:'electron',output:()=>text}]);
    assert.deepEqual((await f.receipt()).generationHostErrors,[{caseIndex:1,category:'unknown',name:'Error',code:null,phase:null,frames:[]}]);
  });
});

test('host console capture performs no inspection before primary freeze, without owning5xx or when disabled and cannot replace frozen evidence',async()=>{
  let inspected=0;const owners=[{label:'electron',output:()=>{inspected++;return 'PRIVATE';}}];
  await generationResponseFixture(async f=>{
    f.diagnostics.captureGenerationHostErrors(owners);assert.equal(inspected,0);
    f.diagnostics.failure(new Error('PRIVATE'));f.diagnostics.captureGenerationHostErrors(owners);assert.equal(inspected,0);
  });
  await generationResponseFixture(async f=>{
    f.diagnostics.generationStart(1,f.events,f.events.length,f.context);f.emit(generationRequest('PRIVATE'));f.emit(promptResponse('PRIVATE',204));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE'}});await f.flush();
    f.diagnostics.failure(new Error('PRIVATE'));f.diagnostics.captureGenerationHostErrors(owners);assert.equal(inspected,0);
  });
  await generationResponseFixture(async f=>{
    f.diagnostics.generationStart(1,f.events,f.events.length,f.context);f.emit(generationRequest('PRIVATE'));f.emit(promptResponse('PRIVATE',500));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE'}});await f.flush();
    f.diagnostics.failure(new Error('PRIVATE'));f.diagnostics.captureGenerationHostErrors(owners);assert.equal(inspected,0);
  },{enabled:false});
  await generationResponseFixture(async f=>{
    f.bodies.set('PRIVATE',{body:'{}',base64Encoded:false});f.diagnostics.generationStart(1,f.events,f.events.length,f.context);f.emit(generationRequest('PRIVATE'));f.emit(promptResponse('PRIVATE',500));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE'}});await f.flush();await f.flush();
    const primary=new TypeError('PRIVATE-PRIMARY'),failure=f.diagnostics.failure(primary);
    f.diagnostics.captureGenerationHostErrors(owners);const before=await f.receipt();
    f.diagnostics.captureGenerationHostErrors([{label:'electron',output:()=>{throw new Error('Must not re-inspect');}}]);
    f.emit(promptResponse('PRIVATE',200));await f.flush();
    assert.deepEqual(await f.receipt(),before);assert.deepEqual(failure.error,{name:'TypeError'});
  });
});

test('managed engine lifecycle is read once after the synthetic failure and publishes closed fields before any POST', () => {
  const diagnostics = createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile:'/unused'});
  const prefix = '[managed-opencode] ';
  const output = [
    'PRIVATE ' + prefix + 'engine restart requested by the user',
    prefix + 'engine exited after startup (code null, signal SIGPRIVATE): PRIVATE stderr',
    prefix + 'restarting the engine (attempt 1/5)',
    prefix + 'engine restart attempt 1 failed: PRIVATE path / url / key',
    prefix + 'engine restart failed 5 times; retrying every 300 s',
    prefix + 'engine restart requested by the user',
    prefix + 'engine exited after startup (code 3221225477, signal null): PRIVATE native error',
    prefix + 'engine exited after startup (code 4294967296, signal null)',
    prefix + 'engine exited after startup (code 1, signal SIGABRT)',
    prefix + 'engine exited after startup (code 1, signal null)PRIVATE',
    prefix + 'engine restart requested by the user', // incomplete write
  ].join('\r\n');
  let reads = 0;
  const owner = {label:'electron',output:()=>{reads++;return output;}};
  diagnostics.captureManagedEngineLifecycle(owner);
  assert.equal(reads,0);
  diagnostics.failure(new Error('PRIVATE'));
  diagnostics.captureManagedEngineLifecycle(owner);
  diagnostics.captureManagedEngineLifecycle(owner);
  assert.equal(reads,1);
  const receipt = diagnostics.hostErrors();
  assert.deepEqual(receipt, {generationHostErrors:[],provisioningHostErrors:[],managedEngineLifecycle:{
    process:'electron',capture:'observed',truncated:false,counts:{exited:2,restartScheduled:1,restartFailed:1,slowRetry:1,userRestart:1},
    lastExit:{code:3221225477,signal:null},
  }});
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE|stderr|key|native error/);
});

test('missing, unowned and truncated engine output cannot supply a native exit', () => {
  const capture = owner => {
    const diagnostics = createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile:'/unused'});
    diagnostics.failure(new Error('PRIVATE'));
    diagnostics.captureManagedEngineLifecycle(owner);
    return diagnostics.hostErrors().managedEngineLifecycle;
  };
  let reads = 0;
  assert.deepEqual(capture({label:'vite',output:()=>{reads++;return 'PRIVATE';}}),{capture:'unavailable'});
  assert.equal(reads,0);
  const disabled=createNativeDiagnostics({enabled:false});
  disabled.failure(new Error('PRIVATE'));
  disabled.captureManagedEngineLifecycle({label:'electron',output:()=>{reads++;return 'PRIVATE';}});
  assert.equal(reads,0);
  assert.equal(disabled.hostErrors(),null);
  assert.deepEqual(capture(undefined),{capture:'unavailable'});
  assert.deepEqual(capture({label:'electron',output:()=>{throw new Error('PRIVATE');}}),{capture:'unavailable'});
  const exit='[managed-opencode] engine exited after startup (code 1, signal null)\n';
  const result=capture({label:'electron-relaunch',output:()=>exit+'PRIVATE'+exit+'x'.repeat(64*1024-exit.length)});
  assert.deepEqual(result,{process:'electron-relaunch',capture:'none-observed',truncated:true,counts:{exited:0,restartScheduled:0,restartFailed:0,slowRetry:0,userRestart:0},lastExit:null});
  const signal=capture({label:'electron',output:()=>'[managed-opencode] engine exited after startup (code null, signal SIGABRT): PRIVATE\n'});
  assert.deepEqual(signal.lastExit,{code:null,signal:'SIGABRT'});
});

test('live Electron stderr keeps the earlier native exit and closed Bun markers after arbitrary output', () => {
  const diagnostics = createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile:'/unused'});
  const child = {stderr:new EventEmitter()};
  diagnostics.observeManagedEngineStderr(child,'electron');
  diagnostics.observeManagedEngineStderr(child,'electron');
  assert.equal(child.stderr.listenerCount('data'),1);
  const send = text => child.stderr.emit('data',Buffer.from(text));
  send('panic(main thread): Illegal instruction at address 0x1234\n');
  send('[managed-opencode] engine exited af');
  send('ter startup (code -1073741819, signal null): PRIVATE\r\n');
  send('panic(PRIVATE thread): Segmentation fault at address 0xABC123\r');
  send('\noh no: Bun has crashed. This indicates a bug in Bun, not your code.\n');
  send('[managed-opencode] restarting the engine (attempt 1/5)\n');
  // Split and oversize unrelated lines must never recreate a prefix or evict the earlier exit.
  send('PRIVATE'.repeat(65_536));
  send('[managed-opencode] engine exited after startup (code 999, signal null)\n');
  diagnostics.failure(new Error('PRIVATE'));
  send('[managed-opencode] engine exited after startup (code 99, signal null)\n');
  diagnostics.captureManagedEngineLifecycle({label:'electron',child,output(){throw new Error('tail must not be rescanned');}});
  const receipt = diagnostics.hostErrors().managedEngineLifecycle;
  assert.deepEqual(receipt,{process:'electron',capture:'observed',source:'live-stderr',
    counts:{exited:1,restartScheduled:1,restartFailed:0,slowRetry:0,userRestart:0},
    lastExit:{code:-1073741819,signal:null},bunStderrMarkers:['segmentation-fault','crash']});
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE|ABC123|1234/);
  child.stderr.emit('close');
  assert.equal(child.stderr.listenerCount('data'),0);
});

test('live stderr ignores other launches and reports Bun OOM only on a fixed marker adjacent to the exit', () => {
  const child={stderr:new EventEmitter()};
  const disabled=createNativeDiagnostics({enabled:false});
  disabled.observeManagedEngineStderr(child,'electron');
  const diagnostics=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile:'/unused'});
  diagnostics.observeManagedEngineStderr(child,'vite');
  assert.equal(child.stderr.listenerCount('data'),0);
  diagnostics.observeManagedEngineStderr(child,'electron');
  child.stderr.emit('data','[managed-opencode] engine exited after startup (code 1, signal null): oh no: Bun has run out of memory.\n');
  child.stderr.emit('data','PRIVATE'.repeat(501)+'\npanic(main thread): Illegal instruction at address 0xFF\n');
  diagnostics.failure(new Error());
  diagnostics.captureManagedEngineLifecycle({label:'electron',child,output:()=>''});
  assert.deepEqual(diagnostics.hostErrors().managedEngineLifecycle.bunStderrMarkers,['out-of-memory']);
});

test('only a framed pinned Windows segfault exposes ordered module and thread categories for the owning exit', async () => {
  const header = '[managed-opencode] engine exited after startup (code 3, signal null): ';
  const panic = 'panic(main thread): Segmentation fault at address 0x10';
  const preamble = [panic,'oh no: Bun has crashed. This indicates a bug in Bun, not your code.','',
    "To send a redacted crash report to Bun's team,",'please file a GitHub issue using the link below:',''].join('\n')+'\n';
  const prefix = ' https://bun.report/1.4.4/wa138afee6';
  // Two feature words, five ordered frames, terminator, segfault, u64(16).
  const encoded = 'AAC6B.bun-17-3cba9b8dc4fa4e45.nodeEECYKERNEL32.DLLE_CYwatcher.nodeEA2AgB';
  const report = header+preamble+prefix+encoded+'\n';
  const observe = (stderr, foreign='') => {
    const diagnostics = createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile:'/unused'});
    const launch = () => ({stderr:new EventEmitter()});
    const child = launch(), sibling = launch();
    diagnostics.observeManagedEngineStderr(child,'electron');
    diagnostics.observeManagedEngineStderr(sibling,'electron-relaunch');
    for (const [owner,text] of [[child,stderr],[sibling,foreign]]) {
      for (let i=0;i<text.length;i+=11) owner.stderr.emit('data',Buffer.from(text.slice(i,i+11)));
    }
    return {diagnostics,owner:{label:'electron',child,output:()=>''}};
  };
  const capture = (stderr, foreign='') => {
    const {diagnostics,owner} = observe(stderr,foreign);
    diagnostics.failure(new Error());
    diagnostics.captureManagedEngineLifecycle(owner);
    return diagnostics.hostErrors().managedEngineLifecycle;
  };
  const expected = {thread:'main',modules:['parcel-watcher','runtime','windows','unknown','other']};
  const receipt = capture(report+'NOISE'.repeat(16_000)+'\n');
  assert.deepEqual(receipt.lastExitTrace,expected);
  assert.doesNotMatch(JSON.stringify(receipt),/https|bun\.report|38afee6|3cba9b|\.node|KERNEL|0x10|NOISE/);
  assert.deepEqual(capture(report.replace('main thread','thread 42').replaceAll('\n','\r\n')).lastExitTrace,{...expected,thread:'numbered'});
  assert.deepEqual(capture(report.replace('main thread','PRIVATE-NAME')).lastExitTrace,{...expected,thread:'other'});
  const withAction = capture(report.replace(panic,panic+'\nCrashed while loading native module: PRIVATE-PATH'));
  assert.deepEqual(withAction.lastExitTrace,expected);
  assert.doesNotMatch(JSON.stringify(withAction),/PRIVATE/);
  for (const fake of ['.bun-17-3cba9b8dc4fa4e44.node','.bun-01-3cba9b8dc4fa4e45.node']) {
    assert.deepEqual(capture(report.replace('.bun-17-3cba9b8dc4fa4e45.node',fake)).lastExitTrace.modules,['other',...expected.modules.slice(1)]);
  }
  // A line longer than the ordinary 256-byte diagnostic prefix can still be valid.
  const longFrame = 'CgP'+'x'.repeat(240)+'E'; // 240-byte basename.
  assert.deepEqual(capture(report.replace('CYwatcher.nodeE',longFrame)).lastExitTrace,expected);
  for (const changed of [
    report.slice(header.length), report.slice(0,-1), report.slice(0,-2)+'\n',
    report.replace('code 3','code 1'), report.replace('0x10','0x11'),
    report.replace('bun.report/','bun.report.invalid/'), report.replace('wa138afee6','Wa138afee6'),
    report.replace('wa138afee6','wa238afee6'), report.replace('38afee6','38afee7'),
    report.replace('wa138afee6','wr138afee6'), report.replace('1.4.4','1.4.40'),
    report.replace('oh no:','unrelated: '), report.replace(panic+'\n',panic+'\nexternal line\n'),
    report.replace('A2AgB','A2AgB/view'), report.replace('A2AgB','A3AgB'),
    report.replace('A2AgB','A2AgA'), report.replace('A2AgB','_'.repeat(16)+'A2AgB'),
    report.replace('watcher.node','x/watch.node'), report.replace(prefix,'x'.repeat(2001)+'\n'+prefix),
    report.replace('CYwatcher.nodeE','CZwatcher.nodeE'), report.replace('CYwatcher.nodeE','CYwatcher.node'),
    report.replace(prefix,'[managed-opencode] restarting the engine (attempt 1/5)\n'+prefix),
    report+header+'second exit without panic\n',
  ]) assert.equal(capture(changed).lastExitTrace,undefined);
  assert.equal(capture(header+preamble,prefix+encoded+'\n').lastExitTrace,undefined);
  assert.equal(capture(header+'no report\n',report).lastExitTrace,undefined);
  assert.equal(capture(header+preamble+header+'second exit\n'+prefix+encoded+'\n').lastExitTrace,undefined);
  assert.equal(capture(report.slice(0,-1)).lastExitTraceStatus,'no-complete-trace');
  assert.equal(capture(report.replace('bun.report/','bun.report.invalid/')).lastExitTraceStatus,'no-complete-trace');
  assert.equal(capture(report.replace('wa138afee6','Wa138afee6')).lastExitTraceStatus,'pin-mismatch');
  assert.equal(capture(report.replace('38afee6','38afee7')).lastExitTraceStatus,'pin-mismatch');
  assert.equal(capture(report.replace('A2AgB','A2A')).lastExitTraceStatus,'invalid-trace');
  assert.equal(capture(header+'no panic\n').lastExitTraceStatus,undefined);
  assert.equal(capture(report+header+'second exit without panic\n').lastExitTraceStatus,undefined);

  const {diagnostics,owner} = observe(report);
  let calls = 0;
  const resolveFrames = async frames => {
    calls++;
    assert.deepEqual(frames,[{index:1,rva:2}]); // Never pass DLL frame offsets.
    frames[0].index = 14; // Resolver cannot change the owning frame identity.
    return [{index:1,component:'PRIVATE-SYMBOL',rva:42,other:'PRIVATE-FILE'}];
  };
  await diagnostics.resolveManagedEngineTrace(owner,resolveFrames);
  diagnostics.failure(new Error());
  await diagnostics.resolveManagedEngineTrace({...owner,label:'electron-relaunch'},resolveFrames);
  assert.equal(calls,0);
  await diagnostics.resolveManagedEngineTrace(owner,resolveFrames);
  await diagnostics.resolveManagedEngineTrace(owner,resolveFrames);
  diagnostics.captureManagedEngineLifecycle(owner);
  assert.equal(calls,1);
  const resolved = diagnostics.hostErrors().managedEngineLifecycle;
  assert.deepEqual(resolved.lastExitTrace,{...expected,mainSymbols:[{index:1,component:'unknown'}]});
  assert.doesNotMatch(JSON.stringify(resolved),/rva|PRIVATE|3cba9b|38afee6/);
  for (const [text,callback] of [
    [report,()=>[{index:0,component:'unknown'}]],
    [report,()=>{throw new Error('PRIVATE-PATH');}],
    [report+header+'no trace at latest exit\n',()=>{calls++;return [];}],
  ]) {
    const {diagnostics,owner} = observe(text);
    diagnostics.failure(new Error());
    await diagnostics.resolveManagedEngineTrace(owner,callback);
    diagnostics.captureManagedEngineLifecycle(owner);
    assert.equal(diagnostics.hostErrors().managedEngineLifecycle.lastExitTrace?.mainSymbols,undefined);
  }
  assert.equal(calls,1);
});

test('only an opted-in synthetic CI Electron launch enables credential failure observations in the real entry', async () => {
  const harness = await readFile(new URL('../../../../scripts/test-isir-native.mjs',import.meta.url),'utf8');
  const entry = await readFile(new URL('../../../../apps/desktop/scripts/isir-native-entry.mjs',import.meta.url),'utf8');
  const section = (start,end) => {
    const from = harness.indexOf(start), to = harness.indexOf(end,from);
    assert.ok(from>=0 && to>from);
    return harness.slice(from,to);
  };
  const prepare = [
    section('const diagnosticsEnabled =','const diagnostics ='),
    section('const osKeys=','Object.assign(env,'),
    section('  const quitNonce =','  const child = spawn('),
    'childEnv',
  ].join('\n');
  const install = entry.match(/globalThis\.fetch=observeNativeEngineFetch\([\s\S]*?\);/)[0];
  for (const [ci,mode,flag,label,expected] of [
    ['true','synthetic','1','electron',true],['true','synthetic','1','electron-relaunch',true],
    ['true','synthetic','1','vite',false],['true','external','1','electron',false],
    ['','synthetic','1','electron',false],['true','synthetic','0','electron',false],
  ]) {
    const env = runInNewContext(prepare,{process:{env:{CI:ci,LAWOSS_ISIR_NATIVE_DIAGNOSTICS:flag}},corpus:{mode},label,randomBytes:()=>Buffer.alloc(32)});
    const result = runInNewContext(install,{process:{env},observeNativeEngineFetch:(_fetch,_emit,options)=>options});
    assert.equal(result.syntheticCredentials,expected);
  }
});

test('generation error bodies stay bounded and closed against malformed, hostile or unknown metadata',async()=>{
  const samples=[
    ['{"code":','unknown'],
    [JSON.stringify({code:'PRIVATE-CODE',message:'PRIVATE-MESSAGE'}),'unknown'],
    [JSON.stringify({code:'internal_error',message:'PRIVATE-MESSAGE',extra:'PRIVATE-PATH'}),'unknown'],
    [JSON.stringify({name:'PRIVATE-NAME',data:{message:'PRIVATE-MESSAGE'}}),'unknown'],
    ['{"name":"UnknownError","data":{"message":"PRIVATE-MESSAGE","__proto__":{"secret":"PRIVATE"}}}','unknown'],
    [JSON.stringify({name:'UnknownError',data:{message:'PRIVATE-MESSAGE'},raw:'PRIVATE-SOURCE'}),'unknown'],
    ['PRIVATE'.repeat(10000),'oversized'],
    [JSON.stringify({name:'UnknownError',data:{message:42}}),'unknown'],
    [JSON.stringify({code:'internal_error',message:'PRIVATE-MESSAGE',details:{source:'PRIVATE'}}),'unknown'],
    [JSON.stringify({_tag:'PRIVATE-TAG',message:'PRIVATE-MESSAGE'}),'unknown'],
  ];
  await generationResponseFixture(async f=>{
    for(const [offset,[body,category]] of samples.entries()){
      const index=offset+1,id='PRIVATE-'+index;
      f.bodies.set(id,{body,base64Encoded:false});
      f.diagnostics.generationStart(index,f.events,f.events.length,f.context);
      f.emit(generationRequest(id));f.emit(promptResponse(id,503));f.emit({method:'Network.loadingFinished',params:{requestId:id}});
      await f.flush();await f.flush();
      const result=await f.receipt();
      assert.deepEqual(result.generationPrompts.at(-1).responseError,{category,shape:'unknown',name:null,code:null});
      assert.equal(result.generationPrompts.at(-1).status,503);
      assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-host|raw|secret|message|body/i);
    }
    f.diagnostics.generationStart(11,f.events,f.events.length,f.context);
    f.emit(generationRequest('PRIVATE-EXCESS'));f.emit(promptResponse('PRIVATE-EXCESS',500));f.emit({method:'Network.loadingFinished',params:{requestId:'PRIVATE-EXCESS'}});await f.flush();
    assert.equal(f.reads.length,10);assert.equal((await f.receipt()).generationPrompts.length,10);
  });
});

test('generation response reader ignores foreign scope, success, cancellation and disabled diagnostics',async()=>{
  for(const enabled of [true,false])await generationResponseFixture(async f=>{
    f.diagnostics.generationStart(1,f.events,0,f.context);
    for(const [id,url] of [['origin','http://foreign-host/workspace/PRIVATE-WORKSPACE/sessions/PRIVATE-SESSION/queue'],['workspace','/workspace/OTHER/sessions/PRIVATE-SESSION/queue'],['session','/workspace/PRIVATE-WORKSPACE/sessions/OTHER/queue']]){
      f.emit(generationRequest(id,url));f.emit(promptResponse(id,500));f.emit({method:'Network.loadingFinished',params:{requestId:id}});
    }
    f.emit(generationRequest('cancelled'));f.emit(promptResponse('cancelled',500));f.emit({method:'Network.loadingFailed',params:{requestId:'cancelled',canceled:true}});
    await f.flush();
    f.diagnostics.generationStart(2,f.events,f.events.length,f.context);
    f.emit(generationRequest('accepted'));f.emit(promptResponse('accepted',204));f.emit({method:'Network.loadingFinished',params:{requestId:'accepted'}});await f.flush();
    if(!enabled){
      f.diagnostics.generationStart(3,f.events,f.events.length,f.context);
      f.emit(generationRequest('disabled'));f.emit(promptResponse('disabled',500));f.emit({method:'Network.loadingFinished',params:{requestId:'disabled'}});await f.flush();
    }
    assert.deepEqual(f.reads,[]);
  },{enabled});
});

test('a pending generation body cannot change primary failure evidence and read failures cannot mask it',async()=>{
  await generationResponseFixture(async f=>{
    const id='PRIVATE-HELD';f.held.set(id,null);f.bodies.set(id,{body:JSON.stringify({code:'internal_error',message:'PRIVATE-MESSAGE'}),base64Encoded:false});
    f.diagnostics.generationStart(1,[],0,f.context);
    f.emit(generationRequest(id));f.emit(promptResponse(id,500));f.emit({method:'Network.loadingFinished',params:{requestId:id}});await f.flush();await f.flush();
    assert.deepEqual(f.reads,[id]);
    const before=await f.receipt(),primary=new Error('PRIVATE-PRIMARY');f.diagnostics.failure(primary);
    f.held.get(id)();await f.flush();
    f.diagnostics.generationStart(2,[],0,f.context);f.emit(generationRequest('late'));f.emit(promptResponse('late',500));f.emit({method:'Network.loadingFinished',params:{requestId:'late'}});await f.flush();
    assert.deepEqual((await f.receipt()).generationPrompts,before.generationPrompts);assert.deepEqual(f.reads,[id]);
  });
  await generationResponseFixture(async f=>{
    f.diagnostics.generationStart(1,[],0,f.context);
    f.emit(generationRequest('failed-read'));f.emit(promptResponse('failed-read',500));f.emit({method:'Network.loadingFinished',params:{requestId:'failed-read'}});await f.flush();await f.flush();
    const value=await f.receipt();assert.deepEqual(value.generationPrompts[0].responseError,{category:'read-failed',shape:'unknown',name:null,code:null});
    assert.doesNotMatch(JSON.stringify(value),/PRIVATE|CDP|message|body/);
  },{readFailure:true});
});

test('generation error reader decodes only complete canonical bounded CDP base64 bodies',async()=>{
  await generationResponseFixture(async f=>{
    for(const [index,packet,expected] of [
      [1,{body:Buffer.from(JSON.stringify({_tag:'InternalServerError'})).toString('base64'),base64Encoded:true},{category:'recognized',shape:'engine-error-envelope',name:'InternalServerError',code:null}],
      [2,{body:'%%%%PRIVATE',base64Encoded:true},{category:'unknown',shape:'unknown',name:null,code:null}],
      [3,{body:Buffer.alloc(65537).toString('base64'),base64Encoded:true},{category:'oversized',shape:'unknown',name:null,code:null}],
      [4,{body:'{}',base64Encoded:false,extra:'PRIVATE'},{category:'unknown',shape:'unknown',name:null,code:null}],
    ]){
      const id='PRIVATE-'+index;f.bodies.set(id,packet);f.diagnostics.generationStart(index,[],0,f.context);
      f.emit(generationRequest(id));f.emit(promptResponse(id,502));f.emit({method:'Network.loadingFinished',params:{requestId:id}});await f.flush();await f.flush();
      assert.deepEqual((await f.receipt()).generationPrompts.at(-1).responseError,expected);
    }
  });
});

test('generation receipts retain only bounded relative network timing, never absolute timestamps',async()=>{
  await generationResponseFixture(async f=>{
    for(const [index,started,headers,finished,expected] of [
      [1,123456,123456.075,123456.125,{headersElapsedMs:75,completedElapsedMs:125}],
      [2,5,4,306,{}],
      [3,undefined,9,10,{}],
      [4,0,0,0,{headersElapsedMs:0,completedElapsedMs:0}],
    ]){
      const id='PRIVATE-'+index;f.bodies.set(id,{body:JSON.stringify({code:'internal_error',message:'PRIVATE'}),base64Encoded:false});
      f.diagnostics.generationStart(index,[],0,f.context);
      const request=generationRequest(id),response=promptResponse(id,500);request.params.timestamp=started;response.params.timestamp=headers;
      f.emit(request);f.emit(response);f.emit({method:'Network.loadingFinished',params:{requestId:id,timestamp:finished}});await f.flush();await f.flush();
      const row=(await f.receipt()).generationPrompts.at(-1),{headersElapsedMs,completedElapsedMs}=row;
      assert.deepEqual({...('headersElapsedMs'in row?{headersElapsedMs}:{}),...('completedElapsedMs'in row?{completedElapsedMs}:{})},expected);
      assert.doesNotMatch(JSON.stringify(row),/123456|timestamp|PRIVATE/);
    }
  });
});

// #384: a Generate click that issues no provisioning POST leaves only a panel refusal.
test('only the visible action failure owned by the selected workspace enters the native generation receipt', async () => {
  const {generationPanelExpression, summarizeGenerationPanel} = await import('./diagnostics.mjs');
  const workspaceId = 'ws_native_3';
  const visible = {isConnected: true, getBoundingClientRect: () => ({width: 80, height: 20})};
  const attributes = {
    'data-generation-failure-stage': 'profiles', 'data-generation-failure-status': '503',
    'data-generation-failure-code': 'protected_ai_account_unavailable', 'data-generation-failure-workspace': workspaceId,
  };
  const alert = {...visible, textContent: 'PRIVATE error from server', getAttribute: name => attributes[name] ?? null};
  const owner = {...visible, getAttribute: () => workspaceId};
  const panel = {...visible, closest: () => owner, querySelectorAll: selector => selector === '[role="alert"]' ? [alert] : []};
  let panels=[panel], selected=workspaceId;
  const context = {document: {querySelectorAll: () => panels}, window: {__legalwork: {slice: () => ({selectedWorkspaceId: selected})}}};
  const observe = () => summarizeGenerationPanel(runInNewContext(generationPanelExpression(workspaceId), context));
  assert.deepEqual(observe().failure, {stage:'profiles', status:503, code:'protected_ai_account_unavailable'});
  attributes['data-generation-failure-code']='PRIVATE-code';
  attributes['data-generation-failure-status']='503 PRIVATE detail';
  assert.deepEqual(observe().failure, {stage:'profiles', status:null, code:'other'});
  assert.doesNotMatch(JSON.stringify(observe()), /PRIVATE|ws_native/);
  assert.deepEqual(summarizeGenerationPanel({failure:{stage:'sources',status:700,code:'PRIVATE'}}).failure, {stage:'sources',status:null,code:'other'});
  assert.equal(summarizeGenerationPanel({failure:{stage:'PRIVATE',status:400,code:'other'}}).failure, undefined);
  attributes['data-generation-failure-workspace']='other';
  assert.equal(observe().failure, undefined);
  attributes['data-generation-failure-workspace']=workspaceId;
  panels=[panel, panel];
  assert.equal(observe().failure, undefined);
  panels=[panel]; selected='other';
  assert.equal(observe().failure, undefined);
  selected=workspaceId; owner.getAttribute=()=>'other';
  assert.equal(observe().failure, undefined);
  owner.getAttribute=()=>workspaceId; alert.isConnected=false;
  assert.equal(observe().failure, undefined);
});

test('generation panel failure projection keeps closed alert categories, controls and binding phase only',async()=>{
  const {generationPanelExpression,summarizeGenerationPanel}=await import('./diagnostics.mjs');
  const node=(text,extra={})=>({textContent:text,isConnected:true,disabled:false,getAttribute:()=>null,getBoundingClientRect:()=>({width:1,height:1}),...extra});
  const alerts=[node('Source changed or preparation is pending. Refresh and prepare again.'),node('Model or engine is unavailable: PRIVATE-DETAIL. Check the AI connection.'),node('PRIVATE-UNKNOWN /Users/private')];
  const buttons=[node('Generate through chat',{disabled:true}),node('Read source')];
  const statuses=[node('Generation is running in the existing chat.')];
  const panel={...node('panel'),querySelectorAll:selector=>selector==='[role="alert"]'?alerts:selector==='button'?buttons:selector==='[role="status"]'?statuses:[]};
  const storage=JSON.stringify([['PRIVATE-KEY',{workspaceId:'ws_native_3',transport:'protected-documents-v1',phase:'accepted',sessionId:'PRIVATE-SESSION'}]]);
  const context={document:{querySelectorAll:()=>[panel]},localStorage:{getItem:()=>storage}};
  const snapshot=runInNewContext(generationPanelExpression('ws_native_3'),context);
  const result=summarizeGenerationPanel(snapshot);
  assert.deepEqual(result.alerts,{sourcesChanged:1,preflightFailed:1,sendFailed:0,busy:0,toolModel:0,modelUnavailable:0,noModel:0,noSources:0,directory:0,other:1});
  assert.deepEqual(result.controls.generate,{count:1,disabled:1});assert.equal(result.runActive,true);assert.equal(result.bindingPhase,'accepted');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Users|Source changed/);
  assert.deepEqual(summarizeGenerationPanel(null),{capture:'unavailable'});
  assert.equal(summarizeGenerationPanel({bindingPhase:'PRIVATE',alerts:{other:1e9}}).bindingPhase,'unknown');
  const root=await mkdtemp(path.join(tmpdir(),'native-generation-panel-'));
  try{
    const outputFile=path.join(root,'safe.json'),d=createNativeDiagnostics({enabled:true,ci:true,mode:'synthetic',outputFile});
    d.phase('generation',3);d.generationPanel(snapshot);await d.write();
    assert.equal(JSON.parse(await readFile(outputFile,'utf8')).generationPanel,undefined,'Only the frozen primary generation failure is projected');
    d.failure(new Error('PRIVATE-PRIMARY'));d.generationPanel(snapshot);d.generationPanel({alerts:{busy:1}});await d.write({error:new Error('PRIVATE')});
    const written=JSON.parse(await readFile(outputFile,'utf8'));
    assert.equal(written.schema,7);assert.equal(written.generationPanel.alerts.sourcesChanged,1);assert.equal(written.generationPanel.alerts.busy,0);
    assert.doesNotMatch(JSON.stringify(written),/PRIVATE/);
  }finally{await rm(root,{recursive:true,force:true});}
});

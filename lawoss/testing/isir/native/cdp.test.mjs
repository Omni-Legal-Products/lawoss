import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeAttachmentUploadResponse, nativePostResponse, until } from './cdp.mjs';
import { errorMetadata } from './diagnostics.mjs';

test('a terminal approval failure stops polling and preserves the original error', async () => {
  const failure = new Error('Review target closed during input');
  let reads = 0;
  await assert.rejects(until(() => {
    reads++;
    throw new Error('Page still loading');
  }, 'protected generation', 1500, () => {
    if (reads) throw failure;
  }), error => error === failure);
  assert.equal(reads, 1);
});

test('until own expiry keeps the Error and adds only the fixed diagnostic code',async()=>{
  let reads=0;
  await assert.rejects(until(()=>{reads++;return true;},'controlled deadline',0),error=>{
    assert.equal(error.constructor,Error);
    assert.equal(error.message,'Timed out: controlled deadline; last=undefined');
    assert.equal(error.code,'ISIR_NATIVE_WAIT_EXPIRED');
    assert.deepEqual(errorMetadata(error),{name:'Error',code:'ISIR_NATIVE_WAIT_EXPIRED'});
    return true;
  });
  assert.equal(reads,0);
});

test('until returns the actual first truthy read and keeps false/throwing retries',async()=>{
  const result={ready:true};let reads=0;
  assert.equal(await until(()=>{reads++;return result;},'immediate'),result);
  assert.equal(reads,1);
  reads=0;
  assert.equal(await until(()=>{reads++;if(reads===1)return false;if(reads===2)throw new Error('controlled read');return result;},'retry',2000),result);
  assert.equal(reads,3);
});

test('until false and throwing reads retain last-value expiry semantics',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  for(const [read,last] of [[()=>false,'false'],[()=>{throw new Error('controlled read');},'Error: controlled read']]){
    let reads=0;
    await assert.rejects(until(()=>{reads++;t.mock.timers.tick(2);return read();},'controlled retry deadline',1),error=>{
      assert.equal(error.constructor,Error);
      assert.equal(error.message,`Timed out: controlled retry deadline; last=${last}`);
      assert.equal(error.code,'ISIR_NATIVE_WAIT_EXPIRED');return true;
    });
    assert.equal(reads,1);
  }
});

test('CDP classifies only exact Runtime.evaluate navigation and preserves original error messages',async()=>{
  const { connectRenderer, isNativeShutdownNavigation }=await import('./cdp.mjs');
  const original=globalThis.WebSocket;let response;
  class Socket extends EventTarget {
    constructor(){super();queueMicrotask(()=>this.dispatchEvent(new Event('open')));}
    send(raw){const request=JSON.parse(raw);queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({id:request.id,...(response?{error:response}:{result:{}})})})));}
    close(){}
  }
  let cdp;
  try {globalThis.WebSocket=Socket;cdp=await connectRenderer('http://127.0.0.1:9876',async()=>({json:async()=>[{type:'page',url:'http://127.0.0.1:5173',webSocketDebuggerUrl:'ws://127.0.0.1:9876/fixture'}]}));}
  finally {globalThis.WebSocket=original;}
  try {
    for(const [method,error,expected] of [
      ['Runtime.evaluate',{code:-32000,message:'Inspected target navigated or closed'},true],
      ['Network.enable',{code:-32000,message:'Inspected target navigated or closed'},false],
      ['Runtime.evaluate',{code:-32001,message:'Inspected target navigated or closed'},false],
      ['Runtime.evaluate',{code:-32000,message:'Inspected target navigated or closed unexpectedly'},false],
      ['Runtime.evaluate',{code:-32000,message:'generic network failure'},false],
    ]){
      response=error;
      await assert.rejects(cdp.send(method),actual=>{assert.equal(actual.message,JSON.stringify(error));assert.equal(isNativeShutdownNavigation(actual),expected);assert.equal(actual.code,expected?'ISIR_NATIVE_CDP_SHUTDOWN_NAVIGATION':undefined);return true;});
    }
  } finally {cdp.close();}
});

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connectRenderer, nextNativeCdpPort } from './cdp.mjs';

const { WebSocketServer } = createRequire(new URL('../../../../apps/desktop/package.json', import.meta.url))('ws');

test('native CDP allocation excludes the preview and the previous launch without retrying forever', async () => {
  const available = [5312, 5313, 5314];
  assert.equal(await nextNativeCdpPort(async () => available.shift(), 5312, 5313), 5314);
  assert.equal(await nextNativeCdpPort(async () => 5315, 5312), 5315);
  let attempts = 0;
  await assert.rejects(nextNativeCdpPort(async () => { attempts++; return 5313; }, 5312, 5313), /distinct CDP port/);
  assert.equal(attempts, 4);
  await assert.rejects(nextNativeCdpPort(async () => 0, 5312), /Invalid CDP port/);
  const failure = new Error('allocation failed');
  await assert.rejects(nextNativeCdpPort(async () => { throw failure; }, 5312, 5313), error => error === failure);
});

test('native CDP binds the preview page and its socket to this launch before sending commands', async t => {
  const paths = [];
  const previous = createServer((_request, response) => response.writeHead(409).end());
  await new Promise(resolve => previous.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => previous.close(resolve)));
  const server = createServer((_request, response) => {
    const port = server.address().port;
    const target = id => ({ id, type: 'page', url: 'http://127.0.0.1:5312/recovery',
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${id}` });
    response.end(JSON.stringify([
      { ...target('foreign'), url: 'http://127.0.0.1:53120/other' },
      { ...target('stale'), webSocketDebuggerUrl: `ws://127.0.0.1:${previous.address().port}/devtools/page/stale` },
      { ...target('credentials'), url: 'http://127.0.0.1:5312@127.0.0.1:5312/' },
      { ...target('wrong-id'), id: 'mismatched' },
      { ...target('malformed'), webSocketDebuggerUrl: 'invalid' },
      target('owned'),
    ]));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket, request) => {
    paths.push(request.url);
    socket.on('message', data => socket.send(JSON.stringify({ id: JSON.parse(String(data)).id, result: {} })));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let renderer;
  try {
    renderer = await connectRenderer(`http://127.0.0.1:${server.address().port}`, fetch, undefined, 'http://127.0.0.1:5312');
    assert.deepEqual(paths, ['/devtools/page/owned']);
  } finally {
    renderer?.close();
    await new Promise(resolve => sockets.close(resolve));
    await new Promise(resolve => server.close(resolve));
  }
});

test('owned renderer connection keeps the page active for foreground-only UI polling', async () => {
  const commands = [],observed=[];
  const networkEvent={method:'Network.loadingFinished',params:{requestId:'synthetic-observer'}};
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify([{ type: 'page', url: `http://127.0.0.1:${server.address().port}/synthetic`, webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/page/synthetic` }]));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', socket => socket.on('message', data => {
    const command = JSON.parse(String(data)); commands.push(command);
    if(command.method==='Network.enable')socket.send(JSON.stringify(networkEvent));
    socket.send(JSON.stringify({ id: command.id, result: {} }));
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let renderer;
  try {
    renderer = await connectRenderer(`http://127.0.0.1:${server.address().port}`,fetch,event=>observed.push(event));
    assert.ok(commands.some(command => command.method === 'Emulation.setFocusEmulationEnabled' && command.params.enabled === true), 'Native connection must activate its owned page before returning');
    assert.deepEqual(observed,[networkEvent]);assert.deepEqual(renderer.events,[networkEvent]);
  } finally {
    renderer?.close();
    await new Promise(resolve => sockets.close(resolve));
    await new Promise(resolve => server.close(resolve));
  }
});

test('native folder transaction reports the real POST status after a successful preflight', () => {
  const url = 'http://127.0.0.1:6500/workspaces/pick-folder';
  const request = (requestId, method) => ({method: 'Network.requestWillBeSent', params: {requestId, request: {method, url}}});
  const response = (requestId, status) => ({method: 'Network.responseReceived', params: {requestId, response: {url, status}}});
  const events = [request('previous', 'POST'), response('previous', 200), request('preflight', 'OPTIONS'), request('current', 'POST'), response('preflight', 204)];
  assert.equal(nativePostResponse(events, 2, url), undefined);
  const actual = response('current', 422);
  events.push(actual);
  assert.equal(nativePostResponse(events, 2, url), actual);
});

test('native attachment requires the streamed File POST and its own 200 before the queued prompt', () => {
  const workspace = 'ws_native_10', origin = 'http://127.0.0.1:6500';
  const id = '27aa9952-d908-4347-afd3-5de09c05813b';
  const path = `.legalwork/attachments/${id}/synthetic.pdf`;
  // uploadWorkspaceAttachment passes a File and no optional write flags.
  const url = `${origin}/workspace/${workspace}/files/raw?path=.legalwork%2Fattachments%2F${id}%2Fsynthetic.pdf`;
  const request = (target = url, method = 'POST', requestId = 'file') => ({
    method: 'Network.requestWillBeSent', params: { requestId, request: {
      method, url: target, headers: { 'Content-Type': 'application/octet-stream' },
    } },
  });
  const response = (target = url, status = 200, requestId = 'file') => ({
    method: 'Network.responseReceived', params: { requestId, response: { url: target, status } },
  });
  const chat = request(`${origin}/workspace/${workspace}/sessions/ses_1/queue`, 'POST', 'queue');
  const match = (events, start = 0) => nativeAttachmentUploadResponse(events, start, chat, workspace, path);
  const ok = response();
  const preflight = [request(url, 'OPTIONS', 'preflight'), response(url, 200, 'preflight')];
  assert.equal(match([...preflight, request(), ok, chat]), ok);
  assert.equal(match([...preflight, chat]), undefined);
  assert.equal(match([request(), ok, chat], 1), undefined);
  assert.equal(match([request(), chat, ok]), undefined);
  assert.equal(match([ok, request(), chat]), undefined);
  assert.equal(match([request(), response(url, 200, 'other'), chat]), undefined);
  assert.equal(match([request(url, 'POST', ''), response(url, 200, ''), chat]), undefined);
  assert.equal(match([request(), { method: 'Network.loadingFailed', params: { requestId: 'file' } }, ok, chat]), undefined);
  assert.equal(match([request(), ok]), undefined);
  assert.equal(match([request(), response(url, 403), chat]), undefined);
  assert.equal(match([request(), response(url + '&force=true'), chat]), undefined);
  assert.equal(match([request(url, 'GET'), ok, chat]), undefined);
  const redirected = request();
  redirected.params.redirectResponse = { status: 307 };
  assert.equal(match([redirected, ok, chat]), undefined);
  assert.equal(match([request(), request(url, 'GET'), ok, chat]), undefined);
  const json = request();
  json.params.request.headers['Content-Type'] = 'application/json';
  assert.equal(match([json, ok, chat]), undefined);
  for (const other of [
    url.replace(':6500', ':6501'), url.replace(workspace, 'ws_native_1'), url.replace('/workspace/', '/other/workspace/'),
    url.split('?')[0], url.replace(id, '17aa9952-d908-4347-afd3-5de09c05813b'), url + '&path=foreign', url + '&createOnly=true',
  ]) assert.equal(match([request(other), response(other), chat]), undefined, other);
});

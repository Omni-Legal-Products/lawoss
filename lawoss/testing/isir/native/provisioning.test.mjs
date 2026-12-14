import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import { until } from './cdp.mjs';
import { awaitProvisioningResponse, classifyProvisioningRefusal, clickNativeGenerate, provisioningExchange } from './provisioning.mjs';

const origin = 'http://127.0.0.1:4100';
const workspaceId = 'ws_native_2';
const url = `${origin}/workspace/${workspaceId}/lawoss/documents/generation`;
const post = (id, requestUrl = url) => ({ method: 'Network.requestWillBeSent', params: { requestId: id, request: { method: 'POST', url: requestUrl } } });
const response = (id, status) => ({ method: 'Network.responseReceived', params: { requestId: id, response: { status } } });
const expired = () => Object.assign(new Error('Timed out: actual confined VM ready response before inference; last=undefined'), { code: 'ISIR_NATIVE_WAIT_EXPIRED' });

test('exchange excludes an earlier valid request, another origin/workspace and responses preceding their POST', () => {
  const events = [post('old')];
  const start = events.length;
  events.push(response('old',200),post('foreign',url.replace(':4100',':4101')),response('foreign',200),
    post('a',url.replace(workspaceId,'ws_native_1')),response('a',200),response('b',200),post('b'),response('x',200));
  assert.equal(provisioningExchange(events, start, url).request.params.requestId, 'b');
  assert.equal(provisioningExchange(events, start, url).response, undefined);
  events.push(response('b', 500));
  assert.equal(provisioningExchange(events, start, url).response.params.response.status, 500);
});

test('a response within the oracle is returned unchanged and logs nothing', async () => {
  const events = [post('b'), response('b', 200)], logs = [];
  const result = await awaitProvisioningResponse({ until, events: () => events, start:0, url, startedAtMs: 0, log: (...line) => logs.push(line), oracleMs: 500 });
  assert.equal(result.params.response.status, 200);
  assert.deepEqual(logs, []);
});

test('oracle expiry logs the request state at that moment, adds no wait and rethrows the original error', async () => {
  const cases = [
    [[], 'not-issued', false],
    [[post('b')], 'pending', true],
    [[post('b'), { method: 'Network.loadingFailed', params: { requestId: 'b' } }], 'loading-failed', true],
    // A response observed only after the oracle's last read still never turns the failure into success.
    [[post('b'), response('b', 200)], 'response', true],
  ];
  for (const [events, state, issued] of cases) {
    const logs = [], error = expired();
    let reads = 0;
    const counted = () => { reads++; return events; };
    await assert.rejects(awaitProvisioningResponse({ until: async () => { throw error; }, events: counted, start:0, url, startedAtMs: 1_000, log: (...line) => logs.push(line), now: () => 241_500 }), e => e === error);
    assert.equal(reads, 1, 'one immediate observation, no polling window');
    assert.deepEqual(logs, [['Native provisioning at oracle expiry', { requestIssued: issued, state, elapsedMs: 240_500 }]]);
  }
});

test('other failures (for example a refused native review) are not observed or masked', async () => {
  const refused = Object.assign(new Error('Native synthetic review refused: x'), { code: 'NATIVE_SYNTHETIC_REVIEW_REFUSED' }), logs = [];
  await assert.rejects(awaitProvisioningResponse({ until: async () => { throw refused; }, events: () => [], start:0, url, startedAtMs: 0, log: (...line) => logs.push(line) }), e => e === refused);
  assert.deepEqual(logs, []);
});

test('an owned Generate action failure ends the wait only while its POST is unissued', async () => {
  const failure = {stage:'sources',status:503,code:'other'}, logs = [], events = [];
  const args = {until,events:()=>events,start:0,url,startedAtMs:0,oracleMs:1000,log:(...line)=>logs.push(line)};
  await assert.rejects(awaitProvisioningResponse({...args,readFailure:async()=>failure}), {code:'ISIR_NATIVE_GENERATION_ACTION_FAILED'});
  assert.deepEqual(logs, [['Native generation action failed before provisioning',failure]]);
  logs.length = 0;
  const refused = response('own',503);
  const outcome = await awaitProvisioningResponse({...args,readFailure:async()=>{
    events.push(post('own'),refused);
    return failure;
  }});
  assert.equal(outcome,refused);
  assert.deepEqual(logs,[]);
});

function rendererFixture() {
  const events = [], route = {selectedWorkspaceId:workspaceId}, owner = {dataset:{filesWorkspaceId:workspaceId}};
  const visible = {isConnected:true, getBoundingClientRect:()=>({width:100,height:20}), checkVisibility:()=>true};
  let clicks = 0;
  const button = {...visible,textContent:'Generate through chat',getAttribute:()=>null,click:()=>clicks++};
  const panel = {...visible,closest:()=>owner,querySelectorAll:()=>[button],querySelector:()=>null};
  const document = {querySelectorAll:()=>[panel]};
  const cdp = {events,evaluate:expression=>runInNewContext(expression,{document,window:{__legalwork:{slice:()=>route}}})};
  return {cdp,route,owner,button,panel,document,clicks:()=>clicks};
}

test('Generate captures one cursor immediately before its single dispatch and preserves a real HTTP refusal', async () => {
  const fixture = rendererFixture(), events = fixture.cdp.events, calls = [];
  const available = async read => {
    assert.equal(await read(),true);
    assert.equal(fixture.clicks(),0,'readiness must never dispatch');
    events.push(post('old'));
    return true;
  };
  fixture.button.click = () => {
    calls.push('click');
    events.push(response('old',200),post('foreign',url.replace(':4100',':4101')),response('foreign',200),post('own'),response('own',503));
  };
  const click = await clickNativeGenerate({cdp:fixture.cdp,until:available,workspaceId,onClickStart:cursor=>calls.push(cursor)});
  assert.deepEqual(calls,[1,'click']);
  assert.equal(click.start,1);
  assert.equal(click.hadFailure,false);
  const observed = await awaitProvisioningResponse({until,events:()=>events,start:click.start,url,startedAtMs:click.startedAtMs});
  assert.equal(observed.params.response.status,503);
});

test('Generate rechecks panel and route owner, visibility, uniqueness and enabled state before dispatch', async () => {
  const mutations = [
    fixture=>{fixture.owner.dataset.filesWorkspaceId='other';},
    fixture=>{fixture.route.selectedWorkspaceId='other';},
    fixture=>{fixture.document.querySelectorAll=()=>[fixture.panel,fixture.panel];},
    fixture=>{fixture.panel.querySelectorAll=()=>[fixture.button,fixture.button];},
    fixture=>{fixture.button.checkVisibility=()=>false;},
    fixture=>{fixture.button.disabled=true;},
    fixture=>{fixture.button.getAttribute=()=>'true';},
  ];
  for (const mutate of mutations) {
    const fixture = rendererFixture();
    const ready = async read => {assert.equal(await read(),true);mutate(fixture);};
    await assert.rejects(clickNativeGenerate({cdp:fixture.cdp,until:ready,workspaceId,onClickStart:()=>{}}), /changed before dispatch/);
    assert.equal(fixture.clicks(),0);
  }
  const fixture = rendererFixture();
  fixture.panel.querySelector = () => ({});
  const clicked = await clickNativeGenerate({cdp:fixture.cdp,until,workspaceId,onClickStart:()=>{}});
  assert.equal(fixture.clicks(),1);
  assert.equal(clicked.hadFailure,true,'a preexisting action error cannot end the next provisioning wait');
});

test('refusal classification publishes only known closed codes', () => {
  assert.equal(classifyProvisioningRefusal('{"code":"protected_runtime_capacity","message":"secret"}'), 'protected_runtime_capacity');
  assert.equal(classifyProvisioningRefusal('{"code":"something_else"}'), 'unclassified');
  assert.equal(classifyProvisioningRefusal('not json'), 'unclassified');
});

test('host-error log projection stays null until the closed capture ran', async () => {
  const { createNativeDiagnostics } = await import('./diagnostics.mjs');
  assert.equal(createNativeDiagnostics({ enabled: true, ci: true, mode: 'synthetic', outputFile: '/nonexistent/unused.json' }).hostErrors(), null);
  assert.equal(createNativeDiagnostics({ enabled: false }).hostErrors(), null);
});

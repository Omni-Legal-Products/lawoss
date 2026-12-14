export const ENGINE_FETCH_PREFIX='ISIR_NATIVE_ENGINE_FETCH ';
// LAWOSS v2: fixed engine 2.1.4 routes of the embedded server: location eviction (dispose),
// location MCP status (warm-up of a location), MCP mutations and location reload.
const endpoints=['engine.dispose','engine.warmup','engine.mcp','engine.reload'];
const names=['Error','TypeError','TimeoutError','AbortError'];
const limit=64;
const credentialEndpoint='engine.credential';
const credentialLimit=8;
const transportCodes=['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET','timeout','aborted','other'];

function transportCode(error) {
  try {
    for(let depth=0;error&&depth<4;depth++,error=error.cause) {
      if(['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes(error.code))return error.code;
      if(error.name==='TimeoutError'||['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(error.code))return 'timeout';
      if(error.name==='AbortError'||error.code==='ABORT_ERR')return 'aborted';
    }
  } catch { /* An unknown rejection must preserve its identity. */ }
  return 'other';
}

export function observeNativeEngineFetch(original, observe, {syntheticCredentials=false}={}) {
  let emitted=0,credentialFailures=0,next=0;
  // Reserve both records per admitted request. Startup MCP traffic cannot
  // consume disposal's slots, including when requests are concurrent.
  const remaining=new Map([['engine.dispose',8],['engine.warmup',12],['engine.mcp',12],['engine.reload',8]]);
  const emit=record=>{if(emitted>=limit)return;emitted++;try{observe(record);}catch{/* Observation must never change production fetch. */}};
  return async function(...args) {
    let endpoint;
    try {
      const input=args[0],url=new URL(input instanceof Request?input.url:input);
      const method=String(args[1]?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
      if(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port) {
        if(syntheticCredentials&&url.pathname==='/api/credential'&&method==='GET')endpoint=credentialEndpoint;
        if(url.pathname==='/api/debug/location'&&method==='DELETE')endpoint='engine.dispose';
        if(url.pathname==='/api/mcp'&&method==='GET')endpoint='engine.warmup';
        if(/^\/api\/experimental\/mcp\/[^/]+(?:\/(?:connect|disconnect))?$/.test(url.pathname)&&['POST','PUT','DELETE'].includes(method))endpoint='engine.mcp';
        if(url.pathname==='/api/location/reload'&&method==='POST')endpoint='engine.reload';
      }
    } catch {/* Unknown inputs still go to the original fetch unchanged. */}
    // Successful reads are frequent during review and take no slots. Failure-only
    // receipts have their own budget, independent of all ordinary start/end pairs.
    if(endpoint===credentialEndpoint){
      if(credentialFailures>=credentialLimit)return original.apply(this,args);
      const request=++next,started=performance.now();
      const record=fields=>{
        if(credentialFailures>=credentialLimit)return;
        credentialFailures++;
        try {observe({endpoint,request,elapsedMs:Math.max(0,Math.round(performance.now()-started)),...fields});} catch {/* Observation must never change production fetch. */}
      };
      try {
        const response=await original.apply(this,args);
        if(response.status!==200)record({state:'headers',status:response.status});
        return response;
      } catch(error) {
        record({state:'failed',causeCode:transportCode(error)});
        throw error;
      }
    }
    if(!endpoint||remaining.get(endpoint)===0)return original.apply(this,args);
    remaining.set(endpoint,remaining.get(endpoint)-1);
    const request=++next,started=performance.now();
    emit({endpoint,state:'pending',elapsedMs:0,request});
    try {
      const response=await original.apply(this,args);
      emit({endpoint,state:'headers',elapsedMs:Math.max(0,Math.round(performance.now()-started)),request,status:response.status});
      return response;
    } catch(error) {
      emit({endpoint,state:'failed',elapsedMs:Math.max(0,Math.round(performance.now()-started)),request,errorName:names.includes(error?.name)?error.name:'Error'});
      throw error;
    }
  };
}

export function nativeEngineFetchRecords(output, {syntheticCredentials=false}={}) {
  const records=[],credentials=[];
  for(const line of output.split(/\r?\n/)) {
    if(records.length>=limit&&(!syntheticCredentials||credentials.length>=credentialLimit))break;
    if(!line.startsWith(ENGINE_FETCH_PREFIX))continue;
    let r;try{r=JSON.parse(line.slice(ENGINE_FETCH_PREFIX.length));}catch{continue;}
    if(!r||!Number.isSafeInteger(r.elapsedMs)||r.elapsedMs<0||!Number.isSafeInteger(r.request)||r.request<1)continue;
    if(r.endpoint===credentialEndpoint) {
      if(!syntheticCredentials||credentials.length>=credentialLimit)continue;
      if(Object.keys(r).some(key=>!['endpoint','request','elapsedMs','state','status','causeCode'].includes(key)))continue;
      if(r.state==='headers'&&Number.isInteger(r.status)&&r.status>=100&&r.status<=599&&r.status!==200&&r.causeCode===undefined)credentials.push(r);
      else if(r.state==='failed'&&transportCodes.includes(r.causeCode)&&r.status===undefined)credentials.push(r);
      continue;
    }
    if(records.length>=limit||!endpoints.includes(r.endpoint)||!['pending','headers','failed'].includes(r.state))continue;
    if(Object.keys(r).some(key=>!['endpoint','state','elapsedMs','request','status','errorName'].includes(key)))continue;
    if(r.state==='headers'&&(!Number.isInteger(r.status)||r.status<100||r.status>599))continue;
    if(r.state!=='headers'&&r.status!==undefined)continue;
    if(r.state==='failed'&&!names.includes(r.errorName))continue;
    if(r.state!=='failed'&&r.errorName!==undefined)continue;
    records.push(r);
  }
  return [...records,...credentials];
}

export function ownedNativeEngineFetchRecords(owners, options) {
  const ordinary=[],credentials=[];
  for(const label of ['electron','electron-relaunch']){
    const owner=owners.find(candidate=>candidate.label===label);
    if(!owner)continue;
    for(const receipt of nativeEngineFetchRecords(owner.output(),options)){
      const records=receipt.endpoint===credentialEndpoint?credentials:ordinary;
      records.push({process:label,...receipt});
    }
  }
  return [...ordinary.slice(-limit),...credentials.slice(-credentialLimit)];
}

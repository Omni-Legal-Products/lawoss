// LAWOSS #384/#220: observation of the protected provisioning POST in the native ISIR gate.
//
// The harness provisioning oracle (240 s) starts at the Generate click. On expiry the log only
// said `last=undefined`, which cannot tell a POST that was never issued (an earlier Windows
// artifact recorded exactly that, see diagnostics.mjs) from one the server never answered.
// The production VM startup deadline (240 s, vm-engine.ts) starts later than the oracle, so
// a pending POST may still end with a classified server outcome after the harness gave up.
//
// The oracle stays unchanged and still fails. At expiry this module records the state of the
// same request immediately, without any additional wait (AGENTS.md: no waits to diagnose a
// timing failure; freeze before secondary probes), and never retries: the first operation
// still owns its worker slot while it is in flight.

export const KNOWN_PROVISIONING_CODES = Object.freeze(['protected_runtime_capacity','protected_checkpoint_busy','protected_checkpoint_failed','protected_checkpoint_invalid','protected_runtime_unavailable','protected_session_busy','host_decision_stale','protected_directory_denied','protected_source_scope','protected_source_denied','protected_prompt_invalid','protected_ai_denied','protected_ai_profile_missing','protected_runtime_closed']);

// Serialized into the owned renderer. Recheck the same ownership before dispatch,
// since React may replace the Files panel between the readiness poll and the click.
function nativeGenerateControl(workspaceId, dispatch) {
  const visible = node => {
    const rect = node.getBoundingClientRect();
    return node.isConnected && rect.width > 0 && rect.height > 0 && node.checkVisibility({visibilityProperty:true, opacityProperty:true});
  };
  if (window.__legalwork?.slice('route')?.selectedWorkspaceId !== workspaceId) return false;
  const panels = [...document.querySelectorAll('[aria-label="Document processing"]')].filter(visible);
  if (panels.length !== 1 || panels[0].closest('[data-files-workspace-id]')?.dataset.filesWorkspaceId !== workspaceId) return false;
  const buttons = [...panels[0].querySelectorAll('button')].filter(button => button.textContent.trim() === 'Generate through chat' && visible(button));
  if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true') return false;
  if (!dispatch) return true;
  const hadFailure = Boolean(panels[0].querySelector('[role="alert"][data-generation-failure-stage]'));
  buttons[0].click();
  return {hadFailure};
}

export async function clickNativeGenerate({cdp, until, workspaceId, onClickStart}) {
  const evaluate = dispatch => cdp.evaluate(`(${nativeGenerateControl.toString()})(${JSON.stringify(workspaceId)},${dispatch})`);
  await until(() => evaluate(false), 'unique enabled Generate control in the selected workspace');
  const start = cdp.events.length, startedAtMs = Date.now();
  onClickStart(start);
  const clicked = await evaluate(true);
  if (!clicked) throw new Error('Selected workspace Generate control changed before dispatch');
  return {start, startedAtMs, hadFailure:clicked.hadFailure};
}

/** Match the first exact POST after this click, then only its own subsequent events. */
export function provisioningExchange(events, start, url) {
  let request, response, failed;
  for (let i = start; i < events.length; i++) {
    const event = events[i];
    if (!request) {
      if (event.method === 'Network.requestWillBeSent' && event.params.request.method === 'POST' && event.params.request.url === url) request = event;
    } else if (event.params?.requestId === request.params.requestId) {
      if (event.method === 'Network.responseReceived') { response = event; break; }
      if (event.method === 'Network.loadingFailed') { failed = event; break; }
    }
  }
  return { request, response, failed };
}

/** Closed category of a refusal body; never the message or any other field. */
export function classifyProvisioningRefusal(raw) {
  try {
    const code = JSON.parse(raw)?.code;
    return KNOWN_PROVISIONING_CODES.includes(code) ? code : 'unclassified';
  } catch { return 'unclassified'; }
}

/**
 * Waits for this case's provisioning response under the unchanged oracle. On oracle expiry
 * it logs one closed line with the request state at that moment and rethrows the original
 * expiry error.
 */
export async function awaitProvisioningResponse({ until, events, start, url, readFailure, startedAtMs, log, oracleMs = 240_000, now = Date.now }) {
  const readExchange = () => provisioningExchange(events(), start, url);
  try {
    const outcome = await until(async () => {
      const exchange = readExchange();
      if (exchange.response) return {response:exchange.response};
      if (exchange.request || !readFailure) return false;
      const failure = await readFailure();
      if (!failure) return false;
      // A POST observed during the renderer read keeps its real transport outcome.
      if (readExchange().request) return false;
      return {failure};
    }, 'actual confined VM ready response before inference', oracleMs);
    if (outcome.failure) {
      log('Native generation action failed before provisioning', outcome.failure);
      throw Object.assign(new Error('Native generation action failed before provisioning'), {code:'ISIR_NATIVE_GENERATION_ACTION_FAILED'});
    }
    return outcome.response;
  } catch (error) {
    if (error?.code !== 'ISIR_NATIVE_WAIT_EXPIRED') throw error;
    const exchange = readExchange();
    log('Native provisioning at oracle expiry', {
      requestIssued: Boolean(exchange.request),
      state: exchange.response ? 'response' : exchange.failed ? 'loading-failed' : exchange.request ? 'pending' : 'not-issued',
      elapsedMs: now() - startedAtMs,
    });
    throw error;
  }
}

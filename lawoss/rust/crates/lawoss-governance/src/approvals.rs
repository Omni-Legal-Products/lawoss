//! Port of `apps/server/src/approvals.ts` `ApprovalService` on tokio.
//!
//! Requests are JSON objects (`Omit<ApprovalRequest, "id" | "createdAt">`); the service reads
//! `workspaceId`, `sessionID` and `nativeOnly` and adds `canRemember`, `id`, `createdAt`.
//! Remember keys are `sha256(JSON.stringify([version, workspaceId, sessionID, key]))` exactly as in
//! TypeScript (JSON quoting from `lawoss_core::jsonc::js_quote`, UTF-8 hashing).

use crate::remembered::{RememberedApprovalStore, StoreError};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{oneshot, Notify};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Manual,
    Auto,
}

#[derive(Debug, Clone)]
pub struct ApprovalConfig {
    pub mode: Mode,
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeDecision {
    pub actor_ref: String,
    pub decided_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalResult {
    pub id: String,
    pub allowed: bool,
    pub reason: Option<String>,
    pub native_decision: Option<NativeDecision>,
}

impl ApprovalResult {
    fn new(id: &str, allowed: bool, reason: Option<&str>) -> Self {
        ApprovalResult {
            id: id.into(),
            allowed,
            reason: reason.map(Into::into),
            native_decision: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    Allow,
    Deny,
    Always,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostReply {
    Allow,
    Deny,
}

/// `ApiError(503, "approval_storage_unavailable", …)` from `forgetRemembered`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub message: &'static str,
}

const REVOKE_FAILED: ApiError = ApiError {
    status: 503,
    code: "approval_storage_unavailable",
    message: "Remembered access could not be revoked in LegalWork's approval storage. Running operations have been stopped. Retry when storage is available.",
};

/// A minimal `AbortSignal`: once aborted it stays aborted and wakes every waiter.
#[derive(Clone, Default)]
pub struct AbortSignal(Arc<(AtomicBool, Notify)>);

impl AbortSignal {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn abort(&self) {
        if !self.0 .0.swap(true, Ordering::SeqCst) {
            self.0 .1.notify_waiters();
        }
    }
    pub fn aborted(&self) -> bool {
        self.0 .0.load(Ordering::SeqCst)
    }
    pub async fn wait(&self) {
        loop {
            let notified = self.0 .1.notified();
            if self.aborted() {
                return;
            }
            notified.await;
        }
    }
}

pub type HostFuture = Pin<Box<dyn Future<Output = Result<HostReply, ()>> + Send>>;
pub type HostHandler = Arc<dyn Fn(Map<String, Value>, AbortSignal) -> HostFuture + Send + Sync>;
pub type OnChange = Arc<dyn Fn() + Send + Sync>;

struct Pending {
    remember_hash: Option<String>,
    request: Map<String, Value>,
    tx: oneshot::Sender<ApprovalResult>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
    controller: AbortSignal,
}

#[derive(Default)]
struct Inner {
    pending: Vec<(String, Pending)>,
    disposed: bool,
    remembered: Vec<(String, String)>,
    failed_revocations: HashSet<Option<String>>,
}

pub struct ApprovalService {
    config: ApprovalConfig,
    inner: Mutex<Inner>,
    host: Option<HostHandler>,
    on_change: Option<OnChange>,
    store: Option<Arc<dyn RememberedApprovalStore>>,
}

/// `JSON.stringify(value)` for strings/undefined as used in the remember keys.
fn js_json(v: Option<&str>) -> String {
    match v {
        None => "null".into(),
        Some(s) => {
            let mut out = String::new();
            lawoss_core::jsonc::js_quote(&s.encode_utf16().collect::<Vec<_>>(), &mut out);
            out
        }
    }
}

fn sha_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `createHash("sha256").update(JSON.stringify([version, workspaceId, sessionID, key]))`.
pub fn chat_hash(version: &str, workspace_id: Option<&str>, session_id: &str, key: &str) -> String {
    sha_hex(&format!(
        "[{},{},{},{}]",
        js_json(Some(version)),
        js_json(workspace_id),
        js_json(Some(session_id)),
        js_json(Some(key))
    ))
}

/// `JSON.stringify(["project-approval-v1", workspaceId, rememberKey])`.
pub fn legacy_project_hash(workspace_id: Option<&str>, remember_key: Option<&str>) -> String {
    sha_hex(&format!(
        "[{},{},{}]",
        js_json(Some("project-approval-v1")),
        js_json(workspace_id),
        js_json(remember_key)
    ))
}

fn truthy_str(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

fn iso_now() -> String {
    let ms = now_ms() as i64;
    let (secs, milli) = (ms.div_euclid(1000), ms.rem_euclid(1000));
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil_from_days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

impl ApprovalService {
    pub fn new(
        config: ApprovalConfig,
        host: Option<HostHandler>,
        on_change: Option<OnChange>,
        store: Option<Arc<dyn RememberedApprovalStore>>,
    ) -> Arc<Self> {
        Arc::new(ApprovalService {
            config,
            inner: Mutex::new(Inner::default()),
            host,
            on_change,
            store,
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn changed(&self) {
        if let Some(f) = &self.on_change {
            f();
        }
    }

    /// `list()`: pending requests in insertion order.
    pub fn list(&self) -> Vec<Map<String, Value>> {
        self.lock()
            .pending
            .iter()
            .map(|(_, p)| p.request.clone())
            .collect()
    }

    /// `requestApproval(input, signal, forceManual, rememberKey, chatScope)`. `Err` mirrors a rejected
    /// promise (the remembered store threw in `has`).
    pub async fn request_approval(
        self: &Arc<Self>,
        input: Map<String, Value>,
        signal: Option<AbortSignal>,
        force_manual: bool,
        remember_key: Option<&str>,
        chat_scope: Option<(&str, &str)>,
    ) -> Result<ApprovalResult, StoreError> {
        let workspace_id = input
            .get("workspaceId")
            .and_then(Value::as_str)
            .map(str::to_string);
        if self.lock().disposed || signal.as_ref().is_some_and(AbortSignal::aborted) {
            return Ok(ApprovalResult::new("cancelled", false, Some("cancelled")));
        }
        let retry_scope = {
            let inner = self.lock();
            let scope = if inner.failed_revocations.contains(&None) {
                None
            } else {
                workspace_id.clone()
            };
            inner.failed_revocations.contains(&scope).then_some(scope)
        };
        if let Some(scope) = retry_scope {
            if self.forget_remembered(scope.as_deref()).is_err() {
                return Ok(ApprovalResult::new(
                    "unavailable",
                    false,
                    Some("approval_storage_unavailable"),
                ));
            }
        }
        let native_only = truthy(input.get("nativeOnly"));
        if self.config.mode == Mode::Auto && !force_manual && !native_only {
            return Ok(ApprovalResult::new("auto", true, None));
        }
        let ws = workspace_id.as_deref();
        let remember_key = remember_key.filter(|k| !k.is_empty());
        let session = truthy_str(input.get("sessionID"));
        let original_hash = match (remember_key, session) {
            (Some(k), Some(s)) => Some(chat_hash("chat-approval-v1", ws, s, k)),
            _ => None,
        };
        let remember_hash = match (&original_hash, chat_scope) {
            (Some(_), Some((sid, key))) => Some(chat_hash("chat-approval-v2", ws, sid, key)),
            _ => original_hash.clone(),
        };
        let legacy = remember_hash
            .as_ref()
            .map(|_| legacy_project_hash(ws, remember_key));
        if !native_only {
            for key in [&remember_hash, &original_hash, &legacy]
                .into_iter()
                .flatten()
            {
                let found = match &self.store {
                    // `store.has(input.workspaceId, key)`; a non-string workspaceId binds as text "".
                    Some(store) => store.has(ws.unwrap_or(""), key)?,
                    None => self.lock().remembered.iter().any(|(k, _)| k == key),
                };
                if found {
                    return Ok(ApprovalResult::new("remembered", true, None));
                }
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut request = input.clone();
        request.insert(
            "canRemember".into(),
            Value::Bool(!native_only && remember_hash.is_some()),
        );
        request.insert("id".into(), Value::String(id.clone()));
        request.insert("createdAt".into(), serde_json::json!(now_ms()));

        let controller = AbortSignal::new();
        let (tx, rx) = oneshot::channel();
        let mut tasks = Vec::new();
        {
            let me = Arc::downgrade(self);
            let (tid, ms) = (id.clone(), self.config.timeout_ms);
            tasks.push(tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(ms)).await;
                if let Some(me) = me.upgrade() {
                    me.settle(&tid, false, Some("timeout"), None);
                }
            }));
        }
        if let Some(sig) = signal.clone() {
            let me = Arc::downgrade(self);
            let tid = id.clone();
            tasks.push(tokio::spawn(async move {
                sig.wait().await;
                if let Some(me) = me.upgrade() {
                    me.settle(&tid, false, Some("cancelled"), None);
                }
            }));
        }
        self.lock().pending.push((
            id.clone(),
            Pending {
                remember_hash,
                request: request.clone(),
                tx,
                tasks,
                controller: controller.clone(),
            },
        ));
        self.changed();

        // Chat requests are answered in that chat's permission panel; the host handles the rest.
        if let Some(host) = self.host.clone() {
            if session.is_none() || native_only {
                let me = Arc::downgrade(self);
                let tid = id.clone();
                let ctl = controller.clone();
                tokio::spawn(async move {
                    tokio::task::yield_now().await;
                    if ctl.aborted() {
                        return;
                    }
                    let reply = host(request, ctl).await;
                    let Some(me) = me.upgrade() else { return };
                    match reply {
                        Ok(r) => {
                            let r = if r == HostReply::Allow {
                                Reply::Allow
                            } else {
                                Reply::Deny
                            };
                            if native_only {
                                me.respond_native(&tid, r);
                            } else {
                                me.respond(&tid, r);
                            }
                        }
                        Err(()) => {
                            me.settle(&tid, false, Some("host_unavailable"), None);
                        }
                    }
                });
            }
        }
        Ok(rx
            .await
            .unwrap_or_else(|_| ApprovalResult::new(&id, false, Some("cancelled"))))
    }

    fn pending_info(&self, id: &str) -> Option<(Option<String>, bool, bool, Option<String>)> {
        let inner = self.lock();
        inner.pending.iter().find(|(k, _)| k == id).map(|(_, p)| {
            (
                p.remember_hash.clone(),
                truthy(p.request.get("nativeOnly")),
                truthy(p.request.get("canRemember")),
                p.request
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            )
        })
    }

    pub fn respond(&self, id: &str, reply: Reply) -> Option<ApprovalResult> {
        let info = self.pending_info(id);
        if info.as_ref().is_some_and(|i| i.1) {
            return None;
        }
        if reply == Reply::Always {
            let (hash, _, can_remember, ws) = info?;
            let hash = hash.filter(|_| can_remember)?;
            if let Some(store) = &self.store {
                if store.remember(ws.as_deref().unwrap_or(""), &hash).is_err() {
                    return self.settle(id, false, Some("approval_storage_unavailable"), None);
                }
            }
            {
                let mut inner = self.lock();
                let entry = (hash.clone(), ws.clone().unwrap_or_default());
                if let Some(e) = inner.remembered.iter_mut().find(|(k, _)| *k == hash) {
                    *e = entry;
                } else {
                    inner.remembered.push(entry);
                }
            }
            let others: Vec<String> = self
                .lock()
                .pending
                .iter()
                .filter(|(k, p)| {
                    k != id
                        && p.remember_hash.as_deref() == Some(hash.as_str())
                        && p.request.get("workspaceId").and_then(Value::as_str) == ws.as_deref()
                })
                .map(|(k, _)| k.clone())
                .collect();
            for other in others {
                self.settle(&other, true, None, None);
            }
        }
        self.settle(
            id,
            reply != Reply::Deny,
            (reply == Reply::Deny).then_some("denied"),
            None,
        )
    }

    /// Only a verified host-token route or the private native dialog may call this.
    pub fn respond_native(&self, id: &str, reply: Reply) -> Option<ApprovalResult> {
        if !self.pending_info(id).is_some_and(|i| i.1) || reply == Reply::Always {
            return None;
        }
        self.settle(
            id,
            reply == Reply::Allow,
            (reply == Reply::Deny).then_some("denied"),
            Some(NativeDecision {
                actor_ref: "native-host".into(),
                decided_at: iso_now(),
            }),
        )
    }

    pub fn forget_remembered(&self, workspace_id: Option<&str>) -> Result<(), ApiError> {
        self.lock()
            .remembered
            .retain(|(_, w)| workspace_id.is_some_and(|id| w != id));
        if let Some(store) = &self.store {
            if store.forget(workspace_id).is_err() {
                self.lock()
                    .failed_revocations
                    .insert(workspace_id.map(str::to_string));
                return Err(REVOKE_FAILED);
            }
        }
        let mut inner = self.lock();
        match workspace_id {
            None => inner.failed_revocations.clear(),
            Some(w) => {
                inner.failed_revocations.remove(&Some(w.to_string()));
            }
        }
        Ok(())
    }

    pub fn dispose(&self) {
        let ids: Vec<String> = {
            let mut inner = self.lock();
            if inner.disposed {
                return;
            }
            inner.disposed = true;
            inner.remembered.clear();
            inner.pending.iter().map(|(k, _)| k.clone()).collect()
        };
        for id in ids {
            self.settle(&id, false, Some("cancelled"), None);
        }
        if let Some(store) = &self.store {
            store.close();
        }
    }

    fn settle(
        &self,
        id: &str,
        allowed: bool,
        reason: Option<&str>,
        native: Option<NativeDecision>,
    ) -> Option<ApprovalResult> {
        let pending = {
            let mut inner = self.lock();
            let pos = inner.pending.iter().position(|(k, _)| k == id)?;
            inner.pending.remove(pos).1
        };
        self.changed();
        for t in &pending.tasks {
            t.abort();
        }
        pending.controller.abort();
        let mut result = ApprovalResult::new(id, allowed, reason);
        result.native_decision = native;
        let _ = pending.tx.send(result.clone());
        Some(result)
    }
}

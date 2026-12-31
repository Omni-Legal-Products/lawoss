//! Parity driver for `ApprovalService`: one scenario per stdin line (see `parity/approvals.ts`).
use lawoss_governance::approvals::*;
use lawoss_governance::remembered::{RememberedApprovalStore, StoreError};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::io::BufRead;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct MemStore {
    rows: Mutex<BTreeSet<(String, String)>>,
    fail: AtomicBool,
    closed: AtomicBool,
}
impl MemStore {
    fn check(&self) -> Result<(), StoreError> {
        if self.fail.load(Ordering::SeqCst) || self.closed.load(Ordering::SeqCst) {
            return Err(StoreError("fail".into()));
        }
        Ok(())
    }
}
impl RememberedApprovalStore for MemStore {
    fn has(&self, w: &str, k: &str) -> Result<bool, StoreError> {
        self.check()?;
        Ok(self.rows.lock().unwrap().contains(&(w.into(), k.into())))
    }
    fn remember(&self, w: &str, k: &str) -> Result<(), StoreError> {
        self.check()?;
        self.rows.lock().unwrap().insert((w.into(), k.into()));
        Ok(())
    }
    fn forget(&self, w: Option<&str>) -> Result<(), StoreError> {
        self.check()?;
        self.rows
            .lock()
            .unwrap()
            .retain(|(x, _)| w.is_some_and(|w| w != x));
        Ok(())
    }
    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }
}

fn result_json(r: &ApprovalResult) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), json!(r.id));
    m.insert("allowed".into(), json!(r.allowed));
    if let Some(x) = &r.reason {
        m.insert("reason".into(), json!(x));
    }
    if let Some(n) = &r.native_decision {
        m.insert(
            "nativeDecision".into(),
            json!({ "actorRef": n.actor_ref, "decidedAt": n.decided_at }),
        );
    }
    Value::Object(m)
}

fn reply(v: &Value) -> Reply {
    match v.as_str() {
        Some("allow") => Reply::Allow,
        Some("always") => Reply::Always,
        _ => Reply::Deny,
    }
}

async fn run(sc: Value) -> Value {
    let cfg = &sc["config"];
    let config = ApprovalConfig {
        mode: if cfg["mode"] == "auto" {
            Mode::Auto
        } else {
            Mode::Manual
        },
        timeout_ms: cfg["timeoutMs"].as_u64().unwrap_or(60_000),
    };
    let host_kind = sc["host"].as_str().unwrap_or("none").to_string();
    let host: Option<HostHandler> = (host_kind != "none").then(|| {
        let k = host_kind.clone();
        Arc::new(
            move |_req: Map<String, Value>, sig: AbortSignal| -> HostFuture {
                let k = k.clone();
                Box::pin(async move {
                    match k.as_str() {
                        "allow" => Ok(HostReply::Allow),
                        "deny" => Ok(HostReply::Deny),
                        "throw" => Err(()),
                        _ => {
                            sig.wait().await;
                            Ok(HostReply::Deny)
                        }
                    }
                })
            },
        ) as HostHandler
    });
    let changes = Arc::new(AtomicUsize::new(0));
    let c2 = changes.clone();
    let store = Arc::new(MemStore::default());
    let use_store = sc["store"] == "mem";
    let sqlite_dir = sc["sqliteDir"].as_str().map(std::path::PathBuf::from);
    let sqlite = sqlite_dir
        .as_ref()
        .map(|d| Arc::new(lawoss_governance::remembered::SqliteStore::open(d).expect("sqlite")));
    let chosen: Option<Arc<dyn RememberedApprovalStore>> = match &sqlite {
        Some(s) => Some(s.clone() as Arc<dyn RememberedApprovalStore>),
        None => use_store.then(|| store.clone() as Arc<dyn RememberedApprovalStore>),
    };
    let svc = ApprovalService::new(
        config,
        host,
        Some(Arc::new(move || {
            c2.fetch_add(1, Ordering::SeqCst);
        })),
        chosen,
    );
    let results: Arc<Mutex<Vec<Value>>> = Arc::default();
    let mut signals: Vec<Option<AbortSignal>> = Vec::new();
    let mut ids: Vec<Option<String>> = Vec::new();
    let mut outputs = Vec::new();
    for step in sc["steps"].as_array().cloned().unwrap_or_default() {
        let n = step["n"].as_u64().unwrap_or(0) as usize;
        let id_of = |ids: &Vec<Option<String>>| {
            ids.get(n)
                .cloned()
                .flatten()
                .unwrap_or_else(|| "missing".into())
        };
        match step["op"].as_str().unwrap_or("") {
            "request" => {
                let k = ids.len();
                let sig = step["abortable"]
                    .as_bool()
                    .unwrap_or(false)
                    .then(AbortSignal::new);
                signals.push(sig.clone());
                results.lock().unwrap().push(json!("pending"));
                let before: BTreeSet<String> = svc
                    .list()
                    .iter()
                    .filter_map(|r| r["id"].as_str().map(String::from))
                    .collect();
                let (svc2, res2) = (svc.clone(), results.clone());
                let input = step["input"].as_object().cloned().unwrap_or_default();
                let key = step["key"].as_str().map(String::from);
                let chat = step["chat"].as_array().map(|a| {
                    (
                        a[0].as_str().unwrap_or("").to_string(),
                        a[1].as_str().unwrap_or("").to_string(),
                    )
                });
                let force = step["force"].as_bool().unwrap_or(false);
                tokio::spawn(async move {
                    let r = svc2
                        .request_approval(
                            input,
                            sig,
                            force,
                            key.as_deref(),
                            chat.as_ref().map(|(a, b)| (a.as_str(), b.as_str())),
                        )
                        .await;
                    res2.lock().unwrap()[k] = match r {
                        Ok(r) => result_json(&r),
                        Err(_) => json!("rejected"),
                    };
                });
                let mut new = None;
                for _ in 0..50 {
                    tokio::time::sleep(std::time::Duration::from_millis(2)).await;
                    new = svc
                        .list()
                        .iter()
                        .filter_map(|r| r["id"].as_str().map(String::from))
                        .find(|i| !before.contains(i));
                    if new.is_some() || results.lock().unwrap()[k] != json!("pending") {
                        break;
                    }
                }
                ids.push(new);
            }
            "abort" => {
                if let Some(Some(s)) = signals.get(n) {
                    s.abort();
                }
            }
            "respond" => outputs.push(
                svc.respond(&id_of(&ids), reply(&step["reply"]))
                    .map_or(Value::Null, |r| result_json(&r)),
            ),
            "respondNative" => outputs.push(
                svc.respond_native(&id_of(&ids), reply(&step["reply"]))
                    .map_or(Value::Null, |r| result_json(&r)),
            ),
            "forget" => outputs.push(match svc.forget_remembered(step["ws"].as_str()) {
                Ok(()) => json!("ok"),
                Err(e) => json!([e.status, e.code, e.message]),
            }),
            "storeFail" => store
                .fail
                .store(step["on"].as_bool().unwrap_or(false), Ordering::SeqCst),
            "dispose" => svc.dispose(),
            "list" => outputs.push(Value::Array(
                svc.list().into_iter().map(Value::Object).collect(),
            )),
            "wait" => {
                tokio::time::sleep(std::time::Duration::from_millis(
                    step["ms"].as_u64().unwrap_or(0),
                ))
                .await
            }
            _ => {}
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let tail = if cfg["timeoutMs"].as_u64().unwrap_or(60_000) < 60_000 {
        cfg["timeoutMs"].as_u64().unwrap_or(0) + 100
    } else {
        20
    };
    tokio::time::sleep(std::time::Duration::from_millis(tail)).await;
    let rows: Vec<Value> = match &sqlite_dir {
        // Read the real file through a second connection, as another process would.
        Some(d) => {
            let db = rusqlite::Connection::open(d.join("remembered-approvals.sqlite")).expect("db");
            let mut st = db
                .prepare("SELECT workspace_id, key_hash FROM remembered_approvals ORDER BY workspace_id, key_hash")
                .expect("sql");
            let listed: Vec<Value> = st
                .query_map([], |r| {
                    Ok(json!([r.get::<_, String>(0)?, r.get::<_, String>(1)?]))
                })
                .expect("query")
                .map(|x| x.expect("row"))
                .collect();
            listed
        }
        None => store
            .rows
            .lock()
            .unwrap()
            .iter()
            .map(|(w, k)| json!([w, k]))
            .collect(),
    };
    let results = results.lock().unwrap().clone();
    json!({ "ids": ids, "outputs": outputs, "results": results, "changes": changes.load(Ordering::SeqCst), "store": rows })
}

#[tokio::main]
async fn main() {
    let stdin = std::io::stdin();
    let mut handles = Vec::new();
    for line in stdin.lock().lines() {
        let line = line.expect("stdin");
        if line.trim().is_empty() {
            continue;
        }
        let sc: Value = serde_json::from_str(&line).expect("json");
        handles.push(tokio::spawn(run(sc)));
        // Bounded parallelism keeps timing stable.
        if handles.len() >= 64 {
            for h in handles.drain(..) {
                println!("{}", h.await.expect("join"));
            }
        }
    }
    for h in handles {
        println!("{}", h.await.expect("join"));
    }
}

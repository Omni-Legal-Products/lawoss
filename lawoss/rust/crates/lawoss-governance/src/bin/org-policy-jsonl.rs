//! Parity driver for `org_policy_state` (see `parity/org-policy-state.ts`): one scenario per line.
use lawoss_core::jsonc::{json_parse, json_stringify, JsValue};
use lawoss_governance::org_policy::Scope;
use lawoss_governance::org_policy_state::*;
use serde_json::{json, Value};
use std::io::BufRead;

struct H {
    conn: Value,
    token: Option<String>,
    policy: Value,
    secrets: Value,
    switch_conn: Option<Value>,
    row: Option<Row>,
    now: f64,
    log: Vec<Value>,
}

fn conn_of(v: &Value) -> Connection {
    let s = |k: &str| v[k].as_str().map(String::from);
    Connection {
        platform_token: s("platformToken"),
        org_id: s("orgId"),
        platform_url: s("platformURL"),
        data_access: v["dataAccess"].as_object().map(|d| {
            (
                d["url"].as_str().unwrap_or("").into(),
                d["token"].as_str().unwrap_or("").into(),
            )
        }),
    }
}

fn response(v: &Value) -> Result<(u16, Option<JsValue>), ()> {
    if v == "throw" || v.is_null() {
        return Err(());
    }
    let status = v["status"].as_u64().unwrap_or(500) as u16;
    if !(200..300).contains(&status) {
        return Ok((status, None));
    }
    Ok((status, json_parse(v["body"].as_str().unwrap_or(""))))
}

impl Host for H {
    async fn connection(&mut self) -> Connection {
        conn_of(&self.conn)
    }
    async fn fresh_token(&mut self) -> Option<String> {
        self.token.clone()
    }
    async fn fetch(&mut self, url: &str, etag: Option<&str>) -> Result<(u16, Option<JsValue>), ()> {
        self.log.push(json!({ "fetch": url, "etag": etag }));
        if url.ends_with("/secrets") {
            response(&self.secrets.clone())
        } else {
            if let Some(c) = self.switch_conn.take() {
                self.conn = c;
            }
            response(&self.policy.clone())
        }
    }
    fn read_row(&mut self) -> Option<Row> {
        self.row.clone()
    }
    fn write_row(&mut self, row: Row) {
        self.row = Some(row);
    }
    fn now(&self) -> f64 {
        self.now
    }
    fn notify(&mut self, scopes: &[Scope]) {
        self.log
            .push(json!({ "notify": scopes.iter().map(|s| s.as_str()).collect::<Vec<_>>() }));
    }
    fn back_office_policy_changed(&mut self) {
        self.log.push(json!("backOffice"));
    }
}

fn err(r: Result<(), ApiError>) -> Value {
    match r {
        Ok(()) => json!("ok"),
        Err(e) => {
            json!({ "status": e.status, "code": e.code, "message": e.message, "details": e.details })
        }
    }
}

fn row_json(r: &Option<Row>) -> Value {
    r.as_ref().map_or(Value::Null, |r| {
        json!([
            r.snapshot_json,
            r.released_json,
            r.restored_json,
            r.updated_at
        ])
    })
}

async fn run(sc: Value) -> Value {
    let row = sc["row"].as_array().map(|a| Row {
        snapshot_json: a[0].as_str().map(String::from),
        released_json: a[1].as_str().map(String::from),
        restored_json: a[2].as_str().map(String::from),
        updated_at: 0.0,
    });
    let mut h = H {
        conn: Value::Null,
        token: None,
        policy: Value::Null,
        secrets: Value::Null,
        switch_conn: None,
        row,
        now: sc["now"].as_f64().unwrap_or(0.0),
        log: vec![],
    };
    let mut rt = OrgPolicyRuntime::new();
    let mut out = Vec::new();
    for st in sc["steps"].as_array().cloned().unwrap_or_default() {
        let key = st["key"].as_str().unwrap_or("").to_string();
        match st["op"].as_str().unwrap_or("") {
            "conn" => h.conn = st["conn"].clone(),
            "token" => h.token = st["value"].as_str().map(String::from),
            "respond" => {
                h.policy = st["policy"].clone();
                h.secrets = st["secrets"].clone();
                h.switch_conn = st.get("switchConn").cloned();
            }
            "sync" => rt.sync_once(&mut h).await,
            "restart" => rt = OrgPolicyRuntime::new(),
            "release" => out.push(err(rt.release(&mut h, &key).await)),
            "applied" => out.push(
                rt.applied(&mut h, &key)
                    .await
                    .map_or(json!(null), |e| json!(json_stringify(&JsValue::Object(e)))),
            ),
            "view" => out.push(json!(json_stringify(&rt.view(&mut h).await))),
            "state" => out.push(json!(rt.read_state(&mut h).await.as_str())),
            "unmanaged" => out.push(err(rt.require_unmanaged(&mut h, &key).await)),
            "allows" => out.push(err(rt.require_allows(&mut h, &key).await)),
            "tools" => {
                let tools: Vec<String> = st["tools"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|t| t.as_str().map(String::from))
                    .collect();
                out.push(err(rt.require_tools_unmanaged(&mut h, &tools).await));
            }
            "secret" => out.push(json!(
                rt.secret(&mut h, st["ref"].as_str().unwrap_or("")).await
            )),
            _ => {}
        }
    }
    json!({ "out": out, "log": h.log, "row": row_json(&h.row) })
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    for line in std::io::stdin().lock().lines() {
        let line = line.expect("stdin");
        if line.trim().is_empty() {
            continue;
        }
        println!("{}", run(serde_json::from_str(&line).expect("json")).await);
    }
}

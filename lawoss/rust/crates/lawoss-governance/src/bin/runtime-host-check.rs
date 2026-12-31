//! `runtime-host-check <runtime.sqlite> [key…]`: org-policy state, view and applied values read
//! through the real `RuntimeHost` (parity/org-policy-runtime.ts).
use lawoss_core::jsonc::{json_stringify, JsValue};
use lawoss_governance::org_policy_state::OrgPolicyRuntime;
use lawoss_governance::runtime_host::RuntimeHost;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("runtime.sqlite path");
    let keys: Vec<String> = args.collect();
    let Some(mut host) = RuntimeHost::open(std::path::Path::new(&path), false) else {
        println!("{{\"defer\":true}}");
        return;
    };
    let mut runtime = OrgPolicyRuntime::new();
    let state = runtime.read_state(&mut host).await;
    let view = runtime.view(&mut host).await;
    let mut applied = Vec::new();
    for key in &keys {
        let v = runtime.applied(&mut host, key).await;
        applied.push(format!(
            "{}:{}",
            serde_json::to_string(key).unwrap(),
            v.map_or("null".into(), |o| json_stringify(&JsValue::Object(o)))
        ));
    }
    println!(
        "{{\"state\":\"{}\",\"view\":{},\"applied\":{{{}}},\"writes\":{},\"readFailed\":{}}}",
        state.as_str(),
        json_stringify(&view),
        applied.join(","),
        host.pending_writes.len(),
        host.read_failed
    );
}

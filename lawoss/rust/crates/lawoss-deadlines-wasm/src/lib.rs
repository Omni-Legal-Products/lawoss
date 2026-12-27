//! JSON-in/JSON-out ABI for hosts without wasm-bindgen (Node, Bun, browsers).
//!
//! Host protocol:
//! 1. `ptr = lawoss_alloc(len)`, write UTF-8 JSON input to memory at `ptr`.
//! 2. `out = lawoss_calculate_deadline(ptr, len)` (consumes the input buffer).
//! 3. Read a little-endian `u32` length at `out`, then that many bytes of JSON at `out + 4`.
//! 4. `lawoss_free(out, 4 + length)`.
//!
//! Output: `{"ok": DeadlineResult}` or `{"error": {"kind", "status", "code", "message"}}`, where
//! `status`/`code` mirror the TS `ApiError` thrown by `deadline-rules.ts`.
#![allow(unsafe_code)] // The ABI boundary needs raw pointers; nothing else in this crate does.

use lawoss_deadlines::{calculate_deadline_json, DeadlineError, DEADLINE_RULE_VERSION};
use serde_json::{json, Value};

/// Pure entry point (also used by native tests).
pub fn calculate(input: &[u8]) -> Value {
    let parsed: Value = match serde_json::from_slice(input) {
        Ok(v) => v,
        Err(e) => {
            return json!({ "error": { "kind": "invalid", "status": 400, "code": "invalid_input", "message": e.to_string() } })
        }
    };
    match calculate_deadline_json(&parsed) {
        Ok(result) => json!({ "ok": result }),
        Err(DeadlineError::InvalidInput(m)) => {
            json!({ "error": { "kind": "invalid", "status": 400, "code": "invalid_input", "message": m } })
        }
        Err(DeadlineError::Refused { code, message }) => {
            json!({ "error": { "kind": "refused", "status": 422, "code": code, "message": message } })
        }
        Err(DeadlineError::Date(e)) => {
            let code = match e {
                lawoss_dates::DateError::InvalidDate => "invalid_calendar_date",
                lawoss_dates::DateError::InvalidZone => "invalid_calendar_zone",
                lawoss_dates::DateError::AmbiguousTime => "ambiguous_calendar_time",
            };
            json!({ "error": { "kind": "date", "status": 400, "code": code, "message": e.to_string() } })
        }
    }
}

#[no_mangle]
pub extern "C" fn lawoss_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr`/`len` must come from `lawoss_alloc` (or a previous output) and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn lawoss_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

/// # Safety
/// `ptr` must point to `len` initialised bytes allocated with `lawoss_alloc(len)`.
#[no_mangle]
pub unsafe extern "C" fn lawoss_calculate_deadline(ptr: *mut u8, len: usize) -> *mut u8 {
    respond(ptr, len, calculate)
}

/// CZ/SK (`lawoss/deadlines/compute.ts`): input `{"input", "catalogue"}` → `{"ok": {"id"}}` or
/// `{"uncertainty": …}` (same refusal as TS `selectRule`). Never decides legal validity itself:
/// the catalogue comes from the host, already checksum-verified there.
pub fn czsk_select(input: &[u8]) -> Value {
    let Ok(v) = serde_json::from_slice::<Value>(input) else {
        return json!({ "error": "invalid_input" });
    };
    let Some(catalogue) = v["catalogue"].as_array() else {
        return json!({ "error": "invalid_input" });
    };
    match lawoss_deadlines_czsk::select_rule(&v["input"], catalogue) {
        Ok(rule) => json!({ "ok": { "id": rule["id"] } }),
        Err(u) => json!({ "uncertainty": u }),
    }
}

/// CZ/SK calculation: input `{"input", "rule", "holidays"}` → `{"ok": Calculation}`.
pub fn czsk_calculate(input: &[u8]) -> Value {
    match serde_json::from_slice::<Value>(input) {
        Ok(v) => {
            json!({ "ok": lawoss_deadlines_czsk::calculate(&v["input"], &v["rule"], &v["holidays"]) })
        }
        Err(_) => json!({ "error": "invalid_input" }),
    }
}

/// # Safety
/// See `lawoss_calculate_deadline`.
#[no_mangle]
pub unsafe extern "C" fn lawoss_czsk_select(ptr: *mut u8, len: usize) -> *mut u8 {
    respond(ptr, len, czsk_select)
}

/// # Safety
/// See `lawoss_calculate_deadline`.
#[no_mangle]
pub unsafe extern "C" fn lawoss_czsk_calculate(ptr: *mut u8, len: usize) -> *mut u8 {
    respond(ptr, len, czsk_calculate)
}

unsafe fn respond(ptr: *mut u8, len: usize, f: fn(&[u8]) -> Value) -> *mut u8 {
    let input = Vec::from_raw_parts(ptr, len, len.max(1));
    let body = serde_json::to_vec(&f(&input)).expect("serializable outcome");
    let mut out = Vec::with_capacity(4 + body.len());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    let p = out.as_mut_ptr();
    std::mem::forget(out);
    p
}

/// Rule version compiled into this module, for the host's consistency check.
#[no_mangle]
pub extern "C" fn lawoss_rule_version_major() -> u32 {
    DEADLINE_RULE_VERSION
        .split('.')
        .next()
        .and_then(|y| y.parse().ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn outcome_shapes() {
        let ok = super::calculate(br#"{"rule":"de-zpo-period","region":"NW","duration":1,"unit":"months","triggerDate":"2026-01-31","source":"t"}"#);
        assert_eq!(ok["ok"]["deadlineDay"], "2026-03-02");
        let refused =
            super::calculate(br#"{"rule":"de-ao-122","triggerDate":"2026-01-01","source":"t"}"#);
        assert_eq!(refused["error"]["status"], 422);
        assert_eq!(refused["error"]["code"], "unsupported_rule");
        assert_eq!(super::calculate(b"{")["error"]["status"], 400);
    }
}

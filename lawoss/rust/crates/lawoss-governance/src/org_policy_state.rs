//! The firm's policy on this computer (WP 1.4), ported from `apps/server/src/org-policy.ts`:
//! the stored row (`org_policy` in runtime.sqlite), `active`/`lapsed`/`none`, applied entries and
//! locks, the member's release, the app view, changed scopes and the platform pull with its ETags
//! and secrets. Everything outside — the Eigenweltu connection, token refresh, HTTP, the DB row,
//! the clock and change notification — is the [`Host`].

use crate::org_policy::{definition, definitions, parse_entries, s16, secret_ref_ok, Scope};
use lawoss_core::jsonc::{js_number_to_string, json_parse, json_stringify, JsObject, JsValue};
use serde_json::json;

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
fn jstr(s: &str) -> JsValue {
    JsValue::String(u(s))
}
fn obj(pairs: Vec<(&str, JsValue)>) -> JsValue {
    let mut o = JsObject::default();
    for (k, v) in pairs {
        o.set(u(k), v);
    }
    JsValue::Object(o)
}
fn truthy_str(v: &Option<String>) -> bool {
    v.as_deref().is_some_and(|s| !s.is_empty())
}

#[derive(Debug, Clone, Default)]
pub struct Connection {
    pub platform_token: Option<String>,
    pub org_id: Option<String>,
    pub platform_url: Option<String>,
    /// `dataAccess: { url, token }`.
    pub data_access: Option<(String, String)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub snapshot_json: Option<String>,
    pub released_json: Option<String>,
    pub restored_json: Option<String>,
    pub updated_at: f64,
}

/// What the server does around the policy; async so the real server can use HTTP and SQLite.
#[allow(async_fn_in_trait)]
pub trait Host {
    async fn connection(&mut self) -> Connection;
    /// `ensureFreshPlatformToken(config).catch(() => null)`.
    async fn fresh_token(&mut self) -> Option<String>;
    /// `fetchJson`: `Err` when the request throws; a non-2xx status has no body.
    async fn fetch(&mut self, url: &str, etag: Option<&str>) -> Result<(u16, Option<JsValue>), ()>;
    fn read_row(&mut self) -> Option<Row>;
    fn write_row(&mut self, row: Row);
    fn now(&self) -> f64;
    /// `notify(config, scopes)`: `announceSyncChange` + change handlers (only with scopes).
    fn notify(&mut self, scopes: &[Scope]);
    /// `existingBackOfficeStore(config)?.applyCachedPolicy()`.
    fn back_office_policy_changed(&mut self);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    None,
    Active,
    Lapsed,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::None => "none",
            State::Active => "active",
            State::Lapsed => "lapsed",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Restored {
    pub at: f64,
    pub count: f64,
    /// Object identity of the TypeScript value (`next.restored !== before?.restored`).
    id: u64,
}

#[derive(Debug, Clone)]
pub struct Stored {
    /// `{ schemaVersion, orgId, orgName, revision, role, updatedAt, entries }` with parsed entries.
    pub snapshot: JsObject,
    /// Insertion-ordered set of released keys.
    pub released: Vec<String>,
    pub restored: Option<Restored>,
}

impl Stored {
    fn s(&self, k: &str) -> Option<String> {
        match self.snapshot.get_str(k) {
            Some(JsValue::String(s)) => Some(s16(s)),
            _ => None,
        }
    }
    pub fn org_id(&self) -> String {
        self.s("orgId").unwrap_or_default()
    }
    pub fn org_name(&self) -> String {
        self.s("orgName").unwrap_or_default()
    }
    fn revision(&self) -> f64 {
        match self.snapshot.get_str("revision") {
            Some(JsValue::Number(n)) => *n,
            _ => 0.0,
        }
    }
    pub fn entries(&self) -> JsObject {
        match self.snapshot.get_str("entries") {
            Some(JsValue::Object(o)) => o.clone(),
            _ => JsObject::default(),
        }
    }
    fn entry(&self, key: &str) -> Option<JsObject> {
        match self.entries().get_str(key) {
            Some(JsValue::Object(e)) => Some(e.clone()),
            _ => None,
        }
    }
    fn released_has(&self, key: &str) -> bool {
        self.released.iter().any(|k| k == key)
    }
}

fn mode_of(e: &JsObject) -> String {
    match e.get_str("mode") {
        Some(JsValue::String(m)) => s16(m),
        _ => String::new(),
    }
}

#[derive(Debug, Clone)]
struct Secrets {
    org_id: String,
    revision: f64,
    values: JsObject,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub details: serde_json::Value,
}

fn safe_int(v: Option<&JsValue>) -> Option<f64> {
    match v {
        Some(JsValue::Number(n))
            if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 && *n >= 0.0 =>
        {
            Some(*n)
        }
        _ => None,
    }
}

/// `OrgPolicySnapshotSchema.safeParse` + `{ ...data, entries: parseOrgPolicyEntries(data.entries) }`.
pub fn parse_snapshot(v: &JsValue) -> Option<JsObject> {
    let JsValue::Object(o) = v else { return None };
    if !matches!(o.get_str("schemaVersion"), Some(JsValue::Number(n)) if *n == 1.0) {
        return None;
    }
    let org_id = match o.get_str("orgId") {
        Some(JsValue::String(s)) if !s.is_empty() => s.clone(),
        _ => return None,
    };
    let org_name = match o.get_str("orgName") {
        Some(JsValue::String(s)) => s.clone(),
        _ => return None,
    };
    let revision = safe_int(o.get_str("revision"))?;
    let role = match o.get_str("role") {
        Some(JsValue::String(s)) if *s == u("admin") || *s == u("member") => s.clone(),
        _ => return None,
    };
    let updated_at = match o.get_str("updatedAt") {
        Some(JsValue::String(s)) => JsValue::String(s.clone()),
        Some(JsValue::Null) => JsValue::Null,
        _ => return None,
    };
    let entries = parse_entries(o.get_str("entries").unwrap_or(&JsValue::Null));
    let JsValue::Object(out) = obj(vec![
        ("schemaVersion", JsValue::Number(1.0)),
        ("orgId", JsValue::String(org_id)),
        ("orgName", JsValue::String(org_name)),
        ("revision", JsValue::Number(revision)),
        ("role", JsValue::String(role)),
        ("updatedAt", updated_at),
        ("entries", JsValue::Object(entries)),
    ]) else {
        unreachable!()
    };
    Some(out)
}

/// `OrgPolicySecretsSchema.safeParse(body)` → `secrets` (in input order).
fn parse_secrets(v: &JsValue) -> Option<(f64, JsObject)> {
    let JsValue::Object(o) = v else { return None };
    if !matches!(o.get_str("schemaVersion"), Some(JsValue::Number(n)) if *n == 1.0) {
        return None;
    }
    let revision = safe_int(o.get_str("revision"))?;
    let Some(JsValue::Object(s)) = o.get_str("secrets") else {
        return None;
    };
    let mut out = JsObject::default();
    for (k, v) in s.entries() {
        if k == u("__proto__").as_slice() {
            continue;
        }
        if !secret_ref_ok(k) {
            return None;
        }
        match v {
            JsValue::String(x) if !x.is_empty() && x.len() <= 64 * 1024 => {
                out.set(k.to_vec(), v.clone())
            }
            _ => return None,
        }
    }
    Some((revision, out))
}

fn entry_json(e: Option<&JsObject>) -> String {
    e.map_or_else(
        || "undefined".into(),
        |e| json_stringify(&JsValue::Object(e.clone())),
    )
}

pub struct OrgPolicyRuntime {
    /// `undefined` (not read yet) / `null` / stored.
    cached: Option<Option<Stored>>,
    secrets: Option<Secrets>,
    last_state: Option<State>,
    next_restored_id: u64,
}

impl Default for OrgPolicyRuntime {
    fn default() -> Self {
        OrgPolicyRuntime {
            cached: None,
            secrets: None,
            last_state: None,
            next_restored_id: 1,
        }
    }
}

impl OrgPolicyRuntime {
    pub fn new() -> Self {
        Self::default()
    }

    fn restored(&mut self, at: f64, count: f64) -> Restored {
        self.next_restored_id += 1;
        Restored {
            at,
            count,
            id: self.next_restored_id,
        }
    }

    /// `readStored`.
    pub fn read_stored(&mut self, host: &mut impl Host) -> Option<Stored> {
        if let Some(c) = &self.cached {
            return c.clone();
        }
        let row = host.read_row();
        let parse = |t: Option<&String>| t.and_then(|t| json_parse(t)).unwrap_or(JsValue::Null);
        let snapshot = row
            .as_ref()
            .and_then(|r| parse_snapshot(&parse(r.snapshot_json.as_ref())));
        let stored = snapshot.map(|snapshot| {
            let mut released: Vec<String> = Vec::new();
            if let Some(JsValue::Array(a)) = row.as_ref().map(|r| parse(r.released_json.as_ref())) {
                for k in a {
                    if let JsValue::String(k) = k {
                        let k = s16(&k);
                        if definition(&k).is_some() && !released.contains(&k) {
                            released.push(k);
                        }
                    }
                }
            }
            let restored = match row.as_ref().map(|r| parse(r.restored_json.as_ref())) {
                Some(JsValue::Object(o)) => match (o.get_str("at"), o.get_str("count")) {
                    (Some(JsValue::Number(at)), Some(JsValue::Number(count))) => {
                        Some((*at, *count))
                    }
                    _ => None,
                },
                _ => None,
            };
            (snapshot, released, restored)
        });
        let stored = stored.map(|(snapshot, released, restored)| Stored {
            snapshot,
            released,
            restored: restored.map(|(a, c)| self.restored(a, c)),
        });
        self.cached = Some(stored.clone());
        stored
    }

    /// `writeStored`.
    fn write_stored(&mut self, host: &mut impl Host, stored: Stored) {
        let released = JsValue::Array(stored.released.iter().map(|k| jstr(k)).collect());
        let restored = stored.restored.as_ref().map(|r| {
            json_stringify(&obj(vec![
                ("at", JsValue::Number(r.at)),
                ("count", JsValue::Number(r.count)),
            ]))
        });
        host.write_row(Row {
            snapshot_json: Some(json_stringify(&JsValue::Object(stored.snapshot.clone()))),
            released_json: Some(json_stringify(&released)),
            restored_json: restored,
            updated_at: host.now(),
        });
        self.cached = Some(Some(stored));
    }

    /// `connectedOrg`: `(orgId, platformURL)`.
    async fn connected_org(host: &mut impl Host) -> Option<(String, String)> {
        let c = host.connection().await;
        (truthy_str(&c.platform_token) && truthy_str(&c.org_id) && truthy_str(&c.platform_url))
            .then(|| {
                (
                    c.org_id.unwrap_or_default(),
                    c.platform_url.unwrap_or_default(),
                )
            })
    }

    fn state_of(stored: Option<&Stored>, org: Option<&(String, String)>) -> State {
        match stored {
            None => State::None,
            Some(s) if s.entries().is_empty() => State::None,
            Some(s) => {
                if org.is_some_and(|(id, _)| *id == s.org_id()) {
                    State::Active
                } else {
                    State::Lapsed
                }
            }
        }
    }

    pub async fn read_state(&mut self, host: &mut impl Host) -> State {
        let stored = self.read_stored(host);
        let org = Self::connected_org(host).await;
        Self::state_of(stored.as_ref(), org.as_ref())
    }

    /// `appliedOrgPolicy(config, key)`: `{ mode, value, locked }`.
    pub async fn applied(&mut self, host: &mut impl Host, key: &str) -> Option<JsObject> {
        let stored = self.read_stored(host)?;
        let entry = stored.entry(key)?;
        if stored.released_has(key) {
            return None;
        }
        let state = Self::state_of(Some(&stored), Self::connected_org(host).await.as_ref());
        let locked = state == State::Active && mode_of(&entry) == "enforced";
        let mut out = entry;
        out.set(u("locked"), JsValue::Bool(locked));
        Some(out)
    }

    fn org_label(stored: Option<&Stored>, fallback: &str) -> String {
        stored
            .map(Stored::org_name)
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| fallback.to_string())
    }

    /// `requireOrgPolicyUnmanaged`.
    pub async fn require_unmanaged(
        &mut self,
        host: &mut impl Host,
        key: &str,
    ) -> Result<(), ApiError> {
        if self.applied(host, key).await.is_none() {
            return Ok(());
        }
        let stored = self.read_stored(host);
        Err(ApiError {
            status: 403,
            code: "org_policy_managed",
            message: format!(
                "This setting is managed by {}.",
                Self::org_label(stored.as_ref(), "your organization")
            ),
            details: json!({ "key": key }),
        })
    }

    /// `requireOrgPolicyToolsUnmanaged`.
    pub async fn require_tools_unmanaged(
        &mut self,
        host: &mut impl Host,
        tools: &[String],
    ) -> Result<(), ApiError> {
        let managed: Vec<String> = match self
            .applied(host, "tools.permissions")
            .await
            .and_then(|e| e.get_str("value").cloned())
        {
            Some(JsValue::Object(o)) => o.entries().into_iter().map(|(k, _)| s16(k)).collect(),
            _ => vec![],
        };
        if tools.iter().any(|t| managed.contains(t)) {
            return self.require_unmanaged(host, "tools.permissions").await;
        }
        Ok(())
    }

    /// `requireOrgPolicyAllows`.
    pub async fn require_allows(
        &mut self,
        host: &mut impl Host,
        key: &str,
    ) -> Result<(), ApiError> {
        let entry = self.applied(host, key).await;
        if entry.as_ref().and_then(|e| e.get_str("value")) != Some(&JsValue::Bool(false)) {
            return Ok(());
        }
        let stored = self.read_stored(host);
        Err(ApiError {
            status: 403,
            code: "org_policy_disallowed",
            message: format!(
                "{} does not allow this.",
                Self::org_label(stored.as_ref(), "Your organization")
            ),
            details: json!({ "key": key }),
        })
    }

    /// `releaseOrgPolicyKey`.
    pub async fn release(&mut self, host: &mut impl Host, key: &str) -> Result<(), ApiError> {
        let Some(stored) = self.read_stored(host) else {
            return Ok(());
        };
        let Some(entry) = stored.entry(key) else {
            return Ok(());
        };
        if stored.released_has(key) {
            return Ok(());
        }
        if mode_of(&entry) == "enforced"
            && Self::state_of(Some(&stored), Self::connected_org(host).await.as_ref())
                == State::Active
        {
            return Err(ApiError {
                status: 403,
                code: "org_policy_locked",
                message: format!(
                    "This setting is enforced by {}.",
                    Self::org_label(Some(&stored), "your organization")
                ),
                details: json!({ "key": key }),
            });
        }
        let mut next = stored;
        next.released.push(key.to_string());
        self.write_stored(host, next);
        if let Some(d) = definition(key) {
            host.notify(&[d.scope]);
        }
        Ok(())
    }

    /// `orgPolicySecret`.
    pub async fn secret(&mut self, host: &mut impl Host, reference: &str) -> Option<String> {
        let secrets = self.secrets.clone();
        let stored = self.read_stored(host);
        let (secrets, stored) = (secrets?, stored?);
        if secrets.org_id != stored.org_id()
            || Self::state_of(Some(&stored), Self::connected_org(host).await.as_ref())
                != State::Active
        {
            return None;
        }
        match secrets.values.get_str(reference) {
            Some(JsValue::String(s)) => Some(s16(s)),
            _ => None,
        }
    }

    /// `readOrgPolicyView`.
    pub async fn view(&mut self, host: &mut impl Host) -> JsValue {
        let stored = self.read_stored(host);
        let connection = host.connection().await;
        let state = Self::state_of(stored.as_ref(), Self::connected_org(host).await.as_ref());
        let platform_url = connection.platform_url.map_or(JsValue::Null, |s| jstr(&s));
        let Some(stored) = stored else {
            return obj(vec![
                ("state", jstr(state.as_str())),
                ("orgId", JsValue::Null),
                ("orgName", JsValue::Null),
                ("role", JsValue::Null),
                ("revision", JsValue::Number(0.0)),
                ("platformURL", platform_url),
                ("entries", JsValue::Object(JsObject::default())),
                ("restored", JsValue::Null),
            ]);
        };
        let mut entries = JsObject::default();
        for d in definitions() {
            let Some(mut e) = stored.entry(d.key) else {
                continue;
            };
            let released = stored.released_has(d.key);
            e.set(
                u("locked"),
                JsValue::Bool(state == State::Active && mode_of(&e) == "enforced" && !released),
            );
            e.set(u("released"), JsValue::Bool(released));
            entries.set(u(d.key), JsValue::Object(e));
        }
        let get = |k: &str| stored.snapshot.get_str(k).cloned().unwrap_or(JsValue::Null);
        obj(vec![
            ("state", jstr(state.as_str())),
            ("orgId", get("orgId")),
            ("orgName", get("orgName")),
            (
                "role",
                if state == State::Active {
                    get("role")
                } else {
                    JsValue::Null
                },
            ),
            ("revision", get("revision")),
            ("platformURL", platform_url),
            ("entries", JsValue::Object(entries)),
            (
                "restored",
                stored.restored.as_ref().map_or(JsValue::Null, |r| {
                    obj(vec![
                        ("at", JsValue::Number(r.at)),
                        ("count", JsValue::Number(r.count)),
                    ])
                }),
            ),
        ])
    }

    /// `changedScopes`, in `ORG_POLICY_KEYS` order.
    fn changed_scopes(
        before: Option<&Stored>,
        before_state: Option<State>,
        after: Option<&Stored>,
        after_state: State,
    ) -> Vec<Scope> {
        let mut scopes = Vec::new();
        let applied = |s: Option<&Stored>, key: &str| {
            s.filter(|s| !s.released_has(key))
                .and_then(|s| s.entry(key))
        };
        for d in definitions() {
            let (old, next) = (applied(before, d.key), applied(after, d.key));
            let enforced =
                |e: &Option<JsObject>| e.as_ref().is_some_and(|e| mode_of(e) == "enforced");
            let lock_changed = (before_state == Some(State::Active))
                != (after_state == State::Active)
                && (enforced(&old) || enforced(&next));
            if (lock_changed || entry_json(old.as_ref()) != entry_json(next.as_ref()))
                && !scopes.contains(&d.scope)
            {
                scopes.push(d.scope);
            }
        }
        scopes
    }

    fn back_office(entries: Option<JsObject>) -> String {
        let reparsed = parse_entries(&JsValue::Object(entries.unwrap_or_default()));
        match reparsed.get_str("backOffice.sync") {
            Some(v) => json_stringify(v),
            None => "undefined".into(),
        }
    }

    /// `syncOnce`.
    pub async fn sync_once(&mut self, host: &mut impl Host) {
        let before = self.read_stored(host);
        let before_secrets = self
            .secrets
            .as_ref()
            .map(|s| json_stringify(&JsValue::Object(s.values.clone())));
        let mut after = before.clone();
        if Self::connected_org(host).await.is_some() {
            let token = host.fresh_token().await;
            let org = Self::connected_org(host).await;
            let data_access = host.connection().await.data_access;
            if let (Some(token), Some(org)) = (token, org) {
                let (target, token) = match data_access {
                    Some((url, t)) => ((org.0.clone(), url), t),
                    None => (org, token),
                };
                after = self.pull(host, target, &token, before.clone()).await;
            }
        }
        let after_state = Self::state_of(after.as_ref(), Self::connected_org(host).await.as_ref());
        if self.secrets.as_ref().is_some_and(|s| {
            after_state != State::Active
                || Some(s.org_id.clone()) != after.as_ref().map(Stored::org_id)
        }) {
            self.secrets = None;
        }
        let mut scopes = Self::changed_scopes(
            before.as_ref(),
            self.last_state,
            after.as_ref(),
            after_state,
        );
        let add = |scopes: &mut Vec<Scope>, s: Scope| {
            if !scopes.contains(&s) {
                scopes.push(s);
            }
        };
        let empty = "{}".to_string();
        let after_secrets = self
            .secrets
            .as_ref()
            .map(|s| json_stringify(&JsValue::Object(s.values.clone())));
        if before_secrets.unwrap_or_else(|| empty.clone()) != after_secrets.unwrap_or(empty) {
            add(&mut scopes, Scope::Engine);
            add(&mut scopes, Scope::Server);
        }
        if self.last_state.is_some_and(|s| s != after_state) {
            add(&mut scopes, Scope::App);
        }
        self.last_state = Some(after_state);
        if Self::back_office(before.as_ref().map(Stored::entries))
            != Self::back_office(after.as_ref().map(Stored::entries))
        {
            host.back_office_policy_changed();
        }
        if !scopes.is_empty() {
            host.notify(&scopes);
        }
    }

    /// `pull`.
    async fn pull(
        &mut self,
        host: &mut impl Host,
        org: (String, String),
        token: &str,
        before: Option<Stored>,
    ) -> Option<Stored> {
        let _ = token;
        let base = org.1.trim_end_matches('/').to_string();
        let same_org = before.as_ref().is_some_and(|b| b.org_id() == org.0);
        let etag = before.as_ref().map(|b| {
            let rev = js_number_to_string(b.revision());
            let mut tags = vec![format!("\"{rev}\"")];
            let reparsed = parse_entries(&JsValue::Object(b.entries()));
            if let Some(JsValue::Object(e)) = reparsed.get_str("backOffice.sync") {
                let enabled = matches!(
                    e.get_str("value").and_then(|v| match v {
                        JsValue::Object(o) => o.get_str("enabled").cloned(),
                        _ => None,
                    }),
                    Some(JsValue::Bool(true))
                );
                tags.push(format!("\"bo.{rev}.{}\"", u8::from(enabled)));
            }
            tags.join(", ")
        });
        let Ok((status, body)) = host
            .fetch(
                &format!("{base}/api/desktop/policy"),
                etag.as_deref().filter(|_| same_org),
            )
            .await
        else {
            return before;
        };
        let snapshot = if status == 200 {
            match body.as_ref().and_then(parse_snapshot) {
                Some(s) if s.get_str("orgId") == Some(&JsValue::String(u(&org.0))) => Some(s),
                _ => return before,
            }
        } else if status != 304 || !same_org {
            return before;
        } else {
            before.as_ref().map(|b| b.snapshot.clone())
        };
        let Some(snapshot) = snapshot else {
            return before;
        };
        let entries = match snapshot.get_str("entries") {
            Some(JsValue::Object(o)) => o.clone(),
            _ => JsObject::default(),
        };
        let mut released = Vec::new();
        let mut restored_count = 0.0;
        if same_org {
            for key in &before
                .as_ref()
                .map(|b| b.released.clone())
                .unwrap_or_default()
            {
                match entries.get_str(key) {
                    Some(JsValue::Object(e)) if mode_of(e) == "default" => {
                        released.push(key.clone())
                    }
                    Some(_) => restored_count += 1.0,
                    None => {}
                }
            }
        }
        if Self::connected_org(host).await.map(|o| o.0) != Some(org.0.clone()) {
            return before;
        }
        let restored = if restored_count > 0.0 {
            Some(self.restored(host.now(), restored_count))
        } else if same_org {
            before.as_ref().and_then(|b| b.restored.clone())
        } else {
            None
        };
        let next = Stored {
            snapshot,
            released,
            restored,
        };
        let snapshot_changed = before.as_ref().is_none_or(|b| {
            json_stringify(&JsValue::Object(next.snapshot.clone()))
                != json_stringify(&JsValue::Object(b.snapshot.clone()))
        });
        let released_changed = before
            .as_ref()
            .is_none_or(|b| b.released.len() != next.released.len());
        let restored_changed = match (&before, &next.restored) {
            (None, _) => true,
            (Some(b), r) => b.restored.as_ref().map(|x| x.id) != r.as_ref().map(|x| x.id),
        };
        if snapshot_changed || released_changed || restored_changed {
            self.write_stored(host, next.clone());
        }
        self.pull_secrets(host, &base, &next).await;
        Some(next)
    }

    /// `pullSecrets`.
    async fn pull_secrets(&mut self, host: &mut impl Host, base: &str, next: &Stored) {
        let (org_id, revision) = (next.org_id(), next.revision());
        if crate::org_policy::secret_refs(&next.entries()).is_empty() {
            self.secrets = Some(Secrets {
                org_id,
                revision,
                values: JsObject::default(),
            });
            return;
        }
        if self
            .secrets
            .as_ref()
            .is_some_and(|s| s.org_id == org_id && s.revision == revision)
        {
            return;
        }
        let Ok((status, body)) = host
            .fetch(&format!("{base}/api/desktop/policy/secrets"), None)
            .await
        else {
            return;
        };
        let parsed = body.as_ref().and_then(parse_secrets);
        if status == 200 {
            if let Some((rev, values)) = parsed {
                if Self::connected_org(host).await.map(|o| o.0) == Some(org_id.clone()) {
                    self.secrets = Some(Secrets {
                        org_id,
                        revision: rev,
                        values,
                    });
                }
            }
        }
    }
}

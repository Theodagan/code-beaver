//! Protocol methods → domain operations. One engine per daemon; the server serializes calls,
//! so the engine is the single writer of the store.

use crate::db::Db;
use crate::git::{self, GitSource};
use crate::{explainer, issues, patches, prompt};
use cb_core::model::{CheckoutContext, FindingState, FixChoice, Millis};
use cb_core::service::{self, ResolveInput, Service, StartInput};
use cb_core::state::epoch;
use cb_core::store::{Checkouts, Expect};
use cb_core::{bail, ensure, Error, Result};
use serde::de::DeserializeOwned;
use serde_json::{json, Map, Value};

pub const PROTOCOL: u32 = 1;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn now() -> Millis {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as Millis)
        .unwrap_or(0)
}

pub struct Engine {
    pub db: Db,
    pub source: GitSource,
    /// Absolute path of this binary, given to reviewers as the CLI to call.
    pub binary: String,
}

/// A method's result plus the checkout whose state it changed (for `state.changed` events).
pub struct Outcome {
    pub result: Value,
    pub changed: Option<Value>,
}

fn field<T: DeserializeOwned>(params: &Value, key: &str) -> Result<T> {
    let value = params.get(key).cloned().unwrap_or(Value::Null);
    serde_json::from_value(value).map_err(|e| Error::new(format!("Invalid {key}: {e}")))
}

fn opt<T: DeserializeOwned>(params: &Value, key: &str) -> Result<Option<T>> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone()).map(Some).map_err(|e| Error::new(format!("Invalid {key}: {e}"))),
    }
}

fn string(params: &Value, key: &str) -> Result<String> {
    let value: String = field(params, key)?;
    ensure!(!value.trim().is_empty(), "{key} is required");
    Ok(value)
}

/// Methods that change no checkout state never emit `state.changed`.
const READS: &[&str] = &[
    "hello", "state.get", "finding.get", "finding.history", "review.get", "review.preview", "review.source", "review.brief",
    "review.refs", "settings.get", "maintenance.inspect", "checkout.resolve", "project.reviews", "status", "dispatch.status",
    "dispatch.preview", "finding.explain", "finding.patchPreview", "review.export", "review.pending",
    "checkout.document.get", "finding.explainBrief", "review.testPrompt",
];

impl Engine {
    pub fn new(db: Db, binary: String) -> Engine {
        Engine { db, source: GitSource { now }, binary }
    }

    fn checkout(&self, params: &Value) -> Result<CheckoutContext> {
        let directory = string(params, "directory")?;
        git::checkout_context(&directory)
    }

    pub fn handle(&self, method: &str, params: &Value) -> Result<Outcome> {
        if method == "checkout.document.put" {
            let (result, state) = self.put_document(params)?;
            return Ok(Outcome { result, changed: Some(service::pool_summary(&state)) });
        }
        let result = self.dispatch(method, params)?;
        let changed = if READS.contains(&method) || method == "subscribe" {
            None
        } else {
            params
                .get("directory")
                .and_then(Value::as_str)
                .and_then(|d| git::checkout_context(d).ok())
                .and_then(|checkout| Checkouts::new(&self.db, now()).get(&checkout, None).ok())
                .map(|state| service::pool_summary(&state))
        };
        Ok(Outcome { result, changed })
    }

    fn dispatch(&self, method: &str, params: &Value) -> Result<Value> {
        if method == "hello" || method == "status" {
            return Ok(json!({
                "protocol": PROTOCOL,
                "version": VERSION,
                "pid": std::process::id(),
                "binary": self.binary,
                "database": crate::paths::database_path(),
                "socket": std::path::absolute(crate::paths::socket_path()).unwrap_or_else(|_| crate::paths::socket_path()),
                "checkouts": self.db.all()?.len(),
            }));
        }
        if method == "checkout.document.get" {
            // The stored document as it is: a host plugin that keeps its own domain logic
            // (the opencode plugin) uses the daemon as its store.
            let id = string(params, "checkoutId")?;
            let document = self.db.document(&id)?;
            let value: Value = match &document {
                Some(text) => serde_json::from_str(text)?,
                None => Value::Null,
            };
            let revision = value.get("revision").cloned().unwrap_or(Value::Null);
            return Ok(json!({ "document": value, "revision": revision }));
        }
        let checkout = self.checkout(params)?;
        let at = now();
        let service = Service { checkouts: Checkouts::new(&self.db, at), source: &self.source, checkout: &checkout };
        match method {
            "checkout.resolve" => Ok(serde_json::to_value(&checkout)?),
            "project.reviews" => self.project_reviews(&checkout),
            "state.get" => {
                let state = service.state()?;
                Ok(service::workspace_view(&state, at))
            }
            "finding.get" => {
                let state = service.state()?;
                let id = string(params, "findingId")?;
                let mut detail = service::finding_detail(&state, &id)?;
                if let Some(finding) = state.findings.iter().find(|f| f.id == id) {
                    detail["excerpt"] = json!(cb_core::dispatch::excerpt(finding));
                }
                Ok(detail)
            }
            "finding.assess" => Ok(serde_json::to_value(service.assess(
                &string(params, "findingId")?,
                &string(params, "outcome")?,
                &opt::<String>(params, "actor")?.unwrap_or_else(|| "agent".into()),
                opt::<String>(params, "note")?.as_deref(),
            )?)?),
            "finding.explain" | "finding.explainBrief" => {
                let state = service.state()?;
                let id = string(params, "findingId")?;
                let Some(finding) = state.findings.iter().find(|f| f.id == id) else { bail!("Finding expired or unavailable") };
                let subject = explainer::subject(finding, &service::utc_date(at));
                let (cli, dir) = (prompt::quote(&self.binary), prompt::quote(&checkout.canonical_directory));
                if method == "finding.explain" {
                    Ok(json!({ "prompt": cb_core::explain::launch_prompt(&subject, &cli, &dir) }))
                } else {
                    let via = if opt::<String>(params, "via")?.as_deref() == Some("tools") { cb_core::explain::Via::Tools } else { cb_core::explain::Via::Cli };
                    Ok(json!({ "brief": cb_core::explain::brief_via(&subject, &cli, &dir, via) }))
                }
            }
            "finding.explainPublish" => explainer::publish(
                &service.checkouts,
                &checkout,
                &string(params, "findingId")?,
                &field::<Value>(params, "spec")?,
                &opt::<String>(params, "actor")?.unwrap_or_else(|| "agent".into()),
                &service::utc_date(at),
                at,
            ),
            "review.testPrompt" => {
                let state = service.state()?;
                let review_id = string(params, "reviewId")?;
                let Some(review) = cb_core::state::captured_reviews(&state).find(|r| r.id == review_id) else { bail!("Review expired or unavailable") };
                let advice = review.testing_advice.clone().unwrap_or_default();
                let wanted: Option<Vec<usize>> = opt(params, "indexes")?;
                let chosen: Vec<(usize, &cb_core::advice::TestingAdvice)> = advice
                    .iter()
                    .enumerate()
                    .filter(|(i, a)| a.actionable() && wanted.as_ref().is_none_or(|w| w.contains(i)))
                    .collect();
                ensure!(!chosen.is_empty(), "No actionable testing advice selected");
                let name = review.name.clone().unwrap_or_else(|| review.id.clone());
                let mut text = cb_core::advice::dispatch_prompt(&name, &chosen, &checkout.canonical_directory);
                if text.chars().count() > prompt::MAX_LAUNCH_PROMPT {
                    text = text.chars().take(prompt::MAX_LAUNCH_PROMPT - 80).collect::<String>() + "\n\n[Truncated: send fewer checks at once.]";
                }
                Ok(json!({
                    "prompt": text,
                    "title": if chosen.len() == 1 { format!("Test: {}", chosen[0].1.label.chars().take(40).collect::<String>()) } else { format!("Tests from {}", name.chars().take(30).collect::<String>()) },
                    "indexes": chosen.iter().map(|(i, _)| i).collect::<Vec<_>>(),
                    "commands": chosen.iter().filter_map(|(_, a)| a.command.clone()).collect::<Vec<_>>(),
                }))
            }
            "finding.patchPreview" => patches::preview(&service.checkouts, &checkout, &string(params, "findingId")?),
            "finding.patchApply" => {
                let input = patches::ApplyInput {
                    session_id: string(params, "sessionId")?,
                    action_id: string(params, "actionId")?,
                    finding_id: string(params, "findingId")?,
                    expected_version: field(params, "expectedVersion")?,
                    diff_hash: string(params, "diffHash")?,
                    files: field(params, "files")?,
                    confirmed: opt::<bool>(params, "confirmed")?.unwrap_or(false),
                };
                Ok(serde_json::to_value(patches::apply(&service.checkouts, &checkout, &input, at)?)?)
            }
            "review.export" => {
                let state = service.state()?;
                let language = match opt::<String>(params, "language")? {
                    Some(language) => language,
                    None => if state.settings.report_language.as_deref() == Some("french") { "fr".into() } else { "en".into() },
                };
                let (name, content) = service.export_report(&string(params, "reviewId")?, &language)?;
                let stem = format!("{}-code-beaver-review-{}", service::utc_date(at), issues::slugify(&name));
                let path = issues::write_document(&checkout.canonical_directory, "reports", &stem, &content)?;
                Ok(json!({ "path": path, "language": language }))
            }
            "review.get" => service::review_detail(&service.state()?, &string(params, "reviewId")?),
            "finding.history" => {
                let state = service.state()?;
                let id = string(params, "findingId")?;
                let Some(finding) = state.findings.iter().find(|f| f.id == id) else {
                    bail!("Finding expired or unavailable")
                };
                let head = finding
                    .occurrences
                    .iter()
                    .filter_map(|o| state.reviews.iter().find(|r| r.id == o.review_id))
                    .filter_map(|r| r.head_ref.clone())
                    .filter(|h| h.len() >= 40)
                    .last();
                Ok(git::line_history(&checkout.canonical_directory, &finding.file, &finding.line.to_string(), head.as_deref()))
            }
            "review.preview" => service.preview(&string(params, "scope")?, opt(params, "range")?, opt(params, "paths")?, opt(params, "base")?),
            "review.start" => {
                let input: StartInput = serde_json::from_value(params.clone())
                    .map_err(|e| Error::new(format!("Invalid review request: {e}")))?;
                let request = service.start(&input)?;
                let prompt = prompt::reviewer_launch_prompt(&request, &checkout.canonical_directory, &self.binary);
                Ok(json!({ "request": request, "prompt": prompt }))
            }
            "review.launched" => {
                let request_id = string(params, "requestId")?;
                let request = service.review_launched(
                    &request_id,
                    &opt::<String>(params, "agent")?.unwrap_or_else(|| "the reviewer".into()),
                    opt::<String>(params, "error")?.as_deref(),
                )?;
                // `sessionId` on a request is the session that asked for it; the host's session
                // running the reviewer is `hostSessionId`.
                let mut extra = Vec::new();
                for key in ["terminalId", "agent", "hostSessionId"] {
                    if let Some(value) = opt::<String>(params, key)? {
                        extra.push((key, value));
                    }
                }
                if !extra.is_empty() {
                    service.checkouts.update_request(&checkout, &request_id, |r| {
                        for (key, value) in &extra {
                            r.extra.insert((*key).into(), json!(value));
                        }
                        Ok(())
                    })?;
                }
                Ok(serde_json::to_value(request)?)
            }
            "review.claim" => Ok(serde_json::to_value(service.claim(&string(params, "requestId")?, &string(params, "claimant")?)?)?),
            "review.pending" => Ok(json!({ "requests": service.pending(&string(params, "host")?)? })),
            "terminal.ended" => {
                let terminal = string(params, "terminalId")?;
                let outcome = opt::<String>(params, "outcome")?.unwrap_or_else(|| "done".into());
                let excerpt: Option<String> = opt(params, "excerpt")?;
                let (state, settled) = service.checkouts.mutate(&checkout, Expect::default(), |state| {
                    Ok(cb_core::dispatch::settle(state, &terminal, &outcome, excerpt.as_deref(), at))
                })?;
                let mut ended = Vec::new();
                for request in state.review_requests.iter().filter(|r| {
                    r.status.is_active() && r.extra.get("terminalId").and_then(Value::as_str) == Some(terminal.as_str())
                }) {
                    if service.review_ended(&request.id, if outcome == "done" { "finished" } else { "stopped" })? {
                        ended.push(request.id.clone());
                    }
                }
                Ok(json!({ "settledTasks": settled, "endedReviews": ended }))
            }
            "dispatch.prepare" => {
                let ids: Vec<String> = field(params, "ids")?;
                let versions: std::collections::BTreeMap<String, i64> = field(params, "versions")?;
                let mode = opt::<String>(params, "mode")?.unwrap_or_else(|| "task".into());
                let agent = string(params, "agent")?;
                let model: Option<String> = opt(params, "model")?;
                let input = cb_core::dispatch::Prepare {
                    session_id: &string(params, "sessionId")?,
                    action_id: &string(params, "actionId")?,
                    ids: &ids,
                    versions: &versions,
                    expected_epoch: field(params, "expectedEpoch")?,
                    agent: &agent,
                    mode: &mode,
                    model: model.as_deref(),
                    now: at,
                };
                let (state, record) = service.checkouts.mutate(&checkout, Expect::default(), |state| cb_core::dispatch::prepare(state, &input))?;
                let pending: Vec<&cb_core::model::Finding> = record
                    .tasks
                    .iter()
                    .flatten()
                    .filter(|t| t.state == "pending")
                    .filter_map(|t| state.findings.iter().find(|f| f.id == t.finding_id))
                    .collect();
                let launches = self.launches(&state, &checkout, &pending, record.target.as_deref().map(|t| if t == "agent" { "task" } else { t }).unwrap_or("task"))?;
                Ok(json!({ "record": record, "launches": launches }))
            }
            "dispatch.preview" => {
                let ids: Vec<String> = field(params, "ids")?;
                let mode = opt::<String>(params, "mode")?.unwrap_or_else(|| "task".into());
                ensure!(cb_core::dispatch::MODES.contains(&mode.as_str()), "Dispatch mode must be task, plan or check");
                let state = service.state()?;
                let selected = ids
                    .iter()
                    .map(|id| state.findings.iter().find(|f| &f.id == id).ok_or_else(|| Error::new(format!("{id} expired or unavailable"))))
                    .collect::<Result<Vec<_>>>()?;
                Ok(json!({ "launches": self.launches(&state, &checkout, &selected, &mode)? }))
            }
            "dispatch.launched" => {
                let record_id = string(params, "recordId")?;
                let ids: Vec<String> = field(params, "findingIds")?;
                let terminal: Option<String> = opt(params, "terminalId")?;
                let error: Option<String> = opt(params, "error")?;
                service.checkouts.mutate(&checkout, Expect::default(), |state| {
                    cb_core::dispatch::launched(state, &record_id, &ids, terminal.as_deref(), error.as_deref(), at)
                })?;
                Ok(json!({ "ok": true }))
            }
            "dispatch.cancel" => {
                ensure!(opt::<bool>(params, "confirmed")?.unwrap_or(false), "Explicit cancellation confirmation is required");
                let record_id = string(params, "recordId")?;
                let finding: Option<String> = opt(params, "findingId")?;
                let (_, terminals) = service.checkouts.mutate(&checkout, Expect::default(), |state| {
                    cb_core::dispatch::cancel(state, &record_id, finding.as_deref(), at)
                })?;
                Ok(json!({ "terminals": terminals }))
            }
            "dispatch.status" => Ok(cb_core::dispatch::status(&service.state()?)),
            "review.ended" => {
                let ended = service.review_ended(&string(params, "requestId")?, &opt::<String>(params, "reason")?.unwrap_or_else(|| "stopped".into()))?;
                Ok(json!({ "ended": ended }))
            }
            "review.source" => service.read_source(&string(params, "requestId")?),
            "review.brief" => {
                let request_id = string(params, "requestId")?;
                service.read_source(&request_id)?;
                let state = service.state()?;
                let Some(request) = state.review_requests.iter().find(|r| r.id == request_id) else {
                    bail!("Review request expired or unavailable")
                };
                Ok(json!({ "brief": prompt::reviewer_prompt(request, &checkout.canonical_directory, &self.binary) }))
            }
            "review.publish" => {
                let patches: Option<Map<String, Value>> = opt(params, "patches")?;
                service.publish(
                    &string(params, "requestId")?,
                    &string(params, "fingerprint")?,
                    field(params, "report")?,
                    patches.as_ref(),
                )
            }
            "review.cancel" => service.cancel(&string(params, "requestId")?, field::<Option<bool>>(params, "confirmed")?.unwrap_or(false)),
            "review.manage" => {
                let review = service.manage(
                    &string(params, "reviewId")?,
                    field(params, "expectedRevision")?,
                    opt::<String>(params, "name")?.as_deref(),
                    opt::<bool>(params, "dissolve")?.unwrap_or(false),
                )?;
                Ok(serde_json::to_value(review)?)
            }
            "review.resolveAndDissolve" => service.resolve_and_dissolve(
                &string(params, "reviewId")?,
                &string(params, "actionId")?,
                field(params, "expectedEpoch")?,
            ),
            "review.refs" => git::list_refs(&checkout.canonical_directory),
            "finding.resolve" => {
                let input: ResolveInput = serde_json::from_value(params.clone())
                    .map_err(|e| Error::new(format!("Invalid resolution: {e}")))?;
                let actor = opt::<String>(params, "actor")?.unwrap_or_else(|| "user".into());
                service.report_resolved(&input, &actor, opt::<String>(params, "note")?.as_deref())
            }
            "finding.directive" => Ok(serde_json::to_value(service.set_directive(
                &string(params, "findingId")?,
                field(params, "expectedVersion")?,
                &opt::<String>(params, "text")?.unwrap_or_default(),
                opt(params, "expectedEpoch")?,
            )?)?),
            "finding.disposition" => {
                let to = match string(params, "state")?.as_str() {
                    "ignored" => FindingState::Ignored,
                    "open" => FindingState::Open,
                    other => bail!("Unsupported disposition: {other}"),
                };
                Ok(serde_json::to_value(service.disposition(
                    &string(params, "findingId")?,
                    field(params, "expectedVersion")?,
                    to,
                    opt::<String>(params, "reason")?.as_deref(),
                )?)?)
            }
            "finding.fixChoice" => {
                let choice = match string(params, "choice")?.as_str() {
                    "recommended" => FixChoice::Recommended,
                    "steering" => FixChoice::Steering,
                    _ => bail!("Fix choice must be recommended or steering"),
                };
                Ok(serde_json::to_value(service.set_fix_choice(&string(params, "findingId")?, field(params, "expectedVersion")?, choice)?)?)
            }
            "finding.defer" => self.defer(&service, &checkout, params),
            "settings.get" => {
                let state = service.state()?;
                Ok(json!({ "settings": state.settings, "base": service.default_base() }))
            }
            "settings.update" => {
                let mut update = params.as_object().cloned().unwrap_or_default();
                update.remove("directory");
                Ok(json!({ "settings": service.update_settings(&update)? }))
            }
            "maintenance.inspect" => service.inspect_reset(),
            "maintenance.reset" => {
                let epoch = service.reset(&string(params, "token")?, opt::<bool>(params, "confirmed")?.unwrap_or(false))?;
                Ok(json!({ "ok": true, "epoch": epoch }))
            }
            "data.purge" => {
                let epoch = service.checkouts.purge(&checkout, opt::<bool>(params, "confirmed")?.unwrap_or(false), opt(params, "expectedEpoch")?)?;
                Ok(json!({ "ok": true, "epoch": epoch }))
            }
            other => bail!("Unknown method: {other}"),
        }
    }

    /// Every live review of the checkout's project, whatever branch or worktree it was taken
    /// on, each with the origin it keeps. `current` marks those taken in this very checkout.
    fn project_reviews(&self, checkout: &CheckoutContext) -> Result<Value> {
        let at = now();
        let mut rows = Vec::new();
        for (id, directory) in self.db.all()? {
            let Some(text) = self.db.document(&id)? else { continue };
            let Ok(state) = serde_json::from_str::<cb_core::model::CheckoutState>(&text) else { continue };
            // Legacy documents have no project id yet: they belong here if this directory does.
            let same = match &state.project_id {
                Some(p) => *p == checkout.project_id,
                None => directory == checkout.canonical_directory,
            };
            if !same || state.schema != cb_core::model::SCHEMA {
                continue;
            }
            let open: std::collections::HashSet<&str> = state
                .findings
                .iter()
                .filter(|f| f.state == FindingState::Open)
                .map(|f| f.id.as_str())
                .collect();
            for review in cb_core::state::captured_reviews(&state).filter(|r| r.expires_at > at) {
                let origin = review.origin.clone().or_else(|| {
                    state.scope_ref.clone().map(|branch| cb_core::model::ReviewOrigin {
                        branch,
                        worktree: state.canonical_directory.clone(),
                        linked_worktree: false,
                        head_commit: review.head_ref.clone(),
                    })
                });
                rows.push(json!({
                    "reviewId": review.id,
                    "name": review.name,
                    "createdAt": review.created_at,
                    "dissolvedAt": review.dissolved_at,
                    "scope": review.scope,
                    "openFindings": review.summary.finding_ids.iter().filter(|f| open.contains(f.as_str())).count(),
                    "checkoutId": state.checkout_id,
                    "origin": origin,
                    "current": state.checkout_id == checkout.checkout_id,
                }));
            }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r["createdAt"].as_i64().unwrap_or(0)));
        Ok(json!({ "projectId": checkout.project_id, "reviews": rows }))
    }

    /// Compare-and-swap of a whole checkout document written by a host plugin's own domain
    /// logic. The document must be a v2 checkout whose id matches its directory and branch,
    /// and `expectedRevision` must be the stored revision (null when nothing is stored).
    fn put_document(&self, params: &Value) -> Result<(Value, cb_core::model::CheckoutState)> {
        let document: Value = field(params, "document")?;
        let expected: Option<i64> = opt(params, "expectedRevision")?;
        let directory = document.get("canonicalDirectory").and_then(Value::as_str).unwrap_or_default().to_string();
        let scope = document.get("scopeRef").and_then(Value::as_str).unwrap_or("non-git").to_string();
        ensure!(std::path::Path::new(&directory).is_absolute(), "The document has no canonical checkout directory");
        let context = CheckoutContext {
            checkout_id: service::sha256_hex(format!("{directory}\0{scope}")),
            canonical_directory: directory.clone(),
            scope_ref: scope,
            project_id: document.get("projectId").and_then(Value::as_str).unwrap_or_default().to_string(),
            linked_worktree: false,
            head_commit: None,
        };
        let text = serde_json::to_string(&document)?;
        let state = cb_core::state::decode(&text, &context)?;
        let stored = self.db.document(&context.checkout_id)?;
        let stored_revision = match &stored {
            Some(text) => serde_json::from_str::<Value>(text)?.get("revision").and_then(Value::as_i64),
            None => None,
        };
        // Compare-and-swap is the whole guard: a purge legitimately restarts at revision 0
        // under a new reset epoch.
        ensure!(stored_revision == expected, "Findings changed; refresh and try again.");
        cb_core::store::DocStore::save(&self.db, &context.checkout_id, &directory, &text)?;
        Ok((json!({ "ok": true, "revision": state.revision }), state))
    }

    /// What the host launches for these findings: one prompt per finding (task, check) or one
    /// for all (plan). Every prompt fits the host's launch limit.
    fn launches(&self, state: &cb_core::model::CheckoutState, checkout: &CheckoutContext, findings: &[&cb_core::model::Finding], mode: &str) -> Result<Vec<Value>> {
        let cli = prompt::quote(&self.binary);
        let dir = prompt::quote(&checkout.canonical_directory);
        if findings.is_empty() {
            return Ok(vec![]);
        }
        if mode == "plan" {
            return Ok(vec![json!({
                "findingIds": findings.iter().map(|f| f.id.clone()).collect::<Vec<_>>(),
                "title": format!("Plan {} finding{}", findings.len(), if findings.len() == 1 { "" } else { "s" }),
                "prompt": cb_core::dispatch::plan_prompt(state, findings)?,
            })]);
        }
        findings
            .iter()
            .map(|f| {
                let (title, prompt) = if mode == "check" {
                    (format!("Check {}", f.id), cb_core::dispatch::check_prompt(f, &cli, &dir))
                } else {
                    let mut prompt = cb_core::dispatch::task_prompt(state, f, &cli, &dir)?;
                    if prompt.chars().count() > prompt::MAX_LAUNCH_PROMPT {
                        // Too long for the host: point at the full finding instead.
                        prompt = format!(
                            "Code Beaver dispatched finding {id} ({severity}: {title}) at {file}:{line} to you. Implement only this finding; avoid unrelated changes.\n\nRead it in full first:\n\n    {cli} finding {id} --dir {dir}\n\nWhen the fix is integrated and verified, report it:\n\n    {cli} resolve {id} --dir {dir} --note \"what you changed and how you verified it\"\n\nIf you cannot fix it safely, say so and stop.",
                            id = f.id,
                            severity = f.severity.as_str(),
                            title = f.title.chars().take(120).collect::<String>(),
                            file = f.file,
                            line = f.line,
                        );
                    }
                    (cb_core::dispatch::task_title(f), prompt)
                };
                Ok(json!({ "findingIds": [f.id], "title": title, "prompt": prompt }))
            })
            .collect()
    }

    /// Writes the finding's issue document, then marks it deferred. Idempotent per action.
    fn defer(&self, service: &Service<'_, Db, GitSource>, checkout: &CheckoutContext, params: &Value) -> Result<Value> {
        let finding_id = string(params, "findingId")?;
        let expected_version: i64 = field(params, "expectedVersion")?;
        let session_id = opt::<String>(params, "sessionId")?.unwrap_or_else(|| "user".into());
        let action_id = string(params, "actionId")?;
        let reason: Option<String> = opt(params, "reason")?;
        let state = service.state()?;
        let Some(finding) = state.findings.iter().find(|f| f.id == finding_id).cloned() else {
            bail!("Finding expired or unavailable")
        };
        if finding.state == FindingState::Deferred {
            if let Some(deferred) = &finding.deferred {
                return Ok(json!({ "path": deferred.path }));
            }
        }
        let key = service::sha256_hex(format!("{session_id}:{action_id}"));
        if let Some(cached) = state.deferred_requests.iter().find(|r| r.id == key) {
            ensure!(
                cached.status == "completed",
                "Deferred write admission is uncertain. Inspect docs/issues before retrying; no automatic duplicate write."
            );
            return Ok(json!({ "path": cached.path }));
        }
        ensure!(
            finding.state == FindingState::Open && finding.version == expected_version,
            "Finding changed; refresh before documenting"
        );
        service.checkouts.mutate(checkout, Expect::default(), |current| {
            current.deferred_requests.push(cb_core::model::DeferredRequest {
                id: key.clone(),
                finding_id: finding.id.clone(),
                status: "uncertain".into(),
                path: None,
                created_at: now(),
            });
            Ok(())
        })?;
        let (title, content) = issues::render(&finding, &format!("Code Beaver {}; source session {session_id}", finding.id), reason.as_deref())?;
        let path = issues::write(&checkout.canonical_directory, &service::utc_date(now()), &title, &content)?;
        let (_, reconciled) = service.checkouts.mutate(checkout, Expect::default(), |current| {
            if let Some(request) = current.deferred_requests.iter_mut().find(|r| r.id == key) {
                request.status = "completed".into();
                request.path = Some(path.clone());
            }
            let Some(current_finding) = current.findings.iter_mut().find(|f| f.id == finding.id) else { return Ok(false) };
            if current_finding.version != expected_version || current_finding.state != FindingState::Open {
                return Ok(false);
            }
            current_finding.deferred = Some(cb_core::model::Deferred { path: path.clone(), created_at: now() });
            cb_core::finding::transition(
                current_finding,
                cb_core::finding::Transition {
                    state: FindingState::Deferred,
                    actor: "user",
                    reason: Some(reason.as_deref().unwrap_or(&format!("Documented at {path}"))),
                    evidence: None,
                    at: now(),
                    verified: false,
                },
            )?;
            Ok(true)
        })?;
        ensure!(reconciled, "Document created at {path}, but finding changed; reconcile manually rather than overwriting it");
        Ok(json!({ "path": path }))
    }

    /// Applies retention to every stored checkout whose directory still exists.
    pub fn sweep(&self) -> Vec<Value> {
        let mut changed = Vec::new();
        let Ok(all) = self.db.all() else { return changed };
        for (_, directory) in all {
            if !std::path::Path::new(&directory).is_dir() {
                continue;
            }
            let Ok(checkout) = git::checkout_context(&directory) else { continue };
            let checkouts = Checkouts::new(&self.db, now());
            let before = self.db.document(&checkout.checkout_id).ok().flatten();
            if let Ok(state) = checkouts.get(&checkout, None) {
                if before.as_deref() != self.db.document(&checkout.checkout_id).ok().flatten().as_deref() {
                    changed.push(service::pool_summary(&state));
                }
                let _ = epoch(&state);
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `reportFile` named a file nothing reads.
    #[test]
    fn review_start_offers_no_report_file() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| {
            let status = std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
                .args(args)
                .current_dir(&repo)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        };
        git(&["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "-qm", "init"]);
        std::fs::write(repo.join("a.txt"), "two\n").unwrap();
        let engine = Engine::new(Db::open(&dir.path().join("store.sqlite3")).unwrap(), "code-beaver".into());

        let started = engine
            .handle("review.start", &json!({ "directory": repo, "sessionId": "cli:1", "actionId": "a1", "scope": "uncommitted" }))
            .unwrap()
            .result;

        assert!(started["request"]["id"].is_string());
        assert!(started.get("reportFile").is_none());
    }
}

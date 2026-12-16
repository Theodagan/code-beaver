//! Operations on one checkout, independent of any host. A host plugin (Orca, opencode) or the
//! CLI calls these through the daemon; host side effects (launching agents, notifying) stay
//! with the host, which reports their outcome back (`review_launched`).

use crate::finding::{require, transition, Transition};
use crate::model::*;
use crate::names::generate_review_name;
use crate::policy::{deadline, review_available, DEFAULT_FINDING_RETENTION_DAYS, DEFAULT_REVIEW_DISSOLVE_DAYS};
use crate::report::{create_record, render_digest, render_report};
use crate::state::{captured_reviews, epoch};
use crate::stats::file_stats;
use crate::store::{Checkouts, DocStore, Expect};
use crate::{bail, ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub fn sha256_hex(value: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(value.as_ref()))
}

fn hash_json(value: &Value) -> String {
    sha256_hex(serde_json::to_string(value).unwrap_or_default())
}

/// Captures review sources from the checkout (git); implemented by the daemon.
pub trait Source {
    fn capture(&self, directory: &str, input: &CaptureInput) -> Result<CapturedSource>;
    fn default_base(&self, directory: &str) -> Result<String>;
    /// True when `file` is a regular file inside the checkout (no-diff reviews cite any file).
    fn is_checkout_file(&self, directory: &str, file: &str) -> bool;
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInput {
    pub scope: String,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub range: Option<String>,
    #[serde(default)]
    pub paths: Option<Vec<String>>,
}

pub struct Service<'a, S: DocStore, G: Source> {
    pub checkouts: Checkouts<'a, S>,
    pub source: &'a G,
    pub checkout: &'a CheckoutContext,
}

const CAPTURE_SCOPES: [&str; 5] = ["all-vs-base", "uncommitted", "committed-vs-base", "range", "snapshot"];

/// UTC calendar date (YYYY-MM-DD) for a millisecond timestamp.
pub fn utc_date(at: Millis) -> String {
    let days = at.div_euclid(86_400_000);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

fn capture_label(snapshot: &CapturedSource) -> String {
    if snapshot.scope.mode == "snapshot" {
        "no-diff review of the current code".into()
    } else {
        format!(
            "{} files · base {}",
            snapshot.changed_files.len(),
            snapshot.base_ref.as_deref().unwrap_or("?")
        )
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInput {
    pub session_id: String,
    pub action_id: String,
    pub scope: String,
    #[serde(default)]
    pub range: Option<String>,
    #[serde(default)]
    pub paths: Option<Vec<String>>,
    #[serde(default)]
    pub expected_fingerprint: Option<String>,
    #[serde(default)]
    pub instructions: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    /// Base for vs-base scopes; the checkout's base setting when absent.
    #[serde(default)]
    pub base: Option<String>,
    /// A companion host (e.g. "opencode") runs the reviewer: the request is queued for it.
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    /// An existing host session to run the review in, instead of a new one.
    #[serde(default)]
    pub into_session: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveItem {
    pub finding_id: String,
    pub expected_version: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveInput {
    pub expected_checkout_id: String,
    pub expected_epoch: i64,
    pub action_id: String,
    pub findings: Vec<ResolveItem>,
}

impl<'a, S: DocStore, G: Source> Service<'a, S, G> {
    fn now(&self) -> Millis {
        self.checkouts.now
    }

    pub fn state(&self) -> Result<CheckoutState> {
        self.checkouts.get(self.checkout, None)
    }

    // ---- findings ------------------------------------------------------------------------

    /// An agent (or the user) reports findings it fixed; each item is its own guarded write.
    pub fn report_resolved(&self, input: &ResolveInput, actor: &str, note: Option<&str>) -> Result<Value> {
        ensure!(input.expected_checkout_id == self.checkout.checkout_id, "Branch changed; resolution rejected");
        ensure!(
            !actor.trim().is_empty() && !input.action_id.trim().is_empty() && !input.findings.is_empty(),
            "Actor, action ID and findings are required"
        );
        let note = note
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or("Implementer-reported resolution; not reviewer-checked")
            .to_string();
        let mut results = Vec::new();
        for item in &input.findings {
            let outcome = self.checkouts.mutate(self.checkout, Expect::default(), |state| {
                ensure!(epoch(state) == input.expected_epoch, "Checkout was reset");
                let receipt = format!("{actor}:{}:{}", input.action_id, item.finding_id);
                if state.resolution_receipts.as_ref().is_some_and(|r| r.iter().any(|s| s.id == receipt)) {
                    let current = require(&mut state.findings, &item.finding_id)?;
                    ensure!(
                        current.state == FindingState::Fixed,
                        "Resolution previously reported; current disposition is {}. No newer decision was overwritten",
                        current.state.as_str()
                    );
                    return Ok(());
                }
                let at = self.now();
                let finding = require(&mut state.findings, &item.finding_id)?;
                ensure!(finding.version == item.expected_version, "Finding changed; refresh before resolving");
                ensure!(
                    matches!(finding.state, FindingState::Open | FindingState::Fixed),
                    "Ignored/deferred findings require user triage"
                );
                finding.state = FindingState::Fixed;
                finding.last_fixed_at = Some(at);
                finding.resolution = Some(Resolution { kind: "reported".into(), actor: actor.into(), at });
                finding.history.push(FindingHistoryEntry {
                    state: FindingState::Fixed,
                    actor: actor.into(),
                    reason: Some(note.clone()),
                    evidence: None,
                    at,
                });
                finding.version += 1;
                let id = finding.id.clone();
                state
                    .resolution_receipts
                    .get_or_insert_with(Vec::new)
                    .push(ResolutionReceipt { id: receipt, finding_id: id, at });
                Ok(())
            });
            results.push(match outcome {
                Ok(_) => json!({ "findingId": item.finding_id, "resolved": true }),
                Err(e) => json!({ "findingId": item.finding_id, "resolved": false, "error": e.0 }),
            });
        }
        Ok(json!({ "results": results }))
    }

    pub fn set_directive(&self, finding_id: &str, expected_version: i64, text: &str, expected_epoch: Option<i64>) -> Result<Finding> {
        let now = self.now();
        let (_, finding) = self.checkouts.mutate(self.checkout, Expect { revision: None, epoch: expected_epoch }, |state| {
            let finding = require(&mut state.findings, finding_id)?;
            ensure!(finding.version == expected_version, "Finding changed; refresh before saving instructions");
            ensure!(finding.state == FindingState::Open, "Only open findings accept fix instructions");
            if text.trim().is_empty() {
                if finding.directive.is_some() || finding.choice() != FixChoice::Recommended {
                    finding.directive = None;
                    finding.fix_choice = Some(FixChoice::Recommended);
                    finding.version += 1;
                }
                return Ok(finding.clone());
            }
            if finding.directive.as_ref().is_some_and(|d| d.kind == DirectiveKind::Custom && d.text == text) {
                return Ok(finding.clone());
            }
            finding.directive = Some(FixDirective { kind: DirectiveKind::Custom, text: text.into(), updated_at: now });
            finding.fix_choice = Some(FixChoice::Steering);
            finding.version += 1;
            Ok(finding.clone())
        })?;
        Ok(finding)
    }

    /// The user ignores a finding, or restores an ignored one.
    pub fn disposition(&self, finding_id: &str, expected_version: i64, to: FindingState, reason: Option<&str>) -> Result<Finding> {
        let at = self.now();
        let (_, finding) = self.checkouts.mutate(self.checkout, Expect::default(), |state| {
            let finding = require(&mut state.findings, finding_id)?;
            ensure!(finding.version == expected_version, "Finding changed; refresh before updating its state");
            if to == FindingState::Open {
                ensure!(finding.state == FindingState::Ignored, "Only an ignored finding can be restored");
            }
            transition(finding, Transition { state: to, actor: "user", reason, evidence: None, at, verified: false })?;
            Ok(finding.clone())
        })?;
        Ok(finding)
    }

    pub fn set_fix_choice(&self, finding_id: &str, expected_version: i64, choice: FixChoice) -> Result<Finding> {
        let (_, finding) = self.checkouts.mutate(self.checkout, Expect::default(), |state| {
            let finding = require(&mut state.findings, finding_id)?;
            ensure!(finding.version == expected_version, "Finding changed; refresh before choosing its fix");
            ensure!(finding.state == FindingState::Open, "Only open findings accept a fix choice");
            if choice == FixChoice::Steering {
                ensure!(
                    finding.directive.as_ref().is_some_and(|d| !d.text.trim().is_empty()),
                    "Write steering instructions before choosing them"
                );
            }
            if finding.choice() != choice {
                finding.fix_choice = Some(choice);
                finding.version += 1;
            }
            Ok(finding.clone())
        })?;
        Ok(finding)
    }

    /// An agent (or the user) records whether a finding's problem is still present in the code.
    /// Informational: the finding's state does not change; the user decides what to do.
    pub fn assess(&self, finding_id: &str, outcome: &str, actor: &str, note: Option<&str>) -> Result<Finding> {
        ensure!(["present", "absent", "unknown"].contains(&outcome), "Assessment must be present, absent or unknown");
        ensure!(!actor.trim().is_empty(), "An assessment requires an actor");
        let at = self.now();
        let note = note.map(str::trim).filter(|n| !n.is_empty()).map(|n| n.chars().take(2000).collect::<String>());
        let (_, finding) = self.checkouts.mutate(self.checkout, Expect::default(), |state| {
            let finding = require(&mut state.findings, finding_id)?;
            finding.assessment = Some(Assessment { outcome: outcome.into(), actor: actor.into(), at, explanation: note.clone() });
            finding.version += 1;
            Ok(finding.clone())
        })?;
        Ok(finding)
    }

    /// Partial settings update: only keys present in `update` change; `null` clears a key.
    pub fn update_settings(&self, update: &serde_json::Map<String, Value>) -> Result<Settings> {
        let now = self.now();
        for key in ["findingRetentionDays", "reviewDissolveDays"] {
            if let Some(value) = update.get(key).filter(|v| !v.is_null()) {
                let days = value.as_i64().ok_or_else(|| crate::Error::new(format!("{key} must be a whole number of days")))?;
                deadline(now, days)?;
            }
        }
        if let Some(outputs) = update.get("explainerOutputs").filter(|v| !v.is_null()) {
            let ok = outputs.as_array().is_some_and(|list| {
                list.iter().all(|o| o.as_str().is_some_and(|o| crate::explain::OUTPUTS.contains(&o)))
            });
            ensure!(ok, "explainerOutputs must list some of: {}", crate::explain::OUTPUTS.join(", "));
        }
        if let Some(language) = update.get("reportLanguage").and_then(Value::as_str) {
            ensure!(["english", "french"].contains(&language), "Report language must be english or french");
        }
        let (state, _) = self.checkouts.mutate(self.checkout, Expect::default(), |state| {
            let mut settings = serde_json::to_value(&state.settings)?;
            let object = settings.as_object_mut().unwrap();
            for (key, value) in update {
                let empty = value.is_null()
                    || value.as_str().is_some_and(|s| s.trim().is_empty())
                    || value.as_array().is_some_and(Vec::is_empty);
                if empty {
                    object.remove(key);
                } else if key == "display" {
                    let mut merged = object.get("display").cloned().unwrap_or(json!({}));
                    if let (Some(target), Some(source)) = (merged.as_object_mut(), value.as_object()) {
                        for (k, v) in source {
                            ensure!(v.is_boolean(), "Display preferences must be booleans");
                            target.insert(k.clone(), v.clone());
                        }
                    }
                    object.insert(key.clone(), merged);
                } else {
                    let value = match value.as_str() {
                        Some(s) => Value::String(s.trim().to_string()),
                        None => value.clone(),
                    };
                    object.insert(key.clone(), value);
                }
            }
            state.settings = serde_json::from_value(settings)?;
            Ok(())
        })?;
        Ok(state.settings)
    }

    // ---- reviews -------------------------------------------------------------------------

    /// `base` overrides the checkout's base setting for this capture only.
    fn capture(&self, scope: &str, range: Option<String>, paths: Option<Vec<String>>, base: Option<String>) -> Result<CapturedSource> {
        ensure!(CAPTURE_SCOPES.contains(&scope), "Unknown review scope: {scope}");
        let state = self.state()?;
        let base = base.map(|b| b.trim().to_string()).filter(|b| !b.is_empty()).or(state.settings.base.clone());
        self.source.capture(&self.checkout.canonical_directory, &CaptureInput { scope: scope.into(), base, range, paths })
    }

    /// What a review of this scope would see, with per-file +/- counts.
    pub fn preview(&self, scope: &str, range: Option<String>, paths: Option<Vec<String>>, base: Option<String>) -> Result<Value> {
        let snapshot = self.capture(scope, range, paths, base)?;
        let mut value = serde_json::to_value(&snapshot)?;
        value["files"] = serde_json::to_value(file_stats(&snapshot.captured_patch))?;
        Ok(value)
    }

    /// Captures the source and reserves a request; the host then launches the reviewer and
    /// reports the outcome through `review_launched`.
    pub fn start(&self, input: &StartInput) -> Result<ReviewRequest> {
        if let Some(name) = &input.name {
            ensure!(!name.trim().is_empty() && name.trim().chars().count() <= 200, "Review name must contain 1–200 characters");
        }
        ensure!(!input.session_id.trim().is_empty(), "A session id is required");
        let state = self.state()?;
        let id = format!("review-request-{}", hash_json(&json!([input.session_id, input.action_id])));
        if let Some(cached) = state.review_requests.iter().find(|r| r.id == id) {
            return Ok(cached.clone());
        }
        if let Some(pending) = state
            .review_requests
            .iter()
            .find(|r| r.session_id == input.session_id && r.status.is_active())
        {
            return Ok(pending.clone());
        }
        let snapshot = self.capture(&input.scope, input.range.clone(), input.paths.clone(), input.base.clone())?;
        if let Some(expected) = &input.expected_fingerprint {
            ensure!(
                &snapshot.source_fingerprint == expected,
                "Review source changed after preview; preview and confirm again"
            );
        }
        let request = ReviewRequest {
            id: id.clone(),
            name: input.name.as_ref().map(|n| n.trim().to_string()).filter(|n| !n.is_empty()),
            focus: input.instructions.as_ref().map(|f| f.trim().to_string()).filter(|f| !f.is_empty()),
            session_id: input.session_id.clone(),
            scope: input.scope.clone(),
            range: input.range.clone(),
            status: RequestStatus::Uncertain,
            snapshot: Some(snapshot),
            created_at: self.now(),
            message: "Review admission is uncertain until the reviewer starts. No automatic relaunch.".into(),
            extra: Default::default(),
        };
        let (request, created) = self.checkouts.reserve_request(self.checkout, request)?;
        let Some(host) = input.host.as_ref().map(|h| h.trim()).filter(|h| !h.is_empty()) else { return Ok(request) };
        if !created {
            return Ok(request);
        }
        // Queued for a companion host, which claims it and reports the launch.
        let state = self.checkouts.update_request(self.checkout, &request.id, |r| {
            r.status = RequestStatus::Queued;
            r.message = format!("Waiting for {host} to start the reviewer.");
            r.extra.insert("host".into(), json!(host));
            for (key, value) in [("agent", &input.agent), ("model", &input.model), ("intoSession", &input.into_session)] {
                if let Some(value) = value.as_ref().filter(|v| !v.trim().is_empty()) {
                    r.extra.insert(key.into(), json!(value.trim()));
                }
            }
            Ok(())
        })?;
        Ok(state.review_requests.into_iter().find(|r| r.id == request.id).unwrap())
    }

    /// A companion host takes a queued request. Exactly one claimant wins; it replays freely.
    pub fn claim(&self, request_id: &str, claimant: &str) -> Result<ReviewRequest> {
        ensure!(!claimant.trim().is_empty(), "A claimant is required");
        let state = self.checkouts.update_request(self.checkout, request_id, |r| {
            let owner = r.extra.get("claimant").and_then(Value::as_str);
            if owner == Some(claimant) {
                return Ok(());
            }
            ensure!(owner.is_none() && r.status == RequestStatus::Queued, "Review request already claimed or no longer waiting");
            r.status = RequestStatus::Uncertain;
            r.message = "Claimed; the reviewer is starting. No automatic relaunch.".into();
            r.extra.insert("claimant".into(), json!(claimant));
            Ok(())
        })?;
        Ok(state.review_requests.into_iter().find(|r| r.id == request_id).unwrap())
    }

    /// Requests still waiting for a host of this kind.
    pub fn pending(&self, host: &str) -> Result<Vec<ReviewRequest>> {
        Ok(self
            .state()?
            .review_requests
            .into_iter()
            .filter(|r| r.status == RequestStatus::Queued && r.extra.get("host").and_then(Value::as_str) == Some(host))
            .collect())
    }

    /// The host reports whether it launched the reviewer for a reserved request.
    pub fn review_launched(&self, request_id: &str, agent: &str, error: Option<&str>) -> Result<ReviewRequest> {
        let state = self.checkouts.update_request(self.checkout, request_id, |request| {
            if request.status != RequestStatus::Uncertain {
                return Ok(());
            }
            match error {
                None => {
                    request.status = RequestStatus::Running;
                    let label = request.snapshot.as_ref().map(capture_label).unwrap_or_default();
                    request.message = format!("Running with {agent} · {label}");
                }
                Some(error) => {
                    request.message = format!(
                        "Launch uncertain: {error}. Check the reviewer, then cancel this request before retrying."
                    );
                }
            }
            Ok(())
        })?;
        Ok(state.review_requests.into_iter().find(|r| r.id == request_id).unwrap())
    }

    fn active_request(&self, request_id: &str) -> Result<ReviewRequest> {
        let state = self.state()?;
        let Some(request) = state.review_requests.into_iter().find(|r| r.id == request_id) else {
            bail!("Review request expired or unavailable")
        };
        Ok(request)
    }

    /// The exact captured source a reviewer must analyze.
    pub fn read_source(&self, request_id: &str) -> Result<Value> {
        let request = self.active_request(request_id)?;
        let Some(snapshot) = request.snapshot.filter(|_| request.status.is_active() || request.status == RequestStatus::Completed) else {
            bail!("Captured review source expired, cancelled, or unavailable")
        };
        let mut value = serde_json::to_value(&snapshot)?;
        value["requestID"] = json!(request_id);
        value["focus"] = json!(request.focus);
        Ok(value)
    }

    /// Records a reviewer's report against its request and exact captured fingerprint.
    /// Possession of the request id and fingerprint is the reviewer's authority to publish.
    pub fn publish(&self, request_id: &str, fingerprint: &str, report: Value, patches: Option<&serde_json::Map<String, Value>>) -> Result<Value> {
        let request = self.active_request(request_id)?;
        let Some(snapshot) = request.snapshot.clone().filter(|s| s.source_fingerprint == fingerprint) else {
            bail!("Publication does not reference the exact captured source")
        };
        let mut report = report;
        if let Some(object) = report.as_object_mut() {
            // The daemon owns the scope; reviewers may omit or misstate it.
            let mut scope = json!({
                "mode": match snapshot.scope.mode.as_str() { "committed-vs-base" => "branch", "range" => "commit", _ => "working-tree" },
                "label": format!("Captured {}; fingerprint {}", snapshot.scope.mode, snapshot.source_fingerprint),
            });
            if let Some(base) = &snapshot.base_ref {
                scope["range"] = json!(base);
            }
            if let Some(paths) = &snapshot.scope.paths {
                scope["paths"] = json!(paths);
            }
            object.insert("scope".into(), scope);
        }
        let record = create_record(report.clone(), &utc_date(self.now()))?;
        let id = format!(
            "review-{}",
            &hash_json(&json!([request.id, report, patches.cloned().unwrap_or_default()]))[..32]
        );
        let state = self.state()?;
        let existing = state.reviews.iter().find(|r| r.id == id);
        let name = match existing.and_then(|r| r.name.clone()) {
            Some(name) => name,
            None => match request.name.clone() {
                Some(name) => name,
                None => generate_review_name(&id, state.reviews.iter().filter_map(|r| r.name.as_deref()))?,
            },
        };
        let at = snapshot.captured_at;
        let settings = &state.settings;
        let findings: Vec<Finding> = record
            .findings()
            .iter()
            .enumerate()
            .map(|(index, f)| {
                let get = |k: &str| f.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                let draft = FindingDraft {
                    file: get("file"),
                    line: serde_json::from_value(f.get("line").cloned().unwrap_or(Value::Null)).unwrap_or(Line::Text(String::new())),
                    severity: Severity::parse(&get("severity")).unwrap_or(Severity::Low),
                    title: get("title"),
                    kind: FindingType::parse(&get("type")).unwrap_or(FindingType::Unspecified),
                    context: get("context"),
                    problem: get("problem"),
                    violation: get("violation"),
                    proposed_fix: get("fix_suggestion"),
                    patch: patches
                        .and_then(|p| p.get(&index.to_string()))
                        .and_then(Value::as_str)
                        .map(|diff| UnifiedPatch { diff: diff.into(), source_review_id: id.clone(), created_at: at }),
                    risks: f.get("risks").and_then(|r| serde_json::from_value(r.clone()).ok()),
                };
                Finding::from_draft(&draft, String::new(), at)
            })
            .collect();
        if snapshot.scope.mode == "snapshot" {
            for finding in &findings {
                ensure!(
                    self.source.is_checkout_file(&self.checkout.canonical_directory, &finding.file),
                    "Finding refers to a file that does not exist in the checkout: {}",
                    finding.file
                );
            }
        }
        let steering = record.steering().and_then(|s| {
            let status = s.get("status").and_then(Value::as_str)?;
            Some(ReportSteering {
                detected: s.get("detected").and_then(Value::as_bool) == Some(true),
                status: status.into(),
                note: s.get("note").and_then(Value::as_str).filter(|n| !n.is_empty()).map(str::to_string),
            })
        });
        let changes: Vec<ReportChange> =
            record.changes().into_iter().map(|(file, purpose)| ReportChange { file, purpose }).collect();
        let advice = record.advice();
        let full = render_report(&record, None, None);
        let publication = Review {
            id: id.clone(),
            name: Some(name.clone()),
            focus: request.focus.clone(),
            dissolve_at: Some(match existing.and_then(|r| r.dissolve_at) {
                Some(at) => at,
                None => deadline(at, settings.review_dissolve_days.unwrap_or(DEFAULT_REVIEW_DISSOLVE_DAYS))?,
            }),
            dissolved_at: None,
            full_report: Some(full.clone()),
            export_document: Some(full),
            kind: Some("review".into()),
            source_request_id: Some(request.id.clone()),
            checkout_id: self.checkout.checkout_id.clone(),
            project_id: Some(self.checkout.project_id.clone()).filter(|p| !p.is_empty()),
            origin: Some(ReviewOrigin {
                head_commit: Some(snapshot.head_ref.clone()),
                ..self.checkout.origin()
            }),
            source_session_id: request.session_id.clone(),
            scope: snapshot.scope.clone(),
            base_ref: snapshot.base_ref.clone(),
            head_ref: Some(snapshot.head_ref.clone()),
            source_fingerprint: snapshot.source_fingerprint.clone(),
            captured_patch: snapshot.captured_patch.clone(),
            changed_files: snapshot.changed_files.clone(),
            created_at: at,
            expires_at: match existing.map(|r| r.expires_at) {
                Some(at) => at,
                None => deadline(at, settings.finding_retention_days.unwrap_or(DEFAULT_FINDING_RETENTION_DAYS))?,
            },
            summary: ReviewSummary { statement: Some(record.summary().to_string()), ..Default::default() },
            testing_advice: (!advice.is_empty()).then_some(advice),
            steering,
            changes: (!changes.is_empty()).then_some(changes),
            findings,
            // The validated report, so exports can render it again (in either language).
            extra: serde_json::Map::from_iter([("report".to_string(), Value::Object(record.value.clone()))]),
        };
        let (state, ids) = self.checkouts.append_review(self.checkout, publication, None)?;
        let scope_tag = format!("{}:{}", self.checkout.checkout_id, epoch(&state));
        let digest = render_digest(&record, &ids, Some(&scope_tag), Some(&self.checkout.canonical_directory))?;
        Ok(json!({ "ids": ids, "reviewId": id, "name": name, "digest": digest }))
    }

    /// Marks a request cancelled so a late publication is refused.
    pub fn cancel(&self, request_id: &str, confirmed: bool) -> Result<Value> {
        ensure!(confirmed, "Explicit review cancellation confirmation is required");
        let request = self.active_request(request_id)?;
        if !request.status.is_active() {
            return Ok(json!({ "cancelled": request.status == RequestStatus::Cancelled }));
        }
        let state = self.checkouts.update_request(self.checkout, request_id, |saved| {
            if saved.status.is_active() {
                saved.status = RequestStatus::Cancelled;
                saved.message = "Review cancelled by the user; a late publication is refused. No automatic relaunch.".into();
            }
            Ok(())
        })?;
        let cancelled = state.review_requests.iter().any(|r| r.id == request_id && r.status == RequestStatus::Cancelled);
        Ok(json!({ "cancelled": cancelled }))
    }

    /// The reviewer's process ended (or failed) without publishing.
    pub fn review_ended(&self, request_id: &str, reason: &str) -> Result<bool> {
        let request = self.active_request(request_id)?;
        if !request.status.is_active() {
            return Ok(false);
        }
        self.checkouts.update_request(self.checkout, request_id, |saved| {
            if saved.status.is_active() {
                saved.status = RequestStatus::Failed;
                saved.message = format!("Reviewer {reason} without publishing; a late publication is refused. No automatic relaunch.");
            }
            Ok(())
        })?;
        Ok(true)
    }

    /// Rename or dissolve a review view (findings and evidence are untouched).
    pub fn manage(&self, review_id: &str, expected_revision: i64, name: Option<&str>, dissolve: bool) -> Result<Review> {
        if let Some(name) = name {
            ensure!(!name.trim().is_empty() && name.trim().chars().count() <= 200, "Review name must contain 1–200 characters");
        }
        let now = self.now();
        let (_, review) = self.checkouts.mutate(self.checkout, Expect::default(), |state| {
            let revision = state.revision;
            let Some(review) = state.reviews.iter_mut().find(|r| r.id == review_id && r.is_captured()) else {
                bail!("Review expired or unavailable")
            };
            if dissolve {
                if review.dissolved_at.is_some() {
                    return Ok(review.clone());
                }
                ensure!(revision == expected_revision, "Review changed; refresh and try again");
                review.dissolved_at = Some(now);
            } else {
                ensure!(revision == expected_revision, "Review changed; refresh and try again");
                ensure!(review_available(review, now), "Review is dissolved");
                let Some(name) = name else { bail!("A review name is required") };
                review.name = Some(name.trim().to_string());
            }
            Ok(review.clone())
        })?;
        Ok(review)
    }

    /// Resolves every open finding of a review as reported by the user, then dissolves it.
    pub fn resolve_and_dissolve(&self, review_id: &str, action_id: &str, expected_epoch: i64) -> Result<Value> {
        let state = self.state()?;
        let Some(review) = captured_reviews(&state).find(|r| r.id == review_id) else {
            bail!("Review expired or unavailable")
        };
        let items: Vec<ResolveItem> = state
            .findings
            .iter()
            .filter(|f| f.state == FindingState::Open && review.summary.finding_ids.contains(&f.id))
            .map(|f| ResolveItem { finding_id: f.id.clone(), expected_version: f.version })
            .collect();
        let resolved = if items.is_empty() {
            json!({ "results": [] })
        } else {
            self.report_resolved(
                &ResolveInput {
                    expected_checkout_id: self.checkout.checkout_id.clone(),
                    expected_epoch,
                    action_id: action_id.into(),
                    findings: items,
                },
                "user",
                Some("Resolved by the user from the review card"),
            )?
        };
        let revision = self.state()?.revision;
        let review = self.manage(review_id, revision, None, true)?;
        Ok(json!({ "resolved": resolved["results"], "review": review }))
    }

    /// The review's report as a Markdown document in `language` (`en` or `fr`): the reviewer's
    /// words, with headings in that language and each finding titled with its ID.
    pub fn export_report(&self, review_id: &str, language: &str) -> Result<(String, String)> {
        let language = match language {
            "en" | "english" => "en",
            "fr" | "french" => "fr",
            other => bail!("Export language must be en or fr, not {other}"),
        };
        let state = self.state()?;
        let Some(review) = captured_reviews(&state).find(|r| r.id == review_id) else {
            bail!("Review expired or unavailable")
        };
        let mut value = match review.extra.get("report").and_then(Value::as_object) {
            Some(stored) => stored.clone(),
            None => reconstructed_report(review),
        };
        value.insert("language".into(), json!(language));
        if let Some(findings) = value.get_mut("findings").and_then(Value::as_array_mut) {
            for (finding, id) in findings.iter_mut().zip(&review.summary.finding_ids) {
                if let Some(title) = finding.get("title").and_then(Value::as_str).map(str::to_string) {
                    finding["title"] = json!(format!("{id} · {title}"));
                }
            }
        }
        let record = crate::report::Record { value };
        let name = review.name.clone().unwrap_or_else(|| review.id.clone());
        let scope = match (&review.scope.mode[..], &review.base_ref) {
            ("snapshot", _) => if language == "fr" { "code tel quel (sans diff)".to_string() } else { "the code as it is (no diff)".to_string() },
            (mode, Some(base)) => format!("{mode} · base {base}"),
            (mode, None) => mode.to_string(),
        };
        let header = if language == "fr" {
            format!("<!-- Code Beaver · revue « {name} » · {} · {scope} · {} fichiers -->\n\n", utc_date(review.created_at), review.changed_files.len())
        } else {
            format!("<!-- Code Beaver · review \"{name}\" · {} · {scope} · {} files -->\n\n", utc_date(review.created_at), review.changed_files.len())
        };
        Ok((name, format!("{header}{}\n", render_report(&record, None, None))))
    }

    // ---- maintenance ---------------------------------------------------------------------

    /// What a reset would delete, plus a token proving the caller saw exactly this state.
    pub fn inspect_reset(&self) -> Result<Value> {
        let state = self.state()?;
        let blocked = state.patch_attempts.iter().any(|a| a.status == "applying" || a.status == "uncertain")
            || state.review_requests.iter().any(|r| r.status.is_active());
        Ok(json!({
            "token": sha256_hex(serde_json::to_string(&state)?),
            "checkoutFindings": state.findings.len(),
            "checkoutReviews": state.reviews.len(),
            "blocked": blocked,
            "deletionScope": "Only this checkout's Code Beaver records. Never source, exported reports, deferred documents or conversation history.",
        }))
    }

    pub fn reset(&self, token: &str, confirmed: bool) -> Result<i64> {
        ensure!(confirmed, "Explicit reset confirmation is required");
        let preview = self.inspect_reset()?;
        ensure!(preview["token"] == token, "Reset inventory changed; inspect and confirm a fresh inventory");
        ensure!(preview["blocked"] == false, "Settle active or uncertain writers before reset");
        self.checkouts.purge(self.checkout, true, None)
    }

    pub fn default_base(&self) -> Option<String> {
        self.source.default_base(&self.checkout.canonical_directory).ok()
    }
}

/// A report for reviews published before reports were stored: rebuilt from what the review kept.
fn reconstructed_report(review: &Review) -> serde_json::Map<String, Value> {
    let findings: Vec<Value> = review
        .findings
        .iter()
        .map(|f| {
            let mut item = json!({
                "file": f.file, "line": f.line, "severity": f.severity, "type": f.kind, "title": f.title,
                "context": f.context, "problem": f.problem, "violation": f.violation, "fix_suggestion": f.proposed_fix,
            });
            if let Some(risks) = &f.risks {
                item["risks"] = json!(risks);
            }
            item
        })
        .collect();
    let mut value = serde_json::Map::new();
    value.insert("summary".into(), json!(review.summary.statement.clone().unwrap_or_default()));
    if let Some(steering) = &review.steering {
        value.insert("steering".into(), json!({ "detected": steering.detected, "status": steering.status, "files": [], "note": steering.note }));
    }
    value.insert("changes".into(), json!(review.changes.clone().unwrap_or_default()));
    value.insert("findings".into(), json!(findings));
    value.insert("testingAdvice".into(), json!(review.testing_advice.clone().unwrap_or_default()));
    value
}

/// The panel's view of a checkout: everything it renders, nothing it does not need.
pub fn workspace_view(state: &CheckoutState, now: Millis) -> Value {
    let reviews: Vec<Value> = captured_reviews(state)
        .map(|r| {
            json!({
                "id": r.id,
                "name": r.name,
                "focus": r.focus,
                "createdAt": r.created_at,
                "dissolveAt": r.dissolve_at,
                "dissolvedAt": r.dissolved_at,
                "available": review_available(r, now),
                "statement": r.summary.statement,
                "counts": r.summary.counts,
                "findingIds": r.summary.finding_ids,
                "scope": r.scope,
                "baseRef": r.base_ref,
                "changedFiles": r.changed_files.len(),
                "steering": r.steering,
                "sourceRequestId": r.source_request_id,
            })
        })
        .collect();
    let findings: Vec<Value> = state
        .findings
        .iter()
        .map(|f| {
            json!({
                "id": f.id,
                "state": f.state,
                "severity": f.severity,
                "type": f.kind,
                "title": f.title,
                "file": f.file,
                "line": f.line,
                "version": f.version,
                "occurrences": f.occurrences.len(),
                "reviewIds": f.occurrences.iter().map(|o| o.review_id.clone()).collect::<Vec<_>>(),
                "fixChoice": f.choice(),
                "hasDirective": f.directive.is_some(),
                "hasPatch": f.patch.is_some(),
                "createdAt": f.created_at,
                "resolution": f.resolution,
                "assessment": f.assessment,
            })
        })
        .collect();
    let requests: Vec<Value> = state
        .review_requests
        .iter()
        .map(|r| {
            json!({
                "id": r.id,
                "name": r.name,
                "scope": r.scope,
                "status": r.status,
                "message": r.message,
                "createdAt": r.created_at,
                "fingerprint": r.snapshot.as_ref().map(|s| s.source_fingerprint.clone()),
                "changedFiles": r.snapshot.as_ref().map(|s| s.changed_files.len()),
                "agent": r.extra.get("agent"),
                "terminalId": r.extra.get("terminalId"),
                "host": r.extra.get("host"),
                "model": r.extra.get("model"),
                "intoSession": r.extra.get("intoSession"),
                "hostSessionId": r.extra.get("hostSessionId"),
                "claimant": r.extra.get("claimant"),
            })
        })
        .collect();
    json!({
        "scope": {
            "checkoutId": state.checkout_id,
            "canonicalDirectory": state.canonical_directory,
            "scopeRef": state.scope_ref.clone().unwrap_or_default(),
            "projectId": state.project_id,
        },
        "revision": state.revision,
        "epoch": epoch(state),
        "settings": state.settings,
        "reviews": reviews,
        "findings": findings,
        "requests": requests,
        "dispatches": state.dispatches,
        "maintenanceError": state.maintenance_error,
    })
}

/// One finding in full, for the detail view.
pub fn finding_detail(state: &CheckoutState, finding_id: &str) -> Result<Value> {
    let Some(finding) = state.findings.iter().find(|f| f.id == finding_id) else {
        bail!("Finding expired or unavailable")
    };
    Ok(serde_json::to_value(finding)?)
}

/// One review in full (report, evidence, frozen findings) for the review view.
pub fn review_detail(state: &CheckoutState, review_id: &str) -> Result<Value> {
    let Some(review) = captured_reviews(state).find(|r| r.id == review_id) else {
        bail!("Review expired or unavailable")
    };
    Ok(serde_json::to_value(review)?)
}

/// A short ASCII-safe fingerprint of any JSON value (used for idempotency keys).
pub fn digest(value: &Value) -> String {
    hash_json(value)
}

pub fn pool_summary(state: &CheckoutState) -> Value {
    let open = state.findings.iter().filter(|f| f.state == FindingState::Open).count();
    let active = state.review_requests.iter().filter(|r| r.status.is_active()).count();
    json!({
        "checkoutId": state.checkout_id,
        "open": open,
        "reviews": captured_reviews(state).filter(|r| r.dissolved_at.is_none()).count(),
        "activeReviews": active,
        "scopeRef": state.scope_ref.clone().unwrap_or_default(),
        "revision": state.revision,
    })
}

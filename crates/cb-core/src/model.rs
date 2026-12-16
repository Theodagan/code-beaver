//! The checkout document and everything in it. Field names and shapes match the original
//! TypeScript store (`code-beaver.checkout/v2`) byte for byte in JSON: camelCase, optional
//! fields omitted when absent. Unknown fields survive a round trip through `extra`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

pub type Millis = i64;
pub type Extra = Map<String, Value>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Severity {
    High,
    Medium,
    Low,
}

impl Severity {
    pub const ALL: [Severity; 3] = [Severity::High, Severity::Medium, Severity::Low];
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::High => "High",
            Severity::Medium => "Medium",
            Severity::Low => "Low",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.as_str() == value)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FindingState {
    Open,
    Fixed,
    Ignored,
    Deferred,
}

impl FindingState {
    pub fn as_str(self) -> &'static str {
        match self {
            FindingState::Open => "open",
            FindingState::Fixed => "fixed",
            FindingState::Ignored => "ignored",
            FindingState::Deferred => "deferred",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FindingType {
    Bug,
    Security,
    Logic,
    Standards,
    Unspecified,
}

impl FindingType {
    pub const NAMES: [&'static str; 5] = ["bug", "security", "logic", "standards", "unspecified"];
    pub fn as_str(self) -> &'static str {
        match self {
            FindingType::Bug => "bug",
            FindingType::Security => "security",
            FindingType::Logic => "logic",
            FindingType::Standards => "standards",
            FindingType::Unspecified => "unspecified",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "bug" => FindingType::Bug,
            "security" => FindingType::Security,
            "logic" => FindingType::Logic,
            "standards" => FindingType::Standards,
            "unspecified" => FindingType::Unspecified,
            _ => return None,
        })
    }
}

/// A line reference: a positive number, or text such as a range or a code line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Line {
    Number(f64),
    Text(String),
}

impl Line {
    pub fn is_valid(&self) -> bool {
        match self {
            Line::Number(n) => n.is_finite() && *n >= 1.0,
            Line::Text(s) => !s.trim().is_empty(),
        }
    }
}

impl std::fmt::Display for Line {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Line::Number(n) if n.fract() == 0.0 => write!(f, "{}", *n as i64),
            Line::Number(n) => write!(f, "{n}"),
            Line::Text(s) => f.write_str(s),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewScope {
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paths: Option<Vec<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FixChoice {
    #[default]
    Recommended,
    Steering,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DirectiveKind {
    Proposed,
    Custom,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixDirective {
    pub kind: DirectiveKind,
    pub text: String,
    pub updated_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedPatch {
    pub diff: String,
    pub source_review_id: String,
    pub created_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindingOccurrence {
    pub review_id: String,
    pub session_id: String,
    pub at: Millis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_fingerprint: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindingHistoryEntry {
    pub state: FindingState,
    pub actor: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
    pub at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub kind: String,
    pub actor: String,
    pub at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Assessment {
    pub outcome: String,
    pub actor: String,
    pub at: Millis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deferred {
    pub path: String,
    pub created_at: Millis,
}

/// What a review reports about one problem, before it joins the checkout's finding pool.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindingDraft {
    pub file: String,
    pub line: Line,
    pub severity: Severity,
    pub title: String,
    #[serde(rename = "type")]
    pub kind: FindingType,
    pub context: String,
    pub problem: String,
    pub violation: String,
    pub proposed_fix: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patch: Option<UnifiedPatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub risks: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub id: String,
    pub file: String,
    pub line: Line,
    pub severity: Severity,
    pub title: String,
    #[serde(rename = "type")]
    pub kind: FindingType,
    pub context: String,
    pub problem: String,
    pub violation: String,
    pub proposed_fix: String,
    pub state: FindingState,
    pub version: i64,
    pub created_at: Millis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_fixed_at: Option<Millis>,
    #[serde(default)]
    pub history: Vec<FindingHistoryEntry>,
    #[serde(default)]
    pub occurrences: Vec<FindingOccurrence>,
    #[serde(default)]
    pub fix_choice: Option<FixChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directive: Option<FixDirective>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patch: Option<UnifiedPatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deferred: Option<Deferred>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub risks: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<Resolution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assessment: Option<Assessment>,
    #[serde(flatten)]
    pub extra: Extra,
}

impl Finding {
    pub fn from_draft(draft: &FindingDraft, id: String, at: Millis) -> Self {
        Finding {
            id,
            file: draft.file.clone(),
            line: draft.line.clone(),
            severity: draft.severity,
            title: draft.title.clone(),
            kind: draft.kind,
            context: draft.context.clone(),
            problem: draft.problem.clone(),
            violation: draft.violation.clone(),
            proposed_fix: draft.proposed_fix.clone(),
            state: FindingState::Open,
            version: 1,
            created_at: at,
            last_fixed_at: None,
            history: vec![FindingHistoryEntry {
                state: FindingState::Open,
                actor: "review".into(),
                reason: Some("Reported".into()),
                evidence: None,
                at,
            }],
            occurrences: vec![],
            fix_choice: Some(FixChoice::Recommended),
            directive: None,
            patch: draft.patch.clone(),
            deferred: None,
            risks: draft.risks.clone(),
            resolution: None,
            assessment: None,
            extra: Extra::new(),
        }
    }

    pub fn choice(&self) -> FixChoice {
        self.fix_choice.unwrap_or_default()
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSummary {
    #[serde(default)]
    pub counts: BTreeMap<String, i64>,
    #[serde(default)]
    pub finding_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub statement: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSteering {
    pub detected: bool,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportChange {
    pub file: String,
    pub purpose: String,
}

/// Where a review was taken: the "snap" it came from. A review belongs to its project, but
/// keeps this trace so it can be told apart from reviews of other branches and worktrees.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOrigin {
    /// Branch (`refs/heads/..`), or `detached:<commit>`, the checkout was on.
    pub branch: String,
    /// Canonical root of the worktree the review was captured in.
    pub worktree: String,
    /// True when that worktree is a linked one (not the main checkout).
    #[serde(default)]
    pub linked_worktree: bool,
    /// Commit the checkout was at when the review was captured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_commit: Option<String>,
}

/// One published review: the captured evidence plus a frozen copy of what it reported.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dissolve_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dissolved_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_report: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_document: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_request_id: Option<String>,
    pub checkout_id: String,
    /// The project (repository) this review is scoped to; shared by all its worktrees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<ReviewOrigin>,
    pub source_session_id: String,
    pub scope: ReviewScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_ref: Option<String>,
    pub source_fingerprint: String,
    #[serde(default)]
    pub captured_patch: String,
    #[serde(default)]
    pub changed_files: Vec<String>,
    pub created_at: Millis,
    pub expires_at: Millis,
    #[serde(default)]
    pub summary: ReviewSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub testing_advice: Option<Vec<crate::advice::TestingAdvice>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steering: Option<ReportSteering>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<Vec<ReportChange>>,
    #[serde(default)]
    pub findings: Vec<Finding>,
    #[serde(flatten)]
    pub extra: Extra,
}

impl Review {
    /// Retired no-diff audits are kept for storage compatibility, never shown as reviews.
    pub fn is_captured(&self) -> bool {
        matches!(self.kind.as_deref(), None | Some("review"))
            && self.scope.mode != "no-diff"
            && self.source_fingerprint != "no-captured-diff"
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedSource {
    pub scope: ReviewScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    pub head_ref: String,
    pub source_fingerprint: String,
    pub captured_patch: String,
    pub changed_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped_files: Option<Vec<String>>,
    pub captured_at: Millis,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestStatus {
    Queued,
    Running,
    Uncertain,
    Completed,
    Failed,
    Cancelled,
}

impl RequestStatus {
    pub fn is_active(self) -> bool {
        matches!(self, RequestStatus::Queued | RequestStatus::Running | RequestStatus::Uncertain)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRequest {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<String>,
    pub session_id: String,
    pub scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    pub status: RequestStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<CapturedSource>,
    pub created_at: Millis,
    pub message: String,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mascot: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finding_retention_days: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_dissolve_days: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix_now_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display: Option<DisplaySettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report_language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dispatch_model_providers: Option<Vec<String>>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionReceipt {
    pub id: String,
    pub finding_id: String,
    pub at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchTask {
    pub finding_id: String,
    pub version: i64,
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_excerpt: Option<String>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchRecord {
    pub id: String,
    pub action_id: String,
    pub source_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks: Option<Vec<DispatchTask>>,
    pub ids: Vec<String>,
    #[serde(default)]
    pub versions: BTreeMap<String, i64>,
    pub at: Millis,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchFile {
    pub file: String,
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchAttempt {
    pub id: String,
    pub finding_id: String,
    pub finding_version: i64,
    pub source_session_id: String,
    pub diff_hash: String,
    pub files: Vec<PatchFile>,
    pub status: String,
    pub created_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeferredRequest {
    pub id: String,
    pub finding_id: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub created_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub request_id: String,
    pub root: String,
    pub expires_at: Millis,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceError {
    pub message: String,
    pub at: Millis,
}

pub const SCHEMA: &str = "code-beaver.checkout/v2";

/// Everything Code Beaver keeps for one checkout (canonical directory + branch).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutState {
    pub schema: String,
    pub checkout_id: String,
    pub canonical_directory: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope_ref: Option<String>,
    pub revision: i64,
    pub next_finding_number: i64,
    #[serde(default)]
    pub reviews: Vec<Review>,
    #[serde(default)]
    pub review_requests: Vec<ReviewRequest>,
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub findings: Vec<Finding>,
    #[serde(default)]
    pub dispatches: Vec<DispatchRecord>,
    #[serde(default)]
    pub patch_attempts: Vec<PatchAttempt>,
    /// Browser/guide links: kept opaque here; the presentations module owns their shape.
    #[serde(default)]
    pub browser_reviews: Vec<Value>,
    #[serde(default)]
    pub deferred_requests: Vec<DeferredRequest>,
    #[serde(default)]
    pub artifacts: Vec<Artifact>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution_receipts: Option<Vec<ResolutionReceipt>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintenance_error: Option<MaintenanceError>,
    #[serde(default)]
    pub epoch: Option<i64>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// Identity of one checkout: canonical directory and the branch (or detached commit) it is on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutContext {
    pub checkout_id: String,
    pub canonical_directory: String,
    pub scope_ref: String,
    /// Repository identity shared by every worktree and branch of the project.
    #[serde(default)]
    pub project_id: String,
    /// True when `canonical_directory` is a linked worktree.
    #[serde(default)]
    pub linked_worktree: bool,
    /// Commit HEAD pointed at when the context was resolved.
    #[serde(default)]
    pub head_commit: Option<String>,
}

impl CheckoutContext {
    pub fn origin(&self) -> ReviewOrigin {
        ReviewOrigin {
            branch: self.scope_ref.clone(),
            worktree: self.canonical_directory.clone(),
            linked_worktree: self.linked_worktree,
            head_commit: self.head_commit.clone(),
        }
    }
}

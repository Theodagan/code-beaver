//! Rules for one finding: validation, identity across reviews, and state transitions.

use crate::model::{Finding, FindingDraft, FindingHistoryEntry, FindingOccurrence, FindingState, Millis};
use crate::{bail, ensure, Result};

fn normalize_identity_part(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Two reports describe the same problem when these parts match after whitespace/case folding.
pub fn identity(file: &str, kind: &str, title: &str, problem: &str, context: &str) -> String {
    [file, kind, title, problem, context]
        .iter()
        .map(|part| normalize_identity_part(part))
        .collect::<Vec<_>>()
        .join("\u{1f}")
}

pub fn draft_identity(draft: &FindingDraft) -> String {
    identity(&draft.file, draft.kind.as_str(), &draft.title, &draft.problem, &draft.context)
}

pub fn finding_identity(finding: &Finding) -> String {
    identity(&finding.file, finding.kind.as_str(), &finding.title, &finding.problem, &finding.context)
}

/// A repository-relative path a review may cite: never absolute, never escaping the checkout.
pub fn is_repo_relative(file: &str) -> bool {
    let bytes = file.as_bytes();
    let windows_drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\');
    !(file.starts_with('/') || windows_drive || file.split(['/', '\\']).any(|part| part == ".."))
}

pub fn validate_draft(draft: &FindingDraft) -> Vec<String> {
    let mut errors = Vec::new();
    for (field, value) in [
        ("file", &draft.file),
        ("title", &draft.title),
        ("context", &draft.context),
        ("problem", &draft.problem),
        ("violation", &draft.violation),
        ("proposedFix", &draft.proposed_fix),
    ] {
        if value.trim().is_empty() {
            errors.push(format!("{field} must not be empty"));
        }
    }
    if !draft.line.is_valid() {
        errors.push("Line must be a positive number or a nonempty string".into());
    }
    if !is_repo_relative(&draft.file) {
        errors.push("Finding paths must be repository-relative".into());
    }
    errors
}

pub struct Transition<'a> {
    pub state: FindingState,
    pub actor: &'a str,
    pub reason: Option<&'a str>,
    pub evidence: Option<&'a str>,
    pub at: Millis,
    pub verified: bool,
}

/// Moves a finding to a new state and records why. Returns false when nothing changed.
pub fn transition(finding: &mut Finding, input: Transition<'_>) -> Result<bool> {
    ensure!(!input.actor.trim().is_empty(), "A state transition requires an actor");
    if input.state == FindingState::Fixed && input.actor != "user" {
        if !input.verified {
            bail!("Agent-confirmed fixes require verification");
        }
        if input.evidence.map_or(true, |e| e.trim().is_empty()) {
            bail!("A verified fix requires evidence");
        }
    }
    if finding.state == input.state {
        return Ok(false);
    }
    finding.state = input.state;
    if input.state == FindingState::Open {
        finding.resolution = None;
    }
    if input.state == FindingState::Fixed {
        finding.last_fixed_at = Some(input.at);
    }
    finding.version += 1;
    finding.history.push(FindingHistoryEntry {
        state: input.state,
        actor: input.actor.to_string(),
        reason: input.reason.filter(|r| !r.is_empty()).map(str::to_string),
        evidence: input.evidence.filter(|e| !e.is_empty()).map(str::to_string),
        at: input.at,
    });
    Ok(true)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Occurrence {
    Added,
    Duplicate,
    Reopened,
}

/// Records that a review reported this finding again; a fixed finding seen later reopens.
pub fn record_occurrence(finding: &mut Finding, occurrence: FindingOccurrence) -> Occurrence {
    if finding.occurrences.iter().any(|o| o.review_id == occurrence.review_id) {
        return Occurrence::Duplicate;
    }
    let at = occurrence.at;
    finding.occurrences.push(occurrence);
    let fixed_at = finding.last_fixed_at.or_else(|| {
        finding
            .history
            .iter()
            .rev()
            .find(|entry| entry.state == FindingState::Fixed)
            .map(|entry| entry.at)
    });
    if finding.state == FindingState::Fixed && fixed_at.is_some_and(|fixed| at > fixed) {
        let _ = transition(
            finding,
            Transition {
                state: FindingState::Open,
                actor: "review",
                reason: Some("Confirmed recurrence in a subsequent review"),
                evidence: None,
                at,
                verified: false,
            },
        );
        return Occurrence::Reopened;
    }
    Occurrence::Added
}

pub fn require<'a>(findings: &'a mut [Finding], id: &str) -> Result<&'a mut Finding> {
    match findings.iter_mut().find(|f| f.id == id) {
        Some(finding) => Ok(finding),
        None => bail!("Finding expired or unavailable"),
    }
}

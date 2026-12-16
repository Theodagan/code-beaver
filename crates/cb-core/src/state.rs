//! Lifecycle of a checkout document: creation, upgrades of older shapes, and retention.

use crate::model::*;
use crate::policy::{dissolve_deadline, retention_ms, DAY_MS, DEFAULT_REVIEW_DISSOLVE_DAYS};
use crate::{bail, ensure, Result};
use std::collections::HashSet;

pub const STORE_PREFIX: &str = "code-beaver:v2:checkout:";

pub fn initial_state(checkout: &CheckoutContext) -> CheckoutState {
    CheckoutState {
        schema: SCHEMA.into(),
        checkout_id: checkout.checkout_id.clone(),
        canonical_directory: checkout.canonical_directory.clone(),
        project_id: Some(checkout.project_id.clone()).filter(|s| !s.is_empty()),
        scope_ref: Some(checkout.scope_ref.clone()).filter(|s| !s.is_empty()),
        revision: 0,
        next_finding_number: 1,
        reviews: vec![],
        review_requests: vec![],
        settings: Settings::default(),
        findings: vec![],
        dispatches: vec![],
        patch_attempts: vec![],
        browser_reviews: vec![],
        deferred_requests: vec![],
        artifacts: vec![],
        resolution_receipts: None,
        maintenance_error: None,
        epoch: Some(0),
        extra: Extra::new(),
    }
}

/// Parses a stored document, refusing anything that is not a v2 checkout of this identity.
pub fn decode(saved: &str, checkout: &CheckoutContext) -> Result<CheckoutState> {
    let value: serde_json::Value = serde_json::from_str(saved)?;
    ensure!(
        value.get("schema").and_then(|s| s.as_str()) == Some(SCHEMA),
        "Unsupported Code Beaver checkout data; refusing to overwrite it"
    );
    let mut state: CheckoutState = serde_json::from_value(value)?;
    let epoch = state.epoch.unwrap_or(0);
    ensure!(epoch >= 0, "Invalid checkout reset epoch; refusing to overwrite it");
    state.epoch = Some(epoch);
    if state.canonical_directory != checkout.canonical_directory || state.checkout_id != checkout.checkout_id {
        bail!("Checkout identity mismatch; refusing to expose or mutate its findings");
    }
    Ok(state)
}

pub fn epoch(state: &CheckoutState) -> i64 {
    state.epoch.unwrap_or(0)
}

/// Upgrades older saved shapes in place; returns true when anything changed.
pub fn migrate(state: &mut CheckoutState) -> bool {
    let mut changed = false;
    // Reviews saved before origins existed were taken in this checkout, on its branch.
    let scope = state.scope_ref.clone().filter(|s| !s.is_empty());
    for review in state.reviews.iter_mut() {
        if review.origin.is_none() {
            if let Some(branch) = &scope {
                review.origin = Some(ReviewOrigin {
                    branch: branch.clone(),
                    worktree: state.canonical_directory.clone(),
                    linked_worktree: false,
                    head_commit: review.head_ref.clone(),
                });
                changed = true;
            }
        }
        if review.project_id.is_none() && state.project_id.is_some() {
            review.project_id = state.project_id.clone();
            changed = true;
        }
    }
    let with_choice = |finding: &mut Finding, changed: &mut bool| {
        if finding.fix_choice.is_none() {
            let steering = finding
                .directive
                .as_ref()
                .is_some_and(|d| d.kind == DirectiveKind::Custom && !d.text.trim().is_empty());
            finding.fix_choice = Some(if steering { FixChoice::Steering } else { FixChoice::Recommended });
            *changed = true;
        }
    };
    for finding in &mut state.findings {
        with_choice(finding, &mut changed);
    }
    for review in state.reviews.iter_mut() {
        if review.is_captured() && review.dissolve_at.is_none() {
            review.dissolve_at = Some(review.created_at + DEFAULT_REVIEW_DISSOLVE_DAYS * DAY_MS);
            changed = true;
        }
        for finding in &mut review.findings {
            with_choice(finding, &mut changed);
        }
    }
    let before = state.dispatches.len();
    state
        .dispatches
        .retain(|d| !d.extra.contains_key("agentId") && !d.extra.contains_key("childSessionId"));
    changed |= before != state.dispatches.len();
    for request in &mut state.review_requests {
        if request.extra.remove("childSessionId").is_some() {
            if request.status.is_active() {
                request.status = RequestStatus::Cancelled;
                request.message = "This review ran in a retired review child session that is no longer tracked; its late publication is not accepted. Start a new review.".into();
            }
            changed = true;
        }
    }
    changed
}

/// A review view with no open member findings is dissolved; findings and evidence stay.
pub fn dissolve_empty_reviews(state: &mut CheckoutState, now: Millis) {
    let open: HashSet<&str> = state
        .findings
        .iter()
        .filter(|f| f.state == FindingState::Open)
        .map(|f| f.id.as_str())
        .collect();
    let mut dissolve = Vec::new();
    for (index, review) in state.reviews.iter().enumerate() {
        if review.is_captured()
            && review.dissolved_at.is_none()
            && !review.summary.finding_ids.iter().any(|id| open.contains(id.as_str()))
        {
            dissolve.push(index);
        }
    }
    for index in dissolve {
        state.reviews[index].dissolved_at = Some(now);
    }
}

fn prune_finding(finding: &mut Finding, live: &HashSet<String>, retention: Millis, now: Millis) {
    let mut changed = false;
    if finding.resolution.as_ref().is_some_and(|r| r.at + retention <= now) {
        finding.resolution = None;
        changed = true;
    }
    if finding.assessment.as_ref().is_some_and(|a| a.at + retention <= now) {
        finding.assessment = None;
        changed = true;
    }
    finding.occurrences.retain(|o| live.contains(&o.review_id));
    finding.history.retain(|h| h.at + retention > now);
    if finding.directive.as_ref().is_some_and(|d| d.updated_at + retention <= now) {
        finding.directive = None;
        changed = true;
    }
    if finding.patch.as_ref().is_some_and(|p| p.created_at + retention <= now) {
        finding.patch = None;
        changed = true;
    }
    if finding.deferred.as_ref().is_some_and(|d| d.created_at + retention <= now) {
        finding.deferred = None;
        changed = true;
    }
    if changed {
        finding.version += 1;
    }
}

/// Applies the checkout's retention window and dissolution deadlines.
pub fn retain(state: &mut CheckoutState, now: Millis) {
    let retention = retention_ms(&state.settings);
    if let Some(receipts) = state.resolution_receipts.as_mut() {
        receipts.retain(|r| r.at + retention > now);
    }
    state.reviews.retain(|r| r.expires_at > now);
    for review in state.reviews.iter_mut().filter(|r| r.is_captured()) {
        let at = dissolve_deadline(review);
        if review.dissolved_at.is_none() && at <= now {
            review.dissolved_at = Some(at);
        }
    }
    state.review_requests.retain(|r| r.created_at + retention > now);
    for request in &mut state.review_requests {
        if request.snapshot.as_ref().is_some_and(|s| s.captured_at + retention <= now) {
            request.snapshot = None;
        }
    }
    let live: HashSet<String> = state.reviews.iter().map(|r| r.id.clone()).collect();
    for finding in &mut state.findings {
        prune_finding(finding, &live, retention, now);
    }
    for review in &mut state.reviews {
        for finding in &mut review.findings {
            prune_finding(finding, &live, retention, now);
        }
    }
    state.findings.retain(|f| !f.occurrences.is_empty());
    dissolve_empty_reviews(state, now);
    state.dispatches.retain(|d| d.at + retention > now);
    state
        .patch_attempts
        .retain(|a| a.created_at + retention > now || a.status == "applying" || a.status == "uncertain");
    state.browser_reviews.retain(|link| {
        let expires = link.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);
        let review = link.get("reviewId").and_then(|v| v.as_str()).unwrap_or("");
        expires > now && live.contains(review)
    });
    state.deferred_requests.retain(|r| r.created_at + retention > now);
}

/// The reviews shown to users: retired audits are left out.
pub fn captured_reviews(state: &CheckoutState) -> impl Iterator<Item = &Review> {
    state.reviews.iter().filter(|r| r.is_captured())
}

//! Checkout documents over any key/document storage: loading (with upgrades and retention),
//! guarded writes, and the two compound writes reviews need (publish, reserve).
//!
//! Callers serialize access per checkout (the daemon is the single writer); every write here
//! re-checks the caller's revision and reset epoch against the stored document.

use crate::finding::{draft_identity, finding_identity, record_occurrence, validate_draft};
use crate::model::*;
use crate::policy::{deadline, DEFAULT_REVIEW_DISSOLVE_DAYS};
use crate::state::{decode, dissolve_empty_reviews, epoch, initial_state, migrate, retain};
use crate::{bail, ensure, Result};
use std::collections::{BTreeMap, HashSet};

/// Where documents live. One document per checkout id.
pub trait DocStore {
    fn load(&self, checkout_id: &str) -> Result<Option<String>>;
    fn save(&self, checkout_id: &str, canonical_directory: &str, document: &str) -> Result<()>;
}

/// Guards a write: the caller's view (revision, epoch) must still be current.
#[derive(Debug, Clone, Copy, Default)]
pub struct Expect {
    pub revision: Option<i64>,
    pub epoch: Option<i64>,
}

pub struct Checkouts<'a, S: DocStore> {
    pub store: &'a S,
    pub now: Millis,
}

impl<'a, S: DocStore> Checkouts<'a, S> {
    pub fn new(store: &'a S, now: Millis) -> Self {
        Checkouts { store, now }
    }

    /// Loads, upgrades and applies retention; persists only if that changed a saved document.
    pub fn load(&self, checkout: &CheckoutContext) -> Result<CheckoutState> {
        let saved = self.store.load(&checkout.checkout_id)?;
        let Some(saved) = saved else { return Ok(initial_state(checkout)) };
        let mut state = decode(&saved, checkout)?;
        let migrated = migrate(&mut state);
        let before = serde_json::to_string(&state)?;
        retain(&mut state, self.now);
        if migrated || before != serde_json::to_string(&state)? {
            state.revision += 1;
            self.persist(&state)?;
        }
        Ok(state)
    }

    fn persist(&self, state: &CheckoutState) -> Result<()> {
        self.store
            .save(&state.checkout_id, &state.canonical_directory, &serde_json::to_string(state)?)
    }

    pub fn get(&self, checkout: &CheckoutContext, expected_epoch: Option<i64>) -> Result<CheckoutState> {
        let state = self.load(checkout)?;
        if let Some(expected) = expected_epoch {
            ensure!(expected == epoch(&state), "Checkout was reset; refresh before continuing");
        }
        Ok(state)
    }

    /// Runs `update` against the current document and saves it if anything changed.
    pub fn mutate<T>(
        &self,
        checkout: &CheckoutContext,
        expect: Expect,
        update: impl FnOnce(&mut CheckoutState) -> Result<T>,
    ) -> Result<(CheckoutState, T)> {
        let mut state = self.load(checkout)?;
        if let Some(expected) = expect.epoch {
            ensure!(expected == epoch(&state), "Checkout was reset; refresh before continuing");
        }
        if let Some(expected) = expect.revision {
            ensure!(expected == state.revision, "Findings changed; refresh and try again.");
        }
        let before = serde_json::to_string(&state)?;
        let result = update(&mut state)?;
        dissolve_empty_reviews(&mut state, self.now);
        if before != serde_json::to_string(&state)? {
            state.revision += 1;
            self.persist(&state)?;
        }
        Ok((state, result))
    }

    /// Replaces the document with an empty one under a new reset epoch.
    pub fn purge(&self, checkout: &CheckoutContext, confirmed: bool, expected_epoch: Option<i64>) -> Result<i64> {
        ensure!(confirmed, "Explicit purge confirmation is required");
        let state = self.get(checkout, expected_epoch)?;
        ensure!(
            !state.patch_attempts.iter().any(|a| a.status == "applying" || a.status == "uncertain")
                && !state.review_requests.iter().any(|r| r.status.is_active()),
            "Cancel or settle active review requests and patch attempts before purging checkout data"
        );
        let mut fresh = initial_state(checkout);
        fresh.epoch = Some(epoch(&state) + 1);
        self.persist(&fresh)?;
        Ok(fresh.epoch.unwrap())
    }

    /// Records a published review, merging its findings into the checkout pool. Idempotent per id.
    pub fn append_review(&self, checkout: &CheckoutContext, publication: Review, expected_epoch: Option<i64>) -> Result<(CheckoutState, Vec<String>)> {
        ensure!(
            matches!(publication.kind.as_deref(), None | Some("review"))
                && !publication.source_fingerprint.is_empty()
                && publication.source_fingerprint != "no-captured-diff"
                && [
                    "working-tree", "branch", "commit", "all-vs-base", "uncommitted", "committed-vs-base", "range",
                    "snapshot"
                ]
                .contains(&publication.scope.mode.as_str()),
            "Only captured review publications are supported"
        );
        ensure!(publication.checkout_id == checkout.checkout_id, "Review belongs to another checkout");
        ensure!(
            publication.created_at <= self.now && publication.expires_at > self.now,
            "Review creation time is in the future or its source has expired"
        );
        for finding in &publication.findings {
            let draft = draft_of(finding);
            let errors = validate_draft(&draft);
            ensure!(errors.is_empty(), "{}", errors.join("; "));
            if let Some(patch) = &finding.patch {
                ensure!(patch.source_review_id == publication.id, "Patch belongs to a different review");
            }
        }
        let now = self.now;
        self.mutate(checkout, Expect::default(), move |state| {
            if let Some(expected) = expected_epoch {
                ensure!(expected == epoch(state), "Checkout was reset before publication");
            }
            if let Some(existing) = state.reviews.iter().find(|r| r.id == publication.id) {
                ensure!(
                    existing.source_fingerprint == publication.source_fingerprint,
                    "Review identity already belongs to another snapshot"
                );
                return Ok(existing.summary.finding_ids.clone());
            }
            ensure!(publication.dissolved_at.is_none(), "A new review cannot already be dissolved");
            let dissolve_at = match publication.dissolve_at {
                Some(at) => at,
                None => deadline(
                    publication.created_at,
                    state.settings.review_dissolve_days.unwrap_or(DEFAULT_REVIEW_DISSOLVE_DAYS),
                )?,
            };
            if let Some(request_id) = &publication.source_request_id {
                let request = state
                    .review_requests
                    .iter()
                    .find(|r| &r.id == request_id && r.session_id == publication.source_session_id);
                let Some(snapshot) = request.filter(|r| r.status.is_active()).and_then(|r| r.snapshot.as_ref()) else {
                    bail!("Review request is expired, cancelled, completed, or owned by another session")
                };
                ensure!(
                    snapshot.source_fingerprint == publication.source_fingerprint
                        && snapshot.captured_patch == publication.captured_patch
                        && snapshot.captured_at == publication.created_at
                        && snapshot.scope == publication.scope,
                    "Publication does not match the captured source"
                );
                if snapshot.scope.mode != "snapshot" {
                    ensure!(
                        publication.findings.iter().all(|f| snapshot.changed_files.contains(&f.file)),
                        "Finding is outside the captured file selection"
                    );
                }
            }
            let mut ids = Vec::new();
            let mut captured = Vec::new();
            let mut identities = HashSet::new();
            for incoming in &publication.findings {
                let draft = draft_of(incoming);
                let identity = draft_identity(&draft);
                ensure!(identities.insert(identity.clone()), "Duplicate finding identity in publication");
                let index = match state.findings.iter().position(|f| finding_identity(f) == identity) {
                    Some(index) => index,
                    None => {
                        let id = format!("CB-{:04}", state.next_finding_number);
                        state.next_finding_number += 1;
                        let mut created = Finding::from_draft(&draft, id, publication.created_at);
                        created.occurrences.clear();
                        state.findings.push(created);
                        state.findings.len() - 1
                    }
                };
                let current = &mut state.findings[index];
                let latest = current
                    .occurrences
                    .iter()
                    .map(|o| o.at)
                    .fold(current.created_at, i64::max);
                let occurrence = FindingOccurrence {
                    review_id: publication.id.clone(),
                    session_id: publication.source_session_id.clone(),
                    at: publication.created_at,
                    source_fingerprint: Some(publication.source_fingerprint.clone()),
                };
                record_occurrence(current, occurrence.clone());
                if publication.created_at > latest {
                    current.file = draft.file.clone();
                    current.line = draft.line.clone();
                    current.severity = draft.severity;
                    current.title = draft.title.clone();
                    current.kind = draft.kind;
                    current.context = draft.context.clone();
                    current.problem = draft.problem.clone();
                    current.violation = draft.violation.clone();
                    current.proposed_fix = draft.proposed_fix.clone();
                    current.risks = draft.risks.clone();
                    current.patch = draft.patch.clone();
                    current.version += 1;
                }
                ids.push(current.id.clone());
                // The snapshot describes this publication, never the latest aggregate.
                let mut frozen = Finding::from_draft(&draft, current.id.clone(), publication.created_at);
                frozen.occurrences = vec![occurrence];
                captured.push(frozen);
            }
            let mut counts = BTreeMap::from([("High".to_string(), 0), ("Medium".into(), 0), ("Low".into(), 0)]);
            for finding in &captured {
                *counts.entry(finding.severity.as_str().to_string()).or_insert(0) += 1;
            }
            let mut snapshot = publication.clone();
            snapshot.dissolve_at = Some(dissolve_at);
            snapshot.summary = ReviewSummary {
                counts,
                finding_ids: ids.clone(),
                statement: publication.summary.statement.clone(),
            };
            snapshot.findings = captured;
            state.reviews.push(snapshot);
            if let Some(request) = state.review_requests.iter_mut().find(|r| {
                Some(&r.id) == publication.source_request_id.as_ref()
                    && r.session_id == publication.source_session_id
                    && r.status.is_active()
            }) {
                request.status = RequestStatus::Completed;
                request.message =
                    format!("Review completed ({} finding{}).", ids.len(), if ids.len() == 1 { "" } else { "s" });
            }
            let _ = now;
            Ok(ids)
        })
    }

    /// Persists a review request before any side effect, so a replay never launches twice.
    /// Returns the request that now stands for this session and whether it is new.
    pub fn reserve_request(&self, checkout: &CheckoutContext, request: ReviewRequest) -> Result<(ReviewRequest, bool)> {
        ensure!(
            request.status == RequestStatus::Uncertain,
            "Review requests must be reserved in an uncertain state before launch"
        );
        let (_, result) = self.mutate(checkout, Expect::default(), |state| {
            if let Some(existing) = state.review_requests.iter().find(|r| r.id == request.id) {
                return Ok((existing.clone(), false));
            }
            let pending = state
                .review_requests
                .iter()
                .filter(|r| r.session_id == request.session_id && r.status.is_active())
                .max_by_key(|r| r.created_at);
            if let Some(pending) = pending {
                return Ok((pending.clone(), false));
            }
            state.review_requests.push(request.clone());
            Ok((request, true))
        })?;
        Ok(result)
    }

    pub fn update_request(
        &self,
        checkout: &CheckoutContext,
        request_id: &str,
        update: impl FnOnce(&mut ReviewRequest) -> Result<()>,
    ) -> Result<CheckoutState> {
        let (state, _) = self.mutate(checkout, Expect::default(), |state| {
            let Some(request) = state.review_requests.iter_mut().find(|r| r.id == request_id) else {
                bail!("Review request receipt expired or unavailable")
            };
            update(request)
        })?;
        Ok(state)
    }
}

/// The reviewer's view of a stored finding.
pub fn draft_of(finding: &Finding) -> FindingDraft {
    FindingDraft {
        file: finding.file.clone(),
        line: finding.line.clone(),
        severity: finding.severity,
        title: finding.title.clone(),
        kind: finding.kind,
        context: finding.context.clone(),
        problem: finding.problem.clone(),
        violation: finding.violation.clone(),
        proposed_fix: finding.proposed_fix.clone(),
        patch: finding.patch.clone(),
        risks: finding.risks.clone(),
    }
}

/// An in-memory store for tests and tools.
#[derive(Default)]
pub struct MemoryStore {
    pub docs: std::cell::RefCell<BTreeMap<String, String>>,
}

impl DocStore for MemoryStore {
    fn load(&self, checkout_id: &str) -> Result<Option<String>> {
        Ok(self.docs.borrow().get(checkout_id).cloned())
    }
    fn save(&self, checkout_id: &str, _dir: &str, document: &str) -> Result<()> {
        self.docs.borrow_mut().insert(checkout_id.into(), document.into());
        Ok(())
    }
}

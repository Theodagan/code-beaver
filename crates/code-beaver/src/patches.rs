//! Previewing and applying a finding's exact patch inside its checkout. The rules are the
//! original plugin's: the whole patch applies or none of it; every context line must match
//! exactly; the files must be unchanged since the preview the user confirmed; every attempt
//! is recorded in `patchAttempts` before any file is written, and a lost outcome is recovered
//! by comparing file hashes, never by rolling back.

use cb_core::finding::{transition, Transition};
use cb_core::model::{CheckoutContext, FindingState, Millis, PatchAttempt, PatchFile};
use cb_core::patch::{apply_hunks_exactly, parse_exact_patch, validate_relative_file};
use cb_core::service::sha256_hex;
use cb_core::state::captured_reviews;
use cb_core::store::{Checkouts, DocStore, Expect};
use cb_core::{bail, ensure, Error, Result};
use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;

const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;

fn assert_no_writer(state: &cb_core::model::CheckoutState) -> Result<()> {
    ensure!(
        !state.patch_attempts.iter().any(|a| a.status == "applying" || a.status == "uncertain"),
        "A Code Beaver patch is already being applied to this checkout, or its outcome is uncertain. Inspect it before continuing."
    );
    Ok(())
}

/// A checkout file's text and hash, refusing symlinks anywhere on its path and oversized files.
pub fn read_safe_text(directory: &str, file: &str) -> Result<(PathBuf, String, String)> {
    validate_relative_file(file)?;
    let root = std::fs::canonicalize(directory).map_err(|e| Error::new(format!("Checkout unavailable: {e}")))?;
    let mut current = root.clone();
    for part in file.split('/') {
        current.push(part);
        let meta = std::fs::symlink_metadata(&current).map_err(|e| Error::new(format!("{file}: {e}")))?;
        ensure!(!meta.file_type().is_symlink(), "Symlink patch targets are unsupported: {file}");
    }
    let meta = std::fs::symlink_metadata(&current).map_err(|e| Error::new(format!("{file}: {e}")))?;
    ensure!(meta.is_file() && meta.len() <= MAX_FILE_BYTES, "Unsupported patch target: {file}");
    let bytes = std::fs::read(&current).map_err(|e| Error::new(format!("{file}: {e}")))?;
    let hash = sha256_hex(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| Error::new(format!("{file} is not UTF-8 text")))?;
    Ok((current, text, hash))
}

struct Planned {
    path: PathBuf,
    file: PatchFile,
    updated: String,
}

fn plan(directory: &str, diff: &str) -> Result<Vec<Planned>> {
    parse_exact_patch(diff)?
        .iter()
        .map(|patch| {
            let (path, original, before) = read_safe_text(directory, &patch.file)?;
            let updated = apply_hunks_exactly(&original, patch)?;
            let after = sha256_hex(updated.as_bytes());
            Ok(Planned { path, file: PatchFile { file: patch.file.clone(), before, after }, updated })
        })
        .collect()
}

/// What applying the finding's patch would change, with the hashes the user confirms.
pub fn preview<S: DocStore>(checkouts: &Checkouts<'_, S>, checkout: &CheckoutContext, finding_id: &str) -> Result<Value> {
    let state = checkouts.get(checkout, None)?;
    assert_no_writer(&state)?;
    let Some(finding) = state.findings.iter().find(|f| f.id == finding_id) else { bail!("Finding expired or unavailable") };
    let Some(patch) = finding.patch.as_ref().filter(|_| finding.state == FindingState::Open) else {
        bail!("No current executable patch for this open finding")
    };
    let Some(review) = captured_reviews(&state).find(|r| r.id == patch.source_review_id) else {
        bail!("Patch source review has expired")
    };
    let planned = plan(&checkout.canonical_directory, &patch.diff)?;
    if review.scope.mode != "snapshot" {
        ensure!(
            planned.iter().all(|p| review.changed_files.contains(&p.file.file)),
            "Patch includes files outside its source review"
        );
    }
    Ok(json!({
        "findingId": finding.id,
        "findingVersion": finding.version,
        "diffHash": sha256_hex(patch.diff.as_bytes()),
        "files": planned.iter().map(|p| &p.file).collect::<Vec<_>>(),
        "diff": patch.diff,
    }))
}

pub struct ApplyInput {
    pub session_id: String,
    pub action_id: String,
    pub finding_id: String,
    pub expected_version: i64,
    pub diff_hash: String,
    pub files: Vec<PatchFile>,
    pub confirmed: bool,
}

/// Writes every file of the patch (temporary file + rename each), after re-checking that each
/// one still has the content the user previewed.
fn write_all(planned: &[Planned]) -> Result<()> {
    for p in planned {
        let dir = p.path.parent().ok_or_else(|| Error::new("Patch target has no directory"))?;
        let name = p.path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
        let temp = dir.join(format!(".{name}.code-beaver-{}.tmp", std::process::id()));
        let permissions = std::fs::metadata(&p.path).map(|m| m.permissions()).ok();
        let result = (|| -> std::io::Result<()> {
            let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
            out.write_all(p.updated.as_bytes())?;
            out.sync_all()?;
            if let Some(permissions) = permissions {
                std::fs::set_permissions(&temp, permissions)?;
            }
            std::fs::rename(&temp, &p.path)
        })();
        if let Err(e) = result {
            let _ = std::fs::remove_file(&temp);
            bail!("Could not write {}: {e}", p.file.file)
        }
    }
    Ok(())
}

pub fn apply<S: DocStore>(checkouts: &Checkouts<'_, S>, checkout: &CheckoutContext, input: &ApplyInput, now: Millis) -> Result<PatchAttempt> {
    ensure!(input.confirmed, "Explicit whole-patch confirmation is required");
    let id = format!("patch-{}", &sha256_hex(format!("{}:{}", input.session_id, input.action_id))[..24]);
    let initial = checkouts.get(checkout, None)?;
    if let Some(previous) = initial.patch_attempts.iter().find(|a| a.id == id) {
        ensure!(
            previous.source_session_id == input.session_id && previous.finding_id == input.finding_id && previous.diff_hash == input.diff_hash,
            "Patch action ID belongs to another request"
        );
        // A replay settles an attempt whose outcome was lost.
        return recover(checkouts, checkout, &previous.id, now);
    }
    let proposal = preview(checkouts, checkout, &input.finding_id)?;
    let files: Vec<PatchFile> = serde_json::from_value(proposal["files"].clone())?;
    ensure!(
        proposal["findingVersion"] == json!(input.expected_version) && proposal["diffHash"] == json!(input.diff_hash) && files == input.files,
        "Patch or original content changed after preview; preview it again"
    );
    let diff = proposal["diff"].as_str().unwrap_or_default().to_string();
    let attempt = PatchAttempt {
        id: id.clone(),
        finding_id: input.finding_id.clone(),
        finding_version: input.expected_version,
        source_session_id: input.session_id.clone(),
        diff_hash: input.diff_hash.clone(),
        files: files.clone(),
        status: "applying".into(),
        created_at: now,
    };
    checkouts.mutate(checkout, Expect::default(), |state| {
        assert_no_writer(state)?;
        ensure!(
            state.findings.iter().any(|f| f.id == input.finding_id && f.version == input.expected_version && f.state == FindingState::Open),
            "Finding changed before patch admission"
        );
        state.patch_attempts.push(attempt.clone());
        Ok(())
    })?;
    let written = plan(&checkout.canonical_directory, &diff).and_then(|planned| {
        ensure!(
            planned.iter().map(|p| &p.file).eq(files.iter()),
            "Source changed immediately before application"
        );
        write_all(&planned)
    });
    let recovered = recover(checkouts, checkout, &id, now)?;
    match written {
        Err(cause) if recovered.status == "failed" => Err(cause),
        _ => Ok(recovered),
    }
}

/// Settles an attempt from the files themselves: applied, untouched (failed), or uncertain.
pub fn recover<S: DocStore>(checkouts: &Checkouts<'_, S>, checkout: &CheckoutContext, attempt_id: &str, now: Millis) -> Result<PatchAttempt> {
    let state = checkouts.get(checkout, None)?;
    let Some(attempt) = state.patch_attempts.iter().find(|a| a.id == attempt_id).cloned() else {
        bail!("Patch attempt unavailable")
    };
    if attempt.status == "applied" || attempt.status == "failed" {
        return Ok(attempt);
    }
    let hashes: Vec<Option<String>> =
        attempt.files.iter().map(|f| read_safe_text(&checkout.canonical_directory, &f.file).ok().map(|(_, _, h)| h)).collect();
    let applied = hashes.iter().zip(&attempt.files).all(|(h, f)| h.as_deref() == Some(f.after.as_str()));
    let untouched = hashes.iter().zip(&attempt.files).all(|(h, f)| h.as_deref() == Some(f.before.as_str()));
    let (_, saved) = checkouts.mutate(checkout, Expect::default(), |current| {
        let saved = current.patch_attempts.iter_mut().find(|a| a.id == attempt_id).expect("attempt exists");
        saved.status = if applied { "applied" } else if untouched { "failed" } else { "uncertain" }.into();
        let saved = saved.clone();
        if applied {
            if let Some(finding) = current
                .findings
                .iter_mut()
                .find(|f| f.id == saved.finding_id && f.version == saved.finding_version && f.state == FindingState::Open)
            {
                transition(
                    finding,
                    Transition {
                        state: FindingState::Fixed,
                        actor: "user",
                        reason: Some("User-accepted exact patch; no test verification claimed"),
                        evidence: None,
                        at: now,
                        verified: false,
                    },
                )?;
            }
        }
        Ok(saved)
    })?;
    Ok(saved)
}

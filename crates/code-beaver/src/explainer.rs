//! Publishing a finding's visual explainer: validate the agent's spec, read the real code of
//! every frame from the checkout, render the chosen outputs into `.code-beaver/explainers/`, and
//! keep the spec (with the code it showed) on the finding for the panels.

use crate::patches::read_safe_text;
use cb_core::explain::{self, Resolved, Subject, DEFAULT_OUTPUTS};
use cb_core::model::{CheckoutContext, Finding};
use cb_core::store::{Checkouts, DocStore, Expect};
use cb_core::{bail, ensure, Error, Result};
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;

pub const FOLDER: &str = ".code-beaver/explainers";

pub fn subject(finding: &Finding, created_at: &str) -> Subject {
    Subject {
        id: finding.id.clone(),
        title: finding.title.clone(),
        severity: finding.severity.as_str().into(),
        file: finding.file.clone(),
        line: finding.line.to_string(),
        problem: finding.problem.clone(),
        patch: finding.patch.as_ref().map(|p| p.diff.clone()),
        created_at: created_at.into(),
    }
}

/// Writes `<checkout>/.code-beaver/explainers/<name>` (replacing the previous one), refusing
/// symlinked folders. Returns the checkout-relative path.
fn write(directory: &str, name: &str, content: &[u8]) -> Result<String> {
    let mut current = Path::new(directory).to_path_buf();
    for part in FOLDER.split('/') {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) => ensure!(meta.is_dir() && !meta.file_type().is_symlink(), "{FOLDER} must be a real directory"),
            Err(_) => std::fs::create_dir(&current).map_err(|e| Error::new(format!("Could not create {}: {e}", current.display())))?,
        }
    }
    let target = current.join(name);
    let temp = current.join(format!(".{name}.tmp"));
    let mut file = std::fs::File::create(&temp).map_err(|e| Error::new(format!("Could not write {name}: {e}")))?;
    file.write_all(content).map_err(|e| Error::new(e.to_string()))?;
    std::fs::rename(&temp, &target).map_err(|e| Error::new(e.to_string()))?;
    Ok(format!("{FOLDER}/{name}"))
}

pub fn publish<S: DocStore>(
    checkouts: &Checkouts<'_, S>,
    checkout: &CheckoutContext,
    finding_id: &str,
    spec: &Value,
    actor: &str,
    date: &str,
    now: i64,
) -> Result<Value> {
    let spec = explain::parse(spec)?;
    let state = checkouts.get(checkout, None)?;
    let Some(finding) = state.findings.iter().find(|f| f.id == finding_id).cloned() else { bail!("Finding expired or unavailable") };
    let mut frames: Vec<Resolved> = Vec::new();
    for (i, frame) in spec.frames.iter().enumerate() {
        let (_, text, _) = read_safe_text(&checkout.canonical_directory, &frame.file)
            .map_err(|e| Error::new(format!("frames[{i}]: {}", e.0)))?;
        frames.push(explain::resolve(frame, &text, explain::language_of(&frame.file)).map_err(|e| Error::new(format!("frames[{i}]: {}", e.0)))?);
    }
    let outputs: Vec<String> = state
        .settings
        .extra
        .get("explainerOutputs")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_else(|| DEFAULT_OUTPUTS.iter().map(|s| s.to_string()).collect());
    let subject = subject(&finding, date);
    let mut written = serde_json::Map::new();
    for output in &outputs {
        let (name, bytes) = match output.as_str() {
            "html" => (format!("{}.html", finding.id), explain::html(&subject, &spec, &frames).into_bytes()),
            "markdown" => (format!("{}.md", finding.id), explain::markdown(&subject, &spec, &frames).into_bytes()),
            "excalidraw" => (format!("{}.excalidraw", finding.id), serde_json::to_vec_pretty(&explain::excalidraw(&subject, &spec, &frames))?),
            _ => continue,
        };
        written.insert(output.clone(), json!(write(&checkout.canonical_directory, &name, &bytes)?));
    }
    let record = json!({ "spec": spec, "frames": frames, "outputs": written, "actor": actor, "createdAt": now });
    checkouts.mutate(checkout, Expect::default(), |state| {
        let Some(current) = state.findings.iter_mut().find(|f| f.id == finding_id) else { bail!("Finding expired or unavailable") };
        current.extra.insert("explainer".into(), record.clone());
        Ok(())
    })?;
    Ok(json!({ "findingId": finding_id, "outputs": written, "frames": frames.len() }))
}

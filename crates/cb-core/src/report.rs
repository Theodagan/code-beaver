//! Review reports as reviewers submit them: a closed JSON format, validated field by field,
//! and rendered deterministically (no model calls) to Markdown.
//!
//! Finding fields keep the reviewer-facing names verbatim, including `fix_suggestion`.

use crate::{bail, Result};
use serde_json::{Map, Value};

pub const FINDING_ANCHOR_LANGUAGE: &str = "code-beaver-finding";
const SEVERITIES: [&str; 3] = ["High", "Medium", "Low"];
const FINDING_TYPES: [&str; 5] = ["bug", "security", "logic", "standards", "unspecified"];
const STEERING_STATUSES: [&str; 3] = ["Pass", "Fail", "Warn"];
const SCOPE_MODES: [&str; 3] = ["branch", "commit", "working-tree"];

struct Labels {
    report_title: &'static str,
    summary: &'static str,
    steering: &'static str,
    steering_docs: &'static str,
    files_loaded: &'static str,
    status: &'static str,
    changes: &'static str,
    file: &'static str,
    purpose: &'static str,
    findings: &'static str,
    context: &'static str,
    problem: &'static str,
    violation: &'static str,
    fix_suggestion: &'static str,
    testing: &'static str,
    next_steps: &'static str,
    clean: &'static str,
    clean_label: &'static str,
    yes: &'static str,
    no: &'static str,
    none: &'static str,
    risks: &'static str,
}

const EN: Labels = Labels {
    report_title: "Code Review",
    summary: "Summary",
    steering: "Steering Compliance",
    steering_docs: "Steering Docs",
    files_loaded: "Files Loaded",
    status: "Status",
    changes: "Changes Overview",
    file: "File",
    purpose: "Purpose",
    findings: "Findings",
    context: "Context",
    problem: "Problem",
    violation: "Violation",
    fix_suggestion: "Fix Suggestion",
    testing: "Testing Advice",
    next_steps: "Next Steps",
    clean: "No findings — the branch looks clean.",
    clean_label: "Residual risk and test gaps",
    yes: "Yes",
    no: "No",
    none: "none",
    risks: "Risks if left unfixed",
};

const FR: Labels = Labels {
    report_title: "Revue de code",
    summary: "Résumé",
    steering: "Conformité aux consignes",
    steering_docs: "Consignes détectées",
    files_loaded: "Fichiers chargés",
    status: "Statut",
    changes: "Aperçu des changements",
    file: "Fichier",
    purpose: "Objet",
    findings: "Constats",
    context: "Contexte",
    problem: "Problème",
    violation: "Violation",
    fix_suggestion: "Suggestion de correctif",
    testing: "Conseils de test",
    next_steps: "Prochaines étapes",
    clean: "Aucun constat — la branche semble saine.",
    clean_label: "Risques résiduels et tests manquants",
    yes: "Oui",
    no: "Non",
    none: "aucun",
    risks: "Risques sans correction",
};

fn labels(language: &str) -> &'static Labels {
    if language == "fr" {
        &FR
    } else {
        &EN
    }
}

fn non_empty(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
}

fn string_array(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_array)
        .is_some_and(|items| items.iter().all(|item| non_empty(Some(item))))
}

fn keys(value: Option<&Value>) -> Option<Vec<&str>> {
    value.and_then(Value::as_object).map(|o| o.keys().map(String::as_str).collect())
}

fn severity_rank(value: Option<&Value>) -> Option<usize> {
    let s = value?.as_str()?;
    SEVERITIES.iter().position(|x| *x == s)
}

/// Accepts "en"/"fr" and the spelled-out "english"/"french" reviewers often write.
pub fn normalize_language(value: &mut Map<String, Value>) {
    let mapped = match value.get("language").and_then(Value::as_str) {
        Some("english") | Some("English") => "en",
        Some("french") | Some("French") | Some("français") => "fr",
        _ => return,
    };
    value.insert("language".into(), Value::String(mapped.into()));
}

/// Every problem with a submitted report, in the order a reviewer can fix them.
pub fn validate(input: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    let Some(object) = input.as_object() else {
        return vec!["Review input must be an object.".into()];
    };
    let allowed = [
        "scope", "language", "summary", "steering", "changes", "findings", "testingAdvice", "nextSteps", "clean",
        "date", "rootCauses",
    ];
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            errors.push(format!("Unknown review input field: {key}"));
        }
    }
    if let Some(date) = object.get("date") {
        let ok = date.as_str().is_some_and(|d| {
            d.len() == 10 && d.chars().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == '-' } else { c.is_ascii_digit() })
        });
        if !ok {
            errors.push("date must be a YYYY-MM-DD string.".into());
        }
    }

    match object.get("scope").and_then(Value::as_object) {
        None => errors.push("scope is required.".into()),
        Some(scope) => {
            for key in scope.keys() {
                if !["mode", "range", "label", "branch", "baseBranch", "paths"].contains(&key.as_str()) {
                    errors.push(format!("Unknown scope field: {key}"));
                }
            }
            let mode = scope.get("mode").and_then(Value::as_str).unwrap_or("");
            if !SCOPE_MODES.contains(&mode) {
                errors.push(format!("scope.mode must be one of {}.", SCOPE_MODES.join(", ")));
            }
            if (mode == "branch" || mode == "commit") && !non_empty(scope.get("range")) {
                errors.push(
                    "scope.range is required for branch and commit scopes (the exact comparison Sherlock inspected)."
                        .into(),
                );
            }
            if let Some(paths) = scope.get("paths") {
                let ok = paths.as_array().is_some_and(|list| {
                    !list.is_empty()
                        && list.iter().all(|entry| {
                            entry.as_str().is_some_and(|p| {
                                !p.trim().is_empty()
                                    && p.trim() == p
                                    && !p.starts_with('-')
                                    && !p.split(['/', '\\']).any(|part| part == "..")
                            })
                        })
                });
                if !ok {
                    errors.push("scope.paths must be a non-empty array of repository-relative paths (never options, absolute paths, or traversal).".into());
                }
            }
        }
    }

    let language = object.get("language").and_then(Value::as_str).unwrap_or("");
    if !["en", "fr"].contains(&language) {
        errors.push("language must be one of en, fr.".into());
    }
    if !non_empty(object.get("summary")) {
        errors.push("summary is required.".into());
    }

    match object.get("steering").and_then(Value::as_object) {
        None => errors.push("steering is required.".into()),
        Some(steering) => {
            for key in steering.keys() {
                if !["detected", "files", "status", "note"].contains(&key.as_str()) {
                    errors.push(format!("Unknown steering field: {key}"));
                }
            }
            let detected = steering.get("detected").and_then(Value::as_bool);
            if detected.is_none() {
                errors.push("steering.detected must be a boolean.".into());
            }
            if !string_array(steering.get("files")) {
                errors.push(
                    "steering.files must be an array of non-empty strings (empty list when not detected).".into(),
                );
            }
            let status = steering.get("status").and_then(Value::as_str).unwrap_or("");
            if !STEERING_STATUSES.contains(&status) {
                errors.push(format!("steering.status must be one of {}.", STEERING_STATUSES.join(", ")));
            }
            if steering.get("note").is_some() && !non_empty(steering.get("note")) {
                errors.push("steering.note must be a non-empty string when present.".into());
            }
            if detected != Some(true) && status == "Pass" {
                errors.push("steering.status Pass requires steering.detected true.".into());
            }
        }
    }

    match object.get("changes").and_then(Value::as_array) {
        None => errors.push("changes is required (an array).".into()),
        Some(changes) => {
            for change in changes {
                let k = keys(Some(change));
                if k.as_ref().map_or(true, |k| k.len() != 2 || k.iter().any(|key| *key != "file" && *key != "purpose")) {
                    errors.push("Each change entry must contain exactly file and purpose.".into());
                    continue;
                }
                if !non_empty(change.get("file")) || !non_empty(change.get("purpose")) {
                    errors.push("Change file and purpose must be non-empty strings.".into());
                }
            }
        }
    }

    let findings = object.get("findings").and_then(Value::as_array);
    match findings {
        None => errors.push("findings is required (an array, possibly empty for a clean review).".into()),
        Some(findings) => {
            let allowed = [
                "file", "line", "severity", "type", "title", "context", "problem", "violation", "fix_suggestion",
                "fixLanguage", "risks",
            ];
            for (index, finding) in findings.iter().enumerate() {
                let at = format!("finding {index}");
                let k = keys(Some(finding));
                if k.as_ref().map_or(true, |k| k.is_empty() || k.iter().any(|key| !allowed.contains(key))) {
                    errors.push(format!("{at}: unknown or missing fields (closed format: {}).", allowed.join(", ")));
                    continue;
                }
                for field in ["file", "title", "context", "problem", "violation", "fix_suggestion"] {
                    if !non_empty(finding.get(field)) {
                        errors.push(format!("{at}: {field} must be a non-empty string."));
                    }
                }
                let line = finding.get("line");
                let line_ok = line.and_then(Value::as_f64).is_some_and(|n| n.is_finite() && n >= 1.0) || non_empty(line);
                if !line_ok {
                    errors.push(format!(
                        "{at}: line must be a positive number or a non-empty string (number, range, or code line)."
                    ));
                }
                if severity_rank(finding.get("severity")).is_none() {
                    errors.push(format!("{at}: severity must be one of {}.", SEVERITIES.join(", ")));
                }
                if let Some(kind) = finding.get("type") {
                    if !kind.as_str().is_some_and(|k| FINDING_TYPES.contains(&k)) {
                        errors.push(format!("{at}: type must be one of {}.", FINDING_TYPES.join(", ")));
                    }
                }
                if finding.get("fixLanguage").is_some() && !non_empty(finding.get("fixLanguage")) {
                    errors.push(format!("{at}: fixLanguage must be a non-empty string when present."));
                }
                if let Some(risks) = finding.get("risks") {
                    if !string_array(Some(risks)) || risks.as_array().is_some_and(|r| r.is_empty()) {
                        errors.push(format!("{at}: risks must be nonempty consequence bullets."));
                    }
                }
            }
            for pair in findings.windows(2) {
                if severity_rank(pair[1].get("severity")) < severity_rank(pair[0].get("severity")) {
                    errors.push("findings must be ordered High, Medium, Low so severity headings group correctly.".into());
                }
            }
        }
    }

    if findings.is_some_and(|f| f.is_empty()) {
        match object.get("clean").and_then(Value::as_object) {
            None => errors.push(
                "clean { statement } is required when findings is empty (residual risks and testing gaps).".into(),
            ),
            Some(clean) => {
                for key in clean.keys() {
                    if key != "statement" {
                        errors.push(format!("Unknown clean field: {key}"));
                    }
                }
                if !non_empty(clean.get("statement")) {
                    errors.push("clean.statement must be a non-empty string (residual risks and missing test coverage).".into());
                }
            }
        }
        let advice = object.get("testingAdvice");
        if advice.and_then(Value::as_array).is_none_or(|a| a.is_empty()) {
            errors.push("testingAdvice must list the verification that was actually run for a no-findings review.".into());
        } else if let Some(advice) = advice {
            errors.extend(crate::advice::validate(advice));
        }
    } else if let Some(advice) = object.get("testingAdvice") {
        errors.extend(crate::advice::validate(advice));
    }
    if object.get("nextSteps").is_some() && !string_array(object.get("nextSteps")) {
        errors.push("nextSteps must be an array of non-empty strings.".into());
    }
    if object.get("clean").is_some() && findings.is_some_and(|f| !f.is_empty()) {
        errors.push("clean is only valid when findings is empty.".into());
    }

    if let Some(groups) = object.get("rootCauses") {
        match groups.as_array() {
            None => errors.push("rootCauses must be an array".into()),
            Some(groups) => {
                let count = findings.map_or(0, Vec::len) as i64;
                let mut seen = std::collections::HashSet::new();
                for group in groups {
                    let k = keys(Some(group));
                    let indexes = group.get("findingIndexes").and_then(Value::as_array);
                    if k.as_ref().map_or(true, |k| k.iter().any(|key| !["summary", "findingIndexes"].contains(key)))
                        || !non_empty(group.get("summary"))
                        || indexes.map_or(true, |i| i.len() < 2)
                    {
                        errors.push("Each root cause needs a summary and at least two findingIndexes".into());
                        continue;
                    }
                    for index in indexes.unwrap() {
                        let valid = index.as_i64().filter(|i| *i >= 0 && *i < count);
                        if valid.is_none() || !seen.insert(valid.unwrap()) {
                            errors.push("Invalid or duplicate root cause finding reference".into());
                        }
                    }
                }
            }
        }
    }
    errors
}

/// A validated report with defaults filled in.
#[derive(Debug, Clone)]
pub struct Record {
    pub value: Map<String, Value>,
}

impl Record {
    fn str(&self, key: &str) -> &str {
        self.value.get(key).and_then(Value::as_str).unwrap_or("")
    }
    pub fn language(&self) -> &str {
        self.str("language")
    }
    pub fn summary(&self) -> &str {
        self.str("summary")
    }
    pub fn findings(&self) -> &[Value] {
        self.value.get("findings").and_then(Value::as_array).map_or(&[], Vec::as_slice)
    }
    pub fn strings(&self, key: &str) -> Vec<String> {
        self.value
            .get(key)
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    }
    /// Testing advice items, plain or actionable.
    pub fn advice(&self) -> Vec<crate::advice::TestingAdvice> {
        crate::advice::items(self.value.get("testingAdvice"))
    }
    pub fn steering(&self) -> Option<&Map<String, Value>> {
        self.value.get("steering").and_then(Value::as_object)
    }
    pub fn changes(&self) -> Vec<(String, String)> {
        self.value
            .get("changes")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|c| {
                        let get = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                        (get("file"), get("purpose"))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// Validates and fills defaults (`date` is given by the caller so output stays deterministic).
pub fn create_record(mut input: Value, today: &str) -> Result<Record> {
    if let Some(object) = input.as_object_mut() {
        normalize_language(object);
    }
    let errors = validate(&input);
    if !errors.is_empty() {
        bail!("{}", errors.join("; "));
    }
    let mut value = input.as_object().cloned().unwrap_or_default();
    value.entry("testingAdvice").or_insert_with(|| Value::Array(vec![]));
    value.entry("nextSteps").or_insert_with(|| Value::Array(vec![]));
    value.entry("date").or_insert_with(|| Value::String(today.into()));
    Ok(Record { value })
}

fn blockquote(text: &str) -> String {
    text.split('\n').map(|line| format!("> {line}")).collect::<Vec<_>>().join("\n")
}

fn severity_label(severity: &str, language: &str) -> String {
    if language == "fr" {
        match severity {
            "High" => "Élevé",
            "Medium" => "Moyen",
            "Low" => "Faible",
            other => other,
        }
        .to_string()
    } else {
        severity.to_string()
    }
}

fn text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => {
            let f = n.as_f64().unwrap_or(0.0);
            if f.fract() == 0.0 {
                format!("{}", f as i64)
            } else {
                n.to_string()
            }
        }
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

fn indent(block: &str) -> String {
    block.split('\n').map(|line| format!("  {line}")).collect::<Vec<_>>().join("\n")
}

fn finding_body(finding: &Value, language: &str) -> String {
    let l = labels(language);
    let get = |k: &str| text(finding.get(k));
    let fix = get("fix_suggestion");
    let fix_block = match finding.get("fixLanguage").and_then(Value::as_str) {
        Some(lang) => format!("```{lang}\n{fix}\n```"),
        None => fix,
    };
    let mut lines = vec![
        format!("- **{}**:", l.context),
        format!("  - `{}:{}`: `{}`", get("file"), get("line"), get("context")),
        format!("- **{}**: {}", l.problem, get("problem")),
        format!("- **{}**: {}", l.violation, get("violation")),
        format!("- **{}**:", l.fix_suggestion),
        indent(&fix_block),
    ];
    if let Some(risks) = finding.get("risks").and_then(Value::as_array).filter(|r| !r.is_empty()) {
        lines.push(format!("- **{}**:", l.risks));
        for risk in risks {
            lines.push(format!("  - {}", text(Some(risk))));
        }
    }
    lines.join("\n")
}

fn finding_anchor(id: &str, scope: Option<&str>) -> String {
    match scope {
        Some(scope) => format!("```{FINDING_ANCHOR_LANGUAGE}\n{id}\nscope:{scope}\n```"),
        None => format!("```{FINDING_ANCHOR_LANGUAGE}\n{id}\n```"),
    }
}

/// The full Markdown report, optionally with one navigation anchor before each finding.
pub fn render_report(record: &Record, anchors: Option<&[String]>, scope: Option<&str>) -> String {
    let language = record.language();
    let l = labels(language);
    let mut lines: Vec<String> = vec![
        format!("# {}", l.report_title),
        String::new(),
        format!("## {}", l.summary),
        String::new(),
        blockquote(record.summary()),
        String::new(),
        format!("## {}", l.steering),
        String::new(),
    ];
    if let Some(steering) = record.steering() {
        let detected = steering.get("detected").and_then(Value::as_bool) == Some(true);
        lines.push(format!("- **{}**: {}", l.steering_docs, if detected { l.yes } else { l.no }));
        let files: Vec<String> = steering
            .get("files")
            .and_then(Value::as_array)
            .map(|f| f.iter().map(|v| text(Some(v))).collect())
            .unwrap_or_default();
        lines.push(format!(
            "- **{}**: {}",
            l.files_loaded,
            if files.is_empty() { l.none.to_string() } else { files.join(", ") }
        ));
        if let Some(note) = steering.get("note").and_then(Value::as_str) {
            lines.push(format!("- **Note**: {note}"));
        }
        lines.push(format!("- **{}**: {}", l.status, text(steering.get("status"))));
    }
    lines.extend([
        String::new(),
        format!("## {}", l.changes),
        String::new(),
        format!("| {} | {} |", l.file, l.purpose),
        "|------|---------|".into(),
    ]);
    for (file, purpose) in record.changes() {
        lines.push(format!("| {file} | {purpose} |"));
    }
    lines.extend([String::new(), format!("## {}", l.findings), String::new()]);
    let findings = record.findings();
    if findings.is_empty() {
        lines.push(l.clean.into());
        lines.push(String::new());
        let statement = record.value.get("clean").and_then(|c| c.get("statement")).map(|s| text(Some(s)));
        lines.push(format!("{}: {}", l.clean_label, statement.unwrap_or_default()));
    } else {
        for (index, finding) in findings.iter().enumerate() {
            if let Some(id) = anchors.and_then(|a| a.get(index)) {
                lines.push(finding_anchor(id, scope));
            }
            lines.push(format!(
                "### {} - {}: {}",
                severity_label(&text(finding.get("severity")), language),
                text(finding.get("file")),
                text(finding.get("title"))
            ));
            lines.push(String::new());
            lines.push(finding_body(finding, language));
            lines.push(String::new());
        }
    }
    lines.extend([format!("## {}", l.testing), String::new()]);
    for advice in record.advice() {
        lines.push(format!("- {}", advice.label));
        if let Some(command) = &advice.command {
            lines.push(format!("  - `{command}`"));
        }
        if let Some(prompt) = &advice.prompt {
            lines.push(format!("  - {}", prompt.replace('\n', " ")));
        }
    }
    let steps = record.strings("nextSteps");
    if !steps.is_empty() {
        lines.extend([String::new(), format!("## {}", l.next_steps), String::new()]);
        for (index, step) in steps.iter().enumerate() {
            lines.push(format!("{}. {step}", index + 1));
        }
    }
    lines.join("\n")
}

fn one_line(value: &str) -> String {
    value.chars().map(|c| if c.is_control() { ' ' } else { c }).collect()
}

fn fence_for(body: &str) -> String {
    let mut longest = 0;
    let mut run = 0;
    for c in body.chars() {
        if c == '`' {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    "`".repeat(3.max(longest + 1))
}

/// The compact chat digest: one anchored card per finding plus totals.
pub fn render_digest(record: &Record, ids: &[String], scope: Option<&str>, directory: Option<&str>) -> Result<String> {
    let findings = record.findings();
    if ids.len() != findings.len() || ids.iter().any(|id| id.trim().is_empty()) {
        bail!("One stable finding ID is required per reported finding");
    }
    let french = record.language() == "fr";
    let mut lines = vec![
        if french { "# Revue de code" } else { "# Code review" }.to_string(),
        String::new(),
        record.summary().to_string(),
        String::new(),
    ];
    if let Some(groups) = record.value.get("rootCauses").and_then(Value::as_array) {
        for group in groups {
            let refs: Vec<String> = group
                .get("findingIndexes")
                .and_then(Value::as_array)
                .map(|i| i.iter().filter_map(|v| v.as_u64()).filter_map(|i| ids.get(i as usize).cloned()).collect())
                .unwrap_or_default();
            lines.push(format!(
                "{}: {} ({})",
                if french { "Cause commune" } else { "Shared cause" },
                text(group.get("summary")),
                refs.join(", ")
            ));
            lines.push(String::new());
        }
    }
    if findings.is_empty() {
        let statement = record.value.get("clean").and_then(|c| c.get("statement")).map(|s| text(Some(s)));
        lines.push(statement.unwrap_or_else(|| if french { "Aucun problème détecté." } else { "No findings." }.into()));
    } else {
        let mut counts = [0usize; 3];
        for (index, finding) in findings.iter().enumerate() {
            let severity = text(finding.get("severity"));
            if let Some(rank) = SEVERITIES.iter().position(|s| *s == severity) {
                counts[rank] += 1;
            }
            let file = text(finding.get("file"));
            let file = match directory {
                Some(dir) if !file.starts_with('/') => format!("{}/{}", dir.trim_end_matches('/'), file),
                _ => file,
            };
            let mut body = format!(
                "[{severity}] {}\n{} · {}:{}\nDetails · Discuss · Explain",
                one_line(&text(finding.get("title"))),
                ids[index],
                one_line(&file),
                one_line(&text(finding.get("line")))
            );
            if let Some(scope) = scope {
                body.push_str(&format!("\nscope:{scope}"));
            }
            let fence = fence_for(&body);
            lines.push(format!("{fence}{FINDING_ANCHOR_LANGUAGE}\n{body}\n{fence}"));
            lines.push(String::new());
        }
        let totals: Vec<String> = SEVERITIES
            .iter()
            .enumerate()
            .filter(|(i, _)| counts[*i] > 0)
            .map(|(i, s)| format!("{} {s}", counts[i]))
            .collect();
        lines.push(String::new());
        lines.push(format!("**{}: {}**", if french { "Total" } else { "Totals" }, totals.join(" · ")));
    }
    let advice: Vec<String> = record.advice().iter().map(|a| a.line()).collect();
    if !advice.is_empty() {
        lines.push(String::new());
        lines.push(format!("**{}:** {}", if french { "Vérification" } else { "Verification" }, advice.join(" ")));
    }
    Ok(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> Value {
        json!({
            "scope": {"mode": "working-tree"},
            "language": "english",
            "summary": "One issue.",
            "steering": {"detected": false, "files": [], "status": "Warn"},
            "changes": [{"file": "src/a.rs", "purpose": "adds a"}],
            "findings": [{
                "file": "src/a.rs", "line": 3, "severity": "High", "title": "Panics",
                "context": "x.unwrap()", "problem": "May panic", "violation": "No unwrap", "fix_suggestion": "Use ?"
            }]
        })
    }

    #[test]
    fn accepts_spelled_out_language_and_renders() {
        let record = create_record(sample(), "2026-11-29").unwrap();
        assert_eq!(record.language(), "en");
        let report = render_report(&record, Some(&["CB-0001".into()]), None);
        assert!(report.contains("### High - src/a.rs: Panics"));
        assert!(report.contains("```code-beaver-finding\nCB-0001\n```"));
        let digest = render_digest(&record, &["CB-0001".into()], None, Some("/repo")).unwrap();
        assert!(digest.contains("CB-0001 · /repo/src/a.rs:3"));
    }

    #[test]
    fn rejects_unknown_fields_and_bad_order() {
        let mut input = sample();
        input["extra"] = json!(1);
        input["findings"].as_array_mut().unwrap().push(json!({
            "file": "b", "line": 1, "severity": "Low", "title": "t", "context": "c", "problem": "p",
            "violation": "v", "fix_suggestion": "f"
        }));
        input["findings"].as_array_mut().unwrap().push(json!({
            "file": "c", "line": 1, "severity": "High", "title": "t", "context": "c", "problem": "p",
            "violation": "v", "fix_suggestion": "f"
        }));
        let errors = validate(&input);
        assert!(errors.iter().any(|e| e.contains("Unknown review input field: extra")));
        assert!(errors.iter().any(|e| e.contains("ordered High, Medium, Low")));
    }
}

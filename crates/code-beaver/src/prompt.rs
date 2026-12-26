//! The instructions a reviewer agent receives. Self-contained: any agent CLI (Claude, Codex,
//! opencode, …) can follow them with no Code Beaver skill or tool installed, by calling the
//! `code-beaver` command. A sandbox that blocks the daemon's socket has to be left for that:
//! there is no other way to publish.

use cb_core::model::ReviewRequest;

/// Shell-quotes a path for the instructions.
pub fn quote(value: &str) -> String {
    if value.chars().all(|c| c.is_ascii_alphanumeric() || "/._-+".contains(c)) {
        value.to_string()
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

/// Hosts cap launch prompts (Orca: 4096 characters); stay well below.
pub const MAX_LAUNCH_PROMPT: usize = 3500;

/// What the reviewer is launched with: who it is and the one command that prints its brief.
pub fn reviewer_launch_prompt(request: &ReviewRequest, checkout: &str, binary: &str) -> String {
    format!(
        "You are Sherlock, Code Beaver's code reviewer. This is a READ-ONLY review of {checkout}: do not modify files.\n\nRun this command first and follow the instructions it prints exactly (review method, the captured changes to analyze, and how to publish your report):\n\n    {} review brief --dir {} --request {}\n\nIf a code-beaver command cannot reach the Code Beaver daemon (a sandboxed shell blocks its socket), run the same command again with permission to run outside the sandbox. If you cannot, stop and tell the user why the review was not run or not published.",
        quote(binary),
        quote(checkout),
        request.id
    )
}

pub fn reviewer_prompt(request: &ReviewRequest, checkout: &str, binary: &str) -> String {
    let snapshot = request.snapshot.as_ref();
    let fingerprint = snapshot.map(|s| s.source_fingerprint.as_str()).unwrap_or("");
    let cli = quote(binary);
    let dir = quote(checkout);
    let id = &request.id;
    let scope_line = match snapshot {
        Some(s) if s.scope.mode == "snapshot" => "Scope: a no-diff review of the code exactly as it is now. There is no patch and no baseline: choose the files the focus requires, read them from the checkout, and cite paths and line numbers. Findings may cite any existing file; do not describe anything as \"introduced\" or \"changed\".".to_string(),
        Some(s) => format!(
            "Scope: {} ({} files, base {}). Analyze ONLY the captured patch below, not the live working tree; findings must cite captured files.{}",
            request.scope,
            s.changed_files.len(),
            s.base_ref.as_deref().unwrap_or("HEAD"),
            match &s.skipped_files {
                Some(skipped) if !skipped.is_empty() => format!(" Binary or oversized files were not captured and are out of scope: {}.", skipped.join(", ")),
                _ => String::new(),
            }
        ),
        None => "Scope: not captured.".into(),
    };
    let focus = request
        .focus
        .as_deref()
        .map(|f| format!("\n## Focus from the user\n\n{f}\n"))
        .unwrap_or_default();
    format!(
        r#"You are Sherlock, Code Beaver's code reviewer. This is a READ-ONLY review: do not modify source files, run formatters, commit, or export anything.

Request: {id}
Checkout: {checkout}
Fingerprint: {fingerprint}
{scope_line}
{focus}
## 1. Read the captured source

    {cli} review source --dir {dir} --request {id}

It prints the immutable patch and changed-file list this review is bound to. Do not substitute a fresh `git diff`, another base, or a wider file selection.

## 2. Load project context

Read steering documents if present (`docs/steering/`, `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, specs for the changed area). Separate hard rules from advice. Without steering, apply general safety, maintainability and security standards and say so.

## 3. Find problems

For each changed file, look for:
- bugs: null/undefined handling, error-handling gaps, races, leaks, off-by-one;
- security: input validation, authz gaps, injection, XSS, hardcoded secrets;
- logic: wrong business rules, missing edge cases, state handling, API contract breaks (check producer, consumer and the schema between them);
- standards: violations of the loaded steering, citing the file.

Prefer a few high-confidence findings over nitpicks. Never invent issues without code evidence. High = clear correctness, safety or compliance risk.

## 4. Publish the report

Write ONE JSON object (no prose, no Markdown fence) and publish it:

    {cli} review publish --dir {dir} --request {id} --fingerprint {fingerprint} --file /path/to/report.json

If that command cannot reach the Code Beaver daemon (a sandboxed shell blocks its socket), run it again with permission to run outside the sandbox. If you cannot, the review is not published: tell the user so and why, and include the report JSON in your reply. Writing it to a file does not publish it.

The JSON object has exactly these fields:

    {{
      "language": "en" | "fr",
      "summary": "one paragraph: what changed and the overall verdict",
      "steering": {{ "detected": boolean, "files": ["paths read"], "status": "Pass" | "Warn" | "Fail", "note"?: "string" }},
      "changes": [{{ "file": "path", "purpose": "what this change does" }}],
      "findings": [{{
        "file": "repo-relative path", "line": 12 | "12-18",
        "severity": "High" | "Medium" | "Low",
        "type": "bug" | "security" | "logic" | "standards",
        "title": "short title",
        "context": "the exact code quoted",
        "problem": "what goes wrong and when",
        "violation": "the rule broken, citing its source",
        "fix_suggestion": "how to fix it",
        "fixLanguage"?: "rust", "risks"?: ["consequence if left unfixed"]
      }}],
      "testingAdvice": [
        "verification you ran or recommend (plain text)",
        {{ "label": "what to check", "command"?: "one shell line to run it", "prompt"?: "instructions for an agent to perform it" }}
      ],
      "nextSteps"?: ["..."],
      "clean"?: {{ "statement": "residual risks and test gaps" }},
      "rootCauses"?: [{{ "summary": "shared cause", "findingIndexes": [0, 2] }}]
    }}

Make testing advice actionable when you can: give the exact command that runs a check (one line, from the checkout root) and/or a short prompt an agent could follow to write or run a missing test. People run commands and dispatch prompts from Code Beaver with one click; plain text stays fine for advice that is neither.

Rules: findings ordered High, then Medium, then Low; `steering.status` "Pass" requires `detected: true`; with no findings, `clean.statement` and a non-empty `testingAdvice` are required. Unknown fields are rejected. If publication is refused, read the error, fix the JSON and publish again; do not report unpublished findings as done.

When published, reply with a one-line verdict and the finding IDs the command printed."#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request() -> ReviewRequest {
        serde_json::from_value(json!({
            "id": "review-request-1", "sessionId": "cli:1", "scope": "uncommitted",
            "status": "running", "createdAt": 0, "message": ""
        }))
        .unwrap()
    }

    /// Nothing reads a report file, so no instruction may offer one as a way to publish.
    #[test]
    fn a_reviewer_that_cannot_publish_is_told_to_say_so() {
        let brief = reviewer_prompt(&request(), "/repo", "code-beaver");
        assert!(!brief.contains("picks it up"));
        assert!(!brief.contains(".code-beaver"));
        assert!(brief.contains("outside the sandbox"));
        assert!(brief.contains("the review is not published"));
    }

    /// A blocked socket already stops `review brief`, so the launch prompt has to cover it.
    #[test]
    fn the_launch_prompt_covers_a_blocked_brief() {
        let prompt = reviewer_launch_prompt(&request(), "/repo", "code-beaver");
        assert!(prompt.contains("outside the sandbox"));
        assert!(prompt.contains("the review was not run"));
        assert!(prompt.len() <= MAX_LAUNCH_PROMPT);
    }
}

//! Deferred findings become issue documents under the checkout's `docs/issues/`.
//! Filenames are `<date>-code-beaver-<slug>[-N].md`, allocated with an exclusive create.

use cb_core::model::Finding;
use cb_core::{ensure, Error, Result};
use std::io::Write;
use std::path::Path;

const TRIAGE_DECISION: &str = "Deferred from Code Beaver; not included in the immediate fix plan.";

fn single_line(value: &str, label: &str) -> Result<String> {
    let text = value.trim();
    ensure!(!text.is_empty(), "{label} is required and must be non-empty.");
    ensure!(!text.contains(['\r', '\n']), "{label} must be a single line.");
    ensure!(!text.contains('`') || label == "title", "{label} must not contain backticks.");
    Ok(text.to_string())
}

fn body(value: &str) -> String {
    if value.trim().is_empty() {
        "Not provided.".into()
    } else {
        value.trim().to_string()
    }
}

fn fence(context: &str) -> String {
    let mut longest = 0;
    let mut run = 0;
    for c in context.chars() {
        if c == '`' {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    "`".repeat(3.max(longest + 1))
}

pub fn render(finding: &Finding, source: &str, reason: Option<&str>) -> Result<(String, String)> {
    let title = single_line(&format!("{} {}", finding.id, finding.title), "title")?;
    let file = single_line(&finding.file, "file")?;
    let line = single_line(&finding.line.to_string(), "line")?;
    let context = body(&finding.context);
    let fence = fence(&context);
    let mut fix = finding.proposed_fix.clone();
    if let Some(directive) = &finding.directive {
        fix.push_str(&format!("\n\nVerbatim user directive:\n{}", directive.text));
    }
    if let Some(reason) = reason.filter(|r| !r.trim().is_empty()) {
        fix.push_str(&format!("\n\nDeferral reason:\n{reason}"));
    }
    let content = [
        format!("# {title}"),
        String::new(),
        format!("- **Source**: {source}"),
        format!("- **Severity**: {}", finding.severity.as_str()),
        format!("- **Type**: {}", finding.kind.as_str()),
        format!("- **File**: `{file}`"),
        format!("- **Line**: `{line}`"),
        "- **Status**: Deferred".into(),
        String::new(),
        "## Problem".into(),
        String::new(),
        body(&finding.problem),
        String::new(),
        "## Evidence".into(),
        String::new(),
        format!("{fence}text"),
        context,
        fence.clone(),
        String::new(),
        "## Violation".into(),
        String::new(),
        body(&finding.violation),
        String::new(),
        "## Suggested Fix".into(),
        String::new(),
        body(&fix),
        String::new(),
        "## Triage Decision".into(),
        String::new(),
        TRIAGE_DECISION.into(),
        String::new(),
    ]
    .join("\n");
    Ok((title, content))
}

pub fn slugify(value: &str) -> String {
    let mut slug = String::new();
    let mut dash = false;
    for c in value.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            other => other,
        };
        if c.is_ascii_alphanumeric() {
            slug.push(c);
            dash = false;
        } else if !dash && !slug.is_empty() {
            slug.push('-');
            dash = true;
        }
        if slug.len() >= 180 {
            break;
        }
    }
    let slug = slug.trim_end_matches('-').to_string();
    if slug.is_empty() {
        "finding".into()
    } else {
        slug
    }
}

/// Writes the document inside `<checkout>/docs/issues/`, refusing symlinked directories.
/// Returns the checkout-relative path.
pub fn write(directory: &str, date: &str, title: &str, content: &str) -> Result<String> {
    write_document(directory, "issues", &format!("{date}-code-beaver-{}", slugify(title)), content)
}

/// Writes `<checkout>/docs/<folder>/<stem>[-N].md` with an exclusive create, refusing
/// symlinked directories. Returns the checkout-relative path.
pub fn write_document(directory: &str, folder: &str, stem: &str, content: &str) -> Result<String> {
    let root = Path::new(directory);
    ensure!(root.is_absolute(), "A canonical absolute checkout directory is required");
    let mut current = root.to_path_buf();
    for part in ["docs", folder] {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) => ensure!(meta.is_dir() && !meta.file_type().is_symlink(), "docs/{folder} must be a real directory"),
            Err(_) => std::fs::create_dir(&current).map_err(|e| Error::new(format!("Could not create {}: {e}", current.display())))?,
        }
    }
    for suffix in 1..=10_000 {
        let name = if suffix > 1 { format!("{stem}-{suffix}.md") } else { format!("{stem}.md") };
        let target = current.join(&name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&target) {
            Ok(mut file) => {
                file.write_all(content.as_bytes()).map_err(|e| Error::new(e.to_string()))?;
                return Ok(format!("docs/{folder}/{name}"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(Error::new(format!("Could not write the document: {e}"))),
        }
    }
    Err(Error::new("Could not allocate an available document filename."))
}

#[cfg(test)]
mod tests {
    #[test]
    fn slugs() {
        assert_eq!(super::slugify("CB-0001 Évite le crash!"), "cb-0001-evite-le-crash");
        assert_eq!(super::slugify("***"), "finding");
    }
}

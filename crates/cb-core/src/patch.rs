//! Exact unified patches a reviewer may attach to a finding: text modifications of existing
//! files only, applied with no fuzz and no offset. Ported from the original TypeScript
//! `patches` module rule for rule; reading and writing files stays with the daemon.

use crate::{bail, ensure, Result};

pub const MAX_PATCH_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Hunk {
    pub start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FilePatch {
    pub file: String,
    pub hunks: Vec<Hunk>,
}

/// A path a patch may name: relative, no traversal, no control characters, never `.git`.
pub fn validate_relative_file(file: &str) -> Result<()> {
    let unsafe_path = file.is_empty()
        || file.chars().any(|c| (c as u32) < 0x20 || c as u32 == 0x7f)
        || file.contains('\\')
        || file.starts_with('-')
        || file.starts_with('/')
        || file
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == ".." || part.eq_ignore_ascii_case(".git"));
    ensure!(!unsafe_path, "Unsafe checkout-relative path: {file}");
    Ok(())
}

fn hunk_header(line: &str) -> Option<(usize, usize, usize, usize)> {
    // @@ -start[,count] +start[,count] @@[ anything]
    let rest = line.strip_prefix("@@ -")?;
    let (ranges, tail) = rest.split_once(" @@")?;
    if !(tail.is_empty() || tail.starts_with(' ')) {
        return None;
    }
    let (old, new) = ranges.split_once(" +")?;
    let range = |text: &str| -> Option<(usize, usize)> {
        let (start, count) = match text.split_once(',') {
            Some((s, c)) => (s, Some(c)),
            None => (text, None),
        };
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        if !digits(start) || count.is_some_and(|c| !digits(c)) {
            return None;
        }
        Some((start.parse().ok()?, count.map(|c| c.parse().ok()).unwrap_or(Some(1))?))
    };
    let (start, old_count) = range(old)?;
    let (new_start, new_count) = range(new)?;
    Some((start, old_count, new_start, new_count))
}

/// Deliberately supports text modifications only; no rename/mode/add/delete/binary operations.
pub fn parse_exact_patch(diff: &str) -> Result<Vec<FilePatch>> {
    ensure!(
        diff.ends_with('\n') && !diff.contains('\0') && !diff.contains('\r') && diff.len() <= MAX_PATCH_BYTES,
        "Patch must be a bounded LF-terminated text unified diff"
    );
    let mut files: Vec<FilePatch> = Vec::new();
    let mut current: Option<usize> = None;
    let mut in_hunk = false;
    let mut old_path: Option<String> = None;
    let mut header_file: Option<String> = None;
    let mut headers = 0usize;
    for line in diff[..diff.len() - 1].split('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            // `a/<path> b/<same path>`
            let file = rest
                .strip_prefix("a/")
                .and_then(|r| {
                    let half = (r.len().checked_sub(3))? / 2;
                    let (a, b) = (r.get(..half)?, r.get(half..)?);
                    (b.strip_prefix(" b/")? == a).then(|| a.to_string())
                });
            let Some(file) = file else { bail!("Patch header paths must name one unchanged file") };
            validate_relative_file(&file)?;
            header_file = Some(file);
            headers += 1;
            current = None;
            in_hunk = false;
            old_path = None;
            continue;
        }
        if line.starts_with("index ") && !in_hunk {
            ensure!(!line.ends_with(" 120000") && !line.ends_with(" 160000"), "Symlink/submodule patches are unsupported");
            continue;
        }
        if line.starts_with("--- ") && !in_hunk {
            let Some(path) = line.strip_prefix("--- a/") else { bail!("Only existing-file text modifications are supported") };
            validate_relative_file(path)?;
            old_path = Some(path.to_string());
            continue;
        }
        if line.starts_with("+++ ") && !in_hunk {
            let file = line.strip_prefix("+++ b/");
            let Some(file) = file.filter(|f| Some(*f) == old_path.as_deref() && header_file.as_deref().is_none_or(|h| h == *f)) else {
                bail!("Rename/add/delete or mismatched header operations are unsupported")
            };
            if header_file.is_none() {
                header_file = Some(file.to_string());
                headers += 1;
            }
            validate_relative_file(file)?;
            ensure!(!files.iter().any(|f| f.file == file), "Duplicate file patch");
            files.push(FilePatch { file: file.to_string(), hunks: vec![] });
            current = Some(files.len() - 1);
            continue;
        }
        if line.starts_with("@@ ") {
            let (Some(index), Some((start, old_count, new_start, new_count))) = (current, hunk_header(line)) else {
                bail!("Invalid unified hunk header")
            };
            files[index].hunks.push(Hunk { start, old_count, new_start, new_count, lines: vec![] });
            in_hunk = true;
            continue;
        }
        if in_hunk && matches!(line.as_bytes().first(), Some(b' ' | b'+' | b'-')) {
            let index = current.expect("a hunk belongs to a file");
            files[index].hunks.last_mut().expect("hunk").lines.push(line.to_string());
            continue;
        }
        bail!("Unsupported patch metadata or operation: {}", line.chars().take(80).collect::<String>())
    }
    ensure!(
        !files.is_empty() && files.len() == headers && files.iter().all(|f| !f.hunks.is_empty()),
        "Patch has no complete text hunks"
    );
    Ok(files)
}

/// Applies one file's hunks to its current text; any stale context line refuses the patch.
pub fn apply_hunks_exactly(original: &str, file: &FilePatch) -> Result<String> {
    ensure!(
        !original.contains('\0') && !original.contains('\r') && (original.is_empty() || original.ends_with('\n')),
        "Only LF text files with a terminal newline are supported"
    );
    let lines: Vec<&str> = if original.is_empty() { vec![] } else { original[..original.len() - 1].split('\n').collect() };
    let mut output: Vec<String> = Vec::new();
    let mut cursor = 0usize;
    for hunk in &file.hunks {
        let at = if hunk.old_count == 0 { hunk.start } else { hunk.start.saturating_sub(1) };
        ensure!(hunk.old_count == 0 || hunk.start >= 1, "Overlapping or out-of-range patch hunks");
        ensure!(at >= cursor && at <= lines.len(), "Overlapping or out-of-range patch hunks");
        output.extend(lines[cursor..at].iter().map(|l| l.to_string()));
        let expected_new = if hunk.new_count == 0 { output.len() } else { output.len() + 1 };
        ensure!(hunk.new_start == expected_new, "Inconsistent new hunk position");
        let (mut old_count, mut new_count, mut position) = (0usize, 0usize, at);
        for line in &hunk.lines {
            let (operation, value) = line.split_at(1);
            if operation != "+" {
                ensure!(
                    lines.get(position) == Some(&value),
                    "Stale content in {}:{}; no fuzzy/offset application is allowed",
                    file.file,
                    position + 1
                );
                position += 1;
                old_count += 1;
            }
            if operation != "-" {
                output.push(value.to_string());
                new_count += 1;
            }
        }
        ensure!(old_count == hunk.old_count && new_count == hunk.new_count, "Incomplete unified diff hunk");
        cursor = position;
    }
    output.extend(lines[cursor..].iter().map(|l| l.to_string()));
    Ok(if output.is_empty() { String::new() } else { format!("{}\n", output.join("\n")) })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "diff --git a/src/main.rs b/src/main.rs\n--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1,3 +1,3 @@\n fn main() {\n-    x.unwrap();\n+    let _ = x;\n }\n";

    #[test]
    fn applies_exactly() {
        let files = parse_exact_patch(DIFF).unwrap();
        assert_eq!(files.len(), 1);
        let out = apply_hunks_exactly("fn main() {\n    x.unwrap();\n}\n", &files[0]).unwrap();
        assert_eq!(out, "fn main() {\n    let _ = x;\n}\n");
    }

    #[test]
    fn refuses_stale_context_and_fuzz() {
        let files = parse_exact_patch(DIFF).unwrap();
        let err = apply_hunks_exactly("fn main() {\n    y.unwrap();\n}\n", &files[0]).unwrap_err();
        assert!(err.0.contains("Stale content in src/main.rs:2"), "{}", err.0);
        // Offset by one line: no offset search.
        assert!(apply_hunks_exactly("// x\nfn main() {\n    x.unwrap();\n}\n", &files[0]).is_err());
    }

    #[test]
    fn refuses_unsupported_operations() {
        assert!(parse_exact_patch("--- /dev/null\n+++ b/new.rs\n@@ -0,0 +1 @@\n+x\n").is_err());
        assert!(parse_exact_patch("diff --git a/a.rs b/b.rs\n").is_err());
        assert!(parse_exact_patch("diff --git a/../x b/../x\n").is_err());
        assert!(parse_exact_patch(&DIFF.replace('\n', "\r\n")).is_err());
        assert!(parse_exact_patch("diff --git a/a.rs b/a.rs\nold mode 100644\n").is_err());
        assert!(parse_exact_patch(DIFF.trim_end()).is_err());
    }

    #[test]
    fn parses_headers_without_git_line() {
        let diff = "--- a/x.txt\n+++ b/x.txt\n@@ -2 +2 @@ ctx\n-b\n+B\n";
        let files = parse_exact_patch(diff).unwrap();
        assert_eq!(apply_hunks_exactly("a\nb\nc\n", &files[0]).unwrap(), "a\nB\nc\n");
    }
}

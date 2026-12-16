//! Per-file added/removed line counts from a captured unified patch.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileChangeStats {
    pub path: String,
    pub added: u64,
    pub removed: u64,
}

/// `diff --git a/<p> b/<p>` with both sides equal (renames are disabled at capture).
pub fn diff_header_path(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("diff --git a/")?;
    // The path appears twice, "<p> b/<p>": the only split where both halves agree.
    if rest.len() < 4 || (rest.len() - 3) % 2 != 0 {
        return None;
    }
    let half = (rest.len() - 3) / 2;
    let (left, tail) = rest.split_at_checked(half)?;
    let right = tail.strip_prefix(" b/")?;
    (left == right && !left.is_empty()).then_some(left)
}

pub fn file_stats(patch: &str) -> Vec<FileChangeStats> {
    let mut stats: Vec<FileChangeStats> = Vec::new();
    let mut in_hunk = false;
    for line in patch.split('\n') {
        if let Some(path) = diff_header_path(line) {
            stats.push(FileChangeStats { path: path.to_string(), added: 0, removed: 0 });
            in_hunk = false;
            continue;
        }
        let Some(current) = stats.last_mut() else { continue };
        if line.starts_with("@@") {
            in_hunk = true;
        } else if !in_hunk {
            continue;
        } else if line.starts_with('+') {
            current.added += 1;
        } else if line.starts_with('-') {
            current.removed += 1;
        }
    }
    stats
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_hunk_lines_only() {
        let patch = "diff --git a/src/a b.rs b/src/a b.rs\n--- a/src/a b.rs\n+++ b/src/a b.rs\n@@ -1,2 +1,2 @@\n-old\n+new\n+more\n";
        assert_eq!(
            file_stats(patch),
            vec![FileChangeStats { path: "src/a b.rs".into(), added: 2, removed: 1 }]
        );
    }
}

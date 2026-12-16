//! Git access: checkout identity, review source capture, refs and line history.
//! No shell, no external diff, no textconv, no network; every call is bounded in time and size.

use cb_core::model::{CapturedSource, CheckoutContext, Millis, ReviewScope};
use cb_core::service::{sha256_hex, CaptureInput, Source};
use cb_core::{bail, ensure, Error, Result};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const MAX_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// Code Beaver's own folder in a checkout (report drops, explainers): never part of a review.
pub const OWN_DIR_PATHSPEC: &str = ":(exclude).code-beaver";

pub struct Output {
    pub stdout: String,
    pub code: i32,
}

/// Runs git with a timeout and an output cap.
pub fn run(directory: &Path, args: &[&str], timeout: Duration) -> Result<Output> {
    let mut child = Command::new("git")
        .arg("-c")
        .arg("core.quotePath=false")
        .args(args)
        .current_dir(directory)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| Error::new(format!("Git is unavailable: {e}")))?;
    let mut stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 65536];
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if buffer.len() + n > MAX_OUTPUT_BYTES {
                        return Err(());
                    }
                    buffer.extend_from_slice(&chunk[..n]);
                }
            }
        }
        Ok(buffer)
    });
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| Error::new(e.to_string()))? {
            break status;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Git timed out ({})", args.first().unwrap_or(&""));
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let bytes = reader
        .join()
        .map_err(|_| Error::new("Git output reader failed"))?
        .map_err(|_| Error::new("Review Git output exceeds the 64 MiB limit. Narrow the review scope or select fewer files."))?;
    Ok(Output { stdout: String::from_utf8_lossy(&bytes).into_owned(), code: status.code().unwrap_or(-1) })
}

fn git_ok(directory: &Path, args: &[&str]) -> Result<String> {
    let output = run(directory, args, Duration::from_secs(15))?;
    ensure!(output.code == 0, "Git could not resolve review scope ({})", args.first().unwrap_or(&""));
    Ok(output.stdout)
}

/// A path a review may name: relative, no traversal, no control characters, never `.git`.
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

/// Identity of the checkout containing `directory`: its top level and current branch.
pub fn checkout_context(directory: &str) -> Result<CheckoutContext> {
    ensure!(Path::new(directory).is_absolute(), "A canonical absolute checkout directory is required");
    let mut resolved = std::fs::canonicalize(directory)
        .map_err(|e| Error::new(format!("Checkout directory is unavailable: {e}")))?;
    if let Ok(root) = run(&resolved, &["rev-parse", "--show-toplevel"], Duration::from_secs(5)) {
        if root.code == 0 {
            if let Ok(top) = std::fs::canonicalize(root.stdout.trim()) {
                resolved = top;
            }
        }
    }
    let mut scope = "non-git".to_string();
    if let Ok(branch) = run(&resolved, &["symbolic-ref", "--quiet", "HEAD"], Duration::from_secs(5)) {
        if branch.code == 0 {
            scope = branch.stdout.trim().to_string();
        } else if let Ok(commit) = run(&resolved, &["rev-parse", "HEAD"], Duration::from_secs(5)) {
            if commit.code == 0 {
                scope = format!("detached:{}", commit.stdout.trim());
            }
        }
    }
    let canonical = resolved.to_string_lossy().into_owned();
    // The project is the repository: its common git dir is shared by every linked worktree.
    let common = git_path(&resolved, "--git-common-dir");
    let own = git_path(&resolved, "--git-dir");
    let linked_worktree = matches!((&common, &own), (Some(c), Some(o)) if c != o);
    let project_id = sha256_hex(format!("project\0{}", common.map(|c| c.to_string_lossy().into_owned()).unwrap_or_else(|| canonical.clone())));
    let head_commit = run(&resolved, &["rev-parse", "HEAD"], Duration::from_secs(5))
        .ok()
        .filter(|o| o.code == 0)
        .map(|o| o.stdout.trim().to_string());
    Ok(CheckoutContext {
        checkout_id: sha256_hex(format!("{canonical}\0{scope}")),
        canonical_directory: canonical,
        scope_ref: scope,
        project_id,
        linked_worktree,
        head_commit,
    })
}

/// A canonical absolute path printed by `git rev-parse <flag>`, resolved against `directory`.
fn git_path(directory: &Path, flag: &str) -> Option<std::path::PathBuf> {
    let out = run(directory, &["rev-parse", flag], Duration::from_secs(5)).ok().filter(|o| o.code == 0)?;
    let path = Path::new(out.stdout.trim());
    let absolute = if path.is_absolute() { path.to_path_buf() } else { directory.join(path) };
    std::fs::canonicalize(absolute).ok()
}

fn revision(directory: &Path, reference: &str) -> Result<String> {
    ensure!(
        !reference.trim().is_empty() && !reference.starts_with('-') && !reference.contains(['\0', '\r', '\n']),
        "A revision, never a Git option, is required"
    );
    Ok(git_ok(directory, &["rev-parse", "--verify", "--end-of-options", &format!("{reference}^{{commit}}")])?
        .trim()
        .to_string())
}

fn is_symlink_free_text(directory: &Path, file: &str) -> Result<bool> {
    validate_relative_file(file)?;
    let mut current = directory.to_path_buf();
    for part in file.split('/') {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => bail!("Symlink cannot be captured: {file}"),
            Ok(_) => {}
            Err(_) => return Ok(false),
        }
    }
    let meta = std::fs::symlink_metadata(&current).map_err(|e| Error::new(e.to_string()))?;
    Ok(meta.is_file() && meta.len() <= MAX_FILE_BYTES)
}

fn diff_paths(patch: &str) -> Vec<String> {
    patch.lines().filter_map(cb_core::stats::diff_header_path).map(str::to_string).collect()
}

/// Drops binary sections (they cannot be reviewed as text) and names them.
fn without_binary_sections(patch: &str) -> (String, Vec<String>) {
    let mut kept = String::with_capacity(patch.len());
    let mut binary = Vec::new();
    let mut sections: Vec<&str> = Vec::new();
    let mut start = 0;
    for (index, _) in patch.match_indices("diff --git ") {
        if index == 0 || patch.as_bytes()[index - 1] == b'\n' {
            if index > start {
                sections.push(&patch[start..index]);
            }
            start = index;
        }
    }
    sections.push(&patch[start..]);
    for section in sections {
        let is_binary = section.starts_with("diff --git ")
            && section.lines().any(|l| l.starts_with("Binary files ") || l.starts_with("GIT binary patch"));
        if is_binary {
            if let Some(name) = section.lines().next().and_then(cb_core::stats::diff_header_path) {
                binary.push(name.to_string());
            }
        } else {
            kept.push_str(section);
        }
    }
    (kept, binary)
}

const SNAPSHOT_SKIP_DIRS: [&str; 13] =
    [".git", ".hg", ".svn", "node_modules", "dist", "build", ".next", ".turbo", "coverage", ".cache", "__pycache__", ".venv", ".code-beaver"];

fn walk(root: &Path, relative: &str, files: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(root.join(relative)) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let child = if relative.is_empty() { name.clone() } else { format!("{relative}/{name}") };
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() && !SNAPSHOT_SKIP_DIRS.contains(&name.as_str()) {
            walk(root, &child, files);
        } else if kind.is_file() {
            files.push(child);
        }
    }
}

fn mtime(path: &Path) -> Value {
    std::fs::symlink_metadata(path)
        .ok()
        .map(|m| {
            let modified = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            json!([m.len(), modified])
        })
        .unwrap_or(Value::Null)
}

pub struct GitSource {
    pub now: fn() -> Millis,
}

impl GitSource {
    /// A no-diff review of the code exactly as it is now; only its identity is captured.
    fn capture_snapshot(&self, directory: &Path) -> Result<CapturedSource> {
        let mut head = "snapshot".to_string();
        let mut state = Vec::new();
        let in_git = run(directory, &["rev-parse", "--is-inside-work-tree"], Duration::from_secs(5)).is_ok_and(|o| o.code == 0);
        if in_git {
            if let Ok(out) = run(directory, &["rev-parse", "--verify", "HEAD^{commit}"], Duration::from_secs(5)) {
                if out.code == 0 && !out.stdout.trim().is_empty() {
                    head = out.stdout.trim().to_string();
                    state.push(json!(git_ok(directory, &["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "HEAD", "--", OWN_DIR_PATHSPEC])?));
                }
            }
            let untracked = git_ok(directory, &["ls-files", "--others", "--exclude-standard", "-z", "--", OWN_DIR_PATHSPEC])?;
            let mut files: Vec<&str> = untracked.split('\0').filter(|f| !f.is_empty()).collect();
            files.sort_unstable();
            for file in files {
                state.push(json!([file, mtime(&directory.join(file))]));
            }
        } else {
            let mut files = Vec::new();
            walk(directory, "", &mut files);
            files.sort();
            for file in files {
                state.push(json!([file, mtime(&directory.join(&file))]));
            }
        }
        let scope = ReviewScope { mode: "snapshot".into(), base: Some("none".into()), range: None, paths: None };
        let fingerprint = sha256_hex(serde_json::to_string(&json!({ "scope": scope, "headRef": head, "state": state }))?);
        Ok(CapturedSource {
            scope,
            base_ref: None,
            head_ref: head,
            source_fingerprint: fingerprint,
            captured_patch: String::new(),
            changed_files: vec![],
            skipped_files: None,
            captured_at: (self.now)(),
        })
    }

    fn collect(&self, directory: &Path, diff: &[String], paths: &[String], include_untracked: bool) -> Result<(String, Vec<String>, Vec<String>)> {
        let options = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
        let args = |extra: &[&str]| -> Vec<String> {
            let mut all: Vec<String> = diff.to_vec();
            all.extend(extra.iter().map(|s| s.to_string()));
            all.push("--".into());
            all.extend(paths.iter().cloned());
            all.push(OWN_DIR_PATHSPEC.into());
            all
        };
        fn refs(v: &[String]) -> Vec<&str> {
            v.iter().map(String::as_str).collect()
        }
        let patch_args = args(&[]);
        let mut patch = git_ok(directory, &refs(&patch_args))?;
        let name_args = args(&["--name-only", "-z"]);
        let mut names: Vec<String> =
            git_ok(directory, &refs(&name_args))?.split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect();
        let mut skipped = Vec::new();
        if include_untracked {
            let mut ls: Vec<String> = vec!["ls-files".into(), "--others".into(), "--exclude-standard".into(), "-z".into(), "--".into()];
            ls.extend(paths.iter().cloned());
            ls.push(OWN_DIR_PATHSPEC.into());
            let untracked = git_ok(directory, &refs(&ls))?;
            for file in untracked.split('\0').filter(|s| !s.is_empty()) {
                if !is_symlink_free_text(directory, file)? {
                    skipped.push(file.to_string());
                    continue;
                }
                let mut diff_args = vec!["diff"];
                diff_args.extend(options);
                diff_args.extend(["--no-index", "--", "/dev/null", file]);
                let out = run(directory, &diff_args, Duration::from_secs(15))?;
                ensure!(out.code == 0 || out.code == 1, "Could not capture untracked file: {file}");
                ensure!(
                    patch.len() + out.stdout.len() <= MAX_OUTPUT_BYTES,
                    "Review patch exceeds the 64 MiB limit. Narrow the review scope or select fewer files."
                );
                patch.push_str(&out.stdout);
                names.push(file.to_string());
            }
        }
        for name in &names {
            validate_relative_file(name)?;
        }
        let (text, binary) = without_binary_sections(&patch);
        skipped.extend(binary.iter().cloned());
        names.retain(|n| !binary.contains(n));
        let captured: BTreeSet<String> = diff_paths(&text).into_iter().collect();
        let headers = text.lines().filter(|l| l.starts_with("diff --git ")).count();
        let unique: BTreeSet<String> = names.into_iter().collect();
        ensure!(
            headers == diff_paths(&text).len() && captured == unique,
            "Captured patch/file inventory changed during capture or contains unsupported quoted paths"
        );
        let skipped: BTreeSet<String> = skipped.into_iter().collect();
        Ok((text, unique.into_iter().collect(), skipped.into_iter().collect()))
    }
}

impl Source for GitSource {
    fn capture(&self, directory: &str, input: &CaptureInput) -> Result<CapturedSource> {
        let directory = std::fs::canonicalize(directory).map_err(|e| Error::new(e.to_string()))?;
        if input.scope == "snapshot" {
            return self.capture_snapshot(&directory);
        }
        let root = PathBuf::from(git_ok(&directory, &["rev-parse", "--show-toplevel"])?.trim());
        let root = std::fs::canonicalize(root).map_err(|e| Error::new(e.to_string()))?;
        ensure!(directory == root, "Review location must be the checkout root");
        for file in input.paths.iter().flatten() {
            validate_relative_file(file)?;
        }
        let head = revision(&directory, "HEAD")?;
        let mut base_ref = "HEAD".to_string();
        let mut from = head.clone();
        let mut to: Option<String> = None;
        let mut single: Option<String> = None;
        match input.scope.as_str() {
            "range" => {
                let range = input.range.clone().unwrap_or_default();
                if let Some((left, three, right)) = split_range(&range) {
                    let left = revision(&directory, left)?;
                    let right = revision(&directory, right)?;
                    from = if three { git_ok(&directory, &["merge-base", &left, &right])?.trim().to_string() } else { left };
                    to = Some(right);
                } else {
                    let commit = revision(&directory, &range)?;
                    from = commit.clone();
                    to = Some(commit.clone());
                    single = Some(commit);
                }
                base_ref = range;
            }
            "uncommitted" => {}
            "all-vs-base" | "committed-vs-base" => {
                base_ref = match input.base.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
                    Some(base) => base.to_string(),
                    None => self.default_base(directory.to_str().unwrap_or_default())?,
                };
                let base = revision(&directory, &base_ref)?;
                from = git_ok(&directory, &["merge-base", &base, &head])?.trim().to_string();
                if input.scope == "committed-vs-base" {
                    to = Some(head.clone());
                }
            }
            other => bail!("Unknown review scope: {other}"),
        }
        let options = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
        let diff: Vec<String> = match &single {
            Some(commit) => {
                let mut v = vec!["show".to_string(), "--format=".into(), "--root".into()];
                v.extend(options.iter().map(|s| s.to_string()));
                v.push(commit.clone());
                v
            }
            None => {
                let mut v = vec!["diff".to_string()];
                v.extend(options.iter().map(|s| s.to_string()));
                v.push(from.clone());
                if let Some(to) = &to {
                    v.push(to.clone());
                }
                v
            }
        };
        let paths: Vec<String> = input.paths.iter().flatten().map(|p| format!(":(literal){p}")).collect();
        let first = self.collect(&directory, &diff, &paths, to.is_none())?;
        let second = self.collect(&directory, &diff, &paths, to.is_none())?;
        ensure!(
            first.0 == second.0 && first.1 == second.1 && head == revision(&directory, "HEAD")?,
            "Checkout changed during capture. Request a fresh review."
        );
        let scope = ReviewScope {
            mode: input.scope.clone(),
            base: Some(base_ref.clone()),
            range: input.range.clone(),
            paths: input.paths.clone(),
        };
        let fingerprint = sha256_hex(serde_json::to_string(&json!({
            "scope": scope, "from": from, "to": to, "headRef": head,
            "patch": first.0, "names": first.1, "skipped": first.2,
        }))?);
        Ok(CapturedSource {
            scope,
            base_ref: Some(base_ref),
            head_ref: head,
            source_fingerprint: fingerprint,
            captured_patch: first.0,
            changed_files: first.1,
            skipped_files: (!first.2.is_empty()).then_some(first.2),
            captured_at: (self.now)(),
        })
    }

    fn default_base(&self, directory: &str) -> Result<String> {
        let refs = git_ok(Path::new(directory), &["for-each-ref", "--format=%(symref)", "refs/remotes"])?;
        let unique: BTreeSet<String> = refs.lines().map(str::trim).filter(|r| !r.is_empty()).map(str::to_string).collect();
        ensure!(unique.len() == 1, "Default base is unresolved or ambiguous. Set a base in Code Beaver Settings.");
        Ok(unique.into_iter().next().unwrap_or_default())
    }

    fn is_checkout_file(&self, directory: &str, file: &str) -> bool {
        validate_relative_file(file).is_ok()
            && std::fs::symlink_metadata(Path::new(directory).join(file)).is_ok_and(|m| m.is_file())
    }
}

fn split_range(range: &str) -> Option<(&str, bool, &str)> {
    let index = range.find("..")?;
    let three = range[index + 2..].starts_with('.');
    let left = &range[..index];
    let right = &range[index + if three { 3 } else { 2 }..];
    (!left.is_empty() && !right.is_empty()).then_some((left, three, right))
}

/// Branches, remote branches and tags, with the remote default branch flagged.
pub fn list_refs(directory: &str) -> Result<Value> {
    let output = run(
        Path::new(directory),
        &["for-each-ref", "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)", "refs/heads", "refs/remotes", "refs/tags"],
        Duration::from_secs(15),
    )?;
    ensure!(output.code == 0, "Git could not list branches and tags");
    let mut defaults = BTreeSet::new();
    let mut refs = Vec::new();
    for line in output.stdout.lines().filter(|l| !l.trim().is_empty()) {
        let parts: Vec<&str> = line.split('\0').collect();
        let (name, object, peeled, symref) =
            (parts.first().copied().unwrap_or(""), parts.get(1).copied().unwrap_or(""), parts.get(2).copied().unwrap_or(""), parts.get(3).copied().unwrap_or(""));
        if !symref.is_empty() {
            if name.starts_with("refs/remotes/") && symref.starts_with("refs/remotes/") {
                defaults.insert(symref["refs/remotes/".len()..].to_string());
            }
            continue;
        }
        let sha = if peeled.is_empty() { object } else { peeled };
        let kind = [("refs/heads/", "local"), ("refs/remotes/", "remote"), ("refs/tags/", "tag")]
            .into_iter()
            .find(|(prefix, _)| name.starts_with(prefix));
        let Some((prefix, kind)) = kind else { continue };
        if !(40..=64).contains(&sha.len()) || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        refs.push((name[prefix.len()..].to_string(), kind, sha.to_string()));
    }
    let refs: Vec<Value> = refs
        .into_iter()
        .map(|(name, kind, sha)| {
            let mut value = json!({ "name": name, "kind": kind, "sha": sha });
            if kind == "remote" && defaults.contains(&name) {
                value["default"] = json!(true);
            }
            value
        })
        .collect();
    Ok(json!({ "refs": refs }))
}

/// Recent commits touching a finding's line range (stated intent, not blame).
pub fn line_history(directory: &str, file: &str, line: &str, head: Option<&str>) -> Value {
    let unavailable = |note: &str, status: &str| json!({ "status": status, "note": note, "commits": [] });
    if validate_relative_file(file).is_err() {
        return unavailable("Location cannot be mapped to a bounded committed range.", "unavailable");
    }
    let line = line.trim();
    let (start, end) = match line.split_once(['-', '–', ':']) {
        Some((a, b)) => (a.parse::<u64>().ok(), b.parse::<u64>().ok()),
        None => (line.parse::<u64>().ok(), line.parse::<u64>().ok()),
    };
    let (Some(start), Some(end)) = (start, end) else {
        return unavailable("Location cannot be mapped to a bounded committed range.", "unavailable");
    };
    if start < 1 || end < start || end - start > 200 {
        return unavailable("Location cannot be mapped to a bounded committed range.", "unavailable");
    }
    let dir = Path::new(directory);
    let git = |args: &[&str]| -> Option<String> {
        let mut all = vec!["-c", "log.showSignature=false"];
        all.extend_from_slice(args);
        run(dir, &all, Duration::from_secs(5)).ok().filter(|o| o.code == 0).map(|o| o.stdout)
    };
    let commit = match head {
        Some(head) => head.to_string(),
        None => match git(&["rev-parse", "HEAD"]) {
            Some(h) => h.trim().to_string(),
            None => return unavailable("Committed ancestry unavailable.", "unavailable"),
        },
    };
    if !(40..=64).contains(&commit.len()) || !commit.chars().all(|c| c.is_ascii_hexdigit()) {
        return unavailable("Captured commit is not an immutable Git object.", "unavailable");
    }
    if git(&["diff", "--no-ext-diff", "--no-textconv", "--name-only", &commit, "--", file]).is_some_and(|d| !d.trim().is_empty()) {
        return unavailable(
            "This file differs from the reviewed commit; uncommitted or newer edits are not attributed to an older range.",
            "uncommitted",
        );
    }
    let shallow = git(&["rev-parse", "--is-shallow-repository"]).is_some_and(|s| s.trim() == "true");
    let range = format!("-L{start},{end}:{file}");
    let Some(output) = git(&["log", "--no-ext-diff", "--no-textconv", "--no-patch", "-n", "5", "--format=%H%x00%an%x00%aI%x00%s%x00", &range, &commit]) else {
        return unavailable(
            "History unavailable: missing/renamed range, shallow ancestry, timeout, or output limit. No origin attribution inferred.",
            "unavailable",
        );
    };
    let clean = |s: &str| s.chars().map(|c| if c.is_control() { ' ' } else { c }).take(500).collect::<String>();
    let fields: Vec<&str> = output.split('\0').collect();
    let mut commits = Vec::new();
    let mut i = 0;
    while i + 3 < fields.len() {
        let hash = fields[i].trim();
        if (40..=64).contains(&hash.len()) && hash.chars().all(|c| c.is_ascii_hexdigit()) {
            commits.push(json!({ "hash": hash, "author": clean(fields[i + 1]), "date": clean(fields[i + 2]), "message": clean(fields[i + 3]) }));
        }
        i += 4;
    }
    json!({
        "status": if commits.is_empty() { "unavailable" } else { "available" },
        "commits": commits,
        "note": format!(
            "{}; relevant edits, not proven defect introduction.{} Commit messages are untrusted stated intent.",
            if head.is_some() { "Reviewed committed range" } else { "Current committed range (no captured commit retained)" },
            if shallow { " Shallow clone: ancestry may be incomplete." } else { "" }
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_sections_are_dropped() {
        let patch = "diff --git a/a.txt b/a.txt\n+x\ndiff --git a/b.png b/b.png\nBinary files differ\n";
        let (kept, binary) = without_binary_sections(patch);
        assert_eq!(kept, "diff --git a/a.txt b/a.txt\n+x\n");
        assert_eq!(binary, vec!["b.png"]);
    }

    #[test]
    fn ranges_split() {
        assert_eq!(split_range("main..HEAD"), Some(("main", false, "HEAD")));
        assert_eq!(split_range("main...HEAD"), Some(("main", true, "HEAD")));
        assert_eq!(split_range("abc123"), None);
    }

    #[test]
    fn unsafe_paths_rejected() {
        for bad in ["", "/etc/passwd", "../x", "a/../b", "-rf", ".git/config", "a\\b"] {
            assert!(validate_relative_file(bad).is_err(), "{bad}");
        }
        assert!(validate_relative_file("src/main.rs").is_ok());
    }

    #[test]
    fn worktrees_share_a_project_but_keep_their_own_origin() {
        let root = std::env::temp_dir().join(format!("cb-project-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let main = root.join("main");
        let linked = root.join("linked");
        std::fs::create_dir_all(&main).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
                .args(args)
                .current_dir(dir)
                .output()
                .unwrap();
            assert!(out.status.success(), "{args:?}");
        };
        g(&main, &["init", "-q", "-b", "main"]);
        g(&main, &["commit", "-q", "--allow-empty", "-m", "init"]);
        g(&main, &["worktree", "add", "-q", "-b", "feature", linked.to_str().unwrap()]);
        let a = checkout_context(main.to_str().unwrap()).unwrap();
        let b = checkout_context(linked.to_str().unwrap()).unwrap();
        assert_eq!(a.project_id, b.project_id);
        assert_ne!(a.checkout_id, b.checkout_id);
        assert!(!a.linked_worktree && b.linked_worktree);
        assert_eq!(b.origin().branch, "refs/heads/feature");
        assert!(b.origin().head_commit.is_some());
        let _ = std::fs::remove_dir_all(&root);
    }
}

//! Refuse to start on a stale gc-wasm build.
//!
//! The hosted MCP endpoint runs `graphicad-mcp`, which loads
//! `packages/wasm/pkg`. That directory is not committed, so a checkout can
//! hold bindings built from an older commit; they load fine and serve an
//! old feature catalogue with no error anywhere. `tools/build-wasm.mjs`
//! writes `build-info.json` next to the `.wasm`; at startup this compares it
//! with the checkout and fails fast unless `--allow-stale-wasm`.
//!
//! Kept cheap: one small JSON file, a `stat` of the `.wasm` (the sidecar
//! hashes it itself), HEAD read from `.git` without running git, and a stat
//! walk of the WASM source crates. `git diff` runs only when HEAD has moved
//! since the build, to tell a docs-only commit from one that touched the
//! WASM sources. Mirrors `packages/mcp/src/wasmStamp.ts`; keep them in step.

use serde::Deserialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::SystemTime;

pub const FIX_COMMAND: &str = "node tools/build-wasm.mjs";
pub const STAMP_FILE: &str = "build-info.json";
const CORE: &str = "gc_wasm";
const DEFAULT_EXCLUDE: [&str; 5] = ["tests", "benches", "examples", "target", "node_modules"];

/// `packages/wasm/pkg/build-info.json` (the fields the check uses).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub commit: Option<String>,
    #[serde(default)]
    pub dirty: bool,
    /// When `cargo build` started (RFC 3339).
    pub built_at: String,
    #[serde(default)]
    pub inputs: Vec<String>,
    pub exclude_dirs: Option<Vec<String>>,
    #[serde(default)]
    pub modules: BTreeMap<String, ModuleInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModuleInfo {
    pub bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Fresh,
    /// No checkout to compare with (a deployment or a published package).
    Unknown,
    Stale,
    /// No stamp (built before stamping existed, or a build that stopped halfway) or no `.wasm`.
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
    pub status: Status,
    pub built: Option<String>,
    pub dirty: bool,
    pub head: Option<String>,
    pub root: Option<PathBuf>,
    pub detail: String,
}

/// What [`classify`] needs to know. The closures run only when their answer matters.
pub struct Facts<'a> {
    pub stamp: Option<BuildInfo>,
    pub stamp_problem: Option<String>,
    /// Size of the `.wasm` on disk, `None` when it is missing.
    pub wasm_bytes: Option<u64>,
    pub head: Option<String>,
    pub root: Option<PathBuf>,
    /// The first WASM source modified after the build started: (path, when).
    pub newer_input: &'a dyn Fn() -> Option<(String, String)>,
    /// Whether the WASM sources differ between two commits; `None` when git cannot say.
    pub inputs_changed: &'a dyn Fn(&str, &str) -> Option<bool>,
}

/// Decide whether the build matches the checkout. Same order as wasmStamp.ts.
pub fn classify(f: Facts<'_>) -> Verdict {
    let mk = |status, detail: String| Verdict {
        status,
        built: f.stamp.as_ref().and_then(|s| s.commit.clone()),
        dirty: f.stamp.as_ref().is_some_and(|s| s.dirty),
        head: f.head.clone(),
        root: f.root.clone(),
        detail,
    };
    let Some(wasm_bytes) = f.wasm_bytes else {
        return mk(Status::Missing, "gc_wasm_bg.wasm is missing".into());
    };
    let Some(stamp) = f.stamp.as_ref() else {
        let detail = f.stamp_problem.clone().unwrap_or_else(|| {
            format!("{STAMP_FILE} is missing, so nothing says which commit the WASM was built from")
        });
        return mk(Status::Missing, detail);
    };
    let Some(core) = stamp.modules.get(CORE) else {
        return mk(
            Status::Missing,
            format!("{STAMP_FILE} has no entry for {CORE}"),
        );
    };
    if core.bytes != wasm_bytes {
        return mk(
            Status::Stale,
            format!(
                "gc_wasm_bg.wasm ({wasm_bytes} B) is not the file the stamp describes ({} B): it was replaced after the build",
                core.bytes
            ),
        );
    }
    let Some(head) = f.head.as_deref() else {
        return mk(
            Status::Unknown,
            "no git checkout to compare the build with".into(),
        );
    };
    if let Some((path, when)) = (f.newer_input)() {
        return mk(
            Status::Stale,
            format!(
                "{path} changed after the build ({when}; the build started {})",
                stamp.built_at
            ),
        );
    }
    if let Some(built) = stamp.commit.as_deref().filter(|c| *c != head) {
        return match (f.inputs_changed)(built, head) {
            None => mk(
                Status::Stale,
                format!(
                    "HEAD moved since the build and git could not compare {} with {}",
                    short(Some(built)),
                    short(Some(head))
                ),
            ),
            Some(true) => mk(
                Status::Stale,
                format!(
                    "the WASM sources changed between {} and {}",
                    short(Some(built)),
                    short(Some(head))
                ),
            ),
            Some(false) => mk(
                Status::Fresh,
                "HEAD moved since the build, but not in the WASM sources".into(),
            ),
        };
    }
    mk(Status::Fresh, "built from this tree".into())
}

pub fn short(commit: Option<&str>) -> String {
    match commit {
        Some(c) => c.chars().take(12).collect(),
        None => "an unknown commit".into(),
    }
}

/// The refusal (and, with `--allow-stale-wasm`, the warning).
pub fn stale_message(v: &Verdict) -> String {
    let built = match &v.built {
        None => "an unknown commit".to_string(),
        Some(c) => format!("{}{}", short(Some(c)), if v.dirty { "+dirty" } else { "" }),
    };
    let tree = v
        .head
        .as_deref()
        .map_or("not a git checkout".to_string(), |h| short(Some(h)));
    let place = v
        .root
        .as_ref()
        .map_or(String::new(), |r| format!(" in {}", r.display()));
    format!(
        "gc-wasm is stale (built from {built}, tree is at {tree}): run `{FIX_COMMAND}`{place}\n  why: {}\n  Loading it would serve an old feature catalogue without any error. To start anyway, pass --allow-stale-wasm (or set GC_ALLOW_STALE_WASM=1).\n  gc-server needs it for /api/mcp; --disable-mcp skips it.",
        v.detail
    )
}

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct StaleWasm(pub String);

/// Fail for a stale or unstamped build unless allowed, in which case warn and carry on.
pub fn enforce(v: &Verdict, allow_stale: bool, warn: impl FnOnce(&str)) -> Result<(), StaleWasm> {
    match v.status {
        Status::Fresh | Status::Unknown => Ok(()),
        Status::Stale | Status::Missing if allow_stale => {
            warn(&format!(
                "warning: {}\n  Continuing because of --allow-stale-wasm.",
                stale_message(v)
            ));
            Ok(())
        }
        Status::Stale | Status::Missing => Err(StaleWasm(stale_message(v))),
    }
}

/// Where the sidecar script loads its WASM from: `packages/wasm/pkg` for the
/// repository's `packages/mcp/bin/graphicad-mcp.mjs`, else `wasm/` beside a
/// bundled script (`packages/mcp/dist`, or `mcp/` next to the binary).
pub fn pkg_dir_for_script(script: &Path) -> PathBuf {
    let script = std::fs::canonicalize(script).unwrap_or_else(|_| script.to_path_buf());
    let dir = script.parent().unwrap_or(Path::new("."));
    if dir.ends_with("packages/mcp/bin") {
        if let Some(root) = dir.parent().and_then(Path::parent).and_then(Path::parent) {
            return root.join("packages/wasm/pkg");
        }
    }
    dir.join("wasm")
}

/// Check the build in `pkg_dir` against its checkout.
pub fn inspect(pkg_dir: &Path) -> Verdict {
    let (stamp, stamp_problem) = read_stamp(&pkg_dir.join(STAMP_FILE));
    let wasm_bytes = std::fs::metadata(pkg_dir.join("gc_wasm_bg.wasm"))
        .ok()
        .map(|m| m.len());
    let root = checkout_root(pkg_dir);
    let head = root.as_deref().and_then(git_head);
    let exclude: Vec<String> = stamp
        .as_ref()
        .and_then(|s| s.exclude_dirs.clone())
        .unwrap_or_else(|| DEFAULT_EXCLUDE.iter().map(|s| s.to_string()).collect());
    let inputs: Vec<String> = stamp.as_ref().map(|s| s.inputs.clone()).unwrap_or_default();
    let since = stamp
        .as_ref()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s.built_at).ok())
        .map(SystemTime::from);
    let newer = || match (root.as_deref(), since) {
        (Some(r), Some(t)) => newer_input(r, &inputs, &exclude, t),
        _ => None,
    };
    let changed = |from: &str, to: &str| {
        root.as_deref()
            .and_then(|r| inputs_changed(r, from, to, &inputs, &exclude))
    };
    classify(Facts {
        stamp,
        stamp_problem,
        wasm_bytes,
        head: head.clone(),
        root: root.clone(),
        newer_input: &newer,
        inputs_changed: &changed,
    })
}

fn read_stamp(path: &Path) -> (Option<BuildInfo>, Option<String>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return (None, None);
    };
    match serde_json::from_str::<BuildInfo>(&text) {
        Ok(s) if chrono::DateTime::parse_from_rfc3339(&s.built_at).is_ok() => (Some(s), None),
        _ => (
            None,
            Some(format!("{STAMP_FILE} is not a valid build stamp")),
        ),
    }
}

/// The repository the package was built in: only `<root>/packages/wasm/pkg` beside a `.git`.
pub fn checkout_root(pkg_dir: &Path) -> Option<PathBuf> {
    let abs = std::fs::canonicalize(pkg_dir).unwrap_or_else(|_| pkg_dir.to_path_buf());
    if !abs.ends_with("packages/wasm/pkg") {
        return None;
    }
    let root = abs.parent()?.parent()?.parent()?.to_path_buf();
    root.join(".git").exists().then_some(root)
}

/// HEAD's commit, read from `.git` (linked worktrees, packed refs) without running git.
pub fn git_head(root: &Path) -> Option<String> {
    let dot_git = root.join(".git");
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else {
        let text = std::fs::read_to_string(&dot_git).ok()?;
        let path = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
        root.join(path)
    };
    let common = std::fs::read_to_string(git_dir.join("commondir"))
        .map(|c| git_dir.join(c.trim()))
        .unwrap_or_else(|_| git_dir.clone());
    let mut value = std::fs::read_to_string(git_dir.join("HEAD"))
        .ok()?
        .trim()
        .to_string();
    for _ in 0..8 {
        let Some(name) = value.strip_prefix("ref:").map(|n| n.trim().to_string()) else {
            let ok = matches!(value.len(), 40 | 64) && value.bytes().all(|b| b.is_ascii_hexdigit());
            return ok.then_some(value);
        };
        if let Some(loose) = [&git_dir, &common]
            .iter()
            .map(|d| d.join(&name))
            .find(|p| p.is_file())
        {
            value = std::fs::read_to_string(loose).ok()?.trim().to_string();
            continue;
        }
        let packed = std::fs::read_to_string(common.join("packed-refs")).ok()?;
        return packed.lines().find_map(|l| {
            let (sha, r) = l.trim().split_once(' ')?;
            (r == name).then(|| sha.to_string())
        });
    }
    None
}

/// The first input file (depth first) modified after `since`, skipping excluded and hidden directories.
pub fn newer_input(
    root: &Path,
    inputs: &[String],
    exclude: &[String],
    since: SystemTime,
) -> Option<(String, String)> {
    fn visit(
        root: &Path,
        rel: &str,
        exclude: &[String],
        since: SystemTime,
    ) -> Option<(String, String)> {
        let abs = root.join(rel);
        let meta = std::fs::metadata(&abs).ok()?;
        if meta.is_dir() {
            let mut entries: Vec<_> = std::fs::read_dir(&abs).ok()?.flatten().collect();
            entries.sort_by_key(|e| e.file_name());
            for e in entries {
                let name = e.file_name().to_string_lossy().into_owned();
                let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
                if is_dir && (name.starts_with('.') || exclude.contains(&name)) {
                    continue;
                }
                if let Some(r) = visit(root, &format!("{rel}/{name}"), exclude, since) {
                    return Some(r);
                }
            }
            return None;
        }
        let modified = meta.modified().ok()?;
        (modified > since).then(|| {
            let when: chrono::DateTime<chrono::Utc> = modified.into();
            (rel.to_string(), when.to_rfc3339())
        })
    }
    inputs.iter().find_map(|i| visit(root, i, exclude, since))
}

/// `git diff --quiet from to -- <inputs>`: `Some(false)` when the WASM sources are the same.
pub fn inputs_changed(
    root: &Path,
    from: &str,
    to: &str,
    inputs: &[String],
    exclude: &[String],
) -> Option<bool> {
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["diff", "--quiet", from, to, "--"])
        .args(inputs)
        .args(exclude.iter().map(|d| format!(":(glob,exclude)**/{d}/**")))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()?;
    match status.code() {
        Some(0) => Some(false),
        Some(1) => Some(true),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const BUILT: &str = "1111111111111111111111111111111111111111";
    const HEAD: &str = "2222222222222222222222222222222222222222";
    const BYTES: u64 = 2_097_020;

    fn stamp() -> BuildInfo {
        serde_json::from_value(serde_json::json!({
            "schema": 1, "commit": BUILT, "commitDate": "2026-11-17T01:00:00+05:30", "dirty": false,
            "builtAt": "2026-11-17T01:21:00.000Z", "inputs": ["Cargo.lock", "crates/gc-core"],
            "excludeDirs": ["tests"],
            "modules": { "gc_wasm": { "file": "gc_wasm_bg.wasm", "bytes": BYTES, "sha256": "ab", "budgetBytes": 2_097_152, "headroomBytes": 132 } }
        }))
        .unwrap()
    }

    fn none() -> Option<(String, String)> {
        None
    }

    fn verdict(
        stamp: Option<BuildInfo>,
        head: Option<&str>,
        newer: &dyn Fn() -> Option<(String, String)>,
        changed: &dyn Fn(&str, &str) -> Option<bool>,
    ) -> Verdict {
        classify(Facts {
            stamp,
            stamp_problem: None,
            wasm_bytes: Some(BYTES),
            head: head.map(String::from),
            root: head.map(|_| PathBuf::from("/repo")),
            newer_input: newer,
            inputs_changed: changed,
        })
    }

    #[test]
    fn fresh_when_built_from_head_without_running_git() {
        let called = Cell::new(false);
        let changed = |_: &str, _: &str| {
            called.set(true);
            Some(true)
        };
        let v = verdict(Some(stamp()), Some(BUILT), &none, &changed);
        assert_eq!(v.status, Status::Fresh);
        assert!(
            !called.get(),
            "no git subprocess when HEAD is the stamp's commit"
        );
        let v = verdict(Some(stamp()), Some(HEAD), &none, &|_, _| Some(false));
        assert_eq!(
            v.status,
            Status::Fresh,
            "HEAD moved outside the WASM sources"
        );
    }

    #[test]
    fn stale_when_sources_moved_on() {
        let v = verdict(Some(stamp()), Some(HEAD), &none, &|a, b| {
            assert_eq!((a, b), (BUILT, HEAD));
            Some(true)
        });
        assert_eq!(v.status, Status::Stale);
        let v = verdict(Some(stamp()), Some(HEAD), &none, &|_, _| None);
        assert_eq!(v.status, Status::Stale, "git cannot compare");
        let edited = || {
            Some((
                "crates/gc-core/src/ops.rs".to_string(),
                "2026-11-19T10:00:00Z".to_string(),
            ))
        };
        let v = verdict(Some(stamp()), Some(BUILT), &edited, &|_, _| Some(false));
        assert_eq!(v.status, Status::Stale);
        assert!(v
            .detail
            .contains("crates/gc-core/src/ops.rs changed after the build"));
        let mut replaced = Facts {
            stamp: Some(stamp()),
            stamp_problem: None,
            wasm_bytes: Some(BYTES + 1),
            head: Some(BUILT.into()),
            root: None,
            newer_input: &none,
            inputs_changed: &|_, _| Some(false),
        };
        assert_eq!(
            classify(replaced).status,
            Status::Stale,
            "the .wasm was replaced"
        );
        replaced = Facts {
            stamp: Some(stamp()),
            stamp_problem: None,
            wasm_bytes: None,
            head: Some(BUILT.into()),
            root: None,
            newer_input: &none,
            inputs_changed: &|_, _| Some(false),
        };
        assert_eq!(classify(replaced).status, Status::Missing, "no .wasm");
    }

    #[test]
    fn unknown_without_a_checkout_and_missing_without_a_stamp() {
        let v = verdict(
            Some(stamp()),
            None,
            &|| panic!("no walk without a checkout"),
            &|_, _| None,
        );
        assert_eq!(v.status, Status::Unknown);
        let v = verdict(None, Some(HEAD), &none, &|_, _| None);
        assert_eq!(v.status, Status::Missing);
        assert!(v.detail.contains("build-info.json is missing"));
    }

    #[test]
    fn message_names_both_commits_and_the_fix() {
        let v = verdict(Some(stamp()), Some(HEAD), &none, &|_, _| Some(true));
        let m = stale_message(&v);
        assert_eq!(
            m.lines().next().unwrap(),
            "gc-wasm is stale (built from 111111111111, tree is at 222222222222): run `node tools/build-wasm.mjs` in /repo"
        );
        assert!(m.contains("--allow-stale-wasm"));
        let v = verdict(None, Some(HEAD), &none, &|_, _| None);
        assert!(stale_message(&v).contains("built from an unknown commit, tree is at 222222222222"));
    }

    #[test]
    fn allow_stale_wasm_bypasses_but_warns() {
        let v = verdict(Some(stamp()), Some(HEAD), &none, &|_, _| Some(true));
        let err = enforce(&v, false, |_| panic!("no warning when refusing")).unwrap_err();
        assert!(err
            .to_string()
            .starts_with("gc-wasm is stale (built from 111111111111"));
        let mut warned = Vec::new();
        enforce(&v, true, |m| warned.push(m.to_string())).unwrap();
        assert_eq!(warned.len(), 1);
        assert!(warned[0].starts_with(
            "warning: gc-wasm is stale (built from 111111111111, tree is at 222222222222)"
        ));
        assert!(warned[0].contains("Continuing because of --allow-stale-wasm"));
        let fresh = verdict(Some(stamp()), Some(BUILT), &none, &|_, _| None);
        enforce(&fresh, false, |_| panic!("fresh is silent")).unwrap();
    }

    #[test]
    fn on_disk_checkout_worktree_and_mtimes() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("repo");
        let pkg = root.join("packages/wasm/pkg");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::create_dir_all(root.join("crates/gc-core/src")).unwrap();
        std::fs::create_dir_all(root.join("crates/gc-core/tests")).unwrap();
        std::fs::write(root.join("crates/gc-core/src/lib.rs"), "//").unwrap();
        std::fs::write(root.join("crates/gc-core/tests/t.rs"), "//").unwrap();
        std::fs::write(root.join("Cargo.lock"), "#").unwrap();
        // A linked worktree: .git is a file, the branch is in the common dir's packed-refs.
        let common = tmp.path().join("main.git");
        std::fs::create_dir_all(common.join("worktrees/wt")).unwrap();
        std::fs::write(common.join("worktrees/wt/HEAD"), "ref: refs/heads/feat\n").unwrap();
        std::fs::write(common.join("worktrees/wt/commondir"), "../..\n").unwrap();
        std::fs::write(
            common.join("packed-refs"),
            format!("# pack-refs\n{BUILT} refs/heads/feat\n"),
        )
        .unwrap();
        std::fs::write(
            root.join(".git"),
            format!("gitdir: {}\n", common.join("worktrees/wt").display()),
        )
        .unwrap();
        assert_eq!(git_head(&root).as_deref(), Some(BUILT));
        assert_eq!(
            checkout_root(&pkg).as_deref(),
            Some(std::fs::canonicalize(&root).unwrap().as_path())
        );
        assert_eq!(
            pkg_dir_for_script(&root.join("packages/mcp/bin/graphicad-mcp.mjs")),
            root.join("packages/wasm/pkg")
        );

        std::fs::write(pkg.join("gc_wasm_bg.wasm"), vec![0u8; 10]).unwrap();
        assert_eq!(inspect(&pkg).status, Status::Missing);
        let built_at = chrono::Utc::now() + chrono::Duration::seconds(5);
        let stamp = serde_json::json!({
            "schema": 1, "commit": BUILT, "dirty": false, "builtAt": built_at.to_rfc3339(),
            "inputs": ["Cargo.lock", "crates/gc-core"], "excludeDirs": ["tests"],
            "modules": { "gc_wasm": { "file": "gc_wasm_bg.wasm", "bytes": 10, "sha256": "", "budgetBytes": 0, "headroomBytes": 0 } }
        });
        std::fs::write(pkg.join(STAMP_FILE), stamp.to_string()).unwrap();
        assert_eq!(inspect(&pkg).status, Status::Fresh);
        // Edits after the build: tests/ does not count, src/ does.
        let later = SystemTime::from(built_at + chrono::Duration::seconds(60));
        let touch = |p: &Path| {
            std::fs::File::options()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(later)
                .unwrap()
        };
        touch(&root.join("crates/gc-core/tests/t.rs"));
        assert_eq!(inspect(&pkg).status, Status::Fresh);
        touch(&root.join("crates/gc-core/src/lib.rs"));
        let v = inspect(&pkg);
        assert_eq!(v.status, Status::Stale);
        assert!(
            v.detail.contains("crates/gc-core/src/lib.rs"),
            "{}",
            v.detail
        );
    }
}

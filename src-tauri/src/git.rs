use crate::{field, hidden};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value as V};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

/// Variables that would bind a command to another repository or change Git's diagnostics.
const INHERITED: &[&str] = &[
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_PREFIX",
    "GIT_CEILING_DIRECTORIES",
    "GIT_DISCOVERY_ACROSS_FILESYSTEM",
    "GIT_QUARANTINE_PATH",
    "GIT_TRACE",
    "GIT_TRACE2",
    "GIT_TRACE2_EVENT",
    "GIT_TRACE2_PERF",
    "GIT_TRACE_PACKET",
    "GIT_TRACE_PERFORMANCE",
    "GIT_TRACE_SETUP",
    "GIT_CURL_VERBOSE",
];
/// Detaches a managed command from inherited repository bindings and interactive prompts.
pub fn isolate(c: &mut Command) {
    for key in INHERITED {
        c.env_remove(key);
    }
    c.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", ":")
        .env("GIT_SEQUENCE_EDITOR", ":")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .env("GCM_INTERACTIVE", "never")
        .stdin(std::process::Stdio::null());
}
pub const MINIMUM: (u32, u32, u32) = (2, 43, 0);
/// Parses `git version 2.43.0[.windows.1]` and checks it against the minimum.
pub fn supported(text: &str) -> Result<String> {
    let raw = text
        .trim()
        .strip_prefix("git version ")
        .context("无法识别 Git 版本输出")?;
    let mut parts = raw
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty());
    let mut next = || -> u32 { parts.next().and_then(|p| p.parse().ok()).unwrap_or(0) };
    let found = (next(), next(), next());
    ensure!(
        found >= MINIMUM,
        "Git 版本 {raw} 过旧。ADoing 需要 Git 2.43.0 或更新版本（Windows 使用 Git for Windows），升级后重新启动 ADoing"
    );
    Ok(raw.to_string())
}
/// Checks once, before the service starts, that the PATH Git can be run and is new enough.
pub fn require() -> Result<String> {
    let mut c = Command::new("git");
    hidden(&mut c);
    isolate(&mut c);
    let output = c.arg("--version").output().map_err(|_| {
        anyhow::anyhow!("未找到 Git。请安装 Git 2.43.0 或更新版本（Windows 使用 Git for Windows），确认在启动 ADoing 的环境中运行 git --version 成功，然后重新启动 ADoing")
    })?;
    ensure!(
        output.status.success(),
        "无法运行 git --version，请检查 Git 安装后重新启动 ADoing"
    );
    supported(&String::from_utf8_lossy(&output.stdout))
}
pub fn git(dir: &str, args: &[&str]) -> Result<String> {
    let mut c = Command::new("git");
    hidden(&mut c);
    isolate(&mut c);
    let output = c
        .current_dir(dir)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .args([
            "-c",
            "core.quotepath=false",
            "-c",
            "user.name=ADoing",
            "-c",
            "user.email=local@adoing.invalid",
            "--no-pager",
        ])
        .args(args)
        .output()
        .context("无法运行 Git，请检查路径和 Git 安装")?;
    ensure!(
        output.status.success(),
        "Git {} · {}",
        args.first().unwrap_or(&""),
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_string())
}
pub fn head(dir: &str) -> Result<String> {
    git(dir, &["rev-parse", "HEAD"])
}
pub fn branch(dir: &str) -> Result<String> {
    let b = git(dir, &["branch", "--show-current"])?;
    ensure!(!b.is_empty(), "需要本地分支和首次提交");
    Ok(b)
}
pub fn clean(dir: &str) -> Result<()> {
    ensure!(
        git(dir, &["status", "--porcelain", "--untracked-files=all"])?.is_empty(),
        "工作区有未提交的改动，请先检查文件"
    );
    Ok(())
}
pub fn check_identity(p: &V) -> Result<()> {
    let root = field(p, "root");
    let path = dunce::canonicalize(root).context("项目目录已不可用")?;
    ensure!(
        path == dunce::canonicalize(git(root, &["rev-parse", "--show-toplevel"])?)?,
        "项目根目录已变化"
    );
    if let Some(anchor) = p["anchor"].as_str() {
        ensure!(
            matches!(anchor.len(), 40 | 64) && anchor.bytes().all(|b| b.is_ascii_hexdigit()),
            "项目标识无效"
        );
        git(root, &["cat-file", "-e", &format!("{anchor}^{{commit}}")])
            .context("项目目录可能被替换，无法找到登记时的提交")?;
    }
    Ok(())
}

/// The repository's shared Git metadata folder, used to recognise the same repository.
pub fn metadata(root: &str) -> Result<PathBuf> {
    let dir = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    Ok(dunce::canonicalize(dir)?)
}
/// Registration accepts a repository root, including one without its first commit, and
/// refuses non-Git folders, subfolders, bare repositories and ADoing task worktrees.
pub fn inspect(dir: &str, home: &Path) -> Result<V> {
    let path = dunce::canonicalize(dir).context("目录不存在或不可访问")?;
    let root = path.to_string_lossy();
    let bare = git(&root, &["rev-parse", "--is-bare-repository"])
        .map_err(|_| anyhow::anyhow!("不是 Git 仓库，请选择 Git 仓库根目录"))?;
    ensure!(bare != "true", "裸仓库不可登记，请选择带工作区的仓库根目录");
    let top = git(&root, &["rev-parse", "--show-toplevel"])
        .map_err(|_| anyhow::anyhow!("请选择 Git 仓库根目录"))?;
    ensure!(
        path == dunce::canonicalize(top)?,
        "请选择 Git 仓库根目录，不能登记子目录"
    );
    if let Ok(work) = dunce::canonicalize(home.join("work")) {
        ensure!(!path.starts_with(work), "任务工作区不可登记为项目");
    }
    let own = dunce::canonicalize(git(
        &root,
        &["rev-parse", "--path-format=absolute", "--git-dir"],
    )?)?;
    let shared = metadata(&root)?;
    let name = path
        .file_name()
        .context("需要一个项目目录")?
        .to_string_lossy();
    let branch = git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default();
    Ok(
        json!({"id":crate::id(),"root":root,"anchor":head(&root).ok(),"branch":branch,"name":name,
        "gitdir":shared.to_string_lossy(),"linked":own != shared,"notes":"","memory":"","skills":[]}),
    )
}
pub fn checkout(root: &str, t: &mut V, home: &Path) -> Result<()> {
    let base = head(root)?;
    ensure!(
        branch(root)? == field(t, "branch") && base == field(t, "source"),
        "基准版本已变，请刷新基准并核对方案"
    );
    clean(root)?;
    let name = format!("adoing/{}", field(t, "id"));
    let path = home
        .join("work")
        .join(field(t, "id"))
        .to_string_lossy()
        .to_string();
    // A retry after an unsaved checkout reuses the untouched worktree it left behind.
    let reusable = Path::new(&path).join(".git").is_file()
        && git(&path, &["branch", "--show-current"]).ok().as_deref() == Some(name.as_str())
        && head(&path).ok().as_deref() == Some(base.as_str())
        && clean(&path).is_ok();
    if !reusable {
        git(root, &["worktree", "add", "-b", &name, &path, &base])?;
    }
    t["base"] = json!(base);
    t["ref"] = json!(name);
    t["path"] = json!(path);
    Ok(())
}
pub fn valid(t: &V) -> Result<&str> {
    let path = field(t, "path");
    ensure!(
        Path::new(path).join(".git").is_file() && branch(path)? == field(t, "ref"),
        "工作区或任务分支已变动"
    );
    git(
        path,
        &["merge-base", "--is-ancestor", field(t, "base"), "HEAD"],
    )?;
    Ok(path)
}
pub fn verified(t: &V) -> Result<()> {
    let path = valid(t)?;
    ensure!(
        head(path)? == field(t, "sha"),
        "审查版本已变化，请退回重新提交"
    );
    clean(path)
}
pub fn diff(t: &V, root: &str) -> Result<V> {
    let base = field(t, "base");
    let sha = field(t, "sha");
    if field(t, "stage") == "done" {
        return Ok(
            json!({"patch":git(root,&["diff","--no-ext-diff","--no-textconv","--stat","-p",base,sha])?}),
        );
    }
    let path = valid(t)?;
    if field(t, "stage") == "review" {
        verified(t)?;
    }
    Ok(
        json!({"summary":git(path,&["status","--short"])?,"patch":git(path,&["diff","--no-ext-diff","--no-textconv","--stat","-p",base,"--"])?}),
    )
}
pub fn snapshot(t: &V) -> Result<String> {
    let path = valid(t)?;
    git(path, &["add", "-A", "--", "."])?;
    if !git(path, &["diff", "--cached", "--name-only"])?.is_empty() {
        git(path, &["commit", "-m", field(t, "title")])?;
    }
    clean(path)?;
    ensure!(
        !git(path, &["diff", "--name-only", field(t, "base"), "HEAD"])?.is_empty(),
        "没有可验收的改动"
    );
    head(path)
}
fn split(raw: String) -> Vec<String> {
    raw.split('\0')
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
        .collect()
}
/// Files a delivery changes between the approved base and the candidate.
pub fn changed(dir: &str, from: &str, to: &str) -> Result<Vec<String>> {
    Ok(split(git(
        dir,
        &["diff", "--name-only", "--no-renames", "-z", from, to],
    )?))
}
/// Staged, unstaged and untracked paths in the target working tree.
fn local_changes(root: &str) -> Result<Vec<String>> {
    let raw = git(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    let mut out = vec![];
    let mut rows = raw.split('\0').filter(|r| !r.is_empty());
    while let Some(row) = rows.next() {
        let (code, path) = row.split_at(3.min(row.len()));
        out.push(path.to_string());
        if code.starts_with(['R', 'C']) {
            out.extend(rows.next().map(str::to_owned));
        }
    }
    Ok(out)
}
fn overlaps(a: &str, b: &str) -> bool {
    a == b || a.starts_with(&format!("{b}/")) || b.starts_with(&format!("{a}/"))
}
const KINDS: [&str; 11] = [
    "feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert",
];
fn is_conventional(line: &str) -> bool {
    let Some((head, subject)) = line.split_once(": ") else {
        return false;
    };
    let head = head.strip_suffix('!').unwrap_or(head);
    let kind = head.split('(').next().unwrap_or("");
    let scope_ok = match head.find('(') {
        None => true,
        Some(i) => head.ends_with(')') && head.len() > i + 2,
    };
    KINDS.contains(&kind) && scope_ok && !subject.trim().is_empty()
}
/// The delivery commit title: a Conventional Commits line written by the reviewer on a
/// `COMMIT:` line, otherwise derived from the verified task.
pub fn conventional(t: &V) -> String {
    let clip = |s: &str| s.chars().take(100).collect::<String>();
    if let Some(line) = field(t, "review")
        .lines()
        .find_map(|l| l.trim().strip_prefix("COMMIT:"))
        .map(str::trim)
        .filter(|l| is_conventional(l))
    {
        return clip(line);
    }
    let title = field(t, "title").replace(['\n', '\r'], " ");
    if is_conventional(&title) {
        return clip(&title);
    }
    let lower = title.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let kind = if has(&["修复", "fix", "bug", "错误", "缺陷"]) {
        "fix"
    } else if has(&["文档", "docs", "readme", "说明"]) {
        "docs"
    } else if has(&["测试", "test"]) {
        "test"
    } else if has(&["重构", "refactor"]) {
        "refactor"
    } else if has(&["性能", "perf"]) {
        "perf"
    } else {
        "feat"
    };
    clip(&format!("{kind}: {title}"))
}
/// Checks a delivery can be integrated without touching unrelated local work and writes its
/// merge commit object. Nothing in the target working tree or branch changes yet.
pub fn prepare(root: &str, t: &V, requested: &str) -> Result<(String, Vec<String>)> {
    let sha = field(t, "sha");
    let base = field(t, "base");
    ensure!(!sha.is_empty() && sha == requested, "请核对当前版本");
    verified(t)?;
    ensure!(
        branch(root)? == field(t, "branch") && head(root)? == base,
        "目标分支或版本已改变，请同步后重新验收"
    );
    let paths = changed(root, base, sha)?;
    let local = local_changes(root)?;
    let tracked: std::collections::HashSet<String> =
        split(git(root, &["ls-files", "-z"])?).into_iter().collect();
    let blocked: Vec<&str> = paths
        .iter()
        .filter(|p| {
            local.iter().any(|l| overlaps(l, p))
                || (!tracked.contains(*p) && Path::new(root).join(p).symlink_metadata().is_ok())
        })
        .map(String::as_str)
        .collect();
    ensure!(
        blocked.is_empty(),
        "目标仓库有与交付内容重叠的本地改动，已保留原改动：{}",
        blocked
            .iter()
            .take(10)
            .copied()
            .collect::<Vec<_>>()
            .join("、")
    );
    let message = format!(
        "{}\n\nADoing-Task: {}\nCandidate: {sha}\nSubmission: {}",
        conventional(t),
        field(t, "id"),
        field(t, "submission")
    );
    let tree = git(root, &["rev-parse", &format!("{sha}^{{tree}}")])?;
    let commit = git(
        root,
        &["commit-tree", &tree, "-p", base, "-p", sha, "-m", &message],
    )?;
    Ok((commit, paths))
}
fn present(root: &str, rev: &str, paths: &[String]) -> Result<std::collections::HashSet<String>> {
    let mut found = std::collections::HashSet::new();
    for chunk in paths.chunks(200) {
        let mut args = vec!["ls-tree", "-r", "-z", "--name-only", rev, "--"];
        args.extend(chunk.iter().map(String::as_str));
        found.extend(split(git(root, &args)?));
    }
    Ok(found)
}
/// Writes only the delivered paths into the target index and working tree, then moves the
/// branch from the approved base to the merge commit. Unrelated staged, unstaged and untracked
/// work is left exactly as it was. On failure the written paths are rolled back.
pub fn integrate(root: &str, t: &V, commit: &str, paths: &[String]) -> Result<()> {
    let sha = field(t, "sha");
    let base = field(t, "base");
    let apply = || -> Result<()> {
        let keep = present(root, sha, paths)?;
        let (write, gone): (Vec<&String>, Vec<&String>) =
            paths.iter().partition(|p| keep.contains(*p));
        for chunk in write.chunks(200) {
            let mut args = vec!["checkout", sha, "--"];
            args.extend(chunk.iter().map(|s| s.as_str()));
            git(root, &args)?;
        }
        for chunk in gone.chunks(200) {
            let mut args = vec!["rm", "-q", "--cached", "--ignore-unmatch", "--"];
            args.extend(chunk.iter().map(|s| s.as_str()));
            git(root, &args)?;
            for p in chunk {
                let file = Path::new(root).join(p);
                if file.is_file() {
                    fs::remove_file(file)?;
                }
            }
        }
        git(
            root,
            &[
                "update-ref",
                "-m",
                "ADoing delivery",
                &format!("refs/heads/{}", field(t, "branch")),
                commit,
                base,
            ],
        )?;
        Ok(())
    };
    if let Err(e) = apply() {
        if head(root).ok().as_deref() != Some(commit) {
            let kept = rollback(root, sha, paths);
            if !kept.is_empty() {
                return Err(e.context(format!("收尾期间有新编辑，已保留：{}", kept.join("、"))));
            }
        }
        return Err(e);
    }
    ensure!(head(root)? == commit, "合并后版本不一致");
    Ok(())
}
/// Undoes delivered paths that still hold exactly the candidate's content, restoring the
/// target's file and index entry. Paths edited meanwhile are kept and returned.
pub fn rollback(root: &str, sha: &str, paths: &[String]) -> Vec<String> {
    let mut kept = vec![];
    let ours = present(root, "HEAD", paths).unwrap_or_default();
    for p in paths {
        let file = Path::new(root).join(p);
        let current = if file.is_file() {
            git(root, &["hash-object", "--", p]).ok()
        } else {
            None
        };
        let delivered = git(
            root,
            &["rev-parse", "--verify", "-q", &format!("{sha}:{p}")],
        )
        .ok();
        if current != delivered {
            kept.push(p.clone());
            continue;
        }
        let restored = if ours.contains(p) {
            git(root, &["checkout", "HEAD", "--", p]).map(drop)
        } else {
            git(root, &["rm", "-q", "--cached", "--ignore-unmatch", "--", p])
                .map(drop)
                .and_then(|_| {
                    if file.is_file() {
                        fs::remove_file(&file)?;
                    }
                    Ok(())
                })
        };
        if restored.is_err() {
            kept.push(p.clone());
        }
    }
    kept
}
/// Brings the task worktree to the integrated commit so the target recheck runs on exactly
/// what was merged, apart from local work in the user's checkout.
pub fn follow(t: &V, merged: &str) -> Result<()> {
    let path = valid(t)?;
    if head(path)? == merged {
        return clean(path);
    }
    clean(path).context("项目已合入，但任务工作区有改动，同步受阻")?;
    git(
        path,
        &["merge", "--no-overwrite-ignore", "--ff-only", merged],
    )
    .context("项目已合入，任务工作区同步受阻")?;
    Ok(())
}
pub fn sync(root: &str, t: &V) -> Result<String> {
    let path = valid(t)?;
    clean(path)?;
    let base = head(root)?;
    ensure!(branch(root)? == field(t, "branch"), "目标分支已切换");
    ensure!(base != field(t, "base"), "当前已是最新版本");
    git(
        root,
        &["merge-base", "--is-ancestor", field(t, "base"), &base],
    )?;
    // Already merged by an attempt whose record was not saved: nothing left to do.
    if git(path, &["merge-base", "--is-ancestor", &base, "HEAD"]).is_ok() {
        return Ok(base);
    }
    let tree = git(path, &["merge-tree", "--write-tree", "HEAD", &base])
        .context("存在冲突，请在任务目录手动同步")?;
    let commit = git(
        path,
        &[
            "commit-tree",
            &tree,
            "-p",
            "HEAD",
            "-p",
            &base,
            "-m",
            "同步目标分支",
        ],
    )?;
    git(
        path,
        &["merge", "--no-overwrite-ignore", "--ff-only", &commit],
    )?;
    Ok(base)
}

// Resolve each component without following junctions, links, ADS or special files.
pub fn allowed_part(key: &str) -> bool {
    !matches!(
        key,
        ".git"
            | ".ssh"
            | ".gnupg"
            | "node_modules"
            | ".npmrc"
            | ".netrc"
            | ".pypirc"
            | "id_rsa"
            | "id_ed25519"
            | "credentials.json"
            | "auth.json"
    ) && !key.starts_with(".env")
        && !key.ends_with(".pem")
        && !key.ends_with(".key")
        && !key.starts_with("git~")
}
pub fn file(root: &str, rel: &str) -> Result<PathBuf> {
    #[cfg(windows)]
    use std::os::windows::fs::MetadataExt;
    ensure!(
        !rel.is_empty() && rel.len() < 500 && !rel.contains(['\\', ':', '\0', '\n', '\r']),
        "仅允许相对文件路径"
    );
    let mut path = dunce::canonicalize(root)?;
    for part in rel.split('/') {
        let key = part.to_lowercase();
        ensure!(
            !part.is_empty() && !part.ends_with(['.', ' ']) && allowed_part(&key),
            "受保护的文件路径 {rel}"
        );
        let base = key.split('.').next().unwrap_or("");
        ensure!(
            !matches!(base, "con" | "prn" | "aux" | "nul" | "clock$")
                && !(base.len() == 4 && (base.starts_with("com") || base.starts_with("lpt"))),
            "保留设备名"
        );
        path.push(part);
        if path.is_symlink() {
            anyhow::bail!("不允许链接路径")
        }
        if path.try_exists()? {
            #[cfg(windows)]
            ensure!(
                fs::symlink_metadata(&path)?.file_attributes() & 0x400 == 0,
                "不允许链接路径"
            );
            ensure!(
                dunce::canonicalize(&path)?.starts_with(dunce::canonicalize(root)?),
                "不允许链接路径"
            );
        }
    }
    Ok(path)
}
pub fn write(root: &str, rel: &str, body: &str) -> Result<()> {
    let path = file(root, rel)?;
    let parent = path.parent().context("无效目录")?;
    fs::create_dir_all(parent)?;
    let f = tempfile::NamedTempFile::new_in(parent)?;
    fs::write(f.path(), body)?;
    f.persist(path)?;
    Ok(())
}

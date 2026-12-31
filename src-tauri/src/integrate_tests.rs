//! R10: formal delivery keeps unrelated local work, refuses overlapping changes, writes a
//! Conventional Commits merge, and links candidate, merge and recheck without merging twice.
use super::*;

/// A candidate that edits `base.txt` (optional) and adds `new.txt`, checked and ready.
fn candidate(x: &Sandbox, title: &str, edit_base: bool, command: &str) -> V {
    let t = x.work(title);
    let path = PathBuf::from(field(&t, "path"));
    fs::write(path.join("new.txt"), "delivered\n").unwrap();
    if edit_base {
        fs::write(path.join("base.txt"), "candidate edit").unwrap();
    }
    let t = x
        .app
        .action(json!({"op":"submit","id":t["id"],"command":command}))
        .unwrap();
    if !command.is_empty() {
        x.app.action(json!({"op":"check","id":t["id"]})).unwrap();
        x.idle(&t);
    }
    x.app
        .action(json!({"op":"step","id":t["id"],"index":0}))
        .unwrap()
}
fn merge(x: &Sandbox, t: &V) -> Result<V> {
    x.app
        .action(json!({"op":"merge","id":t["id"],"sha":t["sha"],"submission":t["submission"]}))
}
fn status(root: &str) -> String {
    git::git(root, &["status", "--porcelain=v1", "--untracked-files=all"]).unwrap()
}

#[test]
fn unrelated_staged_unstaged_and_untracked_work_is_kept() -> Result<()> {
    let x = Sandbox::new();
    let root = PathBuf::from(&x.root);
    let t = candidate(&x, "修复登录提示", false, "");
    // Unrelated local work of every kind, including CRLF bytes and a staged new file.
    fs::write(root.join("base.txt"), b"local\r\nedit\r\n")?;
    fs::write(root.join("staged.txt"), "staged")?;
    git::git(&x.root, &["add", "staged.txt"])?;
    fs::write(root.join("loose.txt"), "untracked")?;
    let before = status(&x.root);
    let done = merge(&x, &t)?;
    assert_eq!(done["stage"], "done");
    landed(&x.root, &done["merged"], &t["sha"]);
    assert_eq!(
        git::git(&x.root, &["log", "--first-parent", "-1", "--format=%s"])?,
        "fix: 修复登录提示"
    );
    assert_eq!(fs::read(root.join("base.txt"))?, b"local\r\nedit\r\n");
    assert_eq!(fs::read_to_string(root.join("loose.txt"))?, "untracked");
    assert_eq!(
        fs::read_to_string(root.join("new.txt"))?.trim_end(),
        "delivered"
    );
    assert_eq!(status(&x.root), before, "本地改动与暂存状态不变");
    assert_eq!(
        git::git(&x.root, &["diff", "--cached", "--name-only"])?,
        "staged.txt"
    );
    // The record links candidate, approval and the commit that landed.
    let row = done["deliveries"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(row["merged"], done["merged"]);
    let check = row["checks"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(check["kind"], "merge");
    assert_eq!(check["candidate"], t["sha"]);
    assert_eq!(check["merged"], done["merged"]);
    assert_eq!(check["title"], "fix: 修复登录提示");
    // Approving again never merges twice.
    assert!(merge(&x, &t).is_err());
    assert!(x.app.action(json!({"op":"recover","id":t["id"]})).is_err());
    assert_eq!(git::head(&x.root)?, field(&done, "merged"));
    Ok(())
}

#[test]
fn overlapping_local_changes_block_and_stay_untouched() -> Result<()> {
    let x = Sandbox::new();
    let root = PathBuf::from(&x.root);
    let t = candidate(&x, "update base", true, "");
    let head = git::head(&x.root)?;
    let refused = |what: &str| {
        let err = merge(&x, &t).unwrap_err().to_string();
        assert!(err.contains("重叠"), "{what}: {err}");
        assert_eq!(git::head(&x.root).unwrap(), head, "{what}");
        if !matches!(what, "untracked" | "ignored") {
            assert!(!root.join("new.txt").exists(), "{what}");
        }
    };
    fs::write(root.join("base.txt"), "mine")?;
    refused("unstaged");
    assert_eq!(fs::read_to_string(root.join("base.txt"))?, "mine");
    git::git(&x.root, &["add", "base.txt"])?;
    refused("staged");
    assert_eq!(
        git::git(&x.root, &["diff", "--cached", "--name-only"])?,
        "base.txt"
    );
    git::git(&x.root, &["reset", "-q", "--", "base.txt"])?;
    git::git(&x.root, &["checkout", "--", "base.txt"])?;
    fs::write(root.join("new.txt"), "my own file")?;
    refused("untracked");
    assert_eq!(fs::read_to_string(root.join("new.txt"))?, "my own file");
    fs::remove_file(root.join("new.txt"))?;
    // An ignored file the delivery would replace also blocks.
    fs::write(root.join(".gitignore"), "new.txt\n")?;
    fs::write(root.join("new.txt"), "ignored but mine")?;
    refused("ignored");
    assert_eq!(
        fs::read_to_string(root.join("new.txt"))?,
        "ignored but mine"
    );
    fs::remove_file(root.join("new.txt"))?;
    fs::remove_file(root.join(".gitignore"))?;
    let done = merge(&x, &t)?;
    landed(&x.root, &done["merged"], &t["sha"]);
    assert_eq!(fs::read_to_string(root.join("base.txt"))?, "candidate edit");
    assert_eq!(status(&x.root), "");
    Ok(())
}

#[test]
fn a_moved_target_during_integration_is_rolled_back() -> Result<()> {
    let x = Sandbox::new();
    let root = PathBuf::from(&x.root);
    let t = candidate(&x, "rollback", false, "");
    let task = x.app.action(json!({"op":"state"}))?["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == t["id"])
        .unwrap()
        .clone();
    let (commit, paths) = git::prepare(&x.root, &task, field(&t, "sha"))?;
    assert_eq!(paths, vec!["new.txt".to_string()]);
    // Someone commits on the target between preparation and the branch update.
    fs::write(root.join("other.txt"), "other")?;
    git::git(&x.root, &["add", "other.txt"])?;
    git::git(&x.root, &["commit", "-m", "other"])?;
    let moved = git::head(&x.root)?;
    assert!(git::integrate(&x.root, &task, &commit, &paths).is_err());
    assert_eq!(git::head(&x.root)?, moved);
    assert!(!root.join("new.txt").exists(), "已撤回写入的文件");
    assert_eq!(status(&x.root), "");
    // Files edited meanwhile are kept and named.
    fs::write(root.join("new.txt"), "delivered\n")?;
    let kept = git::rollback(&x.root, field(&t, "sha"), &paths);
    assert!(kept.is_empty() && !root.join("new.txt").exists());
    fs::write(root.join("new.txt"), "edited meanwhile")?;
    let kept = git::rollback(&x.root, field(&t, "sha"), &paths);
    assert_eq!(kept, vec!["new.txt".to_string()]);
    assert_eq!(
        fs::read_to_string(root.join("new.txt"))?,
        "edited meanwhile"
    );
    Ok(())
}

#[test]
fn blocked_worktree_sync_is_resumed_without_merging_again() -> Result<()> {
    let x = Sandbox::new();
    let t = candidate(&x, "sync", false, "node -v");
    let done = merge(&x, &t)?;
    let merged = field(&done, "merged").to_string();
    // The task worktree is busy with another edit: the recheck reports it and changes nothing.
    let work = PathBuf::from(field(&t, "path"));
    fs::write(work.join("scratch.txt"), "in progress")?;
    x.app
        .action(json!({"op":"recheck","id":t["id"],"sha":t["sha"]}))?;
    let blocked = x.idle(&t);
    assert!(
        field(&blocked, "problem").contains("同步受阻"),
        "{}",
        blocked["problem"]
    );
    assert_eq!(blocked["delivery"], "merged");
    assert_eq!(git::head(&x.root)?, merged);
    fs::remove_file(work.join("scratch.txt"))?;
    x.app
        .action(json!({"op":"recheck","id":t["id"],"sha":t["sha"]}))?;
    let verified = x.idle(&t);
    assert_eq!(verified["delivery"], "verified", "{verified}");
    assert_eq!(verified["recheckedAt"], json!(merged));
    assert_eq!(git::head(&x.root)?, merged, "未重复合并");
    assert_eq!(git::head(field(&t, "path"))?, merged, "复测针对合入版本");
    let last = verified["deliveries"].as_array().unwrap().last().unwrap()["checks"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(last["kind"], "recheck");
    assert_eq!(last["merged"], json!(merged));
    Ok(())
}

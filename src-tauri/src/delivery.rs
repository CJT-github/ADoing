use crate::{field, git, process, V};
use anyhow::{ensure, Context, Result};
use serde_json::json;
use std::path::Path;

// Only remove a detached checkout allocated by this invocation.
pub fn isolate(
    home: &Path,
    root: &str,
    t: &V,
    stop: &process::Cancel,
    report: &(dyn Fn(String) + Sync),
) -> Result<()> {
    let sha = field(t, "sha");
    git::verified(t)?;
    ensure!(
        !sha.is_empty() && git::head(root)? == t["base"] && git::branch(root)? == t["branch"],
        "请先同步目标分支"
    );
    let dir = home.join("checks").join(crate::id());
    ensure!(!dir.try_exists()?, "验收目录已占用");
    let path = dir.to_str().context("验收路径编码错误")?;
    git::git(root, &["worktree", "add", "--detach", path, sha])?;
    let outcome = (|| -> Result<()> {
        process::alive(stop)?;
        git::clean(path)?;
        ensure!(git::head(path)? == sha, "检出版本错误");
        process::execute(
            &mut process::shell(path, field(t, "command")),
            None,
            stop,
            report,
        )?;
        ensure!(git::head(path)? == sha, "测试改变了验收提交");
        git::clean(path)?;
        git::verified(t)
    })();
    let cleanup = git::git(root, &["worktree", "remove", "--force", path]);
    if cleanup.is_err() {
        report(format!("请核对未清理的验收目录 {path}"));
    }
    outcome?;
    cleanup?;
    Ok(())
}

/// Reconciles an interrupted integration with the real target branch. A completed merge is
/// recorded as merged; an incomplete one is rolled back where safe and returns the paths that
/// were edited meanwhile and therefore kept.
pub fn recover(root: &str, t: &mut V) -> Result<Vec<String>> {
    let sha = field(t, "publishing").to_string();
    ensure!(
        !sha.is_empty() && t["stage"] == "review" && t["sha"] == sha.as_str(),
        "没有待核对的合并"
    );
    ensure!(
        git::branch(root)? == t["branch"],
        "目标分支已切换，不更改状态"
    );
    let head = git::head(root)?;
    let planned = field(t, "mergeCommit").to_string();
    if head == planned || (planned.is_empty() && head == sha) {
        t["stage"] = json!("done");
        t["merged"] = json!(head);
        t["publishing"] = V::Null;
        t["busy"] = json!("");
        t["job"] = V::Null;
        t["paused"] = json!(false);
        t["problem"] = V::Null;
        observe(t, "merge", true, "核对目标分支后确认已合入");
        return Ok(vec![]);
    }
    ensure!(
        head == field(t, "base"),
        "目标分支与交付提交不一致，不更改状态"
    );
    let paths = git::changed(root, field(t, "base"), &sha)?;
    let kept = git::rollback(root, &sha, &paths);
    t["publishing"] = V::Null;
    t["mergeCommit"] = V::Null;
    Ok(kept)
}

pub fn verify_rubric(t: &mut V) -> Result<()> {
    let review = field(t, "review");
    ensure!(
        t["passed"] == t["sha"]
            && t["sha"].is_string()
            && review.lines().last() == Some("VERDICT: PASS"),
        "未通过独立审查，保留候选供核对"
    );
    let mut lines = review.lines().map(str::trim);
    let mut evidence = vec![];
    let steps = t["steps"].as_array().context("缺少清单")?;
    ensure!(!steps.is_empty(), "缺少验收项");
    for i in 1..=steps.len() {
        let prefix = format!("{i}. ");
        let item = lines
            .find_map(|s| s.strip_prefix(&prefix))
            .context("独立审查缺少逐项证据，停止自动合并")?;
        ensure!(
            item.trim().chars().count() >= 6,
            "第 {i} 项证据过短，停止自动合并"
        );
        evidence.push(item.trim().to_owned());
    }
    for (item, proof) in t["steps"].as_array_mut().unwrap().iter_mut().zip(evidence) {
        item["done"] = json!(true);
        item["proof"] = json!(proof);
    }
    Ok(())
}

// An immutable observation belongs to one submission, even if the same commit is submitted again.
pub fn observe(t: &mut V, kind: &str, ok: bool, detail: &str) {
    let sha = field(t, "sha");
    if sha.is_empty() {
        return;
    }
    let mut record = json!({"id":crate::id(),"at":crate::now(),"kind":kind,"ok":ok,"text":detail.chars().take(28000).collect::<String>(),
    "proof":match (kind,ok){("browser",true)=>&t["evidence"],("recheck",true)=>&t["targetEvidence"],_=>&V::Null}});
    if matches!(kind, "merge" | "integrate" | "recheck") && t["merged"].is_string() {
        // Links the approved candidate, the commit that landed and the version rechecked.
        record["candidate"] = json!(sha);
        record["merged"] = t["merged"].clone();
        record["title"] = t["mergeTitle"].clone();
    }
    let version = t["submission"].clone();
    let entry = json!({"id":version,"sha":sha,"base":t["base"],"goal":t["goal"],"branch":t["branch"],"command":t["command"],"steps":t["steps"],"at":crate::now(),"checks":[]});
    if !t["deliveries"].is_array() {
        t["deliveries"] = json!([])
    }
    let checklist = t["steps"].clone();
    let rows = t["deliveries"].as_array_mut().unwrap();
    if rows
        .last()
        .is_none_or(|v| v["id"] != entry["id"] || v["sha"] != entry["sha"])
    {
        rows.push(entry)
    }
    let row = rows.last_mut().unwrap();
    row["steps"] = checklist;
    if record["merged"].is_string() {
        row["merged"] = record["merged"].clone();
    }
    row["checks"].as_array_mut().unwrap().push(record);
}

/// Delivery progress for the current submission. Merging alone is never reported as delivered:
/// `merged` waits for the target recheck, `recheckFailed` keeps the failure, and `unverified`
/// marks a merge without any recheck command or page replay to run.
pub fn state(t: &V) -> &'static str {
    let sha = field(t, "sha");
    if sha.is_empty() {
        return "";
    }
    match field(t, "stage") {
        "review" => {
            let review = field(t, "review").trim_end();
            let ready = t["steps"]
                .as_array()
                .is_none_or(|s| s.iter().all(|x| x["done"] == true))
                && (field(t, "command").is_empty() || t["passed"] == t["sha"])
                && (review.is_empty() || review.lines().last() == Some("VERDICT: PASS"))
                && (t["browserRequired"] != true || t["browserPass"] == t["sha"]);
            if ready {
                "awaiting"
            } else {
                "candidate"
            }
        }
        "done" => {
            if t["integratedPass"] == t["sha"] {
                return "verified";
            }
            let failed = t["deliveries"]
                .as_array()
                .into_iter()
                .flatten()
                .rfind(|row| row["id"] == t["submission"] && row["sha"] == t["sha"])
                .and_then(|row| row["checks"].as_array())
                .and_then(|checks| checks.iter().rfind(|c| c["kind"] == "recheck"))
                .is_some_and(|c| c["ok"] == false);
            if failed {
                "recheckFailed"
            } else if field(t, "command").is_empty() && t["browserRequired"] != true {
                "unverified"
            } else {
                "merged"
            }
        }
        _ => "",
    }
}

// Return only screenshots generated by the workbench. Exports and worktrees have their own lifetimes.
pub fn evidence_files(task: &V) -> std::collections::HashSet<String> {
    let checks = task["deliveries"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|d| d["checks"].as_array().into_iter().flatten())
        .map(|check| &check["proof"]);
    checks
        .chain([&task["evidence"], &task["targetEvidence"]])
        .filter_map(|proof| proof["screenshot"].as_str())
        .filter(|name| {
            name.strip_suffix(".png")
                .is_some_and(|stem| stem.len() == 12 && stem.bytes().all(|b| b.is_ascii_hexdigit()))
        })
        .map(str::to_owned)
        .collect()
}

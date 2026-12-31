use crate::{field, git};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value as V};
use std::{fs, path::Path};

pub fn steps(body: &str) -> V {
    json!(body
        .lines()
        .filter_map(|line| {
            let text = line
                .trim()
                .strip_prefix("- [")
                .or_else(|| line.trim().strip_prefix("* ["))?;
            let (mark, label) = text.split_once(']')?;
            if !matches!(mark, "x" | "X" | " ") || label.trim().is_empty() {
                return None;
            }
            Some(json!({"label":label.trim(),"done":mark!=" "}))
        })
        .collect::<Vec<_>>())
}
pub fn spec(t: &mut V, read: bool) -> Result<()> {
    let cwd = git::valid(t)?.to_string();
    let slug = slug(t);
    let dir = format!("openspec/changes/{slug}");
    let list = format!("{dir}/tasks.md");
    if read {
        let text = fs::read_to_string(git::file(&cwd, &list)?)?;
        let parsed = steps(&text);
        ensure!(
            parsed.as_array().is_some_and(|a| !a.is_empty()),
            "未发现可导入的任务项"
        );
        t["steps"] = parsed;
        return Ok(());
    }
    for (file, text) in documents(t)?.as_object().unwrap() {
        git::write(&cwd, &format!("{dir}/{file}"), text.as_str().unwrap())?;
    }
    t["spec"] = json!(dir);
    Ok(())
}
pub fn slug(t: &V) -> String {
    let key = field(t, "id");
    key.strip_prefix("T-")
        .map(str::to_owned)
        .unwrap_or_else(|| format!("adoing-{key}"))
}
pub fn documents(t: &V) -> Result<V> {
    let slug = slug(t);
    let title = field(t, "title");
    let goal = field(t, "goal");
    let plan = field(t, "plan");
    let mut items = String::from("## 1. Implementation\n\n");
    let mut checks = vec![];
    for (i, step) in t["steps"]
        .as_array()
        .context("未设置清单")?
        .iter()
        .enumerate()
    {
        let mark = if step["done"] == true { "x" } else { " " };
        let prefix = format!("1.{} ", i + 1);
        let label = field(step, "label");
        let desc = label.strip_prefix(&prefix).unwrap_or(label);
        items.push_str(&format!("- [{mark}] {prefix}{desc}\n"));
        checks.push(format!(
            "#### Scenario: Check {}\n- **WHEN** the change is evaluated\n- **THEN** {desc}\n",
            i + 1
        ))
    }
    ensure!(!checks.is_empty(), "请先在实施方案中添加 - [ ] 验收项");
    let mut docs = json!({
        "proposal.md":format!("# {title}\n\n## Why\n{goal}\n\n## What Changes\n{plan}\n\n## Impact\n{title}\n"),
        "design.md":format!("# {title}\n\n{plan}\n"),
        "tasks.md":items
    });
    docs[format!("specs/{slug}/spec.md")]=json!(format!("## ADDED Requirements\n\n### Requirement: {title}\nThe system SHALL meet the following goal: {goal}\n\n{}",checks.join("\n")));
    Ok(docs)
}
pub fn scan(dir: &Path, pid: &str) -> V {
    let mut out = vec![];
    for rel in [
        ".agents/skills",
        ".codex/skills",
        ".claude/skills",
        "skills",
    ] {
        let Ok(path) = git::file(&dir.to_string_lossy(), rel) else {
            continue;
        };
        let Ok(items) = fs::read_dir(path) else {
            continue;
        };
        for item in items.flatten().take(200) {
            let name = item.file_name().to_string_lossy().to_string();
            let Ok(file) = git::file(&dir.to_string_lossy(), &format!("{rel}/{name}/SKILL.md"))
            else {
                continue;
            };
            if !file
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 150000)
            {
                continue;
            }
            if let Ok(body) = fs::read_to_string(&file) {
                out.push(json!({"pid":pid,"name":name,"source":file,"body":body,"enabled":false,"roles":["plan","lead","build","review"]}))
            }
        }
    }
    json!(out)
}

pub fn note(state: &mut V, d: &V, remove: bool) -> Result<V> {
    use crate::{id, now, required};
    let key = field(d, "id");
    let pid = field(d, "pid");
    if !pid.is_empty() {
        ensure!(
            state["projects"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == pid),
            "无效项目"
        );
    }
    let notes = state["notes"].as_array_mut().context("记忆库格式错误")?;
    let mut version = now();
    let index = if !key.is_empty() {
        let i = notes
            .iter()
            .position(|n| n["id"] == key)
            .context("记忆已移除")?;
        let n = &notes[i];
        ensure!(
            n["updated"] == d["updated"] && n["pid"] == pid && n["role"] == d["role"],
            "记忆已变化，请重新打开"
        );
        if remove {
            notes.remove(i);
            return Ok(json!(true));
        }
        version = version.max(n["updated"].as_u64().unwrap_or(0) + 1);
        Some(i)
    } else {
        ensure!(!remove, "未选择记忆");
        None
    };
    let title = required(d, "title")?;
    let body = required(d, "body")?;
    ensure!(
        matches!(field(d, "role"), "plan" | "lead" | "build" | "review"),
        "角色无效"
    );
    ensure!(
        title.chars().count() <= 120 && body.chars().count() <= 8000,
        "标题或正文过长"
    );
    let kind = d["kind"]
        .as_str()
        .or_else(|| index.and_then(|i| notes[i]["kind"].as_str()))
        .unwrap_or("preference");
    ensure!(
        matches!(kind, "preference" | "reference" | "decision"),
        "无效记忆类型"
    );
    let entry = json!({"kind":kind,"id":index.map(|_|key.to_string()).unwrap_or_else(id),"pid":pid,"role":d["role"],"title":title,"body":body,"updated":version});
    if let Some(i) = index {
        notes.remove(i);
    }
    notes.insert(0, entry.clone());
    Ok(entry)
}

pub fn file_list(root: &str) -> Result<Vec<String>> {
    let data = git::git(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
    )?;
    let base = Path::new(root);
    Ok(data
        .split_terminator('\0')
        .filter(|name| {
            !name.contains(['\n', '\r'])
                && name.to_lowercase().split('/').all(git::allowed_part)
                && !base
                    .join(name)
                    .symlink_metadata()
                    .is_ok_and(|m| m.file_type().is_symlink())
        })
        .take(50000)
        .map(str::to_string)
        .collect())
}
/// Folders that Git ignores but which stay visible because they hold tracked files.
pub fn ignored_dirs(root: &str, files: &[String]) -> Result<Vec<String>> {
    let mut dirs: Vec<String> = files
        .iter()
        .flat_map(|f| {
            let parts: Vec<&str> = f.split('/').collect();
            (1..parts.len())
                .map(|n| parts[..n].join("/") + "/")
                .collect::<Vec<_>>()
        })
        .collect();
    dirs.sort();
    dirs.dedup();
    if dirs.is_empty() {
        return Ok(vec![]);
    }
    let mut c = std::process::Command::new("git");
    crate::hidden(&mut c);
    git::isolate(&mut c);
    let mut child = c
        .current_dir(root)
        .args(["check-ignore", "--no-index", "-z", "--stdin"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    let input = dirs.join("\0") + "\0";
    let mut stdin = child.stdin.take().context("无法启动进程")?;
    let writer = std::thread::spawn(move || {
        use std::io::Write;
        let _ = stdin.write_all(input.as_bytes());
    });
    let out = child.wait_with_output()?;
    let _ = writer.join();
    Ok(String::from_utf8_lossy(&out.stdout)
        .split_terminator('\0')
        .map(str::to_string)
        .collect())
}
pub fn read_file(root: &str, name: &str) -> Result<String> {
    use std::io::Read;
    let path = git::file(root, name)?;
    ensure!(file_list(root)?.iter().any(|f| f == name), "文件不可见");
    ensure!(path.is_file(), "仅支持普通文件");
    let mut data = Vec::new();
    fs::File::open(path)?.take(1048577).read_to_end(&mut data)?;
    ensure!(
        data.len() <= 1048576 && !data.contains(&0),
        "二进制文件或超过 1 MiB"
    );
    String::from_utf8(data).context("仅支持 UTF-8 文本")
}

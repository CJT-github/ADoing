use crate::{field, git};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value as V};
use std::{collections::BTreeMap, fs};

fn range<'a>(t: &'a V, root: &'a str) -> Result<(&'a str, Vec<&'a str>)> {
    let base = crate::required(t, "base")?;
    let (dir, tip) = match field(t, "stage") {
        "done" => (root, Some(crate::required(t, "sha")?)),
        "review" => {
            git::verified(t)?;
            (field(t, "path"), Some(crate::required(t, "sha")?))
        }
        "work" => (git::valid(t)?, None),
        _ => anyhow::bail!("尚未创建任务工作区"),
    };
    let mut args = vec![
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        base,
    ];
    args.extend(tip);
    Ok((dir, args))
}
fn new_text(dir: &str, name: &str) -> Result<String> {
    let path = git::file(dir, name)?;
    let metadata = fs::symlink_metadata(&path)?;
    ensure!(
        metadata.is_file() && metadata.len() <= 524288,
        "文件超过 512 KB 或非常规文件，请在任务目录核对"
    );
    let text = fs::read_to_string(path).context("非 UTF-8 文本，请在任务目录核对")?;
    ensure!(!text.contains('\0'), "二进制文件，请在任务目录核对");
    Ok(text)
}
fn collect(dir: &str, range: &[&str], live: bool) -> Result<BTreeMap<String, V>> {
    let mut files = BTreeMap::new();
    let mut args = range.to_vec();
    args.splice(5..5, ["--name-status", "-z"]);
    args.push("--");
    let changes = git::git(dir, &args)?;
    let mut fields = changes.split_terminator('\0');
    while let Some(kind) = fields.next() {
        let path = fields.next().context("Git 返回了不完整的变更列表")?;
        files.insert(path.to_owned(), json!({"name":path,"kind":kind}));
    }
    args[5] = "--numstat";
    for record in git::git(dir, &args)?.split_terminator('\0') {
        let mut parts = record.splitn(3, '\t');
        if let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next())
        {
            if let Some(row) = files.get_mut(path) {
                row["add"] = json!(added.parse::<usize>().ok());
                row["del"] = json!(removed.parse::<usize>().ok());
                row["binary"] = json!(added == "-");
            }
        }
    }
    if live {
        for name in git::git(dir, &["ls-files", "--others", "--exclude-standard", "-z"])?
            .split_terminator('\0')
        {
            files.insert(name.to_owned(), json!({"name":name,"kind":"?"}));
        }
    }
    Ok(files)
}
pub fn review(t: &V, root: &str, requested: Option<&str>) -> Result<V> {
    let (dir, mut args) = range(t, root)?;
    let files = collect(dir, &args, t["stage"] == "work")?;
    let Some(name) = requested else {
        return Ok(json!(files.into_values().collect::<Vec<_>>()));
    };
    let entry = files.get(name).context("文件变更已更新，请刷新列表")?;
    if entry["kind"] == "?" {
        let text = new_text(dir, name)?;
        let n = text.lines().count();
        let body = text
            .lines()
            .map(|line| format!("+{line}"))
            .collect::<Vec<_>>()
            .join("\n");
        return Ok(json!({"patch":format!("@@ -0,0 +1,{n} @@\n{body}"),"add":n,"del":0}));
    }
    if entry["binary"] == true {
        return Ok(json!({"notice":"二进制变更，请使用对应应用检查。"}));
    }
    // Only request one file; never include a path that was not returned by Git.
    args.extend(["--", name]);
    let text = git::git(dir, &args)?;
    const LIMIT: usize = 512 * 1024;
    let truncated = text.len() > LIMIT;
    let end = text.floor_char_boundary(text.len().min(LIMIT));
    Ok(json!({"patch":&text[..end],"truncated":truncated}))
}

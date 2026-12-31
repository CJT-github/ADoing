use crate::{field, git, id, required, sessions, V};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

const FILE: usize = 5 * 1024 * 1024;
const TOTAL: usize = 12 * 1024 * 1024;
const MAIN: &str = "SKILL.md";
const STALE: &str = "技能已变化，请重新核对";
type Files = BTreeMap<String, String>;

fn path_ok(path: &str) -> bool {
    !path.is_empty()
        && path.len() < 500
        && !path.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
        && !path.chars().any(char::is_control)
        && path.split('/').count() <= 48
        && path.split('/').all(|p| {
            let key = p.to_lowercase();
            let base = key.split('.').next().unwrap_or("").trim_end();
            !p.is_empty()
                && !p.ends_with(['.', ' '])
                && git::allowed_part(&key)
                && !matches!(base, "con" | "prn" | "aux" | "nul" | "clock$")
                && !(base.len() == 4 && (base.starts_with("com") || base.starts_with("lpt")))
        })
}
fn text(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes)
        .ok()
        .filter(|s| !s.contains('\0'))
}
fn header(body: &str) -> Result<Option<&str>> {
    ensure!(
        text(body.as_bytes()).is_some() && !body.trim().is_empty(),
        "SKILL.md 需要非空 UTF-8 文本"
    );
    let mut lines = body.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim) != Some("---") {
        return Ok(None);
    }
    let mut name = None;
    for line in lines {
        if line.trim() == "---" {
            return Ok(name);
        }
        if let Some(value) = line.strip_prefix("name:") {
            let value = value.trim().trim_matches(['\'', '"']).trim();
            ensure!(name.is_none() && !value.is_empty(), "SKILL.md 名称无效");
            name = Some(value);
        }
    }
    anyhow::bail!("SKILL.md 头部未结束")
}
fn manifest(body: &str, files: &Files) -> Result<V> {
    ensure!(files.len() < 2048, "技能文件数量超限");
    let mut total = body.len();
    ensure!(total <= FILE, "单个文件不能超过 5 MiB");
    let mut rows = vec![];
    let mut paths = HashSet::from([MAIN.to_lowercase()]);
    for (path, data) in files {
        let key = path.to_lowercase();
        ensure!(path_ok(path) && paths.insert(key), "文件路径无效或重复");
        let bytes = STANDARD.decode(data).context("文件编码无效")?;
        ensure!(bytes.len() <= FILE, "单个文件不能超过 5 MiB");
        total += bytes.len();
        ensure!(total <= TOTAL, "技能目录不能超过 12 MiB");
        rows.push(json!({"path":path,"size":bytes.len(),"binary":text(&bytes).is_none()}));
    }
    for path in &paths {
        for (i, _) in path.match_indices('/') {
            ensure!(!paths.contains(&path[..i]), "文件与目录重名");
        }
    }
    Ok(json!(rows))
}

// Never use an uploaded path as a local path. Only a server-generated file
// identifier is persisted. Board polling receives the index, not the file data.
fn storage(home: &Path, row: &V) -> Result<Option<PathBuf>> {
    let key = field(row, "bundle");
    if key.is_empty() {
        return Ok(None);
    }
    ensure!(
        key.len() == 32 && key.bytes().all(|x| x.is_ascii_hexdigit()),
        "技能存储标识无效"
    );
    Ok(Some(home.join(format!("skill-{key}.json"))))
}
fn load(home: &Path, row: &V) -> Result<Files> {
    match storage(home, row)? {
        None => Ok(Files::new()),
        Some(path) => {
            let info = fs::symlink_metadata(&path).context("无法读取技能文件")?;
            ensure!(
                info.is_file() && info.len() <= 20 * 1024 * 1024,
                "技能存储异常"
            );
            Ok(serde_json::from_slice(&fs::read(path)?)?)
        }
    }
}
fn publish(home: &Path, row: &mut V, files: &Files) -> Result<()> {
    let body = row["body"].as_str().context("缺少 SKILL.md")?;
    if let Some(name) = header(body)? {
        ensure!(name == row["name"], "保存不能更改技能名称")
    }
    row["files"] = manifest(body, files)?;
    row["revision"] = json!(id());
    row["bundle"] = V::Null;
    if !files.is_empty() {
        row["bundle"] = json!(uuid::Uuid::new_v4().simple().to_string());
        let f = tempfile::NamedTempFile::new_in(home)?;
        serde_json::to_writer(f.as_file(), files)?;
        f.as_file().sync_all()?;
        f.persist_noclobber(storage(home, row)?.unwrap())?;
    }
    Ok(())
}
pub fn discard(home: &Path, row: &V) {
    if let Ok(Some(path)) = storage(home, row) {
        let _ = fs::remove_file(path);
    }
}
fn find(s: &V, d: &V) -> Result<usize> {
    let key = required(d, "id")?;
    let i = s["skills"]
        .as_array()
        .unwrap()
        .iter()
        .position(|row| row["id"] == key)
        .context("技能已移除")?;
    let legacy_delete = field(d, "op") == "removeSkill"
        && s["skills"][i]["managed"] != true
        && d.get("revision").is_none();
    ensure!(
        legacy_delete || s["skills"][i]["revision"] == d["revision"],
        STALE
    );
    Ok(i)
}
// Sources are bound to a discovery root, never a file path supplied by a tool.
// Resolve the entire path again on every read, including all parent directories.
fn external_path(row: &V, path: &str) -> Result<PathBuf> {
    let root = if field(row, "pid").is_empty() {
        std::env::var(crate::HOME)?
    } else {
        required(row, "projectRoot")?.to_owned()
    };
    let name = required(row, "name")?;
    ensure!(
        path_ok(name) && !name.contains('/') && path_ok(path),
        "技能路径无效"
    );
    for folder in [
        ".agents/skills",
        ".codex/skills",
        ".claude/skills",
        "skills",
    ] {
        let prefix = format!("{folder}/{name}");
        if let Ok(file) = git::file(&root, &format!("{prefix}/{MAIN}")) {
            if file == Path::new(field(row, "source")) && file.is_file() {
                return git::file(&root, &format!("{prefix}/{path}"));
            }
        }
    }
    anyhow::bail!("外部技能不可用，请重新扫描")
}

fn external_bytes(row: &V, path: &str) -> Result<Vec<u8>> {
    use std::io::Read;
    let file = external_path(row, path)?;
    let meta = fs::symlink_metadata(&file)?;
    let limit = if path == MAIN { 150000 } else { FILE };
    ensure!(
        meta.is_file() && meta.len() <= limit as u64,
        "技能文件无效或超限"
    );
    let mut data = vec![];
    fs::File::open(file)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= limit, "技能文件无效或超限");
    Ok(data)
}
pub fn refresh(row: &mut V) -> Result<()> {
    if row["external"] != true {
        return Ok(());
    }
    let main = external_bytes(row, MAIN)?;
    row["body"] = json!(text(&main).context("技能主说明不可用")?);
    let root = external_path(row, MAIN)?.parent().unwrap().to_owned();
    let mut todo = vec![(root, String::new())];
    let mut files = vec![];
    let mut count = 0;
    while let Some((dir, prefix)) = todo.pop() {
        for entry in fs::read_dir(dir)?.flatten() {
            count += 1;
            ensure!(count <= 2048, "技能文件数量超限");
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') || (prefix.is_empty() && name == MAIN) {
                continue;
            }
            let rel = format!("{prefix}{name}");
            let Ok(file) = external_path(row, &rel) else {
                continue;
            };
            let meta = fs::symlink_metadata(file)?;
            if meta.is_dir() {
                todo.push((entry.path(), format!("{rel}/")))
            } else if meta.is_file() && meta.len() <= FILE as u64 {
                files.push(json!({"path":rel,"size":meta.len(),"binary":false}));
            }
        }
    }
    files.sort_by(|a, b| field(a, "path").cmp(field(b, "path")));
    row["files"] = V::Array(files);
    Ok(())
}
pub fn read(home: &Path, s: &V, d: &V) -> Result<V> {
    let row = &s["skills"][find(s, d)?];
    let path = d["path"].as_str().context("缺少路径")?;
    if row["external"] == true {
        let mut current = row.clone();
        refresh(&mut current)?;
        ensure!(
            path == MAIN
                || current["files"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|f| f["path"] == path),
            "文件不存在"
        );
        let bytes = external_bytes(&current, path)?;
        return Ok(match text(&bytes) {
            Some(body) => json!({"text":body,"files":current["files"]}),
            None => json!({"data":STANDARD.encode(bytes),"files":current["files"]}),
        });
    }
    if path == MAIN {
        return Ok(json!({"text":row["body"]}));
    }
    let files = load(home, row)?;
    let data = files.get(path).context("文件不存在")?;
    let bytes = STANDARD.decode(data)?;
    Ok(match text(&bytes) {
        Some(value) => json!({"text":value}),
        None => json!({"data":data}),
    })
}
pub fn active_ids(s: &V, p: &V, t: &V) -> V {
    let frozen = t["assignment"]["skills"].as_array();
    let ids: Vec<_> = frozen
        .unwrap_or_else(|| s["skills"].as_array().unwrap())
        .iter()
        .filter(|r| {
            if frozen.is_some() {
                return true;
            }
            if !field(r, "pid").is_empty() && r["pid"] != p["id"] {
                return false;
            }
            if t["main"] == true {
                sessions::main_skill(p, r)
            } else {
                ["plan", "lead", "build", "review"]
                    .iter()
                    .any(|role| sessions::role_skill(p, r, role, false))
            }
        })
        .map(|r| r["id"].clone())
        .collect();
    json!(ids)
}
pub fn idle(s: &V, row: &V) -> Result<()> {
    let used = s["tasks"].as_array().unwrap().iter().any(|t| {
        !field(t, "busy").is_empty()
            && (t["activeSkillIds"]
                .as_array()
                .is_some_and(|ids| ids.contains(&row["id"]))
                || ["pending", "chat"].iter().any(|key| {
                    t[*key]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .rev()
                        .take_while(|m| m["by"] != "Main")
                        .any(|m| {
                            m["material"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|f| f["skillId"] == row["id"])
                        })
                }))
    });
    ensure!(!used, "技能使用中，请在调用结束后重试");
    Ok(())
}
pub fn change(home: &Path, s: &mut V, d: &V) -> Result<(V, V)> {
    let op = field(d, "op");
    if op == "importSkill" {
        let mut files = Files::new();
        let input = d["files"].as_array().context("缺少目录文件")?;
        ensure!(
            input.len() <= 2048 && serde_json::to_vec(d)?.len() <= 16 * 1024 * 1024,
            "目录请求过大"
        );
        for file in input {
            let path = file["path"].as_str().context("文件路径无效")?;
            let data = file["data"].as_str().context("缺少文件内容")?;
            ensure!(
                files.insert(path.into(), data.into()).is_none(),
                "文件路径无效或重复"
            );
        }
        let main = files.remove(MAIN).context("根目录缺少 SKILL.md")?;
        let body =
            String::from_utf8(STANDARD.decode(main)?).context("SKILL.md 需要非空 UTF-8 文本")?;
        let name = header(&body)?.unwrap_or(required(d, "name")?);
        ensure!(
            name.len() <= 240 && !name.chars().any(char::is_control) && !name.contains(['/', '\\']),
            "技能名称无效"
        );
        ensure!(
            !s["skills"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| field(r, "pid").is_empty()
                    && field(r, "name").to_lowercase() == name.to_lowercase()),
            "已有同名技能"
        );
        let mut row = json!({"id":id(),"name":name,"body":body,"pid":"","source":"","roles":[],"enabled":false,"managed":true});
        publish(home, &mut row, &files)?;
        s["skills"].as_array_mut().unwrap().push(row.clone());
        return Ok((row, V::Null));
    }
    let i = find(s, d)?;
    let old = s["skills"][i].clone();
    ensure!(
        old["external"] != true || (op == "removeSkill" && !field(&old, "pid").is_empty()),
        "外部技能只读，请在管理全局加载中取消加载"
    );
    idle(s, &old)?;
    if op == "removeSkill" {
        s["skills"].as_array_mut().unwrap().remove(i);
        return Ok((V::Null, old));
    }
    let mut row = old.clone();
    let path = d["path"].as_str().context("缺少路径")?;
    ensure!(path_ok(path), "文件路径无效或重复");
    let mut files = load(home, &old)?;
    if op == "removeSkillFile" {
        ensure!(path != MAIN, "主说明只能随技能删除");
        let count = files.len();
        let prefix = format!("{path}/");
        files.retain(|p, _| p != path && !p.starts_with(&prefix));
        ensure!(files.len() < count, "文件不存在");
    } else {
        let value = d["text"].as_str().context("请填写文件内容")?;
        ensure!(text(value.as_bytes()).is_some(), "仅可编辑文本文件");
        let exists = path == MAIN || files.contains_key(path);
        ensure!(exists != (d["create"] == true), "文件已存在或已移除");
        if path == MAIN {
            row["body"] = json!(value)
        } else {
            if let Some(data) = files.get(path) {
                ensure!(text(&STANDARD.decode(data)?).is_some(), "二进制文件只读")
            }
            files.insert(path.into(), STANDARD.encode(value));
        }
    }
    row["managed"] = json!(true);
    publish(home, &mut row, &files)?;
    s["skills"][i] = row.clone();
    Ok((row, old))
}

// Keep only identity and defaults for unloaded sources. A name alone never
// reattaches a project to a different directory.
pub fn configure(s: &mut V, d: &V) -> Result<V> {
    let add = d["add"].as_array().context("请选择要导入的技能")?;
    let remove = d["remove"].as_array().context("请选择要导入的技能")?;
    ensure!(add.len() + remove.len() <= 500, "一次最多加载 500 个技能");
    if !s["unloadedSkills"].is_array() {
        s["unloadedSkills"] = json!([])
    }
    for selection in remove {
        let i = find(s, selection)?;
        let item = &s["skills"][i];
        ensure!(
            item["external"] == true && field(item, "pid").is_empty(),
            STALE
        );
        idle(s, item)?;
        let mut record = s["skills"].as_array_mut().unwrap().remove(i);
        record.as_object_mut().unwrap().remove("body");
        s["unloadedSkills"].as_array_mut().unwrap().push(record);
    }
    if !add.is_empty() {
        let home = std::env::var(crate::HOME)?;
        let candidates = crate::resources::scan(Path::new(&home), "");
        for chosen in add {
            let source = required(chosen, "source")?;
            let candidate = candidates
                .as_array()
                .unwrap()
                .iter()
                .find(|x| x["source"] == source)
                .context(STALE)?;
            ensure!(
                candidate["body"] == chosen["body"] && candidate["name"] == chosen["name"],
                STALE
            );
            ensure!(
                !s["skills"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|x| x["source"] == source && field(x, "pid").is_empty()),
                STALE
            );
            let previous = s["unloadedSkills"].as_array_mut().unwrap();
            let mut row = if let Some(i) = previous.iter().position(|v| v["source"] == source) {
                previous.remove(i)
            } else {
                json!({"id":id(),"name":candidate["name"],"pid":"","source":source,"external":true,"enabled":false,"roles":[]})
            };
            row["revision"] = json!(id());
            row["body"] = candidate["body"].clone();
            s["skills"].as_array_mut().unwrap().push(row);
        }
    }
    if let Some(enable) = d.get("enable") {
        ensure!(add.len() == 1 && remove.is_empty(), STALE);
        let pid = required(enable, "pid")?;
        let main = required(enable, "id")?;
        ensure!(
            s["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["main"] == true
                    && t["pid"] == pid
                    && t["id"] == main
                    && t["archived"] != true),
            "请选择当前项目的 Main 会话"
        );
        let item = s["skills"].as_array().unwrap().last().unwrap();
        let name = required(item, "name")?.to_string();
        let key = item["id"].clone();
        let project = s["projects"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|p| p["id"] == pid)
            .context("无效项目")?;
        ensure!(project["stopped"] != true, "项目已停止，请在总览启动");
        ensure!(project["mainSkills"][&name] == enable["previous"], STALE);
        if !project["mainSkills"].is_object() {
            project["mainSkills"] = json!({})
        }
        project["mainSkills"][name] = key;
    }
    Ok(json!({"added":add.len(),"removed":remove.len()}))
}

// A task owns its accepted bundle until permanent deletion. Other tasks may
// have accepted the very same revision, including tasks in the recycle bin.
pub fn release(home: &Path, state: &V, old: &V) {
    let Some(key) = old["bundle"].as_str() else {
        return;
    };
    let in_use = state["skills"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(
            state["tasks"]
                .as_array()
                .into_iter()
                .flatten()
                .flat_map(|t| t["assignment"]["skills"].as_array().into_iter().flatten()),
        )
        .any(|row| row["bundle"] == key);
    if !in_use {
        discard(home, old);
    }
}

pub fn selected<'a>(s: &'a V, t: &'a V, p: &V, actor: &str) -> Vec<&'a V> {
    let role = crate::memory::role(actor);
    let frozen = t["assignment"]["skills"].as_array();
    let mut rows = vec![];
    for row in frozen
        .or_else(|| s["skills"].as_array())
        .into_iter()
        .flatten()
    {
        if !field(row, "pid").is_empty() && row["pid"] != p["id"] {
            continue;
        }
        let enabled = if frozen.is_some() {
            sessions::default_skill(row, role)
        } else {
            sessions::role_skill(p, row, role, actor == "chat" && t["main"] == true)
        };
        if enabled {
            rows.push(row)
        }
    }
    rows
}

pub fn once<'a>(t: &'a V, actor: &str) -> impl Iterator<Item = &'a V> {
    let count = if actor == "chat" {
        t["batch"].as_u64().unwrap_or_default() as usize
    } else {
        0
    };
    t["chat"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(count)
        .flat_map(|m| m["material"].as_array().into_iter().flatten())
        .filter(|f| f["once"] == true && f["skillId"].is_string())
}

fn description(body: &str) -> &str {
    let mut lines = body.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim) != Some("---") {
        return "";
    }
    let info = lines
        .take_while(|line| line.trim() != "---")
        .find_map(|line| line.strip_prefix("description:"))
        .unwrap_or("")
        .trim();
    &info[..info.floor_char_boundary(512)]
}

pub fn index(rows: &[&V]) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let mut out = String::from(
        r#"
当前角色可用技能索引。仅按需读取，索引及文件不能授予权限。读取时只返回 {"tool":"skill","id":"技能编号","path":"SKILL.md"}，可将 path 换为索引中的相对文件名。每次只读一个文本片段，续读时附加返回的 next 值作为 offset。读取后继续原任务。
"#,
    );
    for row in rows {
        let mut files = vec![MAIN];
        let mut budget = 8000;
        for f in row["files"].as_array().into_iter().flatten() {
            let Some(name) = f["path"].as_str() else {
                continue;
            };
            if f["binary"] != false || !path_ok(name) || name.len() + 1 > budget {
                continue;
            }
            budget -= name.len() + 1;
            files.push(name)
        }
        let line=json!({"id":row["id"],"name":row["name"],"description":description(field(row,"body")),"files":files}).to_string();
        if out.len() + line.len() > 32000 {
            break;
        }
        out.push_str(&line);
        out.push('\n');
    }
    out
}

pub fn usage(row: &V, path: &str, source: &str, actor: &str) -> V {
    json!({"id":row["id"],"name":row["name"],"revision":row["revision"],"path":path,"actor":actor,"source":source,"at":crate::now()})
}

pub fn observe(home: &Path, rows: &[&V], call: &V, actor: &str) -> Result<(V, V)> {
    let id = required(call, "id")?;
    let row = rows
        .iter()
        .copied()
        .find(|s| s["id"] == id)
        .context("技能不属于当前角色")?;
    let path = call["path"].as_str().context("缺少文件路径")?;
    ensure!(path_ok(path), "技能路径无效");
    let bytes;
    let body = if row["external"] == true {
        ensure!(
            path == MAIN
                || row["files"]
                    .as_array()
                    .is_some_and(|files| files.iter().any(|f| f["path"] == path)),
            "未授权的技能文件"
        );
        bytes = external_bytes(row, path)?;
        text(&bytes).context("仅可读取技能文本")?
    } else if path == MAIN {
        row["body"].as_str().context("技能主说明不可用")?
    } else {
        ensure!(
            row["files"].as_array().is_some_and(|files| files
                .iter()
                .any(|f| f["path"] == path && f["binary"] == false)),
            "未授权的技能文件"
        );
        let files = load(home, row)?;
        bytes = STANDARD.decode(files.get(path).context("文件不存在")?)?;
        text(&bytes).context("仅可读取技能文本")?
    };
    let start = match call.get("offset") {
        None => 0,
        Some(v) => v.as_u64().context("技能片段位置无效")? as usize,
    };
    ensure!(
        start <= body.len() && body.is_char_boundary(start),
        "技能片段位置无效"
    );
    let end = body.floor_char_boundary(body.len().min(start + 16000));
    let result = json!({"id":id,"path":path,"offset":start,"text":&body[start..end],"next":(end<body.len()).then_some(end)});
    Ok((result, usage(row, path, "read", actor)))
}

pub fn record(task: &mut V, rows: Vec<V>) {
    if rows.is_empty() || task["main"] == true {
        return;
    }
    if !task["skillLog"].is_array() {
        task["skillLog"] = json!([])
    }
    let run = task["job"]["run"].clone();
    let history = task["skillLog"].as_array_mut().unwrap();
    for mut row in rows {
        row["run"] = run.clone();
        if !history.iter().rev().any(|old| {
            ["run", "actor", "id", "path", "revision", "source"]
                .iter()
                .all(|k| old[*k] == row[*k])
        }) {
            history.push(row);
        }
    }
    if history.len() > 250 {
        history.drain(..history.len() - 250);
        task["skillTruncated"] = json!(true);
    }
}

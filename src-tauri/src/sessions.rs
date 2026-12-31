use crate::{agents, field, id, now, required, resources, V};
use anyhow::{ensure, Context, Result};
use serde_json::json;

// Called while holding the same state lock as the removal. The dispatch path
// has already rejected running, paused, stale or unconfirmed requests.
pub fn check_delete(state: &V, t: &V) -> Result<()> {
    let rows = state["tasks"].as_array().context("任务记录无效")?;
    ensure!(
        rows.iter()
            .any(|row| row["main"] == true && row["pid"] == t["pid"] && row["id"] != t["id"]),
        "这是项目的最后一个 Main 会话，不能删除"
    );
    ensure!(
        t["pending"].as_array().is_none_or(Vec::is_empty),
        "会话仍有待处理的输入"
    );
    ensure!(
        !t["proposal"].is_string() && !t["scope"].is_string(),
        "请先处理待确认的任务范围或提案"
    );
    ensure!(
        !t["chat"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|m| m["suggestion"].is_object() && m["decision"].is_null()),
        "请先处理待确认的记忆建议"
    );
    // A recycled task can still be restored and must keep its notification destination.
    ensure!(
        !rows.iter().any(|row| row["origin"] == t["id"]
            && (row["stage"] != "done"
                || row["paused"] == true
                || !field(row, "busy").is_empty()
                || matches!(crate::delivery::state(row), "merged" | "recheckFailed"))),
        "会话仍关联未完成任务，请同时检查回收站"
    );
    Ok(())
}

pub fn workspace<'a>(project: &'a V, t: &'a V) -> Result<&'a str> {
    if t["path"].is_string() {
        crate::git::valid(t)
    } else {
        Ok(field(project, "root"))
    }
}

// Supplementary messages are stored separately until the preceding turn settles.
// Keeping them out of the in-flight model context makes ordering deterministic.
pub fn enqueue(state: &V, p: &V, t: &mut V, d: &V) -> Result<()> {
    ensure!(
        t["archived"] != true && t["deleted"].is_null() && p["stopped"] != true,
        "请先还原会话或启动项目"
    );
    let body = field(d, "body");
    ensure!(
        !body.trim().is_empty()
            || d["references"].as_array().is_some_and(|v| !v.is_empty())
            || d["paths"].as_array().is_some_and(|v| !v.is_empty()),
        "请输入消息或添加附件"
    );
    ensure!(body.chars().count() <= 32000, "单条消息最多 32000 字");
    let mut item = json!({"id":id(),"by":"我","body":body,"at":now()});
    let mut material = Vec::new();
    for name in d["paths"].as_array().into_iter().flatten() {
        ensure!(material.len() < 4, "最多选择四份项目文件");
        let path = name.as_str().context("文件名无效")?;
        ensure!(
            !material.iter().any(|m: &V| m["name"] == path),
            "不能重复引用同一文件"
        );
        let text = agents::tracked(workspace(p, t)?, path)?;
        ensure!(text.len() <= 65536, "参考文件超过 64 KB");
        material.push(json!({"name":path,"body":text}));
    }
    validate_chat_files(&d["references"])?;
    let has_images = |files: &V| {
        files
            .as_array()
            .is_some_and(|rows| rows.iter().any(|f| f["image"].is_string()))
    };
    if has_images(&d["references"])
        || t["pending"]
            .as_array()
            .is_some_and(|pending| pending.iter().any(|row| has_images(&row["material"])))
    {
        let enabled = if t["job"]["op"] == "chat" && !field(t, "busy").is_empty() {
            t["job"]["vision"] == true
        } else {
            crate::models::chat_vision(state, t)?
        };
        ensure!(enabled, "当前模型未启用视觉输入，请在模型与角色中核对连接");
    }
    for f in d["references"].as_array().into_iter().flatten() {
        let key = if f["image"].is_string() {
            "image"
        } else {
            "body"
        };
        let mut clean = json!({"name":f["name"]});
        clean[key] = f[key].clone();
        material.push(clean);
    }
    if let Some(skill) = d["skill"].as_str().filter(|s| !s.is_empty()) {
        let row = state["skills"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == skill && (field(r, "pid").is_empty() || r["pid"] == p["id"]))
            .context("技能不属于当前项目")?;
        if let Some(revision) = d.get("skillRevision") {
            ensure!(*revision == row["revision"], "技能已变化，请重新核对");
        }
        let mut row = row.clone();
        crate::skills::refresh(&mut row)?;
        material
            .push(json!({"external":row["external"],"projectRoot":row["projectRoot"],"source":row["source"],"pid":row["pid"],"name":row["name"],"body":row["body"],"once":true,"skillId":row["id"],"id":row["id"],"revision":row["revision"],"bundle":row["bundle"],"files":row["files"]}));
    }
    if !material.is_empty() {
        item["material"] = json!(material);
    }
    if !t["pending"].is_array() {
        t["pending"] = json!([])
    }
    let q = t["pending"].as_array_mut().unwrap();
    ensure!(q.len() < 10, "本轮等待消息已达 10 条");
    q.push(item);
    Ok(())
}
pub fn consume(t: &mut V) {
    let inputs = t["pending"].take();
    t["pending"] = json!([]);
    let rows = inputs.as_array().unwrap();
    t["batch"] = json!(rows.len());
    t["chat"]
        .as_array_mut()
        .unwrap()
        .extend(rows.iter().cloned());
}

pub fn reply(t: &mut V, text: &str) {
    let mut msg = json!({"id":id(),"by":"Main","body":text,"purpose":"normal","at":now()});
    if let Ok(data) = serde_json::from_str::<V>(text) {
        if t["main"] == true
            && data["purpose"] == "attention"
            && !field(&data, "answer").trim().is_empty()
        {
            msg["purpose"] = json!("attention");
            msg["body"] = data["answer"].clone();
        }
        if t["main"] == true && matches!(field(&data, "manage"), "tasks" | "skills") {
            msg["manage"] = json!({"section":data["manage"],"query":field(&data,"query").chars().take(120).collect::<String>()});
            msg["body"] = json!(data["answer"].as_str().unwrap_or("请核对后选择操作。"));
        }
        let note = &data["suggestMemory"];
        if t["main"] == true && !field(note, "title").is_empty() && !field(note, "body").is_empty()
        {
            msg["suggestion"] = json!({"role":"plan","pid":t["pid"],"title":field(note,"title"),"body":field(note,"body")});
            msg["body"] = json!(data["answer"].as_str().unwrap_or("是否保存到项目记忆？"));
        }
    }
    crate::designs::capture(t, &mut msg);
    t["chat"].as_array_mut().unwrap().push(msg);
    t["batch"] = json!(0);
}
pub fn decide_note(s: &mut V, t: &mut V, d: &V) -> Result<()> {
    ensure!(t["main"] == true, "只允许在来源会话中确认记忆");
    let key = required(d, "message")?;
    let msg = t["chat"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|m| m["id"] == key)
        .context("找不到对应回复")?;
    ensure!(
        msg["suggestion"].is_object() && msg["decision"].is_null(),
        "此建议已处理"
    );
    if d["accept"] == true {
        resources::note(s, &msg["suggestion"], false)?;
    }
    msg["decision"] = json!(d["accept"] == true);
    Ok(())
}
pub fn strip(view: &mut V) {
    if let Some(row) = view.as_object_mut() {
        row.remove("designs");
    }
    for key in ["chat", "pending"] {
        for item in view[key].as_array_mut().into_iter().flatten() {
            for f in item["material"].as_array_mut().into_iter().flatten() {
                *f = json!({"name":f["name"],"once":f["once"],"isImage":f["image"].is_string()});
            }
        }
    }
}

// Diagnostics intentionally omit raw messages, tools, files, paths and credentials.
pub fn diagnostics(s: &V, pid: &str) -> V {
    let rows=s["tasks"].as_array().unwrap().iter().filter(|t|t["pid"]==pid).map(|t|{
        let timeline=t["events"].as_array().unwrap().iter().map(|e|json!({"at":e["at"],"chars":field(e,"text").chars().count()})).collect::<Vec<_>>();
        json!({"id":t["id"],"session":t["main"]==true,"origin":t["origin"],"updated":t["updated"],"stage":t["stage"],"phase":t["busy"],"tokens":t["tokens"],"paused":t["paused"]==true,"error":!field(t,"problem").is_empty(),"events":timeline,
        "checked":t["sha"].is_string()&&t["passed"]==t["sha"],"workerCount":t["workers"]["definition"]["jobs"].as_array().map_or(0,Vec::len)})
    }).collect::<Vec<_>>();
    json!({"version":env!("CARGO_PKG_VERSION"),"project":pid,"at":now(),"records":rows})
}

/// Change Name: a short English action phrase (at most 32 ASCII characters with hyphens) plus a
/// 6-digit lowercase hex suffix. The Task ID is `T-` followed by the Change Name.
pub fn change_name(title: &str, custom: &str) -> String {
    let base = if custom.trim().is_empty() {
        title
    } else {
        custom
    };
    let slug = base
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .to_lowercase();
    let name = slug.get(..32).unwrap_or(&slug).trim_end_matches('-');
    let name = if name.is_empty() {
        "update-project"
    } else {
        name
    };
    format!("{name}-{}", &id()[..6])
}
pub fn task_id(title: &str, custom: &str) -> String {
    format!("T-{}", change_name(title, custom))
}
pub fn proposal(t: &V, d: &V) -> Result<V> {
    let title = required(d, "title")?;
    let goal = required(d, "goal")?;
    let plan = required(d, "plan")?;
    let key = task_id(title, field(d, "change"));
    let prototype = field(d, "prototype");
    crate::designs::validate(t, prototype)?;
    let mut snap = json!({"id":key,"title":title,"goal":goal,"plan":plan,"at":now(),"command":field(d,"command"),"source":t["source"],"branch":t["branch"],"prototype":prototype,"steps":resources::steps(plan)});
    if snap["steps"].as_array().is_some_and(|a| !a.is_empty()) {
        snap["documents"] = resources::documents(&snap)?;
    }
    Ok(snap)
}

pub fn validate_files(input: &V, limit: usize) -> Result<()> {
    validate_material(input, limit, false)
}
fn validate_chat_files(input: &V) -> Result<()> {
    validate_material(input, 5, true)
}
pub const IMAGE_ENCODED_LIMIT: usize = (5 * 1024 * 1024_usize).div_ceil(3) * 4;
fn validate_material(input: &V, limit: usize, chat: bool) -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if input.is_null() {
        return Ok(());
    }
    let items = input.as_array().context("附件格式无效")?;
    ensure!(items.len() <= limit, "附件数量过多");
    let mut total = 0;
    for f in items {
        let name = required(f, "name")?;
        if chat {
            ensure!(
                name.len() <= 1024
                    && !name.chars().any(char::is_control)
                    && !matches!(
                        name.trim()
                            .rsplit('.')
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .as_str(),
                        "pdf"
                            | "doc"
                            | "docx"
                            | "docm"
                            | "xls"
                            | "xlsx"
                            | "xlsm"
                            | "ppt"
                            | "pptx"
                            | "pptm"
                            | "zip"
                            | "rar"
                            | "7z"
                            | "tar"
                            | "gz"
                            | "bz2"
                            | "xz"
                    ),
                "不支持此附件类型"
            );
        }
        if let Some(data) = f["image"].as_str() {
            let (kind, payload) = data.split_once(";base64,").context("图片数据不完整")?;
            ensure!(
                f["body"].is_null()
                    && matches!(
                        kind,
                        "data:image/png" | "data:image/jpeg" | "data:image/webp"
                    )
                    && payload.len() <= IMAGE_ENCODED_LIMIT,
                "图片格式或大小无效"
            );
            let bytes = STANDARD.decode(payload)?;
            ensure!(
                bytes.len() <= if chat { 5 * 1048576 } else { 1048576 },
                "图片格式或大小无效"
            );
            if chat {
                ensure!(
                    match kind {
                        "data:image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                        "data:image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
                        "data:image/webp" =>
                            bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
                        _ => false,
                    },
                    "图片格式或大小无效"
                );
            }
            total += bytes.len();
        } else {
            let body = f["body"].as_str().context("附件必须是图片或文本")?;
            ensure!(
                body.len() <= (if chat { 1048576 } else { 65536 })
                    && !body.contains('\0')
                    && (!chat || (!body.starts_with("%PDF-") && !body.starts_with("PK\x03\x04"))),
                "文本附件格式或大小无效"
            );
            total += body.len();
        }
        ensure!(!chat || total <= 10 * 1048576, "附件合计不能超过 10 MiB");
    }
    Ok(())
}

pub fn images(t: &V) -> V {
    let mut out = t["references"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|f| f["image"].is_string())
        .cloned()
        .collect::<Vec<_>>();
    let mut recent = t["chat"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(12)
        .flat_map(|message| message["material"].as_array().into_iter().flatten().rev())
        .filter(|f| f["image"].is_string())
        .take(5)
        .cloned()
        .collect::<Vec<_>>();
    recent.reverse();
    out.extend(recent);
    V::Array(out)
}

// Store role IDs and an immutable copy of the instructions selected at handoff.
// Credentials stay in the OS key store and are never part of this snapshot.
pub fn assignment(state: &V, pid: &V, d: &V) -> Result<V> {
    let preset = field(d, "preset");
    let template = if preset.is_empty() {
        None
    } else {
        Some(
            state["presets"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == preset)
                .context("执行方案已删除")?,
        )
    };
    let mut config = template
        .map(|p| p["roles"].clone())
        .unwrap_or_else(|| state["roles"].clone());
    let project = state["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| p["id"] == *pid)
        .context("未找到记录")?;
    let mut skills = vec![];
    for role in ["plan", "lead", "build", "review"] {
        if let Some(key) = d["assignments"][role].as_str() {
            config[role] = json!(key);
        }
        let key = field(&config, role);
        ensure!(
            key.is_empty()
                || state["profiles"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["id"] == key),
            "角色模型已失效"
        );
        let selected = d["skillIds"][role].as_array();
        let mut found = 0;
        for row in state["skills"].as_array().unwrap() {
            if !field(row, "pid").is_empty() && row["pid"] != *pid {
                continue;
            }
            let default = role_skill(project, row, role, false);
            if selected.map_or(default, |ids| ids.contains(&row["id"])) {
                found += 1;
                skills.push(json!({"external":row["external"],"projectRoot":row["projectRoot"],"source":row["source"],"pid":row["pid"],"id":row["id"],"name":row["name"],"body":row["body"],"roles":[role],"enabled":true,"revision":row["revision"],"files":row["files"],"bundle":row["bundle"]}));
            }
        }
        ensure!(
            selected.is_none_or(|ids| ids.len() == found),
            "所选技能不再可用"
        );
    }
    Ok(
        json!({"name":template.map(|p|field(p,"name")).unwrap_or("默认分配"),"roles":config,"skills":skills,"custom":d["skillIds"].is_object()||d["assignments"].is_object()}),
    )
}

pub fn publish(t: &mut V, d: &V) -> Result<()> {
    let mut snap = proposal(t, d)?;
    snap["scope"] = t["job"]["scope"].clone();
    t["plan"] = snap["plan"].clone();
    if !t["proposals"].is_array() {
        t["proposals"] = json!([])
    }
    t["proposal"] = snap["id"].clone();
    t["proposals"].as_array_mut().unwrap().push(snap);
    t["scope"] = V::Null;
    Ok(())
}

// No command, working directory, private messages, note contents or skill bodies.
pub fn catalog(state: &V, project: &V) -> V {
    let tasks:Vec<_>=state["tasks"].as_array().into_iter().flatten().filter(|r|r["main"]!=true && r["pid"]==project["id"]).map(|r|json!({"id":r["id"],"title":r["title"],"stage":r["stage"],"recycled":r["deleted"].is_number(),"tags":r["tags"],"paused":r["paused"]==true})).collect();
    let skills:Vec<_>=state["skills"].as_array().into_iter().flatten().filter(|r|field(r,"pid").is_empty() || r["pid"]==project["id"]).map(|r|json!({"id":r["id"],"name":r["name"],"project":r["pid"]==project["id"],"enabled":main_skill(project,r)})).collect();
    json!({"tasks":tasks,"skills":skills})
}

pub fn main_skill(p: &V, row: &V) -> bool {
    role_skill(p, row, "plan", true)
}

// An empty string explicitly disables a name. Missing keys inherit library defaults.
// Main's overrides never apply to the separate planner in a task.
pub fn role_skill(p: &V, row: &V, role: &str, main: bool) -> bool {
    let attr = match role {
        "plan" if main => Some("mainSkills"),
        "lead" => Some("leadSkills"),
        "build" => Some("buildSkills"),
        _ => None,
    };
    if let Some(selected) = attr.and_then(|a| p[a].get(field(row, "name"))) {
        return selected == &row["id"];
    }
    default_skill(row, role)
}

pub fn default_skill(row: &V, role: &str) -> bool {
    row["enabled"] == true
        && row["roles"]
            .as_array()
            .is_some_and(|roles| roles.iter().any(|r| r == role))
}

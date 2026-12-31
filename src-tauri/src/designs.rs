//! Prototype directories live inside the conversation. No model-supplied path is
//! ever opened on the host. A version is a complete immutable set of files.
use crate::{field, id, V};
use anyhow::{ensure, Context, Result};
use serde_json::json;

fn directory(language: &str, body: &str) -> Option<V> {
    if body.is_empty() || body.len() > 300_000 {
        return None;
    }
    if language == "html" {
        return Some(json!({"files":{"index.html":body}}));
    }
    if language == "diagram" {
        let data: V = serde_json::from_str(body).ok()?;
        let steps = data["steps"].as_array()?;
        if !(1..=12).contains(&steps.len())
            || steps.iter().any(|v| {
                v.as_str().is_none_or(|s| {
                    s.trim().is_empty() || s.chars().count() > 24 || s.chars().any(char::is_control)
                })
            })
        {
            return None;
        }
        return Some(
            json!({"card":data["card"],"name":data["name"],"files":{"index.html":"<main></main>","steps.json":serde_json::to_string(steps).ok()?}}),
        );
    }
    if language != "prototype" {
        return None;
    }
    let data: V = serde_json::from_str(body).ok()?;
    let files = data["files"].as_object()?;
    if files.len() > 32 || field(&data["files"], "index.html").trim().is_empty() {
        return None;
    }
    for (path, source) in files {
        if path.len() > 180
            || !source.is_string()
            || !path.split('/').all(|part| {
                !part.is_empty()
                    && !part.starts_with('.')
                    && !part.ends_with('.')
                    && part
                        .chars()
                        .all(|c| c.is_alphanumeric() || "-_.".contains(c))
            })
        {
            return None;
        }
        if !path.ends_with(".html") && !path.ends_with(".css") {
            let url = source.as_str()?;
            let kind = path.rsplit_once('.')?.1;
            let kind = if kind == "jpg" { "jpeg" } else { kind };
            if !matches!(kind, "png" | "jpeg" | "webp")
                || !url.starts_with(&format!("data:image/{kind};base64,"))
            {
                return None;
            }
        }
    }
    Some(data)
}

fn blocks(text: &str) -> impl Iterator<Item = (&str, &str)> {
    let mut parts = text.split("```");
    parts.next();
    std::iter::from_fn(move || {
        let block = parts.next()?;
        parts.next()?;
        Some(
            block
                .split_once('\n')
                .map(|(lang, body)| (lang.trim(), body.trim()))
                .unwrap_or(("", "")),
        )
    })
}

pub fn capture(t: &mut V, msg: &mut V) {
    if t["main"] != true {
        return;
    }
    let text = field(msg, "body").to_owned();
    let mut prose = String::new();
    let mut rest = text.as_str();
    let mut count = 0;
    while let Some((before, code)) = rest.split_once("```") {
        let Some((raw, after)) = code.split_once("```") else {
            break;
        };
        prose.push_str(before);
        rest = after;
        let parsed = raw.split_once('\n').and_then(|(language, body)| {
            directory(&language.trim().to_ascii_lowercase(), body.trim())
        });
        if let Some(data) = parsed.filter(|_| count < 8) {
            let card = field(&data, "card").trim();
            let name = field(&data, "name").trim();
            if name.chars().count() <= 60
                && card.len() <= 80
                && register(t, msg, card, name, &data["files"])
            {
                count += 1;
                continue;
            }
        }
        prose.push_str(&format!("```{raw}```"));
    }
    if count > 0 {
        prose.push_str(rest);
        msg["body"] = json!(prose.trim());
    }
}

fn register(t: &mut V, msg: &mut V, card: &str, name: &str, files: &V) -> bool {
    let previous = t["chat"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .find_map(|(i, m)| {
            (!card.is_empty() && !name.is_empty()).then_some(())?;
            let j = m["designs"]
                .as_array()?
                .iter()
                .position(|v| v["card"] == card && v["name"] == name)?;
            Some((i, j))
        });
    let (anchor, revision) = if let Some((i, j)) = previous {
        (
            t["chat"][i]["id"].clone(),
            t["chat"][i]["designs"][j]["revision"].as_u64().unwrap_or(0) + 1,
        )
    } else {
        (msg["id"].clone(), 1)
    };
    let mut meta = json!({"format":"adoing-v1","card":card,"name":name,"session":t["id"],"message":anchor,"version":id(),"revision":revision,"at":msg["at"]});
    if files["steps.json"].is_string() {
        meta["kind"] = json!("diagram");
    }
    let mut bundle = meta.clone();
    bundle["files"] = files.clone();
    let source = bundle.to_string();
    if source.len() > 320_000 {
        return false;
    }
    if !t["designs"].is_array() {
        t["designs"] = json!([]);
    }
    t["designs"]
        .as_array_mut()
        .unwrap()
        .push(json!({"version":meta["version"],"source":source}));
    if let Some((i, j)) = previous {
        t["chat"][i]["designs"][j] = meta;
    } else {
        if !msg["designs"].is_array() {
            msg["designs"] = json!([]);
        }
        msg["designs"].as_array_mut().unwrap().push(meta.take());
    }
    true
}

pub fn read(t: &V, request: &V) -> Result<V> {
    let version = &request["version"];
    ensure!(
        t["main"] == true
            && t["pid"] == request["pid"]
            && version.is_string()
            && t["chat"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["id"] == request["message"]
                    && m["designs"]
                        .as_array()
                        .is_some_and(|rows| rows.iter().any(|v| v["version"] == *version))),
        "此会话的预览不可用"
    );
    let row = t["designs"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["version"] == *version)
        .context("此会话的预览不可用")?;
    Ok(row["source"].clone())
}

// Resolve the current card under the workspace lock, never from client HTML.
pub fn replacement(state: &V, task: &V, request: &V) -> Result<Option<V>> {
    let design = &request["design"];
    ensure!(request["prototype"].is_null(), "请从来源会话选择原型");
    if design.is_null() {
        ensure!(request["confirmDesign"].is_null(), "请从来源会话选择原型");
        return Ok(None);
    }
    ensure!(
        request["pid"] == task["pid"]
            && request["updated"] == task["updated"]
            && task["origin"].is_string()
            && design["id"] == task["origin"]
            && design["pid"] == task["pid"]
            && design["version"].is_string()
            && request["confirmDesign"] == design["version"],
        "请核对任务和原型版本后确认变更"
    );
    let origin = state["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == task["origin"] && row["pid"] == task["pid"] && row["main"] == true)
        .context("此会话的预览不可用")?;
    Ok(Some(
        read(origin, design).context("原型已更新，请重新选择并确认")?,
    ))
}

pub fn validate(t: &V, source: &str) -> Result<()> {
    if source.is_empty() {
        return Ok(());
    }
    let valid = if let Ok(bundle) = serde_json::from_str::<V>(source) {
        bundle["session"] == t["id"]
            && read(
                t,
                &json!({"pid":t["pid"],"message":bundle["message"],"version":bundle["version"]}),
            )
            .is_ok_and(|v| v == source)
    } else {
        // Before versioned directories, only a complete HTML fence was selectable.
        t["chat"].as_array().unwrap().iter().any(|m| {
            m["by"] == "Main"
                && blocks(field(m, "body"))
                    .any(|(lang, body)| lang.eq_ignore_ascii_case("html") && body == source)
        })
    };
    ensure!(
        source.len() <= 320000 && valid,
        "原型版本已变化，请重新选择并发布提案"
    );
    Ok(())
}

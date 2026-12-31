//! Build a scoped export from stored records. Never accept arbitrary file paths from the client.
use crate::{field, models, V};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{fs, path::Path};

struct Export {
    keys: Vec<String>,
    files: Vec<V>,
    missing: Vec<String>,
    size: usize,
}
impl Export {
    fn matches(&self, bytes: &[u8]) -> bool {
        self.keys
            .iter()
            .any(|k| bytes.windows(k.len()).any(|part| part == k.as_bytes()))
    }
    fn scrub(&self, v: &mut V) {
        match v {
            V::Object(o) => {
                for item in o.values_mut() {
                    self.scrub(item)
                }
            }
            V::Array(a) => {
                for item in a {
                    self.scrub(item)
                }
            }
            V::String(text) => {
                for k in &self.keys {
                    if text.contains(k) {
                        *text = text.replace(k, "[REDACTED]")
                    }
                }
            }
            _ => {}
        }
    }
    fn add(&mut self, path: String, data: Option<Vec<u8>>) -> Result<bool> {
        let Some(bytes) = data else {
            self.missing.push(format!("{path} · unavailable"));
            return Ok(false);
        };
        if self.matches(&bytes) || self.matches(path.as_bytes()) {
            self.missing
                .push(format!("{path} · blocked by credential filter"));
            return Ok(false);
        }
        self.size += bytes.len();
        ensure!(
            self.size <= 100 * 1024 * 1024,
            "单个任务的导出材料超过 100 MB"
        );
        self.files
            .push(json!({"path":path,"data":STANDARD.encode(bytes)}));
        Ok(true)
    }
    fn attachments(&mut self, files: &V, owner: &str) -> Result<V> {
        let mut rows = vec![];
        for (idx, f) in files.as_array().into_iter().flatten().enumerate() {
            if f["once"] == true {
                continue;
            }
            let name = field(f, "name").rsplit(['/', '\\']).next().unwrap_or("");
            let safe: String = name
                .chars()
                .take(96)
                .map(|c| {
                    if c.is_alphanumeric() || "._- ".contains(c) {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let clean = safe.trim_matches(['.', ' ']);
            let stem = clean
                .split('.')
                .next()
                .unwrap_or("")
                .trim_end()
                .to_ascii_uppercase();
            let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || stem.starts_with("COM")
                || stem.starts_with("LPT");
            let leaf = if clean.is_empty() || reserved {
                "file"
            } else {
                clean
            };
            let id = format!("{owner}-{idx}");
            let path = format!("attachments/{id}/{leaf}");
            let data = if let Some(image) = f["image"].as_str() {
                image
                    .split_once(',')
                    .and_then(|(_, b)| STANDARD.decode(b).ok())
            } else {
                f["body"].as_str().map(|s| s.as_bytes().to_vec())
            };
            if self.add(path.clone(), data)? {
                rows.push(json!({"name":leaf,"path":path,"id":id}))
            }
        }
        Ok(json!(rows))
    }
}
pub fn build(home: &Path, state: &V, t: &V, include: bool) -> Result<V> {
    let mut out = Export {
        keys: models::export_keys(home, state)?,
        files: vec![],
        missing: vec![],
        size: 0,
    };
    let mut row = json!({});
    for key in [
        "id",
        "title",
        "origin",
        "stage",
        "branch",
        "base",
        "sha",
        "goal",
        "plan",
        "steps",
        "command",
        "review",
        "passed",
        "isolatedPass",
        "integratedPass",
        "browserPass",
        "problem",
        "created",
        "updated",
        "events",
        "tags",
        "deliveries",
        "modelActivity",
        "busy",
        "paused",
        "tokens",
        "usage",
    ] {
        if let Some(val) = t.get(key) {
            row[key] = val.clone()
        }
    }
    let w = &t["workers"];
    row["workers"] = json!({"jobs":w["definition"]["jobs"],"done":w["done"].as_object().map(|o|o.keys().collect::<Vec<_>>()),"published":w["published"],"active":w["active"]});
    let mut messages = vec![];
    let origin = state["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| m["id"] == t["origin"] && m["pid"] == t["pid"] && m["main"] == true);
    let scope = &t["snapshot"]["scope"];
    let main = origin
        .into_iter()
        .flat_map(|m| m["chat"].as_array().into_iter().flatten())
        .filter(|m| scope.is_string() && m["id"] == *scope);
    for (i, m) in main
        .chain(t["chat"].as_array().into_iter().flatten())
        .enumerate()
    {
        let mut msg = json!({"id":m["id"],"by":m["by"],"at":m["at"],"body":m["body"]});
        if include {
            msg["files"] = out.attachments(&m["material"], &format!("message-{i}"))?
        }
        messages.push(msg)
    }
    row["chat"] = json!(messages);
    if include {
        row["attachments"] = out.attachments(&t["references"], "goal")?;
        if let Some(docs) = t["snapshot"]["documents"].as_object() {
            for (key, text) in docs {
                ensure!(
                    key.split('/').all(|s| !s.is_empty()
                        && !s.starts_with('.')
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))),
                    "无效的规划路径"
                );
                out.add(
                    format!("artifacts/{key}"),
                    text.as_str().map(|s| s.as_bytes().to_vec()),
                )?;
            }
        }
        let html = t["prototype"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or(t["snapshot"]["prototype"].as_str())
            .unwrap_or("");
        if !html.is_empty() {
            if out.matches(html.as_bytes()) {
                out.missing
                    .push("prototype · blocked by credential filter".into())
            } else {
                row["previewSource"] = json!(html);
                row["prototypes"] = json!([{"path":"prototypes/1/index.html"}]);
            }
        }
        for check in row
            .get_mut("deliveries")
            .and_then(V::as_array_mut)
            .into_iter()
            .flatten()
            .flat_map(|r| {
                r.get_mut("checks")
                    .and_then(V::as_array_mut)
                    .into_iter()
                    .flatten()
            })
        {
            let Some(name) = check["proof"]["screenshot"].as_str() else {
                continue;
            };
            let key = field(check, "id");
            let valid = |s: &str| s.len() == 12 && s.bytes().all(|b| b.is_ascii_hexdigit());
            ensure!(
                name.strip_suffix(".png").is_some_and(valid) && valid(key),
                "截图标识无效"
            );
            let path = format!("reports/{key}.png");
            let file = home.join("evidence").join(name);
            let data = fs::symlink_metadata(&file)
                .ok()
                .filter(|m| m.is_file() && m.len() < 32 * 1024 * 1024)
                .and_then(|_| fs::read(file).ok());
            check["proof"]["screenshot"] = if out.add(path.clone(), data)? {
                json!(path)
            } else {
                V::Null
            };
        }
    }
    if !out.missing.is_empty() {
        row["missing"] = json!(out.missing.join("\n"))
    }
    out.scrub(&mut row);
    ensure!(row["id"] == t["id"], "任务标识与密钥冲突，已停止导出");
    row.as_object_mut()
        .context("无效记录")?
        .insert("files".into(), V::Array(out.files));
    Ok(row)
}

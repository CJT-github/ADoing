//! Provider-specific encoding, with one common validation boundary.
use crate::{field, models::Session, process, tools, V};
use anyhow::{bail, ensure, Context, Result};
use serde_json::json;
use std::collections::HashSet;

const CATALOG: [(&str, &str); 5] = [
    (
        "files",
        "List tracked project paths, optionally filtered by query",
    ),
    (
        "read",
        "Read a tracked UTF-8 file at path from line (one-based)",
    ),
    ("search", "Search for literal query in tracked project text"),
    ("history", "List recent commits"),
    ("status", "Show tracked Git changes"),
];

pub fn definitions(route: &str) -> V {
    V::Array(CATALOG.iter().map(|(name,desc)|{
 let properties=match *name{
  "read"=>json!({"path":{"type":"string"},"line":{"type":"integer","minimum":1}}),
  "files"|"search"=>json!({"query":{"type":"string"}}),
  _=>json!({})
 };
 let required=match *name{"read"=>json!(["path"]),"search"=>json!(["query"]),_=>json!([])};
 let schema=json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
 match route{
 "messages"=>json!({"name":name,"description":desc,"input_schema":schema}),
 "responses"=>json!({"type":"function","name":name,"description":desc,"parameters":schema,"strict":false}),
 _=>json!({"type":"function","function":{"name":name,"description":desc,"parameters":schema}})
 }
 }).collect())
}

#[derive(Default)]
pub struct Turn {
    ids: HashSet<String>,
    inputs: HashSet<String>,
    bytes: usize,
}
impl Turn {
    pub fn used(&self) -> bool {
        !self.ids.is_empty()
    }
    pub fn advance(
        &mut self,
        session: &Session,
        route: &str,
        body: &mut V,
        v: &V,
        cut: bool,
    ) -> Result<bool> {
        let chat = &v["choices"][0]["message"];
        let (list, key, tag) = match route {
            "messages" => (&v["content"], "id", "tool_use"),
            "responses" => (&v["output"], "call_id", "function_call"),
            _ => (&chat["tool_calls"], "id", "function"),
        };
        let calls = list
            .as_array()
            .into_iter()
            .flatten()
            .filter(|r| route == "chat/completions" || r["type"] == tag)
            .collect::<Vec<_>>();
        let declared =
            v["choices"][0]["finish_reason"] == "tool_calls" || v["stop_reason"] == "tool_use";
        if calls.is_empty() {
            ensure!(
                !declared && chat["function_call"].is_null(),
                "invalid_arguments · 工具调用不完整"
            );
            return Ok(false);
        }
        ensure!(
            session.native && !cut && calls.len() + self.ids.len() <= 6,
            "invalid_arguments · 工具未启用、参数截断或超出调用上限"
        );
        let mut batch = vec![];
        for call in calls {
            let id = field(call, key);
            ensure!(
                call["type"] == tag
                    && !id.is_empty()
                    && id.len() <= 256
                    && self.ids.insert(id.to_owned()),
                "invalid_arguments · 无效或重复的工具编号"
            );
            let spec = if route == "chat/completions" {
                &call["function"]
            } else {
                call
            };
            let name = field(spec, "name");
            let mut args = if route == "messages" {
                spec["input"].clone()
            } else {
                let raw = spec["arguments"]
                    .as_str()
                    .context("invalid_arguments · 缺少工具参数")?;
                ensure!(!repeated(raw), "repeated · 工具参数重复");
                ensure!(raw.len() <= 2048, "invalid_arguments · 工具参数过长");
                serde_json::from_str::<V>(raw).context("invalid_arguments · 工具参数未闭合")?
            };
            let fields = args
                .as_object()
                .context("invalid_arguments · 参数必须是对象")?;
            let valid = match name {
                "read" => {
                    !field(&args, "path").is_empty()
                        && fields.keys().all(|k| {
                            k == "path" || (k == "line" && args[k].as_u64().is_some_and(|x| x > 0))
                        })
                }
                "search" | "files" => {
                    fields.iter().all(|(k, v)| k == "query" && v.is_string())
                        && (name == "files" || !field(&args, "query").is_empty())
                }
                "status" | "history" => fields.is_empty(),
                _ => bail!("invalid_arguments · 未授权的工具"),
            };
            ensure!(
                valid && args.to_string().len() <= 2048,
                "invalid_arguments · 参数不符合工具声明"
            );
            args["tool"] = json!(name);
            ensure!(
                self.inputs.insert(args.to_string()),
                "repeated · 已停止重复工具调用"
            );
            batch.push((id, args));
        }
        // Validate the entire response before observing even the first file.
        let mut results = Vec::new();
        for (id, args) in batch {
            process::alive(session.stop)?;
            let observed = tools::observe(session.cwd, &args);
            let name = field(&args, "tool");
            let ok = observed.is_ok();
            (session.report)(format!(
                "仓库工具 · {name} · {}",
                if ok { "完成" } else { "拒绝或失败" }
            ));
            let result = observed
                .unwrap_or_else(|e| json!({"error":e.to_string()}))
                .to_string();
            self.bytes += result.len();
            ensure!(self.bytes <= 240000, "仓库工具结果超限");
            results.push(match route {
                "messages" => {
                    json!({"type":"tool_result","tool_use_id":id,"content":result,"is_error":!ok})
                }
                "responses" => json!({"type":"function_call_output","call_id":id,"output":result}),
                _ => json!({"role":"tool","tool_call_id":id,"content":result}),
            });
        }
        let messages = if route == "responses" {
            "input"
        } else {
            "messages"
        };
        let rows = body[messages].as_array_mut().context("无效的请求历史")?;
        match route {
            "responses" => {
                rows.extend(list.as_array().unwrap().iter().cloned());
                rows.extend(results);
            }
            "messages" => {
                rows.push(json!({"role":"assistant","content":list}));
                rows.push(json!({"role":"user","content":results}));
            }
            _ => {
                rows.push(json!({"role":"assistant","content":chat["content"],"tool_calls":list}));
                rows.extend(results);
            }
        }
        Ok(true)
    }
}

// Limit obvious runaway generation without treating short punctuation as a loop.
pub fn repeated(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() < 2048 {
        return false;
    }
    let end = bytes.len();
    (16..=512.min(end / 8)).any(|width| {
        let last = &bytes[end - width..];
        bytes[end - 2 * width..end - width] == *last
            && (3..=8.max(1024 / width))
                .all(|k| &bytes[end - k * width..end - (k - 1) * width] == last)
    })
}

use crate::{
    field,
    process::{self, Cancel},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value as V};
use std::{
    io::{BufRead, BufReader, Read},
    time::Instant,
};

// Preserve explicit token-limit events for the caller. A broken connection still fails.
pub fn parse(
    input: impl Read,
    route: &str,
    stop: &Cancel,
    report: &(dyn Fn(String) + Sync),
) -> Result<V> {
    let mut text = String::new();
    let mut usage = V::Null;
    let mut scanned = 0;
    let mut last = Instant::now();
    let mut published = 0;
    let mut data = String::new();
    let mut calls = std::collections::BTreeMap::<u64, V>::new();
    let mut chunks = std::collections::BTreeMap::<u64, String>::new();
    let mut reason = V::Null;
    for line in BufReader::new(input).lines() {
        process::alive(stop)?;
        let line = line.context("读取流式响应失败")?;
        if let Some(part) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n')
            }
            data.push_str(part.trim_start());
        }
        if !line.is_empty() || data.is_empty() {
            continue;
        }
        if data == "[DONE]" && route == "chat/completions" {
            let mut msg = json!({"role":"assistant","content":text});
            if !calls.is_empty() {
                ensure!(reason == "tool_calls", "invalid_arguments · 工具流未完成");
                msg["tool_calls"] = V::Array(calls.into_values().collect());
            }
            return Ok(json!({"choices":[{"message":msg,"finish_reason":reason}],"usage":usage}));
        }
        let e: V = serde_json::from_str(&data).context("无法解析流式事件，请检查服务类型")?;
        data.clear();
        let kind = field(&e, "type");
        ensure!(
            e["error"].is_null() && !matches!(kind, "error" | "response.failed"),
            "模型服务中断输出，请核对模型及调用额度"
        );
        match route {
            "chat/completions" => {
                if !e["usage"].is_null() {
                    usage = e["usage"].clone()
                }
                let choice = &e["choices"][0];
                if let Some(s) = choice["delta"]["content"].as_str() {
                    text.push_str(s)
                }
                for delta in choice["delta"]["tool_calls"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    let index = delta["index"]
                        .as_u64()
                        .context("invalid_arguments · 缺少调用序号")?;
                    ensure!(index < 6, "invalid_arguments · 工具请求过多");
                    let call = calls.entry(index).or_insert_with(
                        || json!({"id":"","type":"function","function":{"name":"","arguments":""}}),
                    );
                    for key in ["id", "name", "arguments"] {
                        let (part, dest) = if key == "id" {
                            (&delta[key], &mut call[key])
                        } else {
                            (&delta["function"][key], &mut call["function"][key])
                        };
                        if let Some(piece) = part.as_str() {
                            let merged = format!("{}{piece}", dest.as_str().unwrap());
                            ensure!(merged.len() <= 2048, "invalid_arguments · 参数过长");
                            *dest = json!(merged);
                        }
                    }
                }
                if !choice["finish_reason"].is_null() {
                    reason = choice["finish_reason"].clone()
                }
                if choice["finish_reason"] == "length" {
                    ensure!(calls.is_empty(), "invalid_arguments · 工具调用被截断");
                    return Ok(
                        json!({"choices":[{"finish_reason":"length","message":{"content":text}}],"usage":usage}),
                    );
                }
            }
            "responses" => match kind {
                "response.output_text.delta" => text.push_str(e["delta"].as_str().unwrap_or("")),
                "response.output_item.added" if e["item"]["type"] == "function_call" => {
                    calls.insert(
                        e["output_index"].as_u64().context("invalid_arguments")?,
                        e["item"].clone(),
                    );
                }
                "response.function_call_arguments.delta" => {
                    let entry = chunks
                        .entry(e["output_index"].as_u64().context("invalid_arguments")?)
                        .or_default();
                    entry.push_str(e["delta"].as_str().context("invalid_arguments")?);
                    ensure!(entry.len() <= 2048, "invalid_arguments · 参数过长");
                }
                "response.function_call_arguments.done" => {
                    let index = e["output_index"].as_u64().context("invalid_arguments")?;
                    let args = e["arguments"].as_str().context("invalid_arguments")?;
                    ensure!(
                        chunks.get(&index).is_none_or(|s| s == args),
                        "invalid_arguments · 参数流不一致"
                    );
                    chunks.insert(index, args.to_owned());
                }
                "response.incomplete" => {
                    ensure!(
                        calls.is_empty() && chunks.is_empty(),
                        "invalid_arguments · 工具调用被截断"
                    );
                    return Ok(
                        json!({"status":"incomplete","incomplete_details":e["response"]["incomplete_details"],"output":[{"content":[{"text":text}]}],"usage":e["response"]["usage"]}),
                    );
                }
                "response.completed" => {
                    let mut r = e["response"].clone();
                    ensure!(r.is_object(), "响应缺少完成信息");
                    for (idx, call) in &calls {
                        let last = &r["output"][*idx as usize];
                        ensure!(
                            last["type"] == "function_call"
                                && call["call_id"] == last["call_id"]
                                && call["name"] == last["name"],
                            "invalid_arguments · 工具信息不符"
                        );
                    }
                    for (idx, raw) in chunks {
                        let final_args = &r["output"][idx as usize]["arguments"];
                        ensure!(*final_args == raw, "invalid_arguments · 工具参数不一致");
                    }
                    if !text.is_empty() && r["output"].as_array().is_none_or(Vec::is_empty) {
                        r["output"] = json!([{"content":[{"text":text}]}]);
                    }
                    return Ok(r);
                }
                _ => {}
            },
            "messages" => match kind {
                "message_start" if e["message"]["usage"].is_object() => {
                    usage = e["message"]["usage"].clone()
                }
                "content_block_start" if e["content_block"]["type"] == "tool_use" => {
                    let index = e["index"].as_u64().context("invalid_arguments")?;
                    ensure!(
                        calls.insert(index, e["content_block"].clone()).is_none(),
                        "invalid_arguments · 重复调用"
                    );
                    chunks.insert(index, String::new());
                }
                "content_block_delta" if e["delta"]["type"] == "input_json_delta" => {
                    let index = e["index"].as_u64().context("invalid_arguments")?;
                    let raw = chunks.get_mut(&index).context("invalid_arguments")?;
                    raw.push_str(
                        e["delta"]["partial_json"]
                            .as_str()
                            .context("invalid_arguments")?,
                    );
                    ensure!(raw.len() <= 2048, "invalid_arguments · 参数过长");
                }
                "content_block_stop" => {
                    let i = e["index"].as_u64().unwrap_or(0);
                    if let Some(raw) = chunks.remove(&i) {
                        if !raw.is_empty() {
                            calls.get_mut(&i).context("invalid_arguments")?["input"] =
                                serde_json::from_str(&raw)
                                    .context("invalid_arguments · 参数未闭合")?
                        }
                    }
                }
                "content_block_start" if e["content_block"]["type"] == "text" => {
                    text.push_str(e["content_block"]["text"].as_str().unwrap_or(""))
                }
                "content_block_delta"
                    if matches!(field(&e["delta"], "type"), "" | "text_delta") =>
                {
                    text.push_str(e["delta"]["text"].as_str().unwrap_or(""))
                }
                "message_delta" => {
                    reason = e["delta"]["stop_reason"].clone();
                    if e["delta"]["stop_reason"] == "max_tokens" {
                        ensure!(calls.is_empty(), "invalid_arguments · 工具调用被截断");
                        return Ok(
                            json!({"content":[{"text":text}],"usage":e["usage"],"stop_reason":"max_tokens"}),
                        );
                    }
                    if e["usage"]["output_tokens"].is_number() {
                        usage["output_tokens"] = e["usage"]["output_tokens"].clone()
                    }
                }
                "message_stop" => {
                    ensure!(
                        chunks.is_empty() && (calls.is_empty() || reason == "tool_use"),
                        "invalid_arguments · 工具调用未完成"
                    );
                    let mut content = Vec::new();
                    if !text.is_empty() {
                        content.push(json!({"type":"text","text":text}));
                    }
                    content.extend(calls.into_values());
                    return Ok(json!({"content":content,"stop_reason":reason,"usage":usage}));
                }
                _ => {}
            },
            _ => bail!("此接口不支持流式响应"),
        }
        if text.len() >= scanned + 128 {
            scanned = text.len();
            if crate::wire::repeated(&text) {
                report(format!(
                    "\u{1e}stream:{}",
                    text.chars().take(32000).collect::<String>()
                ));
                bail!("repeated · 检测到连续重复输出，已停止")
            }
        }
        if (published == 0 || last.elapsed().as_millis() >= 150) && text.len() > published {
            published = text.len();
            report(format!(
                "\u{1e}stream:{}",
                text.chars().take(32000).collect::<String>()
            ));
            last = Instant::now();
        }
    }
    ensure!(
        calls.is_empty() && chunks.is_empty(),
        "invalid_arguments · 工具流异常断开"
    );
    bail!("流式响应未正常结束，已丢弃不完整的输出")
}

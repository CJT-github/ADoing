use crate::{field, id, now, V};
use serde_json::json;

pub struct Attempt<'a> {
    emit: &'a (dyn Fn(V) + Sync),
    data: V,
}
impl<'a> Attempt<'a> {
    pub fn start(emit: &'a (dyn Fn(V) + Sync), actor: &str, profile: &V, retry: &str) -> Self {
        let t = now();
        let data = json!({"id":id(),"actor":actor,"model":field(profile,"model"),"provider":field(profile,"kind"),"connection":profile["id"],"start":t,"status":"running","phases":[],"retryOf":retry});
        let mut item = Self { data, emit };
        item.phase("request", None);
        item
    }
    pub fn context(&mut self, settings: &V, profile: &V, prompt: &str) {
        let policy = crate::history::policy(settings, profile);
        self.data["context"] = json!({"estimate":crate::history::tokens(prompt),"window":policy.window,"threshold":if policy.compress{Some(policy.ratio)}else{None}});
        (self.emit)(self.data.clone());
    }
    pub fn effort(&mut self, level: &str) {
        self.data["effort"] = json!(level);
    }
    // This channel only accepts public text, never a complete provider payload.
    pub fn output(&self, text: &str, kind: &str, cut: bool) {
        let raw = text.trim_start();
        let mut public = text;
        let worker = field(&self.data, "actor").starts_with("执行者 ");
        let decoded;
        if raw.starts_with('{') || raw.starts_with("```json") {
            let raw = raw
                .trim_start_matches("```json")
                .trim_end_matches("```")
                .trim();
            if kind == "generating" {
                // A worker's complete file objects must never enter the activity feed.
                // Only expose the first summary string, including safe unfinished prefixes.
                if !worker {
                    return;
                }
                let Some(s) = raw
                    .strip_prefix('{')
                    .and_then(|s| s.trim_start().strip_prefix("\"summary\""))
                    .and_then(|s| s.trim_start().strip_prefix(':'))
                    .map(str::trim_start)
                    .filter(|s| s.starts_with('"'))
                else {
                    return;
                };
                let mut parts = serde_json::Deserializer::from_str(s).into_iter::<String>();
                let summary = match parts.next() {
                    Some(Ok(value)) => value,
                    Some(Err(e)) if e.is_eof() => {
                        serde_json::from_str(&format!("{s}\"")).unwrap_or_default()
                    }
                    _ => return,
                };
                decoded = json!(summary);
                public = decoded.as_str().unwrap_or_default();
            } else {
                decoded = serde_json::from_str::<V>(raw).unwrap_or_default();
                if worker {
                    public = field(&decoded, "summary")
                } else if decoded["answer"].is_string() {
                    public = field(&decoded, "answer")
                } else if decoded["tool"].is_string()
                    || decoded["lookup"].is_string()
                    || field(&self.data, "actor") == "负责人"
                    || decoded.is_null()
                {
                    public = "";
                }
            }
        }
        if public.trim().is_empty() && !cut {
            return;
        }
        (self.emit)(
            json!({"id":self.data["id"],"retryOf":self.data["retryOf"],"actor":self.data["actor"],
            "outputKind":kind,"text":public.chars().take(28000).collect::<String>(),
            "publicChars":public.chars().count(),"upstreamCut":cut}),
        );
    }
    pub fn continuation(&self) -> bool {
        !field(&self.data, "retryOf").is_empty()
    }
    pub fn key(&self) -> String {
        field(&self.data, "id").to_string()
    }
    fn settle(&mut self) {
        let t = now();
        if let Some(prev) = self.data["phases"].as_array_mut().unwrap().last_mut() {
            prev["end"] = json!(t);
        }
        self.data["elapsedMs"] = json!(t.saturating_sub(self.data["start"].as_u64().unwrap()));
    }
    pub fn phase(&mut self, kind: &str, code: Option<u16>) {
        self.settle();
        self.data["phases"]
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":kind,"start":now(),"http":code}));
        (self.emit)(self.data.clone());
    }
    /// Records the input split (uncached, cache read, cache write) and output of a response.
    pub fn usage(&mut self, response: &V) {
        let split = breakdown(response);
        if !split.is_null() {
            self.data["usage"] = split;
        }
    }
    pub fn finish(mut self, status: &str, tokens: Option<u64>) {
        self.settle();
        self.data["status"] = json!(status);
        self.data["tokens"] = json!(tokens);
        self.data["end"] = json!(now());
        (self.emit)(self.data)
    }
}

pub fn store(task: &mut V, mut row: V) {
    let key = field(&row, "id").to_owned();
    let run = field(&task["job"], "run");
    row["actorId"] = json!(format!("{}:{}", run, field(&row, "actor")));
    if row["outputKind"].is_string() {
        if !task["events"].is_array() {
            return;
        }
        let target = if field(&row, "retryOf").is_empty() {
            &row["id"]
        } else {
            &row["retryOf"]
        };
        let index = task["events"]
            .as_array()
            .unwrap()
            .iter()
            .rposition(|e| e["attemptId"] == *target && e["outputKind"].is_string());
        let index = index.unwrap_or_else(|| {
            crate::desk::log(task, "");
            task["events"].as_array().unwrap().len() - 1
        });
        let event = &mut task["events"][index];
        event["attemptId"] = target.clone();
        event["actor"] = row["actor"].clone();
        event["upstreamCut"] = json!(event["upstreamCut"] == true || row["upstreamCut"] == true);
        event["truncated"] = json!(row["publicChars"].as_u64().unwrap_or(0) > 28000);
        for k in ["actorId", "outputKind", "text", "publicChars"] {
            event[k] = row[k].take();
        }
        if matches!(field(&row, "actor"), "plan" | "chat") {
            task["partial"] = if task["events"][index]["outputKind"] == "generating" {
                task["events"][index]["text"].clone()
            } else {
                V::Null
            };
        }
        return;
    }
    if row["status"] != "running" && task["events"].is_array() {
        if let Some(event) = task["events"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .rev()
            .find(|e| e["attemptId"] == row["id"] && e["outputKind"] == "generating")
        {
            event["outputKind"] = json!("interrupted");
        }
        crate::desk::log(
            task,
            &format!(
                "{} · {} · {} ms",
                field(&row, "actor"),
                field(&row, "status"),
                row["elapsedMs"]
            ),
        );
        let event = task["events"].as_array_mut().unwrap().last_mut().unwrap();
        event["actorId"] = row["actorId"].clone();
        event["attemptId"] = row["id"].clone();
    }
    if !task["modelActivity"].is_array() {
        task["modelActivity"] = json!([])
    }
    let entries = task["modelActivity"].as_array_mut().unwrap();
    if let Some(entry) = entries.iter_mut().rev().find(|e| e["id"] == key) {
        *entry = row
    } else {
        entries.push(row);
    }
}
pub fn interrupted(task: &mut V) {
    for e in task["events"].as_array_mut().into_iter().flatten() {
        if e["outputKind"] == "generating" {
            e["outputKind"] = json!("interrupted");
        }
    }
    if let Some(rows) = task.get_mut("modelActivity").and_then(V::as_array_mut) {
        for row in rows.iter_mut().filter(|r| r["status"] == "running") {
            row["status"] = json!("incomplete")
        }
    }
}
/// Usage split as reported by the service; values the service did not report stay null.
pub fn breakdown(v: &V) -> V {
    let u = &v["usage"];
    if !u.is_object() {
        return V::Null;
    }
    if u.get("cache_read_input_tokens").is_some() || u.get("cache_creation_input_tokens").is_some()
    {
        return json!({"input":u["input_tokens"],"cacheRead":u["cache_read_input_tokens"],
            "cacheWrite":u["cache_creation_input_tokens"],"output":u["output_tokens"]});
    }
    let (prompt, cached) = if u["prompt_tokens"].is_u64() {
        (
            u["prompt_tokens"].as_u64(),
            u["prompt_tokens_details"]["cached_tokens"].as_u64(),
        )
    } else {
        (
            u["input_tokens"].as_u64(),
            u["input_tokens_details"]["cached_tokens"].as_u64(),
        )
    };
    let output = u["completion_tokens"]
        .as_u64()
        .or(u["output_tokens"].as_u64());
    json!({"input":prompt.map(|p| p.saturating_sub(cached.unwrap_or(0))),"cacheRead":cached,
        "cacheWrite":if cached.is_some() { json!(0) } else { V::Null },"output":output})
}
pub fn tokens(v: &V) -> Option<u64> {
    let usage = &v["usage"];
    usage["total_tokens"].as_u64().or_else(|| {
        let input = usage["input_tokens"]
            .as_u64()
            .or(usage["prompt_tokens"].as_u64());
        let output = usage["output_tokens"]
            .as_u64()
            .or(usage["completion_tokens"].as_u64());
        if input.is_none() && output.is_none() {
            None
        } else {
            Some(input.unwrap_or(0).saturating_add(output.unwrap_or(0)))
        }
    })
}

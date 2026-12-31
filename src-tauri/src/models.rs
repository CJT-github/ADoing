use crate::{
    field,
    process::{self, Cancel},
};
use anyhow::{bail, ensure, Context, Result};
use reqwest::Client;
use serde_json::{json, Value as V};
use std::{fs, path::Path, time::Duration};
#[cfg(windows)]
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

#[cfg(unix)]
fn protect(src: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    let key = std::str::from_utf8(src)?;
    ensure!(
        key.starts_with("${") && key.ends_with('}'),
        "此平台请使用环境变量引用，例如 ${{API_KEY}}"
    );
    if encrypt {
        // Only the reference is stored; the variable may be set later.
        reference_name(key)?;
    }
    Ok(src.to_vec())
}
#[cfg(windows)]
fn protect(src: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    let input = CRYPT_INTEGER_BLOB {
        cbData: src.len() as u32,
        pbData: src.as_ptr() as _,
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        ensure!(ok != 0, "无法访问 Windows 用户凭据");
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        Ok(bytes)
    }
}
fn reference_name(value: &str) -> Result<&str> {
    let name = value
        .strip_prefix("${")
        .and_then(|v| v.strip_suffix('}'))
        .context("环境变量引用格式错误")?;
    ensure!(
        !name.is_empty()
            && name.bytes().enumerate().all(|(i, c)| c == b'_'
                || c.is_ascii_alphabetic()
                || (i > 0 && c.is_ascii_digit())),
        "环境变量名无效"
    );
    Ok(name)
}
fn resolve_key(value: &str) -> Result<String> {
    if !value.starts_with("${") {
        return Ok(value.into());
    }
    let name = reference_name(value)?;
    let key = std::env::var(name).unwrap_or_default();
    ensure!(
        !key.trim().is_empty() && !key.contains(['\n', '\r']),
        "环境变量 {name} 未设置或为空，未发起请求"
    );
    Ok(key.trim().to_owned())
}
/// Where a connection's key lives. Keys saved since 0.12.1 get a fresh file per save, so a
/// failed configuration write never leaves a half-applied key and running calls keep theirs.
pub(crate) fn key_path(dir: &Path, p: &V) -> Result<std::path::PathBuf> {
    if let Some(name) = p["keyFile"].as_str() {
        ensure!(
            name.len() == 29
                && name.ends_with(".bin")
                && name[..25]
                    .bytes()
                    .all(|b| b == b'-' || b.is_ascii_hexdigit()),
            "无效配置"
        );
        return Ok(dir.join("keys").join(name));
    }
    let id = field(p, "id");
    ensure!(
        id.len() == 12 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        "无效配置"
    );
    Ok(dir.join(format!("{id}.bin")))
}
fn secret(dir: &Path, p: &V) -> Result<String> {
    let path = key_path(dir, p)?;
    if !path.exists() {
        return Ok(String::new());
    }
    Ok(String::from_utf8(protect(&fs::read(path)?, false)?)?)
}
fn endpoint(p: &V) -> Result<&str> {
    let base = field(p, "base").trim_end_matches('/');
    let base = ["/chat/completions", "/responses", "/messages", "/models"]
        .iter()
        .find_map(|suffix| base.strip_suffix(suffix))
        .unwrap_or(base)
        .trim_end_matches('/');
    let url = reqwest::Url::parse(base).context("请输入完整的 API 地址")?;
    ensure!(
        (url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))))
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "仅允许 HTTPS 或本机 HTTP，密钥请单独填写"
    );
    if field(p, "kind") == "anthropic"
        && url
            .host_str()
            .is_some_and(|h| h.trim_end_matches('.') == "api.openai.com")
    {
        bail!("Anthropic Messages 与 OpenAI 官方地址不匹配，请核对服务类型和 API 根地址");
    }
    Ok(base)
}
/// Result of a connection save: the new row, a key file written for it that must be removed
/// if the state cannot be saved, and the replaced key file that may go once it is.
pub struct Saved {
    pub row: V,
    pub staged: Option<std::path::PathBuf>,
    pub obsolete: Option<std::path::PathBuf>,
}
fn loopback(base: &str) -> bool {
    reqwest::Url::parse(base).is_ok_and(|u| {
        u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    })
}
pub fn version(p: &V) -> u64 {
    p["version"].as_u64().unwrap_or(0)
}
/// Adds a connection when `profileId` is absent, otherwise edits exactly that saved version.
pub fn upsert(dir: &Path, state: &mut V, d: &V) -> Result<Saved> {
    let name = crate::required(d, "name")?;
    let rows = state["profiles"].as_array_mut().unwrap();
    let target = field(d, "profileId");
    let existing = if target.is_empty() {
        None
    } else {
        let i = rows
            .iter()
            .position(|p| p["id"] == target)
            .context("该模型连接已删除，请重新读取后再保存")?;
        ensure!(
            d["version"].as_u64().unwrap_or(0) == version(&rows[i]),
            "模型配置已被其他窗口修改，请重新读取并核对后再保存"
        );
        Some(i)
    };
    let id = existing
        .map(|i| field(&rows[i], "id").to_string())
        .unwrap_or_else(crate::id);
    let kind = field(d, "kind");
    ensure!(
        matches!(kind, "codex" | "chat" | "responses" | "anthropic"),
        "不支持的服务"
    );
    let base = if kind != "codex" {
        ensure!(!field(d, "model").is_empty(), "请填写模型 ID");
        endpoint(d)?
    } else {
        ""
    };
    let key = field(d, "key");
    let old = existing.map(|i| &rows[i]);
    let old_file = old
        .map(|p| key_path(dir, &json!({"id":id,"keyFile":p["keyFile"]})))
        .transpose()?
        .filter(|f| f.exists());
    if key.is_empty()
        && old_file.is_some()
        && old.is_some_and(|p| p["base"] != base)
        && d["clear"] != true
    {
        bail!("更改服务地址时请重新输入密钥或清除旧密钥")
    }
    ensure!(
        existing.is_some() || kind == "codex" || !key.is_empty() || loopback(base),
        "新建连接需要填写 API Key"
    );
    let mut saved = Saved {
        row: V::Null,
        staged: None,
        obsolete: None,
    };
    let mut key_file = old.map_or(V::Null, |p| p["keyFile"].clone());
    let mut has_key = old_file.is_some();
    if !key.is_empty() && kind != "codex" {
        let sealed = protect(key.as_bytes(), true)?;
        let folder = dir.join("keys");
        fs::create_dir_all(&folder).context("无法保存模型密钥，配置未修改")?;
        let file = format!("{id}-{}.bin", crate::id());
        let path = folder.join(&file);
        fs::write(&path, sealed).context("无法保存模型密钥，配置未修改")?;
        saved.staged = Some(path);
        saved.obsolete = old_file;
        key_file = json!(file);
        has_key = true;
    } else if d["clear"] == true || kind == "codex" {
        saved.obsolete = old_file;
        key_file = V::Null;
        has_key = false;
    }
    let window = match &d["window"] {
        V::Number(n) => {
            let w = n.as_u64().context("上下文窗口应为正整数")?;
            ensure!(
                (1_000..=10_000_000).contains(&w),
                "上下文窗口应为 1,000 至 10,000,000 tokens"
            );
            json!(w)
        }
        _ => V::Null,
    };
    let vision = d["vision"].as_bool().unwrap_or_else(|| {
        old.filter(|row| row["kind"] == kind && row["model"] == d["model"] && row["base"] == base)
            .and_then(|row| row["vision"].as_bool())
            .unwrap_or(kind == "codex")
    });
    let p = json!({"id":id,"name":name,"vision":vision,"anthropicBearer":kind=="anthropic" && d["anthropicBearer"]==true,"nativeTools":d["nativeTools"]==true,"stream":d["stream"]==true,"base":base,"model":field(d,"model"),"kind":kind,"hasKey":has_key,"keyFile":key_file,"window":window,
        "version":crate::now().max(old.map_or(0, version) + 1)});
    if let Some(i) = existing {
        rows[i] = p.clone()
    } else {
        rows.push(p.clone())
    }
    saved.row = p;
    Ok(saved)
}
/// Removes key files that no saved connection refers to any more.
pub fn sweep(dir: &Path, state: &V) {
    let used: Vec<std::path::PathBuf> = state["profiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| key_path(dir, p).ok())
        .collect();
    let legacy = fs::read_dir(dir).into_iter().flatten();
    let current = fs::read_dir(dir.join("keys")).into_iter().flatten();
    for entry in legacy.chain(current).flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let key = name.strip_suffix(".bin").unwrap_or("");
        let ours = (key.len() == 12 || key.len() == 25)
            && key.bytes().all(|b| b == b'-' || b.is_ascii_hexdigit());
        if ours && entry.path().is_file() && !used.contains(&entry.path()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}
/// The connection bound to a role. A binding to a deleted connection is reported, never
/// silently replaced by another model.
pub fn bound<'a>(s: &'a V, role: &str) -> Result<&'a V> {
    let id = if role == "chat" { "plan" } else { role };
    let mut key = field(&s["roles"], id);
    if key.is_empty() && role == "lead" {
        key = field(&s["roles"], "build")
    }
    if key.is_empty() {
        return Ok(&V::Null);
    }
    s["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == key)
        .context("任务绑定的模型连接已删除，请在交接时重新选择模型")
}
fn client() -> Result<Client> {
    Ok(Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(240))
        .build()?)
}
pub fn probe_key(home: &Path, saved: &V, p: &V) -> Result<String> {
    ensure!(
        matches!(field(p, "kind"), "chat" | "responses" | "anthropic"),
        "请选择 API 类型"
    );
    let base = endpoint(p)?;
    let provided = field(p, "key");
    if !provided.is_empty() || saved.is_null() || p["clear"] == true || saved["hasKey"] != true {
        return Ok(provided.to_string());
    }
    ensure!(
        saved["base"] == base,
        "更改地址后请重新输入密钥或勾选移除旧密钥"
    );
    secret(home, saved)
}
/// "Test connection" and model listing share one total deadline, retries included.
pub const PROBE_LIMIT: Duration = Duration::from_secs(30);
thread_local! {
    static PROBE_DEADLINE: std::cell::Cell<Option<std::time::Instant>> = const { std::cell::Cell::new(None) };
}
fn probe_left() -> Result<Option<Duration>> {
    match PROBE_DEADLINE.with(|d| d.get()) {
        None => Ok(None),
        Some(end) => {
            let left = end.saturating_duration_since(std::time::Instant::now());
            ensure!(
                !left.is_zero(),
                "测试连接已达 30 秒期限，未收到完整响应。可修正后手动重试"
            );
            Ok(Some(left))
        }
    }
}
pub fn probe(home: &Path, p: &V, key: &str, list: bool) -> Result<V> {
    PROBE_DEADLINE.with(|d| d.set(Some(std::time::Instant::now() + PROBE_LIMIT)));
    let result = probe_once(home, p, key, list);
    PROBE_DEADLINE.with(|d| d.set(None));
    result
}
fn probe_once(home: &Path, p: &V, key: &str, list: bool) -> Result<V> {
    let stop = Cancel::default();
    let session = Session {
        home,
        cwd: "",
        stop: &stop,
        report: &|_| {},
        actor: "probe",
        settings: &V::Null,
        memory: None,
        skill_scope: None,
        delegated: &[],
        skill_store: &|_| {},
        trace: &|_| {},
        native: false,
        record: &|_| Ok(()),
        expansion: &|_, _| Ok(V::Null),
        allow_continue: &|| false,
        refs: &V::Null,
    };
    if list {
        let v = session.api(p, key, "models", None, true, None)?;
        let mut ids = v["data"]
            .as_array()
            .context("服务不支持获取列表，可手动输入模型 ID")?
            .iter()
            .map(|i| field(i, "id"))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids.dedup();
        ensure!(!ids.is_empty(), "服务未返回可用模型，可手动输入模型 ID");
        return Ok(json!(ids));
    }
    ensure!(!field(p, "model").is_empty(), "请先选择或填写模型 ID");
    let (answer, tokens) = session.request(p, "Reply only OK", false, false, Some(key))?;
    Ok(json!({"answer":answer.chars().take(80).collect::<String>(),"tokens":tokens}))
}
fn http_hint(code: u16) -> &'static str {
    match code {
        400 | 422 => "请求格式不兼容，请核对协议、模型 ID、流式设置和图片支持",
        401 => "认证失败，请核对 API Key 和服务地址",
        403 => "访问被拒绝，请检查密钥权限及模型授权",
        404 | 405 => "接口或模型不存在，请检查版本前缀、服务类型和模型 ID",
        413 => "上下文过长，请减少附件或拆分任务",
        429 => "请求受限，请检查余额、配额或降低并发后重试",
        500..=599 => "服务暂时不可用，请稍后重试",
        300..=399 => "已阻止重定向，请直接填写最终服务地址",
        _ => "请求失败，请核对服务地址和配置",
    }
}
pub fn profile<'a>(s: &'a V, role: &str) -> &'a V {
    let id = if role == "chat" { "plan" } else { role };
    let mut key = field(&s["roles"], id);
    if key.is_empty() && role == "lead" {
        key = field(&s["roles"], "build")
    }
    s["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == key)
        .unwrap_or(&V::Null)
}
pub fn cli(p: &V) -> bool {
    p.is_null() || p["kind"] == "codex"
}
pub fn supports_images(p: &V) -> bool {
    p["vision"].as_bool().unwrap_or_else(|| cli(p))
}

pub fn task_roles<'a>(state: &'a V, task: &'a V) -> &'a V {
    task["assignment"]
        .get("roles")
        .or_else(|| {
            state["presets"]
                .as_array()?
                .iter()
                .find(|p| p["id"] == task["preset"])
                .map(|p| &p["roles"])
        })
        .unwrap_or(&state["roles"])
}

pub fn chat_vision(state: &V, task: &V) -> Result<bool> {
    let id = field(task_roles(state, task), "plan");
    if id.is_empty() {
        return Ok(supports_images(&V::Null));
    }
    let profile = state["profiles"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| p["id"] == id)
        .context("任务绑定的模型连接已删除，请在交接时重新选择模型")?;
    Ok(supports_images(profile))
}
#[derive(Clone, Copy)]
pub struct Session<'a> {
    pub actor: &'a str,
    pub skill_scope: Option<(&'a V, &'a V)>,
    pub delegated: &'a [String],
    pub skill_store: &'a (dyn Fn(Vec<V>) + Sync),
    pub settings: &'a V,
    pub memory: Option<&'a crate::memory::Usage<'a>>,
    pub trace: &'a (dyn Fn(V) + Sync),
    pub native: bool,
    pub home: &'a Path,
    pub cwd: &'a str,
    pub stop: &'a Cancel,
    pub report: &'a (dyn Fn(String) + Sync),
    pub allow_continue: &'a (dyn Fn() -> bool + Sync),
    pub expansion: &'a (dyn Fn(&V, bool) -> Result<V> + Sync),
    pub record: &'a (dyn Fn(&V) -> Result<()> + Sync),
    pub refs: &'a V,
}
// Keep the protocol default unless the user explicitly requests an effort.
fn reasoning(settings: &V, actor: &str, kind: &str, body: &mut V) -> Option<String> {
    if !matches!(actor, "chat" | "plan" | "负责人" | "lead") {
        return None;
    }
    let level = field(settings, "thinking");
    let budget = match level {
        "none" => 0,
        "minimal" => 1024,
        "low" => 2048,
        "medium" => 4096,
        "high" => 6144,
        "xhigh" => 8192,
        "max" => 10000,
        _ => return None,
    };
    match kind {
        "chat" => body["reasoning_effort"] = json!(level),
        "responses" => body["reasoning"] = json!({"effort":level}),
        "anthropic" => {
            body["thinking"] = if budget == 0 {
                json!({"type":"disabled"})
            } else {
                json!({"type":"enabled","budget_tokens":budget})
            }
        }
        _ => return None,
    }
    Some(level.to_string())
}

#[test]
fn cp5_effort_is_explicit_and_scoped_to_main_or_lead() {
    let mut body = json!({});
    let s = json!({"thinking":"high"});
    assert!(reasoning(&s, "执行者 1", "chat", &mut body).is_none());
    assert!(reasoning(&json!({}), "chat", "chat", &mut body).is_none());
    assert_eq!(body, json!({}));
    reasoning(&s, "chat", "chat", &mut body);
    assert_eq!(body["reasoning_effort"], "high");
    reasoning(&s, "负责人", "responses", &mut body);
    assert_eq!(body["reasoning"]["effort"], "high");
    reasoning(&s, "chat", "anthropic", &mut body);
    assert_eq!(body["thinking"]["budget_tokens"], 6144);
}

impl Session<'_> {
    pub fn ask(&self, p: &V, prompt: &str, write: bool, team: bool) -> Result<(String, u64)> {
        let Some(memory) = self.memory else {
            return self.request(p, prompt, write, team, None);
        };
        let target = crate::memory::role(self.actor);
        let (context, mut rows) = crate::memory::assemble(memory.notes, memory.pid, target);
        let has_memory = !rows.is_empty() && prompt.contains(&context);
        if !has_memory {
            rows.clear()
        }
        let mut input = prompt.to_owned();
        let mut available = Vec::new();
        let mut resolved;
        let mut received = Vec::new();
        if let Some((task, project)) = self.skill_scope {
            if !cli(p) {
                available = crate::skills::selected(self.settings, task, project, self.actor);
                for row in crate::skills::once(task, self.actor) {
                    if row["body"].as_str().is_some_and(|s| {
                        !s.trim().is_empty()
                            && input.contains(&format!(
                                "本轮技能 · {}\n{}\n",
                                field(row, "name"),
                                s.trim()
                            ))
                    }) {
                        received.push(crate::skills::usage(row, "SKILL.md", "user", self.actor));
                        available.retain(|x| x["id"] != row["id"]);
                        available.push(row);
                    }
                }
                resolved = available.iter().map(|r| (*r).clone()).collect::<Vec<V>>();
                for row in &mut resolved {
                    crate::skills::refresh(row)?;
                }
                available = resolved.iter().collect();
                input.push_str(&crate::skills::index(&available));
                let mut assigned_bytes = 0;
                for id in self.delegated {
                    let row = available
                        .iter()
                        .find(|x| x["id"] == *id)
                        .context("委派的技能不可用")?;
                    let body = field(row, "body");
                    assigned_bytes += body.len();
                    ensure!(assigned_bytes <= 32000, "委派的技能过长");
                    input.push_str(&format!(
                        "\n负责人委派的技能 {}\n",
                        json!({"id":id,"body":body})
                    ));
                    received.push(crate::skills::usage(
                        row,
                        "SKILL.md",
                        "delegated",
                        self.actor,
                    ));
                }
            }
        }
        if !has_memory && available.is_empty() {
            return self.request(p, prompt, write, team, None);
        }
        let mut reads = std::collections::HashSet::new();
        let mut total = 0;
        let mut used = std::collections::HashSet::new();
        loop {
            let (answer, cost) = self.request(p, &input, write, team, None)?;
            total += cost;
            for row in &mut rows {
                row["actor"] = json!(self.actor);
            }
            if !rows.is_empty() {
                (memory.store)(std::mem::take(&mut rows));
            }
            (self.skill_store)(std::mem::take(&mut received));
            let Ok(call) = serde_json::from_str::<V>(&answer) else {
                return Ok((answer, total));
            };
            if call["tool"] == "skill" && !cli(p) {
                crate::process::alive(self.stop)?;
                ensure!(
                    reads.len() < 6
                        && reads.insert((
                            field(&call, "id").to_owned(),
                            field(&call, "path").to_owned(),
                            call["offset"].as_u64().unwrap_or(0)
                        )),
                    "重复或超量工具调用，已停止"
                );
                let (data, record) =
                    crate::skills::observe(self.home, &available, &call, self.actor)?;
                input.push_str(&format!("\n技能工具返回的只读资料 {data}\n"));
                received.push(record);
                continue;
            }
            if call["tool"] != "memory" || !has_memory {
                return Ok((answer, total));
            }
            let id = field(&call, "id");
            ensure!(
                !id.is_empty() && used.len() < 4 && used.insert(id.to_string()),
                "重复或超量工具调用，已停止"
            );
            let mut row = memory
                .notes
                .as_array()
                .into_iter()
                .flatten()
                .find(|n| {
                    n["id"] == id
                        && n["role"] == target
                        && (n["pid"] == memory.pid || n["pid"] == "")
                })
                .context("未找到本组记忆")?
                .clone();
            input.push_str(&format!(
                "\n记忆工具返回的只读资料 {}\n",
                json!({"id":id,"body":row["body"]})
            ));
            row["source"] = json!("read");
            rows.push(row);
        }
    }
    fn api(
        &self,
        p: &V,
        key: &str,
        route: &str,
        body: Option<V>,
        probe: bool,
        mut trace: Option<&mut crate::monitor::Attempt>,
    ) -> Result<V> {
        use std::io::Read;
        let resolved = resolve_key(key)?;
        let key = resolved.as_str();
        let transport = crate::transport::Transport::new(self.stop)?;
        let client = client()?;
        let url = format!("{}/{}", endpoint(p)?, route);
        let mut req = if let Some(b) = body {
            client.post(url).json(&b)
        } else {
            client.get(url)
        };
        if probe {
            if let Some(left) = probe_left()? {
                req = req.timeout(left)
            }
        }
        if field(p, "kind") == "anthropic" {
            req = req.header("anthropic-version", "2023-06-01");
            if !key.is_empty() {
                req = if p["anthropicBearer"] == true {
                    req.bearer_auth(key)
                } else {
                    req.header("x-api-key", key)
                }
            }
        } else if !key.is_empty() {
            req = req.bearer_auth(key)
        }
        let mut unavailable = 0u32;
        for attempt in 0..u32::MAX {
            process::alive(self.stop)?;
            if attempt > 0 {
                if let Some(a) = trace.as_mut() {
                    a.phase("retry", None)
                }
            }
            let mut attempt_request = req.try_clone().context("无法创建模型请求")?;
            if probe {
                if let Some(left) = probe_left()? {
                    attempt_request = attempt_request.timeout(left);
                }
            }
            let res = transport
                .wait(async move { attempt_request.send().await })?
                .map_err(|e| {
                    anyhow::anyhow!(if e.is_timeout() && probe {
                        "测试连接已达 30 秒期限，未收到完整响应。可修正后手动重试"
                    } else if e.is_timeout() {
                        "模型请求超时，请检查网络或减少上下文"
                    } else if e.is_connect() {
                        "无法连接模型服务，请检查地址、代理、证书或本地服务端口"
                    } else {
                        "模型请求失败，请检查网络和密钥格式"
                    })
                })?;
            let code = res.status().as_u16();
            if let Some(a) = trace.as_mut() {
                a.phase("response", Some(code))
            }
            // HTTP 503 during real work: keep this round and wait until the service is back.
            // Stop or pause cancels the wait. A connection test never retries by itself.
            if code == 503 && !probe {
                unavailable += 1;
                let wait = res
                    .headers()
                    .get("retry-after")
                    .and_then(|r| r.to_str().ok()?.parse::<u64>().ok())
                    .unwrap_or(1u64 << unavailable.min(5))
                    .clamp(1, 30);
                if let Some(a) = trace.as_mut() {
                    a.phase("backoff", Some(code))
                }
                (self.report)(format!("服务返回 HTTP 503，等待 {wait} 秒后重试当前请求"));
                for _ in 0..wait * 10 {
                    process::alive(self.stop)?;
                    std::thread::sleep(Duration::from_millis(100));
                }
                continue;
            }
            if unavailable > 0 {
                (self.report)("模型服务已恢复，继续原请求".to_string());
                unavailable = 0;
            }
            if attempt == 0 && !probe && matches!(code, 429 | 502 | 504) {
                let wait = res
                    .headers()
                    .get("retry-after")
                    .and_then(|r| r.to_str().ok()?.parse::<u64>().ok())
                    .unwrap_or(1);
                if wait <= 5 {
                    if let Some(a) = trace.as_mut() {
                        a.phase("backoff", Some(code))
                    }
                    (self.report)(format!("服务返回 HTTP {code}，{wait} 秒后重试一次"));
                    for _ in 0..wait * 10 {
                        process::alive(self.stop)?;
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    continue;
                }
            }
            if code == 404 && route == "messages" && loopback(endpoint(p)?) {
                bail!("HTTP 404 · 本机代理未找到 Messages 接口或模型，请核对代理实际转发的服务、版本前缀和模型映射");
            }
            ensure!(
                res.status().is_success(),
                "HTTP {code} · {}",
                http_hint(code)
            );
            let stream = res
                .headers()
                .get("content-type")
                .and_then(|x| x.to_str().ok())
                .is_some_and(|s| s.starts_with("text/event-stream"));
            const LIMIT: u64 = 12 * 1024 * 1024;
            let mut reader = transport.reader(res).take(LIMIT + 1);
            if stream {
                return crate::stream::parse(reader, route, self.stop, &|msg| {
                    if let Some(part) = msg.strip_prefix("\u{1e}stream:") {
                        if let Some(a) = trace.as_ref() {
                            if !a.continuation() {
                                a.output(part, "generating", false);
                            }
                        }
                    }
                });
            }
            let mut raw = vec![];
            reader
                .read_to_end(&mut raw)
                .context("读取模型响应失败，请检查连接或超时设置")?;
            ensure!(raw.len() <= LIMIT as usize, "服务响应超过 12 MB");
            let result: V =
                serde_json::from_slice(&raw).context("服务未返回 JSON，请检查 API 根地址和协议")?;
            ensure!(
                result["error"].is_null(),
                "服务返回错误，请核对模型 ID、参数和调用额度"
            );
            return Ok(result);
        }
        unreachable!()
    }
    fn request(
        &self,
        p: &V,
        prompt: &str,
        write: bool,
        team: bool,
        probe_key: Option<&str>,
    ) -> Result<(String, u64)> {
        process::alive(self.stop)?;
        let model = field(p, "model");
        let mut images = vec![];
        for item in self.refs.as_array().into_iter().flatten() {
            if let Some(data) = item["image"].as_str() {
                let (kind, payload) = data.split_once(";base64,").context("图片数据不完整")?;
                ensure!(
                    matches!(
                        kind,
                        "data:image/png" | "data:image/jpeg" | "data:image/webp"
                    ) && payload.len() <= crate::sessions::IMAGE_ENCODED_LIMIT,
                    "图片格式或大小无效"
                );
                images.push((kind.trim_start_matches("data:"), payload, data));
            }
        }
        // A later turn or another role can use a text-only connection.
        // New images are checked at intake, prior images stay local here.
        let text_only;
        let prompt = if !images.is_empty() && !supports_images(p) {
            images.clear();
            text_only = format!("{prompt}\n当前连接未启用视觉输入，历史图片未附带。");
            text_only.as_str()
        } else {
            prompt
        };
        if cli(p) {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let temp = tempfile::tempdir()?;
            let mut paths = vec![];
            for (i, (kind, payload, _)) in images.iter().enumerate() {
                let path = temp
                    .path()
                    .join(format!("{i}.{}", kind.trim_start_matches("image/")));
                fs::write(&path, STANDARD.decode(payload)?)?;
                paths.push(path);
            }
            let mut attempt = crate::monitor::Attempt::start(self.trace, self.actor, p, "");
            attempt.context(self.settings, p, prompt);
            let result = process::codex(
                self.cwd,
                prompt,
                model,
                write,
                team,
                self.stop,
                self.report,
                &paths,
            );
            match &result {
                Ok((_, tokens)) => attempt.finish("completed", (*tokens > 0).then_some(*tokens)),
                Err(_) => attempt.finish(
                    if process::alive(self.stop).is_ok() {
                        "failed"
                    } else {
                        "cancelled"
                    },
                    None,
                ),
            }
            return result;
        }
        let kind = field(p, "kind");
        let mut content =
            vec![json!({"type":if kind=="responses"{"input_text"}else{"text"},"text":prompt})];
        for (media, data, url) in &images {
            content.push(match kind{
   "responses"=>json!({"type":"input_image","image_url":url}),
   "anthropic"=>json!({"type":"image","source":{"type":"base64","media_type":media,"data":data}}),
   _=>json!({"type":"image_url","image_url":{"url":url}})
  });
        }
        let msg = json!([{"role":"user","content":if images.is_empty(){json!(prompt)}else{json!(content)}}]);
        let (route, mut body) = match field(p, "kind") {
            "responses" => (
                "responses",
                json!({"model":model,"input":msg,"store":false}),
            ),
            "anthropic" => (
                "messages",
                json!({"model":model,"messages":msg,"max_tokens":12000}),
            ),
            _ => (
                "chat/completions",
                json!({"model":model,"messages":msg,"stream":false}),
            ),
        };
        let effort = reasoning(self.settings, self.actor, kind, &mut body);
        if p["stream"] == true {
            body["stream"] = json!(true)
        }
        let key = match probe_key {
            Some(k) => k.to_string(),
            None => secret(self.home, p)?,
        };
        let mut total = 0;
        let mut combined = String::new();
        let mut chain = crate::wire::Turn::default();
        if self.native {
            body["tools"] = crate::wire::definitions(route)
        }
        let mut retry = String::new();
        for turn in 0..8 {
            let mut trace = crate::monitor::Attempt::start(self.trace, self.actor, p, &retry);
            trace.context(self.settings, p, prompt);
            if let Some(level) = &effort {
                trace.effort(level);
            }
            let v = match self.api(
                p,
                &key,
                route,
                Some(body.clone()),
                probe_key.is_some(),
                Some(&mut trace),
            ) {
                Ok(v) => v,
                Err(err) => {
                    let status = if process::alive(self.stop).is_err() {
                        "cancelled"
                    } else if err.to_string().contains("repeated") {
                        "repeated"
                    } else if err.to_string().contains("invalid_arguments") {
                        "invalid_arguments"
                    } else {
                        "failed"
                    };
                    trace.finish(status, None);
                    return Err(err);
                }
            };
            let cost = crate::monitor::tokens(&v);
            trace.usage(&v);
            total += cost.unwrap_or(0);
            let cut = v["choices"][0]["finish_reason"] == "length"
                || v["stop_reason"] == "max_tokens"
                || v["status"] == "incomplete";
            if v["status"] == "failed"
                || (v["status"] == "incomplete"
                    && v["incomplete_details"]["reason"] != "max_output_tokens")
            {
                trace.finish("failed", cost);
                bail!("模型未完成请求，请检查服务和模型配额")
            }
            if let Err(err) = process::alive(self.stop) {
                trace.finish("cancelled", cost);
                return Err(err);
            }
            let mut answer = String::new();
            if route == "responses" {
                for item in v["output"].as_array().into_iter().flatten() {
                    if !matches!(field(item, "type"), "" | "message") {
                        continue;
                    }
                    for c in item["content"].as_array().into_iter().flatten() {
                        if !matches!(field(c, "type"), "" | "output_text" | "text") {
                            continue;
                        }
                        answer.push_str(c["text"].as_str().unwrap_or(""));
                    }
                }
            } else if route == "messages" {
                for c in v["content"].as_array().into_iter().flatten() {
                    if !matches!(field(c, "type"), "" | "text") {
                        continue;
                    }
                    answer.push_str(c["text"].as_str().unwrap_or(""));
                }
            } else {
                answer = v["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap_or("")
                    .into()
            }
            if crate::wire::repeated(&answer) {
                trace.finish("repeated", cost);
                bail!("repeated · 检测到连续重复输出，已停止")
            }
            let has_tool = v["choices"][0]["message"]["tool_calls"]
                .as_array()
                .is_some_and(|a| !a.is_empty())
                || v["content"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|c| c["type"] == "tool_use"))
                || v["output"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|c| c["type"] == "function_call"));
            if has_tool {
                trace.output(&answer, "explanation", cut);
            }
            match chain.advance(self, route, &mut body, &v, cut || !retry.is_empty()) {
                Ok(true) => {
                    trace.finish("tool", cost);
                    continue;
                }
                Ok(false) => {}
                Err(err) => {
                    trace.finish(
                        if err.to_string().contains("repeated") {
                            "repeated"
                        } else {
                            "invalid_arguments"
                        },
                        cost,
                    );
                    return Err(err);
                }
            }
            if answer.trim().is_empty() {
                trace.finish("empty", cost);
                bail!("模型没有返回文本")
            }
            combined.push_str(&answer);
            trace.output(&combined, "public", cut);
            retry = trace.key();
            trace.finish(if cut { "truncated" } else { "completed" }, cost);
            if !cut {
                return Ok((combined, total));
            }
            ensure!(
                turn == 0
                    && !chain.used()
                    && combined.len() <= 180000
                    && (self.allow_continue)()
                    && !combined.trim_start().starts_with(['{', '['])
                    && !combined.contains("\"tool\"")
                    && !prompt.contains("\"observation\":")
                    && v["choices"][0]["message"]["tool_calls"].is_null(),
                "回复被截断，请缩小请求范围"
            );
            (self.report)("达到单次输出限制，正在续接一次".into());
            body.as_object_mut().unwrap().remove("tools");
            let messages = if route == "responses" {
                "input"
            } else {
                "messages"
            };
            let list = body[messages].as_array_mut().context("无法追加上下文")?;
            list.push(json!({"role":"assistant","content":combined}));
            list.push(json!({"role":"user","content":"从刚才中断的位置续写，只返回新增的正文，不重复前文或调用工具。"}));
        }
        bail!("模型连续调用超过限制")
    }
}
pub(crate) fn export_keys(home: &Path, state: &V) -> Result<Vec<String>> {
    let mut keys = vec![];
    for p in state["profiles"].as_array().context("模型库无效")? {
        let value = secret(home, p).context("无法读取模型密钥，已停止导出")?;
        if value.is_empty() {
            ensure!(p["hasKey"] != true, "模型凭据缺失，已停止导出");
            continue;
        }
        if let Ok(actual) = resolve_key(&value) {
            if !actual.is_empty() {
                keys.push(actual)
            }
        }
        keys.push(value);
    }
    keys.sort_by_key(|s| std::cmp::Reverse(s.len()));
    keys.dedup();
    Ok(keys)
}

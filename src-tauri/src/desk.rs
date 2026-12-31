use crate::{agents, field, git, id, models, now, preview, process, required, resources};
use crate::{delivery, sessions, workflow};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use process::Cancel;
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

pub struct Desk {
    #[cfg(feature = "desktop")]
    update_gate: std::sync::RwLock<()>,
    pub home: PathBuf,
    journal: crate::journal::Journal,
    state: Mutex<V>,
    jobs: Mutex<HashMap<String, Cancel>>,
    /// Signalled whenever a job leaves `jobs`, so removal can wait without polling.
    finished: Condvar,
    // Tests can hold a cancelled job just before it unregisters, without racing the OS.
    #[cfg(test)]
    pub(crate) settlement_gate: Mutex<()>,
    scheduler: workflow::Scheduler,
    pauses: Mutex<std::collections::HashSet<String>>,
    publishing: Mutex<()>,
    previews: Mutex<HashMap<String, preview::Preview>>,
    /// Number of successful state writes; lets tests prove reads never save.
    saves: std::sync::atomic::AtomicU64,
    /// Set when the PATH Git is missing or older than 2.43.0; the desktop shows it.
    git_problem: Option<String>,
    _lock: fs::File,
}
/// Events kept per task, and the most recent window sent to pages (taken before any filter).
const KEPT_EVENTS: usize = 2000;
pub(crate) const LIVE_EVENTS: usize = 500;
pub(crate) fn log(t: &mut V, msg: &str) {
    let at = now();
    t["updated"] = json!(at.max(t["updated"].as_u64().unwrap_or(0) + 1));
    let events = t["events"].as_array_mut().unwrap();
    // A stable sequence number lets readers keep their place while new events arrive.
    let seq = events
        .last()
        .and_then(|e| e["seq"].as_u64())
        .unwrap_or(events.len() as u64)
        + 1;
    events.push(json!({"at":at,"seq":seq,"text":msg.chars().take(28000).collect::<String>()}));
    if events.len() > KEPT_EVENTS {
        events.remove(0);
    }
}
fn idx(rows: &V, key: &str) -> Result<usize> {
    rows.as_array()
        .context("数据格式无效")?
        .iter()
        .position(|p| p["id"] == key)
        .context("未找到记录")
}
fn add_task(p: &V, d: &V) -> Result<V> {
    let root = field(p, "root");
    let title = required(d, "title")?;
    let goal = required(d, "goal")?;
    ensure!(title.chars().count() <= 120, "标题过长");
    sessions::validate_files(&d["references"], 11)?;
    let source = git::head(root).context("仓库还没有首次提交，请先提交后再创建任务")?;
    let key = sessions::task_id(title, field(d, "change"));
    let mut t = json!({"id":key,"title":title,"goal":goal,"pid":p["id"],"branch":git::branch(root)?,"source":source,
 "stage":"draft","plan":"","busy":"","chat":[],"events":[],"steps":[],"tokens":0,"problem":"","command":"","references":d["references"].as_array().cloned().unwrap_or_default()});
    if let Some(selected) = d.get("contextPaths") {
        let paths = selected.as_array().context("请选择仓库文件")?;
        ensure!(paths.len() <= 6, "最多选 6 份仓库文件");
        for file in paths {
            let path = file.as_str().context("无效的文件路径")?;
            let text = agents::tracked(root, path)?;
            ensure!(text.len() <= 65536, "单个仓库文件不可超过 64 KB · {path}");
            t["references"]
                .as_array_mut()
                .unwrap()
                .push(json!({"name":path,"body":text,"snapshot":true}))
        }
    }
    log(&mut t, "创建需求");
    Ok(t)
}
/// Adds the time since the last confirmed point to the task's cumulative execution time.
pub(crate) fn tick(t: &mut V) {
    if let Some(since) = t["runningSince"].as_u64() {
        let at = now().max(since);
        t["elapsed"] = json!(t["elapsed"].as_u64().unwrap_or(0) + (at - since));
        t["runningSince"] = json!(at);
    }
}
const RETIRED: &str = "已停止执行并移入回收站";
fn status(t: &V) -> &'static str {
    match field(t, "busy") {
        "" if t["question"].is_string() => "waiting",
        "" if t["paused"] == true => "paused",
        "" => "idle",
        "queued" => "queued",
        _ => "running",
    }
}
/// Completes a recorded removal once nothing runs for the task any more.
fn retire(t: &mut V) {
    let intent = t["trashing"].take();
    let at = now();
    let from = intent["status"]
        .as_str()
        .unwrap_or_else(|| status(t))
        .to_string();
    t["trashInfo"] = json!({"at":at,"status":from,"stage":t["stage"],"request":intent["request"]});
    t["deleted"] = json!(at);
    t["preview"] = V::Null;
    log(
        t,
        if matches!(from.as_str(), "running" | "queued") {
            RETIRED
        } else {
            "移入回收站"
        },
    );
}
fn recycled(t: &V) -> V {
    json!({"id":t["id"],"pid":t["pid"],"deleted":t["deleted"],"updated":t["updated"],"life":t["life"],
        "trashInfo":t["trashInfo"],"stage":t["stage"],"paused":t["paused"],"next":t["next"]})
}
fn scoped(t: &V, d: &V) -> Result<()> {
    if let Some(pid) = d.get("pid").filter(|v| !v.is_null()) {
        ensure!(t["pid"] == *pid, "任务不属于当前项目");
    }
    Ok(())
}
fn invalidate(t: &mut V) {
    for f in [
        "sha",
        "passed",
        "review",
        "problem",
        "browserPass",
        "browserNonce",
    ] {
        t[f] = json!("")
    }
    t["evidence"] = V::Null;
    t["targetEvidence"] = V::Null;
    t["submission"] = V::Null;
    t["verifiedPreview"] = V::Null;
    t["publishing"] = V::Null;
    t["isolatedPass"] = V::Null;
    t["integratedPass"] = V::Null;
}
fn snapshot(t: &mut V) -> Result<()> {
    let sha = git::snapshot(t)?;
    invalidate(t);
    t["stage"] = json!("review");
    t["sha"] = json!(sha);
    t["submission"] = json!(id());
    delivery::observe(t, "submit", true, "");
    log(t, &format!("提交验收 · {sha}"));
    Ok(())
}
fn assertion(t: &V, stage: &str) -> Result<()> {
    ensure!(t["stage"] == stage, "当前阶段不允许此操作");
    Ok(())
}
impl Desk {
    pub fn new(home: PathBuf) -> Result<Arc<Self>> {
        fs::create_dir_all(&home)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(home.join("desktop.lock"))?;
        // Finishing worker threads may hold the final Arc for a few milliseconds.
        for attempt in 0..=10 {
            match fs2::FileExt::try_lock_exclusive(&lock) {
                Ok(()) => break,
                Err(err) if attempt < 10 && err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(std::time::Duration::from_millis(20))
                }
                Err(err) => return Err(err).context("工作台已在运行"),
            }
        }
        let path = home.join("workspace.json");
        let mut state = if path.exists() {
            serde_json::from_slice(&fs::read(path)?)?
        } else {
            json!({"projects":[],"tasks":[],"profiles":[],"roles":{},"skills":[],"memory":"","presets":[]})
        };
        if state["notes"].is_null() {
            state["notes"] = json!([]);
        }
        if state["presets"].is_null() {
            state["presets"] = json!([]);
        }
        if state["context"].is_null() {
            state["context"] = json!({"window":crate::history::DEFAULT_WINDOW,"compress":true,"ratio":crate::history::DEFAULT_RATIO,"version":0});
        }
        if state["rolesVersion"].is_null() {
            state["rolesVersion"] = json!(0);
        }
        for t in state["tasks"].as_array_mut().context("任务数据无效")? {
            if !field(t, "busy").is_empty() {
                t["problem"] = json!("上次执行中断，请检查工作区");
                t["paused"] = json!(t["job"].is_object());
                log(t, "任务已中断，需要手动继续")
            }
            crate::monitor::interrupted(t);
            t["runningSince"] = V::Null;
            t["partial"] = V::Null;
            t["busy"] = json!("");
            t["preview"] = V::Null;
            if t["trashing"].is_object() {
                retire(t);
            }
        }
        models::sweep(&home, &state);
        let journal = crate::journal::Journal::new(home.join("logs"));
        journal.event("startup", true, 0);
        let app = Arc::new(Self {
            #[cfg(feature = "desktop")]
            update_gate: Default::default(),
            journal,
            home,
            state: Mutex::new(state),
            _lock: lock,
            jobs: Mutex::default(),
            finished: Condvar::new(),
            #[cfg(test)]
            settlement_gate: Mutex::new(()),
            scheduler: Default::default(),
            pauses: Default::default(),
            publishing: Mutex::new(()),
            previews: Mutex::default(),
            saves: Default::default(),
            git_problem: git::require().err().map(|e| format!("{e:#}")),
        });
        app.save(&app.state.lock().unwrap())?;
        Ok(app)
    }
    fn save(&self, s: &V) -> Result<()> {
        (|| -> Result<()> {
            let f = tempfile::NamedTempFile::new_in(&self.home)?;
            serde_json::to_writer(f.as_file(), s)?;
            f.as_file().sync_all()?;
            // Windows briefly refuses the replace while another process (an indexer or virus
            // scanner) holds the old file open; retry a few times before giving up.
            let target = self.home.join("workspace.json");
            let mut pending = f;
            for attempt in 0..8 {
                match pending.persist(&target) {
                    Ok(_) => return Ok(()),
                    Err(e)
                        if attempt < 7
                            && e.error.kind() == std::io::ErrorKind::PermissionDenied
                            && !target.is_dir() =>
                    {
                        pending = e.file;
                        thread::sleep(Duration::from_millis(15 << attempt.min(4)));
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            Ok(())
        })()
        .context("无法保存工作台数据，本次操作未生效")?;
        self.saves.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
    /// Writes `next` and only then makes it the live state. Unchanged state is never
    /// written, so reads cannot fail on, or touch, the storage.
    fn commit(&self, live: &mut V, next: &V) -> Result<()> {
        if live != next {
            self.save(next)?;
            *live = next.clone();
        }
        Ok(())
    }
    #[cfg(test)]
    pub fn saves(&self) -> u64 {
        self.saves.load(Ordering::Relaxed)
    }
    #[cfg(test)]
    pub fn queued(&self) -> Vec<String> {
        self.scheduler.waiting()
    }
    #[cfg(test)]
    pub fn previewing(&self, key: &str) -> bool {
        self.previews.lock().unwrap().contains_key(key)
    }
    #[cfg(test)]
    pub fn running(&self) -> usize {
        self.jobs.lock().unwrap().len()
    }
    pub fn shutdown(&self) {
        self.journal.event("shutdown", true, 0);
        {
            // A normal stop settles running clocks at this boundary.
            let mut s = self.state.lock().unwrap();
            let mut work = s.clone();
            for t in work["tasks"].as_array_mut().unwrap() {
                tick(t);
                t["runningSince"] = V::Null;
            }
            let _ = self.commit(&mut s, &work);
        }
        for token in self.jobs.lock().unwrap().values() {
            token.store(true, Ordering::Relaxed);
        }
        self.previews.lock().unwrap().clear();
    }
    // The same gate covers requests from the desktop and the shared browser.
    #[cfg(feature = "desktop")]
    pub fn update_guard(&self) -> Result<std::sync::RwLockWriteGuard<'_, ()>, &'static str> {
        let busy = "请等待当前操作完成，停止运行中的任务和预览后再更新。";
        let guard = self.update_gate.try_write().map_err(|_| busy)?;
        if !self.jobs.lock().unwrap().is_empty() || !self.previews.lock().unwrap().is_empty() {
            return Err(busy);
        }
        Ok(guard)
    }
    pub fn action(self: &Arc<Self>, d: V) -> Result<V> {
        #[cfg(feature = "desktop")]
        let _guard = self
            .update_gate
            .try_read()
            .map_err(|_| anyhow::anyhow!("正在安装更新"))?;
        let event = match field(&d, "op") {
            "serviceLog" => return Ok(json!(self.journal.read(d["full"] == true)?)),
            "state" | "skillFile" | "monitor" | "shot" | "material" | "prototype"
            | "contextFiles" | "trashStatus" | "retained" => return self.dispatch(d),
            "register" | "switchProject" | "removeProject" => "project",
            "probe" | "profile" | "models" | "diagnose" => "model",
            "chat" | "conversation" | "plan" => "conversation",
            "launch" | "pipeline" | "create" | "build" | "repair" | "ship" => "execution",
            "pause" | "resume" | "stop" => "control",
            "merge" | "recheck" | "deliver" | "check" | "browser" => "delivery",
            "trash" | "restore" | "purge" => "recycle",
            _ => "action",
        };
        let started = std::time::Instant::now();
        let result = self.dispatch(d);
        self.journal
            .event(event, result.is_ok(), started.elapsed().as_millis());
        result
    }
    fn dispatch(self: &Arc<Self>, d: V) -> Result<V> {
        let op = required(&d, "op")?;
        let key = field(&d, "id");
        if op == "diagnose" {
            return process::diagnose();
        }
        if matches!(op, "stop" | "pause") {
            let jobs = self.jobs.lock().unwrap();
            let token = jobs.get(key).context("没有执行中的任务")?;
            if op == "pause" {
                self.pauses.lock().unwrap().insert(key.to_string());
            } else {
                self.pauses.lock().unwrap().remove(key);
            }
            token.store(true, Ordering::Relaxed);
            return Ok(V::Null);
        }
        if op == "trash" {
            return self.trash(key, &d);
        }
        if op == "switchProject" && d["stopped"] == true {
            return self.stop_project(&d);
        }
        let mut data = self.state.lock().unwrap();
        let s = &mut *data;
        if op == "skillFile" {
            let snapshot = json!({"skills":s["skills"]});
            drop(data);
            return crate::skills::read(&self.home, &snapshot, &d);
        }
        if matches!(
            op,
            "importSkill" | "saveSkillFile" | "removeSkillFile" | "removeSkill"
        ) {
            let mut next = s.clone();
            let (new, old) = crate::skills::change(&self.home, &mut next, &d)?;
            if let Err(err) = self.commit(s, &next) {
                crate::skills::discard(&self.home, &new);
                return Err(err);
            }
            crate::skills::release(&self.home, s, &old);
            return Ok(new);
        }
        if op == "state" {
            let mut procs = self.previews.lock().unwrap();
            procs.retain(|k, preview| {
                if let Ok(None) = preview.tree.child.try_wait() {
                    return true;
                }
                if let Ok(i) = idx(&s["tasks"], k) {
                    s["tasks"][i]["preview"] = V::Null;
                }
                false
            });
            // Polling the board never needs the image payloads or full attachment text.
            let mut view = s.clone();
            for p in view["projects"].as_array_mut().unwrap() {
                p["stopping"] = json!(p["stopped"] == true && self.settling(s, field(p, "id")));
            }
            for p in view["profiles"].as_array_mut().unwrap() {
                let (window, source) = crate::history::window(s, p);
                p["effectiveWindow"] = json!(window);
                p["windowSource"] = json!(source);
            }
            if let Some(problem) = &self.git_problem {
                view["gitProblem"] = json!(problem);
            }
            if let Some(rows) = view["retained"].as_array_mut() {
                for row in rows {
                    *row = json!({"id":row["id"],"pid":row["pid"],"title":row["title"],"purged":row["purged"],
                        "messages":row["chat"].as_array().map_or(0, Vec::len),
                        "files":row["references"].as_array().map_or(0, Vec::len)});
                }
            }
            for task in view["tasks"].as_array_mut().unwrap() {
                if let Some(events) = task["events"].as_array_mut() {
                    let extra = events.len().saturating_sub(LIVE_EVENTS);
                    events.drain(..extra);
                }
                task["delivery"] = json!(delivery::state(task));
                sessions::strip(task);
                task.as_object_mut().unwrap().remove("memoryLog");
                task.as_object_mut().unwrap().remove("skillLog");
                for skill in task
                    .get_mut("assignment")
                    .and_then(|v| v.get_mut("skills"))
                    .and_then(V::as_array_mut)
                    .into_iter()
                    .flatten()
                {
                    skill.as_object_mut().unwrap().remove("body");
                }
                if task["workers"].is_object() {
                    let w = &task["workers"];
                    task["workers"] = json!({"closed":w["closed"],"pending":task["expansion"]["id"]!=w["handled"],"jobs":w["definition"]["jobs"],"active":w["active"],"done":w["done"].as_object().map(|v|v.keys().collect::<Vec<_>>()),"published":w["published"]});
                }
                if let Some(files) = task["references"].as_array_mut() {
                    for file in files {
                        *file = json!({"name":file["name"],"isImage":file["image"].is_string()});
                    }
                }
            }
            return Ok(view);
        }
        // Every change is made on a copy and becomes live only once it is on disk.
        let mut work = data.clone();
        let s = &mut work;
        if op == "testProfile" || op == "models" {
            let draft = d.get("draft");
            let saved = if key.is_empty() {
                &V::Null
            } else {
                &s["profiles"][idx(&s["profiles"], key)?]
            };
            let p = draft.unwrap_or(saved).clone();
            let key = models::probe_key(&self.home, saved, &p)?;
            drop(data);
            return models::probe(&self.home, &p, &key, op == "models");
        }
        let response = match op {
            "readNotices" => {
                let i = idx(&s["projects"], required(&d, "pid")?)?;
                let keys = d["keys"].as_array().context("缺少消息")?;
                ensure!(keys.len() <= 500, "一次最多标记 500 条消息");
                let p = &mut s["projects"][i];
                if !p["read"].is_array() {
                    p["read"] = json!([]);
                }
                let list = p["read"].as_array_mut().unwrap();
                for key in keys {
                    let key = key.as_str().context("无效消息")?;
                    ensure!(!key.is_empty() && key.len() <= 200, "无效消息");
                    if !list.iter().any(|v| v == key) {
                        list.push(json!(key));
                    }
                }
                let extra = list.len().saturating_sub(4000);
                list.drain(..extra);
                self.commit(&mut data, s)?;
                return Ok(s["projects"][i].clone());
            }
            "trashStatus" => {
                let t = &s["tasks"][idx(&s["tasks"], key)?];
                scoped(t, &d)?;
                json!({"id":key,"deleted":t["deleted"],"trashing":t["trashing"].is_object(),"busy":t["busy"],"trashInfo":t["trashInfo"]})
            }
            "retained" => {
                let row = s["retained"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|r| r["id"] == key)
                    .context("未找到保留的对话")?;
                scoped(row, &d)?;
                return Ok(row.clone());
            }
            "diagnostics" => {
                let pid = required(&d, "pid")?;
                idx(&s["projects"], pid)?;
                return Ok(sessions::diagnostics(s, pid));
            }
            "register" => {
                let mut p = git::inspect(required(&d, "root")?, &self.home)?;
                let same = |r: &V| {
                    r["root"] == p["root"]
                        || r["gitdir"].as_str().map(str::to_owned).or_else(|| {
                            git::metadata(field(r, "root"))
                                .ok()
                                .map(|m| m.to_string_lossy().to_string())
                        }) == p["gitdir"].as_str().map(str::to_owned)
                };
                if let Some(r) = s["projects"].as_array().unwrap().iter().find(|r| same(r)) {
                    bail!(
                        "{} · {}",
                        if r["root"] == p["root"] {
                            "仓库已连接"
                        } else {
                            "该仓库的 Git 元数据已登记为其他项目"
                        },
                        field(r, "name")
                    );
                }
                if !s["removed"].is_array() {
                    s["removed"] = json!([]);
                }
                // Re-adding a removed repository restores its identity, notes and tasks.
                let hidden = s["removed"].as_array_mut().unwrap();
                if let Some(j) = hidden.iter().position(|r| {
                    same(r)
                        && r["anchor"].as_str().is_none_or(|a| {
                            git::check_identity(&json!({"root":p["root"],"anchor":a})).is_ok()
                        })
                }) {
                    let mut old = hidden.remove(j);
                    for k in ["root", "gitdir", "branch", "name"] {
                        old[k] = p[k].clone();
                    }
                    if old["anchor"].is_null() {
                        old["anchor"] = p["anchor"].clone();
                    }
                    old["removed"] = V::Null;
                    old["stopped"] = json!(false);
                    p = old;
                }
                p.as_object_mut().unwrap().remove("linked");
                s["projects"].as_array_mut().unwrap().push(p.clone());
                p
            }
            "profile" => {
                // Running calls keep the settings they started with; this applies to the next.
                let saved = models::upsert(&self.home, s, &d)?;
                if let Err(e) = self.commit(&mut data, s) {
                    if let Some(file) = saved.staged {
                        let _ = fs::remove_file(file);
                    }
                    return Err(e);
                }
                if let Some(file) = saved
                    .obsolete
                    .filter(|_| self.jobs.lock().unwrap().is_empty())
                {
                    let _ = fs::remove_file(file);
                }
                return Ok(saved.row);
            }
            "removeProfile" => {
                let i = idx(&s["profiles"], key)?;
                let row = s["profiles"][i].clone();
                ensure!(d["confirm"] == key, "请勾选确认后再删除连接");
                ensure!(
                    d["version"].is_null() || d["version"].as_u64() == Some(models::version(&row)),
                    "模型配置已变化，请重新读取并核对"
                );
                ensure!(
                    s["profiles"].as_array().unwrap().len() > 1,
                    "最后一条连接须先添加替代"
                );
                ensure!(
                    !s["roles"].as_object().unwrap().values().any(|v| v == key),
                    "默认模型或角色单独指定的连接须先调整分配"
                );
                // Bound tasks and presets keep the reference and report it on their next call.
                s["profiles"].as_array_mut().unwrap().remove(i);
                self.commit(&mut data, s)?;
                if self.jobs.lock().unwrap().is_empty() {
                    if let Ok(file) = models::key_path(&self.home, &row) {
                        let _ = fs::remove_file(file);
                    }
                }
                return Ok(V::Null);
            }
            "roles" | "preset" => {
                let mut config = json!({});
                for role in ["plan", "lead", "build", "review"] {
                    let rid = field(&d, role);
                    if !rid.is_empty() {
                        idx(&s["profiles"], rid)?;
                    }
                    config[role] = json!(rid);
                }
                if op == "preset" {
                    let name = required(&d, "name")?;
                    let presets = s["presets"].as_array_mut().unwrap();
                    ensure!(
                        !presets
                            .iter()
                            .any(|p| field(p, "name").to_lowercase() == name.to_lowercase()
                                && p["id"] != key),
                        "执行方案名称重复"
                    );
                    let mut row = json!({"id":id(),"name":name,"roles":config,"updated":now()});
                    if key.is_empty() {
                        presets.push(row.clone());
                    } else {
                        let saved = presets
                            .iter_mut()
                            .find(|p| p["id"] == key)
                            .context("方案已删除")?;
                        ensure!(saved["updated"] == d["updated"], "方案已被修改，请重新载入");
                        row["updated"] =
                            json!(now().max(saved["updated"].as_u64().unwrap_or(0) + 1));
                        row["id"] = json!(key);
                        *saved = row.clone();
                    }
                    row
                } else {
                    ensure!(
                        d["rolesVersion"].is_null() || d["rolesVersion"] == s["rolesVersion"],
                        "角色分配已被其他窗口修改，请重新读取并核对后再保存"
                    );
                    s["roles"] = config;
                    s["rolesVersion"] =
                        json!(now().max(s["rolesVersion"].as_u64().unwrap_or(0) + 1));
                    json!({"rolesVersion":s["rolesVersion"]})
                }
            }
            "contextSettings" => {
                let current = &s["context"];
                ensure!(
                    d["version"].as_u64().unwrap_or(0) == current["version"].as_u64().unwrap_or(0),
                    "上下文设置已被其他窗口修改，请重新读取并核对后再保存"
                );
                let window = d["window"].as_u64().context("请填写上下文窗口")?;
                ensure!(
                    (1_000..=10_000_000).contains(&window),
                    "上下文窗口应为 1,000 至 10,000,000 tokens"
                );
                let ratio = d["ratio"].as_u64().unwrap_or(crate::history::DEFAULT_RATIO);
                ensure!((1..=99).contains(&ratio), "压缩比例应为 1 至 99 的整数");
                s["context"] = json!({"window":window,"compress":d["compress"] != false,"ratio":ratio,
                    "version":now().max(current["version"].as_u64().unwrap_or(0) + 1)});
                s["context"].clone()
            }
            "removePreset" => {
                ensure!(
                    !s["tasks"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|t| t["preset"] == key
                            && t["stage"] != "done"
                            && !t["assignment"].is_object()),
                    "有未完成任务使用此方案"
                );
                let i = idx(&s["presets"], key)?;
                s["presets"].as_array_mut().unwrap().remove(i);
                V::Null
            }
            "note" | "deleteNote" => resources::note(s, &d, op == "deleteNote")?,
            "fileList" | "readFile" => {
                let root = field(
                    &s["projects"][idx(&s["projects"], required(&d, "pid")?)?],
                    "root",
                )
                .to_owned();
                drop(data);
                if op == "fileList" {
                    let files = resources::file_list(&root)?;
                    let ignored = resources::ignored_dirs(&root, &files)?;
                    return Ok(json!({"files":files,"ignored":ignored}));
                }
                return Ok(json!(resources::read_file(&root, required(&d, "path")?)?));
            }
            "switchProject" => {
                let pid = required(&d, "pid")?;
                let i = idx(&s["projects"], pid)?;
                git::check_identity(&s["projects"][i])?;
                ensure!(
                    !self.settling(s, pid),
                    "项目正在停止，请等待收尾完成后再启动"
                );
                s["projects"][i]["stopped"] = json!(false);
                json!({"pid":pid,"stopped":false,"stopping":false})
            }
            "memory" => {
                s["memory"] = json!(field(&d, "memory"));
                V::Null
            }
            "configureSources" => crate::skills::configure(s, &d)?,
            "loadSkills" => {
                let selected = d["items"].as_array().context("请选择要导入的技能")?;
                ensure!(
                    !selected.is_empty() && selected.len() <= 500,
                    "一次最多加载 500 个技能"
                );
                let mut additions = vec![];
                for candidate in selected {
                    let pid = field(candidate, "pid");
                    if !pid.is_empty() {
                        idx(&s["projects"], pid)?;
                    }
                    let source = required(candidate, "source")?;
                    let name = required(candidate, "name")?;
                    let body = required(candidate, "body")?;
                    ensure!(body.len() <= 150000, "技能内容超长");
                    if s["skills"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .chain(additions.iter())
                        .any(|item| {
                            field(item, "pid") == pid
                                && (field(item, "source") == source
                                    || (item["name"] == name && field(item, "body") == body))
                        })
                    {
                        continue;
                    }
                    let mut row = json!({"id":id(),"name":name,"pid":pid,"body":body,"source":source,"enabled":false,"roles":["plan","lead","build","review"]});
                    if !pid.is_empty() && std::path::Path::new(source).is_absolute() {
                        let project = &s["projects"][idx(&s["projects"], pid)?];
                        row["external"] = json!(true);
                        row["projectRoot"] = project["root"].clone();
                        crate::skills::refresh(&mut row)?;
                        ensure!(row["body"] == body, "技能已变化，请重新核对");
                    }
                    additions.push(row);
                }
                let count = additions.len();
                s["skills"].as_array_mut().unwrap().extend(additions);
                json!({"added":count})
            }
            "thinking" => {
                let pid = required(&d, "pid")?;
                let at = idx(&s["projects"], pid)?;
                let p = &mut s["projects"][at];
                let attr = match required(&d, "role")? {
                    "main" => "mainThinking",
                    "lead" => "leadThinking",
                    _ => bail!("角色无效"),
                };
                ensure!(d["previous"] == p[attr], "项目设置已变化，请重新打开");
                let level = required(&d, "level")?;
                ensure!(
                    matches!(
                        level,
                        "auto" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
                    ),
                    "无效思考强度"
                );
                p[attr] = json!(level);
                json!(true)
            }
            "instruction" => {
                let i = idx(&s["projects"], required(&d, "pid")?)?;
                let p = &mut s["projects"][i];
                let role = required(&d, "role")?;
                ensure!(
                    matches!(role, "plan" | "lead" | "build" | "review"),
                    "角色无效"
                );
                ensure!(
                    d["revision"] == p["instructionVersions"][role],
                    "角色指令已变化，请重新打开"
                );
                let body = d["body"].as_str().context("缺少角色指令")?;
                let revision = id();
                p["instructions"][role] = json!(body);
                p["instructionVersions"][role] = json!(revision);
                json!({"revision":revision})
            }
            "roleSkill" => {
                let pid = required(&d, "pid")?;
                let name = required(&d, "name")?;
                let attr = match required(&d, "role")? {
                    "plan" => "mainSkills",
                    "lead" => "leadSkills",
                    "build" => "buildSkills",
                    _ => bail!("角色无效"),
                };
                let skill = required(&d, "skill")?;
                if let Ok(index) = idx(&s["skills"], skill) {
                    let item = &s["skills"][index];
                    ensure!(
                        (field(item, "pid").is_empty() || item["pid"] == pid)
                            && item["name"] == name
                            && d["revision"] == item["revision"],
                        "技能已变化，请重新核对"
                    );
                } else {
                    ensure!(
                        d["active"] == false && d["previous"] == skill,
                        "技能已变化，请重新核对"
                    );
                }
                let i = idx(&s["projects"], pid)?;
                let p = &mut s["projects"][i];
                ensure!(p["stopped"] != true, "项目已停止，请在总览启动");
                ensure!(
                    d["previous"] == p[attr][name] && d["active"].is_boolean(),
                    "技能已变化，请重新核对"
                );
                if !p[attr].is_object() {
                    p[attr] = json!({});
                }
                p[attr][name] = if d["active"] == true {
                    json!(skill)
                } else {
                    json!("")
                };
                json!(true)
            }
            "mainSkill" => {
                let main = &s["tasks"][idx(&s["tasks"], key)?];
                ensure!(
                    main["main"] == true && main["pid"] == d["pid"] && main["archived"] != true,
                    "请选择当前项目的 Main 会话"
                );
                let pid = required(&d, "pid")?;
                let name = required(&d, "name")?;
                let skill = field(&d, "skill");
                if !skill.is_empty() {
                    let item = &s["skills"][idx(&s["skills"], skill)?];
                    ensure!(
                        (field(item, "pid").is_empty() || item["pid"] == pid)
                            && item["name"] == name
                            && d["revision"] == item["revision"],
                        "技能已变化，请重新核对"
                    );
                }
                let i = idx(&s["projects"], pid)?;
                let p = &mut s["projects"][i];
                ensure!(p["stopped"] != true, "项目已停止，请在总览启动");
                ensure!(
                    field(&p["mainSkills"], name) == field(&d, "previous"),
                    "技能已变化，请重新核对"
                );
                if !p["mainSkills"].is_object() {
                    p["mainSkills"] = json!({});
                }
                if skill.is_empty() {
                    p["mainSkills"].as_object_mut().unwrap().remove(name);
                } else {
                    p["mainSkills"][name] = json!(skill);
                }
                p["version"] = json!(now().max(p["version"].as_u64().unwrap_or_default() + 1));
                json!(true)
            }
            "skill" => {
                let mut row = json!({"revision":id(),"id":if key.is_empty(){id()}else{key.into()},"name":required(&d,"name")?,"body":required(&d,"body")?,"roles":d["roles"],"enabled":d["enabled"]==true,"source":field(&d,"source"),"pid":field(&d,"pid")});
                if key.is_empty() {
                    s["skills"].as_array_mut().unwrap().push(row.clone());
                } else {
                    let i = idx(&s["skills"], key)?;
                    let old = &s["skills"][i];
                    ensure!(d["revision"] == old["revision"], "技能已变化，请重新核对");
                    if old["managed"] == true || old["external"] == true {
                        ensure!(
                            d["body"] == old["body"]
                                && row["name"] == old["name"]
                                && row["pid"] == old["pid"],
                            "请在文件页编辑技能内容"
                        );
                        row = old.clone();
                        row["roles"] = d["roles"].clone();
                        row["enabled"] = json!(d["enabled"] == true);
                        row["revision"] = json!(id());
                    } else if row["body"] != old["body"]
                        || row["name"] != old["name"]
                        || row["pid"] != old["pid"]
                    {
                        crate::skills::idle(s, old)?;
                    }
                    s["skills"][i] = row.clone();
                }
                row
            }
            "contextFiles" => {
                let p = &s["projects"][idx(&s["projects"], required(&d, "pid")?)?];
                let t = if let Some(id) = d["id"].as_str() {
                    let row = &s["tasks"][idx(&s["tasks"], id)?];
                    scoped(row, &d)?;
                    ensure!(row["deleted"].is_null(), "请先恢复任务");
                    row
                } else {
                    &V::Null
                };
                drop(data);
                return Ok(json!(agents::catalog(sessions::workspace(p, t)?)?));
            }
            "scan" => {
                let pid = field(&d, "pid");
                let root = if pid.is_empty() {
                    std::env::var(crate::HOME)?
                } else {
                    field(&s["projects"][idx(&s["projects"], pid)?], "root").to_string()
                };
                return Ok(resources::scan(Path::new(&root), pid));
            }
            "project" | "conversation" | "create" | "history" | "removeProject" => {
                let pid = required(&d, "pid")?;
                let i = idx(&s["projects"], pid)?;
                let p = &mut s["projects"][i];
                if op == "history" {
                    git::check_identity(p)?;
                    let root = field(p, "root").to_string();
                    drop(data);
                    let head = git::head(&root).ok();
                    let branches = git::git(
                        &root,
                        &[
                            "for-each-ref",
                            "--format=%(refname:strip=2)%00%(objectname)",
                            "refs/heads/",
                        ],
                    )?;
                    let refs: std::collections::BTreeMap<_, _> = branches
                        .lines()
                        .filter_map(|line| line.split_once('\0'))
                        .collect();
                    let merged = if head.is_some() {
                        git::git(
                            &root,
                            &[
                                "for-each-ref",
                                "--merged=HEAD",
                                "--format=%(refname:strip=2)",
                                "refs/heads/",
                            ],
                        )?
                    } else {
                        String::new()
                    };
                    let merged: Vec<_> = merged.lines().collect();
                    // History is read page by page on demand; no fixed upper bound.
                    let limit = d["limit"].as_u64().unwrap_or(120).clamp(1, 500);
                    let skip = d["skip"].as_u64().unwrap_or(0);
                    let (count, offset) = ((limit + 1).to_string(), skip.to_string());
                    let list = git::git(
                        &root,
                        &[
                            "log",
                            "--branches",
                            "--topo-order",
                            "--format=%H%x00%P%x00%D%x00%s",
                            "-n",
                            &count,
                            "--skip",
                            &offset,
                        ],
                    )?;
                    let more = list.lines().count() as u64 > limit;
                    let commits = list
                        .lines()
                        .filter_map(|line| {
                            let mut attrs = line.splitn(4, '\0');
                            let sha = attrs.next()?;
                            let parents = attrs.next()?.split_whitespace().collect::<Vec<_>>();
                            let refs = attrs.next()?;
                            let title = attrs.next()?;
                            Some(json!({"sha":sha,"parents":parents,"refs":refs,"title":title}))
                        })
                        .take(limit as usize)
                        .collect::<Vec<_>>();
                    let shown = (skip + limit).to_string();
                    let raw = git::git(
                        &root,
                        &[
                            "log",
                            "--graph",
                            "--decorate",
                            "--branches",
                            "--oneline",
                            "-n",
                            &shown,
                        ],
                    )?;
                    return Ok(
                        json!({"raw":raw,"commits":commits,"more":more,"skip":skip,"refs":refs,"head":head,"mergedRefs":merged,"pid":pid}),
                    );
                }
                if op == "project" {
                    ensure!(d["version"] == p["version"], "项目设置已变化，请重新打开");
                    p["version"] = json!(now().max(p["version"].as_u64().unwrap_or_default() + 1));
                    p["tools"] = json!(d["tools"] == true);
                    // Old clients submit the whole form. A stale form must not undo a per-role save.
                    if d["instructions"].is_object() {
                        ensure!(
                            d["instructionVersions"] == p["instructionVersions"],
                            "角色指令已变化，请重新打开"
                        );
                        for role in ["plan", "lead", "build", "review"] {
                            if let Some(value) = d["instructions"][role].as_str() {
                                if p["instructions"][role] != value {
                                    p["instructions"][role] = json!(value);
                                    p["instructionVersions"][role] = json!(id());
                                }
                            }
                        }
                    }
                    for k in ["notes", "memory", "command", "previewCmd"] {
                        p[k] = json!(field(&d, k));
                    }
                    p.clone()
                } else if matches!(op, "create" | "conversation") {
                    ensure!(p["stopped"] != true, "项目已停止，请在总览启动");
                    if p["anchor"].is_null() {
                        // Registered before its first commit: bind the identity now.
                        p["anchor"] = json!(git::head(field(p, "root")).ok());
                    }
                    let mut t = add_task(p, &d)?;
                    if op == "conversation" {
                        // A Main conversation is not a Task and keeps a plain identifier.
                        t["id"] = json!(id());
                        t["main"] = json!(true);
                    }
                    t["memoryTracked"] = json!(true);
                    t["skillTracked"] = json!(true);
                    t["preset"] = json!(field(&d, "preset"));
                    t["command"] = json!(field(p, "command"));
                    if t["references"]
                        .as_array()
                        .is_some_and(|rows| rows.iter().any(|f| f["image"].is_string()))
                    {
                        ensure!(
                            models::chat_vision(s, &t)?,
                            "当前模型未启用视觉输入，请在模型与角色中核对连接"
                        );
                    }
                    s["tasks"].as_array_mut().unwrap().insert(0, t.clone());
                    t
                } else {
                    ensure!(p["stopped"] == true, "运行中的项目须先停止，再从列表移除");
                    ensure!(
                        !s["tasks"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|t| t["pid"] == pid && !field(t, "busy").is_empty()),
                        "项目仍在停止中，请等待收尾完成"
                    );
                    // Only the listing goes; repository, worktrees, tasks and settings stay.
                    let mut row = s["projects"].as_array_mut().unwrap().remove(i);
                    row["removed"] = json!(now());
                    if !s["removed"].is_array() {
                        s["removed"] = json!([]);
                    }
                    s["removed"].as_array_mut().unwrap().push(row);
                    V::Null
                }
            }
            _ => {
                let i = idx(&s["tasks"], key)?;
                let p = s["projects"][idx(&s["projects"], field(&s["tasks"][i], "pid"))?].clone();
                let root = field(&p, "root");
                let mut t = s["tasks"][i].clone();
                if op == "changes" || op == "filePatch" {
                    let name = if op == "filePatch" {
                        Some(d["path"].as_str().context("缺少文件名")?)
                    } else {
                        None
                    };
                    drop(data);
                    return crate::changes::review(&t, root, name);
                }
                if op == "exportRecord" {
                    ensure!(
                        t["pid"] == d["pid"]
                            && t["main"] != true
                            && t["deleted"].is_null()
                            && t["archived"] != true,
                        "未找到当前项目的看板任务"
                    );
                    return crate::records::build(&self.home, s, &t, d["include"] == true);
                }
                if op == "skillUsage" {
                    ensure!(
                        d["pid"] == t["pid"] && t["deleted"].is_null() && t["main"] != true,
                        "项目不匹配"
                    );
                    return Ok(
                        json!({"rows":t["skillLog"],"truncated":t["skillTruncated"]==true,"legacy":t["skillTracked"]!=true}),
                    );
                }
                if op == "memoryUsage" {
                    ensure!(d["pid"] == t["pid"] && t["deleted"].is_null(), "项目不匹配");
                    let ids: std::collections::HashSet<_> = t["memoryLog"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|n| field(n, "id"))
                        .collect();
                    let current: Vec<_> = s["notes"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|n| {
                            ids.contains(field(n, "id"))
                                && (field(n, "pid").is_empty() || n["pid"] == t["pid"])
                        })
                        .collect();
                    return Ok(
                        json!({"rows":t["memoryLog"],"current":current,"legacy":t["memoryTracked"]!=true,"truncated":t["memoryTruncated"]==true}),
                    );
                }
                if op == "monitor" {
                    ensure!(d["pid"] == t["pid"], "项目不匹配");
                    return Ok(
                        json!({"id":key,"modelActivity":t["modelActivity"],"phase":t["busy"],"tokens":t["tokens"]}),
                    );
                }
                if op == "prototype" {
                    return crate::designs::read(&t, &d);
                }
                if op == "material" {
                    scoped(&t, &d)?;
                    let mut files = &t["references"];
                    if let Some(message) = d["message"].as_str() {
                        let row = ["chat", "pending"]
                            .into_iter()
                            .flat_map(|k| t[k].as_array().into_iter().flatten())
                            .find(|m| m["id"] == message)
                            .context("消息已删除")?;
                        files = &row["material"];
                    }
                    return Ok(files
                        .get(d["index"].as_u64().context("附件编号错误")? as usize)
                        .context("找不到附件")?
                        .clone());
                }
                if op == "export" {
                    let folder = self.home.join("exports");
                    fs::create_dir_all(&folder)?;
                    let path = folder.join(format!("AD-{key}-{}.json", now()));
                    let record = crate::records::build(&self.home, s, &t, false)?;
                    fs::write(&path, serde_json::to_vec_pretty(&record)?)?;
                    std::process::Command::new(crate::OPEN)
                        .arg(folder)
                        .spawn()?;
                    return Ok(json!(path));
                }
                if op == "diff" {
                    return git::diff(&t, root);
                }
                if op == "shot" {
                    let proof = if let Some(check) = d["check"].as_str() {
                        let found = t["deliveries"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .flat_map(|v| v["checks"].as_array().into_iter().flatten())
                            .find(|v| v["id"] == check)
                            .context("无对应验收记录")?;
                        &found["proof"]
                    } else {
                        &t["evidence"]
                    };
                    let name = required(proof, "screenshot")?;
                    ensure!(
                        name.ends_with(".png")
                            && name.len() == 16
                            && name.bytes().take(12).all(|c| c.is_ascii_hexdigit()),
                        "无效文件"
                    );
                    return Ok(json!(format!(
                        "data:image/png;base64,{}",
                        STANDARD.encode(fs::read(self.home.join("evidence").join(name))?)
                    )));
                }
                if op == "openFolder" || op == "openPreview" {
                    let target = if op == "openFolder" {
                        git::valid(&t)?.to_string()
                    } else {
                        self.previews
                            .lock()
                            .unwrap()
                            .get(key)
                            .context("预览已停止")?
                            .url
                            .clone()
                    };
                    std::process::Command::new(crate::OPEN)
                        .arg(target)
                        .spawn()?;
                    return Ok(V::Null);
                }
                if matches!(op, "launch" | "approve" | "preview" | "sync" | "submit") {
                    git::check_identity(&p)?;
                }
                ensure!(t["trashing"].is_null(), "任务正在停止并移入回收站");
                if matches!(op, "restore" | "purge") {
                    scoped(&t, &d)?;
                }
                if op == "chat" {
                    scoped(&t, &d)?;
                }
                if op == "expandTeam" {
                    let w = &t["workers"];
                    let note = required(&d, "body")?;
                    ensure!(
                        t["pid"] == d["pid"]
                            && t["team"] == true
                            && t["busy"] == "build"
                            && d["run"].is_string()
                            && d["run"] == t["job"]["run"]
                            && w["definition"]["jobs"]
                                .as_array()
                                .is_some_and(|v| v.len() < 8)
                            && w["closed"] != true
                            && w["published"] != true
                            && p["stopped"] != true
                            && t["deleted"].is_null(),
                        "当前分工已结束或已满"
                    );
                    ensure!(
                        note.chars().count() <= 2000 && t["expansion"]["id"] == w["handled"],
                        "增派请求过长或仍在处理中"
                    );
                    t["expansion"] = json!({"id":id(),"body":note});
                    log(&mut t, &format!("已请求负责人增派 · {note}"));
                    s["tasks"][i] = t;
                    self.commit(&mut data, s)?;
                    return Ok(json!(true));
                }
                if op == "chat" && t["job"]["op"] == "chat" && !field(&t, "busy").is_empty() {
                    sessions::enqueue(s, &p, &mut t, &d)?;
                    log(&mut t, "补充消息已排队");
                    s["tasks"][i] = t;
                    self.commit(&mut data, s)?;
                    return Ok(json!(true));
                }
                ensure!(field(&t, "busy").is_empty(), "任务正在运行");
                ensure!(
                    d["updated"].is_null() || d["updated"] == t["updated"],
                    "任务版本已更新，请重试"
                );
                ensure!(
                    p["stopped"] != true || matches!(op, "restore" | "purge" | "trash" | "archive"),
                    "项目已停止，请在总览启动"
                );
                ensure!(
                    t["deleted"].is_null() || matches!(op, "restore" | "purge" | "tags"),
                    "请先恢复任务"
                );
                if t["main"] == true {
                    ensure!(
                        matches!(
                            op,
                            "chat"
                                | "plan"
                                | "save"
                                | "refresh"
                                | "launch"
                                | "publishPlan"
                                | "rejectPlan"
                                | "archive"
                                | "resume"
                                | "discard"
                                | "rename"
                                | "deleteConversation"
                                | "decideNote"
                        ),
                        "请先确认提案"
                    );
                }
                if t["paused"] == true && !(op == "tags" && t["deleted"].is_number()) {
                    ensure!(
                        matches!(
                            op,
                            "resume"
                                | "discard"
                                | "answer"
                                | "recover"
                                | "trash"
                                | "restore"
                                | "purge"
                        ),
                        "请先继续或取消暂停的执行"
                    );
                }
                match op {
                    "tags" => {
                        scoped(&t, &d)?;
                        if t["deleted"].is_number() {
                            ensure!(t["pid"] == d["pid"], "项目不匹配");
                        }
                        ensure!(d["updated"] == t["updated"], "任务已更新，请刷新后重试");
                        let input = d["tags"].as_array().context("缺少标签")?;
                        ensure!(input.len() <= 12, "每项任务至多 12 个标签");
                        let mut tags = Vec::new();
                        for value in input {
                            let tag = value.as_str().context("无效标签")?.trim();
                            ensure!(
                                !tag.is_empty()
                                    && tag.chars().count() <= 32
                                    && !tag.chars().any(char::is_control),
                                "标签应为 1 至 32 个可见字符"
                            );
                            if !tags.contains(&tag) {
                                tags.push(tag);
                            }
                        }
                        t["tags"] = json!(tags);
                        log(&mut t, "已更新标签")
                    }
                    "decideNote" => {
                        ensure!(d["updated"] == t["updated"], "请核对最新记忆建议");
                        sessions::decide_note(s, &mut t, &d)?;
                        log(&mut t, "已处理记忆建议");
                    }
                    "deleteConversation" => {
                        scoped(&t, &d)?;
                        ensure!(
                            t["main"] == true
                                && d["confirm"] == key
                                && d["updated"] == t["updated"],
                            "请确认会话与版本"
                        );
                        sessions::check_delete(&s, &t)?;
                        s["tasks"].as_array_mut().unwrap().remove(i);
                        self.commit(&mut data, s)?;
                        return Ok(json!(true));
                    }
                    "restore" => {
                        ensure!(t["deleted"].is_number(), "记录尚未删除");
                        // Stopped work comes back paused; nothing restarts implicitly.
                        t["deleted"] = V::Null;
                        t["trashInfo"] = V::Null;
                        t["preview"] = V::Null;
                        // A new lifecycle: removal requests made before this point are spent.
                        t["life"] = json!(t["life"].as_u64().unwrap_or(0) + 1);
                        log(&mut t, "从回收站恢复");
                    }
                    "purge" => {
                        ensure!(
                            t["deleted"].is_number()
                                && d["confirm"] == t["id"]
                                && t["updated"] == d["updated"],
                            "请核对回收站记录"
                        );
                        let mut files = delivery::evidence_files(&t);
                        // Management records go; the conversation and accepted material stay.
                        if !s["retained"].is_array() {
                            s["retained"] = json!([]);
                        }
                        s["retained"].as_array_mut().unwrap().push(json!({
                            "id":t["id"],"pid":t["pid"],"title":t["title"],"origin":t["origin"],"purged":now(),
                            "chat":t["chat"],"pending":t["pending"],"references":t["references"],
                            "branch":t["ref"],"path":t["path"]
                        }));
                        s["tasks"].as_array_mut().unwrap().remove(i);
                        self.commit(&mut data, s)?;
                        for row in t["assignment"]["skills"].as_array().into_iter().flatten() {
                            crate::skills::release(&self.home, s, row);
                        }
                        for task in s["tasks"].as_array().unwrap() {
                            for name in delivery::evidence_files(task) {
                                files.remove(&name);
                            }
                        }
                        let folder = self.home.join("evidence");
                        if folder
                            .symlink_metadata()
                            .is_ok_and(|m| m.file_type().is_dir())
                        {
                            for name in files {
                                if let Err(e) = fs::remove_file(folder.join(name)) {
                                    if e.kind() != std::io::ErrorKind::NotFound {
                                        self.journal.event("evidence-cleanup", false, 0)
                                    }
                                }
                            }
                        }
                        return Ok(json!(true));
                    }
                    "rename" => {
                        let title = required(&d, "title")?;
                        ensure!(title.chars().count() <= 120, "标题过长");
                        t["title"] = json!(title);
                        log(&mut t, "更新名称");
                    }
                    "discard" => {
                        ensure!(t["paused"] == true, "没有暂停的执行");
                        t["paused"] = json!(false);
                        t["job"] = V::Null;
                        t["question"] = V::Null;
                        t["problem"] = V::Null;
                        log(&mut t, "取消本轮执行，保留已有改动");
                    }
                    "recover" => {
                        let kept = delivery::recover(root, &mut t)?;
                        if t["stage"] == "done" {
                            log(&mut t, "已核对目标提交，恢复交付记录");
                        } else if kept.is_empty() {
                            log(&mut t, "目标分支仍在原提交，已撤回本次交付写入的文件");
                        } else {
                            log(
                                &mut t,
                                &format!("目标分支仍在原提交，已撤回可安全还原的文件；以下路径在收尾期间有新编辑，已保留：{}", kept.join("、")),
                            );
                        }
                    }
                    "publishPlan" => {
                        ensure!(
                            t["main"] == true && d["updated"] == t["updated"],
                            "会话版本已更新"
                        );
                        sessions::publish(&mut t, &d)?;
                        log(&mut t, "已发布提案快照");
                    }
                    "rejectPlan" => {
                        ensure!(
                            t["main"] == true && required(&d, "proposal")? == field(&t, "proposal"),
                            "提案已过期"
                        );
                        t["proposal"] = V::Null;
                        t["plan"] = json!("");
                        log(&mut t, "已拒绝提案");
                    }
                    "launch" => {
                        ensure!(
                            t["main"] == true
                                && t["archived"] != true
                                && d["updated"] == t["updated"],
                            "会话已变化，请重新确认"
                        );
                        let snap = if t["proposal"].is_string() {
                            ensure!(d["proposal"] == t["proposal"], "请核对最新提案");
                            let saved = t["proposals"].as_array().unwrap().last().unwrap().clone();
                            for attr in ["title", "goal", "plan", "prototype", "command"] {
                                ensure!(
                                    field(&saved, attr) == field(&d, attr),
                                    "提案内容已调整，请重新发布"
                                );
                            }
                            ensure!(
                                saved["source"] == t["source"] && saved["branch"] == t["branch"],
                                "请重新发布当前基准的提案"
                            );
                            saved
                        } else {
                            ensure!(!d["proposal"].is_string(), "提案已失效");
                            sessions::proposal(&t, &d)?
                        };
                        let plan = required(&d, "plan")?;
                        let mut child = add_task(
                            &p,
                            &json!({"title":required(&d,"title")?,"goal":required(&d,"goal")?,"references":t["references"]}),
                        )?;
                        ensure!(
                            idx(&s["tasks"], field(&snap, "id")).is_err(),
                            "该提案已创建任务"
                        );
                        child["id"] = snap["id"].clone();
                        child["snapshot"] = snap;
                        child["branch"] = t["branch"].clone();
                        child["source"] = t["source"].clone();
                        child["memoryTracked"] = json!(true);
                        child["skillTracked"] = json!(true);
                        child["origin"] = t["id"].clone();
                        let prototype = field(&d, "prototype");
                        if !prototype.is_empty() {
                            crate::designs::validate(&t, prototype)?;
                            child["prototype"] = json!(prototype);
                        }
                        child["plan"] = json!(plan);
                        child["steps"] = resources::steps(plan);
                        child["chat"] = t["chat"].clone();
                        child["team"] = json!(d["team"] == true);
                        child["assignment"] = sessions::assignment(s, &p["id"], &d)?;
                        child["preset"] = json!(field(&d, "preset"));
                        if !field(&child, "preset").is_empty() {
                            idx(&s["presets"], field(&child, "preset"))?;
                        }
                        child["command"] = json!(field(&d, "command"));
                        if d["spec"] == true {
                            ensure!(child["snapshot"]["documents"].is_object(), "提案缺少验收项");
                        }
                        git::checkout(root, &mut child, &self.home)?;
                        if d["spec"] == true {
                            if let Err(e) = resources::spec(&mut child, false) {
                                child["problem"] =
                                    json!(format!("已保留独立工作区，请核对并重新写入规格 · {e}"));
                            }
                        }
                        t["proposal"] = V::Null;
                        t["scope"] = V::Null;
                        child["stage"] = json!("work");
                        log(&mut child, "Main 提案已确认，工作区已创建");
                        t["plan"] = json!("");
                        t["chat"].as_array_mut().unwrap().push(json!({"by":"Main","body":format!("已建立任务 · {}",field(&child,"title")),"task":child["id"]}));
                        log(&mut t, "已移交 TaskLead");
                        s["tasks"][i] = t;
                        s["tasks"].as_array_mut().unwrap().insert(0, child.clone());
                        self.commit(&mut data, s)?;
                        return Ok(child);
                    }
                    "changeGoal" => {
                        scoped(&t, &d)?;
                        ensure!(
                            matches!(field(&t, "stage"), "work" | "review"),
                            "仅支持修改执行中或待验收的任务"
                        );
                        let goal = required(&d, "goal")?;
                        let plan = required(&d, "plan")?;
                        let replacement = crate::designs::replacement(s, &t, &d)?;
                        let old = json!({"goal":t["goal"],"plan":t["plan"],"prototype":t["prototype"],"sha":t["sha"],"at":now()});
                        if let Some(source) = replacement {
                            t["prototype"] = source;
                        }
                        if !t["revisions"].is_array() {
                            t["revisions"] = json!([])
                        }
                        t["revisions"].as_array_mut().unwrap().push(old);
                        t["goal"] = json!(goal);
                        t["plan"] = json!(plan);
                        t["steps"] = resources::steps(plan);
                        t["stage"] = json!("work");
                        invalidate(&mut t);
                        log(&mut t, "目标已调整，重新检查清单并提交验收");
                    }
                    "archive" => {
                        ensure!(
                            d["updated"].is_null() || d["updated"] == t["updated"],
                            "请重新核对会话"
                        );
                        t["archived"] = json!(t["archived"] != true);
                        self.previews.lock().unwrap().remove(key);
                        t["preview"] = V::Null;
                        log(&mut t, "已切换归档状态");
                    }
                    "save" | "refresh" | "approve" => {
                        t["proposal"] = V::Null;
                        assertion(&t, "draft")?;
                        let plan = field(&d, "plan").to_string();
                        t["plan"] = json!(plan);
                        t["command"] = json!(field(&d, "command"));
                        if op == "refresh" {
                            t["branch"] = json!(git::branch(root)?);
                            t["source"] = json!(git::head(root)?);
                        }
                        if op == "approve" {
                            ensure!(!plan.is_empty(), "请先填写实施方案");
                            git::checkout(root, &mut t, &self.home)?;
                            t["steps"] = resources::steps(&plan);
                            t["stage"] = json!("work");
                            log(&mut t, "确认方案，创建独立工作区");
                        } else {
                            log(&mut t, "保存方案")
                        }
                    }
                    "step" => {
                        ensure!(
                            t["stage"] == "work" || t["stage"] == "review",
                            "当前不能修改清单"
                        );
                        let j = d["index"].as_u64().context("无效序号")? as usize;
                        ensure!(t["steps"][j].is_object(), "无效序号");
                        t["steps"][j]["done"] = json!(t["steps"][j]["done"] != true);
                        if t["stage"] == "review" && t["submission"].is_string() {
                            let version = t["submission"].clone();
                            let steps = t["steps"].clone();
                            if let Some(record) = t["deliveries"]
                                .as_array_mut()
                                .and_then(|r| r.last_mut())
                                .filter(|r| r["id"] == version)
                            {
                                record["steps"] = steps;
                            }
                        }
                        log(&mut t, "更新验收清单")
                    }
                    "writeSpec" | "readSpec" => {
                        assertion(&t, "work")?;
                        resources::spec(&mut t, op == "readSpec")?;
                        log(
                            &mut t,
                            if op == "readSpec" {
                                "从 tasks.md 导入清单"
                            } else {
                                "已在工作区写入 OpenSpec 变更"
                            },
                        )
                    }
                    "submit" => {
                        assertion(&t, "work")?;
                        t["command"] = json!(field(&d, "command"));
                        snapshot(&mut t)?
                    }
                    "sync" | "revise" => {
                        assertion(&t, "review")?;
                        if op == "sync" {
                            t["base"] = json!(git::sync(root, &t)?);
                            log(&mut t, "已同步目标分支")
                        } else {
                            let body = required(&d, "body")?;
                            t["chat"]
                                .as_array_mut()
                                .unwrap()
                                .push(json!({"by":"我","body":body}));
                            log(&mut t, &format!("退回修改 · {body}"))
                        }
                        delivery::observe(&mut t, op, true, field(&d, "body"));
                        invalidate(&mut t);
                        t["stage"] = json!("work");
                    }
                    "preview" => {
                        ensure!(
                            matches!(field(&t, "stage"), "work" | "review" | "done"),
                            "请先创建工作区"
                        );
                        let cmd = required(&d, "cmd")?;
                        let port = d["port"].as_u64().unwrap_or(0);
                        ensure!(port <= 65535, "端口越界");
                        self.previews.lock().unwrap().remove(key);
                        let pr = preview::start(git::valid(&t)?, cmd, port as u16)?;
                        t["preview"] = json!({"url":pr.url,"nonce":pr.nonce});
                        t["previewCmd"] = json!(cmd);
                        t["port"] = json!(port);
                        t["browserPass"] = V::Null;
                        self.previews.lock().unwrap().insert(key.to_string(), pr);
                        log(&mut t, "启动本机预览")
                    }
                    "stopPreview" => {
                        self.previews.lock().unwrap().remove(key);
                        t["preview"] = V::Null;
                        log(&mut t, "停止预览")
                    }
                    "merge" => {
                        assertion(&t, "review")?;
                        git::check_identity(&p)?;
                        ensure!(
                            field(&t, "review").trim().is_empty()
                                || field(&t, "review").trim_end().lines().last()
                                    == Some("VERDICT: PASS"),
                            "独立审查未通过，请修复或重新审查"
                        );
                        ensure!(
                            t["steps"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .all(|x| x["done"] == true),
                            "有未完成的验收项"
                        );
                        ensure!(
                            field(&t, "command").is_empty() || t["passed"] == t["sha"],
                            "此版本尚未通过测试"
                        );
                        if t["browserRequired"] == true {
                            let mut procs = self.previews.lock().unwrap();
                            let pr = procs.get_mut(key).context("请重新启动预览并验收")?;
                            ensure!(
                                t["browserPass"] == t["sha"]
                                    && t["browserNonce"] == pr.nonce
                                    && pr.tree.child.try_wait()?.is_none(),
                                "预览变更或验收未通过"
                            );
                        }
                        ensure!(required(&d, "sha")? == field(&t, "sha"), "请核对候选版本");
                        ensure!(
                            d["submission"] == t["submission"],
                            "送审版本已更新，旧的批准不能用于当前候选"
                        );
                        let _lock = self.publishing.lock().unwrap();
                        let (merge, paths) = git::prepare(root, &t, field(&d, "sha"))?;
                        t["publishing"] = t["sha"].clone();
                        t["mergeCommit"] = json!(merge);
                        t["mergeTitle"] = json!(git::conventional(&t));
                        s["tasks"][i] = t.clone();
                        // The intent is durable before the irreversible merge is attempted.
                        self.commit(&mut data, s)?;
                        if let Err(error) = git::integrate(root, &t, &merge, &paths) {
                            if git::head(root).ok().as_deref() == Some(field(&t, "base")) {
                                t["publishing"] = V::Null;
                                t["mergeCommit"] = V::Null;
                                s["tasks"][i] = t;
                                self.commit(&mut data, s)?;
                            }
                            return Err(error);
                        }
                        t["publishing"] = V::Null;
                        t["merged"] = json!(merge);
                        t["stage"] = json!("done");
                        t["problem"] = json!("");
                        let title = field(&t, "mergeTitle").to_string();
                        delivery::observe(&mut t, "merge", true, &title);
                        log(&mut t, &format!("已合入目标分支 · {title}"))
                    }
                    "plan" | "chat" | "build" | "repair" | "check" | "review" | "browser"
                    | "ship" | "pipeline" | "deliver" | "recheck" | "resume" | "answer" => {
                        ensure!(self.jobs.lock().unwrap().len() < 64, "等待队列已满");
                        let continuation = matches!(op, "resume" | "answer");
                        match op {
                            "resume" | "answer" => {
                                workflow::validate_resume(&t)?;
                                if !field(&t, "question").is_empty() {
                                    ensure!(op == "answer", "请先回答待确认问题");
                                    let body = required(&d, "body")?;
                                    t["chat"]
                                        .as_array_mut()
                                        .unwrap()
                                        .push(json!({"by":"我","body":body}));
                                    t["question"] = V::Null;
                                } else {
                                    ensure!(op == "resume", "问题已处理");
                                }
                                if t["stage"] == "review" {
                                    git::verified(&t)?;
                                }
                                if t["stage"] == "work" {
                                    git::valid(&t)?;
                                }
                            }
                            "plan" => {
                                ensure!(t["archived"] != true, "请先还原会话");
                                if d["scope"].is_string() {
                                    ensure!(
                                        t["main"] == true
                                            && t["scope"] == d["scope"]
                                            && d["updated"] == t["updated"],
                                        "范围已变更，请重新核对"
                                    );
                                }
                                if d["explore"] == true {
                                    ensure!(t["main"] == true, "仅 Main 可探索范围");
                                }
                                t["scope"] = V::Null;
                                t["proposal"] = V::Null;
                                assertion(&t, "draft")?;
                                t["source"] = json!(git::head(root)?);
                                t["branch"] = json!(git::branch(root)?);
                                t["plan"] = json!(field(&d, "plan"));
                                t["command"] = json!(field(&d, "command"));
                            }
                            "chat" => {
                                t["scope"] = V::Null;
                                t["proposal"] = V::Null;
                                sessions::enqueue(s, &p, &mut t, &d)?;
                                sessions::consume(&mut t);
                            }
                            "repair" => {
                                assertion(&t, "review")?;
                                ensure!(
                                    required(&d, "sha")? == field(&t, "sha"),
                                    "候选提交已更新，请重新检查"
                                );
                                git::verified(&t)?;
                                let note = required(&d, "body")?;
                                ensure!(note.chars().count() <= 12000, "修复指令超过 12000 字");
                                delivery::observe(&mut t, "repair", true, note);
                                invalidate(&mut t);
                                t["stage"] = json!("work");
                                log(&mut t, "根据已确认的意见修复，完成后重新验证");
                            }
                            "build" | "pipeline" | "ship" => {
                                if op == "ship" {
                                    ensure!(
                                        d["authorize"] == true
                                            && d["updated"] == t["updated"]
                                            && d["nonWeb"] == true
                                            && t["browserRequired"] != true,
                                        "请明确授权当前目标的非网页交付"
                                    );
                                    required(&d, "command")?;
                                    ensure!(
                                        t["steps"].as_array().is_some_and(|a| !a.is_empty()),
                                        "全自动交付需要明确清单"
                                    );
                                    git::clean(git::valid(&t)?)?;
                                    ensure!(
                                        git::head(git::valid(&t)?)? == t["base"],
                                        "自动交付仅适用于未改动的工作区"
                                    );
                                }
                                assertion(&t, "work")?;
                                git::valid(&t)?;
                                t["team"] = json!(d["team"] == true);
                                t["command"] = json!(field(&d, "command"));
                            }
                            "recheck" => {
                                assertion(&t, "done")?;
                                if t["browserRequired"] == true {
                                    ensure!(
                                        d["confirmWeb"] == true && d["sha"] == t["sha"],
                                        "请确认在目标分支重放页面验收"
                                    );
                                    required(&t["verifiedPreview"], "cmd")?;
                                } else {
                                    required(&t, "command")?;
                                }
                                t["targetEvidence"] = V::Null;
                                t["integratedPass"] = V::Null;
                            }
                            _ => {
                                assertion(&t, "review")?;
                                git::verified(&t)?;
                                if op == "check" {
                                    required(&t, "command")?;
                                    t["passed"] = V::Null;
                                }
                                if op == "deliver" {
                                    ensure!(
                                        d["sha"] == t["sha"] && !field(&t, "command").is_empty(),
                                        "需指定当前版本并配置测试命令"
                                    );
                                    ensure!(
                                        d["submission"] == t["submission"],
                                        "送审版本已更新，旧的授权不能用于当前候选"
                                    );
                                    ensure!(
                                        t["steps"]
                                            .as_array()
                                            .unwrap()
                                            .iter()
                                            .all(|x| x["done"] == true),
                                        "请先核对清单"
                                    );
                                    if t["browserRequired"] == true {
                                        ensure!(
                                            d["confirmWeb"] == true,
                                            "请确认合并后再次运行预览及页面验收"
                                        );
                                        required(&t["preview"], "url")?;
                                    }
                                    t["passed"] = V::Null;
                                    t["review"] = V::Null;
                                    t["isolatedPass"] = V::Null;
                                }
                                if op == "browser" {
                                    required(&t["preview"], "url")?;
                                    t["browserRequired"] = json!(true);
                                    t["browserPass"] = V::Null;
                                    t["browserSteps"] = d["steps"].clone();
                                }
                            }
                        }
                        t["problem"] = json!("");
                        t["paused"] = json!(false);
                        if !continuation {
                            if matches!(op, "pipeline" | "build" | "repair" | "ship") {
                                t["workers"] = V::Null;
                                t["expansion"] = V::Null;
                            }

                            t["next"] = json!(workflow::phases(op, &t)[0]);
                            t["job"] = json!({"run":id(),"op":op,"body":field(&d,"body"),"sha":d["sha"],"explore":d["explore"]==true,"scope":d["scope"],"prototype":field(&d,"prototype")});
                        }
                        if t["job"]["op"] == "chat" {
                            t["job"]["vision"] = json!(models::chat_vision(s, &t)?);
                        }
                        t["activeSkillIds"] = crate::skills::active_ids(s, &p, &t);
                        t["busy"] = json!("queued");
                        log(&mut t, &format!("开始 · {}", name(op)));
                        s["tasks"][i] = t.clone();
                        // Register the job before the state says "queued" so a stop request
                        // always finds it; withdraw it again if the state cannot be saved.
                        let stop = Cancel::default();
                        self.jobs
                            .lock()
                            .unwrap()
                            .insert(key.to_string(), stop.clone());
                        if let Err(e) = self.commit(&mut data, s) {
                            self.jobs.lock().unwrap().remove(key);
                            self.finished.notify_all();
                            return Err(e);
                        }
                        let app = self.clone();
                        let links = s["tasks"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .filter(|row| {
                                row["origin"] == t["id"]
                                    && row["deleted"].is_null()
                                    && row["pid"] == t["pid"]
                            })
                            .take(20)
                            .map(|row| {
                                json!({
                                    "id":row["id"],"title":row["title"],"status":row["stage"],
                                    "commit":row["sha"],"pending":row["question"],"busy":row["busy"]
                                })
                            })
                            .collect::<Vec<_>>();
                        let roles = models::task_roles(s, &t);
                        let skills = t["assignment"].get("skills").unwrap_or(&s["skills"]);
                        let catalog = if p["tools"] == true
                            && t["main"] == true
                            && t["job"]["op"] == "chat"
                        {
                            crate::sessions::catalog(s, &p)
                        } else {
                            V::Null
                        };
                        let effort = if t["main"] == true {
                            &p["mainThinking"]
                        } else {
                            &p["leadThinking"]
                        };
                        let settings = json!({"thinking":effort,"catalog":catalog,"links":links,"profiles":s["profiles"],"roles":roles,"skills":skills,"memory":s["memory"],"notes":s["notes"],"context":s["context"]});
                        let request = t["job"].clone();
                        self.scheduler.enqueue(key);
                        let initial = t.clone();
                        thread::spawn(move || {
                            let mut turn = Some(initial);
                            while let Some(input) = turn.take() {
                                turn = app.run(&settings, &p, input, request.clone(), stop.clone());
                            }
                        });
                        return Ok(t);
                    }
                    _ => bail!("未知操作"),
                }
                s["tasks"][i] = t.clone();
                t
            }
        };
        if let Err(e) = self.commit(&mut data, s) {
            if op == "preview" {
                // The process started for an unsaved preview must not outlive the failure.
                self.previews.lock().unwrap().remove(key);
            }
            return Err(e);
        }
        Ok(response)
    }

    fn run(&self, s: &V, p: &V, mut t: V, d: V, stop: Cancel) -> Option<V> {
        let run_start = std::time::Instant::now();
        let key = field(&t, "id").to_string();
        let save_progress = |task: &V, message: &str, output: Option<(&str, &str)>| -> Result<()> {
            let mut guard = self.state.lock().unwrap();
            if let Ok(i) = idx(&guard["tasks"], &key) {
                let old = guard["tasks"][i]["events"].clone();
                let mut current = task.clone();
                current["events"] = old;
                current["memoryLog"] = guard["tasks"][i]["memoryLog"].clone();
                current["skillLog"] = guard["tasks"][i]["skillLog"].clone();
                current["skillTruncated"] = guard["tasks"][i]["skillTruncated"].clone();
                current["memoryTruncated"] = guard["tasks"][i]["memoryTruncated"].clone();
                current["modelActivity"] = guard["tasks"][i]["modelActivity"].clone();
                current["pending"] = guard["tasks"][i]["pending"].clone();
                current["updated"] = guard["tasks"][i]["updated"].clone();
                current["partial"] = V::Null;
                current["expansion"] = guard["tasks"][i]["expansion"].clone();
                current["workers"] = guard["tasks"][i]["workers"].clone();
                current["trashing"] = guard["tasks"][i]["trashing"].clone();
                current["elapsed"] = guard["tasks"][i]["elapsed"].clone();
                current["runningSince"] = guard["tasks"][i]["runningSince"].clone();
                tick(&mut current);
                if guard["projects"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["id"] == current["pid"] && p["stopped"] == true)
                {
                    current["preview"] = V::Null;
                }
                // HTTP bodies have already been merged by attempt. Keep the phase receipt
                // separate, without copying the response or exposing structured tool data.
                if let Some((role, text)) = output {
                    if models::bound(s, role).is_ok_and(models::cli) {
                        log(&mut current, message);
                        let event = current["events"]
                            .as_array_mut()
                            .unwrap()
                            .last_mut()
                            .unwrap();
                        event["actorId"] =
                            json!(format!("{}:{}", field(&task["job"], "run"), role));
                        event["publicChars"] = json!(text.chars().count());
                        event["truncated"] = json!(message.chars().nth(28000).is_some());
                        event["outputKind"] = json!("public");
                    } else {
                        log(&mut current, message.lines().next().unwrap_or_default());
                    }
                } else {
                    log(&mut current, message);
                }
                let previous = std::mem::replace(&mut guard["tasks"][i], current);
                if let Err(e) = self.save(&guard) {
                    guard["tasks"][i] = previous;
                    return Err(e.context("无法保存执行进度"));
                }
            } else {
                bail!("未找到运行任务");
            }
            Ok(())
        };
        let update = |task: &V, message: &str| save_progress(task, message, None);
        let report = |message: String| {
            let mut guard = self.state.lock().unwrap();
            if let Ok(i) = idx(&guard["tasks"], &key) {
                if let Some(partial) = message.strip_prefix("\u{1e}stream:") {
                    if d["op"] == "chat" || d["op"] == "plan" {
                        guard["tasks"][i]["partial"] = json!(partial);
                    }
                    return;
                }
                log(&mut guard["tasks"][i], &message);
                let _ = self.save(&guard);
            }
        };
        let result = (|| -> Result<()> {
            let operation = field(&d, "op");
            let _slot = self.scheduler.enter(&key, &stop)?;
            {
                // The clock starts once the run holds a slot; queueing is not counted.
                let mut state = self.state.lock().unwrap();
                if let Ok(i) = idx(&state["tasks"], &key) {
                    let row = &mut state["tasks"][i];
                    if row["elapsed"].is_null() {
                        row["elapsed"] = json!(0);
                    }
                    row["runningSince"] = json!(now());
                    let _ = self.save(&state);
                }
            }
            git::check_identity(&p)?;
            let phases = workflow::phases(operation, &t);
            let offset = phases
                .iter()
                .position(|phase| *phase == field(&t, "next"))
                .context("阶段信息不完整")?;
            for (index, phase) in phases.iter().copied().enumerate().skip(offset) {
                let next = phases.get(index + 1).copied().unwrap_or("");
                let start = std::time::Instant::now();
                process::alive(&stop)?;
                t["busy"] = json!(phase);
                if phase == "submit" {
                    snapshot(&mut t)?;
                    t["next"] = json!(next);
                    update(&t, "已创建候选提交")?;
                    continue;
                }
                let cwd = if t["path"].is_string() {
                    git::valid(&t)?
                } else {
                    field(&p, "root")
                }
                .to_string();
                if matches!(phase, "chat" | "plan" | "review" | "build") {
                    // Settings accepted when this run started apply to the whole run.
                    let policy = crate::history::policy(s, models::bound(s, phase)?);
                    if let Some(stats) = crate::history::prepare_with(&mut t, policy)? {
                        update(
                            &t,
                            &format!(
                                "已在本地压缩早期上下文 · {} 条记录，保留 {} 条摘录",
                                stats["covered"], stats["kept"]
                            ),
                        )?;
                    }
                }
                let refs = sessions::images(&t);
                let session = models::Session {
                    home: &self.home,
                    cwd: &cwd,
                    stop: &stop,
                    report: &report,
                    actor: phase,
                    settings: s,
                    skill_scope: None,
                    delegated: &[],
                    skill_store: &|rows| {
                        if rows.is_empty() {
                            return;
                        }
                        let mut state = self.state.lock().unwrap();
                        if let Ok(i) = idx(&state["tasks"], &key) {
                            crate::skills::record(&mut state["tasks"][i], rows);
                        }
                    },
                    memory: Some(&crate::memory::Usage {
                        pid: field(&p, "id"),
                        notes: &s["notes"],
                        store: &|mut rows| {
                            let mut state = self.state.lock().unwrap();
                            if let Ok(i) = idx(&state["tasks"], &key) {
                                let task = &mut state["tasks"][i];
                                for r in &mut rows {
                                    r["run"] = task["job"]["run"].clone();
                                }
                                crate::memory::record(task, rows);
                            }
                        },
                    }),
                    native: false,
                    trace: &|row| {
                        let mut state = self.state.lock().unwrap();
                        if let Ok(i) = idx(&state["tasks"], &key) {
                            let transient = row["outputKind"].is_string();
                            crate::monitor::store(&mut state["tasks"][i], row);
                            if transient {
                                return;
                            }
                            let _ = self.save(&state);
                        }
                    },
                    allow_continue: &|| {
                        if phase != "chat" {
                            return false;
                        }
                        let state = self.state.lock().unwrap();
                        idx(&state["tasks"], &key).is_ok_and(|i| {
                            state["tasks"][i]["pending"]
                                .as_array()
                                .is_none_or(Vec::is_empty)
                        })
                    },
                    expansion: &|handled, close| {
                        // Checking for new instructions and closing the queue are atomic.
                        let mut state = self.state.lock().unwrap();
                        let i = idx(&state["tasks"], &key)?;
                        let live = &mut state["tasks"][i];
                        if live["expansion"]["id"] != *handled {
                            return Ok(live["expansion"].clone());
                        }
                        if close {
                            live["workers"]["closed"] = json!(true);
                        }
                        Ok(V::Null)
                    },
                    record: &|checkpoint| {
                        let mut state = self.state.lock().unwrap();
                        let i = idx(&state["tasks"], &key)?;
                        let prev = std::mem::replace(
                            &mut state["tasks"][i]["workers"],
                            checkpoint.clone(),
                        );
                        if let Err(e) = self.save(&state) {
                            state["tasks"][i]["workers"] = prev;
                            return Err(e);
                        }
                        Ok(())
                    },
                    refs: &refs,
                };
                let (text, cost) = match phase {
                    "isolate" => {
                        ensure!(
                            field(&t, "review").lines().last() == Some("VERDICT: PASS"),
                            "审查未明确放行，已保留候选版本"
                        );
                        update(&t, "独立检出候选版本，复测交付内容")?;
                        delivery::isolate(&self.home, field(&p, "root"), &t, &stop, &report)?;
                        t["isolatedPass"] = t["sha"].clone();
                        ("隔离复测通过".to_owned(), 0)
                    }
                    "integrate" => {
                        ensure!(t["isolatedPass"] == t["sha"], "缺少隔离复测记录");
                        ensure!(
                            t["passed"] == t["sha"]
                                && field(&t, "review").lines().last() == Some("VERDICT: PASS"),
                            "审查未明确放行，已保留候选版本供人工核对"
                        );
                        if t["browserRequired"] == true {
                            let mut procs = self.previews.lock().unwrap();
                            let pr = procs.get_mut(&key).context("预览已停止")?;
                            ensure!(
                                t["browserPass"] == t["sha"]
                                    && t["browserNonce"] == pr.nonce
                                    && pr.tree.child.try_wait()?.is_none(),
                                "需要重新验收页面"
                            );
                        }
                        {
                            // Waiting for review or checks never holds the integration lock.
                            let _lock = self.publishing.lock().unwrap();
                            process::alive(&stop)?;
                            let root = field(&p, "root");
                            let wanted = if operation == "ship" {
                                field(&t, "sha").to_string()
                            } else {
                                field(&d, "sha").to_string()
                            };
                            let (merge, paths) = git::prepare(root, &t, &wanted)?;
                            t["publishing"] = t["sha"].clone();
                            t["mergeCommit"] = json!(merge);
                            t["mergeTitle"] = json!(git::conventional(&t));
                            update(&t, "准备合入目标分支")?;
                            if let Err(error) = git::integrate(root, &t, &merge, &paths) {
                                if git::head(root).ok().as_deref() == Some(field(&t, "base")) {
                                    t["publishing"] = V::Null;
                                    t["mergeCommit"] = V::Null;
                                }
                                return Err(error);
                            }
                            t["merged"] = json!(merge);
                        }
                        t["publishing"] = V::Null;
                        t["stage"] = json!("done");
                        ("已合并，准备在目标仓库复测".to_string(), 0)
                    }
                    "recheck" => {
                        let root = field(&p, "root");
                        // Recheck exactly the merged commit, in the task's own worktree, so
                        // unrelated local work in the user's checkout cannot affect the result.
                        let merged = t["merged"].as_str().unwrap_or(field(&t, "sha")).to_string();
                        ensure!(
                            git::branch(root)? == field(&t, "branch")
                                && git::git(
                                    root,
                                    &["merge-base", "--is-ancestor", &merged, "HEAD"]
                                )
                                .is_ok(),
                            "目标分支已不包含本次合入的提交"
                        );
                        git::follow(&t, &merged)?;
                        let root = git::valid(&t)?.to_string();
                        let root = root.as_str();
                        let verify = || -> Result<()> {
                            ensure!(git::head(root)? == merged, "任务工作区版本已改变");
                            git::clean(root)
                        };
                        verify()?;
                        let mut result = if field(&t, "command").is_empty() {
                            (String::new(), 0)
                        } else {
                            process::execute(
                                &mut process::shell(root, field(&t, "command")),
                                None,
                                &stop,
                                &report,
                            )?
                        };
                        verify()?;
                        if t["browserRequired"] == true {
                            let port = t["verifiedPreview"]["port"].as_u64().unwrap_or(0);
                            ensure!(port <= 65535, "预览端口无效");
                            self.previews.lock().unwrap().remove(&key);
                            let mut pr = preview::start(
                                root,
                                required(&t["verifiedPreview"], "cmd")?,
                                port as u16,
                            )?;
                            let mut proof =
                                preview::check(&pr.url, &t["browserSteps"], &stop, &self.home)?;
                            ensure!(pr.tree.child.try_wait()?.is_none(), "合并后的预览已退出");
                            drop(pr);
                            verify()?;
                            proof["sha"] = t["sha"].clone();
                            proof["merged"] = json!(merged);
                            t["targetEvidence"] = proof;
                            t["preview"] = V::Null;
                            result.0.push_str("\n目标分支页面已复验");
                        }
                        t["integratedPass"] = t["sha"].clone();
                        t["recheckedAt"] = json!(merged);
                        result
                    }
                    "check" => {
                        git::verified(&t)?;
                        update(&t, "开始执行测试")?;
                        let result = process::execute(
                            &mut process::shell(&cwd, field(&t, "command")),
                            None,
                            &stop,
                            &report,
                        )?;
                        git::verified(&t)?;
                        t["passed"] = t["sha"].clone();
                        result
                    }
                    "browser" => {
                        let mut proof = preview::check(
                            field(&t["preview"], "url"),
                            &t["browserSteps"],
                            &stop,
                            &self.home,
                        )?;
                        git::verified(&t)?;
                        let mut procs = self.previews.lock().unwrap();
                        let pr = procs.get_mut(&key).context("预览已停止")?;
                        ensure!(
                            pr.tree.child.try_wait()?.is_none()
                                && t["preview"]["nonce"] == pr.nonce,
                            "预览已切换"
                        );
                        t["browserPass"] = t["sha"].clone();
                        t["browserNonce"] = json!(pr.nonce);
                        proof["sha"] = t["sha"].clone();
                        t["verifiedPreview"] = json!({"cmd":t["previewCmd"],"port":t["port"]});
                        t["evidence"] = proof;
                        ("所有浏览器步骤通过，已保存截图".into(), 0)
                    }
                    _ => {
                        if phase == "review" {
                            t["review"] = V::Null;
                        }
                        let model = models::bound(s, phase)?;
                        update(
                            &t,
                            &format!(
                                "{} · {}",
                                name(phase),
                                if model.is_null() {
                                    "Codex CLI"
                                } else {
                                    field(model, "name")
                                }
                            ),
                        )?;
                        let result = agents::run(
                            &session,
                            &s,
                            &t,
                            &p,
                            phase,
                            if phase == "build" {
                                field(&d, "body")
                            } else if phase == "review" && operation == "ship" {
                                r#"仅在每项均有代码证据时允许交付。按验收清单逐项给出证据，行首按顺序写 1. 、2. 等编号。证据不足或有缺陷时最后一行写 VERDICT: FAIL，全部通过时倒数第二行写 COMMIT: 加一条 Conventional Commits 格式的交付标题，最后一行写 VERDICT: PASS。"#
                            } else if phase == "review" && operation == "deliver" {
                                "请独立核对差异，任何问题或无法确认时以 VERDICT: FAIL 结束，仅确实通过时最后一行必须单独写 VERDICT: PASS。通过时倒数第二行写 COMMIT: 加一条 Conventional Commits 格式的交付标题。"
                            } else {
                                ""
                            },
                        )?;
                        process::alive(&stop)?;
                        match phase {
                            "plan" if d["explore"] == true => {
                                let key = id();
                                t["chat"].as_array_mut().unwrap().push(json!({"id":key,"by":"Main","body":result.0,"scope":true,"at":now()}));
                                t["scope"] = json!(key);
                                t["plan"] = json!("");
                            }
                            "plan" if d["scope"].is_string() => {
                                t["plan"] = json!(result.0);
                                let data = json!({"title":t["title"],"goal":t["goal"],"plan":result.0,"prototype":d["prototype"],"command":t["command"]});
                                sessions::publish(&mut t, &data)?;
                            }
                            "plan" => t["plan"] = json!(result.0),
                            "chat" => sessions::reply(&mut t, &result.0),
                            "review" => {
                                git::verified(&t)?;
                                t["review"] = json!(result.0);
                                if operation == "ship" {
                                    delivery::verify_rubric(&mut t)?;
                                }
                            }
                            _ => {}
                        }
                        result
                    }
                };
                if matches!(
                    phase,
                    "check" | "review" | "isolate" | "integrate" | "browser" | "recheck"
                ) {
                    let passed = phase != "review"
                        || text.trim_end().lines().last() == Some("VERDICT: PASS");
                    delivery::observe(&mut t, phase, passed, &text);
                }
                t["next"] = json!(next);
                if cost > 0 {
                    if !t["usage"].is_array() {
                        t["usage"] = json!([]);
                    }
                    let profile = models::profile(&s, phase);
                    t["usage"].as_array_mut().unwrap().push(json!({"at":now(),"phase":phase,"model":field(profile,"model"),"tokens":cost}));
                }
                t["tokens"] = json!(t["tokens"].as_u64().unwrap_or(0) + cost);
                let usage = if cost > 0 {
                    format!(" · {cost} tokens")
                } else {
                    String::new()
                };
                save_progress(
                    &t,
                    &format!(
                        "{}完成 · {:.1} 秒{usage}\n{}",
                        name(phase),
                        start.elapsed().as_secs_f32(),
                        if phase == "build" && !models::bound(s, phase).is_ok_and(models::cli) {
                            ""
                        } else {
                            &text
                        }
                    ),
                    matches!(phase, "chat" | "plan" | "review").then_some((phase, text.as_str())),
                )?;
            }
            Ok(())
        })();
        if let Err(err) = &result {
            let phase = field(&t, "busy").to_owned();
            if matches!(
                phase.as_str(),
                "check" | "review" | "isolate" | "integrate" | "browser" | "recheck"
            ) {
                let mut detail = format!("{err:#}");
                if phase == "review" {
                    let raw = field(&t, "review");
                    if !raw.is_empty() {
                        detail.push_str(&format!("\n{raw}"))
                    }
                    if raw.is_empty() || raw.trim_end().ends_with("VERDICT: PASS") {
                        t["review"] = json!(format!("{detail}\nVERDICT: FAIL"))
                    }
                }
                // A recheck that could not even start is a blocked sync, not a failed recheck.
                let kind = if phase == "recheck" && detail.contains("同步受阻") {
                    "recheckBlocked"
                } else {
                    phase.as_str()
                };
                delivery::observe(&mut t, kind, false, &detail);
            }
        }
        t["busy"] = json!("");
        #[cfg(test)]
        if stop.load(Ordering::Relaxed) {
            drop(
                self.settlement_gate
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()),
            );
        }
        let mut state = self.state.lock().unwrap();
        let mut jobs = self.jobs.lock().unwrap();
        let i = idx(&state["tasks"], &key).expect("running record must exist");
        let live = &mut state["tasks"][i];
        for attr in [
            "events",
            "workers",
            "expansion",
            "updated",
            "pending",
            "memoryLog",
            "skillLog",
            "skillTruncated",
            "memoryTruncated",
            "modelActivity",
            "trashing",
            "elapsed",
            "runningSince",
        ] {
            t[attr] = live[attr].take();
        }
        tick(&mut t);
        t["runningSince"] = V::Null;
        if result
            .as_ref()
            .is_err_and(|e| e.to_string().contains("repeated"))
            && live["partial"].is_string()
        {
            log(
                &mut t,
                &format!(
                    "重复输出已停止，未执行该回复中的指令\n{}",
                    field(live, "partial")
                ),
            );
        }
        t["partial"] = V::Null;
        let follow = result.is_ok()
            && d["op"] == "chat"
            && process::alive(&stop).is_ok()
            && t["pending"].as_array().is_some_and(|v| !v.is_empty());
        if p["id"] == t["pid"]
            && state["projects"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["id"] == p["id"] && r["stopped"] == true)
        {
            t["preview"] = V::Null;
        }
        if t["preview"].is_object() && !self.previews.lock().unwrap().contains_key(&key) {
            t["preview"] = V::Null;
        }
        if follow {
            sessions::consume(&mut t);
            t["next"] = json!("chat");
            t["busy"] = json!("queued");
            log(&mut t, "继续处理补充消息");
            state["tasks"][i] = t.clone();
            if self.save(&state).is_ok() {
                self.scheduler.enqueue(&key);
                return Some(t);
            }
            t["busy"] = json!("");
            t["problem"] = json!("无法保存后续消息，执行已停止");
        }
        jobs.remove(&key);
        self.finished.notify_all();
        let paused = self.pauses.lock().unwrap().remove(&key);
        self.journal.event(
            "run-finished",
            result.is_ok(),
            run_start.elapsed().as_millis(),
        );
        let message = if let Err(err) = result {
            if let Some(decision) = err.downcast_ref::<workflow::Decision>() {
                t["question"] = json!(decision.0);
                t["chat"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"by":"TaskLead","body":decision.0}));
                t["paused"] = json!(true);
            } else if paused {
                t["paused"] = json!(true);
            }
            let msg = format!("{err:#}");
            t["problem"] = json!(msg);
            format!("执行中断 · {msg}")
        } else {
            "本轮执行结束".to_string()
        };
        if t["paused"] != true {
            t["job"] = V::Null;
        } else {
            t["problem"] = V::Null;
        }
        let suspended = t["paused"] == true;
        log(
            &mut t,
            if suspended {
                "执行已暂停，等待确认"
            } else {
                &message
            },
        );
        if t["trashing"].is_object() {
            retire(&mut t);
        }
        state["tasks"][i] = t;
        if let Err(error) = self.save(&state) {
            state["tasks"][i]["problem"] = json!(format!("未保存最新进度 · {error}"));
        }
        None
    }

    /// Whether any managed run of the project is still winding down.
    fn settling(&self, s: &V, pid: &str) -> bool {
        let jobs = self.jobs.lock().unwrap();
        s["tasks"].as_array().unwrap().iter().any(|t| {
            t["pid"] == pid && (jobs.contains_key(field(t, "id")) || !field(t, "busy").is_empty())
        })
    }
    /// Saves the stop first, then cancels the project's queue, model calls, Workers, commands
    /// and previews. The project reads "stopping" until every one of them has settled; other
    /// projects are untouched. Repeating the request only waits again.
    fn stop_project(self: &Arc<Self>, d: &V) -> Result<V> {
        let pid = required(d, "pid")?.to_string();
        let wait = Duration::from_millis(d["wait"].as_u64().unwrap_or(20000).min(60000));
        let keys: Vec<String> = {
            let mut s = self.state.lock().unwrap();
            let i = idx(&s["projects"], &pid)?;
            let mut work = s.clone();
            work["projects"][i]["stopped"] = json!(true);
            let mut keys = vec![];
            for t in work["tasks"].as_array_mut().unwrap() {
                if t["pid"] == pid.as_str() {
                    t["preview"] = V::Null;
                    keys.push(field(t, "id").to_string());
                }
            }
            self.commit(&mut s, &work)?;
            let jobs = self.jobs.lock().unwrap();
            let mut pauses = self.pauses.lock().unwrap();
            let mut previews = self.previews.lock().unwrap();
            for key in &keys {
                if let Some(stop) = jobs.get(key) {
                    pauses.insert(key.clone());
                    stop.store(true, Ordering::Relaxed);
                }
                previews.remove(key);
            }
            keys
        };
        self.journal.event("project-stop", true, 0);
        let deadline = Instant::now() + wait;
        let mut jobs = self.jobs.lock().unwrap();
        while keys.iter().any(|k| jobs.contains_key(k)) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            jobs = self.finished.wait_timeout(jobs, left).unwrap().0;
        }
        drop(jobs);
        let s = self.state.lock().unwrap();
        Ok(json!({"pid":pid,"stopped":true,"stopping":self.settling(&s, &pid)}))
    }
    /// Records the stop intent first, cancels every running part of the task, and only
    /// marks it deleted after the run has settled. Unknown outcomes are queried by ID.
    fn trash(self: &Arc<Self>, key: &str, d: &V) -> Result<V> {
        let wait = Duration::from_millis(d["wait"].as_u64().unwrap_or(20000).min(60000));
        {
            let mut s = self.state.lock().unwrap();
            let i = idx(&s["tasks"], key)?;
            let t = &s["tasks"][i];
            scoped(t, d)?;
            ensure!(t["main"] != true, "Main 会话请使用归档与永久删除");
            // Each removal carries a request ID that stays the same across retries, and the
            // lifecycle the user saw. A replay after the task was restored never removes it again.
            let request = field(d, "request");
            ensure!(request.len() <= 64, "无效的删除请求");
            let seen = !request.is_empty()
                && t["trashRequests"]
                    .as_array()
                    .is_some_and(|r| r.iter().any(|v| v == request));
            if seen
                && !(t["deleted"].is_number() && t["trashInfo"]["request"] == request)
                && t["trashing"]["request"] != request
            {
                bail!("该删除请求已处理，任务已恢复，未再次移入回收站");
            }
            if t["deleted"].is_number() {
                return Ok(recycled(t));
            }
            if let Some(life) = d["life"].as_u64() {
                ensure!(
                    t["trashing"].is_object() || life == t["life"].as_u64().unwrap_or(0),
                    "任务已从回收站恢复或已变化，请重新确认删除"
                );
            }
            let mut work = s.clone();
            let task = &mut work["tasks"][i];
            if task["trashing"].is_null() {
                task["trashing"] = json!({"at":now(),"status":status(task),"stage":task["stage"],"request":request});
                log(task, "收到移入回收站请求，正在停止执行");
            }
            if !request.is_empty() && !seen {
                if !task["trashRequests"].is_array() {
                    task["trashRequests"] = json!([]);
                }
                let list = task["trashRequests"].as_array_mut().unwrap();
                list.push(json!(request));
                let extra = list.len().saturating_sub(20);
                list.drain(..extra);
            }
            task["preview"] = V::Null;
            let jobs = self.jobs.lock().unwrap();
            let running = jobs.get(key).cloned();
            if running.is_none() {
                retire(&mut work["tasks"][i]);
            }
            // Nothing is stopped and nothing is marked unless the intent is on disk.
            self.commit(&mut s, &work)?;
            self.previews.lock().unwrap().remove(key);
            match running {
                Some(token) => {
                    self.pauses.lock().unwrap().insert(key.to_string());
                    token.store(true, Ordering::Relaxed);
                }
                None => return Ok(recycled(&s["tasks"][i])),
            }
            drop(jobs);
        }
        let deadline = Instant::now() + wait;
        let mut jobs = self.jobs.lock().unwrap();
        while jobs.contains_key(key) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            jobs = self.finished.wait_timeout(jobs, left).unwrap().0;
        }
        drop(jobs);
        let s = self.state.lock().unwrap();
        let t = &s["tasks"][idx(&s["tasks"], key)?];
        if t["deleted"].is_number() {
            return Ok(recycled(t));
        }
        Ok(json!({"id":key,"pid":t["pid"],"trashing":true,"pending":true,"updated":t["updated"]}))
    }
}
fn name(op: &str) -> &str {
    match op {
        "plan" => "规划",
        "chat" => "讨论",
        "build" => "开发",
        "review" => "代码审查",
        "repair" => "修复并复验",
        "pipeline" => "自动开发和审查",
        "ship" => "开发、核验和交付",
        "check" => "命令验证",
        "browser" => "浏览器验收",
        "deliver" => "验证并交付",
        "integrate" => "整合",
        "recheck" => "合并后复测",
        _ => "任务",
    }
}

//! R01–R03: a failed save must leave no uncommitted change behind, and reads never write.
use super::*;
use std::path::Path;

/// Makes `workspace.json` impossible to replace by parking it and putting a folder in its
/// place, the same fault the 0.12.0 review injected. Dropping the guard undoes it.
pub(super) struct Blocked {
    target: PathBuf,
    pub(super) held: PathBuf,
}
impl Blocked {
    pub(super) fn new(home: &Path) -> Self {
        let target = home.join("workspace.json");
        let held = home.join("workspace.json.held");
        fs::rename(&target, &held).unwrap();
        fs::create_dir(&target).unwrap();
        Self { target, held }
    }
    pub(super) fn disk(&self) -> V {
        serde_json::from_slice(&fs::read(&self.held).unwrap()).unwrap()
    }
}
impl Drop for Blocked {
    fn drop(&mut self) {
        fs::remove_dir(&self.target).unwrap();
        fs::rename(&self.held, &self.target).unwrap();
    }
}
fn disk(home: &Path) -> V {
    serde_json::from_slice(&fs::read(home.join("workspace.json")).unwrap()).unwrap()
}
fn row<'a>(state: &'a V, id: &V) -> &'a V {
    state["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == *id)
        .unwrap()
}
fn live(app: &Arc<Desk>, id: &V) -> V {
    row(&app.action(json!({"op":"state"})).unwrap(), id).clone()
}
fn events(t: &V, text: &str) -> usize {
    t["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| field(e, "text") == text)
        .count()
}
fn listing(home: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(home)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    names
}

#[test]
fn failed_restore_is_not_committed_by_later_saves_or_restart() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"draft","goal":"case"}))?;
    let trashed = x
        .app
        .action(json!({"op":"trash","id":t["id"],"pid":x.pid}))?;
    assert!(trashed["deleted"].is_number());
    {
        let blocked = Blocked::new(&home);
        let failed = x
            .app
            .action(json!({"op":"restore","id":t["id"],"pid":x.pid,"updated":trashed["updated"]}));
        assert!(failed.is_err(), "恢复应在无法保存时明确失败");
        // The answer, the memory and the disk all still say "in the recycle bin".
        let status = x
            .app
            .action(json!({"op":"trashStatus","id":t["id"],"pid":x.pid}))?;
        assert!(status["deleted"].is_number(), "{status}");
        let memory = live(&x.app, &t["id"]);
        assert!(memory["deleted"].is_number(), "内存不应保留失败的恢复");
        assert_eq!(memory["updated"], trashed["updated"]);
        assert_eq!(events(&memory, "从回收站恢复"), 0);
        assert!(row(&blocked.disk(), &t["id"])["deleted"].is_number());
    }
    // An unrelated save afterwards must not carry the failed restore along.
    x.app
        .action(json!({"op":"create","pid":x.pid,"title":"unrelated","goal":"case"}))?;
    assert!(row(&disk(&home), &t["id"])["deleted"].is_number());
    drop(x.app);
    let app = Desk::new(home.clone())?;
    assert!(live(&app, &t["id"])["deleted"].is_number());
    // A normal retry restores exactly once.
    let restored = app.action(json!({"op":"restore","id":t["id"],"pid":x.pid}))?;
    assert!(restored["deleted"].is_null());
    assert!(app
        .action(json!({"op":"restore","id":t["id"],"pid":x.pid}))
        .is_err());
    assert_eq!(events(&live(&app, &t["id"]), "从回收站恢复"), 1);
    assert!(row(&disk(&home), &t["id"])["deleted"].is_null());
    Ok(())
}

#[test]
fn failed_trash_of_an_idle_task_leaves_it_on_the_board() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"keep","goal":"case"}))?;
    {
        let _blocked = Blocked::new(&home);
        assert!(x
            .app
            .action(json!({"op":"trash","id":t["id"],"pid":x.pid}))
            .is_err());
        let memory = live(&x.app, &t["id"]);
        assert!(memory["deleted"].is_null() && memory["trashing"].is_null());
    }
    x.app
        .action(json!({"op":"create","pid":x.pid,"title":"other","goal":"case"}))?;
    let saved = row(&disk(&home), &t["id"]).clone();
    assert!(saved["deleted"].is_null() && saved["trashing"].is_null());
    Ok(())
}

#[test]
fn failed_first_save_of_a_check_leaves_no_orphan_job() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let t = x.work("R02");
    let path = PathBuf::from(field(&t, "path"));
    fs::write(path.join("note.txt"), "R02")?;
    let mark = path.parent().unwrap().join("R02.runs");
    let command = format!("node -e \"require('fs').appendFileSync('../R02.runs','x')\"");
    let t = x
        .app
        .action(json!({"op":"submit","id":t["id"],"command":command}))?;
    let before = live(&x.app, &t["id"]);
    {
        let blocked = Blocked::new(&home);
        assert!(x.app.action(json!({"op":"check","id":t["id"]})).is_err());
        let memory = live(&x.app, &t["id"]);
        assert_eq!(memory["busy"], "", "失败的开始不应留下排队状态");
        assert_eq!(memory["stage"], "review");
        assert_eq!(memory["next"], before["next"]);
        assert_eq!(memory["job"], before["job"]);
        assert_eq!(memory["updated"], before["updated"]);
        assert!(x.app.queued().is_empty(), "调度队列应为空");
        assert_eq!(x.app.running(), 0, "不应登记执行");
        assert!(x.app.action(json!({"op":"stop","id":t["id"]})).is_err());
        thread::sleep(Duration::from_millis(1200));
        assert!(!mark.exists(), "不应启动测试命令");
        let saved = row(&blocked.disk(), &t["id"]).clone();
        assert_eq!(saved["busy"], "");
    }
    drop(x.app);
    let app = Desk::new(home.clone())?;
    let reloaded = live(&app, &t["id"]);
    assert_eq!(reloaded["stage"], "review");
    assert_eq!(reloaded["busy"], "");
    assert!(reloaded["paused"] != true);
    app.action(json!({"op":"check","id":t["id"]}))?;
    let mut done = V::Null;
    for _ in 0..300 {
        done = live(&app, &t["id"]);
        if done["busy"] == "" {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(done["passed"], t["sha"], "{done}");
    assert_eq!(fs::read_to_string(&mark)?, "x", "只执行一次");
    Ok(())
}

#[test]
fn reads_work_while_storage_is_unwritable_and_never_save() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"read","goal":"case"}))?;
    let trashed = x
        .app
        .action(json!({"op":"trash","id":t["id"],"pid":x.pid}))?;
    let w = x.work("reader");
    let saves = x.app.saves();
    let blocked = Blocked::new(&home);
    let bytes = fs::read(&blocked.held)?;
    let files = listing(&home);
    for _ in 0..2 {
        let status = x
            .app
            .action(json!({"op":"trashStatus","id":t["id"],"pid":x.pid}))?;
        assert!(status["deleted"].is_number(), "{status}");
        assert_eq!(status["trashInfo"], trashed["trashInfo"]);
        x.app.action(json!({"op":"state"}))?;
        x.app.action(json!({"op":"diagnostics","pid":x.pid}))?;
        x.app.action(json!({"op":"history","pid":x.pid}))?;
        x.app.action(json!({"op":"fileList","pid":x.pid}))?;
        x.app
            .action(json!({"op":"monitor","id":w["id"],"pid":x.pid}))?;
        x.app.action(json!({"op":"changes","id":w["id"]}))?;
    }
    assert_eq!(x.app.saves(), saves, "纯读接口不应保存");
    assert_eq!(fs::read(&blocked.held)?, bytes);
    assert_eq!(listing(&home), files, "不应在数据目录留下文件");
    assert_eq!(live(&x.app, &t["id"])["updated"], trashed["updated"]);
    assert_eq!(live(&x.app, &w["id"])["updated"], w["updated"]);
    assert!(x.app.queued().is_empty() && x.app.running() == 0);
    drop(blocked);
    // A genuine read error is still reported rather than hidden.
    assert!(x
        .app
        .action(json!({"op":"trashStatus","id":"missing","pid":x.pid}))
        .is_err());
    Ok(())
}

#[test]
fn approve_retry_after_failed_save_reuses_the_new_worktree() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"wt","goal":"case"}))?;
    {
        let _blocked = Blocked::new(&home);
        assert!(x
            .app
            .action(json!({"op":"approve","id":t["id"],"plan":"- [ ] a"}))
            .is_err());
        let memory = live(&x.app, &t["id"]);
        assert_eq!(memory["stage"], "draft");
        assert!(memory["path"].is_null());
    }
    let w = x
        .app
        .action(json!({"op":"approve","id":t["id"],"plan":"- [ ] a"}))?;
    assert_eq!(w["stage"], "work");
    git::valid(&w)?;
    let list = git::git(&x.root, &["worktree", "list", "--porcelain"])?;
    assert_eq!(list.matches(field(&w, "ref")).count(), 1, "{list}");
    Ok(())
}

#[test]
fn unsaved_preview_does_not_keep_running() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let w = x.work("pv");
    let cmd =
        "node -e \"require('http').createServer((q,r)=>r.end('ok')).listen(process.env.PORT)\"";
    {
        let _blocked = Blocked::new(&home);
        assert!(x
            .app
            .action(json!({"op":"preview","id":w["id"],"cmd":cmd}))
            .is_err());
        assert!(live(&x.app, &w["id"])["preview"].is_null());
        assert!(!x.app.previewing(field(&w, "id")), "预览进程应已停止");
    }
    Ok(())
}

#[test]
fn replayed_trash_requests_never_remove_a_restored_task() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"replay","goal":"case"}))?;
    let trash = |app: &Arc<Desk>, request: &str, life: u64| {
        app.action(json!({"op":"trash","id":t["id"],"pid":x.pid,"request":request,"life":life}))
    };
    let first = trash(&x.app, "R1", 0)?;
    assert!(first["deleted"].is_number());
    // A retry of the same request while still in the bin answers with the same record.
    assert_eq!(trash(&x.app, "R1", 0)?["deleted"], first["deleted"]);
    let restored = x
        .app
        .action(json!({"op":"restore","id":t["id"],"pid":x.pid}))?;
    assert_eq!(restored["life"], 1);
    let err = trash(&x.app, "R1", 0).unwrap_err().to_string();
    assert!(err.contains("已处理"), "{err}");
    assert!(live(&x.app, &t["id"])["deleted"].is_null());
    // A fresh request made from an outdated view is refused as well.
    assert!(trash(&x.app, "R3", 0).is_err());
    assert!(live(&x.app, &t["id"])["deleted"].is_null());
    // A new explicit removal from the current view works.
    assert!(trash(&x.app, "R2", 1)?["deleted"].is_number());
    drop(x.app);
    let app = Desk::new(home)?;
    assert!(trash(&app, "R2", 1)?["deleted"].is_number());
    app.action(json!({"op":"restore","id":t["id"],"pid":x.pid}))?;
    assert!(trash(&app, "R2", 1).is_err(), "重启后旧请求仍失效");
    assert!(trash(&app, "R1", 0).is_err());
    assert!(live(&app, &t["id"])["deleted"].is_null());
    // Requests for another project are refused; clients without IDs keep the old behaviour.
    assert!(app
        .action(json!({"op":"trash","id":t["id"],"pid":"other","request":"R4","life":2}))
        .is_err());
    assert!(app.action(json!({"op":"trash","id":t["id"],"pid":x.pid}))?["deleted"].is_number());
    assert_eq!(events(&live(&app, &t["id"]), "移入回收站"), 3);
    Ok(())
}

//! R05: Git requirement, isolation from inherited repository variables, registration rules
//! and restoring a project's identity after it was removed from the list.
use super::*;
use std::process::Command;

fn init(dir: &std::path::Path, commit: bool) -> String {
    fs::create_dir_all(dir).unwrap();
    let root = dir.to_string_lossy().to_string();
    git::git(&root, &["init", "-b", "main"]).unwrap();
    if commit {
        fs::write(dir.join("a.txt"), "a").unwrap();
        git::git(&root, &["add", "."]).unwrap();
        git::git(&root, &["commit", "-m", "a"]).unwrap();
    }
    root
}
fn register(x: &Sandbox, root: &str) -> Result<V> {
    x.app.action(json!({"op":"register","root":root}))
}

#[test]
fn git_version_gate() {
    assert!(git::supported("git version 2.43.0.windows.1").is_ok());
    assert!(git::supported("git version 2.55.0\n").is_ok());
    assert!(git::supported("git version 3.0.0").is_ok());
    let old = git::supported("git version 2.42.9")
        .unwrap_err()
        .to_string();
    assert!(old.contains("2.43.0") && old.contains("重新启动"), "{old}");
    assert!(git::supported("git version 2.39.5").is_err());
    assert!(git::supported("hello").is_err());
    assert!(git::require().is_ok(), "本机 Git 应满足要求");
}

#[test]
fn managed_commands_ignore_inherited_repository_bindings() -> Result<()> {
    let x = Sandbox::new();
    let mut c = Command::new("git");
    c.env("GIT_DIR", x.dir.path().join("elsewhere"))
        .env("GIT_WORK_TREE", x.dir.path())
        .env("GIT_EDITOR", "notepad");
    git::isolate(&mut c);
    let out = c
        .current_dir(&x.root)
        .args(["var", "GIT_EDITOR"])
        .output()?;
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), ":");
    let plain = process::shell(&x.root, "git rev-parse --show-toplevel").output()?;
    assert!(
        plain.status.success(),
        "{:?} {} {}",
        plain.status,
        String::from_utf8_lossy(&plain.stdout),
        String::from_utf8_lossy(&plain.stderr)
    );
    Ok(())
}

#[test]
fn registration_rules() -> Result<()> {
    let x = Sandbox::new();
    let base = x.dir.path();
    let plain = base.join("plain");
    fs::create_dir(&plain)?;
    let err = register(&x, &plain.to_string_lossy())
        .unwrap_err()
        .to_string();
    assert!(err.contains("不是 Git 仓库"), "{err}");
    let sub = PathBuf::from(&x.root).join("sub");
    fs::create_dir(&sub)?;
    let err = register(&x, &sub.to_string_lossy())
        .unwrap_err()
        .to_string();
    assert!(err.contains("子目录"), "{err}");
    let bare = base.join("bare.git");
    fs::create_dir(&bare)?;
    git::git(&bare.to_string_lossy(), &["init", "--bare"])?;
    let err = register(&x, &bare.to_string_lossy())
        .unwrap_err()
        .to_string();
    assert!(err.contains("裸仓库"), "{err}");
    let w = x.work("wt");
    let err = register(&x, field(&w, "path")).unwrap_err().to_string();
    assert!(err.contains("任务工作区"), "{err}");
    let linked = base.join("linked");
    git::git(
        &x.root,
        &["worktree", "add", &linked.to_string_lossy(), "-b", "side"],
    )?;
    let err = register(&x, &linked.to_string_lossy())
        .unwrap_err()
        .to_string();
    assert!(err.contains("Git 元数据已登记"), "{err}");
    let err = register(&x, &x.root).unwrap_err().to_string();
    assert!(err.contains("仓库已连接"), "{err}");
    // An empty repository can be registered and opened; tasks need the first commit.
    let empty = init(&base.join("empty"), false);
    let p = register(&x, &empty)?;
    assert!(p["anchor"].is_null());
    assert_eq!(p["branch"], "main");
    let err = x
        .app
        .action(json!({"op":"create","pid":p["id"],"title":"t","goal":"g"}))
        .unwrap_err()
        .to_string();
    assert!(err.contains("首次提交"), "{err}");
    fs::write(base.join("empty/a.txt"), "a")?;
    git::git(&empty, &["add", "."])?;
    git::git(&empty, &["commit", "-m", "first"])?;
    x.app
        .action(json!({"op":"create","pid":p["id"],"title":"t","goal":"g"}))?;
    let s = x.app.action(json!({"op":"state"}))?;
    let saved = s["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == p["id"])
        .unwrap();
    assert_eq!(saved["anchor"], json!(git::head(&empty)?));
    Ok(())
}

#[test]
fn removing_hides_the_project_and_re_adding_restores_its_identity() -> Result<()> {
    let x = Sandbox::new();
    let w = x.work("keep");
    fs::write(
        PathBuf::from(field(&w, "path")).join("draft.txt"),
        "user work",
    )?;
    let s = x.app.action(json!({"op":"state"}))?;
    let p = s["projects"][0].clone();
    x.app.action(
        json!({"op":"project","pid":x.pid,"version":p["version"],"notes":"keep this note"}),
    )?;
    let err = x
        .app
        .action(json!({"op":"removeProject","pid":x.pid}))
        .unwrap_err()
        .to_string();
    assert!(err.contains("须先停止"), "{err}");
    x.app
        .action(json!({"op":"switchProject","pid":x.pid,"stopped":true}))?;
    x.app.action(json!({"op":"removeProject","pid":x.pid}))?;
    let s = x.app.action(json!({"op":"state"}))?;
    assert!(s["projects"].as_array().unwrap().is_empty());
    assert!(PathBuf::from(&x.root).join("base.txt").exists());
    assert_eq!(
        fs::read_to_string(PathBuf::from(field(&w, "path")).join("draft.txt"))?,
        "user work"
    );
    drop(x.app);
    let app = Desk::new(x.dir.path().join("data"))?;
    let back = app.action(json!({"op":"register","root":x.root}))?;
    assert_eq!(back["id"], json!(x.pid));
    assert_eq!(back["notes"], "keep this note");
    assert!(back["stopped"] != true);
    let s = app.action(json!({"op":"state"}))?;
    let task = s["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == w["id"])
        .unwrap();
    assert_eq!(task["pid"], json!(x.pid));
    assert_eq!(task["path"], w["path"]);
    git::valid(task)?;
    Ok(())
}

fn hold_command(name: &str, ms: u64) -> String {
    format!(
        "node -e \"require('fs').writeFileSync('../{name}.started','1');setTimeout(()=>{{}},{ms})\""
    )
}
fn wait_file(path: &std::path::Path) {
    for _ in 0..300 {
        if path.exists() {
            return;
        }
        thread::sleep(Duration::from_millis(40));
    }
    panic!("未等到 {path:?}");
}
fn project<'a>(s: &'a V, pid: &V) -> &'a V {
    s["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == *pid)
        .unwrap()
}
fn task<'a>(s: &'a V, id: &V) -> &'a V {
    s["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == *id)
        .unwrap()
}

#[test]
fn stopping_one_project_settles_before_stopped_and_spares_the_other() -> Result<()> {
    let x = Sandbox::new();
    let other = init(&x.dir.path().join("second"), true);
    let pb = register(&x, &other)?["id"].clone();
    let start = |pid: &V, title: &str, ms: u64| -> V {
        let t = x
            .app
            .action(json!({"op":"create","pid":pid,"title":title,"goal":"g"}))
            .unwrap();
        let w = x
            .app
            .action(json!({"op":"approve","id":t["id"],"plan":"- [ ] a"}))
            .unwrap();
        fs::write(PathBuf::from(field(&w, "path")).join("n.txt"), title).unwrap();
        let w = x
            .app
            .action(json!({"op":"submit","id":w["id"],"command":hold_command(title, ms)}))
            .unwrap();
        x.app.action(json!({"op":"check","id":w["id"]})).unwrap();
        w
    };
    let pa = json!(x.pid);
    let a = start(&pa, "A", 60000);
    let b = start(&pb, "B", 2500);
    // A queued third task in A is released as well.
    let marker = |t: &V, n: &str| {
        PathBuf::from(field(t, "path"))
            .parent()
            .unwrap()
            .join(format!("{n}.started"))
    };
    wait_file(&marker(&a, "A"));
    wait_file(&marker(&b, "B"));
    let preview = x.work("P");
    x.app.action(json!({"op":"preview","id":preview["id"],"cmd":"node -e \"require('http').createServer((q,r)=>r.end('ok')).listen(process.env.PORT)\""}))?;
    assert!(x.app.previewing(field(&preview, "id")));
    // A real child can finish cancellation before the wait=0 caller gets CPU time.
    // Keep settlement pending for the assertions about that intermediate state.
    let pending = x.app.settlement_gate.lock().unwrap();
    let first = x
        .app
        .action(json!({"op":"switchProject","pid":pa,"stopped":true,"wait":0}))?;
    assert_eq!(first["stopped"], true);
    assert!(!x.app.previewing(field(&preview, "id")), "预览随项目停止");
    let s = x.app.action(json!({"op":"state"}))?;
    assert_eq!(first["stopping"], true, "立即返回时仍在收尾");
    {
        assert_eq!(project(&s, &pa)["stopping"], true, "收尾前显示停止中");
        let again = x
            .app
            .action(json!({"op":"switchProject","pid":pa,"stopped":true,"wait":0}))?;
        assert_eq!(again["stopped"], true);
        {
            let reopen = x
                .app
                .action(json!({"op":"switchProject","pid":pa,"stopped":false}))
                .unwrap_err()
                .to_string();
            assert!(reopen.contains("正在停止"), "{reopen}");
        }
    }
    drop(pending);
    let settled = x
        .app
        .action(json!({"op":"switchProject","pid":pa,"stopped":true}))?;
    assert_eq!(settled["stopping"], false, "{settled}");
    let s = x.app.action(json!({"op":"state"}))?;
    assert_eq!(project(&s, &pa)["stopping"], false);
    let ta = task(&s, &a["id"]).clone();
    assert_eq!(ta["busy"], "");
    assert_eq!(ta["paused"], true);
    assert_eq!(ta["stage"], "review");
    // Nothing writes to A once it reads stopped.
    thread::sleep(Duration::from_millis(600));
    let later = x.app.action(json!({"op":"state"}))?;
    assert_eq!(task(&later, &a["id"])["updated"], ta["updated"]);
    assert_eq!(project(&later, &pb)["stopped"], json!(null));
    let done_b = x.idle(&b);
    assert_eq!(done_b["passed"], b["sha"], "B 正常完成");
    // Reopening works and the paused check can be resumed once.
    x.app
        .action(json!({"op":"switchProject","pid":pa,"stopped":false}))?;
    fs::remove_file(marker(&a, "A"))?;
    x.app.action(json!({"op":"resume","id":a["id"]}))?;
    wait_file(&marker(&a, "A"));
    let stop = x
        .app
        .action(json!({"op":"switchProject","pid":pa,"stopped":true,"wait":0}))?;
    assert_eq!(stop["stopped"], true);
    // A restart in the middle of stopping comes back stopped with the task paused.
    x.app.shutdown();
    drop(x.app);
    let home = x.dir.path().join("data");
    let mut app = Desk::new(home.clone());
    for _ in 0..100 {
        if app.is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(100));
        app = Desk::new(home.clone());
    }
    drop(app?);
    // Simulate the process dying while A's check was still winding down.
    let file = home.join("workspace.json");
    let mut saved: V = serde_json::from_slice(&fs::read(&file)?)?;
    for t in saved["tasks"].as_array_mut().unwrap() {
        if t["id"] == a["id"] {
            t["busy"] = json!("check");
            t["next"] = json!("check");
            t["job"] = json!({"run":"r","op":"check"});
        }
    }
    fs::write(&file, serde_json::to_vec(&saved)?)?;
    let app = Desk::new(home)?;
    let s = app.action(json!({"op":"state"}))?;
    assert_eq!(task(&s, &a["id"])["paused"], true);
    assert_eq!(project(&s, &pa)["stopped"], true);
    assert_eq!(project(&s, &pa)["stopping"], false);
    assert_eq!(task(&s, &a["id"])["busy"], "");
    Ok(())
}

#[test]
fn task_ids_and_cumulative_execution_time() -> Result<()> {
    let x = Sandbox::new();
    let t = x.app.action(
        json!({"op":"create","pid":x.pid,"title":"Hide change name, align icons","goal":"g"}),
    )?;
    let id = field(&t, "id");
    assert!(id.starts_with("T-hide-change-name-align-icons-"), "{id}");
    let tail = id.rsplit('-').next().unwrap();
    assert!(
        tail.len() == 6
            && tail
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );
    let zh = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"修复登录","goal":"g"}))?;
    assert!(field(&zh, "id").starts_with("T-update-project-"));
    let long = x.app.action(json!({"op":"create","pid":x.pid,"title":"a very long english title that goes far beyond thirty two characters","goal":"g"}))?;
    assert!(field(&long, "id").len() <= 41, "{}", long["id"]);
    // Main conversations are not tasks.
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"chat","goal":"g"}))?;
    assert!(!field(&main, "id").starts_with("T-"));
    // Not started: no record; a run adds time only while it holds a slot.
    assert!(t["elapsed"].is_null());
    let w = x.work("timed");
    fs::write(PathBuf::from(field(&w, "path")).join("n.txt"), "n")?;
    let w = x.app.action(
        json!({"op":"submit","id":w["id"],"command":"node -e \"setTimeout(()=>{},1200)\""}),
    )?;
    x.app.action(json!({"op":"check","id":w["id"]}))?;
    let done = x.idle(&w);
    let ms = done["elapsed"].as_u64().unwrap();
    assert!((1000..20000).contains(&ms), "{ms}");
    assert!(done["runningSince"].is_null());
    // A crash while running never back-fills the downtime.
    x.app.shutdown();
    drop(x.app);
    let home = x.dir.path().join("data");
    let file = home.join("workspace.json");
    let mut saved: V = serde_json::from_slice(&fs::read(&file)?)?;
    for row in saved["tasks"].as_array_mut().unwrap() {
        if row["id"] == w["id"] {
            row["busy"] = json!("check");
            row["runningSince"] = json!(1);
        }
    }
    fs::write(&file, serde_json::to_vec(&saved)?)?;
    let app = Desk::new(home)?;
    let s = app.action(json!({"op":"state"}))?;
    let row = s["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == w["id"])
        .unwrap();
    assert_eq!(row["elapsed"], json!(ms));
    assert!(row["runningSince"].is_null());
    Ok(())
}

#[test]
fn history_is_paged_beyond_120_commits() -> Result<()> {
    let x = Sandbox::new();
    for i in 0..130 {
        git::git(
            &x.root,
            &["commit", "--allow-empty", "-q", "-m", &format!("c{i}")],
        )?;
    }
    let first = x.app.action(json!({"op":"history","pid":x.pid}))?;
    assert_eq!(first["commits"].as_array().unwrap().len(), 120);
    assert_eq!(first["more"], true);
    assert_eq!(first["commits"][0]["title"], "c129");
    let rest = x
        .app
        .action(json!({"op":"history","pid":x.pid,"skip":120}))?;
    let rows = rest["commits"].as_array().unwrap();
    assert_eq!(rows.len(), 11);
    assert_eq!(rest["more"], false);
    assert_eq!(rows.last().unwrap()["title"], "base");
    // Parents are the real Git parents.
    assert_eq!(rows[0]["parents"][0], rows[1]["sha"]);
    Ok(())
}

#[test]
fn event_window_keeps_500_recent_of_a_longer_history() -> Result<()> {
    let x = Sandbox::new();
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"log","goal":"g"}))?;
    for i in 0..700 {
        x.app
            .action(json!({"op":"rename","id":t["id"],"title":format!("log {i}")}))?;
    }
    let s = x.app.action(json!({"op":"state"}))?;
    let row = s["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == t["id"])
        .unwrap();
    let events = row["events"].as_array().unwrap();
    assert_eq!(events.len(), 500, "页面只取最近 500 条");
    let seqs: Vec<u64> = events.iter().map(|e| e["seq"].as_u64().unwrap()).collect();
    assert!(seqs.windows(2).all(|w| w[1] == w[0] + 1));
    assert_eq!(*seqs.last().unwrap(), 701);
    let saved: V = serde_json::from_slice(&fs::read(x.dir.path().join("data/workspace.json"))?)?;
    let kept = saved["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == t["id"])
        .unwrap();
    assert_eq!(
        kept["events"].as_array().unwrap().len(),
        701,
        "服务端保留更长历史"
    );
    Ok(())
}

#[test]
fn file_list_follows_ignore_rules_and_marks_ignored_folders() -> Result<()> {
    let x = Sandbox::new();
    let root = PathBuf::from(&x.root);
    fs::create_dir_all(root.join("build"))?;
    fs::write(root.join("build/kept.txt"), "tracked although ignored")?;
    git::git(&x.root, &["add", "-f", "build/kept.txt"])?;
    git::git(&x.root, &["commit", "-qm", "kept"])?;
    fs::write(root.join(".gitignore"), "build/\nsecret.log\n")?;
    fs::write(root.join("build/hidden.txt"), "ignored and untracked")?;
    fs::write(root.join("secret.log"), "ignored")?;
    fs::write(root.join(".env"), "TOKEN=x")?;
    fs::write(root.join("notes.md"), "visible")?;
    fs::write(root.join("big.txt"), "x".repeat(1_048_577))?;
    let list = x.app.action(json!({"op":"fileList","pid":x.pid}))?;
    let files: Vec<&str> = list["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert!(
        files.contains(&"build/kept.txt") && files.contains(&"notes.md"),
        "{files:?}"
    );
    for hidden in ["build/hidden.txt", "secret.log", ".env"] {
        assert!(!files.contains(&hidden), "{hidden}");
    }
    assert_eq!(list["ignored"], json!(["build/"]));
    assert_eq!(
        x.app
            .action(json!({"op":"readFile","pid":x.pid,"path":"notes.md"}))?,
        "visible"
    );
    assert!(x
        .app
        .action(json!({"op":"readFile","pid":x.pid,"path":"big.txt"}))
        .is_err());
    assert!(x
        .app
        .action(json!({"op":"readFile","pid":x.pid,"path":".env"}))
        .is_err());
    Ok(())
}

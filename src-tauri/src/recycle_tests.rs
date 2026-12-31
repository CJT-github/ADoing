use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    time::Instant,
};

fn node(script: &str) -> String {
    format!("node -e \"{script}\"")
}
/// Writes `../<name>.started` beside the task worktree, then blocks for a minute.
fn hold(name: &str) -> String {
    node(&format!(
        "require('fs').writeFileSync('../{name}.started','1');setTimeout(()=>{{}},60000)"
    ))
}
fn arrived(path: &Path) {
    let start = Instant::now();
    while !path.exists() {
        assert!(start.elapsed() < Duration::from_secs(30), "未等到 {path:?}");
        thread::sleep(Duration::from_millis(40));
    }
}
fn find(app: &Arc<Desk>, id: &V) -> V {
    app.action(json!({"op":"state"})).unwrap()["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == *id)
        .cloned()
        .unwrap_or(V::Null)
}
fn count(t: &V, text: &str) -> usize {
    t["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| field(e, "text") == text)
        .count()
}
const RETIRED: &str = "已停止执行并移入回收站";
/// Creates a candidate in review with the given test command.
fn candidate(x: &Sandbox, title: &str, command: &str) -> V {
    let t = x.work(title);
    fs::write(PathBuf::from(field(&t, "path")).join("note.txt"), title).unwrap();
    x.app
        .action(json!({"op":"submit","id":t["id"],"command":command}))
        .unwrap()
}
fn marker(t: &V, name: &str) -> PathBuf {
    PathBuf::from(field(t, "path"))
        .parent()
        .unwrap()
        .join(format!("{name}.started"))
}

#[test]
fn trashing_a_running_task_stops_only_that_task() -> Result<()> {
    let x = Sandbox::new();
    let a = candidate(&x, "A", &hold("A"));
    let b = candidate(&x, "B", &node("setTimeout(()=>{},1500)"));
    x.app.action(json!({"op":"check","id":a["id"]}))?;
    arrived(&marker(&a, "A"));
    #[cfg(feature = "desktop")]
    assert!(x.app.update_guard().is_err(), "运行中的任务应阻止更新");
    x.app.action(json!({"op":"check","id":b["id"]}))?;
    let start = Instant::now();
    let removed = x
        .app
        .action(json!({"op":"trash","id":a["id"],"pid":x.pid}))?;
    assert!(start.elapsed() < Duration::from_secs(10));
    assert!(removed["deleted"].is_number(), "{removed}");
    assert_eq!(removed["trashInfo"]["status"], "running");
    let gone = find(&x.app, &a["id"]);
    assert_eq!(gone["busy"], "");
    assert_eq!(gone["paused"], true, "{gone}");
    assert!(gone["trashing"].is_null());
    assert_eq!(count(&gone, RETIRED), 1);
    let other = x.idle(&b);
    assert!(other["deleted"].is_null());
    assert_eq!(other["passed"], b["sha"], "{other}");
    // A repeated request neither duplicates the record nor reruns anything.
    let again = x.app.action(json!({"op":"trash","id":a["id"]}))?;
    assert_eq!(again["deleted"], removed["deleted"]);
    assert_eq!(count(&find(&x.app, &a["id"]), RETIRED), 1);
    // Viewing or restoring never restarts work; a stopped job comes back paused.
    let restored = x
        .app
        .action(json!({"op":"restore","id":a["id"],"pid":x.pid}))?;
    for k in ["id", "branch", "sha", "path", "stage"] {
        assert_eq!(restored[k], a[k], "{k}");
    }
    assert_eq!(restored["paused"], true);
    assert!(restored["deleted"].is_null() && restored["preview"].is_null());
    drop(x.app);
    let app = Desk::new(x.dir.path().join("data"))?;
    let reloaded = find(&app, &a["id"]);
    assert!(reloaded["deleted"].is_null());
    assert_eq!(reloaded["paused"], true);
    assert_eq!(reloaded["busy"], "");
    Ok(())
}

#[test]
fn trashing_a_queued_task_releases_its_place() -> Result<()> {
    let x = Sandbox::new();
    let busy: Vec<V> = (0..4)
        .map(|i| candidate(&x, &format!("R{i}"), &hold(&format!("R{i}"))))
        .collect();
    for t in &busy {
        x.app.action(json!({"op":"check","id":t["id"]}))?;
    }
    for (i, t) in busy.iter().enumerate() {
        arrived(&marker(t, &format!("R{i}")));
    }
    let q = candidate(&x, "Q", &hold("Q"));
    x.app.action(json!({"op":"check","id":q["id"]}))?;
    assert_eq!(find(&x.app, &q["id"])["busy"], "queued");
    let removed = x.app.action(json!({"op":"trash","id":q["id"]}))?;
    assert_eq!(removed["trashInfo"]["status"], "queued");
    assert_eq!(find(&x.app, &q["id"])["busy"], "");
    // Freeing a slot must not let the removed entry run.
    x.app.action(json!({"op":"trash","id":busy[0]["id"]}))?;
    thread::sleep(Duration::from_millis(800));
    assert!(!marker(&q, "Q").exists());
    for t in &busy[1..] {
        x.app.action(json!({"op":"trash","id":t["id"]}))?;
    }
    Ok(())
}

fn read_request(socket: &TcpStream) -> String {
    let mut reader = BufReader::new(socket);
    let mut header = String::new();
    while !header.ends_with("\r\n\r\n") {
        if reader.read_line(&mut header).unwrap_or(0) == 0 {
            break;
        }
    }
    let size = header
        .to_lowercase()
        .lines()
        .find_map(|l| l.strip_prefix("content-length:")?.trim().parse().ok())
        .unwrap_or(0);
    let mut body = vec![0; size];
    reader.read_exact(&mut body).unwrap();
    String::from_utf8_lossy(&body).to_string()
}

#[test]
fn trashing_during_a_worker_request_writes_nothing() -> Result<()> {
    let x = Sandbox::new();
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let base = format!("http://{}/v1", listener.local_addr()?);
    let (tx, rx) = std::sync::mpsc::channel();
    let server = thread::spawn(move || {
        let (mut lead, _) = listener.accept().unwrap();
        assert!(read_request(&lead).contains("拆解开发任务"));
        let jobs = json!({"jobs":[{"title":"alpha","write":["a.txt"]}]}).to_string();
        let body = json!({"choices":[{"message":{"content":jobs}}]}).to_string();
        write!(lead,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        drop(lead);
        let (mut worker, _) = listener.accept().unwrap();
        read_request(&worker);
        tx.send(()).unwrap();
        worker
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        let mut sink = [0u8; 1024];
        while worker.read(&mut sink).is_ok_and(|n| n > 0) {}
    });
    let p = x
        .app
        .action(json!({"op":"profile","name":"stall","kind":"chat","model":"m","base":base}))?;
    x.app
        .action(json!({"op":"roles","build":p["id"],"lead":p["id"],"review":p["id"]}))?;
    let t = x.work("worker");
    x.app
        .action(json!({"op":"build","id":t["id"],"team":true}))?;
    rx.recv_timeout(Duration::from_secs(20))?;
    let removed = x.app.action(json!({"op":"trash","id":t["id"]}))?;
    assert!(removed["deleted"].is_number(), "{removed}");
    let gone = find(&x.app, &t["id"]);
    assert!(!PathBuf::from(field(&t, "path")).join("a.txt").exists());
    assert!(gone["workers"]["done"]
        .as_object()
        .is_none_or(|m| m.is_empty()));
    assert!(gone["workers"]["published"] != true);
    server.join().unwrap();
    Ok(())
}

fn serving(url: &str) -> bool {
    let address = url
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string();
    TcpStream::connect_timeout(&address.parse().unwrap(), Duration::from_millis(300)).is_ok()
}

#[test]
fn trashing_stops_preview_and_running_command() -> Result<()> {
    let x = Sandbox::new();
    let t = candidate(&x, "P", &hold("P"));
    let server = node(
        "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT,'127.0.0.1')",
    );
    let live = x
        .app
        .action(json!({"op":"preview","id":t["id"],"cmd":server}))?;
    let url = field(&live["preview"], "url").to_string();
    #[cfg(feature = "desktop")]
    assert!(x.app.update_guard().is_err(), "预览应阻止更新");
    let start = Instant::now();
    while !serving(&url) {
        assert!(start.elapsed() < Duration::from_secs(20), "预览未启动");
        thread::sleep(Duration::from_millis(60));
    }
    x.app.action(json!({"op":"check","id":t["id"]}))?;
    arrived(&marker(&t, "P"));
    x.app.action(json!({"op":"trash","id":t["id"]}))?;
    let start = Instant::now();
    while serving(&url) {
        assert!(start.elapsed() < Duration::from_secs(5), "预览端口未释放");
        thread::sleep(Duration::from_millis(60));
    }
    let restored = x.app.action(json!({"op":"restore","id":t["id"]}))?;
    assert!(restored["preview"].is_null());
    thread::sleep(Duration::from_millis(300));
    assert!(!serving(&url), "恢复不应重启预览");
    Ok(())
}

#[test]
fn trashing_after_merge_keeps_target_and_restores_done() -> Result<()> {
    let x = Sandbox::new();
    let (url, server) = fixture(vec![(
        200,
        json!({"choices":[{"message":{"content":"ok\nVERDICT: PASS"}}]}).to_string(),
    )])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"r","kind":"chat","model":"m","base":url}))?;
    x.app.action(json!({"op":"roles","review":p["id"]}))?;
    // Blocks only when rechecking the integrated merge commit.
    let gate = node(&format!(
        "if({ON_MERGE}){{require('fs').writeFileSync('../hold.started','1');setTimeout(()=>{{}},60000)}}"
    ));
    let t = candidate(&x, "M", &gate);
    x.app.action(json!({"op":"step","id":t["id"],"index":0}))?;
    x.app
        .action(json!({"op":"deliver","id":t["id"],"sha":t["sha"],"submission":t["submission"]}))?;
    arrived(&marker(&t, "hold"));
    let removed = x.app.action(json!({"op":"trash","id":t["id"]}))?;
    assert!(removed["deleted"].is_number(), "{removed}");
    let gone = find(&x.app, &t["id"]);
    landed(&x.root, &gone["merged"], &t["sha"]);
    let gone = find(&x.app, &t["id"]);
    assert_eq!(gone["stage"], "done", "{gone}");
    assert!(gone["integratedPass"].is_null() || gone["integratedPass"] == "");
    let restored = x.app.action(json!({"op":"restore","id":t["id"]}))?;
    assert_eq!(restored["stage"], "done");
    assert_eq!(restored["paused"], true);
    assert_eq!(restored["next"], "recheck");
    server.join().unwrap();
    Ok(())
}

#[test]
fn unconfirmed_stop_is_reported_and_settles_once() -> Result<()> {
    let x = Sandbox::new();
    let t = candidate(&x, "U", &hold("U"));
    x.app.action(json!({"op":"check","id":t["id"]}))?;
    arrived(&marker(&t, "U"));
    let first = x.app.action(json!({"op":"trash","id":t["id"],"wait":0}))?;
    assert_eq!(first["pending"], true, "{first}");
    assert!(first["deleted"].is_null());
    // While stopping, follow-up input and other actions are refused.
    assert!(x
        .app
        .action(json!({"op":"rename","id":t["id"],"title":"x"}))
        .is_err());
    let start = Instant::now();
    loop {
        let status = x.app.action(json!({"op":"trashStatus","id":t["id"]}))?;
        if status["deleted"].is_number() {
            break;
        }
        assert_eq!(status["trashing"], true);
        assert!(start.elapsed() < Duration::from_secs(10));
        thread::sleep(Duration::from_millis(50));
    }
    let second = x.app.action(json!({"op":"trash","id":t["id"]}))?;
    let third = x.app.action(json!({"op":"trash","id":t["id"]}))?;
    assert_eq!(second["deleted"], third["deleted"]);
    assert_eq!(count(&find(&x.app, &t["id"]), RETIRED), 1);
    Ok(())
}

#[test]
fn restart_completes_a_recorded_stop_intent() -> Result<()> {
    let x = Sandbox::new();
    let t = candidate(&x, "S", "node -v");
    drop(x.app);
    let file = x.dir.path().join("data/workspace.json");
    let mut state: V = serde_json::from_slice(&fs::read(&file)?)?;
    let row = &mut state["tasks"][0];
    row["busy"] = json!("check");
    row["next"] = json!("check");
    row["job"] = json!({"run":"r1","op":"check"});
    row["trashing"] = json!({"at":1,"status":"running","stage":"review"});
    fs::write(&file, serde_json::to_vec(&state)?)?;
    let app = Desk::new(x.dir.path().join("data"))?;
    let gone = find(&app, &t["id"]);
    assert!(gone["deleted"].is_number(), "{gone}");
    assert!(gone["trashing"].is_null());
    assert_eq!(gone["busy"], "");
    assert_eq!(gone["paused"], true);
    assert_eq!(gone["trashInfo"]["status"], "running");
    drop(app);
    let app = Desk::new(x.dir.path().join("data"))?;
    let again = find(&app, &t["id"]);
    assert_eq!(again["deleted"], gone["deleted"]);
    assert_eq!(count(&again, RETIRED), 1);
    Ok(())
}

#[test]
fn purge_keeps_conversation_attachments_and_workspace() -> Result<()> {
    let x = Sandbox::new();
    let created = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"K","goal":"keep",
        "references":[{"name":"spec.md","body":"accepted material"}]}))?;
    let t = x
        .app
        .action(json!({"op":"approve","id":created["id"],"plan":"- [ ] check"}))?;
    drop(x.app);
    let file = x.dir.path().join("data/workspace.json");
    let mut state: V = serde_json::from_slice(&fs::read(&file)?)?;
    state["tasks"][0]["chat"] = json!([{"by":"我","body":"keep this message"}]);
    fs::write(&file, serde_json::to_vec(&state)?)?;
    let app = Desk::new(x.dir.path().join("data"))?;
    let removed = app.action(json!({"op":"trash","id":t["id"]}))?;
    assert!(app
        .action(json!({"op":"purge","id":t["id"],"updated":removed["updated"]}))
        .is_err());
    app.action(
        json!({"op":"purge","id":t["id"],"updated":removed["updated"],"confirm":t["id"],"pid":x.pid}),
    )?;
    let s = app.action(json!({"op":"state"}))?;
    assert!(find(&app, &t["id"]).is_null());
    let listed = &s["retained"][0];
    assert_eq!(listed["id"], t["id"]);
    assert!(listed["chat"].is_null(), "看板轮询不应携带保留正文");
    let kept = app.action(json!({"op":"retained","id":t["id"],"pid":x.pid}))?;
    assert_eq!(kept["chat"][0]["body"], "keep this message");
    assert_eq!(kept["references"][0]["body"], "accepted material");
    assert!(kept["events"].is_null() && kept["modelActivity"].is_null());
    assert!(PathBuf::from(field(&t, "path")).exists());
    assert!(git::git(&x.root, &["branch", "--list", field(&t, "ref")])?.contains(field(&t, "ref")));
    assert!(app.action(json!({"op":"restore","id":t["id"]})).is_err());
    Ok(())
}

#[test]
fn recycle_actions_are_scoped_to_the_project() -> Result<()> {
    let x = Sandbox::new();
    let other = x.dir.path().join("另一个仓库");
    fs::create_dir(&other)?;
    let root = other.to_string_lossy().to_string();
    git::git(&root, &["init", "-b", "main"])?;
    fs::write(other.join("x.txt"), "x")?;
    git::git(&root, &["add", "."])?;
    git::git(&root, &["commit", "-m", "x"])?;
    let pid = x.app.action(json!({"op":"register","root":root}))?["id"].clone();
    let t = x.work("scoped");
    assert!(x
        .app
        .action(json!({"op":"trash","id":t["id"],"pid":pid}))
        .is_err());
    assert!(find(&x.app, &t["id"])["deleted"].is_null());
    let removed = x
        .app
        .action(json!({"op":"trash","id":t["id"],"pid":x.pid}))?;
    assert!(x
        .app
        .action(json!({"op":"restore","id":t["id"],"pid":pid}))
        .is_err());
    assert!(x
        .app
        .action(json!({"op":"purge","id":t["id"],"pid":pid,"confirm":t["id"],"updated":removed["updated"]}))
        .is_err());
    assert!(x
        .app
        .action(json!({"op":"restore","id":t["id"],"pid":x.pid}))?["deleted"]
        .is_null());
    Ok(())
}

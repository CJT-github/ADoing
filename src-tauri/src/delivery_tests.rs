use super::*;

fn view(app: &Arc<Desk>, id: &V) -> V {
    app.action(json!({"op":"state"})).unwrap()["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == *id)
        .cloned()
        .unwrap()
}
fn ready(x: &Sandbox, title: &str, command: &str) -> V {
    let t = x.work(title);
    fs::write(PathBuf::from(field(&t, "path")).join("out.txt"), title).unwrap();
    let t = x
        .app
        .action(json!({"op":"submit","id":t["id"],"command":command}))
        .unwrap();
    assert_eq!(view(&x.app, &t["id"])["delivery"], "candidate");
    x.app.action(json!({"op":"check","id":t["id"]})).unwrap();
    x.idle(&t);
    x.app
        .action(json!({"op":"step","id":t["id"],"index":0}))
        .unwrap()
}
fn approve(x: &Sandbox, t: &V) -> Result<V> {
    x.app
        .action(json!({"op":"merge","id":t["id"],"sha":t["sha"],"submission":t["submission"]}))
}

#[test]
fn target_failure_after_merge_is_not_delivery_success() -> Result<()> {
    let x = Sandbox::new();
    let (url, server) = fixture(vec![(
        200,
        json!({"choices":[{"message":{"content":"ok\nVERDICT: PASS"}}]}).to_string(),
    )])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"r","kind":"chat","model":"m","base":url}))?;
    x.app.action(json!({"op":"roles","review":p["id"]}))?;
    // Fails only on the integrated commit, until ../pass.flag exists beside the worktree.
    let gate = format!(
        "node -e \"if(!require('fs').existsSync('../pass.flag')&&{ON_MERGE})process.exit(3)\""
    );
    let t = ready(&x, "target", &gate);
    assert_eq!(view(&x.app, &t["id"])["delivery"], "awaiting");
    x.app
        .action(json!({"op":"deliver","id":t["id"],"sha":t["sha"],"submission":t["submission"]}))?;
    let done = x.idle(&t);
    assert_eq!(done["stage"], "done", "{done}");
    assert_eq!(done["delivery"], "recheckFailed", "{done}");
    landed(&x.root, &done["merged"], &t["sha"]);
    assert!(done["integratedPass"].is_null());
    let work = PathBuf::from(field(&t, "path"));
    fs::write(work.parent().unwrap().join("pass.flag"), "1")?;
    x.app
        .action(json!({"op":"recheck","id":t["id"],"sha":t["sha"]}))?;
    let verified = x.idle(&t);
    assert_eq!(verified["delivery"], "verified", "{verified}");
    server.join().unwrap();
    Ok(())
}

#[test]
fn stale_approval_never_applies_to_a_resubmission() -> Result<()> {
    let x = Sandbox::new();
    let first = ready(&x, "again", "node -v");
    assert_eq!(view(&x.app, &first["id"])["delivery"], "awaiting");
    x.app
        .action(json!({"op":"revise","id":first["id"],"body":"再看一遍"}))?;
    // The identical commit is sent for review again; earlier evidence belongs to the old round.
    let second = x
        .app
        .action(json!({"op":"submit","id":first["id"],"command":"node -v"}))?;
    assert_eq!(second["sha"], first["sha"]);
    assert_ne!(second["submission"], first["submission"]);
    assert_eq!(view(&x.app, &first["id"])["delivery"], "candidate");
    assert!(approve(&x, &first).is_err());
    assert!(approve(&x, &second).is_err(), "旧测试结果不能沿用");
    assert!(x
        .app
        .action(json!({"op":"merge","id":first["id"],"sha":first["sha"]}))
        .is_err());
    x.app.action(json!({"op":"check","id":first["id"]}))?;
    let current = x.idle(&first);
    assert!(approve(&x, &first).is_err());
    let merged = approve(&x, &current)?;
    assert_eq!(merged["stage"], "done");
    assert_eq!(view(&x.app, &first["id"])["delivery"], "merged");
    let rows = merged["deliveries"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "同一提交两次送审分别记录");
    assert!(rows[1]["checks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["kind"] == "merge"));
    assert!(!rows[0]["checks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["kind"] == "merge"));
    Ok(())
}

#[test]
fn moved_target_invalidates_review_and_restart_keeps_pending_recheck() -> Result<()> {
    let x = Sandbox::new();
    let t = ready(&x, "moved", "node -v");
    let root = PathBuf::from(&x.root);
    fs::write(root.join("other.txt"), "elsewhere")?;
    git::git(&x.root, &["add", "."])?;
    git::git(&x.root, &["commit", "-m", "elsewhere"])?;
    let moved = git::head(&x.root)?;
    assert!(approve(&x, &t).is_err());
    assert_eq!(git::head(&x.root)?, moved);
    assert_eq!(view(&x.app, &t["id"])["delivery"], "awaiting");
    let synced = x.app.action(json!({"op":"sync","id":t["id"]}))?;
    assert_eq!(synced["stage"], "work");
    assert_eq!(synced["passed"], "");
    let again = x
        .app
        .action(json!({"op":"submit","id":t["id"],"command":"node -v"}))?;
    assert!(approve(&x, &again).is_err());
    x.app.action(json!({"op":"check","id":t["id"]}))?;
    let current = x.idle(&t);
    approve(&x, &current)?;
    drop(x.app);
    let app = Desk::new(x.dir.path().join("data"))?;
    let after = view(&app, &t["id"]);
    assert_eq!(after["delivery"], "merged", "合并后重启仍待复测");
    app.action(json!({"op":"recheck","id":t["id"],"sha":current["sha"]}))?;
    let x = Sandbox { app, ..x };
    assert_eq!(x.idle(&t)["delivery"], "verified");
    Ok(())
}

#[test]
fn merge_without_recheck_command_is_reported_as_unverified() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("plain");
    fs::write(PathBuf::from(field(&t, "path")).join("doc.md"), "doc")?;
    let t = x.app.action(json!({"op":"submit","id":t["id"]}))?;
    x.app.action(json!({"op":"step","id":t["id"],"index":0}))?;
    approve(&x, &t)?;
    assert_eq!(view(&x.app, &t["id"])["delivery"], "unverified");
    Ok(())
}

#[test]
fn message_read_state_is_durable_and_per_project() -> Result<()> {
    let x = Sandbox::new();
    let read = x.app.action(
        json!({"op":"readNotices","pid":x.pid,"keys":["review/a","review/a","failed/b"]}),
    )?;
    assert_eq!(read["read"], json!(["review/a", "failed/b"]));
    assert!(x
        .app
        .action(json!({"op":"readNotices","pid":x.pid,"keys":[""]}))
        .is_err());
    assert!(x
        .app
        .action(json!({"op":"readNotices","pid":"missing","keys":["x"]}))
        .is_err());
    drop(x.app);
    let app = Desk::new(x.dir.path().join("data"))?;
    let s = app.action(json!({"op":"state"}))?;
    assert_eq!(s["projects"][0]["read"], json!(["review/a", "failed/b"]));
    Ok(())
}

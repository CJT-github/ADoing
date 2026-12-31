use super::*;

#[test]
fn cp4_goal_requires_current_origin_design_and_preserves_history() -> Result<()> {
    let x = Sandbox::new();
    let reply = |label: &str| {
        format!(
            "\n```prototype\n{}\n```",
            json!({"card":"page","name":"A","files":{"index.html":label}})
        )
    };
    let a = reply("old");
    let b = reply("new");
    let c = reply("other");
    let server = local_model(&x, &[&a, &b, &c])?;
    let chat = |main: &V| -> Result<V> {
        x.app
            .action(json!({"op":"chat","id":main["id"],"body":"design"}))?;
        Ok(x.idle(main))
    };
    let create = || {
        x.app
            .action(json!({"op":"conversation","pid":x.pid,"title":"outline","goal":"first"}))
    };
    let first = chat(&create()?)?;
    let query = |main: &V| {
        let design = &main["chat"][1]["designs"][0];
        json!({"op":"prototype","pid":x.pid,"id":main["id"],"message":design["message"],"version":design["version"]})
    };
    let old = x.app.action(query(&first))?;
    let t=x.app.action(json!({"op":"launch","id":first["id"],"updated":first["updated"],"title":"task","goal":"first","plan":"- [ ] ready","prototype":old}))?;
    let new = chat(&first)?;
    let other = chat(&create()?)?;
    assert_eq!(server.join().unwrap().len(), 3);
    let fresh = x.app.action(query(&new))?;
    fs::write(PathBuf::from(field(&t, "path")).join("change.txt"), "work")?;
    let task = x.app.action(json!({"op":"submit","id":t["id"]}))?;
    let req = |main: &V| json!({"op":"changeGoal","pid":x.pid,"id":t["id"],"updated":task["updated"],"goal":"second","plan":"- [ ] new","design":query(main),"confirmDesign":query(main)["version"]});
    for bad in [req(&first), req(&other)] {
        assert!(x.app.action(bad).is_err());
    }
    for key in ["updated", "pid", "confirmDesign"] {
        let mut bad = req(&new);
        bad[key] = V::Null;
        assert!(x.app.action(bad).is_err());
    }
    {
        let _blocked = super::persist_tests::Blocked::new(&x.dir.path().join("data"));
        assert!(x.app.action(req(&new)).is_err());
    }
    assert_eq!(x.idle(&t)["sha"], task["sha"]);
    assert_eq!(x.idle(&t)["prototype"], old);
    let changed = x.app.action(req(&new))?;
    assert!(x.app.action(req(&new)).is_err());
    assert_eq!(changed["prototype"], fresh);
    assert_eq!(changed["snapshot"]["prototype"], old);
    assert_eq!(changed["revisions"][0]["prototype"], old);
    assert_eq!(changed["stage"], "work");
    assert_eq!(changed["sha"], "");
    assert_eq!(changed["assignment"], t["assignment"]);
    assert_eq!(changed["path"], t["path"]);
    let home = x.dir.path().join("data");
    drop(x.app);
    let app = Desk::new(home)?;
    let kept =
        app.action(json!({"op":"changeGoal","id":t["id"],"goal":"third","plan":"- [ ] next"}))?;
    assert_eq!(kept["prototype"], fresh);
    assert_eq!(kept["revisions"][1]["prototype"], fresh);
    Ok(())
}

#[test]
fn cp4_vision_rejects_an_image_before_accepting_or_contacting_model() -> Result<()> {
    let x = Sandbox::new();
    let (base, server) = fixture(vec![(
        200,
        json!({"choices":[{"message":{"content":"ok"}}]}).to_string(),
    )])?;
    let p = x.app.action(
        json!({"op":"profile","name":"text","model":"m","kind":"chat","base":base,"vision":false}),
    )?;
    x.app.action(json!({"op":"roles","plan":p["id"]}))?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"photo","goal":"g"}))?;
    let request = json!({"op":"chat","id":main["id"],"references":cp4_image()});
    assert!(x
        .app
        .action(request.clone())
        .is_err_and(|e| e.to_string().contains("视觉")));
    let untouched = x.idle(&main);
    assert_eq!(untouched["chat"], json!([]));
    assert_eq!(untouched["updated"], main["updated"]);
    x.app.action(json!({"op":"profile","profileId":p["id"],"version":p["version"],"name":"image","model":"m","kind":"chat","base":base,"vision":true}))?;
    x.app.action(request)?;
    let result = x.idle(&main);
    assert_eq!(result["chat"][1]["body"], "ok");
    assert!(server.join().unwrap()[0].contains("image_url"));
    Ok(())
}

#[test]
fn cp4_queued_images_use_running_job_then_assigned_role() -> Result<()> {
    let state = json!({"roles":{"plan":"on"},"presets":[{"id":"preset","roles":{"plan":"off"}}],
        "profiles":[{"kind":"chat","id":"on","vision":true},{"kind":"chat","id":"off"}]});
    let mut task = json!({"busy":"chat","job":{"op":"chat","vision":false}});
    let input = json!({"references":cp4_image()});
    let initial = task.clone();
    assert!(crate::sessions::enqueue(&state, &V::Null, &mut task, &input).is_err());
    assert_eq!(initial, task);
    task["preset"] = json!("preset");
    assert!(!crate::models::chat_vision(&state, &task)?);
    task["job"]["vision"] = json!(true);
    crate::sessions::enqueue(&state, &V::Null, &mut task, &input)?;
    task["busy"] = V::Null;
    let resume = json!({"body":"more"});
    assert!(crate::sessions::enqueue(&state, &V::Null, &mut task, &resume).is_err());
    assert_eq!(task["pending"].as_array().unwrap().len(), 1);
    task["assignment"] = json!({"roles":{"plan":"on"}});
    crate::sessions::enqueue(&state, &V::Null, &mut task, &resume)?;
    assert_eq!(task["pending"].as_array().unwrap().len(), 2);
    Ok(())
}

fn cp4_image() -> V {
    json!([{"name":"a.png","image":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z9sAAAAASUVORK5CYII="}])
}

#[test]
fn proposal_confirmation_is_exactly_once_and_revision_invalidates_proof() -> Result<()> {
    let x = Sandbox::new();
    let app = &x.app;
    let session =
        app.action(json!({"op":"conversation","pid":x.pid,"title":"outline","goal":"first"}))?;
    assert!(app
        .action(json!({"op":"approve","id":session["id"],"plan":"test"}))
        .is_err());
    let launch = json!({"op":"launch","id":session["id"],"updated":session["updated"],"title":"task","goal":"first","plan":"- [ ] ready","team":true});
    let task = app.action(launch.clone())?;
    assert!(app.action(launch).is_err());
    assert_eq!(task["origin"], session["id"]);
    assert_eq!(task["team"], true);
    let path = PathBuf::from(field(&task, "path"));
    fs::write(path.join("note.txt"), "change")?;
    let submitted = app.action(json!({"op":"submit","id":task["id"]}))?;
    let changed = app.action(
        json!({"op":"changeGoal","id":task["id"],"goal":"second","plan":"- [ ] revised"}),
    )?;
    assert_eq!(changed["revisions"][0]["sha"], submitted["sha"]);
    assert_eq!(changed["stage"], "work");
    assert_eq!(changed["sha"], "");
    assert_eq!(changed["steps"][0]["label"], "revised");
    assert!(app
        .action(json!({"op":"merge","id":task["id"],"sha":submitted["sha"],"submission":submitted["submission"]}))
        .is_err());
    Ok(())
}

#[test]
fn pause_restart_resume_and_reconcile_publication() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("pause");
    let dir = x.dir.path().join("data");
    let file = PathBuf::from(field(&t, "path")).join("note.txt");
    fs::write(&file, "ok")?;
    let task = x.app.action(
        json!({"op":"submit","id":t["id"],"command":"node -e \"setTimeout(()=>{},800)\""}),
    )?;
    x.app.action(json!({"op":"check","id":t["id"]}))?;
    x.app.action(json!({"op":"pause","id":t["id"]}))?;
    let paused = x.idle(&task);
    assert_eq!(paused["paused"], true);
    assert!(x
        .app
        .action(json!({"op":"step","index":0,"id":task["id"]}))
        .is_err());
    drop(x.app);
    let app = Desk::new(dir.clone())?;
    app.action(json!({"op":"resume","id":task["id"]}))?;
    let x = Sandbox { app, ..x };
    let checked = x.idle(&task);
    assert_eq!(checked["passed"], task["sha"], "{checked}");
    x.app
        .action(json!({"op":"step","index":0,"id":task["id"]}))?;
    drop(x.app);
    let f = dir.join("workspace.json");
    let mut state: V = serde_json::from_slice(&fs::read(&f)?)?;
    state["tasks"][0]["publishing"] = task["sha"].clone();
    state["tasks"][0]["busy"] = json!("integrate");
    fs::write(&f, serde_json::to_vec(&state)?)?;
    let app = Desk::new(dir.clone())?;
    let recover = json!({"op":"recover","id":task["id"]});
    // The branch is still at the base: the unfinished delivery is withdrawn, not marked merged.
    let first = app.action(recover.clone())?;
    assert_eq!(first["stage"], "review");
    assert!(first["publishing"].is_null());
    assert_eq!(git::head(&x.root)?, field(&task, "base"));
    // A merge that landed before its record was saved is recognised once.
    let (merge, paths) = git::prepare(&x.root, &task, field(&task, "sha"))?;
    git::integrate(&x.root, &task, &merge, &paths)?;
    drop(app);
    let mut state: V = serde_json::from_slice(&fs::read(&f)?)?;
    state["tasks"][0]["publishing"] = task["sha"].clone();
    state["tasks"][0]["mergeCommit"] = json!(merge);
    fs::write(&f, serde_json::to_vec(&state)?)?;
    let app = Desk::new(dir)?;
    let done = app.action(recover.clone())?;
    assert_eq!(done["stage"], "done");
    assert_eq!(done["merged"], json!(merge));
    assert!(app.action(recover).is_err());
    Ok(())
}

#[test]
fn decision_returns_to_original_lead_once() -> Result<()> {
    let x = Sandbox::new();
    let answers = [
        json!({"question":"选哪种格式？"}),
        json!({"jobs":[{"title":"write","write":["output.txt"]}]}),
        json!({"summary":"done","files":[{"path":"output.txt","content":"CSV"}]}),
    ];
    let (url, server) = fixture(
        answers
            .into_iter()
            .map(|v| {
                (
                    200,
                    json!({"choices":[{"message":{"content":v.to_string()}}]}).to_string(),
                )
            })
            .collect(),
    )?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"test","kind":"chat","model":"x","base":url}))?;
    x.app.action(json!({"op":"roles","build":p["id"]}))?;
    let t = x.work("format");
    x.app.action(json!({"op":"build","id":t["id"]}))?;
    let wait = x.idle(&t);
    assert_eq!(wait["question"], "选哪种格式？", "{wait}");
    let answer = json!({"op":"answer","id":t["id"],"body":"CSV","updated":wait["updated"]});
    x.app.action(answer.clone())?;
    assert!(x.app.action(answer).is_err());
    assert_eq!(x.idle(&t)["problem"], "");
    assert_eq!(
        fs::read_to_string(PathBuf::from(field(&t, "path")).join("output.txt"))?,
        "CSV"
    );
    assert!(server.join().unwrap()[1].contains("CSV"));
    Ok(())
}

#[test]
fn cancelled_queue_entry_releases_fifo_position() -> Result<()> {
    let scheduler = workflow::Scheduler::default();
    let token = process::Cancel::default();
    let mut permits = Vec::new();
    for k in ["a", "b", "c", "d"] {
        scheduler.enqueue(k);
        permits.push(scheduler.enter(k, &token)?);
    }
    scheduler.enqueue("cancel");
    scheduler.enqueue("next");
    let stop = process::Cancel::default();
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    assert!(scheduler.enter("cancel", &stop).is_err());
    permits.pop();
    let _next = scheduler.enter("next", &token)?;
    Ok(())
}

#[test]
fn failed_isolated_check_never_changes_target() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("isolated");
    fs::write(PathBuf::from(field(&t, "path")).join("add.txt"), "new")?;
    let t = x
        .app
        .action(json!({"op":"submit","id":t["id"],"command":"node -e \"process.exit(9)\""}))?;
    let result = delivery::isolate(
        &x.app.home,
        &x.root,
        &t,
        &process::Cancel::default(),
        &|_| {},
    );
    assert!(result.is_err());
    assert_eq!(git::head(&x.root)?, t["base"]);
    assert!(!git::git(&x.root, &["worktree", "list"])?.contains("checks/"));
    git::verified(&t)
}

#[test]
fn resource_scope_and_read_only_project_files() -> Result<()> {
    let x = Sandbox::new();
    let note = x.app.action(
        json!({"op":"note","role":"plan","pid":x.pid,"title":"names","body":"use snake_case"}),
    )?;
    let s = x.app.action(json!({"op":"state"}))?;
    let p = &s["projects"][0];
    assert!(agents::context(&s, &V::Null, p, "chat").contains("snake_case"));
    assert!(!agents::context(&s, &V::Null, p, "build").contains("snake_case"));
    assert!(
        !agents::context(&s, &V::Null, &json!({"id":"different"}), "plan").contains("snake_case")
    );
    let mut save = note.clone();
    save["op"] = json!("note");
    let mut updated = x.app.action(save.clone())?;
    assert!(x.app.action(save).is_err());
    updated["op"] = json!("deleteNote");
    x.app.action(updated)?;
    let read = |name: &str| {
        x.app
            .action(json!({"op":"readFile","pid":x.pid,"path":name}))
    };
    fs::write(PathBuf::from(&x.root).join(".env"), "secret")?;
    fs::write(PathBuf::from(&x.root).join("draft.txt"), "draft")?;
    assert_eq!(read("base.txt")?, "baseline");
    assert_eq!(read("draft.txt")?, "draft");
    for bad in [".env", "../base.txt", ".git/config", "base.txt:bad"] {
        assert!(read(bad).is_err());
    }
    Ok(())
}

#[test]
fn stopped_project_and_recycle_are_durable() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("retain");
    let trash = x.app.action(json!({"op":"trash","id":t["id"]}))?;
    assert!(trash["deleted"].is_number());
    assert!(x.app.action(json!({"op":"submit","id":t["id"]})).is_err());
    x.app
        .action(json!({"op":"switchProject","pid":x.pid,"stopped":true}))?;
    drop(x.app);
    let app = Desk::new(x.dir.path().join("data"))?;
    let s = app.action(json!({"op":"state"}))?;
    assert!(s["tasks"][0]["deleted"].is_number());
    assert_eq!(s["projects"][0]["stopped"], true);
    let restore = app.action(json!({"op":"restore","id":t["id"]}))?;
    assert_eq!(restore["stage"], "work");
    assert!(app
        .action(json!({"op":"create","pid":x.pid,"title":"bad","goal":"bad"}))
        .is_err());
    app.action(json!({"op":"switchProject","pid":x.pid,"stopped":false}))?;
    let removed = app.action(json!({"op":"trash","id":t["id"]}))?;
    assert!(app.action(json!({"op":"purge","id":t["id"]})).is_err());
    app.action(json!({"op":"purge","id":t["id"],"updated":removed["updated"],"confirm":t["id"]}))?;
    assert!(PathBuf::from(field(&t, "path")).exists());
    assert_eq!(app.action(json!({"op":"state"}))?["tasks"], json!([]));
    Ok(())
}

#[test]
fn locked_target_preserves_files_and_retry_merges_once() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("index");
    fs::write(
        PathBuf::from(field(&t, "path")).join("base.txt"),
        "candidate",
    )?;
    let t = x.app.action(json!({"op":"submit","id":t["id"]}))?;
    x.app.action(json!({"op":"step","id":t["id"],"index":0}))?;
    let merge = json!({"op":"merge","id":t["id"],"sha":t["sha"],"submission":t["submission"]});
    let lock = PathBuf::from(&x.root).join(".git/index.lock");
    fs::write(&lock, "held by test")?;
    assert!(x.app.action(merge.clone()).is_err());
    assert_eq!(fs::read_to_string(&lock)?, "held by test");
    assert_eq!(
        fs::read_to_string(PathBuf::from(&x.root).join("base.txt"))?,
        "baseline"
    );
    assert_eq!(git::head(&x.root)?, t["base"]);
    fs::remove_file(lock)?;
    let result = x.app.action(merge.clone())?;
    assert_eq!(result["stage"], "done");
    assert!(x.app.action(merge).is_err());
    Ok(())
}

#[test]
fn second_task_sync_requires_fresh_review_and_retains_both_changes() -> Result<()> {
    let x = Sandbox::new();
    let first = x.work("first");
    let second = x.work("second");
    let prepare = |t: &V, name: &str| -> Result<V> {
        fs::write(PathBuf::from(field(t, "path")).join(name), name)?;
        x.app.action(json!({"op":"step","id":t["id"],"index":0}))?;
        x.app.action(json!({"op":"submit","id":t["id"]}))
    };
    let merge = |t: &V| {
        x.app
            .action(json!({"op":"merge","id":t["id"],"sha":t["sha"],"submission":t["submission"]}))
    };
    let a = prepare(&first, "a.txt")?;
    let b = prepare(&second, "b.txt")?;
    let merged_a = merge(&a)?;
    assert!(merge(&b).is_err());
    let synced = x.app.action(json!({"op":"sync","id":b["id"]}))?;
    assert_eq!(synced["base"], merged_a["merged"]);
    assert!(merge(&b).is_err());
    let next = x.app.action(json!({"op":"submit","id":b["id"]}))?;
    assert_ne!(next["sha"], b["sha"]);
    merge(&next)?;
    for name in ["a.txt", "b.txt"] {
        assert_eq!(fs::read_to_string(PathBuf::from(&x.root).join(name))?, name);
    }
    let graph = x.app.action(json!({"op":"history","pid":x.pid}))?;
    assert_eq!(graph["commits"][0]["parents"].as_array().unwrap().len(), 2);
    Ok(())
}

#[test]
fn main_to_verified_automatic_delivery() -> Result<()> {
    let x = Sandbox::new();
    let response = |v: String| {
        (
            200,
            json!({"choices":[{"message":{"content":v}}],"usage":{"total_tokens":3}}).to_string(),
        )
    };
    let (url, server) = fixture(vec![
        response("确认要添加文档".into()),
        response("- [ ] 核对结果".into()),
        response(json!({"jobs":[{"title":"create","write":["answer.txt"]}]}).to_string()),
        response(
            json!({"summary":"ok","files":[{"path":"answer.txt","content":"verified"}]})
                .to_string(),
        ),
        response("review".into()),
        response("VERDICT: PASS".into()),
    ])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"test","kind":"chat","model":"x","base":url}))?;
    x.app
        .action(json!({"op":"roles","plan":p["id"],"build":p["id"],"review":p["id"]}))?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"new","goal":"make file"}))?;
    x.app
        .action(json!({"op":"chat","id":main["id"],"body":"new document"}))?;
    x.idle(&main);
    x.app.action(json!({"op":"plan","id":main["id"]}))?;
    let ready = x.idle(&main);
    let cmd = if cfg!(windows) {
        "findstr verified answer.txt"
    } else {
        "grep verified answer.txt"
    };
    let t=x.app.action(json!({"op":"launch","id":main["id"],"updated":ready["updated"],"title":"new","goal":"make file","plan":ready["plan"],"command":cmd}))?;
    x.app
        .action(json!({"op":"pipeline","id":t["id"],"team":true,"command":cmd}))?;
    let candidate = x.idle(&t);
    assert_eq!(candidate["stage"], "review", "{candidate}");
    x.app.action(json!({"op":"step","id":t["id"],"index":0}))?;
    x.app
        .action(json!({"op":"deliver","id":t["id"],"sha":candidate["sha"],"submission":candidate["submission"]}))?;
    let done = x.idle(&t);
    assert_eq!(done["stage"], "done", "{done}");
    for k in ["passed", "isolatedPass", "integratedPass"] {
        assert_eq!(done[k], candidate["sha"], "{done}");
    }
    landed(&x.root, &done["merged"], &candidate["sha"]);
    assert!(server.join().unwrap()[2].contains("new document"));
    Ok(())
}

fn local_model(x: &Sandbox, replies: &[&str]) -> Result<thread::JoinHandle<Vec<String>>> {
    let (url, server) = fixture(
        replies
            .iter()
            .map(|v| {
                (
                    200,
                    json!({"choices":[{"message":{"content":v}}],"usage":{"total_tokens":3}})
                        .to_string(),
                )
            })
            .collect(),
    )?;
    let profile = x
        .app
        .action(json!({"op":"profile","name":"test","kind":"chat","model":"x","base":url}))?;
    let key = &profile["id"];
    x.app
        .action(json!({"op":"roles","plan":key,"build":key,"review":key}))?;
    Ok(server)
}

#[test]
fn ship_only_after_explicit_consent_and_item_evidence() -> Result<()> {
    for pass in [true, false] {
        let x = Sandbox::new();
        let t = x.work("ship");
        let head = git::head(&x.root)?;
        let mut d = json!({"op":"ship","id":t["id"],"updated":t["updated"],"nonWeb":true,"command":if cfg!(windows){"findstr verified answer.txt"}else{"grep verified answer.txt"}});
        assert!(x.app.action(d.clone()).is_err());
        d["authorize"] = json!(true);
        let server = local_model(
            &x,
            &[
                r#"{"jobs":[{"title":"create","write":["answer.txt"]}]}"#,
                r#"{"summary":"ok","files":[{"path":"answer.txt","content":"verified"}]}"#,
                if pass {
                    "1. answer.txt contains verified\nVERDICT: PASS"
                } else {
                    "VERDICT: PASS"
                },
            ],
        )?;
        x.app.action(d)?;
        let done = x.idle(&t);
        if pass {
            assert_eq!(done["stage"], "done", "{done}");
            assert_eq!(done["steps"][0]["proof"], "answer.txt contains verified");
            for key in ["passed", "isolatedPass", "integratedPass"] {
                assert_eq!(done[key], done["sha"]);
            }
            landed(&x.root, &done["merged"], &done["sha"]);
        } else {
            assert_eq!(done["stage"], "review", "{done}");
            assert!(field(&done, "problem").contains("逐项证据"), "{done}");
            assert_eq!(git::head(&x.root)?, head);
        }
        assert_eq!(server.join().unwrap().len(), 3);
    }
    Ok(())
}

#[test]
fn immutable_snapshot_and_archived_history() -> Result<()> {
    let x = Sandbox::new();
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"private"}))?;
    let mut d = json!({"op":"publishPlan","id":main["id"],"updated":main["updated"],"title":"test","change":"Add PDF","plan":"- [ ] run","goal":"first","command":"echo ok"});
    let session = x.app.action(d.clone())?;
    let snap = &session["proposals"][0];
    assert!(field(snap, "id").starts_with("T-add-pdf-"));
    d["updated"] = session["updated"].clone();
    d["proposal"] = snap["id"].clone();
    d["op"] = json!("launch");
    d["plan"] = json!("tampered");
    assert!(x.app.action(d.clone()).is_err());
    d["plan"] = snap["plan"].clone();
    d["spec"] = json!(true);
    let child = x.app.action(d.clone())?;
    assert_eq!(child["snapshot"], *snap);
    for (key, text) in snap["documents"].as_object().unwrap() {
        let path = PathBuf::from(field(&child, "path"))
            .join(field(&child, "spec"))
            .join(key);
        assert_eq!(fs::read_to_string(path)?, *text);
    }
    assert!(x.app.action(d).is_err());
    let archived = x.app.action(json!({"op":"archive","id":main["id"]}))?;
    x.app
        .action(json!({"op":"conversation","pid":x.pid,"title":"another","goal":"g"}))?;
    let delete = json!({"op":"deleteConversation","id":main["id"],"updated":archived["updated"],"confirm":main["id"]});
    assert!(x
        .app
        .action(delete.clone())
        .unwrap_err()
        .to_string()
        .contains("未完成任务"));
    x.app
        .action(json!({"op":"trash","pid":x.pid,"id":child["id"],"updated":child["updated"]}))?;
    assert!(x
        .app
        .action(delete.clone())
        .unwrap_err()
        .to_string()
        .contains("未完成任务"));
    // Reopen a saved history where this work has subsequently completed.
    drop(x.app);
    let home = x.dir.path().join("data");
    let path = home.join("workspace.json");
    let mut saved: V = serde_json::from_slice(&fs::read(&path)?)?;
    let done = saved["tasks"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["id"] == child["id"])
        .unwrap();
    done["stage"] = json!("done");
    done["deleted"] = V::Null;
    fs::write(path, serde_json::to_vec(&saved)?)?;
    let app = Desk::new(home)?;
    app.action(delete)?;
    let state = app.action(json!({"op":"state"}))?;
    let rows = state["tasks"].as_array().unwrap();
    assert!(!rows.iter().any(|r| r["id"] == main["id"]));
    assert_eq!(
        rows.iter().find(|r| r["id"] == child["id"]).unwrap()["snapshot"],
        *snap
    );
    Ok(())
}

#[test]
fn delete_main_checks_project_confirmation_version_and_last_session() -> Result<()> {
    let x = Sandbox::new();
    let create = || {
        x.app
            .action(json!({"op":"conversation","pid":x.pid,"title":"topic","goal":"g"}))
    };
    let a = create()?;
    let request = |row: &V| json!({"op":"deleteConversation","pid":x.pid,"id":row["id"],"updated":row["updated"],"confirm":row["id"]});
    let b = create()?;
    for key in ["confirm", "updated", "pid"] {
        let mut bad = request(&a);
        bad[key] = json!("other");
        assert!(x.app.action(bad).is_err());
    }
    let home = x.dir.path().join("data");
    {
        let _block = super::persist_tests::Blocked::new(&home);
        assert!(x.app.action(request(&a)).is_err());
    }
    x.app.action(request(&a))?;
    let last = x.app.action(json!({"op":"archive","id":b["id"]}))?;
    assert!(x
        .app
        .action(request(&last))
        .unwrap_err()
        .to_string()
        .contains("最后一个"));
    drop(x.app);
    let state = Desk::new(home)?.action(json!({"op":"state"}))?;
    assert_eq!(state["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(state["tasks"][0]["id"], b["id"]);
    Ok(())
}

#[test]
fn delete_main_distinguishes_questions_from_actions() -> Result<()> {
    let mut t = json!({"id":"a","pid":"p","main":true,"chat":[{"by":"Main","body":"A or B?"}]});
    let mut state = json!({"tasks":[t,{"id":"b","pid":"other","main":true}]});
    assert!(sessions::check_delete(&state, &t).is_err());
    state["tasks"][1]["pid"] = json!("p");
    sessions::check_delete(&state, &t)?;
    t["scope"] = json!("review");
    assert!(sessions::check_delete(&state, &t).is_err());
    t["scope"] = V::Null;
    t["pending"] = json!([{"body":"queued"}]);
    assert!(sessions::check_delete(&state, &t).is_err());
    t["pending"] = json!([]);
    t["chat"][0]["suggestion"] = json!({"body":"remember"});
    assert!(sessions::check_delete(&state, &t).is_err());
    t["chat"][0]["decision"] = json!(false);
    sessions::check_delete(&state, &t)?;
    Ok(())
}

#[test]
fn delete_main_refuses_an_outstanding_proposal() -> Result<()> {
    let x = Sandbox::new();
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"topic","goal":"g"}))?;
    x.app
        .action(json!({"op":"conversation","pid":x.pid,"title":"other","goal":"g"}))?;
    x.app.action(json!({"op":"publishPlan","id":main["id"],"updated":main["updated"],"title":"topic","plan":"- [ ] test","goal":"g"}))?;
    let row = x.app.action(json!({"op":"archive","id":main["id"]}))?;
    assert!(x.app.action(json!({"op":"deleteConversation","id":row["id"],"confirm":row["id"],"updated":row["updated"]})).unwrap_err().to_string().contains("提案"));
    Ok(())
}

#[test]
fn prototype_must_match_an_entire_published_variant() -> Result<()> {
    let mut t = json!({"id":"chat-a","main":true,"chat":[]});
    sessions::reply(&mut t, "example\n```html\n<p>original</p>\n```");
    let mut d = json!({"title":"test","goal":"check","plan":"- [ ] demo","prototype":"original"});
    assert!(sessions::proposal(&t, &d).is_err());
    let mut other = json!({"id":"chat-b","main":true,"chat":[]});
    sessions::reply(&mut other, "example\n```html\n<p>original</p>\n```");
    let card = &t["chat"][0]["designs"][0];
    let query = json!({"op":"prototype","id":"chat-a","message":t["chat"][0]["id"],"version":card["version"]});
    let mut state = t.clone();
    sessions::strip(&mut state);
    assert!(!state.to_string().contains("<p>original"));
    assert!(card["version"].is_string());
    assert!(!query["message"].is_null());
    d["prototype"] = t["designs"][0]["source"].clone();
    let snapshot = sessions::proposal(&t, &d)?;
    assert_eq!(snapshot["prototype"], d["prototype"]);
    assert!(sessions::proposal(&other, &d).is_err());
    Ok(())
}

#[test]
fn prototype_revision_preserves_the_card_and_freezes_proposals() -> Result<()> {
    let mut t = json!({"id":"chat-a","main":true,"chat":[]});
    let reply = |html: &str| {
        format!(
            "draft\n```prototype\n{}\n```",
            json!({"card":"dashboard","name":"A","files":{"index.html":html,"css/view.css":"p{color:red}"}})
        )
    };
    sessions::reply(&mut t, &reply("<p>old</p>"));
    let first = t["designs"][0]["source"].clone();
    assert!(first.is_string());
    let d = json!({"title":"test","goal":"check","plan":"- [ ] demo","prototype":first});
    sessions::publish(&mut t, &d)?;
    sessions::reply(&mut t, &reply("<p>new</p>"));
    assert_eq!(t["proposals"][0]["prototype"], first);
    assert!(sessions::proposal(&t, &d).is_err());
    assert_eq!(t["chat"][0]["designs"][0]["revision"], 2);
    assert_eq!(t["chat"][0]["designs"].as_array().unwrap().len(), 1);
    assert!(t["chat"][1]["designs"].is_null());
    sessions::reply(
        &mut t,
        "\n```prototype\n{\"files\":{\"index.html\":\"bad\",\"../bad.css\":\"no\"}}\n```",
    );
    assert_eq!(t["designs"].as_array().unwrap().len(), 2);
    Ok(())
}

#[test]
fn chat_input_tracks_task_worktree_and_freezes_accepted_text() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("local files");
    let folder = PathBuf::from(field(&t, "path"));
    fs::write(folder.join("base.txt"), "task only")?;
    fs::write(folder.join("task.txt"), "new")?;
    git::git(field(&t, "path"), &["add", "task.txt"])?;
    let files = x
        .app
        .action(json!({"op":"contextFiles","pid":x.pid,"id":t["id"]}))?;
    assert!(files.as_array().unwrap().contains(&json!("task.txt")));
    assert!(x
        .app
        .action(json!({"op":"contextFiles","pid":x.pid,"id":"missing"}))
        .is_err());
    let req = |paths: V| json!({"op":"chat","id":t["id"],"body":"check","paths":paths});
    for paths in [
        json!([".git/config"]),
        json!(["../base.txt"]),
        json!(["base.txt", "base.txt"]),
        json!([".env"]),
        json!(["untracked.txt"]),
    ] {
        assert!(x.app.action(req(paths)).is_err());
    }
    let server = local_model(&x, &["ack"])?;
    x.app.action(req(json!(["base.txt"])))?;
    let row = x.idle(&t);
    assert!(server.join().unwrap()[0].contains("task only"));
    fs::write(folder.join("base.txt"), "later")?;
    let item =
        json!({"op":"material","pid":x.pid,"id":t["id"],"message":row["chat"][0]["id"],"index":0});
    assert_eq!(x.app.action(item.clone())?["body"], "task only");
    assert!(x.app.action(json!({"pid":"other","op":"material","id":t["id"],"message":row["chat"][0]["id"],"index":0})).is_err());
    drop(x.app);
    assert_eq!(
        Desk::new(x.dir.path().join("data"))?.action(item)?["body"],
        "task only"
    );
    Ok(())
}

#[test]
fn chat_input_attachment_limits_and_attachment_only() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut t = json!({});
    let enqueue = |t: &mut V, refs: V| {
        sessions::enqueue(
            &json!({}),
            &json!({}),
            t,
            &json!({"body":"","references":refs}),
        )
    };
    let mb = 1024 * 1024;
    enqueue(&mut t, json!([{"name":"a.txt","body":"a".repeat(mb)}]))?;
    assert_eq!(t["pending"][0]["body"], "");
    let image = |n| {
        let mut data = vec![0; n];
        data[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        json!({"name":"a.png","image":format!("data:image/png;base64,{}",STANDARD.encode(data))})
    };
    enqueue(&mut t, json!([image(5 * mb), image(5 * mb)]))?;
    for files in [
        json!([]),
        json!([{"name":"a.txt","body":"a".repeat(mb+1)}]),
        json!([image(5 * mb + 1)]),
        json!([image(5*mb),image(5*mb),{"name":"extra","body":"x"}]),
        json!([{"name":"x.png","image":"data:image/png;base64,AQID"}]),
        json!([{"name":"x.pdf","body":"%PDF"}]),
        json!([{"name":"x.docx","body":"abc"}]),
        json!([{"name":"x.zip","body":"abcd"}]),
        json!(vec![json!({"name":"a","body":"x"}); 6]),
    ] {
        assert!(enqueue(&mut t, files).is_err());
    }
    assert_eq!(t["pending"].as_array().unwrap().len(), 2);
    Ok(())
}

#[test]
fn chat_batches_preserve_order_scope_and_consent() -> Result<()> {
    let x = Sandbox::new();
    let skill = x.app.action(
        json!({"op":"skill","pid":x.pid,"name":"专用","body":"SESSION_ONLY_TAG","enabled":false}),
    )?;
    let main = x.app.action(
        json!({"op":"conversation","pid":x.pid,"title":"private title","goal":"private goal"}),
    )?;
    let server = local_model(
        &x,
        &[
            "DELAY_FIRST_TEST_TURN",
            r#"{"answer":"ok","suggestMemory":{"title":"hint","body":"private note"}}"#,
            "last",
        ],
    )?;
    for req in [
        json!({"op":"chat","id":main["id"],"body":"alpha"}),
        json!({"op":"chat","id":main["id"],"body":"beta","paths":["base.txt"],"skill":skill["id"]}),
        json!({"op":"chat","id":main["id"],"body":"gamma"}),
    ] {
        x.app.action(req)?;
    }
    let t = x.idle(&main);
    assert_eq!(t["chat"].as_array().unwrap().len(), 5, "{t}");
    assert_eq!(t["chat"][2]["body"], "beta");
    assert_eq!(t["chat"][3]["body"], "gamma");
    assert!(t["chat"][2]["material"][0]["body"].is_null());
    assert_eq!(x.app.action(json!({"op":"state"}))?["notes"], json!([]));
    let yes = json!({"op":"decideNote","id":main["id"],"updated":t["updated"],"message":t["chat"][4]["id"],"accept":true});
    x.app.action(yes.clone())?;
    assert!(x.app.action(yes).is_err());
    x.app
        .action(json!({"op":"chat","id":main["id"],"body":"delta"}))?;
    x.idle(&main);
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 3);
    assert!(!calls[0].contains("beta"));
    assert!(calls[1].contains("SESSION_ONLY_TAG") && calls[1].contains("baseline"));
    assert!(calls[2].contains("private note") && !calls[2].contains("SESSION_ONLY_TAG"));
    let report = x
        .app
        .action(json!({"op":"diagnostics","pid":x.pid}))?
        .to_string();
    for key in ["private", "baseline", "alpha", "SESSION_ONLY_TAG"] {
        assert!(!report.contains(key));
    }
    Ok(())
}

#[test]
fn model_observations_are_read_only_and_bounded() -> Result<()> {
    let x = Sandbox::new();
    fs::write(PathBuf::from(&x.root).join("secret.txt"), "private")?;
    for bad in [
        json!({"tool":"read","path":"secret.txt"}),
        json!({"tool":"read","path":"../secret"}),
        json!({"tool":"shell"}),
    ] {
        assert!(tools::observe(&x.root, &bad).is_err());
    }
    assert_eq!(
        tools::observe(&x.root, &json!({"tool":"search","query":"baseline"}))?[0]["path"],
        "base.txt"
    );
    x.app
        .action(json!({"op":"project","pid":x.pid,"tools":true}))?;
    let server = local_model(&x, &[r#"{"tool":"read","path":"base.txt"}"#, "done"])?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"verify"}))?;
    x.app
        .action(json!({"op":"chat","id":main["id"],"body":"read it"}))?;
    let t = x.idle(&main);
    assert_eq!(t["chat"][1]["body"], "done", "{t}");
    assert_eq!(t["tokens"], 6);
    let calls = server.join().unwrap();
    assert!(calls[1].contains("baseline"));
    Ok(())
}

#[test]
fn truncated_prose_continues_once_and_never_executes_partial_json() -> Result<()> {
    let x = Sandbox::new();
    let cut = |answer: &str| {
        (200,json!({"choices":[{"finish_reason":"length","message":{"content":answer}}],"usage":{"total_tokens":2}}).to_string())
    };
    let (url, server) = fixture(vec![
        cut("alpha "),
        (
            200,
            json!({"choices":[{"message":{"content":"beta"}}],"usage":{"total_tokens":2}})
                .to_string(),
        ),
        cut(r#"{"tool":"read","path":"ba"#),
        cut("once"),
        cut("twice"),
    ])?;
    let profile = x
        .app
        .action(json!({"op":"profile","name":"test","kind":"chat","model":"x","base":url}))?;
    x.app.action(
        json!({"op":"roles","plan":profile["id"],"build":profile["id"],"review":profile["id"]}),
    )?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"qa"}))?;
    for (i, msg) in ["first", "second", "third"].iter().enumerate() {
        x.app
            .action(json!({"op":"chat","id":main["id"],"body":msg}))?;
        let t = x.idle(&main);
        if i == 0 {
            assert_eq!(t["chat"][1]["body"], "alpha beta", "{t}");
            assert_eq!(t["tokens"], 4);
        } else {
            assert!(field(&t, "problem").contains("截断"), "{t}");
        }
    }
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 5);
    assert!(calls[1].contains("alpha "));
    Ok(())
}

#[test]
fn restart_only_runs_unfinished_worker_and_checks_each_input() -> Result<()> {
    for conflict in [false, true] {
        let x = Sandbox::new();
        let t = x.work("resume");
        let dir = x.dir.path().join("data");
        let path = PathBuf::from(field(&t, "path"));
        let server = local_model(
            &x,
            if conflict {
                &[]
            } else {
                &[r#"{"summary":"second","files":[{"path":"b.txt","content":"written"}]}"#]
            },
        )?;
        drop(x.app);
        let f = dir.join("workspace.json");
        let mut s: V = serde_json::from_slice(&fs::read(&f)?)?;
        let item = &mut s["tasks"][0];
        item["team"] = json!(true);
        item["job"] = json!({"op":"build"});
        item["busy"] = json!("build");
        item["next"] = json!("build");
        item["workers"] = json!({
        "head":t["base"],"tokens":7,"active":[1],
        "definition":{"jobs":[{"title":"first","write":["a.txt"],"read":["base.txt"]},{"title":"second","write":["b.txt"],"after":[0]}]},
        "original":{"a.txt":null,"b.txt":null,"base.txt":"baseline"},
        "done":{"0":{"summary":"created","files":[{"path":"a.txt","content":"RECOVERED_FIRST"}]}}
        });
        fs::write(&f, serde_json::to_vec(&s)?)?;
        if conflict {
            fs::write(path.join("base.txt"), "manual")?;
        }
        let app = Desk::new(dir)?;
        app.action(json!({"op":"resume","id":t["id"]}))?;
        let x = Sandbox { app, ..x };
        let end = x.idle(&t);
        if conflict {
            assert!(field(&end, "problem").contains("文件发生变化"), "{end}");
            assert!(!path.join("a.txt").exists());
            assert_eq!(fs::read_to_string(path.join("base.txt"))?, "manual");
        } else {
            assert_eq!(end["workers"]["published"], true, "{end}");
            assert_eq!(end["tokens"], 10);
            assert_eq!(fs::read_to_string(path.join("a.txt"))?, "RECOVERED_FIRST");
            assert_eq!(fs::read_to_string(path.join("b.txt"))?, "written");
            let calls = server.join().unwrap();
            assert_eq!(calls.len(), 1);
            assert!(calls[0].contains("RECOVERED_FIRST"));
        }
    }
    Ok(())
}

#[test]
fn team_snapshot_survives_preset_and_skill_changes() -> Result<()> {
    let x = Sandbox::new();
    let app = &x.app;
    let off=app.action(json!({"op":"skill","pid":x.pid,"name":"plan","body":"private instruction","enabled":false,"roles":[]}))?;
    let preset = app.action(json!({"op":"preset","name":"demo"}))?;
    assert!(app.action(json!({"op":"preset","name":"Demo"})).is_err());
    let main =
        app.action(json!({"op":"conversation","pid":x.pid,"title":"outline","goal":"first"}))?;
    let mut launch = json!({"op":"launch","id":main["id"],"updated":main["updated"],"preset":preset["id"],"title":"task","goal":"first","plan":"- [ ] ready","skillIds":{"lead":["not-a-skill"]}});
    assert!(app.action(launch.clone()).is_err());
    launch["skillIds"]["lead"] = json!([off["id"]]);
    let t = app.action(launch)?;
    assert_eq!(t["assignment"]["skills"][0]["body"], "private instruction");
    assert_eq!(t["assignment"]["skills"][0]["roles"], json!(["lead"]));
    assert!(x.idle(&t)["assignment"]["skills"][0]["body"].is_null());
    let update = json!({"op":"preset","name":"edit","id":preset["id"],"updated":preset["updated"]});
    app.action(update.clone())?;
    assert!(app.action(update).is_err());
    app.action(json!({"op":"removeSkill","id":off["id"]}))?;
    app.action(json!({"op":"removePreset","id":preset["id"]}))?;
    assert_eq!(x.idle(&t)["assignment"]["name"], "demo");
    Ok(())
}

#[test]
fn explore_confirm_and_publish_does_not_create_a_worktree() -> Result<()> {
    let x = Sandbox::new();
    let app = &x.app;
    let server = local_model(&x, &["Only change topic page", "- [ ] verify topic"])?;
    let main =
        app.action(json!({"op":"conversation","pid":x.pid,"title":"topic","goal":"first"}))?;
    app.action(json!({"op":"plan","id":main["id"],"explore":true}))?;
    let scope = x.idle(&main);
    assert!(scope["scope"].is_string(), "{scope}");
    assert!(app
        .action(json!({"op":"plan","id":main["id"],"scope":"old","updated":scope["updated"]}))
        .is_err());
    app.action(
        json!({"op":"plan","id":main["id"],"scope":scope["scope"],"updated":scope["updated"]}),
    )?;
    let published = x.idle(&main);
    assert_eq!(published["proposals"][0]["scope"], scope["scope"]);
    assert_eq!(published["proposal"], published["proposals"][0]["id"]);
    assert!(published["proposals"][0]["documents"]["tasks.md"].is_string());
    assert!(published["path"].is_null());
    assert_eq!(
        app.action(json!({"op":"state"}))?["tasks"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(server.join().unwrap()[1].contains("Only change topic page"));
    Ok(())
}
#[test]
fn selected_skills_are_inactive_and_duplicates_are_skipped() -> Result<()> {
    let x = Sandbox::new();
    let candidate =
        json!({"pid":x.pid,"source":"unit/SKILL.md","name":"skill","body":"do something"});
    let request = json!({"op":"loadSkills","items":[candidate,candidate]});
    assert_eq!(x.app.action(request.clone())?["added"], 1);
    assert_eq!(x.app.action(request)?["added"], 0);
    let view = x.app.action(json!({"op":"state"}))?;
    assert_eq!(view["skills"][0]["enabled"], false);
    Ok(())
}

#[test]
fn overlapping_jobs_are_serial_and_use_latest_staged_bytes() -> Result<()> {
    let x = Sandbox::new();
    let task = x.work("ordered writes");
    let server = local_model(
        &x,
        &[
            r#"{"jobs":[{"title":"first","write":["base.txt"]},{"title":"second","write":["base.txt"]}]}"#,
            r#"{"summary":"first","files":[{"path":"base.txt","content":"version-one"}]}"#,
            r#"{"summary":"second","files":[{"path":"base.txt","edits":[{"search":"one","replace":"two"}]}]}"#,
        ],
    )?;
    x.app
        .action(json!({"op":"build","id":task["id"],"team":true}))?;
    let result = x.idle(&task);
    assert_eq!(
        result["workers"]["jobs"][1]["after"],
        json!([0]),
        "{result}"
    );
    assert_eq!(
        fs::read_to_string(PathBuf::from(field(&task, "path")).join("base.txt"))?,
        "version-two"
    );
    assert!(server.join().unwrap()[2].contains("version-one"));
    Ok(())
}

#[test]
fn cp5_memory_types_used_versions_and_main_attention() -> Result<()> {
    let x = Sandbox::new();
    let note = |kind: &str, title: &str, body: &str| {
        x.app.action(
            json!({"op":"note","pid":x.pid,"role":"plan","kind":kind,"title":title,"body":body}),
        )
    };
    let pref = note("preference", "style", "use-teal")?;
    let index = note("reference", "reference", "read-on-demand")?;
    assert_eq!(index["kind"], "reference");
    assert!(note("unknown", "bad", "invalid").is_err());
    let (base,server)=fixture(vec![
        (200,json!({"choices":[{"message":{"content":json!({"tool":"memory","id":index["id"]}).to_string()}}]}).to_string()),
        (200,json!({"choices":[{"message":{"content":json!({"purpose":"attention","answer":"please check"}).to_string()}}]}).to_string())
    ])?;
    let model = x
        .app
        .action(json!({"op":"profile","name":"local","kind":"chat","model":"demo","base":base}))?;
    x.app.action(json!({"op":"roles","plan":model["id"]}))?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"g"}))?;
    x.app
        .action(json!({"op":"chat","id":main["id"],"body":"recall"}))?;
    let done = x.idle(&main);
    assert_eq!(done["chat"][1]["purpose"], "attention");
    let calls = server.join().unwrap();
    assert!(calls[0].contains("use-teal") && !calls[0].contains("read-on-demand"));
    assert!(calls[1].contains("read-on-demand"));
    let mut update = pref.clone();
    update["op"] = json!("note");
    update["body"] = json!("new value");
    x.app.action(update.clone())?;
    assert!(x.app.action(update).is_err());
    let view = x
        .app
        .action(json!({"op":"memoryUsage","pid":x.pid,"id":main["id"]}))?;
    let rows = view["rows"].as_array().unwrap();
    assert!(rows
        .iter()
        .any(|r| r["source"] == "auto" && r["body"] == "use-teal"));
    assert!(rows
        .iter()
        .any(|r| r["source"] == "index" && r["body"].is_null()));
    assert!(rows
        .iter()
        .any(|r| r["source"] == "read" && r["body"] == "read-on-demand"));
    assert!(x
        .app
        .action(json!({"op":"memoryUsage","pid":"other","id":main["id"]}))
        .is_err());
    Ok(())
}

#[test]
fn cp5_main_message_suggestions_cannot_self_approve_or_publish() -> Result<()> {
    let mut state = json!({"notes":[],"projects":[{"id":"p"}]});
    let mut t = json!({"main":true,"pid":"p","chat":[]});
    crate::sessions::reply(&mut t, r#"{"purpose":"completion","answer":"done"}"#);
    assert_eq!(t["chat"][0]["purpose"], "normal");
    crate::sessions::reply(
        &mut t,
        r#"{"suggestMemory":{"title":"idea","body":"details"}}"#,
    );
    let request = json!({"message":t["chat"][1]["id"],"accept":true});
    assert_eq!(state["notes"], json!([]));
    crate::sessions::decide_note(&mut state, &mut t, &request)?;
    assert!(crate::sessions::decide_note(&mut state, &mut t, &request).is_err());
    crate::sessions::reply(
        &mut t,
        r#"{"suggestMemory":{"title":"second","body":"details"}}"#,
    );
    let reject = json!({"message":t["chat"][2]["id"],"accept":false});
    crate::sessions::decide_note(&mut state, &mut t, &reject)?;
    assert_eq!(state["notes"].as_array().unwrap().len(), 1);
    Ok(())
}

#[test]
fn cp5_main_task_tools_and_project_skill_choice() -> Result<()> {
    let x = Sandbox::new();
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"sample","goal":"g"}))?;
    let trash = x
        .app
        .action(json!({"op":"trash","id":t["id"],"pid":x.pid}))?;
    let mut tag =
        json!({"op":"tags","id":t["id"],"pid":"foreign","tags":["red"],"updated":trash["updated"]});
    assert!(x.app.action(tag.clone()).is_err());
    tag["pid"] = json!(x.pid);
    x.app.action(tag.clone())?;
    assert!(x.app.action(tag).is_err());
    let state = x.app.action(json!({"op":"state"}))?;
    assert!(state["tasks"][0]["deleted"].is_number());
    assert_eq!(state["tasks"][0]["tags"], json!(["red"]));
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"main","goal":"g"}))?;
    let add = |pid: &str| {
        x.app.action(json!({"op":"skill","pid":pid,"name":"notes","body":format!("notes-{pid}-unique"),"enabled":false,"roles":["plan"]}))
    };
    let global = add("")?;
    let local = add(&x.pid)?;
    let choose = |item: &V, previous: &str| {
        x.app.action(json!({"op":"mainSkill","id":main["id"],"pid":x.pid,"skill":item["id"],"name":item["name"],"revision":item["revision"],"previous":previous}))
    };
    choose(&global, "")?;
    assert!(choose(&local, "").is_err());
    choose(&local, field(&global, "id"))?;
    let state = x.app.action(json!({"op":"state"}))?;
    let context = agents::context(&state, &main, &state["projects"][0], "chat");
    assert!(context.contains(field(&local, "body")) && !context.contains(field(&global, "body")));
    assert!(
        !agents::context(&state, &main, &state["projects"][0], "build")
            .contains(field(&local, "body"))
    );
    assert!(
        !agents::context(&state, &main, &json!({"id":"other"}), "chat")
            .contains(field(&local, "body"))
    );
    Ok(())
}

#[test]
fn cp6_project_role_matrix_and_frozen_assignment() -> Result<()> {
    let x = Sandbox::new();
    let app = &x.app;
    let add = |pid: &str| {
        app.action(json!({"op":"skill","pid":pid,"name":"matrix","body":format!("matrix::{pid}::body"),"enabled":true,"roles":["build"]}))
    };
    let global = add("")?;
    let local = add(&x.pid)?;
    let select = |item: &V, role: &str, previous: V, active: bool| {
        app.action(json!({"op":"roleSkill","pid":x.pid,"role":role,"skill":item["id"],"name":item["name"],"revision":item["revision"],"previous":previous,"active":active}))
    };
    select(&global, "lead", V::Null, true)?;
    assert!(select(&local, "lead", V::Null, true).is_err());
    assert!(select(&local, "unknown", V::Null, true).is_err());
    select(&local, "build", V::Null, true)?;
    let state = app.action(json!({"op":"state"}))?;
    let p = &state["projects"][0];
    let frozen = crate::sessions::assignment(&state, &p["id"], &json!({}))?;
    assert_eq!(frozen["skills"].as_array().unwrap().len(), 2);
    assert_eq!(frozen["skills"][0]["id"], global["id"]);
    assert_eq!(frozen["skills"][1]["id"], local["id"]);
    let lead = agents::context(&state, &V::Null, p, "lead");
    assert!(lead.contains(field(&global, "body")) && !lead.contains(field(&local, "body")));
    select(&global, "lead", global["id"].clone(), false)?;
    select(&local, "build", local["id"].clone(), false)?;
    let next = app.action(json!({"op":"state"}))?;
    let p = &next["projects"][0];
    assert!(
        crate::sessions::assignment(&next, &p["id"], &json!({}))?["skills"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let settings = json!({"skills":frozen["skills"]});
    assert!(
        agents::context(&settings, &json!({"assignment":frozen}), p, "build")
            .contains(field(&local, "body"))
    );
    assert!(!agents::context(&next, &V::Null, p, "build").contains("matrix::"));
    assert!(
        agents::context(&next, &V::Null, &json!({"id":"other"}), "build")
            .contains(field(&global, "body"))
    );
    Ok(())
}

#[test]
fn cp7_directory_round_trip_and_conflicts() -> Result<()> {
    let x = Sandbox::new();
    let request = json!({"op":"importSkill","name":"example","files":[
        {"path":"SKILL.md","data":"IyBEZW1vDQo="},
        {"path":"references/deep/image.bin","data":"AP+A/w=="},
        {"path":"notes.txt","data":"aGk="}]});
    let item = x.app.action(request.clone())?;
    assert_eq!(item["enabled"], false);
    assert_eq!(item["roles"], json!([]));
    assert_eq!(item["body"], "# Demo\r\n");
    assert!(x.app.action(request.clone()).is_err());
    let read_file = |row: &V, path: &str| {
        x.app
            .action(json!({"op":"skillFile","id":row["id"],"revision":row["revision"],"path":path}))
    };
    assert_eq!(
        read_file(&item, "references/deep/image.bin")?["data"],
        "AP+A/w=="
    );
    assert!(!x
        .app
        .action(json!({"op":"state"}))?
        .to_string()
        .contains("AP+A/w=="));
    let update = |row: &V, path: &str, text: &str| {
        x.app.action(json!({"op":"saveSkillFile","id":row["id"],"revision":row["revision"],"path":path,"text":text}))
    };
    assert!(update(&item, "references/deep/image.bin", "lost").is_err());
    let next = update(&item, "notes.txt", "更新")?;
    assert!(update(&item, "notes.txt", "stale").is_err());
    assert!(read_file(&item, "notes.txt").is_err());
    assert_eq!(read_file(&next, "notes.txt")?["text"], "更新");
    assert!(x
        .app
        .action(json!({"op":"removeSkill","id":item["id"],"revision":item["revision"]}))
        .is_err());
    assert!(x.app.action(json!({"op":"removeSkillFile","id":next["id"],"revision":next["revision"],"path":"SKILL.md"})).is_err());
    let next = update(&next, "SKILL.md", "## Updated")?;
    assert_eq!(
        read_file(&next, "references/deep/image.bin")?["data"],
        "AP+A/w=="
    );
    let next=x.app.action(json!({"op":"removeSkillFile","id":next["id"],"revision":next["revision"],"path":"references"}))?;
    assert!(read_file(&next, "references/deep/image.bin").is_err());
    assert_eq!(read_file(&next, "notes.txt")?["text"], "更新");
    x.app
        .action(json!({"op":"removeSkill","id":next["id"],"revision":next["revision"]}))?;
    assert_ne!(item["id"], x.app.action(request)?["id"]);
    Ok(())
}

#[test]
fn cp7_reject_partial_or_oversize_directory() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let x = Sandbox::new();
    let main = json!({"path":"SKILL.md","data":"IyBEZW1v"});
    let attempt = |files: V| {
        x.app
            .action(json!({"op":"importSkill","name":"example","files":files}))
    };
    for path in [
        "../bad",
        "C:/file",
        "a/../b",
        "dir\\path",
        "SKILL.md",
        "skill.md",
        "SKILL.md/child",
        "aux.txt",
        "/etc/file",
        "a//b",
    ] {
        assert!(
            attempt(json!([main,{"path":path,"data":"YQ=="}])).is_err(),
            "{path}"
        );
    }
    assert!(attempt(json!([{"path":"sub/SKILL.md","data":"YQ=="}])).is_err());
    for data in ["", "IA==", "////", "not_base64"] {
        assert!(attempt(json!([{"path":"SKILL.md","data":data}])).is_err());
    }
    let mb = 1024 * 1024;
    let payload = |size| STANDARD.encode(vec![1u8; size]);
    assert!(attempt(json!([main,{"path":"large","data":payload(5*mb+1)}])).is_err());
    assert!(attempt(json!([main,{"path":"a","data":payload(4*mb)},{"path":"b","data":payload(4*mb)},{"path":"c","data":payload(4*mb)}])).is_err());
    assert_eq!(x.app.action(json!({"op":"state"}))?["skills"], json!([]));
    Ok(())
}

#[test]
fn cp7_failed_commit_and_inflight_edit_preserve_files() -> Result<()> {
    let x = Sandbox::new();
    let home = &x.app.home;
    let bundles = || {
        fs::read_dir(home)
            .unwrap()
            .flatten()
            .filter(|f| f.file_name().to_string_lossy().starts_with("skill-"))
            .count()
    };
    let import = json!({"op":"importSkill","name":"rules","files":[{"path":"SKILL.md","data":"cnVsZXM="},{"path":"data.txt","data":"b2xk"}]});
    let item = x.app.action(import.clone())?;
    let update = json!({"op":"saveSkillFile","id":item["id"],"revision":item["revision"],"path":"data.txt","text":"new"});
    let delete = json!({"op":"removeSkill","id":item["id"],"revision":item["revision"]});
    let read =
        json!({"op":"skillFile","id":item["id"],"revision":item["revision"],"path":"data.txt"});
    {
        let _blocked = persist_tests::Blocked::new(home);
        assert!(x.app.action(update.clone()).is_err());
        assert!(x.app.action(delete.clone()).is_err());
        assert_eq!(bundles(), 1);
        assert_eq!(x.app.action(read.clone())?["text"], "old");
    }
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"test"}))?;
    let server = local_model(&x, &["DELAY_FIRST_TEST_TURN"])?;
    x.app.action(json!({"op":"chat","id":main["id"],"body":"test","skill":item["id"],"skillRevision":item["revision"]}))?;
    assert!(x
        .app
        .action(update.clone())
        .unwrap_err()
        .to_string()
        .contains("使用中"));
    assert!(x.app.action(delete).is_err());
    x.idle(&main);
    assert_eq!(server.join().unwrap().len(), 1);
    let next = x.app.action(update)?;
    assert_eq!(bundles(), 1);
    assert_eq!(
        x.app.action(
            json!({"revision":next["revision"],"id":item["id"],"op":"skillFile","path":"data.txt"})
        )?["text"],
        "new"
    );
    Ok(())
}

#[test]
fn cp7_instructions_independent_and_revision_checked() -> Result<()> {
    let x = Sandbox::new();
    let get = || {
        x.app
            .action(json!({"op":"state"}))
            .map(|s| s["projects"][0].clone())
    };
    let set = |role: &str, body: &str, revision: V| {
        x.app.action(
            json!({"op":"instruction","pid":x.pid,"role":role,"body":body,"revision":revision}),
        )
    };
    let original = get()?;
    let saved = set("lead", "one", V::Null)?;
    set("build", "two", V::Null)?;
    assert!(set("lead", "stale", V::Null).is_err());
    assert!(set("other", "invalid", V::Null).is_err());
    assert!(x.app.action(json!({"op":"project","pid":x.pid,"version":original["version"],"instructions":{"lead":"stale"}})).is_err());
    x.app.action(
        json!({"op":"project","pid":x.pid,"version":original["version"],"notes":"hello"}),
    )?;
    let before = get()?;
    assert_eq!(before["instructions"]["lead"], "one");
    assert_eq!(before["instructions"]["build"], "two");
    set("lead", "", saved["revision"].clone())?;
    let after = get()?;
    assert_eq!(after["instructions"]["lead"], "");
    assert_eq!(after["instructions"]["build"], "two");
    assert_eq!(after["notes"], "hello");
    Ok(())
}

fn cp8_skill(x: &Sandbox) -> Result<V> {
    x.app
        .action(json!({"op":"importSkill","name":"style","files":[
        {"path":"SKILL.md","data":"UFJJVkFURV9NQUlO"},
        {"path":"references/color.txt","data":"UFJJVkFURV9SRUY="},
        {"path":"icon.bin","data":"AP+A/w=="}]}))
}
#[test]
fn cp8_only_index_until_requested() -> Result<()> {
    let x = Sandbox::new();
    let row = cp8_skill(&x)?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"test"}))?;
    x.app.action(json!({"op":"roleSkill","pid":x.pid,"role":"plan","skill":row["id"],"name":"style","revision":row["revision"],"previous":null,"active":true}))?;
    let mock = local_model(&x, &["ready"])?;
    x.app
        .action(json!({"op":"chat","id":main["id"],"body":"hello"}))?;
    x.idle(&main);
    let calls = mock.join().unwrap();
    assert!(
        !calls[0].contains("PRIVATE_MAIN"),
        "skill body was sent without a request"
    );
    assert!(calls[0].contains("references/color.txt") && calls[0].contains(field(&row, "id")));
    assert!(!calls[0].contains("PRIVATE_REF") && !calls[0].contains("icon.bin"));
    Ok(())
}

#[test]
fn cp8_task_retains_skill_revision_until_purge() -> Result<()> {
    let x = Sandbox::new();
    let item = cp8_skill(&x)?;
    let main = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"outline","goal":"first"}))?;
    let task=x.app.action(json!({"op":"launch","id":main["id"],"updated":main["updated"],"title":"task","goal":"first","plan":"- [ ] ready","skillIds":{"lead":[item["id"]]}}))?;
    let frozen = &task["assignment"]["skills"][0];
    assert_eq!(frozen["revision"], item["revision"]);
    let bundle = x
        .app
        .home
        .join(format!("skill-{}.json", field(&item, "bundle")));
    let changed=x.app.action(json!({"op":"saveSkillFile","id":item["id"],"revision":item["revision"],"path":"references/color.txt","text":"new"}))?;
    assert!(bundle.exists());
    x.app
        .action(json!({"op":"removeSkill","id":item["id"],"revision":changed["revision"]}))?;
    let trash = x
        .app
        .action(json!({"op":"trash","id":task["id"],"pid":x.pid}))?;
    assert!(bundle.exists());
    x.app.action(json!({"op":"purge","id":task["id"],"pid":x.pid,"confirm":task["id"],"updated":trash["updated"]}))?;
    assert!(!bundle.exists());
    Ok(())
}

#[test]
fn cp8_scoped_skill_reads_and_log() -> Result<()> {
    let x = Sandbox::new();
    let row = cp8_skill(&x)?;
    let state = x.app.action(json!({"op":"state"}))?;
    let mut p = state["projects"][0].clone();
    p["leadSkills"] = json!({"style":row["id"]});
    let lead = crate::skills::selected(&state, &V::Null, &p, "负责人");
    let worker = crate::skills::selected(&state, &V::Null, &p, "执行者 1");
    assert!(worker.is_empty());
    let call = json!({"tool":"skill","id":row["id"],"path":"references/color.txt"});
    assert!(crate::skills::observe(&x.app.home, &worker, &call, "执行者 1").is_err());
    assert_eq!(
        crate::skills::observe(&x.app.home, &lead, &call, "负责人")?.0["text"],
        "PRIVATE_REF"
    );
    for path in [
        "../SKILL.md",
        "icon.bin",
        "/etc/passwd",
        "references/../../.env",
        "references\\color.txt",
    ] {
        let bad = json!({"id":row["id"],"path":path});
        assert!(crate::skills::observe(&x.app.home, &lead, &bad, "负责人").is_err());
    }
    let mut other = row.clone();
    other["pid"] = json!("other");
    let s = json!({"skills":[other]});
    assert!(crate::skills::selected(&s, &V::Null, &p, "负责人").is_empty());
    let t = x.work("log");
    let mut enabled = row.clone();
    enabled["op"] = json!("skill");
    enabled["enabled"] = json!(true);
    enabled["roles"] = json!(["plan"]);
    let saved = x.app.action(enabled)?;
    let fetch = json!({"tool":"skill","id":row["id"],"path":"SKILL.md"}).to_string();
    let mock = local_model(&x, &[&fetch, &call.to_string(), "read complete"])?;
    x.app
        .action(json!({"op":"chat","id":t["id"],"body":"check"}))?;
    let done = x.idle(&t);
    assert_eq!(field(&done, "problem"), "", "{done}");
    let calls = mock.join().unwrap();
    assert_eq!(calls.len(), 3);
    assert!(!calls[0].contains("PRIVATE_MAIN"));
    assert!(calls[1].contains("PRIVATE_MAIN") && !calls[1].contains("PRIVATE_REF"));
    assert!(calls[2].contains("PRIVATE_REF"));
    let published = done["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["publicChars"].is_number())
        .expect("missing public event");
    assert_eq!(published["publicChars"], 13);
    assert_eq!(published["attemptId"], done["modelActivity"][2]["id"]);
    assert_eq!(published["actorId"], done["modelActivity"][2]["actorId"]);
    let query = json!({"op":"skillUsage","id":t["id"],"pid":x.pid});
    let usage = x.app.action(query)?;
    assert_eq!(usage["rows"].as_array().unwrap().len(), 2);
    assert_eq!(usage["rows"][1]["revision"], saved["revision"]);
    assert!(!usage.to_string().contains("PRIVATE_REF"));
    assert!(x
        .app
        .action(json!({"op":"skillUsage","id":t["id"],"pid":"other"}))
        .is_err());
    Ok(())
}

#[test]
fn cp8_delegation_requires_shared_assignment() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("delegate");
    let mut item = cp8_skill(&x)?;
    item["op"] = json!("skill");
    item["enabled"] = json!(true);
    item["roles"] = json!(["lead", "build"]);
    x.app.action(item.clone())?;
    let plan =
        json!({"jobs":[{"title":"write","write":["done.txt"],"skills":[item["id"]]}]}).to_string();
    let mock = local_model(
        &x,
        &[
            &plan,
            r#"{"summary":"done","files":[{"path":"done.txt","content":"hello"}]}"#,
        ],
    )?;
    x.app.action(json!({"op":"build","id":t["id"]}))?;
    let done = x.idle(&t);
    assert_eq!(field(&done, "problem"), "", "{done}");
    let calls = mock.join().unwrap();
    assert!(!calls[0].contains("PRIVATE_MAIN") && calls[1].contains("PRIVATE_MAIN"));
    let log = x
        .app
        .action(json!({"op":"skillUsage","id":t["id"],"pid":x.pid}))?;
    assert_eq!(log["rows"][0]["actor"], "执行者 1");
    assert_eq!(log["rows"][0]["source"], "delegated");
    Ok(())
}

#[test]
fn cp8_repeated_reads_stop_and_once_expires() -> Result<()> {
    let x = Sandbox::new();
    let row = cp8_skill(&x)?;
    let task = x.work("bounded");
    let call = json!({"tool":"skill","id":row["id"],"path":"references/color.txt"}).to_string();
    let mock = local_model(&x, &[&call, "complete", "next", &call, &call])?;
    let chat = |msg: &str, attach: bool| -> Result<V> {
        x.app.action(json!({"op":"chat","id":task["id"],"body":msg,"skill":if attach{row["id"].clone()}else{V::Null}}))?;
        Ok(x.idle(&task))
    };
    assert_eq!(field(&chat("once", true)?, "problem"), "");
    assert_eq!(field(&chat("again", false)?, "problem"), "");
    let failed = chat("repeat", true)?;
    assert!(field(&failed, "problem").contains("重复"), "{failed}");
    let calls = mock.join().unwrap();
    assert!(calls[0].contains("PRIVATE_MAIN") && calls[1].contains("PRIVATE_REF"));
    assert!(
        !calls[2].contains("PRIVATE_MAIN")
            && !calls[2].contains("PRIVATE_REF")
            && !calls[2].contains("references/color.txt")
    );
    let log = x
        .app
        .action(json!({"op":"skillUsage","pid":x.pid,"id":task["id"]}))?;
    assert_eq!(log["rows"][0]["source"], "user");
    assert_eq!(log["rows"][1]["source"], "read");
    assert_eq!(log["rows"].as_array().unwrap().len(), 4);
    Ok(())
}

#[test]
fn cp8_denied_delegation_does_not_execute_worker() -> Result<()> {
    let x = Sandbox::new();
    let task = x.work("no-delegate");
    let mut row = cp8_skill(&x)?;
    row["op"] = json!("skill");
    row["enabled"] = json!(true);
    row["roles"] = json!(["lead"]);
    x.app.action(row.clone())?;
    let plan =
        json!({"jobs":[{"title":"write","write":["never.txt"],"skills":[row["id"]]}]}).to_string();
    let mock = local_model(&x, &[&plan, &plan])?;
    x.app.action(json!({"op":"build","id":task["id"]}))?;
    let done = x.idle(&task);
    assert!(!field(&done, "problem").is_empty());
    assert!(!std::path::Path::new(field(&task, "path"))
        .join("never.txt")
        .exists());
    for request in mock.join().unwrap() {
        assert!(!request.contains("PRIVATE_MAIN"))
    }
    Ok(())
}

#[test]
fn cp9_lead_extends_after_results() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("dynamic");
    let mock = local_model(
        &x,
        &[
            r#"{"followUp":true,"jobs":[{"title":"stage","write":["out.txt"]}]}"#,
            r#"{"summary":"ready","files":[{"path":"out.txt","content":"stage-one"}]}"#,
            r#"{"jobs":[{"title":"finish","write":["out.txt"]}]}"#,
            r#"{"summary":"done","files":[{"path":"out.txt","content":"stage-two"}]}"#,
        ],
    )?;
    x.app
        .action(json!({"op":"build","team":true,"id":t["id"]}))?;
    let done = x.idle(&t);
    assert_eq!(field(&done, "problem"), "", "{done}");
    assert_eq!(done["workers"]["jobs"][1]["after"], json!([0]));
    let calls = mock.join().unwrap();
    assert!(calls[2].contains("ready") && calls[3].contains("stage-one"));
    assert_eq!(
        std::fs::read_to_string(std::path::Path::new(field(&done, "path")).join("out.txt"))?,
        "stage-two"
    );
    Ok(())
}
#[test]
fn cp9_diagram_version() -> Result<()> {
    let mut t = json!({"main":true,"pid":"p","id":"m","chat":[]});
    let mut msg = json!({"id":"a","body":"```diagram\n{\"name\":\"流程\",\"card\":\"flow\",\"steps\":[\"需求登记\",\"人工审核\",\"上线\"]}\n```"});
    crate::designs::capture(&mut t, &mut msg);
    assert_eq!(msg["designs"][0]["kind"], "diagram");
    let v = msg["designs"][0]["version"].clone();
    t["chat"] = json!([msg]);
    let src = crate::designs::read(&t, &json!({"pid":"p","message":"a","version":v}))?;
    assert!(src.as_str().unwrap().contains("人工审核"));
    Ok(())
}

#[test]
fn cp9_external_project_reloads_and_checks_paths() -> Result<()> {
    let x = Sandbox::new();
    let dir = std::path::Path::new(&x.root).join(".agents/skills/test");
    std::fs::create_dir_all(&dir)?;
    let main = dir.join("SKILL.md");
    std::fs::write(&main, "before")?;
    let scan = x.app.action(json!({"op":"scan","pid":x.pid}))?;
    let add = &scan[0];
    assert_eq!(add["name"], "test");
    x.app.action(json!({"op":"loadSkills","items":[add]}))?;
    let mut row = x.app.action(json!({"op":"state"}))?["skills"][0].clone();
    assert_eq!(row["external"], true);
    let path = dir.join("example.txt");
    std::fs::write(&main, "after")?;
    std::fs::write(&path, "first")?;
    crate::skills::refresh(&mut row)?;
    assert_eq!(row["body"], "after");
    std::fs::write(&path, "second")?;
    let read = |name: &str| {
        crate::skills::observe(
            &x.app.home,
            &[&row],
            &json!({"id":row["id"],"path":name}),
            "chat",
        )
    };
    assert_eq!(read("example.txt")?.0["text"], "second");
    assert!(read("../base.txt").is_err());
    std::fs::write(&path, [0, 255])?;
    assert!(read("example.txt").is_err());
    std::fs::remove_file(main)?;
    assert!(read("SKILL.md").is_err());
    Ok(())
}

#[test]
fn cp9_worker_stream_stays_public_and_isolated() {
    let t = std::sync::Mutex::new(json!({"job":{"run":"r"},"events":[]}));
    let emit = |row| crate::monitor::store(&mut t.lock().unwrap(), row);
    let a = crate::monitor::Attempt::start(&emit, "执行者 1", &V::Null, "");
    let b = crate::monitor::Attempt::start(&emit, "执行者 2", &V::Null, "");
    a.output(r#"{"summary":"draft"#, "generating", false);
    b.output("reading", "generating", false);
    a.output(
        r#"{"summary":"drafting","files":[{"content":"private"#,
        "generating",
        false,
    );
    let first = t.lock().unwrap()["events"][0].clone();
    assert_eq!(first["text"], "drafting");
    a.output(
        r#"{"summary":"done","files":[{"content":"private"}]}"#,
        "public",
        false,
    );
    b.output("reading", "explanation", false);
    let snapshot = t.lock().unwrap();
    let events = &snapshot["events"];
    assert_eq!(events.as_array().unwrap().len(), 2);
    assert_eq!(events[0]["at"], first["at"]);
    assert_eq!(events[0]["text"], "done");
    assert_eq!(events[1]["outputKind"], "explanation");
    assert_ne!(events[0]["actorId"], events[1]["actorId"]);
    assert!(!snapshot.to_string().contains("private"));
}

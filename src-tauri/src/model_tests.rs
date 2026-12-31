//! R04: concurrent connection edits, deletion rules and atomic key/config saves.
use super::persist_tests::Blocked;
use super::*;

const BASE: &str = "http://127.0.0.1:9/v1";
// Windows protects literal test credentials via DPAPI. Unix persists references only.
// These tests check the stored value, without resolving it or contacting a provider.
fn fixture_key(name: &str) -> String {
    if cfg!(windows) {
        name.to_owned()
    } else {
        format!("${{ADOING_TEST_{}}}", name.replace('-', "_"))
    }
}
fn add(x: &Sandbox, name: &str, key: &str) -> V {
    x.app
        .action(
            json!({"op":"profile","name":name,"kind":"chat","model":name,"base":BASE,"key":fixture_key(key)}),
        )
        .unwrap()
}
fn profiles(x: &Sandbox) -> Vec<V> {
    let mut rows = x.app.action(json!({"op":"state"})).unwrap()["profiles"]
        .as_array()
        .unwrap()
        .clone();
    // Derived display fields are not part of the saved connection.
    for row in &mut rows {
        let row = row.as_object_mut().unwrap();
        row.remove("effectiveWindow");
        row.remove("windowSource");
    }
    rows
}
fn saved_key(x: &Sandbox, row: &V) -> String {
    models::probe_key(
        &x.dir.path().join("data"),
        row,
        &json!({"kind":"chat","base":BASE}),
    )
    .unwrap()
}
fn key_files(x: &Sandbox) -> usize {
    fs::read_dir(x.dir.path().join("data/keys"))
        .map(|d| d.count())
        .unwrap_or(0)
}

#[test]
fn stale_edit_is_rejected_and_keeps_the_first_save() -> Result<()> {
    let x = Sandbox::new();
    let p = add(&x, "first", "sk-one");
    let form = json!({"op":"profile","profileId":p["id"],"version":p["version"],"name":"first","kind":"chat","base":BASE});
    let mut a = form.clone();
    a["model"] = json!("tab-one");
    x.app.action(a)?;
    let mut b = form.clone();
    b["model"] = json!("tab-two");
    let err = x.app.action(b).unwrap_err().to_string();
    assert!(err.contains("其他窗口修改"), "{err}");
    let rows = profiles(&x);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["model"], "tab-one");
    assert_eq!(saved_key(&x, &rows[0]), fixture_key("sk-one"));
    // Reloading the latest version makes the second edit possible.
    let mut c = form;
    c["version"] = rows[0]["version"].clone();
    c["model"] = json!("tab-two");
    assert_eq!(x.app.action(c)?["model"], "tab-two");
    Ok(())
}

#[test]
fn adding_never_overwrites_and_deleted_forms_cannot_revive() -> Result<()> {
    let x = Sandbox::new();
    let a = add(&x, "same", "sk-a");
    let b = add(&x, "same", "sk-b");
    assert_ne!(a["id"], b["id"]);
    assert_eq!(profiles(&x).len(), 2);
    assert!(x
        .app
        .action(json!({"op":"profile","name":"nokey","kind":"chat","model":"m","base":"https://api.example.invalid/v1"}))
        .is_err_and(|e| e.to_string().contains("API Key")));
    assert!(x
        .app
        .action(json!({"op":"removeProfile","id":b["id"]}))
        .is_err_and(|e| e.to_string().contains("勾选确认")));
    x.app.action(
        json!({"op":"removeProfile","id":b["id"],"confirm":b["id"],"version":b["version"]}),
    )?;
    let old = json!({"op":"profile","profileId":b["id"],"version":b["version"],"name":"same","kind":"chat","model":"x","base":BASE});
    assert!(x
        .app
        .action(old)
        .is_err_and(|e| e.to_string().contains("已删除")));
    let rows = profiles(&x);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], a["id"]);
    assert_eq!(key_files(&x), 1, "删除连接移除本地密钥");
    Ok(())
}

#[test]
fn last_and_assigned_connections_are_protected_but_bound_tasks_are_not_switched() -> Result<()> {
    let x = Sandbox::new();
    let a = add(&x, "a", "sk-a");
    let remove = |p: &V| {
        x.app
            .action(json!({"op":"removeProfile","id":p["id"],"confirm":p["id"]}))
    };
    assert!(remove(&a).is_err_and(|e| e.to_string().contains("最后一条")));
    let b = add(&x, "b", "sk-b");
    let roles = x
        .app
        .action(json!({"op":"roles","plan":b["id"],"rolesVersion":0}))?;
    assert!(remove(&b).is_err_and(|e| e.to_string().contains("调整分配")));
    // A second window still holding the old assignment version is refused.
    assert!(x
        .app
        .action(json!({"op":"roles","plan":"","rolesVersion":0}))
        .is_err_and(|e| e.to_string().contains("其他窗口")));
    x.app
        .action(json!({"op":"roles","plan":"","rolesVersion":roles["rolesVersion"]}))?;
    let preset = x
        .app
        .action(json!({"op":"preset","name":"bound","plan":b["id"]}))?;
    let t = x.app.action(
        json!({"op":"create","pid":x.pid,"title":"bound","goal":"g","preset":preset["id"]}),
    )?;
    remove(&b)?;
    x.app.action(json!({"op":"plan","id":t["id"]}))?;
    let done = x.idle(&t);
    assert!(
        field(&done, "problem").contains("模型连接已删除"),
        "{}",
        done["problem"]
    );
    Ok(())
}

#[test]
fn key_and_config_failures_never_apply_half_a_save() -> Result<()> {
    let x = Sandbox::new();
    let home = x.dir.path().join("data");
    let p = add(&x, "k", "sk-old");
    let edit = json!({"op":"profile","profileId":p["id"],"version":p["version"],"name":"k2","kind":"chat","model":"m2","base":BASE,"key":fixture_key("sk-new")});
    // Key storage fails: nothing about the connection changes.
    let keys = home.join("keys");
    fs::rename(&keys, home.join("keys.held"))?;
    fs::write(&keys, "not a folder")?;
    let err = x.app.action(edit.clone()).unwrap_err().to_string();
    fs::remove_file(&keys)?;
    fs::rename(home.join("keys.held"), &keys)?;
    assert!(err.contains("无法保存模型密钥"), "{err}");
    let rows = profiles(&x);
    assert_eq!(rows[0], p);
    assert_eq!(saved_key(&x, &rows[0]), fixture_key("sk-old"));
    // Configuration storage fails: the new key is discarded and the old one still works.
    {
        let _blocked = Blocked::new(&home);
        assert!(x.app.action(edit.clone()).is_err());
    }
    let rows = profiles(&x);
    assert_eq!(rows[0], p);
    assert_eq!(saved_key(&x, &rows[0]), fixture_key("sk-old"));
    assert_eq!(key_files(&x), 1, "未生效的新密钥已清除");
    let next = x.app.action(edit)?;
    assert_eq!(saved_key(&x, &next), fixture_key("sk-new"));
    assert_eq!(key_files(&x), 1, "旧密钥在保存后移除");
    drop(x.app);
    let app = Desk::new(home.clone())?;
    let row = app.action(json!({"op":"state"}))?["profiles"][0].clone();
    assert_eq!(row["name"], "k2");
    assert_eq!(
        models::probe_key(&home, &row, &json!({"kind":"chat","base":BASE}))?,
        fixture_key("sk-new")
    );
    Ok(())
}

//! U-MODEL-5/6: connection tests have one 30-second total deadline and never retry by
//! themselves; real work waits through HTTP 503 and continues the same request.
use super::*;
use std::{io::Read, net::TcpListener, time::Instant};

#[test]
fn connection_test_stops_at_the_30_second_total_deadline() -> Result<()> {
    let x = Sandbox::new();
    // Accepts the connection and never answers.
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let base = format!("http://{}/v1", listener.local_addr()?);
    let hold = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut sink = [0u8; 1024];
        let _ = socket.set_read_timeout(Some(Duration::from_secs(40)));
        let _ = socket.read(&mut sink);
        thread::sleep(Duration::from_secs(36));
    });
    let started = Instant::now();
    let err = x
        .app
        .action(
            json!({"op":"testProfile","draft":{"kind":"chat","base":base,"model":"m","key":"k"}}),
        )
        .unwrap_err()
        .to_string();
    let took = started.elapsed();
    assert!(err.contains("30 秒期限"), "{err}");
    assert!(
        took >= Duration::from_secs(29) && took < Duration::from_secs(34),
        "{took:?}"
    );
    // Testing never changes the saved configuration.
    let s = x.app.action(json!({"op":"state"}))?;
    assert!(s["profiles"].as_array().unwrap().is_empty());
    drop(hold);
    Ok(())
}

#[test]
fn connection_test_does_not_retry_a_503() -> Result<()> {
    let x = Sandbox::new();
    let (url, server) = fixture(vec![(503, "{}".into())])?;
    let started = Instant::now();
    let err = x
        .app
        .action(
            json!({"op":"testProfile","draft":{"kind":"chat","base":url,"model":"m","key":"k"}}),
        )
        .unwrap_err()
        .to_string();
    assert!(err.contains("503"), "{err}");
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(server.join().unwrap().len(), 1, "只发送一次");
    Ok(())
}

#[test]
fn work_waits_through_503_and_resumes_the_same_request() -> Result<()> {
    let x = Sandbox::new();
    let ok = json!({"choices":[{"message":{"content":"plan text\n- [ ] item"}}]}).to_string();
    let (url, server) = fixture(vec![(503, "{}".into()), (503, "{}".into()), (200, ok)])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"p","kind":"chat","model":"m","base":url}))?;
    x.app.action(json!({"op":"roles","plan":p["id"]}))?;
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"wait","goal":"g"}))?;
    x.app.action(json!({"op":"plan","id":t["id"]}))?;
    let done = x.idle(&t);
    assert!(field(&done, "plan").contains("plan text"), "{done}");
    let texts: Vec<String> = done["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| field(e, "text").to_string())
        .collect();
    assert_eq!(
        texts
            .iter()
            .filter(|t| t.contains("HTTP 503，等待"))
            .count(),
        2
    );
    assert!(texts.iter().any(|t| t.contains("已恢复")));
    let calls = server.join().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0], calls[2], "恢复后继续原请求");
    Ok(())
}

#[test]
fn context_window_policy_and_settings() -> Result<()> {
    let x = Sandbox::new();
    let s = x.app.action(json!({"op":"state"}))?;
    assert_eq!(s["context"]["window"], 256000);
    assert_eq!(s["context"]["ratio"], 80);
    assert_eq!(s["context"]["compress"], true);
    // Window source: connection, then the model catalog, then the shared default.
    let settings = json!({"context":{"window":512000}});
    assert_eq!(
        history::window(&settings, &json!({"window":64000,"model":"gpt-4o"})),
        (64000, "connection")
    );
    assert_eq!(
        history::window(&settings, &json!({"model":"gpt-4o-mini"})),
        (128000, "catalog")
    );
    assert_eq!(
        history::window(&settings, &json!({"model":"local"})),
        (512000, "default")
    );
    // 256K at 80% compacts at 204,800 estimated tokens.
    let big = "x".repeat(4 * 10_500);
    let mut t = json!({"chat":(0..20).map(|_| json!({"by":"我","body":big})).collect::<Vec<_>>()});
    let p = history::Policy::default();
    assert!(
        history::prepare_with(&mut t, p)?.is_some(),
        "约 210K 超过 204.8K 触发"
    );
    let mut short =
        json!({"chat":(0..19).map(|_| json!({"by":"我","body":big})).collect::<Vec<_>>()});
    assert!(
        history::prepare_with(&mut short, p)?.is_none(),
        "约 199.5K 未到触发点"
    );
    let off = history::Policy {
        compress: false,
        ..p
    };
    let mut full =
        json!({"chat":(0..24).map(|_| json!({"by":"我","body":big})).collect::<Vec<_>>()});
    let err = history::prepare_with(&mut full, off)
        .unwrap_err()
        .to_string();
    assert!(err.contains("自动压缩已关闭"), "{err}");
    // Shared settings are versioned and validated.
    let v = s["context"]["version"].clone();
    let saved = x.app.action(
        json!({"op":"contextSettings","version":v,"window":128000,"compress":true,"ratio":90}),
    )?;
    assert_eq!(saved["ratio"], 90);
    assert!(x
        .app
        .action(json!({"op":"contextSettings","version":v,"window":128000,"ratio":90}))
        .is_err_and(|e| e.to_string().contains("其他窗口")));
    assert!(x
        .app
        .action(
            json!({"op":"contextSettings","version":saved["version"],"window":128000,"ratio":100})
        )
        .is_err());
    // A connection can carry its own window; leaving it empty means automatic.
    let c = x.app.action(json!({"op":"profile","name":"w","kind":"chat","model":"m","base":"http://127.0.0.1:9/v1","window":32000}))?;
    assert_eq!(c["window"], 32000);
    let auto = x.app.action(json!({"op":"profile","profileId":c["id"],"version":c["version"],"name":"w","kind":"chat","model":"m","base":"http://127.0.0.1:9/v1"}))?;
    assert!(auto["window"].is_null());
    Ok(())
}

#[test]
fn unset_key_reference_sends_nothing() -> Result<()> {
    let x = Sandbox::new();
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let base = format!("http://{}/v1", listener.local_addr()?);
    // Saving a reference to a variable that is not set is allowed; only the reference is kept.
    let p = x.app.action(json!({"op":"profile","name":"env","kind":"chat","model":"m","base":base,"key":"${ADOING_TEST_UNSET_KEY_7Q}"}))?;
    assert_eq!(p["hasKey"], true);
    let saved = models::probe_key(
        &x.dir.path().join("data"),
        &p,
        &json!({"kind":"chat","base":base}),
    )?;
    assert_eq!(saved, "${ADOING_TEST_UNSET_KEY_7Q}");
    let err = x
        .app
        .action(json!({"op":"testProfile","id":p["id"]}))
        .unwrap_err()
        .to_string();
    assert!(
        err.contains("ADOING_TEST_UNSET_KEY_7Q") && err.contains("未发起请求"),
        "{err}"
    );
    thread::sleep(Duration::from_millis(200));
    assert!(listener.accept().is_err(), "变量缺失时不发请求");
    assert!(x.app.action(json!({"op":"testProfile","draft":{"kind":"chat","base":base,"model":"m","key":"${bad name}"}})).is_err());
    Ok(())
}

#[test]
fn running_call_keeps_its_connection_and_the_next_one_uses_the_saved_change() -> Result<()> {
    let x = Sandbox::new();
    let reply = |text: &str| json!({"choices":[{"message":{"content":text}}]}).to_string();
    // The first server answers slowly so the edit lands while the call is in flight.
    let slow = TcpListener::bind("127.0.0.1:0")?;
    let old = format!("http://{}/v1", slow.local_addr()?);
    let first = reply("from old\n- [ ] a");
    let gate = std::sync::Arc::new(std::sync::Barrier::new(2));
    let seen = gate.clone();
    let server = thread::spawn(move || {
        use std::io::{BufRead, BufReader, Write};
        let (mut socket, _) = slow.accept().unwrap();
        let mut reader = BufReader::new(socket.try_clone().unwrap());
        let mut line = String::new();
        let mut size = 0;
        loop {
            line.clear();
            reader.read_line(&mut line).unwrap();
            if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
                size = v.trim().parse().unwrap();
            }
            if line == "\r\n" {
                break;
            }
        }
        let mut body = vec![0; size];
        reader.read_exact(&mut body).unwrap();
        seen.wait();
        thread::sleep(Duration::from_millis(600));
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{first}", first.len()).unwrap();
    });
    let (fresh, next) = fixture(vec![(200, reply("from new\n- [ ] b"))])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"p","kind":"chat","model":"m","base":old}))?;
    x.app
        .action(json!({"op":"roles","plan":p["id"],"rolesVersion":0}))?;
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"live","goal":"g"}))?;
    x.app.action(json!({"op":"plan","id":t["id"]}))?;
    gate.wait();
    // Saving while the call runs is accepted and does not disturb it.
    x.app.action(json!({"op":"profile","profileId":p["id"],"version":p["version"],"name":"p","kind":"chat","model":"m","base":fresh}))?;
    let done = x.idle(&t);
    assert!(field(&done, "plan").contains("from old"), "{done}");
    server.join().unwrap();
    x.app.action(json!({"op":"plan","id":t["id"]}))?;
    let again = x.idle(&t);
    assert!(field(&again, "plan").contains("from new"), "{again}");
    assert_eq!(next.join().unwrap().len(), 1);
    Ok(())
}

#[test]
fn usage_split_keeps_unknown_values_unknown() -> Result<()> {
    let chat = monitor::breakdown(
        &json!({"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":40}}}),
    );
    assert_eq!(
        chat,
        json!({"input":60,"cacheRead":40,"cacheWrite":0,"output":20})
    );
    let anthropic = monitor::breakdown(
        &json!({"usage":{"input_tokens":10,"cache_read_input_tokens":30,"cache_creation_input_tokens":5,"output_tokens":7}}),
    );
    assert_eq!(
        anthropic,
        json!({"input":10,"cacheRead":30,"cacheWrite":5,"output":7})
    );
    let plain = monitor::breakdown(&json!({"usage":{"input_tokens":10,"output_tokens":2}}));
    assert!(
        plain["cacheRead"].is_null() && plain["cacheWrite"].is_null(),
        "{plain}"
    );
    assert!(monitor::breakdown(&json!({})).is_null());
    // A real call records the split and the connection beside the attempt.
    let x = Sandbox::new();
    let body = json!({"choices":[{"message":{"content":"plan\n- [ ] a"}}],"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":40}}});
    let (url, server) = fixture(vec![(200, body.to_string())])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"u","kind":"chat","model":"m","base":url}))?;
    x.app.action(json!({"op":"roles","plan":p["id"]}))?;
    let t = x
        .app
        .action(json!({"op":"create","pid":x.pid,"title":"usage","goal":"g"}))?;
    x.app.action(json!({"op":"plan","id":t["id"]}))?;
    let done = x.idle(&t);
    let row = &done["modelActivity"][0];
    assert_eq!(row["tokens"], 120);
    assert_eq!(row["connection"], p["id"]);
    assert_eq!(row["usage"]["cacheRead"], 40);
    server.join().unwrap();
    Ok(())
}

#[test]
fn messages_profile_rejects_mismatched_host_and_diagnoses_local_404() -> Result<()> {
    let x = Sandbox::new();
    let invalid = json!({"op":"profile","name":"bad","model":"m","kind":"anthropic","base":"https://api.openai.com/v1","key":"synthetic"});
    let error = x.app.action(invalid).unwrap_err().to_string();
    assert!(error.contains("Messages"), "{error}");
    let (url, server) = fixture(vec![(404, "not-for-logs".into())])?;
    let err=x.app.action(json!({"op":"testProfile","draft":{"model":"m","kind":"anthropic","base":url,"key":"synthetic"}})).unwrap_err().to_string();
    assert!(
        err.contains("404") && err.contains("Messages") && !err.contains("not-for-logs"),
        "{err}"
    );
    assert_eq!(server.join().unwrap().len(), 1);
    assert!(x.app.action(json!({"op":"state"}))?["profiles"]
        .as_array()
        .unwrap()
        .is_empty());
    Ok(())
}

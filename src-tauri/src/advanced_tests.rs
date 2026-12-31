use super::*;

#[test]
fn provider_roundtrips_and_monitoring() -> Result<()> {
    for kind in ["chat", "responses", "anthropic"] {
        let x = Sandbox::new();
        let (call, reply, expected) = match kind {
            "responses" => (
                json!({"status":"completed","output":[{"type":"function_call","call_id":"call_1","name":"read","arguments":"{\"path\":\"base.txt\"}"}]}),
                json!({"output":[{"type":"message","content":[{"text":"ok"}]}]}),
                "function_call_output",
            ),
            "anthropic" => (
                json!({"stop_reason":"tool_use","content":[{"type":"tool_use","name":"read","id":"call_1","input":{"path":"base.txt"}}]}),
                json!({"content":[{"type":"text","text":"ok"}]}),
                "tool_result",
            ),
            _ => (
                json!({"choices":[{"message":{"tool_calls":[{"id":"call_1","type":"function","function":{"name":"read","arguments":"{\"path\":\"base.txt\"}"}}]},"finish_reason":"tool_calls"}]}),
                json!({"choices":[{"message":{"content":"ok"}}]}),
                "tool_call_id",
            ),
        };
        let (url, server) = fixture(vec![
            (503, "{}".to_string()),
            (200, call.to_string()),
            (200, reply.to_string()),
        ])?;
        let p=x.app.action(json!({"op":"profile","name":"native","kind":kind,"nativeTools":true,"model":"x","base":url}))?;
        x.app.action(json!({"op":"roles","plan":p["id"]}))?;
        x.app
            .action(json!({"op":"project","pid":x.pid,"tools":true}))?;
        let main = x
            .app
            .action(json!({"op":"conversation","pid":x.pid,"title":"new","goal":"read file"}))?;
        x.app
            .action(json!({"op":"chat","id":main["id"],"body":"look up"}))?;
        let result = x.idle(&main);
        assert_eq!(result["chat"][1]["body"], "ok", "{kind} {result}");
        let rows = &result["modelActivity"];
        assert_eq!(rows[0]["status"], "tool");
        assert!(rows[0]["phases"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["kind"] == "backoff" && p["http"] == 503));
        assert_eq!(rows[1]["status"], "completed");
        assert!(rows[1]["tokens"].is_null());
        let event = result["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["attemptId"] == rows[1]["id"])
            .unwrap();
        assert_eq!(event["actorId"], rows[1]["actorId"]);
        assert_eq!(
            x.app
                .action(json!({"op":"monitor","pid":x.pid,"id":main["id"]}))?["modelActivity"],
            *rows
        );
        assert!(x
            .app
            .action(json!({"op":"monitor","pid":"other","id":main["id"]}))
            .is_err());
        assert!(!rows.to_string().contains("baseline"));
        let requests = server.join().unwrap();
        assert!(
            requests[0].contains("\"tools\"")
                && requests[2].contains("baseline")
                && requests[2].contains("call_1")
                && requests[2].contains(expected)
        );
    }
    Ok(())
}

#[test]
fn tools_reassemble_only_complete_calls() -> Result<()> {
    let parse = |route: &str, events: Vec<V>| {
        let mut body = events
            .into_iter()
            .map(|e| format!("data: {e}\n\n"))
            .collect::<String>();
        if route == "chat/completions" {
            body.push_str("data: [DONE]\n\n")
        }
        stream::parse(body.as_bytes(), route, &Default::default(), &|_| {})
    };
    let looping = json!({"choices":[{"delta":{"content":"long repetitive text ".repeat(200)}}]});
    assert!(parse("chat/completions", vec![looping])
        .unwrap_err()
        .to_string()
        .contains("repeated"));
    let chat = parse(
        "chat/completions",
        vec![
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","type":"function","function":{"name":"read","arguments":"{\"path\":"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"base.txt\"}"}}]},"finish_reason":"tool_calls"}]}),
        ],
    )?;
    assert_eq!(
        chat["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"],
        "{\"path\":\"base.txt\"}"
    );
    let block = json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"c","name":"read","input":{}}});
    let delta = json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"path\":\"base.txt\"}"}});
    let end = json!({"type":"message_stop"});
    assert!(parse("messages", vec![block.clone(), delta.clone(), end.clone()]).is_err());
    let msg = parse(
        "messages",
        vec![
            block,
            delta,
            json!({"type":"content_block_stop","index":0}),
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}),
            end,
        ],
    )?;
    assert_eq!(msg["content"][0]["input"]["path"], "base.txt");
    let piece =
        json!({"type":"response.function_call_arguments.delta","delta":"{}","output_index":0});
    assert!(parse("responses",vec![piece,json!({"type":"response.completed","response":{"output":[{"type":"function_call","arguments":"{\"path\":\"other\"}"}]}})]).is_err());
    assert!(wire::repeated(&"a repeated sentence ".repeat(130)));
    assert!(!wire::repeated(&"a".repeat(1800)));
    Ok(())
}

#[test]
fn compaction_keeps_decisions_without_replaying_old_material() {
    let mut t = json!({"chat":[],"batch":1});
    for i in 0..80 {
        t["chat"].as_array_mut().unwrap().push(json!({"by":if i%2==0{"我"}else{"Main"},"body":if i==6{"必须保留导出功能".to_owned()}else{format!("message {i} {}", "example ".repeat(60))},"material":if i==6{json!([{"once":true,"body":"expired skill"}])}else{json!([])}}));
    }
    let original = t["chat"].clone();
    let small = history::Policy {
        window: 8000,
        compress: true,
        ratio: 80,
    };
    let stats = history::prepare_with(&mut t, small).unwrap().unwrap();
    let covered = stats["covered"].as_u64().unwrap();
    assert!(covered > 6 && covered < 80, "{stats}");
    assert!(history::prepare_with(&mut t, small).unwrap().is_none());
    let context = agents::context(&json!({}), &t, &json!({}), "chat");
    assert!(
        context.contains("必须保留导出功能")
            && context.contains("message 79")
            && !context.contains("expired skill")
    );
    assert_eq!(t["chat"], original);
    assert!(t["historyDigest"]["body"].as_str().unwrap().chars().count() <= 12000);
}
#[test]
fn tags_and_log_privacy() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("sensitive_title");
    let req =
        json!({"op":"tags","id":t["id"],"updated":t["updated"],"tags":[" dev ","dev","本地"]});
    let changed = x.app.action(req.clone())?;
    assert_eq!(changed["tags"], json!(["dev", "本地"]));
    assert!(x.app.action(req).is_err());
    assert!(x
        .app
        .action(
            json!({"op":"tags","id":t["id"],"updated":changed["updated"],"tags":["x".repeat(33)]})
        )
        .is_err());
    let log = x.app.action(json!({"op":"serviceLog","full":true}))?;
    let text = log.as_str().unwrap();
    assert!(!text.contains("sensitive_title") && !text.contains("本地") && !text.contains(&x.root));
    Ok(())
}
#[test]
fn replaced_repository_cannot_start_agents() -> Result<()> {
    let x = Sandbox::new();
    let t = x
        .app
        .action(json!({"op":"conversation","pid":x.pid,"title":"context","goal":"demo"}))?;
    fs::rename(&x.root, x.dir.path().join("previous"))?;
    fs::create_dir(&x.root)?;
    git::git(&x.root, &["init", "-b", "main"])?;
    git::git(&x.root, &["commit", "--allow-empty", "-m", "new"])?;
    x.app
        .action(json!({"op":"chat","id":t["id"],"body":"check"}))?;
    let stopped = x.idle(&t);
    assert!(field(&stopped, "problem").contains("项目目录"), "{stopped}");
    assert!(stopped["modelActivity"].is_null());
    Ok(())
}
#[test]
fn pause_cancels_stalled_headers_and_body() -> Result<()> {
    use std::io::{Read, Write};
    for headers in [false, true] {
        let x = Sandbox::new();
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let base = format!("http://{}/v1", listener.local_addr()?);
        let p=x.app.action(json!({"op":"profile","name":"stalled","kind":"chat","stream":true,"model":"x","base":base}))?;
        x.app.action(json!({"op":"roles","plan":p["id"]}))?;
        let t = x
            .app
            .action(json!({"op":"conversation","pid":x.pid,"title":"test","goal":"check"}))?;
        let (tx, rx) = std::sync::mpsc::channel();
        let server = thread::spawn(move || -> Result<()> {
            let (mut socket, _) = listener.accept()?;
            socket.set_read_timeout(Some(Duration::from_secs(4)))?;
            let mut bytes = [0u8; 8192];
            assert!(socket.read(&mut bytes)? > 0);
            if headers {
                socket.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: ",
                )?;
            }
            tx.send(())?;
            while socket.read(&mut bytes).is_ok_and(|n| n > 0) {}
            Ok(())
        });
        x.app
            .action(json!({"op":"chat","id":t["id"],"body":"go"}))?;
        rx.recv_timeout(Duration::from_secs(6))?;
        thread::sleep(Duration::from_millis(150));
        let start = std::time::Instant::now();
        x.app.action(json!({"op":"pause","id":t["id"]}))?;
        let state = x.idle(&t);
        assert!(start.elapsed() < Duration::from_secs(2), "{state}");
        assert_eq!(state["paused"], true);
        assert_eq!(state["modelActivity"][0]["status"], "cancelled");
        server.join().unwrap()?;
    }
    Ok(())
}
#[test]
fn filtered_record_is_scoped_and_original_is_unchanged() -> Result<()> {
    let x = Sandbox::new();
    let key = "${CARGO_PKG_NAME}";
    let actual = std::env::var("CARGO_PKG_NAME")?;
    x.app.action(json!({"op":"profile","name":"test","kind":"chat","key":key,"base":"http://127.0.0.1:8080/v1","model":"x"}))?;
    let t=x.app.action(json!({"op":"create","pid":x.pid,"title":format!("title {actual}"),"change":"redaction-check","goal":key,
 "references":[{"name":"secret.txt","body":actual},{"name":"../文件.txt","body":"safe"},{"name":"p.png","image":"data:image/png;base64,AQID"}]}))?;
    let req = json!({"op":"exportRecord","id":t["id"],"pid":x.pid,"include":true});
    let row = x.app.action(req.clone())?;
    assert!(field(&row, "title").contains("[REDACTED]"));
    assert_eq!(row["goal"], "[REDACTED]");
    assert_eq!(row["files"].as_array().unwrap().len(), 2);
    assert_eq!(row["files"][0]["path"], "attachments/goal-1/文件.txt");
    assert_eq!(row["files"][1]["data"], "AQID");
    assert!(field(&row, "missing").contains("secret.txt"));
    assert_eq!(x.idle(&t)["goal"], key);
    assert!(x
        .app
        .action(json!({"op":"exportRecord","id":t["id"],"pid":"other"}))
        .is_err());
    Ok(())
}
#[test]
fn rejected_review_cannot_merge_and_failed_check_has_no_stale_proof() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("review gate");
    let key = &t["id"];
    let (url, server) = fixture(vec![(
        200,
        json!({"choices":[{"message":{"content":"No evidence\nVERDICT: FAIL"}}]}).to_string(),
    )])?;
    let p = x
        .app
        .action(json!({"op":"profile","name":"review","kind":"chat","model":"mock","base":url}))?;
    x.app.action(json!({"op":"roles","review":p["id"]}))?;
    fs::write(PathBuf::from(field(&t, "path")).join("candidate"), "draft")?;
    x.app.action(json!({"op":"submit","id":key}))?;
    let checked = x.app.action(json!({"op":"step","id":key,"index":0}))?;
    assert_eq!(checked["deliveries"][0]["steps"][0]["done"], true);
    x.app.action(json!({"op":"review","id":key}))?;
    let mut result = x.idle(&t);
    assert_eq!(
        result["deliveries"][0]["checks"][1]["ok"], false,
        "{result}"
    );
    assert!(x
        .app
        .action(
            json!({"op":"merge","id":key,"sha":result["sha"],"submission":result["submission"]})
        )
        .is_err());
    assert_eq!(git::head(&x.root)?, field(&t, "base"));
    result["evidence"] = json!({"screenshot":"previous.png"});
    delivery::observe(&mut result, "browser", false, "unavailable");
    assert!(result["deliveries"][0]["checks"][2]["proof"].is_null());
    server.join().unwrap();
    Ok(())
}

use crate::*;
use serde_json::json;
use std::{fs, path::PathBuf, thread, time::Duration};

#[path = "delivery_tests.rs"]
mod delivery_tests;
#[path = "integrate_tests.rs"]
mod integrate_tests;
#[path = "model_tests.rs"]
mod model_tests;
#[path = "native_tests.rs"]
mod native_tests;
#[path = "persist_tests.rs"]
mod persist_tests;
#[path = "probe_tests.rs"]
mod probe_tests;
#[path = "project_tests.rs"]
mod project_tests;
#[path = "recycle_tests.rs"]
mod recycle_tests;
/// True in a command running on an integrated (merge) commit rather than on the candidate.
const ON_MERGE: &str = "require('child_process').execSync('git rev-list --parents -n 1 HEAD').toString().trim().split(' ').length>2";
/// The target branch holds the delivery merge: first parent the old target, second the
/// candidate, with a Conventional Commits title on the first-parent history.
fn landed(root: &str, merged: &V, candidate: &V) {
    assert_eq!(
        git::head(root).unwrap(),
        merged.as_str().unwrap(),
        "目标为交付合并提交"
    );
    let parents = git::git(root, &["rev-list", "--parents", "-n", "1", "HEAD"]).unwrap();
    assert!(parents.ends_with(candidate.as_str().unwrap()), "{parents}");
    let title = git::git(root, &["log", "--first-parent", "-1", "--format=%s"]).unwrap();
    assert!(
        ["feat", "fix", "docs", "test", "refactor", "perf", "chore"]
            .iter()
            .any(|k| title.starts_with(&format!("{k}:")) || title.starts_with(&format!("{k}("))),
        "{title}"
    );
}
struct Sandbox {
    dir: tempfile::TempDir,
    app: Arc<Desk>,
    root: String,
    pid: String,
}
impl Sandbox {
    fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("ADoing 验证 ")
            .tempdir()
            .unwrap();
        let project = dir.path().join("仓库");
        fs::create_dir(&project).unwrap();
        let root = project.to_string_lossy().to_string();
        git::git(&root, &["init", "-b", "main"]).unwrap();
        fs::write(project.join("base.txt"), "baseline").unwrap();
        git::git(&root, &["add", "."]).unwrap();
        git::git(&root, &["commit", "-m", "base"]).unwrap();
        let app = Desk::new(dir.path().join("data")).unwrap();
        let pid = app.action(json!({"op":"register","root":root})).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        Self {
            dir,
            app,
            root,
            pid,
        }
    }
    fn work(&self, title: &str) -> V {
        let t = self
            .app
            .action(json!({"op":"create","pid":self.pid,"title":title,"goal":"verify"}))
            .unwrap();
        self.app
            .action(json!({"op":"approve","id":t["id"],"plan":"- [ ] check"}))
            .unwrap()
    }
    fn idle(&self, t: &V) -> V {
        for _ in 0..500 {
            let s = self.app.action(json!({"op":"state"})).unwrap();
            let item = s["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|i| i["id"] == t["id"])
                .unwrap();
            if item["busy"] == "" {
                return item.clone();
            }
            thread::sleep(Duration::from_millis(100))
        }
        panic!("timeout")
    }
}
#[test]
fn review_list_is_read_only_and_includes_untracked_files() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("diff");
    let dir = field(&t, "path");
    let a = &x.app;
    let path = PathBuf::from(dir);
    fs::write(path.join("base.txt"), "new\n")?;
    fs::write(path.join("说明 文档.md"), "第一行\n第二行\n")?;
    fs::write(path.join("data.bin"), [0, 1, 2])?;
    fs::write(path.join(".env"), "never show")?;
    let changes = || a.action(json!({"op":"changes","id":t["id"]}));
    let patch = |name: &str| a.action(json!({"op":"filePatch","id":t["id"],"path":name}));
    let list = changes()?;
    assert_eq!(list.as_array().unwrap().len(), 4);
    assert!(field(&patch("base.txt")?, "patch").contains("+new"));
    assert!(field(&patch("说明 文档.md")?, "patch").contains("+第二行"));
    for invalid in ["../escape", ".git/config", "data.bin", ".env", "unknown"] {
        assert!(patch(invalid).is_err())
    }
    assert!(git::git(dir, &["diff", "--cached", "--name-only"])?.is_empty());
    fs::remove_file(path.join(".env"))?;
    let candidate = a.action(json!({"op":"submit","id":t["id"]}))?;
    assert_eq!(changes()?[1]["binary"], true);
    fs::write(path.join("base.txt"), "after")?;
    assert!(changes().is_err());
    fs::write(path.join("base.txt"), "new\n")?;
    a.action(json!({"op":"step","id":t["id"],"index":0}))?;
    a.action(json!({"op":"merge","id":t["id"],"sha":candidate["sha"],"submission":candidate["submission"]}))?;
    fs::write(PathBuf::from(&x.root).join("base.txt"), "later")?;
    assert!(!field(&patch("base.txt")?, "patch").contains("later"));
    Ok(())
}
#[test]
fn version_guards_and_spec() -> Result<()> {
    let x = Sandbox::new();
    let a = &x.app;
    let t = x.work("check");
    let k = &t["id"];
    let t = a.action(json!({"op":"writeSpec","id":k}))?;
    let path = PathBuf::from(field(&t, "path")).join(field(&t, "spec"));
    assert!(path.join("proposal.md").exists());
    assert!(path.join("design.md").exists());
    if let Some(cli) = std::env::var_os("ADOING_TEST_OPENSPEC") {
        let output = std::process::Command::new("node")
            .arg(cli)
            .env("OPENSPEC_TELEMETRY", "0")
            .current_dir(field(&t, "path"))
            .args([
                "validate",
                &format!("adoing-{}", field(&t, "id")),
                "--strict",
                "--no-interactive",
            ])
            .output()?;
        assert!(
            output.status.success(),
            "{} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
    fs::write(path.join("tasks.md"), "## Steps\n- [x] 1.1 verify\n")?;
    let item = a.action(json!({"op":"readSpec","id":k}))?;
    assert_eq!(item["steps"][0]["done"], true);
    let item = a.action(json!({"op":"submit","id":k,"command":"node -e \"process.exit(0)\""}))?;
    let merge = json!({"op":"merge","id":k,"sha":item["sha"],"submission":item["submission"]});
    assert!(a.action(merge.clone()).is_err());
    a.action(json!({"op":"check","id":k}))?;
    let item = x.idle(&item);
    assert_eq!(item["passed"], item["sha"], "{item}");
    assert!(a
        .action(json!({"op":"merge","id":k,"sha":"wrong"}))
        .is_err());
    fs::write(path.join("tasks.md"), "changed")?;
    assert!(a.action(merge.clone()).is_err());
    fs::write(path.join("tasks.md"), "## Steps\n- [x] 1.1 verify\n")?;
    let done = a.action(merge)?;
    landed(&x.root, &done["merged"], &item["sha"]);
    Ok(())
}
#[test]
fn browser_proof() -> Result<()> {
    let x = Sandbox::new();
    let a = &x.app;
    let t = x.work("preview");
    let k = &t["id"];
    let path = PathBuf::from(field(&t, "path"));
    fs::write(path.join("app.cjs"),r#"require('http').createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end('<input><button onclick="this.innerText=document.querySelector(\\'input\\').value">Try</button>')}).listen(process.env.PORT,'127.0.0.1')"#.replace("\\\\'","\\'"))?;
    a.action(json!({"op":"submit","id":k}))?;
    a.action(json!({"op":"preview","id":k,"cmd":"node app.cjs"}))?;
    a.action(json!({"op":"browser","id":k,"steps":[{"action":"fill","selector":"input","value":"Verified"},{"action":"click","selector":"button"},{"action":"text","value":"Verified"}]}))?;
    let result = x.idle(&t);
    assert_eq!(result["browserPass"], result["sha"], "{result}");
    assert!(
        a.action(json!({"op":"shot","id":k}))?
            .as_str()
            .unwrap()
            .len()
            > 100
    );
    a.action(json!({"op":"step","index":0,"id":k}))?;
    a.action(json!({"op":"stopPreview","id":k}))?;
    assert!(a
        .action(json!({"op":"merge","sha":result["sha"],"submission":result["submission"],"id":k}))
        .is_err());
    a.action(json!({"op":"preview","id":k,"cmd":"node app.cjs"}))?;
    a.action(json!({"op":"browser","id":k,"steps":[{"action":"text","value":"Try"}]}))?;
    let before = x.idle(&t);
    a.action(json!({"op":"merge","id":k,"sha":before["sha"],"submission":before["submission"]}))?;
    assert!(a.action(json!({"op":"recheck","id":k})).is_err());
    a.action(json!({"op":"recheck","id":k,"confirmWeb":true,"sha":before["sha"]}))?;
    let done = x.idle(&t);
    assert_eq!(done["integratedPass"], before["sha"], "{done}");
    assert_ne!(
        done["targetEvidence"]["screenshot"],
        before["evidence"]["screenshot"]
    );
    let last = done["deliveries"][0]["checks"]
        .as_array()
        .unwrap()
        .last()
        .unwrap();
    assert_eq!(last["kind"], "recheck");
    assert!(a
        .action(json!({"op":"shot","id":k,"check":last["id"]}))?
        .as_str()
        .unwrap()
        .starts_with("data:image/png"));
    let path = x
        .dir
        .path()
        .join("data/evidence")
        .join(field(&done["targetEvidence"], "screenshot"));
    let trashed = a.action(json!({"op":"trash","id":k}))?;
    assert!(path.is_file());
    a.action(json!({"op":"purge","id":k,"confirm":k,"updated":trashed["updated"]}))?;
    assert!(!path.exists());
    assert!(PathBuf::from(&x.root).join("app.cjs").is_file());
    Ok(())
}
#[test]
fn mock_api_team_pipeline() -> Result<()> {
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    let x = Sandbox::new();
    let a = &x.app;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let url = format!("http://{}/v1", listener.local_addr()?);
    let server = thread::spawn(move || {
        for (turn, socket) in listener.incoming().take(6).enumerate() {
            let mut stream = socket.unwrap();
            let mut data = vec![0; 65536];
            let n = stream.read(&mut data).unwrap();
            let text = String::from_utf8_lossy(&data[..n]);
            assert!(text.contains(if cfg!(windows) {
                "local-fake-key"
            } else {
                "Bearer adoing"
            }));
            let answer = if turn == 4 {
                "VERDICT: FAIL".into()
            } else if turn == 5 {
                "VERDICT: PASS".into()
            } else if text.contains("拆解开发任务") {
                json!({"jobs":[{"title":"alpha","write":["a.txt"]},{"title":"beta","write":["b.txt"]}]}).to_string()
            } else if text.contains("独立审查") {
                "review ok".into()
            } else {
                let file = if text.contains("alpha") {
                    "a.txt"
                } else {
                    "b.txt"
                };
                json!({"summary":"done","files":[{"path":file,"content":"done"}]}).to_string()
            };
            let response =
                json!({"choices":[{"message":{"content":answer}}],"usage":{"total_tokens":4}})
                    .to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        }
    });
    let profile=a.action(json!({"op":"profile","kind":"chat","name":"local","base":url,"model":"mock","key":fixture_key("local-fake-key")}))?;
    let id = profile["id"].clone();
    a.action(json!({"op":"roles","build":id,"lead":id,"review":id}))?;
    let t = x.work("api");
    a.action(json!({"op":"pipeline","id":t["id"],"team":true,"command":"node -v"}))?;
    let result = x.idle(&t);
    assert_eq!(result["review"], "review ok", "{result}");
    assert_eq!(result["tokens"], 16);
    assert!(PathBuf::from(field(&t, "path")).join("a.txt").exists());
    a.action(json!({"op":"step","id":t["id"],"index":0}))?;
    let deliver =
        json!({"op":"deliver","id":t["id"],"sha":result["sha"],"submission":result["submission"]});
    a.action(deliver.clone())?;
    let blocked = x.idle(&t);
    assert_eq!(blocked["stage"], "review");
    assert_eq!(git::head(&x.root)?, t["base"]);
    a.action(deliver)?;
    let done = x.idle(&t);
    assert_eq!(done["stage"], "done", "{done}");
    assert_eq!(done["integratedPass"], result["sha"]);
    assert!(
        !fs::read_to_string(x.dir.path().join("data/workspace.json"))?.contains("local-fake-key")
    );
    server.join().unwrap();
    Ok(())
}
#[test]
fn resources_and_paths() -> Result<()> {
    let x = Sandbox::new();
    for bad in [
        "../escape",
        ".git/config",
        ".env.local",
        "C:/temp",
        "abc:secret",
        "nul.txt",
        ".. /a",
    ] {
        assert!(git::file(&x.root, bad).is_err());
    }
    x.app.action(json!({"op":"memory","memory":"global"}))?;
    x.app.action(json!({"op":"skill","name":"local","body":"value","pid":x.pid,"enabled":true,"roles":["build"]}))?;
    let s = x.app.action(json!({"op":"state"}))?;
    for role in ["build", "review"] {
        let ctx = agents::context(&s, &V::Null, &s["projects"][0], role);
        assert!(ctx.contains("global"));
        assert_eq!(ctx.contains("value"), role == "build");
    }
    assert!(Desk::new(x.dir.path().join("data")).is_err());
    Ok(())
}
#[test]
fn provider_protocols() -> Result<()> {
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    let x = Sandbox::new();
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let url = format!("http://{}/v1", listener.local_addr()?);
    let server = thread::spawn(move || {
        for socket in listener.incoming().take(3) {
            let mut stream = socket.unwrap();
            let mut data = vec![0; 65536];
            let n = stream.read(&mut data).unwrap();
            let text = String::from_utf8_lossy(&data[..n]);
            let response = if text.starts_with("GET /v1/models") {
                json!({"data":[{"id":"example"}]})
            } else if text.starts_with("POST /v1/messages") {
                assert!(text.contains(if cfg!(windows) {
                    "x-api-key: example-key"
                } else {
                    "x-api-key: adoing"
                }));
                json!({"content":[{"type":"text","text":"ready"}],"usage":{"input_tokens":3,"output_tokens":1}})
            } else {
                assert!(text.starts_with("POST /v1/responses"));
                json!({"output":[{"content":[{"text":"ready"}]}],"usage":{"total_tokens":4}})
            };
            let response = response.to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        }
    });
    for kind in ["responses", "anthropic"] {
        let p=x.app.action(json!({"op":"profile","kind":kind,"name":kind,"base":url,"model":"example","key":fixture_key("example-key")}))?;
        let result = x.app.action(json!({"op":"testProfile","id":p["id"]}))?;
        assert_eq!(result, json!({"answer":"ready","tokens":4}));
        if kind == "responses" {
            assert_eq!(
                x.app.action(json!({"op":"models","id":p["id"]}))?,
                json!(["example"])
            );
        }
    }
    server.join().unwrap();
    Ok(())
}
#[test]
fn scope_collision_and_failures() -> Result<()> {
    let x = Sandbox::new();
    let t = x.work("failed");
    let path = PathBuf::from(field(&t, "path"));
    fs::write(path.join("a.txt"), "text")?;
    let task = x
        .app
        .action(json!({"op":"submit","id":t["id"],"command":"node -e \"process.exit(1)\""}))?;
    x.app.action(json!({"op":"check","id":t["id"]}))?;
    let failed = x.idle(&t);
    assert!(field(&failed, "problem").contains("退出码"), "{failed}");
    x.app.action(json!({"op":"step","id":t["id"],"index":0}))?;
    assert!(x
        .app
        .action(
            json!({"op":"merge","id":t["id"],"sha":task["sha"],"submission":task["submission"]})
        )
        .is_err());
    let raw = json!({"jobs":[{"title":"one","write":["a.txt"]},{"title":"two","write":["A.txt"]}]});
    assert!(agents::validate_test_jobs(&raw, field(&t, "path")).is_err());
    let invalid = json!({"jobs":[{"title":"one","write":["foo.txt"],"after":[1]}]});
    assert!(agents::validate_test_jobs(&invalid, field(&t, "path")).is_err());
    Ok(())
}

#[test]
fn streams_require_completion_and_preserve_whitespace() -> Result<()> {
    let parse = |route: &str, events: &str| {
        stream::parse(events.as_bytes(), route, &Default::default(), &|_| {})
    };
    let chat = "data: {\"choices\":[{\"delta\":{\"content\":\"hi \"}}]}\r\n\r\n";
    assert!(parse("chat/completions", chat).is_err());
    let data = parse("chat/completions", &format!("{chat}data: [DONE]\n\n"))?;
    assert_eq!(data["choices"][0]["message"]["content"], "hi ");
    let data=parse("responses","data: {\"type\":\"response.output_text.delta\",\"delta\":\"你好\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"total_tokens\":3}}}\n\n")?;
    assert_eq!(data["output"][0]["content"][0]["text"], "你好");
    assert_eq!(data["usage"]["total_tokens"], 3);
    let data=parse("messages","data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":5}}}\n\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"hello\"}}\n\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":4}}\n\ndata: {\"type\":\"message_stop\"}\n\n")?;
    assert_eq!(data["content"][0]["text"], "hello");
    assert_eq!(data["usage"], json!({"input_tokens":5,"output_tokens":4}));
    Ok(())
}

fn fixture(responses: Vec<(u16, String)>) -> Result<(String, thread::JoinHandle<Vec<String>>)> {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let url = format!("http://{}/v1", listener.local_addr()?);
    Ok((
        url,
        thread::spawn(move || {
            let mut requests = vec![];
            for (status, response) in responses {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut header = String::new();
                while !header.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut header).unwrap() > 0)
                }
                let size = header
                    .to_lowercase()
                    .lines()
                    .find_map(|l| {
                        l.strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap_or(0);
                let mut bytes = vec![0; size];
                reader.read_exact(&mut bytes).unwrap();
                if response.contains("DELAY_FIRST_TEST_TURN") {
                    thread::sleep(Duration::from_millis(550));
                }
                requests.push(header + &String::from_utf8(bytes).unwrap());
                write!(socket,"HTTP/1.1 {status} Mock\r\nContent-Type: application/json\r\nContent-Length: {}\r\nRetry-After: 0\r\nConnection: close\r\n\r\n{response}",response.len()).unwrap();
            }
            requests
        }),
    ))
}
#[test]
fn draft_probe_retry_and_key_isolation() -> Result<()> {
    let x = Sandbox::new();
    let (url, server) = fixture(vec![
        (503, "".into()),
        (
            200,
            json!({"data":[{"id":"aa"},{"id":"aa"},{"id":"bb"}]}).to_string(),
        ),
        (401, "credential-test".into()),
    ])?;
    let draft = json!({"kind":"chat","base":format!("{url}/chat/completions/"),"key":fixture_key("credential-test")});
    let a = &x.app;
    // A failed list query is reported, not retried behind the user's back; retrying is manual.
    let first = a.action(json!({"op":"models","draft":draft})).unwrap_err();
    assert!(first.to_string().contains("503"), "{first}");
    assert_eq!(
        a.action(json!({"op":"models","draft":draft}))?,
        json!(["aa", "bb"])
    );
    assert_eq!(a.action(json!({"op":"state"}))?["profiles"], json!([]));
    let p=a.action(json!({"op":"profile","name":"test","kind":"chat","model":"aa","key":fixture_key("credential-test"),"base":draft["base"]}))?;
    assert_eq!(p["base"], url);
    let blocked=a.action(json!({"op":"models","id":p["id"],"draft":{"base":"http://localhost:1/v1","kind":"chat"}})).unwrap_err();
    assert!(blocked.to_string().contains("重新输入"));
    let msg = a
        .action(json!({"op":"testProfile","id":p["id"]}))
        .unwrap_err()
        .to_string();
    assert!(msg.contains("401") && !msg.contains("credential-test"));
    let requests = server.join().unwrap();
    assert!(requests.iter().all(|r| r.contains(if cfg!(windows) {
        "Bearer credential-test"
    } else {
        "Bearer adoing"
    })));
    assert!(requests[0].starts_with("GET /v1/models "));
    Ok(())
}

#[test]
fn retry_and_apply_unique_edit_with_selected_context() -> Result<()> {
    let x = Sandbox::new();
    let a = &x.app;
    let jobs = json!({"jobs":[{"title":"change","write":["base.txt"]}]}).to_string();
    let patch = |key: &str| {
        json!({"files":[{"path":"base.txt","edits":[{"search":key,"replace":"finish"}]}]})
            .to_string()
    };
    let replies = vec![
        "invalid".to_string(),
        jobs.clone(),
        patch("ambiguous"),
        patch("line"),
        jobs,
        patch("wrong"),
        patch("wrong"),
    ];
    let (url, server) = fixture(
        replies
            .into_iter()
            .map(|s| {
                (
                    200,
                    json!({"choices":[{"message":{"content":s}}],"usage":{"total_tokens":3}})
                        .to_string(),
                )
            })
            .collect(),
    )?;
    let p =
        a.action(json!({"op":"profile","name":"local","kind":"chat","base":url,"model":"mock"}))?;
    a.action(json!({"op":"roles","build":p["id"]}))?;
    assert_eq!(
        a.action(json!({"op":"contextFiles","pid":x.pid}))?,
        json!(["base.txt"])
    );
    let task = |file: &str| {
        a.action(
            json!({"op":"create","pid":x.pid,"title":"test","goal":"do","contextPaths":[file]}),
        )
    };
    fs::write(PathBuf::from(&x.root).join("local.txt"), "private")?;
    for bad in ["local.txt", ".env", "../base.txt"] {
        assert!(task(bad).is_err())
    }
    fs::remove_file(PathBuf::from(&x.root).join("local.txt"))?;
    let t = task("base.txt")?;
    assert!(x.idle(&t)["references"][0]["body"].is_null());
    let t = a.action(json!({"op":"approve","id":t["id"],"plan":"go"}))?;
    let path = PathBuf::from(field(&t, "path")).join("base.txt");
    let run = || a.action(json!({"op":"build","id":t["id"]}));
    run()?;
    let done = x.idle(&t);
    assert_eq!(done["tokens"], 12, "{done}");
    assert_eq!(fs::read_to_string(&path)?, "basefinish");
    run()?;
    assert!(field(&x.idle(&t), "problem").contains("未写入"));
    assert_eq!(fs::read_to_string(&path)?, "basefinish");
    let requests = server.join().unwrap();
    assert!(requests[0].contains("baseline"));
    assert!(requests[3].contains("search 必须精确"));
    Ok(())
}

#[test]
fn repair_requires_current_candidate_and_stops_at_review() -> Result<()> {
    let x = Sandbox::new();
    let a = &x.app;
    let (url, server) = fixture(
        [
            json!({"jobs":[{"title":"repair","write":["base.txt"]}]}).to_string(),
            json!({"files":[{"path":"base.txt","content":"fixed"}]}).to_string(),
            "new review".into(),
        ]
        .into_iter()
        .map(|s| {
            (
                200,
                json!({"choices":[{"message":{"content":s}}]}).to_string(),
            )
        })
        .collect(),
    )?;
    let profile =
        a.action(json!({"op":"profile","name":"repair","kind":"chat","base":url,"model":"mock"}))?;
    a.action(json!({"op":"roles","build":profile["id"],"review":profile["id"]}))?;
    let t = x.work("fix");
    fs::write(PathBuf::from(field(&t, "path")).join("base.txt"), "broken")?;
    let t = a.action(json!({"op":"submit","id":t["id"],"command":if cfg!(windows){"findstr fixed base.txt"}else{"grep fixed base.txt"}}))?;
    a.action(json!({"op":"check","id":t["id"]}))?;
    assert!(!field(&x.idle(&t), "problem").is_empty());
    let repair =
        |sha: &V| a.action(json!({"op":"repair","id":t["id"],"sha":sha,"body":"repair-the-text"}));
    assert!(repair(&t["base"]).is_err());
    repair(&t["sha"])?;
    let result = x.idle(&t);
    assert_eq!(result["review"], "new review", "{result}");
    assert_eq!(result["stage"], "review");
    assert_ne!(result["sha"], t["sha"]);
    assert_eq!(result["passed"], result["sha"]);
    assert_eq!(git::head(&x.root)?, t["base"]);
    let calls = server.join().unwrap();
    assert!(calls[0].contains("repair-the-text"));
    Ok(())
}
#[path = "advanced_tests.rs"]
mod advanced_tests;

fn fixture_key(raw: &str) -> &str {
    if cfg!(windows) {
        raw
    } else {
        "${CARGO_PKG_NAME}"
    }
}

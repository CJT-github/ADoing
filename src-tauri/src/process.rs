use crate::field;
#[cfg(windows)]
use crate::hidden;
#[cfg(windows)]
use anyhow::bail;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value as V};
#[cfg(windows)]
use std::os::windows::{io::AsRawHandle, process::CommandExt};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::JobObjects::*,
};

pub type Cancel = Arc<AtomicBool>;
pub fn alive(stop: &Cancel) -> Result<()> {
    ensure!(!stop.load(Ordering::Relaxed), "运行已停止");
    Ok(())
}
pub struct Tree {
    pub child: Child,
    #[cfg(windows)]
    handle: usize,
}
impl Drop for Tree {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            unsafe extern "C" {
                fn kill(pid: i32, sig: i32) -> i32;
            }
            unsafe {
                kill(-(self.child.id() as i32), 9);
            }
        }
        #[cfg(windows)]
        unsafe {
            CloseHandle(self.handle as HANDLE);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
#[cfg(unix)]
pub fn spawn(c: &mut Command) -> Result<Tree> {
    use std::os::unix::process::CommandExt;
    Ok(Tree {
        child: c.process_group(0).spawn().context("无法启动进程")?,
    })
}
#[cfg(windows)]
pub fn spawn(c: &mut Command) -> Result<Tree> {
    hidden(c);
    let mut child = c.spawn().context("无法启动进程")?;
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null()
            || SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as _,
                std::mem::size_of_val(&info) as u32,
            ) == 0
            || AssignProcessToJobObject(job, child.as_raw_handle()) == 0
        {
            let err = std::io::Error::last_os_error();
            let _ = child.kill();
            if !job.is_null() {
                CloseHandle(job);
            }
            bail!("无法管理子进程 · {err}");
        }
        Ok(Tree {
            child,
            handle: job as usize,
        })
    }
}
#[cfg(unix)]
pub fn shell(cwd: &str, cmd: &str) -> Command {
    let mut c = Command::new("sh");
    c.current_dir(cwd).args(["-c", cmd]);
    crate::git::isolate(&mut c);
    c
}
#[cfg(windows)]
pub fn shell(cwd: &str, cmd: &str) -> Command {
    let mut c = Command::new("cmd.exe");
    c.current_dir(cwd)
        .args(["/d", "/s", "/c"])
        .raw_arg(format!("\"{cmd}\""));
    crate::git::isolate(&mut c);
    c
}
#[cfg(unix)]
fn codex_command() -> Command {
    Command::new("codex")
}
#[cfg(windows)]
fn codex_command() -> Command {
    let js = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default())
        .join("npm/node_modules/@openai/codex/bin/codex.js");
    if js.exists() {
        let mut c = Command::new("node");
        c.arg(js);
        c
    } else {
        Command::new("codex.exe")
    }
}

pub fn diagnose() -> Result<V> {
    let probe = |args: &[&str]| -> Result<(bool, String)> {
        let mut cmd = codex_command();
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut tree =
            spawn(&mut cmd).context("未找到 Codex CLI，请检查安装和 PATH 后重启 ADoing")?;
        let start = Instant::now();
        loop {
            if let Some(status) = tree.child.try_wait()? {
                let mut text = String::new();
                if args == ["--version"] {
                    tree.child
                        .stdout
                        .take()
                        .unwrap()
                        .take(128)
                        .read_to_string(&mut text)?;
                }
                return Ok((status.success(), text));
            }
            ensure!(start.elapsed().as_secs() < 10, "Codex CLI 检查超时");
            thread::sleep(Duration::from_millis(60))
        }
    };
    let (ok, v) = probe(&["--version"])?;
    ensure!(ok, "Codex CLI 无法运行，请检查 Node.js 和 CLI 安装");
    let logged = probe(&["login", "status"])?.0;
    ensure!(
        logged,
        "{} · 未确认登录，请在终端运行 codex login 后重试",
        v.trim()
    );
    Ok(json!({"answer":format!("{} · 已登录",v.trim())}))
}

pub fn codex(
    cwd: &str,
    prompt: &str,
    model: &str,
    write: bool,
    team: bool,
    stop: &Cancel,
    report: &(dyn Fn(String) + Sync),
    images: &[std::path::PathBuf],
) -> Result<(String, u64)> {
    let mut cmd = codex_command();
    cmd.current_dir(cwd).args([
        "exec",
        "--ephemeral",
        "--json",
        if team {
            "--subagents"
        } else {
            "--no-subagents"
        },
        "--sandbox",
        if write {
            "workspace-write"
        } else {
            "read-only"
        },
    ]);
    if !model.is_empty() {
        cmd.args(["--model", model]);
    }
    for path in images {
        cmd.arg("--image").arg(path);
    }
    cmd.arg("-");
    execute(&mut cmd, Some(prompt), stop, report)
}
pub fn execute(
    cmd: &mut Command,
    input: Option<&str>,
    stop: &Cancel,
    report: &(dyn Fn(String) + Sync),
) -> Result<(String, u64)> {
    alive(stop)?;
    let err = tempfile::NamedTempFile::new()?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(err.reopen()?);
    let mut tree = spawn(cmd)?;
    let stdout = tree.child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::sync_channel(100);
    thread::spawn(move || {
        for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
            if tx
                .send(String::from_utf8_lossy(&line).trim_end().to_string())
                .is_err()
            {
                break;
            }
        }
    });
    let mut stdin = tree.child.stdin.take().unwrap();
    if let Some(s) = input {
        stdin.write_all(s.as_bytes())?
    }
    drop(stdin);
    let start = Instant::now();
    let mut answer = String::new();
    let mut tokens = 0;
    let mut problem = String::new();
    let status = loop {
        alive(stop)?;
        ensure!(start.elapsed().as_secs() < 1800, "执行超时");
        match rx.recv_timeout(Duration::from_millis(120)) {
            Ok(line) => {
                if input.is_some() {
                    if let Ok(e) = serde_json::from_str::<V>(&line) {
                        match field(&e, "type") {
                            "turn.completed" => {
                                tokens += e["usage"]["input_tokens"].as_u64().unwrap_or(0)
                                    + e["usage"]["output_tokens"].as_u64().unwrap_or(0);
                            }
                            "error" => problem = field(&e, "message").into(),
                            "item.completed" => {
                                let i = &e["item"];
                                match field(i, "type") {
                                    "agent_message" => answer = field(i, "text").to_string(),
                                    "command_execution" => {
                                        report(format!("命令返回 {}", i["exit_code"]))
                                    }
                                    "collab_tool_call" => report(format!(
                                        "子任务 {} · {}",
                                        field(i, "tool"),
                                        field(i, "status")
                                    )),
                                    "file_change" => report(format!("文件更新 {}", i["changes"])),
                                    _ => {}
                                }
                            }
                            _ => {}
                        }
                    }
                } else {
                    answer.push_str(&line);
                    answer.push('\n');
                    if answer.len() > 65000 {
                        answer = answer
                            .chars()
                            .rev()
                            .take(24000)
                            .collect::<String>()
                            .chars()
                            .rev()
                            .collect();
                    }
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                if let Some(code) = tree.child.try_wait()? {
                    break code;
                }
                thread::sleep(Duration::from_millis(40))
            }
            Err(_) => {}
        }
    };
    let mut buf = vec![];
    fs::File::open(err.path())?
        .take(8000)
        .read_to_end(&mut buf)?;
    let errors = String::from_utf8_lossy(&buf);
    ensure!(
        status.success(),
        "退出码 {:?} · {} {} {}",
        status.code(),
        problem,
        errors,
        answer
    );
    if input.is_some() {
        ensure!(!answer.is_empty(), "模型未返回内容 · {problem}")
    } else {
        answer.push_str(&errors);
        if answer.trim().is_empty() {
            answer = "命令通过".into()
        }
    }
    Ok((answer, tokens))
}

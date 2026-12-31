use crate::{
    field, id,
    process::{self, Cancel, Tree},
};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value as V};
use std::{
    fs,
    net::{TcpListener, TcpStream},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tungstenite::{Message, WebSocket};

pub struct Preview {
    pub tree: Tree,
    pub url: String,
    pub nonce: String,
}
pub fn start(cwd: &str, cmd: &str, port: u16) -> Result<Preview> {
    ensure!(port == 0 || port >= 1024, "需要非特权端口");
    let listener = TcpListener::bind(("127.0.0.1", port)).context("端口已被使用")?;
    let port = listener.local_addr()?.port().to_string();
    drop(listener);
    let mut c = process::shell(cwd, &cmd.replace("{port}", &port));
    c.env("PORT", &port)
        .env("HOST", "127.0.0.1")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    let tree = process::spawn(&mut c)?;
    Ok(Preview {
        tree,
        url: format!("http://127.0.0.1:{port}/"),
        nonce: id(),
    })
}
pub fn browser_path() -> Result<std::path::PathBuf> {
    #[cfg(unix)]
    for path in [
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ] {
        if Path::new(path).is_file() {
            return Ok(path.into());
        }
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            for suffix in [
                "Microsoft/Edge/Application/msedge.exe",
                "Google/Chrome/Application/chrome.exe",
            ] {
                let path = Path::new(&base).join(suffix);
                if path.is_file() {
                    return Ok(path);
                }
            }
        }
    }
    bail!("没有找到本机 Edge 或 Chrome")
}
struct Tab {
    socket: WebSocket<TcpStream>,
    next: u64,
}
impl Tab {
    fn call(&mut self, method: &str, params: V) -> Result<V> {
        self.next += 1;
        self.socket.send(Message::text(
            json!({"id":self.next,"method":method,"params":params}).to_string(),
        ))?;
        let start = Instant::now();
        while start.elapsed().as_secs() < 15 {
            let data = self.socket.read()?;
            if !data.is_text() {
                continue;
            }
            let val: V = serde_json::from_str(data.to_text()?)?;
            if val["id"] == self.next {
                ensure!(val["error"].is_null(), "浏览器操作失败 {}", val["error"]);
                return Ok(val["result"].clone());
            }
        }
        bail!("浏览器响应超时")
    }
    fn eval(&mut self, expr: &str) -> Result<V> {
        let result = self.call(
            "Runtime.evaluate",
            json!({"expression":expr,"returnByValue":true,"timeout":3000}),
        )?;
        ensure!(
            result["exceptionDetails"].is_null(),
            "步骤执行异常，请检查选择器"
        );
        Ok(result["result"]["value"].clone())
    }
}
pub fn check(url: &str, steps: &V, stop: &Cancel, home: &Path) -> Result<V> {
    let list = steps.as_array().context("请提供验收步骤")?;
    ensure!(
        !list.is_empty() && list.len() <= 40,
        "需要 1 到 40 个验收步骤"
    );
    let dir = tempfile::tempdir()?;
    let mut cmd = Command::new(browser_path()?);
    cmd.arg(format!("--user-data-dir={}", dir.path().display()))
        .args([
            "--remote-debugging-port=0",
            "--headless=new",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--window-size=1340,900",
            "about:blank",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut browser = process::spawn(&mut cmd)?;
    let start = Instant::now();
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()?;
    let mut tab = loop {
        process::alive(stop)?;
        ensure!(
            start.elapsed().as_secs() < 25 && browser.child.try_wait()?.is_none(),
            "无法连接独立浏览器"
        );
        thread::sleep(Duration::from_millis(150));
        let Ok(content) = fs::read_to_string(dir.path().join("DevToolsActivePort")) else {
            continue;
        };
        let Ok(port) = content.lines().next().unwrap_or("").parse::<u16>() else {
            continue;
        };
        let Ok(resp) = client
            .get(format!("http://127.0.0.1:{port}/json/list"))
            .send()
        else {
            continue;
        };
        let pages: Vec<V> = resp.json()?;
        let Some(page) = pages.iter().find(|p| p["type"] == "page") else {
            continue;
        };
        let stream = TcpStream::connect(("127.0.0.1", port))?;
        stream.set_read_timeout(Some(Duration::from_secs(12)))?;
        let socket = tungstenite::client(field(page, "webSocketDebuggerUrl"), stream)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .0;
        break Tab { socket, next: 0 };
    };
    let wait = Instant::now();
    loop {
        process::alive(stop)?;
        if client
            .get(url)
            .send()
            .is_ok_and(|r| r.status().is_success())
        {
            break;
        }
        ensure!(wait.elapsed().as_secs() < 25, "预览未就绪");
        thread::sleep(Duration::from_millis(300));
    }
    tab.call("Page.navigate", json!({"url":url}))?;
    let mut records = vec![];
    for step in list {
        let selector = json!(field(step, "selector"));
        let value = json!(field(step, "value"));
        let action=match field(step,"action"){
   "text"=>format!("!!document.body && document.body.innerText.includes({value})"),
   "visible"=>format!("!!document.querySelector({selector})?.getClientRects().length"),
   "click"=>format!("(()=>{{const e=document.querySelector({selector}); if(!e || !e.getClientRects().length||e.disabled)return false;e.click();return true}})()"),
   "fill"=>format!("(()=>{{const e=document.querySelector({selector});if(!e)return false;Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,{value});e.dispatchEvent(new Event('input',{{bubbles:true}}));return true}})()"),
   _=>bail!("未知的浏览器步骤")
  };
        let expr = format!(
            "location.origin===new URL({}).origin && document.readyState!=='loading' && ({action})",
            json!(url)
        );
        let begin = Instant::now();
        loop {
            process::alive(stop)?;
            thread::sleep(Duration::from_millis(200));
            if tab.eval(&expr)? == true {
                break;
            }
            ensure!(
                begin.elapsed().as_secs() < 12,
                "第 {} 步未通过 · {}",
                records.len() + 1,
                step
            );
        }
        records.push(step.clone())
    }
    thread::sleep(Duration::from_millis(200));
    let shot = tab.call("Page.captureScreenshot", json!({"format":"png"}))?;
    let file = format!("{}.png", id());
    fs::create_dir_all(home.join("evidence"))?;
    fs::write(
        home.join("evidence").join(&file),
        STANDARD.decode(field(&shot, "data"))?,
    )?;
    Ok(json!({"screenshot":file,"steps":records,"at":crate::now()}))
}

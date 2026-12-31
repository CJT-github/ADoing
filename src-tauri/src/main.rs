#![cfg_attr(
    all(feature = "desktop", windows, not(debug_assertions)),
    windows_subsystem = "windows"
)]
mod agents;
mod browser;
mod changes;
mod delivery;
mod designs;
mod desk;
mod git;
mod history;
mod journal;
mod memory;
mod models;
mod monitor;
mod preview;
mod process;
mod records;
mod resources;
mod sessions;
mod skills;
mod stream;
#[cfg(test)]
mod tests;
mod tools;
mod transport;
#[cfg(feature = "desktop")]
mod updates;
mod wire;
mod workflow;
use anyhow::{ensure, Result};
use desk::Desk;
use serde_json::Value as V;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(any(test, feature = "desktop"))]
use std::sync::Arc;
#[cfg(windows)]
const OPEN: &str = "explorer.exe";
#[cfg(target_os = "macos")]
const OPEN: &str = "open";
#[cfg(all(unix, not(target_os = "macos")))]
const OPEN: &str = "xdg-open";
const HOME: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}
fn id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}
fn field<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}
fn required<'a>(v: &'a V, k: &str) -> Result<&'a str> {
    let text = field(v, k);
    ensure!(!text.is_empty(), "请填写必填项 {k}");
    Ok(text)
}
fn hidden(c: &mut std::process::Command) {
    #[cfg(unix)]
    let _ = c;
    #[cfg(windows)]
    c.creation_flags(0x08000000);
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn request(data: V, desk: tauri::State<'_, Arc<Desk>>) -> std::result::Result<V, String> {
    let app = desk.inner().clone();
    tauri::async_runtime::spawn_blocking(move || app.action(data).map_err(|e| format!("{e:#}")))
        .await
        .map_err(|e| e.to_string())?
}
fn main() {
    let dir = std::env::var_os("ADOING_DESKTOP_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            std::path::PathBuf::from(std::env::var_os(HOME).unwrap()).join(".adoing-native")
        });
    #[cfg(not(feature = "desktop"))]
    if let Err(e) = git::require() {
        eprintln!("{e:#}");
        std::process::exit(2);
    }
    let app = Desk::new(dir).expect("无法打开 ADoing 数据");
    #[cfg(not(feature = "desktop"))]
    {
        use std::io::BufRead;
        let port = std::env::var("ADOING_PORT")
            .ok()
            .map(|s| s.parse::<u16>().expect("Invalid ADOING_PORT"))
            .unwrap_or(0);
        let url = browser::launch((), app.clone(), port).expect("Unable to bind local service");
        println!("ADoing {url}");
        eprintln!("Private local URL. Type stop to shut down.");
        for line in std::io::stdin().lock().lines().map_while(|s| s.ok()) {
            if line.trim() == "stop" {
                app.shutdown();
                return;
            }
        }
        loop {
            std::thread::park()
        }
    }
    #[cfg(feature = "desktop")]
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Pending::default())
        .manage(app.clone())
        .manage(browser::Gateway::default())
        .setup(|app| {
            use tauri::Manager;
            if std::env::args().any(|s| s == "--web") {
                browser::open_browser(app.handle().clone(), app.state(), app.state(), true)
                    .map_err(std::io::Error::other)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            request,
            updates::check_update,
            updates::install_update,
            browser::open_browser,
            browser::sample_window
        ])
        .build(tauri::generate_context!())
        .expect("无法打开桌面程序")
        .run(move |_, e| {
            if matches!(e, tauri::RunEvent::Exit) {
                app.shutdown();
            }
        });
}

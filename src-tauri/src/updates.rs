use crate::desk::Desk;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{async_runtime::Mutex, ipc::Channel, AppHandle, State, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

// Only the native process holds the checked release and its download URL.
#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

fn main_window(window: &WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("请在桌面主窗口更新。");
    }
    Ok(())
}

fn release_asset(url: &str, version: &str) -> bool {
    let prefix = format!("https://github.com/CJT-github/ADoing/releases/download/v{version}/");
    url.strip_prefix(&prefix).is_some_and(|name| {
        name.starts_with("ADoing")
            && !name.contains(['/', '?', '#'])
            && (name.ends_with("-setup.exe") || name.ends_with(".app.tar.gz"))
    })
}

#[tauri::command]
pub async fn check_update(
    window: WebviewWindow,
    app: AppHandle,
    pending: State<'_, Pending>,
    desk: State<'_, Arc<Desk>>,
) -> Result<Option<Value>, &'static str> {
    main_window(&window)?;
    let mut slot = pending.0.try_lock().map_err(|_| "正在处理更新。")?;
    *slot = None;
    let workspace = desk.inner().clone();
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version.cmp_precedence(&current).is_gt()
        })
        .on_before_exit(move || {
            // Windows starts NSIS and exits without sending RunEvent::Exit.
            workspace.shutdown();
            handle.cleanup_before_exit();
        })
        .build()
        .map_err(|_| "更新配置无效。")?;
    let Some(mut update) = updater.check().await.map_err(|err| match err {
        Error::ReleaseNotFound => "未找到更新清单，请稍后重试。",
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            "新版本暂未提供适用于此平台的安装包。"
        }
        _ => "检查更新失败，请检查网络后重试。",
    })?
    else {
        return Ok(None);
    };
    if !release_asset(update.download_url.as_str(), &update.version) || update.signature.is_empty()
    {
        return Err("更新清单无效，请稍后重试。");
    }
    update.timeout = Some(Duration::from_secs(600));
    let info = json!({"version": update.version, "notes": update.body});
    *slot = Some(update);
    Ok(Some(info))
}

#[tauri::command]
pub async fn install_update(
    window: WebviewWindow,
    app: AppHandle,
    pending: State<'_, Pending>,
    desk: State<'_, Arc<Desk>>,
    version: String,
    progress: Channel<Value>,
) -> Result<(), &'static str> {
    main_window(&window)?;
    let slot = pending.0.try_lock().map_err(|_| "正在处理更新。")?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("版本已变化，请重新检查更新。")?
        .clone();
    drop(desk.update_guard()?);
    let mut received = 0;
    let mut last = 0;
    let bytes = update
        .download(
            |len, total| {
                received += len as u64;
                if received - last >= 128 * 1024 || total == Some(received) {
                    last = received;
                    let _ = progress.send(json!({ "received": received, "total": total }));
                }
            },
            || {},
        )
        .await
        .map_err(|err| match err {
            Error::Network(_) | Error::Reqwest(_) => "下载失败，请检查网络后重试。",
            _ => "更新包签名校验失败，已取消安装。",
        })?;
    let workspace = desk.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // A task could have started while the package was downloading.
        let _guard = workspace.update_guard()?;
        let _ = progress.send(json!({"installing": true}));
        update
            .install(bytes)
            .map_err(|_| "安装失败，请检查安装目录权限和可用空间。")?;
        app.restart()
    })
    .await
    .map_err(|_| "安装更新失败。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_matching_release_assets_are_accepted() {
        let base = "https://github.com/CJT-github/ADoing/releases/download/v1.0.0";
        for name in ["ADoing_1.0.0_x64-setup.exe", "ADoing_aarch64.app.tar.gz"] {
            let url = format!("{base}/{name}");
            assert!(release_asset(&url, "1.0.0"));
            assert!(!release_asset(&url, "0.9.0"));
            assert!(!release_asset(
                &url.replace("github.com", "github.com.invalid"),
                "1.0.0"
            ));
        }
        assert!(!release_asset(&format!("{base}/ADoing.zip"), "1.0.0"));
    }

    #[test]
    fn install_excludes_other_requests_and_releases_on_failure() {
        let temp = tempfile::tempdir().unwrap();
        let desk = Desk::new(temp.path().into()).unwrap();
        let guard = desk.update_guard().unwrap();
        assert!(desk.update_guard().is_err());
        assert!(desk.action(json!({"op":"state"})).is_err());
        drop(guard);
        assert!(desk.action(json!({"op":"state"})).is_ok());
    }
}

//! Shared loopback HTTP transport.
use crate::{Desk, V};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
    Method, Request, Response,
};
use hyper_util::rt::TokioIo;
use serde_json::json;
use std::{convert::Infallible, net::TcpListener, sync::Arc, time::Duration};

#[cfg(not(feature = "desktop"))]
include!(concat!(env!("OUT_DIR"), "/assets.rs"));
#[cfg(not(feature = "desktop"))]
type Host = ();
#[cfg(feature = "desktop")]
type Host = tauri::AppHandle;
#[cfg(feature = "desktop")]
#[derive(Default)]
pub struct Gateway(std::sync::Mutex<Option<String>>);
struct Endpoint {
    #[cfg(feature = "desktop")]
    app: Host,
    desk: Arc<Desk>,
    host: String,
    bearer: String,
}
type Reply = Response<Full<Bytes>>;

fn response(status: u16, kind: &str, data: impl Into<Bytes>) -> Reply {
    Response::builder().status(status).header("Content-Type",kind)
    .header("Cache-Control","no-store")
    .header("Referrer-Policy","no-referrer")
    .header("X-Content-Type-Options","nosniff")
    .header("Content-Security-Policy","default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
    .body(Full::new(data.into())).unwrap()
}
impl Endpoint {
    async fn handle(&self, request: Request<Incoming>) -> Reply {
        let denied = || response(403, "text/plain", "Access denied");
        let header = |k: &str| {
            request
                .headers()
                .get(k)
                .and_then(|s| s.to_str().ok())
                .unwrap_or("")
        };
        if header("host") != self.host {
            return denied();
        }
        let path = request.uri().path();
        if request.method() == Method::GET {
            if path != "/"
                && !(path.starts_with("/assets/")
                    && path[8..]
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
            {
                return denied();
            }
            let name = if path == "/" {
                "index.html"
            } else {
                &path[1..]
            };
            #[cfg(not(feature = "desktop"))]
            if let Some((mime, bytes)) = embedded(name) {
                return response(200, mime, bytes);
            }
            #[cfg(feature = "desktop")]
            if let Some(asset) = self.app.asset_resolver().get(name.to_string()) {
                return response(200, asset.mime_type(), asset.bytes().to_vec());
            }
            return response(404, "text/plain", "Missing asset");
        }
        if path != "/request"
            || request.method() != Method::POST
            || header("origin") != format!("http://{}", self.host)
            || header("authorization") != self.bearer
            || header("content-type") != "application/json"
        {
            return denied();
        }
        let Ok(Ok(data)) = tokio::time::timeout(
            Duration::from_secs(20),
            // Allow room for the base64 representation of 10 MiB of chat attachments.
            Limited::new(request.into_body(), 16 * 1024 * 1024).collect(),
        )
        .await
        else {
            return denied();
        };
        let Ok(payload) = serde_json::from_slice::<V>(&data.to_bytes()) else {
            return denied();
        };
        let desk = self.desk.clone();
        let body = match tokio::task::spawn_blocking(move || desk.action(payload)).await {
            Ok(Ok(val)) => json!({"value":val}),
            Ok(Err(error)) => json!({"error":format!("{error:#}")}),
            Err(_) => json!({"error":"工作台执行异常"}),
        };
        response(200, "application/json", body.to_string())
    }
}

pub fn launch(app: Host, desk: Arc<Desk>, port: u16) -> std::io::Result<String> {
    let socket = TcpListener::bind(("127.0.0.1", port))?;
    socket.set_nonblocking(true)?;
    let host = socket.local_addr()?.to_string();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let url = format!("http://{host}/#{token}");
    #[cfg(not(feature = "desktop"))]
    let _ = app;
    let endpoint = Arc::new(Endpoint {
        #[cfg(feature = "desktop")]
        app,
        desk,
        host,
        bearer: format!("Bearer {token}"),
    });
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    std::thread::Builder::new()
        .name("adoing-web".into())
        .spawn(move || {
            runtime.block_on(async move {
                let Ok(listener) = tokio::net::TcpListener::from_std(socket) else {
                    return;
                };
                while let Ok((stream, _)) = listener.accept().await {
                    let endpoint = endpoint.clone();
                    tokio::spawn(async move {
                        let handle = service_fn(move |req| {
                            let endpoint = endpoint.clone();
                            async move { Ok::<_, Infallible>(endpoint.handle(req).await) }
                        });
                        let _ = http1::Builder::new()
                            .keep_alive(false)
                            .timer(hyper_util::rt::TokioTimer::new())
                            .header_read_timeout(Duration::from_secs(8))
                            .serve_connection(TokioIo::new(stream), handle)
                            .await;
                    });
                }
            })
        })?;
    Ok(url)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn open_browser(
    app: tauri::AppHandle,
    desk: tauri::State<'_, Arc<Desk>>,
    gateway: tauri::State<'_, Gateway>,
    open: bool,
) -> Result<String, String> {
    let mut guard = gateway.0.lock().unwrap();
    if guard.is_none() {
        *guard = Some(launch(app, desk.inner().clone(), 0).map_err(|e| e.to_string())?);
    }
    let url = guard.as_ref().unwrap().clone();
    if open {
        std::process::Command::new(crate::OPEN)
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(url)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn sample_window(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let token = uuid::Uuid::parse_str(&key).map_err(|_| "无效窗口编号".to_string())?;
    let path = format!("index.html?sample={token}");
    // WebView2 windows sharing a profile need identical browser arguments.
    let mut window = tauri::WebviewWindowBuilder::new(
        &app,
        format!("sample-{token}"),
        tauri::WebviewUrl::App(path.into()),
    );
    if let Some(args) = app
        .config()
        .app
        .windows
        .first()
        .and_then(|w| w.additional_browser_args.as_deref())
    {
        window = window.additional_browser_args(args);
    }
    window
        .title("ADoing · 原型预览")
        .inner_size(1040., 760.)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

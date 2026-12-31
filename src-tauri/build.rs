#[cfg(feature = "desktop")]
fn main() {
    tauri_build::build()
}

// The standalone service embeds exactly the files emitted by the frontend build.
#[cfg(not(feature = "desktop"))]
fn main() {
    use std::{env, fs, path::PathBuf};
    println!("cargo:rerun-if-changed=../dist");
    let dir = PathBuf::from("../dist")
        .canonicalize()
        .expect("Run npm run ui before building the server");
    let mut files = vec![dir.join("index.html")];
    for f in fs::read_dir(dir.join("assets")).unwrap() {
        let path = f.unwrap().path();
        if path.is_file() {
            files.push(path)
        }
    }
    files.sort();
    let mut source =
        String::from("fn embedded(path:&str)->Option<(&'static str,&'static [u8])>{match path {\n");
    for file in files {
        let mime = match file.extension().and_then(|s| s.to_str()) {
            Some("html") => "text/html; charset=utf-8",
            Some("js") => "application/javascript",
            Some("css") => "text/css",
            Some("svg") => "image/svg+xml",
            Some("woff2") => "font/woff2",
            Some("png") => "image/png",
            _ => continue,
        };
        let name = file
            .strip_prefix(&dir)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        source.push_str(&format!(
            "{name:?}=>Some(({mime:?},include_bytes!({file:?}))),\n"
        ));
    }
    source.push_str("_=>None}}");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        source,
    )
    .unwrap();
}

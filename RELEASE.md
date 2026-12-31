# 发布桌面更新

客户端读取 [GitHub 最新正式版的 latest.json](https://github.com/CJT-github/ADoing/releases/latest/download/latest.json)。仅新于当前版本的正式版可安装。普通的 `npm run bundle` 和 `npm run bundle:mac` 仍可在没有签名私钥的机器上运行。

1. 同步递增 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 中的应用版本号。使用三段数字，例如 `0.13.0`。
2. 使用与 `plugins.updater.pubkey` 配对的 Tauri 签名私钥。脚本默认读取当前用户主目录下的 `.tauri/adoing/updater.key` 和 `updater.key.pub`。在其他受信任的构建环境可通过安全存储注入 `TAURI_SIGNING_PRIVATE_KEY` 及对应的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。请加密备份私钥，切勿提交、上传到 Release 或写进前端。丢失密钥后，已安装的客户端无法验证新密钥签发的更新。
3. 在 Windows x64、macOS Intel 或 Apple Silicon 上分别执行 `npm ci` 和 `npm run bundle:update`。可在命令执行前设置环境变量 `ADOING_RELEASE_NOTES` 填写更新说明。构建结果在 `.cache/releases/v<版本号>/`。Windows 使用 NSIS 安装包，macOS 使用各架构的 `.app.tar.gz`，首次安装可另附 DMG。
4. 多平台发布时，将同一版本各平台的包和对应的 `.sig` 放到同一输出目录，再执行 `npm run update:manifest` 生成合并的 `latest.json`。确认目录里只有本次要发布的包。单平台构建已生成清单。
5. 在 `CJT-github/ADoing` 创建 GitHub Release 草稿，标签严格使用 `v<版本号>`，例如 `v0.13.0`。原名上传输出目录内的安装包、签名和 `latest.json`，核对清单后发布为最新正式版。仅创建标签或上传源码不会触发更新。

发布后用上一版安装程序打开「关于 ADoing」，核对版本号、更新说明、安装重启和原有数据。请在没有运行中任务的隔离工作台上验收。

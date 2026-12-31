# ADoing 0.12.0 独立实现验收记录

## 真实模型复测 · 2026-12-31

**合成任务端到端验收通过。** Windows 独立服务在临时 Git 仓库与临时工作台执行。生成请求仅含合成上下文，不含开发仓库文件、真实技能或个人资料。未修改 CC Switch、系统代理或用户的默认模型。下表仅计本轮新增授权的 10 次请求，原 5 次 404 单独记录在下一节。

| 次序 | 实际请求 | 结果 | 脱敏记录 |
| --- | --- | --- | --- |
| 1 | 当前 Claude 连接直连 Messages，原模型 `devin/claude-fable-5-2-high` | HTTP 502，无正文。转发器拦截后续重试，日志内 403 为本机拦截。 | real1.log |
| 2 | 同一网关的另一条已配置 Responses 连接查询模型列表 | HTTP 200，包含已映射的 `gpt-6.1-sol`。 | real2.log |
| 3–7 | Responses 流式生成，`gpt-6.1-sol` | 5 次 HTTP 200。Main 完成说明图，负责人分派、执行者 1 完成、负责人增派、执行者 2 完成。 | real3.log |
| 8–9 | Messages 连接查询模型列表，先检查当前 ID，再查同系列可用 ID | 两次 HTTP 200，均未列出原默认 ID。 | real4.log、real5.log |
| 10 | 使用相同 Messages 地址和凭据，仅本次指定 `devin/swe-2-flash-medium` | HTTP 200，收到流式正文，说明图通过。 | real6.log |

实际用量为 3 次模型列表查询和 7 次生成请求，合计 10/10。6 次成功生成在工作台记录了 2,004 tokens，其中 Responses 的 Main 为 386，团队为 1,568，Messages 的 Main 为 50。供应商实际计费以其账单为准。

两次 Main 成功样本均读取了落盘的说明图版本并检出「人工审核」。团队验收确认确实增派 1 项分工，第二项依赖第 0 项，两个执行者均已完成，工作区发布标志为真，文件 `first.txt` 和 `second.txt` 分别为 `alpha` 和 `beta`。合成计划由脚本确认，未向远端仓库发布。原模型 502 的服务端内部原因未能确认。原代理和原默认模型未通过复测，成功路径使用直连。Messages 只验了 Main，完整团队样本来自 Responses。以上范围不含自动提案、人工退改、重新送审和最终合并。

## Anthropic Messages 404 修复 · 2026-12-31

上轮 5 次真实请求均失败。逐条核对本机代理的请求日志，4 次流式、1 次非流式都指向同一条旧连接，该连接配置为 OpenAI 官方 `/v1`，验收使用的是 Anthropic Messages。代理记录中的上游和模型映射与 CC Switch 当前选中的 Claude 连接不一致。未取得上游完整路径，无法断言存在重复 `/v1`。这 5 次请求均无有效正文或已报告的 token。

验收程序增加只读选取当前 Claude 连接的方式，要求配置和数据库的选择一致。地址、模型、鉴权来自同一条记录，拒绝错误协议、跳转和代理占位令牌。仅向临时服务提供一次性回环凭据，保留上游状态码，错误日志只记录类别。桌面端拒绝 Anthropic Messages 搭配 OpenAI 官方地址。引导和设置支持显式 Bearer 令牌。本次未改动系统代理、已保存的用户配置或现有安装。

| 检查 | 结果 |
| --- | --- |
| Rust / Node | Windows 发布模式 115 项通过，Node 14 项通过，无跳过。 |
| 回环端到端 | 404、503 各仅收到一次请求，未泄露上游错误正文。单次 SSE 说明图、5 次 SSE 说明图及两批 Worker 均通过。校验两种鉴权头互斥、版本前缀、第二批依赖、两个文件正文和发布状态。 |
| Edge | 新增 messagesAuth，首次脚本误开全局弹窗遮挡导航，修正取景步骤后通过。首次引导及英文设置回归通过。 |
| Windows | 独立服务、桌面端、NSIS 构建通过。本次未执行安装或替换用户应用。Vite 仍提示部分压缩块超过 500 kB。 |
| 真实复测 | 新授权 10 次已全部执行。两种协议的真实结果见上节。 |

本节证据在 `.cache/evidence/live404/`。真实调用和回环测试分开计数。检查点 9 及以前的记录保留原执行结果。

## 第三轮检查点 9 · 2026-12-31

以下为本轮实际执行结果。受控模型与真实上游分开记录。文件名对应 ADoing-Checks.zip 里的 logs 和 ui 目录。

| 范围 | 结果 |
| --- | --- |
| 基线与回归 | 增派及流程图在修复前均断言失败（before.log）。Windows 最终 `npm run desktop:test` 114/114，其中 cp9 新增 4 项覆盖跨批同文件依赖、图卡读取、项目外部技能更新与失效、并行 Worker 正文隔离。项目技能测试最初手工拼接来源路径被拒绝，调整为使用真实 scan 返回的候选后通过。见 windows.log。 |
| 桌面与服务 | `npm run desktop:smoke` 通过 WebView2 与配套 Edge 检查。随后 `npm run bundle` 重建常规发行版。Windows 独立服务的 service-smoke、persist-smoke、compat-smoke 通过。0.11.0 与检查点 8 均可读取和恢复，后者首次误用 0.11 断言，补上 --from-012 后通过。 |
| 前端 | `npm test` 12/12（含早期 Web 实验版），verify-alerts 4 组通过，cargo fmt、git diff --check 通过。Vite 提示部分块超过 500 kB。 |
| Edge | review-ui.mjs 共 37 个场景分组通过。ui-final.log 13 项，r-ui.log 8 项与 other-ui.log 16 项各有一项初次失败。r09 改在同一帧测量两栏，chatInput 将回复定位限定在讨论抽屉，见 retest.log 与 chat-retest.log。外部技能初次未展开目录，展开后复测通过。 |
| 界面证据 | expansion 在首个 Worker 未结束时手动增派，检查旧 run 被拒、跨批依赖、写入文件和关闭后的拒绝。还验证画布连线动画与减少动态效果。liveSkill 验证刷新、支持文件更新、受保护路径及来源移除。prototype 在聊天和新窗口实际解码流程图。streaming 用本地 SSE 让生成中正文转为说明，阅读视图同步更新，工具后截断的公开消息默认折叠。500 条事件、60 万字符的 5 次采样中位数为详情 37 ms、日志 97 ms。仅代表本机此次结果。 |
| 安装与卸载 | `npm run install:test:win` 创建独立名称、标识符与二进制名的 NSIS 测试包，避免与正在使用的旧版同名。当前用户静默安装、注册、启动并打开临时库、卸载、注册项与快捷方式清理和数据标记保留均已验证。见 installer.log。正式同名安装程序只构建，未覆盖旧版，未测升级与交互向导。 |
| Linux x64 | 在独立 Debian 12 容器安装 Git 2.47.3、Node 24.19.0 和 Rust 1.99.0。首次整理构建输入时缺少 README，补齐后发现 Git 2.39.5 低于要求，更新容器 Git 后构建和服务重启通过。普通用户持久化通过。Rust 113/114，只有 browser_proof 失败，普通用户复测相同。Chromium 156 启动时报创建命名空间权限不足。保留沙箱设置。见 linux-final.log、linux-user.log 和 linux-ui.log。 |
| 真实模型 | 仅向本机配置的 Anthropic 兼容连接提交合成 Main 对话。4 次流式和 1 次非流式共 5 次 HTTP 404，已用完本轮授权，未取得有效正文或上游用量，未进入真实 Worker 阶段。见 live*.log。脚本要求明确传入本次请求上限，不随回归自动运行。 |
| macOS | 新增 Tauri 平台配置、图标生成、App/DMG 构建、临时安装卸载检查以及手动触发的双架构工作流。仅在 Windows 检查了脚本语法，无 Mac 主机、未触发远程执行，未验证签名或公证。 |

已知边界见 PARITY.md 检查点 9。未测试所有供应商的异常流组合。没有用本地模拟结果代替真实模型验收。

## 第三轮检查点 8 · 2026-12-31

版本 0.12.0。所有操作使用临时 Git 仓库、隔离的工作台和本地模拟模型。证据归档 ADoing-Checks.zip 包含日志、界面截图和性能采样。用 `npm run desktop:test` 可执行全部 Rust 用例。工作区快速测试脚本 `.cache/t.ps1 cp8` 使用相同编译配置及 cp8 过滤条件，未包含在源码包中。

| 检查 | 结果及证据 |
| --- | --- |
| 修复前 | before.log 的两项失败分别为未请求就发送技能正文、移交时缺失支持文件版本。before-delegate.log 确认 Worker 没有收到委派内容。before-keys.log 复现画布缺少键盘入口。before-log.log 复现成员没有漏斗，before-public.log 复现最终消息缺少执行关联。 |
| U-SKILL-1/2/3、U-TASK-5 | 6 项 cp8 用例通过。覆盖角色与项目隔离、二进制与越界拒绝、重复中止、单轮过期、移入回收站后保留旧版本、最后引用删除后释放、共享分配委派以及越权委派拒绝。skillRead 在模拟服务逐次核对主说明、记忆与支持文件可见时机，修改文件后核对原调用版本。见 public-check.log、ui/skill-usage.png。 |
| 分段读取 | skillChunks 在 15,999 字节中文之后放入四字节表情，验证 UTF-8 切分、无效偏移、6 次续读和超限停止。初版测试把片段数当成使用记录数，次版误认为偏移 3 字节就能读完整个文件尾部。已按实际工具响应计数，独立核对同一个运行、使用者、文件、版本和来源只产生一条记录。见 chunk-test.log、chunk-check.log、chunk-final.log 和 chunk-package.log。 |
| U-EVO-2 | Edge branches 覆盖工作分支首次提交、快进、删除，方向键选卡、键盘缩放、打开与关闭详情返回原焦点、360px 定位。evolution 在 131 次提交下验证 PageDown、普通滚轮保持光标位置、回到最新、分页。见 ui/timeline-keyboard.png、ui/branch.png。 |
| U-LIVE-2/4 | members 在 6 个执行 ID 的夹具中检查负责人在前、同名不混用、翻页、20,000 与 20,001 字边界及展开正文。biglog 验证最近 500 条先截取再筛选、返回原记录、切换页签、取消筛选。log 用连续重命名把旧记录挤出窗口后验证回看与跳回最新。见 ui/member-id.png、ui/log-filter.png 和 ui/log-old-window.png。 |
| Windows 回归 | `npm test` 12/12，含旧实验版测试。`node scripts/verify-alerts.mjs` 4 组通过。`npm run desktop:test` 110/110，无跳过。`npm run desktop:smoke` WebView2 与配套 Edge 通过，日志中保留控件配色提示。`npm run bundle`、`npm run service:build`、`git diff --check`、未跟踪文件空白检查、`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`npm ls --depth=0` 通过。 |
| Edge 服务 | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` 初次 32/33。用例在后台登记首个项目，页面重载过程移除旧复选框。调整后首次误入项目设置，随后改为加载看板后明确打开全局设置，工作区与解压版各复测通过。加入分段测试后，最终 34 个场景分三组全部通过，含 R04–R11。见 sources-*.log、suite-1.log 至 suite-3.log。 以 1440×1000、500 条事件、60 万字符和 3 个执行者采样 5 次，详情和日志中位数分别为 37 ms、87 ms。只代表本机此次结果。见 final-ui.log、ui/task-detail-benchmark.json。 |
| Windows 独立解压 | 从源码解压到 .cache/cp8，执行 `npm ci`、`npm run service:build` 和 `npm run bundle`。首次便携验证发现调试端口仍由桌面冒烟程序占用，等待其结束后再启动普通程序，进程正常响应，19374 无监听。解压服务通过 service-smoke、persist-smoke、compat-smoke（0.11、早期 0.12 和检查点 7）、13 项 Edge 界面场景和独立 skillChunks。见 clean-*.log、normal.log、pkg-*.log、package-ui.log。 |
| Linux x64 | 新容器 Rust 1.99.0、Node 24.19.0、Git 2.47.3 下，`npm ci`、`npm run service:unix`、`node scripts/service-smoke.mjs .cache/service/release/adoing` 均通过。普通用户执行 persist-smoke 和 skillChunks 的纯 API 部分通过。独立 tar.gz 解压后复测服务。见 linux-build.log、linux-persist.log、linux-chunks.log 和 linux-package.log。 |
| Linux 受阻 | `cargo test --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --target-dir .cache/service` 109/110。仅 browser_proof 失败，普通用户单独复测也失败。Chromium 独立启动提示创建命名空间被拒绝，未关闭沙箱或调整主机权限。见 linux-cargo.log、linux-qa.log、browser-start.log。 |

编译后补齐分段测试、设置入口测试与报告，未改程序源码。源码包和解压目录共核对 99 个文件。npm 提示 esbuild 的安装脚本许可未配置，Vite 提示部分压缩块超过 500 kB。未在 macOS、真实提供商、系统通知中心或 NSIS 实际安装环境验证。U-SKILL 外部目录、U-TASK-5/6 动态分工与工具、U-PROTO-1、U-EVO-1/2 并行取景和动效、U-LIVE-2/4 流式分类与成员详情、V-RES-1 / V-BENCH-1 等仍有差距，详见 PARITY.md。

## 第三轮检查点 7 · 2026-12-31

版本 0.12.0，工作区 ADoing。使用临时 Git 仓库、独立工作台与本地模拟服务，来源扫描用例临时指定测试用户目录。没有调用真实模型。日志在 `.cache/evidence/cp7/`，交付证据见 ADoing-Checks.zip 的 logs、ui、desktop 和 package-ui 目录。

| 验收 | 实测 |
| --- | --- |
| 基线 | `powershell -NoProfile -File .cache/t.ps1 cp7` 首次无法导入目录。Edge directory 缺少文件夹输入框。按角色保存操作未找到，sources 缺少管理入口。加入来源配置后发现旧后端会忽略同时启用参数，接受无效会话的加载请求。见 before.log、ui-before.log、role-before.log、sources-before.log、main-before.log。 |
| U-SKILL-1 | 新增 Rust 测试覆盖路径、大小、非文本主说明、重名、过期保存、禁止单删主说明、保留二进制、删除子目录和新身份。用不可替换的 workspace.json 模拟存储故障，读回旧版本并确认没有多余文件包。用延迟的本地模型验证正在单次引用的技能拒绝写入与删除。Edge directory 选择临时目录，新增和删除文件，切换保留草稿，二进制下载逐字节比对，另一次写入后过期提交被拒，重启读取，确认来源不变。见 ui/skill-files.png 和 ui/skill-files-mobile.png。 |
| U-SKILL-1 来源 | sources 在 .agents 与 .codex 中准备同名技能，检查跨筛选选择、Esc 放弃、取消加载和重启后恢复同一 ID。onboarding 核对重扫后选择仍在。管理页与引导的首次脚本分别匹配到两个文本输入框或隐藏路径，已限定为搜索框和准确名称。见 sources.log、main-check.log、ui/sources.png。 |
| U-SKILL-2 | instructions 在独立窗口修改指令，验证旧草稿保留、拒绝覆盖、清空、重新打开。matrix 从 Agent 页只读打开技能，不改变分配。Rust cp7_instructions 验证旧版整页保存不能覆盖其他角色。见 role-rust.log、ui/role-instructions.png。 |
| U-SKILL-3 | mainSources 在两个来源中分别仅加载或加载并指定 Main，取消时不写入，校验无效会话和过期同名分配均无部分加载。不新增任务或消息。见 ui/main-sources.png。 |
| Windows 初次全量 | `npm run desktop:test` 初次 103/104。停止项目测试中，真实子进程可在调用者拿到 wait=0 返回值前结束。测试构建在取消后的注销点加入同步，等完成中间状态、重复停止与重开拒绝断言后释放，再验证最终状态。未跳过断言，普通构建不含同步点。见 rust.log。 |
| Windows 交互 | `npm run desktop:smoke` 通过，仍有控件配色提示。`npm run bundle` 通过。首次 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` 为 30/31。新增文件按钮包含图标，精确可访问名称不匹配；随后新建和编辑产生两条同文反馈。修正测试定位，另行检查保存后草稿清除与重启读回。见 all-ui.log、directory3.log 和 directory4.log。 |
| Linux x64 | Rust 1.99.0、Node 24.19.0、Git 2.47.3、Chromium 156。在新容器 /build7 执行 `npm ci`、`npm run service:unix`、`node scripts/service-smoke.mjs .cache/service/release/adoing` 通过。`cargo test --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --target-dir .cache/service` 两次均为 103/104。仅 browser_proof 失败。普通用户复测失败，单独启动 Chromium 创建沙箱命名空间被容器拒绝，需要允许标准沙箱的 Linux 环境。见 linux-final.log、linux-qa.log、browser-start.log。 |
| 最终回归 | `npm run desktop:test` 104/104，无跳过。另用 `.cache/t.ps1 stopping_one_project_settles_before_stopped_and_spares_the_other` 连跑三次均通过。Edge 全套复测 31/31，随后在目录测试截图前增加等待提示消失并单跑通过。Edge 159 在 1440×1000、500 条事件共 60 万字符、3 个执行者标识下采样 5 次，本机暖缓存详情与日志中位数为 28 和 57 毫秒。见 rust-final.log、stop-repeat.log、final-ui.log、file-shots.log、ui/task-detail-benchmark.json。 |
| 其他检查 | `npm test` 12/12，`node scripts/verify-alerts.mjs` 四组通过。`git diff --check`、`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` 和 `npm ls --depth=0` 通过。见 node.log、alerts.log 和 hygiene.log。 |
| Windows 解压验收 | 新目录 `.cache/cp7` 执行 `npm ci`、`npm run bundle`、`npm run service:build`，更新测试同步点后重建程序。普通便携版在隔离数据目录响应，未监听 19374。解压后 `.cache/cp7-test/ADoing-Server/ADoing-Server.exe` 通过 service-smoke、persist-smoke、compat-smoke（0.11、早期 0.12 及检查点 6）与 mainSources、sources、instructions、directory、matrix、management、onboarding 七项复测。见 normal.log、pkg-*.log 和 package-ui.log。 |

`npm ci` 提示 esbuild 安装脚本的许可尚未配置，未改变本机脚本策略。Vite 提示部分压缩后代码块超过 500 kB。未验证 macOS、NSIS 安装与卸载、真实模型和系统通知中心。技能支持文件可在本机查看，尚未实现模型按需读取。外部全局技能加载时核对主说明快照，项目内旧版入口仍以文本导入。其他差异见 PARITY.md。

## 第三轮检查点 6 · 2026-12-31

本轮在检查点 5 的基础上补齐项目技能矩阵与首页过滤。仍用版本号 0.12.0，独立归档到 `../ADoing-0.12.0-checkpoint6/`。Windows 回归服务为 `.cache/service/release/ADoing-Server.exe`，桌面为 `src-tauri/target/release/adoing.exe` 的测试构建。仅用独立临时工作台、Git 仓库和模拟模型。证据目录为 `.cache/evidence/cp6/`。ADoing-Checks.zip 的 checkpoint5 子目录保留上一轮主要日志。

| 验收 | 结果 |
| --- | --- |
| U-SKILL-2 复现 | 旧版 Rust 缺少 roleSkill 操作，见 before.log。首次脚本误从项目设置查找全局分类，改为先进入项目总览。在首页的技能库实际发现另一项目专属技能 1 项，预期为 0，见 home-before.log。 |
| 矩阵与历史快照 | `powershell -NoProfile -File .cache/t.ps1 cp6` 复测通过。Rust 验证同名覆盖、拒绝旧值和非法角色、关掉分配后不再提供给新任务、交接时的旧技能仍在、其他项目分配不变。Edge matrix 验证首页只出现全局项、跨项目操作被拒、同名换源取消与确认、Agent 和技能库同步、360px 分配和刷新。最初在服务返回之前检查受控勾选框，改为等待真实选中和重新可用。见 ui/matrix.png、ui/matrix-mobile.png。 |
| Windows 基础回归 | `git diff --check`、`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`npm ls --depth=0` 通过。`npm test` 12/12，`node scripts/verify-alerts.mjs` 4 组通过，`npm run desktop:test` 100/100，无跳过。见 node.log、alerts.log、rust.log。 |
| 大日志复测 | Edge 159，1440×1000，500 条事件共 60 万字符，3 个执行者标识。沿用检查点 5 的取时方式，5 次详情和运行记录中位数分别为 37 和 74 毫秒，见 ui/task-detail-benchmark.json。 |
| Linux x64 | 同一份源码在新容器 /build6 使用 Rust 1.99.0、Node 24.19.0 重建。Chromium 的首次下载校验失败，改用 HTTPS 并通过软件包校验。初始 Git 2.39.5 触发启动限制，服务冒烟失败，Rust 首轮 98/100。升级到 Git 2.47.3 后 `npm run service:unix` 和 `node scripts/service-smoke.mjs .cache/service/release/adoing` 通过。`cargo test --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --target-dir .cache/service` 最终 99/100。仅 browser_proof 失败，另以普通用户直接复测该项仍失败。Chromium 156 创建沙箱命名空间时被容器拒绝，需要允许标准浏览器沙箱的 Linux 主机或容器。见 linux-build.log、linux-cargo.log、linux-service.log、linux-final.log、linux-qa.log 和 browser-start.log。 |
| Windows 界面与交付 | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` 27/27 通过。`npm run desktop:smoke`、`npm run bundle` 通过。控件颜色检查仍有提示，Vite 提示存在压缩后超过 500 kB 的代码块。见 all-ui.log、desktop.log 和 bundle.log。 |
| 解压复核 | Windows 从源码包在新路径执行 `npm ci`、`npm run bundle`、`npm run service:build`。便携版响应且未监听 19374。服务包解压运行 service-smoke、persist-smoke、compat-smoke（0.11 和早期 0.12）、Edge matrix、management、memory、preferences、panel、branches、onboarding、usage 均通过。见 normal.log、pkg-*.log 和 package-ui.log。 |

本轮没有用真实提供商检验模型行为，没有实测 macOS、NSIS 安装卸载或系统通知中心。Skill 管理仍使用文本快照，尚缺支持文件与外部目录管理。项目范围筛选仅限制技能库展示与分配，工作台整体仍供同一本机用户使用。其他限制见 PARITY.md。

## 第三轮检查点 5 · 2026-12-31

本轮使用 ADoing 0.12.0 的工作区版本。在临时目录中建立独立 Git 仓库、模型服务、浏览器配置及工作台数据。测试模型只在本机响应，未连接真实提供商。原始日志见 `.cache/evidence/cp5/`，主要日志与截图收录在 ADoing-Checks.zip。

| 对象 | 实测结果 |
| --- | --- |
| 先复现 | pref-before.log 中无全局设置入口。memory-before.log 中两项断言失败，旧版没有记忆类型或消息用途。task-before.log 显示回收站任务改标签前被要求先恢复。 |
| Windows Rust | `npm run desktop:test` 最终 99 项通过，0 跳过，见 final-rust.log。新增 cp5_memory、cp5_main_message、cp5_main_task、cp5_effort，覆盖读取版本与权限、手动确认提议、拒绝模型伪造完成消息、回收站标签和同名技能替换冲突、角色思考强度及协议映射。 |
| Node | `npm test` 12 项通过，含 6 项旧实验版。另用 `node scripts/verify-alerts.mjs` 验证四组提醒逻辑，包括按消息定位、各复测版本和当前项目隔离。 |
| 设置和引导 | preferences 检查首页全局设置、项目范围切换、方向键和 Home/End、模型草稿与任务勾选保留、先关下拉再关窗口、弹窗返回焦点。曾出现窄屏 Esc 后焦点超时，增加分类导航关闭处理，等待关闭再检查实际入口。onboarding 验证手动请求模型列表、输入不请求、大小写过滤、Esc 保留输入、键盘选择和保存。 |
| 记忆与消息 | memory 在两个并发编辑版本间拒绝过期保存并保留草稿，360px 往返保留输入。通过模拟请求核对只提供标题、读回正文、当时版本和当前条目分别可查。检查 /model 不发请求，需关注消息跳回原文并聚焦。见 ui/memory.png、attention.png 和 context-usage.png。早期用例误计清空按钮并匹配了折叠中的同名正文，已改为检查实际列表行和已展开版本。 |
| 项目工具 | management 使用两个仓库，验证模型查询未收到另一项目任务、回收与改标签、同 ID 恢复、项目 Main 技能指定与撤销、仅一次发送、思考强度请求字段。见 ui/tasks.png 和 skills.png。模型没有直接写入权限。 |
| 任务演进 | branches 使用临时 Git 工作树，实测无独立提交、未汇入、快进汇入和删除分支四种状态，点击标牌打开任务。evolution 检查 131 次提交的分页。 |
| 大日志 | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe biglog` 使用 1440×1000、500 条事件、60 万字符、3 个执行者标识。卡片可用后点击，等待目标元素和两帧再取时。独立采样的 5 次详情 / 运行记录分别为 125/74、37/66、38/56、37/66、37/75 毫秒，中位数 37/66。见 biglog.log，整套回归另存一组样本。属于本机暖缓存观测，两个产品的页签结构及机器不同，不作横向比较。 |
| Linux x64 | Rust 1.99.1、Node 24.19.0、Git 2.47.3。容器内 `npm ci`、`npm run service:unix` 和 `node scripts/service-smoke.mjs .cache/service/release/adoing` 通过。运行 `cargo test --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --target-dir .cache/service` 通过 98，失败 1。首次直接启动 Rust 测试程序漏传 CARGO_PKG_NAME，另外 4 项失败。补齐环境后普通用户重新运行同样通过 98 项。唯一失败 browser_proof，Chromium 156 创建沙箱命名空间被容器拒绝。未禁用沙箱。见 linux-build.log、linux-cargo.log、linux-qa.log、browser-start.log。 |

| Edge 全量回归 | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` 最终 26/26 通过，见 all-ui.log。补测 panel 和 usage 均通过，见 supplement.log。服务离线期间项目列表保留，执行数显示「—」，重连后恢复。回收站仍统计历史用量，永久删除后移除。 |
| Windows 桌面 | `npm run desktop:smoke` 通过，覆盖 WebView2、共享工作台、模型流式响应、任务执行、验收与合并。脚本仍输出部分控件配色提示。`npm run bundle` 成功生成 x64 NSIS 安装程序，Vite 提示有压缩后大于 500 kB 的代码块。 |
| Windows 交付包 | 源码解压重建。便携版在独立目录启动后响应，未监听调试端口 19374。解压的服务端通过 service-smoke、persist-smoke、compat-smoke（0.11 及 `--from-012`）与 7 项 Edge 复测，见 normal.log、pkg-service.log、pkg-persist.log、pkg-compat11.log、pkg-compat12.log 和 package-ui.log。 |

未在 macOS、真实模型服务或系统通知中心实测，未执行 NSIS 安装及卸载。思考强度默认沿用提供商原有行为，模拟测试只覆盖请求字段。未完成项及各项验证范围见 PARITY.md。

## 第三轮检查点 4 · 2026-12-31

ADoing 0.12.0 工作区验证版，未改产品版本。日志与截图在 `.cache/evidence/cp4/`，选取主要证据归入 ADoing-Checks.zip。使用隔离的临时数据目录和 Git 仓库，模型仅接入本地模拟服务。

| 验收 | 实际结果及记录 |
| --- | --- |
| 修复前 | `before.log` 两项失败，未核验目标原型来源、未在接受图片前核验连接能力。`panel-before.log` 复现搜索项目触发内容为 null 的确认框。 |
| Windows Rust | `npm run desktop:test` 95 项通过，0 跳过。新增 cp4_goal、cp4_vision、cp4_queued，覆盖原版快照、修订确认、无效引用、保存失败重启、图片拒绝不联系模型、执行轮次与任务指派优先顺序。见 rust.log。 |
| Node 与通知 | `npm test` 12 项通过，含 6 项旧实验版用例。新增离线 ZIP 的分页面文件名、内容、原始源码隔离和 CRC 校验。`node scripts/verify-alerts.mjs` 三组通过，使用模拟通知。 |
| Windows 服务 | `npm run service:build` 后用 `.cache/service/release/ADoing-Server.exe` 运行 scripts 下的 service-smoke、persist-smoke、compat-smoke。独立启动、HTTP、重启、R01–R03 和旧数据恢复通过。旧版 0.11 与早期 0.12 分开写入，后者带 `--from-012`。 |
| Edge | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` 共 21 个场景通过，见 final-ui.log。含 panel、vision、prototype、chatInput、chat4、R04–R11、board、evolution、log、onboarding、context、english、files、usage。初测调整目标时 Esc 被下拉列表接收，现等待下拉关闭再聚焦文本框。 |
| U-PROTO-1/2 | 方案按页浏览与离线导出，独立窗口交接当前方案和页面、折叠、返回原聊天草稿，替换已交接任务的原型并回看旧目标。截图 ui/preview-window.png、ui/goal-design.png。方案取自同一 Main，禁止客户端直接传任意正文。窗口仅接收快照，返回通道最长保留一小时。 |
| U-CHAT-2 | 两浏览器验证拒绝后保留草稿、开启视觉后发送同一张 PNG、消息缩略图解码与回看、关闭视觉后发送文字不再携带图片。见 ui/vision-refusal.png 和 ui/vision-history.png。API 默认关闭、CLI 默认开启，能力由用户声明。尚未验证真实模型端支持情况和完整服务端解码。 |
| U-PANEL-1 | 过滤项目名称和路径、无结果、清空、统计范围、停止与运行状态、实际运行任务及窄屏布局，另开标签页保留原筛选。见 ui/panel.png、ui/panel-mobile.png。未模拟部分项目的任务计数不可读。 |
| Windows 桌面 | `npm run desktop:smoke` 通过。覆盖 WebView2、独立预览、交付复测、回收还原、项目切换与语言切换等。独立窗口多页面交接和目标原型替换的详细断言在 Edge 执行。 |
| Linux x64 | 隔离容器，Rust 1.99.1、Git 2.47.3、Node 24.19.0。`npm ci`、`npm run service:unix`、`node scripts/service-smoke.mjs .cache/service/release/adoing` 通过。`cargo test --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --target-dir .cache/service` 通过 94，失败 1，跳过 0。初次缺少浏览器，安装 Chromium 156 后用非 root 用户重试 browser_proof，仍无法启动浏览器。直接启动 Chromium 确认容器拒绝新建命名空间。见 linux.log、linux-browser.log、browser-start.log。未关闭沙箱。 |

本检查点不代表所有文档行为通过。macOS、外部真实模型、系统通知权限和安装器实际安装未验收。剩余需求和差异见 PARITY.md，源码重建及校验见产物目录 BUILD.md。

## 第三轮检查点 3 · 2026-12-26

本轮基于 ADoing 0.12.0 未提交工作区，未变更产品版本，构建单独存放。工作区证据根目录为 `.cache/evidence/chat4/`。Windows x64，Node 24.19.0，Rust MSVC，WebView2 与无头 Edge。每个场景使用独立临时目录、Git 仓库和本机模拟模型，未调用付费账户。

| 验收 | 实际结果及记录 |
| --- | --- |
| 修复前 | `baseline.log` 原 85 项通过。`before.log` 3 项失败，涉及未归档不能删、待审提案与未完成子任务误删。`inputs-before.log` 2 项失败，涉及附件必须带文字、Task 无法引用任务目录。`prototype-before.log` 2 项失败，涉及允许原型片段、缺少版本。 |
| Windows Rust | `npm run desktop:test` 92 项通过，见 `rust.log`。新增 7 项，另强化原提案归档测试。首轮新增测试重开存储时未释放旧实例锁，修正测试生命周期后通过。 |
| Node 与消息 | `npm test` 11 项通过，其中 6 项旧实验版。第一次运行旧用例清理临时目录遇 EPERM，未改断言，重跑通过。见 `node.log` 和 `node2.log`。`node scripts/verify-alerts.mjs` 三组通过。 |
| Windows 独立服务 | `npm run service:build` 构建 `.cache/service/release/ADoing-Server.exe`，用该路径运行 `node scripts/service-smoke.mjs` 和 `node scripts/persist-smoke.mjs` 通过。`compat-smoke.mjs` 用 0.11.0 与 0.12.0 两个发行版分别写入再升级。原脚本假定旧记录没有 trashInfo，直接用于 0.12.0 时失败。为该版本增加 `--from-012` 核对原记录的完整状态，另保留 0.11.0 缺失状态断言。两者均通过。 |
| Edge | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` 19 场景全部通过。见 `full-ui.log` 和 `ui/`，含 R04–R11、看板、演进、日志、引导、上下文、英文、文件、用量、chat4、chatInput、prototype。先前报告的 18 项按本次脚本实际场景名重新计数。 |
| 新增界面证据 | chat4 验证取消、相邻焦点、过滤无结果、草稿保留与清除、最后一个会话拒绝。chatInput 验证仅发附件、拒绝 PDF、HTML 作为文本、刷新回看、Task 分支文件进入模型请求。prototype 验证往返切换、同卡修订、旧快照、跨项目和跨会话拒绝、只读源码、刷新、脚本及外链隔离、下载后断网解压打开 index.html、交接到任务。第一次往返切换预览不可见，调整 iframe 版本键后复测通过，刷新按钮匹配已兼容中文间距。 |
| Windows 桌面 | `npm run desktop:smoke` 使用专用测试构建，WebView2 与共享浏览器场景通过，含独立窗口、交接、任务回收恢复、交付复测、记录 ZIP 和窄屏。随后 `npm run bundle` 普通桌面版及 NSIS 安装包构建通过。见 `desktop-smoke.log`、`desktop/` 和 `bundle.log`。 |
| Linux x64 | 临时 Docker 容器以 rust:1.99-slim-bookworm 为基础，安装 Debian trixie 的 Git 2.47.3 和 Chromium 156，实际构建 Rust stable 1.101.0，Node 24.19.0。`npm ci`、`npm run service:unix`、`node scripts/service-smoke.mjs .cache/service/release/adoing` 通过。全量 `cargo test --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --target-dir .cache/service` 首轮 87 通过、5 失败。4 项模型测试误用 Windows 明文测试输入，改用 Unix 环境变量引用后，91 通过、1 失败、0 跳过。仅 browser_proof 失败，非 root 复测仍失败，Chromium 创建沙箱命名空间被容器拒绝。保留浏览器沙箱，需在支持该沙箱的 Linux 主机复验。见 linux-test2.log 和 linux-browser-test.log。 |

未覆盖的范围包括真实模型视觉能力判断、全部问题类型、已有 Task 目标变更中的原型确认、外部原型目录编辑与独立窗口视图同步。多文件原型使用会话内虚拟目录，导出仅含隔离后的离线入口和文本形式源码。其余章节的未完成项按 PARITY.md 跟踪。未验收 macOS，不能认定全量行为对等。

## 0.12.x 复审修复（CLAUDE-REVIEW-012 R01–R11）· 2026-12-25 · Windows x64

工作区版本仍标 0.12.0（未重新发行）。构建：`npm run service:build` 产出 `.cache/service/release/ADoing-Server.exe`；测试数据一律在系统临时目录下的一次性 `ADOING_DESKTOP_HOME` 与临时 Git 仓库；模型均为本机模拟服务，未调用付费模型。逐项根因、改动与证据见 PARITY.md「R · 复审问题」。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Rust（Windows） | `npm run desktop:test` 同等命令（`.cache/t.ps1`） | 74 项通过（54 → 74：persist 7、model 4、project 5、integrate 4，另更新 6 项既有交付断言） |
| Node | `npm test` | 10 项通过（其中 6 项为旧实验版） |
| 通知与消息 | `node scripts/verify-alerts.mjs` | 通过（新增送审定位、暂停键、已读存储隔离与失败） |
| 存储故障（服务） | `node scripts/persist-smoke.mjs .cache/service/release/ADoing-Server.exe` | 通过；同脚本在 0.12.0 发行服务上失败（基线，`.cache/evidence/r01-r03/service-0.12.0-baseline.log`） |
| 独立服务回归 | `node scripts/service-smoke.mjs .cache/service/release/ADoing-Server.exe` | 通过 |
| Edge 界面 | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` | r04–r11 共 8 个场景通过，截图 `.cache/evidence/regress-1/ui/` |
| 格式 | `cargo fmt -- --check`、`git diff --check` | 通过（未跟踪文件不在 diff --check 覆盖范围） |

修复前失败证据：R01–R03 `.cache/evidence/r01-r03/before-fix.log`（3 项失败）；R04–R11 以复审 `results.json`、`review-360.png` 为基线。

### 第三轮检查点 2 · 2026-12-25

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Rust（Windows） | `.cache/t.ps1`（同 `npm run desktop:test`） | 85 项通过，连续两次全量运行均通过 |
| Node | `npm test` | 10 项通过 |
| 通知与消息 | `node scripts/verify-alerts.mjs` | 通过 |
| 存储故障与服务 | `persist-smoke.mjs`、`service-smoke.mjs`（新构建 `ADoing-Server.exe`） | 通过 |
| Edge 界面 | `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe` | 18 个场景通过（r04–r11、board、evolution、log、onboarding、context、english、files、usage） |
| WebView2 | `npm run desktop:smoke` | 通过（含首次引导、规范交付合并提交） |

本检查点发现并修复：Windows 上并发读取时 `workspace.json` 替换偶发「拒绝访问」（保存改为有界重试，目标为目录等永久故障不重试）；r11 第三浏览器上下文未跳过首次引导导致遮挡（测试场景修正，产品行为正确）。

以下为 0.12.0 旧版发行记录，当前进度见上方检查点 3。

2026-12-25 · Windows x64 桌面及独立服务 · Linux x64 独立服务

## 验收结论

本版在 0.11.0 的 ADoing 自有 React 与 Rust 工程上继续开发，补齐公开使用指南（固定 v0.12.0 文档）中「任务回收站」与「查看与验收交付」「消息提醒」的主要可观察行为。只参考公开使用指南与验证说明，没有浏览、复制或改写对方实现代码，也没有下载或嵌入对方程序与资源。逐条行为、实现位置和验证命令见 PARITY.md。

PARITY.md 中仍有大量「待核对」「部分实现」「缺失」条目，本版不能认定与参照产品完全等价。下文「通过」只表示所列命令在本机实际执行成功。

## 本版完成的行为

| 范围 | 行为 | 证据 |
| --- | --- | --- |
| 回收执行中的任务 | 先持久化停止意图，再取消调度队列、模型请求、Worker、受管命令和预览；确认停止后才写入删除标记；其他任务不受影响；超时如实返回「未确认」，按 ID 读回，重复请求只记一次；重启时完成已记录的停止意图 | Rust `recycle_tests` 9 项；WebView2 实点；独立服务重启 |
| 恢复 | 保留 ID、分支、提交、工作区、阶段；原执行或排队恢复为暂停，已合并保持已合并且停在目标复测前，预览不自动启动 | 同上；Edge 重新加载 |
| 回收站 | 按项目隔离；原状态、删除时间、可复制完整 ID；只读详情不恢复、不调用模型；跨项目请求被拒绝 | Rust、WebView2 |
| 彻底删除 | 勾选确认；删除任务条目、执行、检查、监视、事件和专属截图；保留对话、已接受材料、工作区、分支、已合并代码，可只读查看 | Rust |
| 交付状态 | 候选待验证、待人工审核、已合并待复测、合并后复测失败、已验证交付、已合并未复测；合并不再显示为交付成功；复测失败不回滚 | Rust `delivery_tests` 5 项；WebView2 合并→复测→已验证 |
| 版本绑定 | 批准与自动交付必须携带当前送审号；同一提交再次送审后旧批准、旧测试失效；目标前移拒绝合并，同步后作废通过记录 | Rust |
| 项目消息 | 顶栏铃铛：待处理在前、未读红点、全部标为已读、加载更早；已读、已处理、已批准分开；点击送审或复测消息打开对应历史版本；目标已删除时提示；已读按项目保存在服务端 | verify-alerts、Rust、WebView2 |
| 对照原对话审核 | 待验收详情可把证据与任务讨论并排，Esc 收起不关闭详情，草稿保留 | WebView2（宽屏） |
| 用量 | 回收站任务继续计入项目用量，彻底删除后随记录移除 | 代码核对，未单独测试 |

## 实际执行

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 空白检查 | `git diff --check` | 通过（仅覆盖已跟踪文件） |
| Rust 格式 | `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | 通过 |
| Node | `npm test` | 10 项通过：3 项 ZIP 导出、1 项构建独立性、6 项早期 Web 实验版 |
| 通知与消息 | `node scripts/verify-alerts.mjs` | 通过，含消息面板版本、已读/已处理/已批准、已删除目标断言 |
| Rust（Windows） | `npm run desktop:test` | 54 项通过（0.11.0 基线 40 项 + 本版新增 14 项） |
| WebView2 界面 | `npm run desktop:smoke`（专用调试构建） | 通过；随后用 `npm run bundle` 重建普通发行版 |
| Windows 独立服务 | `npm run service:build`、`node scripts/service-smoke.mjs .cache/service/release/ADoing-Server.exe` | 通过，含执行中任务的回收、服务重启后保留与恢复 |
| 数据兼容 | `node scripts/compat-smoke.mjs <0.11.0 ADoing-Server.exe> <0.12.0 ADoing-Server.exe>` | 通过：0.11.0 服务写入的项目、任务、标签和回收站记录可在 0.12.0 中读取与恢复；旧回收记录的原状态显示「未记录」，不补造 |
| Linux 独立服务 | Debian 12 容器（rust:1.99-slim-bookworm，Node 24.19.0，Git 2.39.5）中从源码包执行 `npm ci`、`npm run service:unix`、`cargo test --release --locked --no-default-features`、`node scripts/service-smoke.mjs .cache/service/release/adoing` | 构建与服务冒烟通过；Rust 53 项通过，browser_proof 因容器内没有 Edge 或 Chrome 失败，跳过后 53 通过 1 过滤 |
| 源码包重建 | 解压 `ADoing-0.12.0-Source.zip` 到新路径后 `npm ci`、`npm run bundle`、`npm run service:build` | 通过；重建的独立服务通过 `service-smoke`；重建的桌面版用临时数据目录启动，窗口正常，未监听测试调试端口 19374，可执行文件不含该端口配置。发行包使用这次重建的产物 |

不同平台的重复用例不累加为功能覆盖率。

## 第一组与第二组新增测试

- `recycle_tests`：执行中删除只停止目标任务；排队任务释放位置且不再执行；Worker 模型请求中删除不写入；删除停止预览并释放端口、恢复不重启；目标复测中删除不回滚已合入代码；停止未确认时如实返回并只记一次；重启完成停止意图；彻底删除保留对话、材料、工作区与分支；跨项目请求被拒绝。竞态使用命令写出的启动标记、模型服务的请求信号同步，不只靠固定延时。
- `delivery_tests`：候选通过而目标复测失败；同一提交重复送审；审核后目标前移与合并后重启；无复测命令的合并；消息已读状态持久化与项目范围。

## 已知局限与未验证项

- 停止在 120 ms 轮询内完成，界面「正在移入回收站」状态一闪而过，截图未稳定捕获；停止中状态由 Rust 测试确定性覆盖。前端断网后按 ID 读回的分支没有网络注入测试。
- 证据与对话并排的窄屏切换未实测。已读状态保存失败只做了错误提示，未做故障注入。
- 合并仍为本地快进，不生成 Conventional Commits 合并提交。Main 通过工具管理回收站、原型目录化、任务演进按需历史、记忆三类来源记录、首次引导等仍未完成，见 PARITY.md。
- 未调用付费模型，所有模型交互为本机模拟服务。未交付 macOS 构建。Linux 未做真实浏览器验收。

## 复现

在有 Node.js 24、Rust MSVC、Visual Studio C++ 工具、Git、WebView2、Edge 和 Python 的 Windows 开发机上依次运行 `npm ci`、`npm test`、`node scripts/verify-alerts.mjs`、`npm run desktop:test`、`npm run desktop:smoke`、`npm run bundle`、`npm run service:build`、`node scripts/service-smoke.mjs .cache/service/release/ADoing-Server.exe`。界面测试使用临时目录和带本地调试端口的专用构建，发行时必须使用 `npm run bundle` 生成的普通版本。

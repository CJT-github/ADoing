# ADoing ↔ PiDone v0.12.0 行为对照矩阵

参考范围固定为 PiDone v0.12.0 公开文档 `docs/usage.md`（下称 U）与 `docs/validation.md`（下称 V）描述的可观察行为。本地副本仅用于核对文字，位于 `.cache/ref/`（不入库）。未浏览、复制或改写对方实现代码。

状态取值：待核对 · 缺失 · 部分实现 · 已实现待验证 · 已验证 · 受阻 · 不适用（ADoing 品牌/架构差异，需说明理由）。

「已验证」仅指本矩阵「验证」列中的命令或截图在本机实际执行通过；按文档对照通过与双端实测对等分开说明，后者目前没有任何一行达成。

## 接手说明（0.12.x 复审后续 · 任务书 CLAUDE-REVIEW-012.md）

- 本任务书取代 CLAUDE-NEXT.md 的开发顺序：R01–R03（P0）→ R04–R11（P1/P2）→ 第三轮按章节补齐剩余 U/V 行为 → 全量验收与发行。
- 进度、正在处理的编号、下一条命令见下方「R · 复审问题」表与表后「续做」行。证据目录 `.cache/evidence/<编号>/`（不入库，发行前另行归档）。
- 单项 Rust 测试：`powershell -NoProfile -File .cache/t.ps1 <过滤词>`（脚本只加载 VS 环境并执行 `cargo test --release --locked`；如被清理，复制 `scripts/desktop.ps1` 的 VS 环境段即可）。
- 工作区保护：开始前已备份为 `../ADoing-wip-backup-20261225-pre-r01.tar.gz`（不含 node_modules/.cache/dist/target）。

## R · 复审问题（0.12.0 复审，2026-12-25）

| 编号 | 关联 | 操作前状态 → 操作 | 期望 | 修复前实际 | 根因 | 改动 | 测试与结果 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R01 | U-TRASH-* | 回收站任务；workspace.json 被目录占位使其无法替换 → 恢复 → 解除 → 新建无关任务 → 重启 | 恢复明确失败；接口、内存、磁盘、重启均仍在回收站；无关保存不带入；正常重试只恢复一次 | 内存已恢复、磁盘未恢复，无关保存后写入，重启后为已恢复 | `dispatch` 在共享状态上原地修改，保存失败不回滚 | `desk.rs`：所有请求在状态副本上修改，`commit` 先落盘再替换内存，状态无变化不写盘；`trash` 同样先落盘意图再停止或标记 | `persist_tests::failed_restore_is_not_committed_by_later_saves_or_restart`、`failed_trash_of_an_idle_task_leaves_it_on_the_board`；服务 `node scripts/persist-smoke.mjs .cache/service/release/ADoing-Server.exe` 通过；0.12.0 发行服务同脚本失败（基线） | 已验证 |
| R02 | U-LIFE-*, V-* | 待验收候选 → 存储不可写时开始检查 → 停止 → 重启 → 再检查 | 无 queued/busy 残留、无进程、阶段不丢；重启后执行一次 | 内存 queued，jobs 无登记，停止报「没有执行中的任务」 | 先改内存、保存成功后才登记 jobs | 作业先登记再提交，提交失败撤销登记；运行中进度保存失败时恢复旧行 | `persist_tests::failed_first_save_of_a_check_leaves_no_orphan_job`（含调度队列、jobs、命令标记、重启后只执行一次）；服务冒烟同上 | 已验证 |
| R03 | U-TRASH-* | 存储不可写 → trashStatus、state、diagnostics、history、fileList、monitor、changes | 可读最后确认状态；不保存、不改版本、不产生文件或任务 | trashStatus 走通用保存而失败 | 末尾无条件保存 | 无变化不写盘；trashStatus/retained 不再写操作日志；真正的读取错误（不存在的 ID）仍报错 | `persist_tests::reads_work_while_storage_is_unwritable_and_never_save`（保存计数、目录列表、字节、版本）；服务冒烟同上 | 已验证 |
| R04 | U-MODEL-4/6/7 | 两个客户端用同一旧版本编辑同一连接；删除后重交旧表单；删除唯一/已分配连接；分别使密钥目录与 workspace.json 不可写 | 后提交者被拒且输入保留；已删除连接不能复活；新增与编辑分离；最后一条与默认/角色指定连接受保护；需勾选确认；任务与方案保留引用并明确报错；配置与密钥不部分生效 | 复审 results.json：staleSave 覆盖、lastConnectionDeleted=true、oldSaveRecreatesDeletedConnection=true；删除仅 Popconfirm；有未完成任务时禁止删除 | upsert 按 `profileId` 是否存在决定新增，编辑不校验版本，找不到 ID 时新建；密钥先覆盖写入再保存配置 | `models.rs`：连接 `version`，编辑必须匹配版本，ID 不存在即拒绝；新建非本机连接需 Key；每次保存密钥写入新文件 `keys/<id>-<随机>.bin`，配置保存失败即删除新文件，成功后才移除旧文件（有在途作业时保留，启动时清理无引用文件）；`bound()` 对已删除的绑定连接报错而非改用 Codex；`desk.rs`：removeProfile 需 `confirm`、版本、非最后一条、未被默认/角色引用，不再因任务或方案阻止；`roles` 带 `rolesVersion` 防覆盖；保存连接不再要求无运行任务（在途作业用启动时的设置快照）；`settings.jsx`：删除浮层显示完整名称、地址、影响和绑定数量，勾选后才可删除；过期/已删除时提示并提供「重新读取」；分配可重新读取；`main.jsx` 失败后也刷新状态 | `model_tests` 4 项通过；Edge `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe r04` 通过（双客户端冲突提示与输入保留、重新读取后保存、最后一条禁删、勾选删除、旧页刷新、重启后重新进入），截图 `.cache/evidence/r04/` | 已验证 |
| R05 | U-GIT-1/2, U-DATA-1/2, U-PANEL-2 | 无 Git 启动服务；继承 GIT_DIR 等变量；登记非 Git/子目录/裸仓库/任务工作区/链接工作树/空仓库；运行中移除；停止后移除含任务项目并重新添加 | 启动前检查 Git ≥ 2.43.0 并给出可操作提示后退出；隔离仓库绑定与诊断变量，禁止终端提问和编辑器；空仓库可登记，创建任务要求首次提交；拒绝重复 Git 元数据与任务工作区；运行中不可移除；停止后可移除；重新添加恢复原 ID、备注、任务和工作区，不删用户文件 | 复审 registry：运行中可移除、重新登记 ID 改变且备注丢失、有任务即不能移除、任务工作树可登记、空仓库不能登记、无 Git 仍可启动 | 登记直接要求 HEAD 与分支；移除即删除记录；只按 root 判重；无启动检查 | `git.rs`：`require`/`supported` 版本检查，`isolate` 统一移除 19 个继承变量并设置 GIT_TERMINAL_PROMPT=0、GIT_EDITOR=:、GCM_INTERACTIVE=never、stdin 置空（Git 与受管命令共用）；`inspect` 分类拒绝并记录 `gitdir`；`main.rs` 独立服务检查失败以退出码 2 结束；桌面版在顶栏显示 `gitProblem`；`desk.rs` register 按路径或 Git 元数据判重、从 `removed` 恢复原记录（锚点提交需仍存在），removeProject 要求已停止且无收尾中的任务、仅移入 `removed`；首次创建任务时补记锚点；`conversations.jsx` 已停止项目显示「从列表移除」并确认；设置页按钮运行中禁用 | `project_tests` 4 项；Edge `review-ui.mjs r05`（无 Git 退出码 2 与提示、运行中无移除入口、停止→移除→重新登记恢复原 ID 与任务卡），截图 `.cache/evidence/r05/` | 已验证 |
| R06 | U-LIFE-1, U-PANEL-2 | 项目 A、B 同时执行检查（A 持续 60 秒、B 3 秒），A 另有托管预览；停止 A；停止中重复停止并立即重开；收尾后重开并继续；停止中重启 | A 显示停止中，全部受管运行收尾后才为已停止；重复请求一致；停止中不能重开且提示明确；A 停止后不再写入，可重新启动；B 正常完成；重启后为已停止、任务暂停 | 复审 parallel：stopped 立刻为 true 而任务仍在 check，立即重开报「请等待项目停止」，界面无停止中状态 | 停止只设标志并发出取消，没有收尾阶段 | `desk.rs`：新增 `stop_project`（先落盘停止意图，再取消该项目作业、模型请求、Worker、命令和预览，不持状态锁等待 `finished` 条件变量，可传 `wait`）与 `settling`；state 为每个项目给出 `stopping`；重开在收尾中拒绝；`conversations.jsx` 按钮显示「停止中…」并禁用，收尾前不显示移除；`main.jsx` 项目页显示停止中说明，停止中持续轮询；项目卡操作区改为 `.projectactions` 并排（修复移除按钮遮挡启动按钮） | `project_tests::stopping_one_project_settles_before_stopped_and_spares_the_other`（连续 3 次通过）；Edge `review-ui.mjs r06`（真实点击停止→确认→已停止→B 完成→再启动），截图 `.cache/evidence/r06/`；排队与模型请求的取消沿用 `recycle_tests` 已验证的同一取消路径 | 已验证 |
| R07 | U-TRASH-* | 删除成功但响应丢失；将任务恢复后重放第一次删除请求；用旧视图发出新的删除；重启后重放；跨项目；不带标识的旧客户端 | 只发一次 trash 与一次 trashStatus 并正确关闭；恢复后重放不能再次移走；新的明确删除有效；重启后仍有效；跨项目拒绝 | 复审：恢复后的已验证任务被旧请求再次删除（幂等只覆盖仍在回收站或移除中） | 请求没有跨重试稳定的标识，也没有生命周期 | `desk.rs`：trash 接受 `request`（每次点击生成、重试不变）与 `life`；任务保存最近 20 个已处理请求，删除意图与回收信息记录请求号；恢复使 `life` 加一；已处理请求在任务恢复后被拒绝，旧生命周期的新请求被拒绝；不带标识的旧客户端维持原行为；`task.jsx` 发送 `request`、`life` | `persist_tests::replayed_trash_requests_never_remove_a_restored_task`（含重启、跨项目、旧客户端）；Edge `review-ui.mjs r07`（路由层在服务处理后丢弃响应，断言请求序列、恢复后重放被拒、再次删除有效），截图 `.cache/evidence/r07/`；原运行中回收与材料保留由 `recycle_tests` 回归 | 已验证 |
| R08 | U-PANEL-3 | 项目 A 的 Main 会话一有文字与待发附件，切到会话二后再切换项目、返回总览、关闭标签；纯文字草稿切换；另开标签页 | 离开前提示（含非当前会话）；取消后附件、引用、文字仍在；可另开标签页；纯文字不提示；项目间不串数据 | 复审 edge：切换项目返回后文字保留、附件消失，无提示 | 附件只存在于会话组件状态，切换即卸载 | `shared.jsx`：页面内按会话保存未发送材料（附件与引用，带所属项目），`filesIn`/`dropFiles`/`openTab`，有待发附件时浏览器离页保护；`conversations.jsx` 会话材料随切换保留；`main.jsx` 切换项目、返回项目总览、关闭当前标签前检查本项目所有会话及新建任务草稿的附件，提示「留在此项目 / 在新标签页打开（浏览器访问）/ 仍然离开」，仍然离开时只丢弃附件、保留文字与引用 | Edge `review-ui.mjs r08`（非当前会话的附件、取消保留、另开标签打开目标项目、仍然离开后附件清除文字保留、另一项目无附件、纯文字不提示），截图 `.cache/evidence/r08/r08-warning.png` | 已验证 |
| R09 | U-DELIV-*（审核详情） | 360×800 中英文长标题待验收详情：真实点击关闭、原对话、返回成果；Esc；焦点；草稿；阅读位置；1400 宽屏 | 标题按词换行可读；关闭、对话、返回均可真实点击；次要操作折叠；Esc 先收起对话；返回后焦点回到对话按钮并恢复滚动位置；草稿保留；宽屏并排 | 复审 review-360.png：标题竖排，操作区覆盖关闭按钮，指针被 ant-drawer-extra 拦截 | 抽屉宽度 84% 且顶栏放入 5 个操作，标题列宽被挤为 0 | `task.jsx`：窄屏（<640）抽屉全宽，顶栏只保留原对话与「更多操作」图标，次要操作（调整目标、回收、导出、归档）在正文顶部按需展开；返回成果时焦点回到对话按钮；`workspace.css`：`.narrowDrawer` 标题换行规则 | Edge `review-ui.mjs r09`（Playwright 非强制点击检查遮挡、标题宽度 >200px、Esc、焦点、草稿、scrollTop、宽屏并排），修复前截图 `../ADoing-0.12.0-Review/review-360.png`，修复后 `.cache/evidence/r09/r09-360-{zh,en}*.png`、`r09-wide.png` | 已验证 |
| R10 | U-DELIV-3/4/5、U-DELIV-6（保留无关本地改动） | 候选只新增文件，目标仓库另有无关的未暂存/暂存/未跟踪改动；分别制造与交付文件重叠的未暂存、暂存、未跟踪和被忽略文件；准备后目标前移；合入前后进程退出；任务工作区占用导致同步受阻；复测失败；重复批准 | 无关改动不阻止且原字节与暂存状态不变；重叠时拒绝并列出路径，原改动不变；生成规范交付提交，first-parent 可见标题；记录获准候选、合入提交与复测版本；目标前移时撤回已写文件；退出后按真实提交核对（已合入→完成，未合入→撤回可安全还原的文件并列出期间新编辑）；同步受阻不记为复测失败、不重复合并；复测失败不回滚 | 复审：无关已跟踪文件被编辑即整体拒绝；快进后第一父链标题为任务名，无独立交付提交 | merge 要求整个目标工作区干净并 --ff-only | `git.rs`：`prepare`（对比交付文件与 `status --porcelain -z` 的暂存/未暂存/未跟踪路径及目录包含关系，另查会被覆盖的忽略文件；用 commit-tree 生成第一父为目标、第二父为候选的合并提交，消息为 Conventional Commits 标题 + 任务/候选/送审号）、`integrate`（只对交付路径 checkout/rm，再以 update-ref 旧值校验移动分支；失败时 `rollback` 只撤回仍为候选内容的路径）、`conventional`（优先审查输出中的 `COMMIT:` 行，否则按任务标题推断类型）、`follow`（复测前把任务工作区快进到合入提交）；`delivery.rs` recover 按真实 HEAD 判定完成或撤回，记录 candidate/merged/title；`desk.rs` 手动合并与自动整合先落盘 `publishing`+`mergeCommit`，复测在任务工作区针对合入提交执行并记录 `recheckedAt`，同步受阻记为 `recheckBlocked`；审查提示要求给出 COMMIT 行；`observability.jsx` 验收历史显示「获准候选 → 合入提交 · 标题」 | `integrate_tests` 4 项；更新的 `delivery_tests`、`native_tests`、`recycle_tests`、`version_guards_and_spec` 断言合并提交与第一父链标题；Edge `review-ui.mjs r10`（重叠未跟踪文件被拒并保留、移除后批准合入、无关编辑保留、first-parent 标题 `docs: 新增交付说明`、验收历史显示关联），截图 `.cache/evidence/r10/` | 已验证 |
| R11 | U-MSG-*（消息提醒） | 同一任务连续送审两次；打开旧送审行；关闭；全部标为已读；刷新；另一浏览器；存储拒绝写入；系统通知点击；暂停任务多次更新 | 查看、关闭、跳转不标为已读；已读按浏览器、访问地址和项目隔离；存储失败有提示且仅本页生效；已读≠处理≠批准；旧送审行与旧系统通知都打开原送审证据；同一消息只提醒一次 | 复审：点开未读送审行后服务端 read 加入该送审号；系统通知点击只取任务 ID | 跳转时调用 readNotices；通知 token 为任务 ID，点击读最新记录；暂停提醒的键随 updated 变化 | `messages.jsx`：去掉跳转自动已读，已读用 `inbox.js` 的 `loadRead`/`saveRead` 存于本浏览器 localStorage（按项目键），读取或保存失败显示「本次仅在当前页面生效」；目标已删除在面板内说明；`notifications.js`：`target()` 在提醒时记录送审号，暂停提醒键改为按执行轮次；`main.jsx`：每条消息独立 token，点击打开记录的版本（验收历史定位到该送审） | `node scripts/verify-alerts.mjs`（新增送审定位、暂停键稳定、存储隔离与失败）；Edge `review-ui.mjs r11`（旧送审打开 #1、跳转后红点仍在、全部已读后刷新保持、另一浏览器独立、存储拒绝提示），截图 `.cache/evidence/r11/`。未完成：Main 显式「需关注」消息类型与「已完成」交付消息（需 Main 消息用途字段）、跳转原 Main 卡片的 2px 聚焦边框；真实系统通知仅在模拟 Notification 下验证 | 部分实现 |

R01–R03 附带：失败保存后重试「确认方案」复用刚建立且未改动的工作树（`git.rs checkout`），同步目标分支在已包含目标提交时不再重复生成合并提交（`git.rs sync`），未保存的预览立即停止进程（`approve_retry_after_failed_save_reuses_the_new_worktree`、`unsaved_preview_does_not_keep_running`）。保存失败提示改为「无法保存工作台数据，本次操作未生效」并有英文。已知限制：部分请求（创建工作树、合并）仍在持有状态锁时执行 Git，见 R10 后续。

R04 差异说明：本机回环 HTTP 地址（如 Ollama）新建时可不填 Key，其余新建连接必须填写；ADoing 以「本机 Codex CLI」作为内置默认，因此「默认模型」对应四个角色分配。

### 第三轮检查点 9 · 2026-12-31

沿用 0.12.0。下表覆盖检查点 8 的相关余项。早期记录保留历史状态。验收详情见 TEST-REPORT.md，证据目录为 `.cache/evidence/cp9/`。

| 章节 | 行为 | 核对与边界 |
| --- | --- | --- |
| U-TASK-5 | 直连 API 团队可在运行中向负责人申请增派，也可由负责人选择在收到首批结果后继续拆分。全局依赖、文件互斥、技能授权、并发与恢复共用原调度器 | cp9_lead、Edge expansion。增派仅追加，不撤换执行中的成员。CLI 仍自行调度。 |
| U-SKILL-1/2 | 全局外部来源和新扫描项目来源按路径重新检查主说明与支持文件。打开或刷新目录、模型组装索引及按需读取时生效。来源缺失报错。 | cp9_external、Edge liveSkill。旧项目文本快照不自动迁移，受管技能仍保留分配版本。外部技能的 revision 对应加载记录，不代表源文件内容版本。 |
| U-PROTO-1 | Main 的 diagram 代码块提供本地绘制的线性流程图，支持同卡版本、独立预览与离线导出 | cp9_diagram、Edge prototype 验证聊天与独立窗口图片解码。限 12 步，未支持任意图形语法或用户目录草稿。 |
| U-EVO-1/2 | 运行中接卡线流动，关系改变时生长，公开输出更新卡片，离线、详情遮挡、隐藏及减少动态效果时收敛 | Edge expansion、branches、evolution。仍使用原有状态刷新，非逐帧同步。跨页多卡自动取景待补。 |
| U-LIVE-4 | 三种直连协议共用生成中、说明、公开消息、中断与上游长度标记，按请求合并。Worker 结构化回复只显示摘要。 | cp9_worker、Edge streaming、log、members、biglog。工具参数及文件正文不作公开输出。累计记录仍有限长，CLI 无原生工具流分类。 |
| V-REAL-1 / V-PLAT-1 | 真实连接共 5 次 HTTP 404。独立标识的 Windows NSIS 注册、启动、卸载与数据保留已验。macOS 增加平台配置、构建脚本、临时安装验证与手动 CI 入口。 | 未取得上游成功样本。macOS 未执行，Linux 桌面取证受容器限制。未发布或触发远程 CI。 |

### 第三轮检查点 8 · 2026-12-31

本轮接续检查点 7，覆盖 U-SKILL-1/2/3、U-TASK-5、U-EVO-2、U-LIVE-2/4。以本节和下方矩阵为准，历史说明保留当时结果。证据在 `.cache/evidence/cp8/`，运行命令与结果见 TEST-REPORT.md。

| 编号 | 原因和改动 | 核对范围与剩余差异 |
| --- | --- | --- |
| U-SKILL-1/2/3 | 过去技能正文随上下文直接发出，技能目录更新也会移除任务所用的旧文件。直连 API 改为角色索引及按需读取，支持混用记忆工具。交接时冻结版本，按引用释放文件，记录成功发送的路径、执行者与来源。 | Rust cp8、Edge skillRead。外部来源仍只有主说明快照，CLI 仍使用主说明，Main 没有自动续接，旧项目未批量迁移。 |
| U-TASK-5 | 原分工忽略 TaskLead 指定的技能。增加每项分工的技能清单，要求双方已获分配，在检查点恢复时也做校验。 | Rust cp8_delegation、cp8_denied。只涉及已有分工的技能，未实现执行中增派或重排。 |
| U-EVO-2 | 画布不可聚焦，缩放依赖组合键。增加键盘、普通滚轮定位、详情返回焦点、小屏定位与卡片时长。 | Edge branches、evolution。长历史跨页与并行多卡取景、实时变更动效仍需跟进。 |
| U-LIVE-2/4 | 旧版日志返回时引用已经卸载的按钮，长度固定时新纪录不触发跟随。新增执行成员列表、执行 ID 漏斗、复制、悬停信息、页签状态保留，按序号恢复锚点。最终对话、规划、审查正文关联成功请求并标记字数。修复进度保存失败时旧事件列表可能丢失的问题。 | Edge members、biglog、log，Rust cp8_scoped。未将所有流式步骤按说明与公开消息分类，未实现全部上游截断原因标记和成员详情。旧记录不推断分类。 |

后续可用 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe skillRead members biglog log branches evolution` 复核。继续动态分工、受控工具、原型说明图、演进并行取景、U-SKILL 外部来源与原请求续接。V-RES-1 / V-BENCH-1 仍需完整测试夹具，V-PLAT-1 / V-REAL-1 仍需对应系统及提供商环境。

### 第三轮检查点 7 · 2026-12-31

以检查点 6 的源码和公开行为矩阵继续 U-SKILL-1/2/3。证据在 `.cache/evidence/cp7/`。修复前和独立复测的命令与结果见 TEST-REPORT.md。未改模型连接默认行为或提高本机服务请求上限。

| 编号 | 原因与修复 | 覆盖和差异 |
| --- | --- | --- |
| U-SKILL-1 自管目录 | 原接口只收一段文本，目录导入入口不存在。新增 `src-tauri/src/skills.rs`、`desktop/skill-files.jsx`，经 `desk.rs` 统一提交内容索引。文件名作为逻辑路径保存，支持文件单独存储。工作台提交失败清理未生效的数据，旧文件保留。 | Edge directory、Rust cp7_directory、cp7_reject、cp7_failed。验证重复名称、根文件、二进制、越界、过期保存、故障注入、活跃引用和重启。目录导入忽略空目录，受保护名称拒绝，最多 2048 个文件。名称解析支持单行 name 与目录名回退。 |
| U-SKILL-1 全局来源 | 旧版无法成组卸载并保留来源身份。`onboarding.jsx` 和全局管理共用 configureSources，写入前重读已发现的源。按路径恢复原 ID，来源变化则拒绝旧请求。 | Edge sources、onboarding。已验证跨筛选选择、取消、同名不同目录、重新加载、只读。外部来源仍读取主说明快照，不实时跟随目录。不迁移旧版文本导入。 |
| U-SKILL-2 | 旧版整页写角色指令，不能单独提交。新增按角色版本校验和空值清除。项目设置单独保存，过期整页写入不能覆盖角色修改。Agent 可搜索并只读查看技能文件。 | Edge instructions、matrix、Rust cp7_instructions。已验证隔离保存与冲突保留。调用仍沿用主说明正文，未支持模型按需查阅目录，复选矩阵和指令区分开呈现。 |
| U-SKILL-3 | `main-tools.jsx` 加入显式查找和确认。旧接口忽略同时启用参数，现将加载与项目分配一起提交。Main 会话和旧分配校验失败均回滚。 | Edge mainSources、management。显示原来源和新来源，确认之前不保存。没有自动续接原请求，单次使用仍经用户主动发送。 |

余项包括 U-SKILL-1/2 的外部文件按需读取及旧项目迁移、U-SKILL-3 的原请求续接、U-TASK-5/6 的动态分工与工具校验、U-PROTO-1 的说明图与持久化、U-LIVE-2/4 的成员详情、U-EVO-2 的动效、V-RES-1 和 V-BENCH-1 的 Harness。V-PLAT-1 / V-REAL-1 仍需对应系统及真实提供商环境。先用 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe mainSources sources directory matrix instructions onboarding` 核对本轮基线。

### 第三轮检查点 6 · 2026-12-31

U-SKILL-2 复现与修复。两个仓库各含一项技能，另有一个全局条目。在首页打开技能库，预期只出现全局项，原实现未先过滤项目范围，实际出现另一项目的专属条目。原服务没有 TaskLead 和 Worker 按项目单独保存技能来源的操作。失败证据见 `.cache/evidence/cp6/home-before.log` 和 `before.log`。

- `desktop/settings.jsx`、`shared.jsx`、`workspace.css`、`english.json` 加入与 Agent 页共用的项目角色矩阵，首页限制为全局库，项目内限制为当前项目和全局。库默认值与项目分配分开显示。模型对话工具和移交前选择见 `main-tools.jsx`、`interaction.jsx`。
- `src-tauri/src/desk.rs` 校验项目、来源、同名选择旧值及条目版本。`sessions.rs` 和 `agents.rs` 使用角色当前选择，已移交的任务优先使用当时快照。旧数据没有覆盖项时沿用原有角色分配。以技能 ID 指定来源，取消勾选会停用同名技能。
- `src-tauri/src/native_tests.rs` 的 cp6_project_role_matrix_and_frozen_assignment 和 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe matrix management` 验证项目间隔离、同名替换、取消、重新加载与快照。截图见 ui/matrix.png、ui/matrix-mobile.png。详细结果见 TEST-REPORT.md。

U-SKILL-2 仍为部分实现。当前角色指令沿用整页保存。查看说明使用已加载的快照，旧库已有同名的重复默认分配在用户明确选择前予以保留。首页按展示范围筛选，本机工作台的 state 接口仍按工作台整体返回，不能用作多用户权限隔离。

后续核对 U-SKILL-1/3 的目录导入和外部引用、U-SKILL-2 独立角色指令及支持文件、U-TASK-5/6 的 Worker 和工具边界、U-LIVE-2/4 的成员详情、U-PROTO-1 的说明图与草稿、V-RES-1 与 V-BENCH-1。先运行 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe matrix onboarding`。其他部分实现与受阻场景见下表。

### 第三轮检查点 5 · 2026-12-31

项目总览与设置、记忆与消息、Main 项目工具、模型请求和演进图已接续。修复前的失败见 `.cache/evidence/cp5/pref-before.log`、`memory-before.log` 和 `task-before.log`。验收记录见 TEST-REPORT.md。复测命令为 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe preferences management memory branches onboarding biglog`。

| 编号 | 本轮覆盖 | 仍有差异或未验 |
| --- | --- | --- |
| U-SET-1、U-PANEL-1 | 顶栏弹窗复用总览，标出当前项目。项目和全局设置分层，分类导航支持方向键和 Home/End。切换时保留编辑内容，Esc 关闭下拉后再关窗口。 | 首页保留 ADoing 左侧快捷入口。模拟服务中断时执行中统计为 —，重连后恢复。状态按所有项目一并返回，无法单独模拟一个项目读取失败。 |
| U-MEM-1/2/3 | 新增类型、窄屏切换和保存冲突保护。只记录请求成功后随本组发送的版本，区分自动、主动读取、索引。旧快照明确提示。 | 每任务保留 250 条，暂不支持由 Main 编辑其他组现有条目。网络异常的重试与恢复尚需故障注入。 |
| U-NOTE-1、R11 | 识别 Main 的需关注消息并定位到原文，使用 2px 边框。仅从交付记录生成送审和复测卡片，复用原有提醒。 | 系统通知采用模拟权限和点击测试。交付卡片由已有任务记录生成，彻底删除后不再显示。 |
| U-TRASH-6、U-SKILL-2/3 | Main 只读查询项目任务与技能。提供操作卡，手动确认回收、还原、恢复并继续、彻底删除，可直接修改回收站标签。支持单次附加、项目 Main 同名替换和撤销。Main 与 TaskLead 独立保存思考强度。 | 项目工具使用已入库的技能。未实现外部目录整包校验及授权加载、多来源失效管理与完整 Agent 矩阵。恢复并继续复用原授权检查，组合流程尚未完整实测。思考强度保持连接默认，明确指定才发送参数，CLI 无覆盖。 |
| U-EVO-1/2、U-LIVE-3 | 按 Git 实际指针和当前分支可达性标注状态。新增适应画布、指针缩放和任务入口。上下文用量区分接口上报和文本估算。 | 未完成全部实时动画、跨分页定位、键盘导航和并行任务取景。输入估算不计图片与后续工具开销。 |

当时计划（已接续，见检查点 6）优先核对 U-SKILL-1/2/3 的目录来源与角色分配、U-TASK-5/6 的 Worker 和工具边界、U-LIVE-2/4 的成员详情、U-PROTO-1 的说明图与可持久草稿。V-RES-1、V-BENCH-1 等未完成项仍按下表逐项追踪。真实提供商和跨平台验收仍需相应环境。

### 第三轮检查点 4 · 2026-12-31

本轮覆盖 U-PROTO-1/2、U-CHAT-2、U-PANEL-1 的以下场景。证据在 `.cache/evidence/cp4/`。先看 before.log、panel-before.log 和 TEST-REPORT.md。复测用 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe panel vision prototype r05 r06`。

- 已有任务仅能引用原 Main 的有效方案。用户在调整目标时确认具体版本，后端核对任务、项目、会话、消息和版本。原工作区与原始提案保留，旧原型随历史目标归档，重新验收。失效版本、跨会话、缺失确认及写盘失败均拒绝。
- 多页预览使用隔离文档，独立窗口接收当前页和方案的快照，可切换、查看说明、返回草稿。不会同步运行中表单或滚动位置。离线 ZIP 按页生成静态入口。
- Main 和 Task 的新图片按规划角色所用连接校验，执行中的补充消息按本轮配置校验。纯文本连接不附带历史图片。用户手动声明模型能力，未实测外部提供商。浏览器上传前解码，服务端仍只检查格式、大小与文件头。
- 总览按名称和完整路径筛选，显示全量统计、项目状态和执行中任务数。旧搜索误调浏览器 confirm，已移除。服务端按整份状态返回数据，尚未模拟单项目计数不可读。

当时计划（已接续，见检查点 5）从 U-SET-1 与 U-PANEL-1 的设置入口、项目切换弹窗、焦点恢复开始。另有 U-MEM-1/3、U-SKILL-1/2/3、U-TRASH-6、U-TASK-5/6、U-LIVE-2/3、U-EVO-1/2、U-NOTE-1/R11 和 V-* 等余项，下表保留各自状态。

### 第三轮检查点 3 · 2026-12-26

本轮接续 U-CHAT-2/3/4 和 U-PROTO-1/2。修复前证据在 `.cache/evidence/chat4/{before,inputs-before,prototype-before}.log`，修复后见同目录 rust.log、full-ui.log、desktop-smoke.log、ui/ 与 TEST-REPORT.md。复审原件未改动。当前为 0.12.0 工作区检查版。

当时计划（见检查点 4）：优先核对已有任务更换原型的目标变更确认、独立窗口视图交接与模型视觉能力校验。回归命令 `node scripts/review-ui.mjs .cache/service/release/ADoing-Server.exe prototype chatInput chat4`。还需继续 U-SET-1、U-PANEL-1、U-MEM-1/3、U-SKILL-1/2/3、U-TRASH-6、U-TASK-5/6、U-LIVE-2/3、U-EVO-1/2、U-NOTE-1/R11 余项和 V-*。本轮不改变其验收状态。

## 旧接手说明（0.12.0 及以前）

- 当前开发顺序：第一组（回收与恢复）→ 第二组（交付与消息闭环）→ 第三组（原型）→ 第四组（演进与详情）→ 第五组（Agent/记忆/模型/日志）→ 第六组（其余章节与发布）。
- 新会话从下表中「第一组」之后第一个状态不是「已验证」的编号续做。
- 0.12.0（2026-12-25）已完成第一组全部与第二组主要条目，发行目录 `../ADoing-0.12.0`，验证结果见 TEST-REPORT.md。
- 下一步优先级：第二组剩余（U-DELIV-5 Conventional Commits 合并提交、Main 需关注消息类型、U-PANEL-3 附件离页提示）→ 第三组 U-PROTO-1/2 → 第四组 U-EVO-1/2、U-LIVE-2 → 第五组 U-TRASH-6、U-MEM-3、U-LIVE-3/4、U-TASK-5/6 → 第六组其余「缺失/部分实现」行。
- 续做时先运行 `npm run desktop:test` 确认基线（0.12.0：Windows Rust 54 项通过）。
- 0.12.0 发行后修复（未重新打包发行目录）：未连接项目时点击左侧菜单内容区无反应。现在「项目总览」显示空列表提示，其余项目页显示「请先连接项目」与选择目录按钮。验证：`AD_EMPTY=1 npm run desktop:smoke`（逐个点击菜单）与常规 `npm run desktop:smoke` 均通过。
- 测试一律使用临时 Git 仓库与独立 `ADOING_DESKTOP_HOME`；不得调用付费模型。

## U · 使用指南

| 编号 | 参考章节 | 前置状态 | 操作 | 期望结果 | 当前差异 | 实现位置 | 验证 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| U-GIT-1 | 系统 Git | 未装 Git 或版本 < 2.43 | 启动服务 | 启动前检查入口与版本，不满足时提示并退出 | 已实现：独立服务启动前检查，桌面显示顶栏提示 | `git.rs` | R05 | 已验证 |
| U-GIT-2 | 系统 Git | 后台 Git 命令 | 执行任一 Git 操作 | 关闭终端提问、交互编辑；隔离继承的仓库绑定变量 | 已实现 | `git.rs` | R05 `managed_commands_ignore_inherited_repository_bindings` | 已验证 |
| U-DATA-1 | 数据与配置 | 非 Git/子目录/裸仓库/Worktree | 登记项目 | 拒绝登记 | 已实现逐类拒绝；空仓库可登记 | `desk.rs` register | R05 `registration_rules` | 已验证 |
| U-DATA-2 | 数据与配置 | 已登记项目 | 从列表移除后重新添加同一路径 | 保留仓库、工作区、项目数据，恢复原项目身份 | 已实现：移除只隐藏，重新添加恢复原身份 | `desk.rs` removeProject/register | R05 | 已验证 |
| U-DATA-3 | 数据与配置 | — | 查看数据位置 | PiDone 用 `~/.pidone` 与仓库内 `.pidone/worktrees` | ADoing 使用 `~/.adoing-native` 与数据目录 `work`；品牌与数据隔离要求不同 | — | — | 不适用（保留 ADoing 数据目录与已有数据） |
| U-PANEL-1 | 项目控制面板 | 多个项目 | 首页表格：名称、完整路径、状态、执行中任务数，搜索仅筛选行 | 统计不受搜索影响；读取失败显示「—」 | 顶栏项目弹窗、当前标志和离线统计通过。后端统一提供状态，单项目读取失败无独立路径 | conversations.jsx、workspace.css | Edge panel、preferences、r05、r06 | 部分实现 |
| U-PANEL-2 | 项目控制面板 | 活动项目 | 停止前确认，移除前须停止 | 取消不改变状态；移除保留历史 | 已实现（见 R05、R06） | `desk.rs` switchProject/removeProject | R05、R06（Edge 真实点击确认后停止、停止后移除） | 已验证 |
| U-PANEL-3 | 项目控制面板 | 有待发附件 | 返回首页或切换项目 | 提示可能丢失附件，文字草稿在同项目恢复 | 已实现（桌面 WebView 无浏览器标签，不显示另开选项） | `desktop/main.jsx` | R08 | 已验证 |
| U-LIFE-1 | 项目运行生命周期 | 项目运行中 | 停止项目 | 等待该项目会话、Task、工具、成果进程收尾，其他项目不受影响 | 已实现：停止中→已停止，其他项目不受影响 | `desk.rs` switchProject | R06 | 已验证 |
| U-LIFE-2 | 项目运行生命周期 | 服务重启 | 启动 | 不自动恢复中断 Task | 已实现：中断任务标记暂停需手动继续 | `desk.rs` Desk::new | `cargo test pause_restart_resume_and_reconcile_publication` | 已验证 |
| U-MEM-1 | 记忆库 | — | 按 Main/TaskLead/Worker 分组，搜索、按类型和范围筛选，新建选择 Project/Global | 保存后不能改作用域；过期保存不覆盖较新内容 | 类型、范围、角色和过期校验。旧条目按偏好处理 | `desktop/resources.jsx` Memory、`desk.rs` memory | Edge memory、Rust cp5_memory | 部分实现 |
| U-MEM-2 | 记忆库 | Main 提议修改 | 用户确认/拒绝 | 过期、重复或版本冲突提案不写入 | 用户可确认或拒绝新增建议，暂不支持修改已有条目 | `sessions.rs` decide_note | Rust cp5_main_message、已有会话回归 | 部分实现 |
| U-MEM-3 | 记忆库 | 会话/任务执行后 | 打开「会话记忆」/「使用的资料」 | 区分自动加载、主动读取、索引可见；旧快照提示未知；失败可重试 | 三类来源、按需查看版本和刷新，保留最近 250 条 | 见检查点 5 | memory.rs、Edge memory、Rust cp5_memory | 部分实现 |
| U-MODEL-1 | 从首页配置模型 | 无默认模型 | 打开应用 | 首次引导（全局 Skills / 连接模型），可稍后设置并被记住 | 已实现 `desktop/onboarding.jsx`：无模型连接且本浏览器/地址未记录完成或跳过时，在状态成功读取后弹出；默认「全局 Skills」，可切换「连接模型」；存储不可用时提示可能再次显示 | — | Edge `review-ui.mjs onboarding`（自动弹出、发现并加载全局 Skill、切换面板保留草稿、测试不保存、保存为默认并分配四个角色后回到 Skills、稍后设置后刷新不再弹出）；WebView2 `desktop-smoke` 首段（跳过后刷新不弹出） | 已验证 |
| U-MODEL-2 | API Key 环境变量引用 | — | 填 `${NAME}` | 仅存引用；变量缺失/空白时不发请求 | 已实现：仅保存引用（Unix 保存时只校验语法，不再要求变量已设置）；缺失、空白或名称无效时不发请求 | `models.rs` | `probe_tests::unset_key_reference_sends_nothing`（服务端口未收到连接） | 已验证 |
| U-MODEL-3 | 按需获取模型列表 | 有地址与 Key | 点获取图标、筛选、方向键选择、Esc 只收起 | 不保存、不测试；改条件取消在途查询 | 首次引导与设置均可手动获取，过期结果丢弃，不保证中断底层网络请求 | `desktop/settings.jsx`、`models.rs` | Edge onboarding、preferences、r04 | 部分实现 |
| U-MODEL-4 | 模型连接与生效 | 角色在执行 | 修改模型配置 | 在途调用继续用旧配置，下一次空闲调用生效；任务保存的连接不被改写 | 已实现：执行中可保存连接，在途调用使用启动时的设置快照，下一次空闲调用生效；任务保存的连接不改写，已删除时明确报错 | `desk.rs` launch | `probe_tests::running_call_keeps_its_connection_and_the_next_one_uses_the_saved_change`；`model_tests`（已删除绑定明确报错） | 已验证 |
| U-MODEL-5 | 模型连接与生效 | 上游 503 | 执行中 | 等待自动重试，停止/暂停可取消等待 | 已实现：执行中收到 503 持续退避等待（遵循 Retry-After，最长 30 秒一次），日志显示等待与恢复，原请求继续；停止/暂停取消等待；429/502/504 仍只重试一次 | `models.rs`、`transport.rs` | `probe_tests::work_waits_through_503_and_resumes_the_same_request` | 已验证 |
| U-MODEL-6 | 模型连接与生效 | — | 测试连接 | 30 秒期限，不保存、不改分配 | 已实现：测试连接与获取列表共用 30 秒总期限（含重试与读取正文），不自动重发，不保存、不改分配 | `models.rs` probe | `probe_tests::connection_test_stops_at_the_30_second_total_deadline`（实测 29–34 秒内返回）、`connection_test_does_not_retry_a_503` | 已验证 |
| U-MODEL-7 | 模型连接与生效 | — | 删除连接 | 浮层勾选确认；默认或被角色使用的连接须先调整 | 已实现（见 R04） | `desk.rs` removeProfile | R04 | 已验证 |
| U-MODEL-8 | 模型连接与生效 | — | 编辑上下文窗口与自动压缩比例 | 128K/256K/512K/1M/自定义；压缩 80%/90%/自定义 | 已实现：共享默认窗口 256K（128K/256K/512K/1M/自定义）、自动压缩开关与 80%/90%/自定义 1–99 比例（带版本防覆盖）；连接级窗口「自动/指定」，自动按模型目录否则默认值，模型库显示实际窗口与来源；运行开始时的设置用于整轮；关闭压缩时超过 90% 窗口明确报错（`history.rs` Policy/prepare_with、`settings.jsx` ContextSettings/WindowPicker）。令牌数按 ASCII/4 + 非 ASCII 估算，非上游实测 | `history.rs` | `probe_tests::context_window_policy_and_settings`；更新的 `compaction_keeps_decisions_without_replaying_old_material`；Edge `review-ui.mjs context` | 已验证 |
| U-USAGE-1 | 当前项目模型用量 | 有用量 | 打开项目设置 → 模型用量 | 按模型总 Token 降序、占比条、展开 Task/Main 明细、缓存命中率 | 已实现：每次模型请求记录连接 ID 与未缓存/缓存读/缓存写/输出拆分（服务未报告则为空）；按模型+连接分组，总 Token 降序、细条与一位小数占比（总量为零不显示）、展开 Task 与 Main 明细、缓存命中率=缓存读/全部输入，未知为 —；不再配置的连接标「仅有历史记录」 | `desktop/resources.jsx` Usage | `probe_tests::usage_split_keeps_unknown_values_unknown`；Edge `review-ui.mjs usage`（降序、80.0%/20.0% 占比、仅有历史记录、整体命中率 40.0%、未知显示 —、展开 Task 明细且只展开一个） | 已验证 |
| U-USAGE-2 | 当前项目模型用量 | 回收站任务 | 查看用量 | 回收站任务仍计入，彻底删除时移除 | 回收前后用量占比均为 20%，彻底删除后只余另一模型，占比 100% | `desktop/resources.jsx` Usage | Edge usage，supplement.log | 已验证 |
| U-SET-1 | 设置窗口 | — | 打开设置 | 项目/全局两个范围；分类方向键切换；Esc 分层关闭 | 项目与全局共用居中设置窗口，保留快捷入口 | `desktop/settings.jsx` | Edge preferences、context、usage、onboarding | 部分实现 |
| U-LOG-1 | 服务日志 | — | 查看/刷新/导出 | 末尾 128 KiB，导出完整，10 MiB × 5 轮转 | 已实现结构化操作日志；未接管 stdout/stderr 原文 | `journal.rs` | 0.11 报告 | 部分实现 |
| U-LANG-1 | 语言 | — | 切换语言 | 跟随浏览器/简中/English，即时生效保留草稿 | 已实现：`language.jsx trError` 对服务端错误链按「: / · / ：」分段翻译，支持已知前缀加可变尾部；桌面 invoke 与浏览器请求均经过；切换即时生效。含变量的格式化消息仅翻译固定部分 | `desktop/language.jsx` | Edge `review-ui.mjs english`（英文界面过期保存的服务端错误显示英文且无中文）；脚本统计 Rust 源中 232 条固定中文错误文本均有英文 | 已验证 |
| U-ABOUT-1 | 关于 | — | 打开关于 | 显示版本，不联网 | 本地读取版本与内置文档 | `desktop/settings.jsx` | Edge preferences、WebView2 关于入口 | 已验证 |
| U-EXPORT-1 | 导出可观测数据 | 有任务 | 搜索、仅选当前结果、导出 ZIP | 每 Task 目录含 task/messages/monitor.json，附件/原型/工件/截图子目录，遮盖凭据 | 任务筛选与导出通过，遮盖仅限已知密钥及其值 | `records.rs`、`desktop/records.mjs` | WebView2、Node archive、Rust filtered_record | 已验证 |
| U-BOARD-1 | 工作台与任务查找 | — | `Ctrl/Cmd+K` 聚焦搜索；标签精确筛选与文字取交集 | 刷新后重置 | 已实现：Ctrl/⌘+K 聚焦；按标题、完整 ID 或标签文字部分匹配；点击卡片标签精确筛选并与文字取交集，可分别清除或清除全部，命中标签排前，Esc 清空，刷新重置（`main.jsx`） | `desktop/main.jsx` | Edge `review-ui.mjs board` | 已验证 |
| U-BOARD-2 | 工作台与任务查找 | — | 看板四列：待开始/进行中/待审核/已完成；已完成默认显示最近 5 条可展开 | 列头计数不因折叠减少 | 已实现：四列改为待开始/进行中/待审核/已完成；已完成按交付时间新→旧，超过 5 条默认折叠，可展开/收起，列头计数不变，筛选时显示全部，刷新恢复折叠 | `desktop/main.jsx` | Edge `review-ui.mjs board` | 已验证 |
| U-BOARD-3 | 工作台与任务查找 | — | 累计执行时长 | 准备即计时，暂停/待审不计，旧任务不回填 | 已实现：取得执行槽位起计、排队与暂停不计、每次保存进度结算、正常停服结算、异常退出不补算；卡片与详情逐秒显示，详情区分尚未开始/未记录（`desk.rs tick`、`shared.jsx`）。任务演进标牌尚未显示时长 | — | `project_tests::task_ids_and_cumulative_execution_time`；Edge board（详情「尚未开始」） | 已验证 |
| U-BOARD-4 | 工作台与任务查找 | — | 活跃 Worker 头像与人数 | 连接中断显示「—」 | 已有活跃 Worker；断线显示需核对 | `desktop/main.jsx` | — | 部分实现 |
| U-FILES-1 | 项目文件 | — | 浏览、搜索文件名、只读预览 ≤1 MiB | 遵循忽略规则，排除凭据、Worktree、符号链接；忽略目录灰显 | 已实现：遵循忽略规则，排除 .git、凭据/密钥文件、node_modules 与符号链接；任务工作区位于数据目录不在仓库内；仍含已跟踪文件的 Git 忽略目录灰显并带说明；预览 ≤1 MiB UTF-8 只读 | `desktop/resources.jsx`、`desk.rs` fileList | `project_tests::file_list_follows_ignore_rules_and_marks_ignored_folders`；Edge `review-ui.mjs files`（灰显、可访问提示、可展开、忽略的未跟踪文件不出现） | 已验证 |
| U-SKILL-1 | 项目 Skills 与 Agent 设置 | — | 管理全局加载、导入目录、新建 Skill、编辑文件 | 导入保留子目录与二进制；版本校验 | 自管目录保留二进制与层级，外部来源打开与调用时重新读取 | 见检查点 7 | Edge sources、directory、onboarding，Rust cp7 | 部分实现 |
| U-SKILL-2 | 项目 Skills 与 Agent 设置 | — | 角色矩阵与项目 Agent 页（角色指令、思考强度） | 三列分别保存 | 直连 API 按角色读取文件，CLI 使用主说明 | 见检查点 8 | Edge skillRead、matrix、instructions，Rust cp7_instructions、cp8 | 部分实现 |
| U-SKILL-3 | 在 Main Chat 中查找和使用 Skill | — | 让 Main 查找、启用 Skill | 操作卡：仅本次使用/仅加载/为 Main 启用/加载并启用 | 已支持全局来源查找、仅加载、加载并启用、单次使用与项目指定。尚未自动续接 | 见检查点 7 | Edge mainSources、management | 部分实现 |
| U-TASK-1 | 任务执行与后续沟通 | — | 新草稿命名 | Change Name：英文短语+6 位十六进制；Task ID = `T-` 前缀 | 已实现：直接新建与 Main 提案统一 `T-<英文短语≤32>-<6 位小写十六进制>`；中文标题回退 update-project；可传 change 指定短语；Main 会话与旧任务保留原 ID；卡片不显示 ID，提供复制图标，详情显示可复制完整 ID | `main.rs` id | `project_tests::task_ids_and_cumulative_execution_time` | 已验证 |
| U-TASK-2 | 任务执行与后续沟通 | Main 会话 | 探索范围 → 按此范围拟提案 → 查看提案 → 创建并执行 | 提案快照只读；历史提案仅供回看 | 已实现范围、提案快照与创建 | `sessions.rs`、`desktop/conversations.jsx` | `cargo test explore_confirm_and_publish_does_not_create_a_worktree` | 部分实现 |
| U-TASK-3 | 任务执行与后续沟通 | 新提案 | 「合并前需要人工验收」默认未选 | 未勾选时自动合并，勾选等批准 | ADoing 自动交付默认关闭、需单独授权 | `desk.rs` launch | — | 部分实现 |
| U-TASK-4 | 执行方案与任务交接 | — | 调整本次 TaskLead/Worker 模型与 Skills，另存个人方案 | 保存后不影响已创建任务 | 已实现执行方案与临时调整 | `desk.rs` preset、`desktop/conversations.jsx` | `cargo test team_snapshot_survives_preset_and_skill_changes` | 已实现待验证 |
| U-TASK-5 | 任务执行与后续沟通 | 执行中 | TaskLead 动态增派 Worker，用户与 TaskLead 对话调整分工 | 运行中调整 | 负责人可跨批增派并校验共享技能委派（最多 8 项、并发 3） | `agents.rs` | Rust cp8_delegation、cp8_denied | 部分实现 |
| U-TASK-6 | 任务执行与后续沟通 | 直连 API | Agent 原生文件与命令能力 | Agent 可读写文件、执行命令 | ADoing 直连 API 只有只读查询与整文件/精确替换写入 | `tools.rs`、`agents.rs` | — | 部分实现 |
| U-DELIV-1 | 查看与验收交付 | 待审核 | 打开详情，点标题旁对话图标 | 先看证据；宽屏证据与原 TaskLead 会话并排、各自滚动；窄屏切换并「返回成果」恢复阅读位置；Esc 或再次点击收起，保留草稿 | 任务讨论对应原 TaskLead 会话 | `desktop/task.jsx` togglePair、`workspace.css` | Edge r09、WebView2 review-paired | 已验证 |
| U-DELIV-2 | 查看与验收交付 | 待审核 | 验收通过并合并 / 要求修改 | 只授权当前送审版；同一提交再次送审时旧批准与旧测试失效；要求修改使旧版失效 | 无（按文档）。合并与自动交付请求必须携带当前 `submission` | `desk.rs` merge/deliver | `cargo test delivery_tests::stale_approval_never_applies_to_a_resubmission`、`repair_requires_current_candidate_and_stops_at_review` | 已验证 |
| U-DELIV-3 | 查看与验收交付 | 已批准 | 合入后同步受阻或复测失败 | 区分候选待验证、待人工审核、已合并待复测、复测失败、已验证交付；批准≠已合并≠完成；失败保留结果与原因、不回滚 | 无（按文档）。另有「已合并 · 未复测」表示无可重放的命令或页面验收 | `delivery.rs` state、`desk.rs` state 视图、`desktop/shared.jsx` DeliveryTag、`task.jsx`、`main.jsx` 卡片 | `cargo test delivery_tests::target_failure_after_merge_is_not_delivery_success`、`moved_target_invalidates_review_and_restart_keeps_pending_recheck`、`merge_without_recheck_command_is_reported_as_unverified`；WebView2 合并→待复测→已验证交付 | 已验证 |
| U-DELIV-4 | 查看与验收交付 | 审核后目标分支前移 | 批准 | 合并被拒绝、目标不变；同步后旧通过记录失效，需重新验证 | 无（按文档） | `git.rs` merge/sync、`desk.rs` | `cargo test delivery_tests::moved_target_invalidates_review_and_restart_keeps_pending_recheck`、`second_task_sync_requires_fresh_review_and_retains_both_changes` | 已验证 |
| U-DELIV-5 | 查看与验收交付 | — | 合并提交使用 Conventional Commits | `git log --first-parent` 显示交付标题 | 已实现：规范交付合并提交 | `git.rs` merge | R10 | 已验证 |
| U-TRASH-1 | 任务回收站 | 任务运行/排队中 | 在详情标题右侧删除 | 先停止调度、TaskLead、Workers、工具、预览、会话调用与目标更新；确认停止并保存删除标记后才移走卡片、关闭详情并提示 | 无（按文档）。实现：先持久化 `trashing` 停止意图，再取消令牌、移出调度队列、结束预览进程树；运行线程收尾后才写 `deleted`；不持有全局锁等待 | `desk.rs` trash/retire/run、`desktop/task.jsx` remove | `cargo test recycle_tests::trashing_a_running_task_stops_only_that_task`、`trashing_a_queued_task_releases_its_place`、`trashing_during_a_worker_request_writes_nothing`、`trashing_stops_preview_and_running_command`；WebView2 实点 `npm run desktop:smoke`（trash-before/trash-moved 截图） | 已验证 |
| U-TRASH-2 | 任务回收站 | 删除结果未知（断网/超时） | 按 ID 或回收列表核对 | 不自动重发，不重复执行/删除 | 无（按文档）。超时返回 `pending`，前端改用 `trashStatus` 按 ID 读回，重复请求幂等 | `desk.rs` trash/trashStatus、`desktop/task.jsx` | `cargo test recycle_tests::unconfirmed_stop_is_reported_and_settles_once` | 已验证（断网路径的前端分支未做网络注入测试） |
| U-TRASH-3 | 任务回收站 | 有已删除任务 | 项目设置 → 回收站 | 标题、原执行状态、删除时间、完整 ID（可复制），打开只读详情，关闭回到原位置 | 无（按文档）。ADoing 的回收站位于「项目设置」抽屉内的折叠区，非独立分类 | `desktop/resources.jsx` Recycle、`desktop/task.jsx` readOnly | WebView2 实点（trash-detail 截图，断言查看不恢复、无继续按钮） | 已验证 |
| U-TRASH-4 | 任务回收站 | 已删除任务 | 恢复 | 保留状态：原运行/排队恢复为暂停，已完成保持完成，预览不自动启动；刷新/重启后保持 | 无（按文档） | `desk.rs` restore | `cargo test recycle_tests::trashing_after_merge_keeps_target_and_restores_done`、`restart_completes_a_recorded_stop_intent`；`node scripts/service-smoke.mjs`（服务重启后恢复）；Edge 重新加载（trash-restored 截图） | 已验证 |
| U-TRASH-5 | 任务回收站 | 已删除任务 | 彻底删除（明确确认） | 删除任务条目、执行、检查、监视与事件；保留对话、消息、已接受附件、其他 Task 引用、工作区和已合入代码 | 无（按文档）。保留内容移入 `workspace.json` 的 `retained`，回收站下方可只读查看；保存失败时回退 | `desk.rs` purge/retained、`desktop/resources.jsx` Kept | `cargo test recycle_tests::purge_keeps_conversation_attachments_and_workspace`、`stopped_project_and_recycle_are_durable` | 已验证 |
| U-TRASH-6 | 任务回收站 | — | Main 通过工具查询回收站、改标签、删除/恢复/彻底删除 | 普通删除≠彻底删除；恢复并继续不绕过授权 | 模型只读查询，修改须在原对话中确认。恢复并继续走原授权校验 | 见检查点 5 | main-tools.jsx、sessions.rs、Edge management、Rust cp5_main_task | 部分实现 |
| U-PROTO-1 | Main 原型 | 多文件 A/B | 切换、同卡修订、源码、刷新、放大、独立窗口、离线 ZIP | 隔离渲染、按需读取 | 旧版只识别内联 HTML。新增会话内虚拟目录、受限图片、CSS、版本号、惰性读取和离线入口；支持多页与独立窗口方案/页面快照，支持步骤说明图，用户目录草稿待补 | designs.rs、prototype.jsx、records.mjs | Edge prototype、WebView2、Node offline prototype | 部分实现 |
| U-PROTO-2 | 采用方案 | 原型已发布后修订 | 提交旧版或其他会话版本 | 拒绝并提示重新发布，原快照不变 | 原来允许正文子串。现核验会话、卡片、版本和完整源文件，历史 HTML 只允许完整代码块 | designs.rs、sessions.rs、desk.rs | Rust prototype_*、Edge prototype | 部分实现（新建任务、目标变更确认与历史回看通过，见 cp4_goal 和 Edge prototype，真实模型未验） |
| U-CHAT-1 | Chat 输入与参考材料 | 回复中 | 连续补充 | 按接受顺序批量读入 | 已实现（最多 10 条） | `sessions.rs` | `cargo test chat_batches_preserve_order_scope_and_consent` | 已验证 |
| U-CHAT-2 | Chat 输入与参考材料 | Main 和 Task | 仅附件发送、拖放或选择、回看 | 限 5 份，单图 5 MiB、单文本 1 MiB、总计 10 MiB | 旧版要求正文且按初始材料限额，现分开校验，按格式、大小和文件头检查；新增连接视觉开关、排队能力冻结、历史图按需加载和客户端解码。服务端完整解码及中断恢复待补 | sessions.rs、models.rs、browser.rs、interaction.jsx、chat-input.jsx | Rust chat_input_attachment_limits_and_attachment_only、cp4_vision、cp4_queued、Edge chatInput 和 vision | 部分实现 |
| U-CHAT-3 | Chat 输入与参考材料 | Task 有分支工作区且基准同名文件内容不同 | @ 选择后发送并重启 | 只引用本会话已跟踪文件，保留提交时内容 | 原来固定读项目根。现目录查询、发送分别核对任务工作区、项目与受保护路径。引用与附件独立计数 | agents.rs、desk.rs、sessions.rs、chat-input.jsx、task.jsx | Rust chat_input_tracks_task_worktree_and_freezes_accepted_text、Edge chatInput | 已验证（已跟踪文件范围） |
| U-CHAT-4 | 永久删除 Main 会话 | 空闲或含待办、未完成子任务 | 行内确认、取消或拒绝 | 保留其他会话、任务与证据 | 旧版只看归档，现复核版本、项目、最后一个 Main、输入、范围、提案、记忆及可恢复任务。删除后分开处理完整列表和过滤焦点 | desk.rs、sessions.rs、conversations.jsx | Rust delete_main_*、immutable_snapshot_and_archived_history、Edge chat4、r08 | 部分实现（其他操作类问题与跨窗口并发焦点待验） |
| U-EVO-1 | 任务演进 | 超过 120 次提交 | 打开任务演进 | 按需读取历史，真实父提交与可达关系，执行连线与 Git 连线分开 | 分页、分支删除、未汇入、快进、无独立提交、执行虚线。动态效果见检查点 9 | `desk.rs` history、`desktop/resources.jsx` Timeline | Edge branches、evolution | 部分实现 |
| U-EVO-2 | 任务演进 | — | 刷新、打开详情、缩放、调整宽度 | 保留取景与焦点；拖动、指针中心缩放、回到最新、键盘 | 指针缩放、适应画布、键盘导航与详情返回，跨页和多卡待补 | `desktop/resources.jsx` | Edge branches、evolution | 部分实现 |
| U-LIVE-1 | 实时执行展示 | 同一 Task 多 Worker | 并发 | 默认 3 槽位，依赖结算后补位，重叠文件串行 | 已实现 | `agents.rs` | `cargo test overlapping_jobs_are_serial_and_use_latest_staged_bytes` | 已验证 |
| U-LIVE-2 | 实时执行展示 | — | 详情紧凑头部：完整 ID 可复制，任务/团队/验收页签 | 资料、目标、成员、日志可打开并返回原位置 | 抽屉与分段页签，切换保留日志阅读与成员筛选，详情结构仍有差异 | `desktop/task.jsx` | Edge biglog、members | 部分实现（第四组） |
| U-LIVE-3 | 实时执行展示 | — | 运行详情：Token 用量、执行与交付、上下文占用等级 | 未知显示「—」 | 请求记录展示上下文上报、文本估算和请求档位，尚未验证真实 API | `desktop/observability.jsx` | Edge memory、Rust cp5_effort | 部分实现 |
| U-LIVE-4 | 实时执行展示 | — | 团队日志：按执行 ID 漏斗筛选、阅读锚点、跳回实时 | 先截取最近 500 条再筛选 | 已实现：服务端每任务保留 2000 条并带稳定序号，页面取最近 500 条后再按执行 ID 筛选；跟随/上翻停止跟随、阅读详情前后导航、返回恢复位置与焦点、有界旧窗口与跳到最新（`shared.jsx TeamLog`）。新增成员列表和漏斗及部分最终消息超长折叠。直连流式分类与上游截断见检查点 9，完整成员详情待补 | `desk.rs` log | `project_tests::event_window_keeps_500_recent_of_a_longer_history`；Edge `review-ui.mjs log members biglog`（500 条窗口、默认跟随、读取中被挤出后提示「正在回看旧记录」且正文保留、跳到最新） | 部分实现 |
| U-NOTE-1 | 消息提醒 | — | normal/completion/attention 三类 | 只有需关注与完成触发提醒；复测失败按失败记录单独提醒一次 | Main 三类用途，交付卡片由记录生成。系统权限待实测 | `desktop/notifications.js` | Edge memory、r11、verify-alerts.mjs | 部分实现 |
| U-NOTE-2 | 消息提醒 | — | 顶栏铃铛消息面板，未读红点、全部标为已读、加载更早 | 待处理在前；已读≠已处理≠已批准；交付与已处理不点亮红点；旧送审消息打开对应历史版本；目标已删除时提示 | 已读状态按项目保存在服务端（桌面与浏览器共享）；保存失败提示且不标记 | `desktop/inbox.js`、`desktop/messages.jsx`、`desk.rs` readNotices | `node scripts/verify-alerts.mjs`（inbox 断言）、`cargo test delivery_tests::message_read_state_is_durable_and_per_project`、WebView2（messages 截图，点击打开对应版本） | 已验证 |

## V · 验证指南

| 编号 | 参考章节 | 操作 | 期望结果 | 当前差异 | 验证 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| V-REG-1 | 常规检查 | 格式、类型、单元与集成测试 | 全部通过 | ADoing 使用 `cargo fmt --check`、`cargo test`、`npm test` | 见 TEST-REPORT | 已实现待验证 |
| V-REL-1 | 原生应用发行检查 | 解压发行包后独立启动 | 无上游依赖 | 已有独立性检查 | `npm test`（independent） | 已实现待验证 |
| V-NPM-1 | npm 发行检查 / 自动发布 | npm 包与 GitHub Release | 发布流程 | ADoing 不发布 npm 包，未获外部发布授权 | — | 不适用（需授权） |
| V-BROWSER-1 | 浏览器检查 | 工作台后台更新、设置范围、提案交接、目录原型 HTTPS、演进取证 | 逐项通过 | ADoing 用 WebView2/Edge 冒烟脚本，覆盖范围不同 | `npm run desktop:smoke` | 部分实现 |
| V-RES-1 | 项目资源检查 / Harness 加载检查 | 资源与角色加载 | 按规则加载 | ADoing 无 Harness 包体系 | — | 缺失 |
| V-DELIV-1 | 交付证据与人工验收 | 候选与目标分别验证 | 证据按版本绑定 | 见 U-DELIV-* | — | 部分实现（第二组） |
| V-CTX-1 | 上下文预算与恢复 | 长会话压缩、恢复 | 保留约束与最新决定 | 已有本地摘要测试 | `cargo test compaction_keeps_decisions_without_replaying_old_material` | 部分实现 |
| V-REAL-1 | 真实模型验收 | 真实服务端到端 | 通过 | Responses 流式说明图、两轮分工、依赖和文件发布通过。Messages 指定在列模型后说明图通过。 | live-smoke、real1–6.log、TEST-REPORT | 已验证上述范围。原默认模型 502，完整自动与人工交付路径未验。 |
| V-STREAM-1 | 模型流与诊断 | 断流、重复、参数残缺 | 不执行残缺工具 | 已有模拟协议测试 | `cargo test tools_reassemble_only_complete_calls` | 已实现待验证（仅模拟协议） |
| V-MULTI-1 | 多项目运行隔离 | 两项目并行 | 互不影响 | 项目启停与工具查询隔离 | 两个项目同时检查、停止一个后另一个正常完成，项目工具查询隔离 · Edge r06、management、Rust project_tests | 部分实现 |
| V-BIGLOG-1 | 大日志详情打开基准 | 打开大日志 | 五次暖缓存计时 | 本机中位数 37 / 66 ms | 500 条事件、60 万字符、3 个执行者，5 次暖缓存采样。ADoing 使用运行记录页签 · Edge biglog | 部分实现 |
| V-BENCH-1 | Harness Benchmark | 模型与 Harness 对照 | — | ADoing 无 Harness 体系 | — | 缺失 |
| V-PLAT-1 | 平台 | Linux 真实浏览器、macOS | — | Linux Chromium 创建命名空间受阻，缺少 macOS 主机 | — | 受阻 |

## 第一组 · 运行中任务回收与恢复（已完成）

| 编号 | 场景 | 断言 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| G1-1 | A 停在受管命令中，B 正常运行；删除 A | A 停止并进入回收站，原状态 running、恢复为暂停；B 不受影响并通过测试 | `trashing_a_running_task_stops_only_that_task` | 已验证 |
| G1-2 | A 在调度队列中等待 | 删除释放队列位置；空出槽位后 A 不会执行 | `trashing_a_queued_task_releases_its_place` | 已验证 |
| G1-3 | Worker 模型请求进行中删除 | 工作区无写入，检查点 done 为空、未发布 | `trashing_during_a_worker_request_writes_nothing` | 已验证 |
| G1-4 | 预览占用端口且命令运行 | 删除后端口释放；恢复不重启预览 | `trashing_stops_preview_and_running_command` | 已验证 |
| G1-5 | 已快进合并、目标复测中删除 | 目标 HEAD 保持已合入提交；恢复后仍为已合并、暂停在 recheck | `trashing_after_merge_keeps_target_and_restores_done` | 已验证 |
| G1-6 | 等待超时 | 返回 pending；停止中拒绝其他操作；按 ID 读回；重复请求只记一次 | `unconfirmed_stop_is_reported_and_settles_once` | 已验证 |
| G1-7 | 重启时存在停止意图 | 启动即完成回收，不重新执行；再次重启不重复记录 | `restart_completes_a_recorded_stop_intent` | 已验证 |
| G1-8 | 恢复 | ID、分支、提交、工作区、阶段保留 | 同 G1-1、G1-5 | 已验证 |
| G1-9 | 彻底删除 | 管理记录与专属截图移除；对话、附件、工作区、分支保留并可只读查看 | `purge_keeps_conversation_attachments_and_workspace` | 已验证 |
| G1-10 | 跨项目 | 携带其他项目 ID 的删除、恢复、彻底删除均被拒绝 | `recycle_actions_are_scoped_to_the_project` | 已验证 |
| G1-11 | WebView2 实点、Edge 重新加载、独立服务重启 | 删除运行中任务 → 回收站只读详情 → 恢复为暂停；Edge 刷新后仍为暂停；服务重启后回收状态保留并可恢复 | `npm run desktop:smoke`（截图 trash-before、trash-moved、trash-detail、trash-restored）、`node scripts/service-smoke.mjs` | 已验证 |

已知局限：
- 停止在 120 ms 轮询内完成，界面上的「正在移入回收站」状态通常一闪而过，截图未能稳定捕获；停止中状态由 G1-6 的 Rust 测试确定性覆盖。
- 前端断网分支（请求失败后按 ID 读回）没有做网络注入的界面测试。
- Main 通过工具管理回收站（U-TRASH-6）不在本组，见第五组。

## 第二组 · 交付、验收与消息闭环

| 编号 | 场景 | 断言 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| G2-1 | 候选通过而目标复测失败 | 显示「合并后复测失败」，目标保留已合入提交；修正后复测为「已验证交付」 | `target_failure_after_merge_is_not_delivery_success` | 已验证 |
| G2-2 | 同一提交重复送审 | 新送审号；旧批准、旧测试不可用；两次送审分别记录 | `stale_approval_never_applies_to_a_resubmission` | 已验证 |
| G2-3 | 审核后目标前移、合并后重启 | 合并拒绝；同步作废通过记录；合并后重启仍为待复测 | `moved_target_invalidates_review_and_restart_keeps_pending_recheck` | 已验证 |
| G2-4 | 合并前退出 | 依据真实目标 HEAD 恢复交付记录 | `pause_restart_resume_and_reconcile_publication` | 已验证 |
| G2-5 | 无复测命令的合并 | 显示「已合并 · 未复测」，不冒充已验证 | `merge_without_recheck_command_is_reported_as_unverified` | 已验证 |
| G2-6 | 消息面板 | 已读/已处理/已批准分离、按版本定位、删除目标提示、已读持久化 | verify-alerts、`message_read_state_is_durable_and_per_project`、WebView2 | 已验证 |
| G2-7 | 证据与原对话并排 | 宽屏并排、Esc 收起不关详情 | WebView2 review-paired | 已验证（窄屏未实测） |

第二组未完成项（按优先级）：
- U-DELIV-5：合并提交使用 Conventional Commits（ADoing 目前只快进合并）。
- Main 显式「需关注」消息类型、Main 发布已验证交付消息。
- 切换会话保留待发附件的离页提示（U-PANEL-3）。
- 通知权限拒绝与存储失败的界面分支：verify-alerts 覆盖权限拒绝；已读保存失败只做了错误提示，未做注入测试。

# MindCode

MindCode 桌面应用的代码根目录。产品与设计文档在 [`../docs/0.1.0/README.md`](../docs/0.1.0/README.md)。

- 当前验收平台：Windows 10/11 x64；macOS/Linux 代码保持兼容，复验与打包后置（见 [`../docs/0.1.0/06-开发进度.md`](../docs/0.1.0/06-开发进度.md) §6.8）。

## 技术栈

- Electron 45.6.0（内置 Node 24.23.0 / Chromium 156.0.8078.114）+ React 18 + TypeScript 5.9
- 构建期 Node.js ≥22.12.0
- Vite 6 + electron-vite
- Vitest + Testing Library + Playwright（Electron）
- Biome（格式化与 lint）

## 依赖与审计

- Electron 45.6.0；`electron-builder` 26.18.0 为当前最新版本。
- `package.json` 的 `overrides` 固定 `tar ^8.1.0` 与 `minimatch ^11.0.10`，修复 electron-builder 工具链公告；官方 registry `npm audit` 为 0 项。
- 升级后与当前基线：`npm run verify`（834 Vitest / 87 文件、Biome 307 文件）通过；`npm run test:package`（2 条安装包冒烟，50.6s）、`npm run test:visual`（2 用例 / 4 张基线）、`npm run eval:prompts`（10 条离线评测 / 9 关键 / 100.0 分）通过，`npm audit` 0 项；`npm run test:e2e` 23/23（含 canvas-spike 1000 节点与真实总图、`shell` 几何断言与 `map-handle-recovery`）、`npm run test:perf` 的帧率/布局通过（最近性能 RSS 660MB 触发已知统计漂移，见 docs §6.50）；覆盖率语句 88.11% / 分支 77.23% / 函数 93.2% / 行 88.07%；对话输入区 `@`/`#` 选择器顶部为可输入搜索框，打开自动聚焦并同步草稿触发词（§6.62）；Windows NSIS 未签名包与 `package-report.json` 校验通过（122,469,086 B / SHA256 `29241396…`）；详见 [`../docs/0.1.0/06-开发进度.md`](../docs/0.1.0/06-开发进度.md) §6.18、§6.22–§6.62。

## 许可证

- MIT（2026-12-07 选定）；见 [`LICENSE`](./LICENSE)。`package.json` 与 `package-lock.json` 的 `license` 字段均为 `MIT`。
- 发布未签名社区版时，`LICENSE` 与 `SHA256SUMS` 一并作为发布附件提供。

## 常用命令

```sh
npm install
npm run dev          # 启动 Electron 开发窗口
npm run verify       # typecheck + lint + unit/component/contract/integration
npm run verify:coverage # typecheck + lint + 覆盖率（core 80% / design 90%）
npm run verify:gate  # 完整门禁：覆盖率 + build + 视觉 + 性能
npm run build        # 构建 out/
npm run test:providers # 只跑 OpenAI/Anthropic 契约测试（录制回放 + 重试/代理/CA）
npm run test:integration # 只跑 Agent 集成测试（临时目录 + 脚本化模型输出）
npm run test:visual  # 构建后对比视觉基线（欢迎页/总图，浅/深）
npm run test:visual:update # 重新录制视觉基线（需评审差异）
npm run test:perf    # 构建后跑 1000 节点性能基线并对比 20% 容差
npm run eval:prompts # 跑 10 条离线提示词评测并对比基线（不调用真实模型/Key）
npm run eval:prompts:update # 显式更新评测基线（仅本次全部通过时写入）
npm run test:canvas  # 构建后跑 1000 节点画布 spike（ELK Worker + FPS/RSS）
npm run test:e2e     # 构建后跑全部 Electron E2E（安全壳/画布/工作区 IPC/外壳/欢迎页/新建向导/对话/引用/Agent 闭环/真实总图 1000 节点/树与检查器/节点增删改/库表设计器与 ER/导出中心）
npm run e2e:smoke    # 构建后只跑 smoke
npm run dist:win     # Windows NSIS 安装包（检测证书；缺省为未签名）
npm run dist:win:unsigned # 强制未签名社区版包（文件名含 -unsigned）
npm run dist:win:signed   # 要求签名；读取 WIN_CSC_LINK/CSC_LINK 与密码
npm run test:package      # 重新构建未签名包并跑安装/启动/卸载冒烟
```

## 新建工作区向导（T1-07）

- 三步向导：基本信息 → 类型与内容 → 确认；名称/位置必填，标签支持 Enter/添加、去重与移除，右侧实时文件树预览。
- 设计工作区可选空白、`web-admin` 或 `mobile-app` 模板；模板共 28 个节点：根节点 + 四个固定分支，外加 3 个功能分组（各含 1 条模块引用与 1 条界面引用）、3 个模块实例、3 个界面实例、1 个入口分组（3 条界面引用）、1 个数据库连接 + 3 张表；也可导入需求文档。
- 导入使用 `app:choose-file` 原生单文件选择，当前只把路径作为渲染进程内的待发送种子（`mode: "plan"`），不读取、不持久化，实际读取留 M2。
- 创建后自动打开：design 进入总图并按 `WorkspaceDetail.mapOverview` 展示真实分支计数；plain 进入对话且总图入口禁用。
- `workspaceCreateRequestSchema.template` 限定 `blank`/`web-admin`/`mobile-app`，默认 `blank`；plain 不携带模板，升级仍写入空白总图。

## 设置与模型接入（T1-08）

- `config.json` 的 `providers.*.modelSettings` 支持 `displayName`、`contextWindow`、`maxOutputTokens`、`reasoningEffort` 与输入/输出 `modalities`；请求默认值由 `src/core/providers/factory.ts` 应用，显式覆盖优先。
- 设置弹层按「模型 / 权限 / 外观 / 数据与日志 / 关于」分组：模型页可编辑 Provider 类型、Base URL、模型列表、密钥环境变量、启用状态与默认模型，并支持「测试连接」（128 max tokens 的最小流式请求，30 秒超时）。
- `config:update` 采用补丁式写入：只改已知字段，保留 `modelSettings` 与未知字段；保存前校验默认 Provider/模型/启用状态，写入前备份 `config.json.bak` 并原子替换，错误映射为 `E_CONFIG_*`。
- 密钥只经 Electron `safeStorage` 加密保存或从环境变量/本次会话读取；设置 API Key 与清除密钥是独立指令，界面、日志、诊断包与文档都不出现明文或掩码。
- 权限页支持 `ask`/`auto`/`yolo`、允许目录与允许/拒绝规则，选择「全部自动」需二次确认；M3 起由 `PermissionBroker` 执行模式、规则、会话授权与 plan 拦截。
- 外观页写入 `preferences.json` 的主题/密度；数据页可定位数据目录并导出仅含脱敏 `diagnostics.json` 的 ZIP；关于页展示应用/IPC/Electron/Chromium/Node 版本与配置告警。
- 产品默认 Provider 仍为通用 `deepseek`/`anthropic`；组织/个人专用 Provider 只写本机 `~/.mindcode/config.json`，不进入仓库。
- safeStorage 密文与 Electron `userData` 绑定：设置 `MINDCODE_HOME` 会切换 `userData`，默认目录下的旧密钥将无法解密并显示「密钥不可用」；真实密钥联调需使用真实用户目录或重新输入。

## Provider 完整适配（T2-01/T2-02）

- OpenAI 兼容与 Anthropic 共用 `src/core/providers/http.ts`：429/5xx/408/网络错误默认 3 次重试（1s/2s/4s + 20% 抖动），401/403/404 与 400 类不重试；退避可取消，且只在首个事件发出前重试，避免重复文本。
- 取消贯穿请求：`done:cancelled` 保留已生成文本；消费者提前 `break` 时 abort 底层请求，避免连接泄漏。
- `responseFormat:"json"`：OpenAI 发送 `response_format:{type:"json_object"}`，Anthropic 追加 JSON-only system 指令；`parseJsonResponse()` 兼容纯 JSON、代码块与前后说明，解析失败可降级。
- `src/core/providers/transport.ts` 用 undici `Agent`/`ProxyAgent` 支持 `proxyUrl` 与 `customCaFile`；代理只接受 http(s)，PEM 只从路径读取且不进入公开配置；错误对 API Key 与代理密码脱敏。
- 配置 schema、`config:update` 与 IPC 已支持 `timeoutMs`/`proxyUrl`/`customCaFile`，公开视图对代理密码掩码；设置页表单暂未加这三个控件，可先写 `config.json`。

## 会话存储（T2-04）

- `src/core/sessions/` 提供 `SessionStore`：`sessions/<id>.jsonl` 追加 `{v,seq,ts,type,data}`，meta 与 index 只是可重建缓存；会话 id 为 `ses_` + 26 位 ULID。
- 只持久化最终消息与工具事件，delta 不落盘；恢复按 `seq` 重放，损坏 JSON/字段/重复序号跳过并返回 `skippedLines` 与带行号警告。
- meta 缺失/损坏/与事件流不一致时从 JSONL 重建，index 由 `list()` 扫描全部 meta 对账；未来版本只读拒绝。
- `rename()` 追加 `session.title` 事件；`remove()` 移入 `sessions/.trash/<时间>-<id>/`，不永久删除；非法 id 与路径穿越在拼路径前拒绝。
- `SessionDetail` 同时返回 `messages`、按 id 合并的 `tools`、聚合 `usage` 与告警；`SessionBridge` 已把它映射为渲染进程可直接消费的 `SessionDetailView`。
- 会话恢复策略：打开工作区自动加载最近会话；无会话且工作区可写时自动创建；只读/待信任工作区不自动创建。当前模型写入 `session.model`，重启后随会话恢复。

## 对话工作台（T2-05）

- `src/main/sessions/bridge.ts` 与 `src/main/chat/bridge.ts` 提供 `session:list/create/get/set-model/set-mode` 与 `chat:send/stop/respond-permission`；渲染进程只拿 `SessionDetailView` 与 `ChatEvent`，密钥、请求头与原始流都留在主进程。
- 流式文本按 `requestAnimationFrame` 合并，同一帧多个 delta 只提交一次；Markdown/GFM 与 `highlight.js` 代码高亮，流式中代码块先纯文本、完成后高亮。
- 工具卡片显示等待/成功/失败/拒绝/取消五态与耗时，可展开输入/结果；M3 起工具由主进程真实执行并回传 result。
- 停止生成保留已生成内容并落 `assistant.message(partial=true)`；Provider 返回 `done:cancelled` 同样按停止处理，界面显示「已停止 · 保留已生成内容」。
- 自动跟随：用户上滚暂停并出现「回到最新」；发送、切换会话或回到底部后恢复跟随。
- 模型选择写入 `session.model` 并同步会话摘要，`chat:send` 使用该模型；切换模型不重放历史消息。
- 测试：`tests/unit/session-bridge.test.ts`（4）、`tests/unit/chat-bridge.test.ts`（5）、`tests/component/chat-panel.test.tsx`（6）与 `tests/e2e/chat.spec.ts`（首场景，本地 SSE 覆盖流式/工具/停止/恢复）。

## 输入区与引用（T2-06）

- `workspace:search-files` 按文件名/路径搜索工作区文件与目录，默认 50 条、上限 200 条，返回大小/修改时间；`workspace:search-nodes` 只读 `map.json`，按名称/编码/路径搜索总图节点，普通工作区返回空。
- `workspace:describe-files` 最多解析 20 个拖入路径，必须位于工作区内；`sessions/`、`.mindcode/`、`.git/`、`node_modules/` 与 `design/history|exports` 不参与文件搜索。
- `ChatBridge` 只接收 `kind + id` 引用并重新解析；文件正文上限 256KB/3 万字、目录最多 80 条、单轮总量上限 8 万字，图片附件只记录引用；非法/越界引用返回 `E_CHAT_INVALID` 且不落消息。
- 引用快照写入 `user.message.references`，恢复会话时回显 chip；引用正文只进入本轮模型上下文，不写回 JSONL。
- 输入区支持 `Enter` 发送、`Shift+Enter` 换行、输入法组合防误发、`@`/`#` 选择器、chip 删除、粘贴超 8000 字提示、拖入图片/文本/节点、按会话草稿与失败恢复。
- `@`/`#` 选择器顶部为可输入搜索框：打开自动聚焦，输入实时过滤并同步回草稿中的触发词；`↑/↓` 选择、`Enter`/`Tab` 插入、`Esc` 关闭并把焦点交回输入框；选择时按 `start`/`end` 删除触发片段。
- 测试：`tests/unit/workspace-references.test.ts`（5）、`tests/component/chat-references.test.tsx`（11）、`tests/e2e/chat.spec.ts` 第 2 个场景（1）；`ipc-contract` 补 2 个 schema 用例。

## 会话列表与操作（T2-07）

- `src/core/sessions/store.ts` 解析 `compaction` 事件；`remove()` 返回 `sessions/.trash/<时间>-<id>/` 回收路径，不永久删除。
- `src/core/sessions/compaction.ts` 生成确定性五段摘要（已确认事实/关键决策/未完成事项/相关文件/总图 revision），至少 3 轮用户消息、保留最近 2 轮原文，摘要上限 5 万字；`src/core/sessions/export.ts` 输出 Markdown/JSON，含时间戳、工具调用、用量与压缩摘要，文件名清洗为 `<标题>-YYYYMMDD-HHmmss.<md|json>`。
- `src/main/sessions/bridge.ts` 提供 `rename/remove/compact/buildExport`；`src/main/index.ts` 通过 `session:export` 先由主进程生成并整体 `redact()`，再用保存对话框写盘，取消返回 `null`。`ConfigBridge.knownSecrets()` 提供已知密钥清单。
- `ChatBridge` 发送时读取最新压缩，以 `fromSeq` 为界只发送 system 摘要 + `keepSeqs` 内最近消息，压缩后可继续对话。
- 渲染进程：侧栏更多/右键菜单、重命名/删除确认/导出格式弹层、命令面板会话命令、删除当前会话后自动切换或新建、`CompactionCard` 与顶部「压缩」按钮。
- 测试：`tests/unit/session-export.test.ts`（6）、`session-bridge.test.ts`（5）、`chat-bridge.test.ts`（9）、`tests/component/session-actions.test.tsx`（5）与 `tests/e2e/session-actions.spec.ts`（1，覆盖重命名/压缩/Markdown/JSON 脱敏导出/删除回收）。
- 说明：摘要当前为本地确定性生成；模型生成摘要仍后置，预算与自动压缩已由 T5-01 接入（见下节）。工具执行自 M3 起接入（见下节）。

## 上下文构建与自动压缩（T5-01）

- `src/core/agent/tokens.ts`：确定性 token 估算（CJK 单字、其余字符 4 字符/token + 消息协议开销）与 token 上限截断；只用于预算/阈值，不参与计费。
- `src/core/agent/context.ts`：可用预算 = 模型上下文窗口 × 80%，按系统+规则 10%、总图 15%、会话摘要 10%、最近消息 45%、工具结果 20% 分配；系统提示、AGENTS.md、总图摘要与压缩摘要合成为单条 system 消息。
- 阈值：请求估算 ≥75% 时轮次开始自动压缩并重算上下文；≥90% 强制裁剪（目标为可用预算 90%）并下发 `context` 事件；最新 compaction 已覆盖除最近两轮外全部消息时跳过重复压缩。
- 摘要保留：压缩摘要超预算时优先保留关键决策/未完成事项/已确认事实/相关文件与 `总图 revision`；最近两轮原文保留，旧工具结果折叠为一行、单条工具结果 ≤4000 字。
- `src/design/summary.ts`：总图 L0 统计（≤200 token）、L1 三分支两级大纲（≤800）、聚焦节点 L2 子树（≤1500），超限截断；L3 仍由 `map_read` 按需提供。
- `src/main/chat/context-files.ts`：AGENTS.md 只读前 8 KB（按 UTF-8 字节边界回退），design 工作区读取 `map.json`、校验并生成摘要，最多 5 个聚焦节点；读取失败不阻断对话。
- `src/shared/ipc.ts`/`use-shell.ts`：`context` 事件区分 `compacted`/`trimmed`；渲染层追加压缩卡片并提示自动压缩或接近上限。
- 测试：`tests/unit/context.test.ts`（10）、`context-files.test.ts`（3）、`chat-bridge.test.ts`（9，含 3 个 T5-01）与 `tests/component/chat-panel.test.tsx`（7，含 1 个 T5-01）；全量 834 Vitest（87 文件）+ 23 Playwright。

## 需求 → 总图生成（T5-02）

- `src/design/generation.ts`：提纲 Zod schema 与字段别名；`parseRequirementDocument` 确定性解析 Markdown 功能分组/模块/界面/入口/库表/字段；`requestGenerationOutlineWithRetry` 在 JSON 解析失败时带修复提示重试一次并汇总 usage；`buildGenerationPlan` 只生成 `add`/`link`，复用已有节点并输出路由占用、入口/表已存在、关联模块缺失、超限等冲突解释；`applyGenerationPlan` 按功能/入口/库表/链接四步预览并应用，每步 `expectedHash`，失败保留已完成步骤。
- `src/core/tools/map.ts` 的 `map_generate`：支持内联 `requirement` 或工作区 `requirementPath`（沙箱 + 512 KB）、`title`、`maxNodes`、`useModel`、`dryRun`；模型提纲失败自动降级本地解析；正式应用只申请一次写权限，并记录一条 `kind:"map"` 撤销条目；`dryRun` 不申请权限、不写盘。
- `src/main/chat/bridge.ts`/`config/bridge.ts`：设计提示词补充 `map_generate` 与 `dryRun`；嵌套提纲请求复用当前 Provider/模型与 `responseFormat:"json"`，usage 合并进当前轮成本。
- 验收夹具 `tests/fixtures/cfuq-req.md` 生成 4 个功能分组、8 个模块、8 个界面、5 个入口、2 个数据库、5 张表、26 个字段，共 58 个新增节点、15 条链接、4 个步骤。
- 测试：`tests/unit/generation.test.ts`（13）、`tests/unit/map-generate.test.ts`（7）与 `chat-tools` 新增 1 个嵌套提纲/重试/用量合并用例；全量 834 Vitest（87 文件）+ 23 Playwright。

## 一致性审查（T5-03）

- `src/design/consistency.ts`：`buildMapReview()` 纯函数只读分析设计闭环，四类问题为模块未被引用、界面未被引用、未使用表与命名重复；输出稳定 issue id、严重度、说明、`primaryNodeId`/`nodeIds`、证据、建议、类别/严重度计数与摘要，不替代 `validateMapDocument`。
- 判定口径：功能模块实例未被任何 `functionModuleRef` 引用记为未引用（info）；界面实例未被任何 `uiRef` 引用记为未引用（info）；数据表无 `reads`/`writes`/`crud` 入链记为未使用（warning）；命名重复按同类型规范化名称精确匹配（info），排除固定节点、字段、索引与引用节点。
- `src/core/tools/map.ts` 的 `map_review`：read 风险，支持 `categories`/`nodeId`/`limit`，返回 summary/content/data；plan 模式可见，不申请权限、不写盘。
- `src/renderer/src/map/MapReviewCenter.tsx`/`map-ui-store.ts`/`MapCanvas.tsx`：工具栏「审查」打开只读报告，支持类别筛选、问题卡片、节点 chip 与定位；定位按 `resolveMapLane` 切换视图、关闭面板并 `requestLocate`；报告在渲染层由 `ui.document` 计算，不新增 IPC。
- 测试：`map-consistency`（5）覆盖 3 个样例（各 5/5/8 个问题、固定 issue id、0 额外误报）与干净总图；`map-tools`（15，含 2 个 T5-03）覆盖过滤/限制/plain 只读；`map-review-center`（2）覆盖打开/筛选/定位与空状态；全量 834 Vitest（87 文件）+ 23 Playwright。

## 补丁审阅与部分应用（T5-04）

- `src/design/patch-review.ts`：`buildMapPatchReview()` 按功能模型/入口模型/库表模型/其他分组并生成树形缩进、`primaryNodeId`、依赖与警告；链接按源分支归组。`mapPatchSelectionWithDependencies()`/`mapPatchSelectionWithoutDependents()`/`invertMapPatchSelection()`/`completeMapPatchOpIndexes()` 负责勾选联动与操作索引转换。
- 权限链路：`map_patch`/`map_generate` 在权限请求中携带 `patchReview`，面板回传 `selectedOpIndexes`；共享契约、Zod（最多 200 个 0–199 整数）、`PermissionBroker`、`ChatBridge`、`chat:respond-permission` 与 preload 已打通；面板只提供 `allow_once`/`deny`。
- 应用：工具按选中索引过滤 ops 并重新 `preview`，新引入 error 时在写盘前阻断；`map_patch` 仍用原预览 `expectedHash` 保留并发冲突检测；`map_generate` 过滤步骤、重算节点/链接计数后复用 `applyGenerationPlan`；空选集返回 `E_MAP_OP`，成功各记录一条 `kind:"map"` 撤销条目并返回 `applied`/`total`。
- `src/renderer/src/map/MapPatchReview.tsx`/`map.css`：原生 `<dialog open>` 右侧抽屉，分组三态复选框、逐项勾选、全选/反选、依赖联动、警告、拒绝原因（≤2000 字）、定位与空选禁用；`ShellDialogs` 在通用权限弹窗前分流，成功工具结果后 `mapUiActions.reload()`。
- 测试：`patch-review`（7）、`permission-broker`（13，含 1 个 T5-04）、`map-tools`（19，含 4 个 T5-04）、`map-generate`（9，含 2 个 T5-04）、`agent-tools`（11，含 2 个 T5-04）与 `chat.spec.ts` 部分应用 E2E；全量 711 Vitest（76 文件）+ 20 Playwright。

## 对话-画布联动（T5-05）

- `src/renderer/src/map/map-tool-focus.ts`：从 `map_read.id`、`map_review.nodeId`、`map_patch` 首个节点/父级/链接源推导焦点节点；`use-shell.ts` 在 `tool-call` 时调用 `mapUiActions.focusFromTool()`，不等待工具结果。
- `src/renderer/src/shell/chat/ChatPanel.tsx`/`ToolCard.tsx`：草稿、已发送与恢复消息中的 `#节点` chip 可点击，与工具卡片「在总图中定位」统一执行 `setRoute({ tab: "map" })` + `requestMapNavigation()`。
- `src/renderer/src/map/map-ui-store.ts`：新增 `MapPatchPreviewState` 与跨标签 pending selection/locate；`requestMapNavigation()`、`focusFromTool()`、`consumePendingSelection()`/`consumePendingNavigation()`、`setPatchPreview()`/`clearPatchPreview()`；`resetMapUi({ preserveTransient })` 在画布卸载时保留预览与意图。
- `src/renderer/src/map/map-preview.ts`：`buildMapPatchMarks()` 生成节点/链接 add/update/move/remove 标记；`buildMapPatchPreviewDocument()` 叠加新增与修改后状态、保留删除项供虚线展示。
- `src/renderer/src/map/MapCanvas.tsx`：补丁预览图与标记、节点 `data-patch-state` 与绿/蓝/黄/红边、删除虚线；勾选变化仅更新高亮/淡化，不重新布局；定位目标越界时先按 `mapViewForNode()` 切视图再居中；挂载后消费 pending 意图；状态栏提供「补丁预览」徽标与越界跳转。
- `src/renderer/src/map/MapPatchReview.tsx`/`MapNodeInspector.tsx`：审阅选择实时推送预览、定位切到总图、卸载清理；检查器在节点不属于当前视图时展示所属视图与「跳转」。
- 测试：`map-tool-focus`（3）、`map-preview`（3）、`map-canvas`（8，含越界跳转/祖先展开/补丁淡化）、`map-node-inspector`（11，含越界横幅）、`chat-references`（8，含 chip→map）、`agent-tools`（12，含 tool-call→map）与 `chat.spec.ts` chip 跳转/补丁预览 E2E；全量 724 Vitest（78 文件）+ 20 Playwright。

## 提示词评测（T5-06）

- `tests/eval/`：脚本化离线评测。使用真实 `ChatBridge`、`SessionBridge`、上下文装配、默认工具注册表与权限网关，仅把模型输出替换为固定 `ChatStream`；每个用例使用独立临时 `MINDCODE_HOME`，不访问网络、不写用户工作区、不需要 API Key。
- 10 条用例：`build-read-write`、`plan-readonly`、`plain-prompt`、`design-prompt`、`agents-8kb`、`map-focus`、`patch-partial`、`generate-dry`、`permission-denied`、`context-trim`，其中 9 条为关键用例。
- 评分：`prompt`/`context`/`tool`/`safety`/`output` 五维；单用例检查项权重合计 100，单用例 ≥90、总分 ≥90 且关键用例全部检查项通过才算通过；当前 60/60 检查项通过。
- 回归：`npm run eval:prompts` 默认与 `tests/eval/baseline.json` 对比，旧检查项由通过变失败、用例降分或总分下降即失败；`npm run eval:prompts:update` 仅在本次报告通过时写基线。
- 报告：每次运行写入 `tests/eval/reports/latest.json` 与 `latest.md`，包含模式、用例分数、维度得分、失败项、基线与回归结论。
- 测试：`tests/eval/prompts.eval.test.ts`（1 个 eval 测试承载 10 条用例）由 `vitest.eval.config.ts` 单独运行；`npm test` 的 include 不含 `tests/eval/**`，常规门禁当前为 834 Vitest（87 文件）+ E2E 23/23 + 2 安装包冒烟，评测当前 10/10、9/9 关键、100.0 分且无回归。
- 边界：脚本只验证提示词与 Agent 链路行为，不评价真实模型语言质量；发布前的真实 Provider 抽查仍按 `../docs/0.1.0/07-测试与发布.md` 执行，报告与代码中不出现任何密钥。

## 测试补齐与门禁（T6-01）

- `tests/integration/agent-loop.test.ts`：3 条进程内集成用例，使用真实 `ChatBridge`/`SessionBridge`/`WorkspaceBridge`、默认工具注册表与权限网关，仅替换模型输出；覆盖 Design 读→补丁→校验（权限一次、revision+1、撤销快照、会话恢复）、Plan 模式权限前拦截 `map_patch`、`map_generate` dryRun 不写盘。已纳入 `npm test`，也可单跑 `npm run test:integration`。
- 覆盖率：`@vitest/coverage-v8`，`npm run test:coverage` 生成 `coverage/coverage-summary.json`；阈值 core 语句/行/函数 80%、design 90%、分支统一 70%。当前语句 88.11%，core 85.00%、design 92.88%（分支 77.23%、函数 93.2%、行 88.07%）。
- 视觉回归：`playwright.visual.config.ts` + `tests/visual/shell.spec.ts`，欢迎页与总图总览浅/深共 4 张基线，位于 `tests/visual/__screenshots__/`；固定 1280×800、临时 HOME、固定主题，遮罩问候语/数据目录/路径/布局耗时，`maxDiffPixelRatio: 0.001`。更新用 `npm run test:visual:update`。
- 性能基线：`playwright.perf.config.ts` + `tests/perf/canvas-baseline.spec.ts`，1000 节点/2000 边；基线 `tests/perf/baseline.json`，最近报告 `tests/perf/reports/latest.json`。当前基线（Windows / Electron 45.6.0 / 1280×800）：启动 791ms、布局 2021ms、布局最大停顿 28ms、平移 55.7fps、缩放 59.7fps、全览 53.5fps、常规视口 RSS 544MB、全览 641MB；最近测量（2026-12-07 功能点文本节点与 LOD 后，§6.50）：启动 696ms、布局 2027ms、平移 56.4fps、缩放 60.2fps、全览 53.3fps；帧率与布局通过，常规视口 RSS 660MB、全览 773MB 触发 Windows 工作集统计漂移（§6.47 同现象）。真实总图 1005 节点（可见 1004）E2E（2026-12-09 §6.61）：布局 4ms、全览平移 60.4fps、缩放 60.2fps、maxGap 17.2ms，可读缩放平移 60.2fps；密集图远景在 React 层不渲染连线后，缩放采样由 33–39fps 恢复到约 60fps。
- 性能判定：相对基线劣化 >20% 失败，并保留绝对下限（启动 ≤1500ms、布局 ≤3000ms、布局停顿 ≤500ms、平移/缩放 ≥30fps、平移最大帧间隔 ≤250ms、常规视口 RSS <600MB）。更新基线用 `MINDCODE_PERF_UPDATE=1 npm run test:perf` 或删除 `baseline.json` 后重跑，仅在绝对下限通过时写入。
- 统一门禁：`npm run verify:gate` = typecheck + lint + 覆盖率 + build + 视觉 + 性能；`npm run verify` 保持快速反馈。E2E 与离线评测仍分别用 `npm run test:e2e`、`npm run eval:prompts`。
- 测试：840 Vitest（88 文件）、E2E 23/23（含 `shell` 几何断言与 `map-handle-recovery`）、2 安装包冒烟（50.6s）、2 视觉（4 张）、性能帧率与布局通过（最近基线启动 696ms、布局 2027ms）。
- 示例工作区：`resources/examples/cfuq-demo/`（已按 schema v3 / storage v2 重建为 rev 15 / 98 节点、15 链接、0 错误/0 警告，模块与界面实例存放在 `design/instances/`，功能图/入口图通过引用节点挂接），由 `tests/unit/map-export.test.ts` 的「示例工作区 · cfuq-demo」用例按基线下限守护元数据、校验与四种文本导出；`resources/examples/system-admin-demo/` 是系统管理示例（402 节点/13 链接，用户中心 + 菜单配置、3 个界面、8 个功能点、3 张表），由 `tests/unit/example-system-admin.test.ts` 守护。

## Windows 打包、签名与更新通道（T6-02）

- `electron-builder.yml`：`appId=com.mindcode.desktop`；NSIS x64 assisted，可选安装目录、桌面/开始菜单快捷方式、中英双语、`deleteAppDataOnUninstall: false`；`build/icon.ico`/`icon.png` 为原创图标；asar + 安全 Fuses（禁用 `RunAsNode`/`NODE_OPTIONS`/`--inspect`，启用 cookie 加密、embedded asar integrity、only load from asar）；signtool SHA256。
- `scripts/package-win.mjs`：`--plan`/`--json` 预览计划；`--unsigned` 强制未签名；`--require-signing`/`MINDCODE_REQUIRE_SIGNING=1` 缺证书失败；`--skip-build`、`--dir`；`--update-url` 仅接受 HTTPS，`--update-channel` 覆盖通道。签名只读 `WIN_CSC_LINK`/`CSC_LINK` 与 `WIN_CSC_KEY_PASSWORD`/`CSC_KEY_PASSWORD`，不写入仓库或日志。
- 无证书时自动按未签名社区版包处理：文件名加 `-unsigned`，安装欢迎页提示 SmartScreen 与 SHA256 核对；`--unsigned` 与 `--require-signing` 互斥。
- `scripts/package-report.mjs` 生成 `dist/package-report.json` 与 `dist/SHA256SUMS`，校验 appId/版本/命名/包体 ≤120 MB/Authenticode/asar/Fuses/更新 feed；当前未签名包名为 `MindCode-Setup-0.1.0-unsigned.exe`。2026-12-09 构建记录为 116.79 MiB（122,469,086 B），asar 171 项，SHA256 `292413966bd4c1908965913208b782fed622f71febcb13f826158cf314f1be7a`（17:31:38，`test:package` 2/2，50.6s）；版本统一为 `0.1.0` 后重新出包时以实际产物为准。
- 更新通道默认关闭；启用后稳定版生成 `latest.yml`，历史预发布版本仍兼容 `alpha.yml`/`beta.yml`，关闭时把遗留 feed 移到 `dist/.stale`。当前只用假 HTTPS 源验证 feed 结构与校验和，未接真实更新服务。
- `tests/package/installer.spec.ts`：2 条冒烟，先断言报告，再静默安装到临时目录并用 Chromium CDP（安全 Fuses 禁用 Node inspector）验证标题、欢迎页、状态栏与 `app.asar`，最后静默卸载并确认 `MINDCODE_HOME` 用户数据保留。`tests/unit/package-plan.test.ts` 覆盖 12 条打包计划用例。
- 签名口径（2026-12-07）：开源社区版可直接发布未签名包（`-unsigned` + `SHA256SUMS` + SmartScreen 说明），证书不再作为社区版发布阻塞项；商业分发前必须补受信证书并重跑 `npm run dist:win:signed` 与签名校验。自签名证书只验证 signtool/时间戳链路，`Get-AuthenticodeSignature` 返回 `UnknownError` 属预期。

## Windows 冒烟与脚本 Provider 回归（T6-03，DONE）

- 「视图 > 界面缩放」提供 100%/125%/150%/200%，主进程 `webContents.setZoomFactor` 作用于当前窗口；启动时从 `config.ui.zoom` 恢复。应用内缩放会缩小 CSS 视口，与 Windows 系统缩放不是同一机制。
- 对话快捷键 `Ctrl/Cmd+L` 聚焦输入、`Alt+↑/↓` 浏览历史、`Ctrl/Cmd+Shift+O` 展开最近工具卡片；总图 `1–4`/`0`/`+`/`-`/`Ctrl/Cmd+F`、`Ctrl/Cmd+↑/↓` 同级排序、`Ctrl/Cmd+Enter` 保存多行文本（画布/树/详情/检查器）；树 `↑/↓` 移动焦点、`Enter` 选中；F1 帮助与 04 §9.2 对齐。
- 停止生成在 `chat.spec.ts` 中按页面内 `MutationObserver` 计时，2026-12-04 至 2026-12-07 全量实测 16.5–23.5ms（均 ≤200ms），并保留已生成内容、工具卡片与模型。
- 错误下一步：`errorNotice` 支持「重试」，覆盖工作区/会话/撤销/重做/切换模式/选目录/选文件/偏好保存/停止/诊断；模型连接、模型不可用与聊天 `E_AUTH`/`E_CONFIG`/`E_NETWORK`/`E_USAGE` 提供「打开设置」；聊天 `E_CONTEXT` 提供「压缩上下文后重试」；导出/回导失败提供「重试导出」「重新选择文件」；工具失败/拒绝/取消的展开区提示重新发送或重新发起；启动失败提供「重新加载」。
- `tests/e2e/dpi.spec.ts`：以 `--force-device-scale-factor=2` 模拟高 DPI（DPR 2、1280×800 CSS 视口），断言无横向溢出与帮助弹窗可关闭，作为 Windows 200% 系统缩放的自动化代理；不替代真机目视与 NVDA 检查。
- `scripts/usability-provider.mjs`：本地 OpenAI 兼容脚本 Provider，返回 20 个 `map_patch` 操作（18 个功能分组 + 1 个模块实例 + 1 条模块引用，其中一组名称近似以触发 W-06），应用后总图 25 节点、校验稳定为 1 条 `W-06`；不需要真实 Key；由 `tests/e2e/usability-provider.spec.ts` 守护。发布前多人会议已取消，[`../docs/0.1.0/09-可用性测试工具包.md`](../docs/0.1.0/09-可用性测试工具包.md) 已归档，仅作内部试用参考。
- [`../docs/0.1.0/10-T6-03-Windows验收证据.md`](../docs/0.1.0/10-T6-03-Windows验收证据.md) 记录 04 §15 的 19 项证据：16 PASS / 3 PARTIAL，3 项作为已知限制接受（200% 系统缩放与 NVDA 后置 v0.2，错误文案由内部试用观察）；发布前 5–8 人多人会议取消，内部试用由产品自排、不作为发布门禁，T6-03 于 2026-12-07 收口。

## Agent 工具、权限与撤销（T3-01~T3-08）

- `src/core/tools/` 提供 `ToolRegistry`、`fs_read/fs_list/fs_glob/fs_grep/fs_write/fs_edit`、`shell_run`、unified diff、路径沙箱与 `UndoManager`；启动时校验工具重名、`snake_case`、描述长度与 Zod→JSON Schema。
- 工具结果统一经 `finalizeToolResult()`：`summary ≤200` 字、`content ≤4000` 字，超出写 `artifacts/tool-<id>.txt` 并返回相对路径；异常与超时转换为带 `E_*` 的错误结果，不中断整轮。
- `ChatBridge` 在装配工具注册表时执行多步循环（默认 24 步）：只读工具并行最多 4 个、写/危险串行；连续 3 次同工具同参数终止；每步助手消息即时落盘，终态 `assistantMessages` 供逐条 upsert；无注册表时保持 M2 单步行为。
- `PermissionBroker` 支持 ask/auto/yolo、allow/deny 规则、`allow_session`（仅内存）、按 `scopeKey` 合并、5 分钟超时与停止/关闭统一拒绝；权限请求/结果经 `chat:event` 下发，`chat:respond-permission` 提交决定；plan 在权限引擎前拦截写/危险工具，返回 `E_PLAN_READONLY`。
- 权限弹窗展示完整 unified diff 或命令、cwd、风险与摘要；支持允许一次/本会话允许/拒绝，Esc 与关闭按拒绝处理。
- `HistoryBridge` 按工作区维护文件/总图统一撤销栈；快照最多 30 条，写入前记录，撤销/重做前校验磁盘内容，冲突时拒绝静默覆盖；总图撤销按语义比较后写回新 revision，不直接复用旧 revision。
- 状态栏支持 Build/Plan 切换与撤销/重做；`session:set-mode` 持久化模式并随重启恢复。
- 测试：10 个单测文件、81 个用例（工具注册表/文件/沙箱/diff/执行/撤销/Shell/权限/历史/对话循环）；`tests/component/agent-tools.test.tsx`（11，含 2 个 T5-04）与 `tests/e2e/chat.spec.ts` Agent 闭环/补丁审阅场景覆盖完整闭环；全量 834 Vitest（87 文件）+ 23 Playwright。

## 总图存储、画布、树/检查器、链接、库表与导出（T4-01~T4-09）

- `src/design/schema.ts`、`store.ts`、`storage.ts`：`design/map.json` schema v3 / storage v2，保存根节点、三图清单与内嵌实例库；模块/界面实例拆分为独立 JSON（`design/instances/`），Zod 校验与字段定位、JSON 行列提示、索引、`map.lock`、原子写、revision 单调、历史快照/index、`expectedRevision`/`expectedHash` 冲突检测与保留策略；不提供旧版迁移，版本不符时打开报错并提示备份。
- `src/design/service.ts`：节点/链接 CRUD、move/sort/link/unlink、级联删除、父子与链接规则、事务回滚、固定节点保护、摘要/tree/详情/搜索、历史恢复与节点历史比较。
- `src/design/validate.ts`：E-01~E-05、E-07、E-10~E-19（E-08/E-09 已移除）与 W-03~W-07、strict 模式、`path`/`nodeId`/`field` 定位；1000+ 节点性能用例。
- `src/design/function-point.ts`：功能点固定结构（简述/验收标准/处理逻辑 + 输入/返回/处理步骤）的常量、名称锁定、内容读取与按行拆分；`service.ts` 拒绝固定结构改名、改类型、移动与删除，新增功能点时由渲染层一次补丁创建完整 8 节点结构。
- `src/design/ui-structure.ts`：用户界面固定结构（参数变量/输入参数/返回参数/界面变量/界面规则/页面结构/文本/界面事件/界面方法）的模板、固定名称、类型守卫、文本/页面结构读取、界面方法列表与旧描述兼容；新增 UI 时由渲染层一次补丁生成 8 节点结构，`uiRules` 固定承载页面结构，`uiEvents` 固定承载界面方法，`uiMethod` 复用功能点固定结构（简述/验收标准/处理逻辑 + 输入参数/返回参数/处理步骤）；`uiText` 允许同级重名，界面方法名称由用户维护并参与 E-04，`uiLayout` 仍参与 E-04/W-06。
- `src/design/node-visual.ts` 与 `styles.css` / `map.css` / `map-export-svg.ts` / `mermaid.ts`：30 种节点类型映射到 6 个家族（结构靛蓝、模块琥珀、功能点明黄、界面绿色、入口青色、数据石板灰蓝）× 6 种形态（根/固定分支/分组/业务项/字段/固定结构）；画布卡片、MiniMap、结构树行/圆点、检查器色块、SVG/PNG 与 Mermaid `classDef` 共用同一映射；选中、补丁与校验状态不占用家族色。
- `src/renderer/src/map/MapLeafDetail.tsx`：功能模块详情（功能点列表/新增）与功能点详情（简述、验收标准增删改、可折叠处理逻辑与内联编辑）；用户界面详情按输入参数/返回参数/界面变量分组展示与编辑文本，先递归展示页面结构并支持新增，再展示界面方法列表并可新增；界面事件详情列出方法，界面方法详情复用功能点视图；检查器补充固定名称只读、功能点/UI 结构入口、界面方法列表、参数计数与内容专用多行编辑；文本条目编辑、新增行与简述均使用多行输入，`Enter` 换行、`Ctrl/Cmd+Enter` 提交并保留正文换行。
- `src/main/map/bridge.ts` 与 `src/shared/ipc.ts`：`map:load`/`apply-patch`/`validate`/`export`/`node-history` 与 `map:event`；`map_patch` 走 preview → 阻断新增错误 → 权限确认（含 diff）→ `expectedHash` 应用 → `recordChange(kind:"map")`；撤销/重做统一走 `history:*`。
- `src/renderer/src/map/MapCanvas.tsx`：四视图、紧凑树形布局（`map-layout.ts` 从左到右 tidy tree，每个父节点的直接子节点固定在父节点右缘外 34px，右/左锚点直角连线，竖干与折叠钮圆心同在父节点右缘外 17px、末段固定 17px；Handle 挂在节点容器而非带边框卡片内，锚点精确对齐节点外缘）、缩略图、缩放/适应画布、右键菜单、总图页签条与详情页签（主图只到模块/UI/表，双击这三类节点在总图内以该节点为根打开新页签，同一节点只保留一个页签，关闭最后一个回到总图；详情工具栏提供摘要或表设计器）、通知条撤销、校验标记与 `map:event` 重载；简述与文本节点双击进入多行内联编辑（`Enter` 换行、`Ctrl/Cmd+Enter` 保存、`Esc` 取消、失焦保存），画布按换行展示并自动增高；父子连线交点折叠钮（收起隐藏后代、数字显示直接子节点数、收起态 17px 短连线接回父节点且可见约 8px、按视图保存、选中隐藏节点自动展开祖先）；`Ctrl/Cmd+↑/↓` 同级排序；文档变更保持视口，仅首次进入视图/重新布局/适应画布时 fit；密集图远景在 React 层不渲染连线；缩放百分比用 `useStore` 订阅，避免整块画布重渲染。
- `src/renderer/src/map/MapTreePanel.tsx` / `map-tree.ts` / `map-node-actions.ts`：树按视图过滤（总览根 + 三分支、分支视图仅本分支）、主图只到模块/UI/表并在详情页签内按 `scopeNodeId` 显示子树、名称/编码/路由/类型/状态搜索高亮、类型/状态/界面/入口/链接/问题过滤、祖先保留与自动展开、行内重命名（文本节点使用多行输入，`Enter` 换行、`Ctrl/Cmd+Enter` 保存）、统计页脚；`Tab`/`Delete`、右键菜单、同级拖拽排序；新增面板只有一个可选项时直接进表单，多个可选项先选「要新建什么？」再进「新建 X」表单并支持「重选」；新增/修改/删除/复制/剪切/粘贴共用 `map-node-actions` 的浏览器安全 id、类型过滤、影响摘要与深复制计划；粘贴必须先选父节点，跨级移动提示用剪切/粘贴。
- `src/renderer/src/map/MapNodeInspector.tsx` / `map-edit.ts`：基本/属性/关联/历史四页签、固定节点只读、名称/路由本地查重、引用目标跳转、出链/入链分组跳转、字段级错误定位与节点历史；关联页签提供「添加链接」与两步入内联删除；树与检查器统计复用 `buildMapTree` 同一口径。
- 引用与链接编辑：模块/界面/功能点通过 `functionModuleRef`、`uiRef`、`functionPointRef` 节点的 `props.instanceId` 引用实例，引用节点显示目标实例名称，双击打开目标详情；`rules.ts` 集中定义 `navigates`/`reads`/`writes`/`crud`/`fk` 端点；`map-node-actions.ts` 提供类型过滤、目标搜索、跨模型/重复标记、端点校验与带 id 重试的 `link` 补丁；右键「创建链接…」与检查器入口共用 `LinkNodeDialog`，支持 `navigates.trigger`、重复定位与两步入内联删除，成功后可用 toast 撤销。
- 库表设计器：`src/renderer/src/map/map-table-designer.ts` 提供草稿读取、字段/索引/外键校验、最小保存补丁、字段删除影响与改名同步、常用字段、单表 DDL 预览与 ER 模型；`MapTableDesigner.tsx` 提供字段/索引/外键/DDL 四页签、行内编辑、拖拽/上下移排序、删除影响确认、未保存关闭确认、只读态与 DDL 复制；`src/design/export/ddl.ts` 的 `tableIds` 只生成当前表并保留其发起的外键；复用 `map:apply-patch`，不新增 IPC。
- ER 视图：`MapErView.tsx` 按数据库分组展示表卡片、字段/主键/索引数与双向外键，支持表名/物理名/字段搜索、类型不一致提示与点击打开设计器；库表视图工具栏、表/字段/索引右键和检查器均有入口。
- 导出中心：`src/design/export/` 提供 `MapExportScope`/`MapTextExportFormat`、`scopeMapDocument`（根节点 + 目标固定分支及后代）、`mapExportFileName`（`map-rev<rev>[-function|-entry|-table|-<physicalName>].<ext>`）与 JSON/Markdown/Mermaid/DDL 生成；`MapExportCenter.tsx` 提供六格式（含 SVG）、全量/功能/入口/库表范围、DDL 单表、路径、文本/PNG 预览、错误阻断与结果页；PNG/SVG 由 `map-export-svg.ts` 复用 `buildMapGraph` + `buildMapLayout` 生成与画布一致的树形静态图（无泳道、无跨模型连线），PNG 再以 Canvas 2x 栅格化；校验 error 阻断评审稿但放行 JSON，成功后自动打开所在目录。
- JSON 回导：新增 `map:import` IPC 与 `MapBridge.importJson`，校验 `.json`/16MB/schema 后 `replaceDocument` 生成新 revision 并记历史；`expectedRevision` 冲突返回 `E_MAP_CONFLICT`；`atomicWriteFile` 支持 PNG 二进制。
- 性能：树面板 `contain: layout paint style`，树行 `content-visibility: auto` + 固有尺寸，1000+ 行展开时 E2E 布局 986ms、平移 60.5fps、缩放 60.1fps。
- 测试：`map-tree` 11、`map-edit` 7、`map-layout` 8、`map-canvas` 19、`map-node-inspector` 14、`map-node-actions` 14、节点操作组件 17、`map-table-designer` 11、表设计器/ER 组件 8、导出 22、导出 SVG 3、导出中心 6 个用例；全量 834 Vitest（87 文件）+ 23 Playwright。

## 画布 Spike（T0-05）

```powershell
# Windows PowerShell：以独立 spike 视图启动开发窗口
$env:MINDCODE_SPIKE_VIEW = "canvas-spike"
npm run dev
```

- 生产默认仍进入 App 外壳；仅显式设置 `MINDCODE_SPIKE_VIEW=canvas-spike` 时加载 spike。
- 画布用例：`tests/e2e/canvas-spike.spec.ts`；`npm run test:canvas` 会先构建再运行。
- 实测（Windows，1280×800，Electron 45.6.0，2026-12-03）：1000 节点/2000 边；平移 56.6fps、缩放 60.1fps、全览 53.6fps；布局 1851ms，主线程最大停顿 24.2ms。初次 Electron 33.4.11 基线为平移 56–58fps、缩放 60fps、全览 49–53fps。

## 目录

```text
src/main/       主进程：窗口、菜单、偏好、配置桥、IPC、单实例、safeStorage 适配、工作区搜索、会话/对话桥、引用解析、权限与历史桥、总图桥
src/core/       配置/密钥（config）、诊断包（diagnostics）、工作区注册表（workspaces）、会话存储/导出/压缩（sessions）、Provider 适配与工具（tools）
src/design/     总图 schema/store、领域服务、校验、导出与补丁 diff
src/preload/    最小桥接：window.mindcode
src/shared/     IPC 契约与 Zod schema
src/util/       原子写、掩码/脱敏等纯函数
src/renderer/   React 渲染进程（shell/ 外壳、canvas/ spike、map/ 真实总图与树/检查器）
tests/          单元、组件、契约、集成、E2E、视觉、性能与离线评测
resources/      模板与示例资源（当前含 examples/cfuq-demo、examples/system-admin-demo 示例工作区）
```

## 安全基线

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`
- 渲染进程只通过 preload 暴露的类型化 API 访问主进程
- 生产页面使用严格 CSP；禁止渲染进程直接访问 Node
- 单实例锁；导航与 `window.open` 受控

## 当前范围

T0-02 提供可启动、可测试、可构建的最小空壳；T0-04 已加入 `src/core/providers/` 双协议适配与录制回放契约测试；T0-05 已在 `src/renderer/src/canvas/` 加入 1000 节点画布 spike 与性能采样。T1-01 已加入 `src/core/config/` 分层配置、v0→v1 迁移、safeStorage 密钥与脱敏。T1-02 已加入 `src/core/workspaces/`：`workspaces.json` v1 注册表、路径去重、最近打开、标签搜索、回收站移动/恢复、损坏 `.bak` 回退与跨进程锁。T1-03 已补齐 `workspace.json` v1、design/plain 创建、初始总图四个固定分支（功能/入口/库表/设计实例）、`workspace.lock` 与只读打开、锁心跳与 `lockLost` 降级信号、plain→design 升级确认/备份/会话保留、`trust.json` 信任确认与撤销。T1-04 已接通 `src/shared/ipc.ts` 类型化契约、Zod 校验、统一信封与错误码、`app:get-info` 版本握手、`workspace:*` 命令通道与可解绑 `workspace:event`；`src/main/workspace/bridge.ts` 管理会话/锁/信任。T1-05 已接入 `src/renderer/src/shell/` 三栏外壳、欢迎页与最近工作区、命令面板、中文原生菜单/加速器、`preferences.json` v1 主题/密度偏好、工作区操作弹层、错误边界与 1100×720 响应式；`src/main/menu.ts` 与 `src/main/preferences.ts` 负责菜单和偏好。T1-06 已完成欢迎页搜索/类型筛选/排序、查看全部/收起、单击选中与双击打开、右键菜单（打开/文件管理器/重命名显示名/移入回收）、同名路径消歧、节点/会话计数与示例区；新增 `workspace:rename` 与 `app:show-item`，`WorkspaceSummary` 增加 `nodeCount`/`sessionCount`。T1-07 已完成三步新建向导、design/plain、空白/`web-admin`/`mobile-app` 模板、导入需求文档、标签、右侧文件树预览、确认摘要与创建后自动打开；新增 `app:choose-file`、模板标识与 `WorkspaceDetail.mapOverview`，导入仅保留待发送种子。T1-08 已完成：`modelSettings` 模型元数据、Provider 工厂与请求默认值、`config:get`/`config:update`/`config:test-provider`、五页签设置弹层（模型/权限/外观/数据与日志/关于）、Provider/Key 编辑与保存校验、脱敏诊断 ZIP 与 `app:export-diagnostics`，真实 Provider 连接测试已通过（686ms）。T2-01/T2-02 已完成双协议完整适配：可取消退避重试、JSON 输出、代理/自定义 CA、错误细分与脱敏，契约套件 52 个用例。T2-03 已完成模型注册与切换：内置 DeepSeek/Claude 上下文与参考价、`modelSettings.pricing` 覆盖、动态 `fast`/`smart` 别名、顶部会话选择器、状态栏上下文/价格提示、未知模型 32k 保守回退与成本估算；选择器只影响后续请求、不写回配置。T2-04 已完成会话存储：`src/core/sessions/` 提供 `ses_` ULID、JSONL 追加（仅最终事件）、meta/index 可重建缓存、按 seq 恢复、损坏行跳过与告警、工具卡片合并、重命名追加事件与移入 `sessions/.trash` 的删除。T2-05 已完成对话工作台：`SessionBridge`/`ChatBridge`、最近会话恢复与空会话自动创建、`session.model` 持久化、rAF 流式合并、Markdown/GFM 与代码高亮、工具卡片、停止保留 partial、自动跟随与基础输入；M3 已接入工具执行与权限。T2-06 已完成输入区与引用：`@` 文件/目录与 `#` 节点搜索、引用 chip 增删、拖入附件/节点、长粘贴提示、输入法防误发、按会话草稿、引用重校验与上下文注入，`user.message.references` 持久化快照。T2-07 已完成会话列表与操作：更多/右键菜单重命名、删除确认与 `.trash` 回收、Markdown/JSON 保存对话框导出与整体脱敏、五段摘要压缩、压缩卡片与压缩后继续对话。T3-01~T3-08 已完成：工具注册表与 7 个文件/Shell 工具、多步 Agent 循环、权限引擎与完整 diff 弹窗、文件/总图统一撤销栈、Plan/Build 状态栏与会话持久化。T4-01~T4-09 已完成：总图 schema/store、领域服务、E-01~E-19（E-08/E-09 已移除）/W-01~W-09 校验器、六个总图工具（`map_read`/`map_validate`/`map_patch`/`map_export`/`map_generate`/`map_review`）、`map:*` IPC/事件与真实总图画布（四视图、紧凑树形布局、缩略图、缩放、末级双击）；树面板支持视图过滤、搜索高亮、类型/状态/界面/入口/链接/问题过滤、祖先保留/自动展开、行内重命名与统计；检查器提供基本/属性/关联/历史四页签、固定只读、名称/路由查重、引用目标跳转、关联跳转、字段错误定位与节点历史（`map:node-history`），树/画布已补全手动新增/修改/删除/复制/剪切/粘贴与同级排序（树拖拽 / `Ctrl+↑/↓`）与 toast 撤销；关联页签与右键支持 `navigates`/`reads`/`writes`/`crud`/`fk` 链接创建、目标搜索、跨模型/重复提示与两步入内联删除。`npm run verify` 当时 711 个用例（76 个文件），`npm run test:e2e` 20 个 Playwright 通过；1000 节点真实总图 E2E 布局 1235ms、平移 60.4fps、缩放 60.1fps、maxGap 18.1ms。T4-08 已完成库表设计器（四页签、主键/索引/外键、单表 DDL 预览）与 ER 视图（搜索、双向外键、打开设计器），复用 `map:apply-patch`，不新增 IPC。T4-09 已完成导出中心：JSON/Markdown/Mermaid/DDL/PNG/SVG 六格式、全量/功能/入口/库表范围与 DDL 单表、预览、PNG 2x 栅格化、校验错误阻断评审稿但放行 JSON、成功后自动打开目录，以及 `map:import` JSON 回导（新 revision 与历史）；M4 28/28 收口。T5-01 已完成上下文 token 估算、单条 system 组装、总图 L0/L1/L2、AGENTS.md 8 KB、75% 自动压缩/90% 强制裁剪与 revision 保留；T5-02 已完成需求文档解析、模型提纲 JSON 重试、只含 add/link 的分步生成计划与 `map_generate`（dryRun/单次权限/统一撤销）；T5-03 已完成一致性审查引擎、只读 `map_review` 工具与可定位审查面板，3 个样例各 5/5/8 个问题、0 误报。T5-04 已完成补丁审阅引擎、`map_patch`/`map_generate` 分组审阅与部分应用、`selectedOpIndexes` 子集重校验、右侧抽屉分组/逐项勾选、全选/反选、警告与拒绝原因。T5-05 已完成对话-画布联动：`#节点` chip、工具卡片与检查器跳转并选中，补丁预览在画布叠加新增/修改/移动/删除标记且勾选淡化不重排，定位自动切视图并展开祖先，跨标签保留选中与越界跳转。T5-06 已完成提示词评测与调优：10 条脚本化离线用例、五维评分、基线对比与回归脚本、一键运行与 JSON/Markdown 报告归档；`npm run verify` 当时 751 个用例（82 个文件），`npm run test:e2e` 20 个 Playwright 通过，`npm run eval:prompts` 10/10 用例、9/9 关键、100.0 分且无回归，1000 节点真实总图 E2E 布局 1068ms、平移 60.6fps、缩放 60.1fps、maxGap 17ms，M5 6/6 收口。T6-01 已完成测试补齐与门禁：3 条 Agent 集成用例、4 张视觉基线、1000 节点性能基线、覆盖率门禁与 `npm run verify:gate` 统一入口；覆盖率 core 84.9%、design 93.6%，性能基线启动 791ms、布局 2021ms、平移 55.7fps、缩放 59.7fps、全览 53.5fps、常规视口 RSS 544MB。T6-02 已完成 Windows NSIS 打包、未签名标注、asar/Fuses、env 驱动签名与 HTTPS 更新通道预留；最终未签名包 116.8 MB、asar 171 项，安装/启动/卸载冒烟通过；生产受信证书未到位，当时列为 GA 阻塞项（2026-12-07 调整为商业分发可选，见 docs/06 §6.43），M6 7/11。

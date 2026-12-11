# 10 T6-03 Windows 验收证据

> 状态：**DONE（2026-12-07 收口）**。Windows 自动化/脚本化冒烟已建立，04 §15 为 16 PASS / 3 PARTIAL；3 项 PARTIAL 作为已知限制接受。
> 发布前 5–8 人多人会议已取消，改由产品自行组织内部人员试用，不作为 T6-03/GA 门禁；Windows 200% 系统缩放与 NVDA 后置 v0.2，错误文案由内部试用观察。
> 本表不得把“自动化覆盖”写成“真人验收通过”；已知限制与后置项必须显式标注。
> 平台：Windows 10/11 x64（Windows 10.0.26300）；构建：Electron 45.6.0。
> 发布口径变更（2026-12-07）：本文件形成时的“GA 阻塞/受信证书”表述按商业分发理解。v0.1.0 已定位为个人工具 + 开源社区版，可发布未签名包（`-unsigned` + SHA256）；代码签名证书改为商业分发可选，不阻塞社区版发布。见 06 §6.43 与 07 §15。
> 本文件是 T6-03 收口时点的验收证据；后续功能点文本节点、画布 LOD 与安装包重建的测试/性能数据见 06 §6.50。

## 1. 状态口径

| 状态 | 含义 |
| --- | --- |
| `PASS` | 有可复跑的自动化或安装包证据，且当前构建通过 |
| `PARTIAL` | 主路径有自动化覆盖，但仍有已知限制；本轮接受并后置或由内部试用观察 |
| `PENDING` | 依赖外部参与者或未执行的手工检查（本轮无） |
| `DEFERRED` | 明确后置到 v0.2 或 macOS/Linux |

环境限制（2026-12-04）：当前验收机为 1920×1080 @100%，未安装 NVDA。为避免改变用户系统设置，本轮未切换真实 200% 系统缩放，也未安装外部屏幕阅读器；这两项作为已知限制后置到 v0.2。`dpi.spec.ts` 仅作为高 DPI 渲染代理，不替代真实系统缩放。

## 2. 04 §15 逐项证据

| # | 验收项 | 状态 | 证据与缺口 |
| --- | --- | --- | --- |
| 1 | 1280×800 / 1100×720 无溢出，核心操作可用 | `PARTIAL` | `tests/e2e/shell.spec.ts` 外壳用例在 1280×800、1100×720 断言无横向溢出；信任/升级弹窗用例在 1100×720 检查。已知限制：真实 Windows 200% 系统缩放下的设置、权限弹窗与总图检查器未人工复验，后置 v0.2；接受 `dpi.spec.ts` 高 DPI 代理证据。 |
| 2 | 仅鼠标完成建工作区→对话→补丁→应用→校验→导出 | `PASS` | `tests/e2e/chat.spec.ts` 总图补丁审阅用例扩展为应用后校验并导出 Mermaid；`shell.spec.ts` 覆盖鼠标新建 design 工作区；`map-export.spec.ts` 覆盖导出中心五格式与错误阻断。 |
| 3 | 首次启动可配置模型并测试连接；跳过配置有引导 | `PASS` | `tests/component/shell.test.tsx` 展示模型元数据并测试连接、保存配置；`tests/component/chat-panel.test.tsx` 未配置模型时显示「请先在设置中配置模型」并禁用发送；`shell.spec.ts` 验证 `config.json` 读写。 |
| 4 | 流式正常；停止 200ms 内生效并保留内容 | `PASS` | `chat.spec.ts` 在页面内用 `MutationObserver` 计时「点击停止 → 已停止可见」，2026-12-04 至 2026-12-07 全量 E2E 实测 **16.5–23.5ms**（单跑 17.1ms，均 ≤200ms），并断言保留 `partial` 内容、工具卡片与模型；`chat-panel.test.tsx` 断言 `chat.stop` 与「已停止」。 |
| 5 | 工具卡片五态清晰、可展开与打开产物 | `PASS` | `tests/component/agent-tools.test.tsx` 覆盖等待、成功、失败、拒绝、取消与结果详情；`chat-panel.test.tsx` 覆盖工具卡片展开；E2E 覆盖 `fs_read`/`map_patch` 工具卡片。 |
| 6 | 总图总览三分支；1000 节点平移/缩放可接受 | `PASS` | `tests/e2e/map-canvas.spec.ts` 1000 节点真实总图断言三泳道、布局与 ≥45fps；`tests/perf/canvas-baseline.spec.ts` 独立性能基线；`map-canvas.test.tsx` 覆盖四视图与三泳道。 |
| 7 | 树/画布/检查器选中同步；搜索展开祖先 | `PASS` | `map-canvas.test.tsx` 覆盖选中保留、深层节点自动展开祖先；`map-node-inspector.test.tsx` 覆盖检查器定位与统计；`map-tree` 单测覆盖搜索与祖先展开。 |
| 8 | 新增/编辑/移动/删除/链接受父子规则约束 | `PASS` | `map-node-actions.test.tsx` 覆盖新增、删除二次确认、复制、移动、排序、链接与重复拦截；`tests/unit/map-validate.test.ts` 覆盖 E-03 等规则。 |
| 9 | UI 挂载、入口默认唯一、库表/主键/外键/DDL | `PASS` | `map-node-inspector.test.tsx` 覆盖默认入口双补丁与入口属性；`map-table-designer.test.tsx` 覆盖字段/索引/外键、DDL 预览与保存；`tests/unit/map-table-designer.test.ts` 覆盖最小补丁与改名联动。 |
| 10 | 校验问题可定位；错误阻断评审稿、警告不阻断 | `PASS` | `map-review-center.test.tsx` 覆盖类别过滤与节点定位；`map-export-center.test.tsx` 覆盖校验错误阻断评审稿但 JSON 备份可导出；`map-export.spec.ts` 覆盖 E-08 阻断。 |
| 11 | 补丁先审阅；逐项/部分应用/拒绝；应用后可撤销 | `PASS` | `agent-tools.test.tsx` 覆盖分组、依赖联动、全选/反选、拒绝原因；`chat.spec.ts` 覆盖部分应用落盘；`map-node-actions.test.tsx` 覆盖 toast 撤销。 |
| 12 | 写入/命令先确认；一次/本会话/拒绝；Plan 拦截 | `PASS` | `agent-tools.test.tsx` 覆盖 `allow_once`、`allow_session`、Esc/关闭拒绝；`chat.spec.ts` Agent 闭环覆盖 diff 确认、撤销/重做与 Plan 只读拦截。 |
| 13 | 会话恢复/重命名/删除回收/压缩/导出 | `PASS` | `session-actions.spec.ts` 覆盖重命名、压缩、Markdown/JSON 脱敏导出与删除回收；`chat.spec.ts` 重启后消息、工具卡片、模型恢复；`tests/unit/sessions.test.ts` 覆盖 500 条消息恢复。 |
| 14 | 浅/深主题、125%/150%/200% 缩放、键盘、屏幕阅读器 | `PARTIAL` | `shell.spec.ts` 覆盖主题切换与「视图 > 界面缩放」125%/150%/200%/100%，并确认应用内 200% 缩放下帮助弹窗主按钮仍可见；`map-canvas.test.tsx` 覆盖 1–4/0/+/-/Ctrl+F 与树 ↑/↓/Enter。新增 `dpi.spec.ts`：以 `--force-device-scale-factor=2` 模拟高 DPI（DPR 2、1280×800 CSS 视口）并断言无溢出与帮助弹窗可关闭，作为 Windows 200% 系统缩放（2560×1600 物理屏）的自动化代理。已知限制：本机当前 100% 缩放且未安装 NVDA；真实系统缩放与屏幕阅读器朗读后置 v0.2，不作为 GA 门禁。 |
| 15 | 错误包含原因与下一步；界面/导出不出现 API Key | `PARTIAL` | 已补可点击「下一步」：工作区/会话/撤销/重做/模式/选目录/选文件/停止/诊断等失败提供「重试」；模型连接、模型不可用与聊天 `E_AUTH`/`E_CONFIG`/`E_NETWORK`/`E_USAGE` 提供「打开设置」；聊天 `E_CONTEXT` 提供「压缩上下文后重试」；导出/回导失败提供「重试导出」「重新选择文件」；启动失败提供「重新加载」。逐项矩阵见 §4.1。工具卡片展开区新增下一步提示：失败「可再次发送让模型重试」、拒绝「请重新发起操作」、取消「请重新发送」，仍无一键重试按钮。`redact`/`diagnostics`/`security.spec.ts` 覆盖脱敏、CSP 与诊断包。已知限制：文案可理解性由产品内部试用观察，不作为 GA 门禁。 |
| 16 | 重启恢复工作区、会话、窗口布局与面板宽度 | `PASS` | `security.spec.ts` 覆盖窗口尺寸/位置恢复；`chat.spec.ts` 覆盖会话与模型恢复；安装包冒烟覆盖重启后主题、最近工作区与总图 revision。 |
| 17 | Windows 安装包可启动并完成冒烟 | `PASS` | 2026-12-04 用 T6-03 最新渲染改动最终重建后，`tests/package/installer.spec.ts` 2/2 通过（39.7s）：报告断言 + 静默安装/启动/功能冒烟/重启/卸载保留数据；产物 `dist/MindCode-Setup-0.1.0-alpha.0-unsigned.exe`（122,446,752 B，SHA256 `fa25ac00…`），asar 171 项、Fuses 全绿。 |
| 18 | F1 帮助快捷键与 04 §9.2 一致 | `PASS` | `shell.test.tsx` 断言 F1 帮助包含 `Ctrl/Cmd+Shift+O` 与延后说明；`ShellDialogs.tsx` 与 04 §9.2 已同步对话/总图快捷键；E2E 打开帮助弹层。 |
| 19 | 含 AGENTS.md/脚本的工作区先信任；可撤销 | `PASS` | `shell.spec.ts` 覆盖信任确认、只读打开与撤销后再次确认；`workspace-bridge.test.ts` 覆盖应用级信任记录与撤销。 |

## 3. 汇总

| 指标 | 当前值 |
| --- | --- |
| 自动化 `PASS` | 16 / 19 |
| `PARTIAL`（作为已知限制接受） | 3 / 19（#1、#14、#15） |
| `PENDING` | 无；发布前 5–8 人多人会议已取消，内部试用由产品自排、不作为 GA 门禁 |
| 已知 P0/P1 | 自动化与安装包范围 0；内部试用发现的新问题按 07 §14 定级 |
| 未签名安装包（2026-12-04 最终重建） | 122,446,752 B（116.8 MB），SHA256 `fa25ac002a0a3d64cf8f5225edf720eb3b5e492a73cf2282fcbac3537d81b9bc` |

已知限制口径：#1 与 #14 的真实 Windows 200% 系统缩放、NVDA 屏幕阅读器后置 v0.2；#15 的错误文案理解由内部试用观察，不阻塞 GA。应用内缩放与 `dpi.spec.ts` 只作为自动化代理，不宣称真实系统缩放或屏幕阅读器已验收。

## 4. 当前构建命令与结果

| 命令 | 结果 |
| --- | --- |
| `npm run verify` | 通过：772 Vitest（83 文件）+ typecheck + Biome（295 文件，生成报告已忽略） |
| `npm run verify:gate` | 2026-12-07 收口复跑通过：typecheck + Biome（295 文件）+ 772 Vitest（83 文件）+ 覆盖率 + build + 视觉 2/2 + 性能 1/1；覆盖率语句 88.23%、分支 77.07%、函数 93.63%、行 88.15% |
| `npm run test:e2e` | 22/22 通过（1.6m，含高 DPI 代理与可用性 Provider）；1004 节点布局 1311ms、平移 60.3fps、缩放 60.2fps、maxGap 34.7ms；spike 布局 3461ms、maxGap 36.8ms；chat 停止 23.5ms |
| `npm run test:package`（最终重建 + 冒烟） | 重建未签名包 122,446,752 B / SHA256 `fa25ac00…`；`installer.spec.ts` 2/2 通过（39.7s） |
| `npm run test:visual` / `npm run test:perf` | 2/2（4 张基线）与 1/1 通过；启动 850ms、布局 1861ms、平移 55.7fps、缩放 60.2fps、全览 53.4fps、常规视口 RSS 533MB（全览 625MB） |
| `npx biome check scripts/usability-provider.mjs` | 通过 |
| 脚本 Provider HTTP 冒烟 | 返回 `call_usability_patch` 与 20 个 `map_patch` 操作（19 个功能分组 + 未挂 UI 的「订单处理」），未使用真实 API Key |
| `npx playwright test tests/e2e/usability-provider.spec.ts` | 1/1 通过（3.1s）：应用 20 节点后总图 24 节点、rev 1，校验「校验通过 · 1 个警告」（`W-01`） |

### 4.1 错误态「下一步」抽查矩阵

| 错误态 | 原因展示 | 可点击下一步 | 证据 |
| --- | --- | --- | --- |
| 启动初始化 / preload 缺失 | 错误码 + 原因 | 重新加载 | `shell.test.tsx` 启动失败用例 |
| 设置保存失败 | 表单内错误码 + 原因 | 修正后点「保存」 | `shell.test.tsx` 保存校验用例 |
| 模型连接失败 | Provider、耗时、原因 | 打开设置 | `use-shell.ts` + `shell.test.tsx` |
| 模型不可用 / 无可用模型 | Provider + 模型 | 打开设置 | `use-shell.ts` + `chat-panel.test.tsx` |
| 聊天 `E_AUTH` / `E_CONFIG` | 错误码 + 原因 | 打开设置检查模型配置 | `chat-panel.test.tsx` |
| 聊天 `E_NETWORK` / `E_USAGE` | 错误码 + 原因 | 打开设置检查模型配置 | `ChatPanel.tsx` 动作映射 |
| 聊天 `E_CONTEXT` | 错误码 + 原因 | 压缩上下文后重试 | `chat-panel.test.tsx` 新增用例 |
| 工作区打开/创建/重命名/移除/信任/升级 | 错误码 + 原因 | 重试 | `errorNotice` + `perform`；组件测试 |
| 撤销/重做/切换模式/选目录/选文件/偏好保存 | 错误码 + 原因 | 重试 | `errorNotice` 重试参数；`shell-errors.test.ts` |
| 停止生成失败 | 错误码 + 原因 | 重试 | `use-shell.ts` |
| 诊断包/数据目录/文件管理器失败 | 错误码 + 原因 | 重试 | `use-shell.ts` |
| 总图校验失败 | 错误数与警告数 | 「审查」或「校验」按钮 | `map-canvas.test.tsx` |
| 导出失败 | 错误码 + 原因 | 重试导出 / 重新选择目录 / 重新打开目录 | `map-export-center.test.tsx` 新增 2 条 |
| JSON 回导失败 | 错误码 + 原因 | 重新选择文件 / 重试导入 | `map-export-center.test.tsx` 新增用例 |
| 节点/表设计器保存失败 | Toast + 草稿保留 | 保存按钮重试 | `map-node-inspector` / `map-table-designer` 测试 |
| 工具执行失败 | 工具卡片错误码与结果 | 展开结果详情、再次发送让模型重试 | `agent-tools.test.tsx` |
| 权限拒绝 | 「已拒绝，未写入任何内容」 | 重新发起操作 | `agent-tools.test.tsx` |
| 工具取消 | 「已取消，未写入任何内容」 | 重新发送 | `agent-tools.test.tsx` |
| 界面/导出中的密钥 | — | 脱敏与 CSP | `redact` / `diagnostics` / `security.spec.ts` |

说明：工具执行失败没有独立「重试工具」按钮，保留输入、工具卡片与结果详情，用户可重新发送；这条由内部试用观察，不再作为 GA 门禁。

## 5. T6-03 收口记录（2026-12-07）

- [x] 停止时延：E2E 页面内计时 16.5–23.5ms（最近一轮 23.5ms），≤200ms。
- [x] 错误态矩阵：工作区/会话/撤销/重做/停止/诊断失败「重试」；模型/Auth/网络/参数失败「打开设置」；上下文超限「压缩上下文」；导出/回导失败「重试」；启动失败「重新加载」。见 §4.1。
- [x] 高 DPI 自动化代理：`dpi.spec.ts` 在 DPR 2、1280×800 下断言无溢出与帮助弹窗可关闭。
- [x] 脚本 Provider 端到端：`tests/e2e/usability-provider.spec.ts` 应用 20 节点后总图 24 节点，校验仅 1 条 `W-01`。
- [x] 3 项 `PARTIAL` 作为已知限制接受：Windows 200% 系统缩放与 NVDA 屏幕阅读器后置 v0.2；错误文案由产品内部试用观察，不阻塞发布。
- [x] 发布前 5–8 人多人会议取消；内部试用由产品自行组织、不作为 T6-03/发布门禁；`docs/09` 已归档，不再要求回填记录表。
- [x] 本轮自动化与安装包范围无 P0/P1；内部试用发现的新问题按 `07` §14 定级处理。
- [x] 全量 E2E 22/22 无失败（含 `dpi.spec.ts` 与 `usability-provider.spec.ts`）。
- [x] 2026-12-07 收口复跑 `verify:gate` 全链路通过：typecheck + Biome（295 文件）+ 772 Vitest（83 文件）+ 覆盖率（语句 88.23% / 分支 77.07% / 函数 93.63% / 行 88.15%）+ build + 视觉 2/2 + 性能 1/1。
- [x] 视觉回归稳定性：截图前将鼠标移出交互区，消除真实光标触发卡片 `:hover` 造成的 1px 位移；`welcome-light.png` 不再偶发 1078 像素差异。
- [x] 在 `docs/05`、`docs/06`、`docs/07`、`docs/README` 与 `workspace/README` 同步计划变更、772 Vitest / 22 E2E 计数。
- [x] T6-03 状态改为 `DONE`，T6-04 启动为 `DOING`；生产受信 Windows 代码签名证书未到位，2026-12-07 起改为商业分发可选（见 06 §6.43）。

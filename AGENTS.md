# AGENTS.md

本文件面向在 MindCode 仓库工作的编码代理与协作者。产品说明与快速开始见 [README.md](README.md)。

## 仓库结构

- `workspace/`：Electron 代码根。`package.json`、`src/`、`tests/`、`resources/`、`scripts/`、`build/` 都在这里，所有 npm 命令在此目录执行。
- `docs/`：产品、需求、架构、GUI、任务、进度、测试发布与用户手册，主要为简体中文；按版本归档为 `docs/<version>/`（`0.1.0/` 已发布，`0.2.0/` 计划中）。
- `LICENSE`：MIT。

不要把代码根上移到仓库根：文档留在 `docs/`，代码留在 `workspace/`。

## 环境与命令

要求 Node.js ≥ 22.12.0。当前验收平台为 Windows 10/11 x64；macOS/Linux 代码保持兼容，但打包与复验后置。

```sh
cd workspace
npm install
npm run dev                 # electron-vite 开发窗口
npm run typecheck           # tsc node + web
npm test                    # Vitest 全量
npm run lint                # Biome
npm run build               # 构建 out/
npm run verify              # typecheck + lint + test
npm run verify:coverage     # typecheck + lint + 覆盖率
npm run verify:gate         # 覆盖率 + build + 视觉 + 性能
npm run test:e2e            # Playwright Electron 端到端
npm run test:package        # 未签名 Windows 安装包冒烟
npm run dist:win:unsigned   # 生成未签名 NSIS 安装包
```

- 测试位于 `workspace/tests/`，按 `unit`、`component`、`contract`、`integration`、`visual`、`perf`、`e2e`、`package` 分类。Vitest 收集 `tests/unit/**/*.test.ts`、`tests/integration/**/*.test.ts`、`tests/component/**/*.test.tsx` 与 `tests/contract/**/*.test.ts`；`visual`、`perf`、`e2e`、`package` 由 Playwright 配置执行。
- 组件测试不启动 Electron，`window.mindcode` 使用类型化 mock；集成测试使用临时目录与脚本化模型输出。
- 提交前至少运行 `npm run typecheck`、`npm test`、`npm run build`。改动 UI、画布或打包链路时，再运行对应的 E2E、视觉、性能或安装包冒烟。
- 不要为了让测试通过而删除断言或放宽门禁；先确认真实行为是否符合需求。

## 运行数据与测试夹具

- 不要提交 `sessions/`、`artifacts/`、`design/history/`、`.mindcode/`、`.trash/` 等运行目录。
- `workspace/resources/examples/*/design/` 是示例设计数据，同时被单元测试当作夹具，必须保留。
- `workspace/build/` 是应用图标与 NSIS 脚本，`workspace/tests/fixtures/tls/` 是测试用自签证书与私钥，均已入库，不要删除。
- 示例工作区的 `workspace.json` 与 `design/` 可以提交；同一工作区里的 `sessions/`、`artifacts/`、`design/history/`、`.mindcode/` 不可以。
- 应用的真实配置与密钥位于 `~/.mindcode/`（`MINDCODE_HOME` 可覆盖），不要写入仓库、日志、文档或测试快照。

## 代码约定

- 前端逻辑模块使用 `.mjs` / `.ts`，组件使用 `.jsx` / `.tsx`；渲染进程代码位于 `workspace/src/renderer/src`，通过 preload 暴露的 `window.mindcode` 访问主进程能力。
- 缩进与引号以文件现状为准：代码主要为 4 空格缩进、双引号；Biome 配置为 4 空格。不要运行全仓库 `biome check --write` 制造无关 diff。
- 用户可见文案与注释以简体中文为主，新增文案保持一致。
- 主进程持有文件、Agent、Provider 与权限；渲染进程只通过 preload 的类型化 IPC 访问。新增 IPC 时同步 `src/shared/ipc.ts`、Zod schema、preload 暴露、主进程服务与测试。
- 设计总图当前为 schema v2，不提供 v1 迁移；旧工作区直接报版本错误并提示备份。
- 修改行为、界面、IPC 或数据格式时，同步更新 `docs/<version>/` 对应文档（至少检查 02/03/04/06/07）。

## 多 agent 协作

- 每个独立任务使用自己的 git worktree 与分支，例如：

  ```sh
  git worktree add ../mindcode-feat-x -b feat/x
  ```

  完成后回到主工作树审查与合并；不要让多个 agent 同时修改同一工作树。
- 开始前先运行 `git status`，确认没有其他人的未提交改动；不要删除、覆盖或回滚不属于本任务的修改。
- 按文件边界拆分工作：核心/主进程、渲染进程、测试与文档尽量分开提交，减少冲突。
- 合并前由主工作树统一运行 `npm run typecheck && npm test && npm run build`；涉及 UI 或打包时补跑相应门禁。
- 使用子代理时，把目标、可改范围、禁止事项与验证命令写清楚；子代理默认不提交、不推送、不改共享配置。

## 安全与权限

- Agent 工具默认 `ask`；Plan 模式只读，Build 模式才允许写文件或执行命令。
- 不要绕过权限确认，不要把密钥写进代码、测试、文档或日志。
- 发现疑似密钥、证书或个人信息时先停止提交并确认来源。

## 文档与发布

- 版本号以 `workspace/package.json` 为准；发布说明位于 `docs/0.1.0/12-发布说明-v0.1.0.md`。
- 每个版本的文档放在 `docs/<version>/`；版本发布后该目录冻结，只做勘误，新版本新建目录并从上一版本派生。
- 应用版本统一使用 `MAJOR.MINOR.PATCH`（如 `0.1.0`），不使用 `-alpha`、`-beta`、`-rc` 等预发布后缀；`package.json`、`package-lock.json`、安装包文件名、文档中的当前版本与发布标签保持一致。
- 发布标签使用 `vX.Y.Z`；本仓库首个标签为 `v0.1.0`。
- Windows 安装包通过 `npm run dist:win:unsigned` 生成，产物在 `workspace/dist/`，不进入仓库。
- 更新文档时保持原有结构与中文风格，避免只改路径却破坏相对链接。

## 提交

- 提交信息使用 `type(scope): 摘要`，`type` 可取 `feat`、`fix`、`test`、`docs`、`chore`、`refactor` 等。
- 提交身份沿用仓库配置的 `NodeInit-Offical <zhougang41@163.com>`。
- 不要强推共享分支；推送 `main` 与发布标签前先确认本地验证通过。

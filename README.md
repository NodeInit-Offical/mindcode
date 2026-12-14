# MindCode

[![CI](https://github.com/NodeInit-Offical/mindcode/actions/workflows/ci.yml/badge.svg)](https://github.com/NodeInit-Offical/mindcode/actions/workflows/ci.yml)

MindCode 是一个本地优先的 AI 软件设计桌面应用。它以「模型总图」作为可演进的设计真相源，把 AI 对话、图形化设计、补丁审阅、一致性检查与设计稿导出放在同一个工作台里。

- 桌面端：Electron + React + TypeScript，当前验收平台为 Windows 10/11 x64
- 工作区：统一为设计项目，每个工作区都包含模型总图、会话与产物
- 数据：纯本地文件（JSON + JSONL），无自建服务端
- 模型：OpenAI 兼容协议与 Anthropic 原生适配，密钥只保存在本机
- 许可证：MIT

## 目录

```text
mindcode/
├── README.md
├── AGENTS.md          # 仓库协作与编码代理约定
├── LICENSE
├── docs/              # 版本化文档（按版本归档到 docs/<version>/）
└── workspace/         # Electron 代码根，package.json 在这里
```

文档与代码分开放置：文档在 `docs/`（按版本归档到 `docs/<version>/`），代码在 `workspace/`。所有 npm 命令都需要先进入 `workspace/`。

## 快速开始

环境要求：Node.js ≥ 22.12.0、npm。

```sh
cd workspace
npm install
npm run dev                # 启动 Electron 开发窗口
```

常用验证与构建：

```sh
npm run typecheck          # 主进程/渲染进程 TypeScript 检查
npm test                   # Vitest 全量单元、组件、契约与集成测试
npm run lint               # Biome 检查
npm run build              # 构建 out/
npm run verify             # typecheck + lint + test
npm run verify:coverage    # typecheck + lint + 覆盖率（CI 使用）
npm run test:stability     # 固定种子乱序复跑，排查顺序依赖
npm run bench:map          # 1000+ 节点总图校验性能基线
npm run verify:gate        # 覆盖率 + build + 视觉 + 性能
npm run test:e2e           # Electron 端到端测试
npm run dist:win:unsigned  # Windows 未签名 NSIS 安装包
```

## 文档入口

文档按版本归档在 `docs/<version>/`；`0.1.0` 与 `0.2.0` 均为发布归档。

- [文档索引](docs/README.md)
- [0.1.0 文档归档](docs/0.1.0/README.md)
- [0.2.0 开发计划](docs/0.2.0/01-项目计划.md)
- [项目计划](docs/0.1.0/01-项目计划.md)
- [需求规格](docs/0.1.0/02-需求规格.md)
- [架构设计](docs/0.1.0/03-架构设计.md)
- [GUI 交互设计](docs/0.1.0/04-GUI交互设计.md)
- [开发进度](docs/0.1.0/06-开发进度.md)
- [测试与发布](docs/0.1.0/07-测试与发布.md)
- [用户手册](docs/0.1.0/11-用户手册.md)
- [v0.1.0 发布说明](docs/0.1.0/12-发布说明-v0.1.0.md)

## 示例工作区

`workspace/resources/examples/` 下提供 `cfuq-demo` 示例工作区。示例的 `workspace.json` 与 `design/` 内容随仓库提供；首次打开后应用会按需创建 `sessions/`、`artifacts/`、`design/history/`、`.mindcode/` 等运行目录，这些目录不进入仓库。

## 协作

- 提交前至少运行 `cd workspace && npm run typecheck && npm test && npm run build`。
- 多 agent 并行开发时，每个任务使用独立 git worktree 与分支，合并前由主工作树统一验证。
- 详细约定见 [AGENTS.md](AGENTS.md)。

## 许可证

[MIT](LICENSE)

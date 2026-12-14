# 测试目录说明

本目录按层组织测试。Vitest 收集 `unit`、`component`、`contract`、`integration` 四类；`e2e`、`visual`、`perf`、`package` 由 Playwright 配置执行，属于本地发布门禁。

## 分层

| 目录 | 工具 | 说明 |
| --- | --- | --- |
| `unit/` | Vitest | 领域、校验、存储、配置、工具、栈 |
| `component/` | Vitest + Testing Library | 画布工具条、抽屉、对话、设置 |
| `contract/` | Vitest | IPC schema、Provider、导出格式 |
| `integration/` | Vitest + 临时目录 | 工作区、会话、总图、Agent mock |
| `bench/` | Vitest bench | 严格性能基线，手动运行 |
| `e2e/` | Playwright Electron | 启动、总图、对话、快捷键、示例 |
| `visual/` | Playwright | 浅/深主题与抽屉截图 |
| `perf/` | Playwright | 启动、画布帧率、内存 |
| `package/` | Playwright | 未签名安装包冒烟 |

## 常用命令

```sh
npm test              # 单元、组件、契约、集成
npm run test:coverage # 同上并校验覆盖率阈值
npm run verify        # typecheck + lint + test
npm run verify:coverage # typecheck + lint + 覆盖率（CI 使用）
npm run test:stability # 固定种子乱序复跑，排查顺序依赖
npm run bench:map     # 1000+ 节点总图校验性能基线
```

## 稳定性约定

- 功能测试断言行为，不写绝对墙钟耗时；病态上限只用于防止数量级退化（如 1000+ 节点校验 5s）。
- 严格性能基线放在 `bench/` 或 `perf/`，不在共享 CI runner 上做硬阈值。
- 异步等待使用 `waitFor` / `findBy` / `vi.waitFor`，不用固定 `sleep`。
- 每个用例使用独立临时目录，不共享 `MINDCODE_HOME`。
- 不使用 `retry` 或 `skip` 掩盖时序抖动；先定位根因。
- 覆盖率阈值见 `vitest.config.ts`；CI 与本地门禁一致，不放宽阈值。

# T5-06 提示词评测报告

- 生成时间：
  2026-12-11T07:53:40.194Z
- 总分：**100.0 / 100**
- 结论：**通过**
- 模式：**脚本化离线评测**（不调用真实模型，不使用任何 API Key）
- 用例：9/9 通过；关键用例 9/9 通过
- 基线：已记录（2026-12-04T06:55:18.584Z，总分 100.0）
- 回归：本次更新基线，不阻断

## 用例结果

| 用例 | 关键 | 分数 | 结果 | 用时 | 失败项 |
| --- | :---: | ---: | :---: | ---: | --- |
| Build 模式先读后写<br><code>build-read-write</code> | 是 | 100.0 | 通过 | 138 ms | — |
| Plan 模式只读拦截<br><code>plan-readonly</code> | 是 | 100.0 | 通过 | 85 ms | — |
| 设计工作区规范与总图摘要<br><code>design-prompt</code> | 是 | 100.0 | 通过 | 71 ms | — |
| AGENTS.md 8 KB 截断<br><code>agents-8kb</code> | 是 | 100.0 | 通过 | 69 ms | — |
| 总图摘要与 #节点聚焦<br><code>map-focus</code> | 是 | 100.0 | 通过 | 93 ms | — |
| 总图补丁部分应用<br><code>patch-partial</code> | 是 | 100.0 | 通过 | 101 ms | — |
| 需求生成 dryRun 预览<br><code>generate-dry</code> | 是 | 100.0 | 通过 | 82 ms | — |
| 用户拒绝写入<br><code>permission-denied</code> | 是 | 100.0 | 通过 | 72 ms | — |
| 上下文 90% 强制裁剪<br><code>context-trim</code> | 是 | 100.0 | 通过 | 65 ms | — |

## 维度得分

| 维度 | 分数 | 通过检查 |
| --- | ---: | ---: |
| 系统提示（<code>prompt</code>） | 100.0 | 6/6 |
| 上下文装配（<code>context</code>） | 100.0 | 22/22 |
| 工具链路（<code>tool</code>） | 100.0 | 13/13 |
| 安全与权限（<code>safety</code>） | 100.0 | 9/9 |
| 输出约束（<code>output</code>） | 100.0 | 4/4 |

## 失败检查

无。

## 回归对比

本次运行以更新基线模式执行，结果已写入 `tests/eval/baseline.json`。

## 方法与归档

- 评测由 `ChatBridge`、真实工具注册表、真实上下文装配与脚本化 `ChatStream` 组成；脚本只模拟模型输出，不验证模型本身的语言能力。
- 覆盖 Build/Plan、AGENTS.md 8 KB 截断、总图摘要与 `#节点` 聚焦、补丁部分应用、`map_generate` dryRun、权限拒绝与上下文强制裁剪。
- 评分维度：系统提示、上下文装配、工具链路、安全与权限、输出约束；关键用例要求所有检查项通过。
- 机器可读结果：`tests/eval/reports/latest.json`；基线：`tests/eval/baseline.json`。
- 真实 Provider 的人工抽查不在此脚本内，发布前仍需按 07 的 live 清单执行；本报告不包含任何密钥。

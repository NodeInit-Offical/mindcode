# 资源目录

- `templates/AGENTS.md`：工作区规则模板，T0-02 尚未落地，创建入口暂用内置默认值。
- `templates/workspace/design/map.json`：空白总图模板，T0-02 尚未落地，初始总图由 `src/core/workspaces/map-bootstrap.ts` 生成。
- `examples/cfuq-demo/`：虚构的「CFUQ 晨风面料仓库」示例工作区，含 `workspace.json`、`README.md`、`需求说明.md` 与 `design/map.json`；已按 schema v3 / storage v2 重建为 rev 15 / 98 节点、15 链接，校验 0 错误 / 0 警告，含功能点「面料档案查询」「供应商档案查询」及固定结构，可导出 JSON / Markdown / Mermaid / DDL。回归用例见 `tests/unit/map-export.test.ts` 的「示例工作区 · cfuq-demo」，按基线下限断言。
- `examples/system-admin-demo/`：虚构的「系统管理后台」示例工作区，含用户中心的账号清单 / 资料表单、菜单配置的菜单树管理页，以及系统用户、权限角色、导航菜单三张表；schema v3 / storage v2，402 节点 / 13 链接，校验 0 错误 / 0 警告。回归用例见 `tests/unit/example-system-admin.test.ts`。

示例中的企业、系统与数据均为虚构，不对应真实客户。打开示例前请复制到可写目录；应用会在工作区内创建锁、会话、历史与导出目录。

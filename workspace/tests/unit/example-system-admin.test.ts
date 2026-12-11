import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readWorkspaceMetadata } from "../../src/core/workspaces";
import { exportMapDocument, readMapStorage, resolveMapPaths, validateMapDocument } from "../../src/design";

describe("示例工作区 · system-admin-demo", () => {
    const root = fileURLToPath(new URL("../../resources/examples/system-admin-demo", import.meta.url));

    it("元数据与总图可打开、校验 0 错误 0 警告并可导出文本", () => {
        const state = readWorkspaceMetadata(root);
        expect(state.status).toBe("loaded");
        expect(state.readOnly).toBe(false);
        expect(state.warnings).toEqual([]);
        expect(state.metadata?.kind).toBe("design");
        expect(state.metadata?.name).toBe("系统管理后台（示例）");

        const document = readMapStorage(resolveMapPaths(root)).document;
        const report = validateMapDocument(document);
        expect(report.errors).toEqual([]);
        expect(report.warnings).toEqual([]);
        expect(validateMapDocument(document, { strict: true }).errors).toEqual([]);
        expect(Object.keys(document.nodes).length).toBeGreaterThanOrEqual(300);
        expect(Object.keys(document.links).length).toBe(13);

        const namesByType = new Map<string, string[]>();
        for (const node of Object.values(document.nodes)) {
            const list = namesByType.get(node.type) ?? [];
            list.push(node.name);
            namesByType.set(node.type, list);
        }
        expect(namesByType.get("functionModule")).toEqual(["用户中心", "菜单配置"]);
        expect(namesByType.get("ui")).toEqual(["账号清单界面", "用户资料表单", "菜单树管理页"]);
        expect(namesByType.get("functionPoint")?.sort()).toEqual(
            [
                "修改资料",
                "查询列表",
                "新增用户",
                "登录认证",
                "新建菜单项",
                "菜单树查询",
                "菜单项编辑",
                "移除选定菜单",
            ].sort(),
        );
        expect(namesByType.get("table")).toEqual(["系统用户", "权限角色", "导航菜单"]);

        const childrenOf = (parentId: string) =>
            Object.values(document.nodes)
                .filter((node) => node.parentId === parentId)
                .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
        for (const ui of Object.values(document.nodes).filter((node) => node.type === "ui")) {
            expect(childrenOf(ui.id).map((node) => node.type)).toEqual(["uiParams", "uiRules", "uiEvents"]);
        }
        for (const method of Object.values(document.nodes).filter((node) => node.type === "uiMethod")) {
            const sections = childrenOf(method.id);
            expect(sections.map((node) => node.type)).toEqual([
                "functionBrief",
                "acceptanceCriteria",
                "processingLogic",
            ]);
            const logic = sections.find((node) => node.type === "processingLogic");
            if (!logic) {
                throw new Error(`界面方法 ${method.name} 缺少处理逻辑`);
            }
            expect(childrenOf(logic.id).map((node) => node.type)).toEqual([
                "processingInput",
                "processingOutput",
                "processingStep",
            ]);
        }

        const linkTypes = Object.values(document.links).reduce<Record<string, number>>((counts, link) => {
            counts[link.type] = (counts[link.type] ?? 0) + 1;
            return counts;
        }, {});
        expect(linkTypes).toEqual({ crud: 3, reads: 5, writes: 2, fk: 2, navigates: 1 });

        for (const text of [
            "查询条件区",
            "操作按钮区",
            "用户数据表格",
            "基本资料表单",
            "账号安全设置",
            "菜单树",
            "编辑抽屉",
        ]) {
            expect(namesByType.get("uiLayout")).toContain(text);
        }

        const mermaid = exportMapDocument(document, "mermaid").content;
        expect(mermaid).toContain("用户中心");
        expect(mermaid).toContain("账号清单界面");
        expect(mermaid).toContain("菜单树管理页");

        const ddl = exportMapDocument(document, "ddl").content;
        expect(ddl).toContain("CREATE TABLE `sys_user`");
        expect(ddl).toContain("CREATE TABLE `sys_role`");
        expect(ddl).toContain("CREATE TABLE `sys_menu`");
        expect(ddl).toContain("FOREIGN KEY (`role_id`) REFERENCES `sys_role` (`id`)");
    });
});

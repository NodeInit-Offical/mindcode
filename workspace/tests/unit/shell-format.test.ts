import { describe, expect, it } from "vitest";
import {
    filterWorkspaces,
    joinWorkspacePath,
    mergeWorkspaceOrder,
    validateDisplayName,
    validateTag,
    validateWorkspaceName,
    workspaceFileName,
} from "../../src/renderer/src/shell/format";
import type { WorkspaceSummary } from "../../src/shared/ipc";

describe("工作区路径拼接", () => {
    it("Windows 使用反斜杠并去掉尾部重复分隔符", () => {
        expect(joinWorkspacePath("D:\\design\\", "cfuq", "win32")).toBe("D:\\design\\cfuq");
        expect(joinWorkspacePath("D:/design/", "cfuq", "win32")).toBe("D:/design\\cfuq");
    });

    it("POSIX 使用正斜杠", () => {
        expect(joinWorkspacePath("/home/me/design/", "cfuq", "linux")).toBe("/home/me/design/cfuq");
    });
});

describe("工作区名称校验", () => {
    it("接受常见目录名", () => {
        expect(validateWorkspaceName("cfuq-design_2")).toBeNull();
    });

    it("拒绝空名称、路径分隔符与 Windows 保留字符", () => {
        expect(validateWorkspaceName("   ")).toBe("请输入工作区名称");
        expect(validateWorkspaceName("a/b")).not.toBeNull();
        expect(validateWorkspaceName("a:b")).not.toBeNull();
        expect(validateWorkspaceName(".")).not.toBeNull();
        expect(validateWorkspaceName("..")).not.toBeNull();
    });

    it("拒绝控制字符与超长名称", () => {
        expect(validateWorkspaceName("a\u0000b")).toBe("名称不能包含控制字符");
        expect(validateWorkspaceName("a".repeat(121))).toBe("名称不能超过 120 个字符");
    });
});

describe("显示名校验", () => {
    it("允许空格、斜杠等展示字符，但拒绝空值、控制字符与超长名称", () => {
        expect(validateDisplayName(" 晨风 面料 / 设计 ")).toBeNull();
        expect(validateDisplayName("   ")).toBe("请输入显示名");
        expect(validateDisplayName("a\u0000b")).toBe("显示名不能包含控制字符");
        expect(validateDisplayName("a".repeat(121))).toBe("显示名不能超过 120 个字符");
    });
});

describe("标签与文件名", () => {
    it("标签拒绝空值、控制字符与超长内容", () => {
        expect(validateTag(" 仓库 ")).toBeNull();
        expect(validateTag("   ")).toBe("请输入标签");
        expect(validateTag("a\u0000b")).toBe("标签不能包含控制字符");
        expect(validateTag("a".repeat(41))).toBe("标签不能超过 40 个字符");
    });

    it("文件名同时兼容 Windows 与 POSIX 分隔符", () => {
        expect(workspaceFileName("D:\\requirements\\draft.md")).toBe("draft.md");
        expect(workspaceFileName("/home/me/需求.md")).toBe("需求.md");
        expect(workspaceFileName("D:/docs/plan.txt")).toBe("plan.txt");
        expect(workspaceFileName("README.md")).toBe("README.md");
    });
});

function workspace(overrides: Partial<WorkspaceSummary>): WorkspaceSummary {
    return {
        id: "ws_00000000000000000000000000",
        name: "workspace",
        path: "C:\\design\\workspace",
        kind: "design",
        description: "",
        tags: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: null,
        pathExists: true,
        nameConflict: false,
        pathHint: "design/workspace",
        nodeCount: 4,
        sessionCount: 0,
        ...overrides,
    };
}

describe("欢迎页工作区过滤与排序", () => {
    const items = [
        workspace({
            id: "ws_a",
            name: "Beta",
            path: "C:\\design\\beta",
            kind: "plain",
            tags: ["仓库"],
            lastOpenedAt: "2026-01-02T00:00:00.000Z",
            createdAt: "2026-01-02T00:00:00.000Z",
        }),
        workspace({
            id: "ws_b",
            name: "Alpha",
            path: "D:\\archive\\alpha",
            description: "晨风面料",
            lastOpenedAt: "2026-01-03T00:00:00.000Z",
            createdAt: "2026-01-03T00:00:00.000Z",
        }),
        workspace({
            id: "ws_c",
            name: "Gamma",
            path: "E:\\design\\gamma",
            lastOpenedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
        }),
    ];

    it("按名称、路径、说明与标签搜索", () => {
        expect(filterWorkspaces(items, { query: "alpha" }).map((item) => item.id)).toEqual(["ws_b"]);
        expect(filterWorkspaces(items, { query: "archive alpha" }).map((item) => item.id)).toEqual(["ws_b"]);
        expect(filterWorkspaces(items, { query: "仓库" }).map((item) => item.id)).toEqual(["ws_a"]);
        expect(filterWorkspaces(items, { query: "晨风" }).map((item) => item.id)).toEqual(["ws_b"]);
    });

    it("按类型过滤并按最近打开、名称、创建时间排序", () => {
        expect(filterWorkspaces(items, { kind: "plain" }).map((item) => item.id)).toEqual(["ws_a"]);
        expect(filterWorkspaces(items, { sort: "recent" }).map((item) => item.id)).toEqual(["ws_b", "ws_a", "ws_c"]);
        expect(filterWorkspaces(items, { sort: "name" }).map((item) => item.name)).toEqual(["Alpha", "Beta", "Gamma"]);
        expect(filterWorkspaces(items, { sort: "created" }).map((item) => item.id)).toEqual(["ws_b", "ws_a", "ws_c"]);
    });

    it("不修改传入数组", () => {
        const original = items.map((item) => item.id);
        filterWorkspaces(items, { sort: "name" });
        expect(items.map((item) => item.id)).toEqual(original);
    });
});

describe("侧栏工作区稳定顺序", () => {
    const items = [
        workspace({ id: "ws_a", name: "Alpha" }),
        workspace({ id: "ws_b", name: "Beta" }),
        workspace({ id: "ws_c", name: "Gamma" }),
    ];

    it("切换工作区导致最近打开时间变化时保持既有顺序", () => {
        const reordered = [items[2], items[0], items[1]];
        expect(mergeWorkspaceOrder(reordered, ["ws_a", "ws_b", "ws_c"]).map((item) => item.id)).toEqual([
            "ws_a",
            "ws_b",
            "ws_c",
        ]);
    });

    it("新工作区按接口返回顺序追加，移除项不再占位", () => {
        const next = [items[2], workspace({ id: "ws_d", name: "Delta" }), items[1]];
        expect(mergeWorkspaceOrder(next, ["ws_a", "ws_b", "ws_c"]).map((item) => item.id)).toEqual([
            "ws_b",
            "ws_c",
            "ws_d",
        ]);
    });

    it("空顺序时沿用接口顺序", () => {
        expect(mergeWorkspaceOrder(items, []).map((item) => item.id)).toEqual(["ws_a", "ws_b", "ws_c"]);
    });
});

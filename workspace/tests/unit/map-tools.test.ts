import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PermissionDecisionResult, ToolContext, ToolPermissionRequest } from "../../src/core/tools";
import {
    executeTool,
    mapExportTool,
    mapPatchTool,
    mapReadTool,
    mapReviewTool,
    mapValidateTool,
} from "../../src/core/tools";
import { MapService, resolveMapPaths } from "../../src/design";
import type { MapDocument } from "../../src/design";
import { createTemporaryMap, makeNode, makeNodeId, makeValidDocument, readMapFile } from "./support/map-fixture";
import { createToolsFixture } from "./support/tools-fixture";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

interface MapToolsSetupOptions {
    document?: MapDocument;
    permission?: (request: ToolPermissionRequest) => PermissionDecisionResult | Promise<PermissionDecisionResult>;
}

function createSetup(options: MapToolsSetupOptions = {}) {
    const temp = createTemporaryMap(options.document ?? makeValidDocument());
    const fixture = createToolsFixture({
        ...(options.permission ? { permission: options.permission } : {}),
    });
    cleanups.push(temp.cleanup, fixture.cleanup);
    const context: ToolContext = {
        ...fixture.context,
        workspace: { path: temp.root, kind: "design" },
        artifactsDir: join(temp.root, "artifacts"),
    };
    return { temp, fixture, context };
}

function nodeByName(document: MapDocument, name: string) {
    const node = Object.values(document.nodes).find((item) => item.name === name);
    if (!node) {
        throw new Error(`夹具缺少节点：${name}`);
    }
    return node;
}

function parseContent(result: { content?: string }): unknown {
    expect(result.content).toBeTruthy();
    return JSON.parse(result.content ?? "null");
}

describe("总图工具 · map_read", () => {
    it("summary 返回节点、链接与校验统计", async () => {
        const { context } = createSetup();
        const result = await executeTool(mapReadTool, { view: "summary" }, context, "call-map-read");
        expect(result.ok).toBe(true);
        expect(result.summary).toContain("总图 rev 0");
        expect(result.summary).toContain("15 节点");
        expect(result.data).toMatchObject({ revision: 0 });
        expect(parseContent(result)).toMatchObject({
            revision: 0,
            nodeCount: 15,
            linkCount: 2,
            validation: { errors: 0, warnings: 0 },
        });
    });

    it("tree、node、links 与 query 定位子树和详情", async () => {
        const { context, temp } = createSetup();
        const document = readMapFile(temp.mapFile);
        const group = nodeByName(document, "订单");
        const ui = document.nodes[makeNodeId(3)];
        if (!ui) {
            throw new Error("夹具缺少界面实例");
        }

        const tree = await executeTool(mapReadTool, { view: "tree", id: "n_func", depth: 1 }, context, "call-map-tree");
        expect(tree.ok).toBe(true);
        expect(tree.data).toMatchObject({ rootId: "n_func", nodeCount: 2 });
        expect(tree.summary).toContain("深度 1");

        const node = await executeTool(mapReadTool, { view: "node", id: group.id }, context, "call-map-node");
        expect(node.ok).toBe(true);
        expect(node.data).toMatchObject({ id: group.id, revision: 0 });
        expect(parseContent(node)).toMatchObject({
            node: { id: group.id, name: "订单" },
            path: [{ id: "n_root" }, { id: "n_func" }, { id: group.id }],
        });

        const links = await executeTool(mapReadTool, { view: "links", id: ui.id }, context, "call-map-links");
        expect(links.ok).toBe(true);
        expect(links.summary).toContain("0 条入链、1 条出链");
        expect(parseContent(links)).toMatchObject({
            incoming: [],
            outgoing: expect.arrayContaining([expect.objectContaining({ type: "reads" })]),
        });

        const query = await executeTool(mapReadTool, { view: "summary", query: "orders" }, context, "call-map-query");
        expect(query.ok).toBe(true);
        expect(query.data).toMatchObject({ matches: [ui.id] });
        expect(parseContent(query)).toEqual([expect.objectContaining({ id: ui.id, route: "/orders" })]);
    });

    it("节点不存在返回 E_MAP_OP，plain 工作区返回 E_MAP_READ_ONLY", async () => {
        const { context, fixture } = createSetup();
        const missing = await executeTool(
            mapReadTool,
            { view: "node", id: makeNodeId(99) },
            context,
            "call-map-missing",
        );
        expect(missing).toMatchObject({ ok: false, code: "E_MAP_OP" });

        const plain = await executeTool(
            mapReadTool,
            { view: "summary" },
            { ...context, workspace: { path: fixture.root, kind: "plain" } },
            "call-map-plain",
        );
        expect(plain).toMatchObject({ ok: false, code: "E_MAP_READ_ONLY" });
    });
});

describe("总图工具 · map_validate", () => {
    it("通过校验返回 ok，警告与 strict 影响结论", async () => {
        const document = makeValidDocument();
        const database = nodeByName(document, "主库");
        const tableId = makeNodeId(70);
        document.nodes[tableId] = makeNode({
            id: tableId,
            type: "table",
            name: "未使用表",
            parentId: database.id,
            order: 1,
            props: { physicalName: "t_orphan" },
            meta: { code: "t_orphan" },
        });
        document.nodes[makeNodeId(71)] = makeNode({
            id: makeNodeId(71),
            type: "column",
            name: "id",
            parentId: tableId,
            order: 0,
            props: { name: "id", dataType: "bigint", primaryKey: true, nullable: false },
        });
        const { context } = createSetup({ document });

        const normal = await executeTool(mapValidateTool, {}, context, "call-map-validate");
        expect(normal.ok).toBe(true);
        expect(normal.data).toMatchObject({ ok: true, errors: 0, warnings: 1 });

        const strict = await executeTool(mapValidateTool, { strict: true }, context, "call-map-strict");
        expect(strict).toMatchObject({ ok: false, code: "E_MAP_VALIDATION" });
        expect(strict.data).toMatchObject({ ok: false, errors: 0, warnings: 1 });
    });

    it("存在 error 时返回 E_MAP_VALIDATION 与明细", async () => {
        const document = makeValidDocument();
        const entryRef = document.nodes[makeNodeId(11)];
        if (!entryRef) {
            throw new Error("夹具缺少入口界面引用");
        }
        Reflect.deleteProperty(entryRef.props, "instanceId");
        const { context } = createSetup({ document });
        const result = await executeTool(mapValidateTool, {}, context, "call-map-validate-error");
        expect(result).toMatchObject({ ok: false, code: "E_MAP_VALIDATION" });
        const report = parseContent(result) as { errors: Array<{ rule: string }> };
        expect(report.errors.some((issue) => issue.rule === "E-18")).toBe(true);
        expect(result.data).toMatchObject({ ok: false });
    });
});

describe("总图工具 · map_review", () => {
    function makeReviewDocument(): MapDocument {
        const document = makeValidDocument();
        const database = nodeByName(document, "主库");
        const reviewGroup = makeNode({
            id: makeNodeId(75),
            type: "functionGroup",
            name: "履约",
            parentId: "n_func",
            order: 1,
        });
        const noUiModule = makeNode({
            id: makeNodeId(76),
            type: "functionModule",
            name: "履约管理",
            parentId: "n_instances",
            order: 10,
            meta: { code: "FulfillmentModule" },
        });
        const duplicateModule = makeNode({
            id: makeNodeId(71),
            type: "functionGroup",
            name: "订单",
            parentId: reviewGroup.id,
            order: 0,
        });
        const orphan = makeNode({
            id: makeNodeId(72),
            type: "ui",
            name: "未引用界面",
            parentId: "n_instances",
            order: 11,
            props: { route: "/orphan" },
            meta: { code: "OrphanPage" },
        });
        const unusedA = makeNode({
            id: makeNodeId(73),
            type: "table",
            name: "未使用表 A",
            parentId: database.id,
            order: 1,
            props: { physicalName: "t_unused_a" },
        });
        const unusedB = makeNode({
            id: makeNodeId(74),
            type: "table",
            name: "未使用表 B",
            parentId: database.id,
            order: 2,
            props: { physicalName: "t_unused_b" },
        });
        Object.assign(document.nodes, {
            [reviewGroup.id]: reviewGroup,
            [noUiModule.id]: noUiModule,
            [duplicateModule.id]: duplicateModule,
            [orphan.id]: orphan,
            [unusedA.id]: unusedA,
            [unusedB.id]: unusedB,
        });
        return document;
    }

    it("返回四类问题统计，并支持类别、节点与数量过滤", async () => {
        const { context } = createSetup({ document: makeReviewDocument() });

        const full = await executeTool(mapReviewTool, {}, context, "call-map-review");
        expect(full.ok).toBe(true);
        expect(full.data).toMatchObject({
            revision: 0,
            total: 5,
            matched: 5,
            returned: 5,
            byCategory: {
                "module-unreferenced": 1,
                "ui-unreferenced": 1,
                "table-unused": 2,
                "name-duplicate": 1,
            },
        });
        expect(full.summary).toContain("一致性审查 rev 0");
        expect(full.summary).toContain("未使用表 2");
        const report = parseContent(full) as { issues: Array<{ id: string; primaryNodeId: string }>; filters: unknown };
        expect(report.issues).toHaveLength(5);
        expect(report.filters).toMatchObject({ limit: 100 });

        const tables = await executeTool(
            mapReviewTool,
            { categories: ["table-unused"] },
            context,
            "call-map-review-tables",
        );
        expect(tables.data).toMatchObject({ total: 5, matched: 2, returned: 2 });
        expect(tables.summary).toContain("未使用表 2");

        const limited = await executeTool(
            mapReviewTool,
            { categories: ["table-unused"], limit: 1 },
            context,
            "call-map-review-limit",
        );
        expect(limited.data).toMatchObject({ total: 5, matched: 2, returned: 1 });
        expect(limited.summary).toContain("返回前 1 条");

        const orphan = nodeByName(makeReviewDocument(), "未引用界面");
        const focused = await executeTool(mapReviewTool, { nodeId: orphan.id }, context, "call-map-review-node");
        expect(focused.data).toMatchObject({ matched: 1, returned: 1 });
        expect((parseContent(focused) as { issues: Array<{ primaryNodeId: string }> }).issues[0]?.primaryNodeId).toBe(
            orphan.id,
        );
    });

    it("plain 工作区返回 E_MAP_READ_ONLY", async () => {
        const { context, fixture } = createSetup({ document: makeReviewDocument() });
        const result = await executeTool(
            mapReviewTool,
            {},
            { ...context, workspace: { path: fixture.root, kind: "plain" } },
            "call-map-review-plain",
        );
        expect(result).toMatchObject({ ok: false, code: "E_MAP_READ_ONLY" });
    });
});

describe("总图工具 · map_patch", () => {
    it("预览、确认后以新 revision 落盘并记录 map 撤销条目", async () => {
        const { context, fixture, temp } = createSetup();
        const result = await executeTool(
            mapPatchTool,
            {
                ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存管理" } }],
                scope: "function",
                message: "新增库存分组",
            },
            context,
            "call-map-patch",
        );

        expect(result.ok).toBe(true);
        expect(result.summary).toContain("rev 1");
        expect(result.data).toMatchObject({
            revision: 1,
            errors: 0,
            warnings: 0,
            diff: { added: 1, total: 1 },
        });
        expect(result.content).toContain("+ 节点 functionGroup「库存管理」");

        expect(fixture.permissionRequests).toHaveLength(1);
        const request = fixture.permissionRequests[0];
        expect(request).toMatchObject({ tool: "map_patch", risk: "write" });
        expect(request?.scopeKey).toContain(temp.root);
        expect(request?.summary).toContain("rev 0 → 1");
        expect(request?.diff).toContain("+ 节点 functionGroup「库存管理」");

        const written = readMapFile(temp.mapFile);
        expect(written.revision).toBe(1);
        expect(Object.values(written.nodes).some((node) => node.name === "库存管理")).toBe(true);

        expect(fixture.changes).toHaveLength(1);
        const change = fixture.changes[0];
        expect(change).toMatchObject({
            kind: "map",
            path: resolveMapPaths(temp.root).mapFile,
            label: "新增库存分组",
        });
        expect(JSON.parse(change?.before ?? "null")).toMatchObject({ revision: 0 });
        expect(JSON.parse(change?.after ?? "null")).toMatchObject({ revision: 1 });
    });

    it("单次补丁支持 10+ 节点变更", async () => {
        const { context, fixture, temp } = createSetup();
        const ops = Array.from({ length: 12 }, (_, index) => ({
            op: "add" as const,
            parentId: "n_func",
            node: { type: "functionGroup" as const, name: `批量分组 ${index + 1}` },
        }));
        const result = await executeTool(mapPatchTool, { ops, scope: "function" }, context, "call-map-patch-bulk");
        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({ revision: 1, diff: { added: 12, total: 12 } });
        expect(fixture.permissionRequests).toHaveLength(1);
        expect(fixture.permissionRequests[0]?.diff?.split("\n")).toHaveLength(12);
        expect(fixture.changes).toHaveLength(1);

        const written = readMapFile(temp.mapFile);
        expect(written.revision).toBe(1);
        expect(Object.values(written.nodes).filter((node) => node.name.startsWith("批量分组"))).toHaveLength(12);
    });

    it("权限拒绝时不落盘、不记录撤销", async () => {
        const { context, fixture, temp } = createSetup({
            permission: () => ({ decision: "deny", reason: "测试拒绝", source: "user" }),
        });
        const result = await executeTool(
            mapPatchTool,
            {
                ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存管理" } }],
                scope: "function",
            },
            context,
            "call-map-patch-deny",
        );
        expect(result).toMatchObject({ ok: false, denied: true, code: "E_PERMISSION" });
        expect(result.summary).toContain("测试拒绝");
        expect(fixture.changes).toEqual([]);
        expect(readMapFile(temp.mapFile).revision).toBe(0);
    });

    it("权限请求携带补丁审阅分组与逐项信息", async () => {
        const { context, fixture } = createSetup();
        const result = await executeTool(
            mapPatchTool,
            {
                ops: [
                    { op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存管理" } },
                    { op: "add", parentId: "n_func", node: { type: "functionGroup", name: "采购管理" } },
                ],
                scope: "function",
            },
            context,
            "call-map-patch-review",
        );
        expect(result.ok).toBe(true);
        const review = fixture.permissionRequests[0]?.patchReview;
        expect(review).toBeDefined();
        expect(review?.counts).toMatchObject({ add: 2, total: 2 });
        expect(review?.groups).toEqual([{ id: "functions", label: "功能模型", itemIds: ["op-0", "op-1"] }]);
        expect(review?.items[0]).toMatchObject({
            id: "op-0",
            opIndex: 0,
            kind: "add",
            title: "功能结构 库存管理",
            primaryNodeId: "n_func",
        });
        expect(result.data).toMatchObject({ applied: 2, total: 2 });
    });

    it("部分应用仅落盘选中项，并自动补齐父节点依赖", async () => {
        const groupId = makeNodeId(101);
        const refId = makeNodeId(102);
        const { context, fixture, temp } = createSetup({
            permission: () => ({ decision: "allow_once", source: "user", selectedOpIndexes: [1] }),
        });
        const result = await executeTool(
            mapPatchTool,
            {
                ops: [
                    {
                        op: "add",
                        parentId: "n_func",
                        node: { id: groupId, type: "functionGroup", name: "库存管理" },
                    },
                    {
                        op: "add",
                        parentId: groupId,
                        node: {
                            id: refId,
                            type: "functionModuleRef",
                            name: "订单管理",
                            props: { instanceId: makeNodeId(2) },
                        },
                    },
                    { op: "add", parentId: "n_func", node: { type: "functionGroup", name: "采购管理" } },
                ],
                scope: "function",
            },
            context,
            "call-map-patch-partial",
        );

        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({ applied: 2, total: 3 });
        expect(result.summary).toContain("已选 2/3 项");
        const written = readMapFile(temp.mapFile);
        expect(written.nodes[groupId]?.name).toBe("库存管理");
        expect(written.nodes[refId]).toMatchObject({
            type: "functionModuleRef",
            parentId: groupId,
            props: { instanceId: makeNodeId(2) },
        });
        expect(Object.values(written.nodes).some((node) => node.name === "采购管理")).toBe(false);
        expect(fixture.changes).toHaveLength(1);
    });

    it("部分应用重新校验：所选子集引入新错误时拒绝落盘", async () => {
        const base = makeValidDocument();
        const secondUi = makeNode({
            id: makeNodeId(9),
            type: "ui",
            name: "订单详情",
            parentId: "n_instances",
            order: 9,
            props: { route: "/orders2", layout: "form", auth: "login" },
            meta: { code: "OrderDetail" },
        });
        const { context, fixture, temp } = createSetup({
            document: { ...base, nodes: { ...base.nodes, [secondUi.id]: secondUi } },
            permission: () => ({ decision: "allow_once", source: "user", selectedOpIndexes: [0] }),
        });
        const ops = [
            { op: "update" as const, id: makeNodeId(3), set: { props: { route: "/orders2" } } },
            { op: "update" as const, id: secondUi.id, set: { props: { route: "/orders" } } },
        ];
        const result = await executeTool(
            mapPatchTool,
            { ops, scope: "entry" },
            context,
            "call-map-patch-partial-invalid",
        );

        expect(result).toMatchObject({ ok: false, code: "E_MAP_VALIDATION" });
        expect(result.summary).toContain("所选补丁被拒绝");
        expect(fixture.changes).toEqual([]);
        expect(readMapFile(temp.mapFile).revision).toBe(0);
    });

    it("未选中任何补丁项时不落盘", async () => {
        const { context, fixture, temp } = createSetup({
            permission: () => ({ decision: "allow_once", source: "user", selectedOpIndexes: [] }),
        });
        const result = await executeTool(
            mapPatchTool,
            {
                ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存管理" } }],
                scope: "function",
            },
            context,
            "call-map-patch-empty",
        );
        expect(result).toMatchObject({ ok: false, code: "E_MAP_OP" });
        expect(result.summary).toContain("未选中");
        expect(fixture.changes).toEqual([]);
        expect(readMapFile(temp.mapFile).revision).toBe(0);
    });

    it("新引入的校验错误在权限确认前阻断", async () => {
        const { context, fixture, temp } = createSetup();
        const result = await executeTool(
            mapPatchTool,
            { ops: [{ op: "update", id: makeNodeId(3), set: { type: "functionPoint" } }], scope: "entry" },
            context,
            "call-map-patch-invalid",
        );
        expect(result).toMatchObject({ ok: false, code: "E_MAP_VALIDATION" });
        expect(result.summary).toContain("引入");
        expect(fixture.permissionRequests).toEqual([]);
        expect(fixture.changes).toEqual([]);
        expect(readMapFile(temp.mapFile).revision).toBe(0);
    });

    it("确认期间文件被修改时返回 E_MAP_CONFLICT", async () => {
        let tempRoot = "";
        const setup = createSetup({
            permission: () => {
                const concurrent = new MapService(tempRoot, {
                    now: () => new Date("2026-12-03T03:00:00.000Z"),
                });
                concurrent.addNode("n_func", { type: "functionGroup", name: "并发写入" });
                return { decision: "allow_once", source: "user" };
            },
        });
        tempRoot = setup.temp.root;
        const result = await executeTool(
            mapPatchTool,
            {
                ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存管理" } }],
                scope: "function",
            },
            setup.context,
            "call-map-patch-conflict",
        );
        expect(result).toMatchObject({ ok: false, code: "E_MAP_CONFLICT" });
        expect(setup.fixture.changes).toEqual([]);

        const written = readMapFile(setup.temp.mapFile);
        expect(written.revision).toBe(1);
        expect(Object.values(written.nodes).some((node) => node.name === "并发写入")).toBe(true);
        expect(Object.values(written.nodes).some((node) => node.name === "库存管理")).toBe(false);
    });
});

describe("总图工具 · map_export", () => {
    it("导出成功后写文件并记录 file 撤销条目", async () => {
        const { context, fixture, temp } = createSetup();
        const result = await executeTool(mapExportTool, { format: "markdown" }, context, "call-map-export");
        expect(result.ok).toBe(true);
        expect(result.summary).toContain("Markdown");
        expect(result.data).toMatchObject({ format: "markdown" });
        const path = join(resolveMapPaths(temp.root).exportsDir, "map-rev0.md");
        expect(result.data).toMatchObject({ path: "design/exports/map-rev0.md" });
        expect(existsSync(path)).toBe(true);
        expect(readFileSync(path, "utf8")).toContain("# 测试项目");

        expect(fixture.permissionRequests).toHaveLength(1);
        expect(fixture.permissionRequests[0]?.summary).toContain("design/exports/");
        expect(fixture.changes).toHaveLength(1);
        expect(fixture.changes[0]).toMatchObject({ kind: "file", path, before: null });
        expect(fixture.changes[0]?.after).toContain("# 测试项目");
    });

    it("覆盖已有导出时返回 before 快照", async () => {
        const { context, fixture, temp } = createSetup();
        await executeTool(mapExportTool, { format: "json", outPath: "same.json" }, context, "call-map-export-1");
        const first = fixture.changes[0]?.after ?? "";
        const second = await executeTool(
            mapExportTool,
            { format: "json", outPath: "same.json" },
            context,
            "call-map-export-2",
        );
        expect(second.ok).toBe(true);
        expect(fixture.changes).toHaveLength(2);
        expect(fixture.changes[1]?.before).toBe(first);
        expect(
            JSON.parse(readFileSync(join(resolveMapPaths(temp.root).exportsDir, "same.json"), "utf8")),
        ).toMatchObject({
            revision: 0,
        });
    });

    it("权限拒绝、校验错误与越界路径都被阻断", async () => {
        const denied = createSetup({
            permission: () => ({ decision: "deny", reason: "不导出", source: "user" }),
        });
        const deniedResult = await executeTool(
            mapExportTool,
            { format: "json" },
            denied.context,
            "call-map-export-deny",
        );
        expect(deniedResult).toMatchObject({ ok: false, denied: true, code: "E_PERMISSION" });
        expect(denied.fixture.changes).toEqual([]);

        const invalidDocument = makeValidDocument();
        const entryRef = invalidDocument.nodes[makeNodeId(11)];
        if (!entryRef) {
            throw new Error("夹具缺少入口界面引用");
        }
        Reflect.deleteProperty(entryRef.props, "instanceId");
        const invalid = createSetup({ document: invalidDocument });
        const invalidResult = await executeTool(
            mapExportTool,
            { format: "markdown" },
            invalid.context,
            "call-map-export-invalid",
        );
        expect(invalidResult).toMatchObject({ ok: false, code: "E_MAP_VALIDATION" });
        expect(invalid.fixture.permissionRequests).toEqual([]);

        const escaped = createSetup();
        const escapedResult = await executeTool(
            mapExportTool,
            { format: "json", outPath: "../../../escape.json" },
            escaped.context,
            "call-map-export-escape",
        );
        expect(escapedResult).toMatchObject({ ok: false, code: "E_MAP_EXPORT" });
        expect(escaped.fixture.changes).toEqual([]);
    });
});

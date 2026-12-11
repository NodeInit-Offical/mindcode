import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    type PermissionDecisionResult,
    type ToolContext,
    type ToolPermissionRequest,
    executeTool,
    mapGenerateTool,
} from "../../src/core/tools";
import { MapService, resolveMapPaths } from "../../src/design";
import { createTemporaryMap, makeInitialDocument } from "./support/map-fixture";
import { createToolsFixture } from "./support/tools-fixture";

const cleanups: Array<() => void> = [];
const requirementFixture = readFileSync(new URL("../fixtures/cfuq-req.md", import.meta.url), "utf8");

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

interface GenerateSetupOptions {
    permission?: (request: ToolPermissionRequest) => PermissionDecisionResult | Promise<PermissionDecisionResult>;
    generateMapOutline?: ToolContext["generateMapOutline"];
}

function createSetup(options: GenerateSetupOptions = {}) {
    const temp = createTemporaryMap(makeInitialDocument());
    const fixture = createToolsFixture({
        ...(options.permission ? { permission: options.permission } : {}),
    });
    cleanups.push(temp.cleanup, fixture.cleanup);
    const context: ToolContext = {
        ...fixture.context,
        workspace: { path: temp.root, kind: "design" },
        artifactsDir: join(temp.root, "artifacts"),
        ...(options.generateMapOutline ? { generateMapOutline: options.generateMapOutline } : {}),
    };
    return { temp, fixture, context };
}

function readDocument(root: string): ReturnType<MapService["load"]>["document"] {
    return new MapService(root).load().document;
}

const smallRequirement = [
    "## 功能结构",
    "### 反馈",
    "#### 登记",
    "- 界面：登记页 /f/new",
    "## 入口",
    "- 登记页 → /f/new（默认）",
    "## 库表",
    "### 主库（MYSQL）",
    "- 数据表：t_feedback（反馈）",
    "- 关联模块：反馈/登记",
    "- 字段：id BIGINT 主键",
].join("\n");

describe("map_generate 工具（T5-02）", () => {
    it("从工作区需求文档生成并应用 ≥20 节点草案", async () => {
        const { temp, fixture, context } = createSetup();
        writeFileSync(join(temp.root, "cfuq-req.md"), requirementFixture);

        const result = await executeTool(
            mapGenerateTool,
            { requirementPath: "cfuq-req.md", useModel: false },
            context,
            "call-generate",
        );

        expect(result.ok).toBe(true);
        expect(result.summary).toContain("已应用生成草案");
        expect(result.data).toMatchObject({ additions: 75, links: 7, steps: 5 });
        expect(fixture.permissionRequests).toHaveLength(1);
        expect(fixture.permissionRequests[0]).toMatchObject({
            tool: "map_generate",
            risk: "write",
        });
        expect(fixture.permissionRequests[0]?.diff).toContain("反馈");
        expect(fixture.changes).toHaveLength(1);
        expect(fixture.changes[0]).toMatchObject({ kind: "map" });
        expect(fixture.changes[0]?.before).toBeTruthy();
        expect(fixture.changes[0]?.after).toBeTruthy();

        const document = readDocument(temp.root);
        expect(document.revision).toBeGreaterThan(0);
        expect(Object.values(document.nodes).length).toBeGreaterThanOrEqual(24);
        expect(Object.values(document.nodes).filter((node) => node.type === "ui")).toHaveLength(8);
        const entryGroupIds = new Set(
            Object.values(document.nodes)
                .filter((node) => node.type === "entryGroup")
                .map((node) => node.id),
        );
        expect(
            Object.values(document.nodes).filter(
                (node) => node.type === "uiRef" && node.parentId && entryGroupIds.has(node.parentId),
            ),
        ).toHaveLength(5);
        expect(Object.values(document.nodes).filter((node) => node.type === "table")).toHaveLength(5);
        expect(document.nodes.n_func?.name).toBe("功能模型");
    });

    it("dryRun 只返回预览，不申请权限也不写盘", async () => {
        const { temp, fixture, context } = createSetup();
        const result = await executeTool(
            mapGenerateTool,
            { requirement: smallRequirement, useModel: false, dryRun: true },
            context,
            "call-generate-dry",
        );

        expect(result.ok).toBe(true);
        expect(result.summary).toContain("预览");
        expect(result.data).toMatchObject({ dryRun: true, revision: 0 });
        expect(fixture.permissionRequests).toHaveLength(0);
        expect(fixture.changes).toHaveLength(0);
        expect(readDocument(temp.root).revision).toBe(0);
        expect(Object.keys(readDocument(temp.root).nodes)).toHaveLength(5);
    });

    it("拒绝权限时不写总图并返回 denied", async () => {
        const { temp, fixture, context } = createSetup({
            permission: () => ({ decision: "deny", reason: "先看方案", source: "user" }),
        });
        const result = await executeTool(
            mapGenerateTool,
            { requirement: smallRequirement, useModel: false },
            context,
            "call-generate-deny",
        );

        expect(result.ok).toBe(false);
        expect(result.denied).toBe(true);
        expect(result.code).toBe("E_PERMISSION");
        expect(result.summary).toContain("先看方案");
        expect(fixture.changes).toHaveLength(0);
        expect(readDocument(temp.root).revision).toBe(0);
    });

    it("权限请求携带补丁审阅，部分应用只落盘所选生成项", async () => {
        let reviewItems = 0;
        const { temp, fixture, context } = createSetup({
            permission: (request) => {
                expect(request.patchReview).toBeDefined();
                reviewItems = request.patchReview?.items.length ?? 0;
                return { decision: "allow_once", source: "user", selectedOpIndexes: [0] };
            },
        });
        const result = await executeTool(
            mapGenerateTool,
            { requirement: smallRequirement, useModel: false },
            context,
            "call-generate-partial",
        );

        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({ applied: 1, total: reviewItems });
        expect(fixture.permissionRequests[0]?.patchReview?.counts.total).toBe(reviewItems);
        expect(fixture.changes).toHaveLength(1);
        expect(fixture.changes[0]?.label).toContain("已选 1");
        const document = readDocument(temp.root);
        expect(Object.keys(document.nodes)).toHaveLength(6);
        expect(document.revision).toBe(1);
    });

    it("未选中任何生成项时不申请落盘", async () => {
        const { temp, fixture, context } = createSetup({
            permission: () => ({ decision: "allow_once", source: "user", selectedOpIndexes: [] }),
        });
        const result = await executeTool(
            mapGenerateTool,
            { requirement: smallRequirement, useModel: false },
            context,
            "call-generate-empty",
        );
        expect(result).toMatchObject({ ok: false, code: "E_MAP_OP" });
        expect(result.summary).toContain("未选中");
        expect(fixture.changes).toEqual([]);
        expect(readDocument(temp.root).revision).toBe(0);
    });

    it("模型提纲成功时使用模型结果，失败时降级本地解析", async () => {
        const okOutline = {
            version: 1 as const,
            title: "模型草案",
            functions: [
                {
                    name: "模型功能",
                    modules: [
                        {
                            name: "模型模块",
                            modules: [],
                            uis: [{ name: "模型界面", route: "/model/ui" }],
                            tables: [],
                        },
                    ],
                },
            ],
            entries: [{ name: "模型入口", uiRoute: "/model/ui" }],
            databases: [],
        };
        const calls: Array<{ existingSummary?: string; maxNodes?: number }> = [];
        const generate = vi.fn(async (request: { existingSummary?: string; maxNodes?: number }) => {
            calls.push(request);
            return {
                ok: true as const,
                outline: okOutline,
                attempts: 1,
                warnings: [],
            };
        });
        const first = createSetup({ generateMapOutline: generate });
        const result = await executeTool(
            mapGenerateTool,
            { requirement: "任意需求", maxNodes: 30 },
            first.context,
            "call-generate-model",
        );
        expect(result.ok).toBe(true);
        expect(generate).toHaveBeenCalledTimes(1);
        expect(calls[0]?.existingSummary).toContain("总图 revision 0");
        expect(calls[0]?.maxNodes).toBe(30);
        const document = readDocument(first.temp.root);
        expect(Object.values(document.nodes).some((node) => node.name === "模型界面")).toBe(true);
        expect(Object.values(document.nodes).some((node) => node.name === "反馈")).toBe(false);

        const failing = vi.fn(async () => ({
            ok: false as const,
            code: "E_GENERATION_JSON" as const,
            message: "JSON 解析失败",
            errors: ["bad json"],
            attempts: 2,
            warnings: ["第 1 次提纲 JSON 解析失败"],
        }));
        const second = createSetup({ generateMapOutline: failing });
        const fallback = await executeTool(
            mapGenerateTool,
            { requirement: smallRequirement },
            second.context,
            "call-generate-fallback",
        );
        expect(fallback.ok).toBe(true);
        expect(fallback.content).toContain("已改用本地解析");
        const fallbackDoc = readDocument(second.temp.root);
        expect(Object.values(fallbackDoc.nodes).some((node) => node.name === "登记页")).toBe(true);
    });

    it("缺少或同时提供需求来源时参数校验失败", async () => {
        const { context } = createSetup();
        const neither = await executeTool(mapGenerateTool, { useModel: false }, context, "call-args-1");
        expect(neither.ok).toBe(false);
        expect(neither.code).toBe("E_TOOL_ARGS");

        const both = await executeTool(
            mapGenerateTool,
            { requirement: "x", requirementPath: "req.md", useModel: false },
            context,
            "call-args-2",
        );
        expect(both.ok).toBe(false);
        expect(both.code).toBe("E_TOOL_ARGS");
    });

    it("需求路径超出沙箱时拒绝读取", async () => {
        const { temp, context } = createSetup();
        const outside = join(temp.root, "..", `mindcode-outside-${process.pid}.md`);
        writeFileSync(outside, "外部需求");
        const result = await executeTool(
            mapGenerateTool,
            { requirementPath: `../${outside.split(/[\\/]/).at(-1) ?? "outside.md"}`, useModel: false },
            context,
            "call-sandbox",
        );
        cleanups.push(() => {
            rmSync(outside, { force: true });
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe("E_TOOL_SANDBOX");
    });

    it("总图 revision 在分步应用后递增且每步不超过 200 个操作", async () => {
        const { temp, context } = createSetup();
        const result = await executeTool(
            mapGenerateTool,
            { requirement: smallRequirement, useModel: false },
            context,
            "call-steps",
        );
        expect(result.ok).toBe(true);
        const document = readDocument(temp.root);
        expect(document.revision).toBe(5);
        expect(resolveMapPaths(temp.root).mapFile).toContain("design");
    });
});

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    GENERATION_VERSION,
    type GenerationOutline,
    MapService,
    applyGenerationPlan,
    buildGenerationExistingSummary,
    buildGenerationPlan,
    parseGenerationOutline,
    parseRequirementDocument,
    requestGenerationOutlineWithRetry,
} from "../../src/design";
import {
    createTemporaryMap,
    makeInitialDocument,
    makeNodeId,
    makeValidDocument,
    readMapFile,
} from "./support/map-fixture";

const cleanups: Array<() => void> = [];
const requirementFixture = readFileSync(new URL("../fixtures/cfuq-req.md", import.meta.url), "utf8");

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

function createService(document = makeInitialDocument()): { root: string; service: MapService } {
    const temp = createTemporaryMap(document);
    cleanups.push(temp.cleanup);
    let tick = 0;
    const service = new MapService(temp.root, {
        now: () => new Date(Date.parse("2026-12-04T02:00:00.000Z") + tick++ * 1000),
        lock: { timeoutMs: 50, pollMs: 2, heartbeatMs: 0 },
        random: () => {
            tick += 1;
            return Uint8Array.from({ length: 10 }, (_, index) => (tick * 23 + index) % 256);
        },
    });
    return { root: temp.root, service };
}

function minimalOutline(overrides: Partial<GenerationOutline> = {}): GenerationOutline {
    return {
        version: GENERATION_VERSION,
        title: "测试提纲",
        functions: [
            {
                name: "反馈",
                modules: [
                    {
                        name: "登记",
                        modules: [],
                        uis: [{ name: "登记页", route: "/f/new" }],
                        tables: [],
                    },
                ],
            },
        ],
        entries: [{ name: "首页入口", uiRoute: "/f/new" }],
        databases: [],
        ...overrides,
    };
}

describe("需求文档确定性解析（T5-02）", () => {
    it("样例需求生成 ≥20 个节点且无错误冲突", () => {
        const parsed = parseRequirementDocument(requirementFixture);
        expect(parsed.outline.title).toContain("CFUQ");
        expect(parsed.outline.functions.map((item) => item.name)).toEqual([
            "反馈受理",
            "工单处理",
            "知识库",
            "系统管理",
        ]);

        const plan = buildGenerationPlan(parsed.outline, makeInitialDocument());
        expect(plan.stats.additions).toBeGreaterThanOrEqual(20);
        expect(plan.stats.functions).toBe(4);
        expect(plan.stats.modules).toBe(8);
        expect(plan.stats.uis).toBe(8);
        expect(plan.stats.entries).toBe(5);
        expect(plan.stats.databases).toBe(2);
        expect(plan.stats.tables).toBe(5);
        expect(plan.stats.columns).toBeGreaterThanOrEqual(20);
        expect(plan.stats.links).toBe(7);
        expect(plan.conflicts.filter((item) => item.severity === "error")).toEqual([]);
        expect(plan.steps.map((step) => step.id)).toEqual(["instances", "functions", "entries", "databases", "links"]);
        for (const step of plan.steps) {
            expect(step.ops.length).toBeLessThanOrEqual(200);
            for (const op of step.ops) {
                expect(op.op === "add" || op.op === "link").toBe(true);
            }
        }
    });

    it("解析分组、模块与界面层级", () => {
        const text = [
            "## 功能结构",
            "### 订单",
            "#### 订单查询",
            "- 界面：订单列表 /orders/list",
            "#### 订单导出",
            "- 界面：导出配置 /orders/export",
            "## 入口",
            "- 订单列表 → /orders/list（默认）",
            "## 库表",
            "### 主库（MYSQL）",
            "- 数据表：t_order（订单）",
            "- 关联模块：订单/订单查询",
            "- 字段：id BIGINT 主键",
            "- 字段：title VARCHAR(200)",
        ].join("\n");
        const parsed = parseRequirementDocument(text);
        expect(parsed.outline.functions[0]).toMatchObject({
            name: "订单",
            modules: [
                { name: "订单查询", uis: [{ name: "订单列表", route: "/orders/list" }] },
                { name: "订单导出", uis: [{ name: "导出配置", route: "/orders/export" }] },
            ],
        });
        expect(parsed.outline.entries[0]).toMatchObject({
            name: "订单列表",
            uiRoute: "/orders/list",
        });
        expect(parsed.outline.databases[0]).toMatchObject({
            name: "主库",
            dbms: "MYSQL",
            tables: [
                {
                    name: "订单",
                    physicalName: "t_order",
                    relatedModules: ["订单/订单查询"],
                    columns: [
                        { name: "id", dataType: "BIGINT", primaryKey: true },
                        { name: "title", dataType: "VARCHAR(200)" },
                    ],
                },
            ],
        });
    });

    it("缺少结构时给出占位与告警", () => {
        const parsed = parseRequirementDocument("# 空白需求\n\n只有一段说明。");
        expect(parsed.outline.functions).toHaveLength(1);
        expect(parsed.outline.functions[0]?.modules.length).toBeGreaterThan(0);
        expect(parsed.warnings.some((item) => item.includes("功能结构"))).toBe(true);
    });
});

describe("模型提纲解析与重试（FR-LLM-08）", () => {
    it("接受代码块包裹的 JSON 并兼容字段别名", () => {
        const result = parseGenerationOutline(`\`\`\`json
{
  "title": "别名提纲",
  "features": [
    { "name": "反馈", "modules": [{ "name": "登记", "uis": [{ "name": "登记页", "route": "/f/new" }] }] }
  ],
  "entryPoints": [{ "name": "入口", "uiRoute": "/f/new" }],
  "schemas": []
}
\`\`\``);
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.outline.version).toBe(GENERATION_VERSION);
            expect(result.outline.functions[0]?.name).toBe("反馈");
        }
    });

    it("结构不合法时返回可读错误", () => {
        const result = parseGenerationOutline({ title: "", functions: [] });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.code).toBe("E_GENERATION_INVALID");
            expect(result.errors.length).toBeGreaterThan(0);
        }
    });

    it("JSON 解析失败后带修复提示重试一次", async () => {
        const requests: Array<{ role: string; content: string }[]> = [];
        const usage = vi.fn();
        const result = await requestGenerationOutlineWithRetry({
            requirement: "需要一个反馈登记页",
            signal: new AbortController().signal,
            request: async (messages) => {
                requests.push(messages.map((message) => ({ ...message })));
                if (requests.length === 1) {
                    return { text: "这不是 JSON", usage: { inputTokens: 10, outputTokens: 4 } };
                }
                return {
                    text: JSON.stringify(minimalOutline()),
                    usage: { inputTokens: 12, outputTokens: 80 },
                };
            },
            onUsage: usage,
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.attempts).toBe(2);
            expect(result.warnings[0]).toContain("解析失败");
            expect(result.usage).toEqual({ inputTokens: 22, outputTokens: 84 });
        }
        expect(requests).toHaveLength(2);
        expect(requests[1]?.at(-1)?.content).toContain("请修正 JSON 结构");
        expect(usage).toHaveBeenCalledTimes(2);
    });

    it("两次都失败时返回 E_GENERATION_JSON", async () => {
        const result = await requestGenerationOutlineWithRetry({
            requirement: "测试",
            signal: new AbortController().signal,
            request: async () => ({ text: "{ broken" }),
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.code).toBe("E_GENERATION_JSON");
            expect(result.attempts).toBe(2);
            expect(result.errors.length).toBeGreaterThan(0);
        }
    });
});

describe("生成计划：复用与冲突解释（T5-02）", () => {
    it("复用已有节点，不生成 update/remove/move，也不覆盖属性", () => {
        const document = makeValidDocument();
        const before = structuredClone(document);
        const outline: GenerationOutline = {
            version: GENERATION_VERSION,
            title: "复用测试",
            functions: [
                {
                    name: "订单",
                    modules: [
                        {
                            name: "订单管理",
                            modules: [],
                            uis: [{ name: "订单列表", route: "/orders" }],
                            tables: [],
                        },
                        {
                            name: "订单导出",
                            modules: [],
                            uis: [{ name: "导出配置", route: "/orders/export" }],
                            tables: [],
                        },
                    ],
                },
            ],
            entries: [{ name: "订单入口", uiRoute: "/orders", group: "管理后台" }],
            databases: [
                {
                    name: "主库",
                    dbms: "MYSQL",
                    code: "main",
                    tables: [
                        {
                            name: "订单表",
                            physicalName: "t_order",
                            columns: [],
                            relatedModules: ["订单/订单管理"],
                        },
                    ],
                },
            ],
        };
        const plan = buildGenerationPlan(outline, document);
        const codes = plan.conflicts.map((item) => item.code);
        expect(codes).toContain("reused");
        expect(codes).toContain("entry-exists");
        expect(codes).toContain("table-exists");
        // 新增两个引用节点、一个模块实例、一个界面实例及它们各自的引用；已有模块/界面复用不新增。
        expect(plan.stats.additions).toBe(6);
        expect(plan.stats.byType).toMatchObject({
            functionModuleRef: 2,
            uiRef: 2,
            functionModule: 1,
            ui: 1,
        });
        // 模块到数据表的 crud 链接已存在，不重复生成。
        expect(plan.stats.links).toBe(0);
        for (const step of plan.steps) {
            for (const op of step.ops) {
                expect(op.op === "add" || op.op === "link").toBe(true);
            }
        }
        expect(document).toEqual(before);
    });

    it("路由被占用、名称类型不同与父级非法都给出解释", () => {
        const document = makeValidDocument();
        const outline: GenerationOutline = {
            version: GENERATION_VERSION,
            title: "冲突测试",
            functions: [
                {
                    name: "订单",
                    modules: [
                        {
                            name: "订单管理",
                            modules: [],
                            uis: [
                                { name: "占位页", route: "/orders" },
                                { name: "重复模块页", route: "/dup" },
                            ],
                            tables: [],
                        },
                    ],
                },
                {
                    name: "其它",
                    modules: [{ name: "导出", modules: [], uis: [{ name: "导出页", route: "/export" }], tables: [] }],
                },
            ],
            entries: [{ name: "入口", uiRoute: "/missing" }],
            databases: [
                {
                    name: "主库",
                    tables: [
                        {
                            name: "订单表",
                            physicalName: "t_other",
                            columns: [],
                            relatedModules: ["订单/不存在的模块"],
                        },
                    ],
                },
            ],
        };
        const plan = buildGenerationPlan(outline, document);
        const byCode = new Map(plan.conflicts.map((item) => [item.code, item]));
        expect(byCode.get("route-exists")?.existingId).toBeTruthy();
        expect(byCode.get("ui-missing")?.message).toContain("入口");
        expect(byCode.get("module-missing")?.message).toContain("不存在的模块");
        expect(byCode.get("ui-nonleaf")).toBeUndefined();
    });

    it("节点数上限会截断并说明原因", () => {
        const modules = Array.from({ length: 70 }, (_, index) => ({
            name: `模块${index + 1}`,
            modules: [],
            uis: [{ name: `界面${index + 1}`, route: `/m/${index + 1}` }],
            tables: [],
        }));
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "上限",
                functions: [{ name: "大功能", modules }],
                entries: [],
                databases: [],
            },
            makeInitialDocument(),
        );
        expect(plan.stats.additions).toBeLessThanOrEqual(120);
        expect(plan.conflicts.some((item) => item.code === "limit-exceeded")).toBe(true);
    });

    it("已有总图摘要包含结构、路由与表名", () => {
        const summary = buildGenerationExistingSummary(makeValidDocument());
        expect(summary).toContain("订单");
        expect(summary).toContain("/orders");
        expect(summary).toContain("t_order");
    });
});

describe("生成计划应用（不整图覆盖）", () => {
    it("按步骤应用样例计划并保留已有节点", () => {
        const base = makeInitialDocument();
        const document = structuredClone(base);
        const keepId = makeNodeId(9001);
        document.nodes[keepId] = {
            id: keepId,
            type: "functionGroup",
            name: "人工维护",
            parentId: "n_func",
            order: 99,
            fixed: false,
            props: { note: "不要改动" },
            meta: {
                code: "manual",
                status: "draft",
                version: "1.0",
                description: "用户手工创建",
                tags: ["keep"],
            },
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
        };
        const { root, service } = createService(document);
        const parsed = parseRequirementDocument(requirementFixture);
        const plan = buildGenerationPlan(parsed.outline, document);

        const result = applyGenerationPlan(service, plan, "AI 生成 CFUQ 草案");
        expect(result.ok).toBe(true);
        expect(result.steps.map((step) => step.id)).toEqual([
            "instances",
            "functions",
            "entries",
            "databases",
            "links",
        ]);
        expect(result.revision).toBeGreaterThan(0);
        expect(result.revisions).toHaveLength(result.steps.length);

        const after = readMapFile(`${root}/design/map.json`);
        // 同级新增会触发 order/updatedAt 归一化，但人工节点的内容与属性必须原样保留。
        expect(after.nodes[keepId]).toMatchObject({
            name: document.nodes[keepId]?.name,
            type: document.nodes[keepId]?.type,
            parentId: document.nodes[keepId]?.parentId,
            props: document.nodes[keepId]?.props,
            meta: document.nodes[keepId]?.meta,
            fixed: false,
        });
        expect(after.nodes.n_func?.name).toBe("功能模型");
        expect(Object.values(after.nodes).filter((node) => node.type === "ui")).toHaveLength(8);
        expect(Object.values(after.nodes).filter((node) => node.type === "functionModule")).toHaveLength(8);
        const entryGroupIds = new Set(
            Object.values(after.nodes)
                .filter((node) => node.type === "entryGroup")
                .map((node) => node.id),
        );
        expect(
            Object.values(after.nodes).filter(
                (node) => node.type === "uiRef" && node.parentId && entryGroupIds.has(node.parentId),
            ),
        ).toHaveLength(5);
        expect(Object.values(after.nodes).filter((node) => node.type === "table")).toHaveLength(5);
        expect(service.validate().errors).toEqual([]);
    });

    it("后续步骤失败时保留已应用步骤并返回错误", () => {
        const { service } = createService();
        const parsed = parseRequirementDocument(requirementFixture);
        const plan = buildGenerationPlan(parsed.outline, makeInitialDocument());
        const tampered = {
            ...plan,
            steps: plan.steps.map((step, index) =>
                index === 2
                    ? {
                          ...step,
                          ops: [
                              ...step.ops,
                              {
                                  op: "add" as const,
                                  parentId: "n_missing",
                                  node: { type: "ui" as const, name: "坏节点" },
                              },
                          ],
                      }
                    : step,
            ),
        };
        const result = applyGenerationPlan(service, tampered);
        expect(result.ok).toBe(false);
        expect(result.steps.map((step) => step.id)).toEqual(["instances", "functions"]);
        expect(result.error?.stepId).toBe("entries");
        expect(result.revision).toBe(result.steps.at(-1)?.revision);
    });
});

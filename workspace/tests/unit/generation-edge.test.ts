import { describe, expect, it } from "vitest";
import {
    GENERATION_VERSION,
    buildGenerationExistingSummary,
    buildGenerationMessages,
    buildGenerationPlan,
    parseGenerationOutline,
    parseRequirementDocument,
    requestGenerationOutlineWithRetry,
} from "../../src/design";
import { makeInitialDocument, makeValidDocument } from "./support/map-fixture";

describe("需求文档解析 · 条目与表格边界", () => {
    it("识别括号/箭头/空格路由、默认标记、分组/模块条目与重复项", () => {
        const text = [
            "# 会员需求",
            "## 功能结构",
            "### 会员",
            "#### 会员管理",
            "- 界面：会员页（/members）",
            "#### 会员导出",
            "- 会员导出 -> /members/export",
            "#### 会员导入",
            "- 会员导入 /members/import",
            "### 报表",
            "- 功能结构：统计",
            "- 功能结构：统计",
            "- 模块：日报",
            "- 模块：日报",
            "- 界面：日报页 /reports/daily",
            "- 界面：日报页 /reports/daily",
            "- 界面：",
            "### 空组",
            "### 普通组",
            "- 普通条目",
            "## 入口",
            "- 入口：",
            "- 会员页（默认）",
            "- 会员页",
            "## 库表",
            "### 主库（MYSQL）",
            "### 主库（MYSQL）",
            "- 表：t_member（会员）",
            "- 关联模块：会员/会员管理，报表/日报",
            "- 物理名：t_member_v2",
            "- 字段：id BIGINT 主键 可空",
            "- 字段：id BIGINT",
            "- 字段：",
            "  - status VARCHAR(20)",
            "- 表：会员档案（t_profile）",
            "- 表：会员档案 t_profile2",
            "- 表：t_order 订单表",
            "- 表：孤立表单",
            "- 表：",
            "## 数据库",
            "### 空库（PG）",
        ].join("\n");
        const parsed = parseRequirementDocument(text, { title: "  " });
        expect(parsed.outline.title).toBe("会员需求");
        expect(parsed.outline.functions.map((group) => group.name)).toEqual(["会员", "报表", "统计", "空组", "普通组"]);
        const member = parsed.outline.functions[0];
        expect(member?.modules.map((module) => module.name)).toEqual(["会员管理", "会员导出", "会员导入"]);
        expect(member?.modules[0]?.uis).toEqual([{ name: "会员页", route: "/members" }]);
        expect(member?.modules[1]?.uis).toEqual([{ name: "会员导出", route: "/members/export" }]);
        expect(member?.modules[2]?.uis).toEqual([{ name: "会员导入", route: "/members/import" }]);
        expect(parsed.outline.functions[1]?.modules[0]?.name).toBe("需求整理");
        const stats = parsed.outline.functions[2];
        expect(stats?.modules.map((module) => module.name)).toEqual(["日报"]);
        expect(stats?.modules[0]?.uis).toEqual([{ name: "日报页", route: "/reports/daily" }]);
        expect(parsed.outline.functions[3]?.modules[0]?.name).toBe("需求整理");
        expect(parsed.outline.functions[4]?.modules.map((module) => module.name)).toEqual(["普通条目"]);

        expect(parsed.outline.entries).toEqual([{ name: "会员页", uiName: "会员页" }]);
        const database = parsed.outline.databases[0];
        expect(database?.name).toBe("主库");
        expect(database?.dbms).toBe("MYSQL");
        expect(database?.tables).toHaveLength(5);
        expect(database?.tables[0]).toMatchObject({
            name: "会员",
            physicalName: "t_member_v2",
            relatedModules: ["会员/会员管理", "报表/日报"],
            columns: [
                { name: "id", dataType: "BIGINT", primaryKey: true, nullable: true },
                { name: "status", dataType: "VARCHAR(20)" },
            ],
        });
        expect(database?.tables[1]).toMatchObject({ name: "会员档案", physicalName: "t_profile" });
        expect(database?.tables[2]).toMatchObject({ name: "会员档案", physicalName: "t_profile2" });
        expect(database?.tables[3]).toMatchObject({ name: "订单表", physicalName: "t_order" });
        expect(database?.tables[4]).toMatchObject({ name: "孤立表单", physicalName: "t_table_5" });
        expect(parsed.outline.databases[1]).toMatchObject({ name: "空库", dbms: "PG", tables: [] });
        expect(parsed.warnings.some((item) => item.includes("空库"))).toBe(true);
    });

    it("入口不再标记默认，解析出的条目保持一致", () => {
        const parsed = parseRequirementDocument(["## 入口", "- 会员页 /members", "- 报表页 /reports"].join("\n"));
        expect(parsed.outline.entries).toEqual([
            { name: "会员页", uiRoute: "/members" },
            { name: "报表页", uiRoute: "/reports" },
        ]);
        expect(parsed.outline.entries.some((entry) => "isDefault" in entry)).toBe(false);
    });

    it("解析表格物理名与数据库标题缺失时的主库回退", () => {
        const parsed = parseRequirementDocument(["## 库表", "- 表：孤立表", "- 字段：id BIGINT"].join("\n"));
        expect(parsed.outline.databases[0]).toMatchObject({ name: "主库", dbms: "MYSQL" });
        expect(parsed.outline.databases[0]?.tables[0]).toMatchObject({ name: "孤立表", physicalName: "t_table_1" });
    });
});

describe("提纲解析与提示词预算", () => {
    it("非对象输入返回结构错误，非 JSON 字符串返回 JSON 错误", () => {
        const invalid = parseGenerationOutline(null);
        expect(invalid.ok).toBe(false);
        if (!invalid.ok) {
            expect(invalid.code).toBe("E_GENERATION_INVALID");
        }
        const broken = parseGenerationOutline("not-json");
        expect(broken.ok).toBe(false);
        if (!broken.ok) {
            expect(broken.code).toBe("E_GENERATION_JSON");
        }
    });

    it("需求与已有总图摘要按预算截断，并标注空总图", () => {
        const long = buildGenerationMessages({
            requirement: "需".repeat(24_001),
            title: " 会员 ",
            existingSummary: "总".repeat(4_001),
            maxNodes: 42,
        });
        expect(long).toHaveLength(2);
        expect(long[0]?.role).toBe("system");
        expect(long[1]?.content).toContain("需求名称：会员");
        expect(long[1]?.content).toContain("最多新增节点：42");
        expect(long[1]?.content).toContain("已按生成预算截断");
        expect((long[1]?.content.match(/已按生成预算截断/g) ?? []).length).toBe(2);

        const empty = buildGenerationMessages({ requirement: "  需要一个页面  " });
        expect(empty[1]?.content).toContain("已有总图：空");
        expect(empty[1]?.content).toContain("未提供（请从文档中提取）");
    });

    it("已有总图摘要遵守行数上限", () => {
        const summary = buildGenerationExistingSummary(makeValidDocument(), 2);
        expect(summary.split("\n")).toHaveLength(2);
        expect(summary).toContain("总图 revision 0");
    });
});

describe("提纲请求 · 错误与取消", () => {
    it("Provider 错误返回 E_GENERATION_REQUEST，取消返回 E_GENERATION_ABORTED", async () => {
        const failed = await requestGenerationOutlineWithRetry({
            requirement: "测试",
            signal: new AbortController().signal,
            request: async () => {
                throw new Error("网络中断");
            },
        });
        expect(failed.ok).toBe(false);
        if (!failed.ok) {
            expect(failed.code).toBe("E_GENERATION_REQUEST");
            expect(failed.message).toBe("网络中断");
        }

        const stringError = await requestGenerationOutlineWithRetry({
            requirement: "测试",
            signal: new AbortController().signal,
            request: async () => {
                throw "字符串错误";
            },
        });
        expect(stringError.ok).toBe(false);
        if (!stringError.ok) {
            expect(stringError.message).toBe("字符串错误");
        }

        const controller = new AbortController();
        controller.abort();
        const aborted = await requestGenerationOutlineWithRetry({
            requirement: "测试",
            signal: controller.signal,
            request: async () => {
                throw new Error("aborted");
            },
        });
        expect(aborted.ok).toBe(false);
        if (!aborted.ok) {
            expect(aborted.code).toBe("E_GENERATION_ABORTED");
            expect(aborted.attempts).toBe(1);
        }
    });

    it("重试次数被限制在 1–3 次", async () => {
        const result = await requestGenerationOutlineWithRetry({
            requirement: "测试",
            signal: new AbortController().signal,
            maxAttempts: 9,
            request: async () => ({ text: "{ broken" }),
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.attempts).toBe(3);
            expect(result.warnings).toHaveLength(3);
        }
    });
});

describe("生成计划 · 冲突与链接边界", () => {
    it("缺失固定父级时记录冲突且不产生操作", () => {
        const missing = structuredClone(makeInitialDocument());
        Reflect.deleteProperty(missing.nodes, "n_func");
        Reflect.deleteProperty(missing.nodes, "n_db");
        Reflect.deleteProperty(missing.nodes, "n_entry");
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "缺失父级",
                functions: [{ name: "反馈", modules: [{ name: "登记", modules: [], uis: [], tables: [] }] }],
                entries: [{ name: "入口", uiRoute: "/f/new" }],
                databases: [{ name: "库", tables: [] }],
            },
            missing,
        );
        const codes = plan.conflicts.map((item) => item.code);
        expect(codes).toContain("invalid-parent");
        expect(codes).toContain("ui-missing");
        expect(plan.stats.additions).toBe(0);
        expect(plan.stats.links).toBe(0);
    });

    it("空名称与非法 id 跳过节点并说明原因", () => {
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "非法节点",
                functions: [
                    { name: "\u0001", modules: [{ name: "子模块", modules: [], uis: [], tables: [] }] },
                    { name: "坏 id 组", modules: [] },
                ],
                entries: [],
                databases: [{ name: "库", tables: [] }],
            },
            makeInitialDocument(),
            { newId: () => "bad-id" },
        );
        expect(plan.conflicts.some((item) => item.code === "invalid-node" && item.message.includes("名称为空"))).toBe(
            true,
        );
        expect(
            plan.conflicts.some((item) => item.code === "invalid-node" && item.message.includes("无法生成唯一节点 id")),
        ).toBe(true);
        expect(plan.stats.additions).toBe(0);
    });

    it("父级类型不合法与名称同类型不同都跳过", () => {
        const document = structuredClone(makeValidDocument());
        const group = Object.values(document.nodes).find((node) => node.type === "functionGroup");
        if (!group) {
            throw new Error("夹具缺少功能结构");
        }
        document.nodes[group.id] = { ...group, type: "ui", props: { route: "/conflict" } };
        const databaseBranch = document.nodes.n_db;
        if (!databaseBranch) {
            throw new Error("夹具缺少库表分支");
        }
        document.nodes.n_db = { ...databaseBranch, type: "table", props: { physicalName: "t_branch" } };
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "类型冲突",
                functions: [
                    {
                        name: group.name,
                        modules: [{ name: "新模块", modules: [], uis: [], tables: [] }],
                    },
                ],
                entries: [],
                databases: [{ name: "新库", tables: [{ name: "新表", columns: [], relatedModules: [] }] }],
            },
            document,
        );
        expect(plan.conflicts.some((item) => item.code === "name-exists")).toBe(true);
        expect(plan.conflicts.some((item) => item.message.includes("不能作为"))).toBe(true);
    });

    it("界面冲突：非末级挂 UI、缺少路由、路由占用与同节点复用", () => {
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "界面冲突",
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
                                name: "非末级",
                                modules: [{ name: "子模块", modules: [], uis: [], tables: [] }],
                                uis: [{ name: "订单列表", route: "/orders" }],
                                tables: [],
                            },
                            { name: "无路由", modules: [], uis: [{ name: "坏界面", route: "bad" }], tables: [] },
                            { name: "占位", modules: [], uis: [{ name: "占位页", route: "/orders" }], tables: [] },
                        ],
                    },
                ],
                entries: [],
                databases: [],
            },
            makeValidDocument(),
        );
        const codes = plan.conflicts.map((item) => item.code);
        expect(codes).toContain("ui-nonleaf");
        expect(codes).toContain("invalid-node");
        expect(codes).toContain("reused");
        expect(codes).toContain("route-exists");
    });

    it("入口按 UI 名称解析，缺失目标与重复引用给出告警", () => {
        const document = structuredClone(makeValidDocument());
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "入口解析",
                functions: [{ name: "订单", modules: [{ name: "订单管理", modules: [], uis: [], tables: [] }] }],
                entries: [
                    { name: "订单入口", uiName: "订单列表" },
                    { name: "缺失入口", uiName: "不存在" },
                    { name: "新入口", uiRoute: "/orders" },
                ],
                databases: [],
            },
            document,
        );
        const codes = plan.conflicts.map((item) => item.code);
        expect(codes).toContain("entry-exists");
        expect(codes).toContain("ui-missing");
        expect(plan.stats.entries).toBe(1);
        const entryGroups = plan.steps
            .flatMap((step) => step.ops)
            .filter((op) => op.op === "add" && op.node.type === "entryGroup");
        expect(entryGroups).toHaveLength(1);
        expect(entryGroups[0]?.op === "add" ? entryGroups[0].node.name : null).toBe("入口分组");
    });

    it("库表按物理名或名称复用，模块关联表生成 crud 并报告缺失", () => {
        const plan = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "表关联",
                functions: [
                    {
                        name: "订单",
                        modules: [
                            { name: "订单管理", modules: [], uis: [], tables: [] },
                            { name: "新报表", modules: [], uis: [], tables: ["t_order", "t_missing"] },
                        ],
                    },
                ],
                entries: [],
                databases: [
                    {
                        name: "主库",
                        tables: [
                            {
                                name: "订单表",
                                physicalName: "t_other",
                                columns: [{ name: "id" }],
                                relatedModules: ["新报表", "不存在的组/缺失模块"],
                            },
                        ],
                    },
                    {
                        name: "\u0001",
                        tables: [],
                    },
                ],
            },
            makeValidDocument(),
        );
        const codes = plan.conflicts.map((item) => item.code);
        expect(codes).toContain("table-exists");
        expect(codes).toContain("table-missing");
        expect(codes).toContain("invalid-node");
        expect(codes).toContain("module-missing");
        expect(plan.stats.tables).toBe(0);
        expect(plan.stats.links).toBeGreaterThan(0);
    });

    it("链接类型不合法与链接上限会阻断关系", () => {
        const invalidEndpoint = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "非法链接",
                functions: [{ name: "订单", modules: [{ name: "订单管理", modules: [], uis: [], tables: [] }] }],
                entries: [],
                databases: [
                    {
                        name: "主库",
                        tables: [{ name: "订单表", columns: [], relatedModules: ["订单"] }],
                    },
                ],
            },
            makeValidDocument(),
        );
        expect(invalidEndpoint.conflicts.some((item) => item.message.includes("不能连接"))).toBe(true);

        const limited = buildGenerationPlan(
            {
                version: GENERATION_VERSION,
                title: "链接上限",
                functions: [
                    {
                        name: "新组",
                        modules: [
                            {
                                name: "新模块",
                                modules: [],
                                uis: [{ name: "新页面", route: "/new-page" }],
                                tables: [],
                            },
                        ],
                    },
                ],
                entries: [],
                databases: [
                    {
                        name: "新库",
                        tables: [
                            {
                                name: "新表",
                                physicalName: "t_new",
                                columns: [],
                                relatedModules: ["新组/新模块"],
                            },
                        ],
                    },
                ],
            },
            makeInitialDocument(),
            { maxLinks: 0 },
        );
        expect(limited.conflicts.some((item) => item.message.includes("链接上限"))).toBe(true);
    });
});

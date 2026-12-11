import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readWorkspaceMetadata } from "../../src/core/workspaces";
import {
    MapError,
    MapService,
    exportMapDdl,
    exportMapDocument,
    exportMapJson,
    exportMapMarkdown,
    exportMapMermaid,
    mapExportFileName,
    parseMapDocument,
    readMapStorage,
    resolveMapPaths,
    scopeMapDocument,
    validateMapDocument,
} from "../../src/design";
import {
    createTemporaryMap,
    makeLink,
    makeLinkId,
    makeNode,
    makeNodeId,
    makeValidDocument,
} from "./support/map-fixture";

/** 1×1 透明 PNG；只用于写盘校验，不用于视觉断言。 */
const ONE_PIXEL_PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

function createTemp(document = makeValidDocument()) {
    const temp = createTemporaryMap(document);
    cleanups.push(temp.cleanup);
    return temp;
}

function nodeByName(document: ReturnType<typeof makeValidDocument>, name: string) {
    const node = Object.values(document.nodes).find((item) => item.name === name);
    if (!node) {
        throw new Error(`夹具缺少节点：${name}`);
    }
    return node;
}

function breakEntryReference(document: ReturnType<typeof makeValidDocument>): void {
    const entryRef = document.nodes[makeNodeId(11)];
    if (!entryRef) {
        throw new Error("夹具缺少入口界面引用");
    }
    Reflect.deleteProperty(entryRef.props, "instanceId");
}

describe("总图导出 · 纯函数", () => {
    it("JSON 往返无损", () => {
        const document = makeValidDocument();
        const entryGroup = nodeByName(document, "管理后台");
        const extraRefId = makeNodeId(50);
        document.nodes[extraRefId] = makeNode({
            id: extraRefId,
            type: "uiRef",
            name: "订单列表",
            parentId: entryGroup.id,
            order: 1,
            props: { instanceId: makeNodeId(3) },
        });
        document.links[makeLinkId(50)] = makeLink({
            id: makeLinkId(50),
            type: "navigates",
            from: makeNodeId(11),
            to: extraRefId,
            props: { trigger: "click" },
        });
        const text = exportMapJson(document);
        const parsed = parseMapDocument(text);
        expect(parsed).toEqual(document);
    });

    it("Markdown 包含三分支大纲与链接说明", () => {
        const document = makeValidDocument();
        const markdown = exportMapMarkdown(document, { generatedAt: "2026-12-03T00:00:00.000Z" });
        expect(markdown).toContain("# 测试项目");
        expect(markdown).toContain("## 功能模型");
        expect(markdown).toContain("## 入口模型");
        expect(markdown).toContain("## 库表模型");
        expect(markdown).toContain("订单列表");
        expect(markdown).toContain("管理后台");
        expect(markdown).toContain("（无）");
        expect(markdown).toContain("生成时间：2026-12-03T00:00:00.000Z");
    });

    it("Markdown 可选附上警告", () => {
        const document = makeValidDocument();
        const markdown = exportMapMarkdown(document, {
            warnings: [
                {
                    rule: "W-02",
                    severity: "warning",
                    message: "UI 未被引用",
                    path: "nodes.n_test",
                    nodeId: "n_test",
                },
            ],
        });
        expect(markdown).toContain("## 校验警告");
        expect(markdown).toContain("W-02：UI 未被引用");
    });

    it("Mermaid 输出可粘贴的关系图", () => {
        const document = makeValidDocument();
        const module = Object.values(document.nodes).find((node) => node.type === "functionModule");
        if (!module) {
            throw new Error("夹具缺少功能模块节点");
        }
        document.nodes.n_point_export = makeNode({
            id: "n_point_export",
            type: "functionPoint",
            name: "查询订单",
            parentId: module.id,
            order: 0,
        });
        const mermaid = exportMapMermaid(document);
        expect(mermaid.startsWith("flowchart TD\n")).toBe(true);
        expect(mermaid).toContain('n_root["测试项目\\n项目"]');
        expect(mermaid).toContain("n_root --> n_func");
        expect(mermaid).toContain("classDef fixed");
        expect(mermaid).toContain("classDef mcFunctionModule fill:#fff3bf,stroke:#d97706");
        expect(mermaid).toContain("classDef mcFunctionPoint fill:#ffffff,stroke:#eab308");
        expect(mermaid).toContain("classDef mcUi fill:#dcfce7,stroke:#16a34a");
        expect(mermaid).toMatch(/class .* mcFunctionModule;/);
        expect(mermaid).toMatch(/class .* mcFunctionPoint;/);
        expect(mermaid).toContain("mcUi;");
    });

    it("DDL 输出 MySQL 表、字段、主键、索引与外键", () => {
        const document = makeValidDocument();
        const table = nodeByName(document, "订单表");
        const database = nodeByName(document, "主库");
        const targetTableId = makeNodeId(60);
        document.nodes[targetTableId] = makeNode({
            id: targetTableId,
            type: "table",
            name: "客户表",
            parentId: database.id,
            order: 1,
            props: { physicalName: "t_customer" },
        });
        document.nodes[makeNodeId(61)] = makeNode({
            id: makeNodeId(61),
            type: "column",
            name: "name",
            parentId: targetTableId,
            order: 0,
            props: { name: "name", dataType: "varchar", length: 64, primaryKey: true },
        });
        document.nodes[makeNodeId(62)] = makeNode({
            id: makeNodeId(62),
            type: "index",
            name: "idx_order_status",
            parentId: table.id,
            order: 1,
            props: { name: "idx_order_status", columns: ["id"], unique: false },
        });
        document.links[makeLinkId(60)] = makeLink({
            id: makeLinkId(60),
            type: "fk",
            from: table.id,
            to: targetTableId,
            props: { fromColumns: ["id"], toColumns: ["name"], onDelete: "cascade", onUpdate: "restrict" },
        });

        const ddl = exportMapDdl(document, { generatedAt: "2026-12-03T00:00:00.000Z" });
        expect(ddl).toContain("-- MindCode 总图 DDL（MySQL 方言，仅导出，不执行）");
        expect(ddl).toContain("CREATE TABLE `t_order` (");
        expect(ddl).toContain("`id` bigint NOT NULL");
        expect(ddl).toContain("PRIMARY KEY (`id`)");
        expect(ddl).toContain("KEY `idx_order_status` (`id`)");
        expect(ddl).toContain("CREATE TABLE `t_customer` (");
        expect(ddl).toContain("`name` varchar(64) NOT NULL");
        expect(ddl).toContain("ALTER TABLE `t_order` ADD CONSTRAINT `fk_");
        expect(ddl).toContain("FOREIGN KEY (`id`) REFERENCES `t_customer` (`name`)");
        expect(ddl).toContain("ON DELETE CASCADE");
        expect(ddl).toContain("ON UPDATE RESTRICT");
    });

    it("exportMapDocument 返回扩展名与文件名", () => {
        const document = makeValidDocument();
        expect(exportMapDocument(document, "json").extension).toBe("json");
        expect(exportMapDocument(document, "markdown").fileName).toBe("map-rev0.md");
        expect(exportMapDocument(document, "mermaid").extension).toBe("mmd");
        expect(exportMapDocument(document, "ddl").extension).toBe("sql");
    });

    it("范围投影只保留根节点、目标分支与后代", () => {
        const document = makeValidDocument();
        const scoped = scopeMapDocument(document, "function");
        expect(scoped.nodes.n_root).toBeDefined();
        expect(scoped.nodes.n_func).toBeDefined();
        expect(scoped.nodes.n_entry).toBeUndefined();
        expect(scoped.nodes.n_db).toBeUndefined();
        expect(Object.values(scoped.links).some((link) => link.to === nodeByName(document, "订单表").id)).toBe(false);

        const entryScope = scopeMapDocument(document, "entry");
        expect(entryScope.nodes.n_entry).toBeDefined();
        expect(entryScope.nodes.n_func).toBeUndefined();
    });

    it("Markdown/Mermaid 按范围裁剪评审稿", () => {
        const document = makeValidDocument();
        const markdown = exportMapDocument(document, "markdown", {
            scope: "entry",
            generatedAt: "2026-12-03T00:00:00.000Z",
        }).content;
        expect(markdown).toContain("## 入口模型");
        expect(markdown).toContain("管理后台");
        expect(markdown).not.toContain("## 功能模型");
        expect(markdown).not.toContain("## 库表模型");
        expect(markdown).toContain("订单列表");

        const mermaid = exportMapDocument(document, "mermaid", { scope: "table" }).content;
        expect(mermaid).toContain("订单表");
        expect(mermaid).not.toContain("管理后台");
    });

    it("JSON 范围固定全量，文件名带范围或单表后缀", () => {
        const document = makeValidDocument();
        const json = exportMapDocument(document, "json", { scope: "function" });
        expect(parseMapDocument(json.content)).toEqual(document);
        expect(json.fileName).toBe("map-rev0.json");

        const tableId = nodeByName(document, "订单表").id;
        expect(mapExportFileName(document, "markdown", { scope: "function" })).toBe("map-rev0-function.md");
        expect(mapExportFileName(document, "mermaid", { scope: "entry" })).toBe("map-rev0-entry.mmd");
        expect(mapExportFileName(document, "ddl", { scope: "table" })).toBe("map-rev0-table.sql");
        expect(mapExportFileName(document, "ddl", { tableId })).toBe("map-rev0-t_order.sql");
        expect(exportMapDocument(document, "ddl", { tableIds: [tableId] }).fileName).toBe("map-rev0-t_order.sql");
    });

    it("单表 DDL 只输出指定表并保留其外键", () => {
        const document = makeValidDocument();
        const table = nodeByName(document, "订单表");
        const database = nodeByName(document, "主库");
        const customerId = makeNodeId(70);
        const customerColumnId = makeNodeId(71);
        document.nodes[customerId] = makeNode({
            id: customerId,
            type: "table",
            name: "客户表",
            parentId: database.id,
            order: 1,
            props: { physicalName: "t_customer" },
        });
        document.nodes[customerColumnId] = makeNode({
            id: customerColumnId,
            type: "column",
            name: "id",
            parentId: customerId,
            order: 0,
            props: { name: "id", dataType: "bigint", primaryKey: true },
        });
        document.links[makeLinkId(70)] = makeLink({
            id: makeLinkId(70),
            type: "fk",
            from: table.id,
            to: customerId,
            props: { fromColumns: ["id"], toColumns: ["id"] },
        });

        const ddl = exportMapDdl(document, { tableIds: [table.id] });
        expect(ddl).toContain("CREATE TABLE `t_order` (");
        expect(ddl).not.toContain("CREATE TABLE `t_customer`");
        expect(ddl).toContain("REFERENCES `t_customer`");
    });
});

describe("示例工作区 · cfuq-demo", () => {
    const root = fileURLToPath(new URL("../../resources/examples/cfuq-demo", import.meta.url));

    it("元数据与总图可打开、校验 0 错误 0 警告并可导出四种文本", () => {
        const state = readWorkspaceMetadata(root);
        expect(state.status).toBe("loaded");
        expect(state.readOnly).toBe(false);
        expect(state.warnings).toEqual([]);
        expect(state.metadata?.kind).toBe("design");
        expect(state.metadata?.name).toBe("CFUQ 晨风面料仓库（示例）");

        const document = readMapStorage(resolveMapPaths(root)).document;
        const report = validateMapDocument(document);
        expect(report.errors).toEqual([]);
        expect(report.warnings).toEqual([]);
        // 示例工作区会随用户体验持续增补（用户可直接在应用里新增节点），
        // 这里校验基线内容仍在，不把演示数据总量写死。
        expect(Object.keys(document.nodes).length).toBeGreaterThanOrEqual(70);
        expect(Object.keys(document.links).length).toBeGreaterThanOrEqual(15);
        const points = Object.values(document.nodes)
            .filter((node) => node.type === "functionPoint")
            .map((node) => node.name)
            .sort();
        expect(points).toEqual(expect.arrayContaining(["供应商档案查询", "面料档案查询"]));

        for (const format of ["json", "markdown", "mermaid", "ddl"] as const) {
            expect(exportMapDocument(document, format).content.trim().length).toBeGreaterThan(0);
        }

        const mermaid = exportMapDocument(document, "mermaid").content;
        expect(mermaid).toContain("到货验收");
        expect(mermaid).toContain("收货入库界面");
        expect(mermaid).not.toContain("面料档案查询");
        expect(mermaid).toContain("classDef mcFunctionPoint");

        const ddl = exportMapDocument(document, "ddl").content;
        expect(ddl).toContain("CREATE TABLE `receipt_flow`");
        expect(ddl).toContain("CREATE TABLE `fabric`");
        expect(ddl).toContain("FOREIGN KEY (`supplier_code`) REFERENCES `supplier` (`supplier_code`)");
    });
});

describe("总图导出 · 写盘", () => {
    it("默认写入 design/exports/map-rev<n>.json", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const result = service.exportToFile("json", { generatedAt: "2026-12-03T00:00:00.000Z" });
        expect(result.path).toBe(join(resolveMapPaths(temp.root).exportsDir, "map-rev0.json"));
        expect(existsSync(result.path)).toBe(true);
        expect(result.before).toBeNull();
        expect(parseMapDocument(readFileSync(result.path, "utf8"))).toEqual(temp.document);
    });

    it("相对 outPath 限定在 exports 目录，绝对路径须位于工作区", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const relativeResult = service.exportToFile("markdown", { outPath: "reviews/current" });
        expect(relativeResult.path).toBe(join(resolveMapPaths(temp.root).exportsDir, "reviews/current.md"));
        expect(existsSync(relativeResult.path)).toBe(true);

        expect(() => service.exportToFile("json", { outPath: "../../../escape.json" })).toThrowError(MapError);
        try {
            service.exportToFile("json", { outPath: "../../../escape.json" });
        } catch (error) {
            expect((error as MapError).code).toBe("E_MAP_EXPORT");
        }
    });

    it("导出覆盖既有文件时返回 before 快照", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const first = service.exportToFile("json", { outPath: "same.json" });
        const second = service.exportToFile("json", { outPath: "same.json" });
        expect(second.before).toBe(first.content);
    });

    it("存在 error 时拒绝导出", () => {
        const document = makeValidDocument();
        breakEntryReference(document);
        const temp = createTemp(document);
        const service = new MapService(temp.root);
        let caught: unknown;
        try {
            service.exportToFile("markdown");
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(MapError);
        expect((caught as MapError).code).toBe("E_MAP_VALIDATION");
        expect(existsSync(resolveMapPaths(temp.root).exportsDir)).toBe(false);
    });

    it("JSON 备份在校验错误时仍可导出", () => {
        const document = makeValidDocument();
        breakEntryReference(document);
        const temp = createTemp(document);
        const service = new MapService(temp.root);
        const result = service.exportToFile("json");
        expect(result.path).toBe(join(resolveMapPaths(temp.root).exportsDir, "map-rev0.json"));
        expect(parseMapDocument(readFileSync(result.path, "utf8"))).toEqual(document);
        expect(() => service.exportToFile("markdown")).toThrowError(MapError);
    });

    it("评审稿按范围导出并使用带后缀文件名", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const result = service.exportToFile("markdown", {
            scope: "entry",
            generatedAt: "2026-12-03T00:00:00.000Z",
        });
        expect(result.path).toBe(join(resolveMapPaths(temp.root).exportsDir, "map-rev0-entry.md"));
        const markdown = readFileSync(result.path, "utf8");
        expect(markdown).toContain("## 入口模型");
        expect(markdown).not.toContain("## 功能模型");
    });

    it("单表 DDL 导出使用物理表名后缀", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const tableId = nodeByName(temp.document, "订单表").id;
        const result = service.exportToFile("ddl", {
            tableId,
            generatedAt: "2026-12-03T00:00:00.000Z",
        });
        expect(result.path).toBe(join(resolveMapPaths(temp.root).exportsDir, "map-rev0-t_order.sql"));
        expect(result.content).toContain("CREATE TABLE `t_order` (");
        expect(result.content).not.toContain("-- 数据库：主库");
    });

    it("JSON 拒绝范围裁剪，非 DDL 拒绝单表", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        expect(() => service.exportToFile("json", { scope: "function" })).toThrowError(MapError);
        expect(() =>
            service.exportToFile("markdown", { tableId: nodeByName(temp.document, "订单表").id }),
        ).toThrowError(MapError);
    });

    it("PNG 校验签名与尺寸后写入二进制文件", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const result = service.exportPngToFile(ONE_PIXEL_PNG, { scope: "function" });
        expect(result.fileName).toBe("map-rev0-function.png");
        expect(result.path).toBe(join(resolveMapPaths(temp.root).exportsDir, "map-rev0-function.png"));
        expect(existsSync(result.path)).toBe(true);
        const buffer = readFileSync(result.path);
        expect(buffer.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(buffer).toEqual(Buffer.from(ONE_PIXEL_PNG, "base64"));
        expect(result.bytes).toBe(buffer.length);
    });

    it("PNG 拒绝非法签名、非法尺寸与非 .png 路径", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const invalidSignature = Buffer.alloc(64, 0x7f).toString("base64");
        expect(() => service.exportPngToFile(invalidSignature)).toThrowError(MapError);

        const oversized = Buffer.from(ONE_PIXEL_PNG, "base64").subarray(0, 24);
        oversized.writeUInt32BE(20_000, 16);
        expect(() => service.exportPngToFile(oversized.toString("base64"))).toThrowError(MapError);

        expect(() => service.exportPngToFile(ONE_PIXEL_PNG, { outPath: "diagram.txt" })).toThrowError(MapError);
        expect(existsSync(join(resolveMapPaths(temp.root).exportsDir, "diagram.txt"))).toBe(false);
    });

    it("PNG 导出同样受校验错误阻断", () => {
        const document = makeValidDocument();
        breakEntryReference(document);
        const temp = createTemp(document);
        const service = new MapService(temp.root);
        expect(() => service.exportPngToFile(ONE_PIXEL_PNG)).toThrowError(MapError);
        expect(existsSync(join(resolveMapPaths(temp.root).exportsDir, "map-rev0.png"))).toBe(false);
    });

    it("拒绝覆盖 map.json、map.lock 与历史快照", () => {
        const temp = createTemp();
        const service = new MapService(temp.root);
        const paths = resolveMapPaths(temp.root);
        expect(() => service.exportToFile("json", { outPath: paths.mapFile })).toThrowError(MapError);
        expect(() => service.exportToFile("json", { outPath: paths.lockFile })).toThrowError(MapError);
        expect(() => service.exportToFile("json", { outPath: join(paths.historyDir, "rev-000000.json") })).toThrowError(
            MapError,
        );
    });
});

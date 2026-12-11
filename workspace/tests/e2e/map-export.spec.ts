/// <reference lib="dom" />

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type ElectronApplication, type Page, _electron as electron, expect, test } from "@playwright/test";
import type { MapDocument, MapOp } from "../../src/design/types";
import type { MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface ExportWindow extends Window {
    mindcode: MindCodeApi;
}

interface ShowItemGlobal {
    __mindcodeShowItemCalls?: string[];
}

const ULID_BODY = "0123456789ABCDEFGHJKMNPQRS";
const id = (first: string) => `n_${first}${ULID_BODY.slice(1)}`;

const FUNCTION_ID = id("0");
const UI_ID = id("1");
const MODULE_ID = id("A");
const MODULE_REF_ID = id("B");
const FUNCTION_UI_REF_ID = id("D");
const ENTRY_ID = id("2");
const ENTRY_REF_ID = id("C");
const DATABASE_ID = id("3");
const ORDER_TABLE_ID = id("4");
const ORDER_ID_COLUMN_ID = id("5");
const ORDER_CUSTOMER_COLUMN_ID = id("6");
const CUSTOMER_TABLE_ID = id("7");
const CUSTOMER_ID_COLUMN_ID = id("8");
const BROKEN_ENTRY_ID = id("9");

const SEED_ENTRY_OPS: MapOp[] = [
    {
        op: "add",
        parentId: "n_instances",
        node: { id: UI_ID, type: "ui", name: "订单列表", props: { route: "/orders" }, meta: { code: "OrderList" } },
    },
    {
        op: "add",
        parentId: "n_entry",
        node: {
            id: ENTRY_ID,
            type: "entryGroup",
            name: "订单入口",
        },
    },
    {
        op: "add",
        parentId: ENTRY_ID,
        node: { id: ENTRY_REF_ID, type: "uiRef", name: "订单列表", props: { instanceId: UI_ID } },
    },
];

const SEED_FUNCTION_OPS: MapOp[] = [
    { op: "add", parentId: "n_func", node: { id: FUNCTION_ID, type: "functionGroup", name: "订单" } },
    {
        op: "add",
        parentId: "n_instances",
        node: { id: MODULE_ID, type: "functionModule", name: "订单管理", meta: { code: "OrderModule" } },
    },
    {
        op: "add",
        parentId: FUNCTION_ID,
        node: {
            id: MODULE_REF_ID,
            type: "functionModuleRef",
            name: "订单管理",
            props: { instanceId: MODULE_ID },
        },
    },
    {
        op: "add",
        parentId: FUNCTION_ID,
        node: { id: FUNCTION_UI_REF_ID, type: "uiRef", name: "订单列表", props: { instanceId: UI_ID } },
    },
];

const SEED_TABLE_OPS: MapOp[] = [
    {
        op: "add",
        parentId: "n_db",
        node: { id: DATABASE_ID, type: "database", name: "主库", props: { dbms: "MYSQL", code: "main" } },
    },
    {
        op: "add",
        parentId: DATABASE_ID,
        node: {
            id: ORDER_TABLE_ID,
            type: "table",
            name: "订单表",
            props: { physicalName: "t_order", comment: "订单" },
        },
    },
    {
        op: "add",
        parentId: ORDER_TABLE_ID,
        node: {
            id: ORDER_ID_COLUMN_ID,
            type: "column",
            name: "id",
            props: { name: "id", dataType: "bigint", primaryKey: true, autoIncrement: true, nullable: false },
        },
    },
    {
        op: "add",
        parentId: ORDER_TABLE_ID,
        node: {
            id: ORDER_CUSTOMER_COLUMN_ID,
            type: "column",
            name: "customer_id",
            props: { name: "customer_id", dataType: "bigint", nullable: false },
        },
    },
    {
        op: "add",
        parentId: DATABASE_ID,
        node: { id: CUSTOMER_TABLE_ID, type: "table", name: "客户表", props: { physicalName: "t_customer" } },
    },
    {
        op: "add",
        parentId: CUSTOMER_TABLE_ID,
        node: {
            id: CUSTOMER_ID_COLUMN_ID,
            type: "column",
            name: "id",
            props: { name: "id", dataType: "bigint", primaryKey: true },
        },
    },
];

async function createDesignWorkspace(page: Page, home: string): Promise<string> {
    await page
        .getByTestId("welcome-page")
        .getByRole("button", { name: /^新建工作区/ })
        .click();
    await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
    await page.getByLabel("名称").fill("map-export");
    await page.getByLabel("位置").fill(join(home, "projects"));
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "创建并进入" }).click();
    await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
    return join(home, "projects", "map-export");
}

async function stubShowItem(app: ElectronApplication): Promise<void> {
    await app.evaluate(({ shell }) => {
        const holder = globalThis as unknown as ShowItemGlobal;
        holder.__mindcodeShowItemCalls = [];
        (shell as unknown as { showItemInFolder: (path: string) => void }).showItemInFolder = (path: string) => {
            holder.__mindcodeShowItemCalls?.push(path);
        };
    });
}

async function showItemCalls(app: ElectronApplication): Promise<string[]> {
    return await app.evaluate(() => (globalThis as unknown as ShowItemGlobal).__mindcodeShowItemCalls ?? []);
}

test("导出中心：五种格式、自动打开目录、JSON 往返与错误阻断", async () => {
    test.setTimeout(240_000);
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });

    try {
        const page = await app.firstWindow();
        await stubShowItem(app);
        const workspacePath = await createDesignWorkspace(page, home);
        const exportsDir = join(workspacePath, "design", "exports");

        // 切到对话页后依次播种入口、功能与库表，避免总图反复重载。
        await page.getByTestId("tab-chat").click();
        const seeded = await page.evaluate(
            async ({ path, entryOps, functionOps, tableOps }) => {
                const api = (window as unknown as ExportWindow).mindcode;
                const apply = async (ops: MapOp[], scope: "entry" | "function" | "table", expectedRevision: number) => {
                    const result = await api.map.applyPatch({
                        workspacePath: path,
                        ops,
                        scope,
                        expectedRevision,
                        message: "播种导出测试数据",
                    });
                    if (!result.ok) {
                        throw new Error(`${result.error.code}: ${result.error.message}`);
                    }
                    return result.data;
                };
                const entry = await apply(entryOps, "entry", 0);
                const functions = await apply(functionOps, "function", entry.revision);
                const tables = await apply(tableOps, "table", functions.revision);
                return {
                    revision: tables.revision,
                    errors: tables.errors.map((issue) => issue.message),
                };
            },
            {
                path: workspacePath,
                entryOps: SEED_ENTRY_OPS,
                functionOps: SEED_FUNCTION_OPS,
                tableOps: SEED_TABLE_OPS,
            },
        );
        expect(seeded.errors).toEqual([]);
        expect(seeded.revision).toBe(3);

        await page.getByTestId("tab-map").click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("map-export-open")).toBeVisible();
        await page.waitForFunction(() => {
            const api = (
                window as unknown as {
                    __mindcodeMapCanvas?: { snapshot(): { phase: string } };
                }
            ).__mindcodeMapCanvas;
            return api?.snapshot().phase === "ready";
        });

        // 1. Markdown 全量：默认格式、预览与真实写盘。
        await page.getByTestId("map-export-open").click();
        await expect(page.getByTestId("map-export-center")).toBeVisible();
        await expect(page.getByTestId("map-export-format-markdown")).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByTestId("map-export-preview")).toContainText("# map-export");
        for (const text of ["## 功能模型", "订单列表", "## 入口模型", "订单入口", "## 库表模型", "订单表"]) {
            await expect(page.getByTestId("map-export-preview")).toContainText(text);
        }
        await expect(page.getByText("建议文件名：map-rev3.md")).toBeVisible();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-result")).toContainText("导出成功");

        const markdownPath = join(exportsDir, "map-rev3.md");
        await expect.poll(() => existsSync(markdownPath)).toBe(true);
        const markdown = readFileSync(markdownPath, "utf8");
        expect(markdown).toContain("# map-export");
        expect(markdown).toContain("## 功能模型");
        expect(markdown).toContain("## 入口模型");
        expect(markdown).toContain("## 库表模型");

        // 验收 FR-UI-14：成功后自动打开目录；测试中替换系统调用并记录路径。
        await expect
            .poll(async () => (await showItemCalls(app)).some((path) => basename(path) === "map-rev3.md"))
            .toBe(true);

        // 2. Mermaid 全量。
        await page.getByRole("button", { name: "再次导出" }).click();
        await page.getByTestId("map-export-format-mermaid").click();
        await expect(page.getByTestId("map-export-preview")).toContainText("flowchart TD");
        await expect(page.getByText("建议文件名：map-rev3.mmd")).toBeVisible();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-result")).toContainText("导出成功");
        const mermaidPath = join(exportsDir, "map-rev3.mmd");
        await expect.poll(() => existsSync(mermaidPath)).toBe(true);
        const mermaid = readFileSync(mermaidPath, "utf8");
        expect(mermaid).toContain("flowchart TD");
        expect(mermaid).toContain("订单入口");

        // 3. DDL 单表：预览与导出都只包含订单表。
        await page.getByRole("button", { name: "再次导出" }).click();
        await page.getByTestId("map-export-format-ddl").click();
        await page.getByTestId("map-export-scope-table").click();
        await page.getByTestId("map-export-table").selectOption(ORDER_TABLE_ID);
        const ddlPreview = page.getByTestId("map-export-preview");
        await expect(ddlPreview).toContainText("CREATE TABLE `t_order`");
        await expect(ddlPreview).not.toContainText("CREATE TABLE `t_customer`");
        await expect(page.getByText("建议文件名：map-rev3-t_order.sql")).toBeVisible();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-result")).toContainText("导出成功");
        const ddlPath = join(exportsDir, "map-rev3-t_order.sql");
        await expect.poll(() => existsSync(ddlPath)).toBe(true);
        const ddl = readFileSync(ddlPath, "utf8");
        expect(ddl).toContain("CREATE TABLE `t_order`");
        expect(ddl).not.toContain("CREATE TABLE `t_customer`");

        // 4. PNG：按功能范围布局并栅格化，主进程校验后写盘。
        await page.getByRole("button", { name: "再次导出" }).click();
        await page.getByTestId("map-export-format-png").click();
        await page.getByTestId("map-export-scope-function").click();
        await expect(page.getByTestId("map-export-png-preview")).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId("map-export-png-preview")).toContainText("已按 2x 目标栅格化");
        await expect(page.getByText("建议文件名：map-rev3-function.png")).toBeVisible();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-result")).toContainText("导出成功");
        const pngPath = join(exportsDir, "map-rev3-function.png");
        await expect.poll(() => existsSync(pngPath)).toBe(true);
        const png = readFileSync(pngPath);
        expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(png.readUInt32BE(16)).toBeGreaterThan(100);
        expect(png.readUInt32BE(20)).toBeGreaterThan(100);

        // 5. JSON 全量：固定全量并可与 map.load 无损往返。
        await page.getByRole("button", { name: "再次导出" }).click();
        await page.getByTestId("map-export-format-json").click();
        await expect(page.getByText("JSON 固定全量导出，保证 schema v3 往返无损。")).toBeVisible();
        await expect(page.getByText("建议文件名：map-rev3.json")).toBeVisible();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-result")).toContainText("导出成功");
        const jsonPath = join(exportsDir, "map-rev3.json");
        await expect.poll(() => existsSync(jsonPath)).toBe(true);
        const exportedDocument = JSON.parse(readFileSync(jsonPath, "utf8")) as MapDocument;
        expect(exportedDocument.revision).toBe(3);
        const loaded = await page.evaluate(async (path) => {
            const api = (window as unknown as ExportWindow).mindcode;
            const result = await api.map.load({ workspacePath: path });
            if (!result.ok) {
                throw new Error(`${result.error.code}: ${result.error.message}`);
            }
            return result.data.document;
        }, workspacePath);
        expect(loaded.revision).toBe(3);
        expect(loaded.nodes).toEqual(exportedDocument.nodes);
        expect(Object.values(loaded.nodes).some((node) => node.name === "订单表")).toBe(true);

        await page.getByRole("button", { name: "完成" }).click();
        await expect(page.getByTestId("map-export-center")).toHaveCount(0);

        // 6. 修改后回导 JSON：覆盖总图、生成新 revision，并保留历史。
        const bumped = await page.evaluate(async (path) => {
            const api = (window as unknown as ExportWindow).mindcode;
            const result = await api.map.applyPatch({
                workspacePath: path,
                ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
                scope: "function",
                expectedRevision: 3,
                message: "回导前新增库存",
            });
            if (!result.ok) {
                throw new Error(`${result.error.code}: ${result.error.message}`);
            }
            return result.data.revision;
        }, workspacePath);
        expect(bumped).toBe(4);
        await expect(page.locator(".mc-mapcanvas__revision")).toContainText("rev 4");

        await app.evaluate(({ dialog }, filePath) => {
            (
                dialog as unknown as { showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }> }
            ).showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
        }, jsonPath);

        await page.getByTestId("map-export-open").click();
        await page.getByTestId("map-export-import-open").click();
        await expect(page.getByTestId("map-export-import-panel")).toContainText("将覆盖当前总图");
        await expect(page.getByTestId("map-export-import-panel")).toContainText(jsonPath);
        await page.getByTestId("map-export-import-confirm").click();
        await expect(page.getByTestId("map-export-center")).toHaveCount(0);
        await expect(page.locator(".mc-mapcanvas__revision")).toContainText("rev 5");

        const imported = await page.evaluate(async (path) => {
            const api = (window as unknown as ExportWindow).mindcode;
            const result = await api.map.load({ workspacePath: path });
            if (!result.ok) {
                throw new Error(`${result.error.code}: ${result.error.message}`);
            }
            return result.data.document;
        }, workspacePath);
        expect(imported.revision).toBe(5);
        expect(imported.nodes).toEqual(exportedDocument.nodes);
        expect(Object.values(imported.nodes).some((node) => node.name === "库存")).toBe(false);

        // 7. 注入 E-18：评审稿被阻断，JSON 备份仍可导出。
        // applyPatch 会回滚校验错误，因此用“导出 JSON → 改坏引用 → 导入”构造错误状态。
        const template = exportedDocument.nodes[ENTRY_REF_ID];
        if (!template) {
            throw new Error("导出的 JSON 缺少入口界面引用");
        }
        const brokenDocument = structuredClone(exportedDocument);
        brokenDocument.nodes[BROKEN_ENTRY_ID] = {
            ...structuredClone(template),
            id: BROKEN_ENTRY_ID,
            name: "坏引用",
            props: { instanceId: id("E") },
            order: template.order + 1,
        };
        const brokenPath = join(home, "broken-map.json");
        writeFileSync(brokenPath, JSON.stringify(brokenDocument, null, 2), "utf8");

        const broken = await page.evaluate(
            async ({ path, filePath }) => {
                const api = (window as unknown as ExportWindow).mindcode;
                const result = await api.map.importJson({
                    workspacePath: path,
                    filePath,
                    expectedRevision: 5,
                });
                if (!result.ok) {
                    throw new Error(`${result.error.code}: ${result.error.message}`);
                }
                return result.data.errors.map((issue) => issue.rule);
            },
            { path: workspacePath, filePath: brokenPath },
        );
        expect(broken).toContain("E-18");
        await expect(page.locator(".mc-mapcanvas__revision")).toContainText("rev 6");

        await page.getByTestId("map-export-open").click();
        await expect(page.getByTestId("map-export-blocked")).toContainText("评审稿导出已阻断");
        await expect(page.getByTestId("map-export-submit")).toBeDisabled();

        const rejected = await page.evaluate(async (path) => {
            const api = (window as unknown as ExportWindow).mindcode;
            return await api.map.export({ workspacePath: path, format: "markdown", scope: "all" });
        }, workspacePath);
        expect(rejected.ok).toBe(false);
        if (!rejected.ok) {
            expect(rejected.error.code).toBe("E_MAP_VALIDATION");
        }

        await page.getByTestId("map-export-format-png").click();
        await expect(page.getByTestId("map-export-submit")).toBeDisabled();
        await expect(page.getByTestId("map-export-format-json")).toBeVisible();

        await page.getByTestId("map-export-format-json").click();
        await expect(page.getByTestId("map-export-blocked")).toHaveCount(0);
        await expect(page.getByTestId("map-export-submit")).toBeEnabled();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-result")).toContainText("导出成功");
        const brokenBackupPath = join(exportsDir, "map-rev6.json");
        await expect.poll(() => existsSync(brokenBackupPath)).toBe(true);
        const backup = JSON.parse(readFileSync(brokenBackupPath, "utf8")) as {
            nodes: Record<string, { name: string }>;
        };
        expect(Object.values(backup.nodes).some((node) => node.name === "坏引用")).toBe(true);

        const calls = await showItemCalls(app);
        expect(calls.some((path) => basename(path) === "map-rev3.md")).toBe(true);
        expect(calls.some((path) => basename(path) === "map-rev6.json")).toBe(true);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

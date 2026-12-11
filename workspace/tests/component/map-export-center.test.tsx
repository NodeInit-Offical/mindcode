// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapDocument } from "../../src/design/types";
import { MapCanvas } from "../../src/renderer/src/map/MapCanvas";
import { MapExportCenter } from "../../src/renderer/src/map/MapExportCenter";
import { getMapUiState, mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    type FakeMindCodeApi,
    type FakeMindCodeApiOptions,
    installFakeMindCodeApi,
    makeFakeTemplateMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

vi.mock("../../src/renderer/src/map/map-export-png", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../src/renderer/src/map/map-export-png")>();
    return {
        ...actual,
        renderMapPng: vi.fn(async () => ({
            dataUrl: "data:image/png;base64,AAAA",
            width: 800,
            height: 600,
            bytes: 3,
            scale: 2,
        })),
    };
});

const WORKSPACE_PATH = "C:\\design\\export-center";
const IMPORT_PATH = "C:\\imports\\map-backup.json";

function makeDocument(): MapDocument {
    const document = makeFakeTemplateMapDocument();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
    const addColumn = (id: string, tableId: string, name: string): void => {
        document.nodes[id] = {
            id,
            type: "column",
            name,
            parentId: tableId,
            order: 0,
            fixed: false,
            props: { name, dataType: "bigint", primaryKey: true },
            meta: { ...meta, tags: [] },
            createdAt: timestamp,
            updatedAt: timestamp,
        };
    };
    addColumn("n_col_order_id", "n_db_order", "id");
    addColumn("n_col_user_id", "n_db_user", "id");
    return document;
}

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
    vi.clearAllMocks();
});

async function setup(options: Partial<FakeMindCodeApiOptions> = {}): Promise<FakeMindCodeApi> {
    const fake = installFakeMindCodeApi({
        workspaces: [],
        map: { document: makeDocument(), validation: makeMapValidationReport() },
        ...options,
    });
    await act(async () => {
        mapUiActions.openWorkspace(WORKSPACE_PATH);
        await mapUiActions.load(WORKSPACE_PATH);
        mapUiActions.openExportCenter();
    });
    render(<MapExportCenter workspacePath={WORKSPACE_PATH} />);
    return fake;
}

describe("MapExportCenter", () => {
    it("总图工具栏打开导出中心并默认预览 Markdown", async () => {
        installFakeMindCodeApi({
            workspaces: [],
            map: { document: makeDocument(), validation: makeMapValidationReport() },
        });
        render(<MapCanvas workspacePath={WORKSPACE_PATH} />);
        await waitFor(() => {
            expect(window.__mindcodeMapCanvas?.snapshot().phase).toBe("ready");
        });

        fireEvent.click(screen.getByTestId("map-export-open"));
        expect(await screen.findByTestId("map-export-center")).toBeInTheDocument();
        expect(screen.getByTestId("map-export-format-markdown")).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByTestId("map-export-preview")).toHaveTextContent("# 测试项目");
        expect(screen.getByTestId("map-export-preview")).toHaveTextContent("## 功能模型");
        expect(screen.getByText("建议文件名：map-rev0.md")).toBeInTheDocument();
    });

    it("按范围导出 Markdown，成功后自动打开所在目录", async () => {
        const fake = await setup();
        fireEvent.click(screen.getByTestId("map-export-scope-entry"));
        expect(screen.getByTestId("map-export-preview")).not.toHaveTextContent("## 功能模型");
        expect(screen.getByTestId("map-export-preview")).toHaveTextContent("## 入口模型");
        expect(screen.getByText("建议文件名：map-rev0-entry.md")).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-export-submit"));
        expect(await screen.findByTestId("map-export-result")).toHaveTextContent("导出成功");
        expect(fake.mapExportCalls).toHaveLength(1);
        expect(fake.mapExportCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            format: "markdown",
            scope: "entry",
        });
        await waitFor(() => {
            expect(fake.showItemCalls).toHaveLength(1);
        });
        expect(fake.showItemCalls[0]).toContain("map-rev0-entry.md");
    });

    it("校验错误阻断评审稿但 JSON 备份仍可导出", async () => {
        const errors = [
            {
                rule: "E-04" as const,
                severity: "error" as const,
                message: "功能分组缺少名称",
                path: "nodes.n_func_home.name",
                nodeId: "n_func_home",
            },
        ];
        const fake = await setup({
            map: {
                document: makeDocument(),
                validation: makeMapValidationReport({
                    ok: false,
                    errors,
                    counts: { nodes: 20, links: 0, byType: {}, errors: 1, warnings: 0 },
                }),
            },
        });
        expect(screen.getByTestId("map-export-blocked")).toHaveTextContent("存在 1 个校验错误");
        expect(screen.getByTestId("map-export-submit")).toBeDisabled();

        fireEvent.click(screen.getByTestId("map-export-format-json"));
        expect(screen.queryByTestId("map-export-blocked")).not.toBeInTheDocument();
        expect(screen.getByTestId("map-export-submit")).toBeEnabled();
        fireEvent.click(screen.getByTestId("map-export-submit"));

        expect(await screen.findByTestId("map-export-result")).toHaveTextContent("导出成功");
        expect(fake.mapExportCalls).toHaveLength(1);
        expect(fake.mapExportCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            format: "json",
        });
        expect(fake.mapExportCalls[0]?.scope).toBeUndefined();
    });

    it("DDL 单表范围只预览并导出所选表", async () => {
        const fake = await setup();
        fireEvent.click(screen.getByTestId("map-export-format-ddl"));
        fireEvent.click(screen.getByTestId("map-export-scope-table"));
        const select = await screen.findByTestId("map-export-table");
        fireEvent.change(select, { target: { value: "n_db_order" } });

        const preview = screen.getByTestId("map-export-preview");
        expect(preview).toHaveTextContent("CREATE TABLE `t_order`");
        expect(preview).toHaveTextContent("表：t_order · main");
        expect(preview).not.toHaveTextContent("开发库");
        expect(preview).not.toHaveTextContent("CREATE TABLE `t_user`");
        expect(screen.getByText("建议文件名：map-rev0-t_order.sql")).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-export-submit"));
        expect(await screen.findByTestId("map-export-result")).toHaveTextContent("导出成功");
        expect(fake.mapExportCalls[0]).toMatchObject({
            format: "ddl",
            scope: "table",
            tableId: "n_db_order",
        });
    });

    it("PNG 生成预览后提交 Base64 数据", async () => {
        const fake = await setup();
        fireEvent.click(screen.getByTestId("map-export-format-png"));
        expect(await screen.findByTestId("map-export-png-preview")).toHaveTextContent("800×600");
        expect(screen.getByTestId("map-export-submit")).toBeEnabled();

        fireEvent.click(screen.getByTestId("map-export-submit"));
        expect(await screen.findByTestId("map-export-result")).toHaveTextContent("导出成功");
        expect(fake.mapExportCalls[0]).toMatchObject({
            format: "png",
            scope: "all",
            pngBase64: "AAAA",
        });
    });

    it("导出失败保留原因并提供重试", async () => {
        const fake = await setup();
        const spy = vi.spyOn(window.mindcode.map, "export").mockRejectedValueOnce(new Error("磁盘已满"));
        fireEvent.click(screen.getByTestId("map-export-submit"));

        const retry = await screen.findByTestId("map-export-error-retry");
        expect(retry).toHaveTextContent("重试导出");
        expect(screen.getByRole("alert")).toHaveTextContent("磁盘已满");

        fireEvent.click(retry);
        expect(await screen.findByTestId("map-export-result")).toHaveTextContent("导出成功");
        expect(spy).toHaveBeenCalledTimes(2);
        expect(fake.mapExportCalls).toHaveLength(1);
    });

    it("导入失败保留原因并提供重试", async () => {
        const fake = await setup({ filePickResults: [IMPORT_PATH] });
        const spy = vi.spyOn(window.mindcode.map, "importJson").mockRejectedValueOnce(new Error("JSON 无法解析"));
        fireEvent.click(screen.getByTestId("map-export-import-open"));
        await screen.findByTestId("map-export-import-panel");
        fireEvent.click(screen.getByTestId("map-export-import-confirm"));

        const retry = await screen.findByTestId("map-import-error-retry");
        expect(retry).toHaveTextContent("重试导入");
        expect(screen.getByRole("alert")).toHaveTextContent("JSON 无法解析");

        fireEvent.click(retry);
        await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(fake.mapImportCalls).toHaveLength(1));
        await waitFor(() => expect(getMapUiState().exportOpen).toBe(false));
    });

    it("JSON 回导需确认，导入后关闭弹层并更新 revision", async () => {
        const fake = await setup({ filePickResults: [IMPORT_PATH] });
        fireEvent.click(screen.getByTestId("map-export-import-open"));
        expect(await screen.findByTestId("map-export-import-panel")).toHaveTextContent("将覆盖当前总图");
        expect(screen.getByTestId("map-export-import-panel")).toHaveTextContent(IMPORT_PATH);

        fireEvent.click(screen.getByTestId("map-export-import-confirm"));
        await waitFor(() => {
            expect(fake.mapImportCalls).toHaveLength(1);
        });
        expect(fake.mapImportCalls[0]).toEqual({
            workspacePath: WORKSPACE_PATH,
            filePath: IMPORT_PATH,
            expectedRevision: 0,
        });
        await waitFor(() => {
            expect(getMapUiState().exportOpen).toBe(false);
        });
        expect(getMapUiState().document?.revision).toBe(1);
        expect(getMapUiState().notice).toMatchObject({ tone: "success" });
    });
});

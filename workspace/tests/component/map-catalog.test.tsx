// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapDocument } from "../../src/design/types";
import { MapCatalogPanel } from "../../src/renderer/src/map/MapCatalogPanel";
import {
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\test";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";

function addNode(
    document: MapDocument,
    id: string,
    type: MapDocument["nodes"][string]["type"],
    name: string,
    parentId: string,
    order: number,
    props: Record<string, unknown> = {},
    code = "",
    description = "",
): void {
    document.nodes[id] = {
        id,
        type,
        name,
        parentId,
        order,
        fixed: false,
        props,
        meta: { code, status: "draft", version: "1.0", description, tags: [] },
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
    };
}

function makeCatalogDocument(): MapDocument {
    const document = makeFakeMapDocument({ revision: 7 });
    addNode(document, "n_module_used", "functionModule", "订单模块", "n_instances", 0, {}, "FM-ORDER", "订单管理");
    addNode(document, "n_module_free", "functionModule", "报表模块", "n_instances", 1, {}, "FM-REPORT", "报表导出");
    addNode(document, "n_module_ref", "functionModuleRef", "订单模块", "n_func", 0, {
        instanceId: "n_module_used",
    });
    addNode(document, "n_ui_used", "ui", "订单列表", "n_instances", 2, { route: "/orders" }, "UI-ORDER", "订单列表页");
    addNode(document, "n_ui_free", "ui", "报表页", "n_instances", 3, { route: "/reports" }, "UI-REPORT", "报表页");
    addNode(document, "n_ui_ref", "uiRef", "订单列表", "n_entry", 0, { instanceId: "n_ui_used" });
    return document;
}

afterEach(() => {
    cleanup();
    removeFakeMindCodeApi();
});

describe("总图目录", () => {
    it("功能模块列表包含未被引用的模块，双击请求打开根图", async () => {
        installFakeMindCodeApi({
            workspaces: [],
            map: { document: makeCatalogDocument(), validation: makeMapValidationReport() },
        });
        const onOpen = vi.fn();
        render(<MapCatalogPanel workspacePath={WORKSPACE_PATH} kind="functionModule" onOpen={onOpen} />);

        const used = await screen.findByTestId("catalog-row-n_module_used");
        const free = screen.getByTestId("catalog-row-n_module_free");
        expect(used).toHaveTextContent("订单模块");
        expect(used).toHaveTextContent("已被引用 1 处");
        expect(free).toHaveTextContent("报表模块");
        expect(free).toHaveTextContent("未被引用");
        // 用户界面不会混进功能模块列表。
        expect(screen.queryByTestId("catalog-row-n_ui_used")).toBeNull();

        fireEvent.doubleClick(free);
        expect(onOpen).toHaveBeenCalledWith("n_module_free");
    });

    it("用户界面列表包含未被引用的界面，并支持搜索过滤", async () => {
        installFakeMindCodeApi({
            workspaces: [],
            map: { document: makeCatalogDocument(), validation: makeMapValidationReport() },
        });
        const onOpen = vi.fn();
        render(<MapCatalogPanel workspacePath={WORKSPACE_PATH} kind="ui" onOpen={onOpen} />);

        await screen.findByTestId("catalog-row-n_ui_used");
        const free = screen.getByTestId("catalog-row-n_ui_free");
        expect(free).toHaveTextContent("未被引用");
        expect(free).toHaveTextContent("路由 /reports");
        expect(screen.queryByTestId("catalog-row-n_module_used")).toBeNull();

        fireEvent.change(screen.getByLabelText("搜索用户界面"), { target: { value: "报表" } });
        expect(screen.getByTestId("catalog-row-n_ui_free")).toBeInTheDocument();
        expect(screen.queryByTestId("catalog-row-n_ui_used")).toBeNull();

        fireEvent.doubleClick(screen.getByTestId("catalog-row-n_ui_free"));
        expect(onOpen).toHaveBeenCalledWith("n_ui_free");
    });
});

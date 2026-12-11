// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapDocument } from "../../src/design/types";
import { MapCanvas } from "../../src/renderer/src/map/MapCanvas";
import { getMapUiState, mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\review";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
    vi.restoreAllMocks();
});

function addNode(
    document: MapDocument,
    id: string,
    type: MapDocument["nodes"][string]["type"],
    name: string,
    parentId: string,
    order: number,
    props: Record<string, unknown> = {},
): void {
    document.nodes[id] = {
        id,
        type,
        name,
        parentId,
        order,
        fixed: false,
        props,
        meta: { code: "", status: "draft", version: "1.0", description: "", tags: [] },
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
    };
}

/** 功能模块未引用、界面未引用、数据表未使用，各一个。 */
function makeDocument(): MapDocument {
    const document = makeFakeMapDocument({ revision: 3 });
    addNode(document, "n_group", "functionGroup", "订单", "n_func", 0);
    addNode(document, "n_module", "functionModule", "订单管理", "n_instances", 0);
    addNode(document, "n_module_ref", "functionModuleRef", "订单管理", "n_group", 0, { instanceId: "n_module" });
    addNode(document, "n_ui", "ui", "订单列表", "n_instances", 1, { route: "/orders" });
    addNode(document, "n_entry_group", "entryGroup", "订单入口", "n_entry", 0);
    addNode(document, "n_entry_item", "uiRef", "订单列表", "n_entry_group", 0, { instanceId: "n_ui" });
    addNode(document, "n_group_member", "functionGroup", "会员", "n_func", 1);
    addNode(document, "n_module_empty", "functionModule", "会员管理", "n_instances", 2);
    addNode(document, "n_group_orphan", "functionGroup", "其他", "n_func", 2);
    addNode(document, "n_orphan", "ui", "孤岛页面", "n_instances", 3, { route: "/orphan" });
    addNode(document, "n_database", "database", "主库", "n_db", 0, { code: "main", dbms: "mysql" });
    addNode(document, "n_table", "table", "订单表", "n_database", 0, { physicalName: "t_order" });
    addNode(document, "n_table_unused", "table", "会员表", "n_database", 1, { physicalName: "t_member" });
    document.links = {
        l_read: {
            id: "l_read",
            type: "reads",
            from: "n_ui",
            to: "n_table",
            props: {},
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
        },
    };
    return document;
}

function setup(document: MapDocument = makeDocument()): void {
    installFakeMindCodeApi({
        workspaces: [],
        map: { document, validation: makeMapValidationReport() },
    });
    render(<MapCanvas workspacePath={WORKSPACE_PATH} />);
}

async function waitReady(): Promise<void> {
    await waitFor(() => {
        expect(window.__mindcodeMapCanvas?.snapshot().phase).toBe("ready");
    });
}

describe("MapCanvas 一致性审查", () => {
    it("工具栏打开报告，按类别过滤并定位节点", async () => {
        setup();
        await waitReady();
        const locate = vi.spyOn(mapUiActions, "requestLocate");

        fireEvent.click(screen.getByTestId("map-review-open"));
        expect(await screen.findByTestId("map-review-center")).toBeInTheDocument();
        expect(screen.getByTestId("map-review-summary")).toHaveTextContent("发现 3 个待确认问题");

        const issues = screen.getByTestId("map-review-issues");
        expect(issues.querySelectorAll("li")).toHaveLength(3);
        expect(issues).toHaveTextContent("会员管理");
        expect(issues).toHaveTextContent("孤岛页面");
        expect(issues).toHaveTextContent("会员表");

        fireEvent.click(screen.getByTestId("map-review-filter-table-unused"));
        const filtered = screen.getByTestId("map-review-issues");
        expect(filtered.querySelectorAll("li")).toHaveLength(1);
        expect(filtered).toHaveTextContent("会员表");
        expect(filtered).not.toHaveTextContent("孤岛页面");

        fireEvent.click(screen.getByTestId("map-review-filter-all"));
        fireEvent.click(screen.getByTestId("map-review-node-n_orphan"));

        expect(screen.queryByTestId("map-review-center")).not.toBeInTheDocument();
        expect(locate).toHaveBeenCalledWith("n_orphan");
        await waitFor(() => {
            expect(getMapUiState().activeDetailTabId).toBe("detail:n_orphan");
        });
    });

    it("没有问题时显示空状态", async () => {
        setup(makeFakeMapDocument({ revision: 0 }));
        await waitReady();

        fireEvent.click(screen.getByTestId("map-review-open"));
        expect(await screen.findByTestId("map-review-summary")).toHaveTextContent("未发现一致性问题");
        expect(screen.getByTestId("map-review-empty")).toBeInTheDocument();
    });
});

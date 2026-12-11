// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { resolveNodeGraph } from "../../src/design/graph-ownership";
import type { MapDocument, MapNodeHistoryEntry, MapValidationReport } from "../../src/design/types";
import { MapNodeActions } from "../../src/renderer/src/map/MapNodeActions";
import { MapNodeInspector } from "../../src/renderer/src/map/MapNodeInspector";
import { mapDetailRootForNode } from "../../src/renderer/src/map/map-graph";
import { buildMapTree } from "../../src/renderer/src/map/map-tree";
import { getMapUiState, mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    type FakeMindCodeApi,
    type FakeMindCodeApiOptions,
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\inspector";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
});

function makeDocument(): MapDocument {
    const document = makeFakeMapDocument({ revision: 1 });
    const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
    const addNode = (
        id: string,
        type: MapDocument["nodes"][string]["type"],
        name: string,
        parentId: string,
        order: number,
        props: Record<string, unknown> = {},
        code = "",
    ): void => {
        document.nodes[id] = {
            id,
            type,
            name,
            parentId,
            order,
            fixed: false,
            props,
            meta: { ...meta, code, tags: [] },
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
        };
    };

    addNode("n_group", "functionGroup", "订单", "n_func", 0);
    addNode("n_module", "functionModule", "订单管理", "n_instances", 0, {}, "OrderController");
    addNode("n_module_existing", "functionModule", "订单", "n_instances", 1, {}, "OrderLegacy");
    addNode("n_module_ref", "functionModuleRef", "订单管理", "n_group", 0, { instanceId: "n_module" });
    addNode("n_ui_orders", "ui", "订单列表", "n_instances", 2, { route: "/orders" }, "OrderList");
    addNode("n_ui_ref", "uiRef", "订单列表", "n_group", 1, { instanceId: "n_ui_orders" });
    addNode("n_ui_detail", "ui", "订单详情", "n_instances", 3, { route: "/orders/:id" }, "OrderDetail");
    addNode("n_entry_group", "entryGroup", "登录入口", "n_entry", 0);
    addNode("n_entry_item", "uiRef", "订单列表", "n_entry_group", 0, { instanceId: "n_ui_orders" });
    addNode("n_entry_other", "uiRef", "订单列表", "n_entry_group", 1, { instanceId: "n_ui_orders" });
    addNode("n_database", "database", "主库", "n_db", 0, { dbms: "MYSQL", code: "main" });
    addNode("n_table", "table", "订单表", "n_database", 0, { physicalName: "t_order" }, "t_order");
    const link = (id: string, type: "crud" | "reads", from: string, to: string) => ({
        id,
        type,
        from,
        to,
        props: {},
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
    });
    document.links = {
        l_crud: link("l_crud", "crud", "n_module", "n_table"),
        l_read: link("l_read", "reads", "n_ui_orders", "n_table"),
    };
    return document;
}

async function setup(
    nodeId: string,
    options: Partial<FakeMindCodeApiOptions> = {},
): Promise<{ fake: FakeMindCodeApi }> {
    const fake = installFakeMindCodeApi({
        workspaces: [],
        map: { document: makeDocument(), validation: makeMapValidationReport() },
        ...options,
    });
    await act(async () => {
        mapUiActions.openWorkspace(WORKSPACE_PATH);
        await mapUiActions.load(WORKSPACE_PATH);
        const document = getMapUiState().document;
        const detailRoot = document ? mapDetailRootForNode(document, nodeId) : null;
        if (detailRoot) {
            mapUiActions.openDetailTab(detailRoot);
        } else {
            const graph = document ? resolveNodeGraph(document, nodeId) : null;
            if (graph === "function") {
                mapUiActions.setView("function");
            } else if (graph === "entry") {
                mapUiActions.setView("entry");
            } else if (graph === "database") {
                mapUiActions.setView("table");
            }
        }
        mapUiActions.select(nodeId);
    });
    render(
        <>
            <MapNodeInspector workspacePath={WORKSPACE_PATH} />
            <MapNodeActions workspacePath={WORKSPACE_PATH} editable />
        </>,
    );
    return { fake };
}

describe("MapNodeInspector", () => {
    it("选中不在当前视图的节点时提示所属视图并可跳转", async () => {
        await setup("n_entry_item");
        act(() => mapUiActions.setView("function"));

        expect(await screen.findByTestId("map-inspector-outside-view")).toHaveTextContent("入口");
        fireEvent.click(screen.getByTestId("map-inspector-jump"));
        expect(getMapUiState().view).toBe("entry");
        expect(getMapUiState().selectedId).toBe("n_entry_item");
    });

    it("固定节点只读并显示锁定提示", async () => {
        await setup("n_root");

        expect(await screen.findByTestId("map-inspector-locked")).toHaveTextContent("固定分支不可编辑");
        expect(screen.getByLabelText(/^名称/)).toBeDisabled();
        expect(screen.getByTestId("map-inspector-save")).toBeDisabled();
        expect(screen.getByTestId("map-inspector-tab-props")).toBeInTheDocument();
        fireEvent.click(screen.getByTestId("map-inspector-tab-links"));
        expect(screen.queryByTestId("map-inspector-add-link")).not.toBeInTheDocument();
    });

    it("功能点占位节点只读，文本子节点仍可查看与新增", async () => {
        const document = makeDocument();
        const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
        const addNode = (
            id: string,
            type: MapDocument["nodes"][string]["type"],
            name: string,
            parentId: string,
            order: number,
            description = "",
        ): void => {
            document.nodes[id] = {
                id,
                type,
                name,
                parentId,
                order,
                fixed: false,
                props: {},
                meta: { ...meta, description, tags: [] },
                createdAt: TIMESTAMP,
                updatedAt: TIMESTAMP,
            };
        };
        addNode("n_point", "functionPoint", "查询订单", "n_module", 0);
        addNode("n_point_criteria", "acceptanceCriteria", "验收标准", "n_point", 1);
        addNode("n_criterion", "functionPointText", "按创建时间倒序", "n_point_criteria", 0);
        addNode("n_point_logic", "processingLogic", "处理逻辑", "n_point", 2);
        addNode("n_point_input", "processingInput", "输入参数", "n_point_logic", 0);
        addNode("n_point_output", "processingOutput", "返回参数", "n_point_logic", 1);
        addNode("n_output_text", "functionPointText", "orders: Order[]", "n_point_output", 0);

        await setup("n_point_criteria", { map: { document, validation: makeMapValidationReport() } });

        expect(await screen.findByTestId("map-inspector-fixed-structure")).toHaveTextContent("验收标准");
        expect(screen.queryByTestId("map-inspector-save")).not.toBeInTheDocument();
        expect(screen.queryByTestId("map-inspector-tab-props")).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/^名称/)).not.toBeInTheDocument();
        expect(screen.getByTestId("map-inspector-acceptance")).toHaveTextContent("按创建时间倒序");
        expect(screen.getByTestId("map-inspector-add-criterion")).toBeInTheDocument();

        act(() => mapUiActions.select("n_point_output"));
        await waitFor(() => {
            expect(screen.getByTestId("map-inspector-fixed-structure")).toHaveTextContent("返回参数");
        });
        expect(screen.getByTestId("map-inspector-texts")).toHaveTextContent("orders: Order[]");
        // 返回参数默认带一个文本节点，已有内容时不再显示新增。
        expect(screen.queryByTestId("map-inspector-add-text")).not.toBeInTheDocument();

        act(() => mapUiActions.select("n_point_logic"));
        await waitFor(() => {
            expect(screen.getByTestId("map-inspector-fixed-structure")).toHaveTextContent("处理逻辑");
        });
        expect(screen.queryByTestId("map-inspector-save")).not.toBeInTheDocument();
        expect(screen.getByText(/请选择下级的输入参数/)).toBeInTheDocument();
    });

    it("用户界面检查器展示参数变量、界面规则与界面事件，并可新增文本、界面方法与页面结构", async () => {
        const document = makeDocument();
        const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
        const addNode = (
            id: string,
            type: MapDocument["nodes"][string]["type"],
            name: string,
            parentId: string,
            order: number,
            props: Record<string, unknown> = {},
        ): void => {
            document.nodes[id] = {
                id,
                type,
                name,
                parentId,
                order,
                fixed: false,
                props,
                meta: { ...meta, tags: [] },
                createdAt: TIMESTAMP,
                updatedAt: TIMESTAMP,
            };
        };
        addNode("n_ui_kit", "ui", "订单看板", "n_instances", 4, { route: "/orders/board" });
        addNode("n_ui_params", "uiParams", "参数变量", "n_ui_kit", 0);
        addNode("n_ui_input", "uiInputParam", "输入参数", "n_ui_params", 0);
        addNode("n_ui_output", "uiOutputParam", "返回参数", "n_ui_params", 1);
        addNode("n_ui_output_text", "uiText", "orders: Order[]", "n_ui_output", 0);
        addNode("n_ui_variable", "uiVariable", "界面变量", "n_ui_params", 2);
        addNode("n_ui_events", "uiEvents", "界面事件", "n_ui_kit", 1);
        addNode("n_ui_method", "uiMethod", "提交查询", "n_ui_events", 0);
        addNode("n_ui_rules", "uiRules", "界面规则", "n_ui_kit", 2);
        addNode("n_ui_layout", "uiLayout", "查询栏", "n_ui_rules", 0);

        const { fake } = await setup("n_ui_kit", { map: { document, validation: makeMapValidationReport() } });

        const structure = await screen.findByTestId("map-inspector-ui-structure");
        expect(structure).toHaveTextContent("参数变量");
        expect(structure).toHaveTextContent("输入 0 · 返回 1 · 变量 0");
        expect(structure).toHaveTextContent("1 个界面方法");
        expect(structure).toHaveTextContent("1 项页面结构");
        expect(structure.textContent?.indexOf("界面规则")).toBeLessThan(
            structure.textContent?.indexOf("界面事件") ?? -1,
        );

        act(() => mapUiActions.select("n_ui_input"));
        await waitFor(() => {
            expect(screen.getByTestId("map-inspector-fixed-structure")).toHaveTextContent("输入参数");
        });
        expect(screen.queryByTestId("map-inspector-tab-props")).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/^名称/)).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId("map-inspector-add-text"));
        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_ui_input",
                node: expect.objectContaining({ type: "uiText", name: "新文本" }),
            },
        ]);

        act(() => mapUiActions.select("n_ui_output"));
        await waitFor(() => {
            expect(screen.getByTestId("map-inspector-texts")).toHaveTextContent("orders: Order[]");
        });
        expect(screen.queryByTestId("map-inspector-add-text")).not.toBeInTheDocument();

        act(() => mapUiActions.select("n_ui_events"));
        const events = await screen.findByTestId("map-inspector-ui-events");
        expect(events).toHaveTextContent("提交查询");
        fireEvent.click(screen.getByTestId("map-inspector-add-ui-method"));
        fireEvent.click(await screen.findByTestId("map-add-choose-uiMethod"));
        expect(await screen.findByTestId("map-add-dialog")).toHaveTextContent("新建界面方法");
        fireEvent.change(screen.getByTestId("map-add-name"), { target: { value: "重置筛选" } });
        fireEvent.click(screen.getByTestId("map-add-submit"));
        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(2);
        });
        const methodAdds = (fake.mapApplyPatchCalls[1]?.ops ?? []).filter((op) => op.op === "add");
        expect(methodAdds).toHaveLength(8);
        expect(methodAdds.flatMap((op) => (op.op === "add" ? [op.node.type] : []))).toEqual([
            "uiMethod",
            "functionBrief",
            "acceptanceCriteria",
            "processingLogic",
            "processingInput",
            "processingOutput",
            "functionPointText",
            "processingStep",
        ]);

        act(() => mapUiActions.select("n_ui_method"));
        expect(await screen.findByTestId("map-inspector-ui-method")).toHaveTextContent("界面方法内容");

        act(() => mapUiActions.select("n_ui_rules"));
        const rules = await screen.findByTestId("map-inspector-ui-rules");
        expect(rules).toHaveTextContent("查询栏");
        expect(rules).toHaveTextContent("0 个子结构 · 0 条文本");
        expect(screen.getByTestId("map-inspector-add-ui-layout")).toBeInTheDocument();
    });

    it("检查器副标题显示与画布一致的节点类型色块", async () => {
        await setup("n_module");
        const tone = await screen.findByTestId("map-inspector-tone");
        expect(tone).toHaveClass("mc-map-inspector__tone--module");

        act(() => mapUiActions.select("n_ui_orders"));
        await waitFor(() => {
            expect(screen.getByTestId("map-inspector-tone")).toHaveClass("mc-map-inspector__tone--ui");
        });
    });

    it("名称实时查重并保存最小更新补丁", async () => {
        const document = makeDocument();
        const patched = structuredClone(document);
        patched.revision = 2;
        patched.nodes.n_module.name = "订单 2";
        const { fake } = await setup("n_module", {
            mapPatchResults: [{ revision: 2, document: patched }],
        });

        const name = screen.getByLabelText(/^名称/);
        fireEvent.change(name, { target: { value: "订单" } });

        expect(await screen.findByText(/同一父级下已有「订单」/)).toBeInTheDocument();
        fireEvent.click(screen.getByTestId("map-inspector-save"));
        await waitFor(() => {
            expect(name).toHaveFocus();
        });
        expect(fake.mapApplyPatchCalls).toHaveLength(0);

        fireEvent.click(screen.getByRole("button", { name: /使用建议名「订单 2」/ }));
        expect(name).toHaveValue("订单 2");
        expect(screen.getByTestId("map-inspector-save")).toBeEnabled();

        fireEvent.click(screen.getByTestId("map-inspector-save"));
        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            expectedRevision: 1,
            ops: [{ op: "update", id: "n_module", set: { name: "订单 2" } }],
        });
        await waitFor(() => {
            expect(screen.getByLabelText(/^名称/)).toHaveValue("订单 2");
        });
    });

    it("文本条目使用多行输入并原样保存换行", async () => {
        const document = makeDocument();
        document.nodes.n_text = {
            id: "n_text",
            type: "functionPointText",
            name: "第一行",
            parentId: "n_module",
            order: 0,
            fixed: false,
            props: {},
            meta: { code: "", status: "draft", version: "1.0", description: "", tags: [] },
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
        };
        const { fake } = await setup("n_text", { map: { document, validation: makeMapValidationReport() } });

        const field = await screen.findByLabelText("文本内容");
        expect(field.tagName).toBe("TEXTAREA");
        fireEvent.change(field, { target: { value: "第一行\n第二行" } });
        fireEvent.click(screen.getByTestId("map-inspector-save"));
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(1));
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            { op: "update", id: "n_text", set: { name: "第一行\n第二行" } },
        ]);
    });

    it("引用节点只读并显示目标实例名称", async () => {
        await setup("n_entry_item");

        expect(await screen.findByTestId("map-inspector-ref")).toHaveTextContent("引用节点只读：订单列表");
        expect(screen.getByTestId("map-inspector-save")).toBeDisabled();
        expect(screen.getByLabelText(/^名称/)).toBeDisabled();
        fireEvent.click(screen.getByTestId("map-inspector-open-ref"));
        await waitFor(() => {
            expect(getMapUiState().activeDetailTabId).toBe("detail:n_ui_orders");
        });
    });

    it("关联页签按方向列出链接并跳转目标节点", async () => {
        await setup("n_module");
        fireEvent.click(screen.getByTestId("map-inspector-tab-links"));

        expect(screen.getByText("出链")).toBeInTheDocument();
        expect(screen.getByText("增删改查")).toBeInTheDocument();
        const link = screen.getByTestId("map-inspector-link-l_crud");
        expect(link).toHaveTextContent("订单表");

        fireEvent.click(link);
        expect(getMapUiState().selectedId).toBe("n_table");
        expect(getMapUiState().view).toBe("table");
        expect(getMapUiState().locate?.nodeId).toBe("n_table");
    });

    it("关联页签「添加链接」打开链接弹层", async () => {
        await setup("n_module");
        fireEvent.click(screen.getByTestId("map-inspector-tab-links"));
        fireEvent.click(screen.getByTestId("map-inspector-add-link"));

        expect(await screen.findByTestId("map-link-dialog")).toHaveTextContent("从「订单管理」");
        expect(screen.getByTestId("map-link-existing-l_crud")).toHaveTextContent("订单表");
    });

    it("关联页签删除链接发送 unlink 补丁", async () => {
        const { fake } = await setup("n_module");
        fireEvent.click(screen.getByTestId("map-inspector-tab-links"));
        fireEvent.click(screen.getByTestId("map-inspector-unlink-l_crud"));
        fireEvent.click(screen.getByTestId("map-inspector-unlink-confirm-l_crud"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            expectedRevision: 1,
            ops: [{ op: "unlink", id: "l_crud" }],
        });
        expect(getMapUiState().notice?.message).toContain("已删除增删改查链接");
    });

    it("历史页签加载节点变更并按 revision 展示", async () => {
        const entries: MapNodeHistoryEntry[] = [
            {
                revision: 4,
                createdAt: TIMESTAMP,
                actor: "user",
                label: "更新订单模块",
                changes: [{ kind: "updated", summary: "名称「订单」→「订单管理」" }],
            },
        ];
        const { fake } = await setup("n_module", { mapNodeHistoryResults: entries });

        fireEvent.click(screen.getByTestId("map-inspector-tab-history"));
        expect(await screen.findByTestId("map-node-history")).toHaveTextContent("rev 4");
        expect(screen.getByTestId("map-node-history-4")).toHaveTextContent("用户");
        expect(screen.getByTestId("map-node-history-4")).toHaveTextContent("名称「订单」→「订单管理」");
        expect(fake.mapNodeHistoryCalls).toMatchObject([
            { workspacePath: WORKSPACE_PATH, nodeId: "n_module", limit: 30 },
        ]);
    });

    it("点击校验问题可定位到对应字段", async () => {
        const validation: MapValidationReport = makeMapValidationReport({
            ok: false,
            errors: [
                {
                    rule: "E-04",
                    severity: "error",
                    message: "功能分组缺少名称",
                    path: "nodes.n_module.name",
                    nodeId: "n_module",
                    field: "name",
                },
            ],
            counts: { nodes: 9, links: 1, byType: {}, errors: 1, warnings: 0 },
        });
        await setup("n_module", { map: { document: makeDocument(), validation } });

        expect(await screen.findByTestId("map-inspector-issues")).toHaveTextContent("功能分组缺少名称");
        fireEvent.click(screen.getByTestId("map-inspector-issue-0"));
        await waitFor(() => {
            expect(screen.getByLabelText(/^名称/)).toHaveFocus();
        });
    });

    it("检查器统计与树统计使用同一口径", async () => {
        await setup("n_module");
        const expected = buildMapTree(makeDocument(), "overview").stats;
        const stats = screen.getByTestId("map-inspector-stats");
        expect(stats).toHaveTextContent(`${expected.totalNodes} 节点 · ${expected.totalLinks} 链接`);
        expect(stats).toHaveTextContent(
            `模块引用 ${expected.moduleRefsWithUi}/${expected.moduleRefs} · 入口覆盖 ${expected.uiWithEntry}/${expected.uiInstances} · 入口引用 ${expected.entryRefs} · 孤立 ${expected.isolatedIds.length}`,
        );
    });
});

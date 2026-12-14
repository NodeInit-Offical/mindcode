// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MapDocument, MapValidationReport } from "../../src/design/types";
import { MapCanvas } from "../../src/renderer/src/map/MapCanvas";
import type { MapViewId } from "../../src/renderer/src/map/map-graph";
import { mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    type FakeMindCodeApi,
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\test";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
});

/** 根 + 四固定分支 + 功能分组（模块/界面引用）+ 入口分组（界面引用）+ 连接/表。 */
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
    addNode("n_module_ref", "functionModuleRef", "订单管理", "n_group", 0, { instanceId: "n_module" });
    addNode("n_ui", "ui", "订单列表", "n_instances", 1, { route: "/orders" }, "OrderList");
    addNode("n_ui_ref", "uiRef", "订单列表", "n_group", 1, { instanceId: "n_ui" });
    addNode("n_entry_group", "entryGroup", "登录入口", "n_entry", 0);
    addNode("n_entry_item", "uiRef", "订单列表", "n_entry_group", 0, { instanceId: "n_ui" });
    addNode("n_entry_item2", "uiRef", "订单列表", "n_entry_group", 1, { instanceId: "n_ui" });
    addNode("n_database", "database", "主库", "n_db", 0, { dbms: "MYSQL", code: "main" });
    addNode("n_table", "table", "用户表", "n_database", 0, { physicalName: "t_user" });
    const link = (id: string, type: "navigates" | "reads" | "crud", from: string, to: string) => ({
        id,
        type,
        from,
        to,
        props: {},
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
    });
    document.links = {
        l_navigate: link("l_navigate", "navigates", "n_ui_ref", "n_entry_item"),
        l_read: link("l_read", "reads", "n_ui", "n_table"),
        l_crud: link("l_crud", "crud", "n_module", "n_table"),
    };
    return document;
}

function setup(
    options: Parameters<typeof installFakeMindCodeApi>[0] = {},
    props: { defaultView?: MapViewId; onViewChange?: (view: MapViewId) => void } = {},
): { fake: FakeMindCodeApi } {
    const fake = installFakeMindCodeApi({
        workspaces: [],
        map: { document: makeDocument(), validation: makeMapValidationReport() },
        ...options,
    });
    render(<MapCanvas workspacePath={WORKSPACE_PATH} {...props} />);
    return { fake };
}

async function waitReady(): Promise<void> {
    await waitFor(() => {
        expect(window.__mindcodeMapCanvas?.snapshot().phase).toBe("ready");
    });
}

describe("MapCanvas", () => {
    it("加载总图并以树形渲染节点，普通视图不画跨模型链接", async () => {
        setup();
        expect(await screen.findByTestId("map-canvas")).toBeInTheDocument();
        await waitReady();

        const flow = within(screen.getByTestId("map-flow"));
        expect(await flow.findByText("测试项目")).toBeInTheDocument();
        expect(flow.getByText("订单管理")).toBeInTheDocument();
        expect(flow.getByText("用户表")).toBeInTheDocument();
        expect(screen.queryByTestId("map-lane-function")).not.toBeInTheDocument();
        expect(screen.getAllByText(/树形布局/).length).toBeGreaterThan(0);

        const snapshot = window.__mindcodeMapCanvas?.snapshot();
        expect(snapshot?.totalNodes).toBe(15);
        expect(snapshot?.visibleNodes).toBe(12);
        expect(snapshot?.totalLinks).toBe(3);
        expect(snapshot?.visibleLinks).toBe(0);
        expect(snapshot?.revision).toBe(1);

        // 层级边使用明确的左右锚点，React Flow 才能找到 Handle 并画出连线。
        const outHandle = document.querySelector(
            '.react-flow__node[data-id="n_root"] .react-flow__handle[data-handleid="out"]',
        );
        const inHandle = document.querySelector(
            '.react-flow__node[data-id="n_func"] .react-flow__handle[data-handleid="in"]',
        );
        expect(outHandle).toHaveAttribute("data-handlepos", "right");
        expect(inHandle).toHaveAttribute("data-handlepos", "left");
        // 锚点必须是节点容器的直接子级：卡片有 1–2px 边框，挂在卡片内部会让
        // left/right: 0 相对 padding box 计算，连线终点偏离节点外缘。
        expect(outHandle?.parentElement?.classList.contains("react-flow__node")).toBe(true);
        expect(inHandle?.parentElement?.classList.contains("react-flow__node")).toBe(true);
    });

    it("画布未挂载时目录页请求打开详情，加载完成后直接打开对应根图", async () => {
        // 目录页与总图分处不同路由：请求发生在画布挂载之前。
        mapUiActions.requestDetailTab("n_module", WORKSPACE_PATH);
        setup();
        await waitReady();
        await waitFor(() => {
            expect(screen.getByTestId("map-tab-n_module")).toHaveAttribute("aria-selected", "true");
        });
        expect(screen.getByTestId("map-detail-crumb")).toHaveTextContent("订单管理");
        // 详情根图已切换到模块内部，功能点可见。
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module"] .mc-map-node')).not.toBeNull();
        });
    });

    it("父子连线交点悬停显示折叠钮，收起后显示子节点数量", async () => {
        setup();
        await waitReady();
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_group"]')).not.toBeNull();
        });

        const junction = await screen.findByTestId("map-junction-n_group");
        expect(junction).toHaveAttribute("data-collapsed", "false");
        expect(junction).toHaveTextContent("−");
        expect(junction).toHaveAccessibleName(/收起「订单」/);
        expect(screen.queryByTestId("map-junction-link-n_group")).toBeNull();

        fireEvent.click(junction);
        await waitFor(() => {
            expect(screen.getByTestId("map-junction-n_group")).toHaveAttribute("data-collapsed", "true");
        });
        expect(screen.getByTestId("map-junction-n_group")).toHaveTextContent("2");
        expect(screen.getByTestId("map-junction-n_group")).toHaveAccessibleName(/展开「订单」的 2 个子节点/);
        expect(screen.getByTestId("map-junction-link-n_group")).toBeInTheDocument();
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"]')).toBeNull();
        });
        expect(document.querySelector('.react-flow__node[data-id="n_ui_ref"]')).toBeNull();
        expect(document.querySelector('.react-flow__node[data-id="n_entry_item"]')).not.toBeNull();
        expect(window.__mindcodeMapCanvas?.snapshot().visibleNodes).toBe(10);
        expect(screen.getByTestId("map-canvas")).toHaveTextContent("10 个节点 · 树形布局");

        fireEvent.click(screen.getByTestId("map-junction-n_group"));
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"]')).not.toBeNull();
        });
        expect(screen.getByTestId("map-junction-n_group")).toHaveAttribute("data-collapsed", "false");
        expect(screen.queryByTestId("map-junction-link-n_group")).toBeNull();
    });

    it("选中被折叠隐藏的节点时自动展开祖先", async () => {
        setup();
        await waitReady();
        const junction = await screen.findByTestId("map-junction-n_group");
        fireEvent.click(junction);
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"]')).toBeNull();
        });

        act(() => mapUiActions.select("n_module_ref"));
        await waitFor(() => {
            expect(screen.getByTestId("map-junction-n_group")).toHaveAttribute("data-collapsed", "false");
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"]')).not.toBeNull();
        });
    });

    it("收起包含当前选中项的子树时改选折叠节点", async () => {
        setup();
        await waitReady();
        act(() => mapUiActions.select("n_module_ref"));
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_module_ref"));

        fireEvent.click(await screen.findByTestId("map-junction-n_group"));
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_group"));
        expect(screen.getByTestId("map-junction-n_group")).toHaveAttribute("data-collapsed", "true");
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"]')).toBeNull();
        });
    });

    it("功能模块、功能点与用户界面使用独立底色类名，树行同步标记", async () => {
        const mapDocument = makeDocument();
        mapDocument.nodes.n_point = {
            id: "n_point",
            type: "functionPoint",
            name: "查询订单",
            parentId: "n_module",
            order: 0,
            fixed: false,
            props: {},
            meta: { code: "", status: "draft", version: "1.0", description: "", tags: [] },
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
        };
        installFakeMindCodeApi({
            workspaces: [],
            map: { document: mapDocument, validation: makeMapValidationReport() },
        });
        render(<MapCanvas workspacePath={WORKSPACE_PATH} />);
        expect(await screen.findByTestId("map-canvas")).toBeInTheDocument();
        await waitReady();
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"] .mc-map-node')).not.toBeNull();
        });

        // 主图只到模块/界面引用与表：引用节点保留家族底色，功能点位于详情页签。
        expect(document.querySelector('.react-flow__node[data-id="n_module_ref"] .mc-map-node')).toHaveClass(
            "mc-map-node--tone-module",
        );
        expect(document.querySelector('.react-flow__node[data-id="n_ui_ref"] .mc-map-node')).toHaveClass(
            "mc-map-node--tone-ui",
        );
        expect(document.querySelector('.react-flow__node[data-id="n_point"]')).toBeNull();

        act(() => mapUiActions.openDetailTab("n_module"));
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_point"] .mc-map-node')).toHaveClass(
                "mc-map-node--tone-point",
            );
        });
        await waitFor(() => expect(screen.getByTestId("map-tree-node-n_point")).toBeInTheDocument());

        expect(screen.getByTestId("map-tree-node-n_module").querySelector(".mc-maptree__row")).toHaveClass(
            "mc-maptree__row--tone-module",
        );
        expect(screen.getByTestId("map-tree-node-n_point").querySelector(".mc-maptree__row")).toHaveClass(
            "mc-maptree__row--tone-point",
        );
        expect(
            screen.getByTestId("map-tree-node-n_module").querySelector(".mc-maptree__dot--tone-module"),
        ).not.toBeNull();
        expect(
            screen.getByTestId("map-tree-node-n_point").querySelector(".mc-maptree__dot--tone-point"),
        ).not.toBeNull();

        // 回到总图后，用户界面实例在结构树中同样使用家族底色。
        act(() => mapUiActions.activateDetailTab(null));
        act(() => mapUiActions.select("n_ui"));
        await waitFor(() => expect(screen.getByTestId("map-tree-node-n_ui")).toBeInTheDocument());
        expect(screen.getByTestId("map-tree-node-n_ui").querySelector(".mc-maptree__row")).toHaveClass(
            "mc-maptree__row--tone-ui",
        );
        expect(screen.getByTestId("map-tree-node-n_ui").querySelector(".mc-maptree__dot--tone-ui")).not.toBeNull();
    });

    it("界面规则与界面事件使用独立色调，固定分支与系统结构使用锁定灰底", async () => {
        const mapDocument = makeDocument();
        const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
        const addUiChild = (
            id: string,
            type: MapDocument["nodes"][string]["type"],
            name: string,
            order: number,
            parentId = "n_ui",
        ): void => {
            mapDocument.nodes[id] = {
                id,
                type,
                name,
                parentId,
                order,
                fixed: false,
                props: {},
                meta: { ...meta, tags: [] },
                createdAt: TIMESTAMP,
                updatedAt: TIMESTAMP,
            };
        };
        addUiChild("n_rules", "uiRules", "界面规则", 0);
        addUiChild("n_events", "uiEvents", "界面事件", 1);
        addUiChild("n_method", "uiMethod", "加载菜单树", 0, "n_events");
        installFakeMindCodeApi({
            workspaces: [],
            map: { document: mapDocument, validation: makeMapValidationReport() },
        });
        render(<MapCanvas workspacePath={WORKSPACE_PATH} />);
        await waitReady();

        // 总图：固定分支灰底，项目根与用户创建的业务节点保持原色。
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_func"] .mc-map-node')).toHaveClass(
                "mc-map-node--locked",
            );
        });
        expect(document.querySelector('.react-flow__node[data-id="n_root"] .mc-map-node')).not.toHaveClass(
            "mc-map-node--locked",
        );
        expect(document.querySelector('.react-flow__node[data-id="n_group"] .mc-map-node')).not.toHaveClass(
            "mc-map-node--locked",
        );
        expect(document.querySelector('.react-flow__node[data-id="n_module_ref"] .mc-map-node')).not.toHaveClass(
            "mc-map-node--locked",
        );
        expect(screen.getByTestId("map-tree-node-n_func")).toHaveClass("is-locked");
        expect(screen.getByTestId("map-tree-node-n_root")).not.toHaveClass("is-locked");

        // 用户界面详情：界面规则偏蓝、界面事件偏橙，且仍标记为系统固定结构。
        act(() => mapUiActions.openDetailTab("n_ui"));
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_rules"] .mc-map-node')).toHaveClass(
                "mc-map-node--tone-rules",
            );
        });
        const rulesCard = document.querySelector('.react-flow__node[data-id="n_rules"] .mc-map-node');
        const eventsCard = document.querySelector('.react-flow__node[data-id="n_events"] .mc-map-node');
        expect(rulesCard).toHaveClass("mc-map-node--locked");
        expect(eventsCard).toHaveClass("mc-map-node--tone-events");
        expect(eventsCard).toHaveClass("mc-map-node--locked");
        expect(rulesCard).not.toHaveClass("mc-map-node--tone-events");
        expect(eventsCard).not.toHaveClass("mc-map-node--tone-rules");

        const rulesRow = screen.getByTestId("map-tree-node-n_rules");
        const eventsRow = screen.getByTestId("map-tree-node-n_events");
        expect(rulesRow).toHaveClass("is-locked");
        expect(eventsRow).toHaveClass("is-locked");
        expect(rulesRow.querySelector(".mc-maptree__row")).toHaveClass("mc-maptree__row--tone-rules");
        expect(eventsRow.querySelector(".mc-maptree__row")).toHaveClass("mc-maptree__row--tone-events");
        expect(rulesRow.querySelector(".mc-maptree__dot--tone-rules")).not.toBeNull();
        expect(eventsRow.querySelector(".mc-maptree__dot--tone-events")).not.toBeNull();

        // 界面方法沿用事件暖色系但单独一档：不再是界面家族绿，也不与事件容器同色。
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_method"] .mc-map-node')).toHaveClass(
                "mc-map-node--tone-method",
            );
        });
        const methodCard = document.querySelector('.react-flow__node[data-id="n_method"] .mc-map-node');
        expect(methodCard).not.toHaveClass("mc-map-node--tone-ui");
        expect(methodCard).not.toHaveClass("mc-map-node--tone-events");
        expect(methodCard).not.toHaveClass("mc-map-node--locked");

        const expandEvents = eventsRow.querySelector('button[aria-label="展开"]');
        if (expandEvents) {
            fireEvent.click(expandEvents);
        }
        const methodRow = await screen.findByTestId("map-tree-node-n_method");
        expect(methodRow).not.toHaveClass("is-locked");
        expect(methodRow.querySelector(".mc-maptree__row")).toHaveClass("mc-maptree__row--tone-method");
        expect(methodRow.querySelector(".mc-maptree__dot--tone-method")).not.toBeNull();
    });

    it("双击简述与文本节点直接编辑，并写回描述或名称", async () => {
        const mapDocument = makeDocument();
        const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
        const addNode = (
            id: string,
            type: MapDocument["nodes"][string]["type"],
            name: string,
            parentId: string,
            order: number,
            description = "",
        ): void => {
            mapDocument.nodes[id] = {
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
        addNode("n_brief", "functionBrief", "简述", "n_point", 0, "按条件查询订单列表");
        addNode("n_criteria", "acceptanceCriteria", "验收标准", "n_point", 1);
        addNode("n_text", "functionPointText", "按创建时间倒序", "n_criteria", 0);
        addNode("n_logic", "processingLogic", "处理逻辑", "n_point", 2);
        addNode("n_input", "processingInput", "输入参数", "n_logic", 0, "keyword: string");

        const { fake } = setup({ map: { document: mapDocument, validation: makeMapValidationReport() } });
        await waitReady();
        act(() => mapUiActions.openDetailTab("n_module"));
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_brief"]')).not.toBeNull();
        });

        const flow = within(screen.getByTestId("map-flow"));
        // 简述画布显示正文，文本节点无边框直接显示名称。
        expect(await flow.findByText("按条件查询订单列表")).toBeInTheDocument();
        expect(flow.getByText("按创建时间倒序")).toBeInTheDocument();
        expect(document.querySelector('.react-flow__node[data-id="n_brief"] .mc-map-node')).toHaveClass(
            "mc-map-node--brief",
        );
        expect(document.querySelector('.react-flow__node[data-id="n_text"] .mc-map-node')).toHaveClass(
            "mc-map-node--text",
        );

        fireEvent.doubleClick(document.querySelector('.react-flow__node[data-id="n_brief"] .mc-map-node') as Element);
        const briefInput = await screen.findByTestId("map-node-inline-n_brief");
        expect(briefInput).toHaveValue("按条件查询订单列表");
        fireEvent.change(briefInput, { target: { value: "按关键字分页查询" } });
        fireEvent.keyDown(briefInput, { key: "Enter", ctrlKey: true });
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(1));
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            { op: "update", id: "n_brief", set: { meta: { description: "按关键字分页查询" } } },
        ]);

        fireEvent.doubleClick(document.querySelector('.react-flow__node[data-id="n_text"] .mc-map-node') as Element);
        const textInput = await screen.findByTestId("map-node-inline-n_text");
        expect(textInput).toHaveValue("按创建时间倒序");
        fireEvent.change(textInput, { target: { value: "按更新时间倒序\n第二行说明" } });
        // 单独 Enter 用于输入换行，不应触发保存。
        fireEvent.keyDown(textInput, { key: "Enter" });
        expect(fake.mapApplyPatchCalls).toHaveLength(1);
        fireEvent.keyDown(textInput, { key: "Enter", ctrlKey: true });
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(2));
        expect(fake.mapApplyPatchCalls[1]?.ops).toEqual([
            { op: "update", id: "n_text", set: { name: "按更新时间倒序\n第二行说明" } },
        ]);

        // 由 store 请求画布进入编辑（新增文本节点后走同一路径）。
        act(() => mapUiActions.requestInlineEdit("n_text"));
        expect(await screen.findByTestId("map-node-inline-n_text")).toHaveValue("按创建时间倒序");
    });

    it("选中文本容器按 Tab 直接生成无边框文本节点，节点上不再显示「+」", async () => {
        const mapDocument = makeDocument();
        const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
        const addNode = (
            id: string,
            type: MapDocument["nodes"][string]["type"],
            name: string,
            parentId: string,
            order: number,
        ): void => {
            mapDocument.nodes[id] = {
                id,
                type,
                name,
                parentId,
                order,
                fixed: false,
                props: {},
                meta: { ...meta, tags: [] },
                createdAt: TIMESTAMP,
                updatedAt: TIMESTAMP,
            };
        };
        addNode("n_point", "functionPoint", "查询订单", "n_module", 0);
        addNode("n_criteria", "acceptanceCriteria", "验收标准", "n_point", 1);
        addNode("n_logic", "processingLogic", "处理逻辑", "n_point", 2);
        addNode("n_input", "processingInput", "输入参数", "n_logic", 0);
        addNode("n_output", "processingOutput", "返回参数", "n_logic", 1);

        const { fake } = setup({ map: { document: mapDocument, validation: makeMapValidationReport() } });
        await waitReady();
        act(() => mapUiActions.openDetailTab("n_module"));
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_criteria"]')).not.toBeNull();
        });

        expect(document.querySelector('[data-testid^="map-node-add-"]')).toBeNull();
        expect(document.querySelector('[data-testid^="map-tree-add-"]')).toBeNull();

        act(() => mapUiActions.select("n_criteria"));
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_criteria"));
        fireEvent.keyDown(window, { key: "Tab" });
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(1));
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_criteria",
                node: expect.objectContaining({ type: "functionPointText", name: "新文本" }),
            },
        ]);

        act(() => mapUiActions.select("n_input"));
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_input"));
        fireEvent.keyDown(window, { key: "Tab" });
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(2));
        expect(fake.mapApplyPatchCalls[1]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_input",
                node: expect.objectContaining({ type: "functionPointText", name: "新文本" }),
            },
        ]);
    });

    it("切换视图只保留对应分支并始终保留项目根", async () => {
        setup();
        await waitReady();

        fireEvent.click(screen.getByTestId("map-view-function"));
        await waitReady();

        const flow = within(screen.getByTestId("map-flow"));
        expect(await flow.findByText("测试项目")).toBeInTheDocument();
        expect(flow.getByText("订单管理")).toBeInTheDocument();
        expect(flow.queryByText("登录入口")).not.toBeInTheDocument();
        expect(flow.queryByText("用户表")).not.toBeInTheDocument();
        expect(window.__mindcodeMapCanvas?.snapshot().view).toBe("function");
        expect(window.__mindcodeMapCanvas?.snapshot().visibleNodes).toBe(5);
    });

    it("键盘快捷键：1-4 切换视图、0 适应画布、+/- 缩放与 Ctrl+F 搜索", async () => {
        setup();
        await waitReady();

        fireEvent.keyDown(window, { key: "3" });
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().view).toBe("entry"));
        fireEvent.keyDown(window, { key: "1" });
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().view).toBe("overview"));

        const zoomBefore = window.__mindcodeMapCanvas?.snapshot().viewport.zoom ?? 0;
        fireEvent.keyDown(window, { key: "+" });
        await waitFor(() =>
            expect(window.__mindcodeMapCanvas?.snapshot().viewport.zoom ?? 0).toBeGreaterThan(zoomBefore),
        );
        fireEvent.keyDown(window, { key: "-" });
        await waitFor(() =>
            expect(window.__mindcodeMapCanvas?.snapshot().viewport.zoom ?? 0).toBeLessThanOrEqual(zoomBefore),
        );
        fireEvent.keyDown(window, { key: "0" });

        const search = screen.getByTestId("map-tree-search");
        fireEvent.keyDown(window, { key: "f", ctrlKey: true });
        expect(search).toHaveFocus();
    });

    it("选中节点按 Tab 新增子节点，Shift+Tab 保留为反向移动焦点", async () => {
        setup();
        await waitReady();
        fireEvent.click(screen.getByTestId("map-view-function"));
        await waitReady();

        const func = screen.getByTestId("map-tree-node-n_func");
        const expand = within(func).queryByRole("button", { name: "展开" });
        if (expand) {
            fireEvent.click(expand);
        }
        const group = await screen.findByTestId("map-tree-node-n_group");
        group.focus();

        fireEvent.keyDown(group, { key: "Tab", shiftKey: true });
        expect(screen.queryByTestId("map-add-dialog")).not.toBeInTheDocument();

        fireEvent.keyDown(group, { key: "Tab" });
        const dialog = await screen.findByTestId("map-add-dialog");
        expect(dialog).toHaveTextContent("父级：订单");
    });

    it("画布选中可新增的节点后按 Tab 打开新增面板", async () => {
        setup();
        await waitReady();
        fireEvent.click(screen.getByTestId("map-view-function"));
        await waitReady();

        fireEvent.keyDown(window, { key: "Tab" });
        expect(screen.queryByTestId("map-add-dialog")).not.toBeInTheDocument();

        const func = screen.getByTestId("map-tree-node-n_func");
        fireEvent.keyDown(func, { key: "Enter" });
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_func"));

        fireEvent.keyDown(window, { key: "Tab" });
        expect(await screen.findByTestId("map-add-dialog")).toHaveTextContent("父级：功能模型");
    });

    it("树面板用方向键移动焦点，Enter 选中节点", async () => {
        setup();
        await waitReady();

        const root = screen.getByTestId("map-tree-node-n_root");
        root.focus();
        fireEvent.keyDown(root, { key: "ArrowDown" });
        const func = screen.getByTestId("map-tree-node-n_func");
        expect(func).toHaveFocus();

        fireEvent.keyDown(func, { key: "Enter" });
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_func"));
    });

    it("只读工作区隐藏写操作入口并显示只读标记", async () => {
        setup({ map: { document: makeDocument(), validation: makeMapValidationReport(), readOnly: true } });
        await waitReady();

        expect(screen.getByText("只读")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "校验总图" })).toBeInTheDocument();
        expect(document.querySelector('[data-testid^="map-node-add-"]')).toBeNull();
        expect(document.querySelector('[data-testid^="map-tree-add-"]')).toBeNull();
        fireEvent.keyDown(window, { key: "Tab" });
        expect(screen.queryByTestId("map-add-dialog")).not.toBeInTheDocument();
    });

    it("点击校验后更新提示与节点标记", async () => {
        const validation: MapValidationReport = makeMapValidationReport({
            ok: false,
            errors: [
                {
                    rule: "E-04",
                    severity: "error",
                    message: "功能分组缺少名称",
                    path: "nodes.n_group.name",
                    nodeId: "n_group",
                },
            ],
            counts: { nodes: 11, links: 1, byType: {}, errors: 1, warnings: 0 },
        });
        const { fake } = setup({ map: { document: makeDocument(), validation } });
        await waitReady();

        expect(screen.getByText("1 错误")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "校验总图" }));
        expect(await screen.findByText("校验失败 · 1 个错误")).toBeInTheDocument();
        expect(fake.mapValidateCalls).toHaveLength(1);
        expect(fake.mapValidateCalls[0]).toMatchObject({ workspacePath: WORKSPACE_PATH });
    });

    it("选中节点后 Ctrl+↑/↓ 调整同级顺序", async () => {
        const document = makeDocument();
        document.nodes.n_module2 = {
            ...document.nodes.n_module,
            id: "n_module2",
            name: "订单查询",
            order: 1,
        };
        const { fake } = setup({ map: { document } });
        await waitReady();
        fireEvent.click(screen.getByTestId("map-view-function"));
        await waitReady();

        act(() => mapUiActions.select("n_module_ref"));
        fireEvent.keyDown(window, { key: "ArrowDown", ctrlKey: true });

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            expectedRevision: 1,
            ops: [{ op: "move", id: "n_module_ref", parentId: "n_group", index: 1 }],
        });
        expect(await screen.findByText(/已调整「订单管理」的同级顺序/)).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-view-entry"));
        await waitReady();
        act(() => mapUiActions.select("n_entry_item"));
        fireEvent.keyDown(window, { key: "ArrowDown", ctrlKey: true });

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(2);
        });
        expect(fake.mapApplyPatchCalls[1]?.ops).toEqual([
            { op: "move", id: "n_entry_item", parentId: "n_entry_group", index: 1 },
        ]);
        expect(await screen.findByText(/已调整「订单列表」的同级顺序/)).toBeInTheDocument();
    });

    it("双击模块/界面/表打开详情页签，仍可进入摘要与表设计器", async () => {
        setup();
        await waitReady();

        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_module_ref"]')).not.toBeNull();
        });
        const moduleNode = document.querySelector('.react-flow__node[data-id="n_module_ref"]');
        if (!moduleNode) {
            throw new Error("未渲染订单管理引用节点");
        }
        fireEvent.doubleClick(moduleNode);
        expect(await screen.findByTestId("map-tab-n_module")).toHaveAttribute("aria-selected", "true");
        const crumb = await screen.findByTestId("map-detail-crumb");
        expect(crumb).toHaveTextContent("功能模块");
        expect(crumb).toHaveTextContent("订单管理");

        // 详情页签内的画布只展示模块子树；旧摘要仍可从工具栏打开。
        fireEvent.click(screen.getByTestId("map-detail-summary"));
        const moduleDetail = await screen.findByTestId("map-leaf-preview");
        expect(moduleDetail).toHaveTextContent("功能模块");
        expect(moduleDetail).toHaveTextContent("0 个功能点");
        expect(moduleDetail).toHaveTextContent("还没有功能点");
        fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));

        // 回到总图后双击表：打开表详情页签，并从工具栏进入表设计器。
        fireEvent.click(screen.getByTestId("map-tab-overview"));
        await waitReady();
        await waitFor(() => {
            expect(document.querySelector('.react-flow__node[data-id="n_table"]')).not.toBeNull();
        });
        const tableNode = document.querySelector('.react-flow__node[data-id="n_table"]');
        if (!tableNode) {
            throw new Error("未渲染用户表节点");
        }
        fireEvent.doubleClick(tableNode);
        expect(await screen.findByTestId("map-tab-n_table")).toHaveAttribute("aria-selected", "true");
        expect(await screen.findByTestId("map-detail-crumb")).toHaveTextContent("数据表");
        fireEvent.click(await screen.findByTestId("map-table-designer-open"));
        expect(await screen.findByTestId("map-table-designer")).toBeInTheDocument();
    });

    it("切换视图保留选中节点，并在节点不在当前视图时提供跳转", async () => {
        setup();
        await waitReady();

        act(() => mapUiActions.select("n_entry_item"));
        expect(await screen.findByText(/已选择 订单列表/)).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-view-function"));
        await waitReady();
        expect(screen.getByText(/已选择 订单列表 · 不在当前视图/)).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-status-jump"));
        await waitReady();

        expect(window.__mindcodeMapCanvas?.snapshot()).toMatchObject({
            view: "entry",
            selectedId: "n_entry_item",
        });
        await waitFor(() => {
            expect(screen.getByText(/已选择 订单列表/)).not.toHaveTextContent("不在当前视图");
        });
    });

    it("选中深层节点时结构树自动展开祖先", async () => {
        setup();
        await waitReady();

        act(() => mapUiActions.select("n_ui"));
        expect(await screen.findByTestId("map-tree-node-n_ui")).toBeInTheDocument();
    });

    it("补丁预览在画布叠加新增节点与勾选淡化，不写盘", async () => {
        const { fake } = setup();
        await waitReady();
        const added = {
            id: "n_preview_stock",
            type: "functionGroup" as const,
            name: "库存预览",
            parentId: "n_func",
            order: 2,
            fixed: false,
            props: {},
            meta: { code: "", status: "draft" as const, version: "1.0", description: "", tags: [] },
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
        };
        const diff = {
            addedNodes: [added],
            updatedNodes: [],
            removedNodes: [],
            addedLinks: [],
            updatedLinks: [],
            removedLinks: [],
        };

        act(() =>
            mapUiActions.setPatchPreview({
                workspacePath: WORKSPACE_PATH,
                diff,
                selectedNodeIds: [added.id],
                selectedLinkIds: [],
                focusNodeId: null,
            }),
        );
        await waitFor(() => {
            expect(document.querySelector(`.react-flow__node[data-id="${added.id}"]`)).not.toBeNull();
        });

        const rendered = document.querySelector(`.react-flow__node[data-id="${added.id}"] .mc-map-node`);
        expect(rendered).toHaveAttribute("data-patch-state", "add");
        expect(rendered).toHaveClass("mc-map-node--patch-add");
        expect(screen.getByTestId("map-patch-preview")).toHaveTextContent("补丁预览");
        expect(fake.mapApplyPatchCalls).toHaveLength(0);

        act(() =>
            mapUiActions.setPatchPreview({
                workspacePath: WORKSPACE_PATH,
                diff,
                selectedNodeIds: [],
                selectedLinkIds: [],
                focusNodeId: null,
            }),
        );
        await waitFor(() => expect(rendered).toHaveClass("is-patch-off"));

        act(() => mapUiActions.clearPatchPreview());
        await waitFor(() => {
            expect(document.querySelector(`.react-flow__node[data-id="${added.id}"]`)).toBeNull();
        });
        expect(screen.queryByTestId("map-patch-preview")).not.toBeInTheDocument();
        expect(fake.mapApplyPatchCalls).toHaveLength(0);
    });

    it("加载完成后应用默认视图，用户切换时回调且只应用一次", async () => {
        const changes: MapViewId[] = [];
        setup({}, { defaultView: "table", onViewChange: (view) => changes.push(view) });
        await waitReady();

        await waitFor(() => expect(screen.getByTestId("map-view-table")).toHaveAttribute("aria-pressed", "true"));
        expect(window.__mindcodeMapCanvas?.snapshot().view).toBe("table");
        expect(changes).toEqual([]);

        fireEvent.click(screen.getByTestId("map-view-entry"));
        await waitFor(() => expect(screen.getByTestId("map-view-entry")).toHaveAttribute("aria-pressed", "true"));
        expect(changes).toEqual(["entry"]);

        fireEvent.keyDown(window, { key: "2" });
        await waitFor(() => expect(screen.getByTestId("map-view-function")).toHaveAttribute("aria-pressed", "true"));
        expect(changes).toEqual(["entry", "function"]);
        expect(window.__mindcodeMapCanvas?.snapshot().view).toBe("function");
    });
});

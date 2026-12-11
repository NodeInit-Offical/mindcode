// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapDocument, MapNodeType } from "../../src/design/types";
import { MapCanvas } from "../../src/renderer/src/map/MapCanvas";
import { getMapUiState, mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    type FakeMindCodeApi,
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\nodes";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
});

function addNode(
    document: MapDocument,
    id: string,
    type: MapNodeType,
    name: string,
    parentId: string,
    order: number,
    props: Record<string, unknown> = {},
    code = "",
): void {
    const meta = { code, status: "draft", version: "1.0", description: "", tags: [] };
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
}

/** 根 + 两个功能分组（引用模块/界面）+ 入口分组（引用界面）+ 连接/环境/两张表。 */
function makeDocument(): MapDocument {
    const document = makeFakeMapDocument({ revision: 1 });
    addNode(document, "n_group", "functionGroup", "订单", "n_func", 0);
    addNode(document, "n_group2", "functionGroup", "会员", "n_func", 1);
    addNode(document, "n_module", "functionModule", "订单管理", "n_instances", 0, {}, "OrderController");
    addNode(document, "n_module_ref", "functionModuleRef", "订单管理", "n_group", 0, {
        instanceId: "n_module",
    });
    addNode(document, "n_ui", "ui", "订单列表", "n_instances", 1, { route: "/orders" }, "OrderList");
    addNode(document, "n_ui_ref", "uiRef", "订单列表", "n_group", 1, { instanceId: "n_ui" });
    addNode(document, "n_ui2", "ui", "会员列表", "n_instances", 2, { route: "/members" }, "MemberList");
    addNode(document, "n_entry_group", "entryGroup", "订单入口", "n_entry", 0);
    addNode(document, "n_entry_item", "uiRef", "订单列表", "n_entry_group", 0, { instanceId: "n_ui" });
    addNode(document, "n_entry_item2", "uiRef", "订单列表", "n_entry_group", 1, { instanceId: "n_ui" });
    addNode(document, "n_database", "database", "主库", "n_db", 0, { code: "main", dbms: "mysql" });
    addNode(document, "n_table", "table", "订单表", "n_database", 0, { physicalName: "t_order" }, "t_order");
    addNode(document, "n_table2", "table", "会员表", "n_database", 1, { physicalName: "t_member" }, "t_member");
    const link = (id: string, type: "navigates" | "reads" | "writes" | "crud" | "fk", from: string, to: string) => ({
        id,
        type,
        from,
        to,
        props: {},
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
    });
    document.links = {
        l_navigate: link("l_navigate", "navigates", "n_entry_item", "n_entry_item2"),
        l_crud: link("l_crud", "crud", "n_module", "n_table"),
        l_read: link("l_read", "reads", "n_ui", "n_table"),
    };
    return document;
}

function makeFunctionPointDocument(): MapDocument {
    const document = makeDocument();
    addNode(document, "n_point", "functionPoint", "查询订单", "n_module", 0);
    addNode(document, "n_point_brief", "functionBrief", "简述", "n_point", 0);
    addNode(document, "n_point_criteria", "acceptanceCriteria", "验收标准", "n_point", 1);
    addNode(document, "n_point_criterion", "functionPointText", "按创建时间倒序", "n_point_criteria", 0);
    addNode(document, "n_point_logic", "processingLogic", "处理逻辑", "n_point", 2);
    addNode(document, "n_point_input", "processingInput", "输入参数", "n_point_logic", 0);
    addNode(document, "n_point_output", "processingOutput", "返回参数", "n_point_logic", 1);
    addNode(document, "n_point_step", "processingStep", "处理步骤", "n_point_logic", 2);
    document.nodes.n_point_brief.meta.description = "按条件查询订单列表。";
    document.nodes.n_point_input.meta.description = "keyword: string";
    document.nodes.n_point_output.meta.description = "orders: Order[]";
    document.nodes.n_point_step.meta.description = "1. 校验参数\n2. 查询并返回列表";
    return document;
}

function makeUiDocument(): MapDocument {
    const document = makeDocument();
    addNode(document, "n_ui_params", "uiParams", "参数变量", "n_ui", 0);
    addNode(document, "n_ui_input", "uiInputParam", "输入参数", "n_ui_params", 0);
    addNode(document, "n_ui_input_text", "uiText", "keyword: string · 查询关键字", "n_ui_input", 0);
    addNode(document, "n_ui_output", "uiOutputParam", "返回参数", "n_ui_params", 1);
    addNode(document, "n_ui_output_text", "uiText", "orders: Order[] · 订单列表", "n_ui_output", 0);
    addNode(document, "n_ui_variable", "uiVariable", "界面变量", "n_ui_params", 2);
    addNode(document, "n_ui_variable_text", "uiText", "page: number · 当前页码", "n_ui_variable", 0);
    addNode(document, "n_ui_events", "uiEvents", "界面事件", "n_ui", 1);
    addNode(document, "n_ui_method", "uiMethod", "提交查询", "n_ui_events", 0);
    addNode(document, "n_ui_method_brief", "functionBrief", "简述", "n_ui_method", 0);
    addNode(document, "n_ui_method_criteria", "acceptanceCriteria", "验收标准", "n_ui_method", 1);
    addNode(document, "n_ui_rules", "uiRules", "界面规则", "n_ui", 2);
    addNode(document, "n_ui_layout", "uiLayout", "查询栏", "n_ui_rules", 0);
    addNode(document, "n_ui_layout_text", "uiText", "关键字输入框", "n_ui_layout", 0);
    addNode(document, "n_ui_layout_button", "uiLayout", "按钮栏", "n_ui_layout", 1);
    addNode(document, "n_ui_layout_button_text", "uiText", "查询 / 重置", "n_ui_layout_button", 0);
    return document;
}

function setup(options: Parameters<typeof installFakeMindCodeApi>[0] = {}): { fake: FakeMindCodeApi } {
    const fake = installFakeMindCodeApi({
        workspaces: [],
        map: { document: makeDocument(), validation: makeMapValidationReport() },
        ...options,
    });
    render(<MapCanvas workspacePath={WORKSPACE_PATH} />);
    return { fake };
}

async function waitReady(): Promise<void> {
    await waitFor(() => {
        expect(window.__mindcodeMapCanvas?.snapshot().phase).toBe("ready");
    });
}

/** 总览只读；增量编辑需先切到对应分支视图。 */
async function showView(view: "function" | "entry" | "table"): Promise<void> {
    fireEvent.click(screen.getByTestId(`map-view-${view}`));
    await waitReady();
}

async function openMenu(testId: string): Promise<HTMLElement> {
    fireEvent.contextMenu(screen.getByTestId(testId));
    const menu = await screen.findByTestId("map-node-menu");
    expect(menu).toBeInTheDocument();
    return menu;
}

/** 展开树节点，让子节点行渲染出来。 */
async function expandTreeNode(testId: string): Promise<void> {
    const row = await screen.findByTestId(testId);
    const expand = within(row).queryByRole("button", { name: "展开" });
    if (expand) {
        fireEvent.click(expand);
    }
    await waitFor(() => {
        expect(within(row).getByRole("button", { name: "折叠" })).toBeInTheDocument();
    });
}

/** 总览默认展开到固定分支，功能分组与入口项需要再展开一级。 */
async function revealFunctionTree(): Promise<void> {
    await expandTreeNode("map-tree-node-n_func");
}

describe("MapCanvas 节点操作", () => {
    it("树内按 Tab 新增子节点并按 revision 应用 add 补丁", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        fireEvent.keyDown(screen.getByTestId("map-tree-node-n_group"), { key: "Tab" });
        expect(await screen.findByTestId("map-add-dialog")).toBeInTheDocument();

        fireEvent.click(await screen.findByTestId("map-add-choose-functionGroup"));
        fireEvent.change(screen.getByTestId("map-add-name"), { target: { value: "订单查询" } });
        fireEvent.click(screen.getByTestId("map-add-submit"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        const request = fake.mapApplyPatchCalls[0];
        expect(request).toMatchObject({ workspacePath: WORKSPACE_PATH, expectedRevision: 1 });
        expect(request?.ops).toEqual([
            {
                op: "add",
                parentId: "n_group",
                node: expect.objectContaining({
                    id: expect.stringMatching(/^n_[0-9A-HJKMNP-TV-Z]{26}$/),
                    type: "functionGroup",
                    name: "订单查询",
                }),
            },
        ]);
        expect(await screen.findByText(/已创建「订单查询」 · rev 2/)).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-notice-undo"));
        await waitFor(() => {
            expect(fake.mapRestoreCalls).toHaveLength(1);
        });
        expect(fake.mapRestoreCalls[0]).toEqual({ workspacePath: WORKSPACE_PATH, revision: 1 });
        expect(await screen.findByText(/已撤销「已创建「订单查询」」/)).toBeInTheDocument();
    });

    it("多个可选项先问要新建什么，表单可返回重选", async () => {
        setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        fireEvent.keyDown(screen.getByTestId("map-tree-node-n_group"), { key: "Tab" });
        const dialog = await screen.findByTestId("map-add-dialog");
        expect(dialog).toHaveTextContent("要新建什么？");
        expect(screen.getByTestId("map-add-choose-functionGroup")).toBeInTheDocument();
        expect(screen.getByTestId("map-add-choose-functionModuleRef")).toBeInTheDocument();
        expect(screen.getByTestId("map-add-choose-uiRef")).toBeInTheDocument();
        expect(screen.queryByTestId("map-add-choose-ui")).not.toBeInTheDocument();
        expect(screen.queryByTestId("map-add-name")).not.toBeInTheDocument();
        expect(screen.queryByRole("radio", { name: "功能菜单" })).not.toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-add-choose-functionGroup"));
        expect(screen.getByTestId("map-add-dialog")).toHaveTextContent("新建功能菜单");

        fireEvent.click(screen.getByTestId("map-add-back"));
        expect(screen.getByTestId("map-add-dialog")).toHaveTextContent("要新建什么？");
        expect(screen.queryByTestId("map-add-name")).not.toBeInTheDocument();
    });

    it("画布选中节点按 Tab 打开同一新增弹层，节点与结构树不再显示「+」", async () => {
        setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        expect(document.querySelector('[data-testid^="map-node-add-"]')).toBeNull();
        expect(document.querySelector('[data-testid^="map-tree-add-"]')).toBeNull();

        fireEvent.click(screen.getByTestId("map-tree-node-n_group"));
        await waitFor(() => expect(getMapUiState().selectedId).toBe("n_group"));
        fireEvent.keyDown(window, { key: "Tab" });
        expect(await screen.findByTestId("map-add-dialog")).toBeInTheDocument();
        expect(screen.getByTestId("map-add-dialog")).toHaveTextContent("父级：订单");
    });

    it("右键菜单只保留六个编辑动作与查看/定位", async () => {
        setup();
        await waitReady();
        await revealFunctionTree();

        const menu = await openMenu("map-tree-node-n_group");
        expect(within(menu).getByRole("menuitem", { name: "新增子节点" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "修改（F2）" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "复制" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "剪切" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: /粘贴/ })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "删除（Delete）" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "查看" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "在画布中定位" })).toBeInTheDocument();
        expect(within(menu).queryByRole("menuitem", { name: "移动到…" })).not.toBeInTheDocument();
        expect(within(menu).queryByRole("menuitem", { name: "创建链接…" })).not.toBeInTheDocument();
    });

    it("右键删除子树需输入 DELETE，并发送 cascade remove", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        const menu = await openMenu("map-tree-node-n_group");
        expect(menu).toHaveTextContent("订单");

        fireEvent.click(screen.getByRole("menuitem", { name: "删除（Delete）" }));
        expect(await screen.findByTestId("map-delete-dialog")).toHaveTextContent("2 个后代节点");
        const confirm = screen.getByTestId("map-delete-confirm");
        expect(confirm).toBeDisabled();

        fireEvent.change(screen.getByTestId("map-delete-confirm-input"), { target: { value: "DELETE" } });
        expect(confirm).not.toBeDisabled();
        fireEvent.click(confirm);

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            expectedRevision: 1,
            ops: [{ op: "remove", id: "n_group", cascade: true }],
        });
        expect(await screen.findByText(/已删除「订单」 · rev 2/)).toBeInTheDocument();
    });

    it("复制只写入剪贴板，选中父节点粘贴后才生成新 id、内部链接与「副本」名称", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        await openMenu("map-tree-node-n_group");
        fireEvent.click(screen.getByRole("menuitem", { name: "复制" }));
        expect(getMapUiState().clipboard).toMatchObject({ mode: "copy", nodeId: "n_group" });
        expect(fake.mapApplyPatchCalls).toHaveLength(0);

        await openMenu("map-tree-node-n_func");
        const paste = screen.getByTestId("map-menu-paste");
        expect(paste).toBeEnabled();
        fireEvent.click(paste);

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        const ops = fake.mapApplyPatchCalls[0]?.ops ?? [];
        const adds = ops.filter((op) => op.op === "add");
        expect(adds).toHaveLength(3);
        expect(adds[0]).toMatchObject({
            parentId: "n_func",
            node: { type: "functionGroup", name: expect.stringContaining("订单 副本") },
        });
        const links = ops.filter((op) => op.op === "link");
        expect(links).toHaveLength(0);
        expect(await screen.findByText(/已粘贴「订单 副本/)).toBeInTheDocument();
        expect(getMapUiState().clipboard).toMatchObject({ mode: "copy", nodeId: "n_group" });
    });

    it("剪切后粘贴到父节点移动原子树，并清空剪贴板", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        await openMenu("map-tree-node-n_group2");
        fireEvent.click(screen.getByRole("menuitem", { name: "剪切" }));
        expect(getMapUiState().clipboard).toMatchObject({ mode: "cut", nodeId: "n_group2" });

        await openMenu("map-tree-node-n_group");
        fireEvent.click(screen.getByTestId("map-menu-paste"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            expectedRevision: 1,
            ops: [{ op: "move", id: "n_group2", parentId: "n_group" }],
        });
        expect(await screen.findByText(/已移动「会员」/)).toBeInTheDocument();
        expect(getMapUiState().clipboard).toBeNull();
    });

    it("粘贴必须选中可容纳剪贴板节点的父节点", async () => {
        setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");

        await openMenu("map-tree-node-n_group");
        fireEvent.click(screen.getByRole("menuitem", { name: "复制" }));

        // 功能菜单不能粘贴到入口分组下。
        await showView("entry");
        await openMenu("map-tree-node-n_entry_group");
        expect(screen.getByTestId("map-menu-paste")).toBeDisabled();
    });

    it("引用节点显示复制/剪切但不显示修改，可剪切到其他分组", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");

        const menu = await openMenu("map-tree-node-n_module_ref");
        expect(within(menu).queryByRole("menuitem", { name: "修改（F2）" })).not.toBeInTheDocument();
        fireEvent.click(within(menu).getByRole("menuitem", { name: "剪切" }));
        expect(getMapUiState().clipboard).toMatchObject({ mode: "cut", nodeId: "n_module_ref" });

        await openMenu("map-tree-node-n_group2");
        fireEvent.click(screen.getByTestId("map-menu-paste"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            expectedRevision: 1,
            ops: [{ op: "move", id: "n_module_ref", parentId: "n_group2" }],
        });
        expect(getMapUiState().clipboard).toBeNull();
    });

    it("从模块详情剪切实例后，粘贴到功能分组创建引用且实例保持原位", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        act(() => mapUiActions.openDetailTab("n_module"));
        await screen.findByTestId("map-detail-crumb");

        const detailMenu = await openMenu("map-tree-node-n_module");
        fireEvent.click(within(detailMenu).getByRole("menuitem", { name: "剪切" }));
        expect(getMapUiState().clipboard).toMatchObject({ mode: "cut", nodeId: "n_module" });

        fireEvent.click(screen.getByTestId("map-tab-overview"));
        await waitReady();
        await revealFunctionTree();

        await openMenu("map-tree-node-n_group2");
        const paste = screen.getByTestId("map-menu-paste");
        expect(paste).toHaveTextContent("粘贴为引用「订单管理」");
        expect(paste).toBeEnabled();
        expect(paste).toHaveAttribute("title", "将创建引用节点，实例本身不会被移动");
        fireEvent.click(paste);

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        const ops = fake.mapApplyPatchCalls[0]?.ops ?? [];
        expect(ops).toHaveLength(1);
        expect(ops[0]).toMatchObject({
            op: "add",
            parentId: "n_group2",
            node: {
                type: "functionModuleRef",
                name: "订单管理",
                props: { instanceId: "n_module" },
            },
        });
        expect(ops.some((op) => op.op === "move" || op.op === "remove")).toBe(false);
        expect(await screen.findByText(/已创建引用「订单管理」（实例保持原位）/)).toBeInTheDocument();
        expect(getMapUiState().clipboard).toBeNull();
    });

    it("复制界面实例后粘贴到入口分组创建引用并保留剪贴板", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        act(() => mapUiActions.openDetailTab("n_ui"));
        await screen.findByTestId("map-detail-crumb");

        const detailMenu = await openMenu("map-tree-node-n_ui");
        fireEvent.click(within(detailMenu).getByRole("menuitem", { name: "复制" }));
        expect(getMapUiState().clipboard).toMatchObject({ mode: "copy", nodeId: "n_ui" });

        fireEvent.click(screen.getByTestId("map-tab-overview"));
        await waitReady();
        await showView("entry");

        await openMenu("map-tree-node-n_entry_group");
        const paste = screen.getByTestId("map-menu-paste");
        expect(paste).toHaveTextContent("粘贴为引用「订单列表」");
        expect(paste).toHaveAttribute("title", "将创建引用节点，实例本身不会被修改");
        fireEvent.click(paste);

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        const ops = fake.mapApplyPatchCalls[0]?.ops ?? [];
        expect(ops).toHaveLength(1);
        expect(ops[0]).toMatchObject({
            op: "add",
            parentId: "n_entry_group",
            node: { type: "uiRef", name: "订单列表", props: { instanceId: "n_ui" } },
        });
        expect(await screen.findByText(/已创建引用「订单列表」 · rev 2/)).toBeInTheDocument();
        // 复制粘贴为引用不消耗剪贴板，可继续引用到其他分组。
        expect(getMapUiState().clipboard).toMatchObject({ mode: "copy", nodeId: "n_ui" });
    });

    it("树内同级拖拽生成排序 move index", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();

        const dataTransfer = {
            effectAllowed: "",
            dropEffect: "",
            setData: vi.fn(),
            getData: vi.fn(() => "n_group"),
        };
        const source = screen.getByTestId("map-tree-node-n_group");
        const target = screen.getByTestId("map-tree-node-n_group2");
        fireEvent.dragStart(source, { dataTransfer });
        fireEvent.dragOver(target, { dataTransfer });
        fireEvent.drop(target, { dataTransfer });

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]).toMatchObject({
            expectedRevision: 1,
            ops: [{ op: "move", id: "n_group", parentId: "n_func", index: 1 }],
        });
        expect(await screen.findByText(/已调整「订单」顺序/)).toBeInTheDocument();
    });

    it("跨级拖拽提示改用剪切/粘贴", async () => {
        setup();
        await waitReady();
        await showView("function");
        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");

        const dataTransfer = {
            effectAllowed: "",
            dropEffect: "",
            setData: vi.fn(),
            getData: vi.fn(() => "n_module_ref"),
        };
        const source = screen.getByTestId("map-tree-node-n_module_ref");
        const target = screen.getByTestId("map-tree-node-n_group2");
        fireEvent.dragStart(source, { dataTransfer });
        fireEvent.dragOver(target, { dataTransfer });
        fireEvent.drop(target, { dataTransfer });

        expect(await screen.findByText(/跨级移动请使用剪切\/粘贴/)).toBeInTheDocument();
    });

    it("只读工作区不显示新增入口且剪贴板动作禁用", async () => {
        setup({ map: { document: makeDocument(), validation: makeMapValidationReport(), readOnly: true } });
        await waitReady();

        expect(document.querySelector('[data-testid^="map-node-add-"]')).toBeNull();
        expect(document.querySelector('[data-testid^="map-tree-add-"]')).toBeNull();
        await revealFunctionTree();
        fireEvent.keyDown(screen.getByTestId("map-tree-node-n_group"), { key: "Tab" });
        expect(screen.queryByTestId("map-add-dialog")).not.toBeInTheDocument();
        const menu = await openMenu("map-tree-node-n_group");
        expect(menu).toHaveTextContent("订单");
        expect(screen.getByRole("menuitem", { name: "新增子节点" })).toBeDisabled();
        expect(screen.getByRole("menuitem", { name: "复制" })).toBeDisabled();
        expect(screen.getByRole("menuitem", { name: "剪切" })).toBeDisabled();
    });

    it("功能模块下新增功能点，并在同一补丁生成固定结构", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("function");
        act(() => mapUiActions.openDetailTab("n_module"));
        await screen.findByTestId("map-detail-crumb");

        fireEvent.keyDown(screen.getByTestId("map-tree-node-n_module"), { key: "Tab" });
        expect(await screen.findByTestId("map-add-dialog")).toBeInTheDocument();
        // 功能模块下只有“功能点”一个可选项，直接进入表单并显示“新建功能点”。
        expect(screen.getByTestId("map-add-dialog")).toHaveTextContent("新建功能点");
        fireEvent.change(screen.getByTestId("map-add-name"), { target: { value: "查询订单" } });
        fireEvent.click(screen.getByTestId("map-add-submit"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        const ops = fake.mapApplyPatchCalls[0]?.ops ?? [];
        const adds = ops.filter((op) => op.op === "add");
        expect(adds).toHaveLength(8);
        const types = adds.flatMap((op) => (op.op === "add" ? [op.node.type] : []));
        expect(types).toEqual([
            "functionPoint",
            "functionBrief",
            "acceptanceCriteria",
            "processingLogic",
            "processingInput",
            "processingOutput",
            "functionPointText",
            "processingStep",
        ]);
        expect(adds[0]).toMatchObject({ parentId: "n_module", node: { name: "查询订单" } });
        const outputText = adds.find((op) => op.op === "add" && op.node.type === "functionPointText");
        expect(outputText).toMatchObject({ node: { name: "新文本" } });
    });

    it("入口模型下新增入口分组，并在入口分组下引用已有界面", async () => {
        const { fake } = setup();
        await waitReady();
        await showView("entry");

        fireEvent.keyDown(screen.getByTestId("map-tree-node-n_entry"), { key: "Tab" });
        expect(await screen.findByTestId("map-add-dialog")).toHaveTextContent("新建入口分组");
        fireEvent.change(screen.getByTestId("map-add-name"), { target: { value: "管理后台" } });
        fireEvent.click(screen.getByTestId("map-add-submit"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_entry",
                node: expect.objectContaining({ type: "entryGroup", name: "管理后台" }),
            },
        ]);

        const menu = await openMenu("map-tree-node-n_entry_group");
        fireEvent.click(within(menu).getByRole("menuitem", { name: "引用界面" }));
        expect(await screen.findByTestId("map-ref-dialog")).toHaveTextContent("引用界面");
        fireEvent.click(await screen.findByTestId("map-ref-target-n_ui2"));
        fireEvent.click(screen.getByTestId("map-ref-submit"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(2);
        });
        expect(fake.mapApplyPatchCalls[1]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_entry_group",
                node: expect.objectContaining({
                    type: "uiRef",
                    name: "会员列表",
                    props: { instanceId: "n_ui2" },
                }),
            },
        ]);
        expect(await screen.findByText(/已引用「会员列表」 · rev 3/)).toBeInTheDocument();
    });

    it("处理步骤引用功能点时可在弹层中选择已有功能点", async () => {
        const { fake } = setup({
            map: { document: makeFunctionPointDocument(), validation: makeMapValidationReport() },
        });
        await waitReady();
        await showView("function");
        act(() =>
            mapUiActions.openNodeDialog({ kind: "add", parentId: "n_point_step", presetType: "functionPointRef" }),
        );

        const dialog = await screen.findByTestId("map-ref-dialog");
        expect(dialog).toHaveTextContent("引用功能点");
        // 选择器必须渲染在弹层正文里（此前绝对定位到面板外导致正文空白）。
        expect(within(dialog).getByTestId("map-ref-search")).toBeInTheDocument();
        const option = within(dialog).getByTestId("map-ref-target-n_point");
        expect(option).toHaveTextContent("查询订单");
        fireEvent.click(option);
        fireEvent.click(screen.getByTestId("map-ref-submit"));

        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(1));
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_point_step",
                node: expect.objectContaining({
                    type: "functionPointRef",
                    name: "查询订单",
                    props: { instanceId: "n_point" },
                }),
            },
        ]);
    });

    it("固定结构节点右键菜单只保留查看与定位，功能点仍可改名和删除", async () => {
        setup({
            map: { document: makeFunctionPointDocument(), validation: makeMapValidationReport() },
        });
        await waitReady();
        act(() => mapUiActions.openDetailTab("n_module"));
        await screen.findByTestId("map-detail-crumb");
        await expandTreeNode("map-tree-node-n_point");

        const briefMenu = await openMenu("map-tree-node-n_point_brief");
        expect(within(briefMenu).queryByRole("menuitem", { name: "修改（F2）" })).not.toBeInTheDocument();
        expect(within(briefMenu).queryByRole("menuitem", { name: "复制" })).not.toBeInTheDocument();
        expect(within(briefMenu).queryByRole("menuitem", { name: "剪切" })).not.toBeInTheDocument();
        expect(within(briefMenu).queryByRole("menuitem", { name: "删除（Delete）" })).not.toBeInTheDocument();
        expect(within(briefMenu).getByRole("menuitem", { name: "新增子节点" })).toBeDisabled();
        expect(within(briefMenu).getByRole("menuitem", { name: "查看" })).toBeInTheDocument();

        const criteriaMenu = await openMenu("map-tree-node-n_point_criteria");
        expect(within(criteriaMenu).getByRole("menuitem", { name: "新增子节点" })).toBeEnabled();

        await expandTreeNode("map-tree-node-n_point_logic");
        const outputMenu = await openMenu("map-tree-node-n_point_output");
        expect(within(outputMenu).getByRole("menuitem", { name: "新增子节点" })).toBeDisabled();

        const pointMenu = await openMenu("map-tree-node-n_point");
        expect(within(pointMenu).getByRole("menuitem", { name: "新增子节点" })).toBeDisabled();
        expect(within(pointMenu).getByRole("menuitem", { name: "修改（F2）" })).toBeEnabled();
        expect(within(pointMenu).getByRole("menuitem", { name: "复制" })).toBeEnabled();
        expect(within(pointMenu).getByRole("menuitem", { name: "删除（Delete）" })).toBeEnabled();
    });

    it("文本节点新增弹层使用多行输入并保留换行", async () => {
        const { fake } = setup({
            map: { document: makeFunctionPointDocument(), validation: makeMapValidationReport() },
        });
        await waitReady();
        await showView("function");
        act(() => mapUiActions.openNodeDialog({ kind: "add", parentId: "n_point_criteria" }));
        const name = await screen.findByTestId("map-add-name");
        expect(name.tagName).toBe("TEXTAREA");
        fireEvent.change(name, { target: { value: "第一行\n第二行" } });
        fireEvent.click(screen.getByTestId("map-add-submit"));
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(1));
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_point_criteria",
                node: expect.objectContaining({
                    type: "functionPointText",
                    name: "第一行\n第二行",
                }),
            },
        ]);
    });

    it("功能模块详情列出功能点，功能点详情展示简述、验收标准与折叠处理逻辑", async () => {
        const { fake } = setup({
            map: { document: makeFunctionPointDocument(), validation: makeMapValidationReport() },
        });
        await waitReady();
        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");

        fireEvent.doubleClick(screen.getByTestId("map-tree-node-n_module_ref"));
        expect(await screen.findByTestId("map-detail-crumb")).toHaveTextContent("订单管理");
        expect(screen.getByTestId("map-tab-n_module")).toHaveAttribute("aria-selected", "true");
        fireEvent.click(await screen.findByTestId("map-detail-summary"));
        const moduleDetail = await screen.findByTestId("map-leaf-preview");
        expect(moduleDetail).toHaveTextContent("1 个功能点");
        expect(within(moduleDetail).getByTestId("map-leaf-add-function-point")).toBeInTheDocument();
        fireEvent.click(within(moduleDetail).getByTestId("map-leaf-function-point-item"));

        const detail = await screen.findByTestId("map-leaf-function-point");
        expect(detail).toHaveTextContent("查询订单");
        expect(detail).toHaveTextContent("按条件查询订单列表。");
        expect(within(detail).getByText("按创建时间倒序")).toBeInTheDocument();
        expect(within(detail).getByTestId("map-leaf-logic")).toHaveTextContent("输入参数");
        expect(within(detail).getByText("keyword: string")).toBeInTheDocument();
        // 旧版正文存在固定结构描述里：只读展示，返回参数为空时仍允许补一条文本节点。
        expect(within(detail).getByText("orders: Order[]")).toBeInTheDocument();
        expect(within(detail).getAllByText(/旧版内容仅展示/)).toHaveLength(3);
        expect(within(detail).getByTestId("map-leaf-add-output-text")).toBeInTheDocument();

        fireEvent.change(screen.getByTestId("map-leaf-criterion-input"), {
            target: { value: "结果为空时提示" },
        });
        fireEvent.click(screen.getByTestId("map-leaf-add-criterion"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_point_criteria",
                node: expect.objectContaining({
                    type: "functionPointText",
                    name: "结果为空时提示",
                }),
            },
        ]);
    });

    it("详情文本条目支持换行，Ctrl/⌘+Enter 保存且 Enter 不提交", async () => {
        const { fake } = setup({
            map: { document: makeFunctionPointDocument(), validation: makeMapValidationReport() },
        });
        await waitReady();
        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");

        fireEvent.doubleClick(screen.getByTestId("map-tree-node-n_module_ref"));
        await screen.findByTestId("map-detail-crumb");
        fireEvent.click(await screen.findByTestId("map-detail-summary"));
        fireEvent.click(
            within(await screen.findByTestId("map-leaf-preview")).getByTestId("map-leaf-function-point-item"),
        );

        const detail = await screen.findByTestId("map-leaf-function-point");
        fireEvent.click(within(detail).getByRole("button", { name: "编辑验收标准" }));
        const editor = within(detail).getByLabelText("验收标准内容");
        fireEvent.change(editor, { target: { value: "第一行\n第二行" } });
        fireEvent.keyDown(editor, { key: "Enter" });
        expect(fake.mapApplyPatchCalls).toHaveLength(0);
        fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
        await waitFor(() => expect(fake.mapApplyPatchCalls).toHaveLength(1));
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "update",
                id: "n_point_criterion",
                set: { name: "第一行\n第二行" },
            },
        ]);
    });

    it("用户界面详情展示参数变量、界面规则与页面结构，并可新增界面文本", async () => {
        const { fake } = setup({
            map: { document: makeUiDocument(), validation: makeMapValidationReport() },
        });
        await waitReady();
        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");

        fireEvent.doubleClick(screen.getByTestId("map-tree-node-n_ui_ref"));
        expect(await screen.findByTestId("map-detail-crumb")).toHaveTextContent("订单列表");
        expect(screen.getByTestId("map-tab-n_ui")).toHaveAttribute("aria-selected", "true");
        fireEvent.click(await screen.findByTestId("map-detail-summary"));
        const detail = await screen.findByTestId("map-leaf-ui");
        expect(detail).toHaveTextContent("参数变量");
        expect(within(detail).getByText("keyword: string · 查询关键字")).toBeInTheDocument();
        expect(within(detail).getByText("orders: Order[] · 订单列表")).toBeInTheDocument();
        expect(within(detail).getByText("page: number · 当前页码")).toBeInTheDocument();
        expect(within(detail).getByTestId("map-leaf-ui-events")).toHaveTextContent("提交查询");
        expect(within(detail).getByTestId("map-leaf-ui-rules")).toHaveTextContent("查询栏");
        expect(detail.textContent?.indexOf("界面规则")).toBeLessThan(detail.textContent?.indexOf("界面事件") ?? -1);
        expect(within(detail).getByText("关键字输入框")).toBeInTheDocument();
        expect(within(detail).getByText("按钮栏")).toBeInTheDocument();
        expect(within(detail).getByText("查询 / 重置")).toBeInTheDocument();
        // 返回参数默认已有文本，不再提供新增入口。
        expect(within(detail).queryByTestId("map-leaf-add-ui-output-text")).not.toBeInTheDocument();

        fireEvent.change(within(detail).getByTestId("map-leaf-ui-input-text-input"), {
            target: { value: "status: string · 订单状态" },
        });
        fireEvent.click(within(detail).getByTestId("map-leaf-add-ui-input-text"));
        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        expect(fake.mapApplyPatchCalls[0]?.ops).toEqual([
            {
                op: "add",
                parentId: "n_ui_input",
                node: expect.objectContaining({
                    type: "uiText",
                    name: "status: string · 订单状态",
                }),
            },
        ]);
    });

    it("树内双击末级节点打开独立视图", async () => {
        setup();
        await waitReady();

        await revealFunctionTree();
        await expandTreeNode("map-tree-node-n_group");
        fireEvent.doubleClick(screen.getByTestId("map-tree-node-n_ui_ref"));
        expect(await screen.findByTestId("map-detail-crumb")).toHaveTextContent("用户界面");
        expect(screen.getByTestId("map-tab-n_ui")).toHaveAttribute("aria-selected", "true");
        fireEvent.click(await screen.findByTestId("map-detail-summary"));
        const detail = await screen.findByTestId("map-leaf-preview");
        expect(detail).toHaveTextContent("用户界面");
        expect(detail).toHaveTextContent("参数变量");
        expect(detail).toHaveTextContent("界面规则");
        expect(detail).toHaveTextContent("还没有页面结构");
    });
});

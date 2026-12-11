// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MapDocument } from "../../src/design/types";
import { MapErView } from "../../src/renderer/src/map/MapErView";
import { MapTableDesigner } from "../../src/renderer/src/map/MapTableDesigner";
import { getMapUiState, mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    type FakeMindCodeApi,
    type FakeMindCodeApiOptions,
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\table-designer";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";
const TABLE_ID = "n_table_order";
const ID_COLUMN_ID = "n_col_id";
const CUSTOMER_COLUMN_ID = "n_col_customer";
const INDEX_ID = "n_idx_customer";
const CUSTOMER_TABLE_ID = "n_table_customer";
const CUSTOMER_ID_COLUMN_ID = "n_col_customer_id";
const FK_LINK_ID = "l_fk_customer";

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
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
    const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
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

function makeDocument(): MapDocument {
    const document = makeFakeMapDocument({ revision: 1 });
    addNode(document, "n_database", "database", "主库", "n_db", 0, { code: "main", dbms: "MYSQL" });
    addNode(document, TABLE_ID, "table", "订单表", "n_database", 0, {
        physicalName: "t_order",
        comment: "订单",
    });
    addNode(document, ID_COLUMN_ID, "column", "id", TABLE_ID, 0, {
        name: "id",
        dataType: "bigint",
        primaryKey: true,
        autoIncrement: true,
        nullable: false,
        comment: "主键",
    });
    addNode(document, CUSTOMER_COLUMN_ID, "column", "customer_id", TABLE_ID, 1, {
        name: "customer_id",
        dataType: "bigint",
        nullable: false,
    });
    addNode(document, INDEX_ID, "index", "idx_customer", TABLE_ID, 2, {
        name: "idx_customer",
        columns: ["customer_id"],
        unique: false,
        type: "BTREE",
    });
    addNode(document, CUSTOMER_TABLE_ID, "table", "客户表", "n_database", 1, { physicalName: "t_customer" });
    addNode(document, CUSTOMER_ID_COLUMN_ID, "column", "id", CUSTOMER_TABLE_ID, 0, {
        name: "id",
        dataType: "bigint",
        primaryKey: true,
        nullable: false,
    });
    document.links[FK_LINK_ID] = {
        id: FK_LINK_ID,
        type: "fk",
        from: TABLE_ID,
        to: CUSTOMER_TABLE_ID,
        props: { fromColumns: ["customer_id"], toColumns: ["id"], onDelete: "CASCADE" },
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
    };
    return document;
}

async function setup(
    options: Partial<FakeMindCodeApiOptions> = {},
    mode: "table" | "er" = "table",
): Promise<{ fake: FakeMindCodeApi }> {
    const fake = installFakeMindCodeApi({
        workspaces: [],
        map: { document: makeDocument(), validation: makeMapValidationReport() },
        ...options,
    });
    await act(async () => {
        mapUiActions.openWorkspace(WORKSPACE_PATH);
        await mapUiActions.load(WORKSPACE_PATH);
        // 总览只读；库表编辑需要库表图 scope。
        mapUiActions.setView("table");
        if (mode === "table") {
            mapUiActions.openTableDesigner(TABLE_ID);
        } else {
            mapUiActions.openErView();
        }
    });
    render(
        <>
            <MapTableDesigner workspacePath={WORKSPACE_PATH} editable />
            <MapErView />
        </>,
    );
    return { fake };
}

describe("MapTableDesigner", () => {
    it("字段改名同步索引与外键并保存最小补丁", async () => {
        const patched = makeDocument();
        patched.revision = 2;
        const { fake } = await setup({ mapPatchResults: [{ revision: 2, document: patched }] });

        expect(await screen.findByTestId("map-table-designer")).toBeInTheDocument();
        expect(screen.getByLabelText("第 2 个字段名")).toHaveValue("customer_id");

        fireEvent.change(screen.getByLabelText("第 2 个字段名"), { target: { value: "buyer_id" } });
        fireEvent.click(screen.getByTestId("map-table-designer-save"));

        await waitFor(() => {
            expect(fake.mapApplyPatchCalls).toHaveLength(1);
        });
        const request = fake.mapApplyPatchCalls[0];
        expect(request).toMatchObject({ workspacePath: WORKSPACE_PATH, expectedRevision: 1 });
        const ops = request?.ops ?? [];
        expect(ops).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    op: "update",
                    id: CUSTOMER_COLUMN_ID,
                    set: expect.objectContaining({ name: "buyer_id" }),
                }),
                expect.objectContaining({
                    op: "update",
                    id: INDEX_ID,
                    set: expect.objectContaining({
                        props: expect.objectContaining({ columns: ["buyer_id"] }),
                    }),
                }),
                { op: "unlink", id: FK_LINK_ID },
                expect.objectContaining({
                    op: "link",
                    link: expect.objectContaining({
                        type: "fk",
                        props: expect.objectContaining({ fromColumns: ["buyer_id"], toColumns: ["id"] }),
                    }),
                }),
            ]),
        );
        await waitFor(() => {
            expect(screen.queryByTestId("map-table-designer")).not.toBeInTheDocument();
        });
    });

    it("DDL 页签预览当前草稿且只生成当前表", async () => {
        await setup();
        fireEvent.click(screen.getByTestId("map-table-designer-tab-ddl"));
        const ddl = await screen.findByTestId("map-table-ddl");
        expect(ddl).toHaveTextContent("CREATE TABLE `t_order`");
        expect(ddl).toHaveTextContent("KEY `idx_customer` (`customer_id`)");
        expect(ddl).toHaveTextContent("FOREIGN KEY (`customer_id`) REFERENCES `t_customer` (`id`)");
        expect(ddl).not.toHaveTextContent("CREATE TABLE `t_customer`");
    });

    it("删除被索引与外键引用的字段展示影响并清理引用", async () => {
        await setup();
        fireEvent.click(screen.getByLabelText("删除字段 customer_id"));
        const impact = await screen.findByTestId("map-table-column-impact");
        expect(impact).toHaveTextContent("索引：1 个");
        expect(impact).toHaveTextContent("本表出向外键：1 条");
        fireEvent.click(screen.getByTestId("map-table-column-impact-confirm"));
        expect(screen.queryByLabelText("第 2 个字段名")).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId("map-table-designer-tab-indexes"));
        expect(screen.getByText("还没有索引。可选普通索引或唯一索引。")).toBeInTheDocument();
    });

    it("物理名重复阻断保存并保留弹层", async () => {
        await setup();
        fireEvent.change(screen.getByLabelText("物理名"), { target: { value: "t_customer" } });
        expect(await screen.findByTestId("map-table-designer-errors")).toHaveTextContent("同一数据库内物理名已被");
        fireEvent.click(screen.getByTestId("map-table-designer-save"));
        expect(screen.getByTestId("map-table-designer")).toBeInTheDocument();
        expect(screen.queryByText(/保存中/)).not.toBeInTheDocument();
    });

    it("未保存修改关闭前需要确认", async () => {
        await setup();
        fireEvent.change(screen.getByLabelText("显示名"), { target: { value: "订单主表" } });
        fireEvent.click(screen.getByRole("button", { name: "取消" }));
        expect(await screen.findByTestId("map-table-designer-confirm-close")).toBeInTheDocument();
        expect(getMapUiState().tableDesigner?.tableId).toBe(TABLE_ID);
        fireEvent.click(screen.getByRole("button", { name: "放弃并关闭" }));
        await waitFor(() => {
            expect(screen.queryByTestId("map-table-designer")).not.toBeInTheDocument();
        });
        expect(getMapUiState().tableDesigner).toBeNull();
    });

    it("只读模式下保存按钮禁用", async () => {
        installFakeMindCodeApi({
            workspaces: [],
            map: { document: makeDocument(), validation: makeMapValidationReport() },
        });
        await act(async () => {
            mapUiActions.openWorkspace(WORKSPACE_PATH);
            await mapUiActions.load(WORKSPACE_PATH, true);
            mapUiActions.openTableDesigner(TABLE_ID);
        });
        render(<MapTableDesigner workspacePath={WORKSPACE_PATH} editable={false} />);
        expect(await screen.findByTestId("map-table-designer-readonly")).toBeInTheDocument();
        expect(screen.getByTestId("map-table-designer-save")).toBeDisabled();
        expect(screen.getByLabelText("物理名")).toBeDisabled();
    });
});

describe("MapErView", () => {
    it("展示表卡片、外键关系并可打开表设计器", async () => {
        await setup({}, "er");
        expect(await screen.findByTestId("map-er-view")).toBeInTheDocument();
        expect(screen.getByTestId(`map-er-table-${TABLE_ID}`)).toHaveTextContent("订单表");
        expect(screen.getByTestId(`map-er-table-${TABLE_ID}`)).toHaveTextContent("customer_id");
        expect(screen.getByTestId(`map-er-table-${TABLE_ID}`)).toHaveTextContent("→ 客户表.id");

        fireEvent.click(screen.getByTestId(`map-er-open-${TABLE_ID}`));
        expect(await screen.findByTestId("map-table-designer")).toBeInTheDocument();
        expect(screen.queryByTestId("map-er-view")).not.toBeInTheDocument();
    });

    it("搜索过滤表名与字段", async () => {
        await setup({}, "er");
        const search = await screen.findByLabelText("搜索 ER 视图");
        fireEvent.change(search, { target: { value: "客户" } });
        expect(screen.getByTestId(`map-er-table-${CUSTOMER_TABLE_ID}`)).toBeInTheDocument();
        expect(screen.queryByTestId(`map-er-table-${TABLE_ID}`)).not.toBeInTheDocument();
    });
});

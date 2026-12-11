import { describe, expect, it } from "vitest";
import { exportMapDdl } from "../../src/design/export/ddl";
import type { MapDocument } from "../../src/design/types";
import {
    addCommonMapTableColumns,
    buildMapErModel,
    buildMapTableDesignOps,
    buildMapTablePreviewDocument,
    findMapTableColumnImpact,
    mapColumnTypeSignature,
    parseMapColumnSize,
    previewMapTableDdl,
    readMapTableDesign,
    removeMapTableColumn,
    renameMapTableColumn,
    validateMapTableDesign,
} from "../../src/renderer/src/map/map-table-designer";
import { makeLink, makeLinkId, makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

const DATABASE_ID = makeNodeId(5);
const TABLE_ID = makeNodeId(7);
const ID_COLUMN_ID = makeNodeId(8);
const CUSTOMER_TABLE_ID = makeNodeId(20);
const CUSTOMER_ID_COLUMN_ID = makeNodeId(21);
const CUSTOMER_FK_COLUMN_ID = makeNodeId(22);
const CUSTOMER_INDEX_ID = makeNodeId(23);
const LOG_TABLE_ID = makeNodeId(24);
const LOG_ORDER_COLUMN_ID = makeNodeId(25);

/** 订单表（客户外键、索引）+ 客户表 + 操作日志表（入向外键）。 */
function makeDatabaseDocument(): MapDocument {
    const document = makeValidDocument();
    document.nodes[CUSTOMER_TABLE_ID] = makeNode({
        id: CUSTOMER_TABLE_ID,
        type: "table",
        name: "客户表",
        parentId: DATABASE_ID,
        order: 1,
        props: { physicalName: "t_customer" },
    });
    document.nodes[CUSTOMER_ID_COLUMN_ID] = makeNode({
        id: CUSTOMER_ID_COLUMN_ID,
        type: "column",
        name: "id",
        parentId: CUSTOMER_TABLE_ID,
        order: 0,
        props: { name: "id", dataType: "bigint", primaryKey: true, nullable: false },
    });
    document.nodes[CUSTOMER_FK_COLUMN_ID] = makeNode({
        id: CUSTOMER_FK_COLUMN_ID,
        type: "column",
        name: "customer_id",
        parentId: TABLE_ID,
        order: 1,
        props: { name: "customer_id", dataType: "bigint", nullable: false },
    });
    document.nodes[CUSTOMER_INDEX_ID] = makeNode({
        id: CUSTOMER_INDEX_ID,
        type: "index",
        name: "idx_customer",
        parentId: TABLE_ID,
        order: 2,
        props: { name: "idx_customer", columns: ["customer_id"], unique: false, type: "BTREE" },
    });
    document.links[makeLinkId(30)] = makeLink({
        id: makeLinkId(30),
        type: "fk",
        from: TABLE_ID,
        to: CUSTOMER_TABLE_ID,
        props: { fromColumns: ["customer_id"], toColumns: ["id"], onDelete: "CASCADE", onUpdate: "RESTRICT" },
    });

    document.nodes[LOG_TABLE_ID] = makeNode({
        id: LOG_TABLE_ID,
        type: "table",
        name: "操作日志表",
        parentId: DATABASE_ID,
        order: 2,
        props: { physicalName: "t_log" },
    });
    document.nodes[LOG_ORDER_COLUMN_ID] = makeNode({
        id: LOG_ORDER_COLUMN_ID,
        type: "column",
        name: "order_id",
        parentId: LOG_TABLE_ID,
        order: 0,
        props: { name: "order_id", dataType: "bigint", nullable: false },
    });
    document.links[makeLinkId(31)] = makeLink({
        id: makeLinkId(31),
        type: "fk",
        from: LOG_TABLE_ID,
        to: TABLE_ID,
        props: { fromColumns: ["order_id"], toColumns: ["id"], onDelete: "CASCADE" },
    });
    return document;
}

describe("库表设计器草稿", () => {
    it("读取表属性、字段、索引与出向外键", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        expect(draft).not.toBeNull();
        if (!draft) {
            return;
        }
        expect(draft.name).toBe("订单表");
        expect(draft.physicalName).toBe("t_order");
        expect(draft.columns.map((column) => column.name)).toEqual(["id", "customer_id"]);
        expect(draft.columns[0]?.primaryKey).toBe(true);
        expect(draft.indexes).toEqual([
            {
                id: CUSTOMER_INDEX_ID,
                name: "idx_customer",
                unique: false,
                type: "BTREE",
                columns: ["customer_id"],
            },
        ]);
        expect(draft.foreignKeys).toHaveLength(1);
        expect(draft.foreignKeys[0]).toMatchObject({
            sourceId: makeLinkId(30),
            to: CUSTOMER_TABLE_ID,
            fromColumns: ["customer_id"],
            toColumns: ["id"],
            onDelete: "CASCADE",
            onUpdate: "RESTRICT",
        });
        expect(readMapTableDesign(document, ID_COLUMN_ID)).toBeNull();
    });

    it("解析长度、精度并计算类型签名", () => {
        expect(parseMapColumnSize("255")).toEqual({ kind: "length", length: 255 });
        expect(parseMapColumnSize("10, 2")).toEqual({ kind: "decimal", precision: 10, scale: 2 });
        expect(parseMapColumnSize("0").kind).toBe("invalid");
        expect(parseMapColumnSize("10,11").kind).toBe("invalid");
        const document = makeDatabaseDocument();
        const column = document.nodes[ID_COLUMN_ID];
        expect(column && mapColumnTypeSignature(column)).toBe("bigint");
    });

    it("校验同库物理名重复、主键缺失与外键类型警告", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        if (!draft) {
            throw new Error("缺少订单表草稿");
        }
        draft.columns = draft.columns.filter((column) => !column.primaryKey);
        draft.physicalName = "t_customer";
        const issues = validateMapTableDesign(document, draft);
        expect(issues).toEqual(
            expect.arrayContaining([
                { field: "physicalName", message: expect.stringContaining("已被"), severity: "error" },
                { field: "primaryKey", message: expect.stringContaining("主键"), severity: "warning" },
            ]),
        );

        const typeDocument = makeDatabaseDocument();
        const targetColumn = typeDocument.nodes[CUSTOMER_ID_COLUMN_ID];
        if (targetColumn) {
            targetColumn.props = { ...targetColumn.props, dataType: "int" };
        }
        const typeDraft = readMapTableDesign(typeDocument, TABLE_ID);
        if (!typeDraft) {
            throw new Error("缺少订单表草稿");
        }
        const warnings = validateMapTableDesign(typeDocument, typeDraft);
        expect(
            warnings.some((issue) => issue.severity === "warning" && issue.message.includes("外键字段类型不一致")),
        ).toBe(true);
    });

    it("非法自增与重复索引字段阻断保存", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        if (!draft) {
            throw new Error("缺少订单表草稿");
        }
        const customer = draft.columns.find((column) => column.name === "customer_id");
        if (!customer) {
            throw new Error("缺少客户字段");
        }
        customer.autoIncrement = true;
        customer.dataType = "varchar";
        customer.length = "64";
        const issues = validateMapTableDesign(document, draft);
        expect(issues).toEqual(
            expect.arrayContaining([
                {
                    field: expect.stringContaining(".autoIncrement"),
                    message: expect.stringContaining("自增"),
                    severity: "error",
                },
                {
                    field: expect.stringContaining(".autoIncrement"),
                    message: expect.stringContaining("整数"),
                    severity: "error",
                },
            ]),
        );
    });
});

describe("库表设计器保存补丁", () => {
    it("无修改时不生成 ops", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        if (!draft) {
            throw new Error("缺少订单表草稿");
        }
        expect(buildMapTableDesignOps(document, draft).ops).toEqual([]);
    });

    it("字段改名同步索引与外键，并生成最小 ops", () => {
        const document = makeDatabaseDocument();
        const original = readMapTableDesign(document, TABLE_ID);
        if (!original) {
            throw new Error("缺少订单表草稿");
        }
        const draft = renameMapTableColumn(original, CUSTOMER_FK_COLUMN_ID, "buyer_id");
        const plan = buildMapTableDesignOps(document, draft, {
            createLinkId: () => makeLinkId(40),
        });
        expect(plan.addedForeignKeys).toBe(1);
        const update = plan.ops.find((op) => op.op === "update" && op.id === CUSTOMER_FK_COLUMN_ID);
        expect(update).toMatchObject({ set: { name: "buyer_id", props: { name: "buyer_id" } } });
        const indexUpdate = plan.ops.find((op) => op.op === "update" && op.id === CUSTOMER_INDEX_ID);
        expect(indexUpdate).toMatchObject({ set: { props: { columns: ["buyer_id"] } } });
        expect(plan.ops).toEqual(
            expect.arrayContaining([
                { op: "unlink", id: makeLinkId(30) },
                {
                    op: "link",
                    link: expect.objectContaining({
                        id: makeLinkId(40),
                        type: "fk",
                        from: TABLE_ID,
                        to: CUSTOMER_TABLE_ID,
                        props: expect.objectContaining({ fromColumns: ["buyer_id"], toColumns: ["id"] }),
                    }),
                },
            ]),
        );
    });

    it("删除字段清理本表索引与出向外键，并移除入向外键", () => {
        const document = makeDatabaseDocument();
        const original = readMapTableDesign(document, TABLE_ID);
        if (!original) {
            throw new Error("缺少订单表草稿");
        }
        const impact = findMapTableColumnImpact(document, original, CUSTOMER_FK_COLUMN_ID);
        expect(impact.indexes.map((item) => item.name)).toEqual(["idx_customer"]);
        expect(impact.outgoingForeignKeys).toHaveLength(1);
        const draft = removeMapTableColumn(original, CUSTOMER_FK_COLUMN_ID);
        expect(draft.indexes).toEqual([]);
        expect(draft.foreignKeys).toEqual([]);
        const plan = buildMapTableDesignOps(document, draft);
        expect(plan.ops).toEqual(
            expect.arrayContaining([
                { op: "remove", id: CUSTOMER_FK_COLUMN_ID },
                { op: "remove", id: CUSTOMER_INDEX_ID },
                { op: "unlink", id: makeLinkId(30) },
            ]),
        );

        const idImpact = findMapTableColumnImpact(document, original, ID_COLUMN_ID);
        expect(idImpact.incomingForeignKeys.map((link) => link.id)).toEqual([makeLinkId(31)]);
        const withoutId = removeMapTableColumn(original, ID_COLUMN_ID);
        const idPlan = buildMapTableDesignOps(document, withoutId);
        expect(idPlan.ops).toEqual(expect.arrayContaining([{ op: "unlink", id: makeLinkId(31) }]));
    });

    it("新增字段与索引使用指定 id 生成 add ops", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        if (!draft) {
            throw new Error("缺少订单表草稿");
        }
        draft.columns.push({
            id: makeNodeId(50),
            name: "status",
            dataType: "varchar",
            length: "32",
            nullable: false,
            primaryKey: false,
            autoIncrement: false,
            defaultValue: "new",
            unique: false,
            comment: "状态",
        });
        draft.indexes.push({
            id: makeNodeId(51),
            name: "idx_status",
            unique: false,
            type: "BTREE",
            columns: ["status"],
        });
        const plan = buildMapTableDesignOps(document, draft);
        expect(plan.addedColumns).toBe(1);
        expect(plan.addedIndexes).toBe(1);
        expect(plan.ops).toEqual(
            expect.arrayContaining([
                {
                    op: "add",
                    parentId: TABLE_ID,
                    node: expect.objectContaining({
                        id: makeNodeId(50),
                        type: "column",
                        name: "status",
                        props: expect.objectContaining({ name: "status", dataType: "varchar", length: 32 }),
                    }),
                },
                {
                    op: "add",
                    parentId: TABLE_ID,
                    node: expect.objectContaining({
                        id: makeNodeId(51),
                        type: "index",
                        name: "idx_status",
                    }),
                },
            ]),
        );
    });

    it("常用字段补齐只添加缺少的 id 与时间戳", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        if (!draft) {
            throw new Error("缺少订单表草稿");
        }
        const next = addCommonMapTableColumns(draft, () => makeNodeId(52));
        expect(next.columns.map((column) => column.name)).toEqual(["id", "customer_id", "created_at", "updated_at"]);
        const again = addCommonMapTableColumns(next, () => makeNodeId(53));
        expect(again.columns).toHaveLength(4);
    });
});

describe("DDL 预览与 ER 模型", () => {
    it("单表预览包含字段、索引与外键，但只生成当前表", () => {
        const document = makeDatabaseDocument();
        const draft = readMapTableDesign(document, TABLE_ID);
        if (!draft) {
            throw new Error("缺少订单表草稿");
        }
        const preview = buildMapTablePreviewDocument(document, draft);
        expect(preview.nodes[TABLE_ID]).toBeDefined();
        expect(preview.nodes[CUSTOMER_TABLE_ID]).toBeDefined();
        const ddl = previewMapTableDdl(document, draft, { generatedAt: "2026-12-03T00:00:00.000Z" });
        expect(ddl).toContain("CREATE TABLE `t_order`");
        expect(ddl).toContain("`customer_id` bigint NOT NULL");
        expect(ddl).toContain("KEY `idx_customer` (`customer_id`)");
        expect(ddl).toContain("FOREIGN KEY (`customer_id`) REFERENCES `t_customer` (`id`)");
        expect(ddl).not.toContain("CREATE TABLE `t_customer`");
        expect(ddl).not.toContain("CREATE TABLE `t_log`");

        const single = exportMapDdl(document, { tableIds: [TABLE_ID] });
        expect(single).toContain("CREATE TABLE `t_order`");
        expect(single).not.toContain("CREATE TABLE `t_customer`");
    });

    it("ER 模型提供双向外键、字段与类型兼容标记", () => {
        const document = makeDatabaseDocument();
        const model = buildMapErModel(document);
        expect(model.tables.map((table) => table.name)).toEqual(["订单表", "客户表", "操作日志表"]);
        const order = model.tables.find((table) => table.id === TABLE_ID);
        expect(order?.columns.map((column) => column.name)).toEqual(["id", "customer_id"]);
        expect(order?.outgoing).toHaveLength(1);
        expect(order?.incoming).toHaveLength(1);
        expect(model.relations).toHaveLength(2);
        expect(model.relations.every((relation) => relation.typeCompatible)).toBe(true);

        const targetColumn = document.nodes[CUSTOMER_ID_COLUMN_ID];
        if (targetColumn) {
            targetColumn.props = { ...targetColumn.props, dataType: "varchar", length: 64 };
        }
        const mismatched = buildMapErModel(document);
        expect(mismatched.relations.find((relation) => relation.fromTableId === TABLE_ID)?.typeCompatible).toBe(false);
    });
});

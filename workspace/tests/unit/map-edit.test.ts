import { describe, expect, it } from "vitest";
import type { MapDocument } from "../../src/design/types";
import {
    buildMapNodeUpdate,
    draftFromMapNode,
    mapNodeDraftChanged,
    mapNodeDraftOps,
    parseMapTags,
    serializeMapTags,
    validateMapNodeDraft,
} from "../../src/renderer/src/map/map-edit";
import { makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

const moduleId = makeNodeId(2);
const uiId = makeNodeId(3);
const moduleRefId = makeNodeId(9);
const uiRefId = makeNodeId(10);
const tableId = makeNodeId(7);

function draftOf(document: MapDocument, id: string) {
    return draftFromMapNode(document.nodes[id] as MapDocument["nodes"][string]);
}

describe("节点草稿", () => {
    it("解析与序列化标签", () => {
        expect(parseMapTags("订单, 报表，订单\n核心 ")).toEqual(["订单", "报表", "核心"]);
        expect(serializeMapTags(["订单", "报表"])).toBe("订单, 报表");
    });

    it("只生成发生变化的字段，未修改时返回 null", () => {
        const document = makeValidDocument();
        const node = document.nodes[uiId];
        if (!node) {
            throw new Error("缺少 UI 节点");
        }
        const draft = draftFromMapNode(node);
        expect(mapNodeDraftChanged(node, draft)).toBe(false);
        expect(buildMapNodeUpdate(node, draft)).toBeNull();
        expect(mapNodeDraftOps(node, draft)).toEqual([]);

        draft.name = "订单列表 2";
        draft.tags = "核心, 列表";
        draft.props = { ...draft.props, layout: "cards" };
        expect(buildMapNodeUpdate(node, draft)).toEqual({
            name: "订单列表 2",
            meta: { tags: ["核心", "列表"] },
            props: { route: "/orders", layout: "cards", auth: "login" },
        });
        expect(mapNodeDraftOps(node, draft)).toEqual([
            {
                op: "update",
                id: uiId,
                set: {
                    name: "订单列表 2",
                    meta: { tags: ["核心", "列表"] },
                    props: { route: "/orders", layout: "cards", auth: "login" },
                },
            },
        ]);
    });

    it("同父级名称冲突与字段长度错误可定位", () => {
        const document = makeValidDocument();
        document.nodes[makeNodeId(40)] = makeNode({
            id: makeNodeId(40),
            type: "ui",
            name: "订单列表",
            parentId: "n_instances",
            order: 2,
            props: { route: "/orders-copy" },
            meta: { code: "OrderListCopy" },
        });
        document.nodes[makeNodeId(44)] = makeNode({
            id: makeNodeId(44),
            type: "ui",
            name: "另一个页面",
            parentId: "n_instances",
            order: 3,
            props: { route: "/orders" },
            meta: { code: "OtherPage" },
        });
        const draft = draftOf(document, uiId);
        draft.name = "订单列表";
        const issues = validateMapNodeDraft(document, uiId, draft);
        expect(issues).toEqual(
            expect.arrayContaining([
                { field: "name", message: expect.stringContaining("同一父级下已有") },
                { field: "props.route", message: expect.stringContaining("路由已被") },
            ]),
        );

        draft.name = "x".repeat(121);
        expect(validateMapNodeDraft(document, uiId, draft)).toEqual(
            expect.arrayContaining([{ field: "name", message: "名称不能超过 120 个字符" }]),
        );
    });

    it("文本正文与说明允许换行，但仍拦截其他控制字符", () => {
        const document = makeValidDocument();
        const textId = makeNodeId(45);
        document.nodes[textId] = makeNode({
            id: textId,
            type: "functionPointText",
            name: "第一行",
            parentId: moduleId,
            order: 4,
        });
        const draft = draftOf(document, textId);
        draft.name = "第一行\n第二行";
        draft.description = "补充说明\n第二段";
        expect(validateMapNodeDraft(document, textId, draft)).toEqual([]);
        expect(mapNodeDraftOps(document.nodes[textId] as MapDocument["nodes"][string], draft)).toEqual([
            {
                op: "update",
                id: textId,
                set: {
                    name: "第一行\n第二行",
                    meta: { description: "补充说明\n第二段" },
                },
            },
        ]);

        draft.name = "第一行\u0000第二行";
        expect(validateMapNodeDraft(document, textId, draft)).toEqual(
            expect.arrayContaining([{ field: "name", message: "名称不能包含控制字符" }]),
        );
    });

    it("UI 路由必填且全局唯一，固定节点只读", () => {
        const document = makeValidDocument();
        const draft = draftOf(document, uiId);
        draft.props = { ...draft.props, route: "  " };
        expect(validateMapNodeDraft(document, uiId, draft)).toEqual(
            expect.arrayContaining([{ field: "props.route", message: "UI 路由不能为空" }]),
        );
        draft.props = { ...draft.props, route: "/orders" };
        expect(validateMapNodeDraft(document, uiId, draft)).toEqual([]);
        expect(validateMapNodeDraft(document, "n_func", draftOf(document, "n_func"))).toEqual([
            { field: "node", message: "固定分支不可编辑" },
        ]);
        expect(buildMapNodeUpdate(document.nodes.n_func as MapDocument["nodes"][string], draft)).toBeNull();
    });

    it("引用节点必须指向已存在的目标实例", () => {
        const document = makeValidDocument();
        const draft = draftOf(document, uiRefId);
        draft.props = { ...draft.props, instanceId: "n_missing" };
        expect(validateMapNodeDraft(document, uiRefId, draft)).toEqual(
            expect.arrayContaining([
                { field: "props.instanceId", message: expect.stringContaining("已存在的目标实例") },
            ]),
        );

        draft.props = { ...draft.props, instanceId: uiId };
        expect(validateMapNodeDraft(document, uiRefId, draft)).toEqual([]);

        const moduleDraft = draftOf(document, moduleRefId);
        moduleDraft.props = { ...moduleDraft.props, instanceId: uiId };
        expect(validateMapNodeDraft(document, moduleRefId, moduleDraft)).toEqual(
            expect.arrayContaining([
                { field: "props.instanceId", message: expect.stringContaining("已存在的目标实例") },
            ]),
        );
    });

    it("表物理名同库唯一，字段名同表唯一，索引字段必须存在", () => {
        const document = makeValidDocument();
        const databaseId = makeNodeId(5);
        document.nodes[makeNodeId(41)] = makeNode({
            id: makeNodeId(41),
            type: "table",
            name: "归档表",
            parentId: databaseId,
            order: 2,
            props: { physicalName: "T_ORDER" },
        });
        const tableDraft = draftOf(document, tableId);
        tableDraft.props = { ...tableDraft.props, physicalName: "t_order" };
        expect(validateMapNodeDraft(document, tableId, tableDraft)).toEqual([
            { field: "props.physicalName", message: "同一数据库内物理名已被「归档表」使用" },
        ]);

        document.nodes[makeNodeId(42)] = makeNode({
            id: makeNodeId(42),
            type: "index",
            name: "idx_order",
            parentId: tableId,
            order: 1,
            props: { name: "idx_order", columns: ["missing"] },
        });
        const indexDraft = draftOf(document, makeNodeId(42));
        expect(validateMapNodeDraft(document, makeNodeId(42), indexDraft)).toEqual([
            { field: "props.columns", message: "字段「missing」不在表「订单表」中" },
        ]);
    });

    it("引用节点允许自由命名，更新只写名称并保留实例 id", () => {
        const document = makeValidDocument();
        const draft = draftOf(document, uiRefId);
        draft.name = "订单入口";
        expect(validateMapNodeDraft(document, uiRefId, draft)).toEqual([]);
        expect(mapNodeDraftOps(document.nodes[uiRefId] as MapDocument["nodes"][string], draft)).toEqual([
            { op: "update", id: uiRefId, set: { name: "订单入口" } },
        ]);
        expect((document.nodes[moduleRefId]?.props as { instanceId?: string }).instanceId).toBe(moduleId);
        expect(document.nodes[uiRefId]?.props.instanceId).toBe(uiId);
    });
});

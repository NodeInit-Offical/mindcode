import { describe, expect, it } from "vitest";
import type { MapDocument, MapValidationReport } from "../../src/design/types";
import {
    EMPTY_MAP_TREE_FILTER,
    buildMapTree,
    findMapRouteConflict,
    findMapSiblingNameConflict,
    hasActiveMapTreeFilter,
    mapNodePathNames,
    suggestMapNodeName,
    toggleMapTreeArrayValue,
} from "../../src/renderer/src/map/map-tree";
import { makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

function addNode(
    document: MapDocument,
    input: {
        id: string;
        type: MapDocument["nodes"][string]["type"];
        name: string;
        parentId: string;
        order?: number;
        props?: Record<string, unknown>;
        meta?: Partial<MapDocument["nodes"][string]["meta"]>;
    },
): void {
    document.nodes[input.id] = makeNode({
        id: input.id,
        type: input.type,
        name: input.name,
        parentId: input.parentId,
        order: input.order ?? 0,
        props: input.props,
        meta: input.meta,
    });
}

function nestedDocument(): MapDocument {
    const document = makeValidDocument();
    const group = makeNodeId(1);
    addNode(document, {
        id: makeNodeId(20),
        type: "functionGroup",
        name: "订单查询",
        parentId: group,
        order: 0,
        meta: { code: "FG-QUERY" },
    });
    addNode(document, {
        id: makeNodeId(21),
        type: "functionModule",
        name: "导出报表",
        parentId: "n_instances",
        order: 0,
        meta: { code: "FM-EXPORT", status: "review" },
    });
    addNode(document, {
        id: makeNodeId(24),
        type: "functionModuleRef",
        name: "导出报表",
        parentId: makeNodeId(20),
        order: 0,
        props: { instanceId: makeNodeId(21) },
    });
    addNode(document, {
        id: makeNodeId(22),
        type: "ui",
        name: "报表列表",
        parentId: "n_instances",
        order: 1,
        props: { route: "/reports/export" },
        meta: { status: "published" },
    });
    addNode(document, {
        id: makeNodeId(25),
        type: "uiRef",
        name: "报表列表",
        parentId: makeNodeId(20),
        order: 1,
        props: { instanceId: makeNodeId(22) },
    });
    addNode(document, {
        id: makeNodeId(23),
        type: "table",
        name: "报表表",
        parentId: databaseId,
        order: 1,
        props: { physicalName: "t_report" },
    });
    return document;
}

const groupId = makeNodeId(1);
const moduleId = makeNodeId(2);
const uiId = makeNodeId(3);
const databaseId = makeNodeId(5);
const tableId = makeNodeId(7);

describe("buildMapTree", () => {
    it("总览从根节点开始并包含四个固定分支", () => {
        const result = buildMapTree(makeValidDocument(), "overview");
        expect(result.roots).toHaveLength(1);
        const root = result.roots[0];
        expect(root?.id).toBe("n_root");
        expect(root?.children.map((node) => node.id)).toEqual(["n_func", "n_entry", "n_db", "n_instances"]);
        expect(result.visibleIds).toContain(uiId);
        expect(result.stats.totalNodes).toBe(15);
    });

    it("主图折叠模块/界面/表的内部节点，详情页签只保留以根节点开始的子树", () => {
        const document = makeValidDocument();
        const pointId = makeNodeId(30);
        const pointBriefId = makeNodeId(31);
        const uiParamsId = makeNodeId(32);
        const columnId = makeNodeId(8);
        addNode(document, {
            id: pointId,
            type: "functionPoint",
            name: "查询订单",
            parentId: moduleId,
            order: 0,
        });
        addNode(document, {
            id: pointBriefId,
            type: "functionBrief",
            name: "简述",
            parentId: pointId,
            order: 0,
        });
        addNode(document, {
            id: uiParamsId,
            type: "uiParams",
            name: "参数变量",
            parentId: uiId,
            order: 0,
        });

        const main = buildMapTree(document, "overview", undefined, EMPTY_MAP_TREE_FILTER, {
            collapseDetails: true,
        });
        expect(main.roots[0]?.id).toBe("n_root");
        expect(main.visibleIds).toEqual(expect.arrayContaining([moduleId, uiId, tableId]));
        expect(main.visibleIds).not.toContain(pointId);
        expect(main.visibleIds).not.toContain(pointBriefId);
        expect(main.visibleIds).not.toContain(uiParamsId);
        expect(main.visibleIds).not.toContain(columnId);

        const moduleTree = buildMapTree(document, "overview", undefined, EMPTY_MAP_TREE_FILTER, {
            scopeNodeId: moduleId,
        });
        expect(moduleTree.roots.map((node) => node.id)).toEqual([moduleId]);
        expect(moduleTree.visibleIds).toEqual(expect.arrayContaining([moduleId, pointId, pointBriefId]));
        expect(moduleTree.visibleIds).not.toContain(groupId);
        expect(moduleTree.roots[0]?.children.map((node) => node.id)).toContain(pointId);

        const tableTree = buildMapTree(document, "overview", undefined, EMPTY_MAP_TREE_FILTER, {
            scopeNodeId: tableId,
        });
        expect(tableTree.roots.map((node) => node.id)).toEqual([tableId]);
        expect(tableTree.visibleIds).toEqual(expect.arrayContaining([tableId, columnId]));
        expect(tableTree.visibleIds).not.toContain(databaseId);

        const uiTree = buildMapTree(document, "overview", undefined, EMPTY_MAP_TREE_FILTER, {
            scopeNodeId: uiId,
        });
        expect(uiTree.roots.map((node) => node.id)).toEqual([uiId]);
        expect(uiTree.visibleIds).toEqual(expect.arrayContaining([uiId, uiParamsId]));
    });

    it("分支视图保留项目根，只保留对应固定分支及其后代", () => {
        const result = buildMapTree(makeValidDocument(), "function");
        expect(result.roots.map((node) => node.id)).toEqual(["n_root"]);
        expect(result.visibleIds).toContain("n_root");
        expect(result.visibleIds).not.toContain("n_entry");
        expect(result.visibleIds).not.toContain(databaseId);
        expect(result.visibleIds).not.toContain(uiId);
        expect(result.expandIds).toEqual([]);
    });

    it("搜索名称时保留祖先并返回自动展开节点", () => {
        const result = buildMapTree(makeValidDocument(), "overview", undefined, {
            ...EMPTY_MAP_TREE_FILTER,
            query: "订单列表",
        });
        expect(result.matchedIds).toEqual(expect.arrayContaining([uiId, makeNodeId(10), makeNodeId(11)]));
        expect(result.expandIds).toEqual(expect.arrayContaining(["n_root", "n_instances", groupId, makeNodeId(4)]));
        const instanceModel = result.roots[0]?.children.find((node) => node.id === "n_instances");
        const ui = instanceModel?.children.find((node) => node.id === uiId);
        expect(ui?.matches).toEqual([{ field: "name", start: 0, end: 4 }]);
    });

    it("搜索覆盖编码、路由、类型与状态", () => {
        const document = nestedDocument();
        expect(
            buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, query: "FM-EXPORT" }).matchedIds,
        ).toEqual([makeNodeId(21)]);
        expect(
            buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, query: "/reports" }).matchedIds,
        ).toEqual([makeNodeId(22)]);
        expect(
            buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, query: "数据表" }).matchedIds,
        ).toContain(tableId);
        expect(
            buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, query: "发布" }).matchedIds,
        ).toEqual([makeNodeId(22)]);
    });

    it("类型/状态/有界面/有入口/有链接/仅问题过滤", () => {
        const document = nestedDocument();
        const onlyUi = buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, types: ["ui"] });
        expect(onlyUi.matchedIds).toEqual([uiId, makeNodeId(22)]);
        expect(onlyUi.visibleIds).toEqual(expect.arrayContaining(["n_root", "n_instances"]));

        const review = buildMapTree(document, "overview", undefined, {
            ...EMPTY_MAP_TREE_FILTER,
            statuses: ["review"],
        });
        expect(review.matchedIds).toEqual([makeNodeId(21)]);

        const withUi = buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, hasUi: true });
        expect(withUi.matchedIds).toEqual(expect.arrayContaining([groupId, uiId, makeNodeId(4), makeNodeId(10)]));

        const withEntry = buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, hasEntry: true });
        expect(withEntry.matchedIds).toEqual(expect.arrayContaining([uiId, makeNodeId(4), makeNodeId(11)]));

        const withLink = buildMapTree(document, "overview", undefined, { ...EMPTY_MAP_TREE_FILTER, hasLink: true });
        expect(withLink.matchedIds).toEqual(expect.arrayContaining([uiId, moduleId, tableId]));

        const validation: MapValidationReport = {
            ok: false,
            strict: false,
            errors: [
                {
                    rule: "E-07",
                    severity: "error",
                    message: "路由重复",
                    path: `nodes.${uiId}.props.route`,
                    nodeId: uiId,
                    field: "props.route",
                },
            ],
            warnings: [],
            counts: { nodes: 11, links: 2, byType: {}, errors: 1, warnings: 0 },
        };
        const onlyIssues = buildMapTree(document, "overview", validation, {
            ...EMPTY_MAP_TREE_FILTER,
            onlyIssues: true,
        });
        expect(onlyIssues.matchedIds).toEqual([uiId]);
        expect(onlyIssues.visibleIds).toEqual(expect.arrayContaining(["n_root", "n_instances", uiId]));
    });

    it("统计与画布使用同一份文档计数，并计算覆盖率与孤立节点", () => {
        const document = makeValidDocument();
        addNode(document, {
            id: makeNodeId(30),
            type: "ui",
            name: "孤立页面",
            parentId: "n_instances",
            props: { route: "/orphan" },
        });
        const result = buildMapTree(document, "overview");
        expect(result.stats).toMatchObject({
            totalNodes: 16,
            totalLinks: 2,
            moduleRefs: 1,
            moduleRefsWithUi: 1,
            uiInstances: 2,
            uiWithEntry: 1,
            entryRefs: 1,
            tables: 1,
            tablesWithLink: 1,
        });
        expect(result.stats.byType.functionModule).toBe(1);
        expect(result.stats.byStatus.draft).toBe(16);
        expect(result.stats.isolatedIds).toEqual([makeNodeId(30)]);
    });

    it("深层嵌套保留完整路径", () => {
        const document = nestedDocument();
        expect(mapNodePathNames(document, makeNodeId(25))).toEqual([
            "测试项目",
            "功能模型",
            "订单",
            "订单查询",
            "报表列表",
        ]);
        const result = buildMapTree(document, "function");
        let node: (typeof result.roots)[number] | undefined = result.roots[0];
        for (const id of ["n_func", groupId, makeNodeId(20), makeNodeId(25)]) {
            if (!node) {
                break;
            }
            if (node.id === id) {
                continue;
            }
            node = node.children.find((child) => child.id === id);
        }
        expect(node?.name).toBe("报表列表");
    });
});

describe("树过滤与编辑辅助", () => {
    it("识别过滤条件与数组切换", () => {
        expect(hasActiveMapTreeFilter(EMPTY_MAP_TREE_FILTER)).toBe(false);
        expect(hasActiveMapTreeFilter({ ...EMPTY_MAP_TREE_FILTER, query: "  " })).toBe(false);
        expect(hasActiveMapTreeFilter({ ...EMPTY_MAP_TREE_FILTER, hasLink: true })).toBe(true);
        expect(toggleMapTreeArrayValue([], "ui")).toEqual(["ui"]);
        expect(toggleMapTreeArrayValue(["ui", "entry"], "ui")).toEqual(["entry"]);
    });

    it("同父级名称查重忽略大小写，并生成不冲突的建议名", () => {
        const document = makeValidDocument();
        addNode(document, {
            id: makeNodeId(40),
            type: "functionGroup",
            name: "订单 2",
            parentId: "n_func",
            order: 1,
        });
        expect(findMapSiblingNameConflict(document, "n_func", "订单")?.id).toBe(groupId);
        expect(findMapSiblingNameConflict(document, "n_func", "订单", groupId)).toBeNull();
        expect(findMapSiblingNameConflict(document, "n_func", "不存在的名字")).toBeNull();
        expect(suggestMapNodeName(document, "n_func", "订单")).toBe("订单 3");
        expect(suggestMapNodeName(document, "n_func", "订单", groupId)).toBe("订单 3");
    });

    it("UI 路由全局查重", () => {
        const document = makeValidDocument();
        expect(findMapRouteConflict(document, "/orders")?.id).toBe(uiId);
        expect(findMapRouteConflict(document, "/orders", uiId)).toBeNull();
        expect(findMapRouteConflict(document, " /orders ")).not.toBeNull();
        expect(findMapRouteConflict(document, "/other")).toBeNull();
    });
});

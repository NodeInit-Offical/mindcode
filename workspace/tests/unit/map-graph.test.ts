import { describe, expect, it } from "vitest";
import type { MapValidationReport } from "../../src/design/types";
import {
    buildMapGraph,
    estimateMapNodeSize,
    mapDetailRootForNode,
    mapNodeLane,
} from "../../src/renderer/src/map/map-graph";
import { makeNodeId, makeValidDocument } from "./support/map-fixture";

function named<T extends { name: string }>(items: readonly T[], name: string): T {
    const found = items.find((item) => item.name === name);
    if (!found) {
        throw new Error(`未找到节点：${name}`);
    }
    return found;
}

function report(overrides: Partial<MapValidationReport>): MapValidationReport {
    return {
        ok: false,
        strict: false,
        errors: [],
        warnings: [],
        counts: { nodes: 11, links: 2, byType: {}, errors: 0, warnings: 0 },
        ...overrides,
    };
}

describe("buildMapGraph", () => {
    it("总览包含根节点、三条可见分支与全部可见节点，默认不画跨模型链接", () => {
        const graph = buildMapGraph(makeValidDocument());

        expect(graph.view).toBe("overview");
        expect(graph.nodes).toHaveLength(12);
        expect(graph.lanes.map((lane) => lane.id)).toEqual(["function", "entry", "table"]);
        expect(graph.root?.name).toBe("测试项目");
        expect(graph.root?.lane).toBeNull();
        expect(named(graph.nodes, "功能模型").lane).toBe("function");
        expect(named(graph.nodes, "管理后台").lane).toBe("entry");
        expect(named(graph.nodes, "订单表").lane).toBe("table");
        expect(graph.edges.every((edge) => edge.kind === "hierarchy")).toBe(true);
        expect(graph.stats).toMatchObject({
            totalNodes: 15,
            totalLinks: 2,
            visibleNodes: 12,
            visibleLinks: 0,
            hierarchyEdges: 11,
            linkEdges: 0,
        });
    });

    it("泳道计数不含固定分支自身，并记录分支节点", () => {
        const graph = buildMapGraph(makeValidDocument());
        const lanes = new Map(graph.lanes.map((lane) => [lane.id, lane]));

        expect(lanes.get("function")).toMatchObject({
            branchId: "n_func",
            contentCount: 3,
            visibleCount: 4,
        });
        expect(lanes.get("entry")).toMatchObject({
            branchId: "n_entry",
            contentCount: 2,
            visibleCount: 3,
        });
        expect(lanes.get("table")).toMatchObject({
            branchId: "n_db",
            contentCount: 3,
            visibleCount: 4,
        });
    });

    it("分支视图保留项目根，只保留对应分支与后代", () => {
        const document = makeValidDocument();
        const functionGraph = buildMapGraph(document, "function");
        expect(functionGraph.root?.name).toBe("测试项目");
        expect(functionGraph.lanes.map((lane) => lane.id)).toEqual(["function"]);
        expect(functionGraph.nodes.map((node) => node.name).sort()).toEqual(
            ["测试项目", "功能模型", "订单", "订单列表", "订单管理"].sort(),
        );
        expect(functionGraph.stats.hierarchyEdges).toBe(4);
        expect(functionGraph.stats.linkEdges).toBe(0);

        const entryGraph = buildMapGraph(document, "entry");
        expect(entryGraph.nodes.map((node) => node.name).sort()).toEqual(
            ["测试项目", "入口模型", "管理后台", "订单列表"].sort(),
        );

        const tableGraph = buildMapGraph(document, "table");
        expect(tableGraph.nodes.map((node) => node.name).sort()).toEqual(
            ["测试项目", "库表模型", "主库", "订单表", "id"].sort(),
        );
    });

    it("未归类节点进入 unassigned 泳道，分支视图隐藏该泳道", () => {
        const document = makeValidDocument();
        const looseId = makeNodeId(20);
        document.nodes[looseId] = {
            ...document.nodes[makeNodeId(3)],
            id: looseId,
            name: "游离页面",
            parentId: "n_root",
            order: 9,
            fixed: false,
            props: { route: "/loose", layout: "blank", auth: "login" },
        };

        const overview = buildMapGraph(document);
        const unassigned = overview.lanes.find((lane) => lane.id === "unassigned");
        expect(unassigned?.contentCount).toBe(1);
        expect(named(overview.nodes, "游离页面").lane).toBe("unassigned");

        const functionView = buildMapGraph(document, "function");
        expect(functionView.lanes.some((lane) => lane.id === "unassigned")).toBe(false);
        expect(functionView.nodes.some((node) => node.name === "游离页面")).toBe(false);
    });

    it("按需生成链接边并带类型标签，校验问题映射到节点", () => {
        const document = makeValidDocument();
        const groupId = makeNodeId(1);
        const moduleRefId = makeNodeId(9);
        const graph = buildMapGraph(
            document,
            "overview",
            report({
                errors: [
                    {
                        rule: "E-04",
                        severity: "error",
                        message: "功能分组缺少名称",
                        path: `nodes.${groupId}.name`,
                        nodeId: groupId,
                    },
                ],
                warnings: [
                    {
                        rule: "W-02",
                        severity: "warning",
                        message: "名称相似",
                        path: `nodes.${moduleRefId}.name`,
                        nodeId: moduleRefId,
                    },
                ],
            }),
            { includeLinks: true, scopeNodeId: "n_root" },
        );

        expect(named(graph.nodes, "订单")).toMatchObject({ hasError: true, hasWarning: false });
        expect(named(graph.nodes, "订单管理")).toMatchObject({ hasError: false, hasWarning: true });
        expect(named(graph.nodes, "订单列表")).toMatchObject({ hasError: false, hasWarning: false });

        const link = graph.edges.find((edge) => edge.kind === "link" && edge.source === makeNodeId(3));
        expect(link).toMatchObject({ target: makeNodeId(7), linkType: "reads", label: "读取" });
        expect(graph.stats.errorCount).toBe(1);
        expect(graph.stats.warningCount).toBe(1);
    });

    it("引用节点显示被引用实例的名称与同级序号", () => {
        const graph = buildMapGraph(makeValidDocument());
        const entryRef = graph.nodes.find((node) => node.id === makeNodeId(11));
        expect(entryRef).toMatchObject({
            displayName: "订单列表",
            siblingIndex: 1,
            parentId: makeNodeId(4),
        });
        expect(graph.nodes.find((node) => node.id === makeNodeId(9))).toMatchObject({
            displayName: "订单管理",
            siblingIndex: 1,
        });
        expect(graph.nodes.find((node) => node.id === makeNodeId(10))?.siblingIndex).toBe(2);
        expect(graph.root?.siblingIndex).toBe(0);
    });

    it("主图折叠模块/界面/表的内部节点，详情范围以指定节点为根", () => {
        const document = makeValidDocument();
        const moduleId = makeNodeId(2);
        const uiId = makeNodeId(3);
        const tableId = makeNodeId(7);
        const pointId = makeNodeId(30);
        const uiParamsId = makeNodeId(31);
        const pointBriefId = makeNodeId(32);
        document.nodes[pointId] = {
            ...document.nodes[moduleId],
            id: pointId,
            type: "functionPoint",
            name: "查询订单",
            parentId: moduleId,
            order: 0,
        };
        document.nodes[pointBriefId] = {
            ...document.nodes[moduleId],
            id: pointBriefId,
            type: "functionBrief",
            name: "简述",
            parentId: pointId,
            order: 0,
        };
        document.nodes[uiParamsId] = {
            ...document.nodes[uiId],
            id: uiParamsId,
            type: "uiParams",
            name: "参数变量",
            parentId: uiId,
            order: 0,
            fixed: true,
        };

        const main = buildMapGraph(document, "overview", undefined, { collapseDetails: true });
        expect(main.root?.id).toBe("n_root");
        expect(main.nodes.map((node) => node.id)).toEqual(
            expect.arrayContaining(["n_root", "n_func", makeNodeId(9), makeNodeId(10), tableId]),
        );
        expect(main.nodes.some((node) => node.id === moduleId)).toBe(false);
        expect(main.nodes.some((node) => node.id === uiId)).toBe(false);
        expect(main.nodes.some((node) => node.id === pointId)).toBe(false);
        expect(main.nodes.some((node) => node.id === pointBriefId)).toBe(false);
        expect(main.nodes.some((node) => node.id === uiParamsId)).toBe(false);
        expect(main.nodes.some((node) => node.type === "column")).toBe(false);

        const tableMain = buildMapGraph(document, "table", undefined, { collapseDetails: true });
        expect(tableMain.nodes.some((node) => node.type === "table")).toBe(true);
        expect(tableMain.nodes.some((node) => node.type === "column")).toBe(false);

        const moduleDetail = buildMapGraph(document, "overview", undefined, { scopeNodeId: moduleId });
        expect(moduleDetail.root?.id).toBe(moduleId);
        expect(moduleDetail.root?.lane).toBeNull();
        expect(moduleDetail.nodes.map((node) => node.id).sort()).toEqual([moduleId, pointId, pointBriefId].sort());
        expect(moduleDetail.edges).toEqual([
            { id: `h:${moduleId}:${pointId}`, source: moduleId, target: pointId, kind: "hierarchy" },
            { id: `h:${pointId}:${pointBriefId}`, source: pointId, target: pointBriefId, kind: "hierarchy" },
        ]);

        const tableDetail = buildMapGraph(document, "table", undefined, { scopeNodeId: tableId });
        expect(tableDetail.root?.id).toBe(tableId);
        expect(tableDetail.nodes.some((node) => node.type === "column")).toBe(true);
        expect(tableDetail.stats.visibleNodes).toBe(2);
    });
});

describe("estimateMapNodeSize", () => {
    it("文本条目按最长行定宽，并按换行行数增高", () => {
        const single = estimateMapNodeSize({
            type: "functionPointText",
            displayName: "第一行",
            siblingIndex: 1,
            isRoot: false,
            fixed: false,
        });
        const multiline = estimateMapNodeSize({
            type: "functionPointText",
            displayName: "第一行\n第二行\n第三行",
            siblingIndex: 1,
            isRoot: false,
            fixed: false,
        });
        expect(multiline.width).toBe(single.width);
        expect(multiline.height).toBeGreaterThan(single.height);

        const brief = estimateMapNodeSize({
            type: "functionBrief",
            displayName: "第一行\n第二行",
            siblingIndex: 0,
            isRoot: false,
            fixed: true,
        });
        const briefSingle = estimateMapNodeSize({
            type: "functionBrief",
            displayName: "第一行",
            siblingIndex: 0,
            isRoot: false,
            fixed: true,
        });
        expect(brief.height).toBeGreaterThan(briefSingle.height);
    });
});

describe("mapDetailRootForNode", () => {
    it("沿父链返回模块/界面/表详情根，根与分支返回 null", () => {
        const document = makeValidDocument();
        expect(mapDetailRootForNode(document, makeNodeId(2))).toBe(makeNodeId(2));
        expect(mapDetailRootForNode(document, makeNodeId(3))).toBe(makeNodeId(3));
        expect(mapDetailRootForNode(document, makeNodeId(8))).toBe(makeNodeId(7));
        expect(mapDetailRootForNode(document, makeNodeId(1))).toBeNull();
        expect(mapDetailRootForNode(document, "n_root")).toBeNull();
        expect(mapDetailRootForNode(document, "n_missing")).toBeNull();
    });
});

describe("mapNodeLane", () => {
    it("沿父链解析泳道，未知节点返回 null", () => {
        const document = makeValidDocument();
        expect(mapNodeLane(document, makeNodeId(7))).toBe("table");
        expect(mapNodeLane(document, makeNodeId(2))).toBe("instance");
        expect(mapNodeLane(document, makeNodeId(11))).toBe("entry");
        expect(mapNodeLane(document, "n_entry")).toBe("entry");
        expect(mapNodeLane(document, "n_root")).toBeNull();
        expect(mapNodeLane(document, "n_missing")).toBeNull();
    });
});

import { describe, expect, it } from "vitest";
import { MAP_LAYOUT_OFFSET_X, buildMapGraph, estimateMapNodeSize } from "../../src/renderer/src/map/map-graph";
import {
    MAP_CHILD_GAP,
    MAP_JUNCTION_OFFSET,
    type MapLayout,
    buildMapLayout,
    fallbackMapLayout,
} from "../../src/renderer/src/map/map-layout";
import { makeNodeId, makeValidDocument } from "./support/map-fixture";

const LAYOUT_OFFSET_Y = 32;

function nodeOf(graph: ReturnType<typeof buildMapGraph>, name: string) {
    const node = graph.nodes.find((item) => item.name === name);
    if (!node) {
        throw new Error(`缺少「${name}」节点`);
    }
    return node;
}

function pointOf(layout: MapLayout, node: ReturnType<typeof nodeOf>) {
    const point = layout.positions.get(node.id);
    if (!point) {
        throw new Error(`布局缺少「${node.name}」位置`);
    }
    return point;
}

describe("buildMapLayout · 树形布局", () => {
    it("从项目根从左到右展开，层级与根位置稳定", () => {
        const graph = buildMapGraph(makeValidDocument());
        const layout = buildMapLayout(graph);
        const root = nodeOf(graph, "测试项目");
        const funcBranch = nodeOf(graph, "功能模型");
        const group = nodeOf(graph, "订单");
        const module = graph.nodes.find((node) => node.type === "functionModuleRef");
        const ui = graph.nodes.find((node) => node.type === "uiRef" && node.parentId === group.id);
        if (!module || !ui) {
            throw new Error("夹具缺少功能图模块/界面引用");
        }

        // 画布总览隐藏设计实例分支，只布局可见节点。
        expect(layout.positions.size).toBe(graph.nodes.length);
        expect(layout.root).not.toBeNull();
        expect(layout.lanes.size).toBe(0);
        expect(layout.durationMs).toBe(0);
        for (const point of layout.positions.values()) {
            expect(point.x).toBeGreaterThanOrEqual(MAP_LAYOUT_OFFSET_X);
            expect(point.y).toBeGreaterThanOrEqual(LAYOUT_OFFSET_Y);
        }

        const rootPoint = pointOf(layout, root);
        const branchPoint = pointOf(layout, funcBranch);
        const groupPoint = pointOf(layout, group);
        const modulePoint = pointOf(layout, module);
        const uiPoint = pointOf(layout, ui);

        // 深度决定方向：根 → 固定分支 → 功能分组 → 模块/界面引用，逐层向右。
        expect(branchPoint.x).toBeGreaterThan(rootPoint.x + estimateMapNodeSize(root).width);
        expect(groupPoint.x).toBeGreaterThan(branchPoint.x + estimateMapNodeSize(funcBranch).width);
        expect(modulePoint.x).toBeGreaterThan(groupPoint.x + estimateMapNodeSize(group).width);

        // 同一父节点的子节点按 order 从上到下排列（模块引用 0、界面引用 1）。
        expect(modulePoint.y).toBeLessThan(uiPoint.y);
    });

    it("父节点右缘到子节点左缘固定 34px，交点在父右缘外 17px 且与竖干同 x", () => {
        const graph = buildMapGraph(makeValidDocument());
        const layout = buildMapLayout(graph);
        const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
        const parentRights = new Set<number>();
        let checkedParents = 0;

        for (const child of graph.nodes) {
            const parent = child.parentId ? nodesById.get(child.parentId) : undefined;
            if (!parent) {
                continue;
            }
            const parentPoint = pointOf(layout, parent);
            const childPoint = pointOf(layout, child);
            const parentRight = parentPoint.x + estimateMapNodeSize(parent).width;
            const childLeft = childPoint.x;
            const junction = layout.junctions.get(parent.id);

            expect(childLeft - parentRight).toBeCloseTo(MAP_CHILD_GAP, 5);
            expect(MAP_CHILD_GAP).toBe(2 * MAP_JUNCTION_OFFSET);
            expect(junction).toBeDefined();
            expect(junction?.x).toBeCloseTo(parentRight + MAP_JUNCTION_OFFSET, 5);
            expect(junction?.x).toBeCloseTo(childLeft - MAP_JUNCTION_OFFSET, 5);
            expect(junction?.y).toBeCloseTo(parentPoint.y + estimateMapNodeSize(parent).height / 2, 5);
            parentRights.add(parentRight);
            checkedParents += 1;
        }

        // 覆盖不同宽度的父节点，确认 34px 不是某一列宽凑巧得出的结果。
        expect(checkedParents).toBeGreaterThan(1);
        expect(parentRights.size).toBeGreaterThan(1);

        // 同一父节点的所有子节点共享左端，因此共用同一条竖干。
        const group = nodeOf(graph, "订单");
        const children = graph.nodes.filter((node) => node.parentId === group.id);
        expect(children.length).toBeGreaterThan(1);
        expect(new Set(children.map((child) => pointOf(layout, child).x)).size).toBe(1);
    });

    it("折叠钮在父节点右缘外 17px，收起态可见短连线约 8px", () => {
        const graph = buildMapGraph(makeValidDocument());
        const layout = buildMapLayout(graph);
        const group = nodeOf(graph, "订单");
        const module = nodeOf(graph, "订单管理");
        const leaf = nodeOf(graph, "订单列表");
        const groupPoint = pointOf(layout, group);
        const modulePoint = pointOf(layout, module);
        const groupRight = groupPoint.x + estimateMapNodeSize(group).width;
        const junction = layout.junctions.get(group.id);

        expect(junction).toBeDefined();
        expect(junction?.x).toBeCloseTo(groupRight + MAP_JUNCTION_OFFSET, 5);
        expect(junction?.x).toBeLessThan(modulePoint.x);
        expect(junction?.y).toBeCloseTo(groupPoint.y + estimateMapNodeSize(group).height / 2, 5);
        expect(layout.junctions.has(leaf.id)).toBe(false);
    });

    it("父节点在子节点纵向范围中居中，分支按 order 从上到下", () => {
        const graph = buildMapGraph(makeValidDocument());
        const layout = buildMapLayout(graph);
        const root = nodeOf(graph, "测试项目");
        const funcBranch = nodeOf(graph, "功能模型");
        const entryBranch = nodeOf(graph, "入口模型");
        const tableBranch = nodeOf(graph, "库表模型");
        const group = nodeOf(graph, "订单");
        const children = graph.nodes.filter((node) => node.parentId === group.id);
        const module = children.find((node) => node.type === "functionModuleRef");
        const ui = children.find((node) => node.type === "uiRef");
        if (!module || !ui) {
            throw new Error("夹具缺少功能图模块/界面引用");
        }

        const rootPoint = pointOf(layout, root);
        const branchPoints = [funcBranch, entryBranch, tableBranch].map((branch) => pointOf(layout, branch));
        expect(branchPoints[0]?.y).toBeLessThan(branchPoints[1]?.y ?? 0);
        expect(branchPoints[1]?.y).toBeLessThan(branchPoints[2]?.y ?? 0);

        // 根节点纵向居中于三个可见固定分支之间。
        const branchTop = branchPoints[0]?.y ?? 0;
        const lastBranch = branchPoints[2];
        const branchBottom = lastBranch ? lastBranch.y + estimateMapNodeSize(tableBranch).height : 0;
        const rootCenter = rootPoint.y + estimateMapNodeSize(root).height / 2;
        expect(rootCenter).toBeGreaterThan(branchTop);
        expect(rootCenter).toBeLessThan(branchBottom);

        const groupPoint = pointOf(layout, group);
        const modulePoint = pointOf(layout, module);
        const uiPoint = pointOf(layout, ui);
        const groupCenter = groupPoint.y + estimateMapNodeSize(group).height / 2;
        const childrenTop = modulePoint.y;
        const childrenBottom = uiPoint.y + estimateMapNodeSize(ui).height;
        expect(groupCenter).toBeCloseTo((childrenTop + childrenBottom) / 2, 0);
    });

    it("未归类节点独立排到主树下方", () => {
        const document = makeValidDocument();
        const strayId = makeNodeId(70);
        document.nodes[strayId] = {
            ...document.nodes.n_func,
            id: strayId,
            type: "functionGroup",
            name: "孤立分组",
            parentId: null,
            order: 9,
            fixed: false,
        } as (typeof document.nodes)[string];
        const graph = buildMapGraph(document);
        const layout = buildMapLayout(graph);
        const stray = graph.nodes.find((node) => node.id === strayId);
        if (!stray) {
            throw new Error("缺少未归类节点");
        }
        const strayPoint = pointOf(layout, stray);
        const mainBottom = Math.max(
            0,
            ...graph.nodes
                .filter((node) => node.lane !== "unassigned")
                .map((node) => {
                    const point = layout.positions.get(node.id);
                    return point ? point.y + estimateMapNodeSize(node).height : 0;
                }),
        );
        expect(strayPoint.x).toBeGreaterThanOrEqual(MAP_LAYOUT_OFFSET_X);
        expect(strayPoint.y).toBeGreaterThan(mainBottom);
    });

    it("分支视图保留项目根，只布局对应分支", () => {
        const document = makeValidDocument();
        const graph = buildMapGraph(document, "function");
        const layout = buildMapLayout(graph);
        const ids = [...layout.positions.keys()].sort();

        expect(ids).toEqual(["n_func", "n_root", makeNodeId(1), makeNodeId(9), makeNodeId(10)].sort());
        const moduleRef = graph.nodes.find((node) => node.id === makeNodeId(9));
        expect(moduleRef?.parentId).toBe(makeNodeId(1));
        expect(moduleRef?.refTargetId).toBe(makeNodeId(2));
        expect(moduleRef?.refTargetType).toBe("functionModule");
        const uiRef = graph.nodes.find((node) => node.id === makeNodeId(10));
        expect(uiRef?.parentId).toBe(makeNodeId(1));
        expect(uiRef?.refTargetId).toBe(makeNodeId(3));
        expect(uiRef?.refTargetType).toBe("ui");
        expect(layout.root).not.toBeNull();
    });

    it("相同输入生成完全一致的布局", () => {
        const graph = buildMapGraph(makeValidDocument());
        expect(buildMapLayout(graph)).toEqual(buildMapLayout(graph));
    });
});

describe("fallbackMapLayout", () => {
    it("与树形布局保持一致", () => {
        const graph = buildMapGraph(makeValidDocument());
        expect(fallbackMapLayout(graph)).toEqual(buildMapLayout(graph));
    });
});

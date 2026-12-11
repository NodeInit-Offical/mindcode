import { describe, expect, it } from "vitest";
import { SPIKE_LANES, buildSpikeGraph, countEdgesByKind } from "../../src/renderer/src/canvas/spike-graph";
import { buildSpikeLayoutRequest } from "../../src/renderer/src/canvas/spike-layout-request";

describe("T0-05 合成总图", () => {
    const graph = buildSpikeGraph();

    it("固定 1000 节点 / 2000 边，三泳道数量正确", () => {
        expect(graph.nodes).toHaveLength(1000);
        expect(graph.edges).toHaveLength(2000);
        expect(graph.nodes.filter((node) => node.lane === "function")).toHaveLength(500);
        expect(graph.nodes.filter((node) => node.lane === "entry")).toHaveLength(250);
        expect(graph.nodes.filter((node) => node.lane === "table")).toHaveLength(250);
        expect(countEdgesByKind(graph.edges)).toEqual({ hierarchy: 1700, link: 300 });
    });

    it("节点与边 ID 唯一，边端点均存在", () => {
        const nodeIds = new Set(graph.nodes.map((node) => node.id));
        expect(nodeIds.size).toBe(graph.nodes.length);

        const edgeIds = new Set(graph.edges.map((edge) => edge.id));
        expect(edgeIds.size).toBe(graph.edges.length);

        for (const edge of graph.edges) {
            expect(nodeIds.has(edge.source), edge.id).toBe(true);
            expect(nodeIds.has(edge.target), edge.id).toBe(true);
            expect(edge.source).not.toBe(edge.target);
        }
    });

    it("同一输入重复生成完全一致，便于基线对比", () => {
        expect(buildSpikeGraph()).toEqual(graph);
    });

    it("布局请求只包含本泳道层次边", () => {
        const request = buildSpikeLayoutRequest(graph);
        expect(request.direction).toBe("RIGHT");
        expect(request.lanes.map((lane) => lane.nodes.length)).toEqual([500, 250, 250]);
        expect(request.lanes.map((lane) => lane.edges.length)).toEqual([900, 400, 400]);
        expect(request.lanes.reduce((total, lane) => total + lane.edges.length, 0)).toBe(1700);

        for (const lane of request.lanes) {
            const laneNodeIds = new Set(lane.nodes.map((node) => node.id));
            for (const edge of lane.edges) {
                expect(laneNodeIds.has(edge.source), edge.id).toBe(true);
                expect(laneNodeIds.has(edge.target), edge.id).toBe(true);
            }
        }
    });

    it("泳道定义与节点前缀一致", () => {
        for (const lane of SPIKE_LANES) {
            const laneNodes = graph.nodes.filter((node) => node.lane === lane.id);
            expect(laneNodes).toHaveLength(lane.count);
            for (const node of laneNodes) {
                expect(node.id.startsWith(`${lane.prefix}-`)).toBe(true);
                expect(node.kind).toBe(lane.kind);
                expect(node.layer).toBeGreaterThanOrEqual(0);
                expect(node.layer).toBeLessThan(lane.layers);
            }
        }
    });
});

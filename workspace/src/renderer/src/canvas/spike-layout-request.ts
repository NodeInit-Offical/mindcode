import type { LayoutRequest } from "./layout-protocol";
import {
    SPIKE_LANE_GAP,
    SPIKE_LANE_OFFSET_X,
    SPIKE_NODE_HEIGHT,
    SPIKE_NODE_WIDTH,
    type SpikeGraph,
} from "./spike-graph";

/** 只把层次边交给 ELK；跨分支链接保持直线，不参与自动布局。 */
export function buildSpikeLayoutRequest(graph: SpikeGraph): LayoutRequest {
    return {
        lanes: graph.lanes.map((lane) => {
            const laneNodes = graph.nodes.filter((node) => node.lane === lane.id);
            const laneNodeIds = new Set(laneNodes.map((node) => node.id));
            return {
                id: lane.id,
                label: lane.label,
                nodes: laneNodes.map((node) => ({
                    id: node.id,
                    width: SPIKE_NODE_WIDTH,
                    height: SPIKE_NODE_HEIGHT,
                })),
                edges: graph.edges
                    .filter(
                        (edge) =>
                            edge.kind === "hierarchy" && laneNodeIds.has(edge.source) && laneNodeIds.has(edge.target),
                    )
                    .map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
            };
        }),
        laneGap: SPIKE_LANE_GAP,
        offsetX: SPIKE_LANE_OFFSET_X,
        direction: "RIGHT",
    };
}

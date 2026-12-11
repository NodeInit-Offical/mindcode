/**
 * T0-05 画布压测数据：三固定分支的合成总图。
 *
 * 只用于性能 spike，不代表真实模型语义：
 * - 功能 500 / 入口 250 / 库表 250 = 1000 节点；
 * - 分层 DAG，每条分支 50 列，层间双链；
 * - 跨分支补足 2000 条边；
 * - 同一输入每次生成完全相同的数据，便于基线对比。
 */

export type LaneId = "function" | "entry" | "table";

export interface SpikeLane {
    id: LaneId;
    label: string;
    prefix: string;
    kind: string;
    count: number;
    layers: number;
    color: string;
}

export const SPIKE_LANES: readonly SpikeLane[] = [
    {
        id: "function",
        label: "功能模型",
        prefix: "fn",
        kind: "功能模块",
        count: 500,
        layers: 10,
        color: "#818cf8",
    },
    {
        id: "entry",
        label: "入口模型",
        prefix: "en",
        kind: "入口页面",
        count: 250,
        layers: 5,
        color: "#2dd4bf",
    },
    {
        id: "table",
        label: "库表模型",
        prefix: "tb",
        kind: "数据表",
        count: 250,
        layers: 5,
        color: "#fbbf24",
    },
] as const;

export const SPIKE_ROWS_PER_LAYER = 50;
export const SPIKE_NODE_WIDTH = 180;
export const SPIKE_NODE_HEIGHT = 48;
export const SPIKE_LANE_GAP = 120;
export const SPIKE_LANE_OFFSET_X = 48;

export type SpikeEdgeKind = "hierarchy" | "link";

export interface SpikeNode {
    id: string;
    lane: LaneId;
    label: string;
    kind: string;
    index: number;
    layer: number;
    row: number;
}

export interface SpikeEdge {
    id: string;
    source: string;
    target: string;
    kind: SpikeEdgeKind;
}

export interface SpikeGraph {
    nodes: SpikeNode[];
    edges: SpikeEdge[];
    lanes: readonly SpikeLane[];
}

export function spikeNodeId(lane: SpikeLane, index: number): string {
    return `${lane.prefix}-${String(index).padStart(3, "0")}`;
}

/** 生成三泳道合成图；节点顺序固定为功能 → 入口 → 库表。 */
export function buildSpikeGraph(): SpikeGraph {
    const nodes: SpikeNode[] = [];
    const edges: SpikeEdge[] = [];

    for (const lane of SPIKE_LANES) {
        const rows = Math.ceil(lane.count / lane.layers);
        for (let index = 0; index < lane.count; index += 1) {
            nodes.push({
                id: spikeNodeId(lane, index),
                lane: lane.id,
                label: `${lane.label} ${String(index + 1).padStart(3, "0")}`,
                kind: lane.kind,
                index,
                layer: Math.floor(index / rows),
                row: index % rows,
            });
        }
    }

    // 层间双链：每个节点连向下一层同列与下一列，作为 ELK 的层次输入。
    for (const lane of SPIKE_LANES) {
        const rows = Math.ceil(lane.count / lane.layers);
        for (let layer = 0; layer < lane.layers - 1; layer += 1) {
            for (let row = 0; row < rows; row += 1) {
                const sourceIndex = layer * rows + row;
                if (sourceIndex >= lane.count) {
                    continue;
                }
                const source = spikeNodeId(lane, sourceIndex);
                for (const targetRow of new Set([row, (row + 1) % rows])) {
                    const targetIndex = (layer + 1) * rows + targetRow;
                    if (targetIndex >= lane.count) {
                        continue;
                    }
                    const target = spikeNodeId(lane, targetIndex);
                    edges.push({ id: `h-${source}-${target}`, source, target, kind: "hierarchy" });
                }
            }
        }
    }

    // 跨分支链接：入口 → 功能、功能 → 库表，各 150 条，补足 2000 条边。
    const entryLane = SPIKE_LANES[1];
    const functionLane = SPIKE_LANES[0];
    const tableLane = SPIKE_LANES[2];
    for (let index = 0; index < 150; index += 1) {
        const entry = spikeNodeId(entryLane, index);
        const fn = spikeNodeId(functionLane, index * 2);
        edges.push({ id: `x-entry-function-${index}`, source: entry, target: fn, kind: "link" });

        const sourceFn = spikeNodeId(functionLane, index * 2 + 1);
        const table = spikeNodeId(tableLane, index);
        edges.push({ id: `x-function-table-${index}`, source: sourceFn, target: table, kind: "link" });
    }

    return { nodes, edges, lanes: SPIKE_LANES };
}

/** 统计用；避免在渲染热路径反复过滤。 */
export function countEdgesByKind(edges: readonly SpikeEdge[]): Record<SpikeEdgeKind, number> {
    let hierarchy = 0;
    let link = 0;
    for (const edge of edges) {
        if (edge.kind === "hierarchy") {
            hierarchy += 1;
        } else {
            link += 1;
        }
    }
    return { hierarchy, link };
}

import ELK from "elkjs/lib/elk-api.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
import elkWorkerUrl from "elkjs/lib/elk-worker.min.js?url";
import type { LayoutLaneResult, LayoutNodePosition, LayoutRequest, LayoutResponse } from "./layout-protocol";

const LAYOUT_OPTIONS: Record<string, string> = {
    "elk.algorithm": "layered",
    "elk.direction": "RIGHT",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.layered.nodePlacement.strategy": "SIMPLE",
    "elk.layered.spacing.nodeNodeBetweenLayers": "80",
    "elk.spacing.nodeNode": "28",
    "elk.spacing.componentComponent": "80",
    "elk.padding": "[top=24,left=24,bottom=24,right=24]",
};

/**
 * ELK 自带 Worker：`elk-api` 只负责协议，`elk-worker.min.js` 在独立 Worker 中执行布局。
 * 不要使用 `elk.bundled.js`——它在 Worker 环境下会覆盖 self.onmessage，且导出的 Worker 为空。
 * 每次布局新建并在结束后终止 Worker，避免长驻内存；布局只发生在打开/切换视图时。
 */
export async function requestLayout(request: LayoutRequest): Promise<LayoutResponse> {
    const started = performance.now();
    const elk = new ELK({ workerUrl: elkWorkerUrl });
    const positions: LayoutNodePosition[] = [];
    const lanes: LayoutLaneResult[] = [];
    let offsetY = 0;
    let maxWidth = 0;

    try {
        for (const lane of request.lanes) {
            const graph: ElkNode = {
                id: lane.id,
                layoutOptions: {
                    ...LAYOUT_OPTIONS,
                    "elk.direction": request.direction,
                },
                children: lane.nodes.map((node) => ({
                    id: node.id,
                    width: node.width,
                    height: node.height,
                })),
                edges: lane.edges.map(
                    (edge): ElkExtendedEdge => ({
                        id: edge.id,
                        sources: [edge.source],
                        targets: [edge.target],
                    }),
                ),
            };

            const result = await elk.layout(graph);
            let laneWidth = 0;
            let laneHeight = 0;

            for (const child of result.children ?? []) {
                const width = child.width ?? 0;
                const height = child.height ?? 0;
                const x = child.x ?? 0;
                const y = child.y ?? 0;
                positions.push({
                    id: child.id,
                    x: x + request.offsetX,
                    y: y + offsetY,
                    width,
                    height,
                });
                laneWidth = Math.max(laneWidth, x + width);
                laneHeight = Math.max(laneHeight, y + height);
            }

            lanes.push({
                id: lane.id,
                label: lane.label,
                offsetY,
                width: laneWidth,
                height: laneHeight,
            });
            maxWidth = Math.max(maxWidth, laneWidth);
            offsetY += laneHeight + request.laneGap;
        }

        // 统一泳道宽度，便于后续画泳道背景与折叠分组。
        for (const lane of lanes) {
            lane.width = maxWidth;
        }

        return {
            positions,
            lanes,
            durationMs: performance.now() - started,
        };
    } finally {
        elk.terminateWorker();
    }
}

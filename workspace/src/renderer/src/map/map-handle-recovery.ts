/**
 * React Flow 12 在“受控 setNodes 与 updateNodeInternals 重叠”时会丢失节点锚点：
 * 节点保留 measured（宽高），但 internals.handleBounds 被清空，getEdgePosition 返回 null，
 * 连线静默不渲染（xyflow#6102，React Flow 13 已修复）。
 *
 * 这里只做一件事：找出“已测量但没有锚点”的节点，交给画布重新测量一次。
 * 单独成模块便于用纯函数覆盖判定逻辑。
 */
export interface MapHandleRecoveryNode {
    id: string;
    hidden?: boolean;
    measured: { width?: number; height?: number };
    internals: { handleBounds?: unknown };
}

/** 返回需要重新测量锚点的节点 id；正常测量过程中的节点（measured 为空）不会被误判。 */
export function collectStuckHandleNodeIds(nodes: Iterable<MapHandleRecoveryNode>): string[] {
    const stuck: string[] = [];
    for (const node of nodes) {
        if (node.hidden) {
            continue;
        }
        if (!node.measured.width || !node.measured.height) {
            continue;
        }
        if (!node.internals.handleBounds) {
            stuck.push(node.id);
        }
    }
    return stuck;
}

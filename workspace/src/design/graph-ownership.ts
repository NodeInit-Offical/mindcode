import { MAP_INSTANCE_BRANCH_ID, type MapDocument, type MapGraphKind, type MapNode } from "./types";

/** 固定分支 id → 图类型；与设计文档的三条可见固定分支一一对应。 */
const GRAPH_BY_BRANCH_ID: Record<string, MapGraphKind> = {
    n_func: "function",
    n_entry: "entry",
    n_db: "database",
};

/** 节点所属区域：三张图之一，或隐藏的独立实例库。 */
export type MapNodeArea = MapGraphKind | "instances";

/** 根据固定分支 id 判断节点归属哪张图；非分支节点返回 null。 */
export function graphKindForBranch(branchId: string): MapGraphKind | null {
    return GRAPH_BY_BRANCH_ID[branchId] ?? null;
}

/** 根据固定分支 id 判断节点所属区域（含实例库）。 */
export function areaForBranch(branchId: string): MapNodeArea | null {
    if (branchId === MAP_INSTANCE_BRANCH_ID) {
        return "instances";
    }
    return graphKindForBranch(branchId);
}

/**
 * 通过祖先链判断节点归属哪张图；根节点与实例库节点返回 null。
 * 纯函数，渲染进程与服务端共用，不依赖 Node API。
 */
export function resolveNodeGraph(document: MapDocument, nodeId: string): MapGraphKind | null {
    const area = resolveNodeArea(document, nodeId);
    return area === "instances" ? null : area;
}

/** 通过祖先链判断节点所属区域；根节点返回 null。 */
export function resolveNodeArea(document: MapDocument, nodeId: string): MapNodeArea | null {
    const seen = new Set<string>();
    let current: MapNode | undefined = document.nodes[nodeId];
    while (current && !seen.has(current.id)) {
        if (current.id === document.rootId) {
            return null;
        }
        const area = areaForBranch(current.id);
        if (area) {
            return area;
        }
        seen.add(current.id);
        current = current.parentId ? document.nodes[current.parentId] : undefined;
    }
    return null;
}

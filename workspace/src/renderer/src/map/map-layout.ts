import {
    MAP_LAYOUT_OFFSET_X,
    type MapGraph,
    type MapGraphNode,
    type MapNodeSize,
    estimateMapNodeSize,
} from "./map-graph";

export interface MapLayoutPoint {
    x: number;
    y: number;
}

export interface MapLayoutLane {
    y: number;
    width: number;
    height: number;
}

export interface MapLayout {
    /** 普通节点在 React Flow 坐标系中的左上角。 */
    positions: Map<string, MapLayoutPoint>;
    /** 每个节点的估算尺寸，供画布与导出共用。 */
    sizes: Map<string, MapNodeSize>;
    /** 父节点右缘外 17px 的连线交点；用于画布折叠钮，也是父子连线的竖干位置。 */
    junctions: Map<string, MapLayoutPoint>;
    /** 兼容字段：树形布局不再绘制泳道，始终为空。 */
    lanes: Map<string, MapLayoutLane>;
    /** 根节点位置；根节点缺失时为 null。 */
    root: MapLayoutPoint | null;
    durationMs: number;
}

/** 画布左上角留白。 */
const LAYOUT_OFFSET_Y = 32;
/** 交点偏移：折叠钮圆心在父节点右缘外固定 17px，竖干也落在该 x 上。 */
export const MAP_JUNCTION_OFFSET = 17;
/** 父节点右缘到子节点左缘的固定水平距离：交点两侧各 17px，合计 34px。 */
export const MAP_CHILD_GAP = MAP_JUNCTION_OFFSET * 2;
/** 同级节点之间的垂直间距。 */
const SIBLING_GAP = 18;
/** 未归类子树与主树之间的垂直间距。 */
const UNASSIGNED_GAP = 120;

interface LayoutItem {
    node: MapGraphNode;
    size: MapNodeSize;
    children: LayoutItem[];
    /** 该子树占用的纵向高度（含节点自身）。 */
    subtreeHeight: number;
}

function compareNodes(left: MapGraphNode, right: MapGraphNode): number {
    if (left.order !== right.order) {
        return left.order - right.order;
    }
    return left.id.localeCompare(right.id);
}

function buildItems(graph: MapGraph): Map<string, LayoutItem> {
    const items = new Map<string, LayoutItem>();
    for (const node of graph.nodes) {
        items.set(node.id, { node, size: estimateMapNodeSize(node), children: [], subtreeHeight: 0 });
    }
    for (const item of items.values()) {
        const parentId = item.node.parentId;
        if (!parentId) {
            continue;
        }
        const parent = items.get(parentId);
        if (parent) {
            parent.children.push(item);
        }
    }
    for (const item of items.values()) {
        item.children.sort((left, right) => compareNodes(left.node, right.node));
    }
    return items;
}

function collectUnassignedIds(graph: MapGraph, items: Map<string, LayoutItem>): Set<string> {
    const unassigned = new Set<string>();
    const rootId = graph.root?.id;
    for (const node of graph.nodes) {
        if (node.isRoot || node.lane !== "unassigned") {
            continue;
        }
        if (!node.parentId || node.parentId === rootId || !items.has(node.parentId)) {
            unassigned.add(node.id);
        }
    }
    const queue = [...unassigned];
    while (queue.length > 0) {
        const id = queue.shift();
        if (!id) {
            continue;
        }
        for (const child of items.get(id)?.children ?? []) {
            if (!unassigned.has(child.node.id)) {
                unassigned.add(child.node.id);
                queue.push(child.node.id);
            }
        }
    }
    return unassigned;
}

function includedChildren(item: LayoutItem, exclude?: ReadonlySet<string>): LayoutItem[] {
    return item.children.filter((child) => !exclude?.has(child.node.id));
}

/** 自下而上累加子树高度；父节点比子节点块矮时以子节点块为准。 */
function measure(item: LayoutItem, exclude?: ReadonlySet<string>): number {
    const included = includedChildren(item, exclude);
    const childrenHeight =
        included.reduce((total, child) => total + measure(child, exclude), 0) +
        Math.max(0, included.length - 1) * SIBLING_GAP;
    item.subtreeHeight = Math.max(item.size.height, childrenHeight);
    return item.subtreeHeight;
}

function place(
    item: LayoutItem,
    left: number,
    top: number,
    positions: Map<string, MapLayoutPoint>,
    junctions: Map<string, MapLayoutPoint>,
    exclude?: ReadonlySet<string>,
): void {
    const included = includedChildren(item, exclude);
    const childrenHeight =
        included.reduce((total, child) => total + child.subtreeHeight, 0) +
        Math.max(0, included.length - 1) * SIBLING_GAP;
    const nodeTop = top + (item.subtreeHeight - item.size.height) / 2;
    positions.set(item.node.id, {
        x: left,
        y: nodeTop,
    });

    // 折叠后子节点不参与布局，但仍按原始直接子节点数保留交点与数字圆钮。
    // 交点固定在父节点右缘外 17px，收起后的数字圆钮正好居中在父子连线的竖干上。
    if (included.length > 0 || item.node.childCount > 0) {
        const parentRight = left + item.size.width;
        junctions.set(item.node.id, {
            x: parentRight + MAP_JUNCTION_OFFSET,
            y: nodeTop + item.size.height / 2,
        });
    }

    // 同一父节点的所有直接子节点共用同一条竖干：左缘固定在父节点右缘外 34px，
    // 于是父右缘 → 交点 → 子左缘正好是 17px + 17px。
    const childLeft = left + item.size.width + MAP_CHILD_GAP;
    let childTop = top + (item.subtreeHeight - childrenHeight) / 2;
    for (const child of included) {
        place(child, childLeft, childTop, positions, junctions, exclude);
        childTop += child.subtreeHeight + SIBLING_GAP;
    }
}

function layoutForest(
    roots: LayoutItem[],
    startTop: number,
    exclude?: ReadonlySet<string>,
): {
    positions: Map<string, MapLayoutPoint>;
    junctions: Map<string, MapLayoutPoint>;
    height: number;
} {
    const positions = new Map<string, MapLayoutPoint>();
    const junctions = new Map<string, MapLayoutPoint>();
    for (const root of roots) {
        measure(root, exclude);
    }

    let top = startTop;
    for (const root of roots) {
        place(root, MAP_LAYOUT_OFFSET_X, top, positions, junctions, exclude);
        top += root.subtreeHeight + SIBLING_GAP;
    }
    return {
        positions,
        junctions,
        height: roots.length > 0 ? Math.max(0, top - startTop - SIBLING_GAP) : 0,
    };
}

/**
 * 自研从左到右 tidy tree：每个父节点的直接子节点固定排在父节点右缘外 34px
 * （交点两侧各 17px），同级按 order 从上到下，父节点在子节点纵向范围中居中，
 * 形成思维导图式分支。总览把未归类节点放到主树下方；分支视图始终保留项目根。
 */
export function buildMapLayout(graph: MapGraph): MapLayout {
    const items = buildItems(graph);
    const sizes = new Map<string, MapNodeSize>();
    for (const item of items.values()) {
        sizes.set(item.node.id, item.size);
    }

    const unassignedIds = collectUnassignedIds(graph, items);
    const mainRoots: LayoutItem[] = [];
    const unassignedRoots: LayoutItem[] = [];

    for (const item of items.values()) {
        if (item.node.isRoot) {
            mainRoots.push(item);
        } else if (unassignedIds.has(item.node.id)) {
            if (!item.node.parentId || !items.has(item.node.parentId) || !unassignedIds.has(item.node.parentId)) {
                unassignedRoots.push(item);
            }
        } else if (!item.node.parentId || !items.has(item.node.parentId)) {
            mainRoots.push(item);
        }
    }
    mainRoots.sort((left, right) => {
        if (left.node.isRoot !== right.node.isRoot) {
            return left.node.isRoot ? -1 : 1;
        }
        return compareNodes(left.node, right.node);
    });
    unassignedRoots.sort((left, right) => compareNodes(left.node, right.node));

    const main = layoutForest(mainRoots, LAYOUT_OFFSET_Y, unassignedIds);
    const positions = new Map(main.positions);
    const junctions = new Map(main.junctions);
    if (unassignedRoots.length > 0) {
        const unassignedTop = main.height > 0 ? LAYOUT_OFFSET_Y + main.height + UNASSIGNED_GAP : LAYOUT_OFFSET_Y;
        const unassigned = layoutForest(unassignedRoots, unassignedTop);
        for (const [id, point] of unassigned.positions) {
            positions.set(id, point);
        }
        for (const [id, point] of unassigned.junctions) {
            junctions.set(id, point);
        }
    }

    const rootPoint = graph.root ? positions.get(graph.root.id) : undefined;
    return {
        positions,
        sizes,
        junctions,
        lanes: new Map(),
        root: rootPoint ?? null,
        durationMs: 0,
    };
}

/** 兼容旧调用：ELK/网格布局已移除，统一使用树形布局。 */
export function fallbackMapLayout(graph: MapGraph): MapLayout {
    return buildMapLayout(graph);
}

import type { MapDocument, MapLink, MapNode } from "./types";

export interface MapIndex {
    byId: Map<string, MapNode>;
    childrenByParent: Map<string, MapNode[]>;
    linksByFrom: Map<string, MapLink[]>;
    linksByTo: Map<string, MapLink[]>;
}

function compareNodes(left: MapNode, right: MapNode): number {
    if (left.order !== right.order) {
        return left.order - right.order;
    }
    return left.id.localeCompare(right.id);
}

function pushInto<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list) {
        list.push(value);
    } else {
        map.set(key, [value]);
    }
}

/** 加载/变更后重建索引：byId、childrenByParent、linksByFrom、linksByTo（03 §9.3）。 */
export function buildMapIndex(document: MapDocument): MapIndex {
    const byId = new Map<string, MapNode>();
    const childrenByParent = new Map<string, MapNode[]>();
    const linksByFrom = new Map<string, MapLink[]>();
    const linksByTo = new Map<string, MapLink[]>();

    for (const node of Object.values(document.nodes)) {
        byId.set(node.id, node);
        if (node.parentId) {
            pushInto(childrenByParent, node.parentId, node);
        }
    }
    for (const children of childrenByParent.values()) {
        children.sort(compareNodes);
    }
    for (const link of Object.values(document.links)) {
        pushInto(linksByFrom, link.from, link);
        pushInto(linksByTo, link.to, link);
    }
    return { byId, childrenByParent, linksByFrom, linksByTo };
}

/** 返回按 order/id 排序的子节点；未知父节点返回空数组。 */
export function childrenOf(index: MapIndex, parentId: string): MapNode[] {
    return index.childrenByParent.get(parentId) ?? [];
}

/** 从节点向上回溯到根；遇到缺失父节点时停止，最多 1000 层。 */
export function ancestorsOf(index: MapIndex, nodeId: string): MapNode[] {
    const path: MapNode[] = [];
    const seen = new Set<string>();
    let current = index.byId.get(nodeId);
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        path.unshift(current);
        if (!current.parentId) {
            break;
        }
        current = index.byId.get(current.parentId);
    }
    return path;
}

/** 收集节点自身与全部后代；用于级联删除与移动环检测。 */
export function descendantsOf(index: MapIndex, nodeId: string): MapNode[] {
    const root = index.byId.get(nodeId);
    if (!root) {
        return [];
    }
    const result: MapNode[] = [];
    const stack = [root];
    while (stack.length > 0) {
        const node = stack.pop();
        if (!node) {
            continue;
        }
        result.push(node);
        const children = index.childrenByParent.get(node.id);
        if (children) {
            for (const child of children) {
                stack.push(child);
            }
        }
    }
    return result;
}

export function isDescendantOf(index: MapIndex, nodeId: string, ancestorId: string): boolean {
    let current = index.byId.get(nodeId);
    let guard = 0;
    while (current?.parentId && guard < 1000) {
        if (current.parentId === ancestorId) {
            return true;
        }
        current = index.byId.get(current.parentId);
        guard += 1;
    }
    return false;
}

/** 从节点自身开始向上查找最近的指定类型祖先；找不到返回 undefined。 */
export function nearestAncestorOfType(
    index: MapIndex,
    nodeId: string,
    types: readonly MapNode["type"][],
): MapNode | undefined {
    const allowed = new Set(types);
    let current = index.byId.get(nodeId);
    let guard = 0;
    while (current && guard < 1000) {
        if (allowed.has(current.type)) {
            return current;
        }
        current = current.parentId ? index.byId.get(current.parentId) : undefined;
        guard += 1;
    }
    return undefined;
}

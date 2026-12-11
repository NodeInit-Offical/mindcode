import { type MapIndex, buildMapIndex } from "../../../design/indexes";
import {
    isFunctionPointContentType,
    isFunctionPointManagedType,
    isMapRefType,
    mapRefTargetType,
    normalizeNodeName,
} from "../../../design/rules";
import { MAP_INSTANCE_BRANCH_ID } from "../../../design/types";
import type { MapDocument, MapNode, MapNodeType, MapValidationReport } from "../../../design/types";
import { isUiContentType, isUiManagedType } from "../../../design/ui-structure";
import {
    MAP_NODE_TYPE_LABELS,
    type MapLaneId,
    type MapViewId,
    isMapDetailRootType,
    isMapNodeVisibleInView,
    resolveMapLane,
} from "./map-graph";

/** 常用状态的中文显示；未知状态原样显示，避免限制用户自定义。 */
export const MAP_STATUS_LABELS: Record<string, string> = {
    draft: "草稿",
    review: "修订",
    published: "发布",
    active: "启用",
    archived: "归档",
};

export function mapStatusLabel(status: string): string {
    return MAP_STATUS_LABELS[status] ?? status;
}

export interface MapTreeFilter {
    /** 匹配名称、编码、路由、类型与状态。 */
    query: string;
    /** 空数组表示不限类型。 */
    types: MapNodeType[];
    /** 空数组表示不限状态。 */
    statuses: string[];
    hasUi: boolean;
    hasEntry: boolean;
    hasLink: boolean;
    onlyIssues: boolean;
}

export const EMPTY_MAP_TREE_FILTER: MapTreeFilter = {
    query: "",
    types: [],
    statuses: [],
    hasUi: false,
    hasEntry: false,
    hasLink: false,
    onlyIssues: false,
};

export function hasActiveMapTreeFilter(filter: MapTreeFilter): boolean {
    return (
        filter.query.trim().length > 0 ||
        filter.types.length > 0 ||
        filter.statuses.length > 0 ||
        filter.hasUi ||
        filter.hasEntry ||
        filter.hasLink ||
        filter.onlyIssues
    );
}

export function toggleMapTreeArrayValue<T>(values: readonly T[], value: T): T[] {
    return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export type MapTreeMatchField = "name" | "code" | "route" | "type" | "status" | "description";

export interface MapTreeMatch {
    field: MapTreeMatchField;
    start: number;
    end: number;
}

export interface MapTreeNodeView {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string | null;
    code: string;
    route: string;
    status: string;
    description: string;
    fixed: boolean;
    lane: MapLaneId | null;
    depth: number;
    /** 同级序号（1 起始）。 */
    siblingIndex: number;
    childCount: number;
    linkCount: number;
    hasError: boolean;
    hasWarning: boolean;
    /** 是否为引用节点。 */
    reference: boolean;
    /** 引用节点指向的实例 id。 */
    refTargetId: string;
    /** 引用目标名称，缺失时为空。 */
    refTargetName: string;
    /** 表节点物理名或字段名，便于树内快速辨认。 */
    physicalName: string;
    matches: MapTreeMatch[];
    children: MapTreeNodeView[];
}

export interface MapTreeStats {
    totalNodes: number;
    totalLinks: number;
    byType: Partial<Record<MapNodeType, number>>;
    byStatus: Record<string, number>;
    /** 功能图中的模块引用数。 */
    moduleRefs: number;
    /** 同级存在界面引用的模块引用数。 */
    moduleRefsWithUi: number;
    uiInstances: number;
    uiWithEntry: number;
    /** 入口图中的界面引用数。 */
    entryRefs: number;
    tables: number;
    tablesWithLink: number;
    isolatedIds: string[];
    errorCount: number;
    warningCount: number;
}

export interface MapTreeResult {
    view: MapViewId;
    roots: MapTreeNodeView[];
    stats: MapTreeStats;
    /** 当前过滤条件下可见的节点 id（含仅作为祖先保留的节点）。 */
    visibleIds: string[];
    /** 命中搜索/过滤条件的节点 id。 */
    matchedIds: string[];
    /** 命中节点的祖先 id，用于自动展开。 */
    expandIds: string[];
}

interface TreeBuildNode {
    node: MapNode;
    lane: MapLaneId | null;
    depth: number;
    children: TreeBuildNode[];
    match: MapTreeMatch | null;
    matched: boolean;
    linkCount: number;
    hasError: boolean;
    hasWarning: boolean;
    reference: boolean;
    refTargetId: string;
    refTargetName: string;
    physicalName: string;
}

function stringProp(node: MapNode, key: string): string {
    const value = node.props[key];
    return typeof value === "string" ? value : "";
}

function compareNodes(left: MapNode, right: MapNode): number {
    if (left.order !== right.order) {
        return left.order - right.order;
    }
    return left.name.localeCompare(right.name, "zh-Hans-CN");
}

function searchText(node: MapNode): Array<{ field: MapTreeMatchField; text: string }> {
    const route = stringProp(node, "route");
    return [
        { field: "name", text: node.name },
        { field: "code", text: node.meta.code },
        { field: "route", text: route },
        { field: "type", text: `${MAP_NODE_TYPE_LABELS[node.type]} ${node.type}` },
        { field: "status", text: `${mapStatusLabel(node.meta.status)} ${node.meta.status}` },
        { field: "description", text: node.meta.description },
    ];
}

function buildMatch(node: MapNode, needle: string): MapTreeMatch | null {
    if (!needle) {
        return null;
    }
    for (const item of searchText(node)) {
        const index = item.text.toLowerCase().indexOf(needle);
        if (index < 0) {
            continue;
        }
        return { field: item.field, start: index, end: index + needle.length };
    }
    return null;
}

function hasAncestorType(index: MapIndex, nodeId: string, type: MapNodeType): boolean {
    const seen = new Set<string>();
    let current = index.byId.get(nodeId);
    while (current?.parentId && !seen.has(current.id)) {
        seen.add(current.id);
        const parent = index.byId.get(current.parentId);
        if (!parent) {
            return false;
        }
        if (parent.type === type) {
            return true;
        }
        current = parent;
    }
    return false;
}

function collectDescendantSets(index: MapIndex): {
    withUi: Set<string>;
    withEntry: Set<string>;
    uiWithEntry: Set<string>;
} {
    const memo = new Map<string, { ui: boolean; entry: boolean }>();
    const visiting = new Set<string>();
    const referencedUi = new Set<string>();
    for (const node of index.byId.values()) {
        if (node.type !== "uiRef" || !hasAncestorType(index, node.id, "entryModel")) {
            continue;
        }
        const targetId = node.props.instanceId;
        const target = typeof targetId === "string" ? index.byId.get(targetId) : undefined;
        if (target?.type === "ui") {
            referencedUi.add(target.id);
        }
    }
    const entryRef = (node: MapNode): boolean => node.type === "uiRef" && hasAncestorType(index, node.id, "entryModel");
    const visit = (nodeId: string): { ui: boolean; entry: boolean } => {
        const cached = memo.get(nodeId);
        if (cached) {
            return cached;
        }
        if (visiting.has(nodeId)) {
            return { ui: false, entry: false };
        }
        visiting.add(nodeId);
        const node = index.byId.get(nodeId);
        let ui = node?.type === "ui" || node?.type === "uiRef";
        let entry = Boolean(node && entryRef(node)) || Boolean(node?.type === "ui" && referencedUi.has(node.id));
        for (const child of index.childrenByParent.get(nodeId) ?? []) {
            const nested = visit(child.id);
            ui = ui || nested.ui;
            entry = entry || nested.entry;
        }
        visiting.delete(nodeId);
        const result = { ui, entry };
        memo.set(nodeId, result);
        return result;
    };

    const withUi = new Set<string>();
    const withEntry = new Set<string>();
    for (const nodeId of index.byId.keys()) {
        const result = visit(nodeId);
        if (result.ui) {
            withUi.add(nodeId);
        }
        if (result.entry) {
            withEntry.add(nodeId);
        }
    }
    // 功能菜单里模块引用与界面引用是同级兄弟；模块继承所在菜单的界面状态。
    for (const node of index.byId.values()) {
        if (node.type !== "functionModuleRef" || !node.parentId) {
            continue;
        }
        const siblings = index.childrenByParent.get(node.parentId) ?? [];
        if (siblings.some((sibling) => sibling.type === "uiRef")) {
            withUi.add(node.id);
        }
    }
    return { withUi, withEntry, uiWithEntry: referencedUi };
}

function matchesFilter(
    node: MapNode,
    match: MapTreeMatch | null,
    filter: MapTreeFilter,
    metrics: { linkCount: number; hasUi: boolean; hasEntry: boolean; isIssue: boolean },
): boolean {
    if (filter.query.trim() && !match) {
        return false;
    }
    if (filter.types.length > 0 && !filter.types.includes(node.type)) {
        return false;
    }
    if (filter.statuses.length > 0 && !filter.statuses.includes(node.meta.status)) {
        return false;
    }
    if (filter.hasUi && !metrics.hasUi) {
        return false;
    }
    if (filter.hasEntry && !metrics.hasEntry) {
        return false;
    }
    if (filter.hasLink && metrics.linkCount === 0) {
        return false;
    }
    if (filter.onlyIssues && !metrics.isIssue) {
        return false;
    }
    return true;
}

function collectStats(
    document: MapDocument,
    index: MapIndex,
    validation: MapValidationReport | undefined,
    linkCounts: Map<string, number>,
): MapTreeStats {
    const nodes = Object.values(document.nodes);
    const byType: Partial<Record<MapNodeType, number>> = {};
    const byStatus: Record<string, number> = {};
    for (const node of nodes) {
        byType[node.type] = (byType[node.type] ?? 0) + 1;
        byStatus[node.meta.status] = (byStatus[node.meta.status] ?? 0) + 1;
    }

    const entryRefs = nodes.filter((node) => node.type === "uiRef" && hasAncestorType(index, node.id, "entryModel"));
    const uiWithEntry = new Set<string>();
    for (const ref of entryRefs) {
        const targetId = stringProp(ref, "instanceId");
        if (index.byId.get(targetId)?.type === "ui") {
            uiWithEntry.add(targetId);
        }
    }

    const moduleRefs = nodes.filter((node) => node.type === "functionModuleRef");
    let moduleRefsWithUi = 0;
    for (const ref of moduleRefs) {
        const siblings = ref.parentId ? (index.childrenByParent.get(ref.parentId) ?? []) : [];
        if (siblings.some((sibling) => sibling.type === "uiRef")) {
            moduleRefsWithUi += 1;
        }
    }

    const isolatedIds: string[] = [];
    for (const node of nodes) {
        if (
            node.id === document.rootId ||
            node.fixed ||
            node.type === "column" ||
            node.type === "index" ||
            node.type === "project" ||
            node.type === "functionModel" ||
            node.type === "entryModel" ||
            node.type === "dbModel" ||
            node.type === "instanceModel" ||
            isMapRefType(node.type) ||
            isFunctionPointContentType(node.type) ||
            isUiContentType(node.type)
        ) {
            continue;
        }
        const children = index.childrenByParent.get(node.id) ?? [];
        if (children.length > 0 || (linkCounts.get(node.id) ?? 0) > 0) {
            continue;
        }
        // 被入口引用的界面实例不算孤立。
        if (node.type === "ui" && uiWithEntry.has(node.id)) {
            continue;
        }
        isolatedIds.push(node.id);
    }

    const tables = nodes.filter((node) => node.type === "table");
    return {
        totalNodes: nodes.length,
        totalLinks: Object.keys(document.links).length,
        byType,
        byStatus,
        moduleRefs: moduleRefs.length,
        moduleRefsWithUi,
        uiInstances: byType.ui ?? 0,
        uiWithEntry: nodes.filter((node) => node.type === "ui" && uiWithEntry.has(node.id)).length,
        entryRefs: entryRefs.length,
        tables: tables.length,
        tablesWithLink: tables.filter((node) => (linkCounts.get(node.id) ?? 0) > 0).length,
        isolatedIds,
        errorCount: validation?.errors.length ?? 0,
        warningCount: validation?.warnings.length ?? 0,
    };
}

export interface BuildMapTreeOptions {
    /** 详情页签根节点：只保留该节点及其后代，并把它当作树根。 */
    scopeNodeId?: string | null;
    /** 主视图截断功能模块、用户界面与数据表的内部节点。 */
    collapseDetails?: boolean;
}

function isInsideDetailRoot(index: MapIndex, node: MapNode): boolean {
    if (
        isFunctionPointManagedType(node.type) ||
        isUiManagedType(node.type) ||
        node.type === "column" ||
        node.type === "index"
    ) {
        return true;
    }
    const seen = new Set<string>([node.id]);
    let parentId = node.parentId;
    while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = index.byId.get(parentId);
        if (!parent) {
            return false;
        }
        if (isMapDetailRootType(parent.type)) {
            return true;
        }
        parentId = parent.parentId;
    }
    return false;
}

function collectSubtreeIds(index: MapIndex, rootId: string): Set<string> {
    const ids = new Set<string>();
    const queue = [rootId];
    while (queue.length > 0) {
        const id = queue.shift();
        if (!id || ids.has(id)) {
            continue;
        }
        if (!index.byId.has(id)) {
            continue;
        }
        ids.add(id);
        for (const child of index.childrenByParent.get(id) ?? []) {
            queue.push(child.id);
        }
    }
    return ids;
}

/**
 * 把总图投影成树面板数据。树与画布共用同一套视图/泳道规则：
 * - 总览从根节点开始，包含三个固定分支及未归类节点；
 * - 分支视图只显示对应固定分支及其后代；
 * - 搜索/过滤命中节点时保留祖先，并返回需要自动展开的 id；
 * - 详情页签只显示以指定节点为根的子树。
 */
export function buildMapTree(
    document: MapDocument,
    view: MapViewId = "overview",
    validation?: MapValidationReport,
    filter: MapTreeFilter = EMPTY_MAP_TREE_FILTER,
    options: BuildMapTreeOptions = {},
): MapTreeResult {
    const index = buildMapIndex(document);
    const rootId = document.rootId;
    const scopeNode = options.scopeNodeId ? index.byId.get(options.scopeNodeId) : undefined;
    const scopedIds = scopeNode ? collectSubtreeIds(index, scopeNode.id) : null;
    const collapseDetails = options.collapseDetails === true && !scopeNode;
    const linkCounts = new Map<string, number>();
    for (const link of Object.values(document.links)) {
        linkCounts.set(link.from, (linkCounts.get(link.from) ?? 0) + 1);
        linkCounts.set(link.to, (linkCounts.get(link.to) ?? 0) + 1);
    }
    const descendantSets = collectDescendantSets(index);
    const errorIds = new Set((validation?.errors ?? []).map((issue) => issue.nodeId).filter(Boolean));
    const warningIds = new Set((validation?.warnings ?? []).map((issue) => issue.nodeId).filter(Boolean));
    const needle = filter.query.trim().toLowerCase();
    const active = hasActiveMapTreeFilter(filter);

    // 先按视图筛选出基础节点，避免在分支视图里访问其它分支。
    const base = new Map<string, TreeBuildNode>();
    const depthCache = new Map<string, number>();
    const computeDepth = (node: MapNode): number => {
        const cached = depthCache.get(node.id);
        if (cached !== undefined) {
            return cached;
        }
        if (!node.parentId) {
            depthCache.set(node.id, 0);
            return 0;
        }
        const parent = index.byId.get(node.parentId);
        const depth = parent ? Math.min(1000, computeDepth(parent) + 1) : 0;
        depthCache.set(node.id, depth);
        return depth;
    };
    for (const node of Object.values(document.nodes)) {
        const lane = resolveMapLane(index, node);
        const isRoot = scopeNode ? node.id === scopeNode.id : node.id === rootId || node.type === "project";
        if (scopedIds) {
            if (!scopedIds.has(node.id)) {
                continue;
            }
        } else {
            if (!isMapNodeVisibleInView(view, lane, isRoot)) {
                continue;
            }
            if (collapseDetails && isInsideDetailRoot(index, node)) {
                continue;
            }
        }
        const match = buildMatch(node, needle);
        const refTarget =
            isMapRefType(node.type) &&
            mapRefTargetType(node.type) === document.nodes[stringProp(node, "instanceId")]?.type
                ? document.nodes[stringProp(node, "instanceId")]
                : undefined;
        const physicalName =
            node.type === "table"
                ? stringProp(node, "physicalName")
                : node.type === "column"
                  ? stringProp(node, "name")
                  : "";
        base.set(node.id, {
            node,
            lane,
            depth: computeDepth(node),
            children: [],
            match,
            matched: false,
            linkCount: linkCounts.get(node.id) ?? 0,
            hasError: errorIds.has(node.id),
            hasWarning: warningIds.has(node.id),
            reference: isMapRefType(node.type),
            refTargetId: refTarget?.id ?? "",
            refTargetName: refTarget?.name ?? "",
            physicalName,
        });
    }

    // 命中判定。
    for (const item of base.values()) {
        const node = item.node;
        item.matched = matchesFilter(node, item.match, filter, {
            linkCount: item.linkCount,
            hasUi: descendantSets.withUi.has(node.id),
            hasEntry: descendantSets.withEntry.has(node.id),
            isIssue: item.hasError || item.hasWarning,
        });
    }

    // 有过滤条件时，保留命中节点及其祖先；没有过滤时保留全部基础节点。
    const included = new Set<string>();
    if (!active) {
        for (const id of base.keys()) {
            included.add(id);
        }
    } else {
        const includeWithAncestors = (nodeId: string): void => {
            let current = base.get(nodeId);
            const seen = new Set<string>();
            while (current && !seen.has(current.node.id)) {
                included.add(current.node.id);
                seen.add(current.node.id);
                current = current.node.parentId ? base.get(current.node.parentId) : undefined;
            }
        };
        for (const item of base.values()) {
            if (item.matched) {
                includeWithAncestors(item.node.id);
            }
        }
    }

    // 建立父子关系；父节点不在当前视图时，节点作为额外根节点出现。
    const roots: TreeBuildNode[] = [];
    for (const item of base.values()) {
        if (!included.has(item.node.id)) {
            continue;
        }
        const parent = item.node.parentId ? base.get(item.node.parentId) : undefined;
        if (parent && included.has(parent.node.id) && parent.node.id !== item.node.id) {
            parent.children.push(item);
        } else {
            roots.push(item);
        }
    }
    const sortTree = (items: TreeBuildNode[]): void => {
        items.sort((left, right) => compareNodes(left.node, right.node));
        for (const item of items) {
            sortTree(item.children);
        }
    };
    sortTree(roots);

    const expandIds = new Set<string>();
    if (active) {
        for (const item of base.values()) {
            if (!item.matched) {
                continue;
            }
            let parentId = item.node.parentId;
            const seen = new Set<string>();
            while (parentId && !seen.has(parentId)) {
                seen.add(parentId);
                if (included.has(parentId)) {
                    expandIds.add(parentId);
                }
                parentId = base.get(parentId)?.node.parentId ?? null;
            }
        }
    }

    const toView = (item: TreeBuildNode, siblingIndex: number): MapTreeNodeView => ({
        id: item.node.id,
        type: item.node.type,
        name: item.node.name,
        parentId: item.node.parentId,
        code: item.refTargetId
            ? (document.nodes[item.refTargetId]?.meta.code ?? item.node.meta.code)
            : item.node.meta.code,
        route:
            item.node.type === "uiRef"
                ? stringProp(document.nodes[item.refTargetId] ?? item.node, "route")
                : stringProp(item.node, "route"),
        status: item.node.meta.status,
        description: item.node.meta.description,
        fixed: item.node.fixed,
        lane: item.lane,
        depth: item.depth,
        siblingIndex,
        childCount: (index.childrenByParent.get(item.node.id) ?? []).length,
        linkCount: item.linkCount,
        hasError: item.hasError,
        hasWarning: item.hasWarning,
        reference: item.reference,
        refTargetId: item.refTargetId,
        refTargetName: item.refTargetName,
        physicalName: item.physicalName,
        matches: item.match ? [item.match] : [],
        children: item.children.map((child, childIndex) => toView(child, childIndex + 1)),
    });

    return {
        view,
        roots: roots.map((root, rootIndex) => toView(root, rootIndex + 1)),
        stats: collectStats(document, index, validation, linkCounts),
        visibleIds: [...included],
        matchedIds: [...base.values()].filter((item) => item.matched).map((item) => item.node.id),
        expandIds: [...expandIds],
    };
}

/** 节点详情路径中的父级名称，用于检查器与状态栏。 */
export function mapNodePathNames(document: MapDocument, nodeId: string): string[] {
    const index = buildMapIndex(document);
    const names: string[] = [];
    let current = index.byId.get(nodeId);
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        names.unshift(current.name);
        current = current.parentId ? index.byId.get(current.parentId) : undefined;
    }
    return names;
}

/** 选中节点所在祖先链（不含自身），用于树自动展开。 */
export function mapNodeAncestorIds(document: MapDocument, nodeId: string): string[] {
    const index = buildMapIndex(document);
    const ids: string[] = [];
    const seen = new Set<string>();
    let current = index.byId.get(nodeId);
    while (current?.parentId && !seen.has(current.parentId)) {
        seen.add(current.parentId);
        ids.unshift(current.parentId);
        current = index.byId.get(current.parentId);
    }
    return ids;
}

/** 节点所在视图；实例节点归入其编辑图，未归类节点只在总览可见。 */
export function mapViewForNode(document: MapDocument, nodeId: string): MapViewId {
    const index = buildMapIndex(document);
    const node = index.byId.get(nodeId);
    if (!node) {
        return "overview";
    }
    const lane = resolveMapLane(index, node);
    if (lane === "function" || lane === "entry" || lane === "table") {
        return lane;
    }
    if (lane === "instance") {
        let current: MapNode | undefined = node;
        const seen = new Set<string>();
        while (current && !seen.has(current.id)) {
            seen.add(current.id);
            if (current.parentId === MAP_INSTANCE_BRANCH_ID) {
                if (current.type === "functionModule") {
                    return "function";
                }
                if (current.type === "ui") {
                    return "entry";
                }
                return "overview";
            }
            current = current.parentId ? index.byId.get(current.parentId) : undefined;
        }
    }
    return "overview";
}

/** 同父级名称查重（忽略大小写与首尾空格）；引用节点允许重名，不参与冲突。 */
export function findMapSiblingNameConflict(
    document: MapDocument,
    parentId: string | null,
    name: string,
    excludeId?: string,
): MapNode | null {
    const key = normalizeNodeName(name);
    if (!key) {
        return null;
    }
    for (const node of Object.values(document.nodes)) {
        if (node.id === excludeId || node.parentId !== parentId || isMapRefType(node.type)) {
            continue;
        }
        if (normalizeNodeName(node.name) === key) {
            return node;
        }
    }
    return null;
}

/** 建议名称：`订单` 冲突时依次尝试 `订单 2`、`订单 3`。 */
export function suggestMapNodeName(
    document: MapDocument,
    parentId: string | null,
    name: string,
    excludeId?: string,
): string {
    const base = name.trim() || "未命名";
    for (let index = 2; index < 1000; index += 1) {
        const candidate = `${base} ${index}`;
        if (!findMapSiblingNameConflict(document, parentId, candidate, excludeId)) {
            return candidate;
        }
    }
    return `${base} ${Date.now()}`;
}

/** 全局 UI 路由查重；返回冲突的 UI 节点。 */
export function findMapRouteConflict(document: MapDocument, route: string, excludeId?: string): MapNode | null {
    const key = route.trim();
    if (!key) {
        return null;
    }
    for (const node of Object.values(document.nodes)) {
        if (node.id === excludeId || node.type !== "ui") {
            continue;
        }
        if (stringProp(node, "route").trim() === key) {
            return node;
        }
    }
    return null;
}

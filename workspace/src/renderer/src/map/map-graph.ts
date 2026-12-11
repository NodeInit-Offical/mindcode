import { type MapIndex, buildMapIndex } from "../../../design/indexes";
import { isBodyTextType, isFunctionPointManagedType, isMapRefType, mapRefTargetType } from "../../../design/rules";
import { MAP_FIXED_BRANCHES } from "../../../design/types";
import type {
    MapDocument,
    MapLink,
    MapLinkType,
    MapNode,
    MapNodeMeta,
    MapNodeType,
    MapValidationReport,
} from "../../../design/types";
import { isUiManagedType } from "../../../design/ui-structure";
import type { MapViewPreference } from "../../../shared/ipc";

export { type MapNodeTone, mapNodeTone } from "../../../design/node-tone";

/** 总图画布使用的四种视图（04 §6.2）。 */
export type MapViewId = MapViewPreference;

export interface MapViewDefinition {
    id: MapViewId;
    label: string;
    hint: string;
}

export const MAP_VIEWS: readonly MapViewDefinition[] = [
    { id: "overview", label: "总览", hint: "项目树、三个可见分支与实例库" },
    { id: "function", label: "功能", hint: "功能菜单、模块引用与界面引用" },
    { id: "entry", label: "入口", hint: "入口分组与界面引用" },
    { id: "table", label: "库表", hint: "数据库连接与数据表" },
] as const;

export type MapLaneId = "function" | "entry" | "table" | "instance" | "unassigned";

export interface MapLaneDefinition {
    id: MapLaneId;
    label: string;
    shortLabel: string;
    branchType: Extract<MapNodeType, "functionModel" | "entryModel" | "dbModel" | "instanceModel"> | null;
    color: string;
    order: number;
}

export const MAP_LANES: readonly MapLaneDefinition[] = [
    {
        id: "function",
        label: "功能模型",
        shortLabel: "功能",
        branchType: "functionModel",
        color: "var(--mc-lane-function)",
        order: 0,
    },
    {
        id: "entry",
        label: "入口模型",
        shortLabel: "入口",
        branchType: "entryModel",
        color: "var(--mc-lane-entry)",
        order: 1,
    },
    {
        id: "table",
        label: "库表模型",
        shortLabel: "库表",
        branchType: "dbModel",
        color: "var(--mc-lane-table)",
        order: 2,
    },
    {
        id: "instance",
        label: "设计实例",
        shortLabel: "实例",
        branchType: "instanceModel",
        color: "var(--mc-lane-instance)",
        order: 3,
    },
    {
        id: "unassigned",
        label: "未归类",
        shortLabel: "未归类",
        branchType: null,
        color: "var(--mc-faint)",
        order: 4,
    },
] as const;

export const MAP_NODE_TYPE_LABELS: Record<MapNodeType, string> = {
    project: "项目",
    functionModel: "功能模型",
    functionGroup: "功能菜单",
    functionModule: "功能模块",
    functionModuleRef: "模块引用",
    functionPoint: "功能点",
    functionBrief: "简述",
    acceptanceCriteria: "验收标准",
    functionPointText: "文本",
    processingLogic: "处理逻辑",
    processingInput: "输入参数",
    processingOutput: "返回参数",
    processingStep: "处理步骤",
    functionPointRef: "功能点引用",
    ui: "用户界面",
    uiRef: "界面引用",
    uiParams: "参数变量",
    uiInputParam: "输入参数",
    uiOutputParam: "返回参数",
    uiVariable: "界面变量",
    uiRules: "界面规则",
    uiEvents: "界面事件",
    uiMethod: "界面方法",
    uiLayout: "页面结构",
    uiText: "文本",
    entryModel: "入口模型",
    entryGroup: "入口分组",
    instanceModel: "设计实例",
    dbModel: "库表模型",
    database: "数据库连接",
    table: "数据表",
    column: "字段",
    index: "索引",
};

export const MAP_LINK_TYPE_LABELS: Record<MapLinkType, string> = {
    navigates: "跳转",
    reads: "读取",
    writes: "写入",
    crud: "增删改查",
    fk: "外键",
};

/** 双击后可在独立页签中以自身为根展开的节点类型。 */
export function isMapDetailRootType(
    type: MapNodeType,
): type is Extract<MapNodeType, "functionModule" | "ui" | "table"> {
    return type === "functionModule" || type === "ui" || type === "table";
}

/**
 * 总图主视图只展开到功能模块、用户界面与数据表；其余节点类型属于详情页签内容。
 * 同时处理异常数据里挂在模块/UI/表下的非标准子节点。
 */
const DETAIL_DESCENDANT_TYPES: ReadonlySet<MapNodeType> = new Set<MapNodeType>(["functionPoint", "column", "index"]);

function isInsideDetailRoot(index: MapIndex, node: MapNode): boolean {
    if (isFunctionPointManagedType(node.type) || isUiManagedType(node.type) || DETAIL_DESCENDANT_TYPES.has(node.type)) {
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
        const node = index.byId.get(id);
        if (!node) {
            continue;
        }
        ids.add(id);
        for (const child of index.childrenByParent.get(id) ?? []) {
            queue.push(child.id);
        }
    }
    return ids;
}

export const MAP_NODE_WIDTH = 212;
export const MAP_NODE_HEIGHT = 60;
export const MAP_LANE_GAP = 124;
export const MAP_LAYOUT_OFFSET_X = 56;
export const MAP_LANE_LABEL_HEIGHT = 38;
export const MAP_ROOT_LANE_OFFSET = 150;

export interface MapNodeSize {
    width: number;
    height: number;
}

function textPixelWidth(value: string): number {
    let width = 0;
    for (const char of value) {
        width += (char.codePointAt(0) ?? 0) > 0xff ? 13 : 7;
    }
    return width;
}

/** 树形布局与导出共用的节点尺寸；宽度随名称自适应，文本正文按行增高。 */
export function estimateMapNodeSize(
    node: Pick<MapGraphNode, "type" | "displayName" | "siblingIndex" | "isRoot" | "fixed">,
): MapNodeSize {
    const isText = isBodyTextType(node.type);
    const isBrief = node.type === "functionBrief";
    const badge = !node.isRoot && node.siblingIndex > 0 && !isText && !isBrief ? 20 : 0;
    const minWidth = node.isRoot ? 128 : isText ? 40 : 72;
    const lines = node.displayName.split(/\r?\n/);
    const widestLine = lines.reduce((width, line) => Math.max(width, textPixelWidth(line)), 0);
    const width = Math.min(260, Math.max(minWidth, (isText ? 10 : 22) + badge + widestLine));
    const baseHeight = node.isRoot ? 36 : isText ? 24 : isBrief ? 32 : node.fixed ? 30 : 28;
    if (!isText && !isBrief) {
        return { width, height: baseHeight };
    }
    // 名称有长度上限，按可用宽度估算自动换行后的行数，避免多行正文被节点高度裁掉。
    const contentWidth = Math.max(1, width - (isText ? 6 : 22));
    const rows = lines.reduce((count, line) => count + Math.max(1, Math.ceil(textPixelWidth(line) / contentWidth)), 0);
    const contentHeight = (isText ? 6 : 10) + rows * 13.2;
    return { width, height: Math.max(baseHeight, Math.ceil(contentHeight)) };
}

export interface MapGraphLane {
    id: MapLaneId;
    label: string;
    shortLabel: string;
    color: string;
    /** 固定分支节点 id；未归类或分支缺失时为 null。 */
    branchId: string | null;
    /** 不含固定分支自身的内容节点数。 */
    contentCount: number;
    /** 泳道内可见节点总数（含固定分支）。 */
    visibleCount: number;
}

export interface MapGraphNode {
    id: string;
    type: MapNodeType;
    name: string;
    /** 画布显示名；引用节点直接显示目标实例名称。 */
    displayName: string;
    parentId: string | null;
    lane: MapLaneId | null;
    order: number;
    /** 同级序号（1 起始）；根节点为 0。 */
    siblingIndex: number;
    fixed: boolean;
    depth: number;
    childCount: number;
    linkCount: number;
    code: string;
    description: string;
    status: string;
    meta: MapNodeMeta;
    hasError: boolean;
    hasWarning: boolean;
    isRoot: boolean;
    /** 引用节点指向的实例 id；非引用节点为空。 */
    refTargetId?: string;
    /** 引用节点目标实例的类型。 */
    refTargetType?: MapNodeType;
}

export type MapGraphEdgeKind = "hierarchy" | "link";

export interface MapGraphEdge {
    id: string;
    source: string;
    target: string;
    kind: MapGraphEdgeKind;
    label?: string;
    linkType?: MapLinkType;
}

export interface MapGraphStats {
    totalNodes: number;
    totalLinks: number;
    visibleNodes: number;
    visibleLinks: number;
    hierarchyEdges: number;
    linkEdges: number;
    errorCount: number;
    warningCount: number;
}

export interface MapGraph {
    view: MapViewId;
    nodes: MapGraphNode[];
    edges: MapGraphEdge[];
    lanes: MapGraphLane[];
    root: MapGraphNode | null;
    stats: MapGraphStats;
}

const BRANCH_LANE_BY_TYPE: Partial<Record<MapNodeType, MapLaneId>> = {
    functionModel: "function",
    entryModel: "entry",
    dbModel: "table",
    instanceModel: "instance",
};

function laneOrder(lane: MapLaneId | null): number {
    if (lane === null) {
        return -1;
    }
    return MAP_LANES.find((item) => item.id === lane)?.order ?? 99;
}

export function resolveMapLane(index: MapIndex, node: MapNode): MapLaneId | null {
    if (node.type === "project") {
        return null;
    }
    const direct = BRANCH_LANE_BY_TYPE[node.type];
    if (direct) {
        return direct;
    }
    const seen = new Set<string>([node.id]);
    let current = node;
    for (let guard = 0; guard < 1000; guard += 1) {
        if (!current.parentId) {
            return "unassigned";
        }
        const parent = index.byId.get(current.parentId);
        if (!parent) {
            return "unassigned";
        }
        const lane = BRANCH_LANE_BY_TYPE[parent.type];
        if (lane) {
            return lane;
        }
        if (seen.has(parent.id)) {
            return "unassigned";
        }
        seen.add(parent.id);
        current = parent;
    }
    return "unassigned";
}

function depthOf(index: MapIndex, nodeId: string, cache: Map<string, number>): number {
    const cached = cache.get(nodeId);
    if (cached !== undefined) {
        return cached;
    }
    const node = index.byId.get(nodeId);
    if (!node || !node.parentId) {
        cache.set(nodeId, 0);
        return 0;
    }
    const depth = depthOf(index, node.parentId, cache) + 1;
    cache.set(nodeId, Math.min(depth, 1000));
    return Math.min(depth, 1000);
}

function visibleLaneIds(view: MapViewId): Set<MapLaneId> {
    if (view === "overview") {
        return new Set(MAP_LANES.map((lane) => lane.id));
    }
    return new Set<MapLaneId>([view]);
}

export function isMapNodeVisibleInView(view: MapViewId, lane: MapLaneId | null, isRoot: boolean): boolean {
    if (isRoot) {
        return true;
    }
    if (view === "overview") {
        return true;
    }
    if (lane === null) {
        return false;
    }
    return visibleLaneIds(view).has(lane);
}
function mapLinkCounts(links: MapLink[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const link of links) {
        counts.set(link.from, (counts.get(link.from) ?? 0) + 1);
        counts.set(link.to, (counts.get(link.to) ?? 0) + 1);
    }
    return counts;
}

function buildSiblingIndices(index: MapIndex): Map<string, number> {
    const result = new Map<string, number>();
    for (const children of index.childrenByParent.values()) {
        const sorted = [...children].sort((left, right) => {
            if (left.order !== right.order) {
                return left.order - right.order;
            }
            return left.id.localeCompare(right.id);
        });
        sorted.forEach((node, position) => result.set(node.id, position + 1));
    }
    return result;
}

function referenceTargetOf(index: MapIndex, node: MapNode): MapNode | undefined {
    if (!isMapRefType(node.type)) {
        return undefined;
    }
    const targetId = node.props.instanceId;
    const target = typeof targetId === "string" ? index.byId.get(targetId) : undefined;
    return target && target.type === mapRefTargetType(node.type) ? target : undefined;
}

/** 引用节点指向的目标实例；目标缺失或类型不符时返回 null。 */
export function mapRefTargetNode(document: MapDocument, node: MapNode): MapNode | null {
    if (!isMapRefType(node.type)) {
        return null;
    }
    const targetId = node.props.instanceId;
    const target = typeof targetId === "string" ? document.nodes[targetId] : undefined;
    return target && target.type === mapRefTargetType(node.type) ? target : null;
}

function graphDisplayName(index: MapIndex, node: MapNode): string {
    if (node.type === "functionBrief") {
        return node.meta.description.trim() || node.name;
    }
    if (isMapRefType(node.type)) {
        const target = referenceTargetOf(index, node);
        return target ? target.name : node.name;
    }
    return node.name;
}

/** 引用节点显示目标实例的 CODE，方便跨图定位。 */
function graphCode(index: MapIndex, node: MapNode): string {
    if (!isMapRefType(node.type)) {
        return node.meta.code;
    }
    const target = referenceTargetOf(index, node);
    return target?.meta.code ?? node.meta.code;
}

function nodeIssues(validation?: MapValidationReport): { errors: Set<string>; warnings: Set<string> } {
    const errors = new Set<string>();
    const warnings = new Set<string>();
    for (const issue of validation?.errors ?? []) {
        if (issue.nodeId) {
            errors.add(issue.nodeId);
        }
    }
    for (const issue of validation?.warnings ?? []) {
        if (issue.nodeId) {
            warnings.add(issue.nodeId);
        }
    }
    return { errors, warnings };
}

function buildLane(lane: MapLaneDefinition, graphNodes: readonly MapGraphNode[]): MapGraphLane {
    const branchId = lane.branchType
        ? (MAP_FIXED_BRANCHES.find((branch) => branch.type === lane.branchType)?.id ?? null)
        : null;
    const laneNodes = graphNodes.filter((node) => node.lane === lane.id);
    const contentCount = laneNodes.filter((node) => !node.fixed && node.id !== branchId).length;
    return {
        id: lane.id,
        label: lane.label,
        shortLabel: lane.shortLabel,
        color: lane.color,
        branchId,
        contentCount,
        visibleCount: laneNodes.length,
    };
}

export interface BuildMapGraphOptions {
    /** 默认 false：普通浏览与导出不绘制跨模型链接。 */
    includeLinks?: boolean;
    /**
     * 详情页签根节点：只渲染该节点及其后代，并把它当作画布根。
     * 未指定时按视图/项目根渲染。
     */
    scopeNodeId?: string | null;
    /**
     * 主视图截断功能模块、用户界面与数据表内部：只显示到这三类节点。
     * 导出与详情页签不传该选项。
     */
    collapseDetails?: boolean;
}

/**
 * 把领域文档投影成画布图数据：只做纯函数转换，不依赖 React。
 * 所有视图都保留项目根；总览显示完整树，分支视图只保留对应固定分支及其后代。
 * 传入 `scopeNodeId` 时改为详情子树，传入 `collapseDetails` 时总图只到模块/界面/表。
 */
export function buildMapGraph(
    document: MapDocument,
    view: MapViewId = "overview",
    validation?: MapValidationReport,
    options: BuildMapGraphOptions = {},
): MapGraph {
    const index = buildMapIndex(document);
    const allNodes = Object.values(document.nodes);
    const linkCounts = mapLinkCounts(Object.values(document.links));
    const issues = nodeIssues(validation);
    const depthCache = new Map<string, number>();
    const siblingIndices = buildSiblingIndices(index);
    const rootId = document.rootId;
    const scopeNode = options.scopeNodeId ? index.byId.get(options.scopeNodeId) : undefined;
    const scopedIds = scopeNode ? collectSubtreeIds(index, scopeNode.id) : null;
    const collapseDetails = options.collapseDetails === true && !scopeNode;
    const visibleIds = new Set<string>();
    const graphNodes: MapGraphNode[] = [];

    for (const node of allNodes) {
        const lane = resolveMapLane(index, node);
        const isRoot = scopeNode ? node.id === scopeNode.id : node.id === rootId;
        if (scopedIds) {
            if (!scopedIds.has(node.id)) {
                continue;
            }
        } else {
            if (!isMapNodeVisibleInView(view, lane, isRoot)) {
                continue;
            }
            // 实例库是隐藏的固定分支：总图画布不展示，只在结构树与详情页签中浏览。
            if (!scopeNode && view === "overview" && lane === "instance") {
                continue;
            }
            if (collapseDetails && isInsideDetailRoot(index, node)) {
                continue;
            }
        }
        const refTarget = referenceTargetOf(index, node);
        visibleIds.add(node.id);
        graphNodes.push({
            id: node.id,
            type: node.type,
            name: node.name,
            displayName: graphDisplayName(index, node),
            parentId: node.parentId,
            lane: isRoot ? null : lane,
            order: node.order,
            siblingIndex: isRoot ? 0 : (siblingIndices.get(node.id) ?? 0),
            fixed: node.fixed,
            depth: depthOf(index, node.id, depthCache),
            childCount: (index.childrenByParent.get(node.id) ?? []).length,
            linkCount: linkCounts.get(node.id) ?? 0,
            code: graphCode(index, node),
            description: node.meta.description,
            status: node.meta.status,
            meta: node.meta,
            hasError: issues.errors.has(node.id),
            hasWarning: issues.warnings.has(node.id),
            isRoot,
            ...(refTarget ? { refTargetId: refTarget.id, refTargetType: refTarget.type } : {}),
        });
    }

    graphNodes.sort((left, right) => {
        const laneDelta = laneOrder(left.lane) - laneOrder(right.lane);
        if (laneDelta !== 0) {
            return laneDelta;
        }
        if (left.depth !== right.depth) {
            return left.depth - right.depth;
        }
        if (left.order !== right.order) {
            return left.order - right.order;
        }
        return left.name.localeCompare(right.name, "zh-Hans-CN");
    });

    const edges: MapGraphEdge[] = [];
    for (const node of graphNodes) {
        if (!node.parentId || !visibleIds.has(node.parentId)) {
            continue;
        }
        edges.push({
            id: `h:${node.parentId}:${node.id}`,
            source: node.parentId,
            target: node.id,
            kind: "hierarchy",
        });
    }
    if (options.includeLinks === true) {
        for (const link of Object.values(document.links)) {
            if (!visibleIds.has(link.from) || !visibleIds.has(link.to)) {
                continue;
            }
            edges.push({
                id: link.id,
                source: link.from,
                target: link.to,
                kind: "link",
                label: MAP_LINK_TYPE_LABELS[link.type],
                linkType: link.type,
            });
        }
    }

    const visibleLanes = visibleLaneIds(view);
    if (!scopeNode && view === "overview") {
        visibleLanes.delete("instance");
    }
    const lanes: MapGraphLane[] = [];
    for (const lane of MAP_LANES) {
        if (!visibleLanes.has(lane.id)) {
            continue;
        }
        if (lane.id === "unassigned" && graphNodes.every((node) => node.lane !== "unassigned")) {
            continue;
        }
        lanes.push(buildLane(lane, graphNodes));
    }

    const stats: MapGraphStats = {
        totalNodes: allNodes.length,
        totalLinks: Object.keys(document.links).length,
        visibleNodes: graphNodes.length,
        visibleLinks: edges.filter((edge) => edge.kind === "link").length,
        hierarchyEdges: edges.filter((edge) => edge.kind === "hierarchy").length,
        linkEdges: edges.filter((edge) => edge.kind === "link").length,
        errorCount: validation?.errors.length ?? 0,
        warningCount: validation?.warnings.length ?? 0,
    };

    return {
        view,
        nodes: graphNodes,
        edges,
        lanes,
        root: graphNodes.find((node) => node.isRoot) ?? null,
        stats,
    };
}

/** 返回节点所在的泳道；用于拖动与检查器定位。 */
export function mapNodeLane(document: MapDocument, nodeId: string): MapLaneId | null {
    const index = buildMapIndex(document);
    const node = index.byId.get(nodeId);
    return node ? resolveMapLane(index, node) : null;
}

/**
 * 找到节点所属的详情页签根（功能模块/用户界面/数据表）。
 * 节点自身就是详情根时返回自身；不属于任何详情子树时返回 null。
 */
export function mapDetailRootForNode(document: MapDocument, nodeId: string): string | null {
    const index = buildMapIndex(document);
    const seen = new Set<string>();
    let current = index.byId.get(nodeId);
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        if (isMapDetailRootType(current.type)) {
            return current.id;
        }
        current = current.parentId ? index.byId.get(current.parentId) : undefined;
    }
    return null;
}

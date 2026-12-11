import { normalizeNodeName } from "./rules";
import type { MapDocument, MapNode, MapNodeType } from "./types";

/**
 * 总图一致性审查（T5-03）。
 *
 * 只做只读分析，不修改总图，也不替代 `validateMapDocument`：
 * - 校验器关注 schema、引用完整性与硬性规则；
 * - 审查器关注“设计是否闭环”，输出可解释、可定位的问题清单。
 */

export type MapReviewCategory = "module-unreferenced" | "ui-unreferenced" | "table-unused" | "name-duplicate";

export type MapReviewSeverity = "warning" | "info";

export interface MapReviewIssue {
    /** 稳定 id，便于报告跳转与回归对比；同一 revision 内可重复生成。 */
    id: string;
    category: MapReviewCategory;
    severity: MapReviewSeverity;
    title: string;
    message: string;
    /** 点击定位时的首选节点。 */
    primaryNodeId: string;
    /** 相关问题涉及的节点，按总图顺序排列。 */
    nodeIds: string[];
    /** 可读证据，例如名称、路由、链接类型。 */
    evidence: string;
    suggestion: string;
}

export interface MapReviewCounts {
    total: number;
    byCategory: Record<MapReviewCategory, number>;
    bySeverity: Record<MapReviewSeverity, number>;
}

export interface MapReviewReport {
    revision: number;
    /** 没有问题时为 true；有问题不表示总图不可用，只是存在待确认项。 */
    ok: boolean;
    issues: MapReviewIssue[];
    counts: MapReviewCounts;
    summary: string;
}

export const MAP_REVIEW_CATEGORY_LABELS: Record<MapReviewCategory, string> = {
    "module-unreferenced": "未引用模块",
    "ui-unreferenced": "未引用界面",
    "table-unused": "未使用表",
    "name-duplicate": "命名重复",
};

export const MAP_REVIEW_CATEGORY_HINTS: Record<MapReviewCategory, string> = {
    "module-unreferenced": "功能模块实例没有被功能图中的模块引用使用（仍然保留，可随时引用）",
    "ui-unreferenced": "界面实例没有被入口图或功能图中的界面引用使用（仍然保留，可随时引用）",
    "table-unused": "数据表没有被 reads / writes / crud 链接使用",
    "name-duplicate": "同一类型下存在完全相同的名称",
};

export const MAP_REVIEW_CATEGORY_ORDER: readonly MapReviewCategory[] = [
    "module-unreferenced",
    "ui-unreferenced",
    "table-unused",
    "name-duplicate",
];

const DUPLICATE_TYPES: readonly MapNodeType[] = [
    "functionGroup",
    "functionModule",
    "ui",
    "entryGroup",
    "database",
    "table",
];

function stringProp(node: MapNode, key: string): string {
    const value = node.props[key];
    return typeof value === "string" ? value.trim() : "";
}

function compareNodes(left: MapNode, right: MapNode): number {
    if (left.order !== right.order) {
        return left.order - right.order;
    }
    return left.id.localeCompare(right.id);
}

function sortedNodes(document: MapDocument): MapNode[] {
    return Object.values(document.nodes).sort(compareNodes);
}

function nodeLabel(node: MapNode): string {
    const type =
        node.type === "functionModule"
            ? "功能模块"
            : node.type === "ui"
              ? "界面"
              : node.type === "table"
                ? "数据表"
                : node.type === "entryGroup"
                  ? "入口分组"
                  : "节点";
    return `${type}「${node.name}」`;
}

function evidenceForNodes(nodes: readonly MapNode[]): string {
    return nodes
        .map((node) => {
            const route = stringProp(node, "route");
            const physicalName = stringProp(node, "physicalName");
            const instanceId = stringProp(node, "instanceId");
            const extra = [
                route ? `route=${route}` : "",
                physicalName ? `physicalName=${physicalName}` : "",
                instanceId ? `instanceId=${instanceId}` : "",
            ]
                .filter(Boolean)
                .join("，");
            return `${node.id}（${node.type}${extra ? `，${extra}` : ""}）`;
        })
        .join("；");
}

function issueId(category: MapReviewCategory, nodeIds: readonly string[]): string {
    return `${category}:${[...nodeIds].sort().join(",")}`;
}

function pushIssue(
    issues: MapReviewIssue[],
    issue: Omit<MapReviewIssue, "id" | "nodeIds"> & { nodeIds: readonly string[] },
): void {
    const nodeIds = [...issue.nodeIds].sort();
    issues.push({
        ...issue,
        id: issueId(issue.category, nodeIds),
        nodeIds,
    });
}

/** 收集所有引用节点指向的实例 id；引用只认 props.instanceId。 */
function collectReferencedInstances(document: MapDocument): Set<string> {
    const referenced = new Set<string>();
    for (const node of Object.values(document.nodes)) {
        if (node.type !== "functionModuleRef" && node.type !== "uiRef" && node.type !== "functionPointRef") {
            continue;
        }
        const instanceId = stringProp(node, "instanceId");
        if (instanceId) {
            referenced.add(instanceId);
        }
    }
    return referenced;
}

function collectUsedTables(document: MapDocument): Set<string> {
    const used = new Set<string>();
    for (const link of Object.values(document.links)) {
        if (link.type === "reads" || link.type === "writes" || link.type === "crud") {
            used.add(link.to);
        }
    }
    return used;
}

function collectDuplicateIssues(document: MapDocument, issues: MapReviewIssue[]): void {
    const groups = new Map<string, MapNode[]>();

    for (const node of sortedNodes(document)) {
        if (node.fixed || node.type === "column" || node.type === "index" || !DUPLICATE_TYPES.includes(node.type)) {
            continue;
        }
        const key = `${node.type}|${normalizeNodeName(node.name)}`;
        const list = groups.get(key);
        if (list) {
            list.push(node);
        } else {
            groups.set(key, [node]);
        }
    }

    for (const nodes of groups.values()) {
        if (nodes.length < 2) {
            continue;
        }
        const names = nodes.map((node) => nodeLabel(node)).join("、");
        const primary = nodes[0];
        if (!primary) {
            continue;
        }
        pushIssue(issues, {
            category: "name-duplicate",
            severity: "info",
            title: `「${primary.name}」存在重复命名`,
            message: `同一类型下有 ${nodes.length} 个节点使用相同名称：${names}。`,
            primaryNodeId: primary.id,
            nodeIds: nodes.map((node) => node.id),
            evidence: evidenceForNodes(nodes),
            suggestion: "合并重复节点，或按模块、端或用途重命名，避免引用时无法区分。",
        });
    }
}

/**
 * 分析总图的一致性。纯函数、无 I/O，渲染进程和主进程工具共用。
 */
export function buildMapReview(document: MapDocument): MapReviewReport {
    const issues: MapReviewIssue[] = [];
    const referencedInstances = collectReferencedInstances(document);
    const usedTables = collectUsedTables(document);
    const nodes = sortedNodes(document);

    for (const node of nodes) {
        if (node.type === "functionModule" && !referencedInstances.has(node.id)) {
            pushIssue(issues, {
                category: "module-unreferenced",
                severity: "info",
                title: `${nodeLabel(node)}未被引用`,
                message: "该功能模块实例没有被功能图中的模块引用使用，暂时处于未挂载状态。",
                primaryNodeId: node.id,
                nodeIds: [node.id],
                evidence: evidenceForNodes([node]),
                suggestion: "在功能图中添加模块引用，或保留实例供后续界面事件与处理步骤引用。",
            });
        }

        if (node.type === "ui" && !referencedInstances.has(node.id)) {
            const route = stringProp(node, "route");
            pushIssue(issues, {
                category: "ui-unreferenced",
                severity: "info",
                title: `${nodeLabel(node)}未被引用`,
                message: "没有入口图或功能图中的界面引用指向该界面，暂时处于未挂载状态。",
                primaryNodeId: node.id,
                nodeIds: [node.id],
                evidence: evidenceForNodes([node]) + (route ? "" : "；未配置 route"),
                suggestion: "在入口图或功能图中添加界面引用，或保留实例供后续引用。",
            });
        }

        if (node.type === "table" && !usedTables.has(node.id)) {
            pushIssue(issues, {
                category: "table-unused",
                severity: "warning",
                title: `${nodeLabel(node)}未被使用`,
                message: "没有 reads / writes / crud 链接指向该数据表。",
                primaryNodeId: node.id,
                nodeIds: [node.id],
                evidence: evidenceForNodes([node]),
                suggestion: "从界面或功能模块创建读取、写入或增删改查链接，或删除未使用的表。",
            });
        }
    }

    collectDuplicateIssues(document, issues);

    const byCategory: Record<MapReviewCategory, number> = {
        "module-unreferenced": 0,
        "ui-unreferenced": 0,
        "table-unused": 0,
        "name-duplicate": 0,
    };
    const bySeverity: Record<MapReviewSeverity, number> = { warning: 0, info: 0 };
    for (const issue of issues) {
        byCategory[issue.category] += 1;
        bySeverity[issue.severity] += 1;
    }

    issues.sort((left, right) => {
        const categoryOrder =
            MAP_REVIEW_CATEGORY_ORDER.indexOf(left.category) - MAP_REVIEW_CATEGORY_ORDER.indexOf(right.category);
        if (categoryOrder !== 0) {
            return categoryOrder;
        }
        const leftNode = document.nodes[left.primaryNodeId];
        const rightNode = document.nodes[right.primaryNodeId];
        if (leftNode && rightNode) {
            const byOrder = compareNodes(leftNode, rightNode);
            if (byOrder !== 0) {
                return byOrder;
            }
        }
        return left.id.localeCompare(right.id);
    });

    const counts: MapReviewCounts = {
        total: issues.length,
        byCategory,
        bySeverity,
    };

    const summary =
        issues.length === 0
            ? "未发现一致性问题"
            : `一致性审查发现 ${issues.length} 个问题：未引用模块 ${byCategory["module-unreferenced"]}、未引用界面 ${byCategory["ui-unreferenced"]}、未使用表 ${byCategory["table-unused"]}、命名重复 ${byCategory["name-duplicate"]}`;

    return {
        revision: document.revision,
        ok: issues.length === 0,
        issues,
        counts,
        summary,
    };
}

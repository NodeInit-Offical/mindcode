import { estimateTokens } from "../core/agent/tokens";
import { buildMapIndex, childrenOf } from "./indexes";
import {
    MAP_FIXED_BRANCHES,
    type MapDocument,
    type MapNode,
    type MapNodeType,
    type MapValidationReport,
} from "./types";

/**
 * 总图分层摘要（03 §14.3，T5-01）。
 *
 * L0：统计与 revision，目标 ≤200 token；
 * L1：三个固定分支的一级/二级大纲，目标 ≤800 token；
 * L2：聚焦节点子树（深度 ≤3），目标 ≤1500 token；
 * L3（单节点详情）按需由 `map_read` 工具提供，不放入系统提示。
 */
export const MAP_SUMMARY_TOKEN_CAPS = {
    l0: 200,
    l1: 800,
    l2: 1_500,
} as const;

const TYPE_LABELS: Record<MapNodeType, string> = {
    project: "项目",
    functionModel: "功能模型",
    functionGroup: "功能结构",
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
    ui: "界面",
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
    database: "数据库",
    table: "数据表",
    column: "字段",
    index: "索引",
};

const TYPE_ORDER: readonly MapNodeType[] = [
    "project",
    "functionModel",
    "functionGroup",
    "functionModule",
    "functionModuleRef",
    "functionPoint",
    "functionBrief",
    "acceptanceCriteria",
    "processingLogic",
    "processingInput",
    "processingOutput",
    "processingStep",
    "functionPointRef",
    "ui",
    "uiRef",
    "uiParams",
    "uiInputParam",
    "uiOutputParam",
    "uiVariable",
    "uiRules",
    "uiEvents",
    "uiMethod",
    "uiLayout",
    "uiText",
    "entryModel",
    "entryGroup",
    "instanceModel",
    "dbModel",
    "database",
    "table",
    "column",
    "index",
];

export interface MapContextSummaryOptions {
    /** 当前选中或本轮引用的节点；追加对应 L2 子树。 */
    focusNodeIds?: readonly string[];
    /** 复用已计算的校验结果，避免重复扫描；缺省时摘要不包含校验统计。 */
    validation?: Pick<MapValidationReport, "errors" | "warnings">;
}

export interface MapSummaryLayers {
    l0: string;
    l1: string;
    l2: string;
}

function limitLines(lines: readonly string[], maxTokens: number, note: string): string {
    const kept: string[] = [];
    const appendNote = (): void => {
        while (kept.length > 0 && estimateTokens([...kept, note].join("\n")) > maxTokens) {
            kept.pop();
        }
        if (kept.length > 0) {
            kept.push(note);
        }
    };
    for (const line of lines) {
        const candidate = [...kept, line].join("\n");
        if (estimateTokens(candidate) > maxTokens) {
            appendNote();
            break;
        }
        kept.push(line);
    }
    return kept.length > 0 ? kept.join("\n") : note;
}

function childCountText(children: readonly MapNode[]): string {
    return children.length > 0 ? `（子 ${children.length}）` : "";
}

function buildL0(document: MapDocument, options: MapContextSummaryOptions): string {
    const counts = new Map<MapNodeType, number>();
    for (const node of Object.values(document.nodes)) {
        counts.set(node.type, (counts.get(node.type) ?? 0) + 1);
    }
    const typeText = TYPE_ORDER.filter((type) => (counts.get(type) ?? 0) > 0)
        .map((type) => `${TYPE_LABELS[type]} ${counts.get(type)}`)
        .join(" / ");
    const lines = [
        `总图 revision ${document.revision} · 节点 ${Object.keys(document.nodes).length} · 链接 ${Object.keys(document.links).length}`,
        ...(typeText ? [`类型：${typeText}`] : []),
        ...(options.validation
            ? [`校验：${options.validation.errors.length} 错误 / ${options.validation.warnings.length} 警告`]
            : []),
    ];
    return limitLines(lines, MAP_SUMMARY_TOKEN_CAPS.l0, "…（L0 统计已截断）");
}

function buildL1(document: MapDocument): string {
    const index = buildMapIndex(document);
    const lines: string[] = [];
    for (const branch of MAP_FIXED_BRANCHES) {
        const branchNode = document.nodes[branch.id];
        if (!branchNode) {
            continue;
        }
        const level1 = childrenOf(index, branch.id);
        lines.push(`### ${branchNode.name}${childCountText(level1)}`);
        for (const first of level1) {
            const level2 = childrenOf(index, first.id);
            lines.push(`- ${first.name}${childCountText(level2)}`);
            for (const second of level2) {
                const level3 = childrenOf(index, second.id);
                lines.push(`  - ${second.name}${childCountText(level3)}`);
            }
        }
    }
    return limitLines(lines, MAP_SUMMARY_TOKEN_CAPS.l1, "…（L1 大纲已按预算截断，可用 map_read 查看细节）");
}

function subtreeLines(document: MapDocument, focus: MapNode, maxDepth: number): string[] {
    const index = buildMapIndex(document);
    const lines: string[] = [];
    const walk = (node: MapNode, depth: number, indent: string): void => {
        const children = childrenOf(index, node.id);
        lines.push(`${indent}- ${node.name}${childCountText(children)}`);
        if (depth >= maxDepth) {
            return;
        }
        for (const child of children) {
            walk(child, depth + 1, `${indent}  `);
        }
    };
    walk(focus, 0, "");
    return lines;
}

function buildL2(document: MapDocument, options: MapContextSummaryOptions): string {
    const focusIds = [...new Set(options.focusNodeIds ?? [])];
    if (focusIds.length === 0) {
        return "";
    }
    const index = buildMapIndex(document);
    const lines: string[] = [];
    for (const id of focusIds) {
        const focus = index.byId.get(id);
        if (!focus) {
            continue;
        }
        const path: string[] = [];
        let current: MapNode | undefined = focus;
        let guard = 0;
        while (current && guard < 1000) {
            path.unshift(current.name);
            current = current.parentId ? index.byId.get(current.parentId) : undefined;
            guard += 1;
        }
        if (lines.length > 0) {
            lines.push("");
        }
        lines.push(
            `### 聚焦：${focus.name}（${focus.id} · ${TYPE_LABELS[focus.type]}）`,
            `路径：${path.join(" / ")}`,
            ...subtreeLines(document, focus, 3),
        );
    }
    if (lines.length === 0) {
        return "";
    }
    return limitLines(lines, MAP_SUMMARY_TOKEN_CAPS.l2, "…（L2 子树已按预算截断）");
}

export function buildMapSummaryLayers(document: MapDocument, options: MapContextSummaryOptions = {}): MapSummaryLayers {
    return {
        l0: buildL0(document, options),
        l1: buildL1(document),
        l2: buildL2(document, options),
    };
}

/**
 * 默认给 L0+L1；存在聚焦节点时追加 L2。
 * 不把全部节点名塞进系统提示，细节交给 `map_read`。
 */
export function buildMapContextSummary(document: MapDocument, options: MapContextSummaryOptions = {}): string {
    const layers = buildMapSummaryLayers(document, options);
    return [layers.l0, layers.l1, layers.l2].filter((part) => part.trim().length > 0).join("\n\n");
}

import { buildMapIndex, childrenOf } from "../indexes";
import { isBodyTextType } from "../rules";
import { MAP_VISIBLE_BRANCHES, type MapDocument, type MapLink, type MapNode } from "../types";

const TYPE_LABELS: Record<MapNode["type"], string> = {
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

function escapeLabel(value: string): string {
    return value.replaceAll("\\", "\\\\").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function nodeLabel(node: MapNode): string {
    if (node.type === "functionBrief") {
        return `${escapeLabel(node.meta.description.trim() || "待填写")}\\n简述`;
    }
    if (isBodyTextType(node.type)) {
        return escapeLabel(node.name);
    }
    const type = TYPE_LABELS[node.type] ?? node.type;
    return `${escapeLabel(node.name)}\\n${escapeLabel(type)}`;
}

function linkArrow(link: MapLink): string {
    return `-->|${link.type}|`;
}

/** Mermaid 默认浅色画布：与导出 PNG 的浅色主题保持一致。 */
const TONE_CLASS_DEFS = [
    {
        type: "functionModule",
        className: "mcFunctionModule",
        style: "fill:#fff3bf,stroke:#d97706,stroke-width:1px,color:#4a2f00",
    },
    {
        type: "functionPoint",
        className: "mcFunctionPoint",
        style: "fill:#ffffff,stroke:#eab308,stroke-width:1px,color:#422006",
    },
    {
        type: "functionBrief",
        className: "mcFunctionBrief",
        style: "fill:#ffffff,stroke:#eab308,stroke-width:1px,color:#422006",
    },
    {
        type: "functionPointText",
        className: "mcFunctionPointText",
        style: "fill:transparent,stroke:transparent,stroke-width:0px,color:#111827",
    },
    {
        type: "functionPointText",
        className: "mcFunctionPointText",
        style: "fill:transparent,stroke:transparent,stroke-width:0px,color:#111827",
    },
    {
        type: "ui",
        className: "mcUi",
        style: "fill:#dcfce7,stroke:#16a34a,stroke-width:1px,color:#052e16",
    },
] as const;

/** Mermaid flowchart：三分支子树 + 跨模型链接。 */
export function exportMapMermaid(document: MapDocument): string {
    const index = buildMapIndex(document);
    const lines: string[] = ["flowchart TD"];
    const emitted = new Set<string>();

    const emitNode = (node: MapNode): void => {
        if (emitted.has(node.id)) {
            return;
        }
        emitted.add(node.id);
        lines.push(`  ${node.id}["${nodeLabel(node)}"]`);
    };

    const walk = (node: MapNode): void => {
        emitNode(node);
        for (const child of childrenOf(index, node.id)) {
            emitNode(child);
            lines.push(`  ${node.id} --> ${child.id}`);
            walk(child);
        }
    };

    const root = document.nodes[document.rootId];
    if (root) {
        emitNode(root);
        for (const branch of MAP_VISIBLE_BRANCHES) {
            const branchNode = document.nodes[branch.id];
            if (!branchNode) {
                continue;
            }
            lines.push(`  ${root.id} --> ${branchNode.id}`);
            walk(branchNode);
        }
    }
    for (const link of Object.values(document.links)) {
        if (emitted.has(link.from) && emitted.has(link.to)) {
            lines.push(`  ${link.from} ${linkArrow(link)} ${link.to}`);
        }
    }
    const declaredClasses = new Set<string>();
    for (const def of TONE_CLASS_DEFS) {
        if (declaredClasses.has(def.className)) {
            continue;
        }
        declaredClasses.add(def.className);
        lines.push(`  classDef ${def.className} ${def.style};`);
    }
    const classMembers = new Map<string, string[]>();
    for (const def of TONE_CLASS_DEFS) {
        const ids = Object.values(document.nodes)
            .filter((node) => node.type === def.type)
            .map((node) => node.id);
        if (ids.length > 0) {
            const existing = classMembers.get(def.className) ?? [];
            classMembers.set(def.className, [...existing, ...ids]);
        }
    }
    for (const [className, ids] of classMembers) {
        lines.push(`  class ${ids.join(",")} ${className};`);
    }
    lines.push("  classDef fixed fill:#e8f1ff,stroke:#2f6fed,stroke-width:2px;");
    const fixedIds = Object.values(document.nodes)
        .filter((node) => node.fixed)
        .map((node) => node.id);
    if (fixedIds.length > 0) {
        lines.push(`  class ${fixedIds.join(",")} fixed;`);
    }
    return `${lines.join("\n")}\n`;
}

import { buildMapIndex, childrenOf } from "../indexes";
import { MAP_VISIBLE_BRANCHES, type MapDocument, type MapLink, type MapNode, type MapValidationIssue } from "../types";

export interface MapMarkdownOptions {
    warnings?: readonly MapValidationIssue[];
    /** 生成时间，默认当前时间；测试可注入固定值。 */
    generatedAt?: string;
}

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

function nodeSuffix(node: MapNode): string {
    const parts: string[] = [];
    if (typeof node.props.route === "string" && node.props.route.trim()) {
        parts.push(`\`${node.props.route.trim()}\``);
    }
    if (typeof node.props.physicalName === "string" && node.props.physicalName.trim()) {
        parts.push(`\`${node.props.physicalName.trim()}\``);
    }
    if (typeof node.props.code === "string" && node.props.code.trim()) {
        parts.push(`\`${node.props.code.trim()}\``);
    }
    if (node.meta.code) {
        parts.push(`〔${node.meta.code}〕`);
    }
    if (node.meta.version) {
        parts.push(`v${node.meta.version}`);
    }
    return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

function nodeLabel(node: MapNode): string {
    if (node.type === "functionBrief") {
        return `**${node.meta.description.trim() || "待填写"}**（简述）${nodeSuffix(node)}`;
    }
    return `**${node.name}**（${TYPE_LABELS[node.type] ?? node.type}）${nodeSuffix(node)}`;
}

function linkLabel(link: MapLink, document: MapDocument): string {
    const from = document.nodes[link.from]?.name ?? link.from;
    const to = document.nodes[link.to]?.name ?? link.to;
    return `- ${link.type}：${from} → ${to}`;
}

/** 评审用 Markdown 大纲：三分支层级 + 链接 + 可选警告。 */
export function exportMapMarkdown(document: MapDocument, options: MapMarkdownOptions = {}): string {
    const index = buildMapIndex(document);
    const generatedAt = options.generatedAt ?? new Date().toISOString();
    const root = document.nodes[document.rootId];
    const lines: string[] = [];
    lines.push(`# ${root?.name ?? "软件地图"}`);
    lines.push("");
    lines.push(`- 总图版本：rev ${document.revision}`);
    lines.push(`- 节点：${Object.keys(document.nodes).length} · 链接：${Object.keys(document.links).length}`);
    lines.push(`- 生成时间：${generatedAt}`);
    lines.push("");

    const walk = (node: MapNode, depth: number): void => {
        walked.add(node.id);
        lines.push(`${"  ".repeat(depth)}- ${nodeLabel(node)}`);
        for (const child of childrenOf(index, node.id)) {
            walk(child, depth + 1);
        }
    };

    const walked = new Set<string>([document.rootId]);
    for (const branch of MAP_VISIBLE_BRANCHES) {
        const branchNode = document.nodes[branch.id];
        if (!branchNode) {
            continue;
        }
        walked.add(branchNode.id);
        lines.push(`## ${branchNode.name}`);
        lines.push("");
        for (const child of childrenOf(index, branchNode.id)) {
            walk(child, 0);
        }
        if (childrenOf(index, branchNode.id).length === 0) {
            lines.push("（空）");
        }
        lines.push("");
    }

    lines.push("## 链接");
    lines.push("");
    const links = Object.values(document.links).filter((link) => walked.has(link.from) && walked.has(link.to));
    if (links.length === 0) {
        lines.push("（无）");
    } else {
        for (const link of links) {
            lines.push(linkLabel(link, document));
        }
    }
    lines.push("");

    const warnings = options.warnings ?? [];
    if (warnings.length > 0) {
        lines.push("## 校验警告");
        lines.push("");
        for (const warning of warnings) {
            lines.push(`- ${warning.rule}：${warning.message}（${warning.path}）`);
        }
        lines.push("");
    }
    return lines.join("\n");
}

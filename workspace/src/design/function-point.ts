import type { MapDocument, MapNode, MapNodeType } from "./types";

/**
 * 功能点固定结构（02 §4.3）：
 *
 * - 功能点
 *   - 简述
 *   - 验收标准
 *     - 验收标准项（一行一条，可继续新增）
 *   - 处理逻辑
 *     - 输入参数
 *     - 返回参数
 *     - 处理步骤
 *
 * 固定结构节点的名称由系统锁定，内容写入 `meta.description`；
 * 验收标准项与通用文本节点的名称就是正文。
 */
export type FunctionPointSectionType = "functionBrief" | "acceptanceCriteria" | "processingLogic";
export type FunctionPointLogicType = "processingInput" | "processingOutput" | "processingStep";
export type FunctionPointTextType = "functionPointText";
export type FunctionPointPlaceholderType =
    | "acceptanceCriteria"
    | "processingLogic"
    | "processingInput"
    | "processingOutput"
    | "processingStep";

export interface FunctionPointSectionSpec {
    type: FunctionPointSectionType;
    name: string;
}

export interface FunctionPointLogicSpec {
    type: FunctionPointLogicType;
    name: string;
}

export const FUNCTION_POINT_SECTIONS: readonly FunctionPointSectionSpec[] = [
    { type: "functionBrief", name: "简述" },
    { type: "acceptanceCriteria", name: "验收标准" },
    { type: "processingLogic", name: "处理逻辑" },
] as const;

export const FUNCTION_POINT_LOGIC_SECTIONS: readonly FunctionPointLogicSpec[] = [
    { type: "processingInput", name: "输入参数" },
    { type: "processingOutput", name: "返回参数" },
    { type: "processingStep", name: "处理步骤" },
] as const;

/** 固定名称；验收标准项与功能点自身不在此表。 */
export const FUNCTION_POINT_FIXED_NAMES: Partial<Record<MapNodeType, string>> = {
    functionBrief: "简述",
    acceptanceCriteria: "验收标准",
    processingLogic: "处理逻辑",
    processingInput: "输入参数",
    processingOutput: "返回参数",
    processingStep: "处理步骤",
};

export function functionPointFixedName(type: MapNodeType): string | null {
    return FUNCTION_POINT_FIXED_NAMES[type] ?? null;
}

export function isFunctionPointSectionType(type: MapNodeType): type is FunctionPointSectionType {
    return FUNCTION_POINT_SECTIONS.some((section) => section.type === type);
}

export function isFunctionPointLogicType(type: MapNodeType): type is FunctionPointLogicType {
    return FUNCTION_POINT_LOGIC_SECTIONS.some((section) => section.type === type);
}

/** 验收标准/输入/返回/步骤四类文本容器。 */
export function isFunctionPointTextContainerType(type: MapNodeType): boolean {
    return (
        type === "acceptanceCriteria" ||
        type === "processingInput" ||
        type === "processingOutput" ||
        type === "processingStep"
    );
}

/**
 * 系统固定占位节点：只有固定名称，不承载可编辑属性。
 * 简述不在其中；简述正文仍然可编辑。
 */
export function isFunctionPointPlaceholderType(type: MapNodeType): type is FunctionPointPlaceholderType {
    return type === "processingLogic" || isFunctionPointTextContainerType(type);
}

/** 正文放在名称里、画布上以无边框纯文本呈现的子节点。 */
export function isFunctionPointTextType(type: MapNodeType): type is FunctionPointTextType {
    return type === "functionPointText";
}

/** 验收标准与输入/返回/步骤下的正文节点，按同级顺序返回。 */
export function listFunctionPointTexts(document: MapDocument, parentId: string): MapNode[] {
    return Object.values(document.nodes)
        .filter((node) => node.parentId === parentId && isFunctionPointTextType(node.type))
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

/** 固定结构节点当前可展示的正文；优先使用文本子节点，兼容旧版描述。 */
export function functionPointSectionContent(document: MapDocument, node: MapNode): string {
    if (isFunctionPointTextType(node.type)) {
        return node.name;
    }
    if (node.type === "acceptanceCriteria") {
        return listFunctionPointTexts(document, node.id)
            .map((item) => item.name)
            .join("\n");
    }
    if (node.type === "processingInput" || node.type === "processingOutput" || node.type === "processingStep") {
        const texts = listFunctionPointTexts(document, node.id)
            .map((item) => item.name)
            .filter(Boolean);
        return texts.length > 0 ? texts.join("\n") : node.meta.description;
    }
    return node.meta.description;
}

export function functionPointSectionHasContent(document: MapDocument, node: MapNode): boolean {
    if (node.type === "acceptanceCriteria") {
        return listFunctionPointTexts(document, node.id).length > 0;
    }
    return functionPointSectionContent(document, node).trim().length > 0;
}

/** 按类型读取节点内容；文本节点用名称承载正文。 */
export function functionPointNodeContent(node: MapNode): string {
    if (isFunctionPointTextType(node.type)) {
        return node.name;
    }
    return node.meta.description;
}

/** 处理逻辑的内容按行拆分，供详情视图逐行展示。 */
export function splitFunctionPointLines(value: string): string[] {
    return value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
}

export function childrenOfFunctionPointNode(document: MapDocument, parentId: string, type: MapNodeType): MapNode[] {
    return Object.values(document.nodes)
        .filter((node) => node.parentId === parentId && node.type === type)
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

export function firstChildOfType(document: MapDocument, parentId: string, type: MapNodeType): MapNode | null {
    return childrenOfFunctionPointNode(document, parentId, type)[0] ?? null;
}

/** 功能模块下的功能点，按同级顺序返回。 */
export function listFunctionPoints(document: MapDocument, moduleId: string): MapNode[] {
    return childrenOfFunctionPointNode(document, moduleId, "functionPoint");
}

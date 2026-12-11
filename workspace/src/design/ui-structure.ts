import type { MapDocument, MapNode, MapNodeType } from "./types";

/**
 * 用户界面固定结构：
 *
 * - 用户界面
 *   - 参数变量（固定默认）
 *     - 输入参数（固定默认，可继续新增文本子节点）
 *     - 返回参数（固定默认，默认带一个文本子节点）
 *     - 界面变量（固定默认，可继续新增文本子节点）
 *   - 界面规则（固定默认，页面布局）
 *     - 页面结构（用户自行新增，可嵌套）
 *       - 文本（页面结构下的具体字段/按钮/表头）
 *   - 界面事件（固定默认，承载前端界面的方法）
 *     - 界面方法（用户自行新增，结构同功能点：简述/验收标准/处理逻辑）
 *
 * 固定结构节点的名称由系统锁定；输入参数、返回参数、界面变量下的正文写在文本节点名称里。
 * 界面方法自身可命名，方法内部复用功能点固定结构（输入参数/返回参数/处理步骤）；
 * 页面结构与文本是用户可自由命名的内容节点。
 */
export type UiFixedType = "uiParams" | "uiInputParam" | "uiOutputParam" | "uiVariable" | "uiRules" | "uiEvents";
export type UiTextContainerType = "uiInputParam" | "uiOutputParam" | "uiVariable";
export type UiTextType = "uiText";
export type UiMethodType = "uiMethod";

export interface UiStructureSpec {
    type: MapNodeType;
    name: string;
    children?: readonly UiStructureSpec[];
}

export const UI_PARAM_SECTIONS: readonly UiStructureSpec[] = [
    { type: "uiInputParam", name: "输入参数" },
    {
        type: "uiOutputParam",
        name: "返回参数",
        children: [{ type: "uiText", name: "新文本" }],
    },
    { type: "uiVariable", name: "界面变量" },
] as const;

export const UI_EVENTS_SECTION: UiStructureSpec = { type: "uiEvents", name: "界面事件" };

export const UI_STRUCTURE_TEMPLATE: readonly UiStructureSpec[] = [
    {
        type: "uiParams",
        name: "参数变量",
        children: UI_PARAM_SECTIONS,
    },
    { type: "uiRules", name: "界面规则" },
    UI_EVENTS_SECTION,
] as const;

/** 固定名称；页面结构、界面方法与文本不在此表。 */
export const UI_FIXED_NAMES: Partial<Record<MapNodeType, string>> = {
    uiParams: "参数变量",
    uiInputParam: "输入参数",
    uiOutputParam: "返回参数",
    uiVariable: "界面变量",
    uiRules: "界面规则",
    uiEvents: "界面事件",
};

export function uiFixedName(type: MapNodeType): string | null {
    return UI_FIXED_NAMES[type] ?? null;
}

export function isUiFixedNodeType(type: MapNodeType): type is UiFixedType {
    return uiFixedName(type) !== null;
}

/** 输入参数、返回参数、界面变量三类文本容器。 */
export function isUiTextContainerType(type: MapNodeType): type is UiTextContainerType {
    return type === "uiInputParam" || type === "uiOutputParam" || type === "uiVariable";
}

/** 正文放在名称里、画布上以无边框纯文本呈现的子节点。 */
export function isUiTextType(type: MapNodeType): type is UiTextType {
    return type === "uiText";
}

/** 用户界面固定结构及其内容节点；不包含用户界面自身。 */
export function isUiContentType(type: MapNodeType): boolean {
    return isUiFixedNodeType(type) || type === "uiLayout" || isUiTextType(type);
}

/** 界面方法本身可命名、移动与删除，但类型由系统管理。 */
export function isUiMethodType(type: MapNodeType): type is UiMethodType {
    return type === "uiMethod";
}

/** 用户界面固定结构、页面结构、文本与界面方法；不包含用户界面自身。 */
export function isUiManagedType(type: MapNodeType): boolean {
    return isUiContentType(type) || isUiMethodType(type);
}

/** 输入参数、返回参数、界面变量下的文本条目，按同级顺序返回。 */
export function listUiTexts(document: MapDocument, parentId: string): MapNode[] {
    return Object.values(document.nodes)
        .filter((node) => node.parentId === parentId && isUiTextType(node.type))
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

/** 界面规则下的页面结构，按同级顺序返回。 */
export function listUiLayouts(document: MapDocument, parentId: string): MapNode[] {
    return Object.values(document.nodes)
        .filter((node) => node.parentId === parentId && node.type === "uiLayout")
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

/** 界面事件下的界面方法，按同级顺序返回。 */
export function listUiMethods(document: MapDocument, eventsId: string): MapNode[] {
    return Object.values(document.nodes)
        .filter((node) => node.parentId === eventsId && isUiMethodType(node.type))
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

/** 结构容器当前可展示的正文；优先使用文本子节点，兼容旧版描述。 */
export function uiTextContainerContent(document: MapDocument, node: MapNode): string {
    if (isUiTextType(node.type)) {
        return node.name;
    }
    if (isUiTextContainerType(node.type)) {
        const texts = listUiTexts(document, node.id)
            .map((item) => item.name)
            .filter(Boolean);
        return texts.length > 0 ? texts.join("\n") : node.meta.description;
    }
    return node.meta.description;
}

export function uiTextContainerHasContent(document: MapDocument, node: MapNode): boolean {
    return uiTextContainerContent(document, node).trim().length > 0;
}

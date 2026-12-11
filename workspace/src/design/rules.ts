import type { MapInstanceRootType, MapLinkType, MapNodeType, MapRefNodeType } from "./types";
import { isUiContentType, isUiFixedNodeType, isUiTextType } from "./ui-structure";

/** 02 §4.3 允许的子节点类型；预发布阶段以新层级为唯一合法结构。 */
export const ALLOWED_CHILD_TYPES: Record<MapNodeType, readonly MapNodeType[]> = {
    project: ["functionModel", "entryModel", "dbModel", "instanceModel"],
    instanceModel: ["functionModule", "ui"],
    functionModel: ["functionGroup"],
    functionGroup: ["functionGroup", "functionModuleRef", "uiRef"],
    functionModuleRef: [],
    functionModule: ["functionPoint"],
    functionPoint: ["functionBrief", "acceptanceCriteria", "processingLogic"],
    functionBrief: [],
    acceptanceCriteria: ["functionPointText"],
    functionPointText: [],
    processingLogic: ["processingInput", "processingOutput", "processingStep"],
    processingInput: ["functionPointText"],
    processingOutput: ["functionPointText"],
    processingStep: ["functionPointText", "functionPointRef"],
    functionPointRef: [],
    ui: ["uiParams", "uiRules", "uiEvents"],
    uiRef: [],
    uiParams: ["uiInputParam", "uiOutputParam", "uiVariable"],
    uiInputParam: ["uiText"],
    uiOutputParam: ["uiText"],
    uiVariable: ["uiText"],
    uiEvents: ["uiMethod", "functionPointRef"],
    uiMethod: ["functionBrief", "acceptanceCriteria", "processingLogic"],
    uiRules: ["uiLayout"],
    uiLayout: ["uiLayout", "uiText"],
    uiText: [],
    entryModel: ["entryGroup"],
    entryGroup: ["entryGroup", "uiRef"],
    dbModel: ["database"],
    database: ["table"],
    table: ["column", "index"],
    column: [],
    index: [],
};

/** 类型专属必填 props；`column.name` 指向字段列名而非节点显示名。 */
export const REQUIRED_NODE_PROPS: Partial<Record<MapNodeType, readonly string[]>> = {
    functionModuleRef: ["instanceId"],
    functionPointRef: ["instanceId"],
    uiRef: ["instanceId"],
    ui: ["route"],
    database: ["dbms"],
    table: ["physicalName"],
    column: ["name", "dataType"],
    index: ["name", "columns"],
};

/** 存储文件名要求 CODE 必填的节点类型。 */
export function requiresStorageCode(type: MapNodeType): boolean {
    return (
        type === "functionModule" ||
        type === "functionPoint" ||
        type === "ui" ||
        type === "database" ||
        type === "table"
    );
}

const LINK_ENDPOINTS: Record<MapLinkType, { from: readonly MapNodeType[]; to: readonly MapNodeType[] }> = {
    navigates: { from: ["uiRef"], to: ["uiRef"] },
    reads: { from: ["ui"], to: ["table"] },
    writes: { from: ["ui"], to: ["table"] },
    crud: { from: ["functionModule"], to: ["table"] },
    fk: { from: ["table"], to: ["table"] },
};

export function isChildTypeAllowed(parentType: MapNodeType, childType: MapNodeType): boolean {
    return ALLOWED_CHILD_TYPES[parentType].includes(childType);
}

export interface MapLinkEndpointRule {
    from: readonly MapNodeType[];
    to: readonly MapNodeType[];
}

export function getLinkEndpointRule(type: MapLinkType): MapLinkEndpointRule {
    return LINK_ENDPOINTS[type];
}

export function isLinkEndpointAllowed(type: MapLinkType, fromType: MapNodeType, toType: MapNodeType): boolean {
    const rule = LINK_ENDPOINTS[type];
    return rule.from.includes(fromType) && rule.to.includes(toType);
}

export function isFunctionStructureType(type: MapNodeType): boolean {
    return type === "functionGroup" || type === "functionModule" || type === "functionModuleRef";
}

/** 引用节点：只保存目标实例 id。 */
export function isMapRefType(type: MapNodeType): type is MapRefNodeType {
    return type === "functionModuleRef" || type === "uiRef" || type === "functionPointRef";
}

/** 引用节点允许指向的实例类型。 */
export function mapRefTargetType(type: MapNodeType): MapNodeType | null {
    if (type === "functionModuleRef") {
        return "functionModule";
    }
    if (type === "uiRef") {
        return "ui";
    }
    if (type === "functionPointRef") {
        return "functionPoint";
    }
    return null;
}

/** 独立实例根类型。 */
export function isInstanceRootType(type: MapNodeType): type is MapInstanceRootType {
    return type === "functionModule" || type === "ui";
}

/** 功能模块下的功能点，以及功能点固定结构中的全部节点类型。 */
export function isFunctionPointType(type: MapNodeType): boolean {
    return type === "functionPoint";
}

/** 功能点固定结构；界面方法复用同一组结构类型，名称同样由系统锁定。 */
export function isFunctionPointContentType(type: MapNodeType): boolean {
    return (
        type === "functionBrief" ||
        type === "acceptanceCriteria" ||
        type === "functionPointText" ||
        type === "processingLogic" ||
        type === "processingInput" ||
        type === "processingOutput" ||
        type === "processingStep" ||
        type === "functionPointRef"
    );
}

export function isFunctionPointManagedType(type: MapNodeType): boolean {
    return isFunctionPointType(type) || isFunctionPointContentType(type);
}

/** 功能点固定结构节点：名称由系统锁定，内容仍可编辑。 */
export function isFunctionPointFixedNodeType(type: MapNodeType): boolean {
    return (
        type === "functionBrief" ||
        type === "acceptanceCriteria" ||
        type === "processingLogic" ||
        type === "processingInput" ||
        type === "processingOutput" ||
        type === "processingStep"
    );
}

/** 功能点固定结构与用户界面固定结构节点：名称由系统锁定，内容仍可编辑。 */
export function isFixedStructureNodeType(type: MapNodeType): boolean {
    return isFunctionPointFixedNodeType(type) || isUiFixedNodeType(type);
}

/** 功能点/用户界面中由系统管理、类型不可随意修改的内容节点。 */
export function isManagedContentType(type: MapNodeType): boolean {
    return isFunctionPointContentType(type) || isUiContentType(type);
}

/** 内容写在名称里的无边框文本节点。 */
export function isBodyTextType(type: MapNodeType): boolean {
    return type === "functionPointText" || isUiTextType(type);
}

/** 同父级名称比较键：去首尾空格、忽略大小写（E-04）。 */
export function normalizeNodeName(name: string): string {
    return name.trim().toLowerCase();
}

export function normalizeText(value: string): string {
    return value.trim().toLowerCase();
}

export function normalizeRoute(value: string): string {
    return value.trim();
}

/** 字段/表名唯一性比较键；数据库通常大小写不敏感，按小写比较。 */
export function normalizePhysicalName(value: string): string {
    return value.trim().toLowerCase();
}

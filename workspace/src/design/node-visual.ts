import type { MapNodeType } from "./types";

/** 家族色：表达节点所属领域，避免与状态色混淆。 */
export type MapNodeFamily = "structure" | "module" | "point" | "ui" | "entry" | "data";

/** 形态：表达节点在结构中的位置；颜色只负责家族，形态由边框与底色区分。 */
export type MapNodeRole = "root" | "branch" | "group" | "item" | "field" | "fixed";

export interface MapNodeVisual {
    family: MapNodeFamily;
    role: MapNodeRole;
}

export const MAP_NODE_FAMILY_LABELS: Record<MapNodeFamily, string> = {
    structure: "结构",
    module: "模块",
    point: "功能点",
    ui: "界面",
    entry: "入口",
    data: "数据",
};

export const MAP_NODE_ROLE_LABELS: Record<MapNodeRole, string> = {
    root: "根节点",
    branch: "固定分支",
    group: "分组",
    item: "业务项",
    field: "字段",
    fixed: "固定结构",
};

/**
 * 节点类型的唯一视觉映射（04 §6.4）。
 *
 * 形态：
 * - root：项目根，最高层级；
 * - branch：功能/入口/库表/实例四个固定分支；
 * - group：功能菜单与入口分组，只做归类；
 * - item：可独立引用的业务项（模块、功能点、界面、入口、数据库、表、引用节点）；
 * - field：字段、索引与正文；
 * - fixed：功能点下由系统生成的固定结构。
 */
const MAP_NODE_VISUALS: Record<MapNodeType, MapNodeVisual> = {
    project: { family: "structure", role: "root" },
    functionModel: { family: "structure", role: "branch" },
    functionGroup: { family: "structure", role: "group" },
    functionModule: { family: "module", role: "item" },
    functionModuleRef: { family: "module", role: "item" },
    functionPoint: { family: "point", role: "item" },
    functionBrief: { family: "point", role: "fixed" },
    acceptanceCriteria: { family: "point", role: "fixed" },
    functionPointText: { family: "point", role: "field" },
    processingLogic: { family: "point", role: "fixed" },
    processingInput: { family: "point", role: "fixed" },
    processingOutput: { family: "point", role: "fixed" },
    processingStep: { family: "point", role: "fixed" },
    functionPointRef: { family: "point", role: "item" },
    ui: { family: "ui", role: "item" },
    uiRef: { family: "ui", role: "item" },
    uiParams: { family: "ui", role: "fixed" },
    uiInputParam: { family: "ui", role: "fixed" },
    uiOutputParam: { family: "ui", role: "fixed" },
    uiVariable: { family: "ui", role: "fixed" },
    uiRules: { family: "ui", role: "fixed" },
    uiEvents: { family: "ui", role: "fixed" },
    uiMethod: { family: "ui", role: "item" },
    uiLayout: { family: "ui", role: "group" },
    uiText: { family: "ui", role: "field" },
    entryModel: { family: "entry", role: "branch" },
    entryGroup: { family: "entry", role: "group" },
    instanceModel: { family: "structure", role: "branch" },
    dbModel: { family: "data", role: "branch" },
    database: { family: "data", role: "item" },
    table: { family: "data", role: "item" },
    column: { family: "data", role: "field" },
    index: { family: "data", role: "field" },
};

export function mapNodeVisual(type: MapNodeType): MapNodeVisual {
    return MAP_NODE_VISUALS[type];
}

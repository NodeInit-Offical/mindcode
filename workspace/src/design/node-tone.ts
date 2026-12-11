import { mapNodeVisual } from "./node-visual";
import type { MapNodeType } from "./types";

/** 跨画布、树与导出共用的节点强调色语义。 */
export type MapNodeTone = "module" | "point" | "ui" | "rules" | "events" | "method";

/**
 * 功能模块、功能点与用户界面保留独立强调色，便于在总图、分支视图和导出图中快速区分。
 * 界面规则与界面事件同属界面家族但职责不同：规则偏布局、事件偏行为，
 * 单独给色调，避免两者在界面详情里看起来完全一样。
 * 界面方法挂在界面事件下，沿用事件的暖色系但降低一档饱和度，
 * 既与父级形成归属感，又不会和事件容器本身混在一起。
 * 其他节点按家族色（结构/入口/数据）着色；具体形态由 node-visual 的角色决定。
 */
export function mapNodeTone(type: MapNodeType): MapNodeTone | null {
    if (type === "uiRules") {
        return "rules";
    }
    if (type === "uiEvents") {
        return "events";
    }
    if (type === "uiMethod") {
        return "method";
    }
    const family = mapNodeVisual(type).family;
    if (family === "module" || family === "point" || family === "ui") {
        return family;
    }
    return null;
}

import { isFunctionPointPlaceholderType } from "../../../design/function-point";
import { buildMapIndex } from "../../../design/indexes";
import { isMapRefType, mapRefTargetType } from "../../../design/rules";
import type { MapDocument, MapNode, MapNodeType, MapNodeUpdate, MapOp } from "../../../design/types";
import { isUiFixedNodeType, isUiTextType } from "../../../design/ui-structure";
import { findMapRouteConflict, findMapSiblingNameConflict, mapStatusLabel } from "./map-tree";

export interface MapNodeDraft {
    name: string;
    code: string;
    status: string;
    version: string;
    description: string;
    /** 逗号、中文逗号或换行分隔；保存时转为去重数组。 */
    tags: string;
    /** 已知属性字段已覆盖，未知属性原样保留。 */
    props: Record<string, unknown>;
}

export interface MapDraftIssue {
    /** 对应输入字段，例如 `name`、`meta.code`、`props.route`。 */
    field: string;
    message: string;
}

function stringValue(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return "";
}

function numberValue(value: unknown): string {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : stringValue(value);
}

export function parseMapTags(value: string): string[] {
    const tags = value
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
    return [...new Set(tags)];
}

export function serializeMapTags(tags: readonly string[]): string {
    return tags.join(", ");
}

export function draftFromMapNode(node: MapNode): MapNodeDraft {
    return {
        name: node.name,
        code: node.meta.code,
        status: node.meta.status,
        version: node.meta.version,
        description: node.meta.description,
        tags: serializeMapTags(node.meta.tags),
        props: { ...node.props },
    };
}

/** 文本录入允许换行/回车/制表；其余 C0 控制字符与 DEL 仍然拦截。 */
function hasControlCharacters(value: string): boolean {
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0;
        if (code === 0x7f || (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
            return true;
        }
    }
    return false;
}

function validateMeta(draft: MapNodeDraft): MapDraftIssue[] {
    const issues: MapDraftIssue[] = [];
    if (!draft.name.trim()) {
        issues.push({ field: "name", message: "名称不能为空" });
    } else if (draft.name.trim().length > 120) {
        issues.push({ field: "name", message: "名称不能超过 120 个字符" });
    } else if (hasControlCharacters(draft.name)) {
        issues.push({ field: "name", message: "名称不能包含控制字符" });
    }
    if (draft.code.trim().length > 80) {
        issues.push({ field: "meta.code", message: "编码不能超过 80 个字符" });
    }
    if (draft.status.trim().length > 40) {
        issues.push({ field: "meta.status", message: "状态不能超过 40 个字符" });
    }
    if (draft.version.trim().length > 40) {
        issues.push({ field: "meta.version", message: "版本不能超过 40 个字符" });
    }
    if (draft.description.length > 2000) {
        issues.push({ field: "meta.description", message: "说明不能超过 2000 个字符" });
    } else if (hasControlCharacters(draft.description)) {
        issues.push({ field: "meta.description", message: "说明不能包含控制字符" });
    }
    const tags = parseMapTags(draft.tags);
    if (tags.length > 20) {
        issues.push({ field: "meta.tags", message: "标签数量不能超过 20 个" });
    }
    if (tags.some((tag) => tag.length > 40)) {
        issues.push({ field: "meta.tags", message: "单个标签不能超过 40 个字符" });
    }
    return issues;
}

function propString(draft: MapNodeDraft, key: string): string {
    return stringValue(draft.props[key]).trim();
}

function propArray(draft: MapNodeDraft, key: string): string[] {
    const value = draft.props[key];
    if (Array.isArray(value)) {
        return value.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof value === "string") {
        return value
            .split(/[,，\n]/)
            .map((item) => item.trim())
            .filter(Boolean);
    }
    return [];
}

type MapDraftNode = Pick<MapNode, "id" | "type" | "parentId">;

/** 类型专属必填项与唯一性校验；与领域校验器保持同样的字段路径。 */
function validateProps(document: MapDocument, node: MapDraftNode, draft: MapNodeDraft): MapDraftIssue[] {
    const issues: MapDraftIssue[] = [];
    const type = node.type;
    const push = (field: string, message: string): void => {
        issues.push({ field, message });
    };

    if (type === "ui") {
        const route = propString(draft, "route");
        if (!route) {
            push("props.route", "UI 路由不能为空");
        } else {
            const conflict = findMapRouteConflict(document, route, node.id);
            if (conflict) {
                push("props.route", `路由已被「${conflict.name}」使用，请换一个路径`);
            }
        }
    }

    if (isMapRefType(type)) {
        const instanceId = propString(draft, "instanceId");
        const expected = mapRefTargetType(type);
        const target = instanceId ? document.nodes[instanceId] : undefined;
        if (!instanceId || !target || target.type !== expected) {
            push("props.instanceId", "引用节点必须指向一个已存在的目标实例");
        }
    }

    if (type === "database") {
        if (!propString(draft, "dbms")) {
            push("props.dbms", "请选择 DBMS");
        }
        if (!propString(draft, "code")) {
            push("props.code", "数据库编码不能为空");
        }
    }

    if (type === "table") {
        const physicalName = propString(draft, "physicalName");
        if (!physicalName) {
            push("props.physicalName", "物理名不能为空");
        } else {
            const index = buildMapIndex(document);
            const siblings = index.childrenByParent.get(node.parentId ?? "") ?? [];
            const conflict = siblings.find(
                (item) =>
                    item.id !== node.id &&
                    item.type === "table" &&
                    stringValue(item.props.physicalName).trim().toLowerCase() === physicalName.toLowerCase(),
            );
            if (conflict) {
                push("props.physicalName", `同一数据库内物理名已被「${conflict.name}」使用`);
            }
        }
    }

    if (type === "column") {
        if (!propString(draft, "name")) {
            push("props.name", "字段名不能为空");
        }
        if (!propString(draft, "dataType")) {
            push("props.dataType", "字段类型不能为空");
        }
        const index = buildMapIndex(document);
        const siblings = index.childrenByParent.get(node.parentId ?? "") ?? [];
        const name = propString(draft, "name").toLowerCase();
        if (name) {
            const conflict = siblings.find(
                (item) =>
                    item.id !== node.id &&
                    item.type === "column" &&
                    stringValue(item.props.name).trim().toLowerCase() === name,
            );
            if (conflict) {
                push("props.name", `同一表内字段名已被「${conflict.name}」使用`);
            }
        }
    }

    if (type === "index") {
        if (!propString(draft, "name")) {
            push("props.name", "索引名不能为空");
        }
        const columns = propArray(draft, "columns");
        if (columns.length === 0) {
            push("props.columns", "索引至少需要一个字段");
        } else if (node.parentId) {
            const index = buildMapIndex(document);
            const table = index.byId.get(node.parentId);
            const available = new Set(
                (index.childrenByParent.get(node.parentId) ?? [])
                    .filter((item) => item.type === "column")
                    .map((item) => stringValue(item.props.name).trim().toLowerCase()),
            );
            for (const column of columns) {
                if (!available.has(column.toLowerCase())) {
                    push("props.columns", `字段「${column}」不在表「${table?.name ?? node.parentId}」中`);
                    break;
                }
            }
        }
    }

    return issues;
}

/**
 * 字段级校验：编辑既有节点与新增节点共用同一套名称、元信息、类型 props 规则。
 * 新增节点传入尚未落盘的 `{ id, type, parentId }` 即可。
 */
export function validateMapNodeDraftFields(
    document: MapDocument,
    node: MapDraftNode,
    draft: MapNodeDraft,
): MapDraftIssue[] {
    // 固定占位节点只显示名称，没有可编辑字段，也不参与内容校验。
    if (isFunctionPointPlaceholderType(node.type) || isUiFixedNodeType(node.type)) {
        return [];
    }
    const issues = validateMeta(draft);
    // 文本条目的名称就是正文，允许同一父级下出现相同文本；引用节点名称由目标实例同步，也不参与查重。
    if (!isUiTextType(node.type) && !isMapRefType(node.type)) {
        const conflict = findMapSiblingNameConflict(document, node.parentId, draft.name, node.id);
        if (conflict) {
            issues.push({
                field: "name",
                message: `同一父级下已有「${conflict.name}」，请使用不重复的名称`,
            });
        }
    }
    issues.push(...validateProps(document, node, draft));
    return issues;
}

/** 保存前局部校验：字段级错误可直接定位到输入框，不关闭检查器。 */
export function validateMapNodeDraft(document: MapDocument, nodeId: string, draft: MapNodeDraft): MapDraftIssue[] {
    const node = document.nodes[nodeId];
    if (!node) {
        return [{ field: "node", message: "节点不存在或已被删除" }];
    }
    if (node.fixed) {
        return [{ field: "node", message: "固定分支不可编辑" }];
    }
    return validateMapNodeDraftFields(document, node, draft);
}

function sameValue(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

export function mapNodeDraftChanged(node: MapNode, draft: MapNodeDraft): boolean {
    if (node.name !== draft.name.trim()) {
        return true;
    }
    if (node.meta.code !== draft.code.trim() || node.meta.status !== draft.status.trim()) {
        return true;
    }
    if (node.meta.version !== draft.version.trim() || node.meta.description !== draft.description) {
        return true;
    }
    if (!sameValue(node.meta.tags, parseMapTags(draft.tags))) {
        return true;
    }
    return !sameValue(node.props, draft.props);
}

/**
 * 生成最小更新补丁。只提交发生变化的字段，避免 `updatedAt` 与历史快照产生
 * 无意义的“更新”；`props` 以整对象提交，未知扩展字段会原样保留。
 */
export function buildMapNodeUpdate(node: MapNode, draft: MapNodeDraft): MapNodeUpdate | null {
    if (node.fixed) {
        return null;
    }
    const update: MapNodeUpdate = {};
    let changed = false;
    const name = draft.name.trim();
    if (name !== node.name) {
        update.name = name;
        changed = true;
    }
    const meta: NonNullable<MapNodeUpdate["meta"]> = {};
    let metaChanged = false;
    if (draft.code.trim() !== node.meta.code) {
        meta.code = draft.code.trim();
        metaChanged = true;
    }
    if (draft.status.trim() !== node.meta.status) {
        meta.status = draft.status.trim();
        metaChanged = true;
    }
    if (draft.version.trim() !== node.meta.version) {
        meta.version = draft.version.trim();
        metaChanged = true;
    }
    if (draft.description !== node.meta.description) {
        meta.description = draft.description;
        metaChanged = true;
    }
    const tags = parseMapTags(draft.tags);
    if (!sameValue(tags, node.meta.tags)) {
        meta.tags = tags;
        metaChanged = true;
    }
    if (metaChanged) {
        update.meta = meta;
        changed = true;
    }
    if (!sameValue(draft.props, node.props)) {
        update.props = draft.props;
        changed = true;
    }
    return changed ? update : null;
}

export function mapNodeDraftOps(node: MapNode, draft: MapNodeDraft): MapOp[] {
    const update = buildMapNodeUpdate(node, draft);
    return update ? [{ op: "update", id: node.id, set: update }] : [];
}

export function listMapUiNodes(document: MapDocument): MapNode[] {
    return Object.values(document.nodes)
        .filter((node) => node.type === "ui")
        .sort((left, right) => {
            const routeLeft = stringValue(left.props.route);
            const routeRight = stringValue(right.props.route);
            return (
                routeLeft.localeCompare(routeRight, "zh-Hans-CN") || left.name.localeCompare(right.name, "zh-Hans-CN")
            );
        });
}

/** 检查器顶部展示的类型/状态摘要。 */
export function mapNodeSummaryLabel(node: MapNode): string {
    const status = node.meta.status ? mapStatusLabel(node.meta.status) : "未设置状态";
    return `${status}${node.meta.version ? ` · v${node.meta.version}` : ""}`;
}

export function mapNodeTypeLabel(type: MapNodeType): string {
    const labels: Record<MapNodeType, string> = {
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
        database: "数据库",
        table: "数据表",
        column: "字段",
        index: "索引",
    };
    return labels[type];
}

export function numberText(value: unknown): string {
    return numberValue(value);
}

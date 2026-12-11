import { diffMapDocuments } from "./diff";
import type {
    MapDiff,
    MapDocument,
    MapLink,
    MapLinkType,
    MapNode,
    MapNodeType,
    MapOp,
    MapValidationIssue,
} from "./types";

/**
 * 总图补丁审阅（T5-04）。
 *
 * 把有序的 `MapOp[]` 转成可分组、可逐项勾选、可定位的审阅项：
 * - 分组按功能模型 / 入口模型 / 库表模型 / 其他；
 * - 新增节点的子项依赖父项，链接依赖两端新增节点；
 * - 只做只读整理，不修改总图，也不替代 `MapService.preview` 的校验。
 */

export type MapPatchReviewGroupId = "functions" | "entries" | "databases" | "other";

export const MAP_PATCH_REVIEW_GROUP_ORDER = [
    "functions",
    "entries",
    "databases",
    "other",
] as const satisfies readonly MapPatchReviewGroupId[];

export const MAP_PATCH_REVIEW_GROUP_LABELS: Record<MapPatchReviewGroupId, string> = {
    functions: "功能模型",
    entries: "入口模型",
    databases: "库表模型",
    other: "其他变更",
};

export type MapPatchReviewKind = "add" | "update" | "move" | "remove" | "link" | "unlink";

export const MAP_PATCH_REVIEW_KIND_LABELS: Record<MapPatchReviewKind, string> = {
    add: "新增",
    update: "修改",
    move: "移动",
    remove: "删除",
    link: "新增链接",
    unlink: "删除链接",
};

const NODE_TYPE_LABELS: Record<MapNodeType, string> = {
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

const LINK_TYPE_LABELS: Record<MapLinkType, string> = {
    navigates: "跳转",
    reads: "读取",
    writes: "写入",
    crud: "增删改查",
    fk: "外键",
};

export interface MapPatchReviewItem {
    /** 稳定项 id，格式 `op-<操作索引>`。 */
    id: string;
    /** 在原始 `ops` 中的索引；部分应用时回传。 */
    opIndex: number;
    group: MapPatchReviewGroupId;
    kind: MapPatchReviewKind;
    title: string;
    detail: string;
    /** 相关节点；包含尚未写入的新节点 id，界面定位时只使用已存在节点。 */
    nodeIds: string[];
    /** 新增节点在预览 diff 中的 id（含自动生成的 id），用于画布高亮与定位。 */
    addedNodeId?: string;
    /** 相关链接；用于画布高亮与定位。 */
    linkIds: string[];
    /** 可在当前总图中定位的节点；没有可定位目标时省略。 */
    primaryNodeId?: string;
    /** 勾选该项时必须同时勾选的依赖项。 */
    dependsOn: string[];
    /** 勾选该父项时可联动的子项。 */
    children: string[];
    /** 新增节点的树形缩进层级；非新增项为 0。 */
    depth: number;
    warning: boolean;
    warningMessages: string[];
}

export interface MapPatchReviewGroup {
    id: MapPatchReviewGroupId;
    label: string;
    itemIds: string[];
}

export interface MapPatchReviewWarning {
    rule: string;
    severity: MapValidationIssue["severity"];
    message: string;
    path: string;
    itemIds: string[];
}

export interface MapPatchReviewCounts {
    add: number;
    update: number;
    move: number;
    remove: number;
    link: number;
    unlink: number;
    total: number;
}

export interface MapPatchReview {
    revision: number;
    nextRevision: number;
    counts: MapPatchReviewCounts;
    summary: string;
    items: MapPatchReviewItem[];
    groups: MapPatchReviewGroup[];
    warnings: MapPatchReviewWarning[];
    /** 应用前后的结构化差异；画布用于渲染新增/修改/删除预览。 */
    preview: MapDiff;
}

export interface BuildMapPatchReviewInput {
    before: MapDocument;
    after: MapDocument;
    ops: readonly MapOp[];
    warnings?: readonly MapValidationIssue[];
}

interface BuildContext {
    before: MapDocument;
    after: MapDocument;
    nodeById(id: string): MapNode | undefined;
    linkById(id: string): MapLink | undefined;
}

function nodeTypeLabel(type: MapNodeType | undefined): string {
    return type ? (NODE_TYPE_LABELS[type] ?? type) : "节点";
}

function linkTypeLabel(type: MapLinkType | undefined): string {
    return type ? (LINK_TYPE_LABELS[type] ?? type) : "链接";
}

function propText(node: MapNode | undefined, key: string): string | undefined {
    const value = node?.props[key];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function branchGroup(nodeId: string | null | undefined, ctx: BuildContext): MapPatchReviewGroupId {
    const seen = new Set<string>();
    let current = nodeId ?? null;
    while (current && !seen.has(current)) {
        seen.add(current);
        if (current === "n_func") {
            return "functions";
        }
        if (current === "n_entry") {
            return "entries";
        }
        if (current === "n_db") {
            return "databases";
        }
        const node = ctx.nodeById(current);
        if (!node) {
            break;
        }
        current = node.parentId;
    }
    return "other";
}

function childCount(ctx: BuildContext, nodeId: string): number {
    return Object.values(ctx.after.nodes).filter((node) => node.parentId === nodeId).length;
}

function nodeDetail(node: MapNode | undefined, ctx: BuildContext): string {
    if (!node) {
        return "";
    }
    const parent = node.parentId ? ctx.nodeById(node.parentId) : undefined;
    const parts: string[] = [];
    if (node.type === "ui") {
        const route = propText(node, "route");
        if (route) {
            parts.push(`路由 ${route}`);
        }
    } else if (node.type === "entryGroup") {
        parts.push(`${childCount(ctx, node.id)} 个界面引用`);
    } else if (node.type === "functionModuleRef" || node.type === "uiRef" || node.type === "functionPointRef") {
        const instanceId = propText(node, "instanceId");
        const target = instanceId ? ctx.nodeById(instanceId) : undefined;
        parts.push("引用");
        if (target) {
            parts.push(`→ ${target.name}`);
        }
    } else if (node.type === "database") {
        const dbms = propText(node, "dbms");
        const code = propText(node, "code");
        if (dbms) {
            parts.push(dbms);
        }
        if (code) {
            parts.push(`编码 ${code}`);
        }
    } else if (node.type === "table") {
        const physical = propText(node, "physicalName");
        if (physical) {
            parts.push(physical);
        }
        parts.push(`${childCount(ctx, node.id)} 个字段`);
    } else if (node.type === "column") {
        const dataType = propText(node, "dataType");
        if (dataType) {
            parts.push(dataType);
        }
        if (node.props.primaryKey === true) {
            parts.push("主键");
        }
    }
    if (parent && parent.type !== "project") {
        parts.push(`父级 ${parent.name}`);
    }
    return parts.join(" · ");
}

function changedNodeFields(before: MapNode | undefined, after: MapNode | undefined): string[] {
    if (!before || !after) {
        return [];
    }
    const fields: string[] = [];
    if (before.name !== after.name) {
        fields.push(`名称 ${before.name} → ${after.name}`);
    }
    if (before.type !== after.type) {
        fields.push(`类型 ${nodeTypeLabel(before.type)} → ${nodeTypeLabel(after.type)}`);
    }
    if (JSON.stringify(before.props) !== JSON.stringify(after.props)) {
        const keys = new Set([...Object.keys(before.props), ...Object.keys(after.props)]);
        fields.push(`属性（${[...keys].slice(0, 4).join("、")}${keys.size > 4 ? "…" : ""}）`);
    }
    if (JSON.stringify(before.meta) !== JSON.stringify(after.meta)) {
        fields.push("元信息");
    }
    if (before.order !== after.order) {
        fields.push(`排序 ${before.order} → ${after.order}`);
    }
    return fields;
}

interface DraftItem {
    item: MapPatchReviewItem;
    linkIds: string[];
}

function findAfterLink(ctx: BuildContext, type: MapLinkType, from: string, to: string): MapLink | undefined {
    return Object.values(ctx.after.links).find((link) => link.type === type && link.from === from && link.to === to);
}

function buildDraftItem(op: MapOp, opIndex: number, ctx: BuildContext): DraftItem {
    const id = `op-${opIndex}`;
    const base = {
        id,
        opIndex,
        dependsOn: [] as string[],
        children: [] as string[],
        depth: 0,
        warning: false,
        warningMessages: [] as string[],
    };
    switch (op.op) {
        case "add": {
            const node = op.node;
            const nodeId = node.id;
            const type = node.type;
            const addedNodeId =
                nodeId && ctx.after.nodes[nodeId] && !ctx.before.nodes[nodeId]
                    ? nodeId
                    : Object.values(ctx.after.nodes).find(
                          (candidate) =>
                              !ctx.before.nodes[candidate.id] &&
                              candidate.parentId === op.parentId &&
                              candidate.type === type &&
                              candidate.name === node.name.trim(),
                      )?.id;
            const details = nodeDetail(
                {
                    id: addedNodeId ?? nodeId ?? `op-${opIndex}`,
                    type,
                    name: node.name,
                    parentId: op.parentId,
                    order: 0,
                    fixed: false,
                    props: node.props ?? {},
                    meta: {
                        code: node.meta?.code ?? "",
                        status: node.meta?.status ?? "draft",
                        version: node.meta?.version ?? "",
                        description: node.meta?.description ?? "",
                        tags: node.meta?.tags ?? [],
                    },
                    createdAt: "",
                    updatedAt: "",
                },
                ctx,
            );
            const nodeIds = [addedNodeId, nodeId, op.parentId].filter((value): value is string => Boolean(value));
            const primaryNodeId =
                addedNodeId && ctx.before.nodes[addedNodeId]
                    ? addedNodeId
                    : op.parentId && ctx.before.nodes[op.parentId]
                      ? op.parentId
                      : undefined;
            return {
                item: {
                    ...base,
                    group: branchGroup(op.parentId, ctx),
                    kind: "add",
                    title: `${nodeTypeLabel(type)} ${node.name}`,
                    detail: details,
                    nodeIds: [...new Set(nodeIds)],
                    linkIds: [],
                    ...(addedNodeId ? { addedNodeId } : {}),
                    ...(primaryNodeId ? { primaryNodeId } : {}),
                },
                linkIds: [],
            };
        }
        case "update": {
            const before = ctx.before.nodes[op.id];
            const after = ctx.after.nodes[op.id] ?? before;
            const type = after?.type ?? before?.type;
            const fields = changedNodeFields(before, after);
            const nodeIds = [op.id].filter((value): value is string => Boolean(value));
            return {
                item: {
                    ...base,
                    group: branchGroup(op.id, ctx),
                    kind: "update",
                    title: `${nodeTypeLabel(type)} ${after?.name ?? op.id}`,
                    detail: fields.length > 0 ? fields.join(" · ") : "更新节点字段",
                    nodeIds,
                    linkIds: [],
                    ...(ctx.before.nodes[op.id] ? { primaryNodeId: op.id } : {}),
                },
                linkIds: [],
            };
        }
        case "move": {
            const node = ctx.before.nodes[op.id] ?? ctx.after.nodes[op.id];
            const parent = ctx.nodeById(op.parentId);
            const nodeIds = [op.id, op.parentId].filter((value): value is string => Boolean(value));
            return {
                item: {
                    ...base,
                    group: branchGroup(op.parentId, ctx),
                    kind: "move",
                    title: `${nodeTypeLabel(node?.type)} ${node?.name ?? op.id}`,
                    detail: `移动到「${parent?.name ?? op.parentId}」`,
                    nodeIds,
                    linkIds: [],
                    ...(ctx.before.nodes[op.id] ? { primaryNodeId: op.id } : {}),
                },
                linkIds: [],
            };
        }
        case "remove": {
            const node = ctx.before.nodes[op.id];
            return {
                item: {
                    ...base,
                    group: branchGroup(op.id, ctx),
                    kind: "remove",
                    title: `${nodeTypeLabel(node?.type)} ${node?.name ?? op.id}`,
                    detail: op.cascade ? "级联删除整个子树" : "删除节点",
                    nodeIds: [op.id],
                    linkIds: [],
                    ...(node ? { primaryNodeId: op.id } : {}),
                },
                linkIds: [],
            };
        }
        case "link": {
            const link = op.link;
            const from = ctx.nodeById(link.from);
            const to = ctx.nodeById(link.to);
            const afterLink = findAfterLink(ctx, link.type, link.from, link.to);
            const linkIds = [link.id, afterLink?.id].filter((value): value is string => Boolean(value));
            const primary = ctx.before.nodes[link.from] ? link.from : ctx.before.nodes[link.to] ? link.to : undefined;
            return {
                item: {
                    ...base,
                    group: branchGroup(link.from, ctx),
                    kind: "link",
                    title: `${linkTypeLabel(link.type)} ${from?.name ?? link.from} → ${to?.name ?? link.to}`,
                    detail: `新增${linkTypeLabel(link.type)}链接`,
                    nodeIds: [link.from, link.to],
                    linkIds,
                    ...(primary ? { primaryNodeId: primary } : {}),
                },
                linkIds,
            };
        }
        case "unlink": {
            const link = ctx.linkById(op.id);
            const from = link ? ctx.nodeById(link.from) : undefined;
            const to = link ? ctx.nodeById(link.to) : undefined;
            const primary =
                link && ctx.before.nodes[link.from]
                    ? link.from
                    : link && ctx.before.nodes[link.to]
                      ? link.to
                      : undefined;
            return {
                item: {
                    ...base,
                    group: branchGroup(link?.from, ctx),
                    kind: "unlink",
                    title: `${linkTypeLabel(link?.type)} ${from?.name ?? link?.from ?? op.id} → ${to?.name ?? link?.to ?? ""}`,
                    detail: `删除${linkTypeLabel(link?.type)}链接`,
                    nodeIds: [link?.from, link?.to].filter((value): value is string => Boolean(value)),
                    linkIds: link ? [link.id] : [],
                    ...(primary ? { primaryNodeId: primary } : {}),
                },
                linkIds: link ? [link.id] : [],
            };
        }
        default:
            return {
                item: {
                    ...base,
                    group: "other",
                    kind: "update",
                    title: "未知操作",
                    detail: "无法识别的补丁操作",
                    nodeIds: [],
                    linkIds: [],
                },
                linkIds: [],
            };
    }
}

/**
 * 把补丁操作整理成审阅项。新增节点仅依赖补丁内父节点；链接依赖两端的新增节点。
 * 不依赖 `preview` 的 diff，避免把“修改了同一节点多次”合并成一条无法逐项勾选的记录。
 */
export function buildMapPatchReview(input: BuildMapPatchReviewInput): MapPatchReview {
    const ctx: BuildContext = {
        before: input.before,
        after: input.after,
        nodeById: (id) => input.after.nodes[id] ?? input.before.nodes[id],
        linkById: (id) => input.after.links[id] ?? input.before.links[id],
    };

    const drafts = input.ops.map((op, index) => buildDraftItem(op, index, ctx));
    const itemById = new Map(drafts.map((draft) => [draft.item.id, draft.item]));
    const createdByNode = new Map<string, string>();
    input.ops.forEach((op, index) => {
        if (op.op === "add" && op.node.id) {
            createdByNode.set(op.node.id, `op-${index}`);
        }
    });

    for (let index = 0; index < drafts.length; index += 1) {
        const draft = drafts[index];
        if (!draft) {
            continue;
        }
        const op = input.ops[index];
        if (!op) {
            continue;
        }
        const deps = new Set<string>();
        const addDependency = (nodeId: string | undefined): void => {
            if (!nodeId) {
                return;
            }
            const dependency = createdByNode.get(nodeId);
            if (dependency && dependency !== draft.item.id) {
                deps.add(dependency);
            }
        };
        if (op.op === "add") {
            addDependency(op.parentId);
            const instanceId = op.node.props?.instanceId;
            if (typeof instanceId === "string") {
                addDependency(instanceId);
            }
        } else if (op.op === "update" || op.op === "move" || op.op === "remove") {
            addDependency(op.id);
            if (op.op === "move") {
                addDependency(op.parentId);
            }
            if (op.op === "update") {
                const instanceId = op.set.props?.instanceId;
                if (typeof instanceId === "string") {
                    addDependency(instanceId);
                }
            }
        } else if (op.op === "link") {
            addDependency(op.link.from);
            addDependency(op.link.to);
        }
        draft.item.dependsOn = [...deps].sort(
            (left, right) => (itemById.get(left)?.opIndex ?? 0) - (itemById.get(right)?.opIndex ?? 0),
        );
    }

    for (const draft of drafts) {
        for (const dependency of draft.item.dependsOn) {
            const parent = itemById.get(dependency);
            if (parent) {
                parent.children.push(draft.item.id);
            }
        }
    }

    const resolveDepth = (item: MapPatchReviewItem, seen: Set<string>): number => {
        if (item.kind !== "add" || item.dependsOn.length === 0) {
            return 0;
        }
        let depth = 0;
        for (const dependency of item.dependsOn) {
            if (seen.has(dependency)) {
                continue;
            }
            const parent = itemById.get(dependency);
            if (!parent) {
                continue;
            }
            seen.add(dependency);
            depth = Math.max(depth, resolveDepth(parent, seen) + 1);
        }
        return depth;
    };
    for (const draft of drafts) {
        draft.item.depth = resolveDepth(draft.item, new Set([draft.item.id]));
    }

    const warnings: MapPatchReviewWarning[] = [];
    for (const warning of input.warnings ?? []) {
        const matched: string[] = [];
        for (const draft of drafts) {
            const byNode = warning.nodeId ? draft.item.nodeIds.includes(warning.nodeId) : false;
            const byLink = warning.linkId ? draft.linkIds.includes(warning.linkId) : false;
            if (byNode || byLink) {
                matched.push(draft.item.id);
                if (!draft.item.warningMessages.includes(warning.message)) {
                    draft.item.warningMessages.push(warning.message);
                }
                draft.item.warning = true;
            }
        }
        warnings.push({
            rule: warning.rule,
            severity: warning.severity,
            message: warning.message,
            path: warning.path,
            itemIds: matched,
        });
    }

    const counts: MapPatchReviewCounts = {
        add: 0,
        update: 0,
        move: 0,
        remove: 0,
        link: 0,
        unlink: 0,
        total: drafts.length,
    };
    for (const draft of drafts) {
        counts[draft.item.kind] += 1;
    }

    const groups: MapPatchReviewGroup[] = [];
    for (const groupId of MAP_PATCH_REVIEW_GROUP_ORDER) {
        const itemIds = drafts.filter((draft) => draft.item.group === groupId).map((draft) => draft.item.id);
        if (itemIds.length > 0) {
            groups.push({ id: groupId, label: MAP_PATCH_REVIEW_GROUP_LABELS[groupId], itemIds });
        }
    }

    return {
        revision: input.before.revision,
        nextRevision: input.after.revision,
        counts,
        summary: `${counts.total} 项变更 · 新增 ${counts.add} · 修改 ${counts.update} · 删除 ${counts.remove} · 移动 ${counts.move} · 链接 +${counts.link} -${counts.unlink}`,
        items: drafts.map((draft) => draft.item),
        groups,
        warnings,
        preview: diffMapDocuments(input.before, input.after),
    };
}

/** 补全依赖：勾选子项时自动带上父项/链接端点。返回按操作顺序排列的项 id。 */
export function mapPatchSelectionWithDependencies(review: MapPatchReview, selected: Iterable<string>): string[] {
    const itemById = new Map(review.items.map((item) => [item.id, item]));
    const result = new Set<string>();
    const visit = (id: string): void => {
        if (result.has(id)) {
            return;
        }
        const item = itemById.get(id);
        if (!item) {
            return;
        }
        result.add(id);
        for (const dependency of item.dependsOn) {
            visit(dependency);
        }
    };
    for (const id of selected) {
        visit(id);
    }
    return review.items.filter((item) => result.has(item.id)).map((item) => item.id);
}

/** 取消父项时一并取消其子项，避免留下无法应用的孤儿子项。 */
export function mapPatchSelectionWithoutDependents(
    review: MapPatchReview,
    selected: Iterable<string>,
    removedId: string,
): string[] {
    const itemById = new Map(review.items.map((item) => [item.id, item]));
    const result = new Set(selected);
    const remove = (id: string): void => {
        if (!result.delete(id)) {
            return;
        }
        const item = itemById.get(id);
        for (const child of item?.children ?? []) {
            remove(child);
        }
    };
    remove(removedId);
    return review.items.filter((item) => result.has(item.id)).map((item) => item.id);
}

/** 反选：补集再次补全依赖，保证结果可直接应用。 */
export function invertMapPatchSelection(review: MapPatchReview, selected: Iterable<string>): string[] {
    const current = new Set(selected);
    return mapPatchSelectionWithDependencies(
        review,
        review.items.filter((item) => !current.has(item.id)).map((item) => item.id),
    );
}

/** 把项 id 集合转换成操作索引（自动补依赖）。 */
export function mapPatchSelectionToOpIndexes(review: MapPatchReview, selected: Iterable<string>): number[] {
    const itemIds = new Set(mapPatchSelectionWithDependencies(review, selected));
    return review.items
        .filter((item) => itemIds.has(item.id))
        .map((item) => item.opIndex)
        .sort((left, right) => left - right);
}

/** 权限响应回传操作索引；服务端再次补依赖后返回最终操作索引。 */
export function completeMapPatchOpIndexes(review: MapPatchReview, opIndexes: readonly number[]): number[] {
    const requested = new Set(opIndexes);
    return mapPatchSelectionToOpIndexes(
        review,
        review.items.filter((item) => requested.has(item.opIndex)).map((item) => item.id),
    );
}

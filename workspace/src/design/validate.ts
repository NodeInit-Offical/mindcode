import {
    REQUIRED_NODE_PROPS,
    isChildTypeAllowed,
    isFunctionPointContentType,
    isInstanceRootType,
    isLinkEndpointAllowed,
    isMapRefType,
    mapRefTargetType,
    normalizeNodeName,
    normalizePhysicalName,
    normalizeRoute,
    requiresStorageCode,
} from "./rules";
import { isMapStorageDetailType, mapStorageCode, mapStorageSegment } from "./storage";
import {
    MAP_FIXED_BRANCHES,
    MAP_INSTANCE_BRANCH_ID,
    type MapDocument,
    type MapLink,
    type MapNode,
    type MapValidationCounts,
    type MapValidationIssue,
    type MapValidationReport,
    type MapValidationRule,
} from "./types";
import { isUiFixedNodeType, isUiTextType } from "./ui-structure";

export interface ValidateMapOptions {
    /** strict 下警告也会让 `ok=false`，用于发布/导出评审稿前的门禁。 */
    strict?: boolean;
}

interface ValidationContext {
    document: MapDocument;
    childrenByParent: Map<string, MapNode[]>;
    linksByFrom: Map<string, MapLink[]>;
    linksByTo: Map<string, MapLink[]>;
    errors: MapValidationIssue[];
    warnings: MapValidationIssue[];
}

function stringProp(node: MapNode, key: string): string | null {
    const value = node.props[key];
    return typeof value === "string" ? value : null;
}

function stringArrayProp(node: MapNode, key: string): string[] | null {
    const value = node.props[key];
    if (!Array.isArray(value)) {
        return null;
    }
    return value.filter((item): item is string => typeof item === "string");
}

/** 从节点父级开始向上查找最近的指定类型祖先。 */
function nearestAncestor(context: ValidationContext, node: MapNode, type: MapNode["type"]): MapNode | null {
    const seen = new Set<string>([node.id]);
    let parentId = node.parentId;
    while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = context.document.nodes[parentId];
        if (!parent) {
            return null;
        }
        if (parent.type === type) {
            return parent;
        }
        parentId = parent.parentId;
    }
    return null;
}

function pushIssue(
    context: ValidationContext,
    issue: Omit<MapValidationIssue, "severity"> & { rule: MapValidationRule },
): void {
    const severity = issue.rule.startsWith("W-") ? "warning" : "error";
    const entry: MapValidationIssue = { ...issue, severity };
    if (severity === "error") {
        context.errors.push(entry);
    } else {
        context.warnings.push(entry);
    }
}

function nodePath(node: MapNode, field?: string): string {
    return field ? `nodes.${node.id}.${field}` : `nodes.${node.id}`;
}

function linkPath(link: MapLink, field?: string): string {
    return field ? `links.${link.id}.${field}` : `links.${link.id}`;
}

function pushNodeIssue(
    context: ValidationContext,
    node: MapNode,
    rule: MapValidationRule,
    message: string,
    field?: string,
): void {
    pushIssue(context, {
        rule,
        message,
        path: nodePath(node, field),
        nodeId: node.id,
        ...(field ? { field } : {}),
    });
}

function pushLinkIssue(
    context: ValidationContext,
    link: MapLink,
    rule: MapValidationRule,
    message: string,
    field?: string,
): void {
    pushIssue(context, {
        rule,
        message,
        path: linkPath(link, field),
        linkId: link.id,
        ...(field ? { field } : {}),
    });
}

function buildContext(document: MapDocument): ValidationContext {
    const childrenByParent = new Map<string, MapNode[]>();
    const linksByFrom = new Map<string, MapLink[]>();
    const linksByTo = new Map<string, MapLink[]>();
    for (const node of Object.values(document.nodes)) {
        if (!node.parentId) {
            continue;
        }
        const list = childrenByParent.get(node.parentId);
        if (list) {
            list.push(node);
        } else {
            childrenByParent.set(node.parentId, [node]);
        }
    }
    for (const children of childrenByParent.values()) {
        children.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    }
    for (const link of Object.values(document.links)) {
        const fromList = linksByFrom.get(link.from);
        if (fromList) {
            fromList.push(link);
        } else {
            linksByFrom.set(link.from, [link]);
        }
        const toList = linksByTo.get(link.to);
        if (toList) {
            toList.push(link);
        } else {
            linksByTo.set(link.to, [link]);
        }
    }
    return { document, childrenByParent, linksByFrom, linksByTo, errors: [], warnings: [] };
}

function checkRootAndFixedBranches(context: ValidationContext): void {
    const { document } = context;
    const root = document.nodes[document.rootId];
    if (!root) {
        pushIssue(context, {
            rule: "E-01",
            message: `根节点不存在：${document.rootId}`,
            path: "rootId",
            nodeId: document.rootId,
        });
    } else {
        if (!root.fixed) {
            pushNodeIssue(context, root, "E-05", "根节点必须是固定节点", "fixed");
        }
        if (root.parentId !== null) {
            pushNodeIssue(context, root, "E-01", "根节点 parentId 必须为 null", "parentId");
        }
        if (root.type !== "project") {
            pushNodeIssue(context, root, "E-01", "根节点类型必须是 project", "type");
        }
    }

    const projects = Object.values(document.nodes).filter((node) => node.type === "project");
    if (projects.length > 1) {
        for (const node of projects) {
            if (node.id !== document.rootId) {
                pushNodeIssue(context, node, "E-01", "项目中只能有一个 project 根节点", "type");
            }
        }
    }
    const rootless = Object.values(document.nodes).filter(
        (node) => node.parentId === null && node.id !== document.rootId,
    );
    for (const node of rootless) {
        pushNodeIssue(context, node, "E-01", "只有根节点的 parentId 可以为 null", "parentId");
    }

    const branchIds = new Set<string>(MAP_FIXED_BRANCHES.map((branch) => branch.id));
    for (const node of Object.values(document.nodes)) {
        if (node.fixed && node.id !== document.rootId && !branchIds.has(node.id)) {
            pushNodeIssue(context, node, "E-05", "固定标记只能用于根节点与固定分支", "fixed");
        }
    }

    for (const branch of MAP_FIXED_BRANCHES) {
        const node = document.nodes[branch.id];
        if (!node) {
            pushIssue(context, {
                rule: "E-01",
                message: `缺少固定分支「${branch.name}」（${branch.id}）`,
                path: `nodes.${branch.id}`,
                nodeId: branch.id,
            });
            continue;
        }
        if (node.type !== branch.type) {
            pushNodeIssue(context, node, "E-01", `固定分支类型必须是 ${branch.type}`, "type");
        }
        if (node.name !== branch.name) {
            pushNodeIssue(context, node, "E-05", `固定分支名称必须是「${branch.name}」`, "name");
        }
        if (node.parentId !== document.rootId) {
            pushNodeIssue(context, node, "E-05", "固定分支必须直接挂在根节点下", "parentId");
        }
        if (!node.fixed) {
            pushNodeIssue(context, node, "E-05", "固定分支必须是固定节点", "fixed");
        }
    }

    if (root) {
        const fixedChildren = (context.childrenByParent.get(root.id) ?? []).filter((node) => node.fixed);
        if (fixedChildren.length !== MAP_FIXED_BRANCHES.length) {
            pushIssue(context, {
                rule: "E-01",
                message: `根节点下必须恰好有 ${MAP_FIXED_BRANCHES.length} 个固定分支，实际 ${fixedChildren.length} 个`,
                path: nodePath(root, "parentId"),
                nodeId: root.id,
                field: "parentId",
            });
        }
    }
}

function checkParentsAndCycles(context: ValidationContext): void {
    const { document } = context;
    const state = new Map<string, 0 | 1 | 2>();
    const reported = new Set<string>();

    const visit = (start: string): void => {
        const path: string[] = [];
        let current: string | undefined = start;
        while (current) {
            const known = state.get(current) ?? 0;
            if (known === 1) {
                if (!reported.has(current)) {
                    reported.add(current);
                    const node = document.nodes[current];
                    if (node) {
                        pushNodeIssue(context, node, "E-02", "节点父子关系存在环", "parentId");
                    }
                }
                break;
            }
            if (known === 2) {
                break;
            }
            state.set(current, 1);
            path.push(current);
            current = document.nodes[current]?.parentId ?? undefined;
        }
        for (const id of path) {
            state.set(id, 2);
        }
    };

    for (const node of Object.values(document.nodes)) {
        if (node.parentId !== null && !document.nodes[node.parentId]) {
            pushNodeIssue(context, node, "E-02", `父节点不存在：${node.parentId}`, "parentId");
        }
        if (node.parentId === node.id) {
            pushNodeIssue(context, node, "E-02", "节点不能以自身为父节点", "parentId");
        }
        visit(node.id);
    }
}

function checkParentChildTypes(context: ValidationContext): void {
    for (const node of Object.values(context.document.nodes)) {
        const required = REQUIRED_NODE_PROPS[node.type];
        if (required) {
            for (const field of required) {
                const value = node.props[field];
                const missing =
                    value === undefined ||
                    value === null ||
                    (typeof value === "string" && value.trim() === "") ||
                    (Array.isArray(value) && value.length === 0);
                if (missing) {
                    pushNodeIssue(
                        context,
                        node,
                        "E-PROPS",
                        `节点类型 ${node.type} 缺少必填属性 ${field}`,
                        `props.${field}`,
                    );
                }
            }
        }
        if (!node.parentId) {
            continue;
        }
        const parent = context.document.nodes[node.parentId];
        if (!parent) {
            continue;
        }
        if (!isChildTypeAllowed(parent.type, node.type)) {
            pushNodeIssue(
                context,
                node,
                "E-03",
                `节点类型 ${node.type} 不能作为 ${parent.type}（${parent.name}）的子节点`,
                "parentId",
            );
        }
    }
}

/** 模块与界面共享实例库父级，允许同名：两者存储目录不同，且语义上常成对命名。 */
function isModuleUiPair(left: MapNode, right: MapNode): boolean {
    return (
        (left.type === "functionModule" && right.type === "ui") ||
        (left.type === "ui" && right.type === "functionModule")
    );
}

function checkSiblingNames(context: ValidationContext): void {
    for (const children of context.childrenByParent.values()) {
        const seen = new Map<string, MapNode>();
        for (const node of children) {
            // 功能点/用户界面固定结构与文本条目的名称由系统生成或就是正文，不做同级重名校验。
            if (
                isMapRefType(node.type) ||
                isFunctionPointContentType(node.type) ||
                isUiFixedNodeType(node.type) ||
                isUiTextType(node.type)
            ) {
                continue;
            }
            const key = isInstanceRootType(node.type)
                ? `${node.type}\u0000${normalizeNodeName(node.name)}`
                : normalizeNodeName(node.name);
            const first = seen.get(key);
            if (first && !isModuleUiPair(first, node)) {
                pushNodeIssue(context, node, "E-04", `同一父级下名称重复：「${node.name}」与「${first.name}」`, "name");
            } else if (!first) {
                seen.set(key, node);
            }
        }
    }
}

function checkUiRoutes(context: ValidationContext): void {
    const seen = new Map<string, MapNode>();
    for (const node of Object.values(context.document.nodes)) {
        if (node.type !== "ui") {
            continue;
        }
        const raw = stringProp(node, "route");
        const route = raw === null ? "" : normalizeRoute(raw);
        if (!route) {
            pushNodeIssue(context, node, "E-07", "UI 的 route 不能为空", "props.route");
            continue;
        }
        const first = seen.get(route);
        if (first) {
            pushNodeIssue(context, node, "E-07", `UI 路由重复：${route}（已用于 ${first.id}）`, "props.route");
        } else {
            seen.set(route, node);
        }
    }
}

function checkTablesAndColumns(context: ValidationContext): void {
    const tablesByDatabase = new Map<string, MapNode[]>();
    const columnsByTable = new Map<string, MapNode[]>();
    for (const node of Object.values(context.document.nodes)) {
        if (node.type === "table") {
            const parentId = node.parentId ?? "";
            const list = tablesByDatabase.get(parentId);
            if (list) {
                list.push(node);
            } else {
                tablesByDatabase.set(parentId, [node]);
            }
        } else if (node.type === "column") {
            const parentId = node.parentId ?? "";
            const list = columnsByTable.get(parentId);
            if (list) {
                list.push(node);
            } else {
                columnsByTable.set(parentId, [node]);
            }
        }
    }

    for (const tables of tablesByDatabase.values()) {
        const seen = new Map<string, MapNode>();
        for (const table of tables) {
            const name = stringProp(table, "physicalName");
            if (name === null || name.trim() === "") {
                continue;
            }
            const key = normalizePhysicalName(name);
            const first = seen.get(key);
            if (first) {
                pushNodeIssue(
                    context,
                    table,
                    "E-10",
                    `同一数据库内表名重复：${name}（已用于 ${first.id}）`,
                    "props.physicalName",
                );
            } else {
                seen.set(key, table);
            }
        }
    }

    for (const columns of columnsByTable.values()) {
        const seen = new Map<string, MapNode>();
        for (const column of columns) {
            const name = stringProp(column, "name");
            if (name === null || name.trim() === "") {
                continue;
            }
            const key = normalizePhysicalName(name);
            const first = seen.get(key);
            if (first) {
                pushNodeIssue(
                    context,
                    column,
                    "E-10",
                    `同一表内字段名重复：${name}（已用于 ${first.id}）`,
                    "props.name",
                );
            } else {
                seen.set(key, column);
            }
        }
    }
}

function checkIndexes(context: ValidationContext): void {
    for (const node of Object.values(context.document.nodes)) {
        if (node.type !== "index") {
            continue;
        }
        const columns = stringArrayProp(node, "columns");
        if (!columns || columns.length === 0) {
            continue;
        }
        const tableColumns = new Set(
            (node.parentId ? (context.childrenByParent.get(node.parentId) ?? []) : [])
                .filter((child) => child.type === "column")
                .map((child) => stringProp(child, "name"))
                .filter((name): name is string => Boolean(name)),
        );
        for (const column of columns) {
            if (!tableColumns.has(column)) {
                pushNodeIssue(context, node, "E-11", `索引字段不存在于同表：${column}`, "props.columns");
            }
        }
    }
}

function checkLinks(context: ValidationContext): void {
    const seen = new Map<string, MapLink>();
    for (const link of Object.values(context.document.links)) {
        const from = context.document.nodes[link.from];
        const to = context.document.nodes[link.to];
        if (!from || !to) {
            pushLinkIssue(
                context,
                link,
                "E-12",
                `链接端点不存在：${!from ? link.from : ""}${!from && !to ? "、" : ""}${!to ? link.to : ""}`,
                !from ? "from" : "to",
            );
            continue;
        }
        if (!isLinkEndpointAllowed(link.type, from.type, to.type)) {
            pushLinkIssue(context, link, "E-12", `链接类型 ${link.type} 不能连接 ${from.type} → ${to.type}`, "type");
        }
        const key = `${link.type}\u0000${link.from}\u0000${link.to}`;
        const first = seen.get(key);
        if (first) {
            pushLinkIssue(context, link, "E-12", `重复链接：${link.type}（已存在 ${first.id}）`, "type");
        } else {
            seen.set(key, link);
        }
    }
}

function checkWarnings(context: ValidationContext): void {
    const { document } = context;
    const linkedTables = new Set<string>();

    for (const link of Object.values(document.links)) {
        if (link.type === "reads" || link.type === "writes" || link.type === "crud") {
            linkedTables.add(link.to);
        }
    }

    for (const node of Object.values(document.nodes)) {
        if (node.type === "table") {
            if (!linkedTables.has(node.id)) {
                pushNodeIssue(context, node, "W-03", `数据表「${node.name}」未被任何 UI/模块链接`);
            }
            const columns = (context.childrenByParent.get(node.id) ?? []).filter((child) => child.type === "column");
            if (!columns.some((column) => column.props.primaryKey === true)) {
                pushNodeIssue(context, node, "W-04", `数据表「${node.name}」没有主键`);
            }
        }
    }

    checkForeignKeyWarnings(context);
    checkSimilarNames(context);
}

function columnTypeSignature(column: MapNode): string | null {
    const dataType = stringProp(column, "dataType");
    if (dataType === null || dataType.trim() === "") {
        return null;
    }
    const parts = [dataType.trim().toLowerCase()];
    for (const key of ["length", "precision", "scale"]) {
        const value = column.props[key];
        if (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) {
            parts.push(`${key}:${String(value)}`);
        }
    }
    return parts.join("|");
}

function findColumnByName(context: ValidationContext, tableId: string, name: string): MapNode | undefined {
    const key = normalizePhysicalName(name);
    return (context.childrenByParent.get(tableId) ?? []).find(
        (child) => child.type === "column" && normalizePhysicalName(stringProp(child, "name") ?? "") === key,
    );
}

function checkForeignKeyWarnings(context: ValidationContext): void {
    for (const link of Object.values(context.document.links)) {
        if (link.type !== "fk") {
            continue;
        }
        const fromTable = context.document.nodes[link.from];
        const toTable = context.document.nodes[link.to];
        if (fromTable?.type !== "table" || toTable?.type !== "table") {
            continue;
        }
        const fromColumns = Array.isArray(link.props.fromColumns)
            ? link.props.fromColumns.filter((item): item is string => typeof item === "string")
            : [];
        const toColumns = Array.isArray(link.props.toColumns)
            ? link.props.toColumns.filter((item): item is string => typeof item === "string")
            : [];
        if (fromColumns.length === 0 || toColumns.length === 0) {
            continue;
        }
        const pairs = Math.min(fromColumns.length, toColumns.length);
        for (let index = 0; index < pairs; index += 1) {
            const fromColumn = findColumnByName(context, link.from, fromColumns[index] ?? "");
            const toColumn = findColumnByName(context, link.to, toColumns[index] ?? "");
            if (!fromColumn || !toColumn) {
                continue;
            }
            const left = columnTypeSignature(fromColumn);
            const right = columnTypeSignature(toColumn);
            if (left !== right) {
                pushLinkIssue(
                    context,
                    link,
                    "W-05",
                    `外键字段类型不一致：${fromColumns[index]} (${left ?? "未知"}) → ${toColumns[index]} (${right ?? "未知"})`,
                    "props.fromColumns",
                );
                break;
            }
        }
    }
}

function levenshteinWithin(left: string, right: string, limit: number): boolean {
    if (Math.abs(left.length - right.length) > limit) {
        return false;
    }
    const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    const current = new Array<number>(right.length + 1).fill(0);
    for (let i = 1; i <= left.length; i += 1) {
        current[0] = i;
        let rowMinimum = current[0] ?? 0;
        for (let j = 1; j <= right.length; j += 1) {
            const cost = left[i - 1] === right[j - 1] ? 0 : 1;
            const value = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
            current[j] = value;
            rowMinimum = Math.min(rowMinimum, value);
        }
        if (rowMinimum > limit) {
            return false;
        }
        for (let j = 0; j <= right.length; j += 1) {
            previous[j] = current[j] ?? 0;
        }
    }
    return (previous[right.length] ?? 0) <= limit;
}

function checkSimilarNames(context: ValidationContext): void {
    for (const children of context.childrenByParent.values()) {
        if (children.length < 2) {
            continue;
        }
        for (let i = 0; i < children.length; i += 1) {
            const left = children[i];
            if (
                !left ||
                left.fixed ||
                isMapRefType(left.type) ||
                isFunctionPointContentType(left.type) ||
                isUiFixedNodeType(left.type) ||
                isUiTextType(left.type)
            ) {
                continue;
            }
            const leftName = normalizeNodeName(left.name);
            for (let j = i + 1; j < children.length; j += 1) {
                const right = children[j];
                if (
                    !right ||
                    right.fixed ||
                    isMapRefType(right.type) ||
                    isFunctionPointContentType(right.type) ||
                    isUiFixedNodeType(right.type) ||
                    isUiTextType(right.type)
                ) {
                    continue;
                }
                const rightName = normalizeNodeName(right.name);
                if (leftName === rightName) {
                    continue;
                }
                // 功能模块与其并列的用户界面通常共享菜单名，视为成对命名而非误重复。
                if (isModuleUiPair(left, right)) {
                    continue;
                }
                if (levenshteinWithin(leftName, rightName, 2)) {
                    pushNodeIssue(
                        context,
                        right,
                        "W-06",
                        `名称疑似重复：「${right.name}」与「${left.name}」编辑距离 ≤2`,
                        "name",
                    );
                }
            }
        }
    }
}

/** E-17：模块/功能点/界面/数据库/表必须有可安全落盘的 CODE。 */
function checkStorageCodes(context: ValidationContext): void {
    for (const node of Object.values(context.document.nodes)) {
        if (!requiresStorageCode(node.type)) {
            continue;
        }
        const code = mapStorageCode(node);
        if (!code) {
            const field =
                node.type === "table" ? "props.physicalName" : node.type === "database" ? "props.code" : "meta.code";
            pushNodeIssue(context, node, "E-17", `${node.name} 的 CODE 不能为空`, field);
            continue;
        }
        if (!/^[A-Za-z0-9_-]+$/.test(code)) {
            pushNodeIssue(
                context,
                node,
                "E-17",
                `${node.name} 的 CODE 只能包含字母、数字、下划线和中划线：${code}`,
                "meta.code",
            );
        }
    }
}

const INSTANCE_ROOT_TYPE_LABELS: Partial<Record<MapNode["type"], string>> = {
    functionModule: "功能模块",
    ui: "用户界面",
    functionPoint: "功能点",
    functionGroup: "功能分组",
    entryGroup: "入口分组",
    database: "数据库",
    table: "数据表",
    column: "字段",
    index: "索引",
};

/** E-18：实例引用必须指向存在且类型匹配的实例，不能引用自身。 */
function checkInstanceReferences(context: ValidationContext): void {
    for (const node of Object.values(context.document.nodes)) {
        if (!isMapRefType(node.type)) {
            continue;
        }
        const targetType = mapRefTargetType(node.type);
        const targetId = stringProp(node, "instanceId");
        const target = targetId ? context.document.nodes[targetId] : undefined;
        const label = targetType ? (INSTANCE_ROOT_TYPE_LABELS[targetType] ?? targetType) : "实例";
        if (!targetId || !target || target.type !== targetType) {
            pushNodeIssue(
                context,
                node,
                "E-18",
                `引用必须指向存在的${label}：${targetId ?? "(空)"}`,
                "props.instanceId",
            );
            continue;
        }
        if (target.id === node.id) {
            pushNodeIssue(context, node, "E-18", "引用不能指向自身", "props.instanceId");
            continue;
        }
        if (normalizeNodeName(node.name) !== normalizeNodeName(target.name)) {
            pushNodeIssue(
                context,
                node,
                "W-07",
                `引用名称「${node.name}」与目标${label}名称「${target.name}」不一致`,
                "name",
            );
        }
    }
}

/** E-19：各区域节点只能归属固定分支或实例库，避免跨图编辑。 */
function checkGraphOwnership(context: ValidationContext): void {
    const { document } = context;
    const requireAncestor = (node: MapNode, rootId: string, label: string): void => {
        if (!nearestAncestor(context, node, document.nodes[rootId]?.type ?? "project")) {
            pushNodeIssue(context, node, "E-19", `${node.name} 必须位于${label}`, "parentId");
        }
    };

    for (const node of Object.values(document.nodes)) {
        if (node.type === "functionModule" || node.type === "ui") {
            if (node.parentId !== MAP_INSTANCE_BRANCH_ID) {
                pushNodeIssue(
                    context,
                    node,
                    "E-19",
                    `${INSTANCE_ROOT_TYPE_LABELS[node.type]}必须是设计实例库的直接子节点`,
                    "parentId",
                );
            }
            continue;
        }
        if (node.type === "functionPoint") {
            const parent = node.parentId ? document.nodes[node.parentId] : undefined;
            if (parent?.type !== "functionModule") {
                pushNodeIssue(context, node, "E-19", "功能点必须是功能模块的直接子节点", "parentId");
            }
            continue;
        }
        if (node.type === "table") {
            const parent = node.parentId ? document.nodes[node.parentId] : undefined;
            if (parent?.type !== "database") {
                pushNodeIssue(context, node, "E-19", "数据表必须是数据库的直接子节点", "parentId");
            }
            continue;
        }
        if (node.type === "column" || node.type === "index") {
            const parent = node.parentId ? document.nodes[node.parentId] : undefined;
            if (parent?.type !== "table") {
                pushNodeIssue(
                    context,
                    node,
                    "E-19",
                    `${INSTANCE_ROOT_TYPE_LABELS[node.type]}必须是数据表的直接子节点`,
                    "parentId",
                );
            }
            continue;
        }
        if (node.type === "functionGroup") {
            requireAncestor(node, "n_func", "功能图");
        } else if (node.type === "entryGroup") {
            requireAncestor(node, "n_entry", "入口图");
        } else if (node.type === "database") {
            requireAncestor(node, "n_db", "库表图");
        }
    }
}

/** E-16：名称 + CODE 直接拼接后，明细文件路径必须唯一。 */
function checkStorageFileNames(context: ValidationContext): void {
    const segmentByNode = new Map<string, string>();
    for (const node of Object.values(context.document.nodes)) {
        if (!isMapStorageDetailType(node.type)) {
            continue;
        }
        const code = mapStorageCode(node);
        if (!code) {
            continue;
        }
        try {
            segmentByNode.set(node.id, mapStorageSegment(node.name, code));
        } catch {
            // E-17/文件名校验已覆盖非法名称；这里只比较可生成的路径。
        }
    }

    const seen = new Map<string, MapNode>();
    for (const node of Object.values(context.document.nodes)) {
        const segment = segmentByNode.get(node.id);
        if (!segment) {
            continue;
        }
        let key: string | null = null;
        if (node.type === "functionModule") {
            key = `instances/modules/${segment}/module.json`;
        } else if (node.type === "ui") {
            key = `instances/uis/${segment}.json`;
        } else if (node.type === "database") {
            key = `db/${segment}/database.json`;
        } else if (node.type === "functionPoint" || node.type === "table") {
            const parentSegment = node.parentId ? segmentByNode.get(node.parentId) : undefined;
            if (!parentSegment) {
                continue;
            }
            key =
                node.type === "functionPoint"
                    ? `instances/modules/${parentSegment}/points/${segment}.json`
                    : `db/${parentSegment}/${segment}.json`;
        }
        if (!key) {
            continue;
        }
        const normalized = key.toLowerCase();
        const first = seen.get(normalized);
        if (first) {
            pushNodeIssue(context, node, "E-16", `文件路径冲突：${key} 与「${first.name}」生成相同路径`, "name");
        } else {
            seen.set(normalized, node);
        }
    }
}

/**
 * 纯函数校验器（03 §10.2）：输入 MapDocument，输出 E-01~E-19 / W-01~W-09 明细；E-13 由删除服务校验。
 * 不读文件、不依赖 Electron；节点定位统一在 `path/nodeId/field`。
 */
export function validateMapDocument(document: MapDocument, options: ValidateMapOptions = {}): MapValidationReport {
    const context = buildContext(document);
    checkRootAndFixedBranches(context);
    checkParentsAndCycles(context);
    checkParentChildTypes(context);
    checkStorageCodes(context);
    checkInstanceReferences(context);
    checkGraphOwnership(context);
    checkStorageFileNames(context);
    checkSiblingNames(context);
    checkUiRoutes(context);
    checkTablesAndColumns(context);
    checkIndexes(context);
    checkLinks(context);
    checkWarnings(context);

    const byType: MapValidationCounts["byType"] = {};
    for (const node of Object.values(document.nodes)) {
        byType[node.type] = (byType[node.type] ?? 0) + 1;
    }
    const counts: MapValidationCounts = {
        nodes: Object.keys(document.nodes).length,
        links: Object.keys(document.links).length,
        byType,
        errors: context.errors.length,
        warnings: context.warnings.length,
    };
    const strict = options.strict ?? false;
    return {
        ok: context.errors.length === 0 && (!strict || context.warnings.length === 0),
        strict,
        errors: context.errors,
        warnings: context.warnings,
        counts,
    };
}

/** 供服务层按节点过滤校验结果；避免界面重复遍历全部问题。 */
export function issuesForNode(report: MapValidationReport, nodeId: string): MapValidationIssue[] {
    return [...report.errors, ...report.warnings].filter(
        (issue) => issue.nodeId === nodeId || issue.path.includes(`.${nodeId}.`),
    );
}

/** 保留给将来 E-13 的静态检查：检测没有父节点的非根节点。 */
export function findOrphans(document: MapDocument): MapNode[] {
    return Object.values(document.nodes).filter(
        (node) => node.id !== document.rootId && (node.parentId === null || !document.nodes[node.parentId]),
    );
}

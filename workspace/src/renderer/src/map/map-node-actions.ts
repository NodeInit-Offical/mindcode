import { FUNCTION_POINT_LOGIC_SECTIONS, FUNCTION_POINT_SECTIONS } from "../../../design/function-point";
import { buildMapIndex, childrenOf, descendantsOf, isDescendantOf } from "../../../design/indexes";
import {
    ALLOWED_CHILD_TYPES,
    getLinkEndpointRule,
    isChildTypeAllowed,
    isFixedStructureNodeType,
    isLinkEndpointAllowed,
    isMapRefType,
    mapRefTargetType,
    normalizeNodeName,
} from "../../../design/rules";
import type {
    MapDocument,
    MapLink,
    MapLinkType,
    MapNode,
    MapNodeType,
    MapOp,
    MapRefNodeType,
} from "../../../design/types";
import { UI_STRUCTURE_TEMPLATE, type UiStructureSpec, isUiTextContainerType } from "../../../design/ui-structure";
import { type MapDraftIssue, validateMapNodeDraftFields } from "./map-edit";
import { MAP_LINK_TYPE_LABELS, MAP_NODE_TYPE_LABELS, type MapLaneId, resolveMapLane } from "./map-graph";
import { findMapSiblingNameConflict, suggestMapNodeName } from "./map-tree";

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function randomBytes(length: number): Uint8Array {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi?.getRandomValues) {
        return cryptoApi.getRandomValues(new Uint8Array(length));
    }
    const bytes = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
    }
    return bytes;
}

/**
 * 渲染进程不能引用 `node:crypto`，这里复刻 `src/util/ulid.ts` 的 26 位 Crockford
 * Base32 编码，保证新增节点/链接 id 与服务端 `n_`/`l_` + ULID 的 schema 一致。
 */
export function createMapEntityId(
    prefix: "n" | "l",
    nowMs: number = Date.now(),
    random: Uint8Array = randomBytes(10),
): string {
    const bytes = new Uint8Array(16);
    let time = Math.floor(nowMs);
    for (let index = 5; index >= 0; index -= 1) {
        bytes[index] = time % 256;
        time = Math.floor(time / 256);
    }
    bytes.set(random.subarray(0, 10), 6);
    let result = "";
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            result += CROCKFORD_ALPHABET[(buffer >>> bits) & 31];
        }
        buffer &= (1 << bits) - 1;
    }
    if (bits > 0) {
        result += CROCKFORD_ALPHABET[(buffer << (5 - bits)) & 31];
    }
    return `${prefix}_${result}`;
}

export function createMapNodeId(nowMs?: number): string {
    return createMapEntityId("n", nowMs);
}

export function createMapLinkId(nowMs?: number): string {
    return createMapEntityId("l", nowMs);
}

/**
 * 生成与功能点一致的固定子树：简述、验收标准、处理逻辑（输入参数/返回参数/处理步骤）。
 * 验收标准初始不创建条目；返回参数默认带一个文本节点，供用户直接填写返回值。
 */
function buildSectionStructureOps(
    parentId: string,
    label: string,
    createId: () => string,
    usedIds: ReadonlySet<string>,
): MapOp[] {
    const used = new Set(usedIds);
    used.add(parentId);
    const nextId = (): string => {
        for (let attempt = 0; attempt < 32; attempt += 1) {
            const id = createId();
            if (!used.has(id)) {
                used.add(id);
                return id;
            }
        }
        throw new Error(`无法生成唯一的${label}结构节点 id`);
    };
    const ops: MapOp[] = [];
    const add = (idParent: string, type: MapNodeType, name: string): string => {
        const id = nextId();
        ops.push({ op: "add", parentId: idParent, node: { id, type, name } });
        return id;
    };
    const brief = FUNCTION_POINT_SECTIONS.find((section) => section.type === "functionBrief");
    const criteria = FUNCTION_POINT_SECTIONS.find((section) => section.type === "acceptanceCriteria");
    const logic = FUNCTION_POINT_SECTIONS.find((section) => section.type === "processingLogic");
    if (brief) {
        add(parentId, brief.type, brief.name);
    }
    if (criteria) {
        add(parentId, criteria.type, criteria.name);
    }
    if (logic) {
        const logicId = add(parentId, logic.type, logic.name);
        for (const section of FUNCTION_POINT_LOGIC_SECTIONS) {
            const sectionId = add(logicId, section.type, section.name);
            if (section.type === "processingOutput") {
                // 返回参数只有一个：默认带出空白文本节点，用户直接在节点内填写。
                add(sectionId, "functionPointText", "新文本");
            }
        }
    }
    return ops;
}

export function buildFunctionPointStructureOps(
    pointId: string,
    createId: () => string = createMapNodeId,
    usedIds: ReadonlySet<string> = new Set<string>(),
): MapOp[] {
    return buildSectionStructureOps(pointId, "功能点", createId, usedIds);
}

/** 界面方法复用功能点结构：简述、验收标准、处理逻辑（输入/返回/步骤）。 */
export function buildUiMethodStructureOps(
    methodId: string,
    createId: () => string = createMapNodeId,
    usedIds: ReadonlySet<string> = new Set<string>(),
): MapOp[] {
    return buildSectionStructureOps(methodId, "界面方法", createId, usedIds);
}

/**
 * 生成用户界面的固定子树：参数变量（输入参数/返回参数/界面变量）、界面规则与界面事件。
 * 返回参数默认带一个文本节点，供用户直接填写返回值；页面结构由用户按需新增。
 */
export function buildUiStructureOps(
    uiId: string,
    createId: () => string = createMapNodeId,
    usedIds: ReadonlySet<string> = new Set<string>(),
): MapOp[] {
    const used = new Set(usedIds);
    used.add(uiId);
    const nextId = (): string => {
        for (let attempt = 0; attempt < 32; attempt += 1) {
            const id = createId();
            if (!used.has(id)) {
                used.add(id);
                return id;
            }
        }
        throw new Error("无法生成唯一的用户界面结构节点 id");
    };
    const ops: MapOp[] = [];
    const addSpec = (parentId: string, spec: UiStructureSpec): void => {
        const id = nextId();
        ops.push({ op: "add", parentId, node: { id, type: spec.type, name: spec.name } });
        for (const child of spec.children ?? []) {
            addSpec(id, child);
        }
    };
    for (const spec of UI_STRUCTURE_TEMPLATE) {
        addSpec(uiId, spec);
    }
    return ops;
}

function stringValue(value: unknown): string {
    return typeof value === "string" ? value : "";
}

function cloneValue<T>(value: T): T {
    if (value === null || typeof value !== "object") {
        return value;
    }
    return JSON.parse(JSON.stringify(value)) as T;
}

function typeLabel(type: MapNodeType): string {
    return MAP_NODE_TYPE_LABELS[type] ?? type;
}

export interface MapChildTypeOption {
    type: MapNodeType;
    /** 动作名，例如“新建功能模块”。 */
    label: string;
    /** 类型名词，例如“功能模块”。 */
    noun: string;
    /** 一句话说明，帮助用户判断该选哪个。 */
    description: string;
    disabled: boolean;
    /** 禁用原因；可用类型为 null。 */
    reason: string | null;
}

const CHILD_TYPE_DESCRIPTIONS: Partial<Record<MapNodeType, string>> = {
    functionGroup: "把一组功能归到同一级菜单，可继续嵌套",
    functionModuleRef: "引用一个已存在的功能模块实例",
    functionModule: "一个可独立交付的后端功能模块实例，下面挂功能点",
    functionPoint: "功能模块下的一个具体功能",
    uiRef: "引用一个已存在的用户界面实例",
    ui: "一个独立的用户界面实例，入口可引用它",
    uiParams: "界面打开、返回与自身使用的变量",
    uiInputParam: "打开界面时传入的参数",
    uiOutputParam: "界面返回给调用方的参数",
    uiVariable: "界面内部使用的变量",
    uiRules: "页面布局规则",
    uiEvents: "承载前端界面的方法集合",
    uiMethod: "一个界面方法，结构与功能点一致",
    uiLayout: "页面中的一块结构，例如查询栏、按钮栏、列表栏",
    uiText: "一行正文，直接写在节点名称里",
    entryGroup: "把多个入口归到同一级菜单",
    database: "一个数据库连接",
    table: "数据库里的一张表",
    column: "表里的一个字段",
    index: "表上的一个索引",
    functionPointText: "一行正文，直接写在节点名称里",
    functionPointRef: "引用另一个功能点，复用它的处理逻辑",
};

/** 新增面板的候选类型：按父类型过滤；同级允许模块与界面并列。 */
export function listMapChildTypeOptions(document: MapDocument, parentId: string): MapChildTypeOption[] {
    const parent = document.nodes[parentId];
    if (!parent || parent.type === "project") {
        return [];
    }
    // 功能点、界面方法与用户界面的固定结构由系统一次生成；固定节点下不允许再次新增固定子节点。
    if (
        parent.type === "functionPoint" ||
        parent.type === "uiMethod" ||
        parent.type === "processingLogic" ||
        parent.type === "ui" ||
        parent.type === "uiParams"
    ) {
        return [];
    }
    // 验收标准、输入参数、处理步骤下新增的内容统一为无边框文本节点；处理步骤还可引用功能点。
    if (parent.type === "acceptanceCriteria" || parent.type === "processingInput") {
        return [childTypeOption("functionPointText")];
    }
    if (parent.type === "processingStep") {
        return [childTypeOption("functionPointText"), childTypeOption("functionPointRef")];
    }
    // 输入参数、界面变量下新增的内容统一为用户界面文本节点。
    if (parent.type === "uiInputParam" || parent.type === "uiVariable") {
        return [childTypeOption("uiText")];
    }
    // 返回参数只有一个，默认已带出文本节点；不再提供新增入口。
    if (parent.type === "processingOutput" || parent.type === "uiOutputParam") {
        return [];
    }
    return ALLOWED_CHILD_TYPES[parent.type].map(childTypeOption);
}

function childTypeOption(type: MapNodeType): MapChildTypeOption {
    const noun = typeLabel(type);
    return {
        type,
        label: `新建${noun}`,
        noun,
        description: CHILD_TYPE_DESCRIPTIONS[type] ?? "",
        disabled: false,
        reason: null,
    };
}

export function canMapAddChild(document: MapDocument, parentId: string): boolean {
    return listMapChildTypeOptions(document, parentId).some((option) => !option.disabled);
}

export function suggestMapRoute(document: MapDocument, base = "/new-page"): string {
    const used = new Set(
        Object.values(document.nodes)
            .filter((node) => node.type === "ui")
            .map((node) => stringValue(node.props.route).trim())
            .filter(Boolean),
    );
    const root = base.trim() || "/new-page";
    if (!used.has(root)) {
        return root;
    }
    for (let index = 2; index < 1000; index += 1) {
        const candidate = `${root}-${index}`;
        if (!used.has(candidate)) {
            return candidate;
        }
    }
    return `${root}-${Date.now()}`;
}

function usedNamesForParent(document: MapDocument, parentId: string, type: "table" | "column"): Set<string> {
    const used = new Set<string>();
    for (const node of Object.values(document.nodes)) {
        if (node.parentId !== parentId || node.type !== type) {
            continue;
        }
        const key = type === "table" ? stringValue(node.props.physicalName) : stringValue(node.props.name);
        if (key.trim()) {
            used.add(key.trim().toLowerCase());
        }
    }
    return used;
}

function uniqueLowerName(used: Set<string>, base: string, suffix: "_copy"): string {
    const root = base.trim();
    if (!root || !used.has(root.toLowerCase())) {
        if (root) {
            used.add(root.toLowerCase());
        }
        return root;
    }
    const first = `${root}${suffix}`;
    if (!used.has(first.toLowerCase())) {
        used.add(first.toLowerCase());
        return first;
    }
    for (let index = 2; index < 1000; index += 1) {
        const candidate = `${root}${suffix}-${index}`;
        if (!used.has(candidate.toLowerCase())) {
            used.add(candidate.toLowerCase());
            return candidate;
        }
    }
    const fallback = `${root}${suffix}-${Date.now()}`;
    used.add(fallback.toLowerCase());
    return fallback;
}

/** 路由按原样比较；复制 UI 时追加 `-copy` 后缀。 */
function uniqueRoute(used: Set<string>, base: string): string {
    const root = base.trim();
    if (!root || !used.has(root)) {
        if (root) {
            used.add(root);
        }
        return root;
    }
    const first = `${root}-copy`;
    if (!used.has(first)) {
        used.add(first);
        return first;
    }
    for (let index = 2; index < 1000; index += 1) {
        const candidate = `${root}-copy-${index}`;
        if (!used.has(candidate)) {
            used.add(candidate);
            return candidate;
        }
    }
    const fallback = `${root}-copy-${Date.now()}`;
    used.add(fallback);
    return fallback;
}

export interface MapNewNodeFields {
    type: MapNodeType;
    name: string;
    code: string;
    route: string;
    /** 引用节点的目标实例 id；非引用为空。 */
    instanceId: string;
    dbms: string;
    databaseCode: string;
    physicalName: string;
    columnName: string;
    dataType: string;
    indexName: string;
    indexColumns: string[];
}

/** 新增面板初始值：名称/路由/表字段名都做同级唯一化，用户可继续修改。 */
export function initialMapNewNodeFields(document: MapDocument, parentId: string, type: MapNodeType): MapNewNodeFields {
    const index = buildMapIndex(document);
    const siblings = childrenOf(index, parentId);
    const columns = siblings.filter((node) => node.type === "column");
    return {
        type,
        name:
            type === "functionPointText" || type === "uiText"
                ? suggestMapTextName(document, parentId)
                : suggestMapNodeName(document, parentId, `新${typeLabel(type)}`),
        code: "",
        route: suggestMapRoute(document),
        instanceId: "",
        dbms: "mysql",
        databaseCode: "db_new",
        physicalName: uniqueLowerName(usedNamesForParent(document, parentId, "table"), "new_table", "_copy"),
        columnName: uniqueLowerName(usedNamesForParent(document, parentId, "column"), "new_column", "_copy"),
        dataType: "varchar(255)",
        indexName: "idx_new",
        indexColumns: columns.length > 0 ? [stringValue(columns[0]?.props.name).trim()].filter(Boolean) : [],
    };
}

export function mapNewNodeProps(fields: MapNewNodeFields): Record<string, unknown> {
    switch (fields.type) {
        case "ui":
            return { route: fields.route.trim() };
        case "functionModuleRef":
        case "uiRef":
        case "functionPointRef":
            return { instanceId: fields.instanceId };
        case "database":
            return { dbms: fields.dbms.trim(), code: fields.databaseCode.trim() };
        case "table":
            return { physicalName: fields.physicalName.trim() };
        case "column":
            return { name: fields.columnName.trim(), dataType: fields.dataType.trim() };
        case "index":
            return {
                name: fields.indexName.trim(),
                columns: [...new Set(fields.indexColumns.map((column) => column.trim()).filter(Boolean))],
            };
        default:
            return {};
    }
}

export function validateMapNewNodeFields(
    document: MapDocument,
    parentId: string,
    fields: MapNewNodeFields,
): MapDraftIssue[] {
    const parent = document.nodes[parentId];
    if (!parent) {
        return [{ field: "parentId", message: "父节点不存在" }];
    }
    if (parent.type === "project") {
        return [{ field: "parentId", message: "根节点下只能保留四个固定分支，不能手动新增子节点" }];
    }
    if (!isChildTypeAllowed(parent.type, fields.type)) {
        return [
            {
                field: "type",
                message: `「${typeLabel(parent.type)}」不能包含「${typeLabel(fields.type)}」`,
            },
        ];
    }
    const props = mapNewNodeProps(fields);
    const issues = validateMapNodeDraftFields(
        document,
        { id: "n_new", type: fields.type, parentId },
        {
            name: fields.name,
            code: fields.code,
            status: "draft",
            version: "",
            description: "",
            tags: "",
            props,
        },
    );
    if (isMapRefType(fields.type)) {
        const expected = mapRefTargetType(fields.type);
        const target = fields.instanceId ? document.nodes[fields.instanceId] : undefined;
        if (!target || target.type !== expected) {
            issues.push({ field: "props.instanceId", message: "请选择一个已存在的目标实例" });
        }
    }
    return issues;
}

export interface MapNewNodePlan {
    id: string;
    ops: MapOp[];
}

/** 无边框文本节点的默认正文：`新文本`、`新文本 2`……同级唯一。 */
export function suggestMapTextName(document: MapDocument, parentId: string): string {
    const base = "新文本";
    if (!findMapSiblingNameConflict(document, parentId, base)) {
        return base;
    }
    for (let index = 2; index < 1000; index += 1) {
        const candidate = `${base} ${index}`;
        if (!findMapSiblingNameConflict(document, parentId, candidate)) {
            return candidate;
        }
    }
    return `${base} ${Date.now()}`;
}

/** 兼容功能点文本条目的旧入口。 */
export function suggestFunctionPointTextName(document: MapDocument, parentId: string): string {
    return suggestMapTextName(document, parentId);
}

/** 在验收标准/输入/返回/步骤下直接新增一个文本节点。 */
export function buildMapFunctionPointTextOp(
    document: MapDocument,
    parentId: string,
    id: string = createMapNodeId(),
): MapOp {
    return {
        op: "add",
        parentId,
        node: {
            id,
            type: "functionPointText",
            name: suggestMapTextName(document, parentId),
        },
    };
}

/** 在输入参数/返回参数/界面变量下直接新增一个文本节点。 */
export function buildMapUiTextOp(document: MapDocument, parentId: string, id: string = createMapNodeId()): MapOp {
    return {
        op: "add",
        parentId,
        node: {
            id,
            type: "uiText",
            name: suggestMapTextName(document, parentId),
        },
    };
}

export interface MapFunctionPointTarget {
    id: string;
    name: string;
    code: string;
    moduleId: string;
    moduleName: string;
}

/** 处理步骤可引用的功能点列表（按模块 + 名称排序），用于创建引用时选择。 */
export function listMapFunctionPointTargets(document: MapDocument, excludePointId?: string): MapFunctionPointTarget[] {
    const index = buildMapIndex(document);
    const targets: MapFunctionPointTarget[] = [];
    for (const node of index.byId.values()) {
        if (node.type !== "functionPoint" || node.id === excludePointId) {
            continue;
        }
        let module = node.parentId ? index.byId.get(node.parentId) : undefined;
        while (module && module.type !== "functionModule") {
            module = module.parentId ? index.byId.get(module.parentId) : undefined;
        }
        targets.push({
            id: node.id,
            name: node.name,
            code: node.meta.code,
            moduleId: module?.id ?? "",
            moduleName: module?.name ?? "",
        });
    }
    targets.sort(
        (left, right) =>
            left.moduleName.localeCompare(right.moduleName, "zh-Hans-CN") ||
            left.name.localeCompare(right.name, "zh-Hans-CN"),
    );
    return targets;
}

/** 在父节点下创建一个引用节点，指向指定实例。 */
export function buildMapRefOp(
    document: MapDocument,
    parentId: string,
    refType: MapNodeType,
    targetId: string,
    id: string = createMapNodeId(),
): MapOp {
    const target = document.nodes[targetId];
    return {
        op: "add",
        parentId,
        node: {
            id,
            type: refType,
            name: target?.name ?? MAP_NODE_TYPE_LABELS[refType] ?? "引用",
            props: { instanceId: targetId },
        },
    };
}

/** 在功能点处理步骤或界面事件下新增一个功能点引用节点。 */
export function buildMapFunctionPointRefOp(
    document: MapDocument,
    parentId: string,
    targetId: string,
    id: string = createMapNodeId(),
): MapOp {
    return buildMapRefOp(document, parentId, "functionPointRef", targetId, id);
}

/** 在用户界面文本容器下直接新增一个文本节点；非容器返回 null。 */
export function buildMapTextContainerOp(
    document: MapDocument,
    parentId: string,
    id: string = createMapNodeId(),
): MapOp | null {
    const parent = document.nodes[parentId];
    if (!parent) {
        return null;
    }
    if (isUiTextContainerType(parent.type)) {
        return buildMapUiTextOp(document, parentId, id);
    }
    return buildMapFunctionPointTextOp(document, parentId, id);
}

/** 生成新增补丁。 */
export function buildMapNewNodeOps(
    document: MapDocument,
    parentId: string,
    fields: MapNewNodeFields,
    id: string = createMapNodeId(),
): MapNewNodePlan {
    const ops: MapOp[] = [];
    const code = fields.code.trim();
    ops.push({
        op: "add",
        parentId,
        node: {
            id,
            type: fields.type,
            name: fields.name.trim(),
            props: mapNewNodeProps(fields),
            ...(code ? { meta: { code } } : {}),
        },
    });
    if (fields.type === "functionPoint") {
        const usedIds = new Set(Object.keys(document.nodes));
        usedIds.add(id);
        ops.push(...buildFunctionPointStructureOps(id, createMapNodeId, usedIds));
    }
    if (fields.type === "uiMethod") {
        const usedIds = new Set(Object.keys(document.nodes));
        usedIds.add(id);
        ops.push(...buildUiMethodStructureOps(id, createMapNodeId, usedIds));
    }
    if (fields.type === "ui") {
        const usedIds = new Set(Object.keys(document.nodes));
        usedIds.add(id);
        ops.push(...buildUiStructureOps(id, createMapNodeId, usedIds));
    }
    return { id, ops };
}

export interface MapDeleteImpact {
    node: MapNode;
    /** 不含节点自身。 */
    descendants: MapNode[];
    directChildren: number;
    linkCount: number;
    requiresTypedConfirmation: boolean;
}

export function mapDeleteImpact(document: MapDocument, nodeId: string): MapDeleteImpact | null {
    const node = document.nodes[nodeId];
    if (!node || node.fixed || isFixedStructureNodeType(node.type)) {
        return null;
    }
    const index = buildMapIndex(document);
    const all = descendantsOf(index, nodeId);
    const ids = new Set(all.map((item) => item.id));
    const linkCount = Object.values(document.links).filter((link) => ids.has(link.from) || ids.has(link.to)).length;
    const descendants = all.filter((item) => item.id !== nodeId);
    return {
        node,
        descendants,
        directChildren: childrenOf(index, nodeId).length,
        linkCount,
        requiresTypedConfirmation: descendants.length > 0 || linkCount > 0,
    };
}

export interface MapCopyPlan {
    rootId: string;
    rootName: string;
    nodeCount: number;
    linkCount: number;
    ops: MapOp[];
}

export interface MapCopyPlanOptions {
    /** 粘贴目标父级；默认复制到原父级。 */
    targetParentId?: string;
    /** 覆盖根节点名称；默认在原名称后追加「副本」。 */
    rootName?: string;
}

/**
 * 复制整个子树：新 id、内部链接与唯一化 props。
 * 引用节点复制后仍指向同一目标实例；UI 路由全局唯一，表/字段物理名按父级唯一。
 */
export function buildMapCopyPlan(
    document: MapDocument,
    nodeId: string,
    createNodeId: () => string = createMapNodeId,
    createLinkId: () => string = createMapLinkId,
    options: MapCopyPlanOptions = {},
): MapCopyPlan | null {
    const source = document.nodes[nodeId];
    if (!source || source.fixed || isFixedStructureNodeType(source.type) || !source.parentId) {
        return null;
    }
    const targetParentId = options.targetParentId ?? source.parentId;
    if (!document.nodes[targetParentId]) {
        return null;
    }
    const index = buildMapIndex(document);
    const usedNodeIds = new Set(Object.keys(document.nodes));
    const usedLinkIds = new Set(Object.keys(document.links));
    const usedRoutes = new Set(
        Object.values(document.nodes)
            .filter((node) => node.type === "ui")
            .map((node) => stringValue(node.props.route).trim())
            .filter(Boolean),
    );
    const nodeIdMap = new Map<string, string>();
    const ops: MapOp[] = [];
    let nodeCount = 0;
    let linkCount = 0;

    const nextNodeId = (): string => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const id = createNodeId();
            if (!usedNodeIds.has(id)) {
                usedNodeIds.add(id);
                return id;
            }
        }
        throw new Error("无法生成唯一的节点 id");
    };

    const nextLinkId = (): string => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const id = createLinkId();
            if (!usedLinkIds.has(id)) {
                usedLinkIds.add(id);
                return id;
            }
        }
        throw new Error("无法生成唯一的链接 id");
    };

    const copyProps = (node: MapNode, isRoot: boolean): Record<string, unknown> => {
        const props = cloneValue(node.props);
        if (node.type === "ui") {
            const route = stringValue(props.route).trim();
            if (route) {
                props.route = uniqueRoute(usedRoutes, route);
            }
        }
        if (isRoot && node.type === "table") {
            const physicalName = stringValue(props.physicalName).trim();
            if (physicalName) {
                props.physicalName = uniqueLowerName(
                    usedNamesForParent(document, targetParentId, "table"),
                    physicalName,
                    "_copy",
                );
            }
        }
        if (isRoot && node.type === "column") {
            const name = stringValue(props.name).trim();
            if (name) {
                props.name = uniqueLowerName(usedNamesForParent(document, targetParentId, "column"), name, "_copy");
            }
        }
        return props;
    };

    const rootName = options.rootName ?? suggestMapNodeName(document, targetParentId, `${source.name} 副本`);

    const copyNode = (node: MapNode, parentId: string, isRoot: boolean): void => {
        const id = nextNodeId();
        nodeIdMap.set(node.id, id);
        nodeCount += 1;
        ops.push({
            op: "add",
            parentId,
            node: {
                id,
                type: node.type,
                name: isRoot ? rootName : node.name,
                props: copyProps(node, isRoot),
                meta: cloneValue(node.meta),
            },
        });
        for (const child of childrenOf(index, node.id)) {
            copyNode(child, id, false);
        }
    };

    copyNode(source, targetParentId, true);

    for (const link of Object.values(document.links)) {
        const from = nodeIdMap.get(link.from);
        const to = nodeIdMap.get(link.to);
        if (!from || !to) {
            continue;
        }
        linkCount += 1;
        ops.push({
            op: "link",
            link: {
                id: nextLinkId(),
                type: link.type,
                from,
                to,
                props: cloneValue(link.props),
            },
        });
    }

    return { rootId: nodeIdMap.get(source.id) ?? "", rootName, nodeCount, linkCount, ops };
}

export function buildMapSiblingReorderOp(document: MapDocument, nodeId: string, targetId: string): MapOp | null {
    const node = document.nodes[nodeId];
    const target = document.nodes[targetId];
    if (
        !node ||
        !target ||
        node.fixed ||
        isFixedStructureNodeType(node.type) ||
        node.parentId === null ||
        node.parentId !== target.parentId
    ) {
        return null;
    }
    if (node.id === target.id) {
        return null;
    }
    // `move` 的 index 是「移除被拖节点后」的同级插入位置；目标原 order 正好是该位置。
    const insertion = target.order;
    if (insertion === node.order) {
        return null;
    }
    return { op: "move", id: node.id, parentId: node.parentId, index: Math.max(0, insertion) };
}

export interface MapPastePlan {
    ops: MapOp[];
    rootId: string;
    rootName: string;
    /** 粘贴后子树节点数（剪切为原子树节点数）。 */
    nodeCount: number;
}

/**
 * 判断剪贴板子树能否粘贴到目标父级；返回 null 表示可以粘贴。
 * 复制与剪切共用父子类型规则；剪切额外禁止粘贴到自身、当前父级或后代。
 */
export function mapPasteBlockedReason(
    document: MapDocument,
    nodeId: string,
    targetParentId: string,
    mode: "copy" | "cut",
): string | null {
    const node = document.nodes[nodeId];
    const parent = document.nodes[targetParentId];
    if (!node) {
        return "剪贴板中的节点已不存在";
    }
    if (!parent) {
        return "目标父级不存在";
    }
    if (node.fixed) {
        return "固定节点不能复制或移动";
    }
    if (isFixedStructureNodeType(node.type)) {
        return "固定结构节点不能复制或移动";
    }
    if (parent.type === "project") {
        return "根节点下只能保留四个固定分支";
    }
    if (mode === "cut") {
        if (node.id === parent.id) {
            return "不能粘贴到自身";
        }
        if (node.parentId === parent.id) {
            return "已在当前父级下";
        }
        if (node.parentId && isDescendantOf(buildMapIndex(document), parent.id, node.id)) {
            return "不能粘贴到自己的子节点下";
        }
    }
    if (!isChildTypeAllowed(parent.type, node.type)) {
        return `「${typeLabel(parent.type)}」不能包含「${typeLabel(node.type)}」`;
    }
    return null;
}

/** 剪切粘贴：只移动原子树，保留全部链接；名称冲突时唯一化。 */
export function buildMapCutPastePlan(
    document: MapDocument,
    nodeId: string,
    targetParentId: string,
): MapPastePlan | null {
    const node = document.nodes[nodeId];
    if (!node || mapPasteBlockedReason(document, nodeId, targetParentId, "cut")) {
        return null;
    }
    const index = buildMapIndex(document);
    const siblings = childrenOf(index, targetParentId).filter((sibling) => sibling.id !== node.id);
    let rootName = node.name;
    if (
        !isMapRefType(node.type) &&
        siblings.some(
            (sibling) =>
                !isMapRefType(sibling.type) && normalizeNodeName(sibling.name) === normalizeNodeName(node.name),
        )
    ) {
        rootName = suggestMapNodeName(document, targetParentId, node.name);
    }
    const ops: MapOp[] = [];
    if (rootName !== node.name) {
        ops.push({ op: "update", id: node.id, set: { name: rootName } });
    }
    ops.push({ op: "move", id: node.id, parentId: targetParentId });
    return {
        ops,
        rootId: node.id,
        rootName,
        nodeCount: 1 + descendantsOf(index, node.id).length,
    };
}

/** 实例节点 → 引用类型的映射；当前只覆盖功能模块与用户界面。 */
const INSTANCE_REF_PASTE_TYPES: Partial<Record<MapNodeType, MapRefNodeType>> = {
    functionModule: "functionModuleRef",
    ui: "uiRef",
};

/**
 * 判断实例节点粘贴到目标父级时是否应转换为引用。
 * 仅当目标父级不能直接容纳实例、但能容纳对应引用类型时返回引用类型。
 */
export function mapReferencePasteType(
    document: MapDocument,
    nodeId: string,
    targetParentId: string,
): MapRefNodeType | null {
    const node = document.nodes[nodeId];
    const parent = document.nodes[targetParentId];
    if (!node || !parent || node.fixed || isFixedStructureNodeType(node.type)) {
        return null;
    }
    const refType = INSTANCE_REF_PASTE_TYPES[node.type];
    if (!refType) {
        return null;
    }
    // 目标本身能直接容纳实例时走普通粘贴/移动，不做隐式转换。
    if (isChildTypeAllowed(parent.type, node.type)) {
        return null;
    }
    return isChildTypeAllowed(parent.type, refType) ? refType : null;
}

/**
 * 把模块/界面实例粘贴为引用：实例保留在原位，只在目标父级下新增引用节点。
 * 返回 null 表示目标不接受该引用或节点不可引用。
 */
export function buildMapReferencePastePlan(
    document: MapDocument,
    nodeId: string,
    targetParentId: string,
    id: string = createMapNodeId(),
): (MapPastePlan & { refType: MapRefNodeType; instanceId: string }) | null {
    const refType = mapReferencePasteType(document, nodeId, targetParentId);
    const node = document.nodes[nodeId];
    if (!refType || !node) {
        return null;
    }
    const index = buildMapIndex(document);
    if (targetParentId === nodeId || (node.parentId !== null && isDescendantOf(index, targetParentId, nodeId))) {
        return null;
    }
    return {
        ops: [buildMapRefOp(document, targetParentId, refType, nodeId, id)],
        rootId: id,
        rootName: node.name,
        nodeCount: 1,
        refType,
        instanceId: nodeId,
    };
}

/* ---------- 链接创建 / 删除辅助 ---------- */

export const MAP_LINK_TYPE_ORDER: readonly MapLinkType[] = ["navigates", "reads", "writes", "crud", "fk"];

const MAP_LINK_TYPE_HINTS: Record<MapLinkType, string> = {
    navigates: "入口界面引用之间的跳转",
    reads: "用户界面读取的数据表",
    writes: "用户界面写入的数据表",
    crud: "功能模块对数据表增删改查",
    fk: "数据表之间的外键关系",
};

export interface MapLinkTypeOption {
    type: MapLinkType;
    label: string;
    hint: string;
    disabled: boolean;
    /** 禁用原因；可用类型为 null。 */
    reason: string | null;
    targetCount: number;
}

function walkDocumentNodes(document: MapDocument, index: ReturnType<typeof buildMapIndex>): MapNode[] {
    const rows: MapNode[] = [];
    const seen = new Set<string>();
    const walk = (id: string): void => {
        const node = document.nodes[id];
        if (!node || seen.has(id)) {
            return;
        }
        seen.add(id);
        rows.push(node);
        for (const child of childrenOf(index, id)) {
            walk(child.id);
        }
    };
    walk(document.rootId);
    // 容错：历史数据里可能存在环或游离节点，目标选择器仍应能列出它们。
    for (const node of Object.values(document.nodes)) {
        if (!seen.has(node.id)) {
            seen.add(node.id);
            rows.push(node);
        }
    }
    return rows;
}

function nodePathText(index: ReturnType<typeof buildMapIndex>, nodeId: string): string {
    const names: string[] = [];
    const seen = new Set<string>();
    let current = index.byId.get(nodeId);
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        names.unshift(current.name);
        current = current.parentId ? index.byId.get(current.parentId) : undefined;
    }
    return names.join(" / ");
}

/** 当前节点可作为起点的链接类型；禁用项保留原因，供菜单与弹层复用。 */
export function listMapLinkTypeOptions(document: MapDocument, nodeId: string): MapLinkTypeOption[] {
    const node = document.nodes[nodeId];
    if (!node) {
        return [];
    }
    const index = buildMapIndex(document);
    const candidates = walkDocumentNodes(document, index).filter((item) => item.id !== nodeId);
    return MAP_LINK_TYPE_ORDER.map((type) => {
        const rule = getLinkEndpointRule(type);
        const label = MAP_LINK_TYPE_LABELS[type];
        const fromAllowed = rule.from.includes(node.type);
        const targetCount = fromAllowed ? candidates.filter((item) => rule.to.includes(item.type)).length : 0;
        let reason: string | null = null;
        if (node.fixed) {
            reason = "固定节点不可编辑链接";
        } else if (!fromAllowed) {
            reason = `「${typeLabel(node.type)}」不能作为「${label}」链接的起点`;
        } else if (targetCount === 0) {
            reason = "当前总图没有可连接的目标节点";
        }
        return {
            type,
            label,
            hint: MAP_LINK_TYPE_HINTS[type],
            disabled: reason !== null,
            reason,
            targetCount,
        };
    });
}

export interface MapLinkTargetOption {
    node: MapNode;
    path: string;
    lane: MapLaneId;
    /** 目标与起点不在同一泳道，用于提示跨模型关系。 */
    crossModel: boolean;
    duplicate: boolean;
}

/** 目标选择器：按链接类型过滤端点，并标记跨模型/已存在同类型链接。 */
export function listMapLinkTargets(document: MapDocument, nodeId: string, type: MapLinkType): MapLinkTargetOption[] {
    const node = document.nodes[nodeId];
    if (!node) {
        return [];
    }
    const rule = getLinkEndpointRule(type);
    if (!rule.from.includes(node.type)) {
        return [];
    }
    const index = buildMapIndex(document);
    const sourceLane = resolveMapLane(index, node) ?? "unassigned";
    const duplicateTargets = new Set(
        Object.values(document.links)
            .filter((link) => link.type === type && link.from === nodeId)
            .map((link) => link.to),
    );
    return walkDocumentNodes(document, index)
        .filter((item) => item.id !== nodeId && rule.to.includes(item.type))
        .map((item) => {
            const lane = resolveMapLane(index, item) ?? "unassigned";
            return {
                node: item,
                path: nodePathText(index, item.id),
                lane,
                crossModel: lane !== sourceLane,
                duplicate: duplicateTargets.has(item.id),
            };
        });
}

export function findMapDuplicateLink(
    document: MapDocument,
    type: MapLinkType,
    from: string,
    to: string,
): MapLink | null {
    return (
        Object.values(document.links).find((link) => link.type === type && link.from === from && link.to === to) ?? null
    );
}

export interface MapLinkDraft {
    type: MapLinkType;
    from: string;
    to: string;
}

/** 提交前的端点/重复校验；返回可展示的中文原因。 */
export function validateMapLinkDraft(document: MapDocument, draft: MapLinkDraft): string | null {
    const from = document.nodes[draft.from];
    const to = document.nodes[draft.to];
    if (!from || !to) {
        return "链接端点不存在";
    }
    if (from.id === to.id) {
        return "不能连接节点自身";
    }
    if (!isLinkEndpointAllowed(draft.type, from.type, to.type)) {
        return `「${MAP_LINK_TYPE_LABELS[draft.type]}」不能连接「${typeLabel(from.type)}」与「${typeLabel(to.type)}」`;
    }
    if (findMapDuplicateLink(document, draft.type, draft.from, draft.to)) {
        return "同类型链接已存在";
    }
    return null;
}

export interface MapCreateLinkInput {
    type: MapLinkType;
    from: string;
    to: string;
    props?: Record<string, unknown>;
}

export function buildMapCreateLinkOp(
    document: MapDocument,
    input: MapCreateLinkInput,
    createLinkId: () => string = createMapLinkId,
): Extract<MapOp, { op: "link" }> {
    const used = new Set(Object.keys(document.links));
    let id = createLinkId();
    for (let guard = 0; guard < 32 && used.has(id); guard += 1) {
        id = createLinkId();
    }
    return {
        op: "link",
        link: {
            id,
            type: input.type,
            from: input.from,
            to: input.to,
            props: { ...(input.props ?? {}) },
        },
    };
}

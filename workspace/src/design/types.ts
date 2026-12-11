/** 总图领域类型（02 §4、03 §10）。 */

export const MAP_SCHEMA_VERSION = 3 as const;

/** 三图 + 独立实例 + 明细文件的存储版本；旧单文件总图不再支持。 */
export const MAP_STORAGE_VERSION = 2 as const;

export const MAP_ROOT_ID = "n_root";
export const MAP_INSTANCE_BRANCH_ID = "n_instances";

export type MapNodeType =
    | "project"
    | "functionModel"
    | "functionGroup"
    | "functionModule"
    | "functionModuleRef"
    | "functionPoint"
    | "functionBrief"
    | "acceptanceCriteria"
    | "functionPointText"
    | "processingLogic"
    | "processingInput"
    | "processingOutput"
    | "processingStep"
    | "functionPointRef"
    | "ui"
    | "uiRef"
    | "uiParams"
    | "uiInputParam"
    | "uiOutputParam"
    | "uiVariable"
    | "uiRules"
    | "uiEvents"
    | "uiMethod"
    | "uiLayout"
    | "uiText"
    | "entryModel"
    | "entryGroup"
    | "instanceModel"
    | "dbModel"
    | "database"
    | "table"
    | "column"
    | "index";

/** 引用节点：只保存目标实例 id，不拥有目标内容。 */
export type MapRefNodeType = "functionModuleRef" | "uiRef" | "functionPointRef";

export type MapLinkType = "navigates" | "reads" | "writes" | "crud" | "fk";

export type MapActor = "user" | "agent" | "system";

/** 固定分支定义；根节点单独由 MAP_ROOT_ID 描述。 */
export const MAP_FIXED_BRANCHES = [
    { id: "n_func", type: "functionModel", name: "功能模型", order: 0, hidden: false },
    { id: "n_entry", type: "entryModel", name: "入口模型", order: 1, hidden: false },
    { id: "n_db", type: "dbModel", name: "库表模型", order: 2, hidden: false },
    { id: MAP_INSTANCE_BRANCH_ID, type: "instanceModel", name: "设计实例", order: 3, hidden: true },
] as const;

/** 画布/树中可见的三个固定分支（隐藏的实例库单独按需展开）。 */
export const MAP_VISIBLE_BRANCHES = MAP_FIXED_BRANCHES.filter((branch) => !branch.hidden);

export interface MapNodeMeta {
    code: string;
    status: string;
    version: string;
    description: string;
    tags: string[];
}

export interface MapNode {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string | null;
    order: number;
    fixed: boolean;
    props: Record<string, unknown>;
    meta: MapNodeMeta;
    createdAt: string;
    updatedAt: string;
}

export interface MapLink {
    id: string;
    type: MapLinkType;
    from: string;
    to: string;
    props: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
}

export interface MapDocument {
    schemaVersion: typeof MAP_SCHEMA_VERSION;
    revision: number;
    rootId: string;
    updatedAt: string;
    nodes: Record<string, MapNode>;
    links: Record<string, MapLink>;
}

export interface NewMapNode {
    /** 省略时由服务生成 `n_` + ULID。 */
    id?: string;
    type: MapNodeType;
    name: string;
    props?: Record<string, unknown>;
    meta?: Partial<MapNodeMeta>;
    /** 只允许迁移/恢复使用；普通新增固定为 false。 */
    fixed?: boolean;
    order?: number;
}

export interface NewMapLink {
    /** 省略时由服务生成 `l_` + ULID。 */
    id?: string;
    type: MapLinkType;
    from: string;
    to: string;
    props?: Record<string, unknown>;
}

export type MapOp =
    | { op: "add"; parentId: string; node: NewMapNode; index?: number }
    | { op: "update"; id: string; set: MapNodeUpdate }
    | { op: "move"; id: string; parentId: string; index?: number }
    | { op: "remove"; id: string; cascade?: boolean }
    | { op: "link"; link: NewMapLink }
    | { op: "unlink"; id: string };

export interface MapNodeUpdate {
    name?: string;
    type?: MapNodeType;
    props?: Record<string, unknown>;
    meta?: Partial<MapNodeMeta>;
    order?: number;
}

export interface MapPatchInput {
    ops: MapOp[];
    message?: string;
    /** 单图写入范围；AI/用户写入必须提供。 */
    scope?: MapWriteScope;
}

export type MapValidationRule =
    | "E-01"
    | "E-02"
    | "E-03"
    | "E-04"
    | "E-05"
    | "E-07"
    | "E-10"
    | "E-11"
    | "E-12"
    | "E-13"
    | "E-14"
    | "E-15"
    | "E-16"
    | "E-17"
    | "E-18"
    | "E-19"
    | "E-PROPS"
    | "W-01"
    | "W-02"
    | "W-03"
    | "W-04"
    | "W-05"
    | "W-06"
    | "W-07"
    | "W-08"
    | "W-09";

export type MapValidationSeverity = "error" | "warning";

export interface MapValidationIssue {
    rule: MapValidationRule;
    severity: MapValidationSeverity;
    message: string;
    /** 用于界面定位，例如 `nodes.n_x.name`。 */
    path: string;
    nodeId?: string;
    linkId?: string;
    field?: string;
}

export interface MapValidationCounts {
    nodes: number;
    links: number;
    byType: Partial<Record<MapNodeType, number>>;
    errors: number;
    warnings: number;
}

export interface MapValidationReport {
    ok: boolean;
    strict: boolean;
    errors: MapValidationIssue[];
    warnings: MapValidationIssue[];
    counts: MapValidationCounts;
}

export interface MapNodeChange {
    id: string;
    before: MapNode;
    after: MapNode;
}

export interface MapLinkChange {
    id: string;
    before: MapLink;
    after: MapLink;
}

export interface MapDiff {
    addedNodes: MapNode[];
    updatedNodes: MapNodeChange[];
    removedNodes: MapNode[];
    addedLinks: MapLink[];
    updatedLinks: MapLinkChange[];
    removedLinks: MapLink[];
}

export interface MapDiffSummary {
    added: number;
    updated: number;
    removed: number;
    linksAdded: number;
    linksUpdated: number;
    linksRemoved: number;
    total: number;
}

export interface MapPatchPreview {
    before: MapDocument;
    after: MapDocument;
    diff: MapDiff;
    errors: MapValidationIssue[];
    introducedErrors: MapValidationIssue[];
    warnings: MapValidationIssue[];
    revision: number;
    stamp: MapStoreStamp;
}

export type MapTextExportFormat = "json" | "markdown" | "mermaid" | "ddl";
export type MapExportFormat = MapTextExportFormat | "png";
export type MapExportScope = "all" | "function" | "entry" | "table";

export interface MapExportResult {
    format: MapTextExportFormat;
    content: string;
    extension: string;
    fileName: string;
}

export interface PatchResult {
    revision: number;
    before: MapDocument;
    after: MapDocument;
    diff: MapDiff;
    errors: MapValidationIssue[];
    warnings: MapValidationIssue[];
    actor: MapActor;
    message?: string;
}

export interface MapCommitSummary {
    revision: number;
    createdAt: string;
    actor: MapActor;
    label: string;
    nodeCount: number;
    linkCount: number;
    changedNodes: number;
    changedLinks: number;
}

export type MapNodeHistoryChangeKind = "added" | "updated" | "moved" | "removed" | "linked" | "unlinked";

export interface MapNodeHistoryChange {
    kind: MapNodeHistoryChangeKind;
    summary: string;
}

export interface MapNodeHistoryEntry {
    revision: number;
    createdAt: string;
    actor: MapActor;
    label: string;
    changes: MapNodeHistoryChange[];
}

export interface MapHistoryIndex {
    version: 1;
    items: MapCommitSummary[];
}

export interface MapStoreStamp {
    mtimeMs: number;
    size: number;
    hash: string;
}

export interface MapStoreSnapshot {
    document: MapDocument;
    stamp: MapStoreStamp;
}

/** 三图存储：功能图、入口图、库表图。 */
export type MapGraphKind = "function" | "entry" | "database";

/** 单图写入范围；总览没有单图范围，视为只读。 */
export type MapWriteScope = "function" | "entry" | "table";

/** 明细文件类型：功能模块、功能点、界面、数据库、数据表。 */
export type MapDetailKind = "module" | "functionPoint" | "ui" | "database" | "table";

/** 独立实例根：功能模块与用户界面。 */
export type MapInstanceRootType = Extract<MapNodeType, "functionModule" | "ui">;

export interface MapDetailRef {
    nodeId: string;
    /** 相对 design 目录的 POSIX 路径。 */
    file: string;
}

export interface MapInstanceIndex {
    /** 固定分支 n_instances，本身不参与图编辑。 */
    branch: MapNode;
    /** 模块/界面实例根文件；实例根都直接挂在 n_instances 下。 */
    items: MapDetailRef[];
}

/** design/map.json：根节点、三张图文件引用与实例索引。 */
export interface MapManifest {
    schemaVersion: typeof MAP_SCHEMA_VERSION;
    storageVersion: typeof MAP_STORAGE_VERSION;
    revision: number;
    updatedAt: string;
    root: MapNode;
    graphs: Record<MapGraphKind, string>;
    instances: MapInstanceIndex;
}

/** 单张图文件：本图分支、结构节点、明细引用与归属本图的链接。 */
export interface MapGraphFragment {
    schemaVersion: typeof MAP_SCHEMA_VERSION;
    storageVersion: typeof MAP_STORAGE_VERSION;
    kind: MapGraphKind;
    branch: MapNode;
    nodes: Record<string, MapNode>;
    details: MapDetailRef[];
    links: Record<string, MapLink>;
}

/** 明细文件：模块/功能点/界面/数据库/表及其直属内容。 */
export interface MapDetailFragment {
    schemaVersion: typeof MAP_SCHEMA_VERSION;
    storageVersion: typeof MAP_STORAGE_VERSION;
    kind: MapDetailKind;
    node: MapNode;
    nodes: Record<string, MapNode>;
    details: MapDetailRef[];
    links: Record<string, MapLink>;
}

export interface MapStorageSnapshot {
    document: MapDocument;
    stamp: MapStoreStamp;
    /** 相对 design 目录的 POSIX 路径 → 文件内容。 */
    files: Record<string, string>;
}

export interface MapSummaryNode {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string | null;
    childCount: number;
    fixed: boolean;
}

export interface MapSummary {
    revision: number;
    nodeCount: number;
    linkCount: number;
    byType: Partial<Record<MapNodeType, number>>;
    root: MapSummaryNode | null;
    branches: Array<MapSummaryNode & { count: number }>;
    recent: MapSummaryNode[];
    validation?: { errors: number; warnings: number };
}

export interface MapTreeNode {
    node: MapNode;
    children: MapTreeNode[];
}

export interface MapNodeDetail {
    node: MapNode;
    path: MapNode[];
    children: MapNode[];
    incoming: MapLink[];
    outgoing: MapLink[];
    validation?: MapValidationIssue[];
}

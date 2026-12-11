import { MAP_SCHEMA_VERSION, type MapLinkType, type MapNodeType } from "../../design/types";
import type { WorkspaceTemplateId } from "./schema";

export { MAP_SCHEMA_VERSION };
export type { MapNodeType };
export const MAP_ROOT_ID = "n_root";

export interface InitialMapNodeMeta {
    code: string;
    status: "draft";
    version: string;
    description: string;
    tags: string[];
}

export interface InitialMapNode {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string | null;
    order: number;
    fixed: boolean;
    props: Record<string, unknown>;
    meta: InitialMapNodeMeta;
    createdAt: string;
    updatedAt: string;
}

export interface InitialMapDocument {
    schemaVersion: typeof MAP_SCHEMA_VERSION;
    revision: number;
    rootId: string;
    updatedAt: string;
    nodes: Record<string, InitialMapNode>;
    links: Record<string, InitialMapLink>;
}

export interface InitialMapLink {
    id: string;
    type: MapLinkType;
    from: string;
    to: string;
    props: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
}

export interface InitialMapInput {
    name: string;
    description?: string;
    tags?: string[];
    now: Date;
    /** 默认 blank：只生成根节点与四个固定分支。 */
    template?: WorkspaceTemplateId;
}

export interface WorkspaceTemplateSummary {
    id: Exclude<WorkspaceTemplateId, "blank">;
    name: string;
    description: string;
}

/** 供界面展示的模板列表；节点定义在下方 TEMPLATE_NODES。 */
export const WORKSPACE_TEMPLATES: readonly WorkspaceTemplateSummary[] = [
    {
        id: "web-admin",
        name: "Web 管理后台",
        description: "用户与权限、内容管理、审计日志，附带管理后台界面与数据表。",
    },
    {
        id: "mobile-app",
        name: "移动应用",
        description: "首页导航、离线缓存、消息通知，附带移动端界面与数据表。",
    },
];

interface TemplateNodeSpec {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string;
    description: string;
    /** 存储文件名使用的 CODE；模块/功能点/界面/数据库/表必填。 */
    code?: string;
    props?: Record<string, unknown>;
}

const TEMPLATE_NODES: Record<Exclude<WorkspaceTemplateId, "blank">, readonly TemplateNodeSpec[]> = {
    "web-admin": [
        // 功能图：业务分组下并列引用模块与界面。
        {
            id: "t_web_group_users",
            type: "functionGroup",
            name: "用户与权限",
            parentId: "n_func",
            description: "账号、角色、菜单权限与会话管理。",
        },
        {
            id: "t_web_ref_module_users",
            type: "functionModuleRef",
            name: "用户与权限模块",
            parentId: "t_web_group_users",
            description: "引用功能模块实例。",
            props: { instanceId: "t_web_module_users" },
        },
        {
            id: "t_web_ref_func_ui_users",
            type: "uiRef",
            name: "用户与权限页",
            parentId: "t_web_group_users",
            description: "引用用户界面实例。",
            props: { instanceId: "t_web_ui_users" },
        },
        {
            id: "t_web_group_content",
            type: "functionGroup",
            name: "内容管理",
            parentId: "n_func",
            description: "内容录入、审核、发布与版本回溯。",
        },
        {
            id: "t_web_ref_module_content",
            type: "functionModuleRef",
            name: "内容管理模块",
            parentId: "t_web_group_content",
            description: "引用功能模块实例。",
            props: { instanceId: "t_web_module_content" },
        },
        {
            id: "t_web_ref_func_ui_content",
            type: "uiRef",
            name: "内容管理页",
            parentId: "t_web_group_content",
            description: "引用用户界面实例。",
            props: { instanceId: "t_web_ui_content" },
        },
        {
            id: "t_web_group_audit",
            type: "functionGroup",
            name: "审计与日志",
            parentId: "n_func",
            description: "操作日志、登录审计与异常告警。",
        },
        {
            id: "t_web_ref_module_audit",
            type: "functionModuleRef",
            name: "审计与日志模块",
            parentId: "t_web_group_audit",
            description: "引用功能模块实例。",
            props: { instanceId: "t_web_module_audit" },
        },
        {
            id: "t_web_ref_func_ui_audit",
            type: "uiRef",
            name: "审计与日志页",
            parentId: "t_web_group_audit",
            description: "引用用户界面实例。",
            props: { instanceId: "t_web_ui_audit" },
        },
        // 实例库：功能模块与界面都是独立实例。
        {
            id: "t_web_module_users",
            type: "functionModule",
            name: "用户与权限模块",
            parentId: "n_instances",
            description: "用户、角色与权限校验的后端接口。",
            code: "UserController",
        },
        {
            id: "t_web_module_content",
            type: "functionModule",
            name: "内容管理模块",
            parentId: "n_instances",
            description: "内容增删改查、审核与发布接口。",
            code: "ContentController",
        },
        {
            id: "t_web_module_audit",
            type: "functionModule",
            name: "审计与日志模块",
            parentId: "n_instances",
            description: "日志查询、审计导出与告警接口。",
            code: "AuditController",
        },
        {
            id: "t_web_ui_users",
            type: "ui",
            name: "用户与权限页",
            parentId: "n_instances",
            description: "用户列表、角色分配与权限配置。",
            code: "UserAdmin",
            props: { route: "/users", layout: "table", auth: "login" },
        },
        {
            id: "t_web_ui_content",
            type: "ui",
            name: "内容管理页",
            parentId: "n_instances",
            description: "内容列表、编辑器与审核面板。",
            code: "ContentAdmin",
            props: { route: "/content", layout: "table", auth: "login" },
        },
        {
            id: "t_web_ui_audit",
            type: "ui",
            name: "审计与日志页",
            parentId: "n_instances",
            description: "操作日志、登录审计与告警列表。",
            code: "AuditAdmin",
            props: { route: "/audit", layout: "table", auth: "login" },
        },
        // 入口图：业务分组下直接引用界面实例。
        {
            id: "t_web_entry_group_admin",
            type: "entryGroup",
            name: "管理后台",
            parentId: "n_entry",
            description: "面向管理员的 Web 工作台。",
        },
        {
            id: "t_web_ref_entry_ui_users",
            type: "uiRef",
            name: "用户与权限页",
            parentId: "t_web_entry_group_admin",
            description: "引用用户界面实例。",
            props: { instanceId: "t_web_ui_users" },
        },
        {
            id: "t_web_ref_entry_ui_content",
            type: "uiRef",
            name: "内容管理页",
            parentId: "t_web_entry_group_admin",
            description: "引用用户界面实例。",
            props: { instanceId: "t_web_ui_content" },
        },
        {
            id: "t_web_ref_entry_ui_audit",
            type: "uiRef",
            name: "审计与日志页",
            parentId: "t_web_entry_group_admin",
            description: "引用用户界面实例。",
            props: { instanceId: "t_web_ui_audit" },
        },
        // 库表图：R1 保持不变。
        {
            id: "t_web_db_main",
            type: "database",
            name: "业务库",
            parentId: "n_db",
            description: "管理后台的业务主库。",
            props: { dbms: "MYSQL", code: "main" },
        },
        {
            id: "t_web_db_user",
            type: "table",
            name: "用户表",
            parentId: "t_web_db_main",
            description: "账号、状态与最近登录信息。",
            code: "sys_user",
            props: { physicalName: "sys_user" },
        },
        {
            id: "t_web_db_role",
            type: "table",
            name: "角色表",
            parentId: "t_web_db_main",
            description: "角色定义与权限集合。",
            code: "sys_role",
            props: { physicalName: "sys_role" },
        },
        {
            id: "t_web_db_audit",
            type: "table",
            name: "审计日志表",
            parentId: "t_web_db_main",
            description: "操作类型、对象、结果与时间。",
            code: "sys_audit_log",
            props: { physicalName: "sys_audit_log" },
        },
    ],
    "mobile-app": [
        {
            id: "t_mobile_group_home",
            type: "functionGroup",
            name: "首页与导航",
            parentId: "n_func",
            description: "首页信息流、底部导航与页面跳转。",
        },
        {
            id: "t_mobile_ref_module_home",
            type: "functionModuleRef",
            name: "首页与导航模块",
            parentId: "t_mobile_group_home",
            description: "引用功能模块实例。",
            props: { instanceId: "t_mobile_module_home" },
        },
        {
            id: "t_mobile_ref_func_ui_home",
            type: "uiRef",
            name: "首页",
            parentId: "t_mobile_group_home",
            description: "引用用户界面实例。",
            props: { instanceId: "t_mobile_ui_home" },
        },
        {
            id: "t_mobile_group_offline",
            type: "functionGroup",
            name: "离线缓存",
            parentId: "n_func",
            description: "本地缓存、断网重试与同步冲突处理。",
        },
        {
            id: "t_mobile_ref_module_offline",
            type: "functionModuleRef",
            name: "离线缓存模块",
            parentId: "t_mobile_group_offline",
            description: "引用功能模块实例。",
            props: { instanceId: "t_mobile_module_offline" },
        },
        {
            id: "t_mobile_ref_func_ui_offline",
            type: "uiRef",
            name: "离线内容",
            parentId: "t_mobile_group_offline",
            description: "引用用户界面实例。",
            props: { instanceId: "t_mobile_ui_offline" },
        },
        {
            id: "t_mobile_group_notify",
            type: "functionGroup",
            name: "消息通知",
            parentId: "n_func",
            description: "站内消息、推送令牌与已读状态。",
        },
        {
            id: "t_mobile_ref_module_notify",
            type: "functionModuleRef",
            name: "消息通知模块",
            parentId: "t_mobile_group_notify",
            description: "引用功能模块实例。",
            props: { instanceId: "t_mobile_module_notify" },
        },
        {
            id: "t_mobile_ref_func_ui_notify",
            type: "uiRef",
            name: "消息中心",
            parentId: "t_mobile_group_notify",
            description: "引用用户界面实例。",
            props: { instanceId: "t_mobile_ui_notify" },
        },
        {
            id: "t_mobile_module_home",
            type: "functionModule",
            name: "首页与导航模块",
            parentId: "n_instances",
            description: "首页信息流与导航配置接口。",
            code: "HomeController",
        },
        {
            id: "t_mobile_module_offline",
            type: "functionModule",
            name: "离线缓存模块",
            parentId: "n_instances",
            description: "缓存读写、重试与同步接口。",
            code: "OfflineController",
        },
        {
            id: "t_mobile_module_notify",
            type: "functionModule",
            name: "消息通知模块",
            parentId: "n_instances",
            description: "推送注册、消息拉取与已读接口。",
            code: "NotifyController",
        },
        {
            id: "t_mobile_ui_home",
            type: "ui",
            name: "首页",
            parentId: "n_instances",
            description: "信息流、搜索与底部导航。",
            code: "HomePage",
            props: { route: "/home", layout: "feed", auth: "none" },
        },
        {
            id: "t_mobile_ui_offline",
            type: "ui",
            name: "离线内容",
            parentId: "n_instances",
            description: "离线内容列表与下载状态。",
            code: "OfflinePage",
            props: { route: "/offline", layout: "list", auth: "none" },
        },
        {
            id: "t_mobile_ui_notify",
            type: "ui",
            name: "消息中心",
            parentId: "n_instances",
            description: "站内消息列表与已读操作。",
            code: "MessageCenter",
            props: { route: "/messages", layout: "list", auth: "login" },
        },
        {
            id: "t_mobile_entry_group_app",
            type: "entryGroup",
            name: "移动客户端",
            parentId: "n_entry",
            description: "iOS 与 Android 共用的移动端入口。",
        },
        {
            id: "t_mobile_ref_entry_ui_home",
            type: "uiRef",
            name: "首页",
            parentId: "t_mobile_entry_group_app",
            description: "引用用户界面实例。",
            props: { instanceId: "t_mobile_ui_home" },
        },
        {
            id: "t_mobile_ref_entry_ui_offline",
            type: "uiRef",
            name: "离线内容",
            parentId: "t_mobile_entry_group_app",
            description: "引用用户界面实例。",
            props: { instanceId: "t_mobile_ui_offline" },
        },
        {
            id: "t_mobile_ref_entry_ui_notify",
            type: "uiRef",
            name: "消息中心",
            parentId: "t_mobile_entry_group_app",
            description: "引用用户界面实例。",
            props: { instanceId: "t_mobile_ui_notify" },
        },
        {
            id: "t_mobile_db_local",
            type: "database",
            name: "本地库",
            parentId: "n_db",
            description: "移动端使用的本地数据库。",
            props: { dbms: "SQLITE", code: "local" },
        },
        {
            id: "t_mobile_db_cache",
            type: "table",
            name: "本地缓存表",
            parentId: "t_mobile_db_local",
            description: "离线数据的键、值与过期时间。",
            code: "local_cache",
            props: { physicalName: "local_cache" },
        },
        {
            id: "t_mobile_db_settings",
            type: "table",
            name: "用户设置表",
            parentId: "t_mobile_db_local",
            description: "主题、语言与通知偏好。",
            code: "user_settings",
            props: { physicalName: "user_settings" },
        },
        {
            id: "t_mobile_db_notify",
            type: "table",
            name: "通知记录表",
            parentId: "t_mobile_db_local",
            description: "推送标题、载荷、送达与已读时间。",
            code: "notification",
            props: { physicalName: "notification" },
        },
    ],
};

export const FIXED_BRANCHES = [
    { id: "n_func", type: "functionModel", name: "功能模型", order: 0 },
    { id: "n_entry", type: "entryModel", name: "入口模型", order: 1 },
    { id: "n_db", type: "dbModel", name: "库表模型", order: 2 },
    { id: "n_instances", type: "instanceModel", name: "设计实例", order: 3 },
] as const;

function createNode(input: InitialMapNode): InitialMapNode {
    return input;
}

/** 新建 design 工作区的初始总图：根节点 + 四个固定分支（02 §4.2）。 */
export function createInitialMapDocument(input: InitialMapInput): InitialMapDocument {
    const timestamp = input.now.toISOString();
    const tags = [...(input.tags ?? [])];
    const rootMeta: InitialMapNodeMeta = {
        code: "",
        status: "draft",
        version: "1.0",
        description: input.description ?? "",
        tags,
    };
    const branchMeta = (): InitialMapNodeMeta => ({
        code: "",
        status: "draft",
        version: "1.0",
        description: "",
        tags: [],
    });

    const nodes: Record<string, InitialMapNode> = {
        [MAP_ROOT_ID]: createNode({
            id: MAP_ROOT_ID,
            type: "project",
            name: input.name,
            parentId: null,
            order: 0,
            fixed: true,
            props: {},
            meta: rootMeta,
            createdAt: timestamp,
            updatedAt: timestamp,
        }),
    };
    for (const branch of FIXED_BRANCHES) {
        nodes[branch.id] = createNode({
            id: branch.id,
            type: branch.type,
            name: branch.name,
            parentId: MAP_ROOT_ID,
            order: branch.order,
            fixed: true,
            props: {},
            meta: branchMeta(),
            createdAt: timestamp,
            updatedAt: timestamp,
        });
    }

    const template = input.template ?? "blank";
    if (template !== "blank") {
        const orders = new Map<string, number>();
        for (const spec of TEMPLATE_NODES[template]) {
            const order = orders.get(spec.parentId) ?? 0;
            orders.set(spec.parentId, order + 1);
            nodes[spec.id] = createNode({
                id: spec.id,
                type: spec.type,
                name: spec.name,
                parentId: spec.parentId,
                order,
                fixed: false,
                props: { ...(spec.props ?? {}) },
                meta: {
                    code: spec.code ?? "",
                    status: "draft",
                    version: "1.0",
                    description: spec.description,
                    tags: [],
                },
                createdAt: timestamp,
                updatedAt: timestamp,
            });
        }
    }

    const links: Record<string, InitialMapLink> = {};

    return {
        schemaVersion: MAP_SCHEMA_VERSION,
        revision: 0,
        rootId: MAP_ROOT_ID,
        updatedAt: timestamp,
        nodes,
        links,
    };
}

export interface MapOverview {
    nodeCount: number;
    functionCount: number;
    entryCount: number;
    tableCount: number;
}

const BRANCH_COUNT_KEYS: Record<string, keyof Omit<MapOverview, "nodeCount">> = {
    n_func: "functionCount",
    n_entry: "entryCount",
    n_db: "tableCount",
};

/**
 * 统计总图里各分支的实体数量；根节点、固定分支、分组与引用节点不计入。
 * - functionCount：功能模块实例数量；
 * - entryCount：入口图中的界面引用（入口点）数量；
 * - tableCount：数据表数量。
 * 只做结构读取，不替代完整 schema 校验；输入损坏时返回 null。
 */
export function summarizeMapOverview(value: unknown): MapOverview | null {
    if (!isPlainObject(value) || !isPlainObject(value.nodes)) {
        return null;
    }
    const nodes = value.nodes;
    const rootId = typeof value.rootId === "string" ? value.rootId : "";
    const overview: MapOverview = {
        nodeCount: Object.keys(nodes).length,
        functionCount: 0,
        entryCount: 0,
        tableCount: 0,
    };

    const branchOf = (startId: string): keyof Omit<MapOverview, "nodeCount"> | null => {
        let current: string | null = startId;
        let guard = 0;
        while (current && guard < 1000) {
            const countKey = BRANCH_COUNT_KEYS[current];
            if (countKey) {
                return countKey;
            }
            const node: unknown = nodes[current];
            if (!isPlainObject(node) || typeof node.parentId !== "string") {
                return null;
            }
            current = node.parentId;
            guard += 1;
        }
        return null;
    };

    for (const [id, node] of Object.entries(nodes)) {
        if (id === rootId || BRANCH_COUNT_KEYS[id] || !isPlainObject(node)) {
            continue;
        }
        if (node.type === "functionModule") {
            overview.functionCount += 1;
        } else if (node.type === "table") {
            overview.tableCount += 1;
        } else if (node.type === "uiRef" && branchOf(id) === "entryCount") {
            overview.entryCount += 1;
        }
    }
    return overview;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 校验“新建/升级后”的固定结构：根节点唯一 + 四个固定分支类型/名称正确。
 * 允许后续新增其他节点，因此不限制根节点子节点总数。
 */
export function validateInitialMapDocument(value: unknown): string[] {
    const errors: string[] = [];
    if (!isPlainObject(value)) {
        return ["总图根节点必须是 JSON 对象"];
    }
    if (value.schemaVersion !== MAP_SCHEMA_VERSION) {
        errors.push(`schemaVersion 必须为 ${MAP_SCHEMA_VERSION}`);
    }
    if (typeof value.rootId !== "string" || !value.rootId) {
        errors.push("rootId 必须是非空字符串");
    }
    if (!isPlainObject(value.nodes)) {
        errors.push("nodes 必须是对象");
        return errors;
    }
    if (!isPlainObject(value.links)) {
        errors.push("links 必须是对象");
    }

    const nodes = value.nodes;
    const rootId = typeof value.rootId === "string" ? value.rootId : "";
    const root = nodes[rootId];
    if (!isPlainObject(root)) {
        errors.push(`缺少根节点：${rootId || "(空)"}`);
    } else {
        if (root.type !== "project") {
            errors.push("根节点类型必须是 project");
        }
        if (root.parentId !== null) {
            errors.push("根节点 parentId 必须为 null");
        }
        if (root.fixed !== true) {
            errors.push("根节点必须是固定节点");
        }
    }

    for (const branch of FIXED_BRANCHES) {
        const node = nodes[branch.id];
        if (!isPlainObject(node)) {
            errors.push(`缺少固定分支：${branch.name}（${branch.id}）`);
            continue;
        }
        if (node.type !== branch.type) {
            errors.push(`固定分支 ${branch.id} 类型必须是 ${branch.type}`);
        }
        if (node.name !== branch.name) {
            errors.push(`固定分支 ${branch.id} 名称必须是「${branch.name}」`);
        }
        if (node.parentId !== rootId) {
            errors.push(`固定分支 ${branch.id} 必须直接挂在根节点下`);
        }
        if (node.fixed !== true) {
            errors.push(`固定分支 ${branch.id} 必须是固定节点`);
        }
    }

    for (const [id, node] of Object.entries(nodes)) {
        if (!isPlainObject(node)) {
            errors.push(`节点 ${id} 必须是对象`);
            continue;
        }
        if (node.id !== id) {
            errors.push(`节点 ${id} 的 id 与键不一致`);
        }
    }

    const fixedChildren = Object.entries(nodes).filter(
        ([id, node]) => id !== rootId && isPlainObject(node) && node.parentId === rootId && node.fixed === true,
    );
    if (fixedChildren.length !== FIXED_BRANCHES.length) {
        errors.push(`根节点下必须恰好有 ${FIXED_BRANCHES.length} 个固定分支，实际 ${fixedChildren.length} 个`);
    }

    return errors;
}

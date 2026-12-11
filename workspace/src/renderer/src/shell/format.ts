import type { WorkspaceKind, WorkspaceSort, WorkspaceSummary } from "../../../shared/ipc";

export function greeting(now: Date = new Date()): string {
    const hour = now.getHours();
    if (hour < 6) {
        return "夜深了";
    }
    if (hour < 12) {
        return "上午好";
    }
    if (hour < 18) {
        return "下午好";
    }
    return "晚上好";
}

export function kindLabel(kind: WorkspaceKind): string {
    return kind === "design" ? "设计" : "普通";
}

export type WorkspaceKindFilter = "all" | WorkspaceKind;

export interface WorkspaceListFilter {
    query?: string;
    kind?: WorkspaceKindFilter;
    sort?: WorkspaceSort;
}

function timeValue(iso: string | null): number {
    if (!iso) {
        return 0;
    }
    const value = Date.parse(iso);
    return Number.isNaN(value) ? 0 : value;
}

function compareName(a: WorkspaceSummary, b: WorkspaceSummary): number {
    return a.name.localeCompare(b.name, "zh-Hans-CN", { sensitivity: "base" });
}

/** 欢迎页的客户端过滤与排序；与注册表 list 的搜索口径保持一致。 */
export function filterWorkspaces(
    items: readonly WorkspaceSummary[],
    options: WorkspaceListFilter = {},
): WorkspaceSummary[] {
    const tokens = (options.query ?? "").trim().toLowerCase().replaceAll("\\", "/").split(/\s+/).filter(Boolean);
    const kind = options.kind ?? "all";

    const filtered = items.filter((item) => {
        if (kind !== "all" && item.kind !== kind) {
            return false;
        }
        if (tokens.length === 0) {
            return true;
        }
        const haystack = [item.name, item.description, item.path, ...item.tags]
            .join("\n")
            .replaceAll("\\", "/")
            .toLowerCase();
        return tokens.every((token) => haystack.includes(token));
    });

    const sorted = [...filtered];
    const sort = options.sort ?? "recent";
    sorted.sort((a, b) => {
        if (sort === "name") {
            return compareName(a, b);
        }
        if (sort === "created") {
            const created = timeValue(b.createdAt) - timeValue(a.createdAt);
            return created !== 0 ? created : compareName(a, b);
        }
        const opened = timeValue(b.lastOpenedAt) - timeValue(a.lastOpenedAt);
        if (opened !== 0) {
            return opened;
        }
        const updated = timeValue(b.updatedAt) - timeValue(a.updatedAt);
        return updated !== 0 ? updated : compareName(a, b);
    });
    return sorted;
}

/**
 * 侧栏工作区顺序在一次会话内保持稳定。
 * 已有项沿用 order 中的顺序；本次新增的项按接口返回顺序追加。
 */
export function mergeWorkspaceOrder(items: readonly WorkspaceSummary[], order: readonly string[]): WorkspaceSummary[] {
    const remaining = new Map(items.map((item) => [item.id, item]));
    const merged: WorkspaceSummary[] = [];
    for (const id of order) {
        const item = remaining.get(id);
        if (item) {
            merged.push(item);
            remaining.delete(id);
        }
    }
    for (const item of items) {
        if (remaining.has(item.id)) {
            merged.push(item);
            remaining.delete(item.id);
        }
    }
    return merged;
}

/** 最近工作区列表的相对时间；仅用于展示，不参与排序。 */
export function formatRelativeTime(iso: string | null, now: Date = new Date()): string {
    if (!iso) {
        return "尚未打开";
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return "时间未知";
    }
    const diff = now.getTime() - date.getTime();
    if (diff < 0) {
        return "刚刚";
    }
    const minutes = Math.floor(diff / 60_000);
    if (minutes < 1) {
        return "刚刚";
    }
    if (minutes < 60) {
        return `${minutes} 分钟前`;
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        return `${hours} 小时前`;
    }
    const days = Math.floor(hours / 24);
    if (days < 7) {
        return `${days} 天前`;
    }
    const sameYear = date.getFullYear() === now.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return sameYear ? `${month} 月 ${day} 日` : `${date.getFullYear()} 年 ${month} 月 ${day} 日`;
}

/** 把向导里的父目录与名称拼成完整路径；不依赖 Node path。 */
export function joinWorkspacePath(parent: string, name: string, platform: string): string {
    const trimmed = parent.trim();
    if (platform === "win32") {
        return `${trimmed.replace(/[\\/]+$/, "")}\\${name.trim()}`;
    }
    return `${trimmed.replace(/\/+$/, "")}/${name.trim()}`;
}

/** 重命名只改显示名，不移动目录；比目录名校验更宽松，但仍禁止控制字符。 */
export function validateDisplayName(name: string): string | null {
    const value = name.trim();
    if (!value) {
        return "请输入显示名";
    }
    if (value.length > 120) {
        return "显示名不能超过 120 个字符";
    }
    if (/\p{Cc}/u.test(value)) {
        return "显示名不能包含控制字符";
    }
    return null;
}

/** 会话标题允许中英文与标点，但对齐 SESSION_TITLE_MAX 与控制字符限制。 */
export function validateSessionTitle(title: string): string | null {
    const value = title.trim();
    if (!value) {
        return "请输入会话标题";
    }
    if (Array.from(value).length > 120) {
        return "会话标题不能超过 120 个字符";
    }
    if (/\p{Cc}/u.test(value)) {
        return "会话标题不能包含控制字符";
    }
    return null;
}

/** Windows 文件名限制；名称同时用作目录名，避免意外创建多级目录。 */
export function validateWorkspaceName(name: string): string | null {
    const value = name.trim();
    if (!value) {
        return "请输入工作区名称";
    }
    if (value.length > 120) {
        return "名称不能超过 120 个字符";
    }
    if (value === "." || value === "..") {
        return "名称不能是 . 或 ..";
    }
    if (/[\\/:*?"<>|]/.test(value)) {
        return '名称不能包含 \\ / : * ? " < > |';
    }
    if (/\p{Cc}/u.test(value)) {
        return "名称不能包含控制字符";
    }
    return null;
}

/** 标签只用于检索，不参与目录名；限制长度、控制字符与重复。 */
export function validateTag(tag: string): string | null {
    const value = tag.trim();
    if (!value) {
        return "请输入标签";
    }
    if (value.length > 40) {
        return "标签不能超过 40 个字符";
    }
    if (/\p{Cc}/u.test(value)) {
        return "标签不能包含控制字符";
    }
    return null;
}

/** 从绝对路径取文件名，兼容 Windows 与 POSIX 分隔符。 */
export function workspaceFileName(filePath: string): string {
    const normalized = filePath.trim().replaceAll("\\", "/");
    return normalized.split("/").filter(Boolean).at(-1) ?? normalized;
}

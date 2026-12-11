import { basename, join, parse, resolve } from "node:path";
import { WorkspaceError } from "./errors";
import { stripControlCharacters } from "./text";

export interface WorkspaceRegistryPaths {
    home: string;
    registryFile: string;
    backupFile: string;
    lockFile: string;
    trashDir: string;
    trashIndexFile: string;
    trashIndexBackupFile: string;
}

/** 注册表、锁与回收目录都放在 MINDCODE_HOME 下（03 §9.1）。 */
export function resolveWorkspaceRegistryPaths(home: string): WorkspaceRegistryPaths {
    return {
        home,
        registryFile: join(home, "workspaces.json"),
        backupFile: join(home, "workspaces.json.bak"),
        lockFile: join(home, "workspaces.json.lock"),
        trashDir: join(home, "trash"),
        trashIndexFile: join(home, "trash", "index.json"),
        trashIndexBackupFile: join(home, "trash", "index.json.bak"),
    };
}

/** 路径统一用 `resolve` 归一化；存储原生分隔符，比较时再转 key。 */
export function normalizeWorkspacePath(input: string): string {
    const trimmed = input.trim();
    if (!trimmed) {
        throw new WorkspaceError("E_WS_INVALID", "工作区路径不能为空");
    }
    if (trimmed.includes("\0")) {
        throw new WorkspaceError("E_WS_INVALID", "工作区路径不能包含空字符", trimmed);
    }
    return resolve(trimmed);
}

/**
 * 路径去重 key：Windows 忽略大小写与分隔符差异；POSIX 保留大小写。
 * 只做字符串归一化，不访问磁盘，避免注册不存在的目录时失败。
 */
export function workspacePathKey(input: string, platform: NodeJS.Platform = process.platform): string {
    const normalized = normalizeWorkspacePath(input).replaceAll("\\", "/").replace(/\/+$/, "");
    const key = normalized || "/";
    return platform === "win32" ? key.toLowerCase() : key;
}

/** 同名工作区消歧：显示最后两级路径，例如 `design/cfuq-design`。 */
export function workspacePathHint(pathValue: string): string {
    const segments = normalizeWorkspacePath(pathValue).replaceAll("\\", "/").split("/").filter(Boolean);
    if (segments.length === 0) {
        return pathValue;
    }
    return segments.slice(-2).join("/");
}

/** 默认显示名取目录名；根目录或异常目录名回退到完整路径。 */
export function defaultWorkspaceName(pathValue: string): string {
    const normalized = normalizeWorkspacePath(pathValue);
    const name = stripControlCharacters(basename(normalized)).trim();
    if (name) {
        return name.slice(0, 120);
    }
    const fallback = stripControlCharacters(normalized).trim().slice(0, 120);
    return fallback || "未命名工作区";
}

export interface WorkspacePathGuardOptions {
    /** MindCode 数据目录；工作区不能是其本身或上级。 */
    home?: string;
    /** 回收目录；工作区不能位于其中。 */
    trashDir?: string;
    platform?: NodeJS.Platform;
}

/**
 * 防止把磁盘根目录、MindCode 数据目录或其上级、回收目录注册/移入回收站。
 * 这些路径一旦被 rename，可能破坏应用数据甚至整个磁盘结构。
 */
export function assertWorkspacePathAllowed(pathValue: string, options: WorkspacePathGuardOptions = {}): void {
    const platform = options.platform ?? process.platform;
    const targetKey = workspacePathKey(pathValue, platform);
    const rootKey = workspacePathKey(parse(pathValue).root, platform);
    if (targetKey === rootKey) {
        throw new WorkspaceError("E_WS_INVALID", "不能把磁盘根目录作为工作区", pathValue);
    }

    if (options.home) {
        const homeKey = workspacePathKey(options.home, platform);
        if (targetKey === homeKey || homeKey.startsWith(`${targetKey}/`)) {
            throw new WorkspaceError("E_WS_INVALID", "工作区不能是 MindCode 数据目录或其上级目录", pathValue);
        }
    }

    if (options.trashDir) {
        const trashKey = workspacePathKey(options.trashDir, platform);
        if (targetKey === trashKey || targetKey.startsWith(`${trashKey}/`)) {
            throw new WorkspaceError("E_WS_INVALID", "工作区不能位于回收目录内", pathValue);
        }
    }
}

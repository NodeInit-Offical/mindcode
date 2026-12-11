import { copyFileSync, readFileSync } from "node:fs";
import { atomicWriteFile } from "../../util/atomic-write";
import { normalizeWorkspacePath, workspacePathKey } from "./paths";
import type { WorkspaceRegistryPaths } from "./paths";
import {
    TRASH_INDEX_VERSION,
    type TrashEntry,
    WORKSPACE_REGISTRY_VERSION,
    type WorkspaceEntry,
    type WorkspaceWarning,
    createWorkspaceId,
    isoDateTimeSchema,
    normalizeTags,
    trashEntrySchema,
    workspaceEntrySchema,
    workspaceIdSchema,
    workspaceWarning,
} from "./schema";
import { stripControlCharacters } from "./text";

export type WorkspaceRegistryStatus = "missing" | "loaded" | "repaired" | "corrupt" | "future";

export interface WorkspaceRegistryState {
    version: typeof WORKSPACE_REGISTRY_VERSION;
    items: WorkspaceEntry[];
    status: WorkspaceRegistryStatus;
    readOnly: boolean;
    warnings: WorkspaceWarning[];
}

export interface ReadWorkspaceRegistryOptions {
    now?: Date;
    repair?: boolean;
    platform?: NodeJS.Platform;
}

export type TrashIndexStatus = "missing" | "loaded" | "repaired" | "corrupt" | "future";

export interface TrashIndexState {
    version: typeof TRASH_INDEX_VERSION;
    items: TrashEntry[];
    status: TrashIndexStatus;
    readOnly: boolean;
    warnings: WorkspaceWarning[];
}

export interface ReadTrashIndexOptions {
    repair?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyRegistryState(
    status: WorkspaceRegistryStatus,
    warnings: WorkspaceWarning[] = [],
): WorkspaceRegistryState {
    return {
        version: WORKSPACE_REGISTRY_VERSION,
        items: [],
        status,
        readOnly: false,
        warnings,
    };
}

function emptyTrashState(status: TrashIndexStatus, warnings: WorkspaceWarning[] = []): TrashIndexState {
    return {
        version: TRASH_INDEX_VERSION,
        items: [],
        status,
        readOnly: false,
        warnings,
    };
}

function backupFile(source: string, target: string): boolean {
    try {
        copyFileSync(source, target);
        return true;
    } catch {
        return false;
    }
}

export function writeWorkspaceRegistry(paths: WorkspaceRegistryPaths, items: readonly WorkspaceEntry[]): void {
    atomicWriteFile(paths.registryFile, `${JSON.stringify({ version: WORKSPACE_REGISTRY_VERSION, items }, null, 2)}\n`);
}

export function writeTrashIndex(paths: WorkspaceRegistryPaths, items: readonly TrashEntry[]): void {
    atomicWriteFile(paths.trashIndexFile, `${JSON.stringify({ version: TRASH_INDEX_VERSION, items }, null, 2)}\n`);
}

interface NormalizedEntry {
    entry: WorkspaceEntry;
    repaired: boolean;
}

function normalizeIso(value: unknown, fallback: string): { value: string; repaired: boolean } {
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (isoDateTimeSchema.safeParse(trimmed).success) {
            return { value: trimmed, repaired: trimmed !== value };
        }
    }
    return { value: fallback, repaired: true };
}

function normalizeName(value: unknown, fallback: string): { value: string; repaired: boolean } {
    if (typeof value === "string") {
        const trimmed = stripControlCharacters(value).trim().slice(0, 120);
        if (trimmed) {
            return { value: trimmed, repaired: trimmed !== value };
        }
    }
    return { value: fallback, repaired: true };
}

function normalizeDescription(value: unknown): { value: string; repaired: boolean } {
    if (typeof value === "string") {
        const trimmed = value.trim().slice(0, 2000);
        return { value: trimmed, repaired: trimmed !== value };
    }
    return { value: "", repaired: true };
}

function normalizeStoredTags(value: unknown): { value: string[]; repaired: boolean } {
    if (!Array.isArray(value)) {
        return { value: [], repaired: true };
    }
    const strings = value.filter((item): item is string => typeof item === "string");
    const normalized = normalizeTags(strings);
    const repaired =
        strings.length !== value.length ||
        normalized.length !== value.length ||
        normalized.some((tag, index) => tag !== value[index]);
    return { value: normalized, repaired };
}

function normalizeStoredEntry(
    raw: unknown,
    index: number,
    now: Date,
): { normalized: NormalizedEntry | null; reason?: string } {
    if (!isPlainObject(raw)) {
        return { normalized: null, reason: `第 ${index + 1} 项不是对象` };
    }

    const rawPath = typeof raw.path === "string" ? raw.path : "";
    let normalizedPath: string;
    try {
        normalizedPath = normalizeWorkspacePath(rawPath);
    } catch {
        return { normalized: null, reason: `第 ${index + 1} 项缺少合法路径` };
    }

    let repaired = normalizedPath !== rawPath;
    const fallbackTime = now.toISOString();

    const idValue =
        typeof raw.id === "string"
            ? /^ws_/i.test(raw.id.trim())
                ? `ws_${raw.id.trim().slice(3).toUpperCase()}`
                : raw.id.trim()
            : raw.id;
    const parsedId = workspaceIdSchema.safeParse(idValue);
    const id = parsedId.success ? parsedId.data : createWorkspaceId(now.getTime());
    if (!parsedId.success) {
        repaired = true;
    } else if (raw.id !== id) {
        repaired = true;
    }

    const fallbackName = (() => {
        const segments = normalizedPath.replaceAll("\\", "/").split("/").filter(Boolean);
        const tail = segments.at(-1) ?? normalizedPath;
        return stripControlCharacters(tail).trim().slice(0, 120) || "未命名工作区";
    })();
    const name = normalizeName(raw.name, fallbackName);
    repaired ||= name.repaired;

    const kind = raw.kind === "design" || raw.kind === "plain" ? raw.kind : "plain";
    repaired ||= kind !== raw.kind;

    const description = normalizeDescription(raw.description);
    repaired ||= description.repaired;

    const tags = normalizeStoredTags(raw.tags);
    repaired ||= tags.repaired;

    const createdAt = normalizeIso(raw.createdAt, fallbackTime);
    repaired ||= createdAt.repaired;
    const updatedAt = normalizeIso(raw.updatedAt, createdAt.value);
    repaired ||= updatedAt.repaired;

    let lastOpenedAt: string | null = null;
    if (raw.lastOpenedAt !== undefined && raw.lastOpenedAt !== null) {
        const opened = normalizeIso(raw.lastOpenedAt, fallbackTime);
        lastOpenedAt = opened.value;
        repaired ||= opened.repaired;
    }

    const candidate: WorkspaceEntry = {
        id,
        name: name.value,
        path: normalizedPath,
        kind,
        description: description.value,
        tags: tags.value,
        createdAt: createdAt.value,
        updatedAt: updatedAt.value,
        lastOpenedAt,
    };
    const validated = workspaceEntrySchema.safeParse(candidate);
    if (!validated.success) {
        return { normalized: null, reason: `第 ${index + 1} 项校验失败` };
    }

    return {
        normalized: { entry: validated.data, repaired },
        reason: repaired ? `第 ${index + 1} 项字段已修复` : undefined,
    };
}

function corruptRegistryState(paths: WorkspaceRegistryPaths, repair: boolean, message: string): WorkspaceRegistryState {
    const warnings = [workspaceWarning("WS_REGISTRY_CORRUPT", message, paths.registryFile)];
    if (!backupFile(paths.registryFile, paths.backupFile)) {
        warnings.push(workspaceWarning("WS_REGISTRY_BACKUP_FAILED", "损坏的 workspaces.json 备份失败，原文件保持不变"));
    }
    if (repair) {
        try {
            writeWorkspaceRegistry(paths, []);
        } catch (error) {
            warnings.push(
                workspaceWarning(
                    "WS_REGISTRY_WRITE_FAILED",
                    `重建 workspaces.json 失败：${(error as Error).message}`,
                    paths.registryFile,
                ),
            );
        }
    }
    return emptyRegistryState("corrupt", warnings);
}

/**
 * 读取工作区注册表。
 * - 缺失：返回空表，首次写入时创建；
 * - 损坏：备份为 workspaces.json.bak 并重建为空表；
 * - 单项非法：丢弃并告警，其余项保留；修复后的内容写回；
 * - 更高版本：只读，绝不降级覆盖。
 */
export function readWorkspaceRegistry(
    paths: WorkspaceRegistryPaths,
    options: ReadWorkspaceRegistryOptions = {},
): WorkspaceRegistryState {
    const now = options.now ?? new Date();
    const platform = options.platform ?? process.platform;
    const repair = options.repair ?? true;

    let rawText: string;
    try {
        rawText = readFileSync(paths.registryFile, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return emptyRegistryState("missing");
        }
        return {
            ...emptyRegistryState("corrupt", [
                workspaceWarning(
                    "WS_REGISTRY_CORRUPT",
                    `无法读取 workspaces.json：${(error as Error).message}`,
                    paths.registryFile,
                ),
            ]),
            readOnly: true,
        };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch (error) {
        return corruptRegistryState(paths, repair, `workspaces.json 不是合法 JSON：${(error as Error).message}`);
    }
    if (!isPlainObject(parsed)) {
        return corruptRegistryState(paths, repair, "workspaces.json 根节点必须是 JSON 对象");
    }

    const version = parsed.version;
    if (typeof version === "number" && Number.isInteger(version) && version > WORKSPACE_REGISTRY_VERSION) {
        return {
            ...emptyRegistryState("future", [
                workspaceWarning(
                    "WS_REGISTRY_FUTURE_VERSION",
                    `workspaces.json 版本 ${version} 高于当前支持的 ${WORKSPACE_REGISTRY_VERSION}，已按只读处理`,
                    paths.registryFile,
                ),
            ]),
            readOnly: true,
        };
    }

    let rawItems: unknown[];
    let repaired = false;
    if (Array.isArray(parsed)) {
        // 兼容早期直接把数组当注册表的版本。
        rawItems = parsed;
        repaired = true;
    } else {
        if (version !== undefined && version !== WORKSPACE_REGISTRY_VERSION) {
            return corruptRegistryState(paths, repair, `不支持的 workspaces.json 版本：${String(version)}`);
        }
        if (version === undefined) {
            repaired = true;
        }
        if (!Array.isArray(parsed.items)) {
            return corruptRegistryState(paths, repair, "workspaces.json 的 items 必须是数组");
        }
        rawItems = parsed.items;
    }

    const warnings: WorkspaceWarning[] = [];
    const items: WorkspaceEntry[] = [];
    const seenIds = new Set<string>();
    const seenPaths = new Set<string>();

    for (const [index, rawItem] of rawItems.entries()) {
        const result = normalizeStoredEntry(rawItem, index, now);
        if (!result.normalized) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_ENTRY_INVALID",
                    result.reason ?? `第 ${index + 1} 项无效，已忽略`,
                    `${paths.registryFile}#items[${index}]`,
                ),
            );
            continue;
        }

        let entry = result.normalized.entry;
        if (result.normalized.repaired) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_ENTRY_REPAIRED",
                    result.reason ?? `第 ${index + 1} 项字段已修复`,
                    `${paths.registryFile}#items[${index}]`,
                ),
            );
        }

        if (seenIds.has(entry.id)) {
            entry = { ...entry, id: createWorkspaceId(now.getTime()) };
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_DUPLICATE_ENTRY",
                    `第 ${index + 1} 项 id 重复，已重新分配`,
                    `${paths.registryFile}#items[${index}]`,
                ),
            );
        }

        const pathKey = workspacePathKey(entry.path, platform);
        if (seenPaths.has(pathKey)) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_DUPLICATE_ENTRY",
                    `第 ${index + 1} 项路径重复，已忽略：${entry.path}`,
                    `${paths.registryFile}#items[${index}]`,
                ),
            );
            continue;
        }

        seenIds.add(entry.id);
        seenPaths.add(pathKey);
        items.push(entry);
    }

    if (repaired && repair) {
        if (!backupFile(paths.registryFile, paths.backupFile)) {
            warnings.push(
                workspaceWarning(
                    "WS_REGISTRY_BACKUP_FAILED",
                    "修复前备份 workspaces.json 失败，已尝试写回修复结果",
                    paths.registryFile,
                ),
            );
        }
        try {
            writeWorkspaceRegistry(paths, items);
        } catch (error) {
            warnings.push(
                workspaceWarning(
                    "WS_REGISTRY_WRITE_FAILED",
                    `修复结果写回失败：${(error as Error).message}`,
                    paths.registryFile,
                ),
            );
        }
    }

    return {
        version: WORKSPACE_REGISTRY_VERSION,
        items,
        status: repaired ? "repaired" : "loaded",
        readOnly: false,
        warnings,
    };
}

function corruptTrashState(paths: WorkspaceRegistryPaths, repair: boolean, message: string): TrashIndexState {
    const warnings = [workspaceWarning("WS_TRASH_CORRUPT", message, paths.trashIndexFile)];
    if (!backupFile(paths.trashIndexFile, paths.trashIndexBackupFile)) {
        warnings.push(workspaceWarning("WS_TRASH_BACKUP_FAILED", "损坏的回收站索引备份失败，原文件保持不变"));
    }
    if (repair) {
        try {
            writeTrashIndex(paths, []);
        } catch (error) {
            warnings.push(
                workspaceWarning(
                    "WS_TRASH_WRITE_FAILED",
                    `重建回收站索引失败：${(error as Error).message}`,
                    paths.trashIndexFile,
                ),
            );
        }
    }
    return emptyTrashState("corrupt", warnings);
}

/**
 * 读取回收站索引；索引损坏时备份为 trash/index.json.bak 并重建。
 * 回收目录本身不会被删除，索引丢失只会失去“恢复”入口。
 */
export function readTrashIndex(paths: WorkspaceRegistryPaths, options: ReadTrashIndexOptions = {}): TrashIndexState {
    const repair = options.repair ?? true;

    let rawText: string;
    try {
        rawText = readFileSync(paths.trashIndexFile, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return emptyTrashState("missing");
        }
        return {
            ...emptyTrashState("corrupt", [
                workspaceWarning(
                    "WS_TRASH_CORRUPT",
                    `无法读取回收站索引：${(error as Error).message}`,
                    paths.trashIndexFile,
                ),
            ]),
            readOnly: true,
        };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch (error) {
        return corruptTrashState(paths, repair, `回收站索引不是合法 JSON：${(error as Error).message}`);
    }
    if (!isPlainObject(parsed)) {
        return corruptTrashState(paths, repair, "回收站索引根节点必须是 JSON 对象");
    }

    const version = parsed.version;
    if (typeof version === "number" && Number.isInteger(version) && version > TRASH_INDEX_VERSION) {
        return {
            ...emptyTrashState("future", [
                workspaceWarning(
                    "WS_TRASH_FUTURE_VERSION",
                    `回收站索引版本 ${version} 高于当前支持的 ${TRASH_INDEX_VERSION}，已按只读处理`,
                    paths.trashIndexFile,
                ),
            ]),
            readOnly: true,
        };
    }

    let rawItems: unknown[];
    let repaired = false;
    if (Array.isArray(parsed)) {
        rawItems = parsed;
        repaired = true;
    } else {
        if (version !== undefined && version !== TRASH_INDEX_VERSION) {
            return corruptTrashState(paths, repair, `不支持的回收站索引版本：${String(version)}`);
        }
        if (version === undefined) {
            repaired = true;
        }
        if (!Array.isArray(parsed.items)) {
            return corruptTrashState(paths, repair, "回收站索引的 items 必须是数组");
        }
        rawItems = parsed.items;
    }

    const warnings: WorkspaceWarning[] = [];
    const items: TrashEntry[] = [];
    const seenIds = new Set<string>();

    for (const [index, rawItem] of rawItems.entries()) {
        const validated = trashEntrySchema.safeParse(rawItem);
        if (!validated.success) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_TRASH_ENTRY_INVALID",
                    `回收站第 ${index + 1} 项无效，已忽略`,
                    `${paths.trashIndexFile}#items[${index}]`,
                ),
            );
            continue;
        }

        let entry = validated.data;
        try {
            const originalPath = normalizeWorkspacePath(entry.originalPath);
            const trashPath = normalizeWorkspacePath(entry.trashPath);
            const workspacePath = normalizeWorkspacePath(entry.entry.path);
            if (
                originalPath !== entry.originalPath ||
                trashPath !== entry.trashPath ||
                workspacePath !== entry.entry.path
            ) {
                repaired = true;
                entry = {
                    ...entry,
                    originalPath,
                    trashPath,
                    entry: { ...entry.entry, path: workspacePath },
                };
            }
        } catch {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_TRASH_ENTRY_INVALID",
                    `回收站第 ${index + 1} 项路径无效，已忽略`,
                    `${paths.trashIndexFile}#items[${index}]`,
                ),
            );
            continue;
        }

        if (seenIds.has(entry.entry.id)) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_TRASH_DUPLICATE_ENTRY",
                    `回收站第 ${index + 1} 项 id 重复，已忽略`,
                    `${paths.trashIndexFile}#items[${index}]`,
                ),
            );
            continue;
        }
        seenIds.add(entry.entry.id);
        items.push(entry);
    }

    if (repaired && repair) {
        if (!backupFile(paths.trashIndexFile, paths.trashIndexBackupFile)) {
            warnings.push(
                workspaceWarning(
                    "WS_TRASH_BACKUP_FAILED",
                    "修复前备份回收站索引失败，已尝试写回修复结果",
                    paths.trashIndexFile,
                ),
            );
        }
        try {
            writeTrashIndex(paths, items);
        } catch (error) {
            warnings.push(
                workspaceWarning(
                    "WS_TRASH_WRITE_FAILED",
                    `回收站索引修复结果写回失败：${(error as Error).message}`,
                    paths.trashIndexFile,
                ),
            );
        }
    }

    return {
        version: TRASH_INDEX_VERSION,
        items,
        status: repaired ? "repaired" : "loaded",
        readOnly: false,
        warnings,
    };
}

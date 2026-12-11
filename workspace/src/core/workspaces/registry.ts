import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { WorkspaceError } from "./errors";
import { type FileLockOptions, withFileLock } from "./lock";
import {
    type WorkspaceRegistryPaths,
    assertWorkspacePathAllowed,
    defaultWorkspaceName,
    normalizeWorkspacePath,
    resolveWorkspaceRegistryPaths,
    workspacePathHint,
    workspacePathKey,
} from "./paths";
import {
    RECENT_WORKSPACE_LIMIT,
    type TrashEntry,
    type WorkspaceAddInput,
    type WorkspaceEntry,
    type WorkspaceKind,
    type WorkspaceUpdateInput,
    type WorkspaceWarning,
    createWorkspaceId,
    formatWorkspaceIssues,
    normalizeTags,
    workspaceAddInputSchema,
    workspaceUpdateInputSchema,
    workspaceWarning,
} from "./schema";
import {
    type TrashIndexState,
    type WorkspaceRegistryState,
    readTrashIndex,
    readWorkspaceRegistry,
    writeTrashIndex,
    writeWorkspaceRegistry,
} from "./store";

export interface WorkspaceRegistryOptions {
    now?: () => Date;
    platform?: NodeJS.Platform;
    lock?: FileLockOptions;
}

export type WorkspaceSort = "recent" | "name" | "created";

export interface ListWorkspacesOptions {
    query?: string;
    tag?: string;
    kind?: WorkspaceKind;
    sort?: WorkspaceSort;
    limit?: number;
}

export interface WorkspaceListItem extends WorkspaceEntry {
    /** 注册路径当前是否存在且为目录；不存在时 GUI 应给出修复提示。 */
    pathExists: boolean;
    /** 是否存在同名工作区；为 true 时用 pathHint 消歧。 */
    nameConflict: boolean;
    /** 最后两级路径，用于同名工作区消歧。 */
    pathHint: string;
}

export interface RemoveWorkspaceOptions {
    /** 默认 true：移入回收目录；false 仅删除注册项，不动用户目录。 */
    moveToTrash?: boolean;
}

export interface RemoveWorkspaceResult {
    entry: WorkspaceEntry;
    trash: TrashEntry | null;
    warnings: WorkspaceWarning[];
}

export interface TrashListItem extends TrashEntry {
    trashPathExists: boolean;
}

const NAME_COLLATOR = new Intl.Collator("zh-Hans-CN", { sensitivity: "base", numeric: true });

function isExistingDirectory(pathValue: string): boolean {
    try {
        return statSync(pathValue).isDirectory();
    } catch {
        return false;
    }
}

function assertSafeWorkspacePath(pathValue: string, paths: WorkspaceRegistryPaths, platform: NodeJS.Platform): void {
    assertWorkspacePathAllowed(pathValue, { home: paths.home, trashDir: paths.trashDir, platform });
}

function parseOpenedAt(value: Date | string | undefined, now: Date): string {
    if (value === undefined) {
        return now.toISOString();
    }
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) {
        throw new WorkspaceError("E_WS_INVALID", "最近打开时间不是合法的日期");
    }
    return date.toISOString();
}

function pad(value: number): string {
    return String(value).padStart(2, "0");
}

function formatTrashTimestamp(date: Date): string {
    return [
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`,
        `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`,
    ].join("-");
}

function trashFolderSlug(name: string): string {
    const slug = name
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
    return slug || "workspace";
}

function createTrashPath(trashDir: string, entry: WorkspaceEntry, now: Date): string {
    const base = `${formatTrashTimestamp(now)}-${trashFolderSlug(entry.name)}`;
    let candidate = join(trashDir, base);
    let suffix = 2;
    while (existsSync(candidate)) {
        candidate = join(trashDir, `${base}-${suffix}`);
        suffix += 1;
    }
    return candidate;
}

/** 同卷用 rename；跨卷（Windows 不同盘符）退回复制后删除。 */
function movePath(source: string, destination: string): void {
    try {
        renameSync(source, destination);
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
            throw error;
        }
    }

    try {
        cpSync(source, destination, {
            recursive: true,
            force: false,
            errorOnExist: true,
            preserveTimestamps: true,
        });
    } catch (error) {
        try {
            rmSync(destination, { recursive: true, force: true });
        } catch {
            // 复制失败时尽量清理目标目录。
        }
        throw error;
    }

    try {
        rmSync(source, { recursive: true, force: true });
    } catch (error) {
        try {
            rmSync(destination, { recursive: true, force: true });
        } catch {
            // 保留源目录；清理失败不掩盖原始错误。
        }
        throw error;
    }
}

function tryMovePath(source: string, destination: string): boolean {
    try {
        movePath(source, destination);
        return true;
    } catch {
        return false;
    }
}

function invalidInput(error: Parameters<typeof formatWorkspaceIssues>[0]): WorkspaceError {
    return new WorkspaceError("E_WS_INVALID", `工作区参数非法：${formatWorkspaceIssues(error)}`);
}

function byName(a: WorkspaceEntry, b: WorkspaceEntry): number {
    const compared = NAME_COLLATOR.compare(a.name, b.name);
    return compared !== 0 ? compared : a.id.localeCompare(b.id);
}

function timeValue(value: string | null): number {
    if (!value) {
        return Number.NEGATIVE_INFINITY;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

/**
 * 全局工作区注册表。所有写操作通过 `workspaces.json.lock` 串行化，
 * 读取与写入均先校验再原子落盘，损坏时自动备份重建。
 */
export class WorkspaceRegistry {
    readonly paths: WorkspaceRegistryPaths;
    private readonly now: () => Date;
    private readonly platform: NodeJS.Platform;
    private readonly lockOptions: FileLockOptions;

    constructor(home: string, options: WorkspaceRegistryOptions = {}) {
        this.paths = resolveWorkspaceRegistryPaths(home);
        this.now = options.now ?? (() => new Date());
        this.platform = options.platform ?? process.platform;
        this.lockOptions = options.lock ?? {};
    }

    read(): WorkspaceRegistryState {
        return readWorkspaceRegistry(this.paths, { now: this.now(), platform: this.platform });
    }

    readTrash(): TrashIndexState {
        return readTrashIndex(this.paths);
    }

    get(id: string): WorkspaceEntry | null {
        const entry = this.read().items.find((item) => item.id === id);
        return entry ? structuredClone(entry) : null;
    }

    findByPath(pathValue: string): WorkspaceEntry | null {
        let key: string;
        try {
            key = workspacePathKey(pathValue, this.platform);
        } catch {
            return null;
        }
        const entry = this.read().items.find((item) => workspacePathKey(item.path, this.platform) === key);
        return entry ? structuredClone(entry) : null;
    }

    list(options: ListWorkspacesOptions = {}): WorkspaceListItem[] {
        const state = this.read();
        const nameCounts = new Map<string, number>();
        for (const item of state.items) {
            const key = item.name.toLowerCase();
            nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
        }

        const tokens = (options.query ?? "").trim().toLowerCase().replaceAll("\\", "/").split(/\s+/).filter(Boolean);
        const tagFilter = (options.tag ?? "").trim().replace(/^#+/, "").toLowerCase();

        const filtered: WorkspaceListItem[] = [];
        for (const item of state.items) {
            if (options.kind && item.kind !== options.kind) {
                continue;
            }
            if (tagFilter && !item.tags.some((tag) => tag.toLowerCase() === tagFilter)) {
                continue;
            }
            if (tokens.length > 0) {
                const haystack = [item.name, item.description, item.path, ...item.tags]
                    .join("\n")
                    .replaceAll("\\", "/")
                    .toLowerCase();
                if (!tokens.every((token) => haystack.includes(token))) {
                    continue;
                }
            }

            filtered.push({
                ...structuredClone(item),
                pathExists: isExistingDirectory(item.path),
                nameConflict: (nameCounts.get(item.name.toLowerCase()) ?? 0) > 1,
                pathHint: workspacePathHint(item.path),
            });
        }

        const sort = options.sort ?? "recent";
        filtered.sort((a, b) => {
            if (sort === "name") {
                return byName(a, b);
            }
            if (sort === "created") {
                const created = timeValue(b.createdAt) - timeValue(a.createdAt);
                return created !== 0 ? created : byName(a, b);
            }
            const openedA = timeValue(a.lastOpenedAt);
            const openedB = timeValue(b.lastOpenedAt);
            const opened = openedA === openedB ? 0 : openedB - openedA;
            if (opened !== 0) {
                return opened;
            }
            const updated = timeValue(b.updatedAt) - timeValue(a.updatedAt);
            return updated !== 0 ? updated : byName(a, b);
        });

        if (options.limit !== undefined && Number.isFinite(options.limit)) {
            return filtered.slice(0, Math.max(0, Math.floor(options.limit)));
        }
        return filtered;
    }

    recent(limit: number = RECENT_WORKSPACE_LIMIT): WorkspaceListItem[] {
        const items = this.list({ sort: "recent" }).filter((item) => item.lastOpenedAt !== null);
        const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
        return items.slice(0, safeLimit);
    }

    add(input: WorkspaceAddInput): WorkspaceEntry {
        const parsed = workspaceAddInputSchema.safeParse(input);
        if (!parsed.success) {
            throw invalidInput(parsed.error);
        }

        const normalizedPath = normalizeWorkspacePath(parsed.data.path);
        assertSafeWorkspacePath(normalizedPath, this.paths, this.platform);
        const pathKey = workspacePathKey(normalizedPath, this.platform);
        const name = parsed.data.name?.trim() || defaultWorkspaceName(normalizedPath);
        const description = parsed.data.description.trim();
        const tags = normalizeTags(parsed.data.tags);

        return this.mutate((state) => {
            const duplicate = state.items.find((item) => workspacePathKey(item.path, this.platform) === pathKey);
            if (duplicate) {
                throw new WorkspaceError(
                    "E_WS_DUPLICATE_PATH",
                    `目录已注册为工作区「${duplicate.name}」：${duplicate.path}`,
                    normalizedPath,
                );
            }

            const now = this.now();
            let id = createWorkspaceId(now.getTime());
            while (state.items.some((item) => item.id === id)) {
                id = createWorkspaceId(now.getTime());
            }
            const entry: WorkspaceEntry = {
                id,
                name,
                path: normalizedPath,
                kind: parsed.data.kind,
                description,
                tags,
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
                lastOpenedAt: null,
            };
            return { items: [...state.items, entry], result: entry };
        });
    }

    update(id: string, patch: WorkspaceUpdateInput): WorkspaceEntry {
        const parsed = workspaceUpdateInputSchema.safeParse(patch);
        if (!parsed.success) {
            throw invalidInput(parsed.error);
        }

        return this.mutate((state) => {
            const index = state.items.findIndex((item) => item.id === id);
            if (index < 0) {
                throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${id}`);
            }

            const current = state.items[index];
            const next: WorkspaceEntry = { ...current };
            let changed = false;

            if (parsed.data.name !== undefined && parsed.data.name !== current.name) {
                next.name = parsed.data.name;
                changed = true;
            }
            if (parsed.data.description !== undefined && parsed.data.description !== current.description) {
                next.description = parsed.data.description;
                changed = true;
            }
            if (parsed.data.kind !== undefined && parsed.data.kind !== current.kind) {
                next.kind = parsed.data.kind;
                changed = true;
            }
            if (parsed.data.tags !== undefined) {
                const tags = normalizeTags(parsed.data.tags);
                if (JSON.stringify(tags) !== JSON.stringify(current.tags)) {
                    next.tags = tags;
                    changed = true;
                }
            }

            if (!changed) {
                return { items: state.items, result: structuredClone(current) };
            }

            next.updatedAt = this.now().toISOString();
            const items = [...state.items];
            items[index] = next;
            return { items, result: structuredClone(next) };
        });
    }

    recordOpened(id: string, openedAt?: Date | string): WorkspaceEntry {
        return this.mutate((state) => {
            const index = state.items.findIndex((item) => item.id === id);
            if (index < 0) {
                throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${id}`);
            }

            const current = state.items[index];
            const opened = parseOpenedAt(openedAt, this.now());
            if (current.lastOpenedAt === opened) {
                return { items: state.items, result: structuredClone(current) };
            }

            const next = { ...current, lastOpenedAt: opened };
            const items = [...state.items];
            items[index] = next;
            return { items, result: structuredClone(next) };
        });
    }

    remove(id: string, options: RemoveWorkspaceOptions = {}): RemoveWorkspaceResult {
        const moveToTrash = options.moveToTrash ?? true;
        return withFileLock(
            this.paths.lockFile,
            () => {
                const state = this.read();
                if (state.readOnly) {
                    throw new WorkspaceError("E_WS_READ_ONLY", state.warnings[0]?.message ?? "工作区注册表当前为只读");
                }

                const index = state.items.findIndex((item) => item.id === id);
                if (index < 0) {
                    throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${id}`);
                }
                const entry = state.items[index];
                const remaining = state.items.filter((item) => item.id !== id);

                if (!moveToTrash) {
                    writeWorkspaceRegistry(this.paths, remaining);
                    return { entry: structuredClone(entry), trash: null, warnings: [] };
                }

                assertSafeWorkspacePath(entry.path, this.paths, this.platform);
                if (!isExistingDirectory(entry.path)) {
                    writeWorkspaceRegistry(this.paths, remaining);
                    return {
                        entry: structuredClone(entry),
                        trash: null,
                        warnings: [
                            workspaceWarning(
                                "WS_PATH_MISSING",
                                `工作区目录不存在，仅移除注册项：${entry.path}`,
                                entry.path,
                            ),
                        ],
                    };
                }

                const trashState = this.readTrash();
                if (trashState.readOnly) {
                    throw new WorkspaceError(
                        "E_WS_READ_ONLY",
                        trashState.warnings[0]?.message ?? "回收站索引当前为只读",
                    );
                }

                const now = this.now();
                mkdirSync(this.paths.trashDir, { recursive: true });
                const trashPath = createTrashPath(this.paths.trashDir, entry, now);
                movePath(entry.path, trashPath);

                const trash: TrashEntry = {
                    entry: { ...entry, updatedAt: now.toISOString() },
                    originalPath: entry.path,
                    trashPath,
                    deletedAt: now.toISOString(),
                };
                const nextTrash = [...trashState.items, trash];

                try {
                    writeTrashIndex(this.paths, nextTrash);
                } catch (error) {
                    tryMovePath(trashPath, entry.path);
                    throw error;
                }

                try {
                    writeWorkspaceRegistry(this.paths, remaining);
                } catch (error) {
                    try {
                        writeTrashIndex(this.paths, trashState.items);
                    } catch {
                        // 回滚索引失败时保留回收目录，至少用户文件未丢失。
                    }
                    tryMovePath(trashPath, entry.path);
                    throw error;
                }

                return { entry: structuredClone(entry), trash: structuredClone(trash), warnings: trashState.warnings };
            },
            this.lockOptions,
        );
    }

    listTrash(): TrashListItem[] {
        return this.readTrash()
            .items.map((item) => ({
                ...structuredClone(item),
                trashPathExists: isExistingDirectory(item.trashPath),
            }))
            .sort((a, b) => timeValue(b.deletedAt) - timeValue(a.deletedAt));
    }

    restore(id: string): WorkspaceEntry {
        return withFileLock(
            this.paths.lockFile,
            () => {
                const state = this.read();
                if (state.readOnly) {
                    throw new WorkspaceError("E_WS_READ_ONLY", state.warnings[0]?.message ?? "工作区注册表当前为只读");
                }

                const trashState = this.readTrash();
                if (trashState.readOnly) {
                    throw new WorkspaceError(
                        "E_WS_READ_ONLY",
                        trashState.warnings[0]?.message ?? "回收站索引当前为只读",
                    );
                }

                const index = trashState.items.findIndex((item) => item.entry.id === id);
                if (index < 0) {
                    throw new WorkspaceError("E_WS_TRASH_MISSING", `回收站中找不到工作区：${id}`);
                }

                const item = trashState.items[index];
                const target = normalizeWorkspacePath(item.originalPath);
                assertSafeWorkspacePath(target, this.paths, this.platform);
                const targetKey = workspacePathKey(target, this.platform);
                if (state.items.some((entry) => workspacePathKey(entry.path, this.platform) === targetKey)) {
                    throw new WorkspaceError("E_WS_PATH_EXISTS", `原路径已被其他工作区占用：${target}`, target);
                }
                if (state.items.some((entry) => entry.id === id)) {
                    throw new WorkspaceError("E_WS_PATH_EXISTS", `工作区 id 已存在：${id}`, target);
                }
                if (existsSync(target)) {
                    throw new WorkspaceError("E_WS_PATH_EXISTS", `原路径已存在，未覆盖：${target}`, target);
                }
                if (!isExistingDirectory(item.trashPath)) {
                    throw new WorkspaceError(
                        "E_WS_TRASH_MISSING",
                        `回收目录不存在，无法恢复：${item.trashPath}`,
                        item.trashPath,
                    );
                }

                mkdirSync(dirname(target), { recursive: true });
                movePath(item.trashPath, target);

                const now = this.now();
                const restored: WorkspaceEntry = {
                    ...item.entry,
                    path: target,
                    updatedAt: now.toISOString(),
                };
                const nextItems = [...state.items, restored];
                const nextTrash = trashState.items.filter((_, itemIndex) => itemIndex !== index);

                try {
                    writeWorkspaceRegistry(this.paths, nextItems);
                    writeTrashIndex(this.paths, nextTrash);
                } catch (error) {
                    try {
                        writeWorkspaceRegistry(this.paths, state.items);
                    } catch {
                        // 回滚失败时保留内存中的错误，下面继续尝试恢复目录。
                    }
                    try {
                        writeTrashIndex(this.paths, trashState.items);
                    } catch {
                        // 同上。
                    }
                    tryMovePath(target, item.trashPath);
                    throw error;
                }

                return structuredClone(restored);
            },
            this.lockOptions,
        );
    }

    private mutate<T>(action: (state: WorkspaceRegistryState) => { items: WorkspaceEntry[]; result: T }): T {
        return withFileLock(
            this.paths.lockFile,
            () => {
                const state = this.read();
                if (state.readOnly) {
                    throw new WorkspaceError("E_WS_READ_ONLY", state.warnings[0]?.message ?? "工作区注册表当前为只读");
                }
                const outcome = action(state);
                writeWorkspaceRegistry(this.paths, outcome.items);
                return outcome.result;
            },
            this.lockOptions,
        );
    }
}

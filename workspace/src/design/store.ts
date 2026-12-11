import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, relative } from "node:path";
import { withFileLock } from "../core/workspaces/lock";
import type { FileLockOptions } from "../core/workspaces/lock";
import { atomicWriteFile } from "../util/atomic-write";
import { MapError } from "./errors";
import { type MapIndex, buildMapIndex } from "./indexes";
import { type MapPaths, mapSnapshotFile, parseSnapshotRevision, resolveMapPaths } from "./paths";
import { formatMapIssues, mapDocumentSchema } from "./schema";
import { mapStorageFilePath, planMapStorage, readMapStorage } from "./storage";
import {
    MAP_SCHEMA_VERSION,
    type MapActor,
    type MapCommitSummary,
    type MapDocument,
    type MapHistoryIndex,
    type MapStorageSnapshot,
    type MapStoreSnapshot,
    type MapStoreStamp,
} from "./types";

const DEFAULT_HISTORY_LIMIT = 50;
const DEFAULT_HISTORY_MAX_BYTES = 100 * 1024 * 1024;
const HISTORY_INDEX_LIMIT = 500;
const MAX_JSON_DETAIL = 12;

export interface MapStoreOptions {
    now?: () => Date;
    lock?: FileLockOptions;
    /** 最近保留的全量快照数，默认 50。 */
    historyLimit?: number;
    /** 快照总量上限，默认 100 MB。 */
    historyMaxBytes?: number;
}

export interface MapCommitOptions {
    actor: MapActor;
    label: string;
    expectedRevision?: number;
    expectedHash?: string;
}

export interface MapCommitResult {
    before: MapDocument;
    after: MapDocument;
    snapshot: MapStoreSnapshot;
    summary: MapCommitSummary;
    warnings: string[];
}

export type MapMutator = (document: MapDocument, index: MapIndex) => MapDocument;

interface SnapshotEntry {
    revision: number;
    filePath: string;
    size: number;
    mtimeMs: number;
}

function nowIso(now?: () => Date): string {
    return (now ? now() : new Date()).toISOString();
}

function looksEqual(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function countChangedNodes(before: MapDocument, after: MapDocument): number {
    let changed = 0;
    for (const id of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
        if (!looksEqual(before.nodes[id], after.nodes[id])) {
            changed += 1;
        }
    }
    return changed;
}

function countChangedLinks(before: MapDocument, after: MapDocument): number {
    let changed = 0;
    for (const id of new Set([...Object.keys(before.links), ...Object.keys(after.links)])) {
        if (!looksEqual(before.links[id], after.links[id])) {
            changed += 1;
        }
    }
    return changed;
}

function summarize(
    document: MapDocument,
    options: { actor: MapActor; label: string; createdAt: string; changedNodes: number; changedLinks: number },
): MapCommitSummary {
    return {
        revision: document.revision,
        createdAt: options.createdAt,
        actor: options.actor,
        label: options.label,
        nodeCount: Object.keys(document.nodes).length,
        linkCount: Object.keys(document.links).length,
        changedNodes: options.changedNodes,
        changedLinks: options.changedLinks,
    };
}

function describeJsonError(text: string, error: Error): string {
    const message = error.message;
    const match = /position (\d+)/i.exec(message);
    if (!match?.[1]) {
        return message;
    }
    const position = Number(match[1]);
    if (!Number.isSafeInteger(position) || position < 0 || position > text.length) {
        return message;
    }
    const before = text.slice(0, position);
    const line = before.split(/\r\n|\r|\n/).length;
    const lastBreak = Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r"));
    const column = position - lastBreak;
    return `${message}（第 ${line} 行第 ${column} 列）`;
}

/** 解析并校验总图 JSON；错误包含文件路径、行号/列号与字段路径。 */
export function parseMapDocument(text: string, filePath?: string): MapDocument {
    const source = text.replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
        parsed = JSON.parse(source);
    } catch (error) {
        throw new MapError(
            "E_MAP_INVALID",
            `总图不是合法 JSON：${describeJsonError(source, error as Error)}`,
            filePath ? { path: filePath } : {},
        );
    }

    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const version = (parsed as { schemaVersion?: unknown }).schemaVersion;
        if (typeof version === "number" && Number.isInteger(version) && version > MAP_SCHEMA_VERSION) {
            throw new MapError(
                "E_MAP_VERSION",
                `总图版本 ${version} 高于当前支持的 ${MAP_SCHEMA_VERSION}，请升级 MindCode 或导出备份`,
                filePath ? { path: filePath } : {},
            );
        }
    }

    const result = mapDocumentSchema.safeParse(parsed);
    if (!result.success) {
        const details = result.error.issues
            .slice(0, MAX_JSON_DETAIL)
            .map((issue) => {
                const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
                return `${path}: ${issue.message}`;
            })
            .join("；");
        throw new MapError(
            "E_MAP_INVALID",
            `总图结构校验失败：${details}${result.error.issues.length > MAX_JSON_DETAIL ? "；…" : ""}`,
            filePath ? { path: filePath } : {},
        );
    }
    return result.data as MapDocument;
}

/** 读取 map.json 并记录 hash/mtime，供外部修改检测。 */
export function readMapDocumentFile(mapFile: string): MapStoreSnapshot {
    let text: string;
    let stats: ReturnType<typeof statSync>;
    try {
        stats = statSync(mapFile);
        text = readFileSync(mapFile, "utf8");
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
            throw new MapError("E_MAP_NOT_FOUND", `总图文件不存在：${mapFile}`, { path: mapFile });
        }
        throw new MapError("E_MAP_INVALID", `无法读取总图：${(error as Error).message}`, { path: mapFile });
    }
    const document = parseMapDocument(text, mapFile);
    const stamp: MapStoreStamp = {
        mtimeMs: stats.mtimeMs,
        size: stats.size,
        hash: createHash("sha256").update(text).digest("hex"),
    };
    return { document, stamp };
}

function isHistoryIndex(value: unknown): value is MapHistoryIndex {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return record.version === 1 && Array.isArray(record.items);
}

/**
 * 总图存储（03 §9.3）：
 * - 单文件 `design/map.json`，加载时 Zod 校验；
 * - 写入持有 `design/map.lock`，旧/新 revision 各留快照；
 * - 原子写 + revision 单调递增；索引与快照由调用方的事务提交。
 */
export class MapStore {
    readonly paths: MapPaths;
    private readonly now: () => Date;
    private readonly lockOptions: FileLockOptions;
    private readonly historyLimit: number;
    private readonly historyMaxBytes: number;

    constructor(root: string, options: MapStoreOptions = {}) {
        this.paths = resolveMapPaths(root);
        this.now = options.now ?? (() => new Date());
        this.lockOptions = options.lock ?? {};
        this.historyLimit = Math.max(1, options.historyLimit ?? DEFAULT_HISTORY_LIMIT);
        this.historyMaxBytes = Math.max(1024, options.historyMaxBytes ?? DEFAULT_HISTORY_MAX_BYTES);
    }

    load(): MapStorageSnapshot {
        return readMapStorage(this.paths);
    }

    fileStamp(): MapStoreStamp {
        return this.load().stamp;
    }

    private withMapLock<T>(action: () => T): T {
        try {
            return withFileLock(this.paths.lockFile, action, this.lockOptions);
        } catch (error) {
            if ((error as { code?: string }).code === "E_WS_LOCKED") {
                throw new MapError("E_MAP_LOCKED", "总图正在被另一个实例写入，请稍后重试", {
                    path: this.paths.lockFile,
                });
            }
            throw error;
        }
    }

    /**
     * 在锁内加载当前总图、执行内存变更并提交。
     * 变更函数抛错时不会写盘；结构校验失败也不会写盘。
     */
    commit(mutate: MapMutator, options: MapCommitOptions): MapCommitResult {
        const warnings: string[] = [];
        return this.withMapLock(() => {
            const current = this.load();
            const before = current.document;
            if (options.expectedRevision !== undefined && before.revision !== options.expectedRevision) {
                throw new MapError(
                    "E_MAP_CONFLICT",
                    `总图已被修改：期望 revision ${options.expectedRevision}，当前 ${before.revision}，请重新加载`,
                    { path: this.paths.mapFile },
                );
            }
            if (options.expectedHash !== undefined && current.stamp.hash !== options.expectedHash) {
                throw new MapError("E_MAP_CONFLICT", "总图文件已被外部修改，请重新加载后再写入", {
                    path: this.paths.mapFile,
                });
            }

            const draft = mutate(structuredClone(before), buildMapIndex(before));
            if (!draft) {
                throw new MapError("E_MAP_OP", "总图变更未返回结果");
            }
            const afterInput: MapDocument = {
                ...draft,
                schemaVersion: MAP_SCHEMA_VERSION,
                revision: before.revision + 1,
                updatedAt: nowIso(this.now),
            };
            const parsed = mapDocumentSchema.safeParse(afterInput);
            if (!parsed.success) {
                throw new MapError("E_MAP_INVALID", `总图变更后结构无效：${formatMapIssues(parsed.error)}`, {
                    path: this.paths.mapFile,
                });
            }
            const after = parsed.data as MapDocument;

            this.ensureSnapshot(before, {
                actor: before.revision === 0 ? "system" : "user",
                label: before.revision === 0 ? "初始总图" : `修改前 rev ${before.revision}`,
            });
            this.writeSnapshot(after);

            this.writeStorage(after, current.files);
            const written = this.load();

            const summary = summarize(after, {
                actor: options.actor,
                label: options.label,
                createdAt: after.updatedAt,
                changedNodes: countChangedNodes(before, after),
                changedLinks: countChangedLinks(before, after),
            });
            try {
                const remaining = this.pruneHistory();
                this.writeHistoryIndex(summary, remaining);
            } catch (error) {
                warnings.push(`历史快照索引写入失败：${(error as Error).message}`);
            }

            return {
                before,
                after,
                snapshot: written,
                summary,
                warnings,
            };
        });
    }

    /** 用完整文档替换当前总图（导入/恢复），revision 仍保持单调。 */
    replace(document: MapDocument, options: MapCommitOptions): MapCommitResult {
        return this.commit(() => document, options);
    }

    /**
     * 拆分写入清单/三图/明细：先写图与明细，最后写清单，再清理旧清单中不再存在的文件。
     * 这样中途失败时清单仍指向旧版本可用文件。
     */
    private writeStorage(document: MapDocument, beforeFiles: Record<string, string>): void {
        const planned = planMapStorage(document);
        for (const [relativePath, text] of planned) {
            if (relativePath === "map.json" || beforeFiles[relativePath] === text) {
                continue;
            }
            const absolutePath = mapStorageFilePath(this.paths, relativePath);
            mkdirSync(dirname(absolutePath), { recursive: true });
            atomicWriteFile(absolutePath, text);
        }
        const manifestText = planned.get("map.json");
        if (!manifestText) {
            throw new MapError("E_MAP_STORAGE", "总图清单缺失，无法写入");
        }
        if (beforeFiles["map.json"] !== manifestText) {
            atomicWriteFile(this.paths.mapFile, manifestText);
        }
        for (const relativePath of Object.keys(beforeFiles)) {
            if (relativePath === "map.json" || planned.has(relativePath)) {
                continue;
            }
            try {
                const absolutePath = mapStorageFilePath(this.paths, relativePath);
                // Node 25 在 Windows 上对含非 ASCII 字符的路径使用 rmSync({ force: true }) 会静默失败；文件删除改用 unlinkSync。
                unlinkSync(absolutePath);
                this.removeEmptyParents(dirname(absolutePath));
            } catch {
                // 旧文件清理失败不影响本次提交；后续提交会再次尝试。
            }
        }
    }

    /** 删除明细文件后，向上清理空目录，但保留 design 根目录。 */
    private removeEmptyParents(start: string): void {
        let current = start;
        while (current.startsWith(this.paths.designDir) && relative(this.paths.designDir, current) !== "") {
            try {
                rmdirSync(current);
            } catch {
                return;
            }
            current = dirname(current);
        }
    }

    listHistory(limit = DEFAULT_HISTORY_LIMIT): MapCommitSummary[] {
        const index = this.readHistoryIndex();
        const items = index?.items ?? [];
        const known = new Set(items.map((item) => item.revision));
        for (const entry of this.scanSnapshots()) {
            if (known.has(entry.revision)) {
                continue;
            }
            const snapshot = this.tryReadSnapshot(entry.revision);
            if (!snapshot) {
                continue;
            }
            items.push(
                summarize(snapshot, {
                    actor: "system",
                    label: `历史 rev ${entry.revision}`,
                    createdAt: snapshot.updatedAt,
                    changedNodes: 0,
                    changedLinks: 0,
                }),
            );
        }
        return items.sort((left, right) => right.revision - left.revision).slice(0, Math.max(1, limit));
    }

    readSnapshot(revision: number): MapDocument {
        if (!Number.isSafeInteger(revision) || revision < 0) {
            throw new MapError("E_MAP_SNAPSHOT", `无效的 revision：${revision}`);
        }
        const file = mapSnapshotFile(this.paths.historyDir, revision);
        if (!existsSync(file)) {
            throw new MapError("E_MAP_SNAPSHOT", `找不到 revision ${revision} 的快照`, { path: file });
        }
        return readMapDocumentFile(file).document;
    }

    /** 恢复到历史 revision；恢复本身生成新 revision，不删除历史。 */
    restore(revision: number, actor: MapActor = "user"): MapCommitResult {
        const snapshot = this.readSnapshot(revision);
        return this.commit(() => snapshot, { actor, label: `恢复到 rev ${revision}` });
    }

    private tryReadSnapshot(revision: number): MapDocument | null {
        try {
            return this.readSnapshot(revision);
        } catch {
            return null;
        }
    }

    private ensureSnapshot(document: MapDocument, options: { actor: MapActor; label: string }): void {
        const file = mapSnapshotFile(this.paths.historyDir, document.revision);
        if (existsSync(file)) {
            return;
        }
        const summary = summarize(document, {
            actor: options.actor,
            label: options.label,
            createdAt: document.updatedAt,
            changedNodes: 0,
            changedLinks: 0,
        });
        atomicWriteFile(file, `${JSON.stringify(document, null, 2)}\n`);
        const index = this.readHistoryIndex() ?? { version: 1 as const, items: [] };
        if (!index.items.some((item) => item.revision === document.revision)) {
            index.items.push(summary);
            index.items.sort((left, right) => right.revision - left.revision);
            this.writeHistoryIndexFile(index);
        }
    }

    private writeSnapshot(document: MapDocument): void {
        const file = mapSnapshotFile(this.paths.historyDir, document.revision);
        if (!existsSync(file)) {
            atomicWriteFile(file, `${JSON.stringify(document, null, 2)}\n`);
        }
    }

    private scanSnapshots(): SnapshotEntry[] {
        let names: string[];
        try {
            names = readdirSync(this.paths.historyDir);
        } catch {
            return [];
        }
        const entries: SnapshotEntry[] = [];
        for (const fileName of names) {
            const revision = parseSnapshotRevision(fileName);
            if (revision === null) {
                continue;
            }
            const filePath = mapSnapshotFile(this.paths.historyDir, revision);
            try {
                const stats = statSync(filePath);
                entries.push({ revision, filePath, size: stats.size, mtimeMs: stats.mtimeMs });
            } catch {
                // 快照被外部删除时忽略。
            }
        }
        return entries.sort((left, right) => right.revision - left.revision);
    }

    private readHistoryIndex(): MapHistoryIndex | null {
        try {
            const parsed: unknown = JSON.parse(readFileSync(this.paths.historyIndexFile, "utf8"));
            return isHistoryIndex(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }

    private writeHistoryIndexFile(index: MapHistoryIndex): void {
        const items = index.items
            .filter((item) => Number.isSafeInteger(item.revision) && item.revision >= 0)
            .slice(0, HISTORY_INDEX_LIMIT);
        atomicWriteFile(this.paths.historyIndexFile, `${JSON.stringify({ version: 1, items }, null, 2)}\n`);
    }

    private writeHistoryIndex(summary: MapCommitSummary, remaining: Set<number> | null): void {
        const index = this.readHistoryIndex() ?? { version: 1 as const, items: [] };
        const items = index.items.filter((item) => remaining === null || remaining.has(item.revision));
        const existing = items.findIndex((item) => item.revision === summary.revision);
        if (existing >= 0) {
            items[existing] = summary;
        } else {
            items.push(summary);
        }
        items.sort((left, right) => right.revision - left.revision);
        this.writeHistoryIndexFile({ version: 1, items });
    }

    /**
     * 保留最近 N 个全量快照；更早的每个自然日保留 1 个；总量超限时从最旧开始清理。
     * 返回仍然存在的 revision 集合，供 history/index.json 对账。
     */
    private pruneHistory(): Set<number> {
        const entries = this.scanSnapshots();
        if (entries.length === 0) {
            return new Set();
        }
        const removed = new Set<number>();
        const keep = new Set<number>(entries.slice(0, this.historyLimit).map((entry) => entry.revision));
        const daily = new Set<string>();
        const index = this.readHistoryIndex();
        const createdAtByRevision = new Map(index?.items.map((item) => [item.revision, item.createdAt]) ?? []);

        for (const entry of entries.slice(this.historyLimit)) {
            if (keep.has(entry.revision)) {
                continue;
            }
            const createdAt = createdAtByRevision.get(entry.revision) ?? new Date(entry.mtimeMs).toISOString();
            const day = createdAt.slice(0, 10);
            if (!daily.has(day)) {
                daily.add(day);
                keep.add(entry.revision);
                continue;
            }
            removed.add(entry.revision);
        }

        let total = entries.reduce((sum, entry) => sum + entry.size, 0);
        if (total > this.historyMaxBytes) {
            const newest = new Set(entries.slice(0, 10).map((entry) => entry.revision));
            for (const entry of entries) {
                if (total <= this.historyMaxBytes) {
                    break;
                }
                if (newest.has(entry.revision) || !keep.has(entry.revision)) {
                    continue;
                }
                keep.delete(entry.revision);
                removed.add(entry.revision);
                total -= entry.size;
            }
        }

        for (const entry of entries) {
            if (removed.has(entry.revision)) {
                try {
                    unlinkSync(entry.filePath);
                } catch {
                    removed.delete(entry.revision);
                }
            }
        }
        return new Set(entries.filter((entry) => !removed.has(entry.revision)).map((entry) => entry.revision));
    }
}

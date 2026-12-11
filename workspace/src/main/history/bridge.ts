import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { HistoryError, UndoManager } from "../../core/tools";
import type { HistoryEntry, ToolFileChange } from "../../core/tools";
import { workspacePathKey } from "../../core/workspaces";
import { MapService, parseMapDocument, readMapStorage, resolveMapPaths } from "../../design";
import type { MapDocument } from "../../design";
import type { HistoryActionResult, HistoryRequest, HistoryStateView } from "../../shared/ipc";
import { atomicWriteFile } from "../../util/atomic-write";
import type { WorkspaceBridge } from "../workspace/bridge";

export interface HistoryChangeEvent {
    workspacePath: string;
    kind: "file" | "map";
    action: "record" | "undo" | "redo";
    label: string;
    path: string;
    at: string;
    /** 仅总图条目：写回后的当前 revision。 */
    revision: number | null;
}

export interface HistoryBridgeOptions {
    workspace?: WorkspaceBridge;
    now?: () => Date;
    limit?: number;
    onChange?: (event: HistoryChangeEvent) => void;
}

function key(path: string): string {
    return workspacePathKey(path);
}

function readText(path: string): string | null {
    try {
        return readFileSync(path, "utf8");
    } catch {
        return null;
    }
}

/** 递归按键名排序后序列化，避免三图存储拆装导致的对象键顺序差异。 */
function stableStringify(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map((item) => stableStringify(item)).join(",")}]`;
    }
    if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

function mapSemanticKeyOf(document: Pick<MapDocument, "schemaVersion" | "rootId" | "nodes" | "links">): string {
    return stableStringify({
        schemaVersion: document.schemaVersion,
        rootId: document.rootId,
        nodes: document.nodes,
        links: document.links,
    });
}

/** 总图按语义比较，忽略 revision/updatedAt 等每次写回都会变化的字段。 */
function mapSemanticKey(content: string | null): string | null {
    if (content === null) {
        return null;
    }
    try {
        return mapSemanticKeyOf(JSON.parse(content) as MapDocument);
    } catch {
        return `invalid:${content}`;
    }
}

/** 从三图存储装配总图并生成语义键；manifest 路径本身不含节点数据。 */
function readStoredMapSemanticKey(mapFile: string): string | null {
    try {
        return mapSemanticKeyOf(readMapStorage(resolveMapPaths(dirname(dirname(mapFile)))).document);
    } catch {
        return null;
    }
}

/**
 * 主进程历史桥：按工作区隔离撤销/重做栈。
 * 文件与总图共用 `UndoManager`，总图条目随 M4 接入。
 */
export class HistoryBridge {
    private readonly workspace?: WorkspaceBridge;
    private readonly now?: () => Date;
    private readonly limit?: number;
    private readonly onChange?: (event: HistoryChangeEvent) => void;
    private readonly managers = new Map<string, UndoManager>();

    constructor(options: HistoryBridgeOptions = {}) {
        if (options.workspace) {
            this.workspace = options.workspace;
        }
        if (options.now) {
            this.now = options.now;
        }
        if (options.limit !== undefined) {
            this.limit = options.limit;
        }
        if (options.onChange) {
            this.onChange = options.onChange;
        }
    }

    record(workspacePath: string, change: ToolFileChange): void {
        const entry = this.manager(workspacePath).record(change);
        if (entry) {
            this.emit(workspacePath, entry, "record");
        }
    }

    state(request: HistoryRequest): HistoryStateView {
        return this.manager(request.workspacePath).state();
    }

    undo(request: HistoryRequest): HistoryActionResult {
        this.assertWritable(request.workspacePath);
        const entry = this.manager(request.workspacePath).undo();
        this.emit(request.workspacePath, entry, "undo");
        return {
            state: this.manager(request.workspacePath).state(),
            path: entry.path,
            label: entry.label,
        };
    }

    redo(request: HistoryRequest): HistoryActionResult {
        this.assertWritable(request.workspacePath);
        const entry = this.manager(request.workspacePath).redo();
        this.emit(request.workspacePath, entry, "redo");
        return {
            state: this.manager(request.workspacePath).state(),
            path: entry.path,
            label: entry.label,
        };
    }

    forget(workspacePath: string): void {
        this.managers.delete(key(workspacePath));
    }

    dispose(): void {
        this.managers.clear();
    }

    private manager(workspacePath: string): UndoManager {
        const normalized = key(workspacePath);
        let manager = this.managers.get(normalized);
        if (!manager) {
            manager = new UndoManager({
                ...(this.now ? { now: this.now } : {}),
                ...(this.limit !== undefined ? { limit: this.limit } : {}),
                apply: (entry, content) => this.applyEntry(workspacePath, entry, content),
                matches: (entry, expected) => this.matchesEntry(entry, expected),
            });
            this.managers.set(normalized, manager);
        }
        return manager;
    }

    private matchesEntry(entry: HistoryEntry, expected: string | null): boolean {
        if (entry.kind === "map") {
            return readStoredMapSemanticKey(entry.path) === mapSemanticKey(expected);
        }
        return readText(entry.path) === expected;
    }

    private applyEntry(workspacePath: string, entry: HistoryEntry, content: string | null): void {
        if (entry.kind !== "map") {
            if (content === null) {
                rmSync(entry.path, { force: true });
                return;
            }
            atomicWriteFile(entry.path, content);
            return;
        }
        if (content === null) {
            throw new HistoryError("E_HISTORY_NOT_FOUND", "总图撤销快照缺失，无法写回");
        }
        const document = parseMapDocument(content, entry.path);
        new MapService(workspacePath, this.now ? { now: this.now } : {}).replaceDocument(document, "user", {
            message: entry.label,
        });
    }

    private emit(workspacePath: string, entry: HistoryEntry, action: HistoryChangeEvent["action"]): void {
        if (!this.onChange) {
            return;
        }
        let revision: number | null = null;
        if (entry.kind === "map") {
            try {
                revision = readMapStorage(resolveMapPaths(dirname(dirname(entry.path)))).document.revision;
            } catch {
                revision = null;
            }
        }
        this.onChange({
            workspacePath,
            kind: entry.kind,
            action,
            label: entry.label,
            path: entry.path,
            at: entry.at,
            revision,
        });
    }

    private assertWritable(workspacePath: string): void {
        if (!this.workspace) {
            return;
        }
        const open = this.workspace.getOpenWorkspace(workspacePath);
        if (!open) {
            throw new HistoryError("E_HISTORY_NOT_FOUND", "工作区未打开或锁已被其他实例接管");
        }
        if (open.readOnly || open.needsTrust || open.needsInitialize) {
            throw new HistoryError("E_HISTORY_READ_ONLY", "当前工作区只读，不能撤销或重做修改");
        }
    }
}

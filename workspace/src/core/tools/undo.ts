import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { atomicWriteFile } from "../../util/atomic-write";
import type { ToolFileChange } from "./types";

export const HISTORY_LIMIT = 30;

export class HistoryError extends Error {
    readonly code: "E_HISTORY_EMPTY" | "E_HISTORY_CONFLICT" | "E_HISTORY_NOT_FOUND" | "E_HISTORY_READ_ONLY";

    constructor(code: HistoryError["code"], message: string) {
        super(message);
        this.name = "HistoryError";
        this.code = code;
    }
}

export interface HistoryEntry extends ToolFileChange {
    id: string;
    at: string;
}

/** 自定义撤销/重做写回；总图通过领域服务生成新 revision。 */
export type HistoryApply = (entry: HistoryEntry, content: string | null) => void;

/** 自定义磁盘一致性检查；文件用原文比较，总图用语义比较。 */
export type HistoryMatch = (entry: HistoryEntry, expected: string | null) => boolean;

export interface HistoryEntryView {
    id: string;
    kind: "file" | "map";
    label: string;
    path: string;
    at: string;
}

export interface HistoryState {
    canUndo: boolean;
    canRedo: boolean;
    undoLabel?: string;
    redoLabel?: string;
    entries: HistoryEntryView[];
    redoEntries: HistoryEntryView[];
}

function toView(entry: HistoryEntry): HistoryEntryView {
    return {
        id: entry.id,
        kind: entry.kind,
        label: entry.label,
        path: entry.path,
        at: entry.at,
    };
}

/**
 * 工作区级撤销/重做栈（FR-AG-08）：
 * - 写入前记录完整文本快照，内存最多 30 条；
 * - 撤销/重做前校验当前磁盘内容，发现外部修改时拒绝静默覆盖；
 * - 文件与总图共用同一入口，`kind` 预留 `map`。
 */
export class UndoManager {
    private readonly now: () => Date;
    private readonly limit: number;
    private readonly applyTarget: HistoryApply;
    private readonly matches: HistoryMatch;
    private undoStack: HistoryEntry[] = [];
    private redoStack: HistoryEntry[] = [];

    constructor(
        options: {
            now?: () => Date;
            limit?: number;
            apply?: HistoryApply;
            matches?: HistoryMatch;
        } = {},
    ) {
        this.now = options.now ?? (() => new Date());
        this.limit = options.limit ?? HISTORY_LIMIT;
        this.applyTarget = options.apply ?? ((entry, content) => this.applyFile(entry.path, content));
        this.matches = options.matches ?? ((entry, expected) => readCurrent(entry.path) === expected);
    }

    record(change: ToolFileChange): HistoryEntry | null {
        if (change.before === change.after) {
            return null;
        }
        if (this.undoStack.length >= this.limit) {
            this.undoStack.shift();
        }
        const entry: HistoryEntry = {
            ...change,
            id: `hist_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
            at: this.now().toISOString(),
        };
        this.undoStack.push(entry);
        this.redoStack = [];
        return entry;
    }

    state(): HistoryState {
        const lastUndo = this.undoStack.at(-1);
        const lastRedo = this.redoStack.at(-1);
        return {
            canUndo: this.undoStack.length > 0,
            canRedo: this.redoStack.length > 0,
            ...(lastUndo ? { undoLabel: lastUndo.label } : {}),
            ...(lastRedo ? { redoLabel: lastRedo.label } : {}),
            entries: this.undoStack.map(toView),
            redoEntries: this.redoStack.map(toView),
        };
    }

    undo(): HistoryEntry {
        const entry = this.undoStack.at(-1);
        if (!entry) {
            throw new HistoryError("E_HISTORY_EMPTY", "没有可撤销的修改");
        }
        // 先校验磁盘内容，冲突时保留栈，避免一次失败就丢失可撤销记录。
        this.assertCurrent(entry, entry.after, "撤销");
        this.applyTarget(entry, entry.before);
        this.undoStack.pop();
        this.redoStack.push(entry);
        return entry;
    }

    redo(): HistoryEntry {
        const entry = this.redoStack.at(-1);
        if (!entry) {
            throw new HistoryError("E_HISTORY_EMPTY", "没有可重做的修改");
        }
        this.assertCurrent(entry, entry.before, "重做");
        this.applyTarget(entry, entry.after);
        this.redoStack.pop();
        this.undoStack.push(entry);
        return entry;
    }

    clear(): void {
        this.undoStack = [];
        this.redoStack = [];
    }

    private assertCurrent(entry: HistoryEntry, expected: string | null, action: string): void {
        if (!this.matches(entry, expected)) {
            throw new HistoryError(
                "E_HISTORY_CONFLICT",
                `${action}被拒绝：${entry.label} 的文件内容已被外部修改，请先重新读取或确认后再操作。`,
            );
        }
    }

    private applyFile(path: string, content: string | null): void {
        if (content === null) {
            rmSync(path, { force: true });
            return;
        }
        atomicWriteFile(path, content);
    }
}

function readCurrent(path: string): string | null {
    if (!existsSync(path)) {
        return null;
    }
    try {
        return readFileSync(path, "utf8");
    } catch {
        return null;
    }
}

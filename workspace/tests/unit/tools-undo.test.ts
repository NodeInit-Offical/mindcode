import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HistoryError, UndoManager } from "../../src/core/tools";

const cleanups: Array<() => void> = [];

function createRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "mindcode-undo-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

function expectHistoryError(action: () => unknown, code: HistoryError["code"]): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(HistoryError);
        expect((error as HistoryError).code).toBe(code);
        return;
    }
    throw new Error(`应当抛出 ${code}`);
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

describe("撤销/重做栈", () => {
    it("撤销恢复 before、重做恢复 after，并更新状态", () => {
        const root = createRoot();
        const file = join(root, "note.txt");
        writeFileSync(file, "after", "utf8");
        let tick = 0;
        const manager = new UndoManager({
            now: () => new Date(Date.parse("2026-12-03T00:00:00.000Z") + tick++ * 1000),
        });

        const entry = manager.record({
            kind: "file",
            path: file,
            label: "写入 note.txt",
            before: "before",
            after: "after",
        });
        expect(entry).not.toBeNull();
        expect(manager.state()).toMatchObject({
            canUndo: true,
            canRedo: false,
            undoLabel: "写入 note.txt",
        });
        expect(manager.state().entries[0]).toMatchObject({ kind: "file", path: file, label: "写入 note.txt" });

        manager.undo();
        expect(readFileSync(file, "utf8")).toBe("before");
        expect(manager.state()).toMatchObject({
            canUndo: false,
            canRedo: true,
            redoLabel: "写入 note.txt",
        });

        manager.redo();
        expect(readFileSync(file, "utf8")).toBe("after");
        expect(manager.state().canUndo).toBe(true);
        expect(manager.state().canRedo).toBe(false);
    });

    it("新文件撤销时删除，重做时重新创建", () => {
        const root = createRoot();
        const file = join(root, "new.txt");
        writeFileSync(file, "created", "utf8");
        const manager = new UndoManager();
        manager.record({ kind: "file", path: file, label: "新建 new.txt", before: null, after: "created" });

        manager.undo();
        expect(() => readFileSync(file, "utf8")).toThrow();
        manager.redo();
        expect(readFileSync(file, "utf8")).toBe("created");
    });

    it("磁盘内容被外部修改时拒绝覆盖，并保留栈", () => {
        const root = createRoot();
        const file = join(root, "conflict.txt");
        writeFileSync(file, "after", "utf8");
        const manager = new UndoManager();
        manager.record({ kind: "file", path: file, label: "写入 conflict.txt", before: "before", after: "after" });
        writeFileSync(file, "外部修改", "utf8");

        expectHistoryError(() => manager.undo(), "E_HISTORY_CONFLICT");
        expect(manager.state().canUndo).toBe(true);
        expect(manager.state().undoLabel).toBe("写入 conflict.txt");
        expect(readFileSync(file, "utf8")).toBe("外部修改");

        writeFileSync(file, "after", "utf8");
        manager.undo();
        expect(readFileSync(file, "utf8")).toBe("before");
    });

    it("重做冲突同样拒绝覆盖，并保留可重做项", () => {
        const root = createRoot();
        const file = join(root, "redo.txt");
        writeFileSync(file, "after", "utf8");
        const manager = new UndoManager();
        manager.record({ kind: "file", path: file, label: "写入 redo.txt", before: "before", after: "after" });
        manager.undo();
        writeFileSync(file, "外部修改", "utf8");

        expectHistoryError(() => manager.redo(), "E_HISTORY_CONFLICT");
        expect(manager.state().canRedo).toBe(true);
        expect(manager.state().canUndo).toBe(false);
    });

    it("超过上限时丢弃最早条目，且无变化不记录", () => {
        const root = createRoot();
        const manager = new UndoManager({ limit: 3 });
        expect(
            manager.record({ kind: "file", path: join(root, "same.txt"), label: "无变化", before: "x", after: "x" }),
        ).toBeNull();
        expect(manager.state().canUndo).toBe(false);

        for (let index = 1; index <= 4; index += 1) {
            const file = join(root, `f${index}.txt`);
            writeFileSync(file, `after-${index}`, "utf8");
            manager.record({
                kind: "file",
                path: file,
                label: `写入 f${index}`,
                before: `before-${index}`,
                after: `after-${index}`,
            });
        }
        const state = manager.state();
        expect(state.entries).toHaveLength(3);
        expect(state.entries.map((entry) => entry.label)).toEqual(["写入 f2", "写入 f3", "写入 f4"]);

        manager.undo();
        expect(readFileSync(join(root, "f4.txt"), "utf8")).toBe("before-4");
        manager.undo();
        manager.undo();
        expect(manager.state().canUndo).toBe(false);
        expect(() => readFileSync(join(root, "f1.txt"), "utf8")).not.toThrow();
    });

    it("空栈报错且 clear 清空撤销与重做", () => {
        const root = createRoot();
        const file = join(root, "clear.txt");
        writeFileSync(file, "after", "utf8");
        const manager = new UndoManager();
        expectHistoryError(() => manager.undo(), "E_HISTORY_EMPTY");
        expectHistoryError(() => manager.redo(), "E_HISTORY_EMPTY");

        manager.record({ kind: "file", path: file, label: "写入", before: "before", after: "after" });
        manager.undo();
        manager.clear();
        expect(manager.state()).toMatchObject({ canUndo: false, canRedo: false, entries: [], redoEntries: [] });
    });

    it("记录总图类型条目，为 M4 预留统一栈", () => {
        const manager = new UndoManager();
        manager.record({
            kind: "map",
            path: "design/map.json",
            label: "更新总图",
            before: "{}",
            after: '{"revision":1}',
        });
        expect(manager.state().entries[0]).toMatchObject({ kind: "map", path: "design/map.json" });
    });
});

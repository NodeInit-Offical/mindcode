import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HistoryError } from "../../src/core/tools";
import { MapService, readMapStorage, resolveMapPaths } from "../../src/design";
import { HistoryBridge } from "../../src/main/history";
import { WorkspaceBridge } from "../../src/main/workspace";

const cleanups: Array<() => void> = [];

function createClock(start = "2026-12-03T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 1_000;
        return value;
    };
}

function createFixture() {
    const home = mkdtempSync(join(tmpdir(), "mindcode-history-"));
    const workspace = new WorkspaceBridge({ home, now: createClock() });
    const root = join(home, "projects", "history-lab");
    workspace.create({ path: root, kind: "plain" });
    const otherRoot = join(home, "projects", "history-other");
    workspace.create({ path: otherRoot, kind: "plain" });
    const history = new HistoryBridge({ workspace, now: createClock("2026-12-03T01:00:00.000Z") });
    cleanups.push(() => {
        history.dispose();
        workspace.dispose();
        rmSync(home, { recursive: true, force: true });
    });
    return { home, root, otherRoot, workspace, history };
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

describe("历史桥", () => {
    it("按工作区记录并撤销/重做文件修改", () => {
        const { root, history } = createFixture();
        const file = join(root, "src", "a.ts");
        mkdirSync(join(root, "src"), { recursive: true });
        writeFileSync(file, "after", "utf8");
        history.record(root, { kind: "file", path: file, label: "写入 a.ts", before: "before", after: "after" });

        expect(history.state({ workspacePath: root })).toMatchObject({
            canUndo: true,
            canRedo: false,
            undoLabel: "写入 a.ts",
        });

        const undone = history.undo({ workspacePath: root });
        expect(readFileSync(file, "utf8")).toBe("before");
        expect(undone).toMatchObject({ path: file, label: "写入 a.ts" });
        expect(undone.state).toMatchObject({ canUndo: false, canRedo: true });

        const redone = history.redo({ workspacePath: root });
        expect(readFileSync(file, "utf8")).toBe("after");
        expect(redone.state.canUndo).toBe(true);
    });

    it("不同工作区的撤销栈相互隔离", () => {
        const { root, otherRoot, history } = createFixture();
        const first = join(root, "one.txt");
        const second = join(otherRoot, "two.txt");
        writeFileSync(first, "a2", "utf8");
        writeFileSync(second, "b2", "utf8");
        history.record(root, { kind: "file", path: first, label: "工作区一", before: "a1", after: "a2" });
        history.record(otherRoot, { kind: "file", path: second, label: "工作区二", before: "b1", after: "b2" });

        expect(history.state({ workspacePath: root }).entries.map((entry) => entry.label)).toEqual(["工作区一"]);
        expect(history.state({ workspacePath: otherRoot }).entries.map((entry) => entry.label)).toEqual(["工作区二"]);

        history.undo({ workspacePath: root });
        expect(readFileSync(first, "utf8")).toBe("a1");
        expect(readFileSync(second, "utf8")).toBe("b2");
    });

    it("工作区关闭后拒绝撤销，forget 清理该工作区状态", () => {
        const { root, workspace, history } = createFixture();
        const file = join(root, "note.txt");
        writeFileSync(file, "after", "utf8");
        history.record(root, { kind: "file", path: file, label: "写入", before: "before", after: "after" });

        workspace.close(root);
        expectHistoryError(() => history.undo({ workspacePath: root }), "E_HISTORY_NOT_FOUND");

        workspace.open(root);
        expect(history.state({ workspacePath: root }).canUndo).toBe(true);
        history.forget(root);
        expect(history.state({ workspacePath: root })).toMatchObject({ canUndo: false, entries: [] });
    });

    it("总图撤销/重做写回新 revision 并保持语义", () => {
        const { home, workspace, history } = createFixture();
        const root = join(home, "projects", "map-hist");
        workspace.create({ path: root, kind: "design", template: "blank" });
        const service = new MapService(root, { now: createClock("2026-12-03T02:00:00.000Z") });
        const result = service.apply(
            [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
            "user",
            { message: "新增库存分组" },
        );
        const mapFile = resolveMapPaths(root).mapFile;
        history.record(root, {
            kind: "map",
            path: mapFile,
            label: result.message ?? "新增库存分组",
            before: JSON.stringify(result.before),
            after: JSON.stringify(result.after),
        });

        const undone = history.undo({ workspacePath: root });
        expect(undone).toMatchObject({ path: mapFile, label: "新增库存分组" });
        const afterUndo = readMapStorage(resolveMapPaths(root)).document;
        expect(afterUndo.revision).toBe(2);
        expect(afterUndo.nodes).toEqual(result.before.nodes);
        expect(Object.values(afterUndo.nodes).some((node) => node.name === "库存")).toBe(false);

        history.redo({ workspacePath: root });
        const afterRedo = readMapStorage(resolveMapPaths(root)).document;
        expect(afterRedo.revision).toBe(3);
        expect(Object.values(afterRedo.nodes).some((node) => node.name === "库存")).toBe(true);
        expect(afterRedo.nodes).toEqual(result.after.nodes);
    });

    it("总图被外部修改后撤销返回冲突并保留撤销栈", () => {
        const { home, workspace, history } = createFixture();
        const root = join(home, "projects", "map-conflict");
        workspace.create({ path: root, kind: "design", template: "blank" });
        const service = new MapService(root, { now: createClock("2026-12-03T03:00:00.000Z") });
        const result = service.apply(
            [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
            "user",
        );
        history.record(root, {
            kind: "map",
            path: resolveMapPaths(root).mapFile,
            label: "新增库存分组",
            before: JSON.stringify(result.before),
            after: JSON.stringify(result.after),
        });
        service.apply([{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "报表" } }], "user");

        expectHistoryError(() => history.undo({ workspacePath: root }), "E_HISTORY_CONFLICT");
        expect(history.state({ workspacePath: root }).canUndo).toBe(true);
        expect(history.state({ workspacePath: root }).entries[0]?.label).toBe("新增库存分组");
    });

    it("只读或未初始化工作区拒绝撤销与重做", () => {
        const { home, workspace, history } = createFixture();
        const uninitialized = join(home, "projects", "uninitialized");
        mkdirSync(uninitialized, { recursive: true });
        const file = join(uninitialized, "note.txt");
        writeFileSync(file, "after", "utf8");
        workspace.open(uninitialized);
        history.record(uninitialized, { kind: "file", path: file, label: "写入", before: "before", after: "after" });

        expectHistoryError(() => history.undo({ workspacePath: uninitialized }), "E_HISTORY_READ_ONLY");
        const state = history.state({ workspacePath: uninitialized });
        expect(state.canUndo).toBe(true);
        expect(state.entries[0]?.label).toBe("写入");
    });
});

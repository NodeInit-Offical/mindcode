import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MapError } from "../../src/design";
import { HistoryBridge, type HistoryChangeEvent } from "../../src/main/history";
import { MapBridge } from "../../src/main/map";
import { WorkspaceBridge } from "../../src/main/workspace";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

function expectMapError(action: () => unknown, code: MapError["code"]): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(MapError);
        expect((error as MapError).code).toBe(code);
        return;
    }
    throw new Error(`应当抛出 ${code}`);
}

function createFixture() {
    const home = mkdtempSync(join(tmpdir(), "mindcode-map-bridge-"));
    const workspace = new WorkspaceBridge({ home });
    const root = join(home, "projects", "map-lab");
    workspace.create({ path: root, kind: "design", template: "blank" });
    const events: HistoryChangeEvent[] = [];
    const history = new HistoryBridge({
        workspace,
        onChange: (event) => {
            events.push(event);
        },
    });
    const map = new MapBridge({ workspace, history });
    cleanups.push(() => {
        history.dispose();
        workspace.dispose();
        rmSync(home, { recursive: true, force: true });
    });
    return { home, root, workspace, history, map, events };
}

const addGroup = (name: string) => ({
    op: "add" as const,
    parentId: "n_func",
    node: { type: "functionGroup" as const, name },
});

const ONE_PIXEL_PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("总图服务桥", () => {
    it("加载设计工作区返回文档、校验与只读标记", () => {
        const { root, map } = createFixture();
        const loaded = map.load({ workspacePath: root });
        expect(loaded.readOnly).toBe(false);
        expect(loaded.document.nodes.n_root).toMatchObject({ type: "project" });
        expect(loaded.validation.errors).toEqual([]);
        expect(loaded.validation.counts.nodes).toBe(Object.keys(loaded.document.nodes).length);
    });

    it("普通工作区、关闭的工作区与非设计工作区被拒绝", () => {
        const { home, root, workspace, map } = createFixture();
        const plainRoot = join(home, "projects", "plain-lab");
        workspace.create({ path: plainRoot, kind: "plain" });
        expectMapError(() => map.load({ workspacePath: plainRoot }), "E_MAP_READ_ONLY");

        workspace.close(root);
        expectMapError(() => map.load({ workspacePath: root }), "E_MAP_LOCKED");
    });

    it("应用补丁写回 revision、记录撤销并广播事件", () => {
        const { root, history, map, events } = createFixture();
        const result = map.applyPatch({
            workspacePath: root,
            ops: [addGroup("库存")],
            scope: "function",
            message: "新增库存分组",
        });
        expect(result).toMatchObject({
            revision: 1,
            message: "新增库存分组",
            errors: [],
            diff: { addedNodes: [expect.objectContaining({ name: "库存" })] },
        });
        expect(Object.values(result.document.nodes).some((node) => node.name === "库存")).toBe(true);

        expect(history.state({ workspacePath: root })).toMatchObject({
            canUndo: true,
            undoLabel: "新增库存分组",
        });
        expect(events.at(-1)).toMatchObject({
            kind: "map",
            action: "record",
            revision: 1,
            label: "新增库存分组",
        });

        const historyItems = map.history({ workspacePath: root, limit: 10 });
        expect(historyItems[0]).toMatchObject({ revision: 1, label: "新增库存分组" });
    });

    it("expectedRevision 不匹配时返回 E_MAP_CONFLICT 且不写盘", () => {
        const { root, map } = createFixture();
        map.applyPatch({ workspacePath: root, ops: [addGroup("库存")], scope: "function" });
        expectMapError(
            () =>
                map.applyPatch({
                    workspacePath: root,
                    ops: [addGroup("报表")],
                    scope: "function",
                    expectedRevision: 0,
                }),
            "E_MAP_CONFLICT",
        );
        const loaded = map.load({ workspacePath: root });
        expect(loaded.document.revision).toBe(1);
        expect(Object.values(loaded.document.nodes).some((node) => node.name === "报表")).toBe(false);
    });

    it("恢复历史 revision 会生成新 revision 并记录", () => {
        const { root, history, map, events } = createFixture();
        map.applyPatch({ workspacePath: root, ops: [addGroup("库存")], scope: "function", message: "新增库存分组" });
        const restored = map.restore({ workspacePath: root, revision: 0 });
        expect(restored.revision).toBe(2);
        expect(Object.values(restored.document.nodes).some((node) => node.name === "库存")).toBe(false);
        expect(restored.message).toBe("恢复到 rev 0");
        expect(history.state({ workspacePath: root }).undoLabel).toBe("恢复到 rev 0");
        expect(events.at(-1)).toMatchObject({ action: "record", revision: 2 });
    });

    it("总图撤销/重做通过 history 桥生成新 revision 并广播", () => {
        const { root, history, map, events } = createFixture();
        map.applyPatch({ workspacePath: root, ops: [addGroup("库存")], scope: "function", message: "新增库存分组" });

        history.undo({ workspacePath: root });
        const afterUndo = map.load({ workspacePath: root }).document;
        expect(afterUndo.revision).toBe(2);
        expect(Object.values(afterUndo.nodes).some((node) => node.name === "库存")).toBe(false);
        expect(events.at(-1)).toMatchObject({ kind: "map", action: "undo", revision: 2 });

        history.redo({ workspacePath: root });
        const afterRedo = map.load({ workspacePath: root }).document;
        expect(afterRedo.revision).toBe(3);
        expect(Object.values(afterRedo.nodes).some((node) => node.name === "库存")).toBe(true);
        expect(events.at(-1)).toMatchObject({ kind: "map", action: "redo", revision: 3 });
    });

    it("校验 strict 与导出记录 file 撤销条目", () => {
        const { root, history, map } = createFixture();
        const report = map.validate({ workspacePath: root, strict: true });
        expect(report.ok).toBe(true);

        const exported = map.export({ workspacePath: root, format: "json" });
        expect(exported).toMatchObject({
            format: "json",
            relativePath: "design/exports/map-rev0.json",
            warnings: 0,
        });
        expect(exported.bytes).toBeGreaterThan(0);
        expect(history.state({ workspacePath: root })).toMatchObject({
            canUndo: true,
            undoLabel: "导出总图 json：design/exports/map-rev0.json",
        });
        expect(history.state({ workspacePath: root }).entries[0]?.kind).toBe("file");
    });

    it("PNG 导出按范围写入并保留扩展名", () => {
        const { root, map } = createFixture();
        const exported = map.export({
            workspacePath: root,
            format: "png",
            scope: "function",
            pngBase64: ONE_PIXEL_PNG,
        });
        expect(exported).toMatchObject({
            format: "png",
            scope: "function",
            relativePath: "design/exports/map-rev0-function.png",
            fileName: "map-rev0-function.png",
        });
        const buffer = readFileSync(exported.path);
        expect(buffer.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(exported.bytes).toBe(buffer.length);

        expectMapError(() => map.export({ workspacePath: root, format: "png" }), "E_MAP_EXPORT");
    });

    it("导入 JSON 覆盖总图并生成新 revision 与历史", () => {
        const { root, history, map } = createFixture();
        const exported = map.export({ workspacePath: root, format: "json" });
        const imported = map.importJson({
            workspacePath: root,
            filePath: exported.path,
            expectedRevision: 0,
        });
        expect(imported).toMatchObject({
            revision: 1,
            sourcePath: exported.path,
            actor: "user",
            message: "导入总图 JSON：map-rev0.json",
            errors: [],
        });
        expect(imported.document.revision).toBe(1);
        expect(map.load({ workspacePath: root }).document.revision).toBe(1);
        expect(history.state({ workspacePath: root }).undoLabel).toBe("导入总图 JSON：map-rev0.json");
        expect(history.state({ workspacePath: root }).entries).toContainEqual(
            expect.objectContaining({
                kind: "map",
                label: "导入总图 JSON：map-rev0.json",
            }),
        );
    });

    it("导入 JSON 的 expectedRevision 冲突时不覆盖", () => {
        const { root, map } = createFixture();
        map.applyPatch({ workspacePath: root, ops: [addGroup("库存")], scope: "function" });
        const exported = map.export({ workspacePath: root, format: "json" });
        expect(exported.fileName).toBe("map-rev1.json");
        expectMapError(
            () =>
                map.importJson({
                    workspacePath: root,
                    filePath: exported.path,
                    expectedRevision: 0,
                }),
            "E_MAP_CONFLICT",
        );
        const loaded = map.load({ workspacePath: root });
        expect(loaded.document.revision).toBe(1);
        expect(Object.values(loaded.document.nodes).some((node) => node.name === "库存")).toBe(true);
    });

    it("导入拒绝非 JSON 文件与非法结构", () => {
        const { home, root, map } = createFixture();
        const textPath = join(home, "map.txt");
        writeFileSync(textPath, "{}");
        expectMapError(() => map.importJson({ workspacePath: root, filePath: textPath }), "E_MAP_INVALID");

        const brokenPath = join(home, "broken.json");
        writeFileSync(brokenPath, "{ not-json");
        expectMapError(() => map.importJson({ workspacePath: root, filePath: brokenPath }), "E_MAP_INVALID");

        const incompletePath = join(home, "incomplete.json");
        writeFileSync(incompletePath, "{}");
        expectMapError(() => map.importJson({ workspacePath: root, filePath: incompletePath }), "E_MAP_INVALID");
    });
});

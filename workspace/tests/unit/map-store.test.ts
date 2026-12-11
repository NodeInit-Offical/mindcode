import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { acquireFileLock } from "../../src/core/workspaces";
import { MapError, MapStore, mapSnapshotFile, parseMapDocument, resolveMapPaths } from "../../src/design";
import { createTemporaryMap, makeInitialDocument, makeValidDocument, readMapFile } from "./support/map-fixture";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

function createStore(document = makeInitialDocument()) {
    const temp = createTemporaryMap(document);
    cleanups.push(temp.cleanup);
    const paths = resolveMapPaths(temp.root);
    const store = new MapStore(temp.root, {
        now: () => new Date("2026-12-03T01:00:00.000Z"),
        lock: { timeoutMs: 50, pollMs: 2, heartbeatMs: 0 },
    });
    return { temp, paths, store };
}

describe("总图存储 · 加载", () => {
    it("加载合法总图并记录 hash/mtime", () => {
        const { store, paths } = createStore();
        const snapshot = store.load();
        expect(snapshot.document.revision).toBe(0);
        expect(snapshot.document.rootId).toBe("n_root");
        expect(snapshot.document.nodes.n_root?.type).toBe("project");
        expect(snapshot.stamp.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(snapshot.stamp.size).toBeGreaterThan(0);
        expect(paths.mapFile.replaceAll("\\", "/").endsWith("design/map.json")).toBe(true);
    });

    it("JSON 损坏时给出文件路径与行列", () => {
        const { temp, paths, store } = createStore();
        writeFileSync(paths.mapFile, '{\n  "schemaVersion": 1,\n  "nodes": {\n');
        let caught: unknown;
        try {
            store.load();
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(MapError);
        const error = caught as MapError;
        expect(error.code).toBe("E_MAP_INVALID");
        expect(error.path).toBe(paths.mapFile);
        expect(error.message).toContain("第");
        expect(temp.mapFile).toBe(paths.mapFile);
    });

    it("结构错误定位到 nodes.<id>.<field>", () => {
        const { paths, store } = createStore(makeValidDocument());
        const fragment = JSON.parse(readFileSync(paths.modelFile, "utf8")) as {
            nodes: Record<string, { name: string }>;
        };
        const key = Object.keys(fragment.nodes)[0];
        if (!key) {
            throw new Error("功能图缺少节点");
        }
        const node = fragment.nodes[key];
        if (!node) {
            throw new Error("功能图缺少节点");
        }
        node.name = "";
        writeFileSync(paths.modelFile, JSON.stringify(fragment));
        let caught: unknown;
        try {
            store.load();
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(MapError);
        const error = caught as MapError;
        expect(error.code).toBe("E_MAP_INVALID");
        expect(error.message).toContain(`nodes.${key}.name`);
    });

    it("更高 schemaVersion 只读拒绝并提示备份", () => {
        const { paths, store } = createStore();
        const manifest = JSON.parse(readFileSync(paths.mapFile, "utf8")) as Record<string, unknown>;
        manifest.schemaVersion = 4;
        writeFileSync(paths.mapFile, JSON.stringify(manifest));
        let caught: unknown;
        try {
            store.load();
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(MapError);
        expect((caught as MapError).code).toBe("E_MAP_VERSION");
        expect((caught as MapError).message).toContain("导出备份");
    });

    it("parseMapDocument 保留未知顶层字段", () => {
        const text = JSON.stringify({ ...makeInitialDocument(), futureField: { a: 1 } });
        const document = parseMapDocument(text);
        expect((document as unknown as Record<string, unknown>).futureField).toEqual({ a: 1 });
    });
});

describe("总图存储 · 写入与快照", () => {
    it("提交后 revision 单调递增并生成旧/新快照", () => {
        const { temp, paths, store } = createStore();
        const first = store.commit(
            (document) => {
                document.nodes.n_root = { ...document.nodes.n_root, name: "第一次修改" };
                return document;
            },
            { actor: "user", label: "修改根节点" },
        );
        expect(first.before.revision).toBe(0);
        expect(first.after.revision).toBe(1);
        expect(first.summary.changedNodes).toBe(1);
        expect(first.summary.label).toBe("修改根节点");
        expect(readMapFile(paths.mapFile).revision).toBe(1);
        expect(existsSync(mapSnapshotFile(paths.historyDir, 0))).toBe(true);
        expect(existsSync(mapSnapshotFile(paths.historyDir, 1))).toBe(true);

        const second = store.commit(
            (document) => {
                document.nodes.n_root = { ...document.nodes.n_root, name: "第二次修改" };
                return document;
            },
            { actor: "agent", label: "再次修改" },
        );
        expect(second.after.revision).toBe(2);
        expect(temp.document.revision).toBe(0);
        expect(store.listHistory().map((item) => item.revision)).toEqual([2, 1, 0]);
        expect(store.listHistory().find((item) => item.revision === 2)?.actor).toBe("agent");
    });

    it("expectedRevision 不匹配时拒绝覆盖", () => {
        const { paths, store } = createStore();
        store.commit((document) => document, { actor: "user", label: "第一次" });
        let caught: unknown;
        try {
            store.commit((document) => document, {
                actor: "user",
                label: "过期写入",
                expectedRevision: 0,
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(MapError);
        expect((caught as MapError).code).toBe("E_MAP_CONFLICT");
        expect(readMapFile(paths.mapFile).revision).toBe(1);
    });

    it("expectedHash 可检测外部修改", () => {
        const { paths, store } = createStore();
        const snapshot = store.load();
        const parsed = JSON.parse(readFileSync(paths.mapFile, "utf8")) as Record<string, unknown>;
        parsed.updatedAt = "2026-12-03T02:00:00.000Z";
        writeFileSync(paths.mapFile, `${JSON.stringify(parsed, null, 2)}\n`);
        let caught: unknown;
        try {
            store.commit((document) => document, {
                actor: "user",
                label: "写入",
                expectedHash: snapshot.stamp.hash,
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(MapError);
        expect((caught as MapError).code).toBe("E_MAP_CONFLICT");
    });

    it("恢复历史 revision 生成新 revision 且不删除历史", () => {
        const { paths, store } = createStore();
        store.commit(
            (document) => {
                document.nodes.n_root = { ...document.nodes.n_root, name: "版本一" };
                return document;
            },
            { actor: "user", label: "版本一" },
        );
        store.commit(
            (document) => {
                document.nodes.n_root = { ...document.nodes.n_root, name: "版本二" };
                return document;
            },
            { actor: "user", label: "版本二" },
        );
        const restored = store.restore(1, "user");
        expect(restored.after.revision).toBe(3);
        expect(restored.after.nodes.n_root?.name).toBe("版本一");
        expect(readMapFile(paths.mapFile).nodes.n_root?.name).toBe("版本一");
        expect(store.readSnapshot(2).nodes.n_root?.name).toBe("版本二");
        expect(store.listHistory().map((item) => item.revision)).toContain(1);
    });

    it("快照缺失时给出 E_MAP_SNAPSHOT", () => {
        const { store } = createStore();
        expect(() => store.readSnapshot(99)).toThrowError(MapError);
        try {
            store.readSnapshot(99);
        } catch (error) {
            expect((error as MapError).code).toBe("E_MAP_SNAPSHOT");
        }
    });

    it("map.lock 被占用时拒绝写入", () => {
        const { paths, store } = createStore();
        const lock = acquireFileLock(paths.lockFile, { timeoutMs: 10, pollMs: 1, heartbeatMs: 0 });
        try {
            expect(() => store.commit((document) => document, { actor: "user", label: "并发写入" })).toThrowError(
                MapError,
            );
            try {
                store.commit((document) => document, { actor: "user", label: "并发写入" });
            } catch (error) {
                expect((error as MapError).code).toBe("E_MAP_LOCKED");
            }
        } finally {
            lock.release();
        }
        expect(() => store.commit((document) => document, { actor: "user", label: "释放后写入" })).not.toThrow();
    });
});

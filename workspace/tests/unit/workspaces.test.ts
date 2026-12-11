import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, parse, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    WorkspaceError,
    WorkspaceRegistry,
    createWorkspaceId,
    resolveWorkspaceRegistryPaths,
    withFileLock,
} from "../../src/core/workspaces";

const temporaryDirectories: string[] = [];

function createTemporaryHome(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-workspaces-"));
    temporaryDirectories.push(directory);
    return directory;
}

function createWorkspaceDirectory(home: string, relativePath: string): string {
    const directory = join(home, relativePath);
    mkdirSync(directory, { recursive: true });
    return directory;
}

function createClock(start = "2026-12-02T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 60_000;
        return value;
    };
}

function captureError(action: () => unknown): WorkspaceError {
    let caught: unknown;
    try {
        action();
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(WorkspaceError);
    return caught as WorkspaceError;
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("工作区注册表", () => {
    it("缺失时返回空表，新增后写入 v1 并可按 id/路径查询", () => {
        const home = createTemporaryHome();
        const workspacePath = createWorkspaceDirectory(home, "projects/cfuq-design");
        const registry = new WorkspaceRegistry(home, { now: createClock() });

        expect(registry.read().status).toBe("missing");
        expect(registry.list()).toEqual([]);

        const entry = registry.add({
            path: workspacePath,
            name: "CFUQ 设计",
            kind: "design",
            description: "晨风面料仓库系统设计",
            tags: ["cfuq", "仓库", "CFUQ"],
        });

        expect(entry.id).toMatch(/^ws_[0-9A-HJKMNP-TV-Z]{26}$/);
        expect(entry.path).toBe(workspacePath);
        expect(entry.tags).toEqual(["cfuq", "仓库"]);
        expect(entry.lastOpenedAt).toBeNull();

        const state = registry.read();
        expect(state.status).toBe("loaded");
        expect(state.readOnly).toBe(false);
        expect(state.items).toHaveLength(1);

        const file = JSON.parse(readFileSync(join(home, "workspaces.json"), "utf8"));
        expect(file.version).toBe(1);
        expect(file.items[0]).toMatchObject({ id: entry.id, path: workspacePath, kind: "design" });

        expect(registry.get(entry.id)).toEqual(entry);
        expect(registry.findByPath(`${workspacePath}${sep}`)).toEqual(entry);
        expect(readdirSync(home).some((name) => name.endsWith(".tmp"))).toBe(false);
    });

    it("更新显示名/说明/标签/类型，仅删注册项时保留用户目录", () => {
        const home = createTemporaryHome();
        const workspacePath = createWorkspaceDirectory(home, "projects/rename-me");
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const created = registry.add({ path: workspacePath, kind: "design" });

        const updated = registry.update(created.id, {
            name: "新显示名",
            description: "新的说明",
            tags: ["#A", "a", "b"],
            kind: "plain",
        });

        expect(updated).toMatchObject({
            id: created.id,
            name: "新显示名",
            description: "新的说明",
            tags: ["A", "b"],
            kind: "plain",
            path: workspacePath,
            createdAt: created.createdAt,
            lastOpenedAt: null,
        });
        expect(updated.updatedAt).not.toBe(created.updatedAt);

        const unchanged = registry.update(created.id, { name: "新显示名" });
        expect(unchanged.updatedAt).toBe(updated.updatedAt);

        const removed = registry.remove(created.id, { moveToTrash: false });
        expect(removed.trash).toBeNull();
        expect(existsSync(workspacePath)).toBe(true);
        expect(registry.list()).toEqual([]);
        expect(captureError(() => registry.update(created.id, { name: "不存在" })).code).toBe("E_WS_NOT_FOUND");
    });

    it("Windows 路径去重忽略大小写与分隔符写法", () => {
        const home = createTemporaryHome();
        const workspacePath = createWorkspaceDirectory(home, "projects/Demo");
        const registry = new WorkspaceRegistry(home);
        const entry = registry.add({ path: workspacePath });

        expect(captureError(() => registry.add({ path: join(workspacePath, "..", "Demo") })).code).toBe(
            "E_WS_DUPLICATE_PATH",
        );
        if (process.platform === "win32") {
            expect(captureError(() => registry.add({ path: workspacePath.toUpperCase() })).code).toBe(
                "E_WS_DUPLICATE_PATH",
            );
        }
        expect(registry.list()).toHaveLength(1);
        expect(registry.findByPath(workspacePath)?.id).toBe(entry.id);
        if (process.platform === "win32") {
            expect(registry.findByPath(workspacePath.toUpperCase())?.id).toBe(entry.id);
        }
    });

    it("拒绝磁盘根目录、MINDCODE_HOME 与回收目录", () => {
        const home = createTemporaryHome();
        const registry = new WorkspaceRegistry(home);

        for (const unsafePath of [parse(home).root, home, join(home, "trash"), join(home, "trash", "nested")]) {
            expect(captureError(() => registry.add({ path: unsafePath })).code).toBe("E_WS_INVALID");
        }
        expect(registry.list()).toEqual([]);
    });

    it("最近打开按时间倒序、未打开项后置，并遵守上限", () => {
        const home = createTemporaryHome();
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const first = registry.add({ path: createWorkspaceDirectory(home, "recent/a") });
        const second = registry.add({ path: createWorkspaceDirectory(home, "recent/b") });
        const third = registry.add({ path: createWorkspaceDirectory(home, "recent/c") });

        registry.recordOpened(first.id, "2026-12-02T01:00:00.000Z");
        registry.recordOpened(second.id, new Date("2026-12-02T03:00:00.000Z"));
        registry.recordOpened(third.id, "2026-12-02T02:00:00.000Z");

        expect(registry.recent(2).map((item) => item.id)).toEqual([second.id, third.id]);
        expect(registry.list({ sort: "recent" }).map((item) => item.id)).toEqual([second.id, third.id, first.id]);
        expect(registry.list({ sort: "name" }).map((item) => item.name)).toEqual(["a", "b", "c"]);
        expect(registry.recent(0)).toEqual([]);
        expect(captureError(() => registry.recordOpened(first.id, "not-a-date")).code).toBe("E_WS_INVALID");
    });

    it("按名称、说明、标签、路径与类型搜索", () => {
        const home = createTemporaryHome();
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const design = registry.add({
            path: createWorkspaceDirectory(home, "projects/cfuq-design"),
            name: "CFUQ 设计",
            kind: "design",
            description: "晨风面料仓库系统",
            tags: ["cfuq", "warehouse"],
        });
        const plain = registry.add({
            path: createWorkspaceDirectory(home, "projects/api-refactor"),
            name: "api-refactor",
            kind: "plain",
            description: "重构后端接口",
            tags: ["backend"],
        });

        expect(registry.list({ query: "cfuq" }).map((item) => item.id)).toEqual([design.id]);
        expect(registry.list({ query: "晨风" }).map((item) => item.id)).toEqual([design.id]);
        expect(registry.list({ query: "backend api" }).map((item) => item.id)).toEqual([plain.id]);
        expect(registry.list({ tag: "#CFUQ" }).map((item) => item.id)).toEqual([design.id]);
        expect(registry.list({ kind: "plain" }).map((item) => item.id)).toEqual([plain.id]);
        expect(registry.list({ query: "projects" })).toHaveLength(2);
        expect(registry.list({ query: "cfuq", kind: "plain" })).toEqual([]);
    });

    it("同名工作区标记冲突并给出路径尾段", () => {
        const home = createTemporaryHome();
        const firstPath = createWorkspaceDirectory(home, "group-a/demo");
        const secondPath = createWorkspaceDirectory(home, "group-b/demo");
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const first = registry.add({ path: firstPath });
        const second = registry.add({ path: secondPath });

        const items = registry.list({ sort: "name" });
        expect(items.every((item) => item.nameConflict)).toBe(true);
        expect(items.map((item) => item.pathHint).sort()).toEqual(["group-a/demo", "group-b/demo"]);

        rmSync(secondPath, { recursive: true, force: true });
        const missing = registry.list().find((item) => item.id === second.id);
        expect(missing?.pathExists).toBe(false);

        const removed = registry.remove(second.id);
        expect(removed.trash).toBeNull();
        expect(removed.warnings[0]?.code).toBe("WS_PATH_MISSING");
        expect(registry.get(second.id)).toBeNull();
        expect(registry.list().map((item) => item.id)).toEqual([first.id]);
    });

    it("默认移入回收目录并可恢复，不直接删除用户文件", () => {
        const home = createTemporaryHome();
        const workspacePath = createWorkspaceDirectory(home, "projects/trash-me");
        writeFileSync(join(workspacePath, "notes.md"), "keep", "utf8");
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const created = registry.add({
            path: workspacePath,
            name: "回收测试",
            kind: "design",
            tags: ["x"],
        });
        registry.recordOpened(created.id, "2026-12-02T05:00:00.000Z");

        const removed = registry.remove(created.id);
        expect(removed.trash).not.toBeNull();
        const trashPath = removed.trash?.trashPath as string;
        expect(trashPath.startsWith(join(home, "trash"))).toBe(true);
        expect(existsSync(workspacePath)).toBe(false);
        expect(readFileSync(join(trashPath, "notes.md"), "utf8")).toBe("keep");
        expect(registry.list()).toEqual([]);

        const trashList = registry.listTrash();
        expect(trashList).toHaveLength(1);
        expect(trashList[0]).toMatchObject({
            originalPath: workspacePath,
            trashPath,
            trashPathExists: true,
        });
        expect(trashList[0].entry.lastOpenedAt).toBe("2026-12-02T05:00:00.000Z");

        const restored = registry.restore(created.id);
        expect(restored).toMatchObject({
            id: created.id,
            name: "回收测试",
            path: workspacePath,
            kind: "design",
            tags: ["x"],
            lastOpenedAt: "2026-12-02T05:00:00.000Z",
        });
        expect(readFileSync(join(workspacePath, "notes.md"), "utf8")).toBe("keep");
        expect(registry.listTrash()).toEqual([]);
        expect(registry.get(created.id)).toEqual(restored);
        expect(captureError(() => registry.restore(created.id)).code).toBe("E_WS_TRASH_MISSING");
    });

    it("原路径被占用时拒绝恢复，回收目录保持不动", () => {
        const home = createTemporaryHome();
        const workspacePath = createWorkspaceDirectory(home, "projects/restore-conflict");
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const created = registry.add({ path: workspacePath });
        const removed = registry.remove(created.id);
        const trashPath = removed.trash?.trashPath as string;

        createWorkspaceDirectory(home, "projects/restore-conflict");
        expect(captureError(() => registry.restore(created.id)).code).toBe("E_WS_PATH_EXISTS");
        expect(existsSync(trashPath)).toBe(true);
        expect(registry.listTrash()).toHaveLength(1);
        expect(registry.list()).toEqual([]);
    });
});

describe("注册表损坏与版本", () => {
    it("损坏 JSON 备份为 .bak 并重建空表", () => {
        const home = createTemporaryHome();
        const paths = resolveWorkspaceRegistryPaths(home);
        writeFileSync(paths.registryFile, "{broken", "utf8");

        const registry = new WorkspaceRegistry(home);
        const state = registry.read();

        expect(state.status).toBe("corrupt");
        expect(state.items).toEqual([]);
        expect(state.readOnly).toBe(false);
        expect(state.warnings.some((warning) => warning.code === "WS_REGISTRY_CORRUPT")).toBe(true);
        expect(readFileSync(paths.backupFile, "utf8")).toBe("{broken");
        expect(JSON.parse(readFileSync(paths.registryFile, "utf8"))).toEqual({ version: 1, items: [] });

        const entry = registry.add({ path: createWorkspaceDirectory(home, "after-corrupt") });
        expect(entry.id).toMatch(/^ws_/);
    });

    it("单项非法/字段缺失/重复路径时保留有效项并写回", () => {
        const home = createTemporaryHome();
        const paths = resolveWorkspaceRegistryPaths(home);
        const workspacePath = createWorkspaceDirectory(home, "projects/repair-me");
        writeFileSync(
            paths.registryFile,
            JSON.stringify({
                version: 1,
                items: [
                    { id: createWorkspaceId(), path: 42 },
                    { path: workspacePath, tags: ["a", "a", "#b"], createdAt: "bad" },
                    {
                        id: createWorkspaceId(),
                        path: workspacePath,
                        kind: "design",
                        createdAt: new Date().toISOString(),
                    },
                ],
            }),
            "utf8",
        );

        const registry = new WorkspaceRegistry(home, { now: createClock("2026-12-02T10:00:00.000Z") });
        const state = registry.read();

        expect(state.status).toBe("repaired");
        expect(state.items).toHaveLength(1);
        expect(state.items[0]).toMatchObject({
            name: basename(workspacePath),
            path: workspacePath,
            kind: "plain",
            description: "",
            tags: ["a", "b"],
            createdAt: "2026-12-02T10:00:00.000Z",
        });
        expect(state.warnings.map((warning) => warning.code)).toEqual(
            expect.arrayContaining(["WS_ENTRY_INVALID", "WS_ENTRY_REPAIRED", "WS_DUPLICATE_ENTRY"]),
        );
        expect(existsSync(paths.backupFile)).toBe(true);

        const rewritten = JSON.parse(readFileSync(paths.registryFile, "utf8"));
        expect(rewritten.items).toHaveLength(1);
        expect(registry.read().status).toBe("loaded");
    });

    it("更高版本按只读处理，绝不覆盖", () => {
        const home = createTemporaryHome();
        const paths = resolveWorkspaceRegistryPaths(home);
        const content = JSON.stringify({ version: 2, items: [] });
        writeFileSync(paths.registryFile, content, "utf8");

        const registry = new WorkspaceRegistry(home);
        const state = registry.read();

        expect(state.status).toBe("future");
        expect(state.readOnly).toBe(true);
        expect(captureError(() => registry.add({ path: createWorkspaceDirectory(home, "future") })).code).toBe(
            "E_WS_READ_ONLY",
        );
        expect(readFileSync(paths.registryFile, "utf8")).toBe(content);
    });
});

describe("注册表并发写保护", () => {
    it("已有锁时等待超时返回 E_WS_LOCKED，解锁后可继续", () => {
        const home = createTemporaryHome();
        const paths = resolveWorkspaceRegistryPaths(home);
        const registry = new WorkspaceRegistry(home, { lock: { timeoutMs: 80, pollMs: 5 } });
        writeFileSync(
            paths.lockFile,
            JSON.stringify({ pid: 999_999, token: "held", acquiredAt: new Date().toISOString() }),
            "utf8",
        );

        const workspacePath = createWorkspaceDirectory(home, "locked");
        expect(captureError(() => registry.add({ path: workspacePath })).code).toBe("E_WS_LOCKED");
        expect(registry.list()).toEqual([]);

        rmSync(paths.lockFile, { force: true });
        expect(registry.add({ path: workspacePath }).id).toMatch(/^ws_/);
    });

    it("超过 staleMs 的锁可接管", () => {
        const home = createTemporaryHome();
        const paths = resolveWorkspaceRegistryPaths(home);
        writeFileSync(
            paths.lockFile,
            JSON.stringify({ pid: 999_999, token: "stale", acquiredAt: new Date().toISOString() }),
            "utf8",
        );
        const old = new Date(Date.now() - 11 * 60 * 1000);
        utimesSync(paths.lockFile, old, old);

        const registry = new WorkspaceRegistry(home, { lock: { timeoutMs: 500, pollMs: 5 } });
        const entry = registry.add({ path: createWorkspaceDirectory(home, "stale-lock") });

        expect(entry.id).toMatch(/^ws_/);
        expect(existsSync(paths.lockFile)).toBe(false);
    });

    it("动作抛错后释放锁", () => {
        const home = createTemporaryHome();
        const lockFile = join(home, "test.lock");

        expect(() =>
            withFileLock(lockFile, () => {
                throw new Error("boom");
            }),
        ).toThrow("boom");
        expect(existsSync(lockFile)).toBe(false);
    });

    it("多个排队写入不丢更新", async () => {
        const home = createTemporaryHome();
        const registry = new WorkspaceRegistry(home, { now: createClock() });
        const directories = Array.from({ length: 10 }, (_, index) =>
            createWorkspaceDirectory(home, `concurrent/${index}`),
        );

        await Promise.all(
            directories.map((directory) => Promise.resolve().then(() => registry.add({ path: directory }))),
        );

        expect(registry.list()).toHaveLength(10);
        const file = JSON.parse(readFileSync(join(home, "workspaces.json"), "utf8"));
        expect(file.items).toHaveLength(10);
    });
});

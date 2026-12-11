import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    FIXED_BRANCHES,
    MAP_ROOT_ID,
    WORKSPACE_TEMPLATES,
    WorkspaceError,
    WorkspaceLifecycle,
    createInitialMapDocument,
    resolveWorkspaceLayout,
    scanWorkspaceSignals,
    summarizeMapOverview,
    validateInitialMapDocument,
} from "../../src/core/workspaces";
import {
    type MapDocument,
    readMapStorage,
    resolveMapPaths,
    validateMapDocument,
    writeMapStorage,
} from "../../src/design";

const temporaryDirectories: string[] = [];

function createTemporaryHome(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-lifecycle-"));
    temporaryDirectories.push(directory);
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

function createLifecycle(home: string, clock: () => Date = createClock()): WorkspaceLifecycle {
    return new WorkspaceLifecycle(home, { now: clock, lock: { timeoutMs: 120, pollMs: 5 } });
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

function readJson<T = Record<string, unknown>>(file: string): T {
    return JSON.parse(readFileSync(file, "utf8")) as T;
}

function writeJson(file: string, value: unknown): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

interface MetadataOverrides {
    schemaVersion?: number | undefined;
    kind?: string;
    name?: string;
    description?: string;
    tags?: string[];
    createdAt?: string;
    updatedAt?: string;
    settings?: Record<string, unknown>;
    [key: string]: unknown;
}

/** 手工构造一个已有 workspace.json 的目录，用于打开/升级/信任测试。 */
function writeWorkspaceDirectory(root: string, overrides: MetadataOverrides = {}): void {
    mkdirSync(root, { recursive: true });
    const timestamp = "2026-12-01T00:00:00.000Z";
    const metadata = {
        schemaVersion: 1,
        kind: "plain",
        name: "手动工作区",
        description: "",
        tags: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        settings: {},
        ...overrides,
    };
    writeJson(join(root, "workspace.json"), metadata);
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("工作区生命周期 · 创建", () => {
    it("design 工作区生成目录、元数据与三固定分支总图", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "cfuq-design");

        const result = lifecycle.create({ path: root, kind: "design", description: "晨风面料仓库系统" });
        const layout = resolveWorkspaceLayout(root);
        const metadata = readJson<Record<string, unknown>>(layout.metadataFile);
        const map = readMapStorage(resolveMapPaths(root)).document;

        expect(result.createdDirectory).toBe(true);
        expect(result.entry.kind).toBe("design");
        expect(result.entry.path).toBe(root);
        expect(result.entry.lastOpenedAt).toBe(String(metadata.createdAt));
        expect(result.session.readOnly).toBe(false);
        expect(result.session.needsInitialize).toBe(false);
        expect(result.session.needsTrust).toBe(false);
        expect(metadata).toMatchObject({
            schemaVersion: 1,
            kind: "design",
            name: "cfuq-design",
            description: "晨风面料仓库系统",
        });

        for (const directory of [
            layout.sessionsDir,
            layout.artifactsDir,
            layout.localTmpDir,
            layout.designDir,
            layout.mapHistoryDir,
            layout.mapExportsDir,
        ]) {
            expect(existsSync(directory)).toBe(true);
        }

        expect(map.schemaVersion).toBe(3);
        expect(map.revision).toBe(0);
        expect(map.rootId).toBe(MAP_ROOT_ID);
        expect(Object.keys(map.nodes).sort()).toEqual(["n_db", "n_entry", "n_func", "n_instances", "n_root"]);
        expect(map.links).toEqual({});
        for (const branch of FIXED_BRANCHES) {
            expect(map.nodes[branch.id]).toMatchObject({
                id: branch.id,
                type: branch.type,
                name: branch.name,
                parentId: MAP_ROOT_ID,
                fixed: true,
            });
        }
        expect(map.nodes[MAP_ROOT_ID]).toMatchObject({ type: "project", parentId: null, fixed: true });

        result.session.close();
    });

    it("design 工作区按模板写入功能、入口与库表节点", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "mobile-design");

        const result = lifecycle.create({ path: root, kind: "design", template: "mobile-app" });
        const map = readMapStorage(resolveMapPaths(root)).document;

        expect(Object.keys(map.nodes)).toHaveLength(28);
        expect(map.nodes.t_mobile_module_home).toMatchObject({
            type: "functionModule",
            parentId: "n_instances",
            fixed: false,
        });
        expect(map.nodes.t_mobile_module_home.meta.description).toContain("首页信息流");
        expect(map.nodes.t_mobile_ref_module_home).toMatchObject({
            type: "functionModuleRef",
            parentId: "t_mobile_group_home",
            props: { instanceId: "t_mobile_module_home" },
        });
        expect(map.nodes.t_mobile_ref_entry_ui_home).toMatchObject({
            type: "uiRef",
            parentId: "t_mobile_entry_group_app",
            props: { instanceId: "t_mobile_ui_home" },
        });
        expect(map.nodes.t_mobile_db_notify).toMatchObject({ type: "table", parentId: "t_mobile_db_local" });
        expect(validateInitialMapDocument(map)).toEqual([]);
        expect(summarizeMapOverview(map)).toEqual({
            nodeCount: 28,
            functionCount: 3,
            entryCount: 3,
            tableCount: 3,
        });

        result.session.close();
    });

    it("plain 工作区不生成 design 目录与总图", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "notes");

        const result = lifecycle.create({ path: root, kind: "plain" });
        const layout = resolveWorkspaceLayout(root);

        expect(result.entry.kind).toBe("plain");
        expect(result.session.kind).toBe("plain");
        expect(existsSync(layout.designDir)).toBe(false);
        expect(existsSync(layout.mapFile)).toBe(false);
        expect(readJson<Record<string, unknown>>(layout.metadataFile).kind).toBe("plain");
        expect(existsSync(layout.sessionsDir)).toBe(true);

        result.session.close();
    });

    it("已存在且非空的目录拒绝创建，且不写入工作区文件", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "existing");
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, "README.md"), "用户文件\n");

        const error = captureError(() => lifecycle.create({ path: root, kind: "design" }));

        expect(error.code).toBe("E_WS_DIR_NOT_EMPTY");
        expect(existsSync(join(root, "workspace.json"))).toBe(false);
        expect(existsSync(join(root, "design"))).toBe(false);
    });

    it("已初始化的目录不能重复创建，重复注册返回路径重复", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const initialized = join(home, "projects", "already");
        writeWorkspaceDirectory(initialized, { name: "已初始化" });

        expect(captureError(() => lifecycle.create({ path: initialized, kind: "plain" })).code).toBe(
            "E_WS_ALREADY_INITIALIZED",
        );

        const root = join(home, "projects", "fresh");
        const result = lifecycle.create({ path: root, kind: "plain" });
        expect(captureError(() => lifecycle.create({ path: root, kind: "design" })).code).toBe("E_WS_DUPLICATE_PATH");
        expect(lifecycle.registry.findByPath(root)?.id).toBe(result.entry.id);
        expect(lifecycle.registry.list()).toHaveLength(1);

        result.session.close();
    });

    it("拒绝把 MINDCODE_HOME 本身作为工作区", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);

        expect(captureError(() => lifecycle.create({ path: home, kind: "plain" })).code).toBe("E_WS_INVALID");
        expect(existsSync(join(home, "workspace.json"))).toBe(false);
    });
});

describe("工作区生命周期 · 打开与锁", () => {
    it("打开已有工作区会注册并记录最近打开时间", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "opened");
        writeWorkspaceDirectory(root, { name: "打开测试" });

        const session = lifecycle.open(root);
        const entry = lifecycle.registry.findByPath(root);

        expect(session.readOnly).toBe(false);
        expect(session.metadataStatus).toBe("loaded");
        expect(session.reasons).toEqual([]);
        expect(entry).not.toBeNull();
        expect(entry?.name).toBe("打开测试");
        expect(entry?.lastOpenedAt).not.toBeNull();
        expect(lifecycle.registry.recent()[0]?.path).toBe(root);

        session.close();
    });

    it("锁被占用时第二个实例只读打开，释放后可写", () => {
        const home = createTemporaryHome();
        const clock = createClock();
        const first = createLifecycle(home, clock);
        const second = createLifecycle(home, clock);
        const root = join(home, "projects", "locked");

        const created = first.create({ path: root, kind: "design" });
        const blocked = second.open(root);

        expect(blocked.readOnly).toBe(true);
        expect(blocked.reasons).toContain("lock");
        expect(blocked.lockHolder?.pid).toBe(process.pid);
        expect(blocked.needsTrust).toBe(false);
        blocked.close();

        created.session.close();
        const reopened = second.open(root);
        expect(reopened.readOnly).toBe(false);
        expect(reopened.reasons).toEqual([]);
        reopened.close();
    });

    it("长会话锁被接管后 session.lockLost 为 true", async () => {
        const home = createTemporaryHome();
        const lifecycle = new WorkspaceLifecycle(home, {
            now: createClock(),
            lock: { timeoutMs: 120, pollMs: 5, heartbeatMs: 10 },
        });
        const root = join(home, "projects", "lost-lock");
        const created = lifecycle.create({ path: root, kind: "design" });

        expect(created.session.lockLost).toBe(false);
        rmSync(resolveWorkspaceLayout(root).workspaceLockFile, { force: true });
        await vi.waitFor(() => expect(created.session.lockLost).toBe(true), { timeout: 5_000, interval: 10 });

        expect(created.session.lockLost).toBe(true);
        created.session.close();
    });

    it("打开不存在的目录返回非法路径", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);

        expect(captureError(() => lifecycle.open(join(home, "projects", "missing"))).code).toBe("E_WS_INVALID");
    });

    it("未初始化目录只读打开并提示 needsInitialize", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "raw");
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, "README.md"), "已有目录\n");

        const session = lifecycle.open(root);

        expect(session.readOnly).toBe(true);
        expect(session.metadataStatus).toBe("missing");
        expect(session.needsInitialize).toBe(true);
        expect(session.reasons).toEqual(["uninitialized"]);
        expect(session.metadata).toBeNull();
        expect(session.kind).toBe("plain");
        expect(lifecycle.registry.findByPath(root)).toBeNull();
        session.close();
    });
});

describe("工作区生命周期 · 信任确认", () => {
    it("含 AGENTS.md 或脚本时提示信任，确认后写入应用级记录且可撤销", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "cloned");
        writeWorkspaceDirectory(root, { name: "克隆工作区" });
        writeFileSync(join(root, "AGENTS.md"), "# 本地规则\n");
        mkdirSync(join(root, "scripts"), { recursive: true });
        writeFileSync(join(root, "scripts", "bootstrap.ps1"), "Write-Host ok\n");

        const prompted = lifecycle.open(root);
        expect(prompted.readOnly).toBe(true);
        expect(prompted.needsTrust).toBe(true);
        expect(prompted.trusted).toBe(false);
        expect(prompted.reasons).toContain("trust");
        expect(prompted.signals.agentsFile).toBe(true);
        expect(prompted.signals.scripts).toContain("scripts/bootstrap.ps1");
        expect(existsSync(join(home, "trust.json"))).toBe(false);
        prompted.close();

        const trusted = lifecycle.open(root, { trust: "trust" });
        expect(trusted.readOnly).toBe(false);
        expect(trusted.trusted).toBe(true);
        expect(trusted.needsTrust).toBe(false);
        expect(lifecycle.isTrusted(root)).toBe(true);
        const trustFile = readJson<{ version: number; items: Array<{ path: string; trustedAt: string }> }>(
            join(home, "trust.json"),
        );
        expect(trustFile.version).toBe(1);
        expect(trustFile.items).toHaveLength(1);
        expect(trustFile.items[0].path).toBe(root);
        expect(trustFile.items[0].trustedAt).toBeTruthy();
        expect(existsSync(join(root, "trust.json"))).toBe(false);
        trusted.close();

        expect(lifecycle.revokeTrust(root)).toBe(true);
        expect(lifecycle.isTrusted(root)).toBe(false);
        const afterRevoke = lifecycle.open(root);
        expect(afterRevoke.readOnly).toBe(true);
        expect(afterRevoke.needsTrust).toBe(true);
        afterRevoke.close();
    });

    it("只读打开不写信任记录", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "manual-readonly");
        writeWorkspaceDirectory(root);
        writeFileSync(join(root, "AGENTS.md"), "# 规则\n");

        const session = lifecycle.open(root, { trust: "read-only" });
        expect(session.readOnly).toBe(true);
        expect(session.needsTrust).toBe(true);
        expect(lifecycle.isTrusted(root)).toBe(false);
        expect(existsSync(join(home, "trust.json"))).toBe(false);
        session.close();
    });

    it("克隆目录不继承原目录信任", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const original = join(home, "projects", "origin");
        writeWorkspaceDirectory(original, { name: "原工作区" });
        writeFileSync(join(original, "AGENTS.md"), "# 规则\n");

        const trusted = lifecycle.open(original, { trust: "trust" });
        trusted.close();

        const clone = join(home, "projects", "clone");
        writeWorkspaceDirectory(clone, { name: "克隆工作区" });
        writeFileSync(join(clone, "AGENTS.md"), "# 规则\n");

        const session = lifecycle.open(clone);
        expect(session.readOnly).toBe(true);
        expect(session.needsTrust).toBe(true);
        expect(session.trusted).toBe(false);
        session.close();
    });

    it("未信任工作区拒绝升级", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "untrusted");
        writeWorkspaceDirectory(root);
        writeFileSync(join(root, "setup.cmd"), "@echo off\n");

        expect(captureError(() => lifecycle.upgrade(root, { confirmed: true })).code).toBe("E_WS_TRUST_REQUIRED");
        expect(readJson<Record<string, unknown>>(join(root, "workspace.json")).kind).toBe("plain");
    });
});

describe("工作区生命周期 · 升级", () => {
    it("plain → design 需确认，备份元数据并保留会话、用户文件与未知字段", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "upgrade-me");

        const created = lifecycle.create({ path: root, kind: "plain", name: "升级测试" });
        const entryId = created.entry.id;
        created.session.close();

        const layout = resolveWorkspaceLayout(root);
        writeFileSync(join(layout.sessionsDir, "session-01.jsonl"), '{"type":"message"}\n');
        writeFileSync(join(root, "notes.md"), "用户文件\n");
        const before = readJson<Record<string, unknown>>(layout.metadataFile);
        before.customField = { keep: true };
        writeJson(layout.metadataFile, before);

        expect(captureError(() => lifecycle.upgrade(entryId, { confirmed: false })).code).toBe("E_WS_CONFIRM_REQUIRED");
        expect(readJson<Record<string, unknown>>(layout.metadataFile).kind).toBe("plain");

        const result = lifecycle.upgrade(entryId, { confirmed: true });

        expect(result.changed).toBe(true);
        expect(result.createdMap).toBe(true);
        expect(result.backupFile).toBe(layout.metadataBackupFile);
        expect(result.entry?.kind).toBe("design");
        expect(result.metadata.kind).toBe("design");

        const backup = readJson<Record<string, unknown>>(layout.metadataBackupFile);
        expect(backup.kind).toBe("plain");
        expect(backup.customField).toEqual({ keep: true });

        const upgraded = readJson<Record<string, unknown>>(layout.metadataFile);
        expect(upgraded.kind).toBe("design");
        expect(upgraded.customField).toEqual({ keep: true });
        expect(readFileSync(join(layout.sessionsDir, "session-01.jsonl"), "utf8")).toContain("message");
        expect(readFileSync(join(root, "notes.md"), "utf8")).toBe("用户文件\n");
        expect(lifecycle.registry.findByPath(root)?.kind).toBe("design");

        const map = readMapStorage(resolveMapPaths(root)).document;
        expect(map.revision).toBe(0);
        expect(Object.keys(map.nodes).sort()).toEqual(["n_db", "n_entry", "n_func", "n_instances", "n_root"]);

        const again = lifecycle.upgrade(root, { confirmed: true });
        expect(again.changed).toBe(false);
        expect(again.createdMap).toBe(false);
        expect(again.backupFile).toBeNull();
    });

    it("已有合法 map.json 时升级复用，不覆盖用户总图", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "has-map");
        const created = lifecycle.create({ path: root, kind: "plain" });
        created.session.close();

        const layout = resolveWorkspaceLayout(root);
        const document = createInitialMapDocument({
            name: "已有总图",
            now: new Date("2026-01-01T00:00:00.000Z"),
        });
        document.revision = 7;
        writeMapStorage(resolveMapPaths(root), document);
        const content = readFileSync(layout.mapFile, "utf8");

        const result = lifecycle.upgrade(root, { confirmed: true });

        expect(result.changed).toBe(true);
        expect(result.createdMap).toBe(false);
        expect(readFileSync(layout.mapFile, "utf8")).toBe(content);
    });

    it("已有非法 map.json 时拒绝升级并保持 plain 状态", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "bad-map");
        const created = lifecycle.create({ path: root, kind: "plain" });
        created.session.close();
        const layout = resolveWorkspaceLayout(root);
        mkdirSync(layout.designDir, { recursive: true });
        const invalid = `${JSON.stringify({ schemaVersion: 1, revision: 0, rootId: "n_root", nodes: {}, links: {} })}\n`;
        writeFileSync(layout.mapFile, invalid);

        expect(captureError(() => lifecycle.upgrade(root, { confirmed: true })).code).toBe("E_WS_MAP_INVALID");
        expect(readJson<Record<string, unknown>>(layout.metadataFile).kind).toBe("plain");
        expect(readFileSync(layout.mapFile, "utf8")).toBe(invalid);
        expect(existsSync(layout.mapHistoryDir)).toBe(false);
    });

    it("map.json 不是合法 JSON 时拒绝升级", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "broken-map");
        const created = lifecycle.create({ path: root, kind: "plain" });
        created.session.close();
        const layout = resolveWorkspaceLayout(root);
        mkdirSync(layout.designDir, { recursive: true });
        writeFileSync(layout.mapFile, "{not-json");

        const error = captureError(() => lifecycle.upgrade(root, { confirmed: true }));
        expect(error.code).toBe("E_WS_MAP_INVALID");
        expect(error.message).toContain("不是合法 JSON");
    });

    it("design 工作区升级为无操作", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "already-design");
        const created = lifecycle.create({ path: root, kind: "design" });
        created.session.close();

        const result = lifecycle.upgrade(root, { confirmed: true });

        expect(result.changed).toBe(false);
        expect(result.metadata.kind).toBe("design");
        expect(result.createdMap).toBe(false);
    });

    it("工作区处于打开状态时同进程升级复用已持有的锁", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "open-upgrade");
        writeWorkspaceDirectory(root, { name: "打开中升级" });

        const session = lifecycle.open(root);
        expect(session.readOnly).toBe(false);

        const result = lifecycle.upgrade(root, { confirmed: true });

        expect(result.changed).toBe(true);
        expect(result.metadata.kind).toBe("design");
        expect(existsSync(resolveWorkspaceLayout(root).mapFile)).toBe(true);
        session.close();
    });

    it("根节点下出现多余固定分支时拒绝升级", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "extra-fixed");
        const created = lifecycle.create({ path: root, kind: "plain" });
        created.session.close();

        const layout = resolveWorkspaceLayout(root);
        const document = createInitialMapDocument({
            name: "多余分支",
            now: new Date("2026-01-01T00:00:00.000Z"),
        });
        const extraId = "n_00000000000000000000000099";
        const extra = { ...document.nodes.n_func, id: extraId, name: "功能模型副本" };
        writeMapStorage(resolveMapPaths(root), document);
        const paths = resolveMapPaths(root);
        const fragment = JSON.parse(readFileSync(paths.modelFile, "utf8")) as {
            nodes: Record<string, unknown>;
        };
        fragment.nodes[extraId] = extra;
        writeFileSync(paths.modelFile, `${JSON.stringify(fragment, null, 2)}\n`);
        const error = captureError(() => lifecycle.upgrade(root, { confirmed: true }));
        expect(error.code).toBe("E_WS_MAP_INVALID");
        expect(error.message).toContain("固定分支");
        expect(readJson<Record<string, unknown>>(layout.metadataFile).kind).toBe("plain");
    });
});

describe("工作区生命周期 · 元数据异常", () => {
    it("损坏的 workspace.json 只读打开且不被覆盖", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "corrupt");
        mkdirSync(root, { recursive: true });
        const broken = "{broken-json";
        writeFileSync(join(root, "workspace.json"), broken);

        const session = lifecycle.open(root);
        expect(session.readOnly).toBe(true);
        expect(session.metadataStatus).toBe("corrupt");
        expect(session.reasons).toContain("metadata");
        expect(session.warnings.some((warning) => warning.code === "WS_METADATA_CORRUPT")).toBe(true);
        expect(readFileSync(join(root, "workspace.json"), "utf8")).toBe(broken);
        session.close();

        expect(captureError(() => lifecycle.upgrade(root, { confirmed: true })).code).toBe("E_WS_READ_ONLY");
        expect(readFileSync(join(root, "workspace.json"), "utf8")).toBe(broken);
    });

    it("未来版本 workspace.json 只读打开且拒绝升级", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "future");
        writeWorkspaceDirectory(root, { schemaVersion: 2, name: "未来版本" });

        const session = lifecycle.open(root);
        expect(session.readOnly).toBe(true);
        expect(session.metadataStatus).toBe("future");
        expect(session.reasons).toContain("metadata");
        expect(session.warnings.some((warning) => warning.code === "WS_METADATA_FUTURE_VERSION")).toBe(true);
        session.close();

        const error = captureError(() => lifecycle.upgrade(root, { confirmed: true }));
        expect(error.code).toBe("E_WS_READ_ONLY");
        expect(readJson<Record<string, unknown>>(join(root, "workspace.json")).schemaVersion).toBe(2);
    });

    it("缺失字段按默认值修复并标记 repaired", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "repair");
        mkdirSync(root, { recursive: true });
        writeJson(join(root, "workspace.json"), {
            schemaVersion: 1,
            kind: "plain",
            name: "缺字段",
            createdAt: "2026-12-01T00:00:00.000Z",
        });

        const session = lifecycle.open(root);

        expect(session.readOnly).toBe(false);
        expect(session.metadataStatus).toBe("repaired");
        expect(session.metadata).toMatchObject({
            kind: "plain",
            name: "缺字段",
            description: "",
            tags: [],
            settings: {},
        });
        expect(session.metadata?.updatedAt).toBe("2026-12-01T00:00:00.000Z");
        expect(session.warnings.some((warning) => warning.code === "WS_METADATA_REPAIRED")).toBe(true);
        session.close();
    });

    it("workspace.json 带 UTF-8 BOM 仍可正常读取", () => {
        const home = createTemporaryHome();
        const lifecycle = createLifecycle(home);
        const root = join(home, "projects", "bom");
        writeWorkspaceDirectory(root, { name: "BOM 工作区" });
        const file = join(root, "workspace.json");
        writeFileSync(file, `\uFEFF${readFileSync(file, "utf8")}`);

        const session = lifecycle.open(root);

        expect(session.readOnly).toBe(false);
        expect(session.metadataStatus).toBe("loaded");
        expect(session.metadata?.name).toBe("BOM 工作区");
        session.close();
    });
});

describe("工作区生命周期 · 信任信号扫描", () => {
    it("只认根目录 AGENTS.md 与递归脚本，跳过依赖与应用目录", () => {
        const home = createTemporaryHome();
        const root = join(home, "projects", "signals");
        mkdirSync(join(root, "scripts"), { recursive: true });
        mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
        mkdirSync(join(root, "design"), { recursive: true });
        mkdirSync(join(root, ".git", "hooks"), { recursive: true });
        writeFileSync(join(root, "AGENTS.md"), "# 规则\n");
        writeFileSync(join(root, "scripts", "bootstrap.ps1"), "Write-Host ok\n");
        writeFileSync(join(root, "node_modules", "pkg", "install.sh"), "#!/bin/sh\n");
        writeFileSync(join(root, "design", "export.sh"), "#!/bin/sh\n");
        writeFileSync(join(root, ".git", "hooks", "pre-commit.sh"), "#!/bin/sh\n");

        const signals = scanWorkspaceSignals(root);

        expect(signals.agentsFile).toBe(true);
        expect(signals.scripts).toEqual(["scripts/bootstrap.ps1"]);
        expect(signals.hasSignals).toBe(true);
    });

    it("普通目录没有信任信号", () => {
        const home = createTemporaryHome();
        const root = join(home, "projects", "plain-signals");
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, "README.md"), "普通文件\n");

        const signals = scanWorkspaceSignals(root);

        expect(signals.agentsFile).toBe(false);
        expect(signals.scripts).toEqual([]);
        expect(signals.hasSignals).toBe(false);
    });
});

describe("总图模板与概览", () => {
    it("空白总图只包含根节点与四个固定分支", () => {
        const document = createInitialMapDocument({
            name: "空白总图",
            now: new Date("2026-01-01T00:00:00.000Z"),
        });

        expect(Object.keys(document.nodes).sort()).toEqual(["n_db", "n_entry", "n_func", "n_instances", "n_root"]);
        expect(validateInitialMapDocument(document)).toEqual([]);
        expect(summarizeMapOverview(document)).toEqual({
            nodeCount: 5,
            functionCount: 0,
            entryCount: 0,
            tableCount: 0,
        });
    });

    it("模板列表覆盖两个非空模板，节点均挂在固定分支下", () => {
        expect(WORKSPACE_TEMPLATES.map((template) => template.id)).toEqual(["web-admin", "mobile-app"]);

        for (const template of WORKSPACE_TEMPLATES) {
            const document = createInitialMapDocument({
                name: template.name,
                now: new Date("2026-01-01T00:00:00.000Z"),
                template: template.id,
            });
            expect(validateInitialMapDocument(document)).toEqual([]);
            expect(validateMapDocument(document as unknown as MapDocument).errors).toEqual([]);
            const overview = summarizeMapOverview(document);
            expect(overview).toEqual({
                nodeCount: 28,
                functionCount: 3,
                entryCount: 3,
                tableCount: 3,
            });
        }
    });

    it("概览统计兼容嵌套节点，并忽略损坏输入", () => {
        const document = createInitialMapDocument({
            name: "嵌套统计",
            now: new Date("2026-01-01T00:00:00.000Z"),
        });
        document.nodes.n_group = {
            ...document.nodes.n_func,
            id: "n_group",
            type: "functionGroup",
            name: "功能分组",
            parentId: "n_func",
            fixed: false,
        };
        document.nodes.n_child = {
            ...document.nodes.n_func,
            id: "n_child",
            type: "functionModule",
            name: "子功能",
            parentId: "n_group",
            fixed: false,
        };

        expect(summarizeMapOverview(document)).toMatchObject({ nodeCount: 7, functionCount: 1 });
        expect(summarizeMapOverview({ nodes: {} })).toEqual({
            nodeCount: 0,
            functionCount: 0,
            entryCount: 0,
            tableCount: 0,
        });
        expect(summarizeMapOverview({ nodes: [] })).toBeNull();
        expect(summarizeMapOverview(null)).toBeNull();
    });
});

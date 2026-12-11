import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceError, resolveWorkspaceLayout } from "../../src/core/workspaces";
import { WorkspaceBridge } from "../../src/main/workspace";
import type { WorkspaceEvent } from "../../src/shared/ipc";

const temporaryDirectories: string[] = [];

function createTemporaryHome(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-bridge-"));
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

function createBridge(
    home: string,
    options: { events?: WorkspaceEvent[]; heartbeatMs?: number } = {},
): WorkspaceBridge {
    const events = options.events ?? [];
    return new WorkspaceBridge({
        home,
        now: createClock(),
        lock: { timeoutMs: 120, pollMs: 5, heartbeatMs: options.heartbeatMs },
        emit: (event) => {
            events.push(event);
        },
    });
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("工作区服务桥 · 创建与打开", () => {
    it("创建后返回详情、注册列表与 opened 事件，关闭后可重新打开", () => {
        const home = createTemporaryHome();
        const events: WorkspaceEvent[] = [];
        const bridge = createBridge(home, { events });
        const root = join(home, "projects", "bridge-design");

        const created = bridge.create({ path: root, kind: "design", description: "桥接测试" });

        expect(created.workspace?.id).toMatch(/^ws_/);
        expect(created.workspace?.path).toBe(root);
        expect(created.workspace?.pathExists).toBe(true);
        expect(created.workspace?.nodeCount).toBe(5);
        expect(created.workspace?.sessionCount).toBe(0);
        expect(created.name).toBe("bridge-design");
        expect(created.kind).toBe("design");
        expect(created.readOnly).toBe(false);
        expect(created.lockLost).toBe(false);
        expect(created.lockHolder).toBeNull();
        expect(created.mapOverview).toEqual({
            nodeCount: 5,
            functionCount: 0,
            entryCount: 0,
            tableCount: 0,
        });
        expect(bridge.list()).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "opened", path: root, id: created.workspace?.id });

        bridge.close(root);
        expect(events.at(-1)).toMatchObject({ type: "closed", path: root });

        const reopened = bridge.open(created.workspace?.id ?? "");
        expect(reopened.readOnly).toBe(false);
        expect(reopened.workspace?.id).toBe(created.workspace?.id);
        bridge.dispose();
    });

    it("按模板创建后返回总图分支统计", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "projects", "template-design");

        const created = bridge.create({ path: root, kind: "design", template: "web-admin" });

        expect(created.workspace?.nodeCount).toBe(28);
        expect(created.mapOverview).toEqual({
            nodeCount: 28,
            functionCount: 3,
            entryCount: 3,
            tableCount: 3,
        });
        bridge.dispose();
    });

    it("未初始化目录只读打开并返回 needsInitialize", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "existing");
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, "README.md"), "已有目录\n");

        const detail = bridge.open(root);

        expect(detail.workspace).toBeNull();
        expect(detail.name).toBe(basename(root));
        expect(detail.readOnly).toBe(true);
        expect(detail.needsInitialize).toBe(true);
        expect(detail.reasons).toContain("uninitialized");
        bridge.dispose();
    });

    it("同一进程重复打开复用会话，不产生锁冲突", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "projects", "reuse");

        bridge.create({ path: root, kind: "plain" });
        const first = bridge.open(root);
        const second = bridge.open(root);

        expect(first.readOnly).toBe(false);
        expect(second.readOnly).toBe(false);
        expect(second.lockHolder).toBeNull();
        bridge.dispose();
    });
});

describe("工作区服务桥 · 删除与升级", () => {
    it("删除工作区默认移入回收目录并释放会话", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "projects", "remove-me");
        const created = bridge.create({ path: root, kind: "plain" });
        const id = created.workspace?.id ?? "";

        const result = bridge.remove({ id });

        expect(result.id).toBe(id);
        expect(result.trashed).toBe(true);
        expect(result.trashPath).not.toBeNull();
        expect(existsSync(result.trashPath ?? "")).toBe(true);
        expect(existsSync(root)).toBe(false);
        expect(bridge.list()).toEqual([]);
        bridge.dispose();
    });

    it("重命名只更新注册表显示名，不移动目录", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "projects", "rename-me");
        const created = bridge.create({ path: root, kind: "plain" });
        const id = created.workspace?.id ?? "";

        const renamed = bridge.rename({ id, name: "晨风 面料" });

        expect(renamed.name).toBe("晨风 面料");
        expect(renamed.path).toBe(root);
        expect(existsSync(root)).toBe(true);
        expect(bridge.list()[0]?.name).toBe("晨风 面料");
        bridge.dispose();
    });

    it("升级必须确认；确认后返回 design 详情并生成总图", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "projects", "upgrade-bridge");
        const created = bridge.create({ path: root, kind: "plain" });
        const id = created.workspace?.id ?? "";

        expect(() => bridge.upgrade({ target: id, confirmed: false })).toThrowError(WorkspaceError);

        const upgraded = bridge.upgrade({ target: id, confirmed: true });

        expect(upgraded.kind).toBe("design");
        expect(upgraded.workspace?.kind).toBe("design");
        expect(upgraded.readOnly).toBe(false);
        expect(existsSync(resolveWorkspaceLayout(root).mapFile)).toBe(true);
        bridge.dispose();
    });
});

describe("工作区服务桥 · 信任与锁丢失", () => {
    it("含 AGENTS.md 时先只读提示，确认信任后可写，撤销后再次只读", () => {
        const home = createTemporaryHome();
        const bridge = createBridge(home);
        const root = join(home, "projects", "trust-bridge");

        bridge.create({ path: root, kind: "plain" });
        bridge.close(root);
        writeFileSync(join(root, "AGENTS.md"), "# 本地规则\n");

        const prompted = bridge.open(root);
        expect(prompted.readOnly).toBe(true);
        expect(prompted.needsTrust).toBe(true);
        expect(prompted.trusted).toBe(false);

        const trusted = bridge.open(root, { trust: "trust" });
        expect(trusted.readOnly).toBe(false);
        expect(trusted.needsTrust).toBe(false);
        expect(trusted.trusted).toBe(true);

        expect(bridge.revokeTrust({ path: root }).revoked).toBe(true);

        const afterRevoke = bridge.open(root);
        expect(afterRevoke.readOnly).toBe(true);
        expect(afterRevoke.needsTrust).toBe(true);
        bridge.dispose();
    });

    it("长会话锁被删除时推送 lock-lost 事件并标记 lockLost", async () => {
        const home = createTemporaryHome();
        const events: WorkspaceEvent[] = [];
        const bridge = createBridge(home, { events, heartbeatMs: 10 });
        const root = join(home, "projects", "lock-lost");
        const created = bridge.create({ path: root, kind: "design" });

        rmSync(resolveWorkspaceLayout(root).workspaceLockFile, { force: true });
        await vi.waitFor(() => expect(events.some((event) => event.type === "lock-lost")).toBe(true), {
            timeout: 5_000,
            interval: 10,
        });

        expect(events.some((event) => event.type === "lock-lost")).toBe(true);
        const detail = bridge.open(root);
        expect(detail.lockLost).toBe(true);
        expect(created.workspace?.id).toBeTruthy();
        bridge.dispose();
    });
});

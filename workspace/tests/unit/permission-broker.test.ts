import { describe, expect, it } from "vitest";
import type { ToolPermissionRequest } from "../../src/core/tools";
import type { MapPatchReview } from "../../src/design/patch-review";
import { PermissionBroker, type PermissionPolicy } from "../../src/main/permissions";
import type { ChatEvent } from "../../src/shared/ipc";

const PATCH_REVIEW: MapPatchReview = {
    revision: 0,
    nextRevision: 1,
    counts: { add: 0, update: 1, move: 0, remove: 0, link: 0, unlink: 0, total: 1 },
    summary: "1 项变更",
    items: [
        {
            id: "op-0",
            opIndex: 0,
            group: "functions",
            kind: "update",
            title: "功能结构 订单",
            detail: "名称变更",
            nodeIds: ["n_func"],
            linkIds: [],
            primaryNodeId: "n_func",
            dependsOn: [],
            children: [],
            depth: 0,
            warning: false,
            warningMessages: [],
        },
    ],
    groups: [{ id: "functions", label: "功能模型", itemIds: ["op-0"] }],
    warnings: [],
    preview: {
        addedNodes: [],
        updatedNodes: [],
        removedNodes: [],
        addedLinks: [],
        updatedLinks: [],
        removedLinks: [],
    },
};

function request(overrides: Partial<ToolPermissionRequest> = {}): ToolPermissionRequest {
    return {
        tool: "fs_write",
        risk: "write",
        summary: "写入 src/a.ts",
        scopeKey: "fs_write:src/a.ts",
        diff: "@@ -1 +1 @@\n-old\n+new",
        ...overrides,
    };
}

function createBroker(overrides: { policy?: Partial<PermissionPolicy>; timeoutMs?: number; now?: () => number } = {}) {
    const events: ChatEvent[] = [];
    let counter = 0;
    const broker = new PermissionBroker({
        policy: () => ({
            mode: "ask",
            allowPaths: [],
            allow: [],
            deny: [],
            ...overrides.policy,
        }),
        emit: (event) => events.push(event),
        now: overrides.now ?? (() => Date.parse("2026-12-03T00:00:00.000Z")),
        ...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
        createId: () => {
            counter += 1;
            return `perm_${counter}`;
        },
    });
    return { broker, events };
}

const BASE = {
    turnId: "turn-1",
    sessionId: "ses_01",
    toolCallId: "call-1",
    sessionMode: "build" as const,
};

describe("权限代理", () => {
    it("ask 模式下只读工具自动放行", async () => {
        const { broker, events } = createBroker();
        const result = await broker.authorize({ ...BASE, request: request({ risk: "read", tool: "fs_read" }) });
        expect(result).toMatchObject({ decision: "allow_once", source: "auto" });
        expect(events).toHaveLength(0);
        expect(broker.pendingCount()).toBe(0);
    });

    it("ask 模式下写入弹出确认并携带完整 diff", async () => {
        const { broker, events } = createBroker();
        const pending = broker.authorize({ ...BASE, request: request() });
        expect(broker.pendingCount()).toBe(1);

        const requested = events.find((event) => event.type === "permission-request");
        expect(requested?.type).toBe("permission-request");
        if (requested?.type !== "permission-request") {
            throw new Error("缺少权限请求事件");
        }
        expect(requested.request).toMatchObject({
            id: "perm_1",
            turnId: "turn-1",
            sessionId: "ses_01",
            toolCallId: "call-1",
            risk: "write",
            diff: "@@ -1 +1 @@\n-old\n+new",
            expiresAt: "2026-12-03T00:05:00.000Z",
        });

        expect(broker.respondPermission("perm_1", "allow_once")).toBe(true);
        await expect(pending).resolves.toMatchObject({ decision: "allow_once", source: "user" });
        expect(broker.pendingCount()).toBe(0);
        expect(events.some((event) => event.type === "permission-resolved")).toBe(true);
        expect(broker.respondPermission("perm_1", "allow_once")).toBe(false);
    });

    it("补丁审阅数据随请求下发，勾选索引随决定回传", async () => {
        const { broker, events } = createBroker();
        const pending = broker.authorize({
            ...BASE,
            request: request({
                tool: "map_patch",
                scopeKey: "map_patch:C:\\design\\test",
                patchReview: PATCH_REVIEW,
            }),
        });
        const requested = events.find((event) => event.type === "permission-request");
        if (requested?.type !== "permission-request") {
            throw new Error("缺少权限请求事件");
        }
        expect(requested.request.patchReview).toEqual(PATCH_REVIEW);

        expect(broker.respondPermission("perm_1", "allow_once", undefined, [0])).toBe(true);
        await expect(pending).resolves.toMatchObject({
            decision: "allow_once",
            source: "user",
            selectedOpIndexes: [0],
        });
    });

    it("plan 模式在权限引擎前拒绝写入与危险工具", async () => {
        const { broker, events } = createBroker();
        const write = await broker.authorize({
            ...BASE,
            sessionMode: "plan",
            request: request(),
        });
        expect(write).toMatchObject({ decision: "deny", source: "plan" });

        const danger = await broker.authorize({
            ...BASE,
            sessionMode: "plan",
            request: request({ tool: "shell_run", risk: "danger", command: "npm test" }),
        });
        expect(danger).toMatchObject({ decision: "deny", source: "plan" });

        const read = await broker.authorize({
            ...BASE,
            sessionMode: "plan",
            request: request({ tool: "fs_read", risk: "read" }),
        });
        expect(read).toMatchObject({ decision: "allow_once", source: "auto" });
        expect(events).toHaveLength(0);
    });

    it("拒绝规则优先，允许规则不覆盖危险工具", async () => {
        const denied = createBroker({ policy: { deny: ["shell_run"] } });
        const blocked = await denied.broker.authorize({
            ...BASE,
            request: request({ tool: "shell_run", risk: "danger", scopeKey: "shell_run:." }),
        });
        expect(blocked).toMatchObject({ decision: "deny", source: "rule" });
        expect(blocked.reason).toContain("shell_run");

        const allowed = createBroker({ policy: { allow: ["fs_write"] } });
        const write = await allowed.broker.authorize({ ...BASE, request: request() });
        expect(write).toMatchObject({ decision: "allow_once", source: "rule" });

        const danger = allowed.broker.authorize({
            ...BASE,
            request: request({ tool: "shell_run", risk: "danger", scopeKey: "shell_run:." }),
        });
        expect(allowed.broker.pendingCount()).toBe(1);
        allowed.broker.respondPermission("perm_1", "deny", "测试结束");
        await expect(danger).resolves.toMatchObject({ decision: "deny", source: "user" });
    });

    it("auto 模式工作区内写入自动，危险工具仍确认", async () => {
        const { broker } = createBroker({ policy: { mode: "auto" } });
        const write = await broker.authorize({ ...BASE, request: request() });
        expect(write).toMatchObject({ decision: "allow_once", source: "auto" });

        const danger = broker.authorize({
            ...BASE,
            request: request({ tool: "shell_run", risk: "danger", command: "npm i", scopeKey: "shell_run:.:npm i" }),
        });
        expect(broker.pendingCount()).toBe(1);
        broker.respondPermission("perm_1", "deny");
        await expect(danger).resolves.toMatchObject({ decision: "deny" });
    });

    it("auto 模式下带 danger 标记的外部写入仍需确认", async () => {
        const { broker } = createBroker({ policy: { mode: "auto" } });
        const pending = broker.authorize({ ...BASE, request: request({ danger: true }) });
        expect(broker.pendingCount()).toBe(1);
        broker.respondPermission("perm_1", "allow_once");
        await expect(pending).resolves.toMatchObject({ decision: "allow_once", source: "user" });
    });

    it("yolo 模式全部自动放行", async () => {
        const { broker, events } = createBroker({ policy: { mode: "yolo" } });
        const result = await broker.authorize({
            ...BASE,
            request: request({ tool: "shell_run", risk: "danger", command: "rm -rf build" }),
        });
        expect(result).toMatchObject({ decision: "allow_once", source: "auto" });
        expect(events).toHaveLength(0);
    });

    it("本会话授权只对同一 scope 生效", async () => {
        const { broker } = createBroker();
        const first = broker.authorize({ ...BASE, request: request({ scopeKey: "fs_write:a.txt" }) });
        expect(broker.pendingCount()).toBe(1);
        broker.respondPermission("perm_1", "allow_session");
        await expect(first).resolves.toMatchObject({ decision: "allow_session", source: "user" });

        const second = await broker.authorize({ ...BASE, request: request({ scopeKey: "fs_write:a.txt" }) });
        expect(second).toMatchObject({ decision: "allow_once", source: "session" });

        const other = broker.authorize({ ...BASE, request: request({ scopeKey: "fs_write:b.txt" }) });
        expect(broker.pendingCount()).toBe(1);
        broker.respondPermission("perm_2", "deny");
        await expect(other).resolves.toMatchObject({ decision: "deny" });
    });

    it("相同 scope 的并发请求合并为一次确认", async () => {
        const { broker, events } = createBroker();
        const input = { ...BASE, request: request({ scopeKey: "fs_edit:src/a.ts" }) };
        const first = broker.authorize(input);
        const second = broker.authorize(input);
        expect(broker.pendingCount()).toBe(1);
        expect(events.filter((event) => event.type === "permission-request")).toHaveLength(1);

        broker.respondPermission("perm_1", "allow_once");
        await expect(first).resolves.toMatchObject({ decision: "allow_once" });
        await expect(second).resolves.toMatchObject({ decision: "allow_once" });
        expect(broker.pendingCount()).toBe(0);
    });

    it("超时自动拒绝，并清理 pending", async () => {
        const { broker, events } = createBroker({ timeoutMs: 20 });
        const result = await broker.authorize({ ...BASE, request: request() });
        expect(result).toMatchObject({ decision: "deny", source: "timeout" });
        expect(result.reason).toContain("自动拒绝");
        expect(broker.pendingCount()).toBe(0);
        const resolved = events.find((event) => event.type === "permission-resolved");
        expect(resolved).toMatchObject({ type: "permission-resolved", source: "timeout", decision: "deny" });
    });

    it("停止本轮或退出应用时统一拒绝未决请求", async () => {
        const { broker } = createBroker();
        const turn = broker.authorize({ ...BASE, request: request({ scopeKey: "fs_write:a" }) });
        broker.cancelTurn("other-turn");
        expect(broker.pendingCount()).toBe(1);
        broker.cancelTurn("turn-1");
        await expect(turn).resolves.toMatchObject({ decision: "deny", source: "abort" });

        const other = broker.authorize({ ...BASE, request: request({ scopeKey: "fs_write:b" }) });
        broker.cancelSession("ses_01");
        await expect(other).resolves.toMatchObject({ decision: "deny", source: "abort" });

        const last = broker.authorize({ ...BASE, request: request({ scopeKey: "fs_write:c" }) });
        broker.dispose();
        await expect(last).resolves.toMatchObject({ decision: "deny", source: "abort" });
        expect(broker.pendingCount()).toBe(0);
    });

    it("请求信号中止时自动拒绝", async () => {
        const { broker } = createBroker({ timeoutMs: 60_000 });
        const controller = new AbortController();
        controller.abort();
        const result = await broker.authorize({ ...BASE, request: request(), signal: controller.signal });
        expect(result).toMatchObject({ decision: "deny", source: "abort" });
        expect(broker.pendingCount()).toBe(0);
    });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderEvent } from "../../src/core/providers/types";
import { type PermissionDecisionResult, type ToolFileChange, createDefaultToolRegistry } from "../../src/core/tools";
import { ChatBridge, type ChatStream, type ChatStreamInput, type PermissionGateway } from "../../src/main/chat";
import { SessionBridge } from "../../src/main/sessions";
import { WorkspaceBridge } from "../../src/main/workspace";
import type { ChatEvent } from "../../src/shared/ipc";

const cleanups: Array<() => void> = [];
const MODEL = { providerId: "hedu", modelId: "deepseek-v4-flash" };
const TURN_ID = "33333333-3333-4333-8333-333333333333";

function createClock(start = "2026-12-04T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 1_000;
        return value;
    };
}

interface Gateway extends PermissionGateway {
    requests: Parameters<PermissionGateway["authorize"]>[0][];
}

function createGateway(
    handler?: (input: Parameters<PermissionGateway["authorize"]>[0]) => PermissionDecisionResult,
): Gateway {
    const requests: Gateway["requests"] = [];
    return {
        requests,
        authorize: async (input) => {
            requests.push(input);
            return handler?.(input) ?? { decision: "allow_once", source: "user" };
        },
        respondPermission: () => false,
        cancelTurn: () => undefined,
    };
}

interface Collector {
    events: ChatEvent[];
    emit: (event: ChatEvent) => void;
    waitFor: (predicate: (event: ChatEvent) => boolean, timeoutMs?: number) => Promise<ChatEvent>;
}

function createCollector(): Collector {
    const events: ChatEvent[] = [];
    const listeners: Array<{ predicate: (event: ChatEvent) => boolean; resolve: (event: ChatEvent) => void }> = [];
    const emit = (event: ChatEvent): void => {
        events.push(event);
        for (const listener of [...listeners]) {
            if (listener.predicate(event)) {
                listeners.splice(listeners.indexOf(listener), 1);
                listener.resolve(event);
            }
        }
    };
    const waitFor = (predicate: (event: ChatEvent) => boolean, timeoutMs = 5_000): Promise<ChatEvent> => {
        const existing = events.find(predicate);
        if (existing) {
            return Promise.resolve(existing);
        }
        return new Promise((resolve, reject) => {
            const listener = { predicate, resolve };
            listeners.push(listener);
            setTimeout(() => {
                const index = listeners.indexOf(listener);
                if (index >= 0) {
                    listeners.splice(index, 1);
                    reject(new Error("等待对话事件超时"));
                }
            }, timeoutMs);
        });
    };
    return { events, emit, waitFor };
}

function terminal(event: ChatEvent): boolean {
    return event.type === "done" || event.type === "stopped" || event.type === "error";
}

type DoneEvent = Extract<ChatEvent, { type: "done" }>;

function doneEvent(event: ChatEvent): DoneEvent {
    if (event.type !== "done") {
        throw new Error(`期望 done 事件，实际 ${event.type}`);
    }
    return event;
}

function toolCall(id: string, name: string, input: unknown): ProviderEvent {
    return { type: "tool-call", id, name, argumentsJson: JSON.stringify(input) };
}

function createFixture(options: { stream: ChatStream; gateway?: Gateway }) {
    const home = mkdtempSync(join(tmpdir(), "mindcode-integration-"));
    let counter = 0;
    const now = createClock();
    const workspace = new WorkspaceBridge({ home, now });
    const root = join(home, "projects", "agent-loop");
    workspace.create({ path: root, kind: "design" });
    const sessions = new SessionBridge({
        workspace,
        now: createClock("2026-12-04T01:00:00.000Z"),
        random: () => {
            counter += 1;
            return new Uint8Array(10).fill(counter);
        },
    });
    const collector = createCollector();
    const changes: ToolFileChange[] = [];
    const gateway = options.gateway ?? createGateway();
    const chat = new ChatBridge({
        sessions,
        stream: options.stream,
        emit: collector.emit,
        tools: createDefaultToolRegistry(),
        permissions: gateway,
        history: {
            record: (_workspacePath, change) => {
                changes.push(change);
            },
        },
    });
    cleanups.push(() => {
        chat.dispose();
        workspace.dispose();
        rmSync(home, { recursive: true, force: true });
    });
    return {
        home,
        root,
        workspace,
        sessions,
        chat,
        gateway,
        changes,
        waitFor: collector.waitFor,
    };
}

import { readMapStorage, resolveMapPaths } from "../../src/design";

function readMap(root: string) {
    return readMapStorage(resolveMapPaths(root)).document;
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

describe("Agent 集成 · 设计工作区 + 真实工具 + 临时目录", () => {
    it("读取、补丁与校验闭环：权限一次、revision 落盘、历史与会话可恢复", async () => {
        const groupId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAV";
        const moduleId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAW";
        const uiId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAX";
        const entryGroupId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAY";
        const entryRefId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAZ";
        const moduleRefId = "n_01ARZ3NDEKTSV4RRFFQ69G5FB0";
        const functionUiRefId = "n_01ARZ3NDEKTSV4RRFFQ69G5FB1";
        const entryOps = [
            {
                op: "add",
                parentId: "n_instances",
                node: {
                    id: uiId,
                    type: "ui",
                    name: "订单列表",
                    props: { route: "/orders/list" },
                    meta: { code: "ORDER-LIST" },
                },
            },
            {
                op: "add",
                parentId: "n_entry",
                node: { id: entryGroupId, type: "entryGroup", name: "管理后台" },
            },
            {
                op: "add",
                parentId: entryGroupId,
                node: { id: entryRefId, type: "uiRef", name: "订单列表", props: { instanceId: uiId } },
            },
        ];
        const functionOps = [
            { op: "add", parentId: "n_func", node: { id: groupId, type: "functionGroup", name: "订单中心" } },
            {
                op: "add",
                parentId: "n_instances",
                node: {
                    id: moduleId,
                    type: "functionModule",
                    name: "订单管理",
                    meta: { code: "ORDER-MGR" },
                },
            },
            {
                op: "add",
                parentId: groupId,
                node: {
                    id: moduleRefId,
                    type: "functionModuleRef",
                    name: "订单管理",
                    props: { instanceId: moduleId },
                },
            },
            {
                op: "add",
                parentId: groupId,
                node: { id: functionUiRefId, type: "uiRef", name: "订单列表", props: { instanceId: uiId } },
            },
        ];

        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture({
            stream: async function* (input) {
                inputs.push(input);
                if (inputs.length === 1) {
                    yield toolCall("call-read", "map_read", { view: "summary" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                if (inputs.length === 2) {
                    yield toolCall("call-patch-entry", "map_patch", {
                        ops: entryOps,
                        scope: "entry",
                        message: "补齐订单入口",
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                if (inputs.length === 3) {
                    yield toolCall("call-patch-function", "map_patch", {
                        ops: functionOps,
                        scope: "function",
                        message: "补齐订单结构",
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                if (inputs.length === 4) {
                    yield toolCall("call-validate", "map_validate", { strict: false });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "总图已生成并通过校验。" };
                yield { type: "done", finishReason: "stop" };
            },
        });

        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        fixture.chat.send({
            workspacePath: fixture.root,
            sessionId: session.meta.id,
            text: "按照订单需求完善总图",
            model: MODEL,
            turnId: TURN_ID,
        });
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(finished.finishReason).toBe("stop");
        expect(inputs).toHaveLength(5);
        expect(inputs[0]?.messages[0]?.content).toContain("当前是 design 工作区");
        expect(finished.tools.map((tool) => tool.name)).toEqual(["map_read", "map_patch", "map_patch", "map_validate"]);
        expect(finished.tools.every((tool) => tool.ok === true)).toBe(true);
        expect(finished.tools[3]?.summary).toContain("0 个错误");

        expect(fixture.gateway.requests).toHaveLength(2);
        const entryRequest = fixture.gateway.requests[0]?.request;
        expect(entryRequest).toMatchObject({
            tool: "map_patch",
            risk: "write",
            scopeKey: `map_patch:${fixture.root}`,
        });
        expect(entryRequest?.diff).toContain("+ 节点 ui「订单列表」");
        expect(entryRequest?.patchReview?.items).toHaveLength(entryOps.length);
        const functionRequest = fixture.gateway.requests[1]?.request;
        expect(functionRequest?.diff).toContain("+ 节点 functionGroup「订单中心」");
        expect(functionRequest?.patchReview?.items).toHaveLength(functionOps.length);

        const document = readMap(fixture.root);
        expect(document.revision).toBe(2);
        expect(document.nodes[groupId]?.name).toBe("订单中心");
        expect(document.nodes[moduleId]?.name).toBe("订单管理");
        expect(document.nodes[uiId]?.props.route).toBe("/orders/list");
        expect(document.nodes[entryRefId]?.props).toMatchObject({ instanceId: uiId });
        expect(document.nodes[moduleRefId]?.props).toMatchObject({ instanceId: moduleId });
        expect(document.nodes[functionUiRefId]?.props).toMatchObject({ instanceId: uiId });
        expect(document.nodes[entryRefId]?.parentId).toBe(entryGroupId);
        expect(Object.values(document.links)).toHaveLength(0);

        expect(fixture.changes).toHaveLength(2);
        expect(fixture.changes[0]).toMatchObject({ kind: "map", path: join(fixture.root, "design", "map.json") });
        const before = JSON.parse(fixture.changes[0]?.before ?? "{}") as { revision: number };
        const after = JSON.parse(fixture.changes[1]?.after ?? "{}") as { revision: number };
        expect(before.revision).toBe(0);
        expect(after.revision).toBe(2);

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages[0]?.role).toBe("user");
        expect(detail.messages.filter((message) => message.role === "assistant").length).toBeGreaterThanOrEqual(5);
        expect(detail.tools.map((tool) => tool.name)).toEqual(["map_read", "map_patch", "map_patch", "map_validate"]);

        const restored = new SessionBridge({
            workspace: fixture.workspace,
            now: createClock("2026-12-04T02:00:00.000Z"),
        });
        const restoredDetail = restored.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(restoredDetail.messages.length).toBe(detail.messages.length);
        expect(restoredDetail.tools.map((tool) => tool.name)).toEqual([
            "map_read",
            "map_patch",
            "map_patch",
            "map_validate",
        ]);
    }, 30_000);

    it("Plan 模式在权限前拦截 map_patch，总图与临时文件保持不变", async () => {
        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture({
            stream: async function* (input) {
                inputs.push(input);
                if (inputs.length === 1) {
                    yield toolCall("call-plan-patch", "map_patch", {
                        scope: "function",
                        ops: [
                            {
                                op: "add",
                                parentId: "n_func",
                                node: {
                                    id: "n_01ARZ3NDEKTSV4RRFFQ69G5FAZ",
                                    type: "functionGroup",
                                    name: "不该出现的分组",
                                },
                            },
                        ],
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "Plan 模式只能读取。" };
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL, mode: "plan" });
        fixture.chat.send({
            workspacePath: fixture.root,
            sessionId: session.meta.id,
            text: "尝试修改总图",
            model: MODEL,
            turnId: TURN_ID,
        });
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(inputs[0]?.tools?.some((tool) => tool.name === "map_patch")).toBe(false);
        expect(fixture.gateway.requests).toHaveLength(0);
        expect(finished.tools[0]).toMatchObject({
            id: "call-plan-patch",
            name: "map_patch",
            ok: false,
            denied: true,
            code: "E_PLAN_READONLY",
        });
        expect(readMap(fixture.root).revision).toBe(0);
        expect(Object.values(readMap(fixture.root).nodes).some((node) => node.name === "不该出现的分组")).toBe(false);
    }, 30_000);

    it("map_generate dryRun 只生成草案，不申请权限、不写总图", async () => {
        const requirement = [
            "# 订单系统",
            "",
            "## 功能结构",
            "",
            "### 订单",
            "",
            "#### 订单管理",
            "",
            "- 界面：订单列表 /orders",
            "",
            "## 入口",
            "",
            "- 订单入口 → /orders",
            "",
            "## 库表",
            "",
            "### 主库",
            "",
            "| 表名 | 物理名 | 关联模块 |",
            "| --- | --- | --- |",
            "| 订单表 | t_order | 订单/订单管理 |",
        ].join("\n");
        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture({
            stream: async function* (input) {
                inputs.push(input);
                if (inputs.length === 1) {
                    yield toolCall("call-generate", "map_generate", {
                        requirement,
                        useModel: false,
                        dryRun: true,
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "草案已生成，等待确认。" };
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        fixture.chat.send({
            workspacePath: fixture.root,
            sessionId: session.meta.id,
            text: "先给我看一下草案",
            model: MODEL,
            turnId: TURN_ID,
        });
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(finished.tools[0]).toMatchObject({ name: "map_generate", ok: true });
        expect(finished.tools[0]?.summary).toContain("预览，未写入");
        expect(fixture.gateway.requests).toHaveLength(0);
        expect(fixture.changes).toHaveLength(0);
        expect(readMap(fixture.root).revision).toBe(0);
        expect(Object.keys(readMap(fixture.root).nodes)).toHaveLength(5);
    }, 30_000);
});

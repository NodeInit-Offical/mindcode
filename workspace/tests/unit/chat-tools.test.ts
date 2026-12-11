import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ChatMessage, ProviderEvent } from "../../src/core/providers/types";
import {
    type PermissionDecisionResult,
    type ToolFileChange,
    ToolRegistry,
    createDefaultToolRegistry,
    defineTool,
} from "../../src/core/tools";
import { readMapStorage, resolveMapPaths } from "../../src/design";
import { ChatBridge, type ChatStream, type ChatStreamInput, type PermissionGateway } from "../../src/main/chat";
import { SessionBridge } from "../../src/main/sessions";
import { WorkspaceBridge } from "../../src/main/workspace";
import type { ChatEvent } from "../../src/shared/ipc";

const cleanups: Array<() => void> = [];
const MODEL = { providerId: "hedu", modelId: "deepseek-v4-flash" };

function createClock(start = "2026-12-03T00:00:00.000Z"): () => Date {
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
    const waitFor = (predicate: (event: ChatEvent) => boolean, timeoutMs = 3_000): Promise<ChatEvent> => {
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
type ErrorEvent = Extract<ChatEvent, { type: "error" }>;

function doneEvent(event: ChatEvent): DoneEvent {
    if (event.type !== "done") {
        throw new Error(`期望 done 事件，实际 ${event.type}`);
    }
    return event;
}

function errorEvent(event: ChatEvent): ErrorEvent {
    if (event.type !== "error") {
        throw new Error(`期望 error 事件，实际 ${event.type}`);
    }
    return event;
}

interface FixtureOptions {
    stream: ChatStream;
    gateway?: Gateway;
    tools?: ToolRegistry;
    maxSteps?: number;
}

function createFixture(options: FixtureOptions) {
    const home = mkdtempSync(join(tmpdir(), "mindcode-chat-tools-"));
    let counter = 0;
    const workspace = new WorkspaceBridge({ home, now: createClock() });
    const root = join(home, "projects", "agent-lab");
    workspace.create({ path: root, template: "blank" });
    writeFileSync(join(root, "README.md"), "hello agent\n", "utf8");
    const sessions = new SessionBridge({
        workspace,
        now: createClock("2026-12-03T01:00:00.000Z"),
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
        tools: options.tools ?? createDefaultToolRegistry(),
        permissions: gateway,
        history: {
            record: (_workspacePath, change) => {
                changes.push(change);
            },
        },
        ...(options.maxSteps !== undefined ? { maxSteps: options.maxSteps } : {}),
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
        events: collector.events,
        waitFor: collector.waitFor,
    };
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

function toolCall(id: string, name: string, input: unknown): ProviderEvent {
    return { type: "tool-call", id, name, argumentsJson: JSON.stringify(input) };
}

function send(
    fixture: ReturnType<typeof createFixture>,
    sessionId: string,
    turnId = "11111111-1111-4111-8111-111111111111",
) {
    return fixture.chat.send({
        workspacePath: fixture.root,
        sessionId,
        text: "请处理这个任务",
        model: MODEL,
        turnId,
    });
}

function toolMessage(messages: ChatMessage[], id: string): string | undefined {
    return messages.find((message) => message.role === "tool" && message.toolCallId === id)?.content;
}

describe("对话服务桥 · 多步工具循环", () => {
    it("读取文件后继续生成，并把工具结果落盘与回传", async () => {
        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture({
            stream: async function* (input) {
                inputs.push(input);
                if (inputs.length === 1) {
                    yield toolCall("call-read", "fs_read", { path: "README.md" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "文件内容是 hello agent。" };
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const response = send(fixture, session.meta.id);

        const finished = doneEvent(await fixture.waitFor(terminal));
        expect(finished.finishReason).toBe("stop");
        expect(inputs).toHaveLength(2);

        const secondCall = inputs[1];
        expect(secondCall?.messages[0]).toMatchObject({ role: "system" });
        expect(secondCall?.messages.at(-2)).toMatchObject({
            role: "assistant",
            toolCalls: [{ id: "call-read", name: "fs_read" }],
        });
        const payload = toolMessage(secondCall?.messages ?? [], "call-read");
        expect(payload).toBeDefined();
        expect(JSON.parse(payload ?? "{}")).toMatchObject({
            ok: true,
            summary: expect.stringContaining("README.md"),
            content: "hello agent",
        });

        expect(finished.assistantMessages).toHaveLength(2);
        expect(finished.assistantMessages?.[0]?.toolCalls?.[0]).toMatchObject({ id: "call-read", name: "fs_read" });
        expect(finished.assistantMessages?.[1]?.text).toBe("文件内容是 hello agent。");
        expect(finished.tools).toHaveLength(1);
        expect(finished.tools[0]).toMatchObject({
            id: "call-read",
            name: "fs_read",
            ok: true,
            summary: expect.stringContaining("README.md"),
        });
        expect(finished.tools[0]?.content).toBe("hello agent");

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages.map((message) => message.role)).toEqual(["user", "assistant", "assistant"]);
        expect(detail.tools[0]).toMatchObject({ id: "call-read", ok: true, resultSeq: expect.any(Number) });
        expect(detail.tools[0]?.content).toBe("hello agent");
        expect(readFileSync(join(fixture.root, "README.md"), "utf8")).toBe("hello agent\n");
        expect(response.userMessage.seq).toBeLessThan(finished.assistantMessages?.[0]?.seq ?? 0);
    });

    it("写入前请求权限、展示 diff 并记录撤销快照", async () => {
        let step = 0;
        const fixture = createFixture({
            stream: async function* () {
                step += 1;
                if (step === 1) {
                    yield toolCall("call-write", "fs_write", { path: "README.md", content: "新版内容\n" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "已更新。" };
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        send(fixture, session.meta.id);

        const finished = doneEvent(await fixture.waitFor(terminal));
        expect(finished.finishReason).toBe("stop");
        expect(finished.tools).toHaveLength(1);
        expect(finished.tools[0]).toMatchObject({ id: "call-write", ok: true });

        expect(fixture.gateway.requests).toHaveLength(1);
        expect(fixture.gateway.requests[0]?.request).toMatchObject({
            tool: "fs_write",
            risk: "write",
            scopeKey: "fs_write:README.md",
        });
        expect(fixture.gateway.requests[0]?.request.diff).toContain("+新版内容");

        expect(readFileSync(join(fixture.root, "README.md"), "utf8")).toBe("新版内容\n");
        expect(fixture.changes).toHaveLength(1);
        expect(fixture.changes[0]).toMatchObject({
            kind: "file",
            before: "hello agent\n",
            after: "新版内容\n",
        });

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.tools[0]).toMatchObject({ id: "call-write", ok: true });
        expect(detail.tools[0]?.summary).toContain("已写入 README.md");
    });

    it("权限拒绝时保持文件不变，并把 denied 结果回传模型", async () => {
        let step = 0;
        const fixture = createFixture({
            gateway: createGateway(() => ({ decision: "deny", source: "user", reason: "不允许覆盖" })),
            stream: async function* () {
                step += 1;
                if (step === 1) {
                    yield toolCall("call-write", "fs_write", { path: "README.md", content: "不该写入" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "已取消写入。" };
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        send(fixture, session.meta.id);
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(readFileSync(join(fixture.root, "README.md"), "utf8")).toBe("hello agent\n");
        expect(fixture.changes).toHaveLength(0);
        expect(finished.tools[0]).toMatchObject({ id: "call-write", ok: false, denied: true, code: "E_PERMISSION" });
        expect(finished.tools[0]?.summary).toContain("不允许覆盖");
    });

    it("plan 模式只暴露只读工具，写工具在权限前被拦截", async () => {
        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture({
            stream: async function* (input) {
                inputs.push(input);
                if (inputs.length === 1) {
                    yield toolCall("call-write", "fs_write", { path: "README.md", content: "不该写入" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL, mode: "plan" });
        send(fixture, session.meta.id);
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(inputs[0]?.tools?.map((tool) => tool.name)).toEqual([
            "fs_read",
            "fs_list",
            "fs_glob",
            "fs_grep",
            "map_read",
            "map_validate",
            "map_review",
        ]);
        expect(fixture.gateway.requests).toHaveLength(0);
        expect(readFileSync(join(fixture.root, "README.md"), "utf8")).toBe("hello agent\n");
        expect(finished.tools[0]).toMatchObject({
            id: "call-write",
            ok: false,
            denied: true,
            code: "E_PLAN_READONLY",
        });
    });

    it("重复相同工具与参数时终止循环", async () => {
        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture({
            maxSteps: 10,
            stream: async function* (input) {
                inputs.push(input);
                yield toolCall("call-repeat", "fs_read", { path: "README.md" });
                yield { type: "done", finishReason: "tool_calls" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        send(fixture, session.meta.id);
        const finished = errorEvent(await fixture.waitFor(terminal));

        expect(finished.code).toBe("E_TOOL_LOOP");
        expect(finished.retryable).toBe(false);
        expect(inputs).toHaveLength(3);
    });

    it("达到最大步数时以 length 结束", async () => {
        let step = 0;
        const fixture = createFixture({
            maxSteps: 2,
            stream: async function* () {
                step += 1;
                yield toolCall(`call-${step}`, "fs_read", { path: "README.md", offset: step });
                yield { type: "done", finishReason: "tool_calls" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        send(fixture, session.meta.id);
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(finished.finishReason).toBe("length");
        expect(step).toBe(2);
        expect(finished.tools).toHaveLength(2);
    });

    it("未知工具返回 E_TOOL_NOT_FOUND 并继续本轮", async () => {
        let step = 0;
        const fixture = createFixture({
            stream: async function* () {
                step += 1;
                if (step === 1) {
                    yield toolCall("call-missing", "fs_missing", { path: "x" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        send(fixture, session.meta.id);
        const finished = doneEvent(await fixture.waitFor(terminal));

        expect(fixture.gateway.requests).toHaveLength(0);
        expect(finished.tools[0]).toMatchObject({ id: "call-missing", ok: false, code: "E_TOOL_NOT_FOUND" });
    });

    it("只读工具并行执行，写入工具串行执行", async () => {
        const timeline: string[] = [];
        const readTool = defineTool({
            name: "test_read",
            description: "并行读取测试",
            parameters: z.object({ id: z.string() }).strict(),
            risk: "read",
            async execute(input) {
                timeline.push(`start-${input.id}`);
                await new Promise((resolve) => setTimeout(resolve, 40));
                timeline.push(`end-${input.id}`);
                return { ok: true, summary: `读取 ${input.id}` };
            },
        });
        const writeTool = defineTool({
            name: "test_write",
            description: "串行写入测试",
            parameters: z.object({ id: z.string() }).strict(),
            risk: "write",
            async execute(input) {
                timeline.push(`start-${input.id}`);
                await new Promise((resolve) => setTimeout(resolve, 10));
                timeline.push(`end-${input.id}`);
                return { ok: true, summary: `写入 ${input.id}` };
            },
        });
        let step = 0;
        const fixture = createFixture({
            tools: new ToolRegistry([readTool, writeTool]),
            stream: async function* () {
                step += 1;
                if (step === 1) {
                    yield toolCall("read-1", "test_read", { id: "r1" });
                    yield toolCall("read-2", "test_read", { id: "r2" });
                    yield toolCall("write-1", "test_write", { id: "w1" });
                    yield toolCall("write-2", "test_write", { id: "w2" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "done", finishReason: "stop" };
            },
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        send(fixture, session.meta.id);
        const finished = doneEvent(await fixture.waitFor(terminal));

        // 两个只读工具先同时开始，随后两个写入按顺序执行。
        expect(timeline.slice(0, 2).sort()).toEqual(["start-r1", "start-r2"]);
        expect(timeline.slice(2, 4).sort()).toEqual(["end-r1", "end-r2"]);
        expect(timeline.slice(4)).toEqual(["start-w1", "end-w1", "start-w2", "end-w2"]);
        expect(finished.tools).toHaveLength(4);
        expect(finished.tools.every((tool) => tool.ok === true)).toBe(true);
    });
});

describe("对话服务桥 · map_generate（T5-02）", () => {
    it("复用同一模型生成提纲、JSON 失败重试，并把嵌套用量计入当前轮", async () => {
        const inputs: ChatStreamInput[] = [];
        const outline = {
            version: 1,
            title: "模型草案",
            functions: [
                {
                    name: "模型功能",
                    modules: [
                        {
                            name: "模型模块",
                            modules: [],
                            uis: [{ name: "模型界面", route: "/model/ui" }],
                            tables: [],
                        },
                    ],
                },
            ],
            entries: [{ name: "模型入口", uiRoute: "/model/ui" }],
            databases: [],
        };
        const fixture = createFixture({
            stream: async function* (input) {
                inputs.push(input);
                if (input.responseFormat === "json") {
                    const outlineCalls = inputs.filter((item) => item.responseFormat === "json").length;
                    if (outlineCalls === 1) {
                        yield { type: "text-delta", text: "这不是 JSON" };
                        yield { type: "usage", inputTokens: 5, outputTokens: 2 };
                        yield { type: "done", finishReason: "stop" };
                        return;
                    }
                    yield { type: "text-delta", text: JSON.stringify(outline) };
                    yield { type: "usage", inputTokens: 7, outputTokens: 20 };
                    yield { type: "done", finishReason: "stop" };
                    return;
                }
                const turnCalls = inputs.filter((item) => item.responseFormat !== "json").length;
                if (turnCalls === 1) {
                    yield toolCall("call-generate", "map_generate", {
                        requirement: "需要一个模型界面",
                        useModel: true,
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield { type: "text-delta", text: "已生成草案。" };
                yield { type: "done", finishReason: "stop" };
            },
        });
        const mapRoot = join(fixture.home, "projects", "map-lab");
        fixture.workspace.create({ path: mapRoot, template: "blank" });
        const session = fixture.sessions.create({ workspacePath: mapRoot, model: MODEL });
        fixture.chat.send({
            workspacePath: mapRoot,
            sessionId: session.meta.id,
            text: "把需求整理进总图",
            model: MODEL,
            turnId: "22222222-2222-4222-8222-222222222222",
        });
        const finished = doneEvent(await fixture.waitFor(terminal));

        const outlineCalls = inputs.filter((item) => item.responseFormat === "json");
        expect(outlineCalls).toHaveLength(2);
        expect(outlineCalls[1]?.messages.at(-1)?.content).toContain("请修正 JSON 结构");
        expect(finished.finishReason).toBe("stop");
        expect(finished.usage).toMatchObject({ inputTokens: 12, outputTokens: 22 });
        expect(finished.tools[0]).toMatchObject({ name: "map_generate", ok: true });
        expect(finished.tools[0]?.summary).toContain("已应用生成草案");
        expect(fixture.gateway.requests).toHaveLength(1);
        expect(fixture.changes).toHaveLength(1);
        expect(fixture.changes[0]).toMatchObject({ kind: "map" });

        const document = readMapStorage(resolveMapPaths(mapRoot)).document;
        expect(Object.values(document.nodes).some((node) => node.name === "模型界面")).toBe(true);
    });
});

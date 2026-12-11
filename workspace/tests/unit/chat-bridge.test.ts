import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderEvent } from "../../src/core/providers/types";
import { ChatBridge, ChatError, type ChatStream, type ChatStreamInput } from "../../src/main/chat";
import { SessionBridge } from "../../src/main/sessions";
import { WorkspaceBridge } from "../../src/main/workspace";
import type { ChatEvent } from "../../src/shared/ipc";

const cleanups: Array<() => void> = [];
const MODEL = { providerId: "hedu", modelId: "deepseek-v4-flash" };
const PRICING = { inputPerMTokens: 2, outputPerMTokens: 4 };

function createClock(start = "2026-12-02T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 1_000;
        return value;
    };
}

function createFixture(stream: ChatStream, options: { contextWindow?: number } = {}) {
    const home = mkdtempSync(join(tmpdir(), "mindcode-chat-bridge-"));
    let counter = 0;
    const workspace = new WorkspaceBridge({ home, now: createClock() });
    const root = join(home, "projects", "chat-bridge");
    workspace.create({ path: root, template: "blank" });
    const sessions = new SessionBridge({
        workspace,
        now: createClock("2026-12-02T01:00:00.000Z"),
        random: () => {
            counter += 1;
            return new Uint8Array(10).fill(counter);
        },
    });
    const collector = createCollector();
    const chat = new ChatBridge({
        sessions,
        stream,
        emit: collector.emit,
        pricing: (providerId, modelId) =>
            providerId === MODEL.providerId && modelId === MODEL.modelId ? PRICING : undefined,
        ...(options.contextWindow ? { contextWindow: () => options.contextWindow } : {}),
    });
    cleanups.push(() => {
        chat.dispose();
        workspace.dispose();
        rmSync(home, { recursive: true, force: true });
    });
    return { home, root, workspace, sessions, chat, ...collector };
}

interface Collector {
    events: ChatEvent[];
    emit: (event: ChatEvent) => void;
    waitFor: (predicate: (event: ChatEvent) => boolean, timeoutMs?: number) => Promise<ChatEvent>;
}

function createCollector(): Collector {
    const events: ChatEvent[] = [];
    const waiters: Array<{
        predicate: (event: ChatEvent) => boolean;
        resolve: (event: ChatEvent) => void;
    }> = [];

    return {
        events,
        emit(event) {
            events.push(event);
            for (const waiter of [...waiters]) {
                if (waiter.predicate(event)) {
                    waiters.splice(waiters.indexOf(waiter), 1);
                    waiter.resolve(event);
                }
            }
        },
        waitFor(predicate, timeoutMs = 2_000) {
            const existing = events.find(predicate);
            if (existing) {
                return Promise.resolve(existing);
            }
            return new Promise((resolve, reject) => {
                const waiter = { predicate, resolve };
                waiters.push(waiter);
                setTimeout(() => {
                    const index = waiters.indexOf(waiter);
                    if (index >= 0) {
                        waiters.splice(index, 1);
                        reject(new Error("等待对话事件超时"));
                    }
                }, timeoutMs);
            });
        },
    };
}

function terminal(event: ChatEvent): boolean {
    return event.type === "done" || event.type === "stopped" || event.type === "error";
}

function expectChatError(action: () => unknown, code: string): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(ChatError);
        expect((error as ChatError).code).toBe(code);
        return;
    }
    throw new Error(`应当抛出 ${code}`);
}

async function waitForTerminal(collector: Collector): Promise<ChatEvent> {
    return collector.waitFor(terminal);
}

function sendRequest(root: string, sessionId: string, text: string, turnId: string) {
    return {
        workspacePath: root,
        sessionId,
        text,
        model: MODEL,
        turnId,
    };
}

/** 流式生成器：拿到 abort 信号后结束，模拟用户停止。 */
function stoppableStream(seen: { release?: () => void }): ChatStream {
    return async function* ({ signal }): AsyncIterable<ProviderEvent> {
        yield { type: "text-delta", text: "已经生成的内容" };
        await new Promise<void>((resolve) => {
            seen.release = resolve;
            if (signal.aborted) {
                resolve();
                return;
            }
            signal.addEventListener("abort", () => resolve(), { once: true });
        });
        yield { type: "done", finishReason: "cancelled" };
    };
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

describe("对话服务桥 · 正常流式回复", () => {
    it("依次落用户消息、助手消息、工具与用量，并自动生成标题", async () => {
        const fixture = createFixture(async function* () {
            yield { type: "text-delta", text: "你" };
            yield { type: "text-delta", text: "好" };
            yield {
                type: "tool-call",
                id: "call-1",
                name: "design.map.update",
                argumentsJson: '{"nodeId":"n1"}',
            };
            yield { type: "usage", inputTokens: 1_000, outputTokens: 500 };
            yield { type: "done", finishReason: "stop" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const turnId = "11111111-1111-4111-8111-111111111111";

        const response = fixture.chat.send(sendRequest(fixture.root, session.meta.id, "帮我设计登录流程", turnId));

        expect(response.turnId).toBe(turnId);
        expect(response.sessionId).toBe(session.meta.id);
        expect(response.userMessage).toMatchObject({
            role: "user",
            text: "帮我设计登录流程",
            seq: response.meta.lastSeq,
        });
        expect(response.meta.title).toBe("帮我设计登录流程");
        expect(response.meta.model).toEqual(MODEL);
        expect(response.meta.messageCount).toBe(1);

        const finished = await waitForTerminal(fixture);
        expect(finished.type).toBe("done");
        if (finished.type !== "done") {
            throw new Error("期望 done 事件");
        }
        expect(finished.finishReason).toBe("stop");
        expect(finished.assistant).toMatchObject({
            role: "assistant",
            text: "你好",
        });
        expect(finished.assistant?.seq).toBeGreaterThan(response.meta.lastSeq);
        expect(finished.assistant?.partial).toBeUndefined();
        expect(finished.assistant?.toolCalls).toEqual([
            { id: "call-1", name: "design.map.update", input: { nodeId: "n1" } },
        ]);
        expect(finished.tools).toHaveLength(1);
        expect(finished.tools[0]).toMatchObject({
            id: "call-1",
            name: "design.map.update",
            input: { nodeId: "n1" },
            callAt: expect.any(String),
        });
        expect(finished.usage?.inputTokens).toBe(1_000);
        expect(finished.usage?.outputTokens).toBe(500);
        expect(finished.usage?.costUsd).toBeCloseTo(0.004, 8);

        const textDeltas = fixture.events.filter((event) => event.type === "text-delta");
        expect(textDeltas.map((event) => (event.type === "text-delta" ? event.text : ""))).toEqual(["你", "好"]);

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.meta.title).toBe("帮我设计登录流程");
        expect(detail.meta.messageCount).toBe(2);
        expect(detail.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
        expect(detail.messages[1]).toMatchObject({ text: "你好" });
        expect(detail.messages[1]?.partial).toBeUndefined();
        expect(detail.tools).toHaveLength(1);
        expect(detail.tools[0]?.callSeq).toBe(finished.tools[0]?.callSeq);
        expect(detail.usage).toMatchObject({
            requests: 1,
            inputTokens: 1_000,
            outputTokens: 500,
            cachedInputTokens: 0,
        });
        expect(detail.usage.costUsd).toBeCloseTo(0.004, 8);
    });

    it("流意外结束时保留已生成文本，并返回可重试错误", async () => {
        const fixture = createFixture(async function* () {
            yield { type: "text-delta", text: "半截" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root });

        fixture.chat.send(
            sendRequest(fixture.root, session.meta.id, "写一段说明", "22222222-2222-4222-8222-222222222222"),
        );

        const finished = await waitForTerminal(fixture);
        expect(finished.type).toBe("error");
        if (finished.type !== "error") {
            throw new Error("期望 error 事件");
        }
        expect(finished.code).toBe("E_INTERNAL");
        expect(finished.retryable).toBe(true);
        expect(finished.assistant).toMatchObject({ text: "半截", partial: true });

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages).toHaveLength(2);
        expect(detail.messages[1]).toMatchObject({ role: "assistant", text: "半截", partial: true });
    });
});

describe("对话服务桥 · 上下文压缩", () => {
    it("压缩后请求使用摘要与最近两轮原文", async () => {
        const requests: Array<Array<{ role: string; content: string }>> = [];
        const fixture = createFixture(async function* (input) {
            requests.push(input.messages.map((message) => ({ role: message.role, content: message.content })));
            yield { type: "text-delta", text: "继续" };
            yield { type: "done", finishReason: "stop" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const { store } = fixture.sessions.access(fixture.root, { write: true });
        store.append(session.meta.id, "user.message", { text: "第一轮：决定采用 PKCE" });
        store.append(session.meta.id, "assistant.message", { text: "收到一" });
        store.append(session.meta.id, "user.message", { text: "第二轮：确认刷新令牌" });
        store.append(session.meta.id, "assistant.message", { text: "收到二" });
        store.append(session.meta.id, "user.message", { text: "第三轮：确认登录页" });
        store.append(session.meta.id, "assistant.message", { text: "收到三" });
        fixture.sessions.compact({ workspacePath: fixture.root, sessionId: session.meta.id });

        const turnId = "88888888-8888-4888-8888-888888888888";
        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "继续实现", turnId));
        await fixture.waitFor((event) => event.type === "done" && event.turnId === turnId);

        expect(requests).toHaveLength(1);
        const messages = requests[0] ?? [];
        expect(messages[0]?.role).toBe("system");
        expect(messages[0]?.content).toContain("压缩摘要");
        expect(messages.slice(1)).toEqual([
            { role: "user", content: "第二轮：确认刷新令牌" },
            { role: "assistant", content: "收到二" },
            { role: "user", content: "第三轮：确认登录页" },
            { role: "assistant", content: "收到三" },
            { role: "user", content: "继续实现" },
        ]);
        expect(
            messages
                .filter((message) => message.role !== "system")
                .some((message) => message.content.includes("第一轮")),
        ).toBe(false);
    });
});

describe("对话服务桥 · 上下文构建与预算", () => {
    it("注入 AGENTS.md 与总图分层摘要，并保持单条 system 消息", async () => {
        let captured: ChatStreamInput | undefined;
        const fixture = createFixture(async function* (input) {
            captured = input;
            yield { type: "text-delta", text: "好" };
            yield { type: "done", finishReason: "stop" };
        });
        writeFileSync(join(fixture.root, "AGENTS.md"), "# 项目规则\n- 总图改动必须校验\n", "utf8");
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const turnId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "介绍一下总图", turnId));
        await fixture.waitFor((event) => terminal(event) && event.turnId === turnId);

        const system = captured?.messages[0];
        expect(system?.role).toBe("system");
        expect(system?.content).toContain("## 工作区规则（AGENTS.md）");
        expect(system?.content).toContain("总图改动必须校验");
        expect(system?.content).toContain("## 总图摘要");
        expect(system?.content).toContain("总图 revision 0");
        expect(system?.content).toContain("### 功能模型");
        expect(captured?.messages.filter((message) => message.role === "system")).toHaveLength(1);
    });

    it("使用率达到 75% 时自动压缩，摘要保留 revision 与最近两轮原文", async () => {
        const inputs: ChatStreamInput[] = [];
        const fixture = createFixture(
            async function* (input) {
                inputs.push(input);
                yield { type: "text-delta", text: "继续完成" };
                yield { type: "done", finishReason: "stop" };
            },
            { contextWindow: 2_000 },
        );
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const { store } = fixture.sessions.access(fixture.root, { write: true });
        for (let index = 1; index <= 3; index += 1) {
            store.append(session.meta.id, "user.message", { text: `第${index}轮：${"字".repeat(420)}` });
            store.append(session.meta.id, "assistant.message", { text: `收到${index}` });
        }
        const turnId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "继续第五轮", turnId));
        const compacted = await fixture.waitFor(
            (event) => event.type === "context" && event.turnId === turnId && event.action === "compacted",
        );
        expect(compacted.type).toBe("context");
        if (compacted.type !== "context" || !compacted.compaction) {
            throw new Error("期望自动压缩事件与 compaction");
        }
        expect(compacted.compaction.compactedMessages).toBeGreaterThan(0);
        expect(compacted.compaction.summary).toContain("## 关键决策");
        expect(compacted.compaction.summary).toContain("## 总图 revision");
        expect(compacted.compaction.summary).toContain("- 0");

        await fixture.waitFor((event) => terminal(event) && event.turnId === turnId);
        const sent = inputs[0];
        expect(sent?.messages[0]?.content).toContain("## 较早对话摘要");
        expect(sent?.messages[0]?.content).toContain("## 总图摘要");
        const history =
            sent?.messages
                .slice(1)
                .map((message) => message.content)
                .join("\n") ?? "";
        expect(history).toContain("第3轮");
        expect(history).toContain("继续第五轮");
        expect(history).not.toContain("第一轮：");
    });

    it("无法压缩且使用率达到 90% 时强制裁剪并提示", async () => {
        const fixture = createFixture(
            async function* () {
                yield { type: "text-delta", text: "收到" };
                yield { type: "done", finishReason: "stop" };
            },
            { contextWindow: 2_000 },
        );
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const turnId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, `超长输入：${"字".repeat(3_000)}`, turnId));
        const trimmed = await fixture.waitFor(
            (event) => event.type === "context" && event.turnId === turnId && event.action === "trimmed",
        );
        expect(trimmed.type).toBe("context");
        if (trimmed.type !== "context") {
            throw new Error("期望上下文裁剪事件");
        }
        expect(trimmed.usage.ratio).toBeGreaterThanOrEqual(0.9);
        expect(trimmed.warnings.some((warning) => warning.includes("强制裁剪"))).toBe(true);
        await fixture.waitFor((event) => terminal(event) && event.turnId === turnId);
    });
});

describe("对话服务桥 · 停止与并发", () => {
    it("停止生成保留已生成文本并标记 partial", async () => {
        const seen: { release?: () => void } = {};
        const fixture = createFixture(stoppableStream(seen));
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const turnId = "33333333-3333-4333-8333-333333333333";

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "先写一半", turnId));
        await fixture.waitFor((event) => event.type === "text-delta");
        fixture.chat.stop(turnId);

        const finished = await waitForTerminal(fixture);
        expect(finished.type).toBe("stopped");
        if (finished.type !== "stopped") {
            throw new Error("期望 stopped 事件");
        }
        expect(finished.assistant).toMatchObject({
            role: "assistant",
            text: "已经生成的内容",
            partial: true,
        });
        expect(fixture.events.some((event) => event.type === "error")).toBe(false);

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages[1]).toMatchObject({ text: "已经生成的内容", partial: true });
        seen.release?.();
    });

    it("同一会话重复发送返回 busy，释放后可继续下一轮", async () => {
        const seen: { release?: () => void } = {};
        const fixture = createFixture(stoppableStream(seen));
        const session = fixture.sessions.create({ workspacePath: fixture.root });
        const firstTurn = "44444444-4444-4444-8444-444444444444";
        const nextTurn = "66666666-6666-4666-8666-666666666666";

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "第一轮", firstTurn));

        expectChatError(
            () =>
                fixture.chat.send(
                    sendRequest(fixture.root, session.meta.id, "第二轮", "55555555-5555-4555-8555-555555555555"),
                ),
            "E_CHAT_BUSY",
        );

        fixture.chat.stop(firstTurn);
        await fixture.waitFor((event) => event.type === "stopped" && event.turnId === firstTurn);
        seen.release?.();

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "第二轮", nextTurn));
        fixture.chat.stop(nextTurn);
        await fixture.waitFor((event) => event.type === "stopped" && event.turnId === nextTurn);
    });

    it("abortWorkspace 停止该工作区所有生成", async () => {
        const seen: { release?: () => void } = {};
        const fixture = createFixture(stoppableStream(seen));
        const session = fixture.sessions.create({ workspacePath: fixture.root });

        fixture.chat.send(
            sendRequest(fixture.root, session.meta.id, "工作区即将关闭", "77777777-7777-4777-8777-777777777777"),
        );
        await fixture.waitFor((event) => event.type === "text-delta");
        fixture.chat.abortWorkspace(fixture.root);

        const finished = await waitForTerminal(fixture);
        expect(finished.type).toBe("stopped");
        seen.release?.();
    });
});

describe("对话服务桥 · 重新生成", () => {
    it("替换最后一条助手回复：历史排除旧回复并写入 replacesSeq", async () => {
        const inputs: ChatStreamInput[] = [];
        let round = 0;
        const fixture = createFixture(async function* (input) {
            inputs.push(input);
            round += 1;
            yield { type: "text-delta", text: round === 1 ? "旧回复内容" : "新回复内容" };
            yield { type: "done", finishReason: "stop" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const firstTurn = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "梳理登录流程", firstTurn));
        const firstDone = await fixture.waitFor((event) => event.type === "done" && event.turnId === firstTurn);
        if (firstDone.type !== "done") {
            throw new Error("期望第一条 done 事件");
        }
        const replacedSeq = firstDone.assistant?.seq;
        expect(replacedSeq).toBeGreaterThan(0);

        const turnId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
        const response = fixture.chat.regenerate({
            workspacePath: fixture.root,
            sessionId: session.meta.id,
            model: MODEL,
            turnId,
        });

        expect(response).toMatchObject({
            turnId,
            sessionId: session.meta.id,
            replacesSeq: replacedSeq,
        });
        expect(response.meta.messageCount).toBe(2);

        const finished = await fixture.waitFor((event) => event.type === "done" && event.turnId === turnId);
        if (finished.type !== "done") {
            throw new Error("期望重新生成 done 事件");
        }
        expect(finished.assistant).toMatchObject({ text: "新回复内容", replacesSeq: replacedSeq });
        expect(finished.assistantMessages?.[0]?.replacesSeq).toBe(replacedSeq);

        const sent = inputs[1]?.messages ?? [];
        expect(sent.some((message) => message.role === "user" && message.content === "梳理登录流程")).toBe(true);
        expect(sent.some((message) => message.content.includes("旧回复内容"))).toBe(false);

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages.map((message) => [message.role, message.text])).toEqual([
            ["user", "梳理登录流程"],
            ["assistant", "新回复内容"],
        ]);
        expect(detail.meta.messageCount).toBe(2);
        expect(detail.messages.at(-1)).toMatchObject({ seq: finished.assistant?.seq, replacesSeq: replacedSeq });
    });

    it("最后一条不是助手、缺少用户消息或会话忙碌时拒绝", async () => {
        const seen: { release?: () => void } = {};
        const fixture = createFixture(stoppableStream(seen));
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });

        expectChatError(
            () =>
                fixture.chat.regenerate({
                    workspacePath: fixture.root,
                    sessionId: session.meta.id,
                    model: MODEL,
                    turnId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
                }),
            "E_CHAT_INVALID",
        );

        const { store } = fixture.sessions.access(fixture.root, { write: true });
        store.append(session.meta.id, "user.message", { text: "只有用户消息" });
        expectChatError(
            () =>
                fixture.chat.regenerate({
                    workspacePath: fixture.root,
                    sessionId: session.meta.id,
                    model: MODEL,
                    turnId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
                }),
            "E_CHAT_INVALID",
        );

        const assistantOnly = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        store.append(assistantOnly.meta.id, "assistant.message", { text: "孤立的助手回复" });
        expectChatError(
            () =>
                fixture.chat.regenerate({
                    workspacePath: fixture.root,
                    sessionId: assistantOnly.meta.id,
                    model: MODEL,
                    turnId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
                }),
            "E_CHAT_INVALID",
        );

        const liveTurn = "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa";
        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "正在生成", liveTurn));
        expectChatError(
            () =>
                fixture.chat.regenerate({
                    workspacePath: fixture.root,
                    sessionId: session.meta.id,
                    model: MODEL,
                    turnId: "dddddddd-eeee-4fff-8aaa-bbbbbbbbbbbb",
                }),
            "E_CHAT_BUSY",
        );
        fixture.chat.stop(liveTurn);
        await fixture.waitFor((event) => event.type === "stopped" && event.turnId === liveTurn);
        seen.release?.();
    });

    it("只读工作区拒绝重新生成", () => {
        const fixture = createFixture(async function* () {
            yield { type: "done", finishReason: "stop" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const { store } = fixture.sessions.access(fixture.root, { write: true });
        store.append(session.meta.id, "user.message", { text: "保留的用户消息" });
        store.append(session.meta.id, "assistant.message", { text: "保留的助手回复" });

        fixture.workspace.close(fixture.root);
        writeFileSync(join(fixture.root, "AGENTS.md"), "# 本地规则\n");
        const opened = fixture.workspace.open(fixture.root, { trust: "read-only" });
        expect(opened.readOnly).toBe(true);

        try {
            fixture.chat.regenerate({
                workspacePath: fixture.root,
                sessionId: session.meta.id,
                model: MODEL,
                turnId: "eeeeeeee-ffff-4aaa-8bbb-cccccccccccc",
            });
        } catch (error) {
            expect(error).toMatchObject({ code: "E_SESSION_READ_ONLY" });
            return;
        }
        throw new Error("只读工作区应当拒绝重新生成");
    });

    it("停止重新生成保留 partial，并继续标记 replacesSeq", async () => {
        const seen: { release?: () => void } = {};
        let round = 0;
        const fixture = createFixture(async function* ({ signal }) {
            round += 1;
            if (round === 1) {
                yield { type: "text-delta", text: "旧回复内容" };
                yield { type: "done", finishReason: "stop" };
                return;
            }
            yield { type: "text-delta", text: "新回复生成中" };
            await new Promise<void>((resolve) => {
                seen.release = resolve;
                if (signal.aborted) {
                    resolve();
                    return;
                }
                signal.addEventListener("abort", () => resolve(), { once: true });
            });
            yield { type: "done", finishReason: "cancelled" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const firstTurn = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "生成第一版", firstTurn));
        const firstDone = await fixture.waitFor((event) => event.type === "done" && event.turnId === firstTurn);
        if (firstDone.type !== "done") {
            throw new Error("期望第一条 done 事件");
        }
        const replacedSeq = firstDone.assistant?.seq;

        const turnId = "22222222-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        fixture.chat.regenerate({
            workspacePath: fixture.root,
            sessionId: session.meta.id,
            model: MODEL,
            turnId,
        });
        await fixture.waitFor((event) => event.type === "text-delta" && event.turnId === turnId);
        fixture.chat.stop(turnId);

        const finished = await fixture.waitFor((event) => event.type === "stopped" && event.turnId === turnId);
        if (finished.type !== "stopped") {
            throw new Error("期望 stopped 事件");
        }
        expect(finished.assistant).toMatchObject({
            text: "新回复生成中",
            partial: true,
            replacesSeq: replacedSeq,
        });

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages.map((message) => [message.role, message.text])).toEqual([
            ["user", "生成第一版"],
            ["assistant", "新回复生成中"],
        ]);
        expect(detail.messages.at(-1)).toMatchObject({ partial: true, replacesSeq: replacedSeq });
        expect(detail.meta.messageCount).toBe(2);
        seen.release?.();
    });

    it("重新生成失败时保留 partial 与 replacesSeq，可再次重试", async () => {
        let round = 0;
        const fixture = createFixture(async function* () {
            round += 1;
            if (round === 1) {
                yield { type: "text-delta", text: "旧回复内容" };
                yield { type: "done", finishReason: "stop" };
                return;
            }
            yield { type: "text-delta", text: "半截新回复" };
        });
        const session = fixture.sessions.create({ workspacePath: fixture.root, model: MODEL });
        const firstTurn = "33333333-cccc-4ddd-8eee-ffffffffffff";
        fixture.chat.send(sendRequest(fixture.root, session.meta.id, "生成第一版", firstTurn));
        const firstDone = await fixture.waitFor((event) => event.type === "done" && event.turnId === firstTurn);
        if (firstDone.type !== "done") {
            throw new Error("期望第一条 done 事件");
        }
        const replacedSeq = firstDone.assistant?.seq;

        const turnId = "44444444-dddd-4eee-8fff-aaaaaaaaaaaa";
        fixture.chat.regenerate({
            workspacePath: fixture.root,
            sessionId: session.meta.id,
            model: MODEL,
            turnId,
        });
        const finished = await fixture.waitFor((event) => event.type === "error" && event.turnId === turnId);
        if (finished.type !== "error") {
            throw new Error("期望 error 事件");
        }
        expect(finished).toMatchObject({ code: "E_INTERNAL", retryable: true });
        expect(finished.assistant).toMatchObject({
            text: "半截新回复",
            partial: true,
            replacesSeq: replacedSeq,
        });

        const detail = fixture.sessions.get({ workspacePath: fixture.root, sessionId: session.meta.id });
        expect(detail.messages.map((message) => [message.role, message.text])).toEqual([
            ["user", "生成第一版"],
            ["assistant", "半截新回复"],
        ]);
        expect(detail.messages.at(-1)).toMatchObject({ partial: true, replacesSeq: replacedSeq });
    });
});

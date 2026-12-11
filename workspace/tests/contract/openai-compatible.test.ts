import { describe, expect, it } from "vitest";
import {
    OpenAICompatibleProvider,
    buildOpenAICompatibleRequest,
    mapOpenAIFinishReason,
} from "../../src/core/providers/openai-compatible";
import type { FetchLike, ProviderEvent, ToolSchema } from "../../src/core/providers/types";
import {
    chatRequest,
    collectEvents,
    createCapturingFetch,
    createSequencedFetch,
    createSlowFetch,
    loadSseFixture,
    sseFromFrames,
} from "./support/fixtures";

const API_KEY = "sk-test-secret-123";
const BASE_URL = "https://api.deepseek.com/v1";

const readTool: ToolSchema = {
    name: "fs_read",
    description: "读取文本文件",
    parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
    },
};

function createProvider(fetchImpl: FetchLike): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
        baseUrl: BASE_URL,
        apiKey: API_KEY,
        fetch: fetchImpl,
        timeoutMs: 5_000,
        // 多数用例只验证单次请求；重试行为由专门用例覆盖。
        retry: { maxRetries: 0 },
    });
}

describe("OpenAI 兼容 Provider 契约", () => {
    it("demo：文本 + 工具调用流式、usage 与请求映射", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        const captured = createCapturingFetch(raw, { chunkSize: 3 });
        const provider = createProvider(captured.fetch);

        const events = await collectEvents(
            provider.stream(
                chatRequest({
                    model: "deepseek-chat",
                    tools: [readTool],
                    temperature: 0.2,
                    maxOutputTokens: 512,
                }),
            ),
        );

        expect(events).toEqual<ProviderEvent[]>([
            { type: "text-delta", text: "我先看一下" },
            { type: "text-delta", text: "工作区说明。" },
            { type: "tool-call", id: "call_mock_1", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "usage", inputTokens: 128, outputTokens: 36 },
            { type: "done", finishReason: "tool_calls" },
        ]);

        expect(captured.requests).toHaveLength(1);
        const request = captured.requests[0];
        expect(request?.url).toBe(`${BASE_URL}/chat/completions`);
        expect(request?.init.method).toBe("POST");
        expect((request?.init.headers as Record<string, string>).authorization).toBe(`Bearer ${API_KEY}`);

        const body = request?.body as {
            model: string;
            stream: boolean;
            stream_options: { include_usage: boolean };
            temperature: number;
            max_tokens: number;
            messages: unknown[];
            tools: Array<{ type: string; function: { name: string; description: string } }>;
        };
        expect(body).toMatchObject({
            model: "deepseek-chat",
            stream: true,
            stream_options: { include_usage: true },
            temperature: 0.2,
            max_tokens: 512,
            tools: [{ type: "function", function: { name: "fs_read", description: "读取文本文件" } }],
        });
        expect(body.messages).toEqual([{ role: "user", content: "读取 AGENTS.md" }]);
        expect(JSON.stringify(body)).not.toContain(API_KEY);
    });

    it("任意字节分片重放得到相同事件序列", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        const expected: ProviderEvent[] = [
            { type: "text-delta", text: "我先看一下" },
            { type: "text-delta", text: "工作区说明。" },
            { type: "tool-call", id: "call_mock_1", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "usage", inputTokens: 128, outputTokens: 36 },
            { type: "done", finishReason: "tool_calls" },
        ];

        for (const chunkSize of [1, 2, 5, 17, 64]) {
            const captured = createCapturingFetch(raw, { chunkSize });
            const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));
            expect(events, `chunkSize=${chunkSize}`).toEqual(expected);
        }
    });

    it("reasoning_content 映射为 reasoning-delta，且保留顺序", async () => {
        const raw = loadSseFixture("openai-reasoning.jsonl");
        const captured = createCapturingFetch(raw, { chunkSize: 4 });

        const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));

        expect(events).toEqual<ProviderEvent[]>([
            { type: "reasoning-delta", text: "用户想了解" },
            { type: "reasoning-delta", text: "工作区结构。" },
            { type: "text-delta", text: "好的，" },
            { type: "text-delta", text: "我先读取说明。" },
            { type: "usage", inputTokens: 64, outputTokens: 24 },
            { type: "done", finishReason: "stop" },
        ]);
    });

    it("并行工具调用按 index 聚合参数", async () => {
        const raw = sseFromFrames([
            {
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: [
                                {
                                    index: 0,
                                    id: "call_a",
                                    type: "function",
                                    function: { name: "fs_read", arguments: '{"path":' },
                                },
                                {
                                    index: 1,
                                    id: "call_b",
                                    type: "function",
                                    function: { name: "fs_list", arguments: '{"path":' },
                                },
                            ],
                        },
                        finish_reason: null,
                    },
                ],
            },
            {
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: [
                                { index: 0, function: { arguments: '"AGENTS.md"}' } },
                                { index: 1, function: { arguments: '"."}' } },
                            ],
                        },
                        finish_reason: null,
                    },
                ],
            },
            { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
            { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
        ]);
        const captured = createCapturingFetch(raw, { chunkSize: 2 });

        const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));

        expect(events).toEqual<ProviderEvent[]>([
            { type: "tool-call", id: "call_a", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "tool-call", id: "call_b", name: "fs_list", argumentsJson: '{"path":"."}' },
            { type: "usage", inputTokens: 10, outputTokens: 5 },
            { type: "done", finishReason: "tool_calls" },
        ]);
    });

    it("空工具参数规范为 {}", async () => {
        const raw = sseFromFrames([
            {
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: [
                                {
                                    index: 0,
                                    id: "call_empty",
                                    type: "function",
                                    function: { name: "fs_list", arguments: "" },
                                },
                            ],
                        },
                        finish_reason: null,
                    },
                ],
            },
            { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]);

        const events = await collectEvents(createProvider(createCapturingFetch(raw).fetch).stream(chatRequest()));

        expect(events).toEqual<ProviderEvent[]>([
            { type: "tool-call", id: "call_empty", name: "fs_list", argumentsJson: "{}" },
            { type: "done", finishReason: "tool_calls" },
        ]);
    });

    it("非法工具参数返回 E_TOOL_ARGS，不发出 tool-call 或 done", async () => {
        const raw = sseFromFrames([
            {
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: [
                                {
                                    index: 0,
                                    id: "call_bad",
                                    type: "function",
                                    function: { name: "fs_read", arguments: '{"path":' },
                                },
                            ],
                        },
                        finish_reason: null,
                    },
                ],
            },
            { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]);

        const events = await collectEvents(createProvider(createCapturingFetch(raw).fetch).stream(chatRequest()));

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: "error",
            code: "E_TOOL_ARGS",
            retryable: true,
        });
    });

    it("HTTP 错误按状态分类且不泄漏密钥", async () => {
        const cases = [
            { status: 401, code: "E_AUTH", retryable: false },
            { status: 404, code: "E_CONFIG", retryable: false },
            { status: 429, code: "E_RATE_LIMIT", retryable: true },
            { status: 500, code: "E_INTERNAL", retryable: true },
        ] as const;

        for (const item of cases) {
            const captured = createCapturingFetch("", {
                status: item.status,
                body: JSON.stringify({ error: { message: `upstream error with key ${API_KEY}` } }),
            });
            const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));

            expect(events, `status=${item.status}`).toHaveLength(1);
            expect(events[0]).toMatchObject({
                type: "error",
                code: item.code,
                retryable: item.retryable,
            });
            const event = events[0];
            if (event?.type === "error") {
                expect(event.message).not.toContain(API_KEY);
                expect(event.message).toContain("[REDACTED]");
            }
        }
    });

    it("请求超时映射为可重试 E_NETWORK", async () => {
        const provider = new OpenAICompatibleProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            timeoutMs: 30,
            retry: { maxRetries: 0 },
            fetch: (_input, init) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
                        once: true,
                    });
                }),
        });

        const events = await collectEvents(provider.stream(chatRequest()));

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "error", code: "E_NETWORK", retryable: true });
        const event = events[0];
        if (event?.type === "error") {
            expect(event.message).toContain("超时");
        }
    });

    it("非 JSON 错误页转成可读错误且保持可重试", async () => {
        const captured = createCapturingFetch("", {
            status: 502,
            body: "<html><body>Bad Gateway</body></html>",
        });

        const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "error", code: "E_INTERNAL", retryable: true });
        const event = events[0];
        if (event?.type === "error") {
            expect(event.message).toContain("响应不是 JSON");
        }
    });

    it("取消时保留已生成文本并以 done:cancelled 结束", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        const controller = new AbortController();
        const provider = createProvider(createSlowFetch(raw));
        const events: ProviderEvent[] = [];

        for await (const event of provider.stream(chatRequest({ signal: controller.signal }))) {
            events.push(event);
            if (event.type === "text-delta") {
                controller.abort();
            }
        }

        expect(events.some((event) => event.type === "text-delta")).toBe(true);
        expect(events.at(-1)).toEqual({ type: "done", finishReason: "cancelled" });
    });

    it("已取消的请求不再发起网络调用", async () => {
        const captured = createCapturingFetch(loadSseFixture("openai-text-tool.jsonl"));
        const controller = new AbortController();
        controller.abort();

        const events = await collectEvents(
            createProvider(captured.fetch).stream(chatRequest({ signal: controller.signal })),
        );

        expect(events).toEqual([{ type: "done", finishReason: "cancelled" }]);
        expect(captured.requests).toHaveLength(0);
    });

    it("429 退避重试后成功，且不重复已生成文本", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        const sequenced = createSequencedFetch([
            { status: 429, body: JSON.stringify({ error: { message: "rate limited", type: "rate_limit_error" } }) },
            { status: 429, body: JSON.stringify({ error: { message: "rate limited", type: "rate_limit_error" } }) },
            { sse: raw },
        ]);
        const provider = new OpenAICompatibleProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            fetch: sequenced.fetch,
            retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 4, jitter: 0 },
        });

        const events = await collectEvents(provider.stream(chatRequest()));

        expect(sequenced.requests).toHaveLength(3);
        expect(events.filter((event) => event.type === "text-delta")).toHaveLength(2);
        expect(events.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });
    });

    it("5xx 重试耗尽后返回可读错误并标注重试次数", async () => {
        const sequenced = createSequencedFetch([
            { status: 500, body: JSON.stringify({ error: { message: "upstream exploded" } }) },
        ]);
        const provider = new OpenAICompatibleProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            fetch: sequenced.fetch,
            retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 4, jitter: 0 },
        });

        const events = await collectEvents(provider.stream(chatRequest()));

        expect(sequenced.requests).toHaveLength(4);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "error", code: "E_INTERNAL", retryable: true });
        const event = events[0];
        if (event?.type === "error") {
            expect(event.message).toContain("已重试 3 次");
        }
    });

    it("401 不重试", async () => {
        const sequenced = createSequencedFetch([
            { status: 401, body: JSON.stringify({ error: { message: "bad key" } }) },
        ]);
        const provider = new OpenAICompatibleProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            fetch: sequenced.fetch,
            retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 4, jitter: 0 },
        });

        const events = await collectEvents(provider.stream(chatRequest()));

        expect(sequenced.requests).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "error", code: "E_AUTH", retryable: false });
    });

    it("连接失败后退避重试成功", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        let calls = 0;
        const fetchImpl: FetchLike = async () => {
            calls += 1;
            if (calls === 1) {
                throw new TypeError("fetch failed: ECONNRESET");
            }
            return new Response(raw, { status: 200, headers: { "content-type": "text/event-stream" } });
        };
        const provider = new OpenAICompatibleProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            fetch: fetchImpl,
            retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 4, jitter: 0 },
        });

        const events = await collectEvents(provider.stream(chatRequest()));

        expect(calls).toBe(2);
        expect(events.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });
    });

    it("退避等待期间取消会停止重试且不再发起请求", async () => {
        const controller = new AbortController();
        let calls = 0;
        const fetchImpl: FetchLike = async () => {
            calls += 1;
            controller.abort();
            return new Response(JSON.stringify({ error: { message: "slow down", type: "rate_limit_error" } }), {
                status: 429,
                headers: { "content-type": "application/json" },
            });
        };
        const provider = new OpenAICompatibleProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            fetch: fetchImpl,
            retry: { maxRetries: 3, initialDelayMs: 50, maxDelayMs: 50, jitter: 0 },
        });

        const events = await collectEvents(provider.stream(chatRequest({ signal: controller.signal })));

        expect(calls).toBe(1);
        expect(events.at(-1)).toEqual({ type: "done", finishReason: "cancelled" });
    });

    it("消费者提前结束迭代会中断底层请求信号", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        let requestSignal: AbortSignal | null | undefined;
        const provider = createProvider(
            createSlowFetch(raw, 10, (init) => {
                requestSignal = init?.signal;
            }),
        );

        for await (const event of provider.stream(chatRequest())) {
            if (event.type === "text-delta") {
                break;
            }
        }

        expect(requestSignal?.aborted).toBe(true);
    });

    it("JSON 模式发送 response_format", () => {
        const body = buildOpenAICompatibleRequest(chatRequest({ responseFormat: "json" }));
        expect(body.response_format).toEqual({ type: "json_object" });

        const text = buildOpenAICompatibleRequest(chatRequest());
        expect(text.response_format).toBeUndefined();
    });

    it("结构化错误按错误体细分为上下文、额度与模型不存在", async () => {
        const cases = [
            {
                status: 400,
                body: { error: { message: "maximum context length exceeded", code: "context_length_exceeded" } },
                code: "E_CONTEXT",
                retryable: false,
            },
            {
                status: 429,
                body: { error: { message: "You exceeded your current quota", code: "insufficient_quota" } },
                code: "E_AUTH",
                retryable: false,
            },
            {
                status: 404,
                body: { error: { message: "model does not exist", code: "model_not_found" } },
                code: "E_CONFIG",
                retryable: false,
            },
        ] as const;

        for (const item of cases) {
            const captured = createCapturingFetch("", {
                status: item.status,
                body: JSON.stringify(item.body),
            });
            const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));
            expect(events[0], `status=${item.status}`).toMatchObject({
                type: "error",
                code: item.code,
                retryable: item.retryable,
            });
        }
    });

    it("仅在设置时发送 reasoning_effort", () => {
        const withEffort = buildOpenAICompatibleRequest(chatRequest({ reasoningEffort: "max" }));
        expect(withEffort.reasoning_effort).toBe("max");

        const withoutEffort = buildOpenAICompatibleRequest(chatRequest());
        expect(withoutEffort.reasoning_effort).toBeUndefined();
    });

    it("请求侧映射 system、assistant tool_calls 与 tool 结果", () => {
        const body = buildOpenAICompatibleRequest(
            chatRequest({
                messages: [
                    { role: "system", content: "你是设计助手" },
                    { role: "user", content: "读文件" },
                    {
                        role: "assistant",
                        content: "",
                        toolCalls: [{ id: "call_1", name: "fs_read", arguments: '{"path":"a.md"}' }],
                    },
                    { role: "tool", content: "文件内容", toolCallId: "call_1" },
                ],
                tools: [readTool],
            }),
            { streamUsage: false },
        );

        expect(body.stream_options).toBeUndefined();
        expect(body.messages).toEqual([
            { role: "system", content: "你是设计助手" },
            { role: "user", content: "读文件" },
            {
                role: "assistant",
                content: null,
                tool_calls: [
                    {
                        id: "call_1",
                        type: "function",
                        function: { name: "fs_read", arguments: '{"path":"a.md"}' },
                    },
                ],
            },
            { role: "tool", content: "文件内容", tool_call_id: "call_1" },
        ]);
    });

    it("停止原因映射覆盖 content_filter", () => {
        expect(mapOpenAIFinishReason("stop")).toBe("stop");
        expect(mapOpenAIFinishReason("tool_calls")).toBe("tool_calls");
        expect(mapOpenAIFinishReason("length")).toBe("length");
        expect(mapOpenAIFinishReason("content_filter")).toBe("stop");
    });
});

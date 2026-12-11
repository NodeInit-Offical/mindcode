import { describe, expect, it } from "vitest";
import {
    AnthropicProvider,
    buildAnthropicMessagesRequest,
    mapAnthropicStopReason,
} from "../../src/core/providers/anthropic";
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

const API_KEY = "sk-ant-test-secret-456";
const BASE_URL = "https://api.anthropic.com/v1";

const readTool: ToolSchema = {
    name: "fs_read",
    description: "读取文本文件",
    parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
    },
};

function createProvider(fetchImpl: FetchLike): AnthropicProvider {
    return new AnthropicProvider({
        baseUrl: BASE_URL,
        apiKey: API_KEY,
        fetch: fetchImpl,
        timeoutMs: 5_000,
        // 多数用例只验证单次请求；重试行为由专门用例覆盖。
        retry: { maxRetries: 0 },
    });
}

function anthropicStream(
    options: {
        stopReason?: string;
        usage?: { input: number; output: number };
        text?: string;
        tool?: { id: string; name: string; json: string };
    } = {},
): string {
    return sseFromFrames([
        {
            type: "message_start",
            message: { usage: { input_tokens: options.usage?.input ?? 0, output_tokens: 1 } },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: options.text ?? "完成。" } },
        { type: "content_block_stop", index: 0 },
        ...(options.tool
            ? [
                  {
                      type: "content_block_start",
                      index: 1,
                      content_block: { type: "tool_use", id: options.tool.id, name: options.tool.name, input: {} },
                  },
                  {
                      type: "content_block_delta",
                      index: 1,
                      delta: { type: "input_json_delta", partial_json: options.tool.json },
                  },
                  { type: "content_block_stop", index: 1 },
              ]
            : []),
        {
            type: "message_delta",
            delta: { stop_reason: options.stopReason ?? "end_turn", stop_sequence: null },
            usage: { output_tokens: options.usage?.output ?? 0 },
        },
        { type: "message_stop" },
    ]);
}

describe("Anthropic Provider 契约", () => {
    it("demo：文本 + tool_use 流式、usage 与请求映射", async () => {
        const raw = loadSseFixture("anthropic-text-tool.jsonl");
        const captured = createCapturingFetch(raw, { chunkSize: 3 });
        const provider = createProvider(captured.fetch);

        const events = await collectEvents(
            provider.stream(
                chatRequest({
                    model: "claude-3-5-sonnet-20241022",
                    tools: [readTool],
                    temperature: 0.1,
                }),
            ),
        );

        expect(events).toEqual<ProviderEvent[]>([
            { type: "text-delta", text: "我先看一下" },
            { type: "text-delta", text: "工作区说明。" },
            { type: "tool-call", id: "toolu_mock_1", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "usage", inputTokens: 156, outputTokens: 42 },
            { type: "done", finishReason: "tool_calls" },
        ]);

        expect(captured.requests).toHaveLength(1);
        const request = captured.requests[0];
        expect(request?.url).toBe(`${BASE_URL}/messages`);
        expect(request?.init.method).toBe("POST");
        const headers = request?.init.headers as Record<string, string>;
        expect(headers["x-api-key"]).toBe(API_KEY);
        expect(headers["anthropic-version"]).toBe("2023-06-01");

        const body = request?.body as {
            model: string;
            stream: boolean;
            max_tokens: number;
            temperature: number;
            messages: unknown[];
            tools: Array<{ name: string; description: string; input_schema: unknown }>;
        };
        expect(body).toMatchObject({
            model: "claude-3-5-sonnet-20241022",
            stream: true,
            max_tokens: 4096,
            temperature: 0.1,
            tools: [{ name: "fs_read", description: "读取文本文件", input_schema: readTool.parameters }],
        });
        expect(body.messages).toEqual([{ role: "user", content: [{ type: "text", text: "读取 AGENTS.md" }] }]);
        expect(JSON.stringify(body)).not.toContain(API_KEY);
    });

    it("任意字节分片重放得到相同事件序列", async () => {
        const raw = loadSseFixture("anthropic-text-tool.jsonl");
        const expected: ProviderEvent[] = [
            { type: "text-delta", text: "我先看一下" },
            { type: "text-delta", text: "工作区说明。" },
            { type: "tool-call", id: "toolu_mock_1", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "usage", inputTokens: 156, outputTokens: 42 },
            { type: "done", finishReason: "tool_calls" },
        ];

        for (const chunkSize of [1, 2, 5, 17, 64]) {
            const captured = createCapturingFetch(raw, { chunkSize });
            const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));
            expect(events, `chunkSize=${chunkSize}`).toEqual(expected);
        }
    });

    it("请求侧把 system 提升到顶层，并聚合 tool_use / tool_result", () => {
        const body = buildAnthropicMessagesRequest(
            chatRequest({
                messages: [
                    { role: "system", content: "你是设计助手" },
                    { role: "system", content: "保持中文" },
                    { role: "user", content: "读文件" },
                    {
                        role: "assistant",
                        content: "我先看看",
                        toolCalls: [{ id: "toolu_1", name: "fs_read", arguments: '{"path":"a.md"}' }],
                    },
                    { role: "tool", content: "文件内容", toolCallId: "toolu_1" },
                    { role: "tool", content: "第二份内容", toolCallId: "toolu_2" },
                ],
                tools: [readTool],
            }),
            { defaultMaxTokens: 2048 },
        );

        expect(body.system).toBe("你是设计助手\n\n保持中文");
        expect(body.max_tokens).toBe(2048);
        expect(body.messages).toEqual([
            { role: "user", content: [{ type: "text", text: "读文件" }] },
            {
                role: "assistant",
                content: [
                    { type: "text", text: "我先看看" },
                    { type: "tool_use", id: "toolu_1", name: "fs_read", input: { path: "a.md" } },
                ],
            },
            {
                role: "user",
                content: [
                    { type: "tool_result", tool_use_id: "toolu_1", content: "文件内容" },
                    { type: "tool_result", tool_use_id: "toolu_2", content: "第二份内容" },
                ],
            },
        ]);
        expect(body.tools).toEqual([
            { name: "fs_read", description: "读取文本文件", input_schema: readTool.parameters },
        ]);
    });

    it("并行 tool_use 按 content block index 聚合", async () => {
        const raw = sseFromFrames([
            { type: "message_start", message: { usage: { input_tokens: 12 } } },
            {
                type: "content_block_start",
                index: 0,
                content_block: { type: "tool_use", id: "toolu_a", name: "fs_read", input: {} },
            },
            {
                type: "content_block_delta",
                index: 0,
                delta: { type: "input_json_delta", partial_json: '{"path":' },
            },
            {
                type: "content_block_delta",
                index: 0,
                delta: { type: "input_json_delta", partial_json: '"AGENTS.md"}' },
            },
            { type: "content_block_stop", index: 0 },
            {
                type: "content_block_start",
                index: 1,
                content_block: { type: "tool_use", id: "toolu_b", name: "fs_list", input: {} },
            },
            {
                type: "content_block_delta",
                index: 1,
                delta: { type: "input_json_delta", partial_json: '{"path":"."}' },
            },
            { type: "content_block_stop", index: 1 },
            { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } },
            { type: "message_stop" },
        ]);

        const events = await collectEvents(
            createProvider(createCapturingFetch(raw, { chunkSize: 2 }).fetch).stream(chatRequest()),
        );

        expect(events).toEqual<ProviderEvent[]>([
            { type: "tool-call", id: "toolu_a", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "tool-call", id: "toolu_b", name: "fs_list", argumentsJson: '{"path":"."}' },
            { type: "usage", inputTokens: 12, outputTokens: 9 },
            { type: "done", finishReason: "tool_calls" },
        ]);
    });

    it("空 tool_use 参数规范为 {}", async () => {
        const raw = anthropicStream({
            stopReason: "tool_use",
            usage: { input: 3, output: 4 },
            tool: { id: "toolu_empty", name: "fs_list", json: "" },
        });

        const events = await collectEvents(createProvider(createCapturingFetch(raw).fetch).stream(chatRequest()));

        expect(events).toEqual<ProviderEvent[]>([
            { type: "text-delta", text: "完成。" },
            { type: "tool-call", id: "toolu_empty", name: "fs_list", argumentsJson: "{}" },
            { type: "usage", inputTokens: 3, outputTokens: 4 },
            { type: "done", finishReason: "tool_calls" },
        ]);
    });

    it("非法 tool_use 参数返回 E_TOOL_ARGS", async () => {
        const raw = anthropicStream({
            stopReason: "tool_use",
            tool: { id: "toolu_bad", name: "fs_read", json: '{"path":' },
        });

        const events = await collectEvents(createProvider(createCapturingFetch(raw).fetch).stream(chatRequest()));

        expect(events.at(-1)).toMatchObject({
            type: "error",
            code: "E_TOOL_ARGS",
            retryable: true,
        });
        expect(events.some((event) => event.type === "tool-call")).toBe(false);
    });

    it("stop_reason 与 usage 缺失/映射", async () => {
        const maxTokens = anthropicStream({
            stopReason: "max_tokens",
            usage: { input: 10, output: 5 },
            text: "被截断的",
        });
        expect(
            await collectEvents(createProvider(createCapturingFetch(maxTokens).fetch).stream(chatRequest())),
        ).toEqual<ProviderEvent[]>([
            { type: "text-delta", text: "被截断的" },
            { type: "usage", inputTokens: 10, outputTokens: 5 },
            { type: "done", finishReason: "length" },
        ]);

        const rawNoUsage = sseFromFrames([
            { type: "message_start", message: {} },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "无用量" } },
            { type: "content_block_stop", index: 0 },
            { type: "message_delta", delta: { stop_reason: "end_turn" } },
            { type: "message_stop" },
        ]);
        expect(
            await collectEvents(createProvider(createCapturingFetch(rawNoUsage).fetch).stream(chatRequest())),
        ).toEqual<ProviderEvent[]>([
            { type: "text-delta", text: "无用量" },
            { type: "done", finishReason: "stop" },
        ]);
    });

    it("流中 error 事件映射为错误码并脱敏", async () => {
        const raw = sseFromFrames([
            {
                type: "error",
                error: { type: "overloaded_error", message: `overloaded with key ${API_KEY}` },
            },
        ]);

        const events = await collectEvents(createProvider(createCapturingFetch(raw).fetch).stream(chatRequest()));

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "error", code: "E_RATE_LIMIT", retryable: true });
        const event = events[0];
        if (event?.type === "error") {
            expect(event.message).not.toContain(API_KEY);
            expect(event.message).toContain("[REDACTED]");
        }
    });

    it("HTTP 401 映射 E_AUTH 且不泄漏密钥", async () => {
        const captured = createCapturingFetch("", {
            status: 401,
            body: JSON.stringify({ error: { message: `invalid key ${API_KEY}` } }),
        });

        const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "error", code: "E_AUTH", retryable: false });
        const event = events[0];
        if (event?.type === "error") {
            expect(event.message).not.toContain(API_KEY);
        }
    });

    it("取消时以 done:cancelled 结束", async () => {
        const raw = loadSseFixture("anthropic-text-tool.jsonl");
        const controller = new AbortController();
        const events: ProviderEvent[] = [];

        for await (const event of createProvider(createSlowFetch(raw)).stream(
            chatRequest({ signal: controller.signal }),
        )) {
            events.push(event);
            if (event.type === "text-delta") {
                controller.abort();
            }
        }

        expect(events.some((event) => event.type === "text-delta")).toBe(true);
        expect(events.at(-1)).toEqual({ type: "done", finishReason: "cancelled" });
    });

    it("429 退避重试后成功，事件序列与 OpenAI 一致", async () => {
        const raw = loadSseFixture("anthropic-text-tool.jsonl");
        const sequenced = createSequencedFetch([
            { status: 429, body: JSON.stringify({ error: { type: "rate_limit_error", message: "slow down" } }) },
            { sse: raw },
        ]);
        const provider = new AnthropicProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            fetch: sequenced.fetch,
            retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 4, jitter: 0 },
        });

        const events = await collectEvents(provider.stream(chatRequest()));

        expect(sequenced.requests).toHaveLength(2);
        expect(events).toEqual<ProviderEvent[]>([
            { type: "text-delta", text: "我先看一下" },
            { type: "text-delta", text: "工作区说明。" },
            { type: "tool-call", id: "toolu_mock_1", name: "fs_read", argumentsJson: '{"path":"AGENTS.md"}' },
            { type: "usage", inputTokens: 156, outputTokens: 42 },
            { type: "done", finishReason: "tool_calls" },
        ]);
    });

    it("退避等待期间取消会停止重试", async () => {
        const controller = new AbortController();
        let calls = 0;
        const provider = new AnthropicProvider({
            baseUrl: BASE_URL,
            apiKey: API_KEY,
            retry: { maxRetries: 3, initialDelayMs: 50, maxDelayMs: 50, jitter: 0 },
            fetch: async () => {
                calls += 1;
                controller.abort();
                return new Response(JSON.stringify({ error: { type: "overloaded_error", message: "busy" } }), {
                    status: 429,
                    headers: { "content-type": "application/json" },
                });
            },
        });

        const events = await collectEvents(provider.stream(chatRequest({ signal: controller.signal })));

        expect(calls).toBe(1);
        expect(events.at(-1)).toEqual({ type: "done", finishReason: "cancelled" });
    });

    it("消费者提前结束迭代会中断底层请求信号", async () => {
        const raw = loadSseFixture("anthropic-text-tool.jsonl");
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

    it("JSON 模式通过 system 指令要求只输出 JSON", () => {
        const body = buildAnthropicMessagesRequest(chatRequest({ responseFormat: "json" }));
        expect(body.system).toContain("只输出一个合法的 JSON 对象");
        expect(body.system).not.toContain("```");

        const textBody = buildAnthropicMessagesRequest(chatRequest());
        expect(textBody.system).toBeUndefined();
    });

    it("HTTP 400 上下文超限按错误体细分为 E_CONTEXT", async () => {
        const captured = createCapturingFetch("", {
            status: 400,
            body: JSON.stringify({
                error: { type: "invalid_request_error", message: "prompt is too long: 250000 tokens" },
            }),
        });

        const events = await collectEvents(createProvider(captured.fetch).stream(chatRequest()));

        expect(events[0]).toMatchObject({ type: "error", code: "E_CONTEXT", retryable: false });
    });

    it("停止原因映射覆盖 end_turn / tool_use / max_tokens", () => {
        expect(mapAnthropicStopReason("end_turn")).toBe("stop");
        expect(mapAnthropicStopReason("stop_sequence")).toBe("stop");
        expect(mapAnthropicStopReason("tool_use")).toBe("tool_calls");
        expect(mapAnthropicStopReason("max_tokens")).toBe("length");
    });
});

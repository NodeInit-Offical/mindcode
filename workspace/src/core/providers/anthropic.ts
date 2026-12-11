import {
    type RedactTarget,
    asArray,
    asRecord,
    asString,
    connectStream,
    joinUrl,
    linkAbortSignals,
    mapHttpStatus,
    networkErrorEvent,
    normalizeToolArguments,
    pickNumber,
    redactSecrets,
    requestErrorEvent,
} from "./http";
import { parseSse, readResponseBody } from "./sse";
import { createProviderFetch, transportSecrets } from "./transport";
import {
    type ChatRequest,
    type FinishReason,
    type ModelInfo,
    type Provider,
    type ProviderCapabilities,
    type ProviderEvent,
    type ProviderHttpConfig,
    ProviderRequestError,
    type ToolSchema,
} from "./types";

export interface AnthropicConfig extends ProviderHttpConfig {
    id?: string;
    apiVersion?: string;
    defaultMaxTokens?: number;
    capabilities?: Partial<ProviderCapabilities>;
}

type AnthropicContentBlock =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
    | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessagePayload {
    role: "user" | "assistant";
    content: AnthropicContentBlock[];
}

interface AnthropicRequestBody {
    model: string;
    max_tokens: number;
    messages: AnthropicMessagePayload[];
    stream: true;
    system?: string;
    tools?: Array<{ name: string; description: string; input_schema: Record<string, unknown> }>;
    temperature?: number;
}

interface AnthropicUsage {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
}

interface AnthropicStreamEvent {
    type?: string;
    index?: number;
    message?: { usage?: AnthropicUsage };
    content_block?: { type?: string; id?: string; name?: string; text?: string };
    delta?: {
        type?: string;
        text?: string;
        partial_json?: string;
        thinking?: string;
        stop_reason?: string | null;
        stop_sequence?: string | null;
    };
    usage?: AnthropicUsage;
    error?: { type?: string; message?: string };
}

interface PendingToolCall {
    id: string;
    name: string;
    argumentsJson: string;
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: true,
    streamingToolArguments: true,
    reasoning: true,
    usage: true,
};

const JSON_MODE_INSTRUCTION = "请只输出一个合法的 JSON 对象，不要使用 Markdown 代码块，也不要添加解释文字。";

export function buildAnthropicMessagesRequest(
    req: ChatRequest,
    options: { defaultMaxTokens?: number } = {},
): AnthropicRequestBody {
    const systemParts: string[] = [];
    const messages: AnthropicMessagePayload[] = [];

    req.messages.forEach((message, messageIndex) => {
        if (message.role === "system") {
            if (message.content.trim().length > 0) {
                systemParts.push(message.content);
            }
            return;
        }

        if (message.role === "tool") {
            if (!message.toolCallId) {
                throw new ProviderRequestError("E_TOOL_ARGS", "工具消息缺少 toolCallId，无法构造 Anthropic 请求。");
            }
            const block: AnthropicContentBlock = {
                type: "tool_result",
                tool_use_id: message.toolCallId,
                content: message.content,
            };
            const last = messages.at(-1);
            if (last && last.role === "user" && last.content.every((item) => item.type === "tool_result")) {
                last.content.push(block);
            } else {
                messages.push({ role: "user", content: [block] });
            }
            return;
        }

        if (message.role === "assistant") {
            const blocks: AnthropicContentBlock[] = [];
            if (message.content.length > 0) {
                blocks.push({ type: "text", text: message.content });
            }
            message.toolCalls?.forEach((call, callIndex) => {
                blocks.push({
                    type: "tool_use",
                    id: call.id || `toolu_${messageIndex}_${callIndex}`,
                    name: call.name,
                    input: parseToolInput(call.arguments),
                });
            });
            if (blocks.length > 0) {
                messages.push({ role: "assistant", content: blocks });
            }
            return;
        }

        if (message.content.length > 0) {
            messages.push({ role: "user", content: [{ type: "text", text: message.content }] });
        }
    });

    if (messages.length === 0) {
        throw new ProviderRequestError("E_USAGE", "Anthropic 请求没有可发送的消息。");
    }

    const body: AnthropicRequestBody = {
        model: req.model,
        max_tokens: req.maxOutputTokens ?? options.defaultMaxTokens ?? 4096,
        messages,
        stream: true,
    };

    if (req.responseFormat === "json") {
        systemParts.push(JSON_MODE_INSTRUCTION);
    }
    if (systemParts.length > 0) {
        body.system = systemParts.join("\n\n");
    }
    if (req.tools && req.tools.length > 0) {
        body.tools = req.tools.map(toAnthropicTool);
    }
    if (req.temperature !== undefined) {
        body.temperature = req.temperature;
    }

    return body;
}

function toAnthropicTool(tool: ToolSchema): NonNullable<AnthropicRequestBody["tools"]>[number] {
    return {
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
    };
}

function parseToolInput(raw: string): Record<string, unknown> {
    const normalized = normalizeToolArguments(raw);
    if (!normalized.ok) {
        throw new ProviderRequestError("E_TOOL_ARGS", `${normalized.message}，无法构造 Anthropic 工具历史。`);
    }
    return JSON.parse(normalized.value) as Record<string, unknown>;
}

/**
 * Anthropic messages 流式适配。
 *
 * 与 OpenAI 的差异在请求侧消化：system 提升为顶层字段，tool_use 放入 assistant
 * content blocks，工具结果作为 user 消息里的 tool_result，连续工具结果合并到同一条消息。
 *
 * 事件顺序：文本/推理增量 → tool-call（content_block_stop 聚合）→ usage → done。
 */
export class AnthropicProvider implements Provider {
    readonly id: string;
    readonly capabilities: ProviderCapabilities;

    private readonly config: AnthropicConfig;
    private fetchImpl: NonNullable<ProviderHttpConfig["fetch"]> | null = null;

    constructor(config: AnthropicConfig) {
        this.config = config;
        this.id = config.id ?? "anthropic";
        this.capabilities = { ...DEFAULT_CAPABILITIES, ...config.capabilities };
    }

    async listModels(): Promise<ModelInfo[]> {
        const linked = linkAbortSignals(new AbortController().signal, this.config.timeoutMs ?? 15_000);
        try {
            const response = await this.getFetch()(joinUrl(this.config.baseUrl, "/models"), {
                method: "GET",
                headers: this.headers(),
                signal: linked.signal,
            });
            if (!response.ok) {
                const mapping = mapHttpStatus(response.status);
                throw new ProviderRequestError(
                    mapping.code,
                    `获取模型列表失败：HTTP ${response.status}。`,
                    mapping.retryable,
                );
            }
            const payload = (await response.json()) as unknown;
            const data = asArray(asRecord(payload)?.data);
            return data
                .map((entry): ModelInfo | null => {
                    const record = asRecord(entry);
                    const id = asString(record?.id);
                    if (!id) {
                        return null;
                    }
                    return { id, name: asString(record?.display_name) ?? id };
                })
                .filter((model): model is ModelInfo => model !== null);
        } finally {
            linked.dispose();
        }
    }

    async *stream(req: ChatRequest): AsyncGenerator<ProviderEvent> {
        if (req.signal.aborted) {
            yield { type: "done", finishReason: "cancelled" };
            return;
        }

        let body: AnthropicRequestBody;
        try {
            body = buildAnthropicMessagesRequest(req, { defaultMaxTokens: this.config.defaultMaxTokens });
        } catch (error) {
            yield requestErrorEvent(error);
            return;
        }

        let fetchImpl: NonNullable<ProviderHttpConfig["fetch"]>;
        try {
            fetchImpl = this.getFetch();
        } catch (error) {
            yield requestErrorEvent(error);
            return;
        }

        const connected = await connectStream(
            "Anthropic 服务",
            joinUrl(this.config.baseUrl, "/messages"),
            {
                method: "POST",
                headers: this.headers(),
                body: JSON.stringify(body),
            },
            {
                signal: req.signal,
                fetch: fetchImpl,
                ...(this.config.timeoutMs !== undefined ? { timeoutMs: this.config.timeoutMs } : {}),
                ...(this.config.retry ? { retry: this.config.retry } : {}),
                secret: this.secrets(),
            },
        );

        if (!connected.ok) {
            yield connected.event;
            return;
        }

        const { body: responseBody, linked } = connected;
        try {
            const toolCalls = new Map<number, PendingToolCall>();
            const emittedToolCalls = new Set<number>();
            let inputTokens: number | undefined;
            let outputTokens: number | undefined;
            let finishReason: FinishReason = "stop";
            let sawStopReason = false;
            let usageEmitted = false;

            const finalizeToolCall = (index: number): ProviderEvent | null => {
                if (emittedToolCalls.has(index)) {
                    return null;
                }
                const call = toolCalls.get(index);
                if (!call) {
                    return null;
                }
                emittedToolCalls.add(index);
                if (!call.name) {
                    return {
                        type: "error",
                        code: "E_TOOL_ARGS",
                        message: "模型返回的工具调用缺少名称，无法执行。",
                        retryable: true,
                    };
                }
                const normalized = normalizeToolArguments(call.argumentsJson);
                if (!normalized.ok) {
                    return {
                        type: "error",
                        code: "E_TOOL_ARGS",
                        message: `${normalized.message}（工具 ${call.name}）。`,
                        retryable: true,
                    };
                }
                return {
                    type: "tool-call",
                    id: call.id,
                    name: call.name,
                    argumentsJson: normalized.value,
                };
            };

            try {
                for await (const sse of parseSse(readResponseBody(responseBody))) {
                    if (req.signal.aborted) {
                        yield { type: "done", finishReason: "cancelled" };
                        return;
                    }

                    let parsed: unknown;
                    try {
                        parsed = JSON.parse(sse.data);
                    } catch {
                        yield {
                            type: "error",
                            code: "E_INTERNAL",
                            message: "流事件不是合法 JSON，已停止本次调用。",
                            retryable: true,
                        };
                        return;
                    }

                    const event = parsed as AnthropicStreamEvent;
                    const type = event.type ?? sse.event;

                    if (type === "error") {
                        yield anthropicStreamError(event.error, this.secrets());
                        return;
                    }

                    if (type === "message_start") {
                        inputTokens = pickNumber(event.message?.usage?.input_tokens, inputTokens);
                        continue;
                    }

                    if (type === "content_block_start") {
                        const block = event.content_block;
                        if (block?.type === "tool_use" && typeof event.index === "number") {
                            toolCalls.set(event.index, {
                                id: block.id ?? `toolu_${event.index}`,
                                name: block.name ?? "",
                                argumentsJson: "",
                            });
                        } else if (block?.type === "text" && block.text) {
                            yield { type: "text-delta", text: block.text };
                        }
                        continue;
                    }

                    if (type === "content_block_delta") {
                        const delta = event.delta;
                        if (!delta) {
                            continue;
                        }
                        if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
                            yield { type: "text-delta", text: delta.text };
                        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
                            yield { type: "reasoning-delta", text: delta.thinking };
                        } else if (delta.type === "input_json_delta" && typeof event.index === "number") {
                            const current = toolCalls.get(event.index);
                            if (current) {
                                current.argumentsJson += delta.partial_json ?? "";
                            }
                        }
                        continue;
                    }

                    if (type === "content_block_stop" && typeof event.index === "number") {
                        const finalized = finalizeToolCall(event.index);
                        if (finalized) {
                            if (finalized.type === "error") {
                                yield finalized;
                                return;
                            }
                            yield finalized;
                        }
                        continue;
                    }

                    if (type === "message_delta") {
                        const reason = event.delta?.stop_reason;
                        if (reason) {
                            finishReason = mapAnthropicStopReason(reason);
                            sawStopReason = true;
                        }
                        inputTokens = pickNumber(event.usage?.input_tokens, inputTokens);
                        outputTokens = pickNumber(event.usage?.output_tokens, outputTokens);
                        continue;
                    }

                    if (type === "message_stop") {
                        for (const index of toolCalls.keys()) {
                            if (!emittedToolCalls.has(index)) {
                                const finalized = finalizeToolCall(index);
                                if (finalized) {
                                    if (finalized.type === "error") {
                                        yield finalized;
                                        return;
                                    }
                                    yield finalized;
                                }
                            }
                        }
                        if (!usageEmitted && (inputTokens !== undefined || outputTokens !== undefined)) {
                            usageEmitted = true;
                            yield {
                                type: "usage",
                                inputTokens: inputTokens ?? 0,
                                outputTokens: outputTokens ?? 0,
                            };
                        }
                        if (!sawStopReason && toolCalls.size > 0) {
                            finishReason = "tool_calls";
                        }
                        if (finishReason === "tool_calls" && toolCalls.size === 0) {
                            finishReason = "stop";
                        }
                        yield { type: "done", finishReason };
                        return;
                    }
                }
            } catch (error) {
                if (req.signal.aborted) {
                    yield { type: "done", finishReason: "cancelled" };
                } else if (linked.timedOut()) {
                    yield networkErrorEvent("Anthropic 服务", new Error("请求超时"), true, this.secrets());
                } else {
                    yield networkErrorEvent("Anthropic 服务", error, true, this.secrets());
                }
                return;
            }

            if (req.signal.aborted) {
                yield { type: "done", finishReason: "cancelled" };
                return;
            }

            for (const index of toolCalls.keys()) {
                if (!emittedToolCalls.has(index)) {
                    const finalized = finalizeToolCall(index);
                    if (finalized) {
                        if (finalized.type === "error") {
                            yield finalized;
                            return;
                        }
                        yield finalized;
                    }
                }
            }
            if (!usageEmitted && (inputTokens !== undefined || outputTokens !== undefined)) {
                usageEmitted = true;
                yield {
                    type: "usage",
                    inputTokens: inputTokens ?? 0,
                    outputTokens: outputTokens ?? 0,
                };
            }
            if (!sawStopReason && toolCalls.size > 0) {
                finishReason = "tool_calls";
            }
            if (finishReason === "tool_calls" && toolCalls.size === 0) {
                finishReason = "stop";
            }
            yield { type: "done", finishReason };
        } finally {
            linked.abort();
            linked.dispose();
        }
    }

    private getFetch(): NonNullable<ProviderHttpConfig["fetch"]> {
        if (!this.fetchImpl) {
            try {
                this.fetchImpl = createProviderFetch({
                    ...(this.config.fetch ? { fetch: this.config.fetch } : {}),
                    ...(this.config.proxyUrl ? { proxyUrl: this.config.proxyUrl } : {}),
                    ...(this.config.customCa ? { customCa: this.config.customCa } : {}),
                });
            } catch (error) {
                throw new ProviderRequestError(
                    "E_CONFIG",
                    `Anthropic 服务代理/CA 配置无效：${error instanceof Error ? error.message : "未知错误"}`,
                );
            }
        }
        return this.fetchImpl;
    }

    private secrets(): string[] {
        return transportSecrets(this.config.apiKey, this.config.proxyUrl);
    }

    private headers(): Record<string, string> {
        return {
            "content-type": "application/json",
            accept: "text/event-stream",
            "x-api-key": this.config.apiKey,
            "anthropic-version": this.config.apiVersion ?? "2023-06-01",
            ...this.config.extraHeaders,
        };
    }
}

export function createAnthropicProvider(config: AnthropicConfig): Provider {
    return new AnthropicProvider(config);
}

export function mapAnthropicStopReason(reason: string | null | undefined): FinishReason {
    switch (reason) {
        case "tool_use":
            return "tool_calls";
        case "max_tokens":
            return "length";
        // end_turn / stop_sequence / pause_turn 及未知原因都按正常停止处理。
        default:
            return "stop";
    }
}

function anthropicStreamError(error: AnthropicStreamEvent["error"], secret?: RedactTarget): ProviderEvent {
    const type = error?.type ?? "";
    const message = redactSecrets(error?.message ?? "Anthropic 在流中返回错误。", secret);
    const text = `${type} ${message}`.toLowerCase();
    if (text.includes("prompt is too long") || text.includes("too many tokens") || text.includes("context")) {
        return { type: "error", code: "E_CONTEXT", message, retryable: false };
    }
    if (text.includes("quota") || text.includes("billing") || text.includes("credit")) {
        return { type: "error", code: "E_AUTH", message, retryable: false };
    }
    if (text.includes("model") && (text.includes("not found") || text.includes("does not exist"))) {
        return { type: "error", code: "E_CONFIG", message, retryable: false };
    }
    switch (type) {
        case "authentication_error":
        case "permission_error":
            return { type: "error", code: "E_AUTH", message, retryable: false };
        case "not_found_error":
            return { type: "error", code: "E_CONFIG", message, retryable: false };
        case "rate_limit_error":
        case "overloaded_error":
            return { type: "error", code: "E_RATE_LIMIT", message, retryable: true };
        case "request_too_large":
            return { type: "error", code: "E_CONTEXT", message, retryable: false };
        case "invalid_request_error":
            return { type: "error", code: "E_USAGE", message, retryable: false };
        case "api_error":
            return { type: "error", code: "E_INTERNAL", message, retryable: true };
        default:
            return { type: "error", code: "E_INTERNAL", message, retryable: false };
    }
}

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
    type ChatMessage,
    type ChatRequest,
    type FinishReason,
    type ModelInfo,
    type Provider,
    type ProviderCapabilities,
    type ProviderEvent,
    type ProviderHttpConfig,
    ProviderRequestError,
    type ReasoningEffort,
    type Role,
    type ToolSchema,
} from "./types";

export interface OpenAICompatibleConfig extends ProviderHttpConfig {
    id?: string;
    /** 是否发送 stream_options.include_usage；个别兼容服务不识别该字段时可关闭。 */
    streamUsage?: boolean;
    capabilities?: Partial<ProviderCapabilities>;
}

interface OpenAIMessagePayload {
    role: Role;
    content: string | null;
    tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
    }>;
    tool_call_id?: string;
}

interface OpenAIRequestBody {
    model: string;
    messages: OpenAIMessagePayload[];
    stream: true;
    stream_options?: { include_usage: boolean };
    tools?: Array<{
        type: "function";
        function: { name: string; description: string; parameters: Record<string, unknown> };
    }>;
    temperature?: number;
    max_tokens?: number;
    reasoning_effort?: ReasoningEffort;
    response_format?: { type: "json_object" };
}

interface OpenAIToolCallDelta {
    index?: number;
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
}

interface OpenAIChoice {
    index?: number;
    delta?: {
        content?: string | null;
        reasoning_content?: string | null;
        reasoning?: string | null;
        tool_calls?: OpenAIToolCallDelta[];
    };
    finish_reason?: string | null;
}

interface OpenAIUsage {
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
}

interface OpenAIChunk {
    choices?: OpenAIChoice[];
    usage?: OpenAIUsage | null;
    error?: { message?: string; type?: string; code?: string };
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: true,
    streamingToolArguments: true,
    reasoning: true,
    usage: true,
};

export function buildOpenAICompatibleRequest(
    req: ChatRequest,
    options: { streamUsage?: boolean } = {},
): OpenAIRequestBody {
    const body: OpenAIRequestBody = {
        model: req.model,
        messages: req.messages.map(toOpenAIMessage),
        stream: true,
    };

    if (options.streamUsage !== false) {
        body.stream_options = { include_usage: true };
    }
    if (req.tools && req.tools.length > 0) {
        body.tools = req.tools.map(toOpenAITool);
    }
    if (req.temperature !== undefined) {
        body.temperature = req.temperature;
    }
    if (req.maxOutputTokens !== undefined) {
        body.max_tokens = req.maxOutputTokens;
    }
    if (req.reasoningEffort !== undefined) {
        body.reasoning_effort = req.reasoningEffort;
    }
    if (req.responseFormat === "json") {
        body.response_format = { type: "json_object" };
    }

    return body;
}

function toOpenAIMessage(message: ChatMessage): OpenAIMessagePayload {
    if (message.role === "tool") {
        if (!message.toolCallId) {
            throw new ProviderRequestError("E_TOOL_ARGS", "工具消息缺少 toolCallId，无法构造 OpenAI 请求。");
        }
        return {
            role: "tool",
            content: message.content,
            tool_call_id: message.toolCallId,
        };
    }

    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
        return {
            role: "assistant",
            content: message.content.length > 0 ? message.content : null,
            tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
            })),
        };
    }

    return { role: message.role, content: message.content };
}

function toOpenAITool(tool: ToolSchema): NonNullable<OpenAIRequestBody["tools"]>[number] {
    return {
        type: "function",
        function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
        },
    };
}

/**
 * OpenAI 兼容 chat.completions 流式适配。
 *
 * 事件顺序：文本/推理增量 → tool-call（收到 finish_reason 或流结束时聚合）→ usage → done。
 * 工具参数非法时只返回一个 E_TOOL_ARGS error，不发出 done，交由 Agent 重试一次。
 */
export class OpenAICompatibleProvider implements Provider {
    readonly id: string;
    readonly capabilities: ProviderCapabilities;

    private readonly config: OpenAICompatibleConfig;
    private fetchImpl: NonNullable<ProviderHttpConfig["fetch"]> | null = null;

    constructor(config: OpenAICompatibleConfig) {
        this.config = config;
        this.id = config.id ?? "openai-compatible";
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
                    return { id, name: asString(record?.name) ?? id };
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

        let body: OpenAIRequestBody;
        try {
            body = buildOpenAICompatibleRequest(req, { streamUsage: this.config.streamUsage });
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
            "OpenAI 兼容服务",
            joinUrl(this.config.baseUrl, "/chat/completions"),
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
            const toolCalls = new Map<number, { id: string; name: string; argumentsJson: string }>();
            let finishReason: FinishReason = "stop";
            let sawFinishReason = false;
            let usageEmitted = false;
            let toolCallsEmitted = false;

            const finalizeToolCalls = (): { events: ProviderEvent[] } | { error: ProviderEvent } => {
                if (toolCallsEmitted) {
                    return { events: [] };
                }
                toolCallsEmitted = true;

                const events: ProviderEvent[] = [];
                const ordered = [...toolCalls.entries()].sort(([left], [right]) => left - right);
                for (const [index, call] of ordered) {
                    if (!call.name) {
                        return {
                            error: {
                                type: "error",
                                code: "E_TOOL_ARGS",
                                message: "模型返回的工具调用缺少名称，无法执行。",
                                retryable: true,
                            },
                        };
                    }
                    const normalized = normalizeToolArguments(call.argumentsJson);
                    if (!normalized.ok) {
                        return {
                            error: {
                                type: "error",
                                code: "E_TOOL_ARGS",
                                message: `${normalized.message}（工具 ${call.name}）。`,
                                retryable: true,
                            },
                        };
                    }
                    events.push({
                        type: "tool-call",
                        id: call.id || `tool_call_${index}`,
                        name: call.name,
                        argumentsJson: normalized.value,
                    });
                }
                return { events };
            };

            try {
                for await (const sse of parseSse(readResponseBody(responseBody))) {
                    if (req.signal.aborted) {
                        yield { type: "done", finishReason: "cancelled" };
                        return;
                    }
                    if (sse.data.trim() === "[DONE]") {
                        break;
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

                    const chunk = parsed as OpenAIChunk;
                    if (chunk.error) {
                        yield openAIStreamError(chunk.error, this.secrets());
                        return;
                    }

                    const choice = chunk.choices?.[0];
                    if (choice?.delta) {
                        const reasoning = choice.delta.reasoning_content ?? choice.delta.reasoning;
                        if (typeof reasoning === "string" && reasoning.length > 0) {
                            yield { type: "reasoning-delta", text: reasoning };
                        }
                        if (typeof choice.delta.content === "string" && choice.delta.content.length > 0) {
                            yield { type: "text-delta", text: choice.delta.content };
                        }
                        for (const delta of choice.delta.tool_calls ?? []) {
                            const index = delta.index ?? 0;
                            const current = toolCalls.get(index) ?? { id: "", name: "", argumentsJson: "" };
                            if (delta.id && !current.id) {
                                current.id = delta.id;
                            }
                            if (delta.function?.name) {
                                current.name += delta.function.name;
                            }
                            if (delta.function?.arguments) {
                                current.argumentsJson += delta.function.arguments;
                            }
                            toolCalls.set(index, current);
                        }
                    }

                    if (chunk.usage && !usageEmitted) {
                        const inputTokens = pickNumber(chunk.usage.prompt_tokens, chunk.usage.input_tokens);
                        const outputTokens = pickNumber(chunk.usage.completion_tokens, chunk.usage.output_tokens);
                        if (inputTokens !== undefined || outputTokens !== undefined) {
                            usageEmitted = true;
                            yield {
                                type: "usage",
                                inputTokens: inputTokens ?? 0,
                                outputTokens: outputTokens ?? 0,
                            };
                        }
                    }

                    if (choice?.finish_reason) {
                        finishReason = mapOpenAIFinishReason(choice.finish_reason);
                        sawFinishReason = true;
                        if (!toolCallsEmitted) {
                            const finalized = finalizeToolCalls();
                            if ("error" in finalized) {
                                yield finalized.error;
                                return;
                            }
                            for (const event of finalized.events) {
                                yield event;
                            }
                        }
                    }
                }
            } catch (error) {
                if (req.signal.aborted) {
                    yield { type: "done", finishReason: "cancelled" };
                } else if (linked.timedOut()) {
                    yield networkErrorEvent("OpenAI 兼容服务", new Error("请求超时"), true, this.secrets());
                } else {
                    yield networkErrorEvent("OpenAI 兼容服务", error, true, this.secrets());
                }
                return;
            }

            if (req.signal.aborted) {
                yield { type: "done", finishReason: "cancelled" };
                return;
            }

            if (!toolCallsEmitted) {
                const finalized = finalizeToolCalls();
                if ("error" in finalized) {
                    yield finalized.error;
                    return;
                }
                for (const event of finalized.events) {
                    yield event;
                }
            }

            if (!sawFinishReason && toolCalls.size > 0) {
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
                    `OpenAI 兼容服务代理/CA 配置无效：${error instanceof Error ? error.message : "未知错误"}`,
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
            authorization: `Bearer ${this.config.apiKey}`,
            ...this.config.extraHeaders,
        };
    }
}

export function createOpenAICompatibleProvider(config: OpenAICompatibleConfig): Provider {
    return new OpenAICompatibleProvider(config);
}

export function mapOpenAIFinishReason(reason: string | null | undefined): FinishReason {
    switch (reason) {
        case "tool_calls":
        case "function_call":
            return "tool_calls";
        case "length":
            return "length";
        // ProviderEvent 不区分内容过滤；content_filter 等未知原因按正常停止处理，避免误判为可重试错误。
        default:
            return "stop";
    }
}

function openAIStreamError(error: NonNullable<OpenAIChunk["error"]>, secret?: RedactTarget): ProviderEvent {
    const type = error.type ?? error.code ?? "";
    const message = redactSecrets(asString(error.message) ?? "服务在流中返回错误。", secret);
    const text = `${type} ${message}`.toLowerCase();
    if (text.includes("context") || text.includes("too many tokens") || text.includes("too long")) {
        return { type: "error", code: "E_CONTEXT", message, retryable: false };
    }
    if (text.includes("insufficient_quota") || text.includes("quota") || text.includes("billing")) {
        return { type: "error", code: "E_AUTH", message, retryable: false };
    }
    if (type.includes("auth") || type.includes("permission")) {
        return { type: "error", code: "E_AUTH", message, retryable: false };
    }
    if (type.includes("rate_limit")) {
        return { type: "error", code: "E_RATE_LIMIT", message, retryable: true };
    }
    if (type.includes("invalid") || type.includes("bad_request")) {
        return { type: "error", code: "E_USAGE", message, retryable: false };
    }
    if (type.includes("server") || type.includes("overloaded")) {
        return { type: "error", code: "E_INTERNAL", message, retryable: true };
    }
    return { type: "error", code: "E_INTERNAL", message, retryable: false };
}

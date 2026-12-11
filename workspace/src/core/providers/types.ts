/**
 * Provider 统一契约（03 §11.1）。
 *
 * 适配器负责把厂商 SSE 转换为 ProviderEvent；调用方只消费该联合类型。
 * 流必须以一个 `done` 或一个 `error` 结束，且二者互斥。
 */

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolSchema {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export interface ChatMessage {
    role: Role;
    content: string;
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    toolCallId?: string;
}

export interface ChatRequest {
    model: string;
    messages: ChatMessage[];
    tools?: ToolSchema[];
    temperature?: number;
    maxOutputTokens?: number;
    /** OpenAI 兼容服务的 `reasoning_effort`；未设置时不发送该字段。 */
    reasoningEffort?: ReasoningEffort;
    /** 结构化输出：`json` 时要求模型只返回 JSON（协议支持度由适配器消化）。 */
    responseFormat?: ResponseFormat;
    signal: AbortSignal;
}

export type ReasoningEffort = "minimal" | "low" | "medium" | "high" | "max";

export type ResponseFormat = "text" | "json";

/** 429/5xx/网络错误的重试策略；默认 3 次，退避 1s/2s/4s + 抖动。 */
export interface RetryPolicy {
    /** 首次失败后的最大重试次数；默认 3。 */
    maxRetries?: number;
    /** 第一次退避时长；默认 1000ms。 */
    initialDelayMs?: number;
    /** 单次退避上限；默认 4000ms。 */
    maxDelayMs?: number;
    /** 抖动比例 0–1；默认 0.2。 */
    jitter?: number;
    /** 测试用随机源；默认 Math.random。 */
    random?: () => number;
}

export type FinishReason = "stop" | "tool_calls" | "length" | "cancelled";

/**
 * 错误码取自 03 §16.1 AppError 的 Provider 相关子集。
 * T0-04 只做基础映射；完整分类、退避与用户修复动作在 M2 补齐。
 */
export type ProviderErrorCode =
    | "E_AUTH"
    | "E_RATE_LIMIT"
    | "E_NETWORK"
    | "E_USAGE"
    | "E_CONTEXT"
    | "E_TOOL_ARGS"
    | "E_CONFIG"
    | "E_CANCELLED"
    | "E_INTERNAL";

export type ProviderEvent =
    | { type: "text-delta"; text: string }
    | { type: "reasoning-delta"; text: string }
    | { type: "tool-call"; id: string; name: string; argumentsJson: string }
    | { type: "usage"; inputTokens: number; outputTokens: number }
    | { type: "done"; finishReason: FinishReason }
    | { type: "error"; code: ProviderErrorCode; message: string; retryable: boolean };

export interface ModelInfo {
    id: string;
    name: string;
}

export interface ProviderCapabilities {
    readonly streaming: boolean;
    readonly toolCalls: boolean;
    readonly parallelToolCalls: boolean;
    readonly streamingToolArguments: boolean;
    readonly reasoning: boolean;
    readonly usage: boolean;
}

export interface Provider {
    readonly id: string;
    readonly capabilities: ProviderCapabilities;
    listModels(): Promise<ModelInfo[]>;
    stream(req: ChatRequest): AsyncIterable<ProviderEvent>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ProviderHttpConfig {
    /** 含版本前缀的 Base URL，例如 https://api.deepseek.com/v1。 */
    baseUrl: string;
    apiKey: string;
    fetch?: FetchLike;
    timeoutMs?: number;
    /** HTTP(S) 代理；支持 URL 内嵌认证，错误信息会脱敏密码。 */
    proxyUrl?: string;
    /** PEM 编码的自定义 CA；由配置层从 `customCaFile` 读取后传入。 */
    customCa?: string;
    retry?: RetryPolicy;
    extraHeaders?: Record<string, string>;
}

/** 请求构造阶段的协议错误，由适配器转换为 `error` 事件。 */
export class ProviderRequestError extends Error {
    readonly code: ProviderErrorCode;
    readonly retryable: boolean;

    constructor(code: ProviderErrorCode, message: string, retryable = false) {
        super(message);
        this.name = "ProviderRequestError";
        this.code = code;
        this.retryable = retryable;
    }
}

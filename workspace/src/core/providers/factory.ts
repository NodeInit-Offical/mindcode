import { readFileSync } from "node:fs";
import type { AppConfig, ModelSettings } from "../config/schema";
import type { ResolvedProviderSecret } from "../config/secrets";
import { createAnthropicProvider } from "./anthropic";
import { createOpenAICompatibleProvider } from "./openai-compatible";
import type { ChatMessage, ChatRequest, FetchLike, Provider, ReasoningEffort, RetryPolicy, ToolSchema } from "./types";

export class ProviderConfigError extends Error {
    readonly code = "E_CONFIG" as const;

    constructor(message: string) {
        super(message);
        this.name = "ProviderConfigError";
    }
}

export interface ProviderFactoryOptions {
    fetch?: FetchLike;
    timeoutMs?: number;
    retry?: RetryPolicy;
}

/**
 * 从已解析的配置与密钥创建 Provider。
 * 配置缺失、Provider 禁用、Base URL 缺失或 Key 未配置时抛出 ProviderConfigError。
 */
export function createProviderFromConfig(
    config: AppConfig,
    secrets: Record<string, ResolvedProviderSecret>,
    providerId: string = config.defaultProvider,
    options: ProviderFactoryOptions = {},
): Provider {
    const provider = config.providers[providerId];
    if (!provider) {
        throw new ProviderConfigError(`Provider ${providerId} 不在配置中。`);
    }
    if (!provider.enabled) {
        throw new ProviderConfigError(`Provider ${providerId} 已禁用。`);
    }
    if (!provider.baseUrl) {
        throw new ProviderConfigError(`Provider ${providerId} 缺少 Base URL。`);
    }

    const apiKey = secrets[providerId]?.value?.trim();
    if (!apiKey) {
        throw new ProviderConfigError(`Provider ${providerId} 未配置 API Key，请设置环境变量或安全存储。`);
    }

    const timeoutMs = provider.timeoutMs ?? options.timeoutMs;
    const customCa = provider.customCaFile ? readCustomCa(provider.customCaFile) : undefined;
    const common = {
        id: providerId,
        baseUrl: provider.baseUrl,
        apiKey,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(provider.proxyUrl ? { proxyUrl: provider.proxyUrl } : {}),
        ...(customCa ? { customCa } : {}),
        ...(options.retry ? { retry: options.retry } : {}),
    };

    if (provider.type === "anthropic") {
        return createAnthropicProvider(common);
    }
    return createOpenAICompatibleProvider(common);
}

/** 自定义 CA 只读取一次并交给 dispatcher，不进入公开配置或日志。 */
function readCustomCa(path: string): string {
    try {
        return readFileSync(path, "utf8");
    } catch (error) {
        throw new ProviderConfigError(`自定义 CA 文件不可读：${error instanceof Error ? error.message : "未知错误"}`);
    }
}

export function getModelSettings(config: AppConfig, providerId: string, model: string): ModelSettings | undefined {
    return config.providers[providerId]?.modelSettings?.[model];
}

export interface ChatRequestOverrides {
    tools?: ToolSchema[];
    temperature?: number;
    maxOutputTokens?: number;
    reasoningEffort?: ReasoningEffort;
    responseFormat?: "text" | "json";
}

/**
 * 构造 ChatRequest，并把模型元数据中的请求默认值应用到本次调用。
 * 显式覆盖优先于配置默认值；未配置的字段不写入请求体。
 */
export function createChatRequest(
    config: AppConfig,
    providerId: string,
    model: string,
    messages: ChatMessage[],
    signal: AbortSignal,
    overrides: ChatRequestOverrides = {},
): ChatRequest {
    const settings = getModelSettings(config, providerId, model);
    const maxOutputTokens = overrides.maxOutputTokens ?? settings?.maxOutputTokens;
    const reasoningEffort = overrides.reasoningEffort ?? settings?.reasoningEffort;

    return {
        model,
        messages,
        signal,
        ...(overrides.tools ? { tools: overrides.tools } : {}),
        ...(overrides.temperature !== undefined ? { temperature: overrides.temperature } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(overrides.responseFormat !== undefined ? { responseFormat: overrides.responseFormat } : {}),
    };
}

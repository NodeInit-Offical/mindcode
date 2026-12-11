import type { LoadedConfig, SecretCipher } from "../../core/config";
import { resolveConfigPaths } from "../../core/config/paths";
import { loadConfig } from "../../core/config/store";
import { updateGlobalConfig } from "../../core/config/update";
import { buildModelCatalog } from "../../core/models/catalog";
import { ProviderConfigError, createChatRequest, createProviderFromConfig } from "../../core/providers/factory";
import type { ChatMessage, FetchLike, ProviderEvent, ToolSchema } from "../../core/providers/types";
import type { ConfigSnapshot, ConfigUpdateRequest, ProviderTestRequest, ProviderTestResult } from "../../shared/ipc";

export interface ConfigBridgeOptions {
    home: string;
    env?: NodeJS.ProcessEnv;
    cipher?: SecretCipher;
    fetch?: FetchLike;
    timeoutMs?: number;
}

const TEST_TIMEOUT_MS = 30_000;
const TEST_MAX_OUTPUT_TOKENS = 128;

/**
 * 主进程配置服务：懒加载全局配置与密钥，向渲染进程只暴露公开视图。
 * Provider 测试走真实适配器与密钥，但不会把密钥或模型原文写回界面。
 */
export class ConfigBridge {
    private readonly options: ConfigBridgeOptions;
    private loaded: LoadedConfig | null = null;

    constructor(options: ConfigBridgeOptions) {
        this.options = options;
    }

    reload(): void {
        this.loaded = null;
    }

    getSnapshot(): ConfigSnapshot {
        const loaded = this.ensureLoaded();
        return {
            config: loaded.publicConfig,
            models: buildModelCatalog(loaded.config),
            status: loaded.status,
            readOnly: loaded.readOnly,
            warnings: loaded.warnings.map((warning) => ({
                code: warning.code,
                message: warning.message,
                ...(warning.path ? { path: warning.path } : {}),
            })),
        };
    }

    /** 保存设置页修改并返回新的公开快照；密钥只写入安全存储。 */
    update(request: ConfigUpdateRequest): ConfigSnapshot {
        updateGlobalConfig(resolveConfigPaths(this.options.home), request, {
            ...(this.options.cipher ? { cipher: this.options.cipher } : {}),
        });
        this.loaded = null;
        return this.getSnapshot();
    }

    /**
     * 使用主进程内的真实配置与密钥发起流式对话。
     * 只返回 ProviderEvent，不把密钥、请求头或原始 HTTP 错误暴露给渲染进程。
     */
    async *streamChat(request: {
        providerId: string;
        modelId: string;
        messages: ChatMessage[];
        tools?: ToolSchema[];
        responseFormat?: "text" | "json";
        signal: AbortSignal;
    }): AsyncGenerator<ProviderEvent> {
        const loaded = this.ensureLoaded();
        const provider = createProviderFromConfig(loaded.config, loaded.secrets, request.providerId, {
            ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
            ...(this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
        });
        const chatRequest = createChatRequest(
            loaded.config,
            request.providerId,
            request.modelId,
            request.messages,
            request.signal,
            {
                ...(request.tools ? { tools: request.tools } : {}),
                ...(request.responseFormat ? { responseFormat: request.responseFormat } : {}),
            },
        );
        yield* provider.stream(chatRequest);
    }

    async testProvider(request: ProviderTestRequest): Promise<ProviderTestResult> {
        const started = Date.now();
        const loaded = this.ensureLoaded();
        const providerId = request.providerId;
        const providerConfig = loaded.config.providers[providerId];
        const model =
            request.model ??
            (providerId === loaded.config.defaultProvider ? loaded.config.defaultModel : providerConfig?.models[0]);

        if (!providerConfig) {
            return failure(started, providerId, request.model ?? "", "E_CONFIG", `Provider ${providerId} 不在配置中。`);
        }
        if (!model) {
            return failure(started, providerId, "", "E_CONFIG", `Provider ${providerId} 没有可用模型。`);
        }

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, this.options.timeoutMs ?? TEST_TIMEOUT_MS);

        try {
            const provider = createProviderFromConfig(loaded.config, loaded.secrets, providerId, {
                ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
                timeoutMs: this.options.timeoutMs ?? TEST_TIMEOUT_MS,
            });
            const chatRequest = createChatRequest(
                loaded.config,
                providerId,
                model,
                [{ role: "user", content: "只回复 OK" }],
                controller.signal,
                { maxOutputTokens: TEST_MAX_OUTPUT_TOKENS },
            );

            let sawDone = false;
            let outputChars = 0;
            for await (const event of provider.stream(chatRequest)) {
                if (event.type === "error") {
                    return failure(started, providerId, model, event.code, event.message);
                }
                if (event.type === "text-delta" || event.type === "reasoning-delta") {
                    outputChars += event.text.length;
                }
                if (event.type === "done") {
                    sawDone = true;
                    break;
                }
            }

            if (timedOut) {
                return failure(started, providerId, model, "E_NETWORK", "连接测试超时，请检查网络或代理。");
            }
            if (!sawDone) {
                return failure(started, providerId, model, "E_INTERNAL", "连接测试未收到完成事件。");
            }
            return {
                ok: true,
                providerId,
                model,
                latencyMs: Date.now() - started,
                message: outputChars > 0 ? "连接正常，模型已返回流式内容。" : "连接正常。",
                outputChars,
            };
        } catch (error) {
            if (timedOut) {
                return failure(started, providerId, model, "E_NETWORK", "连接测试超时，请检查网络或代理。");
            }
            if (error instanceof ProviderConfigError) {
                return failure(started, providerId, model, error.code, error.message);
            }
            const message = error instanceof Error ? error.message : "连接测试失败。";
            return failure(started, providerId, model, "E_INTERNAL", message);
        } finally {
            clearTimeout(timer);
        }
    }

    /** 导出脱敏使用的真实密钥；只留在主进程，不返回渲染进程。 */
    knownSecrets(): string[] {
        const loaded = this.ensureLoaded();
        return Object.values(loaded.secrets)
            .map((secret) => secret.value?.trim() ?? "")
            .filter((value) => value.length >= 8);
    }

    private ensureLoaded(): LoadedConfig {
        if (!this.loaded) {
            this.loaded = loadConfig({
                home: this.options.home,
                ...(this.options.env ? { env: this.options.env } : {}),
                ...(this.options.cipher ? { cipher: this.options.cipher } : {}),
            });
        }
        return this.loaded;
    }
}

function failure(
    started: number,
    providerId: string,
    model: string,
    code: string,
    message: string,
): ProviderTestResult {
    return {
        ok: false,
        providerId,
        model,
        latencyMs: Date.now() - started,
        code,
        message,
    };
}

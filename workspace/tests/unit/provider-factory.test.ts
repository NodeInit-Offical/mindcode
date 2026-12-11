import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/core/config";
import type { ResolvedProviderSecret } from "../../src/core/config/secrets";
import {
    ProviderConfigError,
    createChatRequest,
    createProviderFromConfig,
    getModelSettings,
} from "../../src/core/providers/factory";
import type { FetchLike } from "../../src/core/providers/types";

function createConfig() {
    return resolveConfig({
        global: {
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://token.example.com/v1",
                    models: ["deepseek-v4-flash"],
                    apiKeyEnv: "HEDU_API_KEY",
                    modelSettings: {
                        "deepseek-v4-flash": {
                            contextWindow: 1_000_000,
                            reasoningEffort: "max",
                            modalities: { input: ["text", "image"], output: ["text"] },
                        },
                    },
                },
            },
        },
    }).config;
}

function secret(value = "sk-test-secret"): Record<string, ResolvedProviderSecret> {
    return {
        hedu: {
            providerId: "hedu",
            value,
            masked: "sk-****cret",
            source: "env",
        },
    };
}

describe("Provider 工厂", () => {
    it("用配置与密钥创建 OpenAI 兼容 Provider 并请求模型列表", async () => {
        let requested = "";
        let authorization = "";
        const fetchImpl: FetchLike = async (input, init) => {
            requested = input;
            authorization = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
            return new Response(JSON.stringify({ data: [{ id: "deepseek-v4-flash" }] }), { status: 200 });
        };

        const provider = createProviderFromConfig(createConfig(), secret(), "hedu", { fetch: fetchImpl });
        const models = await provider.listModels();

        expect(provider.id).toBe("hedu");
        expect(models).toEqual([{ id: "deepseek-v4-flash", name: "deepseek-v4-flash" }]);
        expect(requested).toBe("https://token.example.com/v1/models");
        expect(authorization).toBe("Bearer sk-test-secret");
    });

    it("配置缺失、禁用或缺少密钥时拒绝创建", () => {
        const config = createConfig();
        expect(() => createProviderFromConfig(config, secret(), "missing")).toThrow(ProviderConfigError);
        expect(() => createProviderFromConfig(config, {}, "hedu")).toThrow(/未配置 API Key/);

        const disabled = structuredClone(config);
        disabled.providers.hedu.enabled = false;
        expect(() => createProviderFromConfig(disabled, secret(), "hedu")).toThrow(/已禁用/);
    });

    it("Provider 网络字段通过校验，并在 CA 文件不可读时拒绝创建", () => {
        const resolved = resolveConfig({
            global: {
                defaultProvider: "hedu",
                defaultModel: "deepseek-v4-flash",
                providers: {
                    hedu: {
                        type: "openai-compatible",
                        baseUrl: "https://token.example.com/v1",
                        models: ["deepseek-v4-flash"],
                        timeoutMs: 30_000,
                        proxyUrl: "http://127.0.0.1:7890",
                        customCaFile: "Z:/definitely-missing/ca.pem",
                        apiKeyEnv: "HEDU_API_KEY",
                    },
                },
            },
        });

        expect(resolved.valid).toBe(true);
        expect(resolved.config.providers.hedu.timeoutMs).toBe(30_000);
        expect(resolved.config.providers.hedu.proxyUrl).toBe("http://127.0.0.1:7890");
        expect(() =>
            createProviderFromConfig(resolved.config, secret(), "hedu", { fetch: async () => new Response() }),
        ).toThrow(/自定义 CA 文件不可读/);
    });

    it("拒绝非 HTTP(S) 代理地址", () => {
        const resolved = resolveConfig({
            global: {
                providers: {
                    hedu: {
                        type: "openai-compatible",
                        baseUrl: "https://token.example.com/v1",
                        models: ["deepseek-v4-flash"],
                        proxyUrl: "socks5://127.0.0.1:7890",
                    },
                },
            },
        });

        expect(resolved.valid).toBe(false);
    });

    it("构造 ChatRequest 时应用模型元数据并使用显式覆盖", () => {
        const config = createConfig();
        const signal = new AbortController().signal;

        const request = createChatRequest(config, "hedu", "deepseek-v4-flash", [], signal);
        expect(request.model).toBe("deepseek-v4-flash");
        expect(request.reasoningEffort).toBe("max");
        expect(request.maxOutputTokens).toBeUndefined();

        const overridden = createChatRequest(config, "hedu", "deepseek-v4-flash", [], signal, {
            reasoningEffort: "low",
            maxOutputTokens: 32,
            responseFormat: "json",
        });
        expect(overridden.reasoningEffort).toBe("low");
        expect(overridden.maxOutputTokens).toBe(32);
        expect(overridden.responseFormat).toBe("json");

        expect(getModelSettings(config, "hedu", "deepseek-v4-flash")?.contextWindow).toBe(1_000_000);
    });
});

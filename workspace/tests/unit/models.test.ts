import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/core/config";
import { buildModelCatalog, lookupBuiltinModel, resolveModelRef } from "../../src/core/models/catalog";
import { addUsage, emptyUsageTotals, estimateUsageCost } from "../../src/core/models/cost";
import {
    CONSERVATIVE_CONTEXT_WINDOW,
    formatCostEstimate,
    formatPricingLabel,
    formatTokenCount,
} from "../../src/shared/models";

function configWith(global: Record<string, unknown>) {
    const resolved = resolveConfig({ global });
    expect(resolved.valid).toBe(true);
    return resolved.config;
}

describe("模型注册表", () => {
    it("内置表提供默认 DeepSeek 的上下文与参考价", () => {
        const config = resolveConfig({}).config;
        const catalog = buildModelCatalog(config);
        const chat = catalog.entries.find((entry) => entry.modelId === "deepseek-chat");

        expect(chat).toMatchObject({
            providerId: "deepseek",
            contextWindow: 128_000,
            contextSource: "builtin",
            pricingSource: "builtin",
            pricing: { inputPerMTokens: 0.28, outputPerMTokens: 0.42 },
        });
        expect(catalog.aliases.smart).toEqual({ providerId: "deepseek", modelId: "deepseek-chat" });
        expect(catalog.aliases.fast).toEqual({ providerId: "deepseek", modelId: "deepseek-chat" });
    });

    it("配置覆盖上下文、显示名与价格", () => {
        const config = configWith({
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://token.example.com/v1",
                    models: ["deepseek-v4-flash"],
                    modelSettings: {
                        "deepseek-v4-flash": {
                            displayName: "Hedu Flash",
                            contextWindow: 1_000_000,
                            pricing: {
                                inputPerMTokens: 1.2,
                                outputPerMTokens: 3.4,
                                cachedInputPerMTokens: 0.12,
                            },
                        },
                    },
                },
            },
        });

        const entry = buildModelCatalog(config).entries.find(
            (item) => item.providerId === "hedu" && item.modelId === "deepseek-v4-flash",
        );
        expect(entry).toMatchObject({
            displayName: "Hedu Flash",
            contextWindow: 1_000_000,
            contextSource: "config",
            pricingSource: "config",
            pricing: { inputPerMTokens: 1.2, outputPerMTokens: 3.4, cachedInputPerMTokens: 0.12 },
        });
    });

    it("未知模型按 32k 保守处理且不给价格", () => {
        const config = configWith({
            defaultProvider: "custom",
            defaultModel: "mystery-model",
            providers: {
                deepseek: { enabled: false },
                anthropic: { enabled: false },
                custom: {
                    type: "openai-compatible",
                    baseUrl: "https://example.com/v1",
                    models: ["mystery-model"],
                },
            },
        });

        const catalog = buildModelCatalog(config);
        const mystery = catalog.entries.find((entry) => entry.modelId === "mystery-model");
        expect(mystery).toMatchObject({
            modelId: "mystery-model",
            contextWindow: CONSERVATIVE_CONTEXT_WINDOW,
            contextSource: "conservative",
            pricingSource: "none",
        });
        expect(mystery?.pricing).toBeUndefined();
        expect(catalog.aliases.fast).toEqual({ providerId: "custom", modelId: "mystery-model" });
        expect(catalog.aliases.smart).toEqual({ providerId: "custom", modelId: "mystery-model" });
    });

    it("忽略禁用 Provider 与重复模型", () => {
        const config = configWith({
            defaultProvider: "main",
            defaultModel: "main-model",
            providers: {
                main: {
                    type: "openai-compatible",
                    baseUrl: "https://main.example.com/v1",
                    models: ["main-model", "main-model"],
                },
                off: {
                    type: "anthropic",
                    baseUrl: "https://off.example.com/v1",
                    models: ["off-model"],
                    enabled: false,
                },
            },
        });

        const catalog = buildModelCatalog(config);
        expect(catalog.entries.filter((entry) => entry.providerId === "main").map((entry) => entry.modelId)).toEqual([
            "main-model",
        ]);
        expect(catalog.entries.some((entry) => entry.modelId === "off-model")).toBe(false);
    });

    it("带日期后缀的模型命中内置表，fast/smart 按价格与默认模型解析", () => {
        const config = configWith({
            defaultProvider: "anthropic",
            defaultModel: "claude-sonnet-4-5-20250929",
            providers: {
                deepseek: { enabled: false },
                anthropic: {
                    type: "anthropic",
                    baseUrl: "https://api.anthropic.com/v1",
                    models: ["claude-sonnet-4-5-20250929", "claude-haiku-4-5"],
                },
            },
        });

        expect(lookupBuiltinModel("claude-sonnet-4-5-20250929")).toMatchObject({ contextWindow: 200_000 });
        const catalog = buildModelCatalog(config);
        expect(catalog.aliases.smart).toEqual({
            providerId: "anthropic",
            modelId: "claude-sonnet-4-5-20250929",
        });
        expect(catalog.aliases.fast).toEqual({ providerId: "anthropic", modelId: "claude-haiku-4-5" });
        expect(resolveModelRef(catalog, "fast")?.modelId).toBe("claude-haiku-4-5");
        expect(resolveModelRef(catalog, "anthropic/claude-sonnet-4-5-20250929")?.contextSource).toBe("builtin");
    });

    it("同名模型优先匹配调用方 Provider", () => {
        const config = configWith({
            defaultProvider: "one",
            defaultModel: "shared-model",
            providers: {
                one: {
                    type: "openai-compatible",
                    baseUrl: "https://one.example.com/v1",
                    models: ["shared-model"],
                },
                two: {
                    type: "openai-compatible",
                    baseUrl: "https://two.example.com/v1",
                    models: ["shared-model"],
                },
            },
        });

        const catalog = buildModelCatalog(config);
        expect(resolveModelRef(catalog, "shared-model", "two")?.providerId).toBe("two");
        expect(resolveModelRef(catalog, "two/shared-model")?.providerId).toBe("two");
        expect(resolveModelRef(catalog, "two/unknown")).toBeUndefined();
    });

    it("模型价格拒绝负数，非法配置整体回退默认", () => {
        const resolved = resolveConfig({
            global: {
                providers: {
                    bad: {
                        type: "openai-compatible",
                        baseUrl: "https://example.com/v1",
                        models: ["bad-model"],
                        modelSettings: {
                            "bad-model": { pricing: { inputPerMTokens: -1, outputPerMTokens: 2 } },
                        },
                    },
                },
            },
        });

        expect(resolved.valid).toBe(false);
        expect(resolved.warnings.some((warning) => warning.code === "CONFIG_INVALID")).toBe(true);
    });
});

describe("成本估算", () => {
    it("按百万 token 单价分别计算输入、缓存与输出", () => {
        const estimate = estimateUsageCost(
            { inputTokens: 1_000_000, outputTokens: 500_000 },
            { inputPerMTokens: 3, outputPerMTokens: 15 },
        );

        expect(estimate).toEqual({
            currency: "USD",
            inputCost: 3,
            cachedInputCost: 0,
            outputCost: 7.5,
            totalCost: 10.5,
        });
    });

    it("缓存 token 使用缓存单价，并限制不超过输入总量", () => {
        const estimate = estimateUsageCost(
            { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 400_000 },
            { inputPerMTokens: 3, cachedInputPerMTokens: 0.3, outputPerMTokens: 15 },
        );

        expect(estimate?.inputCost).toBeCloseTo(1.8, 10);
        expect(estimate?.cachedInputCost).toBeCloseTo(0.12, 10);
        expect(estimate?.totalCost).toBeCloseTo(1.92, 10);

        const clamped = estimateUsageCost(
            { inputTokens: 100, outputTokens: 0, cachedInputTokens: 500 },
            { inputPerMTokens: 1, outputPerMTokens: 1 },
        );
        expect(clamped?.inputCost).toBe(0);
        expect(clamped?.cachedInputCost).toBeCloseTo(0.0001, 10);
    });

    it("无价格表返回 null，零用量返回零", () => {
        expect(estimateUsageCost({ inputTokens: 10, outputTokens: 20 }, undefined)).toBeNull();
        expect(
            estimateUsageCost({ inputTokens: 0, outputTokens: 0 }, { inputPerMTokens: 1, outputPerMTokens: 1 }),
        ).toMatchObject({ totalCost: 0 });
    });

    it("会话级累加忽略负数并统计请求数", () => {
        const first = addUsage(emptyUsageTotals(), {
            inputTokens: 100,
            outputTokens: 40,
            cachedInputTokens: 20,
        });
        const second = addUsage(first, { inputTokens: -5, outputTokens: 10 });

        expect(second).toEqual({
            requests: 2,
            inputTokens: 100,
            outputTokens: 50,
            cachedInputTokens: 20,
        });
    });

    it("展示格式对未知价格与极小成本可读", () => {
        expect(formatTokenCount(128_000)).toBe("128k");
        expect(formatTokenCount(1_000_000)).toBe("1M");
        expect(formatTokenCount(32_000)).toBe("32k");
        expect(formatTokenCount(800)).toBe("800");
        expect(formatPricingLabel(undefined)).toBe("价格未知");
        expect(formatPricingLabel({ inputPerMTokens: 0.28, outputPerMTokens: 0.42 })).toBe(
            "输入 $0.28 · 输出 $0.42 / 1M",
        );
        expect(formatCostEstimate(null)).toBe("成本未知");
        expect(
            formatCostEstimate({
                currency: "USD",
                inputCost: 0,
                cachedInputCost: 0,
                outputCost: 0,
                totalCost: 0,
            }),
        ).toBe("$0.0000");
        expect(
            formatCostEstimate({
                currency: "USD",
                inputCost: 0,
                cachedInputCost: 0,
                outputCost: 0,
                totalCost: 0.00001,
            }),
        ).toBe("<$0.0001");
    });
});

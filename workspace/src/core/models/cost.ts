import type { CostEstimate, ModelPricingView, TokenUsage, UsageTotals } from "../../shared/models";

export function emptyUsageTotals(): UsageTotals {
    return { requests: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
}

/** 会话级用量累加；调用方在收到 `usage` 事件时累加一次。 */
export function addUsage(total: UsageTotals, usage: TokenUsage): UsageTotals {
    return {
        requests: total.requests + 1,
        inputTokens: total.inputTokens + Math.max(0, Math.floor(usage.inputTokens)),
        outputTokens: total.outputTokens + Math.max(0, Math.floor(usage.outputTokens)),
        cachedInputTokens: total.cachedInputTokens + Math.max(0, Math.floor(usage.cachedInputTokens ?? 0)),
    };
}

function roundCost(value: number): number {
    return Math.round(value * 1e10) / 1e10;
}

/**
 * 按“每百万 token”价格估算一次请求成本。
 * 无价格表时返回 null，由 UI 显示“成本未知”；估算仅用于提示，不参与计费。
 */
export function estimateUsageCost(usage: TokenUsage, pricing: ModelPricingView | undefined): CostEstimate | null {
    if (!pricing) {
        return null;
    }

    const inputTokens = Math.max(0, Math.floor(usage.inputTokens));
    const outputTokens = Math.max(0, Math.floor(usage.outputTokens));
    const cachedInputTokens = Math.min(inputTokens, Math.max(0, Math.floor(usage.cachedInputTokens ?? 0)));
    const uncachedInputTokens = inputTokens - cachedInputTokens;
    const cachedRate = pricing.cachedInputPerMTokens ?? pricing.inputPerMTokens;

    const inputCost = (uncachedInputTokens * pricing.inputPerMTokens) / 1_000_000;
    const cachedInputCost = (cachedInputTokens * cachedRate) / 1_000_000;
    const outputCost = (outputTokens * pricing.outputPerMTokens) / 1_000_000;

    return {
        currency: "USD",
        inputCost: roundCost(inputCost),
        cachedInputCost: roundCost(cachedInputCost),
        outputCost: roundCost(outputCost),
        totalCost: roundCost(inputCost + cachedInputCost + outputCost),
    };
}

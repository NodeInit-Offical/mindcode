/**
 * 模型注册表的跨进程视图与展示辅助（T2-03）。
 *
 * 注册表合并顺序：配置文件 `modelSettings` > 内置表 > 保守默认值。
 * 未知模型按 32k 上下文估算且不给出价格，避免把猜测当成计费依据。
 */

export const CONSERVATIVE_CONTEXT_WINDOW = 32_000;

/** 内置参考价口径；仅用于成本提示，不参与计费。 */
export const BUILTIN_PRICING_UPDATED_AT = "2025-10-01";

/** USD / 百万 token。 */
export interface ModelPricingView {
    inputPerMTokens: number;
    outputPerMTokens: number;
    cachedInputPerMTokens?: number;
}

export type ModelContextSource = "config" | "builtin" | "conservative";
export type ModelPricingSource = "config" | "builtin" | "none";

export interface ModelCatalogEntryView {
    providerId: string;
    providerType: "openai-compatible" | "anthropic";
    modelId: string;
    displayName: string;
    contextWindow: number;
    contextSource: ModelContextSource;
    maxOutputTokens?: number;
    reasoningEffort?: "minimal" | "low" | "medium" | "high" | "max";
    modalities: {
        input: Array<"text" | "image" | "audio" | "video">;
        output: Array<"text" | "image" | "audio" | "video">;
    };
    pricing?: ModelPricingView;
    pricingSource: ModelPricingSource;
}

export interface ModelReferenceView {
    providerId: string;
    modelId: string;
}

export interface ModelCatalogView {
    entries: ModelCatalogEntryView[];
    /** `fast` / `smart` 等别名指向的当前具体模型。 */
    aliases: Record<string, ModelReferenceView>;
    pricingUpdatedAt: string;
}

export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
}

export interface UsageTotals {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
}

export interface CostEstimate {
    currency: "USD";
    inputCost: number;
    cachedInputCost: number;
    outputCost: number;
    totalCost: number;
}

function trimFixed(value: number, digits: number): string {
    return value
        .toFixed(digits)
        .replace(/\.0+$/, "")
        .replace(/(\.\d*?)0+$/, "$1");
}

/** 128000 → 128k，1000000 → 1M。 */
export function formatTokenCount(value: number): string {
    if (!Number.isFinite(value) || value <= 0) {
        return "0";
    }
    if (value >= 1_000_000) {
        return `${trimFixed(value / 1_000_000, 2)}M`;
    }
    if (value >= 1_000) {
        return `${trimFixed(value / 1_000, 1)}k`;
    }
    return String(Math.round(value));
}

function formatRate(value: number): string {
    if (!Number.isFinite(value) || value <= 0) {
        return "0";
    }
    return value < 0.1 ? trimFixed(value, 3) : trimFixed(value, 2);
}

/** 顶部选择器与设置页使用的价格说明。 */
export function formatPricingLabel(pricing: ModelPricingView | undefined): string {
    if (!pricing) {
        return "价格未知";
    }
    return `输入 $${formatRate(pricing.inputPerMTokens)} · 输出 $${formatRate(pricing.outputPerMTokens)} / 1M`;
}

export function formatCostEstimate(estimate: CostEstimate | null): string {
    if (!estimate) {
        return "成本未知";
    }
    if (estimate.totalCost === 0) {
        return "$0.0000";
    }
    if (estimate.totalCost < 0.0001) {
        return "<$0.0001";
    }
    if (estimate.totalCost < 1) {
        return `$${estimate.totalCost.toFixed(4)}`;
    }
    return `$${estimate.totalCost.toFixed(2)}`;
}

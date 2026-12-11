import {
    BUILTIN_PRICING_UPDATED_AT,
    CONSERVATIVE_CONTEXT_WINDOW,
    type ModelCatalogEntryView,
    type ModelCatalogView,
    type ModelPricingView,
    type ModelReferenceView,
} from "../../shared/models";
import type { AppConfig } from "../config/schema";

interface BuiltinModel {
    contextWindow: number;
    maxOutputTokens?: number;
    pricing?: ModelPricingView;
}

/**
 * 内置模型表：只收录默认 Provider 与常见 Claude 模型。
 * 未收录的模型（含自定义/vLLM/新版本）走保守值与“价格未知”，
 * 用户可在 `modelSettings.<model>.pricing` 覆盖。
 */
const BUILTIN_MODELS: Record<string, BuiltinModel> = {
    "deepseek-chat": {
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        pricing: { inputPerMTokens: 0.28, cachedInputPerMTokens: 0.028, outputPerMTokens: 0.42 },
    },
    "deepseek-reasoner": {
        contextWindow: 128_000,
        maxOutputTokens: 65_536,
        pricing: { inputPerMTokens: 0.28, cachedInputPerMTokens: 0.028, outputPerMTokens: 0.42 },
    },
    "claude-sonnet-4-5": {
        contextWindow: 200_000,
        maxOutputTokens: 64_000,
        pricing: { inputPerMTokens: 3, cachedInputPerMTokens: 0.3, outputPerMTokens: 15 },
    },
    "claude-opus-4-1": {
        contextWindow: 200_000,
        maxOutputTokens: 32_000,
        pricing: { inputPerMTokens: 15, cachedInputPerMTokens: 1.5, outputPerMTokens: 75 },
    },
    "claude-haiku-4-5": {
        contextWindow: 200_000,
        maxOutputTokens: 64_000,
        pricing: { inputPerMTokens: 1, cachedInputPerMTokens: 0.1, outputPerMTokens: 5 },
    },
};

/** 兼容带日期后缀的模型 ID，例如 claude-sonnet-4-5-20250929。 */
export function lookupBuiltinModel(modelId: string): BuiltinModel | undefined {
    const normalized = modelId.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    return BUILTIN_MODELS[normalized] ?? BUILTIN_MODELS[normalized.replace(/-(20\d{6})$/, "")];
}

function toReference(entry: ModelCatalogEntryView): ModelReferenceView {
    return { providerId: entry.providerId, modelId: entry.modelId };
}

/** `fast` 取输出价格最低的已知模型；全部未知时退回列表首项。 */
function pickFastEntry(entries: ModelCatalogEntryView[]): ModelCatalogEntryView | undefined {
    const priced = entries.filter(
        (entry): entry is ModelCatalogEntryView & { pricing: ModelPricingView } => entry.pricing !== undefined,
    );
    if (priced.length === 0) {
        return entries[0];
    }
    return priced.reduce((fastest, current) => {
        const output = current.pricing.outputPerMTokens - fastest.pricing.outputPerMTokens;
        if (output !== 0) {
            return output < 0 ? current : fastest;
        }
        return current.pricing.inputPerMTokens < fastest.pricing.inputPerMTokens ? current : fastest;
    });
}

/**
 * 合并 Provider 配置、模型元数据与内置表，生成顶部选择器与成本估算使用的目录。
 * - 仅包含启用 Provider 的模型；
 * - 同一 Provider 内去重，保持配置顺序；
 * - `smart` 指向配置默认模型，`fast` 指向最低输出价模型。
 */
export function buildModelCatalog(config: AppConfig): ModelCatalogView {
    const entries: ModelCatalogEntryView[] = [];

    for (const [providerId, provider] of Object.entries(config.providers)) {
        if (!provider.enabled) {
            continue;
        }
        const seen = new Set<string>();
        for (const rawModelId of provider.models) {
            const modelId = rawModelId.trim();
            if (!modelId || seen.has(modelId)) {
                continue;
            }
            seen.add(modelId);

            const settings = provider.modelSettings[modelId];
            const builtin = lookupBuiltinModel(modelId);
            const contextSource = settings?.contextWindow
                ? "config"
                : builtin?.contextWindow
                  ? "builtin"
                  : "conservative";
            const pricingSource = settings?.pricing ? "config" : builtin?.pricing ? "builtin" : "none";
            const pricing = settings?.pricing ?? builtin?.pricing;
            const maxOutputTokens = settings?.maxOutputTokens ?? builtin?.maxOutputTokens;

            entries.push({
                providerId,
                providerType: provider.type,
                modelId,
                displayName: settings?.displayName ?? modelId,
                contextWindow: settings?.contextWindow ?? builtin?.contextWindow ?? CONSERVATIVE_CONTEXT_WINDOW,
                contextSource,
                ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
                ...(settings?.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
                modalities: settings?.modalities ?? { input: ["text"], output: ["text"] },
                ...(pricing ? { pricing: { ...pricing } } : {}),
                pricingSource,
            });
        }
    }

    const aliases: Record<string, ModelReferenceView> = {};
    if (entries.length > 0) {
        const smart =
            entries.find(
                (entry) => entry.providerId === config.defaultProvider && entry.modelId === config.defaultModel,
            ) ?? entries[0];
        const fast = pickFastEntry(entries) ?? entries[0];
        aliases.smart = toReference(smart);
        aliases.fast = toReference(fast);
    }

    return { entries, aliases, pricingUpdatedAt: BUILTIN_PRICING_UPDATED_AT };
}

/**
 * 解析模型引用：别名（fast/smart）、`provider/model` 或裸模型 ID。
 * 裸模型 ID 优先匹配 `preferredProviderId`，再按目录顺序取首个命中。
 */
export function resolveModelRef(
    catalog: ModelCatalogView,
    reference: string,
    preferredProviderId?: string,
): ModelCatalogEntryView | undefined {
    const key = reference.trim();
    if (!key) {
        return undefined;
    }

    const alias = catalog.aliases[key.toLowerCase()];
    if (alias) {
        return catalog.entries.find(
            (entry) => entry.providerId === alias.providerId && entry.modelId === alias.modelId,
        );
    }

    const slash = key.indexOf("/");
    if (slash > 0) {
        const providerId = key.slice(0, slash);
        const modelId = key.slice(slash + 1);
        if (catalog.entries.some((entry) => entry.providerId === providerId)) {
            return catalog.entries.find((entry) => entry.providerId === providerId && entry.modelId === modelId);
        }
    }

    if (preferredProviderId) {
        const preferred = catalog.entries.find(
            (entry) => entry.providerId === preferredProviderId && entry.modelId === key,
        );
        if (preferred) {
            return preferred;
        }
    }
    return catalog.entries.find((entry) => entry.modelId === key);
}

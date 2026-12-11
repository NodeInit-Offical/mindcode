import { z } from "zod";
import { maskProxyUrl } from "../../util/redact";

export const CONFIG_VERSION = 1;

export type ConfigWarningCode =
    | "CONFIG_LAYER_INVALID"
    | "CONFIG_DATA_DIR_IGNORED"
    | "CONFIG_WORKSPACE_FORBIDDEN"
    | "CONFIG_SESSION_VERSION_IGNORED"
    | "CONFIG_ENV_INVALID"
    | "CONFIG_TELEMETRY_DISABLED"
    | "CONFIG_UNKNOWN_FIELD"
    | "CONFIG_SECRET_FIELD_DROPPED"
    | "CONFIG_PROVIDER_MISSING"
    | "CONFIG_INVALID"
    | "CONFIG_CORRUPT"
    | "CONFIG_READ_FAILED"
    | "CONFIG_FUTURE_VERSION"
    | "CONFIG_MIGRATED"
    | "CONFIG_BACKUP_FAILED"
    | "CONFIG_WRITE_FAILED"
    | "SECRETS_CORRUPT"
    | "SECRET_STORAGE_UNAVAILABLE"
    | "SECRET_DECRYPT_FAILED";

export interface ConfigWarning {
    code: ConfigWarningCode;
    message: string;
    path?: string;
}

export function configWarning(code: ConfigWarningCode, message: string, path?: string): ConfigWarning {
    return path ? { code, message, path } : { code, message };
}

export const providerTypeSchema = z.enum(["openai-compatible", "anthropic"]);
export type ProviderType = z.output<typeof providerTypeSchema>;

export const reasoningEffortSchema = z.enum(["minimal", "low", "medium", "high", "max"]);
export type ReasoningEffort = z.output<typeof reasoningEffortSchema>;

export const modelModalitySchema = z.enum(["text", "image", "audio", "video"]);
export type ModelModality = z.output<typeof modelModalitySchema>;

/** 模型价格（USD / 百万 token），只用于成本估算，不参与计费。 */
export const modelPricingSchema = z.object({
    inputPerMTokens: z.number().min(0).max(100_000),
    outputPerMTokens: z.number().min(0).max(100_000),
    cachedInputPerMTokens: z.number().min(0).max(100_000).optional(),
});

/**
 * 单个模型的元数据与请求默认值。
 * - contextWindow 供上下文压缩与界面提示使用；
 * - reasoningEffort / maxOutputTokens 作为该模型的请求默认值；
 * - pricing 覆盖内置参考价，未知模型可显式补齐；
 * - modalities 记录能力，多模态消息本身仍留待 M2。
 */
export const modelSettingsSchema = z.object({
    displayName: z.string().trim().min(1).optional(),
    contextWindow: z.number().int().min(1024).max(10_000_000).optional(),
    maxOutputTokens: z.number().int().min(1).max(1_000_000).optional(),
    reasoningEffort: reasoningEffortSchema.optional(),
    pricing: modelPricingSchema.optional(),
    modalities: z
        .object({
            input: z.array(modelModalitySchema).min(1).default(["text"]),
            output: z.array(modelModalitySchema).min(1).default(["text"]),
        })
        .default({ input: ["text"], output: ["text"] }),
});
export type ModelSettings = z.output<typeof modelSettingsSchema>;

export const providerConfigSchema = z.object({
    type: providerTypeSchema,
    baseUrl: z.string().trim().url().optional(),
    models: z.array(z.string().trim().min(1)).default([]),
    modelSettings: z.record(z.string().trim().min(1), modelSettingsSchema).default({}),
    apiKeyEnv: z
        .string()
        .trim()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "环境变量名只能包含字母、数字和下划线")
        .optional(),
    /** 单次请求超时（毫秒）；未设置时使用工厂默认值。 */
    timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
    /** HTTP(S) 代理；可内嵌认证，密钥仍应只放在环境变量或安全存储中。 */
    proxyUrl: z
        .string()
        .trim()
        .url()
        .refine((value) => value.startsWith("http://") || value.startsWith("https://"), "代理地址只支持 http/https")
        .optional(),
    /** PEM CA 文件路径；为空时使用系统证书。 */
    customCaFile: z.string().trim().min(1).optional(),
    enabled: z.boolean().default(true),
});
export type ProviderConfig = z.output<typeof providerConfigSchema>;

export const DEFAULT_PROVIDERS: Record<string, ProviderConfig> = {
    deepseek: {
        type: "openai-compatible",
        baseUrl: "https://api.deepseek.com/v1",
        models: ["deepseek-chat", "deepseek-reasoner"],
        modelSettings: {},
        apiKeyEnv: "DEEPSEEK_API_KEY",
        enabled: true,
    },
    anthropic: {
        type: "anthropic",
        models: ["claude-sonnet-4-5"],
        modelSettings: {},
        apiKeyEnv: "ANTHROPIC_API_KEY",
        enabled: true,
    },
};

export const permissionModeSchema = z.enum(["ask", "auto", "yolo"]);
export type PermissionMode = z.output<typeof permissionModeSchema>;

export const permissionsConfigSchema = z.object({
    mode: permissionModeSchema.default("ask"),
    allowPaths: z.array(z.string().trim().min(1)).default([]),
    allow: z.array(z.string().trim().min(1)).default([]),
    deny: z.array(z.string().trim().min(1)).default([]),
});
export type PermissionsConfig = z.output<typeof permissionsConfigSchema>;

const DEFAULT_PERMISSIONS: PermissionsConfig = {
    mode: "ask",
    allowPaths: [],
    allow: [],
    deny: [],
};

export const contextConfigSchema = z.object({
    compactAt: z.number().min(0.1).max(0.95).default(0.75),
    toolResultMaxChars: z.number().int().min(200).max(200_000).default(4000),
});
export type ContextConfig = z.output<typeof contextConfigSchema>;

const DEFAULT_CONTEXT: ContextConfig = {
    compactAt: 0.75,
    toolResultMaxChars: 4000,
};

export const themeSchema = z.enum(["system", "light", "dark"]);
export const densitySchema = z.enum(["comfortable", "compact"]);

export const uiConfigSchema = z.object({
    theme: themeSchema.default("system"),
    density: densitySchema.default("comfortable"),
    zoom: z.number().min(0.75).max(2).default(1),
});
export type UiConfig = z.output<typeof uiConfigSchema>;

const DEFAULT_UI: UiConfig = {
    theme: "system",
    density: "comfortable",
    zoom: 1,
};

export const updateChannelSchema = z.enum(["stable", "beta"]);

export const updatesConfigSchema = z.object({
    enabled: z.boolean().default(false),
    channel: updateChannelSchema.default("stable"),
});
export type UpdatesConfig = z.output<typeof updatesConfigSchema>;

const DEFAULT_UPDATES: UpdatesConfig = {
    enabled: false,
    channel: "stable",
};

export const appConfigSchema = z.object({
    version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
    defaultProvider: z.string().trim().min(1).default("deepseek"),
    defaultModel: z.string().trim().min(1).default("deepseek-chat"),
    providers: z.record(z.string().trim().min(1), providerConfigSchema).default(DEFAULT_PROVIDERS),
    permissions: permissionsConfigSchema.default(DEFAULT_PERMISSIONS),
    context: contextConfigSchema.default(DEFAULT_CONTEXT),
    ui: uiConfigSchema.default(DEFAULT_UI),
    updates: updatesConfigSchema.default(DEFAULT_UPDATES),
    // v0.1 不存在任何遥测上报代码路径；配置层也不允许打开。
    telemetry: z.literal(false).default(false),
});
export type AppConfig = z.output<typeof appConfigSchema>;

export const DEFAULT_CONFIG: AppConfig = {
    version: CONFIG_VERSION,
    defaultProvider: "deepseek",
    defaultModel: "deepseek-chat",
    providers: DEFAULT_PROVIDERS,
    permissions: DEFAULT_PERMISSIONS,
    context: DEFAULT_CONTEXT,
    ui: DEFAULT_UI,
    updates: DEFAULT_UPDATES,
    telemetry: false,
};

export function createDefaultConfig(): AppConfig {
    return structuredClone(DEFAULT_CONFIG);
}

export function formatIssues(error: z.ZodError): string {
    return error.issues
        .map((issue) => {
            const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
            return `${path}: ${issue.message}`;
        })
        .join("; ");
}

/** 工作区 settings 只允许覆盖模型、权限、上下文与 UI。 */
export const WORKSPACE_OVERRIDE_KEYS = new Set([
    "defaultProvider",
    "defaultModel",
    "providers",
    "permissions",
    "context",
    "ui",
]);

/** 这些字段即使出现在配置里也不能保留，避免被误写入 config.json。 */
export const FORBIDDEN_CONFIG_KEYS = new Set([
    "apikey",
    "api_key",
    "accesstoken",
    "access_token",
    "authorization",
    "token",
    "secret",
    "clientsecret",
    "privatekey",
    "password",
]);

export type SecretSource = "env" | "session" | "keychain" | "none" | "unavailable";

export interface ProviderSecretStatus {
    masked: string | null;
    source: SecretSource;
}

export interface PublicProviderConfig extends ProviderConfig {
    apiKeyMasked: string | null;
    apiKeySource: SecretSource;
}

export type PublicConfig = Omit<AppConfig, "providers"> & {
    providers: Record<string, PublicProviderConfig>;
};

/**
 * 设置页与 config:get 使用的公开视图：只含掩码与来源，不含任何原始密钥。
 */
export function createPublicConfig(
    config: AppConfig,
    statuses: Record<string, ProviderSecretStatus> = {},
): PublicConfig {
    const providers: Record<string, PublicProviderConfig> = {};
    for (const [id, provider] of Object.entries(config.providers)) {
        const status = statuses[id] ?? { masked: null, source: "none" as const };
        providers[id] = {
            type: provider.type,
            ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
            models: [...provider.models],
            modelSettings: structuredClone(provider.modelSettings),
            ...(provider.apiKeyEnv ? { apiKeyEnv: provider.apiKeyEnv } : {}),
            ...(provider.timeoutMs !== undefined ? { timeoutMs: provider.timeoutMs } : {}),
            ...(provider.proxyUrl ? { proxyUrl: maskProxyUrl(provider.proxyUrl) } : {}),
            ...(provider.customCaFile ? { customCaFile: provider.customCaFile } : {}),
            enabled: provider.enabled,
            apiKeyMasked: status.masked,
            apiKeySource: status.source,
        };
    }
    return {
        version: config.version,
        defaultProvider: config.defaultProvider,
        defaultModel: config.defaultModel,
        providers,
        permissions: structuredClone(config.permissions),
        context: structuredClone(config.context),
        ui: structuredClone(config.ui),
        updates: structuredClone(config.updates),
        telemetry: config.telemetry,
    };
}

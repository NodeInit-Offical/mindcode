import { copyFileSync } from "node:fs";
import { isPlainObject, resolveConfig } from "./layers";
import type { ConfigPaths } from "./paths";
import type { PermissionMode, ProviderType } from "./schema";
import { type SecretCipher, SecretStorageUnavailableError, deleteProviderSecret, saveProviderSecret } from "./secrets";
import { type GlobalConfigState, readGlobalConfig, writeGlobalConfig } from "./store";

export type ConfigErrorCode =
    | "E_CONFIG_READONLY"
    | "E_CONFIG_INVALID"
    | "E_CONFIG_NOT_FOUND"
    | "E_CONFIG_SECRET_UNAVAILABLE"
    | "E_CONFIG_WRITE_FAILED";

export class ConfigError extends Error {
    readonly code: ConfigErrorCode;
    readonly path?: string;

    constructor(code: ConfigErrorCode, message: string, path?: string) {
        super(message);
        this.name = "ConfigError";
        this.code = code;
        this.path = path;
    }
}

export interface ProviderPatch {
    type?: ProviderType;
    baseUrl?: string | null;
    models?: string[];
    apiKeyEnv?: string | null;
    timeoutMs?: number | null;
    proxyUrl?: string | null;
    customCaFile?: string | null;
    enabled?: boolean;
}

export interface PermissionsPatch {
    mode?: PermissionMode;
    allowPaths?: string[];
    allow?: string[];
    deny?: string[];
}

export interface ApiKeyUpdate {
    providerId: string;
    action: "set" | "clear";
    value?: string;
}

export interface ConfigUpdateInput {
    defaultProvider?: string;
    defaultModel?: string;
    providers?: Record<string, ProviderPatch>;
    permissions?: PermissionsPatch;
    apiKey?: ApiKeyUpdate;
}

export interface UpdateGlobalConfigOptions {
    cipher?: SecretCipher;
    now?: Date;
}

function normalizedModels(models: string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const model of models) {
        const trimmed = model.trim();
        if (!trimmed || seen.has(trimmed)) {
            continue;
        }
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}

function applyProviderPatch(providers: Record<string, unknown>, providerId: string, patch: ProviderPatch): void {
    const current = providers[providerId];
    if (!isPlainObject(current)) {
        throw new ConfigError("E_CONFIG_NOT_FOUND", `Provider ${providerId} 不在 config.json 中`, "providers");
    }

    const updated: Record<string, unknown> = { ...current };
    if (patch.type !== undefined) {
        updated.type = patch.type;
    }
    if (patch.baseUrl !== undefined) {
        if (patch.baseUrl === null || !patch.baseUrl.trim()) {
            updated.baseUrl = undefined;
        } else {
            updated.baseUrl = patch.baseUrl.trim();
        }
    }
    if (patch.models !== undefined) {
        updated.models = normalizedModels(patch.models);
    }
    if (patch.apiKeyEnv !== undefined) {
        if (patch.apiKeyEnv === null || !patch.apiKeyEnv.trim()) {
            updated.apiKeyEnv = undefined;
        } else {
            updated.apiKeyEnv = patch.apiKeyEnv.trim();
        }
    }
    if (patch.timeoutMs !== undefined) {
        updated.timeoutMs = patch.timeoutMs === null ? undefined : patch.timeoutMs;
    }
    if (patch.proxyUrl !== undefined) {
        updated.proxyUrl = patch.proxyUrl === null || !patch.proxyUrl.trim() ? undefined : patch.proxyUrl.trim();
    }
    if (patch.customCaFile !== undefined) {
        updated.customCaFile =
            patch.customCaFile === null || !patch.customCaFile.trim() ? undefined : patch.customCaFile.trim();
    }
    if (patch.enabled !== undefined) {
        updated.enabled = patch.enabled;
    }
    providers[providerId] = updated;
}

function invalidateConfiguration(): ConfigError {
    return new ConfigError("E_CONFIG_INVALID", "配置校验失败，请检查默认 Provider、默认模型与模型列表", "config");
}

/**
 * 保存设置页修改：只合并已知字段，未知字段与 modelSettings 保持不变。
 * 先校验再落盘；密钥必须在写入配置前成功保存到安全存储，绝不回退明文。
 */
export function updateGlobalConfig(
    paths: ConfigPaths,
    patch: ConfigUpdateInput,
    options: UpdateGlobalConfigOptions = {},
): GlobalConfigState {
    const state = readGlobalConfig(paths);
    if (state.readOnly || state.status === "future") {
        throw new ConfigError(
            "E_CONFIG_READONLY",
            "config.json 来自更高版本，当前应用只读；请升级 MindCode 后再保存设置",
            "config.json",
        );
    }

    const next = structuredClone(state.raw);
    const providers = next.providers;
    if (!isPlainObject(providers)) {
        throw invalidateConfiguration();
    }

    if (patch.defaultProvider !== undefined) {
        next.defaultProvider = patch.defaultProvider.trim();
    }
    if (patch.defaultModel !== undefined) {
        next.defaultModel = patch.defaultModel.trim();
    }

    for (const [providerId, providerPatch] of Object.entries(patch.providers ?? {})) {
        applyProviderPatch(providers, providerId, providerPatch);
    }

    if (patch.permissions) {
        const current = isPlainObject(next.permissions) ? next.permissions : {};
        const permissions: Record<string, unknown> = { ...current };
        if (patch.permissions.mode !== undefined) {
            permissions.mode = patch.permissions.mode;
        }
        if (patch.permissions.allowPaths !== undefined) {
            permissions.allowPaths = [...patch.permissions.allowPaths];
        }
        if (patch.permissions.allow !== undefined) {
            permissions.allow = [...patch.permissions.allow];
        }
        if (patch.permissions.deny !== undefined) {
            permissions.deny = [...patch.permissions.deny];
        }
        next.permissions = permissions;
    }

    const resolved = resolveConfig({ global: next });
    if (!resolved.valid) {
        throw invalidateConfiguration();
    }

    const defaultProvider = resolved.config.providers[resolved.config.defaultProvider];
    if (!defaultProvider) {
        throw new ConfigError(
            "E_CONFIG_INVALID",
            `默认 Provider ${resolved.config.defaultProvider} 不在 providers 中`,
            "defaultProvider",
        );
    }
    if (defaultProvider.models.length === 0) {
        throw new ConfigError("E_CONFIG_INVALID", "默认 Provider 至少需要一个模型", "defaultProvider");
    }
    if (!defaultProvider.models.includes(resolved.config.defaultModel)) {
        throw new ConfigError(
            "E_CONFIG_INVALID",
            `默认模型 ${resolved.config.defaultModel} 不在 ${resolved.config.defaultProvider} 的模型列表中`,
            "defaultModel",
        );
    }
    if (!defaultProvider.enabled) {
        throw new ConfigError(
            "E_CONFIG_INVALID",
            "默认 Provider 已停用，请先启用或切换默认 Provider",
            "defaultProvider",
        );
    }

    if (patch.apiKey) {
        const target = patch.apiKey.providerId;
        if (!Object.hasOwn(resolved.config.providers, target)) {
            throw new ConfigError("E_CONFIG_NOT_FOUND", `Provider ${target} 不在配置中`, "apiKey.providerId");
        }
        try {
            if (patch.apiKey.action === "clear") {
                deleteProviderSecret(paths, target, options.now);
            } else {
                if (!options.cipher) {
                    throw new SecretStorageUnavailableError();
                }
                saveProviderSecret(paths, target, patch.apiKey.value, options.cipher, options.now);
            }
        } catch (error) {
            if (error instanceof SecretStorageUnavailableError) {
                throw new ConfigError("E_CONFIG_SECRET_UNAVAILABLE", error.message, "apiKey");
            }
            throw new ConfigError(
                "E_CONFIG_WRITE_FAILED",
                `密钥保存失败：${error instanceof Error ? error.message : "未知错误"}`,
                "apiKey",
            );
        }
    }

    try {
        copyFileSync(paths.configFile, paths.configBackupFile);
    } catch {
        // 首次保存或备份失败不阻断；原文件仍由原子写保护。
    }

    try {
        writeGlobalConfig(paths, resolved.raw);
    } catch (error) {
        throw new ConfigError(
            "E_CONFIG_WRITE_FAILED",
            `配置保存失败：${error instanceof Error ? error.message : "未知错误"}`,
            "config.json",
        );
    }

    return readGlobalConfig(paths);
}

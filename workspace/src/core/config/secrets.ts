import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { z } from "zod";
import { atomicWriteFile } from "../../util/atomic-write";
import { maskSecret } from "../../util/redact";
import type { ConfigPaths } from "./paths";
import {
    type AppConfig,
    type ConfigWarning,
    type ProviderSecretStatus,
    type SecretSource,
    configWarning,
} from "./schema";

export interface SecretCipher {
    isAvailable(): boolean;
    encrypt(plainText: string): string;
    decrypt(cipherText: string): string;
    describe?(): string;
}

export class SecretStorageUnavailableError extends Error {
    constructor(message = "系统安全存储不可用；请使用环境变量，或仅在本次会话内保存密钥") {
        super(message);
        this.name = "SecretStorageUnavailableError";
    }
}

function isCipherAvailable(cipher: SecretCipher | undefined): boolean {
    if (!cipher) {
        return false;
    }
    try {
        return cipher.isAvailable();
    } catch {
        return false;
    }
}

function describeCipher(cipher: SecretCipher | undefined): string | undefined {
    try {
        return cipher?.describe?.();
    } catch {
        return undefined;
    }
}

const secretsFileSchema = z.object({
    version: z.literal(1),
    updatedAt: z.string().min(1).optional(),
    entries: z.record(z.string().min(1), z.string().min(1)),
});

export interface StoredSecrets {
    entries: Record<string, string>;
    updatedAt?: string;
}

export interface SecretsReadResult {
    secrets: StoredSecrets;
    warnings: ConfigWarning[];
    corrupt: boolean;
}

function backupCorruptFile(filePath: string): void {
    try {
        copyFileSync(filePath, `${filePath}.bak`);
    } catch {
        // 备份失败不阻断启动；损坏文件仍保留在原位置。
    }
}

export function readSecretsFile(filePath: string): SecretsReadResult {
    const warnings: ConfigWarning[] = [];
    let raw: string;
    try {
        raw = readFileSync(filePath, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return { secrets: { entries: {} }, warnings, corrupt: false };
        }
        warnings.push(configWarning("SECRETS_CORRUPT", `无法读取密钥文件：${(error as Error).message}`));
        return { secrets: { entries: {} }, warnings, corrupt: true };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        backupCorruptFile(filePath);
        warnings.push(configWarning("SECRETS_CORRUPT", `密钥文件不是合法 JSON：${(error as Error).message}`));
        return { secrets: { entries: {} }, warnings, corrupt: true };
    }

    const result = secretsFileSchema.safeParse(parsed);
    if (!result.success) {
        backupCorruptFile(filePath);
        warnings.push(configWarning("SECRETS_CORRUPT", "密钥文件结构无效，已按空密钥处理"));
        return { secrets: { entries: {} }, warnings, corrupt: true };
    }

    return {
        secrets: {
            entries: result.data.entries,
            ...(result.data.updatedAt ? { updatedAt: result.data.updatedAt } : {}),
        },
        warnings,
        corrupt: false,
    };
}

/**
 * 写入 secrets.json。entries 必须是 safeStorage 加密后的 base64 密文；
 * 本函数不负责加密，调用方应使用 saveProviderSecret()。
 */
export function writeSecretsFile(filePath: string, entries: Record<string, string>, now = new Date()): void {
    if (Object.keys(entries).length === 0) {
        rmSync(filePath, { force: true });
        return;
    }
    const payload = {
        version: 1 as const,
        updatedAt: now.toISOString(),
        entries,
    };
    atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
}

/**
 * 保存一个 Provider 的密钥。安全存储不可用时直接失败，绝不回退为明文落盘。
 */
export function saveProviderSecret(
    paths: ConfigPaths,
    providerId: string,
    value: string | null | undefined,
    cipher: SecretCipher,
    now = new Date(),
): void {
    const trimmed = value?.trim();
    if (!trimmed) {
        deleteProviderSecret(paths, providerId, now);
        return;
    }
    if (!isCipherAvailable(cipher)) {
        throw new SecretStorageUnavailableError();
    }
    const { secrets } = readSecretsFile(paths.secretsFile);
    writeSecretsFile(
        paths.secretsFile,
        {
            ...secrets.entries,
            [providerId]: cipher.encrypt(trimmed),
        },
        now,
    );
}

export function deleteProviderSecret(paths: ConfigPaths, providerId: string, now = new Date()): void {
    const { secrets } = readSecretsFile(paths.secretsFile);
    if (!Object.hasOwn(secrets.entries, providerId)) {
        return;
    }
    const entries = { ...secrets.entries };
    delete entries[providerId];
    writeSecretsFile(paths.secretsFile, entries, now);
}

export function defaultApiKeyEnv(providerId: string): string {
    return `${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
}

export interface ResolvedProviderSecret {
    providerId: string;
    value: string | null;
    masked: string | null;
    source: SecretSource;
    backend?: string;
}

export interface ResolveSecretsInput {
    config: AppConfig;
    env: NodeJS.ProcessEnv;
    stored: Record<string, string>;
    cipher?: SecretCipher;
    sessionSecrets?: Record<string, string>;
}

export interface ResolvedSecrets {
    byProvider: Record<string, ResolvedProviderSecret>;
    warnings: ConfigWarning[];
}

/**
 * 密钥读取顺序：环境变量 > 本次会话 > safeStorage。
 * 环境变量优先保证 CI/临时环境不需要落盘；会话密钥仅存在内存。
 */
export function resolveSecrets(input: ResolveSecretsInput): ResolvedSecrets {
    const warnings: ConfigWarning[] = [];
    const byProvider: Record<string, ResolvedProviderSecret> = {};

    for (const [providerId, provider] of Object.entries(input.config.providers)) {
        const envName = provider.apiKeyEnv ?? defaultApiKeyEnv(providerId);
        const envValue = input.env[envName]?.trim();
        if (envValue) {
            byProvider[providerId] = {
                providerId,
                value: envValue,
                masked: maskSecret(envValue),
                source: "env",
            };
            continue;
        }

        const sessionValue = input.sessionSecrets?.[providerId]?.trim();
        if (sessionValue) {
            byProvider[providerId] = {
                providerId,
                value: sessionValue,
                masked: maskSecret(sessionValue),
                source: "session",
            };
            continue;
        }

        const encrypted = input.stored[providerId];
        if (!encrypted) {
            byProvider[providerId] = {
                providerId,
                value: null,
                masked: null,
                source: "none",
            };
            continue;
        }

        const backend = describeCipher(input.cipher);
        if (!input.cipher || !isCipherAvailable(input.cipher)) {
            warnings.push(
                configWarning(
                    "SECRET_STORAGE_UNAVAILABLE",
                    `${providerId} 的密钥已加密保存，但当前系统安全存储不可用，无法解密`,
                    providerId,
                ),
            );
            byProvider[providerId] = {
                providerId,
                value: null,
                masked: null,
                source: "unavailable",
                ...(backend ? { backend } : {}),
            };
            continue;
        }

        try {
            const decrypted = input.cipher.decrypt(encrypted);
            if (!decrypted.trim()) {
                throw new Error("解密结果为空");
            }
            byProvider[providerId] = {
                providerId,
                value: decrypted,
                masked: maskSecret(decrypted),
                source: "keychain",
                ...(backend ? { backend } : {}),
            };
        } catch (error) {
            warnings.push(
                configWarning(
                    "SECRET_DECRYPT_FAILED",
                    `${providerId} 的密钥解密失败，请重新输入（原加密数据未删除）：${(error as Error).message}`,
                    providerId,
                ),
            );
            byProvider[providerId] = {
                providerId,
                value: null,
                masked: null,
                source: "unavailable",
                ...(backend ? { backend } : {}),
            };
        }
    }

    return { byProvider, warnings };
}

export function toProviderSecretStatuses(
    secrets: Record<string, ResolvedProviderSecret>,
): Record<string, ProviderSecretStatus> {
    const statuses: Record<string, ProviderSecretStatus> = {};
    for (const [providerId, secret] of Object.entries(secrets)) {
        statuses[providerId] = { masked: secret.masked, source: secret.source };
    }
    return statuses;
}

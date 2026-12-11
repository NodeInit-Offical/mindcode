import { copyFileSync, readFileSync } from "node:fs";
import { atomicWriteFile } from "../../util/atomic-write";
import { defaultRawConfig, resolveConfig } from "./layers";
import { ConfigMigrationError, migrateConfig } from "./migrate";
import { type ConfigPaths, resolveConfigPaths } from "./paths";
import {
    type AppConfig,
    type ConfigWarning,
    type PublicConfig,
    configWarning,
    createDefaultConfig,
    createPublicConfig,
} from "./schema";
import {
    type ResolvedProviderSecret,
    type SecretCipher,
    readSecretsFile,
    resolveSecrets,
    toProviderSecretStatuses,
} from "./secrets";

export type GlobalConfigStatus = "missing" | "loaded" | "migrated" | "corrupt" | "future";

export interface GlobalConfigState {
    config: AppConfig;
    /** 合并并保留未知字段后的对象；损坏或缺失时是默认配置。 */
    raw: Record<string, unknown>;
    status: GlobalConfigStatus;
    readOnly: boolean;
    warnings: ConfigWarning[];
}

function backupConfig(paths: ConfigPaths): boolean {
    try {
        copyFileSync(paths.configFile, paths.configBackupFile);
        return true;
    } catch {
        return false;
    }
}

/**
 * 读取全局配置：缺失时用默认值；损坏时备份为 config.json.bak 并回退；
 * v0 配置自动迁移到 v1 并写回；更高版本只读，绝不降级覆盖。
 */
export function readGlobalConfig(paths: ConfigPaths): GlobalConfigState {
    let rawText: string;
    try {
        rawText = readFileSync(paths.configFile, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return {
                config: createDefaultConfig(),
                raw: defaultRawConfig(),
                status: "missing",
                readOnly: false,
                warnings: [],
            };
        }
        return {
            config: createDefaultConfig(),
            raw: defaultRawConfig(),
            status: "corrupt",
            readOnly: false,
            warnings: [
                configWarning("CONFIG_READ_FAILED", `无法读取配置文件：${(error as Error).message}`, "config.json"),
            ],
        };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch (error) {
        const backedUp = backupConfig(paths);
        const warnings = [
            configWarning("CONFIG_CORRUPT", `config.json 不是合法 JSON，已回退默认配置：${(error as Error).message}`),
        ];
        if (!backedUp) {
            warnings.push(configWarning("CONFIG_BACKUP_FAILED", "损坏配置备份失败，原文件保持不变"));
        }
        return {
            config: createDefaultConfig(),
            raw: defaultRawConfig(),
            status: "corrupt",
            readOnly: false,
            warnings,
        };
    }

    let migration: ReturnType<typeof migrateConfig>;
    try {
        migration = migrateConfig(parsed);
    } catch (error) {
        const backedUp = backupConfig(paths);
        const message =
            error instanceof ConfigMigrationError ? error.message : `配置迁移失败：${(error as Error).message}`;
        const warnings = [configWarning("CONFIG_CORRUPT", `${message}，已回退默认配置`)];
        if (!backedUp) {
            warnings.push(configWarning("CONFIG_BACKUP_FAILED", "损坏配置备份失败，原文件保持不变"));
        }
        return {
            config: createDefaultConfig(),
            raw: defaultRawConfig(),
            status: "corrupt",
            readOnly: false,
            warnings,
        };
    }

    if (migration.future) {
        return {
            config: createDefaultConfig(),
            raw: {},
            status: "future",
            readOnly: true,
            warnings: migration.warnings,
        };
    }

    const resolved = resolveConfig({ global: migration.value });
    if (!resolved.valid) {
        const backedUp = backupConfig(paths);
        const warnings = [
            ...migration.warnings,
            ...resolved.warnings,
            configWarning("CONFIG_CORRUPT", "config.json 校验失败，已回退默认配置"),
        ];
        if (!backedUp) {
            warnings.push(configWarning("CONFIG_BACKUP_FAILED", "损坏配置备份失败，原文件保持不变"));
        }
        return {
            config: createDefaultConfig(),
            raw: defaultRawConfig(),
            status: "corrupt",
            readOnly: false,
            warnings,
        };
    }

    if (migration.migrated) {
        const warnings = [...migration.warnings, ...resolved.warnings];
        const backedUp = backupConfig(paths);
        if (!backedUp) {
            warnings.push(configWarning("CONFIG_BACKUP_FAILED", "迁移前备份失败，仍尝试写回新版本"));
        }
        try {
            writeGlobalConfig(paths, resolved.raw);
        } catch (error) {
            warnings.push(configWarning("CONFIG_WRITE_FAILED", `迁移后的配置写回失败：${(error as Error).message}`));
        }
        return {
            config: resolved.config,
            raw: resolved.raw,
            status: "migrated",
            readOnly: false,
            warnings,
        };
    }

    return {
        config: resolved.config,
        raw: resolved.raw,
        status: "loaded",
        readOnly: false,
        warnings: resolved.warnings,
    };
}

export function writeGlobalConfig(paths: ConfigPaths, value: unknown): void {
    atomicWriteFile(paths.configFile, `${JSON.stringify(value, null, 2)}\n`);
}

export interface LoadConfigOptions {
    home: string;
    env?: NodeJS.ProcessEnv;
    workspaceSettings?: unknown;
    sessionOverrides?: unknown;
    sessionSecrets?: Record<string, string>;
    cipher?: SecretCipher;
}

export interface LoadedConfig {
    config: AppConfig;
    raw: Record<string, unknown>;
    publicConfig: PublicConfig;
    secrets: Record<string, ResolvedProviderSecret>;
    warnings: ConfigWarning[];
    paths: ConfigPaths;
    status: GlobalConfigStatus;
    readOnly: boolean;
}

function dedupeWarnings(warnings: ConfigWarning[]): ConfigWarning[] {
    const seen = new Set<string>();
    return warnings.filter((warning) => {
        const key = `${warning.code}|${warning.path ?? ""}|${warning.message}`;
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}

/**
 * 一次性解析全局配置、工作区覆盖、环境变量、会话覆盖与密钥。
 * 返回的 publicConfig 只含掩码与来源，可直接交给渲染进程。
 */
export function loadConfig(options: LoadConfigOptions): LoadedConfig {
    const env = options.env ?? process.env;
    const paths = resolveConfigPaths(options.home);

    const globalState = readGlobalConfig(paths);
    const resolved = resolveConfig({
        global: globalState.raw,
        workspace: options.workspaceSettings,
        env,
        session: options.sessionOverrides,
    });

    const stored = readSecretsFile(paths.secretsFile);
    const resolvedSecrets = resolveSecrets({
        config: resolved.config,
        env,
        stored: stored.secrets.entries,
        ...(options.cipher ? { cipher: options.cipher } : {}),
        ...(options.sessionSecrets ? { sessionSecrets: options.sessionSecrets } : {}),
    });

    const publicConfig = createPublicConfig(resolved.config, toProviderSecretStatuses(resolvedSecrets.byProvider));

    return {
        config: resolved.config,
        raw: resolved.raw,
        publicConfig,
        secrets: resolvedSecrets.byProvider,
        warnings: dedupeWarnings([
            ...globalState.warnings,
            ...resolved.warnings,
            ...stored.warnings,
            ...resolvedSecrets.warnings,
        ]),
        paths,
        status: globalState.status,
        readOnly: globalState.readOnly,
    };
}

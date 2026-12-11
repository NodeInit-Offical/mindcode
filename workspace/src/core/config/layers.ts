import {
    type AppConfig,
    CONFIG_VERSION,
    type ConfigWarning,
    FORBIDDEN_CONFIG_KEYS,
    WORKSPACE_OVERRIDE_KEYS,
    appConfigSchema,
    configWarning,
    createDefaultConfig,
    formatIssues,
} from "./schema";

export type ConfigLayerName = "global" | "workspace" | "env" | "session";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/**
 * 配置合并规则：对象递归合并，数组整体替换（不做拼接），标量覆盖。
 */
export function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
        if (value === undefined) {
            continue;
        }
        const current = result[key];
        if (isPlainObject(current) && isPlainObject(value)) {
            result[key] = deepMerge(current, value);
        } else if (Array.isArray(value)) {
            result[key] = [...value];
        } else {
            result[key] = value;
        }
    }
    return result;
}

function dropKey(target: Record<string, unknown>, key: string): void {
    if (Object.hasOwn(target, key)) {
        delete target[key];
    }
}

/**
 * 在合并前清洗单个配置层：
 * - dataDir 只能由 MINDCODE_HOME 控制，任何层出现都丢弃；
 * - 工作区只能覆盖模型、权限、上下文、UI；
 * - telemetry 永远固定为 false；
 * - 会话层不允许改 version。
 */
export function sanitizeLayer(
    raw: unknown,
    layer: ConfigLayerName,
    warnings: ConfigWarning[],
): Record<string, unknown> {
    if (raw === undefined || raw === null) {
        return {};
    }
    if (!isPlainObject(raw)) {
        warnings.push(configWarning("CONFIG_LAYER_INVALID", `${layer} 配置必须是 JSON 对象，已忽略`));
        return {};
    }

    const result: Record<string, unknown> = { ...raw };

    if (Object.hasOwn(result, "dataDir")) {
        dropKey(result, "dataDir");
        warnings.push(
            configWarning("CONFIG_DATA_DIR_IGNORED", "dataDir 只能通过 MINDCODE_HOME 控制，配置层中的值已忽略"),
        );
    }

    if (Object.hasOwn(result, "telemetry") && result.telemetry !== false) {
        dropKey(result, "telemetry");
        warnings.push(configWarning("CONFIG_TELEMETRY_DISABLED", "v0.1 不提供遥测，telemetry 已强制为 false"));
    }

    if (layer === "workspace") {
        for (const key of Object.keys(result)) {
            if (!WORKSPACE_OVERRIDE_KEYS.has(key)) {
                dropKey(result, key);
                warnings.push(
                    configWarning("CONFIG_WORKSPACE_FORBIDDEN", `工作区 settings 不允许覆盖 ${key}，已忽略`, key),
                );
            }
        }
    }

    if (layer === "session") {
        if (Object.hasOwn(result, "version")) {
            dropKey(result, "version");
            warnings.push(configWarning("CONFIG_SESSION_VERSION_IGNORED", "会话覆盖不允许修改配置版本，已忽略"));
        }
    }

    return result;
}

function envText(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const value = env[name]?.trim();
    return value ? value : undefined;
}

function envEnum<T extends string>(
    env: NodeJS.ProcessEnv,
    name: string,
    allowed: readonly T[],
    warnings: ConfigWarning[],
): T | undefined {
    const value = envText(env, name);
    if (value === undefined) {
        return undefined;
    }
    if ((allowed as readonly string[]).includes(value)) {
        return value as T;
    }
    warnings.push(
        configWarning(
            "CONFIG_ENV_INVALID",
            `环境变量 ${name} 的值 ${JSON.stringify(value)} 无效，可选值：${allowed.join(" / ")}`,
            name,
        ),
    );
    return undefined;
}

function envBoolean(env: NodeJS.ProcessEnv, name: string, warnings: ConfigWarning[]): boolean | undefined {
    const value = envText(env, name)?.toLowerCase();
    if (value === undefined) {
        return undefined;
    }
    if (["1", "true", "yes", "on"].includes(value)) {
        return true;
    }
    if (["0", "false", "no", "off"].includes(value)) {
        return false;
    }
    warnings.push(configWarning("CONFIG_ENV_INVALID", `环境变量 ${name} 的值不是布尔值，已忽略`, name));
    return undefined;
}

function envNumber(
    env: NodeJS.ProcessEnv,
    name: string,
    min: number,
    max: number,
    warnings: ConfigWarning[],
    integer = false,
): number | undefined {
    const value = envText(env, name);
    if (value === undefined) {
        return undefined;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
        warnings.push(
            configWarning("CONFIG_ENV_INVALID", `环境变量 ${name} 的值必须在 ${min}–${max} 之间，已忽略`, name),
        );
        return undefined;
    }
    return parsed;
}

/**
 * 把 MINDCODE_* 环境变量转换成与 config.json 同构的覆盖层。
 * 非法值只告警并忽略，不阻断启动。
 */
export function envConfigLayer(env: NodeJS.ProcessEnv, warnings: ConfigWarning[]): Record<string, unknown> {
    const layer: Record<string, unknown> = {};

    if (envText(env, "MINDCODE_DATA_DIR") !== undefined) {
        warnings.push(
            configWarning(
                "CONFIG_DATA_DIR_IGNORED",
                "MINDCODE_DATA_DIR 已废弃；请使用 MINDCODE_HOME",
                "MINDCODE_DATA_DIR",
            ),
        );
    }

    const defaultProvider = envText(env, "MINDCODE_DEFAULT_PROVIDER");
    if (defaultProvider) {
        layer.defaultProvider = defaultProvider;
    }
    const defaultModel = envText(env, "MINDCODE_DEFAULT_MODEL");
    if (defaultModel) {
        layer.defaultModel = defaultModel;
    }

    const permissionMode = envEnum(env, "MINDCODE_PERMISSION_MODE", ["ask", "auto", "yolo"] as const, warnings);
    if (permissionMode) {
        layer.permissions = { mode: permissionMode };
    }

    const compactAt = envNumber(env, "MINDCODE_COMPACT_AT", 0.1, 0.95, warnings);
    const toolResultMaxChars = envNumber(env, "MINDCODE_TOOL_RESULT_MAX_CHARS", 200, 200_000, warnings, true);
    if (compactAt !== undefined || toolResultMaxChars !== undefined) {
        layer.context = {
            ...(compactAt !== undefined ? { compactAt } : {}),
            ...(toolResultMaxChars !== undefined ? { toolResultMaxChars } : {}),
        };
    }

    const theme = envEnum(env, "MINDCODE_THEME", ["system", "light", "dark"] as const, warnings);
    const density = envEnum(env, "MINDCODE_DENSITY", ["comfortable", "compact"] as const, warnings);
    const zoom = envNumber(env, "MINDCODE_ZOOM", 0.75, 2, warnings);
    if (theme !== undefined || density !== undefined || zoom !== undefined) {
        layer.ui = {
            ...(theme !== undefined ? { theme } : {}),
            ...(density !== undefined ? { density } : {}),
            ...(zoom !== undefined ? { zoom } : {}),
        };
    }

    const updatesEnabled = envBoolean(env, "MINDCODE_UPDATES_ENABLED", warnings);
    const updatesChannel = envEnum(env, "MINDCODE_UPDATES_CHANNEL", ["stable", "beta"] as const, warnings);
    if (updatesEnabled !== undefined || updatesChannel !== undefined) {
        layer.updates = {
            ...(updatesEnabled !== undefined ? { enabled: updatesEnabled } : {}),
            ...(updatesChannel !== undefined ? { channel: updatesChannel } : {}),
        };
    }

    const telemetry = envText(env, "MINDCODE_TELEMETRY");
    if (telemetry !== undefined && !["0", "false", "no", "off"].includes(telemetry.toLowerCase())) {
        warnings.push(configWarning("CONFIG_TELEMETRY_DISABLED", "v0.1 不提供遥测，MINDCODE_TELEMETRY 已忽略"));
    }

    return layer;
}

/**
 * 解析后的配置对象里重新放回 schema 未声明、但用户可能保留的未知字段。
 * 形似密钥的字段一律丢弃并告警，避免未来 schema 变更时把 Key 写回 config.json。
 */
export function preserveUnknownFields(
    raw: Record<string, unknown>,
    parsed: Record<string, unknown>,
    warnings: ConfigWarning[],
    prefix = "",
): Record<string, unknown> {
    const result: Record<string, unknown> = { ...parsed };

    for (const [key, value] of Object.entries(raw)) {
        const path = prefix ? `${prefix}.${key}` : key;
        const lowerKey = key.toLowerCase();
        const parsedValue = result[key];

        if (Object.hasOwn(result, key)) {
            if (isPlainObject(value) && isPlainObject(parsedValue)) {
                result[key] = preserveUnknownFields(value, parsedValue, warnings, path);
            }
            continue;
        }

        if (FORBIDDEN_CONFIG_KEYS.has(lowerKey)) {
            warnings.push(
                configWarning(
                    "CONFIG_SECRET_FIELD_DROPPED",
                    `${path} 疑似密钥字段，不得写入 config.json；请改用环境变量或安全存储`,
                    path,
                ),
            );
            continue;
        }

        if (lowerKey === "datadir") {
            warnings.push(
                configWarning("CONFIG_DATA_DIR_IGNORED", `${path} 只能通过 MINDCODE_HOME 控制，已忽略`, path),
            );
            continue;
        }

        result[key] = value;
        warnings.push(configWarning("CONFIG_UNKNOWN_FIELD", `未知配置字段 ${path} 已保留`, path));
    }

    return result;
}

export interface ResolveConfigInput {
    global?: unknown;
    workspace?: unknown;
    env?: NodeJS.ProcessEnv;
    session?: unknown;
}

export interface ResolvedConfig {
    config: AppConfig;
    /** 合并、校验并保留未知字段后的对象，可直接落盘。 */
    raw: Record<string, unknown>;
    warnings: ConfigWarning[];
    valid: boolean;
}

/**
 * 分层优先级：内置默认 < 全局 < 工作区 < 环境变量 < 会话显式覆盖。
 */
export function resolveConfig(input: ResolveConfigInput = {}): ResolvedConfig {
    const warnings: ConfigWarning[] = [];
    const merged = [
        sanitizeLayer(input.global, "global", warnings),
        sanitizeLayer(input.workspace, "workspace", warnings),
        envConfigLayer(input.env ?? {}, warnings),
        sanitizeLayer(input.session, "session", warnings),
    ].reduce<Record<string, unknown>>((accumulator, layer) => deepMerge(accumulator, layer), {
        ...structuredClone(createDefaultConfig()),
    });

    const parsed = appConfigSchema.safeParse(merged);
    if (!parsed.success) {
        warnings.push(configWarning("CONFIG_INVALID", `配置校验失败：${formatIssues(parsed.error)}`));
        return {
            config: createDefaultConfig(),
            raw: structuredClone({ ...createDefaultConfig() }),
            warnings,
            valid: false,
        };
    }

    const raw = preserveUnknownFields(merged, parsed.data as unknown as Record<string, unknown>, warnings);

    if (!Object.hasOwn(parsed.data.providers, parsed.data.defaultProvider)) {
        warnings.push(
            configWarning(
                "CONFIG_PROVIDER_MISSING",
                `默认 Provider ${parsed.data.defaultProvider} 不在 providers 中`,
                "defaultProvider",
            ),
        );
    }

    return {
        config: parsed.data,
        raw,
        warnings,
        valid: true,
    };
}

/** 把默认配置还原成可写入 config.json 的普通对象。 */
export function defaultRawConfig(): Record<string, unknown> {
    return structuredClone(DEFAULT_RAW_CONFIG);
}

const DEFAULT_RAW_CONFIG: Record<string, unknown> = structuredClone(createDefaultConfig()) as unknown as Record<
    string,
    unknown
>;

export const CONFIG_SCHEMA_VERSION = CONFIG_VERSION;

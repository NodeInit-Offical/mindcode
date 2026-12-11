import type { AppInfo, AppPreferences, ConfigSnapshot, PublicConfigView } from "../../shared/ipc";
import { redact } from "../../util/redact";

export interface DiagnosticsRuntime {
    electron?: string;
    chromium?: string;
    node?: string;
    osPlatform?: string;
    osRelease?: string;
    osArch?: string;
}

export interface DiagnosticsReportInput {
    appInfo: AppInfo;
    config: ConfigSnapshot;
    preferences: AppPreferences;
    runtime: DiagnosticsRuntime;
    workspaceCount?: number;
    generatedAt?: Date;
}

export interface DiagnosticsProviderView {
    type: string;
    baseUrl?: string;
    models: string[];
    modelSettings: Record<string, unknown>;
    apiKeyEnv?: string;
    enabled: boolean;
    apiKeyConfigured: boolean;
    apiKeySource: string;
}

export interface DiagnosticsReport {
    schemaVersion: 1;
    generatedAt: string;
    app: {
        name: string;
        version: string;
        platform: string;
        ipcVersion: number;
        dataDir: string;
    };
    runtime: DiagnosticsRuntime;
    preferences: AppPreferences;
    workspaceCount: number;
    config: {
        status: string;
        readOnly: boolean;
        warnings: Array<{ code: string; message: string; path?: string }>;
        data: {
            version: number;
            defaultProvider: string;
            defaultModel: string;
            providers: Record<string, DiagnosticsProviderView>;
            permissions: PublicConfigView["permissions"];
            context: PublicConfigView["context"];
            ui: PublicConfigView["ui"];
            updates: PublicConfigView["updates"];
            telemetry: false;
        };
    };
    notes: string[];
}

function sanitizeBaseUrl(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }
    try {
        const url = new URL(value);
        if (url.username || url.password) {
            url.username = "";
            url.password = "";
            return url.toString();
        }
        return value;
    } catch {
        return value;
    }
}

function sanitizeProviders(config: PublicConfigView): Record<string, DiagnosticsProviderView> {
    const providers: Record<string, DiagnosticsProviderView> = {};
    for (const [id, provider] of Object.entries(config.providers)) {
        const baseUrl = sanitizeBaseUrl(provider.baseUrl);
        providers[id] = {
            type: provider.type,
            ...(baseUrl ? { baseUrl } : {}),
            models: [...provider.models],
            modelSettings: structuredClone(provider.modelSettings),
            ...(provider.apiKeyEnv ? { apiKeyEnv: provider.apiKeyEnv } : {}),
            enabled: provider.enabled,
            apiKeyConfigured: provider.apiKeySource !== "none" && provider.apiKeySource !== "unavailable",
            apiKeySource: provider.apiKeySource,
        };
    }
    return providers;
}

/**
 * 生成可分享的诊断数据：只含公开配置、版本、偏好与告警。
 * 不含 API Key、密钥掩码、会话正文、工具输出或工作区文件内容。
 */
export function buildDiagnosticsReport(input: DiagnosticsReportInput): DiagnosticsReport {
    const config = input.config.config;
    return {
        schemaVersion: 1,
        generatedAt: (input.generatedAt ?? new Date()).toISOString(),
        app: {
            name: input.appInfo.name,
            version: input.appInfo.version,
            platform: input.appInfo.platform,
            ipcVersion: input.appInfo.ipcVersion,
            dataDir: input.appInfo.dataDir,
        },
        runtime: { ...input.runtime },
        preferences: { ...input.preferences },
        workspaceCount: input.workspaceCount ?? 0,
        config: {
            status: input.config.status,
            readOnly: input.config.readOnly,
            warnings: input.config.warnings.map((warning) => ({
                code: warning.code,
                message: warning.message,
                ...(warning.path ? { path: warning.path } : {}),
            })),
            data: {
                version: config.version,
                defaultProvider: config.defaultProvider,
                defaultModel: config.defaultModel,
                providers: sanitizeProviders(config),
                permissions: structuredClone(config.permissions),
                context: structuredClone(config.context),
                ui: structuredClone(config.ui),
                updates: structuredClone(config.updates),
                telemetry: false,
            },
        },
        notes: [
            "本报告不含 API Key、会话正文或工具输出。",
            "配置中的密钥只记录来源类型，不含任何掩码或明文。",
            "工作区内容未包含；workspaceCount 仅为注册表数量。",
        ],
    };
}

/** 序列化并再次做通用脱敏，防止未来字段误带敏感内容。 */
export function serializeDiagnosticsReport(report: DiagnosticsReport, knownSecrets: string[] = []): string {
    return `${redact(JSON.stringify(report, null, 2), knownSecrets)}\n`;
}

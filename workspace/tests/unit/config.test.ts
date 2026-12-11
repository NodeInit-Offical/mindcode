import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    CONFIG_VERSION,
    type ConfigWarningCode,
    createDefaultConfig,
    createPublicConfig,
    readGlobalConfig,
    resolveConfig,
    resolveConfigPaths,
    writeGlobalConfig,
} from "../../src/core/config";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-config-"));
    temporaryDirectories.push(directory);
    return directory;
}

function warningCodes(codes: ConfigWarningCode[]): (actual: { code: ConfigWarningCode }) => boolean {
    return (warning) => codes.includes(warning.code);
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("配置分层", () => {
    it("按默认 < 全局 < 工作区 < 环境变量 < 会话覆盖取值", () => {
        const resolved = resolveConfig({
            global: {
                defaultProvider: "custom",
                defaultModel: "global-model",
                providers: {
                    custom: {
                        type: "openai-compatible",
                        baseUrl: "https://example.com/v1",
                        models: ["global-model"],
                    },
                },
                ui: { theme: "light" },
            },
            workspace: {
                defaultModel: "workspace-model",
                ui: { theme: "system" },
            },
            env: {
                MINDCODE_DEFAULT_MODEL: "env-model",
                MINDCODE_THEME: "dark",
            },
            session: {
                defaultModel: "session-model",
            },
        });

        expect(resolved.valid).toBe(true);
        expect(resolved.config.defaultModel).toBe("session-model");
        expect(resolved.config.ui.theme).toBe("dark");
        expect(resolved.config.providers.custom.models).toEqual(["global-model"]);
    });

    it("数组整体替换，不做拼接", () => {
        const resolved = resolveConfig({
            global: {
                providers: {
                    custom: {
                        type: "openai-compatible",
                        baseUrl: "https://example.com/v1",
                        models: ["a", "b"],
                    },
                },
            },
            workspace: {
                providers: {
                    custom: { models: ["c"] },
                },
            },
        });

        expect(resolved.config.providers.custom.models).toEqual(["c"]);
        expect(resolved.config.providers.custom.baseUrl).toBe("https://example.com/v1");
    });

    it("环境变量覆盖合法值", () => {
        const resolved = resolveConfig({
            env: {
                MINDCODE_DEFAULT_MODEL: "deepseek-reasoner",
                MINDCODE_PERMISSION_MODE: "auto",
                MINDCODE_ZOOM: "1.25",
                MINDCODE_THEME: "light",
            },
        });

        expect(resolved.config.defaultModel).toBe("deepseek-reasoner");
        expect(resolved.config.permissions.mode).toBe("auto");
        expect(resolved.config.ui.zoom).toBe(1.25);
        expect(resolved.config.ui.theme).toBe("light");
    });

    it("非法环境变量只告警并忽略", () => {
        const resolved = resolveConfig({
            env: {
                MINDCODE_ZOOM: "999",
                MINDCODE_THEME: "neon",
                MINDCODE_PERMISSION_MODE: "yolo?",
                MINDCODE_TOOL_RESULT_MAX_CHARS: "1.5",
            },
        });

        expect(resolved.config.ui.zoom).toBe(1);
        expect(resolved.config.ui.theme).toBe("system");
        expect(resolved.config.permissions.mode).toBe("ask");
        expect(resolved.config.context.toolResultMaxChars).toBe(4000);
        expect(resolved.warnings.filter(warningCodes(["CONFIG_ENV_INVALID"]))).toHaveLength(4);
    });

    it("工作区不能覆盖 dataDir、版本、更新与遥测", () => {
        const resolved = resolveConfig({
            workspace: {
                dataDir: "D:/evil",
                version: 1,
                updates: { enabled: true },
                telemetry: true,
                ui: { theme: "dark" },
            },
        });

        expect(resolved.raw.dataDir).toBeUndefined();
        expect(resolved.config.updates.enabled).toBe(false);
        expect(resolved.config.telemetry).toBe(false);
        expect(resolved.config.ui.theme).toBe("dark");
        expect(resolved.warnings.some((warning) => warning.code === "CONFIG_DATA_DIR_IGNORED")).toBe(true);
        expect(resolved.warnings.some((warning) => warning.code === "CONFIG_WORKSPACE_FORBIDDEN")).toBe(true);
        expect(resolved.warnings.some((warning) => warning.code === "CONFIG_TELEMETRY_DISABLED")).toBe(true);
    });

    it("保留未知字段并告警", () => {
        const resolved = resolveConfig({
            global: {
                customFlag: { nested: true },
                providers: {
                    deepseek: { customOption: "keep" },
                },
            },
        });

        expect(resolved.raw.customFlag).toEqual({ nested: true });
        expect((resolved.raw.providers as Record<string, Record<string, unknown>>).deepseek.customOption).toBe("keep");
        expect(resolved.warnings.filter(warningCodes(["CONFIG_UNKNOWN_FIELD"]))).toHaveLength(2);
    });

    it("丢弃疑似密钥字段，不写回配置", () => {
        const resolved = resolveConfig({
            global: {
                apiKey: "sk-top-level-secret",
                providers: {
                    deepseek: {
                        type: "openai-compatible",
                        baseUrl: "https://example.com/v1",
                        models: ["deepseek-chat"],
                        apiKey: "sk-provider-secret",
                    },
                },
            },
        });

        const serialized = JSON.stringify(resolved.raw);
        expect(serialized).not.toContain("sk-top-level-secret");
        expect(serialized).not.toContain("sk-provider-secret");
        expect(resolved.warnings.filter(warningCodes(["CONFIG_SECRET_FIELD_DROPPED"]))).toHaveLength(2);
    });

    it("遥测在配置层被强制关闭", () => {
        const resolved = resolveConfig({ global: { telemetry: true } });

        expect(resolved.config.telemetry).toBe(false);
        expect(resolved.warnings.some((warning) => warning.code === "CONFIG_TELEMETRY_DISABLED")).toBe(true);
    });

    it("公开配置只含掩码与来源", () => {
        const config = resolveConfig({}).config;
        const publicConfig = createPublicConfig(config, {
            deepseek: { masked: "sk-****abcd", source: "env" },
        });

        expect(publicConfig.providers.deepseek.apiKeyMasked).toBe("sk-****abcd");
        expect(publicConfig.providers.deepseek.apiKeySource).toBe("env");
        expect(Object.hasOwn(publicConfig.providers.deepseek, "apiKey")).toBe(false);
        expect(JSON.stringify(publicConfig)).not.toContain("sk-real-secret");
    });

    it("公开配置掩码代理密码但保留主机", () => {
        const resolved = resolveConfig({
            global: {
                providers: {
                    hedu: {
                        type: "openai-compatible",
                        baseUrl: "https://token.example.com/v1",
                        models: ["deepseek-v4-flash"],
                        proxyUrl: "http://user:topsecret@127.0.0.1:7890",
                    },
                },
            },
        });

        expect(resolved.valid).toBe(true);
        const publicConfig = createPublicConfig(resolved.config, {});
        expect(publicConfig.providers.hedu.proxyUrl).toBe("http://user:[REDACTED]@127.0.0.1:7890");
        expect(JSON.stringify(publicConfig)).not.toContain("topsecret");
    });

    it("解析模型元数据并在公开视图中原样保留", () => {
        const resolved = resolveConfig({
            global: {
                defaultProvider: "hedu",
                defaultModel: "deepseek-v4-flash",
                providers: {
                    hedu: {
                        type: "openai-compatible",
                        baseUrl: "https://token.example.com/v1",
                        models: ["deepseek-v4-flash"],
                        modelSettings: {
                            "deepseek-v4-flash": {
                                contextWindow: 1_000_000,
                                reasoningEffort: "max",
                                modalities: { input: ["text", "image"], output: ["text"] },
                            },
                        },
                    },
                },
            },
        });

        expect(resolved.valid).toBe(true);
        const settings = resolved.config.providers.hedu.modelSettings["deepseek-v4-flash"];
        expect(settings.contextWindow).toBe(1_000_000);
        expect(settings.reasoningEffort).toBe("max");
        expect(settings.modalities).toEqual({ input: ["text", "image"], output: ["text"] });

        const publicConfig = createPublicConfig(resolved.config);
        expect(publicConfig.providers.hedu.modelSettings["deepseek-v4-flash"].contextWindow).toBe(1_000_000);
    });

    it("模型元数据拒绝非法上下文窗口与无效推理档位", () => {
        const resolved = resolveConfig({
            global: {
                providers: {
                    broken: {
                        type: "openai-compatible",
                        baseUrl: "https://token.example.com/v1",
                        models: ["m"],
                        modelSettings: {
                            m: { contextWindow: 12, reasoningEffort: "turbo" },
                        },
                    },
                },
            },
        });

        expect(resolved.valid).toBe(false);
        expect(resolved.warnings.some((warning) => warning.code === "CONFIG_INVALID")).toBe(true);
    });
});

describe("配置文件读取、迁移与回退", () => {
    it("缺失配置时返回默认值且不创建文件", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const state = readGlobalConfig(paths);

        expect(state.status).toBe("missing");
        expect(state.config).toEqual(createDefaultConfig());
        expect(existsSync(paths.configFile)).toBe(false);
        expect(existsSync(paths.configBackupFile)).toBe(false);
    });

    it("v0 配置自动迁移到 v1 并备份原文件", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeFileSync(
            paths.configFile,
            JSON.stringify({
                defaultProvider: "deepseek",
                defaultModel: "deepseek-chat",
                permissionMode: "auto",
                theme: "dark",
                legacyFlag: true,
            }),
            "utf8",
        );

        const state = readGlobalConfig(paths);

        expect(state.status).toBe("migrated");
        expect(state.config.version).toBe(CONFIG_VERSION);
        expect(state.config.permissions.mode).toBe("auto");
        expect(state.config.ui.theme).toBe("dark");
        expect(existsSync(paths.configBackupFile)).toBe(true);
        expect(state.warnings.some((warning) => warning.code === "CONFIG_MIGRATED")).toBe(true);

        const written = JSON.parse(readFileSync(paths.configFile, "utf8"));
        expect(written.version).toBe(1);
        expect(written.permissionMode).toBeUndefined();
        expect(written.theme).toBeUndefined();
        expect(written.permissions.mode).toBe("auto");
        expect(written.ui.theme).toBe("dark");
        expect(written.legacyFlag).toBe(true);
    });

    it("JSON 损坏时备份并回退默认配置", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeFileSync(paths.configFile, "{ not-json", "utf8");

        const state = readGlobalConfig(paths);

        expect(state.status).toBe("corrupt");
        expect(state.config).toEqual(createDefaultConfig());
        expect(existsSync(paths.configBackupFile)).toBe(true);
        expect(readFileSync(paths.configBackupFile, "utf8")).toBe("{ not-json");
        expect(state.warnings.some((warning) => warning.code === "CONFIG_CORRUPT")).toBe(true);
    });

    it("schema 校验失败时备份并回退默认配置", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeFileSync(paths.configFile, JSON.stringify({ version: 1, ui: { zoom: 99 } }), "utf8");

        const state = readGlobalConfig(paths);

        expect(state.status).toBe("corrupt");
        expect(state.config.ui.zoom).toBe(1);
        expect(existsSync(paths.configBackupFile)).toBe(true);
        expect(state.warnings.some((warning) => warning.code === "CONFIG_INVALID")).toBe(true);
    });

    it("更高版本配置只读，不降级覆盖", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const original = `${JSON.stringify({ version: 99, ui: { theme: "dark" } }, null, 2)}\n`;
        writeFileSync(paths.configFile, original, "utf8");

        const state = readGlobalConfig(paths);

        expect(state.status).toBe("future");
        expect(state.readOnly).toBe(true);
        expect(state.warnings.some((warning) => warning.code === "CONFIG_FUTURE_VERSION")).toBe(true);
        expect(readFileSync(paths.configFile, "utf8")).toBe(original);
        expect(existsSync(paths.configBackupFile)).toBe(false);
    });

    it("写入后读取为 loaded，且不留临时文件", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const config = { ...createDefaultConfig(), ui: { ...createDefaultConfig().ui, theme: "dark" } };
        writeGlobalConfig(paths, { ...config, customField: "kept" });

        const state = readGlobalConfig(paths);

        expect(state.status).toBe("loaded");
        expect(state.config.ui.theme).toBe("dark");
        expect(state.raw.customField).toBe("kept");
        expect(readdirSync(home).filter((name) => name.endsWith(".tmp"))).toHaveLength(0);
    });
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    ConfigError,
    type SecretCipher,
    readSecretsFile,
    resolveConfigPaths,
    updateGlobalConfig,
    writeGlobalConfig,
} from "../../src/core/config";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-config-update-"));
    temporaryDirectories.push(directory);
    return directory;
}

class FakeCipher implements SecretCipher {
    isAvailable(): boolean {
        return true;
    }

    encrypt(plainText: string): string {
        return Buffer.from(`enc:${plainText}`, "utf8").toString("base64");
    }

    decrypt(cipherText: string): string {
        return Buffer.from(cipherText, "base64").toString("utf8").slice(4);
    }
}

class UnavailableCipher extends FakeCipher {
    isAvailable(): boolean {
        return false;
    }
}

function homeWithConfig(): string {
    const home = createTemporaryDirectory();
    writeGlobalConfig(resolveConfigPaths(home), {
        version: 1,
        defaultProvider: "hedu",
        defaultModel: "deepseek-v4-flash",
        customTop: { keep: true },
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
                apiKeyEnv: "HEDU_API_KEY",
                enabled: true,
                extraProvider: { note: "keep" },
            },
        },
        permissions: { mode: "ask", allowPaths: [], allow: [], deny: [] },
        context: { compactAt: 0.75, toolResultMaxChars: 4000 },
        ui: { theme: "system", density: "comfortable", zoom: 1 },
        updates: { enabled: false, channel: "stable" },
        telemetry: false,
        extraTop: "keep",
    });
    return home;
}

function readWrittenConfig(home: string): Record<string, unknown> {
    return JSON.parse(readFileSync(resolveConfigPaths(home).configFile, "utf8")) as Record<string, unknown>;
}

function expectConfigError(run: () => unknown, code: string, path?: string): void {
    try {
        run();
        throw new Error("应当抛出 ConfigError");
    } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        const configError = error as ConfigError;
        expect(configError.code).toBe(code);
        if (path) {
            expect(configError.path).toBe(path);
        }
    }
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("全局配置更新", () => {
    it("只修改已知字段，保留未知字段与模型元数据", () => {
        const home = homeWithConfig();

        updateGlobalConfig(resolveConfigPaths(home), {
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    baseUrl: "https://api.changed.example/v1",
                    models: ["deepseek-v4-flash", "deepseek-chat", "deepseek-v4-flash"],
                },
            },
        });

        const written = readWrittenConfig(home);
        const provider = (written.providers as Record<string, Record<string, unknown>>).hedu;
        expect(written.extraTop).toBe("keep");
        expect(written.customTop).toEqual({ keep: true });
        expect(provider.extraProvider).toEqual({ note: "keep" });
        expect(provider.baseUrl).toBe("https://api.changed.example/v1");
        expect(provider.models).toEqual(["deepseek-v4-flash", "deepseek-chat"]);
        expect(provider.modelSettings).toMatchObject({
            "deepseek-v4-flash": {
                contextWindow: 1_000_000,
                reasoningEffort: "max",
            },
        });
    });

    it("拒绝不存在的默认 Provider、未知 Provider 与不在列表中的默认模型", () => {
        const home = homeWithConfig();
        const paths = resolveConfigPaths(home);

        expectConfigError(() => updateGlobalConfig(paths, { defaultProvider: "ghost" }), "E_CONFIG_INVALID");
        expectConfigError(
            () => updateGlobalConfig(paths, { providers: { ghost: { enabled: false } } }),
            "E_CONFIG_NOT_FOUND",
        );
        expectConfigError(
            () => updateGlobalConfig(paths, { defaultModel: "ghost-model" }),
            "E_CONFIG_INVALID",
            "defaultModel",
        );
    });

    it("默认 Provider 被停用或模型列表为空时拒绝保存", () => {
        const home = homeWithConfig();
        const paths = resolveConfigPaths(home);

        expectConfigError(
            () => updateGlobalConfig(paths, { providers: { hedu: { enabled: false } } }),
            "E_CONFIG_INVALID",
            "defaultProvider",
        );
        expectConfigError(
            () => updateGlobalConfig(paths, { providers: { hedu: { models: [] } } }),
            "E_CONFIG_INVALID",
            "defaultProvider",
        );
    });

    it("配置来自更高版本时保持只读并拒绝写入", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeGlobalConfig(paths, { version: 99, providers: {} });
        const before = readFileSync(paths.configFile, "utf8");

        expectConfigError(
            () => updateGlobalConfig(paths, { defaultProvider: "hedu" }),
            "E_CONFIG_READONLY",
            "config.json",
        );
        expect(readFileSync(paths.configFile, "utf8")).toBe(before);
    });

    it("保存与清除密钥只写入安全存储，不写 config.json", () => {
        const home = homeWithConfig();
        const paths = resolveConfigPaths(home);
        const cipher = new FakeCipher();

        updateGlobalConfig(
            paths,
            { apiKey: { providerId: "hedu", action: "set", value: "sk-live-secret" } },
            {
                cipher,
            },
        );

        const stored = readSecretsFile(paths.secretsFile).secrets.entries.hedu;
        expect(stored).toBeDefined();
        expect(stored).not.toContain("sk-live-secret");
        expect(cipher.decrypt(stored as string)).toBe("sk-live-secret");
        expect(readFileSync(paths.configFile, "utf8")).not.toContain("sk-live-secret");

        updateGlobalConfig(paths, { apiKey: { providerId: "hedu", action: "clear" } }, { cipher });
        expect(readSecretsFile(paths.secretsFile).secrets.entries).not.toHaveProperty("hedu");
    });

    it("安全存储不可用时失败且不写入任何部分配置", () => {
        const home = homeWithConfig();
        const paths = resolveConfigPaths(home);
        const before = readFileSync(paths.configFile, "utf8");

        expectConfigError(
            () =>
                updateGlobalConfig(
                    paths,
                    {
                        defaultModel: "deepseek-v4-flash",
                        apiKey: { providerId: "hedu", action: "set", value: "sk-live-secret" },
                    },
                    { cipher: new UnavailableCipher() },
                ),
            "E_CONFIG_SECRET_UNAVAILABLE",
            "apiKey",
        );

        expect(readFileSync(paths.configFile, "utf8")).toBe(before);
    });
});

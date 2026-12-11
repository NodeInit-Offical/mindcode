import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type SecretCipher, resolveConfigPaths, saveProviderSecret, writeGlobalConfig } from "../../src/core/config";
import type { FetchLike } from "../../src/core/providers/types";
import { ConfigBridge } from "../../src/main/config/bridge";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-config-bridge-"));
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

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function writeHeduConfig(home: string): void {
    const paths = resolveConfigPaths(home);
    writeGlobalConfig(paths, {
        version: 1,
        defaultProvider: "hedu",
        defaultModel: "deepseek-v4-flash",
        providers: {
            hedu: {
                type: "openai-compatible",
                baseUrl: "https://token.example.com/v1",
                models: ["deepseek-v4-flash"],
                apiKeyEnv: "HEDU_API_KEY",
                modelSettings: {
                    "deepseek-v4-flash": {
                        contextWindow: 1_000_000,
                        reasoningEffort: "max",
                        modalities: { input: ["text", "image"], output: ["text"] },
                    },
                },
            },
        },
    });
}

const SSE = [
    'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}',
    "",
    'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
].join("\n");

describe("主进程配置桥", () => {
    it("公开视图只含掩码，并保留模型元数据", () => {
        const home = createTemporaryDirectory();
        const cipher = new FakeCipher();
        writeHeduConfig(home);
        saveProviderSecret(resolveConfigPaths(home), "hedu", "sk-test-secret", cipher);

        const bridge = new ConfigBridge({ home, env: {}, cipher });
        const snapshot = bridge.getSnapshot();

        expect(snapshot.status).toBe("loaded");
        expect(snapshot.config.defaultProvider).toBe("hedu");
        expect(snapshot.config.providers.hedu.apiKeySource).toBe("keychain");
        expect(snapshot.config.providers.hedu.apiKeyMasked).toBe("sk-****cret");
        expect(snapshot.config.providers.hedu.modelSettings["deepseek-v4-flash"].contextWindow).toBe(1_000_000);
        expect(JSON.stringify(snapshot)).not.toContain("sk-test-secret");
    });

    it("连接测试使用真实适配器，发送 reasoning_effort 并返回延迟", async () => {
        const home = createTemporaryDirectory();
        const cipher = new FakeCipher();
        writeHeduConfig(home);
        saveProviderSecret(resolveConfigPaths(home), "hedu", "sk-test-secret", cipher);

        let body: Record<string, unknown> = {};
        let authorization = "";
        const fetchImpl: FetchLike = async (_input, init) => {
            body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            authorization = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
            return new Response(SSE, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
            });
        };

        const bridge = new ConfigBridge({ home, env: {}, cipher, fetch: fetchImpl, timeoutMs: 5_000 });
        const result = await bridge.testProvider({ providerId: "hedu" });

        expect(result).toMatchObject({
            ok: true,
            providerId: "hedu",
            model: "deepseek-v4-flash",
            outputChars: 3,
        });
        expect(body.reasoning_effort).toBe("max");
        expect(body.max_tokens).toBe(128);
        expect(authorization).toBe("Bearer sk-test-secret");
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it("缺少密钥时返回 E_CONFIG 且不发起请求", async () => {
        const home = createTemporaryDirectory();
        writeHeduConfig(home);
        let called = false;
        const fetchImpl: FetchLike = async () => {
            called = true;
            return new Response(SSE, { status: 200 });
        };

        const bridge = new ConfigBridge({ home, env: {}, cipher: new FakeCipher(), fetch: fetchImpl });
        const result = await bridge.testProvider({ providerId: "hedu" });

        expect(result.ok).toBe(false);
        expect(result.code).toBe("E_CONFIG");
        expect(called).toBe(false);
    });

    it("update 保存后刷新公开快照并保留模型元数据", () => {
        const home = createTemporaryDirectory();
        const cipher = new FakeCipher();
        writeHeduConfig(home);
        saveProviderSecret(resolveConfigPaths(home), "hedu", "sk-test-secret", cipher);

        const bridge = new ConfigBridge({ home, env: {}, cipher });
        const snapshot = bridge.update({
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    baseUrl: "https://api.changed.example/v1",
                    models: ["deepseek-v4-flash", "deepseek-chat"],
                },
            },
        });

        expect(snapshot.config.providers.hedu.baseUrl).toBe("https://api.changed.example/v1");
        expect(snapshot.config.providers.hedu.models).toEqual(["deepseek-v4-flash", "deepseek-chat"]);
        expect(snapshot.config.providers.hedu.modelSettings["deepseek-v4-flash"].contextWindow).toBe(1_000_000);
        expect(snapshot.config.providers.hedu.apiKeySource).toBe("keychain");
        expect(JSON.stringify(snapshot)).not.toContain("sk-test-secret");

        const reloaded = new ConfigBridge({ home, env: {}, cipher }).getSnapshot();
        expect(reloaded.config.providers.hedu.baseUrl).toBe("https://api.changed.example/v1");
    });

    it("update 支持设置与清除密钥且不回传明文", () => {
        const home = createTemporaryDirectory();
        const cipher = new FakeCipher();
        writeHeduConfig(home);
        const bridge = new ConfigBridge({ home, env: {}, cipher });

        const saved = bridge.update({
            apiKey: { providerId: "hedu", action: "set", value: "sk-updated-secret" },
        });
        expect(saved.config.providers.hedu.apiKeySource).toBe("keychain");
        expect(saved.config.providers.hedu.apiKeyMasked).toBe("sk-****cret");
        expect(JSON.stringify(saved)).not.toContain("sk-updated-secret");

        const cleared = bridge.update({ apiKey: { providerId: "hedu", action: "clear" } });
        expect(cleared.config.providers.hedu.apiKeySource).toBe("none");
        expect(cleared.config.providers.hedu.apiKeyMasked).toBeNull();
    });
});

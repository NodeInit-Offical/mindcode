import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    type SecretCipher,
    SecretStorageUnavailableError,
    createDefaultConfig,
    loadConfig,
    readSecretsFile,
    resolveConfig,
    resolveConfigPaths,
    resolveSecrets,
    saveProviderSecret,
    writeGlobalConfig,
    writeSecretsFile,
} from "../../src/core/config";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-secrets-"));
    temporaryDirectories.push(directory);
    return directory;
}

class FakeCipher implements SecretCipher {
    available = true;
    failDecrypt = false;

    isAvailable(): boolean {
        return this.available;
    }

    encrypt(plainText: string): string {
        return Buffer.from(`enc:${plainText}`, "utf8").toString("base64");
    }

    decrypt(cipherText: string): string {
        if (this.failDecrypt) {
            throw new Error("decrypt failed");
        }
        const decoded = Buffer.from(cipherText, "base64").toString("utf8");
        if (!decoded.startsWith("enc:")) {
            throw new Error("invalid ciphertext");
        }
        return decoded.slice(4);
    }

    describe(): string {
        return "fake";
    }
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function defaultConfigWithProvider() {
    return resolveConfig({}).config;
}

describe("密钥存储", () => {
    it("加密后落盘，文件中不出现明文", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const cipher = new FakeCipher();
        const secret = "sk-test-secret-123456789";

        saveProviderSecret(paths, "deepseek", secret, cipher);

        const fileContent = readFileSync(paths.secretsFile, "utf8");
        expect(fileContent).not.toContain(secret);
        const stored = readSecretsFile(paths.secretsFile);
        expect(Object.keys(stored.secrets.entries)).toEqual(["deepseek"]);
    });

    it("环境变量优先于会话与安全存储", () => {
        const cipher = new FakeCipher();
        const config = defaultConfigWithProvider();
        const stored = {
            deepseek: cipher.encrypt("sk-stored-secret-0000"),
        };

        const resolved = resolveSecrets({
            config,
            env: { DEEPSEEK_API_KEY: "sk-env-secret-1111" },
            stored,
            cipher,
            sessionSecrets: { deepseek: "sk-session-secret-2222" },
        });

        expect(resolved.byProvider.deepseek.source).toBe("env");
        expect(resolved.byProvider.deepseek.value).toBe("sk-env-secret-1111");
        expect(resolved.byProvider.deepseek.masked).toBe("sk-****1111");
    });

    it("无环境变量时使用会话密钥，再退回安全存储", () => {
        const cipher = new FakeCipher();
        const config = defaultConfigWithProvider();
        const stored = {
            deepseek: cipher.encrypt("sk-stored-secret-0000"),
        };

        const session = resolveSecrets({
            config,
            env: {},
            stored,
            cipher,
            sessionSecrets: { deepseek: "sk-session-secret-2222" },
        });
        expect(session.byProvider.deepseek.source).toBe("session");

        const keychain = resolveSecrets({
            config,
            env: {},
            stored,
            cipher,
        });
        expect(keychain.byProvider.deepseek.source).toBe("keychain");
        expect(keychain.byProvider.deepseek.value).toBe("sk-stored-secret-0000");
    });

    it("安全存储不可用时拒绝写入，不落明文", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const cipher = new FakeCipher();
        cipher.available = false;

        expect(() => saveProviderSecret(paths, "deepseek", "sk-should-not-write", cipher)).toThrow(
            SecretStorageUnavailableError,
        );
        expect(existsSync(paths.secretsFile)).toBe(false);
    });

    it("安全存储不可用时仍可使用环境变量", () => {
        const cipher = new FakeCipher();
        cipher.available = false;
        const config = defaultConfigWithProvider();

        const resolved = resolveSecrets({
            config,
            env: { DEEPSEEK_API_KEY: "sk-env-only" },
            stored: {},
            cipher,
        });

        expect(resolved.byProvider.deepseek.source).toBe("env");
        expect(resolved.byProvider.deepseek.value).toBe("sk-env-only");
    });

    it("已存密钥在安全存储不可用时标记为 unavailable", () => {
        const cipher = new FakeCipher();
        const config = defaultConfigWithProvider();
        const stored = {
            deepseek: cipher.encrypt("sk-stored-secret-0000"),
        };
        cipher.available = false;

        const resolved = resolveSecrets({ config, env: {}, stored, cipher });

        expect(resolved.byProvider.deepseek.source).toBe("unavailable");
        expect(resolved.byProvider.deepseek.value).toBeNull();
        expect(resolved.warnings.some((warning) => warning.code === "SECRET_STORAGE_UNAVAILABLE")).toBe(true);
    });

    it("解密失败时告警但不删除原密文", () => {
        const cipher = new FakeCipher();
        const config = defaultConfigWithProvider();
        const stored = {
            deepseek: cipher.encrypt("sk-stored-secret-0000"),
        };
        cipher.failDecrypt = true;

        const resolved = resolveSecrets({ config, env: {}, stored, cipher });

        expect(resolved.byProvider.deepseek.source).toBe("unavailable");
        expect(resolved.warnings.some((warning) => warning.code === "SECRET_DECRYPT_FAILED")).toBe(true);
        expect(stored.deepseek).toBeTruthy();
    });

    it("密钥文件损坏时备份并告警", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeFileSync(paths.secretsFile, "{ broken", "utf8");

        const result = readSecretsFile(paths.secretsFile);

        expect(result.corrupt).toBe(true);
        expect(result.secrets.entries).toEqual({});
        expect(result.warnings.some((warning) => warning.code === "SECRETS_CORRUPT")).toBe(true);
        expect(existsSync(`${paths.secretsFile}.bak`)).toBe(true);
    });

    it("空密钥会删除存储项", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const cipher = new FakeCipher();
        saveProviderSecret(paths, "deepseek", "sk-test-secret-123456789", cipher);
        expect(existsSync(paths.secretsFile)).toBe(true);

        cipher.available = false;
        saveProviderSecret(paths, "deepseek", "   ", cipher);

        expect(existsSync(paths.secretsFile)).toBe(false);
    });
});

describe("loadConfig 集成", () => {
    it("公开配置只含掩码与来源，主进程仍可拿到原始值", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        const cipher = new FakeCipher();
        writeGlobalConfig(paths, createDefaultConfig());
        const secret = "sk-integration-secret-9876";
        saveProviderSecret(paths, "deepseek", secret, cipher);

        const loaded = loadConfig({ home, env: {}, cipher });

        expect(loaded.status).toBe("loaded");
        expect(loaded.publicConfig.providers.deepseek.apiKeyMasked).toBe("sk-****9876");
        expect(loaded.publicConfig.providers.deepseek.apiKeySource).toBe("keychain");
        expect(loaded.secrets.deepseek.value).toBe(secret);
        expect(JSON.stringify(loaded.publicConfig)).not.toContain(secret);
    });

    it("环境变量密钥使公开视图显示 env 来源", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeGlobalConfig(paths, createDefaultConfig());

        const loaded = loadConfig({
            home,
            env: { DEEPSEEK_API_KEY: "sk-env-source-5555" },
            cipher: new FakeCipher(),
        });

        expect(loaded.publicConfig.providers.deepseek.apiKeySource).toBe("env");
        expect(loaded.publicConfig.providers.deepseek.apiKeyMasked).toBe("sk-****5555");
        expect(loaded.secrets.deepseek.value).toBe("sk-env-source-5555");
    });

    it("密钥文件无效时不阻断配置加载", () => {
        const home = createTemporaryDirectory();
        const paths = resolveConfigPaths(home);
        writeGlobalConfig(paths, createDefaultConfig());
        writeSecretsFile(paths.secretsFile, { deepseek: "not-decryptable" });
        const cipher = new FakeCipher();

        const loaded = loadConfig({ home, env: {}, cipher });

        expect(loaded.status).toBe("loaded");
        expect(loaded.publicConfig.providers.deepseek.apiKeySource).toBe("unavailable");
        expect(loaded.warnings.some((warning) => warning.code === "SECRET_DECRYPT_FAILED")).toBe(true);
    });
});

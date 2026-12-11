import { describe, expect, it } from "vitest";
import { createDefaultConfig, createPublicConfig } from "../../src/core/config";
import {
    type DiagnosticsReportInput,
    buildDiagnosticsReport,
    createDiagnosticsArchive,
    createZipArchive,
    serializeDiagnosticsReport,
} from "../../src/core/diagnostics";
import { buildModelCatalog } from "../../src/core/models/catalog";
import { type AppInfo, type ConfigSnapshot, DEFAULT_APP_PREFERENCES } from "../../src/shared/ipc";
import { maskSecret } from "../../src/util/redact";

const generatedAt = new Date("2026-12-02T08:00:00.000Z");

function makeInput(): DiagnosticsReportInput {
    const publicConfig = createPublicConfig(createDefaultConfig(), {
        deepseek: { masked: maskSecret("sk-live-1234567890abcd"), source: "keychain" },
    });
    publicConfig.providers.deepseek.baseUrl = "https://user:password@api.example.com/v1";
    const config: ConfigSnapshot = {
        config: publicConfig,
        models: buildModelCatalog(createDefaultConfig()),
        status: "loaded",
        readOnly: false,
        warnings: [{ code: "CONFIG_UNKNOWN_FIELD", message: "保留未知字段 customTop", path: "customTop" }],
    };
    const appInfo: AppInfo = {
        name: "MindCode",
        version: "0.1.0",
        platform: "win32",
        ipcVersion: 1,
        dataDir: "C:\\Users\\test\\.mindcode",
        electronVersion: "33.4.11",
    };
    return {
        appInfo,
        config,
        preferences: { ...DEFAULT_APP_PREFERENCES },
        runtime: {
            electron: "33.4.11",
            chromium: "130.0.6723.191",
            node: "20.18.0",
            osPlatform: "win32",
            osRelease: "10.0.26200",
            osArch: "x64",
        },
        workspaceCount: 3,
        generatedAt,
    };
}

describe("诊断报告", () => {
    it("只含公开配置与运行时信息，不含密钥明文或掩码", () => {
        const report = buildDiagnosticsReport(makeInput());
        const json = serializeDiagnosticsReport(report);

        expect(report.schemaVersion).toBe(1);
        expect(report.generatedAt).toBe(generatedAt.toISOString());
        expect(report.workspaceCount).toBe(3);
        expect(report.config.data.providers.deepseek.apiKeyConfigured).toBe(true);
        expect(report.config.data.providers.deepseek.apiKeySource).toBe("keychain");
        expect(report.config.data.providers.deepseek.baseUrl).toBe("https://api.example.com/v1");

        expect(json).not.toContain("sk-live");
        expect(json).not.toContain("sk-****");
        expect(json).not.toContain("apiKeyMasked");
        expect(json).not.toContain("user:password");
        expect(json).not.toContain("password@");
        expect(json).toContain('"schemaVersion": 1');
        expect(json).toContain('"workspaceCount": 3');
    });

    it("诊断包是有效 ZIP 且只包含脱敏的 diagnostics.json", () => {
        const archive = createDiagnosticsArchive(makeInput());

        expect(archive.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
        const nameLength = archive.readUInt16LE(26);
        const dataLength = archive.readUInt32LE(18);
        const name = archive.subarray(30, 30 + nameLength).toString("utf8");
        const payload = archive.subarray(30 + nameLength, 30 + nameLength + dataLength).toString("utf8");

        expect(name).toBe("diagnostics.json");
        expect(payload).toContain('"schemaVersion": 1');
        expect(payload).not.toContain("sk-live");
        expect(archive.includes(Buffer.from("PK\u0001\u0002", "latin1"))).toBe(true);
        expect(archive.includes(Buffer.from("PK\u0005\u0006", "latin1"))).toBe(true);
    });
});

describe("ZIP 写入", () => {
    it("拒绝空条目与路径穿越", () => {
        expect(() => createZipArchive([])).toThrow("至少需要一个条目");
        expect(() => createZipArchive([{ name: "../secret.txt", data: "x" }])).toThrow("名称不合法");
        expect(() => createZipArchive([{ name: "/abs.txt", data: "x" }])).toThrow("名称不合法");
    });
});

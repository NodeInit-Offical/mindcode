import { describe, expect, it } from "vitest";
import { maskSecret, redact } from "../../src/util/redact";

describe("密钥掩码", () => {
    it("sk- 形式只保留末四位", () => {
        expect(maskSecret("sk-1234567890abcdef")).toBe("sk-****cdef");
    });

    it("普通长值保留首尾少量字符", () => {
        expect(maskSecret("abcdefghijklmnop")).toBe("ab****mnop");
    });

    it("短值不暴露任何字符", () => {
        expect(maskSecret("short")).toBe("****");
    });

    it("空值返回 null", () => {
        expect(maskSecret("")).toBeNull();
        expect(maskSecret("   ")).toBeNull();
        expect(maskSecret(undefined)).toBeNull();
    });
});

describe("日志与错误脱敏", () => {
    it("替换已知密钥", () => {
        const secret = "sk-known-secret-123456";
        expect(redact(`request failed: ${secret}`, [secret])).toBe("request failed: [REDACTED]");
    });

    it("替换 Bearer、sk- 与 JSON 密钥字段", () => {
        const input = [
            "Authorization: Bearer abcdefghijklmnop",
            "key=sk-abcdef123456",
            '{"apiKey":"sk-json-secret-123456","model":"deepseek-chat"}',
        ].join("\n");

        const output = redact(input);
        expect(output).not.toContain("abcdefghijklmnop");
        expect(output).not.toContain("sk-abcdef123456");
        expect(output).not.toContain("sk-json-secret-123456");
        expect(output).toContain("Bearer [REDACTED]");
        expect(output).toContain('"apiKey":"[REDACTED]"');
    });

    it("替换 API_KEY 赋值与大写环境变量", () => {
        expect(redact("DEEPSEEK_API_KEY=sk-abcdef123456")).toBe("DEEPSEEK_API_KEY=[REDACTED]");
        expect(redact("ANTHROPIC_API_KEY: secret-value")).toBe("ANTHROPIC_API_KEY=[REDACTED]");
    });

    it("短于四字符的已知密钥不参与替换，避免误伤", () => {
        expect(redact("value is abc", ["abc"])).toBe("value is abc");
    });
});

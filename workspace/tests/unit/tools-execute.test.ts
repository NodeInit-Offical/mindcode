import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool, executeTool } from "../../src/core/tools";
import { createToolsFixture } from "./support/tools-fixture";

function simpleTool(
    execute: Parameters<typeof defineTool<{ value: number }>>[0]["execute"],
    overrides: { timeoutMs?: number } = {},
) {
    return defineTool({
        name: "test_tool",
        description: "执行器测试工具",
        parameters: z.object({ value: z.number() }).strict(),
        risk: "read",
        ...overrides,
        execute,
    });
}

describe("工具执行器", () => {
    it("参数校验失败时不执行工具，并返回结构化错误", async () => {
        let called = false;
        const tool = simpleTool(async () => {
            called = true;
            return { ok: true, summary: "ok" };
        });
        const fixture = createToolsFixture();
        try {
            const result = await executeTool(tool, { value: "不是数字" }, fixture.context, "call-args");
            expect(called).toBe(false);
            expect(result).toMatchObject({ ok: false, code: "E_TOOL_ARGS" });
            expect(result.summary).toContain("参数校验失败");
            expect(result.summary).toContain("value");
        } finally {
            fixture.cleanup();
        }
    });

    it("已取消的信号直接返回 cancelled，不执行工具", async () => {
        let called = false;
        const tool = simpleTool(async () => {
            called = true;
            return { ok: true, summary: "ok" };
        });
        const fixture = createToolsFixture();
        const controller = new AbortController();
        controller.abort();
        try {
            const result = await executeTool(
                tool,
                { value: 1 },
                { ...fixture.context, signal: controller.signal },
                "call-cancelled",
            );
            expect(called).toBe(false);
            expect(result).toMatchObject({ ok: false, cancelled: true, code: "E_CANCELLED" });
        } finally {
            fixture.cleanup();
        }
    });

    it("执行中取消返回 cancelled 并透传 abort 信号", async () => {
        let observedAbort = false;
        const tool = simpleTool(async (_input, context) => {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 500);
                context.signal.addEventListener(
                    "abort",
                    () => {
                        observedAbort = true;
                        clearTimeout(timer);
                        resolve();
                    },
                    { once: true },
                );
            });
            return { ok: true, summary: "未取消" };
        });
        const fixture = createToolsFixture();
        const controller = new AbortController();
        try {
            const pending = executeTool(
                tool,
                { value: 1 },
                { ...fixture.context, signal: controller.signal },
                "call-abort",
            );
            setTimeout(() => controller.abort(), 20);
            const result = await pending;
            expect(observedAbort).toBe(true);
            expect(result).toMatchObject({ ok: false, cancelled: true, code: "E_CANCELLED" });
        } finally {
            fixture.cleanup();
        }
    });

    it("超时返回 E_TOOL_TIMEOUT，且不影响后续调用", async () => {
        const tool = simpleTool(
            async () => {
                await new Promise((resolve) => setTimeout(resolve, 200));
                return { ok: true, summary: "太慢" };
            },
            { timeoutMs: 20 },
        );
        const fixture = createToolsFixture();
        try {
            const started = Date.now();
            const result = await executeTool(tool, { value: 1 }, fixture.context, "call-timeout");
            expect(result).toMatchObject({ ok: false, code: "E_TOOL_TIMEOUT" });
            expect(result.cancelled).toBe(false);
            expect(result.summary).toContain("超时");
            expect(Date.now() - started).toBeLessThan(2_000);
        } finally {
            fixture.cleanup();
        }
    });

    it("工具异常转换为结构化结果，并保留 E_* 错误码", async () => {
        const coded = simpleTool(async () => {
            throw Object.assign(new Error("路径越界"), { code: "E_TOOL_SANDBOX" });
        });
        const plain = simpleTool(async () => {
            throw new Error("普通异常");
        });
        const fixture = createToolsFixture();
        try {
            const sandbox = await executeTool(coded, { value: 1 }, fixture.context, "call-error");
            expect(sandbox).toMatchObject({ ok: false, code: "E_TOOL_SANDBOX" });
            expect(sandbox.summary).toContain("路径越界");

            const unknown = await executeTool(plain, { value: 1 }, fixture.context, "call-error-2");
            expect(unknown).toMatchObject({ ok: false, code: "E_TOOL" });
            expect(unknown.summary).toContain("普通异常");
        } finally {
            fixture.cleanup();
        }
    });

    it("统一截断摘要与正文，并把完整内容写入 artifact", async () => {
        const longSummary = "摘".repeat(250);
        const longContent = "内容".repeat(2_500);
        const tool = simpleTool(async () => ({ ok: true, summary: longSummary, content: longContent }));
        const fixture = createToolsFixture();
        try {
            const result = await executeTool(tool, { value: 1 }, fixture.context, "call-big");
            expect(Array.from(result.summary)).toHaveLength(200);
            expect(result.summary.endsWith("…")).toBe(true);
            expect(Array.from(result.content ?? "")).toHaveLength(4_000);
            expect(result.truncated).toBe(true);
            expect(result.artifactPath).toBe("artifacts/tool-call-big.txt");

            const artifact = join(fixture.root, "artifacts", "tool-call-big.txt");
            expect(existsSync(artifact)).toBe(true);
            expect(readFileSync(artifact, "utf8")).toBe(longContent);
        } finally {
            fixture.cleanup();
        }
    });

    it("结果在落盘前脱敏", async () => {
        const tool = simpleTool(async () => ({
            ok: true,
            summary: "使用 sk-secret 调用",
            content: "Authorization: sk-secret",
        }));
        const fixture = createToolsFixture({
            redact: (text) => text.replaceAll("sk-secret", "[REDACTED]"),
        });
        try {
            const result = await executeTool(tool, { value: 1 }, fixture.context, "call-redact");
            expect(result.summary).toBe("使用 [REDACTED] 调用");
            expect(result.content).toBe("Authorization: [REDACTED]");
        } finally {
            fixture.cleanup();
        }
    });
});

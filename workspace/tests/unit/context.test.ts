import { describe, expect, it } from "vitest";
import {
    COMPACT_TRIGGER_RATIO,
    FORCE_TRIM_RATIO,
    TOOL_RESULT_MAX_CHARS,
    buildAgentContext,
    estimateChatTokens,
    estimateTokens,
} from "../../src/core/agent";
import { buildMapContextSummary, buildMapSummaryLayers } from "../../src/design";
import { makeValidDocument } from "./support/map-fixture";

function message(role: "user" | "assistant", content: string) {
    return { role, content } as const;
}

function longSummary(): string {
    return [
        "较早对话的压缩摘要（原始消息仍保留在会话文件中，可随时导出）：",
        "",
        "## 已确认事实",
        ...Array.from({ length: 120 }, (_, index) => `- 事实 ${index}：这是一段用于触发摘要裁剪的较长内容。`),
        "",
        "## 关键决策",
        "- 决定采用 PKCE 并保留刷新令牌轮换",
        "",
        "## 未完成事项",
        "- 待办：补充刷新令牌测试",
        "",
        "## 相关文件",
        "- src/login.ts",
        "",
        "## 总图 revision",
        "- 7",
    ].join("\n");
}

describe("上下文 token 估算", () => {
    it("按 CJK 单字与拉丁字符四分之一估算，并统计消息协议开销", () => {
        expect(estimateTokens("")).toBe(0);
        expect(estimateTokens("你好")).toBe(2);
        expect(estimateTokens("hello")).toBe(2);
        expect(estimateTokens("你好 hello")).toBe(4);
        expect(estimateChatTokens([message("user", "你好")])).toBe(6);
        expect(
            estimateChatTokens([
                {
                    role: "assistant",
                    content: "",
                    toolCalls: [{ id: "c1", name: "fs_read", arguments: '{"path":"a"}' }],
                },
            ]),
        ).toBeGreaterThan(12);
    });
});

describe("上下文预算", () => {
    it("把系统提示、AGENTS.md、总图摘要与压缩摘要合成为单条 system 消息", () => {
        const result = buildAgentContext({
            contextWindow: 128_000,
            systemPrompt: "你是设计助手。",
            rules: "修改前先读取文件。",
            mapSummary: "总图 revision 3 · 节点 11",
            sessionSummary: "## 关键决策\n- 采用 PKCE\n\n## 总图 revision\n- 3",
            messages: [message("user", "继续")],
        });

        const system = result.messages[0];
        expect(system?.role).toBe("system");
        expect(system?.content).toContain("你是设计助手");
        expect(system?.content).toContain("## 工作区规则（AGENTS.md）");
        expect(system?.content).toContain("修改前先读取文件");
        expect(system?.content).toContain("## 总图摘要");
        expect(system?.content).toContain("## 较早对话摘要");
        expect(system?.content).toContain("采用 PKCE");
        expect(result.messages.slice(1)).toEqual([{ role: "user", content: "继续" }]);
        expect(result.compactSuggested).toBe(false);
        expect(result.forceTrimmed).toBe(false);
    });

    it("请求达到 75% 时建议压缩，达到 90% 时标记强制裁剪", () => {
        const contextWindow = 10_000;
        const atCompact = buildAgentContext({
            contextWindow,
            systemPrompt: "系统",
            messages: [message("user", "字".repeat(6_000))],
        });
        expect(atCompact.usage.budgetTokens).toBe(8_000);
        expect(atCompact.usage.ratio).toBeGreaterThanOrEqual(COMPACT_TRIGGER_RATIO);
        expect(atCompact.compactSuggested).toBe(true);
        expect(atCompact.forceTrimmed).toBe(false);

        const forced = buildAgentContext({
            contextWindow,
            systemPrompt: "系统",
            messages: [message("user", "字".repeat(7_400))],
        });
        expect(forced.usage.ratio).toBeGreaterThanOrEqual(FORCE_TRIM_RATIO);
        expect(forced.forceTrimmed).toBe(true);
        expect(forced.warnings.some((warning) => warning.code === "force-trimmed")).toBe(true);
        expect(forced.usage.estimatedTokens).toBeLessThanOrEqual(forced.usage.budgetTokens);
        expect((forced.messages[1]?.content ?? "").includes("字".repeat(7_400))).toBe(false);
    });

    it("超出预算时从最旧整轮开始丢弃，并保留最近两轮", () => {
        const messages = Array.from({ length: 10 }, (_, index) =>
            message(index % 2 === 0 ? "user" : "assistant", `第 ${index} 条 ${"内容".repeat(180)}`),
        );
        const result = buildAgentContext({
            contextWindow: 2_000,
            systemPrompt: "系统",
            messages,
        });
        const content = result.messages
            .slice(1)
            .map((item) => item.content)
            .join("\n");
        expect(result.trimmed.messages).toBeGreaterThan(0);
        expect(content).toContain("第 8 条");
        expect(content).toContain("第 9 条");
        expect(content).not.toContain("第 0 条");
        expect(result.usage.estimatedTokens).toBeLessThanOrEqual(result.usage.budgetTokens);
    });

    it("折叠较早工具结果，最近两轮工具结果保持完整", () => {
        const messages = [
            message("user", "第一轮"),
            {
                role: "assistant" as const,
                content: "",
                toolCalls: [{ id: "old", name: "fs_read", arguments: '{"path":"a"}' }],
            },
            { role: "tool" as const, toolCallId: "old", content: `旧结果 ${"x".repeat(2_000)}` },
            message("assistant", "收到一"),
            message("user", "第二轮"),
            message("assistant", "收到二"),
            message("user", "第三轮"),
            {
                role: "assistant" as const,
                content: "",
                toolCalls: [{ id: "new", name: "fs_read", arguments: '{"path":"b"}' }],
            },
            { role: "tool" as const, toolCallId: "new", content: "新结果" },
        ];
        const result = buildAgentContext({
            contextWindow: 128_000,
            systemPrompt: "系统",
            messages,
        });
        const old = result.messages.find((item) => item.role === "tool" && item.toolCallId === "old");
        const fresh = result.messages.find((item) => item.role === "tool" && item.toolCallId === "new");
        expect(old?.content).toContain("较早工具结果已折叠");
        expect(old?.content.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
        expect(fresh?.content).toBe("新结果");
    });

    it("压缩摘要超预算时优先保留 revision、决策与待办", () => {
        const result = buildAgentContext({
            contextWindow: 1_000,
            systemPrompt: "系统",
            sessionSummary: longSummary(),
            messages: [message("user", "继续")],
        });
        const system = result.messages[0]?.content ?? "";
        expect(result.trimmed.session).toBe(true);
        expect(system).toContain("## 关键决策");
        expect(system).toContain("PKCE");
        expect(system).toContain("## 未完成事项");
        expect(system).toContain("补充刷新令牌测试");
        expect(system).toContain("## 总图 revision");
        expect(system).toContain("- 7");
        expect(result.usage.sections.session).toBeLessThanOrEqual(Math.floor(result.usage.budgetTokens * 0.1) + 1);
    });

    it("AGENTS.md 超出系统提示预算时截断并给出提示", () => {
        const result = buildAgentContext({
            contextWindow: 2_000,
            systemPrompt: "系统提示",
            rules: `规则 ${"甲".repeat(2_000)}`,
            messages: [message("user", "继续")],
        });
        const system = result.messages[0]?.content ?? "";
        expect(result.trimmed.rules).toBe(true);
        expect(system).toContain("AGENTS.md 超出系统提示预算");
        expect(system.length).toBeLessThan(2_000);
    });
});

describe("总图分层摘要", () => {
    it("L0 包含 revision、节点/链接与校验统计，L1 包含固定分支大纲", () => {
        const document = makeValidDocument();
        const layers = buildMapSummaryLayers(document, {
            validation: { errors: [], warnings: [] },
        });
        expect(estimateTokens(layers.l0)).toBeLessThanOrEqual(200);
        expect(layers.l0).toContain("总图 revision 0");
        expect(layers.l0).toContain("节点 15");
        expect(layers.l0).toContain("校验：0 错误 / 0 警告");
        expect(estimateTokens(layers.l1)).toBeLessThanOrEqual(800);
        expect(layers.l1).toContain("### 功能模型");
        expect(layers.l1).toContain("- 订单");
        expect(layers.l1).toContain("  - 订单管理");
        expect(layers.l1).toContain("### 入口模型");
        expect(layers.l1).toContain("### 库表模型");
    });

    it("聚焦节点追加 L2 子树并保留路径，未知节点被忽略", () => {
        const document = makeValidDocument();
        const summary = buildMapContextSummary(document, {
            focusNodeIds: ["n_func", "n_missing"],
            validation: { errors: [], warnings: [] },
        });
        expect(summary).toContain("### 聚焦：功能模型");
        expect(summary).toContain("路径：测试项目 / 功能模型");
        expect(summary).toContain("订单");
        expect(summary).not.toContain("n_missing");
        expect(estimateTokens(summary)).toBeLessThanOrEqual(200 + 800 + 1_500 + 20);
    });

    it("超大总图按层级预算截断并保留 revision 行", () => {
        const document = makeValidDocument();
        const template = document.nodes.n_func;
        if (!template) {
            throw new Error("测试夹具缺少功能模型");
        }
        for (let index = 0; index < 400; index += 1) {
            const id = `n_extra_${index}`;
            document.nodes[id] = {
                ...template,
                id,
                name: `功能节点 ${index} ${"名称".repeat(6)}`,
                parentId: "n_func",
                order: index + 1,
                fixed: false,
            };
        }
        const layers = buildMapSummaryLayers(document, {
            validation: { errors: [], warnings: [] },
        });
        expect(layers.l0).toContain("总图 revision 0");
        expect(estimateTokens(layers.l1)).toBeLessThanOrEqual(800);
        expect(layers.l1).toContain("L1 大纲已按预算截断");
    });
});

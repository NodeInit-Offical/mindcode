import { describe, expect, it } from "vitest";
import { AnthropicProvider } from "../../src/core/providers/anthropic";
import { OpenAICompatibleProvider } from "../../src/core/providers/openai-compatible";
import type { ProviderEvent, ToolSchema } from "../../src/core/providers/types";
import { chatRequest, collectEvents, createCapturingFetch, loadSseFixture } from "./support/fixtures";

const readTool: ToolSchema = {
    name: "fs_read",
    description: "读取文本文件",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};

function mergeText(events: readonly ProviderEvent[]): string {
    return events
        .filter((event): event is Extract<ProviderEvent, { type: "text-delta" }> => event.type === "text-delta")
        .map((event) => event.text)
        .join("");
}

function shape(events: readonly ProviderEvent[]): unknown[] {
    return events.map((event) => {
        switch (event.type) {
            case "text-delta":
                return ["text-delta", event.text];
            case "reasoning-delta":
                return ["reasoning-delta", event.text];
            case "tool-call":
                return ["tool-call", event.name, event.argumentsJson];
            case "usage":
                return ["usage"];
            case "done":
                return ["done", event.finishReason];
            case "error":
                return ["error", event.code, event.retryable];
        }
    });
}

async function runDemo(kind: "openai" | "anthropic", fixture: string): Promise<ProviderEvent[]> {
    const captured = createCapturingFetch(loadSseFixture(fixture), { chunkSize: 3 });
    const provider =
        kind === "openai"
            ? new OpenAICompatibleProvider({
                  baseUrl: "https://api.deepseek.com/v1",
                  apiKey: "demo-key",
                  fetch: captured.fetch,
              })
            : new AnthropicProvider({
                  baseUrl: "https://api.anthropic.com/v1",
                  apiKey: "demo-key",
                  fetch: captured.fetch,
              });

    return collectEvents(provider.stream(chatRequest({ tools: [readTool], temperature: 0 })));
}

describe("统一 ProviderEvent demo", () => {
    it("OpenAI 兼容与 Anthropic 的文本 + 工具调用序列一致", async () => {
        const openai = await runDemo("openai", "openai-text-tool.jsonl");
        const anthropic = await runDemo("anthropic", "anthropic-text-tool.jsonl");

        const expectedShape = [
            ["text-delta", "我先看一下"],
            ["text-delta", "工作区说明。"],
            ["tool-call", "fs_read", '{"path":"AGENTS.md"}'],
            ["usage"],
            ["done", "tool_calls"],
        ];

        expect(shape(openai)).toEqual(expectedShape);
        expect(shape(anthropic)).toEqual(expectedShape);
        expect(mergeText(openai)).toBe(mergeText(anthropic));
    });
});

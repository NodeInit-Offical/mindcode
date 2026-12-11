import { describe, expect, it } from "vitest";
import { type SseEvent, parseSse } from "../../src/core/providers/sse";

async function collect(chunks: Array<string | Uint8Array>): Promise<SseEvent[]> {
    async function* source(): AsyncGenerator<string | Uint8Array> {
        for (const chunk of chunks) {
            yield chunk;
        }
    }

    const events: SseEvent[] = [];
    for await (const event of parseSse(source())) {
        events.push(event);
    }
    return events;
}

describe("SSE 解析", () => {
    it("按空行分发，多行 data 用换行连接，忽略注释", async () => {
        const events = await collect([
            ': keep-alive\nevent: message_start\ndata: {"a":1}\ndata: second\n\n',
            "event: ping\ndata: {}\n\n",
        ]);

        expect(events).toEqual([
            { event: "message_start", data: '{"a":1}\nsecond' },
            { event: "ping", data: "{}" },
        ]);
    });

    it("CRLF 跨分片不会被拆成额外空事件", async () => {
        const events = await collect(["data: one\r", "\n\r", "\ndata: two\r\n\r\n"]);

        expect(events).toEqual([
            { event: null, data: "one" },
            { event: null, data: "two" },
        ]);
    });

    it("UTF-8 多字节字符在任意字节边界截断后仍完整", async () => {
        const raw = "data: 中文设计\n\n";
        const bytes = new TextEncoder().encode(raw);

        for (let split = 1; split < bytes.length; split += 1) {
            const events = await collect([bytes.slice(0, split), bytes.slice(split)]);
            expect(events, `split=${split}`).toEqual([{ event: null, data: "中文设计" }]);
        }
    });

    it("末尾没有空行也分发最后一个事件", async () => {
        const events = await collect(["data: tail"]);

        expect(events).toEqual([{ event: null, data: "tail" }]);
    });

    it("保留 [DONE] 标记供适配器判断结束", async () => {
        const events = await collect(["data: [DONE]\n\n"]);

        expect(events).toEqual([{ event: null, data: "[DONE]" }]);
    });
});

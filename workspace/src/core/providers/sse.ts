/**
 * 最小 SSE 解析器，只覆盖 Provider 流式响应需要的字段。
 *
 * 关键点：
 * - TextDecoder({ stream: true }) 处理 UTF-8 多字节字符跨 chunk 截断。
 * - 行结束符支持 \n、\r\n、\r；\r 停在 chunk 末尾时等待下一块，避免把 \r\n 拆成两个空行。
 * - 空行分发事件；多行 data 用 \n 连接；注释行忽略；末尾无空行也分发。
 */

export interface SseEvent {
    event: string | null;
    data: string;
}

export async function* parseSse(chunks: AsyncIterable<string | Uint8Array>): AsyncGenerator<SseEvent> {
    const decoder = new TextDecoder();
    let buffer = "";
    let eventName: string | null = null;
    let dataLines: string[] = [];

    const dispatch = (): SseEvent | null => {
        if (dataLines.length === 0) {
            eventName = null;
            return null;
        }
        const event = eventName;
        eventName = null;
        const data = dataLines.join("\n");
        dataLines = [];
        return { event, data };
    };

    const consumeLine = (line: string): SseEvent | null => {
        if (line.length === 0) {
            return dispatch();
        }
        if (line.startsWith(":")) {
            return null;
        }
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) {
            value = value.slice(1);
        }
        if (field === "event") {
            eventName = value;
        } else if (field === "data") {
            dataLines.push(value);
        }
        return null;
    };

    for await (const chunk of chunks) {
        buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });

        let taken = takeLine(buffer);
        while (taken) {
            buffer = taken.rest;
            const event = consumeLine(taken.line);
            if (event) {
                yield event;
            }
            taken = takeLine(buffer);
        }
    }

    buffer += decoder.decode();

    if (buffer.length > 0) {
        const remaining = buffer.split(/\r\n|\r|\n/);
        buffer = "";
        for (const line of remaining) {
            const event = consumeLine(line);
            if (event) {
                yield event;
            }
        }
    }

    const finalEvent = dispatch();
    if (finalEvent) {
        yield finalEvent;
    }
}

function takeLine(buffer: string): { line: string; rest: string } | null {
    const cr = buffer.indexOf("\r");
    const lf = buffer.indexOf("\n");

    if (cr === -1 && lf === -1) {
        return null;
    }

    if (cr !== -1 && (lf === -1 || cr < lf)) {
        if (cr === buffer.length - 1) {
            // 可能是 \r\n 的前半段，等下一块再判断。
            return null;
        }
        const skip = buffer[cr + 1] === "\n" ? 2 : 1;
        return { line: buffer.slice(0, cr), rest: buffer.slice(cr + skip) };
    }

    return { line: buffer.slice(0, lf), rest: buffer.slice(lf + 1) };
}

/** 把 fetch 的 ReadableStream 转成解析器可消费的异步迭代器；提前结束或出错时主动取消连接。 */
export async function* readResponseBody(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
    const reader = body.getReader();
    let completed = false;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                completed = true;
                return;
            }
            if (value && value.byteLength > 0) {
                yield value;
            }
        }
    } finally {
        if (!completed) {
            await reader.cancel().catch(() => undefined);
        }
        reader.releaseLock();
    }
}

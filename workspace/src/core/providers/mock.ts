import type { ChatRequest, FetchLike, ModelInfo, Provider, ProviderCapabilities, ProviderEvent } from "./types";

export interface MockProviderOptions {
    id?: string;
    delayMs?: number;
    capabilities?: Partial<ProviderCapabilities>;
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: true,
    streamingToolArguments: true,
    reasoning: true,
    usage: true,
};

/**
 * 预置事件流 Provider，供 Agent 集成测试与 UI 流式合并使用。
 * 事件按原顺序回放；若脚本没有终止事件，则补一个 done:stop。
 */
export function createMockProvider(events: readonly ProviderEvent[], options: MockProviderOptions = {}): Provider {
    const script = [...events];
    return {
        id: options.id ?? "mock",
        capabilities: { ...DEFAULT_CAPABILITIES, ...options.capabilities },
        async listModels(): Promise<ModelInfo[]> {
            return [];
        },
        async *stream(req: ChatRequest): AsyncGenerator<ProviderEvent> {
            for (const event of script) {
                if (req.signal.aborted) {
                    yield { type: "done", finishReason: "cancelled" };
                    return;
                }
                if (options.delayMs && options.delayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, options.delayMs));
                }
                if (req.signal.aborted) {
                    yield { type: "done", finishReason: "cancelled" };
                    return;
                }
                yield event;
            }
            if (!script.some((event) => event.type === "done" || event.type === "error")) {
                yield { type: "done", finishReason: "stop" };
            }
        },
    };
}

export interface ReplayFetchOptions {
    status?: number;
    chunkSize?: number;
    headers?: Record<string, string>;
    /** 非 2xx 时返回的 body；默认是纯文本错误。 */
    body?: string;
}

/**
 * 把录制好的 SSE 文本包装成 fetch 响应，用于契约测试。
 * chunkSize 用于模拟任意字节边界；1 表示逐字节回放。
 */
export function createReplayFetch(rawSse: string, options: ReplayFetchOptions = {}): FetchLike {
    return async (_input, _init) => {
        const status = options.status ?? 200;
        const headers = new Headers(options.headers);

        if (status < 200 || status >= 300) {
            headers.set("content-type", "application/json");
            return new Response(options.body ?? "mock error", { status, headers });
        }

        headers.set("content-type", "text/event-stream");
        return new Response(chunkedBytes(rawSse, options.chunkSize ?? 16), { status, headers });
    };
}

function chunkedBytes(text: string, chunkSize: number): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    const size = Math.max(1, Math.floor(chunkSize));
    let offset = 0;

    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (offset >= bytes.byteLength) {
                controller.close();
                return;
            }
            const end = Math.min(offset + size, bytes.byteLength);
            controller.enqueue(bytes.slice(offset, end));
            offset = end;
        },
    });
}

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type ReplayFetchOptions, createReplayFetch } from "../../../src/core/providers/mock";
import type { ChatRequest, FetchLike, ProviderEvent } from "../../../src/core/providers/types";

export interface CapturedRequest {
    url: string;
    init: RequestInit;
    body: unknown;
}

/**
 * 读取 JSONL 录制文件并转成 SSE 文本。
 * 每行是 data 载荷；对象按 type 补 event 行，字符串（[DONE]）原样发送。
 */
export function loadSseFixture(name: string): string {
    const file = fileURLToPath(new URL(`../../fixtures/llm/${name}`, import.meta.url));
    const lines = readFileSync(file, "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

    const frames = lines.map((line) => JSON.parse(line) as unknown);
    return sseFromFrames(frames);
}

export function sseFromFrames(frames: readonly unknown[]): string {
    return frames
        .map((frame) => {
            if (typeof frame === "string") {
                return `data: ${frame}\n\n`;
            }
            const type = getEventType(frame);
            const event = type ? `event: ${type}\n` : "";
            return `${event}data: ${JSON.stringify(frame)}\n\n`;
        })
        .join("");
}

function getEventType(frame: unknown): string | null {
    if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
        return null;
    }
    const type = (frame as { type?: unknown }).type;
    return typeof type === "string" ? type : null;
}

export function createCapturingFetch(
    rawSse: string,
    options: ReplayFetchOptions = {},
): { fetch: FetchLike; requests: CapturedRequest[] } {
    const requests: CapturedRequest[] = [];
    const replay = createReplayFetch(rawSse, options);

    const fetchImpl: FetchLike = async (input, init) => {
        let body: unknown = null;
        if (typeof init?.body === "string") {
            try {
                body = JSON.parse(init.body) as unknown;
            } catch {
                body = init.body;
            }
        }
        requests.push({ url: input, init: init ?? {}, body });
        return replay(input, init);
    };

    return { fetch: fetchImpl, requests };
}

export function chatRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
    return {
        model: "deepseek-chat",
        messages: [{ role: "user", content: "读取 AGENTS.md" }],
        signal: new AbortController().signal,
        ...overrides,
    };
}

export async function collectEvents(stream: AsyncIterable<ProviderEvent>): Promise<ProviderEvent[]> {
    const events: ProviderEvent[] = [];
    for await (const event of stream) {
        events.push(event);
    }
    return events;
}

export interface FetchStep {
    status?: number;
    /** 成功响应的 SSE 文本。 */
    sse?: string;
    /** 非 2xx 响应的 body。 */
    body?: string;
    headers?: Record<string, string>;
}

/**
 * 按顺序返回不同响应的 fetch；用于重试用例。
 * 步骤耗尽后重复最后一步，便于断言“重试 N 次后仍失败”。
 */
export function createSequencedFetch(steps: readonly FetchStep[]): {
    fetch: FetchLike;
    requests: CapturedRequest[];
} {
    const requests: CapturedRequest[] = [];
    let index = 0;

    const fetchImpl: FetchLike = async (input, init) => {
        let body: unknown = null;
        if (typeof init?.body === "string") {
            try {
                body = JSON.parse(init.body) as unknown;
            } catch {
                body = init.body;
            }
        }
        requests.push({ url: input, init: init ?? {}, body });

        const step = steps[Math.min(index, steps.length - 1)] ?? {};
        index += 1;
        const status = step.status ?? 200;
        const headers = new Headers({
            "content-type": status >= 300 ? "application/json" : "text/event-stream",
            ...step.headers,
        });
        return new Response(status >= 300 ? (step.body ?? "mock error") : (step.sse ?? ""), { status, headers });
    };

    return { fetch: fetchImpl, requests };
}

/**
 * 按 SSE 帧切分、每帧延迟的 fetch，用于取消与超时用例。
 * 读取过程中 abort 会让流以 AbortError 结束，模拟真实网络中断。
 */
export function createSlowFetch(
    rawSse: string,
    delayMs = 5,
    onRequest?: (init: RequestInit | undefined) => void,
): FetchLike {
    const parts = rawSse
        .split("\n\n")
        .filter((part) => part.trim().length > 0)
        .map((part) => `${part}\n\n`);

    return async (_input, init) => {
        onRequest?.(init);
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                let index = 0;
                let timer: ReturnType<typeof setTimeout> | undefined;
                let finished = false;

                const cleanup = (): void => {
                    if (timer !== undefined) {
                        clearTimeout(timer);
                        timer = undefined;
                    }
                    signal?.removeEventListener("abort", onAbort);
                };

                const onAbort = (): void => {
                    if (finished) {
                        return;
                    }
                    finished = true;
                    cleanup();
                    controller.error(new DOMException("Aborted", "AbortError"));
                };

                const push = (): void => {
                    if (finished) {
                        return;
                    }
                    if (index >= parts.length) {
                        finished = true;
                        cleanup();
                        controller.close();
                        return;
                    }
                    controller.enqueue(new TextEncoder().encode(parts[index]));
                    index += 1;
                    timer = setTimeout(push, delayMs);
                };

                if (signal?.aborted) {
                    onAbort();
                    return;
                }
                signal?.addEventListener("abort", onAbort, { once: true });
                timer = setTimeout(push, delayMs);
            },
        });

        return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
        });
    };
}

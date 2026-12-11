import {
    type FetchLike,
    type ProviderErrorCode,
    type ProviderEvent,
    ProviderRequestError,
    type RetryPolicy,
} from "./types";

export interface LinkedSignal {
    signal: AbortSignal;
    timedOut(): boolean;
    abort(): void;
    dispose(): void;
}

/**
 * 把调用方 signal 与超时合并为一个请求 signal。
 * 保留 timedOut 标记，便于区分“用户取消”和“请求超时”。
 * `abort()` 用于消费者提前结束迭代时主动断开底层请求，避免连接泄漏。
 */
export function linkAbortSignals(source: AbortSignal, timeoutMs?: number): LinkedSignal {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const abortFromSource = (): void => {
        controller.abort();
    };

    if (source.aborted) {
        abortFromSource();
    } else {
        source.addEventListener("abort", abortFromSource, { once: true });
    }

    if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeoutMs);
    }

    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        abort() {
            controller.abort();
        },
        dispose() {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            source.removeEventListener("abort", abortFromSource);
        },
    };
}

export interface ResolvedRetryPolicy {
    maxRetries: number;
    initialDelayMs: number;
    maxDelayMs: number;
    jitter: number;
    random: () => number;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/** 统一收敛外部/配置传入的重试参数，避免负数或过大值拖住请求。 */
export function resolveRetryPolicy(policy: RetryPolicy = {}): ResolvedRetryPolicy {
    const maxRetries = Math.floor(clamp(policy.maxRetries ?? 3, 0, 10));
    const initialDelayMs = Math.round(clamp(policy.initialDelayMs ?? 1_000, 0, 60_000));
    const maxDelayMs = Math.round(clamp(policy.maxDelayMs ?? 4_000, initialDelayMs, 120_000));
    const jitter = clamp(policy.jitter ?? 0.2, 0, 1);
    return {
        maxRetries,
        initialDelayMs,
        maxDelayMs,
        jitter,
        random: policy.random ?? Math.random,
    };
}

/** 第 n 次重试前的退避：1s/2s/4s（可配置），附加正向抖动。 */
export function retryDelayMs(retryIndex: number, policy: ResolvedRetryPolicy): number {
    const base = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** Math.max(0, retryIndex));
    const jittered = policy.jitter > 0 ? base + base * policy.jitter * policy.random() : base;
    return Math.round(jittered);
}

/** 可被 AbortSignal 打断的等待；返回 false 表示等待期间被取消。 */
export function sleepWithSignal(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) {
        return Promise.resolve(false);
    }
    if (ms <= 0) {
        return Promise.resolve(true);
    }

    return new Promise((resolve) => {
        const onAbort = (): void => {
            clearTimeout(timer);
            resolve(false);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve(true);
        }, ms);
        // 监听器可能在注册前就已错过 abort；同步检查一次避免误等待。
        if (signal.aborted) {
            onAbort();
        }
    });
}

export function joinUrl(baseUrl: string, path: string): string {
    return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return null;
    }
    return value as Record<string, unknown>;
}

export function asArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function pickNumber(...values: unknown[]): number | undefined {
    for (const value of values) {
        const number = asNumber(value);
        if (number !== undefined) {
            return number;
        }
    }
    return undefined;
}

const ERROR_HINTS: Record<ProviderErrorCode, string> = {
    E_AUTH: "请检查 API Key、账号权限或额度。",
    E_RATE_LIMIT: "请求过于频繁，请稍后重试。",
    E_NETWORK: "请检查网络、代理与 Base URL。",
    E_USAGE: "请检查模型名与请求参数。",
    E_CONTEXT: "上下文超出模型窗口，请缩短对话或减少工具结果。",
    E_TOOL_ARGS: "模型返回的工具参数不是合法 JSON。",
    E_CONFIG: "请检查模型名、Base URL 与服务配置。",
    E_CANCELLED: "请求已取消。",
    E_INTERNAL: "服务异常，可稍后重试或查看日志。",
};

interface StatusMapping {
    code: ProviderErrorCode;
    retryable: boolean;
}

export function mapHttpStatus(status: number): StatusMapping {
    if (status === 401 || status === 403 || status === 402) {
        return { code: "E_AUTH", retryable: false };
    }
    if (status === 404) {
        return { code: "E_CONFIG", retryable: false };
    }
    if (status === 413) {
        return { code: "E_CONTEXT", retryable: false };
    }
    if (status === 429) {
        return { code: "E_RATE_LIMIT", retryable: true };
    }
    if (status === 408) {
        return { code: "E_NETWORK", retryable: true };
    }
    if (status >= 500) {
        return { code: "E_INTERNAL", retryable: true };
    }
    if (status >= 400) {
        return { code: "E_USAGE", retryable: false };
    }
    return { code: "E_INTERNAL", retryable: false };
}

export function sanitizeDetail(raw: string, maxLength = 240): string {
    const text = raw.trim();
    if (!text) {
        return "";
    }
    if (text.startsWith("<")) {
        return "响应不是 JSON（可能是代理或网关错误页）";
    }
    const compact = text.replace(/\s+/g, " ");
    return compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact;
}

export type RedactTarget = string | readonly string[] | undefined;

/** 厂商可能在错误体里回显请求头；生成用户可见错误前必须去掉密钥。 */
export function redactSecret(text: string, secret?: string): string {
    if (!secret || secret.length < 4 || !text) {
        return text;
    }
    return text.split(secret).join("[REDACTED]");
}

/** 同时脱敏 API Key、代理密码等多个敏感值。 */
export function redactSecrets(text: string, secrets?: RedactTarget): string {
    if (!secrets) {
        return text;
    }
    const list = typeof secrets === "string" ? [secrets] : secrets;
    return list.reduce((value, secret) => redactSecret(value, secret), text);
}

interface ErrorPayload {
    message: string;
    type: string;
    code: string;
}

const CONTEXT_PATTERNS = [
    "context_length_exceeded",
    "context length",
    "maximum context",
    "prompt is too long",
    "too many tokens",
    "request_too_large",
    "request too large",
];

const QUOTA_PATTERNS = ["insufficient_quota", "exceeded your current quota", "billing", "insufficient balance"];

const MODEL_PATTERNS = ["model_not_found", "unknown model", "invalid model", "model does not exist"];

/** 状态码之外再结合错误体，区分上下文超限、额度不足与模型不存在。 */
function classifyErrorPayload(payload: ErrorPayload): StatusMapping | null {
    const text = `${payload.type} ${payload.code} ${payload.message}`.toLowerCase();
    if (CONTEXT_PATTERNS.some((pattern) => text.includes(pattern))) {
        return { code: "E_CONTEXT", retryable: false };
    }
    if (QUOTA_PATTERNS.some((pattern) => text.includes(pattern))) {
        return { code: "E_AUTH", retryable: false };
    }
    if (MODEL_PATTERNS.some((pattern) => text.includes(pattern))) {
        return { code: "E_CONFIG", retryable: false };
    }
    return null;
}

export async function errorEventFromResponse(
    response: Response,
    label: string,
    secret?: RedactTarget,
): Promise<ProviderEvent> {
    const base = mapHttpStatus(response.status);
    let payload: ErrorPayload = { message: "", type: "", code: "" };
    try {
        payload = extractErrorPayload(await response.text());
    } catch {
        payload = { message: "", type: "", code: "" };
    }
    const mapping = classifyErrorPayload(payload) ?? base;
    const detail = redactSecrets(payload.message, secret);
    const head = `${label}返回 HTTP ${response.status}`;
    const text = detail ? `${head}：${detail}。${ERROR_HINTS[mapping.code]}` : `${head}。${ERROR_HINTS[mapping.code]}`;
    return { type: "error", code: mapping.code, message: text, retryable: mapping.retryable };
}

export function networkErrorEvent(
    label: string,
    cause: unknown,
    retryable = true,
    secret?: RedactTarget,
): ProviderEvent {
    const rawDetail = cause instanceof Error ? sanitizeDetail(cause.message) : "";
    const detail = redactSecrets(rawDetail, secret);
    const text = detail
        ? `${label}连接失败：${detail}。${ERROR_HINTS.E_NETWORK}`
        : `${label}连接失败。${ERROR_HINTS.E_NETWORK}`;
    return { type: "error", code: "E_NETWORK", message: text, retryable };
}

export function requestErrorEvent(error: unknown): ProviderEvent {
    if (error instanceof ProviderRequestError) {
        return {
            type: "error",
            code: error.code,
            message: error.message,
            retryable: error.retryable,
        };
    }
    return {
        type: "error",
        code: "E_INTERNAL",
        message: `请求构造失败，已停止本次调用。${ERROR_HINTS.E_INTERNAL}`,
        retryable: false,
    };
}

/** 最终错误附带可读的重试信息，避免用户误以为请求没有自动重试。 */
export function withRetryNotice(event: ProviderEvent, retries: number): ProviderEvent {
    if (retries <= 0 || event.type !== "error") {
        return event;
    }
    return { ...event, message: `${event.message}（已重试 ${retries} 次）` };
}

export type NormalizedToolArguments = { ok: true; value: string } | { ok: false; message: string };

/**
 * 聚合后的工具参数必须是 JSON 对象。空字符串按零参数 `{}` 处理，
 * 这是部分兼容服务与零参数函数的常见返回。
 */
export function normalizeToolArguments(raw: string): NormalizedToolArguments {
    const trimmed = raw.trim();
    if (!trimmed) {
        return { ok: true, value: "{}" };
    }
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return { ok: false, message: "工具参数不是 JSON 对象" };
        }
        return { ok: true, value: trimmed };
    } catch {
        return { ok: false, message: "工具参数不是合法 JSON" };
    }
}

export function isAbortError(error: unknown): boolean {
    if (typeof error !== "object" || error === null) {
        return false;
    }
    return (error as { name?: unknown }).name === "AbortError";
}

export interface ConnectStreamOptions {
    signal: AbortSignal;
    fetch: FetchLike;
    timeoutMs?: number;
    retry?: RetryPolicy;
    secret?: RedactTarget;
}

export type ConnectStreamResult =
    | {
          ok: true;
          response: Response;
          body: ReadableStream<Uint8Array>;
          linked: LinkedSignal;
          retries: number;
      }
    | { ok: false; event: ProviderEvent; retries: number };

/**
 * 建立流式请求并处理 429/5xx/网络错误重试。
 *
 * - 只有在还没有向调用方发出任何事件时才会重试，避免重复文本；
 * - 重试等待可被 `signal` 打断，取消后返回 `done:cancelled`；
 * - 成功时把 linked signal 交给调用方，在流读取结束后必须 abort/dispose。
 */
export async function connectStream(
    label: string,
    url: string,
    init: RequestInit,
    options: ConnectStreamOptions,
): Promise<ConnectStreamResult> {
    const policy = resolveRetryPolicy(options.retry);
    let retries = 0;

    for (;;) {
        if (options.signal.aborted) {
            return { ok: false, event: { type: "done", finishReason: "cancelled" }, retries };
        }

        const linked = linkAbortSignals(options.signal, options.timeoutMs);
        let retryableEvent: ProviderEvent | null = null;

        try {
            let response: Response;
            try {
                response = await options.fetch(url, { ...init, signal: linked.signal });
            } catch (error) {
                if (options.signal.aborted) {
                    linked.dispose();
                    return { ok: false, event: { type: "done", finishReason: "cancelled" }, retries };
                }
                const timedOut = linked.timedOut();
                retryableEvent = timedOut
                    ? networkErrorEvent(label, new Error("请求超时"), true, options.secret)
                    : networkErrorEvent(label, error, true, options.secret);
                linked.dispose();
                if (!canRetry(retryableEvent, retries, policy)) {
                    return { ok: false, event: withRetryNotice(retryableEvent, retries), retries };
                }
                retries += 1;
                if (!(await sleepWithSignal(retryDelayMs(retries - 1, policy), options.signal))) {
                    return { ok: false, event: { type: "done", finishReason: "cancelled" }, retries };
                }
                continue;
            }

            if (!response.ok) {
                const event = await errorEventFromResponse(response, label, options.secret);
                linked.dispose();
                if (!canRetry(event, retries, policy)) {
                    return { ok: false, event: withRetryNotice(event, retries), retries };
                }
                retries += 1;
                if (!(await sleepWithSignal(retryDelayMs(retries - 1, policy), options.signal))) {
                    return { ok: false, event: { type: "done", finishReason: "cancelled" }, retries };
                }
                continue;
            }

            const body = response.body;
            if (!body) {
                linked.dispose();
                const event = networkErrorEvent(label, new Error("响应缺少 body"), false, options.secret);
                return { ok: false, event: withRetryNotice(event, retries), retries };
            }

            return { ok: true, response, body, linked, retries };
        } catch (error) {
            linked.dispose();
            throw error;
        }
    }
}

function canRetry(event: ProviderEvent, retries: number, policy: ResolvedRetryPolicy): boolean {
    return event.type === "error" && event.retryable && retries < policy.maxRetries;
}

function extractErrorPayload(raw: string): ErrorPayload {
    const text = raw.trim();
    if (!text) {
        return { message: "", type: "", code: "" };
    }
    try {
        const parsed = JSON.parse(text) as unknown;
        const record = asRecord(parsed);
        const error = asRecord(record?.error);
        const message = asString(error?.message) ?? asString(record?.message) ?? "";
        return {
            message: sanitizeDetail(message),
            type: asString(error?.type) ?? asString(record?.type) ?? "",
            code: asString(error?.code) ?? asString(record?.code) ?? "",
        };
    } catch {
        // 非 JSON 响应按原文截断。
    }
    return { message: sanitizeDetail(text), type: "", code: "" };
}

import { z } from "zod";
import { createUlid } from "../../util/ulid";
import { hasControlCharacters } from "../workspaces/text";

export const SESSION_EVENT_VERSION = 1;
export const SESSION_META_VERSION = 1;
export const SESSION_INDEX_VERSION = 1;
export const SESSION_TITLE_MAX = 120;
export const SESSION_MESSAGE_TEXT_MAX = 500_000;
export const DEFAULT_SESSION_TITLE = "新会话";
export const SESSION_ID_PATTERN = /^ses_[0-9A-HJKMNP-TV-Z]{26}$/;

export const sessionIdSchema = z.string().regex(SESSION_ID_PATTERN, "会话 id 必须是 ses_ 前缀的 26 位 ULID");

export const sessionModeSchema = z.enum(["build", "plan"]);
export type SessionMode = z.output<typeof sessionModeSchema>;

export const sessionTitleSchema = z
    .string()
    .trim()
    .min(1, "会话标题不能为空")
    .max(SESSION_TITLE_MAX, `会话标题不能超过 ${SESSION_TITLE_MAX} 个字符`)
    .refine((value) => !hasControlCharacters(value), "会话标题不能包含控制字符");

export const sessionModelSchema = z
    .object({
        providerId: z.string().trim().min(1).max(120),
        modelId: z.string().trim().min(1).max(200),
    })
    .loose();
export type SessionModelRef = z.output<typeof sessionModelSchema>;

const isoDateTimeSchema = z.iso.datetime({ offset: true });
const messageTextSchema = z.string().max(SESSION_MESSAGE_TEXT_MAX, "消息文本过长");
const nonNegativeInteger = z.number().int().nonnegative();

export const sessionReferenceSchema = z
    .object({
        kind: z.enum(["file", "image", "node"]),
        id: z.string().trim().min(1).max(32_767),
        label: z.string().trim().min(1).max(500),
        detail: z.string().max(2_000).optional(),
        size: z.number().int().nonnegative().optional(),
        modifiedAt: isoDateTimeSchema.optional(),
        nodeType: z.string().max(80).optional(),
        code: z.string().max(200).optional(),
        note: z.string().max(2_000).optional(),
    })
    .loose();
export type SessionReference = z.output<typeof sessionReferenceSchema>;

export const SESSION_EVENT_TYPES = [
    "session.start",
    "session.title",
    "session.mode",
    "session.model",
    "user.message",
    "assistant.message",
    "tool.call",
    "tool.result",
    "permission.decision",
    "map.patch",
    "usage",
    "compaction",
    "error",
] as const;
export type SessionEventType = (typeof SESSION_EVENT_TYPES)[number];

const toolCallSchema = z
    .object({
        id: z.string().trim().min(1).max(200),
        name: z.string().trim().min(1).max(200),
        input: z.unknown().optional(),
    })
    .loose();
export type SessionToolCall = z.output<typeof toolCallSchema>;

const usageSchema = z
    .object({
        inputTokens: nonNegativeInteger,
        outputTokens: nonNegativeInteger,
        cachedInputTokens: nonNegativeInteger.optional(),
        costUsd: z.number().nonnegative().optional(),
    })
    .loose();

/** 已知事件的数据 schema；未知类型保留原文，供后续版本兼容。 */
export const SESSION_EVENT_DATA_SCHEMAS: Record<SessionEventType, z.ZodType> = {
    "session.start": z
        .object({
            title: sessionTitleSchema.optional(),
            workspace: z.string().max(32_767).optional(),
            model: sessionModelSchema.optional(),
            mode: sessionModeSchema.default("build"),
        })
        .loose(),
    "session.title": z.object({ title: sessionTitleSchema }).loose(),
    "session.mode": z.object({ mode: sessionModeSchema }).loose(),
    "session.model": z.object({ model: sessionModelSchema }).loose(),
    "user.message": z
        .object({
            text: messageTextSchema,
            mentions: z.array(z.string().max(32_767)).max(50).optional(),
            references: z.array(sessionReferenceSchema).max(50).optional(),
        })
        .loose(),
    "assistant.message": z
        .object({
            text: messageTextSchema,
            toolCalls: z.array(toolCallSchema).max(200).optional(),
            partial: z.boolean().optional(),
            replacesSeq: z.number().int().positive().optional(),
        })
        .loose(),
    "tool.call": z
        .object({
            id: z.string().trim().min(1).max(200),
            name: z.string().trim().min(1).max(200),
            input: z.unknown().optional(),
        })
        .loose(),
    "tool.result": z
        .object({
            id: z.string().trim().min(1).max(200),
            ok: z.boolean(),
            summary: z.string().max(20_000).default(""),
            content: z.string().max(100_000).optional(),
            code: z.string().trim().min(1).max(80).optional(),
            denied: z.boolean().optional(),
            cancelled: z.boolean().optional(),
            truncated: z.boolean().optional(),
            artifact: z.string().max(32_767).optional(),
        })
        .loose(),
    "permission.decision": z
        .object({
            id: z.string().trim().min(1).max(200),
            decision: z.enum(["allow_once", "allow_session", "deny"]),
            scope: z.string().max(500).optional(),
            reason: z.string().max(2_000).optional(),
        })
        .loose(),
    "map.patch": z
        .object({
            revision: nonNegativeInteger,
            ops: z.array(z.unknown()).max(500).optional(),
            result: z.string().max(2_000).optional(),
        })
        .loose(),
    usage: usageSchema,
    compaction: z
        .object({
            fromSeq: z.number().int().positive(),
            summary: z.string().max(50_000),
            keepSeqs: z.array(z.number().int().positive()).max(500).optional(),
        })
        .loose(),
    error: z
        .object({
            code: z.string().trim().min(1).max(80),
            message: z.string().max(20_000),
            retryable: z.boolean().optional(),
        })
        .loose(),
};

export const sessionEventSchema = z
    .object({
        v: z.literal(SESSION_EVENT_VERSION),
        seq: z.number().int().positive(),
        ts: isoDateTimeSchema,
        type: z.string().trim().min(1).max(80),
        data: z.record(z.string(), z.unknown()),
    })
    .loose();
export type SessionEvent = z.output<typeof sessionEventSchema>;

export const sessionMetaSchema = z
    .object({
        version: z.literal(SESSION_META_VERSION),
        id: sessionIdSchema,
        title: sessionTitleSchema,
        createdAt: isoDateTimeSchema,
        updatedAt: isoDateTimeSchema,
        model: sessionModelSchema.optional(),
        mode: sessionModeSchema,
        messageCount: nonNegativeInteger,
        lastSeq: nonNegativeInteger,
    })
    .strict();
export type SessionMeta = z.output<typeof sessionMetaSchema>;

export const sessionIndexSchema = z
    .object({
        version: z.literal(SESSION_INDEX_VERSION),
        items: z.array(sessionMetaSchema),
    })
    .strict();

export type SessionWarningCode =
    | "SESSION_INDEX_CORRUPT"
    | "SESSION_INDEX_FUTURE_VERSION"
    | "SESSION_INDEX_BACKUP_FAILED"
    | "SESSION_INDEX_WRITE_FAILED"
    | "SESSION_META_CORRUPT"
    | "SESSION_META_FUTURE_VERSION"
    | "SESSION_META_INVALID"
    | "SESSION_META_REPAIRED"
    | "SESSION_META_WRITE_FAILED"
    | "SESSION_LOG_MISSING"
    | "SESSION_LOG_CORRUPT"
    | "SESSION_LINE_INVALID"
    | "SESSION_EVENT_INVALID"
    | "SESSION_SEQ_INVALID"
    | "SESSION_EMPTY";

export interface SessionWarning {
    code: SessionWarningCode;
    message: string;
    path?: string;
    line?: number;
}

export function sessionWarning(
    code: SessionWarningCode,
    message: string,
    path?: string,
    line?: number,
): SessionWarning {
    return {
        code,
        message,
        ...(path !== undefined ? { path } : {}),
        ...(line !== undefined ? { line } : {}),
    };
}

export type SessionIndexStatus = "missing" | "loaded" | "repaired" | "future";

export interface SessionIndexState {
    version: typeof SESSION_INDEX_VERSION;
    items: SessionMeta[];
    status: SessionIndexStatus;
    readOnly: boolean;
    warnings: SessionWarning[];
}

export interface SessionToolExecution {
    id: string;
    name: string;
    input?: unknown;
    ok?: boolean;
    summary?: string;
    content?: string;
    code?: string;
    denied?: boolean;
    cancelled?: boolean;
    truncated?: boolean;
    artifact?: string;
    callSeq?: number;
    resultSeq?: number;
    /** 事件时间戳，供工具卡片显示耗时。 */
    callAt?: string;
    resultAt?: string;
}

export interface SessionMessage {
    seq: number;
    at: string;
    role: "user" | "assistant";
    text: string;
    partial?: boolean;
    toolCalls?: SessionToolCall[];
    references?: SessionReference[];
    /** 重新生成时标记被替换的 assistant 消息序号。 */
    replacesSeq?: number;
}

export interface SessionUsageSummary {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    costUsd?: number;
}

/** 历史压缩摘要；原始消息仍保留在 JSONL，后续请求只发送摘要与最近消息。 */
export interface SessionCompaction {
    /** `compaction` 事件自身的序号与时间。 */
    seq: number;
    at: string;
    /** 已被摘要覆盖的最后一条消息序号。 */
    fromSeq: number;
    summary: string;
    /** 明确保留原文的消息序号（默认最近两轮）。 */
    keepSeqs?: number[];
    /** 被摘要覆盖的用户/助手消息数，读取时按事件流计算。 */
    compactedMessages: number;
}

export interface SessionDetail {
    meta: SessionMeta;
    events: SessionEvent[];
    messages: SessionMessage[];
    tools: SessionToolExecution[];
    usage: SessionUsageSummary;
    compactions: SessionCompaction[];
    warnings: SessionWarning[];
    skippedLines: number;
    readOnly: boolean;
}

export interface CreateSessionInput {
    title?: string;
    mode?: SessionMode;
    model?: SessionModelRef;
    workspace?: string;
}

export type ParsedSessionEvent =
    | { ok: true; event: SessionEvent }
    | { ok: false; kind: "json" | "event"; reason: string };

function formatIssues(error: z.ZodError): string {
    return error.issues
        .map((issue) => {
            const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
            return `${path}: ${issue.message}`;
        })
        .join("; ");
}

/** 解析单行 JSONL；已知事件额外校验 data，未知类型保留供前向兼容。 */
export function parseSessionEventLine(line: string): ParsedSessionEvent {
    const trimmed = line.replace(/^\uFEFF/, "").trim();
    if (!trimmed) {
        return { ok: false, kind: "json", reason: "空行" };
    }

    let raw: unknown;
    try {
        raw = JSON.parse(trimmed);
    } catch (error) {
        return { ok: false, kind: "json", reason: `不是合法 JSON：${(error as Error).message}` };
    }

    const envelope = sessionEventSchema.safeParse(raw);
    if (!envelope.success) {
        return { ok: false, kind: "event", reason: `事件字段无效：${formatIssues(envelope.error)}` };
    }

    const dataSchema = SESSION_EVENT_DATA_SCHEMAS[envelope.data.type as SessionEventType];
    if (!dataSchema) {
        return { ok: true, event: envelope.data };
    }

    const data = dataSchema.safeParse(envelope.data.data);
    if (!data.success) {
        return {
            ok: false,
            kind: "event",
            reason: `事件 ${envelope.data.type} 数据无效：${formatIssues(data.error)}`,
        };
    }

    return {
        ok: true,
        event: { ...envelope.data, data: data.data as Record<string, unknown> },
    };
}

export function normalizeSessionTitle(value: string): string {
    const parsed = sessionTitleSchema.safeParse(value);
    if (!parsed.success) {
        throw new Error(formatIssues(parsed.error));
    }
    return parsed.data;
}

/** 会话 id 与工作区 id 共用 ULID 口径，前缀区分。 */
export function createSessionId(nowMs: number = Date.now(), random?: Uint8Array): string {
    return createUlid("ses", nowMs, random);
}

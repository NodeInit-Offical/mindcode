import { randomBytes } from "node:crypto";
import {
    type Dirent,
    appendFileSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { atomicWriteFile } from "../../util/atomic-write";
import { SessionError } from "./errors";
import { assertSessionId, resolveSessionPaths, sessionLogFile, sessionMetaFile, sessionTrashDir } from "./paths";
import type { SessionPaths } from "./paths";
import {
    type CreateSessionInput,
    DEFAULT_SESSION_TITLE,
    SESSION_EVENT_DATA_SCHEMAS,
    SESSION_EVENT_VERSION,
    SESSION_INDEX_VERSION,
    SESSION_META_VERSION,
    type SessionCompaction,
    type SessionDetail,
    type SessionEvent,
    type SessionEventType,
    type SessionIndexState,
    type SessionMessage,
    type SessionMeta,
    type SessionReference,
    type SessionToolCall,
    type SessionToolExecution,
    type SessionUsageSummary,
    type SessionWarning,
    createSessionId,
    normalizeSessionTitle,
    parseSessionEventLine,
    sessionEventSchema,
    sessionIndexSchema,
    sessionMetaSchema,
    sessionWarning,
} from "./schema";

export interface SessionStoreOptions {
    now?: () => Date;
    /** 测试可注入固定随机字节；默认使用 crypto.randomBytes(10)。 */
    random?: () => Uint8Array;
}

interface ReadEventsResult {
    events: SessionEvent[];
    warnings: SessionWarning[];
    skippedLines: number;
}

interface ScanMetasResult {
    items: SessionMeta[];
    warnings: SessionWarning[];
}

const WARNING_LIMIT = 50;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pushWarning(warnings: SessionWarning[], warning: SessionWarning): void {
    if (warnings.length < WARNING_LIMIT) {
        warnings.push(warning);
    }
}

function sortMetas(items: SessionMeta[]): SessionMeta[] {
    return [...items].sort((left, right) => {
        if (left.updatedAt !== right.updatedAt) {
            return right.updatedAt.localeCompare(left.updatedAt);
        }
        return left.id.localeCompare(right.id);
    });
}

function sameMeta(left: SessionMeta, right: SessionMeta): boolean {
    return (
        left.title === right.title &&
        left.createdAt === right.createdAt &&
        left.updatedAt === right.updatedAt &&
        left.mode === right.mode &&
        left.messageCount === right.messageCount &&
        left.lastSeq === right.lastSeq &&
        (left.model?.providerId ?? "") === (right.model?.providerId ?? "") &&
        (left.model?.modelId ?? "") === (right.model?.modelId ?? "")
    );
}

function sameIndex(left: readonly SessionMeta[], right: readonly SessionMeta[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        const item = left[index];
        const other = right[index];
        if (!item || !other || !sameMeta(item, other)) {
            return false;
        }
    }
    return true;
}

/** 从事件流重建元数据，JSONL 是唯一真相源，meta/index 只是可重建缓存。 */
function deriveMeta(base: SessionMeta, events: readonly SessionEvent[]): SessionMeta {
    let title = base.title;
    let mode = base.mode;
    let model = base.model;
    const messageSeqs = new Set<number>();

    for (const event of events) {
        const data = event.data;
        switch (event.type) {
            case "session.start": {
                if (typeof data.title === "string" && data.title.trim()) {
                    title = data.title;
                }
                if (typeof data.mode === "string" && (data.mode === "build" || data.mode === "plan")) {
                    mode = data.mode;
                }
                if (
                    isPlainObject(data.model) &&
                    typeof data.model.providerId === "string" &&
                    typeof data.model.modelId === "string"
                ) {
                    model = { providerId: data.model.providerId, modelId: data.model.modelId };
                }
                break;
            }
            case "session.title":
                if (typeof data.title === "string" && data.title.trim()) {
                    title = data.title;
                }
                break;
            case "session.mode":
                if (data.mode === "build" || data.mode === "plan") {
                    mode = data.mode;
                }
                break;
            case "session.model":
                if (
                    isPlainObject(data.model) &&
                    typeof data.model.providerId === "string" &&
                    typeof data.model.modelId === "string"
                ) {
                    model = { providerId: data.model.providerId, modelId: data.model.modelId };
                }
                break;
            case "user.message":
            case "assistant.message":
                messageSeqs.add(event.seq);
                if (
                    event.type === "assistant.message" &&
                    typeof data.replacesSeq === "number" &&
                    data.replacesSeq > 0
                ) {
                    messageSeqs.delete(data.replacesSeq);
                }
                break;
            default:
                break;
        }
    }

    const last = events.at(-1);
    return {
        version: SESSION_META_VERSION,
        id: base.id,
        title,
        createdAt: base.createdAt,
        updatedAt: last?.ts ?? base.updatedAt,
        ...(model ? { model } : {}),
        mode,
        messageCount: messageSeqs.size,
        lastSeq: last?.seq ?? 0,
    };
}

function buildTranscript(events: readonly SessionEvent[]): {
    messages: SessionMessage[];
    tools: SessionToolExecution[];
    usage: SessionUsageSummary;
    compactions: SessionCompaction[];
} {
    const messages: SessionMessage[] = [];
    const tools = new Map<string, SessionToolExecution>();
    const order: string[] = [];
    const replacedSeqs = new Set<number>();
    const toolIdsByMessageSeq = new Map<number, string[]>();
    const compactionEvents: Array<Omit<SessionCompaction, "compactedMessages">> = [];
    const usage: SessionUsageSummary = {
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
    };
    let hasCost = false;

    const remember = (id: string): void => {
        if (!order.includes(id)) {
            order.push(id);
        }
    };

    for (const event of events) {
        const data = event.data;
        switch (event.type) {
            case "user.message": {
                const references = Array.isArray(data.references) ? (data.references as SessionReference[]) : undefined;
                messages.push({
                    seq: event.seq,
                    at: event.ts,
                    role: "user",
                    text: typeof data.text === "string" ? data.text : "",
                    ...(references && references.length > 0 ? { references } : {}),
                });
                break;
            }
            case "assistant.message": {
                const toolCalls = Array.isArray(data.toolCalls) ? (data.toolCalls as SessionToolCall[]) : undefined;
                const replacesSeq =
                    typeof data.replacesSeq === "number" && data.replacesSeq > 0 ? data.replacesSeq : undefined;
                if (replacesSeq !== undefined) {
                    replacedSeqs.add(replacesSeq);
                }
                if (toolCalls && toolCalls.length > 0) {
                    toolIdsByMessageSeq.set(
                        event.seq,
                        toolCalls.map((call) => call.id),
                    );
                }
                messages.push({
                    seq: event.seq,
                    at: event.ts,
                    role: "assistant",
                    text: typeof data.text === "string" ? data.text : "",
                    ...(data.partial === true ? { partial: true } : {}),
                    ...(toolCalls ? { toolCalls } : {}),
                    ...(replacesSeq !== undefined ? { replacesSeq } : {}),
                });
                break;
            }
            case "tool.call": {
                const id = typeof data.id === "string" ? data.id : "";
                if (!id) {
                    break;
                }
                remember(id);
                const previous = tools.get(id);
                tools.set(id, {
                    ...(previous ?? { id, name: "unknown" }),
                    id,
                    name: typeof data.name === "string" ? data.name : (previous?.name ?? "unknown"),
                    ...(data.input !== undefined ? { input: data.input } : {}),
                    callSeq: event.seq,
                    callAt: event.ts,
                });
                break;
            }
            case "tool.result": {
                const id = typeof data.id === "string" ? data.id : "";
                if (!id) {
                    break;
                }
                remember(id);
                const previous = tools.get(id) ?? { id, name: "unknown" };
                tools.set(id, {
                    ...previous,
                    ...(data.ok === true ? { ok: true } : { ok: false }),
                    summary: typeof data.summary === "string" ? data.summary : (previous.summary ?? ""),
                    ...(typeof data.content === "string" ? { content: data.content } : {}),
                    ...(typeof data.code === "string" ? { code: data.code } : {}),
                    ...(data.denied === true ? { denied: true } : {}),
                    ...(data.cancelled === true ? { cancelled: true } : {}),
                    ...(data.truncated === true ? { truncated: true } : {}),
                    ...(typeof data.artifact === "string" ? { artifact: data.artifact } : {}),
                    resultSeq: event.seq,
                    resultAt: event.ts,
                });
                break;
            }
            case "usage": {
                usage.requests += 1;
                if (typeof data.inputTokens === "number") {
                    usage.inputTokens += data.inputTokens;
                }
                if (typeof data.outputTokens === "number") {
                    usage.outputTokens += data.outputTokens;
                }
                if (typeof data.cachedInputTokens === "number") {
                    usage.cachedInputTokens += data.cachedInputTokens;
                }
                if (typeof data.costUsd === "number") {
                    hasCost = true;
                    usage.costUsd = (usage.costUsd ?? 0) + data.costUsd;
                }
                break;
            }
            case "compaction": {
                const fromSeq = typeof data.fromSeq === "number" ? data.fromSeq : 0;
                const summary = typeof data.summary === "string" ? data.summary : "";
                if (fromSeq > 0 && summary.trim().length > 0) {
                    const keepSeqs = Array.isArray(data.keepSeqs)
                        ? data.keepSeqs.filter((value): value is number => typeof value === "number")
                        : undefined;
                    compactionEvents.push({
                        seq: event.seq,
                        at: event.ts,
                        fromSeq,
                        summary,
                        ...(keepSeqs && keepSeqs.length > 0 ? { keepSeqs } : {}),
                    });
                }
                break;
            }
            default:
                break;
        }
    }

    const currentMessages = messages.filter((message) => !replacedSeqs.has(message.seq));
    const replacedToolIds = new Set<string>();
    for (const seq of replacedSeqs) {
        for (const id of toolIdsByMessageSeq.get(seq) ?? []) {
            replacedToolIds.add(id);
        }
    }

    return {
        messages: currentMessages,
        tools: order
            .map((id) => tools.get(id))
            .filter((tool): tool is SessionToolExecution => tool !== undefined && !replacedToolIds.has(tool.id)),
        usage: hasCost
            ? usage
            : {
                  requests: usage.requests,
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  cachedInputTokens: usage.cachedInputTokens,
              },
        compactions: compactionEvents.map((compaction) => ({
            ...compaction,
            compactedMessages: currentMessages.filter(
                (message) => message.seq <= compaction.fromSeq && !compaction.keepSeqs?.includes(message.seq),
            ).length,
        })),
    };
}

/**
 * 工作区会话存储（03 §9.4）：
 * - `sessions/<id>.jsonl` 追加事件，逐行 `{v,seq,ts,type,data}`；
 * - `sessions/<id>.meta.json` 缓存标题、模型、消息数与最后序号；
 * - `sessions/index.json` 缓存会话列表，均可从 JSONL/meta 重建；
 * - 恢复时按 seq 重放，损坏行跳过并返回警告。
 */
export class SessionStore {
    readonly paths: SessionPaths;
    private readonly now: () => Date;
    private readonly random: () => Uint8Array;
    private readonly cache = new Map<string, SessionMeta>();

    constructor(sessionsDir: string, options: SessionStoreOptions = {}) {
        this.paths = resolveSessionPaths(sessionsDir);
        this.now = options.now ?? (() => new Date());
        this.random = options.random ?? (() => randomBytes(10));
    }

    /** 新建会话：JSONL 首行 `session.start`，随后写 meta 并同步 index。 */
    create(input: CreateSessionInput = {}): SessionMeta {
        mkdirSync(this.paths.sessionsDir, { recursive: true });
        const now = this.now();
        const id = createSessionId(now.getTime(), this.random());
        const title = this.cleanTitle(input.title ?? DEFAULT_SESSION_TITLE);
        const mode = input.mode ?? "build";
        const model = input.model;
        const startData: Record<string, unknown> = {
            title,
            mode,
            ...(input.workspace ? { workspace: input.workspace } : {}),
            ...(model ? { model } : {}),
        };
        const event = this.makeEvent(1, "session.start", startData, now);
        const logFile = sessionLogFile(this.paths, id);

        writeFileSync(logFile, `${JSON.stringify(event)}\n`, { encoding: "utf8", flag: "wx" });
        const meta: SessionMeta = {
            version: SESSION_META_VERSION,
            id,
            title,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
            ...(model ? { model } : {}),
            mode,
            messageCount: 0,
            lastSeq: 1,
        };
        try {
            this.writeMeta(meta);
        } catch (error) {
            rmSync(logFile, { force: true });
            throw error;
        }
        this.cache.set(id, meta);
        this.syncIndex();
        return { ...meta };
    }

    /** 追加一个最终事件；delta 不应写入。返回补全 seq/ts 后的事件。 */
    append(id: string, type: string, data: Record<string, unknown> = {}): SessionEvent {
        const safeId = assertSessionId(id);
        if (!isPlainObject(data)) {
            throw new SessionError("E_SESSION_INVALID", "事件 data 必须是对象");
        }
        const meta = this.loadMeta(safeId);
        const now = this.now();
        const event = this.makeEvent(meta.lastSeq + 1, type, data, now);
        appendFileSync(sessionLogFile(this.paths, safeId), `${JSON.stringify(event)}\n`, "utf8");

        const next: SessionMeta = {
            ...meta,
            lastSeq: event.seq,
            updatedAt: event.ts,
            messageCount:
                meta.messageCount + (event.type === "user.message" || event.type === "assistant.message" ? 1 : 0),
        };
        if (event.type === "session.title" && typeof event.data.title === "string") {
            next.title = event.data.title;
        }
        if (event.type === "session.mode" && (event.data.mode === "build" || event.data.mode === "plan")) {
            next.mode = event.data.mode;
        }
        if (event.type === "session.model" && isPlainObject(event.data.model)) {
            const model = event.data.model;
            if (typeof model.providerId === "string" && typeof model.modelId === "string") {
                next.model = { providerId: model.providerId, modelId: model.modelId };
            }
        }
        if (event.type === "session.start") {
            if (typeof event.data.title === "string" && event.data.title.trim()) {
                next.title = event.data.title;
            }
            if (event.data.mode === "build" || event.data.mode === "plan") {
                next.mode = event.data.mode;
            }
            if (isPlainObject(event.data.model)) {
                const model = event.data.model;
                if (typeof model.providerId === "string" && typeof model.modelId === "string") {
                    next.model = { providerId: model.providerId, modelId: model.modelId };
                }
            }
        }
        this.writeMeta(next);
        this.cache.set(safeId, next);
        return event;
    }

    /** 只读取元数据；已有缓存时不会重放事件流。 */
    getMeta(id: string): SessionMeta {
        return this.loadMeta(assertSessionId(id));
    }

    /** 读取并恢复会话；损坏行跳过，meta 与事件不一致时自动修复。 */
    read(id: string): SessionDetail {
        const safeId = assertSessionId(id);
        const warnings: SessionWarning[] = [];
        const meta = this.loadMeta(safeId, warnings);
        const logFile = sessionLogFile(this.paths, safeId);
        let events: SessionEvent[] = [];
        let skippedLines = 0;

        if (!existsSync(logFile)) {
            pushWarning(warnings, sessionWarning("SESSION_LOG_MISSING", "会话事件文件缺失，仅返回元数据", logFile));
        } else {
            const result = this.readEvents(logFile);
            events = result.events;
            skippedLines = result.skippedLines;
            warnings.push(...result.warnings);
        }

        let current = meta;
        if (events.length > 0) {
            const derived = deriveMeta(meta, events);
            if (!sameMeta(meta, derived)) {
                current = derived;
                try {
                    this.writeMeta(derived);
                    this.cache.set(safeId, derived);
                    pushWarning(
                        warnings,
                        sessionWarning(
                            "SESSION_META_REPAIRED",
                            "会话元数据与事件流不一致，已按事件流修复",
                            sessionMetaFile(this.paths, safeId),
                        ),
                    );
                } catch (error) {
                    pushWarning(
                        warnings,
                        sessionWarning(
                            "SESSION_META_WRITE_FAILED",
                            `修复会话元数据失败：${(error as Error).message}`,
                            sessionMetaFile(this.paths, safeId),
                        ),
                    );
                }
            }
        } else if (meta.lastSeq > 0) {
            pushWarning(warnings, sessionWarning("SESSION_EMPTY", "会话没有可重放的有效事件", logFile));
        }

        const transcript = buildTranscript(events);
        return {
            meta: current,
            events,
            messages: transcript.messages,
            tools: transcript.tools,
            usage: transcript.usage,
            compactions: transcript.compactions,
            warnings,
            skippedLines,
            readOnly: false,
        };
    }

    /** 会话列表；读取所有 meta 并让 index 与之保持一致，index 可随时重建。 */
    list(): SessionIndexState {
        const scan = this.scanMetas();
        const index = this.readIndex();
        const warnings = [...index.warnings, ...scan.warnings];

        if (index.status === "future") {
            return {
                version: SESSION_INDEX_VERSION,
                items: scan.items,
                status: "future",
                readOnly: true,
                warnings,
            };
        }

        if (index.status === "loaded" && sameIndex(index.items, scan.items)) {
            return {
                version: SESSION_INDEX_VERSION,
                items: scan.items,
                status: "loaded",
                readOnly: false,
                warnings,
            };
        }

        if (index.status === "missing" && scan.items.length === 0) {
            return {
                version: SESSION_INDEX_VERSION,
                items: [],
                status: "missing",
                readOnly: false,
                warnings,
            };
        }

        warnings.push(...this.writeIndex(scan.items));
        return {
            version: SESSION_INDEX_VERSION,
            items: scan.items,
            status: "repaired",
            readOnly: false,
            warnings,
        };
    }

    rebuildIndex(): SessionIndexState {
        return this.list();
    }

    /** 重命名会追加 `session.title` 事件，保留历史可审计。 */
    rename(id: string, title: string): SessionMeta {
        const safeId = assertSessionId(id);
        const normalized = this.cleanTitle(title);
        const meta = this.loadMeta(safeId);
        if (meta.title === normalized) {
            return { ...meta };
        }
        this.append(safeId, "session.title", { title: normalized });
        const updated = this.loadMeta(safeId);
        this.syncIndex();
        return { ...updated };
    }

    /** 移入 `sessions/.trash/<时间>-<id>/`，不直接删除用户数据；返回回收目录路径。 */
    remove(id: string): string {
        const safeId = assertSessionId(id);
        const metaFile = sessionMetaFile(this.paths, safeId);
        const logFile = sessionLogFile(this.paths, safeId);
        if (!existsSync(metaFile) && !existsSync(logFile)) {
            throw new SessionError("E_SESSION_NOT_FOUND", `会话不存在：${safeId}`);
        }

        const target = this.nextTrashDirectory(safeId);
        mkdirSync(target, { recursive: true });
        if (existsSync(metaFile)) {
            renameSync(metaFile, join(target, basename(metaFile)));
        }
        if (existsSync(logFile)) {
            renameSync(logFile, join(target, basename(logFile)));
        }
        this.cache.delete(safeId);
        this.syncIndex();
        return target;
    }

    private cleanTitle(value: string): string {
        try {
            return normalizeSessionTitle(value);
        } catch (error) {
            throw new SessionError("E_SESSION_INVALID", `会话标题无效：${(error as Error).message}`);
        }
    }

    private nextTrashDirectory(id: string): string {
        const stamp = String(this.now().getTime());
        for (let attempt = 0; attempt < 100; attempt += 1) {
            const suffix = attempt === 0 ? "" : `-${attempt}`;
            const directory = `${sessionTrashDir(this.paths, id, stamp)}${suffix}`;
            if (!existsSync(directory)) {
                return directory;
            }
        }
        return `${sessionTrashDir(this.paths, id, stamp)}-${Date.now()}`;
    }

    private makeEvent(seq: number, type: string, data: Record<string, unknown>, now: Date): SessionEvent {
        const dataSchema = SESSION_EVENT_DATA_SCHEMAS[type as SessionEventType];
        let parsedData = data;
        if (dataSchema) {
            const parsed = dataSchema.safeParse(data);
            if (!parsed.success) {
                throw new SessionError("E_SESSION_INVALID", `事件 ${type} 数据无效`);
            }
            parsedData = parsed.data as Record<string, unknown>;
        }
        const event = {
            v: SESSION_EVENT_VERSION,
            seq,
            ts: now.toISOString(),
            type,
            data: parsedData,
        };
        const validated = sessionEventSchema.safeParse(event);
        if (!validated.success) {
            throw new SessionError("E_SESSION_INVALID", `事件 ${type} 无效`);
        }
        return validated.data;
    }

    private loadMeta(id: string, warnings?: SessionWarning[]): SessionMeta {
        const cached = this.cache.get(id);
        if (cached) {
            return { ...cached, ...(cached.model ? { model: { ...cached.model } } : {}) };
        }

        const metaFile = sessionMetaFile(this.paths, id);
        const reportRepair = (message: string): void => {
            if (warnings) {
                pushWarning(warnings, sessionWarning("SESSION_META_REPAIRED", message, metaFile));
            }
        };
        if (existsSync(metaFile)) {
            let raw: unknown;
            try {
                raw = JSON.parse(readFileSync(metaFile, "utf8").replace(/^\uFEFF/, ""));
            } catch {
                reportRepair("会话元数据不是合法 JSON，已按事件流重建");
                return this.recoverMeta(id, "会话元数据不是合法 JSON，已按事件流重建");
            }
            if (isPlainObject(raw) && typeof raw.version === "number" && raw.version > SESSION_META_VERSION) {
                throw new SessionError(
                    "E_SESSION_READ_ONLY",
                    `会话元数据版本 ${raw.version} 高于当前支持的 ${SESSION_META_VERSION}，已按只读处理`,
                    metaFile,
                );
            }
            const parsed = sessionMetaSchema.safeParse(raw);
            if (parsed.success && parsed.data.id === id) {
                this.cache.set(id, parsed.data);
                return { ...parsed.data, ...(parsed.data.model ? { model: { ...parsed.data.model } } : {}) };
            }
            reportRepair("会话元数据无效，已按事件流重建");
            return this.recoverMeta(id, "会话元数据无效，已按事件流重建");
        }

        reportRepair("会话元数据缺失，已按事件流重建");
        return this.recoverMeta(id, "会话元数据缺失，已按事件流重建");
    }

    private recoverMeta(id: string, reason: string): SessionMeta {
        const logFile = sessionLogFile(this.paths, id);
        if (!existsSync(logFile)) {
            throw new SessionError("E_SESSION_NOT_FOUND", `会话不存在：${id}`);
        }
        const result = this.readEvents(logFile);
        const first = result.events[0];
        if (!first) {
            throw new SessionError("E_SESSION_CORRUPT", `会话没有可恢复的事件：${reason}`, logFile);
        }
        const base: SessionMeta = {
            version: SESSION_META_VERSION,
            id,
            title: "未命名会话",
            createdAt: first.ts,
            updatedAt: first.ts,
            mode: "build",
            messageCount: 0,
            lastSeq: 0,
        };
        const meta = deriveMeta(base, result.events);
        this.writeMeta(meta);
        this.cache.set(id, meta);
        return { ...meta };
    }

    private readEvents(logFile: string): ReadEventsResult {
        let text: string;
        try {
            text = readFileSync(logFile, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return {
                    events: [],
                    warnings: [sessionWarning("SESSION_LOG_MISSING", "会话事件文件缺失", logFile)],
                    skippedLines: 0,
                };
            }
            throw new SessionError("E_SESSION_CORRUPT", `无法读取会话事件：${(error as Error).message}`, logFile);
        }

        const events: SessionEvent[] = [];
        const warnings: SessionWarning[] = [];
        let skippedLines = 0;
        let previousSeq = 0;

        for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
            if (!rawLine.trim()) {
                continue;
            }
            const parsed = parseSessionEventLine(rawLine);
            if (!parsed.ok) {
                skippedLines += 1;
                pushWarning(
                    warnings,
                    sessionWarning(
                        parsed.kind === "json" ? "SESSION_LINE_INVALID" : "SESSION_EVENT_INVALID",
                        `第 ${index + 1} 行已跳过：${parsed.reason}`,
                        logFile,
                        index + 1,
                    ),
                );
                continue;
            }
            if (parsed.event.seq <= previousSeq) {
                skippedLines += 1;
                pushWarning(
                    warnings,
                    sessionWarning(
                        "SESSION_SEQ_INVALID",
                        `第 ${index + 1} 行序号 ${parsed.event.seq} 不大于前一条 ${previousSeq}，已跳过`,
                        logFile,
                        index + 1,
                    ),
                );
                continue;
            }
            previousSeq = parsed.event.seq;
            events.push(parsed.event);
        }

        return { events, warnings, skippedLines };
    }

    private scanMetas(): ScanMetasResult {
        const warnings: SessionWarning[] = [];
        let entries: Dirent[];
        try {
            entries = readdirSync(this.paths.sessionsDir, { withFileTypes: true });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return { items: [], warnings };
            }
            throw new SessionError(
                "E_SESSION_CORRUPT",
                `无法读取会话目录：${(error as Error).message}`,
                this.paths.sessionsDir,
            );
        }

        const items: SessionMeta[] = [];
        const seen = new Set<string>();
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith(".meta.json")) {
                continue;
            }
            const file = join(this.paths.sessionsDir, entry.name);
            let raw: unknown;
            try {
                raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
            } catch {
                pushWarning(warnings, sessionWarning("SESSION_META_CORRUPT", "会话元数据不是合法 JSON，已忽略", file));
                continue;
            }
            if (isPlainObject(raw) && typeof raw.version === "number" && raw.version > SESSION_META_VERSION) {
                pushWarning(
                    warnings,
                    sessionWarning("SESSION_META_FUTURE_VERSION", `会话元数据版本 ${raw.version} 过高，已忽略`, file),
                );
                continue;
            }
            const parsed = sessionMetaSchema.safeParse(raw);
            if (!parsed.success) {
                pushWarning(warnings, sessionWarning("SESSION_META_INVALID", "会话元数据校验失败，已忽略", file));
                continue;
            }
            if (seen.has(parsed.data.id)) {
                pushWarning(warnings, sessionWarning("SESSION_META_INVALID", "会话 id 重复，已忽略", file));
                continue;
            }
            seen.add(parsed.data.id);
            items.push(parsed.data);
        }

        return { items: sortMetas(items), warnings };
    }

    private readIndex(): SessionIndexState {
        let rawText: string;
        try {
            rawText = readFileSync(this.paths.indexFile, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return {
                    version: SESSION_INDEX_VERSION,
                    items: [],
                    status: "missing",
                    readOnly: false,
                    warnings: [],
                };
            }
            return {
                version: SESSION_INDEX_VERSION,
                items: [],
                status: "repaired",
                readOnly: false,
                warnings: [
                    sessionWarning(
                        "SESSION_INDEX_CORRUPT",
                        `无法读取会话索引：${(error as Error).message}`,
                        this.paths.indexFile,
                    ),
                ],
            };
        }

        let raw: unknown;
        try {
            raw = JSON.parse(rawText.replace(/^\uFEFF/, ""));
        } catch (error) {
            this.backupIndex();
            return {
                version: SESSION_INDEX_VERSION,
                items: [],
                status: "repaired",
                readOnly: false,
                warnings: [
                    sessionWarning(
                        "SESSION_INDEX_CORRUPT",
                        `会话索引不是合法 JSON：${(error as Error).message}`,
                        this.paths.indexFile,
                    ),
                ],
            };
        }

        if (isPlainObject(raw) && typeof raw.version === "number" && raw.version > SESSION_INDEX_VERSION) {
            return {
                version: SESSION_INDEX_VERSION,
                items: [],
                status: "future",
                readOnly: true,
                warnings: [
                    sessionWarning(
                        "SESSION_INDEX_FUTURE_VERSION",
                        `会话索引版本 ${raw.version} 高于当前支持的 ${SESSION_INDEX_VERSION}，已按只读处理`,
                        this.paths.indexFile,
                    ),
                ],
            };
        }

        const parsed = sessionIndexSchema.safeParse(raw);
        if (!parsed.success) {
            this.backupIndex();
            return {
                version: SESSION_INDEX_VERSION,
                items: [],
                status: "repaired",
                readOnly: false,
                warnings: [
                    sessionWarning("SESSION_INDEX_CORRUPT", "会话索引字段无效，已按 meta 重建", this.paths.indexFile),
                ],
            };
        }

        return {
            version: SESSION_INDEX_VERSION,
            items: sortMetas(parsed.data.items),
            status: "loaded",
            readOnly: false,
            warnings: [],
        };
    }

    private backupIndex(): void {
        try {
            copyFileSync(this.paths.indexFile, this.paths.indexBackupFile);
        } catch {
            // 备份失败不阻塞重建；下次写入会覆盖索引。
        }
    }

    private writeIndex(items: readonly SessionMeta[]): SessionWarning[] {
        try {
            atomicWriteFile(
                this.paths.indexFile,
                `${JSON.stringify({ version: SESSION_INDEX_VERSION, items: sortMetas([...items]) }, null, 2)}\n`,
            );
            return [];
        } catch (error) {
            return [
                sessionWarning(
                    "SESSION_INDEX_WRITE_FAILED",
                    `会话索引写入失败：${(error as Error).message}`,
                    this.paths.indexFile,
                ),
            ];
        }
    }

    private writeMeta(meta: SessionMeta): void {
        try {
            atomicWriteFile(sessionMetaFile(this.paths, meta.id), `${JSON.stringify(meta, null, 2)}\n`);
        } catch (error) {
            throw new SessionError(
                "E_SESSION_WRITE_FAILED",
                `会话元数据写入失败：${(error as Error).message}`,
                sessionMetaFile(this.paths, meta.id),
            );
        }
    }

    private syncIndex(): SessionIndexState {
        return this.list();
    }
}

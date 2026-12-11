import { type AgentContextResult, buildAgentContext } from "../../core/agent";
import { estimateUsageCost } from "../../core/models/cost";
import type { ChatMessage, FinishReason, ProviderEvent, ToolSchema } from "../../core/providers/types";
import {
    DEFAULT_SESSION_TITLE,
    type SessionCompaction,
    type SessionDetail,
    type SessionMode,
    type SessionToolExecution,
} from "../../core/sessions";
import {
    type PermissionDecisionResult,
    type ToolContext,
    type ToolFileChange,
    type ToolGenerationOutlineRequest,
    type ToolRegistry,
    type ToolResult,
    executeTool,
    serializeToolResult,
} from "../../core/tools";
import { resolveWorkspaceLayout } from "../../core/workspaces";
import { type GenerationOutlineResponse, requestGenerationOutlineWithRetry } from "../../design";
import type {
    ChatContextUsageView,
    ChatEvent,
    ChatFinishReason,
    ChatReferenceInput,
    ChatReferenceView,
    ChatRegenerateRequest,
    ChatRegenerateResponse,
    ChatSendRequest,
    ChatSendResponse,
    ChatUsageView,
    SessionMessageView,
    SessionModelView,
    SessionSummaryView,
    SessionToolView,
} from "../../shared/ipc";
import { CONSERVATIVE_CONTEXT_WINDOW, type ModelPricingView } from "../../shared/models";
import { redact } from "../../util/redact";
import type { PermissionAuthorizeInput } from "../permissions";
import { type SessionBridge, sessionSummaryView } from "../sessions";
import { type WorkspaceContextFiles, type WorkspaceContextTarget, readWorkspaceContext } from "./context-files";
import { type ResolvedChatReference, resolveChatReferences } from "./references";

export type ChatErrorCode = "E_CHAT_BUSY" | "E_CHAT_NOT_FOUND" | "E_CHAT_INVALID";

export class ChatError extends Error {
    readonly code: ChatErrorCode;

    constructor(code: ChatErrorCode, message: string) {
        super(message);
        this.name = "ChatError";
        this.code = code;
    }
}

export interface ChatStreamInput {
    providerId: string;
    modelId: string;
    messages: ChatMessage[];
    signal: AbortSignal;
    tools?: ToolSchema[];
    responseFormat?: "text" | "json";
}

export type ChatStream = (input: ChatStreamInput) => AsyncIterable<ProviderEvent>;

export type ChatReferenceResolver = (
    workspacePath: string,
    references: readonly ChatReferenceInput[],
) => ResolvedChatReference[];

/** 主进程权限代理；测试可注入简化实现。 */
export interface PermissionGateway {
    authorize(input: PermissionAuthorizeInput): Promise<PermissionDecisionResult>;
    respondPermission(
        requestId: string,
        decision: "allow_once" | "allow_session" | "deny",
        reason?: string,
        selectedOpIndexes?: number[],
    ): boolean;
    cancelTurn(turnId: string): void;
}

/** 主进程撤销栈；写入前由工具回调记录。 */
export interface ChangeHistory {
    record(workspacePath: string, change: ToolFileChange): void;
}

export interface ChatBridgeOptions {
    sessions: SessionBridge;
    stream: ChatStream;
    emit: (event: ChatEvent) => void;
    /** 按模型目录读取参考价；缺省时不估算成本。 */
    pricing?: (providerId: string, modelId: string) => ModelPricingView | undefined;
    /** 按模型目录读取上下文窗口；缺省使用保守值 32k。 */
    contextWindow?: (providerId: string, modelId: string) => number | undefined;
    /** 测试可替换 AGENTS.md / 总图摘要读取；默认读取当前工作区。 */
    loadContext?: (target: WorkspaceContextTarget, focusNodeIds: readonly string[]) => WorkspaceContextFiles;
    /** 测试或未来权限层可替换引用解析；默认读取当前工作区文件与总图。 */
    resolveReferences?: ChatReferenceResolver;
    /** 未提供时保持 M2 行为：只记录工具调用，不执行。 */
    tools?: ToolRegistry;
    permissions?: PermissionGateway;
    history?: ChangeHistory;
    /** 额外允许目录（只读）；默认从配置读取。 */
    allowPaths?: () => readonly string[];
    knownSecrets?: () => readonly string[];
    maxSteps?: number;
    now?: () => Date;
}

interface ActiveTurn {
    turnId: string;
    sessionId: string;
    workspacePath: string;
    controller: AbortController;
    meta: SessionSummaryView;
    /** 本轮使用的模型；嵌套提纲生成复用同一 Provider/模型。 */
    model: SessionModelView;
    /** 当前轮引用的正文；只在请求内注入，不落盘。 */
    referenceContext: string;
    /** 本轮 `#节点` 引用，用于追加总图 L2 子树。 */
    focusNodeIds: string[];
    mode: SessionMode;
    /** 重新生成时被替换的最后一条 assistant 消息序号。 */
    replacesSeq?: number;
    /** 本轮是否已把 replacesSeq 写入第一条 assistant.message。 */
    replacementWritten?: boolean;
}

interface TurnFailure {
    code: string;
    message: string;
    retryable: boolean;
}

interface ParsedCall {
    id: string;
    name: string;
    argumentsJson: string;
    input?: unknown;
}

interface TurnOutput {
    tools: Map<string, SessionToolView>;
    usage: ChatUsageView | null;
    messages: SessionMessageView[];
}

type TurnOutcome =
    | { type: "done"; finishReason: ChatFinishReason }
    | { type: "stopped" }
    | { type: "error"; failure: TurnFailure };

const TITLE_PREVIEW_MAX = 32;
const DEFAULT_MAX_STEPS = 24;
const MAX_READ_PARALLEL = 4;
const MAX_REPEAT_STEPS = 3;

const SYSTEM_PROMPT = `你是 MindCode 的软件设计助手，运行在桌面应用中。
你可以调用工具读取和修改当前工作区。请遵守以下规则：
- 先读取再修改；路径使用工作区相对路径，不要访问工作区外文件。
- 写入或执行命令前，工具会请求用户确认；收到 denied 时不要重复同一操作，应说明原因或换一种方案。
- 不要伪造工具结果；需要文件内容或命令输出时必须调用工具。
- plan 模式下只能读取，不能写入或执行命令。
- 回答使用简体中文，保持简洁，不要输出无关的客套话。`;

const DESIGN_PROMPT = `当前是 design 工作区。design/map.json 保存根节点、功能/入口/库表三图清单与设计实例库；功能图在 model/model.json、入口图在 entry/entry.json、库表图在 db/db.json，模块与界面实例分别存放在 instances/ 下。总览由这些内容装配而成且只读。
- 修改总图时优先使用 map_read / map_validate / map_review / map_patch 工具，补丁按节点逐项提交。
- map_patch 必须传 scope（function / entry / table），一个补丁只能编辑一张图，禁止跨图编辑；总览只读。
- 功能模块与界面是可复用实例，统一挂在内嵌实例库 n_instances 下；功能图/入口图通过 functionModuleRef、uiRef 引用实例，引用只记录 props.instanceId，不复制实例内容。
- 功能模块只承载功能点，不再拥有页面；处理步骤与界面事件可挂功能点引用（functionPointRef）。删除被引用节点前先读取并确认引用方。
- 一致性审查使用 map_review：检查未被引用的模块、未被引用的界面、未使用表与命名重复，报告中的问题可直接定位节点。
- 从需求文档生成总图时使用 map_generate：可传 requirement 或 requirementPath；先用 dryRun 预览分步草案，确认后再应用。
- 不要整图覆盖；改动前先读取相关节点，改动后重新校验。
- 总图摘要只包含 L0/L1 与聚焦子树；需要节点细节或字段清单时调用 map_read。`;

const EMPTY_CONTEXT_FILES: WorkspaceContextFiles = {
    agents: "",
    agentsBytes: 0,
    agentsTruncated: false,
    mapSummary: "",
    mapErrors: 0,
    mapWarnings: 0,
};

function contextUsageView(usage: AgentContextResult["usage"]): ChatContextUsageView {
    return {
        contextWindow: usage.contextWindow,
        budgetTokens: usage.budgetTokens,
        estimatedTokens: usage.estimatedTokens,
        ratio: usage.ratio,
    };
}

function injectReferenceContext(messages: ChatMessage[], referenceContext: string): void {
    if (!referenceContext) {
        return;
    }
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role === "user") {
            messages[index] = {
                role: "user",
                content: `${message.content}\n\n以下是用户引用的工作区内容，仅作参考：\n${referenceContext}`,
            };
            return;
        }
    }
}

/** 已压缩到“最近两轮”时无需重复压缩，避免每轮追加相同摘要。 */
function canCompactFurther(detail: SessionDetail, compaction: SessionCompaction | undefined): boolean {
    const userIndexes = detail.messages
        .map((message, index) => (message.role === "user" ? index : -1))
        .filter((index) => index >= 0);
    if (userIndexes.length < 3) {
        return false;
    }
    const keepStart = userIndexes[userIndexes.length - 2] ?? 0;
    const coveredSeq = detail.messages[keepStart - 1]?.seq;
    if (coveredSeq === undefined) {
        return false;
    }
    return !compaction || compaction.fromSeq < coveredSeq;
}

function autoTitle(text: string): string {
    const characters = Array.from(text.replace(/\s+/g, " ").trim());
    if (characters.length <= TITLE_PREVIEW_MAX) {
        return characters.join("");
    }
    return `${characters.slice(0, TITLE_PREVIEW_MAX - 1).join("")}…`;
}

function parseToolInput(raw: string): unknown {
    const text = raw.trim();
    if (!text) {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return raw;
    }
}

function toolExecutionResult(tool: SessionToolExecution): ToolResult {
    return {
        ok: tool.ok === true,
        summary: tool.summary ?? "",
        ...(tool.content !== undefined ? { content: tool.content } : {}),
        ...(tool.artifact !== undefined ? { artifactPath: tool.artifact } : {}),
        ...(tool.truncated ? { truncated: true } : {}),
        ...(tool.denied ? { denied: true } : {}),
        ...(tool.cancelled ? { cancelled: true } : {}),
        ...(tool.code !== undefined ? { code: tool.code } : {}),
    };
}

/**
 * 把会话事件重建为 Provider 消息：
 * - 用户/助手文本保持原顺序；
 * - 助手 tool_calls 后面紧跟对应 tool 消息，保证下一轮可继续；
 * - 缺少结果的调用（中断或旧版本）不发送，避免协议报错。
 */
function toChatMessages(
    messages: readonly SessionMessageView[],
    tools: readonly SessionToolExecution[],
    compaction?: SessionCompaction,
): ChatMessage[] {
    const keepSeqs = new Set(compaction?.keepSeqs ?? []);
    const selected = compaction
        ? messages.filter((message) => message.seq > compaction.fromSeq || keepSeqs.has(message.seq))
        : messages;
    const toolById = new Map(tools.map((tool) => [tool.id, tool]));
    const chat: ChatMessage[] = [];
    for (const message of selected) {
        if (message.role === "user") {
            if (message.text.trim().length > 0) {
                chat.push({ role: "user", content: message.text });
            }
            continue;
        }
        const calls = (message.toolCalls ?? []).filter((call) => toolById.get(call.id)?.resultSeq !== undefined);
        if (message.text.trim().length === 0 && calls.length === 0) {
            continue;
        }
        chat.push({
            role: "assistant",
            content: message.text,
            ...(calls.length > 0
                ? {
                      toolCalls: calls.map((call) => ({
                          id: call.id,
                          name: call.name,
                          arguments: JSON.stringify(call.input ?? {}),
                      })),
                  }
                : {}),
        });
        for (const call of calls) {
            const tool = toolById.get(call.id);
            if (!tool) {
                continue;
            }
            chat.push({
                role: "tool",
                toolCallId: call.id,
                content: serializeToolResult(toolExecutionResult(tool)),
            });
        }
    }
    return chat;
}

function latestCompaction(compactions: readonly SessionCompaction[]): SessionCompaction | undefined {
    return compactions.reduce<SessionCompaction | undefined>(
        (latest, compaction) => (!latest || compaction.seq > latest.seq ? compaction : latest),
        undefined,
    );
}

/** 重新生成时排除被替换消息及其之后的上下文，避免模型看到即将替换的旧回复。 */
function messagesForTurn(
    turn: Pick<ActiveTurn, "replacesSeq">,
    messages: readonly SessionMessageView[],
): SessionMessageView[] {
    return turn.replacesSeq === undefined
        ? [...messages]
        : messages.filter((message) => message.seq < (turn.replacesSeq ?? 0));
}

function errorCode(error: unknown): string {
    if (typeof error === "object" && error !== null && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string" && /^E_[A-Z_]+$/.test(code)) {
            return code;
        }
    }
    return "E_INTERNAL";
}

function errorRetryable(error: unknown): boolean {
    if (typeof error === "object" && error !== null && "retryable" in error) {
        return (error as { retryable?: unknown }).retryable === true;
    }
    return false;
}

function isAbortError(error: unknown): boolean {
    return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

function assistantMessage(
    seq: number,
    at: string,
    text: string,
    calls: readonly ParsedCall[],
    partial: boolean,
    replacesSeq?: number,
): SessionMessageView {
    return {
        seq,
        at,
        role: "assistant",
        text,
        ...(partial ? { partial: true } : {}),
        ...(calls.length > 0
            ? {
                  toolCalls: calls.map((call) => ({
                      id: call.id,
                      name: call.name,
                      ...(call.input !== undefined ? { input: call.input } : {}),
                  })),
              }
            : {}),
        ...(replacesSeq !== undefined ? { replacesSeq } : {}),
    };
}

function addUsage(total: ChatUsageView | null, delta: ChatUsageView): ChatUsageView {
    const cached =
        total?.cachedInputTokens !== undefined || delta.cachedInputTokens !== undefined
            ? (total?.cachedInputTokens ?? 0) + (delta.cachedInputTokens ?? 0)
            : undefined;
    const cost =
        total?.costUsd !== undefined || delta.costUsd !== undefined
            ? (total?.costUsd ?? 0) + (delta.costUsd ?? 0)
            : undefined;
    return {
        inputTokens: (total?.inputTokens ?? 0) + delta.inputTokens,
        outputTokens: (total?.outputTokens ?? 0) + delta.outputTokens,
        ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
        ...(cost !== undefined ? { costUsd: cost } : {}),
    };
}

function mergeUsage(target: TurnOutput, delta: ChatUsageView | null): void {
    if (delta) {
        target.usage = addUsage(target.usage, delta);
    }
}

/**
 * 主进程对话服务（T2-05 / M3）：
 * - 请求/流事件通过 `turnId` 关联，渲染进程可丢弃迟到事件；
 * - 有工具注册表时执行多步 Agent 循环（默认最多 24 步）；
 * - 每个步骤的助手消息与工具结果立即落盘，停止时保留 partial；
 * - 只读工具并行（最多 4 个），写/危险工具串行；
 * - 工具结果统一截断、脱敏，并写入 artifacts。
 */
export class ChatBridge {
    private readonly sessions: SessionBridge;
    private readonly stream: ChatStream;
    private readonly emitEvent: (event: ChatEvent) => void;
    private readonly pricing?: (providerId: string, modelId: string) => ModelPricingView | undefined;
    private readonly contextWindow?: (providerId: string, modelId: string) => number | undefined;
    private readonly loadContext: (
        target: WorkspaceContextTarget,
        focusNodeIds: readonly string[],
    ) => WorkspaceContextFiles;
    private readonly resolveReferences: ChatReferenceResolver;
    private readonly tools?: ToolRegistry;
    private readonly permissions?: PermissionGateway;
    private readonly history?: ChangeHistory;
    private readonly allowPaths?: () => readonly string[];
    private readonly knownSecrets: () => readonly string[];
    private readonly maxSteps: number;
    private readonly now: () => Date;
    private readonly turns = new Map<string, ActiveTurn>();
    private readonly activeBySession = new Map<string, string>();

    constructor(options: ChatBridgeOptions) {
        this.sessions = options.sessions;
        this.stream = options.stream;
        this.emitEvent = options.emit;
        if (options.pricing) {
            this.pricing = options.pricing;
        }
        if (options.contextWindow) {
            this.contextWindow = options.contextWindow;
        }
        this.loadContext = options.loadContext ?? readWorkspaceContext;
        this.resolveReferences = options.resolveReferences ?? resolveChatReferences;
        if (options.tools) {
            this.tools = options.tools;
        }
        if (options.permissions) {
            this.permissions = options.permissions;
        }
        if (options.history) {
            this.history = options.history;
        }
        if (options.allowPaths) {
            this.allowPaths = options.allowPaths;
        }
        this.knownSecrets = options.knownSecrets ?? (() => []);
        this.maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
        this.now = options.now ?? (() => new Date());
    }

    send(request: ChatSendRequest): ChatSendResponse {
        const access = this.sessions.access(request.workspacePath, { write: true });
        const sessionId = request.sessionId;
        const meta = access.store.getMeta(sessionId);

        const busyTurn = this.activeBySession.get(sessionId);
        if (busyTurn) {
            throw new ChatError("E_CHAT_BUSY", "当前会话正在生成回复，请先停止或等待完成");
        }
        if (this.turns.has(request.turnId)) {
            throw new ChatError("E_CHAT_BUSY", "重复的 turnId，请重新发送");
        }

        let resolvedReferences: ResolvedChatReference[] = [];
        if (request.references && request.references.length > 0) {
            try {
                resolvedReferences = this.resolveReferences(access.workspace.path, request.references);
            } catch (error) {
                throw new ChatError(
                    "E_CHAT_INVALID",
                    error instanceof Error ? error.message : "引用内容无法读取，请移除后重试。",
                );
            }
        }
        const references: ChatReferenceView[] = resolvedReferences.map((reference) => reference.view);
        const referenceContext = resolvedReferences
            .map((reference) => reference.context)
            .filter((context) => context.length > 0)
            .join("\n\n");

        const turn: ActiveTurn = {
            turnId: request.turnId,
            sessionId,
            workspacePath: access.workspace.path,
            controller: new AbortController(),
            meta: sessionSummaryView(meta),
            model: request.model,
            referenceContext,
            focusNodeIds: references.filter((reference) => reference.kind === "node").map((reference) => reference.id),
            mode: meta.mode,
        };

        this.turns.set(turn.turnId, turn);
        this.activeBySession.set(sessionId, turn.turnId);

        try {
            if (meta.model?.providerId !== request.model.providerId || meta.model?.modelId !== request.model.modelId) {
                access.store.append(sessionId, "session.model", { model: request.model });
            }
            if (meta.messageCount === 0 && meta.title === DEFAULT_SESSION_TITLE) {
                const title = autoTitle(request.text);
                if (title) {
                    access.store.append(sessionId, "session.title", { title });
                }
            }
            const userEvent = access.store.append(sessionId, "user.message", {
                text: request.text,
                ...(references.length > 0 ? { references } : {}),
            });
            const nextMeta = access.store.getMeta(sessionId);
            turn.meta = sessionSummaryView(nextMeta);

            setImmediate(() => {
                void this.runTurn(turn, request);
            });

            return {
                turnId: turn.turnId,
                sessionId,
                userMessage: {
                    seq: userEvent.seq,
                    at: userEvent.ts,
                    role: "user",
                    text: request.text,
                    ...(references.length > 0 ? { references } : {}),
                },
                meta: { ...turn.meta },
            };
        } catch (error) {
            this.releaseTurn(turn);
            throw error;
        }
    }

    /** 重新生成最后一条 assistant 回复；不追加 user 消息，旧事件保留。 */
    regenerate(request: ChatRegenerateRequest): ChatRegenerateResponse {
        const access = this.sessions.access(request.workspacePath, { write: true });
        const sessionId = request.sessionId;
        const meta = access.store.getMeta(sessionId);
        const busyTurn = this.activeBySession.get(sessionId);
        if (busyTurn) {
            throw new ChatError("E_CHAT_BUSY", "当前会话正在生成回复，请先停止或等待完成");
        }
        if (this.turns.has(request.turnId)) {
            throw new ChatError("E_CHAT_BUSY", "重复的 turnId，请重新发送");
        }

        const detail = access.store.read(sessionId);
        const last = detail.messages.at(-1);
        if (!last || last.role !== "assistant") {
            throw new ChatError("E_CHAT_INVALID", "最后一条消息不是助手回复，无法重新生成");
        }
        const userMessage = [...detail.messages]
            .reverse()
            .find((message) => message.role === "user" && message.seq < last.seq);
        if (!userMessage) {
            throw new ChatError("E_CHAT_INVALID", "没有可用的用户消息，无法重新生成");
        }

        let resolvedReferences: ResolvedChatReference[] = [];
        const referenceInputs: ChatReferenceInput[] = (userMessage.references ?? []).map((reference) => ({
            kind: reference.kind,
            id: reference.id,
        }));
        if (referenceInputs.length > 0) {
            try {
                resolvedReferences = this.resolveReferences(access.workspace.path, referenceInputs);
            } catch (error) {
                throw new ChatError(
                    "E_CHAT_INVALID",
                    error instanceof Error ? error.message : "引用内容无法读取，请移除后重试。",
                );
            }
        }
        const references: ChatReferenceView[] = resolvedReferences.map((reference) => reference.view);
        const referenceContext = resolvedReferences
            .map((reference) => reference.context)
            .filter((context) => context.length > 0)
            .join("\n\n");

        const turn: ActiveTurn = {
            turnId: request.turnId,
            sessionId,
            workspacePath: access.workspace.path,
            controller: new AbortController(),
            meta: sessionSummaryView(meta),
            model: request.model,
            referenceContext,
            focusNodeIds: references.filter((reference) => reference.kind === "node").map((reference) => reference.id),
            mode: meta.mode,
            replacesSeq: last.seq,
        };

        this.turns.set(turn.turnId, turn);
        this.activeBySession.set(sessionId, turn.turnId);

        try {
            if (meta.model?.providerId !== request.model.providerId || meta.model?.modelId !== request.model.modelId) {
                access.store.append(sessionId, "session.model", { model: request.model });
            }
            turn.meta = sessionSummaryView(access.store.getMeta(sessionId));

            setImmediate(() => {
                void this.runTurn(turn, { model: request.model });
            });

            return {
                turnId: turn.turnId,
                sessionId,
                replacesSeq: last.seq,
                meta: { ...turn.meta },
            };
        } catch (error) {
            this.releaseTurn(turn);
            throw error;
        }
    }

    stop(turnId: string): void {
        const turn = this.turns.get(turnId);
        if (!turn) {
            return;
        }
        this.permissions?.cancelTurn(turn.turnId);
        turn.controller.abort();
    }

    /** 工作区关闭/移除时停止其中所有生成中的 turn。 */
    abortWorkspace(workspacePath: string): void {
        for (const turn of this.turns.values()) {
            if (turn.workspacePath === workspacePath) {
                this.permissions?.cancelTurn(turn.turnId);
                turn.controller.abort();
            }
        }
    }

    respondPermission(
        requestId: string,
        decision: "allow_once" | "allow_session" | "deny",
        reason?: string,
        selectedOpIndexes?: number[],
    ): void {
        this.permissions?.respondPermission(requestId, decision, reason, selectedOpIndexes);
    }

    dispose(): void {
        for (const turn of this.turns.values()) {
            this.permissions?.cancelTurn(turn.turnId);
            turn.controller.abort();
        }
        this.turns.clear();
        this.activeBySession.clear();
    }

    private async runTurn(turn: ActiveTurn, request: Pick<ChatSendRequest, "model">): Promise<void> {
        const output: TurnOutput = { tools: new Map(), usage: null, messages: [] };
        let outcome: TurnOutcome = { type: "done", finishReason: "stop" };
        let step = 0;
        let lastSignature = "";
        let repeatCount = 0;

        try {
            const access = this.sessions.access(turn.workspacePath, { write: true });
            let detail = access.store.read(turn.sessionId);
            const contextWindow = this.resolveContextWindow(request);
            const systemPrompt = `${SYSTEM_PROMPT}\n${DESIGN_PROMPT}`;
            let contextFiles = EMPTY_CONTEXT_FILES;
            try {
                contextFiles = this.loadContext({ path: turn.workspacePath }, turn.focusNodeIds);
            } catch {
                // 上下文文件读取失败不阻断对话，按无规则/无总图摘要处理。
            }
            let compaction = latestCompaction(detail.compactions);
            let history = toChatMessages(messagesForTurn(turn, detail.messages), detail.tools, compaction);
            injectReferenceContext(history, turn.referenceContext);
            let context = this.buildContext(systemPrompt, contextFiles, history, compaction?.summary, contextWindow);
            let trimNotified = false;

            // 使用率达到 75% 时自动压缩；压缩失败不阻断本轮，由后续裁剪兜底。
            if (context.compactSuggested && canCompactFurther(detail, compaction)) {
                try {
                    const result = this.sessions.compact({
                        workspacePath: turn.workspacePath,
                        sessionId: turn.sessionId,
                    });
                    this.emitEvent({
                        type: "context",
                        turnId: turn.turnId,
                        sessionId: turn.sessionId,
                        action: "compacted",
                        usage: contextUsageView(context.usage),
                        warnings: context.warnings.map((warning) => warning.message),
                        compaction: result.compaction,
                    });
                    detail = access.store.read(turn.sessionId);
                    compaction = latestCompaction(detail.compactions);
                    history = toChatMessages(messagesForTurn(turn, detail.messages), detail.tools, compaction);
                    injectReferenceContext(history, turn.referenceContext);
                    context = this.buildContext(
                        systemPrompt,
                        contextFiles,
                        history,
                        compaction?.summary,
                        contextWindow,
                    );
                } catch {
                    // 至少三轮等前置条件不满足时保持原历史，继续走预算裁剪。
                }
            }
            history = context.messages.slice(1);

            const schemaList = this.toolSchemas(turn.mode);
            for (; step < this.maxSteps; step += 1) {
                if (turn.controller.signal.aborted) {
                    outcome = { type: "stopped" };
                    break;
                }

                if (step > 0) {
                    context = this.buildContext(
                        systemPrompt,
                        contextFiles,
                        history,
                        compaction?.summary,
                        contextWindow,
                    );
                    history = context.messages.slice(1);
                }
                if (context.forceTrimmed && !trimNotified) {
                    trimNotified = true;
                    this.emitEvent({
                        type: "context",
                        turnId: turn.turnId,
                        sessionId: turn.sessionId,
                        action: "trimmed",
                        usage: contextUsageView(context.usage),
                        warnings: context.warnings.map((warning) => warning.message),
                    });
                }

                const calls: ParsedCall[] = [];
                let stepText = "";
                let stepUsage: ChatUsageView | null = null;
                let stepFailure: TurnFailure | undefined;
                let stepFinish: FinishReason = "stop";
                let sawDone = false;

                try {
                    for await (const event of this.stream({
                        providerId: request.model.providerId,
                        modelId: request.model.modelId,
                        messages: context.messages,
                        ...(schemaList ? { tools: schemaList } : {}),
                        signal: turn.controller.signal,
                    })) {
                        if (event.type === "text-delta") {
                            stepText += event.text;
                            this.emitEvent({
                                type: "text-delta",
                                turnId: turn.turnId,
                                sessionId: turn.sessionId,
                                text: event.text,
                            });
                            continue;
                        }
                        if (event.type === "reasoning-delta") {
                            this.emitEvent({
                                type: "reasoning-delta",
                                turnId: turn.turnId,
                                sessionId: turn.sessionId,
                                text: event.text,
                            });
                            continue;
                        }
                        if (event.type === "tool-call") {
                            const input = parseToolInput(event.argumentsJson);
                            const call: ParsedCall = {
                                id: event.id,
                                name: event.name,
                                argumentsJson: event.argumentsJson,
                                ...(input !== undefined ? { input } : {}),
                            };
                            calls.push(call);
                            const persisted = access.store.append(turn.sessionId, "tool.call", {
                                id: event.id,
                                name: event.name,
                                ...(input !== undefined ? { input } : {}),
                            });
                            const tool: SessionToolView = {
                                id: event.id,
                                name: event.name,
                                ...(input !== undefined ? { input } : {}),
                                callSeq: persisted.seq,
                                callAt: persisted.ts,
                            };
                            output.tools.set(event.id, tool);
                            this.emitEvent({
                                type: "tool-call",
                                turnId: turn.turnId,
                                sessionId: turn.sessionId,
                                tool,
                            });
                            continue;
                        }
                        if (event.type === "usage") {
                            const delta = this.withCost(
                                {
                                    inputTokens: event.inputTokens,
                                    outputTokens: event.outputTokens,
                                },
                                request.model.providerId,
                                request.model.modelId,
                            );
                            stepUsage = addUsage(stepUsage, delta);
                            continue;
                        }
                        if (event.type === "error") {
                            stepFailure = {
                                code: event.code,
                                message: event.message,
                                retryable: event.retryable,
                            };
                            break;
                        }
                        if (event.type === "done") {
                            sawDone = true;
                            stepFinish = event.finishReason;
                            break;
                        }
                    }
                } catch (error) {
                    if (turn.controller.signal.aborted || isAbortError(error)) {
                        stepFinish = "cancelled";
                    } else {
                        stepFailure = {
                            code: errorCode(error),
                            message: error instanceof Error ? error.message : "模型请求失败。",
                            retryable: errorRetryable(error),
                        };
                    }
                }

                mergeUsage(output, stepUsage);
                const aborted = turn.controller.signal.aborted || stepFinish === "cancelled";
                const partial = aborted || stepFailure !== undefined || !sawDone;

                if (stepText.length > 0 || calls.length > 0) {
                    const replacesSeq =
                        turn.replacesSeq !== undefined && turn.replacementWritten !== true
                            ? turn.replacesSeq
                            : undefined;
                    if (replacesSeq !== undefined) {
                        turn.replacementWritten = true;
                    }
                    const persisted = access.store.append(turn.sessionId, "assistant.message", {
                        text: stepText,
                        ...(calls.length > 0
                            ? {
                                  toolCalls: calls.map((call) => ({
                                      id: call.id,
                                      name: call.name,
                                      ...(call.input !== undefined ? { input: call.input } : {}),
                                  })),
                              }
                            : {}),
                        ...(partial ? { partial: true } : {}),
                        ...(replacesSeq !== undefined ? { replacesSeq } : {}),
                    });
                    output.messages.push(
                        assistantMessage(persisted.seq, persisted.ts, stepText, calls, partial, replacesSeq),
                    );
                }
                if (stepUsage) {
                    access.store.append(turn.sessionId, "usage", {
                        inputTokens: stepUsage.inputTokens,
                        outputTokens: stepUsage.outputTokens,
                        ...(stepUsage.cachedInputTokens !== undefined
                            ? { cachedInputTokens: stepUsage.cachedInputTokens }
                            : {}),
                        ...(stepUsage.costUsd !== undefined ? { costUsd: stepUsage.costUsd } : {}),
                    });
                    this.emitEvent({
                        type: "usage",
                        turnId: turn.turnId,
                        sessionId: turn.sessionId,
                        usage: output.usage ?? stepUsage,
                    });
                }

                if (aborted) {
                    outcome = { type: "stopped" };
                    break;
                }
                if (stepFailure) {
                    outcome = { type: "error", failure: stepFailure };
                    break;
                }
                if (!sawDone) {
                    outcome = {
                        type: "error",
                        failure: { code: "E_INTERNAL", message: "模型流意外结束，请重试。", retryable: true },
                    };
                    break;
                }

                history.push({
                    role: "assistant",
                    content: stepText,
                    ...(calls.length > 0
                        ? {
                              toolCalls: calls.map((call) => ({
                                  id: call.id,
                                  name: call.name,
                                  arguments: call.argumentsJson,
                              })),
                          }
                        : {}),
                });

                if (calls.length === 0) {
                    outcome = { type: "done", finishReason: stepFinish };
                    break;
                }
                if (!this.tools) {
                    // 兼容 M2：没有工具注册表时只记录调用，不执行。
                    outcome = { type: "done", finishReason: stepFinish };
                    break;
                }

                const signature = calls.map((call) => `${call.name}:${call.argumentsJson}`).join("|");
                if (signature === lastSignature) {
                    repeatCount += 1;
                } else {
                    lastSignature = signature;
                    repeatCount = 1;
                }
                if (repeatCount >= MAX_REPEAT_STEPS) {
                    outcome = {
                        type: "error",
                        failure: {
                            code: "E_TOOL_LOOP",
                            message: "检测到连续重复的工具调用，已终止本轮；请调整方案或补充信息。",
                            retryable: false,
                        },
                    };
                    break;
                }

                const results = await this.executeCalls(turn, calls, output);
                for (const item of results) {
                    const persisted = access.store.append(turn.sessionId, "tool.result", {
                        id: item.call.id,
                        ok: item.result.ok,
                        summary: item.result.summary,
                        ...(item.result.content !== undefined ? { content: item.result.content } : {}),
                        ...(item.result.code !== undefined ? { code: item.result.code } : {}),
                        ...(item.result.denied ? { denied: true } : {}),
                        ...(item.result.cancelled ? { cancelled: true } : {}),
                        ...(item.result.truncated ? { truncated: true } : {}),
                        ...(item.result.artifactPath !== undefined ? { artifact: item.result.artifactPath } : {}),
                    });
                    const base = output.tools.get(item.call.id) ?? {
                        id: item.call.id,
                        name: item.call.name,
                    };
                    const tool: SessionToolView = {
                        ...base,
                        ok: item.result.ok,
                        summary: item.result.summary,
                        ...(item.result.content !== undefined ? { content: item.result.content } : {}),
                        ...(item.result.code !== undefined ? { code: item.result.code } : {}),
                        ...(item.result.denied ? { denied: true } : {}),
                        ...(item.result.cancelled ? { cancelled: true } : {}),
                        ...(item.result.truncated ? { truncated: true } : {}),
                        ...(item.result.artifactPath !== undefined ? { artifact: item.result.artifactPath } : {}),
                        resultSeq: persisted.seq,
                        resultAt: persisted.ts,
                    };
                    output.tools.set(item.call.id, tool);
                    this.emitEvent({
                        type: "tool-result",
                        turnId: turn.turnId,
                        sessionId: turn.sessionId,
                        tool,
                    });
                    history.push({
                        role: "tool",
                        toolCallId: item.call.id,
                        content: serializeToolResult(item.result),
                    });
                }

                if (turn.controller.signal.aborted) {
                    outcome = { type: "stopped" };
                    break;
                }
            }

            if (step >= this.maxSteps && outcome.type === "done" && outcome.finishReason === "stop") {
                outcome = { type: "done", finishReason: "length" };
            }
        } catch (error) {
            if (turn.controller.signal.aborted || isAbortError(error)) {
                outcome = { type: "stopped" };
            } else {
                outcome = {
                    type: "error",
                    failure: {
                        code: errorCode(error),
                        message: error instanceof Error ? error.message : "模型请求失败。",
                        retryable: errorRetryable(error),
                    },
                };
            }
        }

        try {
            this.finalizeTurn(turn, output, outcome);
        } finally {
            this.releaseTurn(turn);
        }
    }

    private resolveContextWindow(request: Pick<ChatSendRequest, "model">): number {
        const configured = this.contextWindow?.(request.model.providerId, request.model.modelId);
        return typeof configured === "number" && Number.isFinite(configured) && configured > 0
            ? Math.floor(configured)
            : CONSERVATIVE_CONTEXT_WINDOW;
    }

    private buildContext(
        systemPrompt: string,
        files: WorkspaceContextFiles,
        history: readonly ChatMessage[],
        sessionSummary: string | undefined,
        contextWindow: number,
    ): AgentContextResult {
        return buildAgentContext({
            contextWindow,
            systemPrompt,
            rules: files.agents,
            mapSummary: files.mapSummary,
            ...(sessionSummary ? { sessionSummary } : {}),
            messages: history,
        });
    }

    private toolSchemas(mode: SessionMode): ToolSchema[] | undefined {
        if (!this.tools) {
            return undefined;
        }
        const schemas = this.tools.schemaList().filter((schema) => {
            const tool = this.tools?.get(schema.name);
            return mode === "build" || tool?.risk === "read";
        });
        return schemas.length > 0 ? schemas : undefined;
    }

    private async executeCalls(
        turn: ActiveTurn,
        calls: readonly ParsedCall[],
        output: TurnOutput,
    ): Promise<Array<{ call: ParsedCall; result: ToolResult }>> {
        const results: Array<{ call: ParsedCall; result: ToolResult }> = [];
        let index = 0;
        while (index < calls.length) {
            const call = calls[index];
            if (!call) {
                break;
            }
            const tool = this.tools?.get(call.name);
            if (tool?.risk === "read") {
                const batch: ParsedCall[] = [];
                while (index < calls.length && batch.length < MAX_READ_PARALLEL) {
                    const next = calls[index];
                    const nextTool = next ? this.tools?.get(next.name) : undefined;
                    if (!next || nextTool?.risk !== "read") {
                        break;
                    }
                    batch.push(next);
                    index += 1;
                }
                const batchResults = await Promise.all(batch.map((item) => this.executeCall(turn, item, output)));
                results.push(...batchResults);
                continue;
            }
            results.push(await this.executeCall(turn, call, output));
            index += 1;
        }
        return results;
    }

    private async executeCall(
        turn: ActiveTurn,
        call: ParsedCall,
        output: TurnOutput,
    ): Promise<{ call: ParsedCall; result: ToolResult }> {
        const tool = this.tools?.get(call.name);
        if (!tool) {
            return {
                call,
                result: {
                    ok: false,
                    code: "E_TOOL_NOT_FOUND",
                    summary: `工具不存在：${call.name}`,
                },
            };
        }
        const context: ToolContext = {
            workspace: { path: turn.workspacePath },
            ...(this.allowPaths ? { allowPaths: this.allowPaths() } : {}),
            artifactsDir: resolveWorkspaceLayout(turn.workspacePath).artifactsDir,
            signal: turn.controller.signal,
            requestPermission: (request) => this.authorize(turn, call, request.risk, request),
            recordChange: (change) => {
                this.history?.record(turn.workspacePath, change);
            },
            generateMapOutline: (request) => this.generateOutline(turn, output, request),
            redact: (text) => redact(text, this.knownSecrets()),
            now: () => this.now(),
        };
        const result = await executeTool(tool, call.input, context, call.id);
        const base = output.tools.get(call.id);
        if (base) {
            output.tools.set(call.id, {
                ...base,
                ...(result.code !== undefined ? { code: result.code } : {}),
            });
        }
        return { call, result };
    }

    /**
     * 嵌套提纲生成：复用当前轮 Provider/模型，JSON 解析失败自动重试一次；
     * 用量计入当前轮，便于成本可见（FR-LLM-08 / T5-02）。
     */
    private async generateOutline(
        turn: ActiveTurn,
        output: TurnOutput,
        request: ToolGenerationOutlineRequest,
    ): Promise<GenerationOutlineResponse> {
        return requestGenerationOutlineWithRetry({
            requirement: request.requirement,
            ...(request.title ? { title: request.title } : {}),
            ...(request.existingSummary ? { existingSummary: request.existingSummary } : {}),
            ...(request.maxNodes ? { maxNodes: request.maxNodes } : {}),
            signal: request.signal,
            request: async (messages, signal) => {
                let text = "";
                let usage: { inputTokens: number; outputTokens: number } | undefined;
                for await (const event of this.stream({
                    providerId: turn.model.providerId,
                    modelId: turn.model.modelId,
                    messages: messages.map((message) => ({ role: message.role, content: message.content })),
                    responseFormat: "json",
                    signal,
                })) {
                    if (event.type === "text-delta") {
                        text += event.text;
                    } else if (event.type === "usage") {
                        usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
                    } else if (event.type === "error") {
                        throw new Error(event.message);
                    }
                }
                return { text, ...(usage ? { usage } : {}) };
            },
            onUsage: (usage) => {
                mergeUsage(
                    output,
                    this.withCost(
                        { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
                        turn.model.providerId,
                        turn.model.modelId,
                    ),
                );
            },
        });
    }

    private authorize(
        turn: ActiveTurn,
        call: ParsedCall,
        risk: "read" | "write" | "danger",
        request: Parameters<ToolContext["requestPermission"]>[0],
    ): Promise<PermissionDecisionResult> {
        if (turn.mode === "plan" && risk !== "read") {
            return Promise.resolve({
                decision: "deny",
                source: "plan",
                reason: "plan 模式只读，切换到 build 后才能修改文件或执行命令",
            });
        }
        if (!this.permissions) {
            return Promise.resolve({ decision: "allow_once", source: "auto" });
        }
        return this.permissions.authorize({
            request,
            turnId: turn.turnId,
            sessionId: turn.sessionId,
            toolCallId: call.id,
            sessionMode: turn.mode,
            signal: turn.controller.signal,
        });
    }

    private finalizeTurn(turn: ActiveTurn, output: TurnOutput, outcome: TurnOutcome): void {
        let meta = turn.meta;
        let failure: TurnFailure | undefined = outcome.type === "error" ? outcome.failure : undefined;

        try {
            const access = this.sessions.access(turn.workspacePath, { write: true });
            if (failure) {
                access.store.append(turn.sessionId, "error", {
                    code: failure.code,
                    message: failure.message,
                    retryable: failure.retryable,
                });
            }
            meta = sessionSummaryView(access.store.getMeta(turn.sessionId));
            turn.meta = meta;
        } catch (error) {
            failure = {
                code: "E_SESSION_WRITE_FAILED",
                message: error instanceof Error ? error.message : "会话写入失败。",
                retryable: false,
            };
        }

        const tools = Array.from(output.tools.values());
        const assistant = output.messages.at(-1);
        const assistantMessages = output.messages.length > 0 ? output.messages : undefined;
        if (failure) {
            this.emitEvent({
                type: "error",
                turnId: turn.turnId,
                sessionId: turn.sessionId,
                code: failure.code,
                message: failure.message,
                retryable: failure.retryable,
                ...(assistant ? { assistant } : {}),
                ...(assistantMessages ? { assistantMessages } : {}),
                tools,
                usage: output.usage,
                meta,
            });
            return;
        }
        if (outcome.type === "stopped") {
            this.emitEvent({
                type: "stopped",
                turnId: turn.turnId,
                sessionId: turn.sessionId,
                ...(assistant ? { assistant } : {}),
                ...(assistantMessages ? { assistantMessages } : {}),
                tools,
                usage: output.usage,
                meta,
            });
            return;
        }
        if (outcome.type !== "done") {
            return;
        }
        this.emitEvent({
            type: "done",
            turnId: turn.turnId,
            sessionId: turn.sessionId,
            finishReason: outcome.finishReason,
            ...(assistant ? { assistant } : {}),
            ...(assistantMessages ? { assistantMessages } : {}),
            tools,
            usage: output.usage,
            meta,
        });
    }

    private withCost(usage: ChatUsageView, providerId: string, modelId: string): ChatUsageView {
        const pricing = this.pricing?.(providerId, modelId);
        const estimate = estimateUsageCost(
            { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
            pricing,
        );
        return {
            ...usage,
            ...(estimate ? { costUsd: estimate.totalCost } : {}),
        };
    }

    private releaseTurn(turn: ActiveTurn): void {
        this.turns.delete(turn.turnId);
        if (this.activeBySession.get(turn.sessionId) === turn.turnId) {
            this.activeBySession.delete(turn.sessionId);
        }
    }
}

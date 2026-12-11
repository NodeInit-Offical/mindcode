import {
    type SessionDetail,
    SessionError,
    type SessionExportFile,
    type SessionMessage,
    type SessionMeta,
    SessionStore,
    type SessionToolExecution,
    type SessionWarning,
    buildCompaction,
    buildSessionExport,
} from "../../core/sessions";
import { resolveWorkspaceLayout } from "../../core/workspaces";
import { readMapStorage, resolveMapPaths } from "../../design";
import type {
    SessionCompactRequest,
    SessionCompactResult,
    SessionCompactionView,
    SessionCreateRequest,
    SessionDetailView,
    SessionExportRequest,
    SessionGetRequest,
    SessionListRequest,
    SessionListView,
    SessionMessageView,
    SessionRemoveRequest,
    SessionRemoveResult,
    SessionRenameRequest,
    SessionSetModeRequest,
    SessionSetModelRequest,
    SessionSummaryView,
    SessionToolView,
    SessionWarningView,
} from "../../shared/ipc";
import type { OpenWorkspaceInfo, WorkspaceBridge } from "../workspace/bridge";

export interface SessionBridgeOptions {
    workspace: WorkspaceBridge;
    now?: () => Date;
    /** 测试可注入固定随机字节；默认使用 crypto.randomBytes。 */
    random?: () => Uint8Array;
    /** 导出前用于整体脱敏的已知密钥；不进入渲染进程。 */
    knownSecrets?: () => readonly string[];
}

export interface SessionAccess {
    workspace: OpenWorkspaceInfo;
    store: SessionStore;
}

export function sessionSummaryView(meta: SessionMeta): SessionSummaryView {
    return {
        id: meta.id,
        title: meta.title,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        ...(meta.model ? { model: { ...meta.model } } : {}),
        mode: meta.mode,
        messageCount: meta.messageCount,
        lastSeq: meta.lastSeq,
    };
}

function toWarning(warning: SessionWarning): SessionWarningView {
    return {
        code: warning.code,
        message: warning.message,
        ...(warning.path !== undefined ? { path: warning.path } : {}),
        ...(warning.line !== undefined ? { line: warning.line } : {}),
    };
}

function toMessage(message: SessionMessage): SessionMessageView {
    return {
        seq: message.seq,
        at: message.at,
        role: message.role,
        text: message.text,
        ...(message.partial ? { partial: true } : {}),
        ...(message.toolCalls
            ? {
                  toolCalls: message.toolCalls.map((tool) => ({
                      id: tool.id,
                      name: tool.name,
                      ...(tool.input !== undefined ? { input: tool.input } : {}),
                  })),
              }
            : {}),
        ...(message.references && message.references.length > 0
            ? { references: message.references.map((reference) => ({ ...reference })) }
            : {}),
        ...(message.replacesSeq !== undefined ? { replacesSeq: message.replacesSeq } : {}),
    };
}

function toTool(tool: SessionToolExecution): SessionToolView {
    return {
        id: tool.id,
        name: tool.name,
        ...(tool.input !== undefined ? { input: tool.input } : {}),
        ...(tool.ok !== undefined ? { ok: tool.ok } : {}),
        ...(tool.summary !== undefined ? { summary: tool.summary } : {}),
        ...(tool.content !== undefined ? { content: tool.content } : {}),
        ...(tool.code !== undefined ? { code: tool.code } : {}),
        ...(tool.denied ? { denied: true } : {}),
        ...(tool.cancelled ? { cancelled: true } : {}),
        ...(tool.truncated ? { truncated: true } : {}),
        ...(tool.artifact !== undefined ? { artifact: tool.artifact } : {}),
        ...(tool.callSeq !== undefined ? { callSeq: tool.callSeq } : {}),
        ...(tool.resultSeq !== undefined ? { resultSeq: tool.resultSeq } : {}),
        ...(tool.callAt !== undefined ? { callAt: tool.callAt } : {}),
        ...(tool.resultAt !== undefined ? { resultAt: tool.resultAt } : {}),
    };
}

function toCompaction(compaction: SessionDetail["compactions"][number]): SessionCompactionView {
    return {
        seq: compaction.seq,
        at: compaction.at,
        fromSeq: compaction.fromSeq,
        summary: compaction.summary,
        ...(compaction.keepSeqs && compaction.keepSeqs.length > 0 ? { keepSeqs: [...compaction.keepSeqs] } : {}),
        compactedMessages: compaction.compactedMessages,
    };
}

function readMapRevision(workspace: OpenWorkspaceInfo): number | undefined {
    try {
        return readMapStorage(resolveMapPaths(workspace.path)).document.revision;
    } catch {
        return undefined;
    }
}

function toDetail(detail: SessionDetail, workspace: OpenWorkspaceInfo): SessionDetailView {
    return {
        meta: sessionSummaryView(detail.meta),
        messages: detail.messages.map(toMessage),
        tools: detail.tools.map(toTool),
        usage: {
            requests: detail.usage.requests,
            inputTokens: detail.usage.inputTokens,
            outputTokens: detail.usage.outputTokens,
            cachedInputTokens: detail.usage.cachedInputTokens,
            ...(detail.usage.costUsd !== undefined ? { costUsd: detail.usage.costUsd } : {}),
        },
        compactions: detail.compactions.map(toCompaction),
        warnings: detail.warnings.map(toWarning),
        skippedLines: detail.skippedLines,
        readOnly:
            detail.readOnly ||
            workspace.readOnly ||
            workspace.needsTrust ||
            workspace.needsInitialize ||
            workspace.lockLost,
    };
}

/**
 * 会话服务桥：把渲染进程请求映射到工作区内的 SessionStore。
 * 只允许操作当前进程已打开的工作区，路径以主进程持有会话的规范化路径为准。
 */
export class SessionBridge {
    private readonly workspace: WorkspaceBridge;
    private readonly now: () => Date;
    private readonly random?: () => Uint8Array;
    private readonly knownSecrets: () => readonly string[];
    private readonly stores = new Map<string, SessionStore>();

    constructor(options: SessionBridgeOptions) {
        this.workspace = options.workspace;
        this.now = options.now ?? (() => new Date());
        this.random = options.random;
        this.knownSecrets = options.knownSecrets ?? (() => []);
    }

    list(request: SessionListRequest): SessionListView {
        const { workspace, store } = this.access(request.workspacePath);
        const index = store.list();
        return {
            items: index.items.map(sessionSummaryView),
            warnings: index.warnings.map(toWarning),
            readOnly: index.readOnly || workspace.readOnly || workspace.needsTrust || workspace.needsInitialize,
        };
    }

    create(request: SessionCreateRequest): SessionDetailView {
        const { workspace, store } = this.access(request.workspacePath, { write: true });
        const meta = store.create({
            title: request.title,
            mode: request.mode,
            ...(request.model
                ? { model: { providerId: request.model.providerId, modelId: request.model.modelId } }
                : {}),
            workspace: workspace.path,
        });
        return toDetail(store.read(meta.id), workspace);
    }

    get(request: SessionGetRequest): SessionDetailView {
        const { workspace, store } = this.access(request.workspacePath);
        return toDetail(store.read(request.sessionId), workspace);
    }

    setModel(request: SessionSetModelRequest): SessionSummaryView {
        const { store } = this.access(request.workspacePath, { write: true });
        const meta = store.getMeta(request.sessionId);
        if (meta.model?.providerId === request.model.providerId && meta.model?.modelId === request.model.modelId) {
            return sessionSummaryView(meta);
        }
        store.append(request.sessionId, "session.model", { model: request.model });
        return sessionSummaryView(store.getMeta(request.sessionId));
    }

    setMode(request: SessionSetModeRequest): SessionSummaryView {
        const { store } = this.access(request.workspacePath, { write: true });
        const meta = store.getMeta(request.sessionId);
        if (meta.mode === request.mode) {
            return sessionSummaryView(meta);
        }
        store.append(request.sessionId, "session.mode", { mode: request.mode });
        return sessionSummaryView(store.getMeta(request.sessionId));
    }

    rename(request: SessionRenameRequest): SessionSummaryView {
        const { store } = this.access(request.workspacePath, { write: true });
        const meta = store.rename(request.sessionId, request.title);
        return sessionSummaryView(meta);
    }

    remove(request: SessionRemoveRequest): SessionRemoveResult {
        const { store } = this.access(request.workspacePath, { write: true });
        const trashPath = store.remove(request.sessionId);
        return { sessionId: request.sessionId, trashPath };
    }

    compact(request: SessionCompactRequest): SessionCompactResult {
        const { workspace, store } = this.access(request.workspacePath, { write: true });
        const detail = store.read(request.sessionId);
        const draft = buildCompaction(detail, { mapRevision: readMapRevision(workspace) });
        const event = store.append(request.sessionId, "compaction", {
            fromSeq: draft.fromSeq,
            summary: draft.summary,
            ...(draft.keepSeqs.length > 0 ? { keepSeqs: draft.keepSeqs.slice(0, 500) } : {}),
        });
        return {
            compaction: {
                seq: event.seq,
                at: event.ts,
                fromSeq: draft.fromSeq,
                summary: draft.summary,
                ...(draft.keepSeqs.length > 0 ? { keepSeqs: draft.keepSeqs } : {}),
                compactedMessages: draft.compactedMessages,
            },
            meta: sessionSummaryView(store.getMeta(request.sessionId)),
        };
    }

    /** 生成脱敏导出正文；保存对话框与写盘由主进程外壳处理。 */
    buildExport(request: SessionExportRequest): SessionExportFile {
        const { store } = this.access(request.workspacePath);
        const detail = store.read(request.sessionId);
        return buildSessionExport(detail, request.format, {
            knownSecrets: this.knownSecrets(),
        });
    }

    /** 供对话服务读取会话存储；write=true 时拒绝只读工作区。 */
    access(workspacePath: string, options: { write?: boolean } = {}): SessionAccess {
        const workspace = this.workspace.getOpenWorkspace(workspacePath);
        if (!workspace) {
            throw new SessionError("E_SESSION_NOT_FOUND", "工作区未打开或锁已被其他实例接管");
        }
        if (workspace.needsInitialize) {
            throw new SessionError("E_SESSION_INVALID", "工作区尚未初始化，无法读写会话");
        }
        if (options.write && (workspace.readOnly || workspace.needsTrust)) {
            throw new SessionError(
                "E_SESSION_READ_ONLY",
                workspace.needsTrust ? "确认工作区信任前不能写入会话" : "当前工作区以只读模式打开，不能写入会话",
            );
        }

        let store = this.stores.get(workspace.path);
        if (!store) {
            store = new SessionStore(resolveWorkspaceLayout(workspace.path).sessionsDir, {
                now: this.now,
                ...(this.random ? { random: this.random } : {}),
            });
            this.stores.set(workspace.path, store);
        }
        return { workspace, store };
    }

    /** 丢弃路径缓存；工作区关闭或移除后调用，避免继续写入旧目录。 */
    forget(workspacePath: string): void {
        this.stores.delete(workspacePath);
    }

    dispose(): void {
        this.stores.clear();
    }
}

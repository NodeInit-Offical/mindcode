import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    type AppInfo,
    type AppMenuAction,
    type AppPreferences,
    type AppPreferencesPatch,
    type ChatEvent,
    type ChatReferenceView,
    type ChatUsageView,
    type ChooseFileRequest,
    type ConfigSnapshot,
    type ConfigUpdateRequest,
    DEFAULT_APP_PREFERENCES,
    type ExampleWorkspaceId,
    type HistoryStateView,
    type MindCodeApi,
    type PermissionDecisionView,
    type ProviderTestResult,
    type SessionDetailView,
    type SessionExportFormat,
    type SessionMessageView,
    type SessionModeView,
    type SessionSummaryView,
    type SessionToolView,
    type SessionUsageView,
    type ToolPermissionView,
    type WorkspaceCreateRequest,
    type WorkspaceDetail,
    type WorkspaceEvent,
    type WorkspaceFileEntryView,
    type WorkspaceNodeEntryView,
    type WorkspaceSummary,
    type WorkspaceTrustMode,
    isIpcVersionCompatible,
    unwrapIpcResult,
} from "../../../shared/ipc";
import type { ModelCatalogEntryView, ModelReferenceView } from "../../../shared/models";
import { mapToolFocusNodeId } from "../map/map-tool-focus";
import { mapUiActions } from "../map/map-ui-store";
import { errorNotice, sameWorkspacePath, toShellError } from "./errors";
import { mergeWorkspaceOrder, workspaceFileName } from "./format";
import {
    applyDensity,
    applyTheme,
    nextTheme,
    resolveTheme,
    systemPrefersDark,
    themeLabel,
    watchSystemTheme,
} from "./theme";
import type {
    ChatErrorNotice,
    ChatLiveTurn,
    Overlay,
    ShellCommand,
    ShellError,
    ShellNotice,
    ShellRoute,
    WorkspaceSeed,
} from "./types";

function bridge(): MindCodeApi {
    if (!window.mindcode) {
        throw new Error("preload 未加载：window.mindcode 不存在");
    }
    return window.mindcode;
}

const WELCOME_ROUTE: ShellRoute = { view: "welcome", tab: "chat" };

function createTurnId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
    }
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function upsertSession(items: SessionSummaryView[], meta: SessionSummaryView): SessionSummaryView[] {
    const index = items.findIndex((item) => item.id === meta.id);
    if (index < 0) {
        return [meta, ...items];
    }
    if (items[index] && items[index].lastSeq > meta.lastSeq) {
        return items;
    }
    return [meta, ...items.slice(0, index), ...items.slice(index + 1)];
}

function upsertMessage(messages: SessionMessageView[], message: SessionMessageView): SessionMessageView[] {
    const index = messages.findIndex((item) => item.seq === message.seq);
    if (index >= 0) {
        const next = [...messages];
        next[index] = message;
        return next;
    }
    return [...messages, message].sort((left, right) => left.seq - right.seq);
}

function upsertAssistantMessages(
    messages: SessionMessageView[],
    list: SessionMessageView[] | undefined,
    fallback: SessionMessageView | undefined,
): SessionMessageView[] {
    let next = messages;
    for (const message of list ?? (fallback ? [fallback] : [])) {
        if (message.replacesSeq !== undefined) {
            next = next.filter((item) => item.seq !== message.replacesSeq);
        }
        next = upsertMessage(next, message);
    }
    return next;
}

function upsertTools(tools: SessionToolView[], incoming: SessionToolView[]): SessionToolView[] {
    if (incoming.length === 0) {
        return tools;
    }
    const next = [...tools];
    for (const tool of incoming) {
        const index = next.findIndex((item) => item.id === tool.id);
        if (index >= 0) {
            next[index] = { ...next[index], ...tool };
        } else {
            next.push(tool);
        }
    }
    return next.sort(
        (left, right) => (left.callSeq ?? Number.MAX_SAFE_INTEGER) - (right.callSeq ?? Number.MAX_SAFE_INTEGER),
    );
}

function addTurnUsage(total: SessionUsageView, usage: ChatUsageView | null | undefined): SessionUsageView {
    if (!usage) {
        return total;
    }
    const next: SessionUsageView = {
        requests: total.requests + 1,
        inputTokens: total.inputTokens + usage.inputTokens,
        outputTokens: total.outputTokens + usage.outputTokens,
        cachedInputTokens: total.cachedInputTokens + (usage.cachedInputTokens ?? 0),
    };
    if (total.costUsd !== undefined || usage.costUsd !== undefined) {
        next.costUsd = (total.costUsd ?? 0) + (usage.costUsd ?? 0);
    }
    return next;
}

function workspaceKey(path: string): string {
    return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function findLiveTurn(turns: Record<string, ChatLiveTurn>, turnId: string): ChatLiveTurn | undefined {
    return Object.values(turns).find((turn) => turn.turnId === turnId);
}

function requestFrame(callback: () => void): number {
    if (typeof window.requestAnimationFrame === "function") {
        return window.requestAnimationFrame(callback);
    }
    return window.setTimeout(callback, 16);
}

function cancelFrame(handle: number): void {
    if (typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(handle);
        return;
    }
    window.clearTimeout(handle);
}

export function useShell() {
    const [info, setInfo] = useState<AppInfo | null>(null);
    const [preferences, setPreferences] = useState<AppPreferences>({ ...DEFAULT_APP_PREFERENCES });
    const [config, setConfig] = useState<ConfigSnapshot | null>(null);
    const [sessionModel, setSessionModel] = useState<ModelReferenceView | null>(null);
    const [providerTest, setProviderTest] = useState<ProviderTestResult | null>(null);
    const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
    // 侧栏顺序按渲染进程会话固定，打开工作区触发的 lastOpenedAt 变化不再重排列表。
    const workspaceOrderRef = useRef<string[]>([]);
    const [active, setActive] = useState<WorkspaceDetail | null>(null);
    const [seed, setSeed] = useState<WorkspaceSeed | null>(null);
    const [dialogWorkspace, setDialogWorkspace] = useState<WorkspaceSummary | null>(null);
    const [dialogSession, setDialogSession] = useState<SessionSummaryView | null>(null);
    const [sessionExportFormat, setSessionExportFormat] = useState<SessionExportFormat>("markdown");
    const [route, setRoute] = useState<ShellRoute>(WELCOME_ROUTE);
    const [overlay, setOverlay] = useState<Overlay>(null);
    const [pending, setPending] = useState<string | null>(null);
    const [notice, setNotice] = useState<ShellNotice | null>(null);
    const [bootError, setBootError] = useState<ShellError | null>(null);
    const [ready, setReady] = useState(false);
    const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
    const [sessions, setSessions] = useState<SessionSummaryView[]>([]);
    const [sessionView, setSessionView] = useState<SessionDetailView | null>(null);
    const [sessionLoading, setSessionLoading] = useState(false);
    const [liveTurns, setLiveTurns] = useState<Record<string, ChatLiveTurn>>({});
    const [chatError, setChatError] = useState<ChatErrorNotice | null>(null);
    const [permissionQueue, setPermissionQueue] = useState<ToolPermissionView[]>([]);
    const [history, setHistory] = useState<HistoryStateView | null>(null);
    const permissionRequest = permissionQueue[0] ?? null;

    const activeRef = useRef<WorkspaceDetail | null>(null);
    const preferencesRef = useRef(preferences);
    const overlayRef = useRef<Overlay>(null);
    const activeModelRef = useRef<ModelCatalogEntryView | null>(null);
    const sessionViewRef = useRef<SessionDetailView | null>(null);
    const liveTurnsRef = useRef<Record<string, ChatLiveTurn>>({});
    const workspaceKeyRef = useRef<string | null>(null);
    const deltaBuffersRef = useRef(new Map<string, { sessionId: string; text: string }>());
    const frameRef = useRef<number | null>(null);

    /**
     * 当前选择仅存在于本次会话：默认取配置的默认模型；
     * 配置变更后若模型已移除，回退到新的默认模型。T2-04 接入会话后持久化到 session.model。
     */
    const activeModel = useMemo<ModelCatalogEntryView | null>(() => {
        if (!config || config.models.entries.length === 0) {
            return null;
        }
        if (sessionModel) {
            const selected = config.models.entries.find(
                (entry) => entry.providerId === sessionModel.providerId && entry.modelId === sessionModel.modelId,
            );
            if (selected) {
                return selected;
            }
        }
        return (
            config.models.entries.find(
                (entry) =>
                    entry.providerId === config.config.defaultProvider && entry.modelId === config.config.defaultModel,
            ) ?? config.models.entries[0]
        );
    }, [config, sessionModel]);

    useEffect(() => {
        activeRef.current = active;
    }, [active]);

    useEffect(() => {
        preferencesRef.current = preferences;
    }, [preferences]);

    useEffect(() => {
        overlayRef.current = overlay;
    }, [overlay]);

    useEffect(() => {
        activeModelRef.current = activeModel;
    }, [activeModel]);

    useEffect(() => {
        sessionViewRef.current = sessionView;
    }, [sessionView]);

    const commitSessionView = useCallback((next: SessionDetailView | null): void => {
        sessionViewRef.current = next;
        setSessionView(next);
    }, []);

    const commitLiveTurns = useCallback(
        (updater: (current: Record<string, ChatLiveTurn>) => Record<string, ChatLiveTurn>): void => {
            const next = updater(liveTurnsRef.current);
            liveTurnsRef.current = next;
            setLiveTurns(next);
        },
        [],
    );

    const refreshHistory = useCallback(async (workspacePath?: string): Promise<void> => {
        const path = workspacePath ?? activeRef.current?.path;
        if (!path) {
            setHistory(null);
            return;
        }
        try {
            setHistory(unwrapIpcResult(await bridge().history.state({ workspacePath: path })));
        } catch {
            setHistory(null);
        }
    }, []);

    const respondPermission = useCallback(
        async (
            requestId: string,
            decision: PermissionDecisionView,
            reason?: string,
            selectedOpIndexes?: number[],
        ): Promise<void> => {
            setPermissionQueue((queue) => queue.filter((item) => item.id !== requestId));
            try {
                unwrapIpcResult(
                    await bridge().chat.respondPermission({
                        requestId,
                        decision,
                        ...(reason ? { reason } : {}),
                        ...(selectedOpIndexes ? { selectedOpIndexes } : {}),
                    }),
                );
            } catch (error) {
                setNotice(errorNotice("提交权限决定失败", error));
            }
        },
        [],
    );

    const setSessionMode = useCallback(async (mode: SessionModeView): Promise<void> => {
        const current = activeRef.current;
        const view = sessionViewRef.current;
        if (!current || !view || view.readOnly) {
            return;
        }
        try {
            const meta = unwrapIpcResult(
                await bridge().session.setMode({
                    workspacePath: current.path,
                    sessionId: view.meta.id,
                    mode,
                }),
            );
            setSessionView((previous) =>
                previous && previous.meta.id === meta.id
                    ? { ...previous, meta: { ...previous.meta, ...meta } }
                    : previous,
            );
            setSessions((items) => upsertSession(items, meta));
            setNotice({
                tone: "info",
                title: mode === "plan" ? "已切换到 Plan 模式" : "已切换到 Build 模式",
                detail:
                    mode === "plan"
                        ? "Plan 模式只读：写入文件与执行命令会在权限检查前被拦截。"
                        : "Build 模式可写；写入与命令仍按当前权限模式确认。",
            });
        } catch (error) {
            setNotice(errorNotice("切换模式失败", error, () => void setSessionMode(mode)));
        }
    }, []);

    const undoChange = useCallback(async (): Promise<void> => {
        const current = activeRef.current;
        if (!current) {
            return;
        }
        try {
            const result = unwrapIpcResult(await bridge().history.undo({ workspacePath: current.path }));
            setHistory(result.state);
            setNotice({
                tone: "success",
                title: "已撤销",
                detail: result.label ?? result.path ?? "文件修改已恢复。",
            });
        } catch (error) {
            setNotice(errorNotice("撤销失败", error, () => void undoChange()));
            void refreshHistory();
        }
    }, [refreshHistory]);

    const redoChange = useCallback(async (): Promise<void> => {
        const current = activeRef.current;
        if (!current) {
            return;
        }
        try {
            const result = unwrapIpcResult(await bridge().history.redo({ workspacePath: current.path }));
            setHistory(result.state);
            setNotice({
                tone: "success",
                title: "已重做",
                detail: result.label ?? result.path ?? "文件修改已重新应用。",
            });
        } catch (error) {
            setNotice(errorNotice("重做失败", error, () => void redoChange()));
            void refreshHistory();
        }
    }, [refreshHistory]);

    const applyWorkspaceList = useCallback((list: WorkspaceSummary[]): WorkspaceSummary[] => {
        const ordered = mergeWorkspaceOrder(list, workspaceOrderRef.current);
        workspaceOrderRef.current = ordered.map((workspace) => workspace.id);
        setWorkspaces(ordered);
        return ordered;
    }, []);

    const refreshWorkspaces = useCallback(async (): Promise<WorkspaceSummary[]> => {
        const list = unwrapIpcResult(await bridge().workspace.list());
        return applyWorkspaceList(list);
    }, [applyWorkspaceList]);

    const pickDirectory = useCallback(async (title: string): Promise<string | null> => {
        try {
            return unwrapIpcResult(await bridge().chooseDirectory({ title }));
        } catch (error) {
            setNotice(errorNotice("选择目录失败", error, () => void pickDirectory(title)));
            return null;
        }
    }, []);

    const pickFile = useCallback(async (request: ChooseFileRequest): Promise<string | null> => {
        try {
            return unwrapIpcResult(await bridge().chooseFile(request));
        } catch (error) {
            setNotice(errorNotice("选择文件失败", error, () => void pickFile(request)));
            return null;
        }
    }, []);

    const searchFiles = useCallback(async (query: string): Promise<WorkspaceFileEntryView[]> => {
        const current = activeRef.current;
        if (!current) {
            return [];
        }
        return unwrapIpcResult(await bridge().workspace.searchFiles({ workspacePath: current.path, query, limit: 80 }));
    }, []);

    const searchNodes = useCallback(async (query: string): Promise<WorkspaceNodeEntryView[]> => {
        const current = activeRef.current;
        if (!current) {
            return [];
        }
        return unwrapIpcResult(await bridge().workspace.searchNodes({ workspacePath: current.path, query, limit: 80 }));
    }, []);

    const describeFiles = useCallback(async (paths: string[]): Promise<WorkspaceFileEntryView[]> => {
        const current = activeRef.current;
        if (!current || paths.length === 0) {
            return [];
        }
        return unwrapIpcResult(
            await bridge().workspace.describeFiles({ workspacePath: current.path, paths: paths.slice(0, 20) }),
        );
    }, []);

    const perform = useCallback(async (label: string, action: () => Promise<void>): Promise<void> => {
        setPending(label);
        setNotice(null);
        try {
            await action();
        } catch (error) {
            // 所有通过 perform 执行的工作区/会话操作都提供可点击的重试，避免只剩纯文本报错。
            setNotice(errorNotice(`${label}失败`, error, () => void perform(label, action)));
        } finally {
            setPending(null);
        }
    }, []);

    const adopt = useCallback(
        (detail: WorkspaceDetail, tab: "chat" | "map" = "chat", nextSeed: WorkspaceSeed | null = null): void => {
            setActive(detail);
            setSessionModel(null);
            setRoute({ view: "workspace", tab });
            setDialogWorkspace(null);
            setSeed(nextSeed);
            setOverlay(detail.needsTrust ? "trust" : null);
            setPermissionQueue([]);
            void refreshHistory(detail.path);
        },
        [refreshHistory],
    );

    useEffect(() => {
        let alive = true;

        async function boot(): Promise<void> {
            try {
                const api = bridge();
                const [infoResult, preferencesResult, listResult, configResult] = await Promise.all([
                    api.getInfo(),
                    api.getPreferences(),
                    api.workspace.list(),
                    api.config.get(),
                ]);
                const appInfo = unwrapIpcResult(infoResult);
                if (!isIpcVersionCompatible(appInfo)) {
                    throw new Error(`IPC 版本不兼容：主进程 ${appInfo.ipcVersion}，界面 ${1}`);
                }
                const loadedPreferences = unwrapIpcResult(preferencesResult);
                const list = unwrapIpcResult(listResult);
                const loadedConfig = unwrapIpcResult(configResult);
                if (!alive) {
                    return;
                }
                setInfo(appInfo);
                setPreferences(loadedPreferences);
                applyWorkspaceList(list);
                setConfig(loadedConfig);
                setBootError(null);
            } catch (error) {
                if (alive) {
                    setBootError(toShellError(error));
                    setNotice(errorNotice("启动检查未完成", error));
                }
            } finally {
                if (alive) {
                    setReady(true);
                }
            }
        }

        void boot();
        return () => {
            alive = false;
        };
    }, [applyWorkspaceList]);

    // 工作区打开后恢复最近会话；没有会话时自动创建一个空会话（只读工作区除外）。
    useEffect(() => {
        if (!active || active.needsInitialize) {
            workspaceKeyRef.current = null;
            commitSessionView(null);
            setSessions([]);
            setSessionLoading(false);
            setChatError(null);
            deltaBuffersRef.current.clear();
            if (frameRef.current !== null) {
                cancelFrame(frameRef.current);
                frameRef.current = null;
            }
            commitLiveTurns(() => ({}));
            setSessionModel(null);
            return;
        }

        const current = active;
        const key = workspaceKey(current.path);
        const samePath = workspaceKeyRef.current === key;
        workspaceKeyRef.current = key;
        let alive = true;

        if (!samePath) {
            commitSessionView(null);
            setSessions([]);
            setChatError(null);
            deltaBuffersRef.current.clear();
            if (frameRef.current !== null) {
                cancelFrame(frameRef.current);
                frameRef.current = null;
            }
            commitLiveTurns(() => ({}));
            setSessionModel(null);
        }

        setSessionLoading(true);
        void (async () => {
            try {
                const list = unwrapIpcResult(await bridge().session.list({ workspacePath: current.path }));
                if (!alive) {
                    return;
                }
                setSessions(list.items);

                const preferredId = samePath ? sessionViewRef.current?.meta.id : null;
                const target =
                    (preferredId ? list.items.find((item) => item.id === preferredId) : undefined) ??
                    list.items[0] ??
                    null;
                let detail: SessionDetailView | null = null;
                if (target) {
                    detail = unwrapIpcResult(
                        await bridge().session.get({ workspacePath: current.path, sessionId: target.id }),
                    );
                } else if (!current.readOnly && !current.needsTrust && !current.lockLost) {
                    const model = activeModelRef.current;
                    detail = unwrapIpcResult(
                        await bridge().session.create({
                            workspacePath: current.path,
                            ...(model ? { model: { providerId: model.providerId, modelId: model.modelId } } : {}),
                        }),
                    );
                }
                if (!alive) {
                    return;
                }
                if (detail) {
                    commitSessionView(detail);
                    setSessions((items) => upsertSession(items, detail.meta));
                    setSessionModel(detail.meta.model ? { ...detail.meta.model } : null);
                } else {
                    commitSessionView(null);
                    setSessionModel(null);
                }
            } catch (error) {
                if (alive) {
                    setNotice(errorNotice("加载会话失败", error));
                }
            } finally {
                if (alive) {
                    setSessionLoading(false);
                }
            }
        })();

        return () => {
            alive = false;
        };
    }, [active, commitLiveTurns, commitSessionView]);

    // 流式文本按帧合并，避免每个 token 触发一次 React 渲染。
    const flushDeltas = useCallback((): void => {
        frameRef.current = null;
        const buffers = deltaBuffersRef.current;
        if (buffers.size === 0) {
            return;
        }
        const entries = Array.from(buffers.entries());
        buffers.clear();
        commitLiveTurns((current) => {
            let next = current;
            for (const [turnId, buffer] of entries) {
                const turn = findLiveTurn(next, turnId);
                if (!turn || turn.sessionId !== buffer.sessionId) {
                    continue;
                }
                if (next === current) {
                    next = { ...current };
                }
                next[turn.sessionId] = {
                    ...turn,
                    status: "streaming",
                    text: turn.text + buffer.text,
                };
            }
            return next;
        });
    }, [commitLiveTurns]);

    const scheduleFlush = useCallback((): void => {
        if (frameRef.current !== null) {
            return;
        }
        frameRef.current = requestFrame(flushDeltas);
    }, [flushDeltas]);

    useEffect(() => {
        return () => {
            if (frameRef.current !== null) {
                cancelFrame(frameRef.current);
                frameRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (!window.mindcode) {
            return;
        }
        return window.mindcode.chat.onEvent((event: ChatEvent) => {
            if (event.type === "text-delta") {
                const buffer = deltaBuffersRef.current.get(event.turnId);
                if (buffer && buffer.sessionId === event.sessionId) {
                    buffer.text += event.text;
                } else {
                    deltaBuffersRef.current.set(event.turnId, {
                        sessionId: event.sessionId,
                        text: event.text,
                    });
                }
                scheduleFlush();
                return;
            }

            if (event.type === "reasoning-delta") {
                commitLiveTurns((current) => {
                    const turn = findLiveTurn(current, event.turnId);
                    if (!turn) {
                        return current;
                    }
                    return {
                        ...current,
                        [turn.sessionId]: { ...turn, reasoning: turn.reasoning + event.text },
                    };
                });
                return;
            }

            if (event.type === "tool-call" || event.type === "tool-result" || event.type === "usage") {
                if (event.type === "tool-call") {
                    const current = activeRef.current;
                    const focusNodeId = mapToolFocusNodeId(event.tool);
                    if (current && focusNodeId) {
                        mapUiActions.focusFromTool(focusNodeId, current.path);
                    }
                }
                if (
                    event.type === "tool-result" &&
                    event.tool.ok &&
                    (event.tool.name === "map_patch" || event.tool.name === "map_generate")
                ) {
                    mapUiActions.reload();
                }
                commitLiveTurns((current) => {
                    const turn = findLiveTurn(current, event.turnId);
                    if (!turn) {
                        return current;
                    }
                    return {
                        ...current,
                        [turn.sessionId]:
                            event.type === "tool-call" || event.type === "tool-result"
                                ? { ...turn, tools: upsertTools(turn.tools, [event.tool]) }
                                : { ...turn, usage: event.usage },
                    };
                });
                return;
            }

            if (event.type === "context") {
                if (event.action === "compacted" && event.compaction) {
                    const compaction = event.compaction;
                    setSessionView((previous) => {
                        if (!previous || previous.meta.id !== event.sessionId) {
                            return previous;
                        }
                        if (previous.compactions.some((item) => item.seq === compaction.seq)) {
                            return previous;
                        }
                        return { ...previous, compactions: [...previous.compactions, compaction] };
                    });
                    setNotice({
                        tone: "info",
                        title: "上下文已自动压缩",
                        detail: `已折叠 ${compaction.compactedMessages} 条较早消息，保留最近两轮原文；后续对话会使用摘要。`,
                    });
                } else {
                    setNotice({
                        tone: "warning",
                        title: "上下文接近上限",
                        detail: "已按预算裁剪较早内容；建议压缩上下文或切换更大上下文窗口的模型。",
                    });
                }
                return;
            }

            if (event.type === "permission-request") {
                setPermissionQueue((queue) =>
                    queue.some((item) => item.id === event.request.id) ? queue : [...queue, event.request],
                );
                return;
            }

            if (event.type === "permission-resolved") {
                setPermissionQueue((queue) => queue.filter((item) => item.id !== event.requestId));
                return;
            }

            // done / stopped / error：先冲刷未提交的增量，再把助手消息与工具结果并入会话。
            if (frameRef.current !== null) {
                cancelFrame(frameRef.current);
                frameRef.current = null;
            }
            flushDeltas();
            commitLiveTurns((current) => {
                const turn = findLiveTurn(current, event.turnId);
                if (!turn) {
                    return current;
                }
                const next = { ...current };
                delete next[turn.sessionId];
                return next;
            });
            setSessions((items) => upsertSession(items, event.meta));
            setSessionView((previous) => {
                if (!previous || previous.meta.id !== event.sessionId) {
                    return previous;
                }
                const meta = event.meta.lastSeq >= previous.meta.lastSeq ? event.meta : previous.meta;
                return {
                    ...previous,
                    meta,
                    messages: upsertAssistantMessages(previous.messages, event.assistantMessages, event.assistant),
                    tools: upsertTools(previous.tools, event.tools),
                    usage: addTurnUsage(previous.usage, event.usage),
                };
            });
            setPermissionQueue((queue) => queue.filter((item) => item.turnId !== event.turnId));
            void refreshHistory();
            if (event.type === "error") {
                if (sessionViewRef.current?.meta.id === event.sessionId) {
                    setChatError({
                        code: event.code,
                        message: event.message,
                        retryable: event.retryable,
                    });
                }
            } else if (sessionViewRef.current?.meta.id === event.sessionId) {
                setChatError(null);
            }
        });
    }, [commitLiveTurns, flushDeltas, scheduleFlush, refreshHistory]);

    useEffect(() => {
        const apply = (): void => applyTheme(resolveTheme(preferences.theme, systemPrefersDark()));
        apply();
        return watchSystemTheme(apply);
    }, [preferences.theme]);

    useEffect(() => {
        applyDensity(preferences.density);
    }, [preferences.density]);

    useEffect(() => {
        const onOnline = (): void => setOnline(true);
        const onOffline = (): void => setOnline(false);
        window.addEventListener("online", onOnline);
        window.addEventListener("offline", onOffline);
        return () => {
            window.removeEventListener("online", onOnline);
            window.removeEventListener("offline", onOffline);
        };
    }, []);

    useEffect(() => {
        if (!notice || notice.tone === "danger" || notice.tone === "warning") {
            return;
        }
        const timer = window.setTimeout(() => setNotice(null), 6000);
        return () => window.clearTimeout(timer);
    }, [notice]);

    const updatePreferences = useCallback(async (patch: AppPreferencesPatch): Promise<void> => {
        const previous = preferencesRef.current;
        setPreferences({ ...previous, ...patch });
        try {
            const saved = unwrapIpcResult(await bridge().setPreferences(patch));
            setPreferences(saved);
        } catch (error) {
            setPreferences(previous);
            setNotice(errorNotice("偏好保存失败", error, () => void updatePreferences(patch)));
        }
    }, []);

    const testProvider = useCallback(
        async (providerId?: string): Promise<void> => {
            const snapshot = config;
            if (!snapshot) {
                setNotice({
                    tone: "warning",
                    title: "配置尚未加载",
                    detail: "请重新加载界面后再试。",
                    actionLabel: "重新加载",
                    action: () => window.location.reload(),
                });
                return;
            }
            const target = providerId ?? snapshot.config.defaultProvider;
            setPending("测试模型连接");
            setProviderTest(null);
            try {
                const result = unwrapIpcResult(await bridge().config.testProvider({ providerId: target }));
                setProviderTest(result);
                setNotice({
                    tone: result.ok ? "success" : "danger",
                    title: result.ok ? "模型连接正常" : "模型连接失败",
                    detail: `${target} · ${result.latencyMs} ms · ${result.message}`,
                    ...(result.ok
                        ? {}
                        : {
                              actionLabel: "打开设置",
                              action: () => setOverlay("settings"),
                          }),
                });
            } catch (error) {
                setNotice({
                    ...errorNotice("模型连接测试失败", error),
                    actionLabel: "打开设置",
                    action: () => setOverlay("settings"),
                });
            } finally {
                setPending(null);
            }
        },
        [config],
    );

    const saveConfig = useCallback(async (request: ConfigUpdateRequest): Promise<ShellError | null> => {
        setPending("保存设置");
        setNotice(null);
        try {
            const snapshot = unwrapIpcResult(await bridge().config.update(request));
            setConfig(snapshot);
            setSessionModel((current) => {
                if (!current) {
                    return current;
                }
                return snapshot.models.entries.some(
                    (entry) => entry.providerId === current.providerId && entry.modelId === current.modelId,
                )
                    ? current
                    : null;
            });
            setProviderTest(null);
            setNotice({
                tone: "success",
                title: "设置已保存",
                detail: "新配置会用于后续模型请求；已打开的工作区设置不受影响。",
            });
            return null;
        } catch (error) {
            setNotice(errorNotice("保存设置失败", error));
            return toShellError(error);
        } finally {
            setPending(null);
        }
    }, []);

    /** 切换当前会话模型；不写配置、不重放历史，并持久化到 session.model。 */
    const selectModel = useCallback(
        (providerId: string, modelId: string): void => {
            const entry = config?.models.entries.find(
                (item) => item.providerId === providerId && item.modelId === modelId,
            );
            if (!entry) {
                setNotice({
                    tone: "warning",
                    title: "模型不可用",
                    detail: `${providerId} · ${modelId} 不在当前模型列表中，请先在设置中启用。`,
                    actionLabel: "打开设置",
                    action: () => setOverlay("settings"),
                });
                return;
            }
            setSessionModel({ providerId, modelId });

            const current = activeRef.current;
            const view = sessionViewRef.current;
            if (current && view) {
                const meta: SessionSummaryView = { ...view.meta, model: { providerId, modelId } };
                commitSessionView({ ...view, meta });
                setSessions((items) => upsertSession(items, meta));
                void bridge()
                    .session.setModel({
                        workspacePath: current.path,
                        sessionId: meta.id,
                        model: { providerId, modelId },
                    })
                    .then((result) => {
                        const saved = unwrapIpcResult(result);
                        setSessions((items) => upsertSession(items, saved));
                        const latest = sessionViewRef.current;
                        if (latest && latest.meta.id === saved.id) {
                            commitSessionView({ ...latest, meta: saved });
                        }
                    })
                    .catch((error) => {
                        setNotice(errorNotice("保存模型选择失败", error));
                    });
            }

            setNotice({
                tone: "info",
                title: "已切换模型",
                detail: `${entry.displayName}（${providerId}）· 仅对后续请求生效，历史消息不会重放。`,
            });
        },
        [commitSessionView, config],
    );

    const selectSession = useCallback(
        async (sessionId: string): Promise<void> => {
            const current = activeRef.current;
            if (!current || sessionViewRef.current?.meta.id === sessionId) {
                return;
            }
            setSessionLoading(true);
            setChatError(null);
            try {
                const detail = unwrapIpcResult(await bridge().session.get({ workspacePath: current.path, sessionId }));
                if (!activeRef.current || !sameWorkspacePath(activeRef.current.path, current.path)) {
                    return;
                }
                commitSessionView(detail);
                setSessions((items) => upsertSession(items, detail.meta));
                setSessionModel(detail.meta.model ? { ...detail.meta.model } : null);
            } catch (error) {
                setNotice(errorNotice("读取会话失败", error));
            } finally {
                setSessionLoading(false);
            }
        },
        [commitSessionView],
    );

    const newSession = useCallback(async (): Promise<void> => {
        const current = activeRef.current;
        if (!current) {
            setNotice({ tone: "info", title: "先打开一个工作区", detail: "会话属于工作区，打开后即可新建。" });
            return;
        }
        if (current.readOnly || current.needsTrust || current.lockLost) {
            setNotice({
                tone: "warning",
                title: "当前工作区不可写",
                detail: current.needsTrust
                    ? "请先确认工作区信任，再新建会话。"
                    : "只读工作区不能新建会话，请关闭后以可写方式重新打开。",
            });
            return;
        }
        setSessionLoading(true);
        setChatError(null);
        try {
            const model = activeModelRef.current;
            const detail = unwrapIpcResult(
                await bridge().session.create({
                    workspacePath: current.path,
                    ...(model ? { model: { providerId: model.providerId, modelId: model.modelId } } : {}),
                }),
            );
            if (!activeRef.current || !sameWorkspacePath(activeRef.current.path, current.path)) {
                return;
            }
            commitSessionView(detail);
            setSessions((items) => upsertSession(items, detail.meta));
            setSessionModel(detail.meta.model ? { ...detail.meta.model } : null);
            setChatError(null);
        } catch (error) {
            setNotice(errorNotice("新建会话失败", error));
        } finally {
            setSessionLoading(false);
        }
    }, [commitSessionView]);

    const openSessionRenameDialog = useCallback((session?: SessionSummaryView | null): void => {
        const target = session ?? sessionViewRef.current?.meta ?? null;
        if (!target) {
            return;
        }
        setDialogSession(target);
        setOverlay("session-rename");
    }, []);

    const openSessionRemoveDialog = useCallback((session?: SessionSummaryView | null): void => {
        const target = session ?? sessionViewRef.current?.meta ?? null;
        if (!target) {
            return;
        }
        setDialogSession(target);
        setOverlay("session-remove");
    }, []);

    const openSessionExportDialog = useCallback(
        (session?: SessionSummaryView | null, format: SessionExportFormat = "markdown"): void => {
            const target = session ?? sessionViewRef.current?.meta ?? null;
            if (!target) {
                return;
            }
            setDialogSession(target);
            setSessionExportFormat(format);
            setOverlay("session-export");
        },
        [],
    );

    /** 重命名只追加 session.title 事件，原始消息与序号不变。 */
    const renameSession = useCallback(
        async (sessionId: string, title: string): Promise<void> => {
            const current = activeRef.current;
            if (!current) {
                return;
            }
            await perform("重命名会话", async () => {
                const meta = unwrapIpcResult(
                    await bridge().session.rename({ workspacePath: current.path, sessionId, title }),
                );
                setSessions((items) => upsertSession(items, meta));
                const view = sessionViewRef.current;
                if (view && view.meta.id === meta.id) {
                    commitSessionView({ ...view, meta });
                }
                setDialogSession(null);
                setOverlay(null);
                setNotice({ tone: "success", title: "会话已重命名", detail: meta.title });
            });
        },
        [commitSessionView, perform],
    );

    /**
     * 删除只移入 `sessions/.trash/`；当前会话被删除后恢复最近一个会话，
     * 没有剩余会话时在可写工作区新建，避免停在空白工作台。
     */
    const removeSession = useCallback(
        async (sessionId: string): Promise<void> => {
            const current = activeRef.current;
            if (!current) {
                return;
            }
            const wasCurrent = sessionViewRef.current?.meta.id === sessionId;
            await perform("删除会话", async () => {
                const result = unwrapIpcResult(
                    await bridge().session.remove({ workspacePath: current.path, sessionId }),
                );
                const remaining = sessions.filter((item) => item.id !== sessionId);
                setSessions(remaining);
                commitLiveTurns((currentTurns) => {
                    if (!currentTurns[sessionId]) {
                        return currentTurns;
                    }
                    const next = { ...currentTurns };
                    delete next[sessionId];
                    return next;
                });
                setDialogSession(null);
                setOverlay(null);

                if (!activeRef.current || !sameWorkspacePath(activeRef.current.path, current.path)) {
                    setNotice({ tone: "success", title: "会话已移入回收目录", detail: result.trashPath });
                    return;
                }
                if (!wasCurrent) {
                    setNotice({ tone: "success", title: "会话已移入回收目录", detail: result.trashPath });
                    return;
                }

                if (remaining.length > 0) {
                    const nextId = remaining[0].id;
                    const detail = unwrapIpcResult(
                        await bridge().session.get({ workspacePath: current.path, sessionId: nextId }),
                    );
                    if (activeRef.current && sameWorkspacePath(activeRef.current.path, current.path)) {
                        commitSessionView(detail);
                        setSessionModel(detail.meta.model ? { ...detail.meta.model } : null);
                        setChatError(null);
                    }
                } else if (!current.readOnly && !current.needsTrust && !current.lockLost) {
                    const model = activeModelRef.current;
                    const detail = unwrapIpcResult(
                        await bridge().session.create({
                            workspacePath: current.path,
                            ...(model ? { model: { providerId: model.providerId, modelId: model.modelId } } : {}),
                        }),
                    );
                    if (activeRef.current && sameWorkspacePath(activeRef.current.path, current.path)) {
                        commitSessionView(detail);
                        setSessions([detail.meta]);
                        setSessionModel(detail.meta.model ? { ...detail.meta.model } : null);
                        setChatError(null);
                    }
                } else {
                    commitSessionView(null);
                    setSessionModel(null);
                }
                setNotice({ tone: "success", title: "会话已移入回收目录", detail: result.trashPath });
            });
        },
        [commitLiveTurns, commitSessionView, perform, sessions],
    );

    /** 一键压缩：主进程生成确定性摘要并写入 compaction 事件，后续请求自动使用。 */
    const compactSession = useCallback(
        async (sessionId?: string): Promise<void> => {
            const current = activeRef.current;
            const targetId = sessionId ?? sessionViewRef.current?.meta.id;
            if (!current || !targetId) {
                return;
            }
            await perform("压缩上下文", async () => {
                const result = unwrapIpcResult(
                    await bridge().session.compact({ workspacePath: current.path, sessionId: targetId }),
                );
                setSessions((items) => upsertSession(items, result.meta));
                const view = sessionViewRef.current;
                if (view && view.meta.id === targetId) {
                    commitSessionView({
                        ...view,
                        meta: result.meta,
                        compactions: [...view.compactions, result.compaction],
                    });
                }
                setNotice({
                    tone: "success",
                    title: "上下文已压缩",
                    detail: `已用摘要替代 ${result.compaction.compactedMessages} 条较早消息，最近两轮保留原文；后续对话会使用摘要。`,
                });
            });
        },
        [commitSessionView, perform],
    );

    /** 导出正文在主进程生成并整体脱敏；这里只负责保存对话框与结果提示。 */
    const exportSession = useCallback(
        async (format: SessionExportFormat): Promise<void> => {
            const current = activeRef.current;
            const target = dialogSession ?? sessionViewRef.current?.meta ?? null;
            if (!current || !target) {
                return;
            }
            await perform("导出会话", async () => {
                const result = unwrapIpcResult(
                    await bridge().session.exportSession({
                        workspacePath: current.path,
                        sessionId: target.id,
                        format,
                    }),
                );
                setDialogSession(null);
                setOverlay(null);
                if (!result) {
                    setNotice({ tone: "info", title: "已取消导出", detail: "没有写入任何文件。" });
                    return;
                }
                setNotice({ tone: "success", title: "会话已导出", detail: result.path });
            });
        },
        [dialogSession, perform],
    );

    const sendMessage = useCallback(
        async (text: string, references: ChatReferenceView[] = []): Promise<boolean> => {
            const current = activeRef.current;
            const view = sessionViewRef.current;
            const model = activeModelRef.current;
            const content = text.trim();
            if (!current || !view) {
                setNotice({ tone: "info", title: "会话尚未就绪", detail: "请等待会话加载完成后再发送。" });
                return false;
            }
            if (!content) {
                return false;
            }
            if (!model) {
                setNotice({
                    tone: "warning",
                    title: "没有可用模型",
                    detail: "请先在设置中配置 Provider 与模型，再开始对话。",
                    actionLabel: "打开设置",
                    action: () => setOverlay("settings"),
                });
                return false;
            }
            if (view.readOnly || current.readOnly || current.needsTrust || current.lockLost) {
                setNotice({
                    tone: "warning",
                    title: "当前工作区不可写",
                    detail: "只读或待确认信任的工作区不能写入会话。",
                });
                return false;
            }
            if (liveTurnsRef.current[view.meta.id]) {
                setNotice({ tone: "info", title: "正在生成回复", detail: "请先停止当前生成，或等待完成。" });
                return false;
            }

            const sessionId = view.meta.id;
            const turnId = createTurnId();
            const selectedReferences = references.filter(
                (reference, index, all) =>
                    all.findIndex((candidate) => candidate.kind === reference.kind && candidate.id === reference.id) ===
                    index,
            );
            const turn: ChatLiveTurn = {
                turnId,
                sessionId,
                status: "connecting",
                userText: content,
                userReferences: selectedReferences,
                text: "",
                reasoning: "",
                tools: [],
                usage: null,
                startedAt: new Date().toISOString(),
            };
            commitLiveTurns((currentTurns) => ({ ...currentTurns, [sessionId]: turn }));
            setChatError(null);
            setSeed(null);

            try {
                const response = unwrapIpcResult(
                    await bridge().chat.send({
                        workspacePath: current.path,
                        sessionId,
                        text: content,
                        model: { providerId: model.providerId, modelId: model.modelId },
                        turnId,
                        ...(selectedReferences.length > 0
                            ? {
                                  references: selectedReferences.map((reference) => ({
                                      kind: reference.kind,
                                      id: reference.id,
                                  })),
                              }
                            : {}),
                    }),
                );
                commitLiveTurns((currentTurns) => {
                    const existing = currentTurns[sessionId];
                    if (!existing || existing.turnId !== turnId) {
                        return currentTurns;
                    }
                    return {
                        ...currentTurns,
                        [sessionId]: { ...existing, status: "streaming", userText: "", userReferences: [] },
                    };
                });
                setSessionView((previous) => {
                    if (!previous || previous.meta.id !== sessionId) {
                        return previous;
                    }
                    const meta = response.meta.lastSeq >= previous.meta.lastSeq ? response.meta : previous.meta;
                    return {
                        ...previous,
                        meta,
                        messages: upsertMessage(previous.messages, response.userMessage),
                    };
                });
                setSessions((items) => upsertSession(items, response.meta));
                return true;
            } catch (error) {
                commitLiveTurns((currentTurns) => {
                    const existing = currentTurns[sessionId];
                    if (!existing || existing.turnId !== turnId) {
                        return currentTurns;
                    }
                    const next = { ...currentTurns };
                    delete next[sessionId];
                    return next;
                });
                const failure = toShellError(error);
                setChatError({
                    code: failure.code,
                    message: failure.detail ? `${failure.message}（${failure.detail}）` : failure.message,
                    retryable: false,
                });
                return false;
            }
        },
        [commitLiveTurns],
    );

    const regenerateMessage = useCallback(async (): Promise<boolean> => {
        const current = activeRef.current;
        const view = sessionViewRef.current;
        const model = activeModelRef.current;
        if (!current || !view) {
            setNotice({ tone: "info", title: "会话尚未就绪", detail: "请等待会话加载完成后再重新生成。" });
            return false;
        }
        if (!model) {
            setNotice({
                tone: "warning",
                title: "没有可用模型",
                detail: "请先在设置中配置 Provider 与模型，再重新生成。",
                actionLabel: "打开设置",
                action: () => setOverlay("settings"),
            });
            return false;
        }
        if (view.readOnly || current.readOnly || current.needsTrust || current.lockLost) {
            setNotice({
                tone: "warning",
                title: "当前工作区不可写",
                detail: "只读或待确认信任的工作区不能重新生成回复。",
            });
            return false;
        }
        if (liveTurnsRef.current[view.meta.id]) {
            setNotice({ tone: "info", title: "正在生成回复", detail: "请先停止当前生成，或等待完成。" });
            return false;
        }
        const last = view.messages.at(-1);
        if (!last || last.role !== "assistant") {
            setNotice({
                tone: "info",
                title: "无法重新生成",
                detail: "只有最后一条消息为助手回复时才能重新生成。",
            });
            return false;
        }

        const sessionId = view.meta.id;
        const turnId = createTurnId();
        const turn: ChatLiveTurn = {
            turnId,
            sessionId,
            status: "connecting",
            userText: "",
            userReferences: [],
            text: "",
            reasoning: "",
            tools: [],
            usage: null,
            startedAt: new Date().toISOString(),
            replacesSeq: last.seq,
        };
        commitLiveTurns((currentTurns) => ({ ...currentTurns, [sessionId]: turn }));
        setChatError(null);
        setSeed(null);

        try {
            const response = unwrapIpcResult(
                await bridge().chat.regenerate({
                    workspacePath: current.path,
                    sessionId,
                    model: { providerId: model.providerId, modelId: model.modelId },
                    turnId,
                }),
            );
            commitLiveTurns((currentTurns) => {
                const existing = currentTurns[sessionId];
                if (!existing || existing.turnId !== turnId) {
                    return currentTurns;
                }
                return {
                    ...currentTurns,
                    [sessionId]: { ...existing, status: "streaming" },
                };
            });
            setSessionView((previous) => {
                if (!previous || previous.meta.id !== sessionId) {
                    return previous;
                }
                const meta = response.meta.lastSeq >= previous.meta.lastSeq ? response.meta : previous.meta;
                return { ...previous, meta };
            });
            setSessions((items) => upsertSession(items, response.meta));
            return true;
        } catch (error) {
            commitLiveTurns((currentTurns) => {
                const existing = currentTurns[sessionId];
                if (!existing || existing.turnId !== turnId) {
                    return currentTurns;
                }
                const next = { ...currentTurns };
                delete next[sessionId];
                return next;
            });
            const failure = toShellError(error);
            setChatError({
                code: failure.code,
                message: failure.detail ? `${failure.message}（${failure.detail}）` : failure.message,
                retryable: false,
            });
            return false;
        }
    }, [commitLiveTurns]);

    const stopGeneration = useCallback(async (): Promise<void> => {
        const view = sessionViewRef.current;
        if (!view) {
            return;
        }
        const turn = liveTurnsRef.current[view.meta.id];
        if (!turn || turn.status === "stopping") {
            return;
        }
        commitLiveTurns((current) => ({
            ...current,
            [view.meta.id]: { ...turn, status: "stopping" },
        }));
        try {
            unwrapIpcResult(await bridge().chat.stop({ turnId: turn.turnId }));
        } catch (error) {
            setNotice(errorNotice("停止生成失败", error, () => void stopGeneration()));
        }
    }, [commitLiveTurns]);

    const clearChatError = useCallback((): void => {
        setChatError(null);
    }, []);

    const exportDiagnostics = useCallback(async (): Promise<boolean> => {
        setPending("导出诊断包");
        setNotice(null);
        try {
            const path = unwrapIpcResult(await bridge().app.exportDiagnostics());
            if (!path) {
                setNotice({ tone: "info", title: "已取消导出", detail: "没有生成诊断包。" });
                return false;
            }
            setNotice({
                tone: "success",
                title: "诊断包已导出",
                detail: path,
            });
            return true;
        } catch (error) {
            setNotice(errorNotice("导出诊断包失败", error, () => void exportDiagnostics()));
            return false;
        } finally {
            setPending(null);
        }
    }, []);

    const showDataDir = useCallback(async (): Promise<void> => {
        if (!info?.dataDir) {
            setNotice({ tone: "warning", title: "数据目录尚未就绪", detail: "请稍后重试。" });
            return;
        }
        try {
            unwrapIpcResult(await bridge().app.showItem({ path: info.dataDir }));
        } catch (error) {
            setNotice(errorNotice("打开数据目录失败", error, () => void showDataDir()));
        }
    }, [info]);

    const openWorkspace = useCallback(
        async (target: string, trust: WorkspaceTrustMode = "prompt"): Promise<void> => {
            await perform("打开工作区", async () => {
                const previous = activeRef.current;
                const detail = unwrapIpcResult(await bridge().workspace.open({ target, trust }));
                if (previous && !sameWorkspacePath(previous.path, detail.path)) {
                    await bridge()
                        .workspace.close({ path: previous.path })
                        .catch(() => undefined);
                }
                adopt(detail);
                await refreshWorkspaces();
            });
        },
        [adopt, perform, refreshWorkspaces],
    );

    const openExample = useCallback(
        async (name: ExampleWorkspaceId): Promise<void> => {
            await perform("打开示例", async () => {
                const prepared = unwrapIpcResult(await bridge().app.prepareExample({ name }));
                const previous = activeRef.current;
                const detail = unwrapIpcResult(
                    await bridge().workspace.open({ target: prepared.path, trust: "prompt" }),
                );
                if (previous && !sameWorkspacePath(previous.path, detail.path)) {
                    await bridge()
                        .workspace.close({ path: previous.path })
                        .catch(() => undefined);
                }
                adopt(detail);
                await refreshWorkspaces();
                setNotice({
                    tone: "success",
                    title: prepared.created ? "示例已复制并打开" : "已打开示例副本",
                    detail: prepared.path,
                });
            });
        },
        [adopt, perform, refreshWorkspaces],
    );

    const createWorkspace = useCallback(
        async (request: WorkspaceCreateRequest, options: { requirementsFile?: string } = {}): Promise<void> => {
            await perform("创建工作区", async () => {
                const previous = activeRef.current;
                const detail = unwrapIpcResult(await bridge().workspace.create(request));
                if (previous && !sameWorkspacePath(previous.path, detail.path)) {
                    await bridge()
                        .workspace.close({ path: previous.path })
                        .catch(() => undefined);
                }
                const requirementsFile = options.requirementsFile?.trim();
                const nextSeed: WorkspaceSeed | null = requirementsFile
                    ? {
                          path: requirementsFile,
                          fileName: workspaceFileName(requirementsFile),
                          mode: "plan",
                      }
                    : null;
                adopt(detail, nextSeed ? "chat" : "map", nextSeed);
                setOverlay(null);
                await refreshWorkspaces();
            });
        },
        [adopt, perform, refreshWorkspaces],
    );

    const closeWorkspace = useCallback(async (): Promise<void> => {
        const current = activeRef.current;
        if (!current) {
            return;
        }
        await perform("关闭工作区", async () => {
            await bridge().workspace.close({ path: current.path });
            setActive(null);
            setSeed(null);
            setRoute(WELCOME_ROUTE);
            setOverlay(null);
            setPermissionQueue([]);
            setHistory(null);
            await refreshWorkspaces();
        });
    }, [perform, refreshWorkspaces]);

    const trustWorkspace = useCallback(async (): Promise<void> => {
        const current = activeRef.current;
        if (!current) {
            return;
        }
        await perform("确认工作区信任", async () => {
            const detail = unwrapIpcResult(await bridge().workspace.open({ target: current.path, trust: "trust" }));
            setActive(detail);
            setOverlay(null);
            await refreshWorkspaces();
        });
    }, [perform, refreshWorkspaces]);

    const revokeTrust = useCallback(async (): Promise<void> => {
        const current = activeRef.current;
        if (!current) {
            return;
        }
        await perform("撤销工作区信任", async () => {
            await bridge().workspace.revokeTrust({ path: current.path });
            const detail = unwrapIpcResult(await bridge().workspace.open({ target: current.path }));
            setActive(detail);
            setOverlay(detail.needsTrust ? "trust" : null);
            await refreshWorkspaces();
        });
    }, [perform, refreshWorkspaces]);

    const openRemoveDialog = useCallback((workspace?: WorkspaceSummary | null): void => {
        setDialogWorkspace(workspace ?? activeRef.current?.workspace ?? null);
        setOverlay("remove");
    }, []);

    const openRenameDialog = useCallback((workspace: WorkspaceSummary | null): void => {
        if (!workspace) {
            return;
        }
        setDialogWorkspace(workspace);
        setOverlay("rename");
    }, []);

    const removeWorkspace = useCallback(
        async (mode: "project" | "files"): Promise<void> => {
            const current = activeRef.current;
            const target = dialogWorkspace ?? current?.workspace ?? null;
            if (!target) {
                setNotice({
                    tone: "warning",
                    title: "当前目录尚未初始化",
                    detail: "未初始化目录不在工作区列表中，可直接在文件管理器中处理。",
                });
                return;
            }
            await perform("删除工作区", async () => {
                await bridge().workspace.remove({ id: target.id, moveToTrash: mode === "files" });
                if (current?.workspace?.id === target.id) {
                    setActive(null);
                    setRoute(WELCOME_ROUTE);
                }
                setDialogWorkspace(null);
                setOverlay(null);
                await refreshWorkspaces();
            });
        },
        [dialogWorkspace, perform, refreshWorkspaces],
    );

    const renameWorkspace = useCallback(
        async (id: string, name: string): Promise<void> => {
            await perform("重命名工作区", async () => {
                const updated = unwrapIpcResult(await bridge().workspace.rename({ id, name }));
                setActive((current) =>
                    current?.workspace?.id === id ? { ...current, name: updated.name, workspace: updated } : current,
                );
                setDialogWorkspace(null);
                setOverlay(null);
                await refreshWorkspaces();
            });
        },
        [perform, refreshWorkspaces],
    );

    const showWorkspaceInFolder = useCallback(async (workspace: WorkspaceSummary): Promise<void> => {
        try {
            unwrapIpcResult(await bridge().app.showItem({ path: workspace.path }));
        } catch (error) {
            setNotice(errorNotice("在文件管理器中显示失败", error, () => void showWorkspaceInFolder(workspace)));
        }
    }, []);

    const cycleTheme = useCallback((): void => {
        void updatePreferences({ theme: nextTheme(preferencesRef.current.theme) });
    }, [updatePreferences]);

    const toggleSidebar = useCallback((): void => {
        void updatePreferences({ sidebarCollapsed: !preferencesRef.current.sidebarCollapsed });
    }, [updatePreferences]);

    const toggleInspector = useCallback((): void => {
        void updatePreferences({ inspectorOpen: !preferencesRef.current.inspectorOpen });
    }, [updatePreferences]);

    const closeOverlay = useCallback((): void => {
        setDialogWorkspace(null);
        setDialogSession(null);
        setOverlay(null);
    }, []);

    const showMap = useCallback((): void => {
        const current = activeRef.current;
        if (!current) {
            setNotice({ tone: "info", title: "先打开一个工作区", detail: "总图属于工作区，打开后可在这里查看。" });
            return;
        }
        setRoute({ view: "workspace", tab: "map" });
    }, []);

    const handleMenuAction = useCallback(
        (action: AppMenuAction): void => {
            switch (action) {
                case "new":
                    if (activeRef.current) {
                        void newSession();
                    } else {
                        setOverlay("create");
                    }
                    break;
                case "open-workspace":
                    setOverlay("open");
                    break;
                case "command-palette":
                    setOverlay((current) => (current === "command" ? null : "command"));
                    break;
                case "show-chat":
                    if (activeRef.current) {
                        setRoute({ view: "workspace", tab: "chat" });
                    } else {
                        setNotice({ tone: "info", title: "先打开一个工作区", detail: "欢迎页可以新建或打开工作区。" });
                    }
                    break;
                case "show-map":
                    showMap();
                    break;
                case "toggle-sidebar":
                    toggleSidebar();
                    break;
                case "toggle-inspector":
                    toggleInspector();
                    break;
                case "toggle-theme":
                    cycleTheme();
                    break;
                case "settings":
                    setOverlay("settings");
                    break;
                case "help":
                    setOverlay("help");
                    break;
            }
        },
        [cycleTheme, newSession, showMap, toggleInspector, toggleSidebar],
    );

    useEffect(() => {
        if (!window.mindcode) {
            return;
        }
        return window.mindcode.app.onMenuAction(handleMenuAction);
    }, [handleMenuAction]);

    useEffect(() => {
        if (!window.mindcode) {
            return;
        }
        return window.mindcode.workspace.onEvent((event: WorkspaceEvent) => {
            if (event.type === "lock-lost") {
                if (activeRef.current && sameWorkspacePath(activeRef.current.path, event.path)) {
                    setActive((current) => (current ? { ...current, readOnly: true, lockLost: true } : current));
                }
                setNotice({
                    tone: "warning",
                    title: "工作区锁已被其他实例接管",
                    detail: "当前工作区已降级为只读，请关闭后重新打开，避免覆盖他人的修改。",
                });
                return;
            }
            if (event.type === "closed") {
                if (activeRef.current && sameWorkspacePath(activeRef.current.path, event.path)) {
                    setActive(null);
                    setRoute(WELCOME_ROUTE);
                }
            }
            void refreshWorkspaces().catch(() => undefined);
        });
    }, [refreshWorkspaces]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape" && overlayRef.current) {
                event.preventDefault();
                setDialogWorkspace(null);
                setOverlay(null);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    useEffect(() => {
        if (!permissionRequest) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                event.preventDefault();
                void respondPermission(permissionRequest.id, "deny", "用户按 Esc 拒绝了操作");
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [permissionRequest, respondPermission]);

    const commands = useMemo<ShellCommand[]>(() => {
        const hasWorkspace = Boolean(active);
        const findAliasTarget = (reference?: ModelReferenceView): ModelCatalogEntryView | undefined =>
            reference
                ? config?.models.entries.find(
                      (entry) => entry.providerId === reference.providerId && entry.modelId === reference.modelId,
                  )
                : undefined;
        const fastTarget = findAliasTarget(config?.models.aliases.fast);
        const smartTarget = findAliasTarget(config?.models.aliases.smart);
        const isActive = (target?: ModelCatalogEntryView): boolean =>
            Boolean(
                target &&
                    activeModel &&
                    activeModel.providerId === target.providerId &&
                    activeModel.modelId === target.modelId,
            );
        const userTurnCount = sessionView
            ? sessionView.messages.filter((message) => message.role === "user").length
            : 0;
        return [
            {
                id: "nav.welcome",
                group: "导航",
                title: "打开欢迎页",
                keywords: ["home", "welcome", "首页"],
                disabledReason: hasWorkspace ? "先关闭当前工作区" : undefined,
                run: () => setRoute(WELCOME_ROUTE),
            },
            {
                id: "nav.chat",
                group: "导航",
                title: "对话",
                hint: "Ctrl+1",
                keywords: ["chat", "会话"],
                disabledReason: hasWorkspace ? undefined : "先打开一个工作区",
                run: () => setRoute({ view: "workspace", tab: "chat" }),
            },
            {
                id: "nav.map",
                group: "导航",
                title: "总图",
                hint: "Ctrl+2",
                keywords: ["map", "画布", "设计"],
                disabledReason: hasWorkspace ? undefined : "先打开一个工作区",
                run: showMap,
            },
            {
                id: "workspace.create",
                group: "工作区",
                title: "新建工作区…",
                hint: "Ctrl+N",
                keywords: ["new", "design", "创建"],
                run: () => setOverlay("create"),
            },
            {
                id: "workspace.open",
                group: "工作区",
                title: "打开工作区…",
                hint: "Ctrl+O",
                keywords: ["open", "folder", "目录"],
                run: () => setOverlay("open"),
            },
            {
                id: "workspace.trust",
                group: "工作区",
                title: "信任当前工作区",
                keywords: ["trust", "agents", "脚本"],
                disabledReason: !active?.needsTrust ? "当前没有待确认的本地规则" : undefined,
                run: () => void trustWorkspace(),
            },
            {
                id: "workspace.revoke-trust",
                group: "工作区",
                title: "撤销工作区信任…",
                keywords: ["revoke", "trust"],
                disabledReason: !active?.trusted ? "当前工作区未记录信任" : undefined,
                run: () => setOverlay("revoke-trust"),
            },
            {
                id: "workspace.close",
                group: "工作区",
                title: "关闭当前工作区",
                keywords: ["close", "lock"],
                disabledReason: hasWorkspace ? undefined : "当前没有打开的工作区",
                run: () => void closeWorkspace(),
            },
            {
                id: "workspace.remove",
                group: "工作区",
                title: "删除当前工作区…",
                keywords: ["remove", "delete", "trash", "回收站"],
                disabledReason: hasWorkspace ? undefined : "当前没有打开的工作区",
                run: () => openRemoveDialog(),
            },
            {
                id: "session.new",
                group: "会话",
                title: "新建会话",
                hint: "Ctrl+N",
                keywords: ["session", "chat"],
                disabledReason: !hasWorkspace
                    ? "先打开一个工作区"
                    : !sessionView
                      ? "会话尚未就绪"
                      : active?.readOnly
                        ? "只读工作区不能新建会话"
                        : undefined,
                run: () => void newSession(),
            },
            {
                id: "session.rename",
                group: "会话",
                title: "重命名当前会话…",
                keywords: ["rename", "title", "标题"],
                disabledReason: !sessionView ? "会话尚未就绪" : undefined,
                run: () => openSessionRenameDialog(),
            },
            {
                id: "session.compact",
                group: "会话",
                title: "压缩上下文",
                keywords: ["compact", "summary", "摘要", "压缩"],
                disabledReason: !sessionView
                    ? "会话尚未就绪"
                    : userTurnCount < 3
                      ? "至少需要 3 轮对话"
                      : sessionView.readOnly
                        ? "只读会话不能压缩"
                        : undefined,
                run: () => void compactSession(),
            },
            {
                id: "session.export",
                group: "会话",
                title: "导出当前会话…",
                keywords: ["export", "markdown", "json", "导出"],
                disabledReason: !sessionView ? "会话尚未就绪" : undefined,
                run: () => openSessionExportDialog(),
            },
            {
                id: "session.remove",
                group: "会话",
                title: "删除当前会话…",
                keywords: ["delete", "trash", "回收目录", "删除"],
                disabledReason: !sessionView ? "会话尚未就绪" : undefined,
                run: () => openSessionRemoveDialog(),
            },
            {
                id: "model.fast",
                group: "模型",
                title: "使用 fast 别名",
                hint: fastTarget ? `${fastTarget.providerId} · ${fastTarget.displayName}` : undefined,
                keywords: ["model", "fast", "模型", "快速"],
                disabledReason: !fastTarget
                    ? "没有可用模型"
                    : isActive(fastTarget)
                      ? "当前已是 fast 指向的模型"
                      : undefined,
                run: () => {
                    if (fastTarget) {
                        selectModel(fastTarget.providerId, fastTarget.modelId);
                    }
                },
            },
            {
                id: "model.smart",
                group: "模型",
                title: "使用 smart 别名",
                hint: smartTarget ? `${smartTarget.providerId} · ${smartTarget.displayName}` : undefined,
                keywords: ["model", "smart", "模型", "默认"],
                disabledReason: !smartTarget
                    ? "没有可用模型"
                    : isActive(smartTarget)
                      ? "当前已是 smart 指向的模型"
                      : undefined,
                run: () => {
                    if (smartTarget) {
                        selectModel(smartTarget.providerId, smartTarget.modelId);
                    }
                },
            },
            {
                id: "history.undo",
                group: "历史",
                title: "撤销上一步文件修改",
                keywords: ["undo", "revert", "撤销"],
                disabledReason: !history?.canUndo ? "没有可撤销的修改" : undefined,
                run: () => void undoChange(),
            },
            {
                id: "history.redo",
                group: "历史",
                title: "重做上一步文件修改",
                keywords: ["redo", "重做"],
                disabledReason: !history?.canRedo ? "没有可重做的修改" : undefined,
                run: () => void redoChange(),
            },
            {
                id: "map.undo",
                group: "总图",
                title: "撤销总图修改",
                hint: "Ctrl+Z",
                keywords: ["undo", "map", "撤销", "总图"],
                disabledReason: hasWorkspace ? undefined : "先打开一个工作区",
                run: () => void mapUiActions.undo().catch(() => undefined),
            },
            {
                id: "map.redo",
                group: "总图",
                title: "重做总图修改",
                hint: "Ctrl+Shift+Z",
                keywords: ["redo", "map", "重做", "总图"],
                disabledReason: hasWorkspace ? undefined : "先打开一个工作区",
                run: () => void mapUiActions.redo().catch(() => undefined),
            },
            {
                id: "map.history",
                group: "总图",
                title: "查看历史版本",
                keywords: ["history", "revision", "历史", "恢复", "总图"],
                disabledReason: hasWorkspace ? undefined : "先打开一个工作区",
                run: () => void mapUiActions.openHistory(),
            },
            {
                id: "session.regenerate",
                group: "会话",
                title: "重新生成最后一条回复",
                hint: "Ctrl+Shift+R",
                keywords: ["regenerate", "retry", "重新生成", "重试"],
                disabledReason: !hasWorkspace
                    ? "先打开一个工作区"
                    : !sessionView
                      ? "会话尚未就绪"
                      : sessionView.readOnly
                        ? "只读工作区不能重新生成"
                        : sessionView.messages.at(-1)?.role !== "assistant"
                          ? "最后一条不是助手回复"
                          : undefined,
                run: () => void regenerateMessage(),
            },
            {
                id: "session.mode",
                group: "会话",
                title: sessionView?.meta.mode === "plan" ? "切换到 Build 模式" : "切换到 Plan 模式",
                keywords: ["plan", "build", "mode", "只读", "模式"],
                disabledReason: !sessionView
                    ? "会话尚未就绪"
                    : sessionView.readOnly
                      ? "只读工作区不能切换模式"
                      : undefined,
                run: () => void setSessionMode(sessionView?.meta.mode === "plan" ? "build" : "plan"),
            },
            {
                id: "view.sidebar",
                group: "界面",
                title: preferences.sidebarCollapsed ? "展开左侧栏" : "收起左侧栏",
                hint: "Ctrl+B",
                keywords: ["sidebar", "layout"],
                run: toggleSidebar,
            },
            {
                id: "view.inspector",
                group: "界面",
                title: preferences.inspectorOpen ? "隐藏右侧栏" : "显示右侧栏",
                hint: "Ctrl+Shift+I",
                keywords: ["inspector", "context", "layout"],
                run: toggleInspector,
            },
            {
                id: "app.theme",
                group: "外观",
                title: `切换主题（当前：${themeLabel(preferences.theme)}）`,
                keywords: ["theme", "dark", "light", "主题"],
                run: cycleTheme,
            },
            {
                id: "app.settings",
                group: "应用",
                title: "打开设置",
                hint: "Ctrl+,",
                keywords: ["settings", "preferences"],
                run: () => setOverlay("settings"),
            },
            {
                id: "app.help",
                group: "应用",
                title: "快捷键与帮助",
                hint: "F1",
                keywords: ["help", "shortcuts", "快捷键"],
                run: () => setOverlay("help"),
            },
        ];
    }, [
        active,
        activeModel,
        closeWorkspace,
        compactSession,
        config,
        cycleTheme,
        history,
        openRemoveDialog,
        openSessionExportDialog,
        openSessionRemoveDialog,
        openSessionRenameDialog,
        preferences.inspectorOpen,
        preferences.sidebarCollapsed,
        preferences.theme,
        redoChange,
        regenerateMessage,
        selectModel,
        sessionView,
        setSessionMode,
        newSession,
        showMap,
        toggleInspector,
        toggleSidebar,
        trustWorkspace,
        undoChange,
    ]);

    const liveTurn = sessionView ? (liveTurns[sessionView.meta.id] ?? null) : null;

    return {
        info,
        preferences,
        config,
        sessionModel,
        activeModel,
        providerTest,
        workspaces,
        active,
        seed,
        dialogWorkspace,
        dialogSession,
        sessionExportFormat,
        route,
        overlay,
        pending,
        notice,
        bootError,
        ready,
        online,
        commands,
        sessions,
        sessionView,
        sessionLoading,
        liveTurn,
        chatError,
        permissionRequest,
        history,
        setRoute,
        setOverlay,
        closeOverlay,
        clearNotice: () => setNotice(null),
        pickDirectory,
        pickFile,
        searchFiles,
        searchNodes,
        describeFiles,
        updatePreferences,
        testProvider,
        saveConfig,
        selectModel,
        selectSession,
        newSession,
        renameSession,
        removeSession,
        compactSession,
        exportSession,
        openSessionRenameDialog,
        openSessionRemoveDialog,
        openSessionExportDialog,
        sendMessage,
        regenerateMessage,
        stopGeneration,
        clearChatError,
        respondPermission,
        setSessionMode,
        undoChange,
        redoChange,
        refreshHistory,
        exportDiagnostics,
        showDataDir,
        openWorkspace,
        openExample,
        createWorkspace,
        closeWorkspace,
        trustWorkspace,
        revokeTrust,
        removeWorkspace,
        renameWorkspace,
        openRemoveDialog,
        openRenameDialog,
        showWorkspaceInFolder,
        cycleTheme,
        toggleSidebar,
        toggleInspector,
        refreshWorkspaces,
    };
}

export type ShellController = ReturnType<typeof useShell>;

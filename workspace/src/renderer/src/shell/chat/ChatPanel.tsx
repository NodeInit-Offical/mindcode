import {
    ArrowDown,
    AtSign,
    CircleAlert,
    FileText,
    Folder,
    Hash,
    Image as ImageIcon,
    LayoutGrid,
    MessageSquare,
    Minimize2,
    Paperclip,
    RotateCw,
    Send,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
    ClipboardEvent as ReactClipboardEvent,
    DragEvent as ReactDragEvent,
    KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type {
    ChatReferenceView,
    SessionCompactionView,
    SessionMessageView,
    SessionToolView,
    SessionUsageView,
    WorkspaceDetail,
    WorkspaceFileEntryView,
    WorkspaceNodeEntryView,
} from "../../../../shared/ipc";
import { mapUiActions } from "../../map/map-ui-store";
import type { ShellController } from "../use-shell";
import { Markdown } from "./Markdown";
import { ToolCard } from "./ToolCard";

interface ChatPanelProps {
    shell: ShellController;
    active: WorkspaceDetail;
}

const EMPTY_USAGE: SessionUsageView = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
};

const NODE_TYPE_LABELS: Record<string, string> = {
    project: "项目",
    functionModel: "功能模型",
    functionGroup: "功能分组",
    functionModule: "功能模块",
    ui: "界面",
    entryModel: "入口模型",
    entry: "入口",
    dbModel: "数据模型",
    database: "数据库",
    table: "数据表",
    column: "字段",
    index: "索引",
};

const LONG_PASTE_THRESHOLD = 8_000;
const REFERENCE_LIMIT = 20;

interface FilePickerState {
    kind: "file";
    /** 触发符 `@` 在输入框中的位置。 */
    start: number;
    /** 当前查询串在输入框中的结束位置（不含）。 */
    end: number;
}

interface NodePickerState {
    kind: "node";
    /** 触发符 `#` 在输入框中的位置。 */
    start: number;
    /** 当前查询串在输入框中的结束位置（不含）。 */
    end: number;
}

type PickerState = FilePickerState | NodePickerState;

interface SessionDraft {
    text: string;
    references: ChatReferenceView[];
}

function formatTokens(value: number): string {
    if (value >= 1_000_000) {
        return `${(value / 1_000_000).toFixed(1)}M`;
    }
    if (value >= 1_000) {
        return `${(value / 1_000).toFixed(1)}k`;
    }
    return String(value);
}

function usageLabel(usage: SessionUsageView): string | null {
    if (usage.requests === 0) {
        return null;
    }
    const parts = [
        `${usage.requests} 次`,
        `${formatTokens(usage.inputTokens)} in`,
        `${formatTokens(usage.outputTokens)} out`,
    ];
    if (usage.costUsd !== undefined) {
        parts.push(`$${usage.costUsd.toFixed(4)}`);
    }
    return parts.join(" · ");
}

function messageTime(at: string): string {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

function messageTools(message: SessionMessageView, all: SessionToolView[]): SessionToolView[] {
    if (!message.toolCalls?.length) {
        return [];
    }
    return message.toolCalls.map((call) => {
        const known = all.find((tool) => tool.id === call.id);
        return (
            known ?? {
                id: call.id,
                name: call.name,
                ...(call.input !== undefined ? { input: call.input } : {}),
            }
        );
    });
}

function formatSize(value: number | null): string {
    if (value === null) {
        return "";
    }
    if (value >= 1024 * 1024) {
        return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    }
    if (value >= 1024) {
        return `${(value / 1024).toFixed(1)} KB`;
    }
    return `${value} B`;
}

function formatShortDate(value: string | null): string {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    return date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

function nodeTypeLabel(type: string | undefined): string {
    return type ? (NODE_TYPE_LABELS[type] ?? type) : "节点";
}

function ReferenceIcon({ reference }: { reference: ChatReferenceView }) {
    if (reference.kind === "node") {
        return <Hash size={11} aria-hidden="true" />;
    }
    if (reference.kind === "image") {
        return <ImageIcon size={11} aria-hidden="true" />;
    }
    return <FileText size={11} aria-hidden="true" />;
}

function referenceTitle(reference: ChatReferenceView): string {
    const parts = [
        reference.detail ?? reference.id,
        reference.kind === "node" ? nodeTypeLabel(reference.nodeType) : "",
        reference.note ?? "",
    ].filter(Boolean);
    return parts.join(" · ");
}

function ReferenceChip({
    reference,
    onRemove,
    onOpen,
}: {
    reference: ChatReferenceView;
    onRemove?: () => void;
    onOpen?: () => void;
}) {
    const label = <span className="mc-ref-chip__label">{reference.label}</span>;
    return (
        <span
            className={`mc-ref-chip mc-ref-chip--${reference.kind}`}
            data-testid="chat-reference-chip"
            title={referenceTitle(reference)}
        >
            <ReferenceIcon reference={reference} />
            {onOpen && reference.kind === "node" ? (
                <button
                    type="button"
                    className="mc-ref-chip__open"
                    aria-label={`在总图中定位 ${reference.label}`}
                    data-testid="chat-reference-open"
                    onClick={onOpen}
                >
                    {label}
                </button>
            ) : (
                label
            )}
            {reference.kind === "node" ? (
                <span className="mc-ref-chip__kind">{nodeTypeLabel(reference.nodeType)}</span>
            ) : null}
            {onRemove ? (
                <button
                    type="button"
                    className="mc-ref-chip__remove"
                    aria-label={`移除引用 ${reference.label}`}
                    onClick={onRemove}
                >
                    <X size={10} aria-hidden="true" />
                </button>
            ) : null}
        </span>
    );
}

function CompactionCard({ compaction }: { compaction: SessionCompactionView }) {
    return (
        <section className="mc-compaction" data-testid="chat-compaction">
            <div className="mc-compaction__head">
                <Minimize2 size={14} aria-hidden="true" />
                <div className="mc-compaction__titles">
                    <strong>上下文已压缩</strong>
                    <span>{compaction.compactedMessages} 条较早消息已折叠为摘要 · 最近两轮保留原文</span>
                </div>
                <time className="mc-compaction__time" dateTime={compaction.at}>
                    {formatShortDate(compaction.at)}
                </time>
            </div>
            <details className="mc-compaction__details">
                <summary>查看摘要</summary>
                <div className="mc-compaction__body">
                    <Markdown text={compaction.summary} />
                </div>
            </details>
        </section>
    );
}

function UserMessage({
    text,
    at,
    references,
    optimistic = false,
    onOpenReference,
}: {
    text: string;
    at: string;
    references?: ChatReferenceView[];
    optimistic?: boolean;
    onOpenReference?: (nodeId: string) => void;
}) {
    return (
        <article className={`mc-msg mc-msg--user${optimistic ? " is-pending" : ""}`} data-testid="chat-message-user">
            {references && references.length > 0 ? (
                <div className="mc-msg__refs">
                    {references.map((reference) => (
                        <ReferenceChip
                            key={`${reference.kind}:${reference.id}`}
                            reference={reference}
                            onOpen={onOpenReference ? () => onOpenReference(reference.id) : undefined}
                        />
                    ))}
                </div>
            ) : null}
            <div className="mc-msg__bubble">{text}</div>
            <span className="mc-msg__meta">{optimistic ? "发送中…" : messageTime(at)}</span>
        </article>
    );
}

function Typing() {
    return (
        <span className="mc-typing" aria-label="等待模型输出">
            <span />
            <span />
            <span />
        </span>
    );
}

function AssistantMessage({
    text,
    tools,
    at,
    streaming = false,
    partial = false,
    reasoning = "",
    status,
    onFocusNode,
    onRegenerate,
}: {
    text: string;
    tools: SessionToolView[];
    at: string;
    streaming?: boolean;
    partial?: boolean;
    reasoning?: string;
    status?: "connecting" | "streaming" | "stopping";
    onFocusNode?: (nodeId: string) => void;
    onRegenerate?: () => void;
}) {
    const meta = streaming
        ? status === "stopping"
            ? "正在停止…"
            : "正在生成…"
        : partial
          ? "已停止 · 保留已生成内容"
          : messageTime(at);

    return (
        <article className="mc-msg mc-msg--assistant" data-testid="chat-message-assistant">
            <span className="mc-msg__avatar" aria-hidden="true">
                <Sparkles size={14} />
            </span>
            <div className="mc-msg__content">
                {reasoning ? (
                    <details className="mc-msg__reasoning">
                        <summary>查看思考过程</summary>
                        <pre>{reasoning}</pre>
                    </details>
                ) : null}
                {text ? (
                    <Markdown text={text} streaming={streaming} />
                ) : streaming ? (
                    <Typing />
                ) : tools.length === 0 ? (
                    <p className="mc-msg__empty">模型没有返回文本内容。</p>
                ) : null}
                {tools.length > 0 ? (
                    <div className="mc-msg__tools">
                        {tools.map((tool) => (
                            <ToolCard key={tool.id} tool={tool} onFocusNode={onFocusNode} />
                        ))}
                    </div>
                ) : null}
                {onRegenerate ? (
                    <div className="mc-msg__actions">
                        <button
                            type="button"
                            className="mc-button mc-button--ghost mc-button--small"
                            onClick={onRegenerate}
                            data-testid="chat-regenerate"
                        >
                            <RotateCw size={12} aria-hidden="true" />
                            重新生成
                        </button>
                    </div>
                ) : null}
                {meta ? <span className="mc-msg__meta">{meta}</span> : null}
            </div>
        </article>
    );
}

function ChatErrorBanner({
    error,
    onClose,
    onOpenSettings,
    onCompact,
}: {
    error: NonNullable<ShellController["chatError"]>;
    onClose: () => void;
    onOpenSettings: () => void;
    onCompact: () => void;
}) {
    const needsSettings = ["E_AUTH", "E_CONFIG", "E_NETWORK", "E_USAGE"].includes(error.code);
    const needsCompact = error.code === "E_CONTEXT";
    return (
        <div className="mc-chat__error" role="alert" data-testid="chat-error">
            <CircleAlert size={16} aria-hidden="true" />
            <div className="mc-chat__error-body">
                <strong>
                    生成失败 <code>{error.code}</code>
                </strong>
                <span>{error.message}</span>
                {error.retryable ? <span className="mc-chat__error-hint">这是可重试错误，可直接再次发送。</span> : null}
                {needsSettings ? (
                    <button
                        type="button"
                        className="mc-chat__error-action"
                        onClick={() => {
                            onClose();
                            onOpenSettings();
                        }}
                    >
                        打开设置检查模型配置
                    </button>
                ) : null}
                {needsCompact ? (
                    <button
                        type="button"
                        className="mc-chat__error-action"
                        onClick={() => {
                            onClose();
                            onCompact();
                        }}
                    >
                        压缩上下文后重试
                    </button>
                ) : null}
            </div>
            <button
                type="button"
                className="mc-icon-button mc-icon-button--small"
                aria-label="关闭错误提示"
                onClick={onClose}
            >
                <X size={14} aria-hidden="true" />
            </button>
        </div>
    );
}

function EmptyState({ disabledReason }: { disabledReason: string | null }) {
    return (
        <div className="mc-chat__intro mc-chat__empty" data-testid="chat-empty">
            <span className="mc-chat__spark" aria-hidden="true">
                <Sparkles size={24} />
            </span>
            <h2>对话还没有开始</h2>
            <p>{disabledReason ?? "描述要设计的系统，MindCode 会先梳理功能、入口与库表草案，再按确认结果写入总图。"}</p>
            <ul className="mc-chat__features">
                <li>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>
                        <strong>需求转结构</strong>
                        把描述整理成功能树与入口清单
                    </span>
                </li>
                <li>
                    <LayoutGrid size={15} aria-hidden="true" />
                    <span>
                        <strong>补丁先审阅</strong>
                        总图变更逐项勾选后应用
                    </span>
                </li>
                <li>
                    <MessageSquare size={15} aria-hidden="true" />
                    <span>
                        <strong>会话可恢复</strong>
                        消息、工具卡片与用量随工作区保存
                    </span>
                </li>
            </ul>
        </div>
    );
}

/**
 * 对话工作台（T2-05/T2-06）：消息列表、流式合并、Markdown、工具卡片、
 * 停止生成与自动跟随；输入区支持多行、`@` 文件、`#` 节点、拖入、引用 chip 与草稿。
 */
export function ChatPanel({ shell, active }: ChatPanelProps) {
    const {
        activeModel,
        chatError,
        clearChatError,
        compactSession,
        describeFiles,
        liveTurn,
        overlay,
        pickFile,
        regenerateMessage,
        searchFiles,
        searchNodes,
        seed,
        sendMessage,
        sessionLoading,
        sessionView,
        setOverlay,
    } = shell;
    const stopGeneration = shell.stopGeneration;
    const [draft, setDraft] = useState("");
    const [references, setReferences] = useState<ChatReferenceView[]>([]);
    const [submitting, setSubmitting] = useState(false);
    const [following, setFollowing] = useState(true);
    const [picker, setPicker] = useState<PickerState | null>(null);
    const [pickerQuery, setPickerQuery] = useState("");
    const [pickerResults, setPickerResults] = useState<Array<WorkspaceFileEntryView | WorkspaceNodeEntryView>>([]);
    const [pickerActive, setPickerActive] = useState(0);
    const [pickerLoading, setPickerLoading] = useState(false);
    const [pickerError, setPickerError] = useState<string | null>(null);
    const [longPaste, setLongPaste] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [referenceError, setReferenceError] = useState<string | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const composerRef = useRef<HTMLTextAreaElement>(null);
    const pickerInputRef = useRef<HTMLInputElement>(null);
    const previousPickerRef = useRef<PickerState | null>(null);
    const followingRef = useRef(true);
    const composingRef = useRef(false);
    const pickerRef = useRef<PickerState | null>(null);
    const sessionDraftsRef = useRef<Record<string, SessionDraft>>({});
    const previousSessionIdRef = useRef<string | null>(null);
    const draftStateRef = useRef<SessionDraft>({ text: "", references: [] });
    const inputHistoryRef = useRef<string[]>([]);
    const historyCursorRef = useRef(-1);
    const historyDraftRef = useRef("");

    draftStateRef.current = { text: draft, references };
    pickerRef.current = picker;

    const messages = sessionView?.messages ?? [];
    const tools = sessionView?.tools ?? [];
    const usage = sessionView?.usage ?? EMPTY_USAGE;
    const usageText = usageLabel(usage);
    const busy = Boolean(liveTurn);
    const latestCompaction = sessionView?.compactions.at(-1) ?? null;
    const userTurnCount = messages.filter((message) => message.role === "user").length;
    const canCompact = Boolean(sessionView) && !sessionView?.readOnly && userTurnCount >= 3 && !busy;
    const lastMessage = messages.at(-1);
    const canRegenerate =
        Boolean(sessionView) &&
        Boolean(activeModel) &&
        !sessionView?.readOnly &&
        !busy &&
        !submitting &&
        lastMessage?.role === "assistant";
    // 重新生成期间先隐藏旧回复，失败后 liveTurn 清空会自然恢复展示。
    const displayedMessages =
        liveTurn?.replacesSeq !== undefined
            ? messages.filter((message) => message.seq !== liveTurn.replacesSeq)
            : messages;

    const blockedReason = !activeModel
        ? "请先在设置中配置模型，再开始对话。"
        : !sessionView
          ? sessionLoading
              ? "正在准备会话…"
              : "当前工作区不可写，无法创建会话。"
          : sessionView.readOnly
            ? "工作区为只读或尚未确认信任，不能发送消息。"
            : null;

    const canSend =
        Boolean(sessionView) &&
        Boolean(activeModel) &&
        !sessionView?.readOnly &&
        !busy &&
        !submitting &&
        draft.trim().length > 0;
    const composerDisabled = !sessionView || !activeModel || sessionView.readOnly;
    const title = sessionView?.meta.title ?? (sessionLoading ? "正在准备会话…" : "会话不可用");

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) {
                return;
            }
            if (event.key.toLowerCase() !== "r" || event.isComposing) {
                return;
            }
            if (!canRegenerate) {
                return;
            }
            event.preventDefault();
            void regenerateMessage();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [canRegenerate, regenerateMessage]);

    const scrollToBottom = useCallback((): void => {
        const element = scrollRef.current;
        if (!element) {
            return;
        }
        element.scrollTop = element.scrollHeight;
    }, []);

    const openMapNode = useCallback(
        (nodeId: string): void => {
            shell.setRoute({ view: "workspace", tab: "map" });
            mapUiActions.requestMapNavigation(nodeId, active.path);
        },
        [active.path, shell],
    );

    const jumpToLatest = useCallback((): void => {
        followingRef.current = true;
        setFollowing(true);
        scrollToBottom();
    }, [scrollToBottom]);

    // 切换会话时保存当前草稿并恢复目标会话草稿，避免切走后丢失输入。
    useEffect(() => {
        const previousId = previousSessionIdRef.current;
        if (previousId) {
            sessionDraftsRef.current[previousId] = draftStateRef.current;
        }
        const nextId = sessionView?.meta.id ?? null;
        previousSessionIdRef.current = nextId;
        const restored = nextId ? sessionDraftsRef.current[nextId] : undefined;
        setDraft(restored?.text ?? "");
        setReferences(restored?.references ?? []);
        setPicker(null);
        setPickerError(null);
        setLongPaste(false);
        setReferenceError(null);
        followingRef.current = true;
        setFollowing(true);
        scrollToBottom();
    }, [sessionView?.meta.id, scrollToBottom]);

    // 用户停在底部时自动跟随；滚上去后暂停，只显示“回到最新”。
    const contentKey = `${sessionView?.meta.id ?? ""}:${messages.length}:${liveTurn?.text.length ?? 0}:${
        liveTurn?.tools.length ?? 0
    }:${liveTurn?.userText.length ?? 0}`;
    // biome-ignore lint/correctness/useExhaustiveDependencies: contentKey 汇总消息与流式长度，作为滚动触发信号
    useEffect(() => {
        if (!followingRef.current) {
            return;
        }
        scrollToBottom();
    }, [contentKey, scrollToBottom]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: 草稿变化后按内容高度自适应输入框
    useEffect(() => {
        const element = composerRef.current;
        if (!element) {
            return;
        }
        element.style.height = "auto";
        element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
    }, [draft]);

    const handleScroll = useCallback((): void => {
        const element = scrollRef.current;
        if (!element) {
            return;
        }
        const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
        const next = distance <= 64;
        if (next !== followingRef.current) {
            followingRef.current = next;
            setFollowing(next);
        }
    }, []);

    const addReference = useCallback((reference: ChatReferenceView): void => {
        setReferences((current) => {
            if (current.some((item) => item.kind === reference.kind && item.id === reference.id)) {
                return current;
            }
            if (current.length >= REFERENCE_LIMIT) {
                setReferenceError(`单条消息最多引用 ${REFERENCE_LIMIT} 项。`);
                return current;
            }
            setReferenceError(null);
            return [...current, reference];
        });
    }, []);

    const removeReference = useCallback((reference: ChatReferenceView): void => {
        setReferences((current) => current.filter((item) => item.kind !== reference.kind || item.id !== reference.id));
    }, []);

    const detectTrigger = useCallback((value: string, caret: number): PickerState | null => {
        const before = value.slice(0, caret);
        const match = /([@#])([^\s@#]{0,120})$/.exec(before);
        if (!match || match.index === undefined) {
            return null;
        }
        return {
            kind: match[1] === "@" ? "file" : "node",
            start: match.index,
            end: caret,
        };
    }, []);

    // 弹层从关闭变为打开时，把焦点交给弹层内的搜索框；用户可以直接输入过滤。
    useEffect(() => {
        const wasOpen = previousPickerRef.current !== null;
        previousPickerRef.current = picker;
        if (!picker || wasOpen) {
            return;
        }
        const frame = window.requestAnimationFrame(() => {
            const input = pickerInputRef.current;
            if (!input) {
                return;
            }
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        });
        return () => window.cancelAnimationFrame(frame);
    }, [picker]);

    useEffect(() => {
        if (!picker) {
            return;
        }
        let cancelled = false;
        setPickerLoading(true);
        setPickerError(null);
        const timer = setTimeout(
            () => {
                const load = picker.kind === "file" ? searchFiles(pickerQuery) : searchNodes(pickerQuery);
                void load
                    .then((results) => {
                        if (cancelled) {
                            return;
                        }
                        setPickerResults(results.slice(0, 12));
                        setPickerActive(0);
                    })
                    .catch((error: unknown) => {
                        if (cancelled) {
                            return;
                        }
                        setPickerResults([]);
                        setPickerError(error instanceof Error ? error.message : "引用搜索失败。");
                    })
                    .finally(() => {
                        if (!cancelled) {
                            setPickerLoading(false);
                        }
                    });
            },
            pickerQuery.length > 0 ? 120 : 0,
        );
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [picker, pickerQuery, searchFiles, searchNodes]);

    const closePicker = useCallback((): void => {
        const current = pickerRef.current;
        setPicker(null);
        setPickerQuery("");
        setPickerResults([]);
        setPickerError(null);
        if (!current) {
            return;
        }
        requestAnimationFrame(() => {
            const textarea = composerRef.current;
            if (!textarea) {
                return;
            }
            textarea.focus();
            const caret = Math.max(0, Math.min(current.end, textarea.value.length));
            textarea.setSelectionRange(caret, caret);
        });
    }, []);

    const updatePickerQuery = useCallback((value: string): void => {
        const current = pickerRef.current;
        if (!current) {
            return;
        }
        setDraft((text) => `${text.slice(0, current.start + 1)}${value}${text.slice(current.end)}`);
        setPicker({ ...current, end: current.start + 1 + value.length });
        setPickerQuery(value);
        setPickerActive(0);
    }, []);

    const selectPickerResult = useCallback(
        (index: number): void => {
            const current = pickerRef.current;
            const result = pickerResults[index];
            if (!current || !result) {
                return;
            }
            const before = draft.slice(0, current.start);
            const after = draft.slice(current.end);
            setDraft(`${before}${after}`);
            setPicker(null);
            setPickerQuery("");
            setPickerResults([]);
            if (current.kind === "file") {
                const file = result as WorkspaceFileEntryView;
                addReference({
                    kind: "file",
                    id: file.path,
                    label: file.name,
                    detail: file.path,
                    ...(file.size !== null ? { size: file.size } : {}),
                    ...(file.modifiedAt ? { modifiedAt: file.modifiedAt } : {}),
                });
            } else {
                const node = result as WorkspaceNodeEntryView;
                addReference({
                    kind: "node",
                    id: node.id,
                    label: node.name,
                    detail: node.path,
                    nodeType: node.type,
                    ...(node.code ? { code: node.code } : {}),
                });
            }
            requestAnimationFrame(() => {
                const textarea = composerRef.current;
                if (textarea) {
                    textarea.focus();
                    textarea.setSelectionRange(before.length, before.length);
                }
            });
        },
        [addReference, draft, pickerResults],
    );

    const handlePickerNavigation = useCallback(
        (event: ReactKeyboardEvent<HTMLElement>): boolean => {
            if (!pickerRef.current) {
                return false;
            }
            if (event.key === "ArrowDown") {
                event.preventDefault();
                setPickerActive((current) => (pickerResults.length === 0 ? 0 : (current + 1) % pickerResults.length));
                return true;
            }
            if (event.key === "ArrowUp") {
                event.preventDefault();
                setPickerActive((current) =>
                    pickerResults.length === 0 ? 0 : (current - 1 + pickerResults.length) % pickerResults.length,
                );
                return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                selectPickerResult(pickerActive);
                return true;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                closePicker();
                return true;
            }
            return false;
        },
        [closePicker, pickerActive, pickerResults.length, selectPickerResult],
    );

    const openPicker = useCallback(
        (kind: PickerState["kind"]): void => {
            const textarea = composerRef.current;
            const caret = textarea?.selectionStart ?? draft.length;
            const symbol = kind === "file" ? "@" : "#";
            const next = `${draft.slice(0, caret)}${symbol}${draft.slice(caret)}`;
            setDraft(next);
            setPicker({ kind, start: caret, end: caret + 1 });
            setPickerQuery("");
            setPickerResults([]);
            setPickerError(null);
            requestAnimationFrame(() => {
                const input = pickerInputRef.current;
                if (input) {
                    input.focus();
                    input.setSelectionRange(input.value.length, input.value.length);
                }
            });
        },
        [draft],
    );

    const handleChange = useCallback(
        (value: string, caret: number): void => {
            setDraft(value);
            if (value.length <= LONG_PASTE_THRESHOLD) {
                setLongPaste(false);
            }
            if (composingRef.current) {
                return;
            }
            const trigger = detectTrigger(value, caret);
            if (!trigger) {
                setPicker(null);
                return;
            }
            setPicker(trigger);
            setPickerQuery(value.slice(trigger.start + 1, caret));
            setPickerActive(0);
        },
        [detectTrigger],
    );

    const attachImages = useCallback(async (): Promise<void> => {
        const path = await pickFile({
            title: "添加图片附件",
            filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"] }],
        });
        if (!path) {
            return;
        }
        try {
            const entries = await describeFiles([path]);
            for (const entry of entries) {
                if (entry.kind !== "file") {
                    continue;
                }
                addReference({
                    kind: "image",
                    id: entry.path,
                    label: entry.name,
                    detail: entry.path,
                    ...(entry.size !== null ? { size: entry.size } : {}),
                    ...(entry.modifiedAt ? { modifiedAt: entry.modifiedAt } : {}),
                });
            }
        } catch (error) {
            setReferenceError(error instanceof Error ? error.message : "读取附件失败。");
        }
    }, [addReference, describeFiles, pickFile]);

    const handleDrop = useCallback(
        async (event: ReactDragEvent<HTMLDivElement>): Promise<void> => {
            event.preventDefault();
            setDragging(false);
            if (composerDisabled) {
                return;
            }
            const nodePayload = event.dataTransfer.getData("application/x-mindcode-node");
            if (nodePayload) {
                try {
                    const node = JSON.parse(nodePayload) as Partial<WorkspaceNodeEntryView> & { id?: string };
                    if (typeof node.id === "string" && node.id) {
                        addReference({
                            kind: "node",
                            id: node.id,
                            label: typeof node.name === "string" && node.name ? node.name : node.id,
                            ...(typeof node.path === "string" ? { detail: node.path } : {}),
                            ...(typeof node.type === "string" ? { nodeType: node.type } : {}),
                            ...(typeof node.code === "string" && node.code ? { code: node.code } : {}),
                        });
                        return;
                    }
                } catch {
                    // 非法拖拽数据继续尝试文件分支。
                }
            }

            const files = Array.from(event.dataTransfer.files ?? []);
            if (files.length === 0) {
                return;
            }
            const paths: string[] = [];
            for (const file of files.slice(0, REFERENCE_LIMIT)) {
                let path = "";
                try {
                    path = window.mindcode?.app.getPathForFile(file) ?? "";
                } catch {
                    path = "";
                }
                if (!path) {
                    const legacy = file as File & { path?: string };
                    path = legacy.path ?? "";
                }
                if (path) {
                    paths.push(path);
                }
            }
            if (paths.length === 0) {
                setReferenceError("无法读取拖入文件的路径，请改用附件按钮或 @ 选择工作区文件。");
                return;
            }
            try {
                const entries = await describeFiles(paths);
                for (const entry of entries) {
                    const image =
                        entry.kind === "file" && /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(entry.name);
                    addReference({
                        kind: image ? "image" : "file",
                        id: entry.path,
                        label: entry.name,
                        detail: entry.path,
                        ...(entry.size !== null ? { size: entry.size } : {}),
                        ...(entry.modifiedAt ? { modifiedAt: entry.modifiedAt } : {}),
                    });
                }
            } catch (error) {
                setReferenceError(error instanceof Error ? error.message : "拖入文件不在当前工作区内。");
            }
        },
        [addReference, composerDisabled, describeFiles],
    );

    const submit = useCallback(async (): Promise<void> => {
        if (!canSend) {
            return;
        }
        const text = draft;
        const selected = references.slice();
        setSubmitting(true);
        followingRef.current = true;
        setFollowing(true);
        try {
            const sent = await sendMessage(text, selected);
            if (sent) {
                if (text.trim().length > 0) {
                    inputHistoryRef.current = [...inputHistoryRef.current.slice(-49), text];
                    historyCursorRef.current = -1;
                }
                setDraft((current) => (current === text ? "" : current));
                setReferences((current) => (current === selected ? [] : current));
                setLongPaste(false);
                setReferenceError(null);
            } else {
                setDraft((current) => (current.length > 0 ? current : text));
                setReferences((current) => (current.length > 0 ? current : selected));
            }
        } finally {
            setSubmitting(false);
        }
    }, [canSend, draft, references, sendMessage]);

    const handleKeyDown = useCallback(
        (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
            if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) {
                return;
            }
            const activePicker = pickerRef.current;
            if (!activePicker && event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                event.preventDefault();
                const history = inputHistoryRef.current;
                if (history.length === 0) {
                    return;
                }
                if (historyCursorRef.current === -1) {
                    historyDraftRef.current = draft;
                }
                historyCursorRef.current =
                    event.key === "ArrowUp"
                        ? Math.min(history.length - 1, historyCursorRef.current + 1)
                        : Math.max(-1, historyCursorRef.current - 1);
                const cursor = historyCursorRef.current;
                setDraft(cursor === -1 ? historyDraftRef.current : (history[history.length - 1 - cursor] ?? ""));
                return;
            }
            if (activePicker && handlePickerNavigation(event)) {
                return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submit();
            }
        },
        [draft, handlePickerNavigation, submit],
    );

    const handlePickerKeyDown = useCallback(
        (event: ReactKeyboardEvent<HTMLInputElement>): void => {
            if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) {
                return;
            }
            handlePickerNavigation(event);
        },
        [handlePickerNavigation],
    );

    const handlePaste = useCallback((event: ReactClipboardEvent<HTMLTextAreaElement>): void => {
        const text = event.clipboardData.getData("text");
        if (text.length > LONG_PASTE_THRESHOLD) {
            setLongPaste(true);
        }
    }, []);

    const streaming = Boolean(liveTurn);
    useEffect(() => {
        if (!streaming) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape" || event.defaultPrevented || overlay || pickerRef.current) {
                return;
            }
            event.preventDefault();
            void stopGeneration();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [overlay, stopGeneration, streaming]);

    // 全局输入快捷键：Ctrl/Cmd+L 聚焦输入框；Ctrl/Cmd+Shift+O 展开最近工具卡片。
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.defaultPrevented || overlay) {
                return;
            }
            const key = event.key.toLowerCase();
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === "l") {
                event.preventDefault();
                composerRef.current?.focus();
                return;
            }
            if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === "o") {
                const cards = document.querySelectorAll<HTMLElement>('[data-testid="tool-card"]');
                const last = cards[cards.length - 1];
                if (!last) {
                    return;
                }
                event.preventDefault();
                const head = last.querySelector<HTMLElement>(".mc-tool__head");
                if (head && head.getAttribute("aria-expanded") !== "true") {
                    head.click();
                }
                last.scrollIntoView?.({ block: "nearest" });
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [overlay]);

    const hint = liveTurn
        ? liveTurn.status === "stopping"
            ? "正在停止…"
            : "正在生成 · Esc 停止"
        : (blockedReason ?? "Enter 发送 · Shift+Enter 换行 · @ 文件 · # 节点");

    return (
        <div className="mc-chat" data-testid="chat-panel">
            <div className="mc-chat__bar">
                <div className="mc-chat__bar-main">
                    <span className="mc-chat__title" title={title}>
                        {title}
                    </span>
                    {sessionView ? (
                        <button
                            type="button"
                            className={`mc-mode-toggle${sessionView.meta.mode === "plan" ? " is-plan" : ""}`}
                            disabled={sessionView.readOnly}
                            title={
                                sessionView.meta.mode === "plan"
                                    ? "Plan 模式只读；点击切换到 Build"
                                    : "Build 模式可写；点击切换到 Plan"
                            }
                            onClick={() =>
                                void shell.setSessionMode(sessionView.meta.mode === "plan" ? "build" : "plan")
                            }
                            data-testid="chat-mode-toggle"
                        >
                            {sessionView.meta.mode === "plan" ? "Plan · 只读" : "Build · 可写"}
                        </button>
                    ) : null}
                    {sessionView?.readOnly ? <span className="mc-badge mc-badge--muted">只读</span> : null}
                    {sessionLoading ? <span className="mc-chat__syncing">同步中…</span> : null}
                </div>
                <div className="mc-chat__bar-meta">
                    {sessionView ? (
                        <button
                            type="button"
                            className="mc-chat__action"
                            disabled={!canCompact}
                            title={
                                userTurnCount < 3
                                    ? "至少需要 3 轮对话才能压缩"
                                    : sessionView.readOnly
                                      ? "只读会话不能压缩"
                                      : busy
                                        ? "生成完成后可压缩"
                                        : "用摘要替代较早消息，保留决策与待办"
                            }
                            onClick={() => void compactSession()}
                        >
                            <Minimize2 size={12} aria-hidden="true" />
                            压缩
                        </button>
                    ) : null}
                    {activeModel ? (
                        <span className="mc-chat__model" title={`${activeModel.providerId} · ${activeModel.modelId}`}>
                            {activeModel.displayName}
                        </span>
                    ) : (
                        <span className="mc-chat__model mc-chat__model--empty">未配置模型</span>
                    )}
                    {usageText ? <span className="mc-chat__usage">{usageText}</span> : null}
                </div>
            </div>

            <div className="mc-chat__scroll" ref={scrollRef} onScroll={handleScroll} data-testid="chat-scroll">
                <div className="mc-chat__stream">
                    {seed ? (
                        <div className="mc-seed" data-testid="chat-seed">
                            <div className="mc-seed__head">
                                <span className="mc-badge mc-badge--warning">plan</span>
                                <span className="mc-seed__title">待发送 · 需求文档</span>
                            </div>
                            <p className="mc-seed__body">
                                读取 <code title={seed.path}>@{seed.fileName}</code>
                                ，先梳理功能、入口与库表草案。
                            </p>
                            <p className="mc-seed__hint">需求文档会作为文件引用加入输入区；发送前可继续补充说明。</p>
                            <button
                                type="button"
                                className="mc-button mc-button--ghost mc-seed__action"
                                onClick={() => {
                                    setDraft(`读取 @${seed.fileName}，先梳理功能、入口与库表草案。`);
                                    composerRef.current?.focus();
                                    void describeFiles([seed.path])
                                        .then((entries) => {
                                            const file = entries.find((entry) => entry.kind === "file");
                                            if (file) {
                                                addReference({
                                                    kind: "file",
                                                    id: file.path,
                                                    label: file.name,
                                                    detail: file.path,
                                                    ...(file.size !== null ? { size: file.size } : {}),
                                                    ...(file.modifiedAt ? { modifiedAt: file.modifiedAt } : {}),
                                                });
                                            }
                                        })
                                        .catch((error: unknown) => {
                                            setReferenceError(
                                                error instanceof Error ? error.message : "读取需求文档失败。",
                                            );
                                        });
                                }}
                            >
                                填入输入框
                            </button>
                        </div>
                    ) : null}

                    {latestCompaction ? <CompactionCard compaction={latestCompaction} /> : null}

                    {messages.length === 0 && !liveTurn && !sessionLoading ? (
                        <EmptyState disabledReason={blockedReason} />
                    ) : null}

                    {sessionLoading && !sessionView ? <div className="mc-chat__loading">正在准备会话…</div> : null}

                    {displayedMessages.map((message) =>
                        message.role === "user" ? (
                            <UserMessage
                                key={message.seq}
                                text={message.text}
                                at={message.at}
                                references={message.references}
                                onOpenReference={openMapNode}
                            />
                        ) : (
                            <AssistantMessage
                                key={message.seq}
                                text={message.text}
                                tools={messageTools(message, tools)}
                                at={message.at}
                                partial={message.partial === true}
                                onFocusNode={openMapNode}
                                onRegenerate={
                                    canRegenerate && message.seq === lastMessage?.seq
                                        ? () => void regenerateMessage()
                                        : undefined
                                }
                            />
                        ),
                    )}

                    {liveTurn ? (
                        <>
                            {liveTurn.userText ? (
                                <UserMessage
                                    text={liveTurn.userText}
                                    at={liveTurn.startedAt}
                                    references={liveTurn.userReferences}
                                    optimistic
                                    onOpenReference={openMapNode}
                                />
                            ) : null}
                            {liveTurn.text ||
                            liveTurn.tools.length > 0 ||
                            liveTurn.reasoning ||
                            liveTurn.status !== "connecting" ? (
                                <AssistantMessage
                                    text={liveTurn.text}
                                    tools={liveTurn.tools}
                                    at={liveTurn.startedAt}
                                    streaming
                                    reasoning={liveTurn.reasoning}
                                    status={liveTurn.status}
                                    onFocusNode={openMapNode}
                                />
                            ) : (
                                <div className="mc-chat__connecting" aria-live="polite">
                                    <Typing />
                                    正在连接模型…
                                </div>
                            )}
                        </>
                    ) : null}

                    {chatError ? (
                        <ChatErrorBanner
                            error={chatError}
                            onClose={clearChatError}
                            onOpenSettings={() => setOverlay("settings")}
                            onCompact={() => void compactSession()}
                        />
                    ) : null}
                </div>
            </div>

            {!following && (messages.length > 0 || liveTurn) ? (
                <button type="button" className="mc-chat__jump" onClick={jumpToLatest}>
                    <ArrowDown size={13} aria-hidden="true" />
                    回到最新
                </button>
            ) : null}

            <div
                className={`mc-composer${dragging ? " is-dragging" : ""}`}
                onDragOver={(event) => {
                    if (composerDisabled) {
                        return;
                    }
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                    setDragging(true);
                }}
                onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        setDragging(false);
                    }
                }}
                onDrop={(event) => void handleDrop(event)}
            >
                {picker ? (
                    <div className="mc-ref-picker" data-testid="chat-ref-picker">
                        <div className="mc-ref-picker__head">
                            <span className="mc-ref-picker__kind">
                                {picker.kind === "file" ? <AtSign size={12} /> : <Hash size={12} />}
                                {picker.kind === "file" ? "工作区文件" : "总图节点"}
                            </span>
                            <input
                                ref={pickerInputRef}
                                type="text"
                                className="mc-ref-picker__input"
                                value={pickerQuery}
                                placeholder={
                                    picker.kind === "file" ? "输入文件名或路径搜索" : "输入名称、编码或路径搜索"
                                }
                                aria-label={picker.kind === "file" ? "搜索工作区文件" : "搜索总图节点"}
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={120}
                                data-testid="chat-ref-picker-search"
                                onChange={(event) => updatePickerQuery(event.target.value)}
                                onKeyDown={handlePickerKeyDown}
                                onCompositionStart={() => {
                                    composingRef.current = true;
                                }}
                                onCompositionEnd={() => {
                                    composingRef.current = false;
                                }}
                            />
                            {pickerLoading ? <span className="mc-ref-picker__loading">搜索中…</span> : null}
                        </div>
                        <div
                            className="mc-ref-picker__list"
                            // biome-ignore lint/a11y/useSemanticElements: 引用选择器需要自定义搜索与 ↑↓/Enter 键盘交互，原生 select 无法承载文件与节点两种来源。
                            role="listbox"
                            aria-label={picker.kind === "file" ? "引用工作区文件" : "引用总图节点"}
                            tabIndex={-1}
                        >
                            {pickerResults.map((result, index) => {
                                const file = picker.kind === "file" ? (result as WorkspaceFileEntryView) : null;
                                const node = picker.kind === "node" ? (result as WorkspaceNodeEntryView) : null;
                                const key = file ? `file:${file.path}` : `node:${node?.id ?? index}`;
                                return (
                                    <button
                                        key={key}
                                        type="button"
                                        // biome-ignore lint/a11y/useSemanticElements: 每个选项是完整按钮，保持键盘与鼠标一致的可点击行为。
                                        role="option"
                                        aria-selected={index === pickerActive}
                                        className={`mc-ref-picker__option${index === pickerActive ? " is-active" : ""}`}
                                        onMouseEnter={() => setPickerActive(index)}
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={() => selectPickerResult(index)}
                                    >
                                        <span className="mc-ref-picker__icon" aria-hidden="true">
                                            {file ? (
                                                file.kind === "directory" ? (
                                                    <Folder size={13} />
                                                ) : (
                                                    <FileText size={13} />
                                                )
                                            ) : (
                                                <Hash size={13} />
                                            )}
                                        </span>
                                        <span className="mc-ref-picker__main">
                                            <span className="mc-ref-picker__name">
                                                {file?.name ?? node?.name}
                                                {node ? (
                                                    <span className="mc-badge mc-badge--muted">
                                                        {nodeTypeLabel(node.type)}
                                                    </span>
                                                ) : null}
                                            </span>
                                            <span className="mc-ref-picker__path">{file?.path ?? node?.path}</span>
                                        </span>
                                        <span className="mc-ref-picker__meta">
                                            {file
                                                ? file.kind === "directory"
                                                    ? "目录"
                                                    : `${formatSize(file.size)}${file.modifiedAt ? ` · ${formatShortDate(file.modifiedAt)}` : ""}`
                                                : node?.code || "节点"}
                                        </span>
                                    </button>
                                );
                            })}
                            {!pickerLoading && pickerResults.length === 0 ? (
                                <div className="mc-ref-picker__empty">
                                    {pickerError ?? "没有匹配项，继续输入可缩小范围。"}
                                </div>
                            ) : null}
                        </div>
                        <div className="mc-ref-picker__foot">↑↓ 选择 · Enter 插入 · Esc 关闭</div>
                    </div>
                ) : null}

                {longPaste ? (
                    <div
                        className="mc-composer__notice mc-composer__notice--warning"
                        // biome-ignore lint/a11y/useSemanticElements: 长文本提示包含「仍然发送」按钮，原生 output 只能承载短语内容。
                        role="status"
                    >
                        <span>内容较长（{draft.length.toLocaleString("zh-CN")} 字），建议保存为文件后用 @ 引用。</span>
                        <div className="mc-composer__notice-actions">
                            <button type="button" className="mc-button mc-button--ghost" onClick={() => void submit()}>
                                仍然发送
                            </button>
                            <button
                                type="button"
                                className="mc-icon-button mc-icon-button--small"
                                aria-label="关闭长内容提示"
                                onClick={() => setLongPaste(false)}
                            >
                                <X size={12} aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                ) : null}

                {referenceError ? (
                    <div className="mc-composer__notice" role="alert">
                        <span>{referenceError}</span>
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label="关闭引用提示"
                            onClick={() => setReferenceError(null)}
                        >
                            <X size={12} aria-hidden="true" />
                        </button>
                    </div>
                ) : null}

                {references.length > 0 ? (
                    <div className="mc-composer__refs" data-testid="chat-references">
                        {references.map((reference) => (
                            <ReferenceChip
                                key={`${reference.kind}:${reference.id}`}
                                reference={reference}
                                onRemove={() => removeReference(reference)}
                                onOpen={() => openMapNode(reference.id)}
                            />
                        ))}
                    </div>
                ) : null}

                <textarea
                    ref={composerRef}
                    rows={1}
                    value={draft}
                    aria-label="对话输入框"
                    placeholder={
                        blockedReason ?? "描述你的需求，输入 @ 引用文件、# 引用节点，Enter 发送，Shift+Enter 换行…"
                    }
                    disabled={composerDisabled}
                    onChange={(event) =>
                        handleChange(event.target.value, event.target.selectionStart ?? event.target.value.length)
                    }
                    onKeyDown={handleKeyDown}
                    onPaste={handlePaste}
                    onCompositionStart={() => {
                        composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                        composingRef.current = false;
                    }}
                />
                {dragging ? <div className="mc-composer__drop">松开以引用文件或总图节点</div> : null}
                <div className="mc-composer__footer">
                    <div className="mc-composer__tools">
                        <span className="mc-composer__mode" title="当前会话模式">
                            {sessionView?.meta.mode ?? "build"}
                        </span>
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label="添加图片附件"
                            title="添加图片附件"
                            disabled={composerDisabled}
                            onClick={() => void attachImages()}
                        >
                            <Paperclip size={13} aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label="引用工作区文件"
                            title="引用工作区文件（@）"
                            disabled={composerDisabled}
                            onClick={() => openPicker("file")}
                        >
                            <AtSign size={13} aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label="引用总图节点"
                            title="引用总图节点（#）"
                            disabled={composerDisabled}
                            onClick={() => openPicker("node")}
                        >
                            <Hash size={13} aria-hidden="true" />
                        </button>
                    </div>
                    <span className="mc-composer__hint">{hint}</span>
                    <div className="mc-composer__actions">
                        {liveTurn ? (
                            <button
                                type="button"
                                className="mc-button mc-button--ghost mc-composer__stop"
                                aria-label="停止生成"
                                disabled={liveTurn.status === "stopping"}
                                onClick={() => void stopGeneration()}
                            >
                                <Square size={12} aria-hidden="true" />
                                停止
                            </button>
                        ) : null}
                        <button
                            type="button"
                            className="mc-button mc-button--primary mc-composer__send"
                            aria-label="发送消息"
                            disabled={!canSend}
                            onClick={() => void submit()}
                        >
                            <Send size={13} aria-hidden="true" />
                            发送
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}

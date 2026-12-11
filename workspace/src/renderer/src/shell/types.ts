import type {
    AppPreferences,
    ChatReferenceView,
    ChatUsageView,
    SessionToolView,
    ThemePreference,
    WorkspaceDetail,
} from "../../../shared/ipc";

export type ShellView = "welcome" | "workspace";
export type WorkspaceTab = "chat" | "map" | "modules" | "uis";

export interface ShellRoute {
    view: ShellView;
    tab: WorkspaceTab;
}

export type Overlay =
    | "command"
    | "settings"
    | "help"
    | "create"
    | "open"
    | "trust"
    | "upgrade"
    | "revoke-trust"
    | "remove"
    | "rename"
    | "session-rename"
    | "session-remove"
    | "session-export"
    | null;

export interface ShellError {
    code: string;
    message: string;
    detail?: string;
}

export interface ShellNotice {
    tone: "info" | "success" | "warning" | "danger";
    title: string;
    detail?: string;
    actionLabel?: string;
    action?: () => void;
}

export interface ShellCommand {
    id: string;
    group: string;
    title: string;
    hint?: string;
    keywords?: string[];
    disabledReason?: string;
    run: () => void;
}

/** 渲染进程中的当前轮；主进程通过 chat:event 增量更新。 */
export interface ChatLiveTurn {
    turnId: string;
    sessionId: string;
    status: "connecting" | "streaming" | "stopping";
    /** 发送后、用户消息落盘前的乐观文本。 */
    userText: string;
    /** 乐观展示的引用 chip；落盘后由会话消息接管。 */
    userReferences: ChatReferenceView[];
    text: string;
    reasoning: string;
    tools: SessionToolView[];
    usage: ChatUsageView | null;
    startedAt: string;
}

export interface ChatErrorNotice {
    code: string;
    message: string;
    retryable: boolean;
}

export interface CreateWorkspaceDraft {
    path: string;
    name: string;
    kind: WorkspaceDetail["kind"];
    description: string;
}

/** 新建向导里选择“导入需求文档”后，在对话页保留的待发送引用。 */
export interface WorkspaceSeed {
    path: string;
    fileName: string;
    mode: "plan";
}

export type { AppPreferences, ThemePreference };

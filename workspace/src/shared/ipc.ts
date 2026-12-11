import type { MapPatchReview } from "../design/patch-review";
import type {
    MapActor,
    MapCommitSummary,
    MapDiff,
    MapDocument,
    MapExportFormat,
    MapExportScope,
    MapNodeHistoryEntry,
    MapOp,
    MapValidationIssue,
    MapValidationReport,
    MapWriteScope,
} from "../design/types";
import type { ModelCatalogView, ModelPricingView } from "./models";

export const IPC_VERSION = 1;

export const IPC_CHANNELS = {
    ping: "app:ping",
    getInfo: "app:get-info",
    getPreferences: "app:get-preferences",
    setPreferences: "app:set-preferences",
    configGet: "config:get",
    configUpdate: "config:update",
    configTestProvider: "config:test-provider",
    chooseDirectory: "app:choose-directory",
    chooseFile: "app:choose-file",
    showItem: "app:show-item",
    exportDiagnostics: "app:export-diagnostics",
    prepareExample: "app:prepare-example",
    menuAction: "app:menu-action",
    workspaceList: "workspace:list",
    workspaceCreate: "workspace:create",
    workspaceOpen: "workspace:open",
    workspaceClose: "workspace:close",
    workspaceRemove: "workspace:remove",
    workspaceRename: "workspace:rename",
    workspaceRevokeTrust: "workspace:revoke-trust",
    workspaceEvent: "workspace:event",
    workspaceSearchFiles: "workspace:search-files",
    workspaceSearchNodes: "workspace:search-nodes",
    workspaceDescribeFiles: "workspace:describe-files",
    sessionList: "session:list",
    sessionCreate: "session:create",
    sessionGet: "session:get",
    sessionSetModel: "session:set-model",
    sessionRename: "session:rename",
    sessionRemove: "session:remove",
    sessionExport: "session:export",
    sessionCompact: "session:compact",
    sessionSetMode: "session:set-mode",
    chatSend: "chat:send",
    chatRegenerate: "chat:regenerate",
    chatStop: "chat:stop",
    chatRespondPermission: "chat:respond-permission",
    chatEvent: "chat:event",
    historyState: "history:state",
    historyUndo: "history:undo",
    historyRedo: "history:redo",
    mapLoad: "map:load",
    mapApplyPatch: "map:apply-patch",
    mapValidate: "map:validate",
    mapHistory: "map:history",
    mapNodeHistory: "map:node-history",
    mapRestore: "map:restore",
    mapExport: "map:export",
    mapImport: "map:import",
    mapEvent: "map:event",
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export interface PingRequest {
    message: string;
}

export interface PingResponse {
    ok: true;
    message: string;
    timestamp: string;
}

export interface AppInfo {
    name: string;
    version: string;
    platform: string;
    ipcVersion: number;
    /** 应用数据目录（`~/.mindcode` 或 `MINDCODE_HOME`）。 */
    dataDir: string;
    electronVersion?: string;
    chromiumVersion?: string;
    nodeVersion?: string;
}

export type ThemePreference = "system" | "light" | "dark";
export type DensityPreference = "comfortable" | "compact";
/** 总图默认视图；与渲染进程的 MapViewId 保持一致。 */
export type MapViewPreference = "overview" | "function" | "entry" | "table";

/** 应用外壳偏好；窗口几何仍单独保存在 `ui.json`。 */
export interface AppPreferences {
    theme: ThemePreference;
    density: DensityPreference;
    sidebarCollapsed: boolean;
    inspectorOpen: boolean;
    mapView: MapViewPreference;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
    theme: "system",
    density: "comfortable",
    sidebarCollapsed: false,
    inspectorOpen: true,
    mapView: "overview",
};

export type AppPreferencesPatch = Partial<AppPreferences>;

export type ProviderTypeView = "openai-compatible" | "anthropic";
export type ProviderSecretSourceView = "env" | "session" | "keychain" | "none" | "unavailable";
export type ReasoningEffortView = "minimal" | "low" | "medium" | "high" | "max";
export type ModelModalityView = "text" | "image" | "audio" | "video";

export interface ModelSettingsView {
    displayName?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    reasoningEffort?: ReasoningEffortView;
    /** 覆盖内置参考价；USD / 百万 token。 */
    pricing?: ModelPricingView;
    modalities: {
        input: ModelModalityView[];
        output: ModelModalityView[];
    };
}

export interface ProviderConfigView {
    type: ProviderTypeView;
    baseUrl?: string;
    models: string[];
    modelSettings: Record<string, ModelSettingsView>;
    apiKeyEnv?: string;
    timeoutMs?: number;
    proxyUrl?: string;
    customCaFile?: string;
    enabled: boolean;
    apiKeyMasked: string | null;
    apiKeySource: ProviderSecretSourceView;
}

export interface PublicConfigView {
    version: number;
    defaultProvider: string;
    defaultModel: string;
    providers: Record<string, ProviderConfigView>;
    permissions: {
        mode: "ask" | "auto" | "yolo";
        allowPaths: string[];
        allow: string[];
        deny: string[];
    };
    context: {
        compactAt: number;
        toolResultMaxChars: number;
    };
    ui: {
        theme: ThemePreference;
        density: DensityPreference;
        zoom: number;
    };
    updates: {
        enabled: boolean;
        channel: "stable" | "beta";
    };
    telemetry: false;
}

export interface ConfigWarningView {
    code: string;
    message: string;
    path?: string;
}

export type ConfigStatusView = "missing" | "loaded" | "migrated" | "corrupt" | "future";

/** 设置页只消费公开视图：密钥永远只有掩码与来源。 */
export interface ConfigSnapshot {
    config: PublicConfigView;
    /** 合并内置表与用户配置后的模型目录，供顶部选择器与成本估算使用。 */
    models: ModelCatalogView;
    status: ConfigStatusView;
    readOnly: boolean;
    warnings: ConfigWarningView[];
}

/** Provider 可编辑字段；`null` 表示清除可选字段，`modelSettings` 由配置层保留。 */
export interface ProviderConfigPatch {
    type?: ProviderTypeView;
    baseUrl?: string | null;
    models?: string[];
    apiKeyEnv?: string | null;
    timeoutMs?: number | null;
    proxyUrl?: string | null;
    customCaFile?: string | null;
    enabled?: boolean;
}

export interface PermissionsConfigPatch {
    mode?: "ask" | "auto" | "yolo";
    allowPaths?: string[];
    allow?: string[];
    deny?: string[];
}

export interface ProviderApiKeyUpdate {
    providerId: string;
    action: "set" | "clear";
    /** action 为 set 时必填；只在主进程内使用，不写入日志或诊断包。 */
    value?: string;
}

export interface ConfigUpdateRequest {
    defaultProvider?: string;
    defaultModel?: string;
    providers?: Record<string, ProviderConfigPatch>;
    permissions?: PermissionsConfigPatch;
    apiKey?: ProviderApiKeyUpdate;
}

export interface ProviderTestRequest {
    providerId: string;
    model?: string;
}

export interface ProviderTestResult {
    ok: boolean;
    providerId: string;
    model: string;
    latencyMs: number;
    message: string;
    code?: string;
    outputChars?: number;
}

export interface ChooseDirectoryRequest {
    title?: string;
    defaultPath?: string;
}

export interface ChooseFileFilter {
    name: string;
    /** 不带点号，例如 `md`、`txt`。 */
    extensions: string[];
}

export interface ChooseFileRequest {
    title?: string;
    defaultPath?: string;
    filters?: ChooseFileFilter[];
}

export interface ShowItemRequest {
    path: string;
}

/** 随包示例标识；只允许打包配置中列出的示例，避免任意路径复制。 */
export type ExampleWorkspaceId = "cfuq-demo";

export interface PrepareExampleRequest {
    name: ExampleWorkspaceId;
}

export interface PrepareExampleResult {
    /** 用户可写目录中的示例工作区绝对路径。 */
    path: string;
    /** 本次是否新建了副本；已存在时为 false。 */
    created: boolean;
}

/** 原生菜单向渲染进程发送的动作；键位由菜单加速器统一处理。 */
export type AppMenuAction =
    | "new"
    | "open-workspace"
    | "command-palette"
    | "show-chat"
    | "show-map"
    | "toggle-sidebar"
    | "toggle-inspector"
    | "toggle-theme"
    | "settings"
    | "help";

export type WorkspaceTemplateId = "blank" | "web-admin" | "mobile-app";
export type WorkspaceOpenReason = "uninitialized" | "metadata" | "trust" | "lock";
export type WorkspaceMetadataStatus = "missing" | "loaded" | "repaired" | "corrupt" | "future";
export type WorkspaceSort = "recent" | "name" | "created";
export type WorkspaceTrustMode = "prompt" | "trust" | "read-only";

export interface WorkspaceWarning {
    code: string;
    message: string;
    path?: string;
}

export interface WorkspaceSignals {
    agentsFile: boolean;
    scripts: string[];
}

export interface WorkspaceLockHolder {
    pid: number;
    acquiredAt: string;
}

export interface WorkspaceSummary {
    id: string;
    name: string;
    path: string;
    description: string;
    tags: string[];
    createdAt: string;
    updatedAt: string;
    lastOpenedAt: string | null;
    pathExists: boolean;
    nameConflict: boolean;
    pathHint: string;
    /** 从 map.json 统计的总节点数；总图缺失时为 null。 */
    nodeCount: number | null;
    /** sessions/ 下可识别的会话文件数。 */
    sessionCount: number;
}

export interface WorkspaceDetail {
    /** 未初始化目录没有注册项时为 null。 */
    workspace: WorkspaceSummary | null;
    path: string;
    name: string;
    metadataStatus: WorkspaceMetadataStatus;
    readOnly: boolean;
    /** 长会话期间锁被其他实例接管；调用方应停止写入并降级只读。 */
    lockLost: boolean;
    reasons: WorkspaceOpenReason[];
    trusted: boolean;
    needsInitialize: boolean;
    needsTrust: boolean;
    signals: WorkspaceSignals;
    lockHolder: WorkspaceLockHolder | null;
    warnings: WorkspaceWarning[];
    /** 总图节点统计；总图缺失时为 null。 */
    mapOverview: WorkspaceMapOverview | null;
}

export interface WorkspaceMapOverview {
    /** 全部节点（含根节点与三个固定分支）。 */
    nodeCount: number;
    functionCount: number;
    entryCount: number;
    tableCount: number;
}

export interface WorkspaceListRequest {
    query?: string;
    tag?: string;
    sort?: WorkspaceSort;
    limit?: number;
}

export interface WorkspaceCreateRequest {
    path: string;
    name?: string;
    description?: string;
    tags?: string[];
    settings?: Record<string, unknown>;
    /** 初始总图模板；缺省为 blank。 */
    template?: WorkspaceTemplateId;
}

export interface WorkspaceOpenRequest {
    /** 工作区路径或 `ws_` 开头的注册表 id。 */
    target: string;
    trust?: WorkspaceTrustMode;
}

export interface WorkspaceCloseRequest {
    path: string;
}

export interface WorkspaceRemoveRequest {
    id: string;
    /** 默认 true：移入回收目录；false 只移除注册项。 */
    moveToTrash?: boolean;
}

export interface WorkspaceRenameRequest {
    id: string;
    name: string;
}

export interface WorkspaceRevokeTrustRequest {
    path: string;
}

export interface WorkspaceRemoveResult {
    id: string;
    trashed: boolean;
    trashPath: string | null;
    warnings: WorkspaceWarning[];
}

export interface WorkspaceRevokeTrustResult {
    path: string;
    revoked: boolean;
}

/** `@` 文件选择器条目；路径始终相对工作区根并使用 `/` 分隔。 */
export interface WorkspaceFileEntryView {
    kind: "file" | "directory";
    path: string;
    name: string;
    size: number | null;
    modifiedAt: string | null;
}

/** `#` 节点选择器条目；path 为从根到当前节点的名称路径。 */
export interface WorkspaceNodeEntryView {
    id: string;
    name: string;
    type: string;
    code: string;
    path: string;
    description: string;
}

export interface WorkspaceSearchFilesRequest {
    workspacePath: string;
    query?: string;
    limit?: number;
}

export interface WorkspaceSearchNodesRequest {
    workspacePath: string;
    query?: string;
    limit?: number;
}

/** 拖入或附件选择后把绝对路径解析为工作区相对条目。 */
export interface WorkspaceDescribeFilesRequest {
    workspacePath: string;
    paths: string[];
}

export type WorkspaceEvent =
    | { type: "opened"; path: string; id: string | null; at: string }
    | { type: "closed"; path: string; id: string | null; at: string }
    | { type: "lock-lost"; path: string; at: string };

export type SessionModeView = "build" | "plan";

export type PermissionModeView = "ask" | "auto" | "yolo";
export type PermissionRiskView = "read" | "write" | "danger";
export type PermissionDecisionView = "allow_once" | "allow_session" | "deny";
export type PermissionSourceView = "auto" | "session" | "rule" | "user" | "plan" | "timeout" | "abort";

/** 权限弹窗数据；diff 为完整 unified diff，主进程已做长度上限。 */
export interface ToolPermissionView {
    id: string;
    turnId: string;
    sessionId: string;
    toolCallId: string;
    tool: string;
    risk: PermissionRiskView;
    summary: string;
    scopeKey: string;
    diff?: string;
    command?: string;
    cwd?: string;
    danger?: boolean;
    /** 总图补丁审阅数据；用于分组、逐项勾选与部分应用。 */
    patchReview?: MapPatchReview;
    expiresAt?: string;
}

export interface HistoryEntryView {
    id: string;
    kind: "file" | "map";
    label: string;
    path: string;
    at: string;
}

export interface HistoryStateView {
    canUndo: boolean;
    canRedo: boolean;
    undoLabel?: string;
    redoLabel?: string;
    entries: HistoryEntryView[];
    redoEntries: HistoryEntryView[];
}

export interface HistoryActionResult {
    state: HistoryStateView;
    path?: string;
    label?: string;
}

export interface HistoryRequest {
    workspacePath: string;
}

export interface MapLoadRequest {
    workspacePath: string;
}

export interface MapLoadView {
    document: MapDocument;
    validation: MapValidationReport;
    /** 工作区只读时为 true：只能读取、校验与导出预览，不能写回。 */
    readOnly: boolean;
}

export interface MapApplyPatchRequest {
    workspacePath: string;
    ops: MapOp[];
    /** 单图写入范围：只能在功能/入口/库表图内编辑，总览只读。 */
    scope: MapWriteScope;
    message?: string;
    /** 乐观并发：与当前 revision 不匹配时返回 `E_MAP_CONFLICT`。 */
    expectedRevision?: number;
    /** 乐观并发：与当前文件 hash 不匹配时返回 `E_MAP_CONFLICT`。 */
    expectedHash?: string;
}

export interface MapPatchView {
    revision: number;
    /** 写回后的完整总图，渲染进程据此替换本地 store。 */
    document: MapDocument;
    diff: MapDiff;
    errors: MapValidationIssue[];
    warnings: MapValidationIssue[];
    actor: MapActor;
    message?: string;
}

export interface MapValidateRequest {
    workspacePath: string;
    strict?: boolean;
}

export interface MapHistoryRequest {
    workspacePath: string;
    limit?: number;
}

export interface MapNodeHistoryRequest {
    workspacePath: string;
    nodeId: string;
    limit?: number;
}

export type MapRevisionSummaryView = MapCommitSummary;

export interface MapRestoreRequest {
    workspacePath: string;
    revision: number;
}

export interface MapExportRequest {
    workspacePath: string;
    format: MapExportFormat;
    outPath?: string;
    /** 全量或固定分支范围；JSON 必须全量。 */
    scope?: MapExportScope;
    /** DDL 单表导出。 */
    tableId?: string;
    /** PNG 由渲染进程栅格化后传输；其他格式忽略。 */
    pngBase64?: string;
}

export interface MapExportView {
    /** 绝对路径。 */
    path: string;
    /** 相对工作区、使用 `/` 分隔。 */
    relativePath: string;
    format: MapExportFormat;
    scope?: MapExportScope;
    bytes: number;
    fileName: string;
    warnings: number;
}

export interface MapImportRequest {
    workspacePath: string;
    /** 用户通过系统对话框选择的 JSON 文件绝对路径。 */
    filePath: string;
    expectedRevision?: number;
}

export interface MapImportView extends MapPatchView {
    /** 实际读取的 JSON 文件绝对路径。 */
    sourcePath: string;
}

export type MapEvent =
    | {
          type: "changed" | "undo" | "redo";
          workspacePath: string;
          revision: number | null;
          label: string;
          at: string;
      }
    | {
          type: "reloaded";
          workspacePath: string;
          revision: number;
          at: string;
      };

export interface SessionModelView {
    providerId: string;
    modelId: string;
}

/** 会话列表项；与 JSONL 的 meta 缓存一一对应。 */
export interface SessionSummaryView {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    model?: SessionModelView;
    mode: SessionModeView;
    messageCount: number;
    lastSeq: number;
}

export interface SessionToolCallView {
    id: string;
    name: string;
    input?: unknown;
}

export type ChatReferenceKind = "file" | "image" | "node";

/** 渲染进程只提交引用标识；主进程重新解析并生成可持久化的展示快照。 */
export interface ChatReferenceInput {
    kind: ChatReferenceKind;
    /** file/image 为工作区相对路径，node 为总图节点 id。 */
    id: string;
}

export interface ChatReferenceView {
    kind: ChatReferenceKind;
    id: string;
    label: string;
    /** file/image 为相对路径，node 为从根到当前节点的名称路径。 */
    detail?: string;
    size?: number;
    modifiedAt?: string;
    nodeType?: string;
    code?: string;
    /** 解析时发现无法读取、二进制或已截断等提示。 */
    note?: string;
}

export interface SessionMessageView {
    seq: number;
    at: string;
    role: "user" | "assistant";
    text: string;
    partial?: boolean;
    toolCalls?: SessionToolCallView[];
    references?: ChatReferenceView[];
    /** 重新生成时标记被替换的 assistant 消息序号；读取时旧消息已被过滤。 */
    replacesSeq?: number;
}

export interface SessionToolView {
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
    callAt?: string;
    resultAt?: string;
}

export interface SessionWarningView {
    code: string;
    message: string;
    path?: string;
    line?: number;
}

export interface SessionUsageView {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    costUsd?: number;
}

/** 压缩摘要的可展示视图；原始消息仍保留在会话中，可导出查看。 */
export interface SessionCompactionView {
    seq: number;
    at: string;
    fromSeq: number;
    summary: string;
    keepSeqs?: number[];
    compactedMessages: number;
}

/** 渲染进程只需要可展示的会话视图，原始事件流留在主进程。 */
export interface SessionDetailView {
    meta: SessionSummaryView;
    messages: SessionMessageView[];
    tools: SessionToolView[];
    usage: SessionUsageView;
    compactions: SessionCompactionView[];
    warnings: SessionWarningView[];
    skippedLines: number;
    readOnly: boolean;
}

export interface SessionListView {
    items: SessionSummaryView[];
    warnings: SessionWarningView[];
    readOnly: boolean;
}

export interface SessionListRequest {
    workspacePath: string;
}

export interface SessionCreateRequest {
    workspacePath: string;
    title?: string;
    mode?: SessionModeView;
    model?: SessionModelView;
}

export interface SessionGetRequest {
    workspacePath: string;
    sessionId: string;
}

export interface SessionSetModelRequest {
    workspacePath: string;
    sessionId: string;
    model: SessionModelView;
}

export interface SessionSetModeRequest {
    workspacePath: string;
    sessionId: string;
    mode: SessionModeView;
}

export interface SessionRenameRequest {
    workspacePath: string;
    sessionId: string;
    title: string;
}

export interface SessionRemoveRequest {
    workspacePath: string;
    sessionId: string;
}

export interface SessionRemoveResult {
    sessionId: string;
    /** `sessions/.trash/<时间>-<id>/` 的绝对路径。 */
    trashPath: string;
}

export type SessionExportFormat = "markdown" | "json";

export interface SessionExportRequest {
    workspacePath: string;
    sessionId: string;
    format: SessionExportFormat;
}

export interface SessionExportResult {
    path: string;
    format: SessionExportFormat;
}

export interface SessionCompactRequest {
    workspacePath: string;
    sessionId: string;
}

export interface SessionCompactResult {
    compaction: SessionCompactionView;
    meta: SessionSummaryView;
}

export interface ChatUsageView {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    costUsd?: number;
}

export type ChatFinishReason = "stop" | "tool_calls" | "length" | "cancelled";

/** 上下文预算使用情况（T5-01）；ratio 以可用预算为分母。 */
export interface ChatContextUsageView {
    contextWindow: number;
    budgetTokens: number;
    estimatedTokens: number;
    ratio: number;
}

export interface ChatSendRequest {
    workspacePath: string;
    sessionId: string;
    text: string;
    model: SessionModelView;
    /** 渲染进程生成，用于在 IPC 响应到达前把流式事件归入同一轮。 */
    turnId: string;
    /** `@`/`#` 与拖入形成的引用；主进程会校验并按当前工作区内容重新解析。 */
    references?: ChatReferenceInput[];
}

export interface ChatSendResponse {
    turnId: string;
    sessionId: string;
    userMessage: SessionMessageView;
    meta: SessionSummaryView;
}

/** 重新生成最后一条 assistant 回复；不新增 user 消息，旧事件保留。 */
export interface ChatRegenerateRequest {
    workspacePath: string;
    sessionId: string;
    model: SessionModelView;
    turnId: string;
}

export interface ChatRegenerateResponse {
    turnId: string;
    sessionId: string;
    /** 被替换的 assistant 消息序号。 */
    replacesSeq: number;
    meta: SessionSummaryView;
}

export interface ChatStopRequest {
    turnId: string;
}

export interface ChatRespondPermissionRequest {
    requestId: string;
    decision: PermissionDecisionView;
    reason?: string;
    /** 补丁审阅面板勾选的操作索引；省略表示全选。 */
    selectedOpIndexes?: number[];
}

export type ChatEvent =
    | { type: "text-delta"; turnId: string; sessionId: string; text: string }
    | { type: "reasoning-delta"; turnId: string; sessionId: string; text: string }
    | { type: "tool-call"; turnId: string; sessionId: string; tool: SessionToolView }
    | { type: "tool-result"; turnId: string; sessionId: string; tool: SessionToolView }
    | { type: "permission-request"; turnId: string; sessionId: string; request: ToolPermissionView }
    | {
          type: "permission-resolved";
          turnId: string;
          sessionId: string;
          requestId: string;
          decision: PermissionDecisionView;
          source: PermissionSourceView;
          reason?: string;
      }
    | { type: "usage"; turnId: string; sessionId: string; usage: ChatUsageView }
    | {
          type: "context";
          turnId: string;
          sessionId: string;
          action: "compacted" | "trimmed";
          usage: ChatContextUsageView;
          warnings: string[];
          /** 自动压缩时附带新写入的 compaction，供渲染层立即显示卡片。 */
          compaction?: SessionCompactionView;
      }
    | {
          type: "done";
          turnId: string;
          sessionId: string;
          finishReason: ChatFinishReason;
          assistant?: SessionMessageView;
          assistantMessages?: SessionMessageView[];
          tools: SessionToolView[];
          usage: ChatUsageView | null;
          meta: SessionSummaryView;
      }
    | {
          type: "stopped";
          turnId: string;
          sessionId: string;
          assistant?: SessionMessageView;
          assistantMessages?: SessionMessageView[];
          tools: SessionToolView[];
          usage: ChatUsageView | null;
          meta: SessionSummaryView;
      }
    | {
          type: "error";
          turnId: string;
          sessionId: string;
          code: string;
          message: string;
          retryable: boolean;
          assistant?: SessionMessageView;
          assistantMessages?: SessionMessageView[];
          tools: SessionToolView[];
          usage: ChatUsageView | null;
          meta: SessionSummaryView;
      };

export interface IpcContract {
    "app:ping": { request: PingRequest; response: PingResponse };
    "app:get-info": { request: undefined; response: AppInfo };
    "app:get-preferences": { request: undefined; response: AppPreferences };
    "app:set-preferences": { request: AppPreferencesPatch; response: AppPreferences };
    "config:get": { request: undefined; response: ConfigSnapshot };
    "config:update": { request: ConfigUpdateRequest; response: ConfigSnapshot };
    "config:test-provider": { request: ProviderTestRequest; response: ProviderTestResult };
    "app:choose-directory": { request: ChooseDirectoryRequest; response: string | null };
    "app:choose-file": { request: ChooseFileRequest; response: string | null };
    "app:show-item": { request: ShowItemRequest; response: undefined };
    "app:export-diagnostics": { request: undefined; response: string | null };
    "app:prepare-example": { request: PrepareExampleRequest; response: PrepareExampleResult };
    "workspace:list": { request: WorkspaceListRequest; response: WorkspaceSummary[] };
    "workspace:create": { request: WorkspaceCreateRequest; response: WorkspaceDetail };
    "workspace:open": { request: WorkspaceOpenRequest; response: WorkspaceDetail };
    "workspace:close": { request: WorkspaceCloseRequest; response: undefined };
    "workspace:remove": { request: WorkspaceRemoveRequest; response: WorkspaceRemoveResult };
    "workspace:rename": { request: WorkspaceRenameRequest; response: WorkspaceSummary };
    "workspace:revoke-trust": { request: WorkspaceRevokeTrustRequest; response: WorkspaceRevokeTrustResult };
    "workspace:search-files": { request: WorkspaceSearchFilesRequest; response: WorkspaceFileEntryView[] };
    "workspace:search-nodes": { request: WorkspaceSearchNodesRequest; response: WorkspaceNodeEntryView[] };
    "workspace:describe-files": { request: WorkspaceDescribeFilesRequest; response: WorkspaceFileEntryView[] };
    "session:list": { request: SessionListRequest; response: SessionListView };
    "session:create": { request: SessionCreateRequest; response: SessionDetailView };
    "session:get": { request: SessionGetRequest; response: SessionDetailView };
    "session:set-model": { request: SessionSetModelRequest; response: SessionSummaryView };
    "session:rename": { request: SessionRenameRequest; response: SessionSummaryView };
    "session:remove": { request: SessionRemoveRequest; response: SessionRemoveResult };
    "session:export": { request: SessionExportRequest; response: SessionExportResult | null };
    "session:compact": { request: SessionCompactRequest; response: SessionCompactResult };
    "session:set-mode": { request: SessionSetModeRequest; response: SessionSummaryView };
    "chat:send": { request: ChatSendRequest; response: ChatSendResponse };
    "chat:regenerate": { request: ChatRegenerateRequest; response: ChatRegenerateResponse };
    "chat:stop": { request: ChatStopRequest; response: undefined };
    "chat:respond-permission": { request: ChatRespondPermissionRequest; response: undefined };
    "history:state": { request: HistoryRequest; response: HistoryStateView };
    "history:undo": { request: HistoryRequest; response: HistoryActionResult };
    "history:redo": { request: HistoryRequest; response: HistoryActionResult };
    "map:load": { request: MapLoadRequest; response: MapLoadView };
    "map:apply-patch": { request: MapApplyPatchRequest; response: MapPatchView };
    "map:validate": { request: MapValidateRequest; response: MapValidationReport };
    "map:history": { request: MapHistoryRequest; response: MapRevisionSummaryView[] };
    "map:node-history": { request: MapNodeHistoryRequest; response: MapNodeHistoryEntry[] };
    "map:restore": { request: MapRestoreRequest; response: MapPatchView };
    "map:export": { request: MapExportRequest; response: MapExportView };
    "map:import": { request: MapImportRequest; response: MapImportView };
}

export type IpcInvokeChannel = keyof IpcContract;
export type IpcRequest<K extends IpcInvokeChannel> = IpcContract[K]["request"];
export type IpcResponse<K extends IpcInvokeChannel> = IpcContract[K]["response"];

export interface IpcIssue {
    path: string;
    message: string;
}

export interface IpcError {
    /** `E_IPC` 表示参数校验失败；工作区错误沿用 `E_WS_*`；未知错误为 `E_INTERNAL`。 */
    code: string;
    message: string;
    details?: {
        path?: string;
        issues?: IpcIssue[];
    };
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };

/** 渲染进程保持信封语义；需要直接取值时用 `unwrapIpcResult`。 */
export class IpcCallError extends Error {
    readonly code: string;
    readonly details: IpcError["details"];

    constructor(error: IpcError) {
        super(error.message);
        this.name = "IpcCallError";
        this.code = error.code;
        this.details = error.details;
    }
}

export function unwrapIpcResult<T>(result: IpcResult<T>): T {
    if (result.ok) {
        return result.data;
    }
    throw new IpcCallError(result.error);
}

/** 渲染进程启动时做版本握手；不匹配应提示更新应用而不是继续调用。 */
export function isIpcVersionCompatible(info: Pick<AppInfo, "ipcVersion">): boolean {
    return info.ipcVersion === IPC_VERSION;
}

export interface MindCodeApi {
    ping(message?: string): Promise<IpcResult<PingResponse>>;
    getInfo(): Promise<IpcResult<AppInfo>>;
    getPreferences(): Promise<IpcResult<AppPreferences>>;
    setPreferences(patch: AppPreferencesPatch): Promise<IpcResult<AppPreferences>>;
    config: {
        get(): Promise<IpcResult<ConfigSnapshot>>;
        update(request: ConfigUpdateRequest): Promise<IpcResult<ConfigSnapshot>>;
        testProvider(request: ProviderTestRequest): Promise<IpcResult<ProviderTestResult>>;
    };
    chooseDirectory(request?: ChooseDirectoryRequest): Promise<IpcResult<string | null>>;
    chooseFile(request?: ChooseFileRequest): Promise<IpcResult<string | null>>;
    app: {
        /** 在系统文件管理器中定位目录。 */
        showItem(request: ShowItemRequest): Promise<IpcResult<undefined>>;
        /** 生成脱敏诊断包并打开保存对话框；取消返回 null。 */
        exportDiagnostics(): Promise<IpcResult<string | null>>;
        /** 把随包示例复制到用户文档目录；已存在时复用，不覆盖用户修改。 */
        prepareExample(request: PrepareExampleRequest): Promise<IpcResult<PrepareExampleResult>>;
        /** Electron 拖入文件没有公开路径，经 preload 的 webUtils 解析。 */
        getPathForFile(file: unknown): string;
        /** 原生菜单动作；返回幂等解绑函数。 */
        onMenuAction(listener: (action: AppMenuAction) => void): () => void;
    };
    workspace: {
        list(request?: WorkspaceListRequest): Promise<IpcResult<WorkspaceSummary[]>>;
        create(request: WorkspaceCreateRequest): Promise<IpcResult<WorkspaceDetail>>;
        open(request: WorkspaceOpenRequest): Promise<IpcResult<WorkspaceDetail>>;
        close(request: WorkspaceCloseRequest): Promise<IpcResult<undefined>>;
        remove(request: WorkspaceRemoveRequest): Promise<IpcResult<WorkspaceRemoveResult>>;
        rename(request: WorkspaceRenameRequest): Promise<IpcResult<WorkspaceSummary>>;
        revokeTrust(request: WorkspaceRevokeTrustRequest): Promise<IpcResult<WorkspaceRevokeTrustResult>>;
        searchFiles(request: WorkspaceSearchFilesRequest): Promise<IpcResult<WorkspaceFileEntryView[]>>;
        searchNodes(request: WorkspaceSearchNodesRequest): Promise<IpcResult<WorkspaceNodeEntryView[]>>;
        describeFiles(request: WorkspaceDescribeFilesRequest): Promise<IpcResult<WorkspaceFileEntryView[]>>;
        /** 返回解绑函数；重复调用安全。 */
        onEvent(listener: (event: WorkspaceEvent) => void): () => void;
    };
    session: {
        list(request: SessionListRequest): Promise<IpcResult<SessionListView>>;
        create(request: SessionCreateRequest): Promise<IpcResult<SessionDetailView>>;
        get(request: SessionGetRequest): Promise<IpcResult<SessionDetailView>>;
        setModel(request: SessionSetModelRequest): Promise<IpcResult<SessionSummaryView>>;
        rename(request: SessionRenameRequest): Promise<IpcResult<SessionSummaryView>>;
        remove(request: SessionRemoveRequest): Promise<IpcResult<SessionRemoveResult>>;
        /** 主进程生成脱敏内容并打开保存对话框；取消返回 null。 */
        exportSession(request: SessionExportRequest): Promise<IpcResult<SessionExportResult | null>>;
        compact(request: SessionCompactRequest): Promise<IpcResult<SessionCompactResult>>;
        setMode(request: SessionSetModeRequest): Promise<IpcResult<SessionSummaryView>>;
    };
    chat: {
        send(request: ChatSendRequest): Promise<IpcResult<ChatSendResponse>>;
        regenerate(request: ChatRegenerateRequest): Promise<IpcResult<ChatRegenerateResponse>>;
        stop(request: ChatStopRequest): Promise<IpcResult<undefined>>;
        respondPermission(request: ChatRespondPermissionRequest): Promise<IpcResult<undefined>>;
        /** 返回解绑函数；重复调用安全。 */
        onEvent(listener: (event: ChatEvent) => void): () => void;
    };
    history: {
        state(request: HistoryRequest): Promise<IpcResult<HistoryStateView>>;
        undo(request: HistoryRequest): Promise<IpcResult<HistoryActionResult>>;
        redo(request: HistoryRequest): Promise<IpcResult<HistoryActionResult>>;
    };
    map: {
        load(request: MapLoadRequest): Promise<IpcResult<MapLoadView>>;
        applyPatch(request: MapApplyPatchRequest): Promise<IpcResult<MapPatchView>>;
        validate(request: MapValidateRequest): Promise<IpcResult<MapValidationReport>>;
        history(request: MapHistoryRequest): Promise<IpcResult<MapRevisionSummaryView[]>>;
        nodeHistory(request: MapNodeHistoryRequest): Promise<IpcResult<MapNodeHistoryEntry[]>>;
        restore(request: MapRestoreRequest): Promise<IpcResult<MapPatchView>>;
        export(request: MapExportRequest): Promise<IpcResult<MapExportView>>;
        importJson(request: MapImportRequest): Promise<IpcResult<MapImportView>>;
        /** 返回解绑函数；重复调用安全。 */
        onEvent(listener: (event: MapEvent) => void): () => void;
    };
}

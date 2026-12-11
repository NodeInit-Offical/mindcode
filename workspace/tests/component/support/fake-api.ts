import type { MapDiff, MapDocument, MapNodeHistoryEntry, MapValidationReport } from "../../../src/design/types";
import type {
    AppInfo,
    AppMenuAction,
    AppPreferences,
    AppPreferencesPatch,
    ChatEvent,
    ChatRegenerateRequest,
    ChatRespondPermissionRequest,
    ChatSendRequest,
    ChatStopRequest,
    ChooseDirectoryRequest,
    ChooseFileRequest,
    ConfigSnapshot,
    ConfigUpdateRequest,
    HistoryActionResult,
    HistoryRequest,
    HistoryStateView,
    IpcResult,
    MapApplyPatchRequest,
    MapEvent,
    MapExportRequest,
    MapExportView,
    MapHistoryRequest,
    MapImportRequest,
    MapImportView,
    MapLoadRequest,
    MapLoadView,
    MapNodeHistoryRequest,
    MapPatchView,
    MapRestoreRequest,
    MapRevisionSummaryView,
    MapValidateRequest,
    MindCodeApi,
    PrepareExampleRequest,
    ProviderTestRequest,
    SessionCompactRequest,
    SessionCreateRequest,
    SessionDetailView,
    SessionExportRequest,
    SessionExportResult,
    SessionGetRequest,
    SessionListRequest,
    SessionRemoveRequest,
    SessionRemoveResult,
    SessionRenameRequest,
    SessionSetModeRequest,
    SessionSetModelRequest,
    SessionSummaryView,
    WorkspaceCreateRequest,
    WorkspaceDescribeFilesRequest,
    WorkspaceDetail,
    WorkspaceEvent,
    WorkspaceFileEntryView,
    WorkspaceNodeEntryView,
    WorkspaceRemoveRequest,
    WorkspaceSearchFilesRequest,
    WorkspaceSearchNodesRequest,
    WorkspaceSummary,
} from "../../../src/shared/ipc";
import { DEFAULT_APP_PREFERENCES, IPC_VERSION } from "../../../src/shared/ipc";
import {
    CONSERVATIVE_CONTEXT_WINDOW,
    type ModelCatalogEntryView,
    type ModelCatalogView,
} from "../../../src/shared/models";

export interface FakeMindCodeApi {
    api: MindCodeApi;
    preferences: AppPreferences;
    config: ConfigSnapshot;
    workspaces: WorkspaceSummary[];
    preferenceCalls: AppPreferencesPatch[];
    providerTestCalls: ProviderTestRequest[];
    configUpdateCalls: ConfigUpdateRequest[];
    diagnosticsCalls: number;
    prepareExampleCalls: PrepareExampleRequest[];
    createCalls: WorkspaceCreateRequest[];
    workspaceRemoveCalls: WorkspaceRemoveRequest[];
    directoryPickCalls: ChooseDirectoryRequest[];
    filePickCalls: ChooseFileRequest[];
    menuActions: Array<(action: AppMenuAction) => void>;
    workspaceEvents: Array<(event: WorkspaceEvent) => void>;
    showItemCalls: string[];
    sessionListCalls: SessionListRequest[];
    sessionCreateCalls: SessionCreateRequest[];
    sessionGetCalls: SessionGetRequest[];
    sessionSetModelCalls: SessionSetModelRequest[];
    sessionSetModeCalls: SessionSetModeRequest[];
    sessionRenameCalls: SessionRenameRequest[];
    sessionRemoveCalls: SessionRemoveRequest[];
    sessionExportCalls: SessionExportRequest[];
    sessionCompactCalls: SessionCompactRequest[];
    searchFilesCalls: WorkspaceSearchFilesRequest[];
    searchNodesCalls: WorkspaceSearchNodesRequest[];
    describeFilesCalls: WorkspaceDescribeFilesRequest[];
    chatSendCalls: ChatSendRequest[];
    chatRegenerateCalls: ChatRegenerateRequest[];
    chatStopCalls: ChatStopRequest[];
    chatPermissionCalls: ChatRespondPermissionRequest[];
    historyStateCalls: HistoryRequest[];
    historyUndoCalls: HistoryRequest[];
    historyRedoCalls: HistoryRequest[];
    mapLoadCalls: MapLoadRequest[];
    mapApplyPatchCalls: MapApplyPatchRequest[];
    mapValidateCalls: MapValidateRequest[];
    mapHistoryCalls: MapHistoryRequest[];
    mapNodeHistoryCalls: MapNodeHistoryRequest[];
    mapRestoreCalls: MapRestoreRequest[];
    mapExportCalls: MapExportRequest[];
    mapImportCalls: MapImportRequest[];
    chatEvents: Array<(event: ChatEvent) => void>;
    sessionDetails: Map<string, SessionDetailView[]>;
    setHistoryState(state: HistoryStateView): void;
    emitMapEvent(event: MapEvent): void;
    emitMenuAction(action: AppMenuAction): void;
    emitChatEvent(event: ChatEvent): void;
}

export interface FakeMindCodeApiOptions {
    info?: Partial<AppInfo>;
    preferences?: Partial<AppPreferences>;
    config?: ConfigSnapshot;
    workspaces?: WorkspaceSummary[];
    /** 按工作区路径预置会话；键会忽略大小写与分隔符。 */
    sessions?: Record<string, SessionDetailView[]>;
    /** 依次返回给 chooseDirectory 的结果；空队列返回 null。 */
    directoryPickResults?: Array<string | null>;
    /** 依次返回给 chooseFile 的结果；空队列返回 null。 */
    filePickResults?: Array<string | null>;
    /** 预置 `@` 搜索结果；按名称/路径做简单过滤。 */
    fileSearchResults?: WorkspaceFileEntryView[];
    /** 预置 `#` 搜索结果；按名称/编码/路径做简单过滤。 */
    nodeSearchResults?: WorkspaceNodeEntryView[];
    /** 预置拖入/附件路径解析结果；按路径匹配。 */
    describeFileResults?: WorkspaceFileEntryView[];
    /** 前 N 次 chat.send 返回失败，用于验证草稿恢复。 */
    chatSendFailures?: number;
    /** 预置导出保存对话框结果；空队列默认返回 Documents 下的文件，`null` 表示取消。 */
    exportPathResults?: Array<string | null>;
    /** 预置撤销/重做状态；默认空栈。 */
    historyState?: HistoryStateView;
    /** 预置总图加载视图；默认空白设计工作区的初始总图。 */
    map?: Partial<MapLoadView>;
    /** 依次返回给 map.applyPatch 的结果；空队列时回显当前文档并递增 revision。 */
    mapPatchResults?: Array<Partial<MapPatchView>>;
    /** 预置节点历史；空时返回空数组。 */
    mapNodeHistoryResults?: MapNodeHistoryEntry[];
    /** 依次返回给 map.importJson 的结果；空队列时回显当前文档并递增 revision。 */
    mapImportResults?: Array<Partial<MapImportView>>;
}

/** 从公开配置生成最小模型目录；仅用于组件测试，不复制主进程的定价表。 */
export function buildFakeModelCatalog(config: ConfigSnapshot["config"]): ModelCatalogView {
    const entries: ModelCatalogEntryView[] = [];
    for (const [providerId, provider] of Object.entries(config.providers)) {
        if (!provider.enabled) {
            continue;
        }
        for (const modelId of provider.models) {
            const settings = provider.modelSettings[modelId];
            entries.push({
                providerId,
                providerType: provider.type,
                modelId,
                displayName: settings?.displayName ?? modelId,
                contextWindow: settings?.contextWindow ?? CONSERVATIVE_CONTEXT_WINDOW,
                contextSource: settings?.contextWindow ? "config" : "conservative",
                ...(settings?.maxOutputTokens !== undefined ? { maxOutputTokens: settings.maxOutputTokens } : {}),
                ...(settings?.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
                modalities: settings?.modalities ?? { input: ["text"], output: ["text"] },
                ...(settings?.pricing ? { pricing: settings.pricing } : {}),
                pricingSource: settings?.pricing ? "config" : "none",
            });
        }
    }

    const aliases: ModelCatalogView["aliases"] = {};
    const smart =
        entries.find((entry) => entry.providerId === config.defaultProvider && entry.modelId === config.defaultModel) ??
        entries[0];
    if (smart) {
        aliases.smart = { providerId: smart.providerId, modelId: smart.modelId };
        aliases.fast = { providerId: smart.providerId, modelId: smart.modelId };
    }
    return { entries, aliases, pricingUpdatedAt: "2025-10-01" };
}

function makeConfigSnapshot(): ConfigSnapshot {
    const config: ConfigSnapshot["config"] = {
        version: 1,
        defaultProvider: "hedu",
        defaultModel: "deepseek-v4-flash",
        providers: {
            hedu: {
                type: "openai-compatible",
                baseUrl: "https://token.example.com/v1",
                models: ["deepseek-v4-flash"],
                modelSettings: {
                    "deepseek-v4-flash": {
                        contextWindow: 1_000_000,
                        reasoningEffort: "max",
                        modalities: { input: ["text", "image"], output: ["text"] },
                    },
                },
                apiKeyEnv: "HEDU_API_KEY",
                enabled: true,
                apiKeyMasked: "sk-****test",
                apiKeySource: "keychain",
            },
        },
        permissions: { mode: "ask", allowPaths: [], allow: [], deny: [] },
        context: { compactAt: 0.75, toolResultMaxChars: 4000 },
        ui: { theme: "system", density: "comfortable", zoom: 1 },
        updates: { enabled: false, channel: "stable" },
        telemetry: false,
    };
    return {
        config,
        models: buildFakeModelCatalog(config),
        status: "loaded",
        readOnly: false,
        warnings: [],
    };
}

export function makeWorkspaceSummary(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
    return {
        id: "ws_test0001",
        name: "测试工作区",
        path: "C:\\design\\test",
        description: "",
        tags: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
        pathExists: true,
        nameConflict: false,
        pathHint: "test",
        nodeCount: 4,
        sessionCount: 0,
        ...overrides,
    };
}

export function makeWorkspaceDetail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
    const workspace = overrides.workspace === undefined ? makeWorkspaceSummary() : overrides.workspace;
    return {
        workspace,
        path: workspace?.path ?? "C:\\design\\test",
        name: workspace?.name ?? "测试工作区",
        metadataStatus: "loaded",
        readOnly: false,
        lockLost: false,
        reasons: [],
        trusted: true,
        needsInitialize: false,
        needsTrust: false,
        signals: { agentsFile: false, scripts: [] },
        lockHolder: null,
        warnings: [],
        mapOverview: { nodeCount: 4, functionCount: 0, entryCount: 0, tableCount: 0 },
        ...overrides,
    };
}

function ok<T>(data: T): IpcResult<T> {
    return { ok: true, data };
}

function fakePathKey(path: string): string {
    return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

export function makeSessionSummary(overrides: Partial<SessionSummaryView> = {}): SessionSummaryView {
    return {
        id: `ses_${"0".repeat(25)}1`,
        title: "新会话",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        mode: "build",
        messageCount: 0,
        lastSeq: 1,
        ...overrides,
    };
}

export function makeSessionDetail(overrides: Partial<SessionDetailView> = {}): SessionDetailView {
    return {
        meta: makeSessionSummary(overrides.meta),
        messages: [],
        tools: [],
        usage: { requests: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
        compactions: [],
        warnings: [],
        skippedLines: 0,
        readOnly: false,
        ...overrides,
    };
}

export function makeFakeMapDocument(overrides: Partial<MapDocument> = {}): MapDocument {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
    const node = (
        id: string,
        type: MapDocument["nodes"][string]["type"],
        name: string,
        parentId: string | null,
        order: number,
        fixed: boolean,
    ) => ({
        id,
        type,
        name,
        parentId,
        order,
        fixed,
        props: {},
        meta: { ...meta, tags: [] },
        createdAt: timestamp,
        updatedAt: timestamp,
    });
    return {
        schemaVersion: 3,
        revision: 0,
        rootId: "n_root",
        updatedAt: timestamp,
        nodes: {
            n_root: node("n_root", "project", "测试项目", null, 0, true),
            n_func: node("n_func", "functionModel", "功能模型", "n_root", 0, true),
            n_entry: node("n_entry", "entryModel", "入口模型", "n_root", 1, true),
            n_db: node("n_db", "dbModel", "库表模型", "n_root", 2, true),
            n_instances: node("n_instances", "instanceModel", "设计实例", "n_root", 3, true),
        },
        links: {},
        ...overrides,
    };
}

/** 模板形态：根 + 四个固定分支 + 3 功能菜单（引用模块/界面实例）+ 1 入口分组 + 1 连接/3 表。 */
export function makeFakeTemplateMapDocument(): MapDocument {
    const document = makeFakeMapDocument();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const meta = { code: "", status: "draft", version: "1.0", description: "", tags: [] };
    const add = (
        id: string,
        type: MapDocument["nodes"][string]["type"],
        name: string,
        parentId: string,
        order: number,
        props: Record<string, unknown> = {},
        code = "",
    ): void => {
        document.nodes[id] = {
            id,
            type,
            name,
            parentId,
            order,
            fixed: false,
            props,
            meta: { ...meta, code, tags: [] },
            createdAt: timestamp,
            updatedAt: timestamp,
        };
    };

    // 功能菜单引用独立的模块/界面实例。
    add("n_func_home", "functionGroup", "首页", "n_func", 0);
    add("n_module_home", "functionModule", "首页模块", "n_instances", 0, {}, "HomeController");
    add("n_func_home_module", "functionModuleRef", "首页模块", "n_func_home", 0, { instanceId: "n_module_home" });
    add("n_ui_home", "ui", "首页", "n_instances", 1, { route: "/" }, "HomePage");
    add("n_func_home_ui", "uiRef", "首页", "n_func_home", 1, { instanceId: "n_ui_home" });

    add("n_func_order", "functionGroup", "订单", "n_func", 1);
    add("n_module_order", "functionModule", "订单模块", "n_instances", 2, {}, "OrderController");
    add("n_func_order_module", "functionModuleRef", "订单模块", "n_func_order", 0, {
        instanceId: "n_module_order",
    });
    add("n_ui_order", "ui", "订单列表", "n_instances", 3, { route: "/orders" }, "OrderList");
    add("n_func_order_ui", "uiRef", "订单列表", "n_func_order", 1, { instanceId: "n_ui_order" });

    add("n_func_profile", "functionGroup", "我的", "n_func", 2);
    add("n_module_profile", "functionModule", "我的模块", "n_instances", 4, {}, "ProfileController");
    add("n_func_profile_module", "functionModuleRef", "我的模块", "n_func_profile", 0, {
        instanceId: "n_module_profile",
    });
    add("n_ui_profile", "ui", "我的", "n_instances", 5, { route: "/me" }, "ProfilePage");
    add("n_func_profile_ui", "uiRef", "我的", "n_func_profile", 1, { instanceId: "n_ui_profile" });

    add("n_entry_admin", "entryGroup", "管理后台", "n_entry", 0);
    add("n_entry_launch", "uiRef", "首页", "n_entry_admin", 0, { instanceId: "n_ui_home" });
    add("n_entry_detail", "uiRef", "订单列表", "n_entry_admin", 1, { instanceId: "n_ui_order" });

    add("n_db_main", "database", "主库", "n_db", 0, { dbms: "MYSQL", code: "main" });
    add("n_db_user", "table", "用户表", "n_db_main", 0, { physicalName: "t_user" }, "t_user");
    add("n_db_order", "table", "订单表", "n_db_main", 1, { physicalName: "t_order" }, "t_order");
    add("n_db_item", "table", "订单明细表", "n_db_main", 2, { physicalName: "t_order_item" }, "t_order_item");
    return document;
}

export function makeMapValidationReport(overrides: Partial<MapValidationReport> = {}): MapValidationReport {
    return {
        ok: true,
        strict: false,
        errors: [],
        warnings: [],
        counts: { nodes: 4, links: 0, byType: {}, errors: 0, warnings: 0 },
        ...overrides,
    };
}

function emptyMapDiff(): MapDiff {
    return {
        addedNodes: [],
        updatedNodes: [],
        removedNodes: [],
        addedLinks: [],
        updatedLinks: [],
        removedLinks: [],
    };
}

function applyConfigUpdate(snapshot: ConfigSnapshot, request: ConfigUpdateRequest): void {
    const config = snapshot.config;
    if (request.defaultProvider) {
        config.defaultProvider = request.defaultProvider;
    }
    if (request.defaultModel) {
        config.defaultModel = request.defaultModel;
    }
    for (const [providerId, patch] of Object.entries(request.providers ?? {})) {
        const provider = config.providers[providerId];
        if (!provider) {
            continue;
        }
        if (patch.type !== undefined) {
            provider.type = patch.type;
        }
        if (patch.baseUrl !== undefined) {
            if (patch.baseUrl === null || !patch.baseUrl) {
                provider.baseUrl = undefined;
            } else {
                provider.baseUrl = patch.baseUrl;
            }
        }
        if (patch.models !== undefined) {
            provider.models = [...patch.models];
        }
        if (patch.apiKeyEnv !== undefined) {
            if (patch.apiKeyEnv === null || !patch.apiKeyEnv) {
                provider.apiKeyEnv = undefined;
            } else {
                provider.apiKeyEnv = patch.apiKeyEnv;
            }
        }
        if (patch.enabled !== undefined) {
            provider.enabled = patch.enabled;
        }
    }
    if (request.permissions) {
        config.permissions = { ...config.permissions, ...request.permissions };
    }
    if (request.apiKey) {
        const provider = config.providers[request.apiKey.providerId];
        if (provider) {
            if (request.apiKey.action === "clear") {
                provider.apiKeySource = "none";
                provider.apiKeyMasked = null;
            } else {
                provider.apiKeySource = "keychain";
                provider.apiKeyMasked = "sk-****test";
            }
        }
    }
}

export function installFakeMindCodeApi(options: FakeMindCodeApiOptions = {}): FakeMindCodeApi {
    let preferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES, ...options.preferences };
    const config = options.config ?? makeConfigSnapshot();
    const workspaces = [...(options.workspaces ?? [])];
    const preferenceCalls: AppPreferencesPatch[] = [];
    const providerTestCalls: ProviderTestRequest[] = [];
    const configUpdateCalls: ConfigUpdateRequest[] = [];
    let diagnosticsCalls = 0;
    const prepareExampleCalls: PrepareExampleRequest[] = [];
    const createCalls: WorkspaceCreateRequest[] = [];
    const workspaceRemoveCalls: WorkspaceRemoveRequest[] = [];
    const directoryPickCalls: ChooseDirectoryRequest[] = [];
    const filePickCalls: ChooseFileRequest[] = [];
    const directoryPickResults = [...(options.directoryPickResults ?? [])];
    const filePickResults = [...(options.filePickResults ?? [])];
    const menuActions: Array<(action: AppMenuAction) => void> = [];
    const workspaceEvents: Array<(event: WorkspaceEvent) => void> = [];
    const showItemCalls: string[] = [];
    const sessionListCalls: SessionListRequest[] = [];
    const sessionCreateCalls: SessionCreateRequest[] = [];
    const sessionGetCalls: SessionGetRequest[] = [];
    const sessionSetModelCalls: SessionSetModelRequest[] = [];
    const sessionSetModeCalls: SessionSetModeRequest[] = [];
    const sessionRenameCalls: SessionRenameRequest[] = [];
    const sessionRemoveCalls: SessionRemoveRequest[] = [];
    const sessionExportCalls: SessionExportRequest[] = [];
    const sessionCompactCalls: SessionCompactRequest[] = [];
    const exportPathResults = [...(options.exportPathResults ?? [])];
    const searchFilesCalls: WorkspaceSearchFilesRequest[] = [];
    const searchNodesCalls: WorkspaceSearchNodesRequest[] = [];
    const describeFilesCalls: WorkspaceDescribeFilesRequest[] = [];
    const chatSendCalls: ChatSendRequest[] = [];
    const chatRegenerateCalls: ChatRegenerateRequest[] = [];
    const chatStopCalls: ChatStopRequest[] = [];
    const chatPermissionCalls: ChatRespondPermissionRequest[] = [];
    const historyStateCalls: HistoryRequest[] = [];
    const historyUndoCalls: HistoryRequest[] = [];
    const historyRedoCalls: HistoryRequest[] = [];
    const mapLoadCalls: MapLoadRequest[] = [];
    const mapApplyPatchCalls: MapApplyPatchRequest[] = [];
    const mapValidateCalls: MapValidateRequest[] = [];
    const mapHistoryCalls: MapHistoryRequest[] = [];
    const mapNodeHistoryCalls: MapNodeHistoryRequest[] = [];
    const mapRestoreCalls: MapRestoreRequest[] = [];
    const mapExportCalls: MapExportRequest[] = [];
    const mapImportCalls: MapImportRequest[] = [];
    let mapView: MapLoadView = {
        document: structuredClone(options.map?.document ?? makeFakeMapDocument()),
        validation: structuredClone(options.map?.validation ?? makeMapValidationReport()),
        readOnly: options.map?.readOnly ?? false,
    };
    const mapEvents: Array<(event: MapEvent) => void> = [];
    const mapPatchResults = [...(options.mapPatchResults ?? [])];
    const mapImportResults = [...(options.mapImportResults ?? [])];
    let mapRevision = mapView.document.revision;
    let historySnapshot: HistoryStateView = structuredClone(
        options.historyState ?? {
            canUndo: false,
            canRedo: false,
            entries: [],
            redoEntries: [],
        },
    );
    const chatEvents: Array<(event: ChatEvent) => void> = [];
    const fileSearchResults = [...(options.fileSearchResults ?? [])];
    const nodeSearchResults = [...(options.nodeSearchResults ?? [])];
    const describeFileResults = [...(options.describeFileResults ?? [])];
    let chatSendFailures = options.chatSendFailures ?? 0;
    const sessionDetails = new Map<string, SessionDetailView[]>();
    for (const [path, details] of Object.entries(options.sessions ?? {})) {
        sessionDetails.set(
            fakePathKey(path),
            details.map((detail) => structuredClone(detail)),
        );
    }
    let sessionCounter = 0;

    function sessionsAt(path: string): SessionDetailView[] {
        const key = fakePathKey(path);
        let list = sessionDetails.get(key);
        if (!list) {
            list = [];
            sessionDetails.set(key, list);
        }
        return list;
    }

    function nextSessionId(): string {
        sessionCounter += 1;
        return `ses_${String(sessionCounter).padStart(26, "0")}`;
    }

    function autoSessionTitle(text: string): string {
        const characters = Array.from(text.replace(/\s+/g, " ").trim());
        return characters.length <= 32 ? characters.join("") : `${characters.slice(0, 31).join("")}…`;
    }

    function findSession(workspacePath: string, sessionId: string): SessionDetailView | null {
        return sessionsAt(workspacePath).find((detail) => detail.meta.id === sessionId) ?? null;
    }

    const api: MindCodeApi = {
        ping: async (message = "") => ok({ ok: true, message, timestamp: new Date().toISOString() }),
        getInfo: async () =>
            ok({
                name: "MindCode",
                version: "0.1.0-test",
                platform: "win32",
                ipcVersion: IPC_VERSION,
                dataDir: "C:\\Users\\test\\.mindcode",
                electronVersion: "33.4.11",
                chromiumVersion: "130.0.6723.191",
                nodeVersion: "20.18.0",
                ...options.info,
            }),
        getPreferences: async () => ok({ ...preferences }),
        setPreferences: async (patch) => {
            preferenceCalls.push(patch);
            preferences = { ...preferences, ...patch };
            return ok({ ...preferences });
        },
        config: {
            get: async () => ok(structuredClone(config)),
            update: async (request) => {
                configUpdateCalls.push(request);
                applyConfigUpdate(config, request);
                config.models = buildFakeModelCatalog(config.config);
                return ok(structuredClone(config));
            },
            testProvider: async (request) => {
                providerTestCalls.push(request);
                return ok({
                    ok: true,
                    providerId: request.providerId,
                    model: request.model ?? config.config.defaultModel,
                    latencyMs: 42,
                    message: "连接正常，模型已返回流式内容。",
                    outputChars: 2,
                });
            },
        },
        chooseDirectory: async (request = {}) => {
            directoryPickCalls.push(request);
            return ok(directoryPickResults.shift() ?? null);
        },
        chooseFile: async (request = {}) => {
            filePickCalls.push(request);
            return ok(filePickResults.shift() ?? null);
        },
        app: {
            showItem: async (request) => {
                showItemCalls.push(request.path);
                return ok(undefined);
            },
            exportDiagnostics: async () => {
                diagnosticsCalls += 1;
                return ok("C:\\Users\\test\\Documents\\mindcode-diagnostics.zip");
            },
            prepareExample: async (request) => {
                prepareExampleCalls.push(request);
                return ok({
                    path: `C:\\Users\\test\\Documents\\MindCode Examples\\${request.name}`,
                    created: true,
                });
            },
            getPathForFile: (file) => {
                const value = file as { path?: string };
                return value.path ?? "";
            },
            onMenuAction: (listener) => {
                menuActions.push(listener);
                return () => {
                    const index = menuActions.indexOf(listener);
                    if (index >= 0) {
                        menuActions.splice(index, 1);
                    }
                };
            },
        },
        workspace: {
            list: async () => ok([...workspaces]),
            create: async (request: WorkspaceCreateRequest) => {
                createCalls.push(request);
                const summary = makeWorkspaceSummary({
                    id: "ws_created",
                    name: request.name ?? "新工作区",
                    path: request.path,
                    description: request.description ?? "",
                    tags: request.tags ?? [],
                });
                workspaces.unshift(summary);
                const template = request.template ?? "blank";
                if (template !== "blank" && options.map?.document === undefined) {
                    const document = makeFakeTemplateMapDocument();
                    mapView = {
                        document,
                        validation: makeMapValidationReport({
                            counts: { nodes: 20, links: 0, byType: {}, errors: 0, warnings: 0 },
                        }),
                        readOnly: false,
                    };
                    mapRevision = document.revision;
                }
                return ok(
                    makeWorkspaceDetail({
                        workspace: summary,
                        path: request.path,
                        name: summary.name,
                        mapOverview:
                            template === "blank"
                                ? { nodeCount: 4, functionCount: 0, entryCount: 0, tableCount: 0 }
                                : { nodeCount: 20, functionCount: 3, entryCount: 2, tableCount: 3 },
                    }),
                );
            },
            open: async (request) => {
                const index = workspaces.findIndex(
                    (workspace) => fakePathKey(workspace.path) === fakePathKey(request.target),
                );
                const summary = index >= 0 ? workspaces[index] : (workspaces[0] ?? null);
                if (summary && index > 0) {
                    workspaces.splice(index, 1);
                    workspaces.unshift(summary);
                }
                if (summary) {
                    summary.lastOpenedAt = new Date().toISOString();
                }
                return ok(
                    makeWorkspaceDetail({
                        workspace: summary,
                        path: summary?.path ?? request.target,
                        name: summary?.name ?? "测试工作区",
                    }),
                );
            },
            close: async () => ok(undefined),
            remove: async (request) => {
                workspaceRemoveCalls.push(request);
                const index = workspaces.findIndex((workspace) => workspace.id === request.id);
                if (index >= 0) {
                    workspaces.splice(index, 1);
                }
                return ok({ id: request.id, trashed: false, trashPath: null, warnings: [] });
            },
            rename: async (request) => {
                const index = workspaces.findIndex((workspace) => workspace.id === request.id);
                if (index < 0) {
                    return { ok: false, error: { code: "E_WS_NOT_FOUND", message: "找不到工作区" } };
                }
                workspaces[index] = { ...workspaces[index], name: request.name };
                return ok(workspaces[index]);
            },
            revokeTrust: async () => ok({ path: "C:\\design\\test", revoked: true }),
            searchFiles: async (request) => {
                searchFilesCalls.push(request);
                const query = (request.query ?? "").toLocaleLowerCase();
                const items = fileSearchResults.filter(
                    (entry) =>
                        !query ||
                        entry.name.toLocaleLowerCase().includes(query) ||
                        entry.path.toLocaleLowerCase().includes(query),
                );
                return ok(structuredClone(items.slice(0, request.limit ?? 50)));
            },
            searchNodes: async (request) => {
                searchNodesCalls.push(request);
                const query = (request.query ?? "").toLocaleLowerCase();
                const items = nodeSearchResults.filter(
                    (entry) =>
                        !query ||
                        [entry.name, entry.code, entry.path, entry.id].some((value) =>
                            value.toLocaleLowerCase().includes(query),
                        ),
                );
                return ok(structuredClone(items.slice(0, request.limit ?? 50)));
            },
            describeFiles: async (request) => {
                describeFilesCalls.push(request);
                const matched = request.paths
                    .map((path) =>
                        describeFileResults.find(
                            (entry) =>
                                path.endsWith(entry.path.replaceAll("/", "\\")) ||
                                path.endsWith(entry.path) ||
                                entry.path === path,
                        ),
                    )
                    .filter((entry): entry is WorkspaceFileEntryView => Boolean(entry));
                if (matched.length !== request.paths.length) {
                    return {
                        ok: false as const,
                        error: { code: "E_WS_NOT_FOUND", message: "找不到文件或目录" },
                    };
                }
                return ok(structuredClone(matched));
            },
            onEvent: (listener) => {
                workspaceEvents.push(listener);
                return () => {
                    const index = workspaceEvents.indexOf(listener);
                    if (index >= 0) {
                        workspaceEvents.splice(index, 1);
                    }
                };
            },
        },
        session: {
            list: async (request: SessionListRequest) => {
                sessionListCalls.push(request);
                const items = sessionsAt(request.workspacePath)
                    .map((detail) => detail.meta)
                    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
                return ok({ items, warnings: [], readOnly: false });
            },
            create: async (request: SessionCreateRequest) => {
                sessionCreateCalls.push(request);
                const now = new Date().toISOString();
                const detail = makeSessionDetail({
                    meta: makeSessionSummary({
                        id: nextSessionId(),
                        title: request.title ?? "新会话",
                        mode: request.mode ?? "build",
                        createdAt: now,
                        updatedAt: now,
                        lastSeq: 1,
                        ...(request.model ? { model: { ...request.model } } : {}),
                    }),
                });
                sessionsAt(request.workspacePath).unshift(detail);
                return ok(structuredClone(detail));
            },
            get: async (request: SessionGetRequest) => {
                sessionGetCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                return ok(structuredClone(detail));
            },
            setModel: async (request: SessionSetModelRequest) => {
                sessionSetModelCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                const meta: SessionSummaryView = {
                    ...detail.meta,
                    model: { ...request.model },
                    updatedAt: new Date().toISOString(),
                };
                detail.meta = meta;
                return ok(structuredClone(meta));
            },
            setMode: async (request: SessionSetModeRequest) => {
                sessionSetModeCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                const meta: SessionSummaryView = {
                    ...detail.meta,
                    mode: request.mode,
                    lastSeq: detail.meta.lastSeq + 1,
                    updatedAt: new Date().toISOString(),
                };
                detail.meta = meta;
                return ok(structuredClone(meta));
            },
            rename: async (request: SessionRenameRequest) => {
                sessionRenameCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                const meta: SessionSummaryView = {
                    ...detail.meta,
                    title: request.title,
                    updatedAt: new Date().toISOString(),
                };
                detail.meta = meta;
                return ok(structuredClone(meta));
            },
            remove: async (request: SessionRemoveRequest) => {
                sessionRemoveCalls.push(request);
                const list = sessionsAt(request.workspacePath);
                const index = list.findIndex((detail) => detail.meta.id === request.sessionId);
                if (index < 0) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                list.splice(index, 1);
                const result: SessionRemoveResult = {
                    sessionId: request.sessionId,
                    trashPath: `C:\\Users\\test\\.mindcode\\sessions\\.trash\\20260101-000000-${request.sessionId}`,
                };
                return ok(result);
            },
            exportSession: async (request: SessionExportRequest) => {
                sessionExportCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                const picked = exportPathResults.length > 0 ? exportPathResults.shift() : undefined;
                if (picked === null) {
                    return ok(null);
                }
                const result: SessionExportResult = {
                    path:
                        picked ??
                        `C:\\Users\\test\\Documents\\${detail.meta.title.replace(/[<>:"/\\|?*]/g, " ")}-${
                            request.format === "markdown" ? "md" : "json"
                        }`,
                    format: request.format,
                };
                return ok(result);
            },
            compact: async (request: SessionCompactRequest) => {
                sessionCompactCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                const userIndexes = detail.messages
                    .map((message, index) => (message.role === "user" ? index : -1))
                    .filter((index) => index >= 0);
                if (userIndexes.length < 3) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_INVALID", message: "至少需要 3 轮对话才能压缩上下文" },
                    };
                }
                const keepStart = userIndexes[userIndexes.length - 2] ?? 0;
                const oldMessages = detail.messages.slice(0, keepStart);
                const keepMessages = detail.messages.slice(keepStart);
                const fromSeq = oldMessages.at(-1)?.seq ?? 1;
                const at = new Date().toISOString();
                const compaction = {
                    seq: detail.meta.lastSeq + 1,
                    at,
                    fromSeq,
                    summary: [
                        "较早对话的压缩摘要。",
                        "",
                        "## 已确认事实",
                        ...oldMessages
                            .filter((message) => message.role === "user")
                            .slice(0, 4)
                            .map((message) => `- ${message.text.slice(0, 120)}`),
                        "",
                        "## 关键决策",
                        "- （无）",
                        "",
                        "## 未完成事项",
                        "- （无）",
                        "",
                        "## 相关文件",
                        "- （无）",
                        "",
                        "## 总图 revision",
                        "- 未记录",
                    ].join("\n"),
                    keepSeqs: keepMessages.map((message) => message.seq),
                    compactedMessages: oldMessages.length,
                };
                detail.compactions = [...detail.compactions, compaction];
                detail.meta = {
                    ...detail.meta,
                    lastSeq: compaction.seq,
                    updatedAt: at,
                };
                return ok({
                    compaction: structuredClone(compaction),
                    meta: structuredClone(detail.meta),
                });
            },
        },
        chat: {
            send: async (request) => {
                chatSendCalls.push(request);
                if (chatSendFailures > 0) {
                    chatSendFailures -= 1;
                    return {
                        ok: false as const,
                        error: { code: "E_CHAT_FAILED", message: "模拟发送失败" },
                    };
                }
                const detail = findSession(request.workspacePath, request.sessionId);
                if (!detail) {
                    return {
                        ok: false as const,
                        error: { code: "E_SESSION_NOT_FOUND", message: "找不到会话" },
                    };
                }
                const at = new Date().toISOString();
                const userMessage = {
                    seq: detail.meta.lastSeq + 1,
                    at,
                    role: "user" as const,
                    text: request.text,
                    ...(request.references && request.references.length > 0
                        ? {
                              references: request.references.map((reference) => ({
                                  kind: reference.kind,
                                  id: reference.id,
                                  label: reference.id.split(/[\\/]/).at(-1) ?? reference.id,
                                  detail: reference.id,
                              })),
                          }
                        : {}),
                };
                const meta: SessionSummaryView = {
                    ...detail.meta,
                    title:
                        detail.meta.messageCount === 0 && detail.meta.title === "新会话"
                            ? autoSessionTitle(request.text)
                            : detail.meta.title,
                    messageCount: detail.meta.messageCount + 1,
                    lastSeq: userMessage.seq,
                    updatedAt: at,
                    model: { ...request.model },
                };
                detail.messages = [...detail.messages, userMessage];
                detail.meta = meta;
                return ok({
                    turnId: request.turnId,
                    sessionId: request.sessionId,
                    userMessage,
                    meta: structuredClone(meta),
                });
            },
            stop: async (request) => {
                chatStopCalls.push(request);
                return ok(undefined);
            },
            regenerate: async (request) => {
                chatRegenerateCalls.push(request);
                const detail = findSession(request.workspacePath, request.sessionId);
                const last = detail?.messages.at(-1);
                if (!detail || !last || last.role !== "assistant") {
                    return {
                        ok: false as const,
                        error: { code: "E_CHAT_INVALID", message: "最后一条消息不是助手回复" },
                    };
                }
                const at = new Date().toISOString();
                const meta: SessionSummaryView = {
                    ...detail.meta,
                    messageCount: detail.meta.messageCount + 1,
                    lastSeq: detail.meta.lastSeq + 1,
                    updatedAt: at,
                    model: { ...request.model },
                };
                detail.meta = meta;
                return ok({
                    turnId: request.turnId,
                    sessionId: request.sessionId,
                    replacesSeq: last.seq,
                    meta: structuredClone(meta),
                });
            },
            respondPermission: async (request) => {
                chatPermissionCalls.push(request);
                return ok(undefined);
            },
            onEvent: (listener) => {
                chatEvents.push(listener);
                return () => {
                    const index = chatEvents.indexOf(listener);
                    if (index >= 0) {
                        chatEvents.splice(index, 1);
                    }
                };
            },
        },
        history: {
            state: async (request: HistoryRequest) => {
                historyStateCalls.push(request);
                return ok(structuredClone(historySnapshot));
            },
            undo: async (request: HistoryRequest) => {
                historyUndoCalls.push(request);
                const result: HistoryActionResult = { state: structuredClone(historySnapshot) };
                return ok(result);
            },
            redo: async (request: HistoryRequest) => {
                historyRedoCalls.push(request);
                const result: HistoryActionResult = { state: structuredClone(historySnapshot) };
                return ok(result);
            },
        },
        map: {
            load: async (request: MapLoadRequest) => {
                mapLoadCalls.push(request);
                return ok(structuredClone(mapView));
            },
            applyPatch: async (request: MapApplyPatchRequest) => {
                mapApplyPatchCalls.push(request);
                const preset = mapPatchResults.shift();
                const document = structuredClone(preset?.document ?? mapView.document);
                document.revision = preset?.revision ?? mapRevision + 1;
                const errors = preset?.errors ?? [];
                const warnings = preset?.warnings ?? [];
                const view: MapPatchView = {
                    revision: document.revision,
                    document,
                    diff: preset?.diff ?? emptyMapDiff(),
                    errors,
                    warnings,
                    actor: preset?.actor ?? "user",
                    ...((preset?.message ?? request.message) ? { message: preset?.message ?? request.message } : {}),
                };
                mapRevision = document.revision;
                mapView = {
                    ...mapView,
                    document,
                    validation: makeMapValidationReport({
                        ok: errors.length === 0,
                        strict: mapView.validation.strict,
                        errors,
                        warnings,
                        counts: {
                            ...mapView.validation.counts,
                            nodes: Object.keys(document.nodes).length,
                            links: Object.keys(document.links).length,
                            errors: errors.length,
                            warnings: warnings.length,
                        },
                    }),
                };
                return ok(view);
            },
            validate: async (request: MapValidateRequest) => {
                mapValidateCalls.push(request);
                return ok(structuredClone({ ...mapView.validation, strict: request.strict ?? false }));
            },
            history: async (request: MapHistoryRequest) => {
                mapHistoryCalls.push(request);
                const limit = request.limit ?? 50;
                const items: MapRevisionSummaryView[] = [];
                for (let revision = mapRevision; revision >= 0 && items.length < limit; revision -= 1) {
                    items.push({
                        revision,
                        createdAt: mapView.document.updatedAt,
                        actor: revision === 0 ? "system" : "user",
                        label: revision === 0 ? "初始总图" : `修改至 rev ${revision}`,
                        nodeCount: Object.keys(mapView.document.nodes).length,
                        linkCount: Object.keys(mapView.document.links).length,
                        changedNodes: 0,
                        changedLinks: 0,
                    });
                }
                return ok(items);
            },
            nodeHistory: async (request: MapNodeHistoryRequest) => {
                mapNodeHistoryCalls.push(request);
                const limit = request.limit ?? 50;
                return ok(structuredClone((options.mapNodeHistoryResults ?? []).slice(0, limit)));
            },
            restore: async (request: MapRestoreRequest) => {
                mapRestoreCalls.push(request);
                const document = structuredClone(mapView.document);
                document.revision = mapRevision + 1;
                mapRevision = document.revision;
                mapView = { ...mapView, document };
                return ok({
                    revision: document.revision,
                    document,
                    diff: emptyMapDiff(),
                    errors: [],
                    warnings: [],
                    actor: "user",
                    message: `恢复到 rev ${request.revision}`,
                });
            },
            export: async (request: MapExportRequest) => {
                mapExportCalls.push(request);
                const extensions: Record<MapExportRequest["format"], string> = {
                    json: "json",
                    markdown: "md",
                    mermaid: "mmd",
                    ddl: "sql",
                    png: "png",
                };
                const table = request.tableId ? mapView.document.nodes[request.tableId] : undefined;
                const tableSegment =
                    table && typeof table.props.physicalName === "string" && table.props.physicalName.trim()
                        ? `-${table.props.physicalName.trim()}`
                        : "";
                const scopeSegment =
                    request.format !== "json" && request.scope && request.scope !== "all" ? `-${request.scope}` : "";
                const suffix = tableSegment || scopeSegment;
                const fileName = `map-rev${mapRevision}${suffix}.${extensions[request.format]}`;
                const relativePath = request.outPath ?? `design/exports/${fileName}`;
                const view: MapExportView = {
                    path: `C:\\Users\\test\\projects\\demo\\${relativePath.replaceAll("/", "\\")}`,
                    relativePath,
                    format: request.format,
                    ...(request.scope ? { scope: request.scope } : {}),
                    bytes: request.format === "png" ? 2048 : 128,
                    fileName,
                    warnings: mapView.validation.warnings.length,
                };
                return ok(view);
            },
            importJson: async (request: MapImportRequest) => {
                mapImportCalls.push(request);
                const preset = mapImportResults.shift();
                const document = structuredClone(preset?.document ?? mapView.document);
                document.revision = preset?.revision ?? mapRevision + 1;
                const view: MapImportView = {
                    revision: document.revision,
                    document,
                    diff: preset?.diff ?? emptyMapDiff(),
                    errors: preset?.errors ?? [],
                    warnings: preset?.warnings ?? [],
                    actor: "user",
                    sourcePath: request.filePath,
                    ...(preset?.message ? { message: preset.message } : {}),
                };
                mapRevision = document.revision;
                mapView = {
                    ...mapView,
                    document,
                    validation: makeMapValidationReport({
                        ok: view.errors.length === 0,
                        strict: mapView.validation.strict,
                        errors: view.errors,
                        warnings: view.warnings,
                        counts: {
                            ...mapView.validation.counts,
                            nodes: Object.keys(document.nodes).length,
                            links: Object.keys(document.links).length,
                            errors: view.errors.length,
                            warnings: view.warnings.length,
                        },
                    }),
                };
                return ok(view);
            },
            onEvent: (listener) => {
                mapEvents.push(listener);
                return () => {
                    const index = mapEvents.indexOf(listener);
                    if (index >= 0) {
                        mapEvents.splice(index, 1);
                    }
                };
            },
        },
    };

    Object.defineProperty(window, "mindcode", { value: api, configurable: true, writable: true });

    return {
        api,
        get preferences() {
            return preferences;
        },
        config,
        workspaces,
        preferenceCalls,
        providerTestCalls,
        configUpdateCalls,
        get diagnosticsCalls() {
            return diagnosticsCalls;
        },
        prepareExampleCalls,
        createCalls,
        workspaceRemoveCalls,
        directoryPickCalls,
        filePickCalls,
        menuActions,
        workspaceEvents,
        showItemCalls,
        sessionListCalls,
        sessionCreateCalls,
        sessionGetCalls,
        sessionSetModelCalls,
        sessionSetModeCalls,
        sessionRenameCalls,
        sessionRemoveCalls,
        sessionExportCalls,
        sessionCompactCalls,
        searchFilesCalls,
        searchNodesCalls,
        describeFilesCalls,
        chatSendCalls,
        chatRegenerateCalls,
        chatStopCalls,
        chatPermissionCalls,
        historyStateCalls,
        historyUndoCalls,
        historyRedoCalls,
        mapLoadCalls,
        mapApplyPatchCalls,
        mapValidateCalls,
        mapHistoryCalls,
        mapNodeHistoryCalls,
        mapRestoreCalls,
        mapExportCalls,
        mapImportCalls,
        chatEvents,
        sessionDetails,
        setHistoryState(state) {
            historySnapshot = structuredClone(state);
        },
        emitMapEvent(event) {
            for (const listener of mapEvents) {
                listener(event);
            }
        },
        emitMenuAction(action) {
            for (const listener of menuActions) {
                listener(action);
            }
        },
        emitChatEvent(event) {
            for (const listener of chatEvents) {
                listener(event);
            }
        },
    };
}

export function removeFakeMindCodeApi(): void {
    Reflect.deleteProperty(window, "mindcode");
}

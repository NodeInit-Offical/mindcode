import {
    type AppInfo,
    type AppPreferences,
    type AppPreferencesPatch,
    type ChatRegenerateRequest,
    type ChatRespondPermissionRequest,
    type ChatSendRequest,
    type ChatStopRequest,
    type ChooseDirectoryRequest,
    type ChooseFileRequest,
    type ConfigUpdateRequest,
    type HistoryRequest,
    IPC_CHANNELS,
    type MapApplyPatchRequest,
    type MapExportRequest,
    type MapHistoryRequest,
    type MapImportRequest,
    type MapLoadRequest,
    type MapNodeHistoryRequest,
    type MapRestoreRequest,
    type MapValidateRequest,
    type PingResponse,
    type PrepareExampleRequest,
    type PrepareExampleResult,
    type ProviderTestRequest,
    type ProviderTestResult,
    type SessionCompactRequest,
    type SessionCreateRequest,
    type SessionExportRequest,
    type SessionExportResult,
    type SessionGetRequest,
    type SessionListRequest,
    type SessionRemoveRequest,
    type SessionRenameRequest,
    type SessionSetModeRequest,
    type SessionSetModelRequest,
    type ShowItemRequest,
    type WorkspaceDescribeFilesRequest,
    type WorkspaceSearchFilesRequest,
    type WorkspaceSearchNodesRequest,
} from "../../shared/ipc";
import {
    chatRegenerateRequestSchema,
    chatRespondPermissionRequestSchema,
    chatSendRequestSchema,
    chatStopRequestSchema,
    chooseDirectoryRequestSchema,
    chooseFileRequestSchema,
    configGetRequestSchema,
    configTestProviderRequestSchema,
    configUpdateRequestSchema,
    exportDiagnosticsRequestSchema,
    getInfoRequestSchema,
    historyRequestSchema,
    mapApplyPatchRequestSchema,
    mapExportRequestSchema,
    mapHistoryRequestSchema,
    mapImportRequestSchema,
    mapLoadRequestSchema,
    mapNodeHistoryRequestSchema,
    mapRestoreRequestSchema,
    mapValidateRequestSchema,
    pingRequestSchema,
    prepareExampleRequestSchema,
    sessionCompactRequestSchema,
    sessionCreateRequestSchema,
    sessionExportRequestSchema,
    sessionGetRequestSchema,
    sessionListRequestSchema,
    sessionRemoveRequestSchema,
    sessionRenameRequestSchema,
    sessionSetModeRequestSchema,
    sessionSetModelRequestSchema,
    setPreferencesRequestSchema,
    showItemRequestSchema,
    workspaceCloseRequestSchema,
    workspaceCreateRequestSchema,
    workspaceDescribeFilesRequestSchema,
    workspaceListRequestSchema,
    workspaceOpenRequestSchema,
    workspaceRemoveRequestSchema,
    workspaceRenameRequestSchema,
    workspaceRevokeTrustRequestSchema,
    workspaceSearchFilesRequestSchema,
    workspaceSearchNodesRequestSchema,
} from "../../shared/ipc-schemas";
import type { ChatBridge } from "../chat";
import type { ConfigBridge } from "../config/bridge";
import type { HistoryBridge } from "../history";
import type { MapBridge } from "../map";
import type { SessionBridge } from "../sessions";
import type { WorkspaceBridge } from "../workspace/bridge";
import { type IpcRouter, createIpcRouter } from "./router";

export interface IpcServices {
    workspace: WorkspaceBridge;
    config: ConfigBridge;
    session: SessionBridge;
    chat: ChatBridge;
    history: HistoryBridge;
    map: MapBridge;
    appInfo: AppInfo;
    preferences: {
        read(): AppPreferences;
        update(patch: AppPreferencesPatch): AppPreferences;
    };
    chooseDirectory(request: ChooseDirectoryRequest): Promise<string | null>;
    chooseFile(request: ChooseFileRequest): Promise<string | null>;
    showItem(request: ShowItemRequest): void;
    exportDiagnostics(): Promise<string | null>;
    prepareExample(request: PrepareExampleRequest): PrepareExampleResult;
    exportSession(request: SessionExportRequest): Promise<SessionExportResult | null>;
}

/** 注册主进程 IPC 通道；工作区服务桥负责会话与锁。 */
export function registerIpc(services: IpcServices): IpcRouter {
    const router = createIpcRouter();

    router.handle(IPC_CHANNELS.ping, pingRequestSchema, (request): PingResponse => {
        return {
            ok: true,
            message: `pong: ${request.message || "empty"}`,
            timestamp: new Date().toISOString(),
        };
    });

    router.handle(IPC_CHANNELS.getInfo, getInfoRequestSchema, () => services.appInfo);

    router.handle(IPC_CHANNELS.getPreferences, getInfoRequestSchema, () => services.preferences.read());

    router.handle(IPC_CHANNELS.setPreferences, setPreferencesRequestSchema, (request) => {
        return services.preferences.update(request);
    });

    router.handle(IPC_CHANNELS.configGet, configGetRequestSchema, () => services.config.getSnapshot());

    router.handle(IPC_CHANNELS.configUpdate, configUpdateRequestSchema, (request) => {
        return services.config.update(request as ConfigUpdateRequest);
    });

    router.handle(
        IPC_CHANNELS.configTestProvider,
        configTestProviderRequestSchema,
        (request): Promise<ProviderTestResult> => services.config.testProvider(request as ProviderTestRequest),
    );

    router.handle(IPC_CHANNELS.chooseDirectory, chooseDirectoryRequestSchema, (request) => {
        return services.chooseDirectory(request);
    });

    router.handle(IPC_CHANNELS.chooseFile, chooseFileRequestSchema, (request) => {
        return services.chooseFile(request);
    });

    router.handle(IPC_CHANNELS.showItem, showItemRequestSchema, (request) => {
        services.showItem(request);
        return undefined;
    });

    router.handle(IPC_CHANNELS.exportDiagnostics, exportDiagnosticsRequestSchema, () => {
        return services.exportDiagnostics();
    });

    router.handle(IPC_CHANNELS.prepareExample, prepareExampleRequestSchema, (request) => {
        return services.prepareExample(request);
    });

    router.handle(IPC_CHANNELS.workspaceList, workspaceListRequestSchema, (request) => {
        return services.workspace.list(request);
    });

    router.handle(IPC_CHANNELS.workspaceCreate, workspaceCreateRequestSchema, (request) => {
        return services.workspace.create(request);
    });

    router.handle(IPC_CHANNELS.workspaceOpen, workspaceOpenRequestSchema, (request) => {
        return services.workspace.open(request.target, { trust: request.trust });
    });

    router.handle(IPC_CHANNELS.workspaceClose, workspaceCloseRequestSchema, (request) => {
        services.workspace.close(request.path);
        return undefined;
    });

    router.handle(IPC_CHANNELS.workspaceRemove, workspaceRemoveRequestSchema, (request) => {
        return services.workspace.remove(request);
    });

    router.handle(IPC_CHANNELS.workspaceRename, workspaceRenameRequestSchema, (request) => {
        return services.workspace.rename(request);
    });

    router.handle(IPC_CHANNELS.workspaceRevokeTrust, workspaceRevokeTrustRequestSchema, (request) => {
        return services.workspace.revokeTrust(request);
    });

    router.handle(IPC_CHANNELS.workspaceSearchFiles, workspaceSearchFilesRequestSchema, (request) => {
        return services.workspace.searchFiles(request as WorkspaceSearchFilesRequest);
    });

    router.handle(IPC_CHANNELS.workspaceSearchNodes, workspaceSearchNodesRequestSchema, (request) => {
        return services.workspace.searchNodes(request as WorkspaceSearchNodesRequest);
    });

    router.handle(IPC_CHANNELS.workspaceDescribeFiles, workspaceDescribeFilesRequestSchema, (request) => {
        return services.workspace.describeFiles(request as WorkspaceDescribeFilesRequest);
    });

    router.handle(IPC_CHANNELS.sessionList, sessionListRequestSchema, (request) => {
        return services.session.list(request as SessionListRequest);
    });

    router.handle(IPC_CHANNELS.sessionCreate, sessionCreateRequestSchema, (request) => {
        return services.session.create(request as SessionCreateRequest);
    });

    router.handle(IPC_CHANNELS.sessionGet, sessionGetRequestSchema, (request) => {
        return services.session.get(request as SessionGetRequest);
    });

    router.handle(IPC_CHANNELS.sessionSetModel, sessionSetModelRequestSchema, (request) => {
        return services.session.setModel(request as SessionSetModelRequest);
    });

    router.handle(IPC_CHANNELS.sessionRename, sessionRenameRequestSchema, (request) => {
        return services.session.rename(request as SessionRenameRequest);
    });

    router.handle(IPC_CHANNELS.sessionRemove, sessionRemoveRequestSchema, (request) => {
        return services.session.remove(request as SessionRemoveRequest);
    });

    router.handle(IPC_CHANNELS.sessionExport, sessionExportRequestSchema, (request) => {
        return services.exportSession(request as SessionExportRequest);
    });

    router.handle(IPC_CHANNELS.sessionCompact, sessionCompactRequestSchema, (request) => {
        return services.session.compact(request as SessionCompactRequest);
    });

    router.handle(IPC_CHANNELS.chatSend, chatSendRequestSchema, (request) => {
        return services.chat.send(request as ChatSendRequest);
    });

    router.handle(IPC_CHANNELS.chatRegenerate, chatRegenerateRequestSchema, (request) => {
        return services.chat.regenerate(request as ChatRegenerateRequest);
    });

    router.handle(IPC_CHANNELS.chatStop, chatStopRequestSchema, (request) => {
        services.chat.stop((request as ChatStopRequest).turnId);
        return undefined;
    });

    router.handle(IPC_CHANNELS.chatRespondPermission, chatRespondPermissionRequestSchema, (request) => {
        const { requestId, decision, reason, selectedOpIndexes } = request as ChatRespondPermissionRequest;
        services.chat.respondPermission(requestId, decision, reason, selectedOpIndexes);
        return undefined;
    });

    router.handle(IPC_CHANNELS.sessionSetMode, sessionSetModeRequestSchema, (request) => {
        return services.session.setMode(request as SessionSetModeRequest);
    });

    router.handle(IPC_CHANNELS.historyState, historyRequestSchema, (request) => {
        return services.history.state(request as HistoryRequest);
    });

    router.handle(IPC_CHANNELS.historyUndo, historyRequestSchema, (request) => {
        return services.history.undo(request as HistoryRequest);
    });

    router.handle(IPC_CHANNELS.historyRedo, historyRequestSchema, (request) => {
        return services.history.redo(request as HistoryRequest);
    });

    router.handle(IPC_CHANNELS.mapLoad, mapLoadRequestSchema, (request) => {
        return services.map.load(request as MapLoadRequest);
    });

    router.handle(IPC_CHANNELS.mapApplyPatch, mapApplyPatchRequestSchema, (request) => {
        return services.map.applyPatch(request as MapApplyPatchRequest);
    });

    router.handle(IPC_CHANNELS.mapValidate, mapValidateRequestSchema, (request) => {
        return services.map.validate(request as MapValidateRequest);
    });

    router.handle(IPC_CHANNELS.mapHistory, mapHistoryRequestSchema, (request) => {
        return services.map.history(request as MapHistoryRequest);
    });

    router.handle(IPC_CHANNELS.mapNodeHistory, mapNodeHistoryRequestSchema, (request) => {
        return services.map.nodeHistory(request as MapNodeHistoryRequest);
    });

    router.handle(IPC_CHANNELS.mapRestore, mapRestoreRequestSchema, (request) => {
        return services.map.restore(request as MapRestoreRequest);
    });

    router.handle(IPC_CHANNELS.mapExport, mapExportRequestSchema, (request) => {
        return services.map.export(request as MapExportRequest);
    });

    router.handle(IPC_CHANNELS.mapImport, mapImportRequestSchema, (request) => {
        return services.map.importJson(request as MapImportRequest);
    });

    return router;
}

export type { IpcRouter };

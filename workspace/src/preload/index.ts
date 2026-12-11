import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
    IPC_CHANNELS,
    type IpcInvokeChannel,
    type IpcRequest,
    type IpcResponse,
    type IpcResult,
    type MindCodeApi,
} from "../shared/ipc";
import { subscribeIpcEvent } from "../shared/ipc-events";

function invoke<K extends IpcInvokeChannel>(channel: K, request?: IpcRequest<K>): Promise<IpcResult<IpcResponse<K>>> {
    return ipcRenderer.invoke(channel, request);
}

const api: MindCodeApi = {
    ping: (message = "") => invoke(IPC_CHANNELS.ping, { message }),
    getInfo: () => invoke(IPC_CHANNELS.getInfo),
    getPreferences: () => invoke(IPC_CHANNELS.getPreferences),
    setPreferences: (patch) => invoke(IPC_CHANNELS.setPreferences, patch),
    config: {
        get: () => invoke(IPC_CHANNELS.configGet),
        update: (request) => invoke(IPC_CHANNELS.configUpdate, request),
        testProvider: (request) => invoke(IPC_CHANNELS.configTestProvider, request),
    },
    chooseDirectory: (request = {}) => invoke(IPC_CHANNELS.chooseDirectory, request),
    chooseFile: (request = {}) => invoke(IPC_CHANNELS.chooseFile, request),
    app: {
        showItem: (request) => invoke(IPC_CHANNELS.showItem, request),
        exportDiagnostics: () => invoke(IPC_CHANNELS.exportDiagnostics),
        prepareExample: (request) => invoke(IPC_CHANNELS.prepareExample, request),
        getPathForFile: (file) => webUtils.getPathForFile(file as File),
        onMenuAction: (listener) => subscribeIpcEvent(ipcRenderer, IPC_CHANNELS.menuAction, listener),
    },
    workspace: {
        list: (request = {}) => invoke(IPC_CHANNELS.workspaceList, request),
        create: (request) => invoke(IPC_CHANNELS.workspaceCreate, request),
        open: (request) => invoke(IPC_CHANNELS.workspaceOpen, request),
        close: (request) => invoke(IPC_CHANNELS.workspaceClose, request),
        remove: (request) => invoke(IPC_CHANNELS.workspaceRemove, request),
        rename: (request) => invoke(IPC_CHANNELS.workspaceRename, request),
        revokeTrust: (request) => invoke(IPC_CHANNELS.workspaceRevokeTrust, request),
        searchFiles: (request) => invoke(IPC_CHANNELS.workspaceSearchFiles, request),
        searchNodes: (request) => invoke(IPC_CHANNELS.workspaceSearchNodes, request),
        describeFiles: (request) => invoke(IPC_CHANNELS.workspaceDescribeFiles, request),
        onEvent: (listener) => subscribeIpcEvent(ipcRenderer, IPC_CHANNELS.workspaceEvent, listener),
    },
    session: {
        list: (request) => invoke(IPC_CHANNELS.sessionList, request),
        create: (request) => invoke(IPC_CHANNELS.sessionCreate, request),
        get: (request) => invoke(IPC_CHANNELS.sessionGet, request),
        setModel: (request) => invoke(IPC_CHANNELS.sessionSetModel, request),
        rename: (request) => invoke(IPC_CHANNELS.sessionRename, request),
        remove: (request) => invoke(IPC_CHANNELS.sessionRemove, request),
        exportSession: (request) => invoke(IPC_CHANNELS.sessionExport, request),
        compact: (request) => invoke(IPC_CHANNELS.sessionCompact, request),
        setMode: (request) => invoke(IPC_CHANNELS.sessionSetMode, request),
    },
    chat: {
        send: (request) => invoke(IPC_CHANNELS.chatSend, request),
        regenerate: (request) => invoke(IPC_CHANNELS.chatRegenerate, request),
        stop: (request) => invoke(IPC_CHANNELS.chatStop, request),
        respondPermission: (request) => invoke(IPC_CHANNELS.chatRespondPermission, request),
        onEvent: (listener) => subscribeIpcEvent(ipcRenderer, IPC_CHANNELS.chatEvent, listener),
    },
    history: {
        state: (request) => invoke(IPC_CHANNELS.historyState, request),
        undo: (request) => invoke(IPC_CHANNELS.historyUndo, request),
        redo: (request) => invoke(IPC_CHANNELS.historyRedo, request),
    },
    map: {
        load: (request) => invoke(IPC_CHANNELS.mapLoad, request),
        applyPatch: (request) => invoke(IPC_CHANNELS.mapApplyPatch, request),
        validate: (request) => invoke(IPC_CHANNELS.mapValidate, request),
        history: (request) => invoke(IPC_CHANNELS.mapHistory, request),
        nodeHistory: (request) => invoke(IPC_CHANNELS.mapNodeHistory, request),
        restore: (request) => invoke(IPC_CHANNELS.mapRestore, request),
        export: (request) => invoke(IPC_CHANNELS.mapExport, request),
        importJson: (request) => invoke(IPC_CHANNELS.mapImport, request),
        onEvent: (listener) => subscribeIpcEvent(ipcRenderer, IPC_CHANNELS.mapEvent, listener),
    },
};

contextBridge.exposeInMainWorld("mindcode", api);

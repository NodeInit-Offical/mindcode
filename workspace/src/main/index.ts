import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { release as osRelease } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, type OpenDialogOptions, app, dialog, screen, session, shell } from "electron";
import { createDiagnosticsArchive } from "../core/diagnostics";
import { createDefaultToolRegistry } from "../core/tools";
import {
    type AppInfo,
    type ChooseDirectoryRequest,
    type ChooseFileRequest,
    IPC_CHANNELS,
    IPC_VERSION,
    type PrepareExampleRequest,
    type PrepareExampleResult,
    type SessionExportRequest,
    type SessionExportResult,
    type ShowItemRequest,
} from "../shared/ipc";
import { ChatBridge } from "./chat";
import { ConfigBridge } from "./config/bridge";
import { prepareExample } from "./examples";
import { HistoryBridge } from "./history";
import { registerIpc } from "./ipc";
import { MapBridge } from "./map";
import { installAppMenu } from "./menu";
import { PermissionBroker } from "./permissions";
import { readPreferences, resolvePreferencesPath, updatePreferences } from "./preferences";
import { electronSecretCipher } from "./secret-storage";
import { isExternalUrlAllowed, shouldAllowNavigation } from "./security";
import { SessionBridge } from "./sessions";
import {
    WINDOW_DEFAULTS,
    type WindowBounds,
    type WindowState,
    normalizeWindowBounds,
    readUiState,
    resolveMindCodeHome,
    resolveUiStatePath,
    snapshotWindowState,
    writeUiState,
} from "./window-state";
import { WorkspaceBridge } from "./workspace";

const APP_ID = "com.mindcode.desktop";
const mindCodeHome = resolveMindCodeHome();
const uiStatePath = resolveUiStatePath(mindCodeHome);
const preferencesPath = resolvePreferencesPath(mindCodeHome);
const usesCustomHome = Boolean(process.env.MINDCODE_HOME?.trim());
// T0-05 性能 spike 入口；仅显式设置时启用，生产默认仍加载 App 外壳。
const spikeView = process.env.MINDCODE_SPIKE_VIEW === "canvas-spike" ? "canvas-spike" : null;
/** 当前界面缩放；新窗口沿用，配置中的 ui.zoom 在启动时恢复。 */
let appZoomFactor = 1;

if (usesCustomHome) {
    try {
        const userDataPath = join(mindCodeHome, "user-data");
        mkdirSync(userDataPath, { recursive: true });
        app.setPath("userData", userDataPath);
    } catch (error) {
        console.warn("[mindcode] MINDCODE_HOME 不可用，回退默认 userData", error);
    }
}

// 自动化测试窗口常被开发工具遮挡；除 backgroundThrottling 外，Chromium 还会对遮挡窗口
// 降低渲染/Worker 优先级，导致 1000 节点布局与平移采样出现 1–3fps 或 3s 以上的假失败。
// 仅测试环境关闭遮挡降级，生产保持默认。
if (process.env.MINDCODE_TEST === "1") {
    app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
    app.commandLine.appendSwitch("disable-renderer-backgrounding");
    app.commandLine.appendSwitch("disable-background-timer-throttling");
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

function openExternalUrl(url: string): void {
    if (!isExternalUrlAllowed(url)) {
        return;
    }
    void shell.openExternal(url).catch(() => undefined);
}

function readWindowState(): WindowState | null {
    return readUiState(uiStatePath)?.window ?? null;
}

function trackWindowState(window: BrowserWindow): void {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const snapshot = (): WindowState =>
        snapshotWindowState(
            () => window.getBounds() as WindowBounds,
            () => window.getNormalBounds() as WindowBounds,
            () => window.isMaximized(),
            () => window.isFullScreen(),
        );

    const flush = (): void => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        if (window.isDestroyed()) {
            return;
        }
        try {
            writeUiState(uiStatePath, snapshot());
        } catch (error) {
            console.warn("[mindcode] 窗口状态保存失败", error);
        }
    };

    const schedule = (): void => {
        if (timer) {
            clearTimeout(timer);
        }
        timer = setTimeout(flush, 300);
    };

    window.on("resize", schedule);
    window.on("move", schedule);
    window.on("maximize", schedule);
    window.on("unmaximize", schedule);
    window.on("close", flush);
}

function createWindow(): BrowserWindow {
    const saved = readWindowState();
    const displays = screen.getAllDisplays().map((display) => display.workArea);
    const bounds = normalizeWindowBounds(saved?.bounds, displays);

    const window = new BrowserWindow({
        ...bounds,
        minWidth: WINDOW_DEFAULTS.minWidth,
        minHeight: WINDOW_DEFAULTS.minHeight,
        show: false,
        title: "MindCode",
        backgroundColor: "#0f1115",
        webPreferences: {
            preload: join(__dirname, "../preload/index.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            webviewTag: false,
            spellcheck: true,
            // 自动化测试窗口可能被遮挡；禁用后台节流，避免画布性能采样失真。生产保持默认。
            backgroundThrottling: process.env.MINDCODE_TEST !== "1",
        },
    });

    window.webContents.setZoomFactor(appZoomFactor);

    const devUrl = process.env.ELECTRON_RENDERER_URL;
    const rendererFile = join(__dirname, "../renderer/index.html");
    const appUrl = devUrl ?? pathToFileURL(rendererFile).href;

    if (saved?.maximized) {
        window.maximize();
    }

    window.once("ready-to-show", () => {
        window.show();
    });

    window.webContents.on("will-navigate", (event, url) => {
        if (!shouldAllowNavigation(url, appUrl)) {
            event.preventDefault();
        }
    });

    window.webContents.on("will-redirect", (event, url) => {
        if (!shouldAllowNavigation(url, appUrl)) {
            event.preventDefault();
        }
    });

    if (devUrl) {
        const url = new URL(devUrl);
        if (spikeView) {
            url.searchParams.set("view", spikeView);
        }
        void window.loadURL(url.toString());
    } else {
        void window.loadFile(rendererFile, spikeView ? { query: { view: spikeView } } : undefined);
    }

    trackWindowState(window);
    return window;
}

if (!hasSingleInstanceLock) {
    app.quit();
} else {
    let mainWindow: BrowserWindow | null = null;

    const broadcast = (channel: string, payload: unknown): void => {
        for (const window of BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed()) {
                window.webContents.send(channel, payload);
            }
        }
    };

    let sessionBridge: SessionBridge | null = null;
    let chatBridge: ChatBridge | null = null;

    const workspaceBridge = new WorkspaceBridge({
        home: mindCodeHome,
        emit: (event) => {
            if (event.type === "closed") {
                chatBridge?.abortWorkspace(event.path);
                sessionBridge?.forget(event.path);
                historyBridge.forget(event.path);
            }
            broadcast(IPC_CHANNELS.workspaceEvent, event);
        },
    });
    const configBridge = new ConfigBridge({
        home: mindCodeHome,
        env: process.env,
        cipher: electronSecretCipher,
    });
    const historyBridge = new HistoryBridge({
        workspace: workspaceBridge,
        onChange: (event) => {
            if (event.kind !== "map") {
                return;
            }
            broadcast(IPC_CHANNELS.mapEvent, {
                type: event.action === "record" ? "changed" : event.action,
                workspacePath: event.workspacePath,
                revision: event.revision,
                label: event.label,
                at: event.at,
            });
        },
    });
    const mapBridge = new MapBridge({ workspace: workspaceBridge, history: historyBridge });
    const permissionBroker = new PermissionBroker({
        policy: () => {
            const permissions = configBridge.getSnapshot().config.permissions;
            return {
                mode: permissions.mode,
                allowPaths: [...permissions.allowPaths],
                allow: [...permissions.allow],
                deny: [...permissions.deny],
            };
        },
        emit: (event) => broadcast(IPC_CHANNELS.chatEvent, event),
    });
    const toolRegistry = createDefaultToolRegistry();
    sessionBridge = new SessionBridge({
        workspace: workspaceBridge,
        knownSecrets: () => configBridge.knownSecrets(),
    });
    chatBridge = new ChatBridge({
        sessions: sessionBridge,
        stream: (request) => configBridge.streamChat(request),
        emit: (event) => broadcast(IPC_CHANNELS.chatEvent, event),
        pricing: (providerId, modelId) =>
            configBridge
                .getSnapshot()
                .models.entries.find((entry) => entry.providerId === providerId && entry.modelId === modelId)?.pricing,
        contextWindow: (providerId, modelId) =>
            configBridge
                .getSnapshot()
                .models.entries.find((entry) => entry.providerId === providerId && entry.modelId === modelId)
                ?.contextWindow,
        tools: toolRegistry,
        permissions: permissionBroker,
        history: historyBridge,
        allowPaths: () => configBridge.getSnapshot().config.permissions.allowPaths,
        knownSecrets: () => configBridge.knownSecrets(),
    });
    const appInfo: AppInfo = {
        name: "MindCode",
        version: app.getVersion(),
        platform: process.platform,
        ipcVersion: IPC_VERSION,
        dataDir: mindCodeHome,
        electronVersion: process.versions.electron,
        chromiumVersion: process.versions.chrome,
        nodeVersion: process.versions.node,
    };

    async function chooseDirectory(request: ChooseDirectoryRequest): Promise<string | null> {
        const options: OpenDialogOptions = {
            title: request.title ?? "选择工作区目录",
            defaultPath: request.defaultPath,
            properties: ["openDirectory", "createDirectory"],
        };
        const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
    }

    async function chooseFile(request: ChooseFileRequest): Promise<string | null> {
        const options: OpenDialogOptions = {
            title: request.title ?? "选择文件",
            defaultPath: request.defaultPath,
            properties: ["openFile"],
            filters:
                request.filters && request.filters.length > 0
                    ? request.filters
                    : [{ name: "需求文档", extensions: ["md", "txt", "json", "docx", "pdf"] }],
        };
        const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
    }

    function showItem(request: ShowItemRequest): void {
        shell.showItemInFolder(request.path);
    }

    function prepareExampleForUser(request: PrepareExampleRequest): PrepareExampleResult {
        const examplesRoot = app.isPackaged
            ? join(process.resourcesPath, "examples")
            : ([join(app.getAppPath(), "resources", "examples"), join(process.cwd(), "resources", "examples")].find(
                  (candidate) => existsSync(candidate),
              ) ?? join(process.cwd(), "resources", "examples"));
        // 自动化测试隔离到临时 MINDCODE_HOME，避免把示例写进真实“文档”目录。
        const documentsDirectory =
            process.env.MINDCODE_TEST === "1" ? join(mindCodeHome, "documents") : app.getPath("documents");
        return prepareExample({
            name: request.name,
            examplesRoot,
            documentsDirectory,
        });
    }

    async function exportDiagnostics(): Promise<string | null> {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const archive = createDiagnosticsArchive({
            appInfo,
            config: configBridge.getSnapshot(),
            preferences: readPreferences(preferencesPath),
            runtime: {
                electron: process.versions.electron,
                chromium: process.versions.chrome,
                node: process.versions.node,
                osPlatform: process.platform,
                osRelease: osRelease(),
                osArch: process.arch,
            },
            workspaceCount: workspaceBridge.list().length,
        });
        const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options = {
            title: "导出诊断包",
            defaultPath: join(app.getPath("documents"), `mindcode-diagnostics-${stamp}.zip`),
            filters: [{ name: "ZIP 压缩包", extensions: ["zip"] }],
        };
        const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) {
            return null;
        }
        writeFileSync(result.filePath, archive);
        return result.filePath;
    }

    async function exportSession(request: SessionExportRequest): Promise<SessionExportResult | null> {
        if (!sessionBridge) {
            throw new Error("会话服务尚未就绪");
        }
        const file = sessionBridge.buildExport(request);
        const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options = {
            title: `导出会话（${file.format === "markdown" ? "Markdown" : "JSON"}）`,
            defaultPath: join(app.getPath("documents"), file.fileName),
            filters:
                file.format === "markdown"
                    ? [{ name: "Markdown 文档", extensions: ["md"] }]
                    : [{ name: "JSON 文件", extensions: ["json"] }],
        };
        const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) {
            return null;
        }
        writeFileSync(result.filePath, file.content, "utf8");
        return { path: result.filePath, format: request.format };
    }

    const ipcRouter = registerIpc({
        workspace: workspaceBridge,
        config: configBridge,
        session: sessionBridge,
        chat: chatBridge,
        history: historyBridge,
        map: mapBridge,
        appInfo,
        preferences: {
            read: () => readPreferences(preferencesPath),
            update: (patch) => updatePreferences(preferencesPath, patch),
        },
        chooseDirectory,
        chooseFile,
        showItem,
        exportDiagnostics,
        prepareExample: prepareExampleForUser,
        exportSession,
    });

    app.on("before-quit", () => {
        chatBridge?.dispose();
        permissionBroker.dispose();
        historyBridge.dispose();
        sessionBridge?.dispose();
        workspaceBridge.dispose();
        ipcRouter.dispose();
    });

    const focusMainWindow = (): void => {
        if (!mainWindow || mainWindow.isDestroyed()) {
            mainWindow = createWindow();
            return;
        }
        if (mainWindow.isMinimized()) {
            mainWindow.restore();
        }
        if (!mainWindow.isVisible()) {
            mainWindow.show();
        }
        mainWindow.focus();
    };

    app.on("web-contents-created", (_event, contents) => {
        contents.on("will-attach-webview", (event) => {
            event.preventDefault();
        });
        contents.setWindowOpenHandler(({ url }) => {
            openExternalUrl(url);
            return { action: "deny" };
        });
    });

    app.on("second-instance", () => {
        focusMainWindow();
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") {
            app.quit();
        }
    });

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            mainWindow = createWindow();
        }
    });

    void app.whenReady().then(() => {
        app.setAppUserModelId(APP_ID);
        appZoomFactor = configBridge.getSnapshot().config.ui.zoom;

        const applyZoom = (factor: number): void => {
            appZoomFactor = Math.min(2, Math.max(0.75, factor));
            const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
            if (target && !target.isDestroyed()) {
                target.webContents.setZoomFactor(appZoomFactor);
            }
        };

        installAppMenu({
            isDevelopment: !app.isPackaged,
            onAction: (action) => broadcast(IPC_CHANNELS.menuAction, action),
            onZoom: applyZoom,
        });

        const defaultSession = session.defaultSession;
        defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
            callback(false);
        });
        defaultSession.setPermissionCheckHandler(() => false);
        defaultSession.setDevicePermissionHandler(() => false);

        mainWindow = createWindow();
        mainWindow.on("closed", () => {
            mainWindow = null;
        });
    });
}

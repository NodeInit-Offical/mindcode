import { readdirSync } from "node:fs";
import { basename } from "node:path";
import {
    type FileLockOptions,
    WorkspaceError,
    WorkspaceLifecycle,
    type WorkspaceSession,
    normalizeWorkspacePath,
    resolveWorkspaceLayout,
    summarizeMapOverview,
    workspacePathKey,
} from "../../core/workspaces";
import type {
    WorkspaceCreateRequest,
    WorkspaceDescribeFilesRequest,
    WorkspaceDetail,
    WorkspaceEvent,
    WorkspaceFileEntryView,
    WorkspaceListRequest,
    WorkspaceMapOverview,
    WorkspaceNodeEntryView,
    WorkspaceRemoveRequest,
    WorkspaceRemoveResult,
    WorkspaceRenameRequest,
    WorkspaceRevokeTrustRequest,
    WorkspaceRevokeTrustResult,
    WorkspaceSearchFilesRequest,
    WorkspaceSearchNodesRequest,
    WorkspaceSummary,
    WorkspaceUpgradeRequest,
} from "../../shared/ipc";
import { describeWorkspaceFiles, readDesignMapDocument, searchWorkspaceFiles, searchWorkspaceNodes } from "./search";

const WORKSPACE_ID_PATTERN = /^ws_[0-9A-HJKMNP-TV-Z]{26}$/;

interface WorkspaceMetrics {
    nodeCount: number | null;
    sessionCount: number;
}

function countSessions(directory: string): number {
    try {
        return readdirSync(directory, { withFileTypes: true }).filter(
            (entry) => entry.isFile() && entry.name.endsWith(".json"),
        ).length;
    } catch {
        return 0;
    }
}

function countMapNodes(mapFile: string): number | null {
    const document = readDesignMapDocument(mapFile);
    return document ? Object.keys(document.nodes).length : null;
}

function readMapOverview(mapFile: string): WorkspaceMapOverview | null {
    const document = readDesignMapDocument(mapFile);
    return document ? summarizeMapOverview(document) : null;
}

function readMetrics(root: string, kind: WorkspaceSummary["kind"]): WorkspaceMetrics {
    const layout = resolveWorkspaceLayout(root);
    return {
        nodeCount: kind === "design" ? countMapNodes(layout.mapFile) : null,
        sessionCount: countSessions(layout.sessionsDir),
    };
}

/** 已打开工作区的只读快照，供会话/对话服务校验渲染进程传入的路径。 */
export interface OpenWorkspaceInfo {
    path: string;
    kind: WorkspaceSummary["kind"];
    readOnly: boolean;
    lockLost: boolean;
    trusted: boolean;
    needsInitialize: boolean;
    needsTrust: boolean;
}

export interface WorkspaceBridgeOptions {
    home: string;
    now?: () => Date;
    platform?: NodeJS.Platform;
    lock?: FileLockOptions;
    /** 供测试注入；默认由 home 构造。 */
    lifecycle?: WorkspaceLifecycle;
    /** 主进程向渲染进程推送事件；测试可注入收集器。 */
    emit?: (event: WorkspaceEvent) => void;
}

/**
 * 工作区服务桥：把 IPC 请求映射到 `WorkspaceLifecycle`，并管理当前进程打开的会话。
 * 不依赖 Electron，验证与生命周期单测使用同一套临时 home。
 */
export class WorkspaceBridge {
    readonly lifecycle: WorkspaceLifecycle;
    private readonly platform: NodeJS.Platform;
    private readonly now: () => Date;
    private readonly emit: (event: WorkspaceEvent) => void;
    private readonly sessions = new Map<string, WorkspaceSession>();

    constructor(options: WorkspaceBridgeOptions) {
        this.platform = options.platform ?? process.platform;
        this.now = options.now ?? (() => new Date());
        this.emit = options.emit ?? (() => undefined);
        this.lifecycle =
            options.lifecycle ??
            new WorkspaceLifecycle(options.home, {
                now: this.now,
                platform: this.platform,
                lock: options.lock,
                onLockLost: (workspacePath) => {
                    this.emit({ type: "lock-lost", path: workspacePath, at: this.now().toISOString() });
                },
            });
    }

    list(request: WorkspaceListRequest = {}): WorkspaceSummary[] {
        return this.lifecycle.registry
            .list({
                query: request.query,
                tag: request.tag,
                kind: request.kind,
                sort: request.sort,
                limit: request.limit,
            })
            .map((item) => {
                const metrics = item.pathExists
                    ? readMetrics(item.path, item.kind)
                    : { nodeCount: null, sessionCount: 0 };
                return {
                    id: item.id,
                    name: item.name,
                    path: item.path,
                    kind: item.kind,
                    description: item.description,
                    tags: [...item.tags],
                    createdAt: item.createdAt,
                    updatedAt: item.updatedAt,
                    lastOpenedAt: item.lastOpenedAt,
                    pathExists: item.pathExists,
                    nameConflict: item.nameConflict,
                    pathHint: item.pathHint,
                    nodeCount: metrics.nodeCount,
                    sessionCount: metrics.sessionCount,
                };
            });
    }

    create(request: WorkspaceCreateRequest): WorkspaceDetail {
        const result = this.lifecycle.create({
            path: request.path,
            name: request.name,
            kind: request.kind,
            description: request.description,
            tags: request.tags,
            settings: request.settings,
            template: request.template,
        });
        this.remember(result.session);
        this.emitOpened(result.session, result.entry.id);
        return this.detail(result.session);
    }

    open(target: string, options: { trust?: "prompt" | "trust" | "read-only" } = {}): WorkspaceDetail {
        const key = this.keyForTarget(target);
        const existing = key ? this.sessions.get(key) : undefined;
        const wantsTrust = options.trust === "trust";

        if (existing) {
            if (!(wantsTrust && existing.needsTrust)) {
                return this.detail(existing);
            }
            this.release(existing);
        }

        const session = this.lifecycle.open(target, { trust: options.trust });
        this.remember(session);
        this.emitOpened(session, this.summaryFor(session)?.id ?? null);
        return this.detail(session);
    }

    close(pathValue: string): void {
        const key = this.keyForPath(pathValue);
        const session = key ? this.sessions.get(key) : undefined;
        if (!session) {
            return;
        }
        this.release(session);
        this.emit({
            type: "closed",
            path: session.path,
            id: this.summaryFor(session)?.id ?? null,
            at: this.now().toISOString(),
        });
    }

    /** 按规范化路径查找当前进程持有的工作区；未打开或已被接管时返回 null。 */
    getOpenWorkspace(pathValue: string): OpenWorkspaceInfo | null {
        const key = this.keyForPath(pathValue);
        const session = key ? this.sessions.get(key) : undefined;
        if (!session || session.lockLost) {
            return null;
        }
        return {
            path: session.path,
            kind: session.kind,
            readOnly: session.readOnly,
            lockLost: session.lockLost,
            trusted: session.trusted,
            needsInitialize: session.needsInitialize,
            needsTrust: session.needsTrust,
        };
    }

    remove(request: WorkspaceRemoveRequest): WorkspaceRemoveResult {
        const entry = this.lifecycle.registry.get(request.id);
        if (!entry) {
            throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${request.id}`);
        }

        const key = workspacePathKey(entry.path, this.platform);
        const session = this.sessions.get(key);
        if (session) {
            this.release(session);
        }

        const result = this.lifecycle.registry.remove(request.id, { moveToTrash: request.moveToTrash });
        this.emit({ type: "closed", path: entry.path, id: entry.id, at: this.now().toISOString() });

        return {
            id: entry.id,
            trashed: result.trash !== null,
            trashPath: result.trash?.trashPath ?? null,
            warnings: result.warnings.map((warning) => ({ ...warning })),
        };
    }

    rename(request: WorkspaceRenameRequest): WorkspaceSummary {
        const entry = this.lifecycle.registry.update(request.id, { name: request.name });
        const summary = this.list().find((item) => item.id === entry.id);
        if (!summary) {
            throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${request.id}`);
        }
        return summary;
    }

    upgrade(request: WorkspaceUpgradeRequest): WorkspaceDetail {
        const targetPath = this.resolvePath(request.target);
        const key = workspacePathKey(targetPath, this.platform);
        const existing = this.sessions.get(key);

        // 同进程升级会复用已持有的工作区锁；成功后换成新会话，失败则保留原会话。
        this.lifecycle.upgrade(request.target, { confirmed: request.confirmed });
        if (existing) {
            this.release(existing);
        }

        const session = this.lifecycle.open(targetPath);
        this.remember(session);
        this.emitOpened(session, this.summaryFor(session)?.id ?? null);
        return this.detail(session);
    }

    revokeTrust(request: WorkspaceRevokeTrustRequest): WorkspaceRevokeTrustResult {
        const targetPath = this.resolvePath(request.path);
        const key = workspacePathKey(targetPath, this.platform);
        const session = this.sessions.get(key);
        if (session) {
            this.release(session);
            this.emit({
                type: "closed",
                path: session.path,
                id: this.summaryFor(session)?.id ?? null,
                at: this.now().toISOString(),
            });
        }

        return { path: targetPath, revoked: this.lifecycle.revokeTrust(targetPath) };
    }

    /** `@` 文件选择器；只搜索当前进程已打开的工作区。 */
    searchFiles(request: WorkspaceSearchFilesRequest): WorkspaceFileEntryView[] {
        const workspace = this.requireOpenWorkspace(request.workspacePath);
        return searchWorkspaceFiles(workspace.path, request.query ?? "", request.limit ?? 50);
    }

    /** `#` 节点选择器；普通工作区没有总图，返回空列表。 */
    searchNodes(request: WorkspaceSearchNodesRequest): WorkspaceNodeEntryView[] {
        const workspace = this.requireOpenWorkspace(request.workspacePath);
        if (workspace.kind !== "design") {
            return [];
        }
        return searchWorkspaceNodes(
            resolveWorkspaceLayout(workspace.path).mapFile,
            request.query ?? "",
            request.limit ?? 50,
        );
    }

    /** 拖入文件/附件时把绝对路径解析为受工作区限制的相对条目。 */
    describeFiles(request: WorkspaceDescribeFilesRequest): WorkspaceFileEntryView[] {
        const workspace = this.requireOpenWorkspace(request.workspacePath);
        return describeWorkspaceFiles(workspace.path, request.paths);
    }

    /** 释放所有会话锁，应用退出或测试清理时调用。 */
    dispose(): void {
        for (const session of this.sessions.values()) {
            session.close();
        }
        this.sessions.clear();
    }

    private detail(session: WorkspaceSession): WorkspaceDetail {
        const summary = this.summaryFor(session);
        const layout = resolveWorkspaceLayout(session.path);
        return {
            workspace: summary,
            path: session.path,
            kind: session.kind,
            name: summary?.name ?? session.metadata?.name ?? basename(session.path),
            metadataStatus: session.metadataStatus,
            readOnly: session.readOnly,
            lockLost: session.lockLost,
            reasons: [...session.reasons],
            trusted: session.trusted,
            needsInitialize: session.needsInitialize,
            needsTrust: session.needsTrust,
            signals: {
                agentsFile: session.signals.agentsFile,
                scripts: [...session.signals.scripts],
            },
            lockHolder: session.lockHolder ? { ...session.lockHolder } : null,
            warnings: session.warnings.map((warning) => ({ ...warning })),
            mapOverview: session.kind === "design" ? readMapOverview(layout.mapFile) : null,
        };
    }

    private summaryFor(session: WorkspaceSession): WorkspaceSummary | null {
        const key = workspacePathKey(session.path, this.platform);
        return this.list().find((item) => workspacePathKey(item.path, this.platform) === key) ?? null;
    }

    private remember(session: WorkspaceSession): void {
        const key = workspacePathKey(session.path, this.platform);
        const previous = this.sessions.get(key);
        if (previous && previous !== session) {
            previous.close();
        }
        this.sessions.set(key, session);
    }

    private release(session: WorkspaceSession): void {
        const key = workspacePathKey(session.path, this.platform);
        if (this.sessions.get(key) === session) {
            this.sessions.delete(key);
        }
        session.close();
    }

    private resolvePath(target: string): string {
        if (WORKSPACE_ID_PATTERN.test(target)) {
            const entry = this.lifecycle.registry.get(target);
            if (!entry) {
                throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${target}`);
            }
            return entry.path;
        }
        return normalizeWorkspacePath(target);
    }

    private requireOpenWorkspace(pathValue: string): OpenWorkspaceInfo {
        const workspace = this.getOpenWorkspace(pathValue);
        if (!workspace) {
            throw new WorkspaceError("E_WS_LOCKED", "工作区未打开或锁已被其他实例接管", pathValue);
        }
        return workspace;
    }

    private keyForTarget(target: string): string | null {
        try {
            return workspacePathKey(this.resolvePath(target), this.platform);
        } catch {
            return null;
        }
    }

    private keyForPath(pathValue: string): string | null {
        try {
            return workspacePathKey(pathValue, this.platform);
        } catch {
            return null;
        }
    }

    private emitOpened(session: WorkspaceSession, id: string | null): void {
        this.emit({ type: "opened", path: session.path, id, at: this.now().toISOString() });
    }
}

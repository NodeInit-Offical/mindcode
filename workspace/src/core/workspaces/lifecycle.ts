import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveMapPaths, writeMapStorage } from "../../design";
import { WorkspaceError } from "./errors";
import { isDirectory, resolveWorkspaceLayout } from "./layout";
import {
    type FileLockHandle,
    type FileLockHolder,
    type FileLockOptions,
    readFileLockHolder,
    tryAcquireFileLock,
} from "./lock";
import { createInitialMapDocument, validateInitialMapDocument } from "./map-bootstrap";
import { readWorkspaceMetadata, writeWorkspaceMetadata } from "./metadata";
import type { WorkspaceMetadata, WorkspaceMetadataStatus } from "./metadata";
import { assertWorkspacePathAllowed, defaultWorkspaceName, normalizeWorkspacePath } from "./paths";
import { WorkspaceRegistry } from "./registry";
import {
    WORKSPACE_METADATA_VERSION,
    type WorkspaceEntry,
    type WorkspaceTemplateId,
    type WorkspaceWarning,
    formatWorkspaceIssues,
    normalizeTags,
    workspaceDescriptionSchema,
    workspaceNameSchema,
    workspacePathSchema,
    workspaceTagsSchema,
    workspaceTemplateIdSchema,
    workspaceWarning,
} from "./schema";
import { WorkspaceTrustStore } from "./trust";

export interface WorkspaceSignals {
    /** 工作区根目录存在 AGENTS.md。 */
    agentsFile: boolean;
    /** 递归检测到的可执行脚本（相对路径，使用 `/`）。 */
    scripts: string[];
    hasSignals: boolean;
}

export type WorkspaceOpenReason = "uninitialized" | "metadata" | "trust" | "lock";

export interface WorkspaceSession {
    path: string;
    metadata: WorkspaceMetadata | null;
    metadataStatus: WorkspaceMetadataStatus;
    trusted: boolean;
    readOnly: boolean;
    /** 持有锁期间被其他实例接管后为 true；调用方应停止写入并降级为只读。 */
    readonly lockLost: boolean;
    reasons: WorkspaceOpenReason[];
    signals: WorkspaceSignals;
    /** true 时调用方应先引导初始化 workspace.json。 */
    needsInitialize: boolean;
    /** true 时应展示信任确认；确认前工具必须禁用。 */
    needsTrust: boolean;
    /** 锁冲突时用于提示占用进程。 */
    lockHolder: FileLockHolder | null;
    warnings: WorkspaceWarning[];
    close(): void;
}

export interface CreateWorkspaceInput {
    path: string;
    name?: string;
    description?: string;
    tags?: string[];
    settings?: Record<string, unknown>;
    /** 初始总图模板；默认 blank。 */
    template?: WorkspaceTemplateId;
}

export interface CreateWorkspaceResult {
    session: WorkspaceSession;
    entry: WorkspaceEntry;
    createdDirectory: boolean;
    warnings: WorkspaceWarning[];
}

export interface OpenWorkspaceOptions {
    /** prompt（默认）只读并提示信任；trust 记录信任后打开；read-only 强制只读。 */
    trust?: "prompt" | "trust" | "read-only";
    /** 默认 true；只读打开或 trust 未确认时不会持有锁。 */
    acquireLock?: boolean;
    /** 默认 true；打开后加入注册表并记录最近打开时间。 */
    register?: boolean;
}

export interface WorkspaceLifecycleOptions {
    now?: () => Date;
    platform?: NodeJS.Platform;
    lock?: FileLockOptions;
    registry?: WorkspaceRegistry;
    trustStore?: WorkspaceTrustStore;
    /** 长会话心跳发现工作区锁被其他实例接管时回调（参数为规范化路径）。 */
    onLockLost?: (workspacePath: string) => void;
}

const createWorkspaceInputSchema = z
    .object({
        path: workspacePathSchema,
        name: workspaceNameSchema.optional(),
        description: workspaceDescriptionSchema.default(""),
        tags: workspaceTagsSchema.default([]),
        settings: z.record(z.string(), z.unknown()).default({}),
        template: workspaceTemplateIdSchema.default("blank"),
    })
    .strict();

const SCRIPT_EXTENSIONS = [".ps1", ".sh", ".bat", ".cmd"];
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", ".mindcode", "design", "sessions", "artifacts"]);
const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_ENTRIES = 2000;

/**
 * 只读取目录项名称，不读取文件内容；用于打开前的信任提示。
 * AGENTS.md 只认工作区根目录；脚本递归检测，跳过应用目录与依赖目录。
 */
export function scanWorkspaceSignals(root: string): WorkspaceSignals {
    const agentsFile = (() => {
        try {
            return statSync(join(root, "AGENTS.md")).isFile();
        } catch {
            return false;
        }
    })();

    const scripts: string[] = [];
    let visited = 0;

    const walk = (directory: string, relative: string, depth: number): void => {
        if (depth > MAX_SCAN_DEPTH || visited >= MAX_SCAN_ENTRIES) {
            return;
        }
        let entries: Dirent[];
        try {
            entries = readdirSync(directory, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (visited >= MAX_SCAN_ENTRIES) {
                return;
            }
            if (entry.isSymbolicLink()) {
                continue;
            }
            const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (!SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) {
                    walk(join(directory, entry.name), childRelative, depth + 1);
                }
                continue;
            }
            if (!entry.isFile()) {
                continue;
            }
            visited += 1;
            const lower = entry.name.toLowerCase();
            if (SCRIPT_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
                scripts.push(childRelative);
            }
        }
    };

    walk(root, "", 0);
    return { agentsFile, scripts, hasSignals: agentsFile || scripts.length > 0 };
}

function invalidInput(error: z.ZodError): WorkspaceError {
    return new WorkspaceError("E_WS_INVALID", `工作区参数非法：${formatWorkspaceIssues(error)}`);
}

function ensureDirectory(directory: string): void {
    mkdirSync(directory, { recursive: true });
}

function writeInitialMap(root: string, metadata: WorkspaceMetadata, now: Date, template: WorkspaceTemplateId): void {
    const layout = resolveWorkspaceLayout(root);
    ensureDirectory(layout.designDir);
    ensureDirectory(layout.mapHistoryDir);
    ensureDirectory(layout.mapExportsDir);
    const document = createInitialMapDocument({
        name: metadata.name,
        description: metadata.description,
        tags: metadata.tags,
        now,
        template,
    });
    const errors = validateInitialMapDocument(document);
    if (errors.length > 0) {
        throw new WorkspaceError("E_WS_MAP_INVALID", `初始总图校验失败：${errors.join("; ")}`, layout.mapFile);
    }
    writeMapStorage(resolveMapPaths(root), document);
}

function cleanupCreatedWorkspace(root: string, createdDirectory: boolean): void {
    for (const entry of ["sessions", "artifacts", ".mindcode", "design", "workspace.json", "workspace.json.bak"]) {
        try {
            rmSync(join(root, entry), { recursive: true, force: true });
        } catch {
            // 清理失败不掩盖原始错误。
        }
    }
    if (createdDirectory) {
        try {
            rmSync(root, { recursive: true, force: true });
        } catch {
            // 同上。
        }
    }
}

interface SessionState {
    path: string;
    metadata: WorkspaceMetadata | null;
    metadataStatus: WorkspaceMetadataStatus;
    trusted: boolean;
    readOnly: boolean;
    reasons: WorkspaceOpenReason[];
    signals: WorkspaceSignals;
    needsInitialize: boolean;
    needsTrust: boolean;
    lockHolder: FileLockHolder | null;
    warnings: WorkspaceWarning[];
    lock: FileLockHandle | null;
}

function buildSession(state: SessionState): WorkspaceSession {
    let closed = false;
    return {
        path: state.path,
        metadata: state.metadata,
        metadataStatus: state.metadataStatus,
        trusted: state.trusted,
        readOnly: state.readOnly,
        get lockLost(): boolean {
            return state.lock?.lost ?? false;
        },
        reasons: [...state.reasons],
        signals: state.signals,
        needsInitialize: state.needsInitialize,
        needsTrust: state.needsTrust,
        lockHolder: state.lockHolder,
        warnings: [...state.warnings],
        close(): void {
            if (closed) {
                return;
            }
            closed = true;
            state.lock?.release();
        },
    };
}

/**
 * 工作区生命周期服务：创建/打开/升级/锁/信任确认。
 * 只依赖 Node 与 core 模块，便于单测；IPC 与 GUI 交互由 T1-04/T1-06 接入。
 */
export class WorkspaceLifecycle {
    readonly home: string;
    readonly registry: WorkspaceRegistry;
    readonly trustStore: WorkspaceTrustStore;
    private readonly now: () => Date;
    private readonly platform: NodeJS.Platform;
    private readonly lockOptions: FileLockOptions;
    private readonly onLockLost?: (workspacePath: string) => void;

    constructor(home: string, options: WorkspaceLifecycleOptions = {}) {
        this.home = home;
        this.now = options.now ?? (() => new Date());
        this.platform = options.platform ?? process.platform;
        this.lockOptions = options.lock ?? {};
        this.onLockLost = options.onLockLost;
        this.registry =
            options.registry ??
            new WorkspaceRegistry(home, { now: this.now, platform: this.platform, lock: this.lockOptions });
        this.trustStore =
            options.trustStore ??
            new WorkspaceTrustStore(home, { now: this.now, platform: this.platform, lock: this.lockOptions });
    }

    /** 为当前工作区生成锁选项：保留调用方的 onLost，并附加生命周期级锁丢失回调。 */
    private lockOptionsFor(root: string): FileLockOptions {
        return {
            ...this.lockOptions,
            onLost: () => {
                try {
                    this.lockOptions.onLost?.();
                } catch {
                    // 调用方回调异常不影响生命周期回调。
                }
                try {
                    this.onLockLost?.(root);
                } catch {
                    // IPC 推送失败不影响锁状态。
                }
            },
        };
    }

    private resolvePath(pathValue: string, options: { mustExist: boolean }): string {
        const root = normalizeWorkspacePath(pathValue);
        assertWorkspacePathAllowed(root, {
            home: this.home,
            trashDir: join(this.home, "trash"),
            platform: this.platform,
        });
        if (options.mustExist && !isDirectory(root)) {
            throw new WorkspaceError("E_WS_INVALID", `工作区目录不存在：${root}`, root);
        }
        return root;
    }

    private resolveTarget(target: string): string {
        // 只有严格符合 ws_ + 26 位 ULID 的输入才当作注册表 id，避免误伤 ws_ 开头的真实路径。
        if (/^ws_[0-9A-HJKMNP-TV-Z]{26}$/.test(target)) {
            const entry = this.registry.get(target);
            if (!entry) {
                throw new WorkspaceError("E_WS_NOT_FOUND", `找不到工作区：${target}`);
            }
            return entry.path;
        }
        return this.resolvePath(target, { mustExist: true });
    }

    create(input: CreateWorkspaceInput): CreateWorkspaceResult {
        const parsed = createWorkspaceInputSchema.safeParse(input);
        if (!parsed.success) {
            throw invalidInput(parsed.error);
        }

        const root = this.resolvePath(parsed.data.path, { mustExist: false });
        if (this.registry.findByPath(root)) {
            throw new WorkspaceError("E_WS_DUPLICATE_PATH", `目录已注册为工作区：${root}`, root);
        }

        let createdDirectory = false;
        if (existsSync(root)) {
            if (!isDirectory(root)) {
                throw new WorkspaceError("E_WS_INVALID", `工作区路径不是目录：${root}`, root);
            }
            if (existsSync(resolveWorkspaceLayout(root).metadataFile)) {
                throw new WorkspaceError("E_WS_ALREADY_INITIALIZED", `目录已是工作区：${root}`, root);
            }
            if (readdirSync(root).length > 0) {
                throw new WorkspaceError("E_WS_DIR_NOT_EMPTY", `目录非空，不能新建工作区：${root}`, root);
            }
        } else {
            ensureDirectory(root);
            createdDirectory = true;
        }

        const now = this.now();
        const name = parsed.data.name ?? defaultWorkspaceName(root);
        const tags = normalizeTags(parsed.data.tags);
        const metadata: WorkspaceMetadata = {
            schemaVersion: WORKSPACE_METADATA_VERSION,
            name,
            description: parsed.data.description,
            tags,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
            settings: parsed.data.settings,
        };
        const layout = resolveWorkspaceLayout(root);
        const warnings: WorkspaceWarning[] = [];

        // 与打开共用同一把工作区锁；初始化期间不允许第二个实例写入。
        const lock = tryAcquireFileLock(layout.workspaceLockFile, this.lockOptionsFor(root));
        if (!lock) {
            const holder = readFileLockHolder(layout.workspaceLockFile);
            const detail = holder ? `（PID ${holder.pid}）` : "";
            throw new WorkspaceError("E_WS_LOCKED", `工作区正在被另一个实例初始化${detail}`, root);
        }

        let entry: WorkspaceEntry;
        try {
            ensureDirectory(layout.sessionsDir);
            ensureDirectory(layout.artifactsDir);
            ensureDirectory(layout.localTmpDir);
            writeInitialMap(root, metadata, now, parsed.data.template);
            // workspace.json 最后写入，作为“初始化完成”的标记。
            writeWorkspaceMetadata(root, metadata);
            entry = this.registry.add({
                path: root,
                name,
                description: metadata.description,
                tags: metadata.tags,
            });
            entry = this.registry.recordOpened(entry.id, now);
        } catch (error) {
            lock.release();
            cleanupCreatedWorkspace(root, createdDirectory);
            throw error;
        }

        const signals = scanWorkspaceSignals(root);
        if (signals.hasSignals) {
            try {
                this.trustStore.trust(root);
            } catch (error) {
                warnings.push(
                    workspaceWarning(
                        "WS_TRUST_WRITE_FAILED",
                        `新工作区信任记录写入失败：${(error as Error).message}`,
                        root,
                    ),
                );
            }
        }

        return {
            session: buildSession({
                path: root,
                metadata,
                metadataStatus: "loaded",
                trusted: true,
                readOnly: false,
                reasons: [],
                signals,
                needsInitialize: false,
                needsTrust: false,
                lockHolder: null,
                warnings,
                lock,
            }),
            entry,
            createdDirectory,
            warnings,
        };
    }

    open(pathValue: string, options: OpenWorkspaceOptions = {}): WorkspaceSession {
        const root = this.resolveTarget(pathValue);
        const layout = resolveWorkspaceLayout(root);
        const metadataState = readWorkspaceMetadata(root, { now: this.now() });
        const signals = scanWorkspaceSignals(root);
        const warnings: WorkspaceWarning[] = [...metadataState.warnings];
        const reasons: WorkspaceOpenReason[] = [];
        let readOnly = metadataState.readOnly;
        let trusted = !signals.hasSignals || this.trustStore.isTrusted(root);

        if (metadataState.status === "missing") {
            readOnly = true;
            reasons.push("uninitialized");
        } else if (metadataState.readOnly) {
            reasons.push("metadata");
        }

        if (signals.hasSignals && !trusted) {
            const mode = options.trust ?? "prompt";
            if (mode === "trust") {
                try {
                    this.trustStore.trust(root);
                    trusted = true;
                } catch (error) {
                    readOnly = true;
                    reasons.push("trust");
                    warnings.push(
                        workspaceWarning(
                            "WS_TRUST_WRITE_FAILED",
                            `信任记录写入失败：${(error as Error).message}`,
                            this.trustStore.paths.trustFile,
                        ),
                    );
                }
            } else {
                readOnly = true;
                reasons.push("trust");
            }
        }

        let lock: FileLockHandle | null = null;
        let lockHolder: FileLockHolder | null = null;
        if (!readOnly && options.acquireLock !== false) {
            lock = tryAcquireFileLock(layout.workspaceLockFile, this.lockOptionsFor(root));
            if (!lock) {
                readOnly = true;
                reasons.push("lock");
                lockHolder = readFileLockHolder(layout.workspaceLockFile);
            }
        }

        if (metadataState.metadata && options.register !== false) {
            try {
                const entry =
                    this.registry.findByPath(root) ??
                    this.registry.add({
                        path: root,
                        name: metadataState.metadata.name,
                        description: metadataState.metadata.description,
                        tags: metadataState.metadata.tags,
                    });
                this.registry.recordOpened(entry.id);
            } catch (error) {
                warnings.push(
                    workspaceWarning(
                        "WS_REGISTRY_WRITE_FAILED",
                        `更新最近工作区失败：${(error as Error).message}`,
                        this.registry.paths.registryFile,
                    ),
                );
            }
        }

        return buildSession({
            path: root,
            metadata: metadataState.metadata,
            metadataStatus: metadataState.status,
            trusted,
            readOnly,
            reasons: [...new Set(reasons)],
            signals,
            needsInitialize: metadataState.status === "missing",
            needsTrust: signals.hasSignals && !trusted,
            lockHolder,
            warnings,
            lock,
        });
    }

    trust(pathValue: string): void {
        this.trustStore.trust(this.resolvePath(pathValue, { mustExist: true }));
    }

    revokeTrust(pathValue: string): boolean {
        return this.trustStore.revoke(this.resolvePath(pathValue, { mustExist: false }));
    }

    isTrusted(pathValue: string): boolean {
        try {
            return this.trustStore.isTrusted(normalizeWorkspacePath(pathValue));
        } catch {
            return false;
        }
    }
}

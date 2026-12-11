import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "../../util/atomic-write";
import { WorkspaceError } from "./errors";
import { type FileLockOptions, withFileLock } from "./lock";
import { normalizeWorkspacePath, workspacePathKey } from "./paths";
import { TRUST_INDEX_VERSION, type WorkspaceWarning, isoDateTimeSchema, workspaceWarning } from "./schema";

export interface TrustPaths {
    home: string;
    trustFile: string;
    backupFile: string;
    lockFile: string;
}

export interface TrustRecord {
    path: string;
    trustedAt: string;
    updatedAt: string;
}

export type TrustStateStatus = "missing" | "loaded" | "repaired" | "corrupt" | "future";

export interface TrustState {
    version: typeof TRUST_INDEX_VERSION;
    items: TrustRecord[];
    status: TrustStateStatus;
    readOnly: boolean;
    warnings: WorkspaceWarning[];
}

export interface TrustStoreOptions {
    now?: () => Date;
    platform?: NodeJS.Platform;
    lock?: FileLockOptions;
}

/** 信任记录放在 MINDCODE_HOME，按规范化路径保存；不写入工作区（04 §4.4）。 */
export function resolveTrustPaths(home: string): TrustPaths {
    return {
        home,
        trustFile: join(home, "trust.json"),
        backupFile: join(home, "trust.json.bak"),
        lockFile: join(home, "trust.json.lock"),
    };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyState(status: TrustStateStatus, warnings: WorkspaceWarning[] = []): TrustState {
    return { version: TRUST_INDEX_VERSION, items: [], status, readOnly: false, warnings };
}

function backup(paths: TrustPaths): boolean {
    try {
        copyFileSync(paths.trustFile, paths.backupFile);
        return true;
    } catch {
        return false;
    }
}

function normalizeRecord(raw: unknown, now: Date): { record: TrustRecord | null; repaired: boolean } {
    if (!isPlainObject(raw) || typeof raw.path !== "string" || !raw.path.trim()) {
        return { record: null, repaired: true };
    }
    let path: string;
    try {
        path = normalizeWorkspacePath(raw.path);
    } catch {
        return { record: null, repaired: true };
    }

    const fallback = now.toISOString();
    const trustedAt =
        typeof raw.trustedAt === "string" && isoDateTimeSchema.safeParse(raw.trustedAt).success
            ? raw.trustedAt
            : fallback;
    const updatedAt =
        typeof raw.updatedAt === "string" && isoDateTimeSchema.safeParse(raw.updatedAt).success
            ? raw.updatedAt
            : trustedAt;
    const repaired = path !== raw.path || trustedAt !== raw.trustedAt || updatedAt !== raw.updatedAt;
    return { record: { path, trustedAt, updatedAt }, repaired };
}

export interface ReadTrustStateOptions {
    now?: Date;
    repair?: boolean;
}

export function readTrustState(paths: TrustPaths, options: ReadTrustStateOptions = {}): TrustState {
    const now = options.now ?? new Date();
    const repair = options.repair ?? true;
    let rawText: string;
    try {
        rawText = readFileSync(paths.trustFile, "utf8").replace(/^\uFEFF/, "");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return emptyState("missing");
        }
        return {
            ...emptyState("corrupt", [
                workspaceWarning(
                    "WS_TRUST_CORRUPT",
                    `无法读取 trust.json：${(error as Error).message}`,
                    paths.trustFile,
                ),
            ]),
            readOnly: true,
        };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch (error) {
        const warnings = [
            workspaceWarning(
                "WS_TRUST_CORRUPT",
                `trust.json 不是合法 JSON：${(error as Error).message}`,
                paths.trustFile,
            ),
        ];
        if (!backup(paths)) {
            warnings.push(workspaceWarning("WS_TRUST_BACKUP_FAILED", "损坏的 trust.json 备份失败，原文件保持不变"));
        }
        if (repair) {
            try {
                atomicWriteFile(
                    paths.trustFile,
                    `${JSON.stringify({ version: TRUST_INDEX_VERSION, items: [] }, null, 2)}\n`,
                );
            } catch (writeError) {
                warnings.push(
                    workspaceWarning(
                        "WS_TRUST_WRITE_FAILED",
                        `重建 trust.json 失败：${(writeError as Error).message}`,
                        paths.trustFile,
                    ),
                );
            }
        }
        return emptyState("corrupt", warnings);
    }

    if (!isPlainObject(parsed)) {
        return emptyState("corrupt", [
            workspaceWarning("WS_TRUST_CORRUPT", "trust.json 根节点必须是 JSON 对象", paths.trustFile),
        ]);
    }
    const version = parsed.version;
    if (typeof version === "number" && Number.isInteger(version) && version > TRUST_INDEX_VERSION) {
        return {
            ...emptyState("future", [
                workspaceWarning(
                    "WS_TRUST_FUTURE_VERSION",
                    `trust.json 版本 ${version} 高于当前支持的 ${TRUST_INDEX_VERSION}，已按只读处理`,
                    paths.trustFile,
                ),
            ]),
            readOnly: true,
        };
    }
    if (!Array.isArray(parsed.items)) {
        return emptyState("corrupt", [
            workspaceWarning("WS_TRUST_CORRUPT", "trust.json 的 items 必须是数组", paths.trustFile),
        ]);
    }

    const warnings: WorkspaceWarning[] = [];
    const items: TrustRecord[] = [];
    const seen = new Set<string>();
    let repaired = false;

    for (const [index, rawItem] of parsed.items.entries()) {
        const normalized = normalizeRecord(rawItem, now);
        if (!normalized.record) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_TRUST_ENTRY_INVALID",
                    `信任记录第 ${index + 1} 项无效，已忽略`,
                    `${paths.trustFile}#items[${index}]`,
                ),
            );
            continue;
        }
        if (normalized.repaired) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_TRUST_ENTRY_INVALID",
                    `信任记录第 ${index + 1} 项字段已修复`,
                    `${paths.trustFile}#items[${index}]`,
                ),
            );
        }
        const key = workspacePathKey(normalized.record.path);
        if (seen.has(key)) {
            repaired = true;
            warnings.push(
                workspaceWarning(
                    "WS_TRUST_ENTRY_INVALID",
                    `信任记录第 ${index + 1} 项路径重复，已忽略`,
                    `${paths.trustFile}#items[${index}]`,
                ),
            );
            continue;
        }
        seen.add(key);
        items.push(normalized.record);
    }

    if (repaired && repair) {
        try {
            writeTrustState(paths, items);
        } catch (error) {
            warnings.push(
                workspaceWarning(
                    "WS_TRUST_WRITE_FAILED",
                    `信任记录修复写回失败：${(error as Error).message}`,
                    paths.trustFile,
                ),
            );
        }
    }

    return {
        version: TRUST_INDEX_VERSION,
        items,
        status: repaired ? "repaired" : "loaded",
        readOnly: false,
        warnings,
    };
}

export function writeTrustState(paths: TrustPaths, items: readonly TrustRecord[]): void {
    atomicWriteFile(paths.trustFile, `${JSON.stringify({ version: TRUST_INDEX_VERSION, items }, null, 2)}\n`);
}

/** 应用级信任记录；写入通过 trust.json.lock 串行化并原子落盘。 */
export class WorkspaceTrustStore {
    readonly paths: TrustPaths;
    private readonly now: () => Date;
    private readonly platform: NodeJS.Platform;
    private readonly lockOptions: FileLockOptions;

    constructor(home: string, options: TrustStoreOptions = {}) {
        this.paths = resolveTrustPaths(home);
        this.now = options.now ?? (() => new Date());
        this.platform = options.platform ?? process.platform;
        this.lockOptions = options.lock ?? {};
    }

    read(): TrustState {
        return readTrustState(this.paths, { now: this.now() });
    }

    list(): TrustRecord[] {
        return this.read().items.map((item) => ({ ...item }));
    }

    isTrusted(pathValue: string): boolean {
        let key: string;
        try {
            key = workspacePathKey(pathValue, this.platform);
        } catch {
            return false;
        }
        const state = this.read();
        if (state.readOnly) {
            // 未来版本无法确认信任状态时按未信任处理，避免绕过确认。
            return false;
        }
        return state.items.some((item) => workspacePathKey(item.path, this.platform) === key);
    }

    trust(pathValue: string): TrustRecord {
        const path = normalizeWorkspacePath(pathValue);
        return withFileLock(
            this.paths.lockFile,
            () => {
                const state = this.read();
                if (state.readOnly) {
                    throw new WorkspaceError("E_WS_READ_ONLY", state.warnings[0]?.message ?? "信任记录当前为只读");
                }
                const key = workspacePathKey(path, this.platform);
                const now = this.now().toISOString();
                const index = state.items.findIndex((item) => workspacePathKey(item.path, this.platform) === key);
                const record: TrustRecord = { path, trustedAt: now, updatedAt: now };
                const items = [...state.items];
                if (index >= 0) {
                    items[index] = { ...items[index], updatedAt: now };
                    writeTrustState(this.paths, items);
                    return { ...items[index] };
                }
                items.push(record);
                writeTrustState(this.paths, items);
                return record;
            },
            this.lockOptions,
        );
    }

    revoke(pathValue: string): boolean {
        const path = normalizeWorkspacePath(pathValue);
        return withFileLock(
            this.paths.lockFile,
            () => {
                const state = this.read();
                if (state.readOnly) {
                    throw new WorkspaceError("E_WS_READ_ONLY", state.warnings[0]?.message ?? "信任记录当前为只读");
                }
                const key = workspacePathKey(path, this.platform);
                const items = state.items.filter((item) => workspacePathKey(item.path, this.platform) !== key);
                if (items.length === state.items.length) {
                    return false;
                }
                writeTrustState(this.paths, items);
                return true;
            },
            this.lockOptions,
        );
    }
}

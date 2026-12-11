import { randomBytes } from "node:crypto";
import {
    closeSync,
    fsyncSync,
    mkdirSync,
    openSync,
    readFileSync,
    rmSync,
    statSync,
    utimesSync,
    writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { WorkspaceError } from "./errors";

export interface FileLockOptions {
    /** 获取锁的最长等待时间，默认 2s。 */
    timeoutMs?: number;
    /** 超过该时间未更新的锁视为崩溃遗留，默认 10 分钟。 */
    staleMs?: number;
    /** 轮询间隔，默认 25ms。 */
    pollMs?: number;
    /**
     * 持有锁期间刷新 mtime 的间隔，默认 staleMs/3（1s–60s）。
     * 设为 0 可关闭心跳；长会话持有工作区锁时必须保留心跳，否则超过 staleMs 会被误判为崩溃遗留。
     */
    heartbeatMs?: number;
    /** 心跳或手动刷新发现锁已被接管/删除时回调，仅触发一次。 */
    onLost?: () => void;
}

interface LockRecord {
    pid: number;
    token: string;
    acquiredAt: string;
}

export interface FileLockHolder {
    pid: number;
    acquiredAt: string;
}

export interface FileLockHandle {
    readonly file: string;
    readonly acquiredAt: string;
    /** 心跳已确认锁被其他实例接管或删除；此后不得再写入受保护资源。 */
    readonly lost: boolean;
    /** 手动刷新锁 mtime；返回 false 表示锁已丢失。 */
    refresh(): boolean;
    /** 当前句柄是否仍持有锁（不额外读盘）。 */
    isHeld(): boolean;
    /** 幂等释放；只删除自己持有的锁文件。 */
    release(): void;
}

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_STALE_MS = 10 * 60 * 1000;
const DEFAULT_POLL_MS = 25;
const MIN_HEARTBEAT_MS = 1000;
const MAX_HEARTBEAT_MS = 60 * 1000;

function createLockRecord(): LockRecord {
    return {
        pid: process.pid,
        token: randomBytes(12).toString("hex"),
        acquiredAt: new Date().toISOString(),
    };
}

function sleepSync(milliseconds: number): void {
    if (milliseconds <= 0) {
        return;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function tryCreateLock(lockFile: string, record: LockRecord): boolean {
    let descriptor: number;
    try {
        descriptor = openSync(lockFile, "wx");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            return false;
        }
        throw error;
    }

    try {
        writeSync(descriptor, JSON.stringify(record));
        fsyncSync(descriptor);
        return true;
    } catch (error) {
        try {
            closeSync(descriptor);
        } catch {
            // 忽略关闭失败，下面继续清理锁文件。
        }
        rmSync(lockFile, { force: true });
        throw error;
    } finally {
        try {
            closeSync(descriptor);
        } catch {
            // 已在错误分支关闭。
        }
    }
}

function readLockRecord(lockFile: string): LockRecord | null {
    try {
        const parsed = JSON.parse(readFileSync(lockFile, "utf8")) as Partial<LockRecord>;
        if (typeof parsed.pid === "number" && typeof parsed.token === "string") {
            return {
                pid: parsed.pid,
                token: parsed.token,
                acquiredAt: typeof parsed.acquiredAt === "string" ? parsed.acquiredAt : "",
            };
        }
    } catch {
        // 锁文件可能正在写入或被手工删除。
    }
    return null;
}

/** 读取锁持有者信息；token 不对外暴露。 */
export function readFileLockHolder(lockFile: string): FileLockHolder | null {
    const record = readLockRecord(lockFile);
    return record ? { pid: record.pid, acquiredAt: record.acquiredAt } : null;
}

function isStale(lockFile: string, staleMs: number): boolean {
    try {
        return Date.now() - statSync(lockFile).mtimeMs > staleMs;
    } catch {
        // 文件已消失，下一轮可直接重试。
        return true;
    }
}

function releaseLock(lockFile: string, token: string): void {
    try {
        const parsed = JSON.parse(readFileSync(lockFile, "utf8")) as Partial<LockRecord>;
        if (parsed.token === token) {
            rmSync(lockFile, { force: true });
        }
    } catch {
        // 锁已被接管或删除，不删除他人的锁。
    }
}

function resolveHeartbeatMs(staleMs: number, explicit?: number): number {
    if (explicit !== undefined) {
        return Math.max(0, explicit);
    }
    if (staleMs <= 0) {
        return 0;
    }
    return Math.min(MAX_HEARTBEAT_MS, Math.max(MIN_HEARTBEAT_MS, Math.floor(staleMs / 3)));
}

function createHandle(
    lockFile: string,
    record: LockRecord,
    options: { heartbeatMs: number; onLost?: () => void },
): FileLockHandle {
    let released = false;
    let lost = false;
    let timer: NodeJS.Timeout | null = null;

    const stopHeartbeat = (): void => {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    };

    const markLost = (): void => {
        if (lost) {
            return;
        }
        lost = true;
        stopHeartbeat();
        try {
            options.onLost?.();
        } catch {
            // 回调异常不影响锁状态与释放。
        }
    };

    const refresh = (): boolean => {
        if (released || lost) {
            return false;
        }
        const current = readLockRecord(lockFile);
        if (!current || current.token !== record.token) {
            markLost();
            return false;
        }
        try {
            const now = new Date();
            utimesSync(lockFile, now, now);
            return true;
        } catch {
            markLost();
            return false;
        }
    };

    const handle: FileLockHandle = {
        file: lockFile,
        acquiredAt: record.acquiredAt,
        get lost() {
            return lost;
        },
        refresh,
        isHeld: () => !released && !lost,
        release(): void {
            if (released) {
                return;
            }
            released = true;
            stopHeartbeat();
            releaseLock(lockFile, record.token);
        },
    };

    if (options.heartbeatMs > 0) {
        timer = setInterval(refresh, options.heartbeatMs);
        // 心跳不应阻止 Node/Electron 进程退出。
        timer.unref?.();
    }

    return handle;
}

/**
 * 获取跨进程锁并返回句柄，用于需要跨多个操作持有锁的场景（如打开工作区）。
 * 超时后抛 `E_WS_LOCKED`；进程崩溃遗留的锁超过 staleMs 后可接管。
 */
export function acquireFileLock(lockFile: string, options: FileLockOptions = {}): FileLockHandle {
    const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const staleMs = Math.max(0, options.staleMs ?? DEFAULT_STALE_MS);
    const pollMs = Math.max(1, options.pollMs ?? DEFAULT_POLL_MS);
    mkdirSync(dirname(lockFile), { recursive: true });

    const record = createLockRecord();
    const startedAt = Date.now();
    const heartbeatMs = resolveHeartbeatMs(staleMs, options.heartbeatMs);

    while (!tryCreateLock(lockFile, record)) {
        if (isStale(lockFile, staleMs)) {
            try {
                rmSync(lockFile, { force: true });
                continue;
            } catch {
                // Windows 上文件被占用时删除会失败，继续等待。
            }
        }

        const elapsed = Date.now() - startedAt;
        if (elapsed >= timeoutMs) {
            const holder = readFileLockHolder(lockFile);
            const detail = holder ? `（PID ${holder.pid}）` : "";
            throw new WorkspaceError("E_WS_LOCKED", `工作区被另一个实例占用${detail}，请稍后重试`);
        }
        sleepSync(Math.min(pollMs, timeoutMs - elapsed));
    }

    return createHandle(lockFile, record, { heartbeatMs, onLost: options.onLost });
}

/**
 * 非阻塞尝试获取锁；已被占用时返回 null，不等待。
 * 用于“第二个实例只读打开”的判定。
 */
export function tryAcquireFileLock(lockFile: string, options: FileLockOptions = {}): FileLockHandle | null {
    const staleMs = Math.max(0, options.staleMs ?? DEFAULT_STALE_MS);
    mkdirSync(dirname(lockFile), { recursive: true });

    const record = createLockRecord();
    const heartbeatMs = resolveHeartbeatMs(staleMs, options.heartbeatMs);
    if (tryCreateLock(lockFile, record)) {
        return createHandle(lockFile, record, { heartbeatMs, onLost: options.onLost });
    }

    if (isStale(lockFile, staleMs)) {
        try {
            rmSync(lockFile, { force: true });
        } catch {
            return null;
        }
        if (tryCreateLock(lockFile, record)) {
            return createHandle(lockFile, record, { heartbeatMs, onLost: options.onLost });
        }
    }
    return null;
}

/**
 * 跨进程互斥：`open(lock, "wx")` 创建锁文件，内容记录 pid/token；
 * 进程崩溃遗留的锁超过 staleMs 后可接管。同进程的串行操作也会经过该锁。
 */
export function withFileLock<T>(lockFile: string, action: () => T, options: FileLockOptions = {}): T {
    const handle = acquireFileLock(lockFile, options);
    try {
        return action();
    } finally {
        handle.release();
    }
}

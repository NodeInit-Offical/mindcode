import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireFileLock, tryAcquireFileLock } from "../../src/core/workspaces";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-lock-"));
    temporaryDirectories.push(directory);
    return directory;
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("工作区文件锁 · 心跳", () => {
    it("持有期间心跳刷新 mtime，超过 staleMs 不会被误接管", async () => {
        const directory = createTemporaryDirectory();
        const lockFile = join(directory, "workspace.lock");
        const staleMs = 2_000;
        const handle = acquireFileLock(lockFile, { staleMs, heartbeatMs: 10 });
        try {
            const old = new Date(Date.now() - 60_000);
            utimesSync(lockFile, old, old);

            // 等待心跳把 mtime 拉回新鲜窗口，避免固定 sleep 在覆盖率/CI 负载下抖动。
            await vi.waitFor(
                () => {
                    expect(Date.now() - statSync(lockFile).mtimeMs).toBeLessThan(staleMs);
                },
                { timeout: 5_000, interval: 10 },
            );

            expect(handle.isHeld()).toBe(true);
            expect(handle.lost).toBe(false);
            expect(tryAcquireFileLock(lockFile, { staleMs })).toBeNull();
        } finally {
            handle.release();
        }

        const reacquired = tryAcquireFileLock(lockFile, { staleMs });
        expect(reacquired).not.toBeNull();
        reacquired?.release();
    });

    it("锁文件被删除后心跳标记丢失并只回调一次", async () => {
        const directory = createTemporaryDirectory();
        const lockFile = join(directory, "workspace.lock");
        const onLost = vi.fn();
        const handle = acquireFileLock(lockFile, { staleMs: 60_000, heartbeatMs: 10, onLost });
        try {
            rmSync(lockFile, { force: true });

            await vi.waitFor(() => expect(handle.lost).toBe(true), { timeout: 5_000, interval: 10 });

            expect(handle.lost).toBe(true);
            expect(handle.isHeld()).toBe(false);
            expect(onLost).toHaveBeenCalledTimes(1);
            expect(handle.refresh()).toBe(false);
        } finally {
            handle.release();
        }
    });

    it("锁被其他实例接管后 refresh 返回 false 且不删除他人锁", () => {
        const directory = createTemporaryDirectory();
        const lockFile = join(directory, "workspace.lock");
        const handle = acquireFileLock(lockFile, { staleMs: 60_000, heartbeatMs: 0 });
        try {
            rmSync(lockFile, { force: true });
            writeFileSync(
                lockFile,
                JSON.stringify({ pid: 999_999, token: "other", acquiredAt: new Date().toISOString() }),
                "utf8",
            );

            expect(handle.refresh()).toBe(false);
            expect(handle.lost).toBe(true);
            expect(handle.isHeld()).toBe(false);
        } finally {
            handle.release();
        }

        expect(existsSync(lockFile)).toBe(true);
        expect(JSON.parse(readFileSync(lockFile, "utf8")).token).toBe("other");
    });
});

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface AtomicWriteOptions {
    mode?: number;
}

/**
 * 同目录临时文件 + rename，避免进程中断留下半截文件。
 * Windows 上 rename 覆盖已有文件由 Node 的 MoveFileEx 语义保证。
 */
export function atomicWriteFile(
    filePath: string,
    content: string | Uint8Array,
    options: AtomicWriteOptions = {},
): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporaryPath, content, {
        ...(typeof content === "string" ? { encoding: "utf8" as const } : {}),
        mode: options.mode,
    });
    try {
        renameSync(temporaryPath, filePath);
    } catch (error) {
        rmSync(temporaryPath, { force: true });
        throw error;
    }
}

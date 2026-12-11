import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 每个 E2E 用例独立的 MINDCODE_HOME，避免读写真实用户目录。 */
export function createTemporaryHome(): string {
    return mkdtempSync(join(tmpdir(), "mindcode-e2e-"));
}

export function buildEnvironment(home: string): Record<string, string> {
    const environment: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (key === "ELECTRON_RUN_AS_NODE" || value === undefined) {
            continue;
        }
        environment[key] = value;
    }
    environment.MINDCODE_HOME = home;
    environment.MINDCODE_TEST = "1";
    return environment;
}

/**
 * Windows 上 Chromium 退出后仍可能短暂持有 user-data 内的文件句柄，
 * 立即递归删除会偶发 EPERM。这里重试若干次，最后仍失败只告警，不掩盖真实用例结果。
 */
export async function removeTemporaryHome(home: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
            rmSync(home, { recursive: true, force: true });
            return;
        } catch (error) {
            if (attempt === 4) {
                console.warn(`[e2e] 临时目录清理失败，请手动删除：${home}`, error);
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
    }
}

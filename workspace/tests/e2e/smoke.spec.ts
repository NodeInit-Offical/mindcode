import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import type { IpcResult, PingResponse } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface RendererApi {
    ping(message?: string): Promise<IpcResult<PingResponse>>;
}

test("启动空壳并通过 IPC ping 主进程", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });

    try {
        const window = await app.firstWindow();

        await expect(window).toHaveTitle("MindCode");
        await expect(window.getByRole("heading", { name: "开始一个设计工作区" })).toBeVisible();
        await expect(window.getByTestId("sidebar")).toBeVisible();
        await expect(window.getByTestId("inspector")).toBeVisible();
        await expect(window.getByTestId("status-bar")).toContainText("在线");

        const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getSize());
        expect(size).toEqual([1440, 900]);

        const csp = await window.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
        expect(csp).toContain("script-src 'self'");
        expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
        expect(csp).not.toMatch(/localhost|ws:|unsafe-eval/);
        expect(csp).toContain("frame-src 'none'");

        const result = await window.evaluate(async () => {
            const api = (globalThis as unknown as { mindcode?: RendererApi }).mindcode;
            if (!api) {
                throw new Error("window.mindcode 未暴露");
            }
            return api.ping("smoke");
        });

        expect(result.ok).toBe(true);
        if (!result.ok) {
            throw new Error(result.error.message);
        }
        expect(result.data.message).toContain("smoke");

        const exposedNodeGlobals = await window.evaluate(() => ({
            requireType: typeof (globalThis as { require?: unknown }).require,
            processType: typeof (globalThis as { process?: unknown }).process,
        }));
        expect(exposedNodeGlobals.requireType).toBe("undefined");
        expect(exposedNodeGlobals.processType).toBe("undefined");
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

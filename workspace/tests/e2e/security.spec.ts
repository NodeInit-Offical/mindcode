/// <reference lib="dom" />

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, _electron as electron, expect, test } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface UiStateFile {
    version: number;
    window: {
        bounds: { x: number; y: number; width: number; height: number };
        maximized: boolean;
    };
}

const temporaryHomes: string[] = [];

function createHome(): string {
    const home = createTemporaryHome();
    temporaryHomes.push(home);
    return home;
}

async function readUiStateWhenWritten(home: string, timeoutMs = 10_000): Promise<UiStateFile> {
    const file = join(home, "ui.json");
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
        try {
            return JSON.parse(readFileSync(file, "utf8")) as UiStateFile;
        } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
    throw lastError instanceof Error ? lastError : new Error(`ui.json 未在 ${timeoutMs}ms 内生成`);
}

async function launch(home: string): Promise<ElectronApplication> {
    return electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
}

async function collectConsole(page: Page): Promise<string[]> {
    const messages: string[] = [];
    page.on("console", (message) => {
        messages.push(`${message.type()}: ${message.text()}`);
    });
    page.on("pageerror", (error) => {
        messages.push(`pageerror: ${error.message}`);
    });
    return messages;
}

test.afterEach(async () => {
    for (const home of temporaryHomes.splice(0)) {
        await removeTemporaryHome(home);
    }
});

test("CSP 无违规、外部导航被阻断、权限请求被拒绝", async () => {
    const home = createHome();
    const app = await launch(home);
    try {
        const page = await app.firstWindow();
        const messages = await collectConsole(page);

        await page.reload();
        await page.waitForLoadState("domcontentloaded");
        await page.waitForTimeout(300);

        const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
        expect(csp).toContain("script-src 'self'");
        expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
        expect(csp).not.toMatch(/localhost|ws:|unsafe-eval/);

        const violations = messages.filter((message) =>
            /content security policy|refused to (execute|load|connect)/i.test(message),
        );
        expect(violations).toEqual([]);

        const inlineResult = await page.evaluate(async () => {
            let blockedByPolicy = false;
            const listener = (): void => {
                blockedByPolicy = true;
            };
            document.addEventListener("securitypolicyviolation", listener);
            const script = document.createElement("script");
            script.textContent = "window.__mindcodeCspInlineRan = true;";
            document.body.appendChild(script);
            script.remove();
            await new Promise((resolve) => setTimeout(resolve, 50));
            document.removeEventListener("securitypolicyviolation", listener);
            return {
                blockedByPolicy,
                executed: (window as unknown as { __mindcodeCspInlineRan?: boolean }).__mindcodeCspInlineRan === true,
            };
        });
        expect(inlineResult).toEqual({ blockedByPolicy: true, executed: false });

        const beforeNavigation = page.url();
        await page.evaluate(() => {
            window.location.href = "https://example.com/mindcode-navigation-test";
        });
        await page.waitForTimeout(600);
        expect(page.url()).toBe(beforeNavigation);

        const notificationPermission = await page.evaluate(async () => {
            if (typeof Notification === "undefined") {
                return "unsupported";
            }
            return Notification.requestPermission();
        });
        expect(notificationPermission).toBe("denied");

        const geolocationPermission = await page.evaluate(async () => {
            try {
                const status = await navigator.permissions.query({ name: "geolocation" });
                return status.state;
            } catch {
                return "unsupported";
            }
        });
        expect(["denied", "unsupported"]).toContain(geolocationPermission);
    } finally {
        await app.close().catch(() => undefined);
    }
});

test("窗口尺寸与位置在重启后恢复", async () => {
    const home = createHome();
    const firstApp = await launch(home);
    let secondApp: ElectronApplication | null = null;

    try {
        const firstPage = await firstApp.firstWindow();
        await firstPage.waitForLoadState("domcontentloaded");

        const expectedBounds = await firstApp.evaluate(({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows()[0];
            const current = window.getBounds();
            const width = Math.max(1100, Math.min(current.width, 1200));
            const height = Math.max(720, Math.min(current.height, 760));
            window.setBounds({ x: 80, y: 60, width, height });
            return window.getBounds();
        });

        await firstPage.waitForTimeout(500);
        await firstApp.close();

        const stateFile = await readUiStateWhenWritten(home);
        expect(stateFile.window.bounds).toEqual(expectedBounds);
        expect(stateFile.window.maximized).toBe(false);

        secondApp = await launch(home);
        const secondPage = await secondApp.firstWindow();
        await secondPage.waitForLoadState("domcontentloaded");
        const restoredBounds = await secondApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]?.getBounds(),
        );
        expect(restoredBounds).toEqual(expectedBounds);
    } finally {
        await firstApp.close().catch(() => undefined);
        await secondApp?.close().catch(() => undefined);
    }
});

test("第二次启动因单实例锁立即退出", async () => {
    const home = createHome();
    const app = await launch(home);

    try {
        const page = await app.firstWindow();
        await page.waitForLoadState("domcontentloaded");
        const executable = await app.evaluate(({ app: electronApp }) => electronApp.getPath("exe"));

        const secondInstance = spawn(executable, [join(process.cwd(), "out/main/index.js")], {
            cwd: process.cwd(),
            env: buildEnvironment(home),
            stdio: "ignore",
        });

        const exitCode = await new Promise<number | null>((resolve, reject) => {
            const timer = setTimeout(() => {
                secondInstance.kill();
                reject(new Error("第二实例在 15 秒内未退出"));
            }, 15_000);
            secondInstance.once("exit", (code) => {
                clearTimeout(timer);
                resolve(code);
            });
            secondInstance.once("error", (error) => {
                clearTimeout(timer);
                reject(error);
            });
        });

        expect(exitCode).toBe(0);
        const windowCount = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
        expect(windowCount).toBe(1);
        expect(await page.title()).toBe("MindCode");
    } finally {
        await app.close().catch(() => undefined);
    }
});

/// <reference lib="dom" />

import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

async function clickMenuItem(app: ElectronApplication, label: string): Promise<void> {
    await app.evaluate(({ Menu }, target) => {
        const item = Menu.getApplicationMenu()
            ?.items.flatMap((menu) => menu.submenu?.items ?? [])
            .find((entry) => entry.label === target);
        if (!item) {
            throw new Error(`菜单项不存在：${target}`);
        }
        (item.click as unknown as () => void)();
    }, label);
}

/**
 * Windows 200% 系统缩放的自动化代理：2560×1600 物理屏在 200% 下得到 1280×800 CSS 视口。
 * `--force-device-scale-factor=2` 只改变设备像素比，CSS 视口仍按 DIP 计算，
 * 因此可验证高 DPI 渲染下 1280×800 布局与弹窗主操作；真实系统缩放仍需人工目视确认。
 */
test("高 DPI：200% 设备缩放代理下 1280×800 无溢出", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js"), "--force-device-scale-factor=2"],
        env: buildEnvironment(home),
    });

    try {
        const page = await app.firstWindow();
        await page.waitForSelector('[data-testid="app-shell"]');

        const dpr = await page.evaluate(() => window.devicePixelRatio);
        expect(dpr).toBeGreaterThanOrEqual(1.9);

        await app.evaluate(({ BrowserWindow }) => {
            BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
        });
        // 200% 设备缩放下 Chromium 可能把内容高度取整到 801，允许 1px 误差。
        await page.waitForFunction(
            () => Math.abs(window.innerWidth - 1280) <= 1 && Math.abs(window.innerHeight - 800) <= 2,
        );

        const metrics = await page.evaluate(() => {
            const shell = document.querySelector<HTMLElement>(".mc-shell");
            return {
                dpr: window.devicePixelRatio,
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
                documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                shellOverflow: (shell?.scrollWidth ?? 0) - (shell?.clientWidth ?? 0),
            };
        });
        expect(metrics.dpr).toBeGreaterThanOrEqual(1.9);
        expect(metrics.documentOverflow).toBeLessThanOrEqual(1);
        expect(metrics.shellOverflow).toBeLessThanOrEqual(1);

        await clickMenuItem(app, "快捷键与帮助");
        await expect(page.getByTestId("help-dialog")).toBeVisible();
        await expect(page.getByTestId("help-dialog").getByText("关闭", { exact: true })).toBeInViewport();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("help-dialog")).toHaveCount(0);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

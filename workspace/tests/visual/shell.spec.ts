/// <reference lib="dom" />

import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { closeVisualApp, launchVisualApp, stabilize } from "./support/app";

interface MapCanvasWindow extends Window {
    __mindcodeMapCanvas?: {
        snapshot(): { phase: "loading" | "layout" | "ready" | "error"; totalNodes: number; error: string | null };
    };
}

test("欢迎页 · 浅色/深色截图", async () => {
    const visual = await launchVisualApp("light");

    try {
        const { page } = visual;
        await expect(page.getByTestId("welcome-page")).toBeVisible();
        await expect(page.getByTestId("status-bar")).toContainText("在线");
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
        await stabilize(page);

        const mask = [page.locator(".mc-eyebrow"), page.locator(".mc-kv__path")];
        await expect(page).toHaveScreenshot("welcome-light.png", { mask });

        await page.getByTestId("theme-toggle").click();
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
        await stabilize(page);
        await expect(page).toHaveScreenshot("welcome-dark.png", { mask });
    } finally {
        await closeVisualApp(visual);
    }
});

test("总图总览 · 浅色/深色截图", async () => {
    test.setTimeout(120_000);
    const visual = await launchVisualApp("light");

    try {
        const { home, page } = visual;
        await page
            .getByTestId("welcome-page")
            .getByRole("button", { name: /^新建工作区/ })
            .click();
        await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
        await page.getByLabel("名称").fill("visual-map");
        await page.getByLabel("位置").fill(join(home, "projects"));
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("radio", { name: /从模板创建/ }).check();
        await page.getByLabel("总图模板").selectOption("mobile-app");
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "创建并进入" }).click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");

        await page.waitForFunction(
            () => {
                const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
                const snapshot = api?.snapshot();
                return snapshot !== undefined && snapshot.phase === "ready" && snapshot.totalNodes === 28;
            },
            undefined,
            { timeout: 60_000 },
        );
        await expect(page.getByTestId("map-canvas")).toContainText("21 个节点");
        await page.waitForTimeout(600);
        await stabilize(page);

        const mask = [
            page.locator(".mc-kv__path"),
            page.locator(".mc-main__path"),
            page.locator(".mc-workspace-card__path"),
            page.locator(".mc-mapcanvas__layout"),
        ];
        await expect(page).toHaveScreenshot("map-overview-light.png", { mask });

        await page.getByTestId("theme-toggle").click();
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
        await stabilize(page);
        await expect(page).toHaveScreenshot("map-overview-dark.png", { mask });
    } finally {
        await closeVisualApp(visual);
    }
});

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, _electron as electron } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "../../e2e/support/environment";

export interface VisualApp {
    home: string;
    app: ElectronApplication;
    page: Page;
}

const FIXED_TIME = "2026-12-04T00:00:00.000Z";

/** 使用固定主题偏好启动 Electron，窗口统一为 1280×800，避免不同机器的默认尺寸差异。 */
export async function launchVisualApp(theme: "light" | "dark"): Promise<VisualApp> {
    const home = createTemporaryHome();
    mkdirSync(home, { recursive: true });
    writeFileSync(
        join(home, "preferences.json"),
        `${JSON.stringify(
            {
                version: 1,
                preferences: {
                    theme,
                    density: "comfortable",
                    sidebarCollapsed: false,
                    inspectorOpen: true,
                },
                updatedAt: FIXED_TIME,
            },
            null,
            4,
        )}\n`,
        "utf8",
    );
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
    });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);
    await page.bringToFront();
    return { home, app, page };
}

/** 等字体与首屏动画稳定，并关闭过渡、光标等非确定性绘制。 */
export async function stabilize(page: Page): Promise<void> {
    // 真实鼠标可能停在窗口内，触发卡片 :hover 的 1px 位移；截图前统一移出交互区。
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
        await document.fonts.ready;
    });
    await page.addStyleTag({
        content:
            "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }",
    });
    await page.waitForTimeout(300);
}

export async function closeVisualApp(visual: VisualApp): Promise<void> {
    await visual.app.close().catch(() => undefined);
    await removeTemporaryHome(visual.home);
}

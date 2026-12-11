/// <reference lib="dom" />

import { join } from "node:path";
import { type Page, _electron as electron, expect, test } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface MapCanvasRecoveryWindow extends Window {
    __mindcodeMapCanvas?: {
        snapshot(): { phase: "loading" | "layout" | "ready" | "error"; stuckHandles: number };
        injectHandleBoundsRace(): Promise<boolean>;
    };
}

async function createDesignWorkspace(page: Page, home: string): Promise<string> {
    await page
        .getByTestId("welcome-page")
        .getByRole("button", { name: /^新建工作区/ })
        .click();
    await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
    await page.getByLabel("名称").fill("map-recovery");
    await page.getByLabel("位置").fill(join(home, "projects"));
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "创建并进入" }).click();
    await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
    return join(home, "projects", "map-recovery");
}

/** 连线是否真正绘制出 path（节点锚点缺失时 DOM 里可能连 edge 容器都没有）。 */
async function readEdgeState(page: Page): Promise<{ stuck: number | undefined; paths: number }> {
    return page.evaluate(() => {
        const api = (window as unknown as MapCanvasRecoveryWindow).__mindcodeMapCanvas;
        return {
            stuck: api?.snapshot().stuckHandles,
            paths: document.querySelectorAll(".mc-mapcanvas .react-flow__edge-path").length,
        };
    });
}

test("总图：受控节点测量竞态后连线自动恢复", async () => {
    test.setTimeout(180_000);
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });

    try {
        const page = await app.firstWindow();
        await createDesignWorkspace(page, home);
        await page.waitForFunction(
            () => (window as unknown as MapCanvasRecoveryWindow).__mindcodeMapCanvas?.snapshot().phase === "ready",
            undefined,
            { timeout: 60_000 },
        );
        // phase 先于 React Flow 完成首轮节点测量；等至少一条连线真正绘制后再取基线。
        await expect
            .poll(async () => (await readEdgeState(page)).paths, { timeout: 20_000, intervals: [100, 200, 400] })
            .toBeGreaterThan(0);

        const before = (await readEdgeState(page)).paths;
        expect(before).toBeGreaterThan(0);
        expect((await readEdgeState(page)).stuck).toBe(0);

        // 注入 xyflow#6102：测量结果落库的同一轮通知里覆盖节点，清空 handleBounds。
        const injected = await page.evaluate(async () => {
            const api = (window as unknown as MapCanvasRecoveryWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("window.__mindcodeMapCanvas 未暴露");
            }
            return api.injectHandleBoundsRace();
        });
        expect(injected).toBe(true);

        // 兜底逻辑在受控节点数组更新后自动重新测量，连线恢复到注入前的数量。
        await expect
            .poll(() => readEdgeState(page), { timeout: 15_000, intervals: [100, 200, 400] })
            .toEqual({ stuck: 0, paths: before });

        // 收起/展开是用户报告的触发路径，同样应恢复所有父子连线。
        const junction = page.getByTestId("map-junction-n_root");
        await junction.click();
        await expect(junction).toHaveAttribute("data-collapsed", "true");
        await expect.poll(async () => (await readEdgeState(page)).paths, { timeout: 15_000 }).toBe(0);
        await junction.click();
        await expect(junction).toHaveAttribute("data-collapsed", "false");
        await expect
            .poll(() => readEdgeState(page), { timeout: 15_000, intervals: [100, 200, 400] })
            .toEqual({ stuck: 0, paths: before });
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});
